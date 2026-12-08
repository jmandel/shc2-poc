//! Hook 1 (`CgmInvariantHook`): Dual-mode FHIR-to-FHIR lossless invariant stripper & hydrator.
//!
//! - **Closed-Profile Mode** (when `Bundle.meta.profile` declares `shc2-cgm-agp-bundle`):
//!   Enforces strict closed-profile validation (rejecting all 10 `profiles/fixtures/negative/*.json`
//!   and any tampered `codec-derived` AGP summaries with `MALFORMED`), strips fixed profile/coding/
//!   unit scaffolding and verified `codec-derived` ATTD AGP summaries, and deterministically
//!   re-hydrates canonical `Shc2CgmAgpBundle` (both raw-readings + derived summaries AND 0-reading
//!   summary-only mode).
//! - **Open-World Mode** (when `Bundle.meta.profile` does NOT declare `shc2-cgm-agp-bundle`):
//!   100% lossless zero-coercion pass-through! Strips ONLY exact `99504-3` default `code` matches
//!   (bijectively) while ANY capillary fingerstick (`41653-7`), blood glucose (`2339-0`), molar
//!   reading (`105272-9`), extension, narrative, or extra clinical resource rides 100% losslessly!

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use shc2_fhir_engine::{EngineError, InvariantHook, JsonValue, Result};

use crate::stats::{
    canonicalize_ts, compute_summary, format_tenths, is_valid_birth_date, parse_fhir_datetime,
    parse_tenths_str, ParsedTs, SummaryMetrics,
};

pub const MAX_CLOSED_READINGS: usize = 16_384;

pub const PROF_BUNDLE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle";
pub const PROF_PATIENT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-patient";
pub const PROF_DEVICE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-device";
pub const PROF_SUMMARY: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-summary";
pub const PROF_MEAN: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-mean-glucose";
pub const PROF_TIR: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-times-in-ranges";
pub const PROF_GMI: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-gmi";
pub const PROF_CV: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-cv";
pub const PROF_DAYS: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-days-of-wear";
pub const PROF_ACTIVE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-sensor-active-percentage";
pub const PROF_READING: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-sensor-reading";

pub const SYS_LOINC: &str = "http://loinc.org";
pub const SYS_UCUM: &str = "http://unitsofmeasure.org";
pub const SYS_OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
pub const SYS_PROVENANCE: &str = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";

const DISP_READING: &str = "Glucose [Mass/volume] in Interstitial fluid";
const DISP_DERIVED_TAG: &str = "Computed deterministically by WASM codec from raw CGM readings";

const SENTINEL_ABSENT_TYPE: &str = "__shc2_absent_type__";
const SENTINEL_MISSING_CODE: &str = "__shc2_missing_code__";

pub struct CgmInvariantHook;

fn s(v: &str) -> JsonValue {
    JsonValue::String(String::from(v))
}

fn obj(pairs: Vec<(&str, JsonValue)>) -> JsonValue {
    JsonValue::Object(
        pairs
            .into_iter()
            .map(|(k, v)| (String::from(k), v))
            .collect(),
    )
}

fn check_allowed_keys(val: &JsonValue, allowed: &[&str], ctx: &'static str) -> Result<()> {
    let Some(entries) = val.as_object() else {
        return Err(EngineError::Malformed(ctx));
    };
    let mut seen: Vec<&str> = Vec::with_capacity(entries.len());
    for (k, _) in entries {
        if !allowed.contains(&k.as_str()) {
            return Err(EngineError::Malformed(ctx));
        }
        if seen.contains(&k.as_str()) {
            return Err(EngineError::Malformed("duplicate JSON key in closed CGM bundle"));
        }
        seen.push(k.as_str());
    }
    Ok(())
}

fn check_non_empty_str<'a>(val: &'a JsonValue, ctx: &'static str) -> Result<&'a str> {
    let Some(st) = val.as_str() else {
        return Err(EngineError::Malformed(ctx));
    };
    if st.is_empty() {
        return Err(EngineError::Malformed(ctx));
    }
    Ok(st)
}

fn has_shc2_cgm_bundle_profile(bundle: &JsonValue) -> bool {
    let Some(profiles) = bundle
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
    else {
        return false;
    };
    profiles.iter().any(|p| p.as_str() == Some(PROF_BUNDLE))
}

fn is_exact_cgm_reading_code(code_val: &JsonValue) -> bool {
    let Some(entries) = code_val.as_object() else {
        return false;
    };
    if entries.len() != 1 || entries[0].0 != "coding" {
        return false;
    }
    let Some(arr) = entries[0].1.as_array() else {
        return false;
    };
    if arr.len() != 1 {
        return false;
    }
    let Some(c_entries) = arr[0].as_object() else {
        return false;
    };
    if c_entries.len() != 3 {
        return false;
    }
    arr[0].get("system").and_then(|v| v.as_str()) == Some(SYS_LOINC)
        && arr[0].get("code").and_then(|v| v.as_str()) == Some("99504-3")
        && arr[0].get("display").and_then(|v| v.as_str()) == Some(DISP_READING)
}

fn make_exact_cgm_reading_code() -> JsonValue {
    obj(vec![(
        "coding",
        JsonValue::Array(vec![obj(vec![
            ("system", s(SYS_LOINC)),
            ("code", s("99504-3")),
            ("display", s(DISP_READING)),
        ])]),
    )])
}

fn make_lab_category() -> JsonValue {
    JsonValue::Array(vec![obj(vec![(
        "coding",
        JsonValue::Array(vec![obj(vec![
            ("system", s(SYS_OBS_CAT)),
            ("code", s("laboratory")),
            ("display", s("Laboratory")),
        ])]),
    )])])
}

fn make_derived_tag() -> JsonValue {
    JsonValue::Array(vec![obj(vec![
        ("system", s(SYS_PROVENANCE)),
        ("code", s("codec-derived")),
        ("display", s(DISP_DERIVED_TAG)),
    ])])
}

fn has_derived_tag(meta: Option<&JsonValue>) -> Result<bool> {
    let Some(m) = meta else {
        return Ok(false);
    };
    let Some(tags) = m.get("tag") else {
        return Ok(false);
    };
    let Some(arr) = tags.as_array() else {
        return Err(EngineError::Malformed("invalid meta.tag"));
    };
    if arr.is_empty() {
        return Err(EngineError::Malformed("empty meta.tag"));
    }
    let mut found = false;
    for t in arr {
        check_allowed_keys(t, &["system", "code", "display"], "invalid meta.tag Coding")?;
        if t.get("system").and_then(|v| v.as_str()) == Some(SYS_PROVENANCE)
            && t.get("code").and_then(|v| v.as_str()) == Some("codec-derived")
        {
            found = true;
        } else {
            return Err(EngineError::Malformed("unsupported meta.tag in closed CGM profile"));
        }
    }
    Ok(found)
}

fn validate_closed_meta(
    meta: Option<&JsonValue>,
    expected_profile: &str,
    allow_derived_tag: bool,
) -> Result<bool> {
    let Some(m) = meta else {
        return Ok(false);
    };
    if allow_derived_tag {
        check_allowed_keys(m, &["profile", "tag"], "invalid closed CGM meta")?;
    } else {
        check_allowed_keys(m, &["profile"], "invalid closed CGM meta")?;
    }
    if let Some(profs) = m.get("profile") {
        let Some(arr) = profs.as_array() else {
            return Err(EngineError::Malformed("meta.profile must be array"));
        };
        if arr.len() != 1 || arr[0].as_str() != Some(expected_profile) {
            return Err(EngineError::Malformed("unexpected meta.profile in closed CGM bundle"));
        }
    }
    has_derived_tag(Some(m))
}

fn validate_identifier(val: &JsonValue) -> Result<JsonValue> {
    check_allowed_keys(val, &["system", "value"], "invalid Identifier in closed CGM bundle")?;
    let mut out = Vec::new();
    if let Some(sys) = val.get("system") {
        let st = check_non_empty_str(sys, "invalid Identifier.system")?;
        out.push(("system", s(st)));
    }
    let v = val
        .get("value")
        .ok_or(EngineError::Malformed("Identifier missing value"))?;
    let vst = check_non_empty_str(v, "invalid Identifier.value")?;
    out.push(("value", s(vst)));
    Ok(obj(out))
}

fn validate_lab_category(cat: Option<&JsonValue>) -> Result<()> {
    let Some(c) = cat else {
        return Err(EngineError::Malformed("Observation missing category"));
    };
    let Some(arr) = c.as_array() else {
        return Err(EngineError::Malformed("Observation.category must be array"));
    };
    if arr.len() != 1 {
        return Err(EngineError::Malformed("Observation.category must have 1 element"));
    }
    check_allowed_keys(&arr[0], &["coding"], "invalid Observation.category")?;
    let Some(codings) = arr[0].get("coding").and_then(|v| v.as_array()) else {
        return Err(EngineError::Malformed("Observation.category.coding required"));
    };
    if codings.len() != 1 {
        return Err(EngineError::Malformed("Observation.category.coding must have 1 coding"));
    }
    check_allowed_keys(
        &codings[0],
        &["system", "code", "display"],
        "invalid Observation.category coding",
    )?;
    if codings[0].get("system").and_then(|v| v.as_str()) != Some(SYS_OBS_CAT)
        || codings[0].get("code").and_then(|v| v.as_str()) != Some("laboratory")
    {
        return Err(EngineError::Malformed("Observation.category must be laboratory"));
    }
    Ok(())
}

fn extract_single_loinc(code_val: Option<&JsonValue>) -> Result<&str> {
    let Some(cv) = code_val else {
        return Err(EngineError::Malformed("Observation missing code"));
    };
    check_allowed_keys(cv, &["coding"], "invalid Observation.code in closed CGM profile")?;
    let Some(arr) = cv.get("coding").and_then(|v| v.as_array()) else {
        return Err(EngineError::Malformed("Observation.code.coding required"));
    };
    if arr.len() != 1 {
        return Err(EngineError::Malformed("Observation.code.coding must have 1 element"));
    }
    check_allowed_keys(
        &arr[0],
        &["system", "code", "display"],
        "invalid Observation.code.coding",
    )?;
    if arr[0].get("system").and_then(|v| v.as_str()) != Some(SYS_LOINC) {
        return Err(EngineError::Malformed("Observation.code system must be LOINC"));
    }
    check_non_empty_str(
        arr[0]
            .get("code")
            .ok_or(EngineError::Malformed("Observation.code missing code"))?,
        "invalid LOINC code",
    )
}

fn check_ref_matches(
    ref_obj: &JsonValue,
    target_full_url: Option<&str>,
    target_rt: &str,
    target_id: Option<&str>,
    ctx: &'static str,
) -> Result<()> {
    check_allowed_keys(ref_obj, &["reference"], ctx)?;
    let r = check_non_empty_str(
        ref_obj.get("reference").ok_or(EngineError::Malformed(ctx))?,
        ctx,
    )?;
    if let Some(fu) = target_full_url {
        if r == fu {
            return Ok(());
        }
    }
    if let Some(id) = target_id {
        if let Some(rest) = r.strip_prefix(target_rt).and_then(|s| s.strip_prefix('/')) {
            if rest == id {
                return Ok(());
            }
        }
    }
    Err(EngineError::Malformed(ctx))
}

fn validate_qty_unit(
    vq: &JsonValue,
    allowed_units: &[&str],
    expected_code: &str,
    ctx: &'static str,
) -> Result<()> {
    check_allowed_keys(vq, &["value", "unit", "system", "code"], ctx)?;
    let u = check_non_empty_str(vq.get("unit").ok_or(EngineError::Malformed(ctx))?, ctx)?;
    if !allowed_units.contains(&u) {
        return Err(EngineError::Malformed(ctx));
    }
    let sys = check_non_empty_str(vq.get("system").ok_or(EngineError::Malformed(ctx))?, ctx)?;
    if sys != SYS_UCUM {
        return Err(EngineError::Malformed(ctx));
    }
    let code = check_non_empty_str(vq.get("code").ok_or(EngineError::Malformed(ctx))?, ctx)?;
    if code != expected_code {
        return Err(EngineError::Malformed(ctx));
    }
    Ok(())
}

fn validate_and_canonicalize_patient(res: &JsonValue) -> Result<JsonValue> {
    check_allowed_keys(
        res,
        &["resourceType", "id", "meta", "identifier", "name", "gender", "birthDate"],
        "unsupported field in closed CGM Patient",
    )?;
    validate_closed_meta(res.get("meta"), PROF_PATIENT, false)?;

    let mut out: Vec<(&str, JsonValue)> = vec![("resourceType", s("Patient"))];

    if let Some(ids) = res.get("identifier") {
        let Some(arr) = ids.as_array() else {
            return Err(EngineError::Malformed("Patient.identifier must be array"));
        };
        if arr.len() != 1 {
            return Err(EngineError::Malformed("Patient.identifier must have 1 element"));
        }
        out.push(("identifier", JsonValue::Array(vec![validate_identifier(&arr[0])?])));
    }

    if let Some(names) = res.get("name") {
        let Some(arr) = names.as_array() else {
            return Err(EngineError::Malformed("Patient.name must be array"));
        };
        if arr.len() != 1 {
            return Err(EngineError::Malformed("Patient.name must have 1 element"));
        }
        check_allowed_keys(&arr[0], &["family", "given"], "unsupported Patient.name field")?;
        let mut n_fields = Vec::new();
        if let Some(fam) = arr[0].get("family") {
            let f = check_non_empty_str(fam, "invalid Patient.name.family")?;
            n_fields.push(("family", s(f)));
        }
        if let Some(giv) = arr[0].get("given") {
            let Some(garr) = giv.as_array() else {
                return Err(EngineError::Malformed("Patient.name.given must be array"));
            };
            if garr.is_empty() || garr.len() > 8 {
                return Err(EngineError::Malformed("Patient.name.given count out of bounds"));
            }
            let mut g_out = Vec::with_capacity(garr.len());
            for g in garr {
                g_out.push(s(check_non_empty_str(g, "invalid Patient.name.given")?));
            }
            n_fields.push(("given", JsonValue::Array(g_out)));
        }
        if n_fields.is_empty() {
            return Err(EngineError::Malformed("Patient.name requires family or given"));
        }
        out.push(("name", JsonValue::Array(vec![obj(n_fields)])));
    }

    if let Some(g) = res.get("gender") {
        let gs = check_non_empty_str(g, "invalid Patient.gender")?;
        if !matches!(gs, "male" | "female" | "other" | "unknown") {
            return Err(EngineError::Malformed("invalid Patient.gender value"));
        }
        out.push(("gender", s(gs)));
    }

    if let Some(bd) = res.get("birthDate") {
        let bds = check_non_empty_str(bd, "invalid Patient.birthDate")?;
        if !is_valid_birth_date(bds) {
            return Err(EngineError::Malformed("invalid Patient.birthDate format"));
        }
        out.push(("birthDate", s(bds)));
    }

    Ok(obj(out))
}

fn validate_and_canonicalize_device(res: &JsonValue) -> Result<JsonValue> {
    check_allowed_keys(
        res,
        &[
            "resourceType",
            "id",
            "meta",
            "identifier",
            "udiCarrier",
            "manufacturer",
            "serialNumber",
            "deviceName",
            "modelNumber",
        ],
        "unsupported field in closed CGM Device",
    )?;
    validate_closed_meta(res.get("meta"), PROF_DEVICE, false)?;

    let mut out: Vec<(&str, JsonValue)> = vec![("resourceType", s("Device"))];

    let ids = res
        .get("identifier")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("closed CGM Device requires identifier"))?;
    if ids.len() != 1 {
        return Err(EngineError::Malformed("Device.identifier must have 1 element"));
    }
    out.push(("identifier", JsonValue::Array(vec![validate_identifier(&ids[0])?])));

    if let Some(udis) = res.get("udiCarrier") {
        let Some(arr) = udis.as_array() else {
            return Err(EngineError::Malformed("Device.udiCarrier must be array"));
        };
        if arr.len() != 1 {
            return Err(EngineError::Malformed("Device.udiCarrier must have 1 element"));
        }
        check_allowed_keys(
            &arr[0],
            &["deviceIdentifier", "carrierHRF"],
            "unsupported Device.udiCarrier field",
        )?;
        let mut u_fields = Vec::new();
        if let Some(di) = arr[0].get("deviceIdentifier") {
            u_fields.push((
                "deviceIdentifier",
                s(check_non_empty_str(di, "invalid udiCarrier.deviceIdentifier")?),
            ));
        }
        if let Some(hrf) = arr[0].get("carrierHRF") {
            u_fields.push((
                "carrierHRF",
                s(check_non_empty_str(hrf, "invalid udiCarrier.carrierHRF")?),
            ));
        }
        if u_fields.is_empty() {
            return Err(EngineError::Malformed("empty Device.udiCarrier"));
        }
        out.push(("udiCarrier", JsonValue::Array(vec![obj(u_fields)])));
    }

    if let Some(mfr) = res.get("manufacturer") {
        out.push((
            "manufacturer",
            s(check_non_empty_str(mfr, "invalid Device.manufacturer")?),
        ));
    }

    if let Some(sn) = res.get("serialNumber") {
        out.push((
            "serialNumber",
            s(check_non_empty_str(sn, "invalid Device.serialNumber")?),
        ));
    }

    let dns = res
        .get("deviceName")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("closed CGM Device requires deviceName"))?;
    if dns.len() != 1 {
        return Err(EngineError::Malformed("Device.deviceName must have 1 element"));
    }
    check_allowed_keys(&dns[0], &["name", "type"], "invalid Device.deviceName")?;
    let dname = check_non_empty_str(
        dns[0]
            .get("name")
            .ok_or(EngineError::Malformed("Device.deviceName.name required"))?,
        "invalid Device.deviceName.name",
    )?;
    if let Some(dt) = dns[0].get("type") {
        if dt.as_str() != Some("user-friendly-name") {
            return Err(EngineError::Malformed("Device.deviceName.type must be user-friendly-name"));
        }
    }
    // Strip fixed `type: "user-friendly-name"` in lean representation!
    out.push(("deviceName", JsonValue::Array(vec![obj(vec![("name", s(dname))])])));

    if let Some(mn) = res.get("modelNumber") {
        out.push((
            "modelNumber",
            s(check_non_empty_str(mn, "invalid Device.modelNumber")?),
        ));
    }

    Ok(obj(out))
}

struct ParsedSummaryBundle {
    start_ts: String,
    end_ts: String,
    metrics: SummaryMetrics,
    all_have_derived_tag: bool,
    any_has_derived_tag: bool,
}

fn parse_effective_period(res: &JsonValue) -> Result<(String, String, ParsedTs, ParsedTs)> {
    let ep = res
        .get("effectivePeriod")
        .ok_or(EngineError::Malformed("summary Observation missing effectivePeriod"))?;
    check_allowed_keys(ep, &["start", "end"], "invalid summary effectivePeriod")?;
    let st_raw = check_non_empty_str(
        ep.get("start")
            .ok_or(EngineError::Malformed("effectivePeriod missing start"))?,
        "invalid effectivePeriod.start",
    )?;
    let en_raw = check_non_empty_str(
        ep.get("end")
            .ok_or(EngineError::Malformed("effectivePeriod missing end"))?,
        "invalid effectivePeriod.end",
    )?;
    let p_st = parse_fhir_datetime(st_raw)
        .ok_or(EngineError::Malformed("invalid effectivePeriod.start dateTime"))?;
    let p_en = parse_fhir_datetime(en_raw)
        .ok_or(EngineError::Malformed("invalid effectivePeriod.end dateTime"))?;
    if p_st.offset_min != p_en.offset_min || p_en.utc_secs < p_st.utc_secs {
        return Err(EngineError::Malformed("invalid effectivePeriod range or offset mismatch"));
    }
    Ok((canonicalize_ts(st_raw), canonicalize_ts(en_raw), p_st, p_en))
}

fn validate_summary_set(
    summary_entries: &[(Option<&str>, &JsonValue)],
    pat_full_url: Option<&str>,
    pat_id: Option<&str>,
) -> Result<ParsedSummaryBundle> {
    if summary_entries.len() != 7 {
        return Err(EngineError::Malformed(
            "closed CGM summary requires all 7 ATTD summary Observations",
        ));
    }

    let mut panel_members: Option<Vec<String>> = None;
    let mut member_refs: Vec<(Option<&str>, Option<&str>)> = Vec::new();

    let mut mean_tenths: Option<u64> = None;
    let mut vlow_tenths: Option<u64> = None;
    let mut low_tenths: Option<u64> = None;
    let mut targ_tenths: Option<u64> = None;
    let mut high_tenths: Option<u64> = None;
    let mut vhigh_tenths: Option<u64> = None;
    let mut gmi_tenths: Option<u64> = None;
    let mut cv_tenths: Option<u64> = None;
    let mut days_of_wear: Option<u32> = None;
    let mut active_tenths: Option<u64> = None;

    let mut shared_period: Option<(String, String)> = None;
    let mut all_derived = true;
    let mut any_derived = false;

    for &(full_url, res) in summary_entries {
        if res.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("summary Observation status must be final"));
        }
        validate_lab_category(res.get("category"))?;
        let subj = res
            .get("subject")
            .ok_or(EngineError::Malformed("summary Observation missing subject"))?;
        check_ref_matches(subj, pat_full_url, "Patient", pat_id, "summary dangling subject")?;

        let (st, en, _, _) = parse_effective_period(res)?;
        if let Some((ref s0, ref e0)) = shared_period {
            if *s0 != st || *e0 != en {
                return Err(EngineError::Malformed("summary Observations have mismatched effectivePeriod"));
            }
        } else {
            shared_period = Some((st, en));
        }

        let code = extract_single_loinc(res.get("code"))?;
        let expected_prof = match code {
            "107931-8" => PROF_SUMMARY,
            "97507-8" => PROF_MEAN,
            "106793-3" => PROF_TIR,
            "97506-0" => PROF_GMI,
            "104638-2" => PROF_CV,
            "104636-6" => PROF_DAYS,
            "104637-4" => PROF_ACTIVE,
            _ => return Err(EngineError::Malformed("unexpected summary LOINC code")),
        };
        let is_derived = validate_closed_meta(res.get("meta"), expected_prof, true)?;
        all_derived &= is_derived;
        any_derived |= is_derived;

        match code {
            "107931-8" => {
                check_allowed_keys(
                    res,
                    &[
                        "resourceType",
                        "id",
                        "meta",
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectivePeriod",
                        "hasMember",
                    ],
                    "unsupported field in cgm-summary panel",
                )?;
                if panel_members.is_some() {
                    return Err(EngineError::Malformed("duplicate cgm-summary panel"));
                }
                let hm = res
                    .get("hasMember")
                    .and_then(|v| v.as_array())
                    .ok_or(EngineError::Malformed("cgm-summary missing hasMember"))?;
                if hm.len() != 6 {
                    return Err(EngineError::Malformed("cgm-summary must have 6 hasMember refs"));
                }
                let mut refs = Vec::with_capacity(6);
                for item in hm {
                    check_allowed_keys(item, &["reference"], "invalid hasMember reference")?;
                    let r = check_non_empty_str(
                        item.get("reference")
                            .ok_or(EngineError::Malformed("hasMember missing reference"))?,
                        "invalid hasMember.reference",
                    )?;
                    refs.push(String::from(r));
                }
                panel_members = Some(refs);
            }
            "106793-3" => {
                check_allowed_keys(
                    res,
                    &[
                        "resourceType",
                        "id",
                        "meta",
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectivePeriod",
                        "component",
                    ],
                    "unsupported field in times-in-ranges",
                )?;
                member_refs.push((full_url, res.get("id").and_then(|v| v.as_str())));
                let comps = res
                    .get("component")
                    .and_then(|v| v.as_array())
                    .ok_or(EngineError::Malformed("times-in-ranges missing component"))?;
                if comps.len() != 5 {
                    return Err(EngineError::Malformed("times-in-ranges must have 5 components"));
                }
                for comp in comps {
                    check_allowed_keys(
                        comp,
                        &["code", "valueQuantity"],
                        "invalid TIR component",
                    )?;
                    let ccode = extract_single_loinc(comp.get("code"))?;
                    let vq = comp
                        .get("valueQuantity")
                        .ok_or(EngineError::Malformed("TIR component missing valueQuantity"))?;
                    validate_qty_unit(vq, &["%"], "%", "invalid TIR valueQuantity")?;
                    let vstr = vq
                        .get("value")
                        .and_then(|v| v.as_number_str())
                        .ok_or(EngineError::Malformed("TIR value must be number"))?;
                    let tenths = parse_tenths_str(vstr)
                        .ok_or(EngineError::Malformed("TIR value out of tenths range"))?;
                    if tenths > 1000 {
                        return Err(EngineError::Malformed("TIR percentage > 100%"));
                    }
                    let slot = match ccode {
                        "104642-4" => &mut vlow_tenths,
                        "104641-6" => &mut low_tenths,
                        "97510-2" => &mut targ_tenths,
                        "104640-8" => &mut high_tenths,
                        "104639-0" => &mut vhigh_tenths,
                        _ => return Err(EngineError::Malformed("unexpected TIR component LOINC")),
                    };
                    if slot.is_some() {
                        return Err(EngineError::Malformed("duplicate TIR component LOINC"));
                    }
                    *slot = Some(tenths);
                }
            }
            "97507-8" | "97506-0" | "104638-2" | "104636-6" | "104637-4" => {
                check_allowed_keys(
                    res,
                    &[
                        "resourceType",
                        "id",
                        "meta",
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectivePeriod",
                        "valueQuantity",
                    ],
                    "unsupported field in summary metric Observation",
                )?;
                member_refs.push((full_url, res.get("id").and_then(|v| v.as_str())));
                let vq = res
                    .get("valueQuantity")
                    .ok_or(EngineError::Malformed("summary metric missing valueQuantity"))?;
                let vstr = vq
                    .get("value")
                    .and_then(|v| v.as_number_str())
                    .ok_or(EngineError::Malformed("summary metric value must be number"))?;
                match code {
                    "97507-8" => {
                        validate_qty_unit(vq, &["mg/dl", "mg/dL"], "mg/dL", "invalid mean unit")?;
                        let t = parse_tenths_str(vstr)
                            .ok_or(EngineError::Malformed("invalid mean glucose value"))?;
                        if mean_tenths.replace(t).is_some() {
                            return Err(EngineError::Malformed("duplicate mean glucose summary"));
                        }
                    }
                    "97506-0" => {
                        validate_qty_unit(vq, &["%"], "%", "invalid GMI unit")?;
                        let t = parse_tenths_str(vstr)
                            .ok_or(EngineError::Malformed("invalid GMI value"))?;
                        if gmi_tenths.replace(t).is_some() {
                            return Err(EngineError::Malformed("duplicate GMI summary"));
                        }
                    }
                    "104638-2" => {
                        validate_qty_unit(vq, &["%"], "%", "invalid CV unit")?;
                        let t = parse_tenths_str(vstr)
                            .ok_or(EngineError::Malformed("invalid CV value"))?;
                        if cv_tenths.replace(t).is_some() {
                            return Err(EngineError::Malformed("duplicate CV summary"));
                        }
                    }
                    "104636-6" => {
                        validate_qty_unit(vq, &["days", "d"], "d", "invalid days-of-wear unit")?;
                        let d = vq
                            .get("value")
                            .and_then(|v| v.as_exact_i64())
                            .ok_or(EngineError::Malformed("days-of-wear must be integer"))?;
                        if !(0..=366).contains(&d) {
                            return Err(EngineError::Malformed("days-of-wear out of bounds"));
                        }
                        if days_of_wear.replace(d as u32).is_some() {
                            return Err(EngineError::Malformed("duplicate days-of-wear summary"));
                        }
                    }
                    "104637-4" => {
                        validate_qty_unit(vq, &["%"], "%", "invalid active pct unit")?;
                        let t = parse_tenths_str(vstr)
                            .ok_or(EngineError::Malformed("invalid active pct value"))?;
                        if t > 1000 {
                            return Err(EngineError::Malformed("active percentage > 100%"));
                        }
                        if active_tenths.replace(t).is_some() {
                            return Err(EngineError::Malformed("duplicate active pct summary"));
                        }
                    }
                    _ => unreachable!(),
                }
            }
            _ => unreachable!(),
        }
    }

    // Verify all 6 hasMember references resolve to the 6 member Observations
    let Some(pm) = panel_members else {
        return Err(EngineError::Malformed("missing cgm-summary panel"));
    };
    if member_refs.len() != 6 {
        return Err(EngineError::Malformed("expected 6 summary member Observations"));
    }
    let mut matched = [false; 6];
    for r in &pm {
        let mut found_idx = None;
        for (idx, &(fu, id)) in member_refs.iter().enumerate() {
            if fu == Some(r.as_str()) {
                found_idx = Some(idx);
                break;
            }
            if let Some(id_s) = id {
                if let Some(rest) = r.strip_prefix("Observation/") {
                    if rest == id_s {
                        found_idx = Some(idx);
                        break;
                    }
                }
            }
        }
        let Some(mi) = found_idx else {
            return Err(EngineError::Malformed("dangling cgm-summary hasMember reference"));
        };
        if matched[mi] {
            return Err(EngineError::Malformed("duplicate cgm-summary hasMember reference"));
        }
        matched[mi] = true;
    }

    let (start_ts, end_ts) = shared_period.ok_or(EngineError::Malformed("missing summary period"))?;
    let metrics = SummaryMetrics {
        mean_tenths: mean_tenths.ok_or(EngineError::Malformed("missing mean glucose"))?,
        very_low_tenths: vlow_tenths.ok_or(EngineError::Malformed("missing very low TIR"))?,
        low_tenths: low_tenths.ok_or(EngineError::Malformed("missing low TIR"))?,
        target_tenths: targ_tenths.ok_or(EngineError::Malformed("missing target TIR"))?,
        high_tenths: high_tenths.ok_or(EngineError::Malformed("missing high TIR"))?,
        very_high_tenths: vhigh_tenths.ok_or(EngineError::Malformed("missing very high TIR"))?,
        gmi_tenths: gmi_tenths.ok_or(EngineError::Malformed("missing GMI"))?,
        cv_tenths: cv_tenths.ok_or(EngineError::Malformed("missing CV"))?,
        days_of_wear: days_of_wear.ok_or(EngineError::Malformed("missing days of wear"))?,
        active_tenths: active_tenths.ok_or(EngineError::Malformed("missing active pct"))?,
    };

    Ok(ParsedSummaryBundle {
        start_ts,
        end_ts,
        metrics,
        all_have_derived_tag: all_derived,
        any_has_derived_tag: any_derived,
    })
}

fn build_summary_entries(
    m: &SummaryMetrics,
    start_ts: &str,
    end_ts: &str,
    start_idx: usize,
    emit_derived_tag: bool,
) -> Vec<JsonValue> {
    let ep = obj(vec![("start", s(start_ts)), ("end", s(end_ts))]);
    let mk_obs = |idx: usize,
                  id: &str,
                  prof: &str,
                  code: &str,
                  display: &str,
                  extra_key: &str,
                  extra_val: JsonValue| {
        let mut meta_fields = vec![("profile", JsonValue::Array(vec![s(prof)]))];
        if emit_derived_tag {
            meta_fields.push(("tag", make_derived_tag()));
        }
        let res = obj(vec![
            ("resourceType", s("Observation")),
            ("id", s(id)),
            ("meta", obj(meta_fields)),
            ("status", s("final")),
            ("category", make_lab_category()),
            (
                "code",
                obj(vec![(
                    "coding",
                    JsonValue::Array(vec![obj(vec![
                        ("system", s(SYS_LOINC)),
                        ("code", s(code)),
                        ("display", s(display)),
                    ])]),
                )]),
            ),
            ("subject", obj(vec![("reference", s("resource:0"))])),
            ("effectivePeriod", ep.clone()),
            (extra_key, extra_val),
        ]);
        obj(vec![
            ("fullUrl", s(&format!("resource:{idx}"))),
            ("resource", res),
        ])
    };

    let pct_comp = |code: &str, display: &str, tenths: u64| {
        obj(vec![
            (
                "code",
                obj(vec![(
                    "coding",
                    JsonValue::Array(vec![obj(vec![
                        ("system", s(SYS_LOINC)),
                        ("code", s(code)),
                        ("display", s(display)),
                    ])]),
                )]),
            ),
            (
                "valueQuantity",
                obj(vec![
                    ("value", JsonValue::Number(format_tenths(tenths))),
                    ("unit", s("%")),
                    ("system", s(SYS_UCUM)),
                    ("code", s("%")),
                ]),
            ),
        ])
    };

    let members: Vec<JsonValue> = (1..=6)
        .map(|k| obj(vec![("reference", s(&format!("resource:{}", start_idx + k)))]))
        .collect();

    vec![
        mk_obs(
            start_idx,
            "cgm-summary",
            PROF_SUMMARY,
            "107931-8",
            "Continuous glucose monitoring summary panel - Reporting Period",
            "hasMember",
            JsonValue::Array(members),
        ),
        mk_obs(
            start_idx + 1,
            "mean-glucose-mass-per-volume",
            PROF_MEAN,
            "97507-8",
            "Average glucose [Mass/volume] in Interstitial fluid during Reporting Period",
            "valueQuantity",
            obj(vec![
                ("value", JsonValue::Number(format_tenths(m.mean_tenths))),
                ("unit", s("mg/dl")),
                ("system", s(SYS_UCUM)),
                ("code", s("mg/dL")),
            ]),
        ),
        mk_obs(
            start_idx + 2,
            "times-in-ranges",
            PROF_TIR,
            "106793-3",
            "Continuous glucose monitoring time in ranges panel",
            "component",
            JsonValue::Array(vec![
                pct_comp(
                    "104642-4",
                    "Time below range, very low in Reporting Period Interstitial fluid by calculation",
                    m.very_low_tenths,
                ),
                pct_comp(
                    "104641-6",
                    "Time below range, low in Reporting Period Interstitial fluid by calculation",
                    m.low_tenths,
                ),
                pct_comp(
                    "97510-2",
                    "Glucose measurements in range out of Total glucose measurements during reporting period",
                    m.target_tenths,
                ),
                pct_comp(
                    "104640-8",
                    "Time above range, high in Reporting Period Interstitial fluid by calculation",
                    m.high_tenths,
                ),
                pct_comp(
                    "104639-0",
                    "Time above range, very high in Reporting Period Interstitial fluid by calculation",
                    m.very_high_tenths,
                ),
            ]),
        ),
        mk_obs(
            start_idx + 3,
            "gmi",
            PROF_GMI,
            "97506-0",
            "Glucose management indicator",
            "valueQuantity",
            obj(vec![
                ("value", JsonValue::Number(format_tenths(m.gmi_tenths))),
                ("unit", s("%")),
                ("system", s(SYS_UCUM)),
                ("code", s("%")),
            ]),
        ),
        mk_obs(
            start_idx + 4,
            "cv",
            PROF_CV,
            "104638-2",
            "Glucose standard deviation/Glucose mean in Reporting Period Interstitial fluid by calculation",
            "valueQuantity",
            obj(vec![
                ("value", JsonValue::Number(format_tenths(m.cv_tenths))),
                ("unit", s("%")),
                ("system", s(SYS_UCUM)),
                ("code", s("%")),
            ]),
        ),
        mk_obs(
            start_idx + 5,
            "days-of-wear",
            PROF_DAYS,
            "104636-6",
            "Days continuous glucose monitor device worn [#] Reporting Period Estimated",
            "valueQuantity",
            obj(vec![
                ("value", JsonValue::Number(format!("{}", m.days_of_wear))),
                ("unit", s("days")),
                ("system", s(SYS_UCUM)),
                ("code", s("d")),
            ]),
        ),
        mk_obs(
            start_idx + 6,
            "sensor-active-percentage",
            PROF_ACTIVE,
            "104637-4",
            "Percentage of time continuous glucose monitor device worn Reporting Period Calculated",
            "valueQuantity",
            obj(vec![
                ("value", JsonValue::Number(format_tenths(m.active_tenths))),
                ("unit", s("%")),
                ("system", s(SYS_UCUM)),
                ("code", s("%")),
            ]),
        ),
    ]
}

fn strip_closed_cgm_bundle(bundle: &JsonValue) -> Result<JsonValue> {
    check_allowed_keys(
        bundle,
        &["resourceType", "meta", "identifier", "type", "timestamp", "entry"],
        "unsupported field in closed shc2-cgm-agp-bundle",
    )?;
    validate_closed_meta(bundle.get("meta"), PROF_BUNDLE, false)?;
    if bundle.get("type").and_then(|v| v.as_str()) != Some("collection") {
        return Err(EngineError::Malformed("closed CGM Bundle.type must be collection"));
    }

    let mut b_out: Vec<(&str, JsonValue)> = vec![("resourceType", s("Bundle"))];
    if let Some(id_val) = bundle.get("identifier") {
        b_out.push(("identifier", validate_identifier(id_val)?));
    }
    if let Some(ts_val) = bundle.get("timestamp") {
        let ts_s = check_non_empty_str(ts_val, "invalid Bundle.timestamp")?;
        if parse_fhir_datetime(ts_s).is_none() {
            return Err(EngineError::Malformed("invalid Bundle.timestamp dateTime"));
        }
        b_out.push(("timestamp", s(ts_s)));
    }

    let entries = bundle
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("closed CGM Bundle requires entry array"))?;

    // Pass 1: Locate single Patient and optional Device, reject unsupported resources
    let mut pat_entry: Option<(Option<&str>, &JsonValue)> = None;
    let mut dev_entry: Option<(Option<&str>, &JsonValue)> = None;
    let mut obs_entries: Vec<(Option<&str>, &JsonValue)> = Vec::new();

    for e in entries {
        check_allowed_keys(e, &["fullUrl", "resource"], "unsupported field in Bundle.entry")?;
        let fu = match e.get("fullUrl") {
            Some(v) => Some(check_non_empty_str(v, "invalid entry.fullUrl")?),
            None => None,
        };
        let res = e
            .get("resource")
            .ok_or(EngineError::Malformed("Bundle.entry missing resource"))?;
        let rt = res
            .get("resourceType")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("resource missing resourceType"))?;
        match rt {
            "Patient" => {
                if pat_entry.is_some() {
                    return Err(EngineError::Malformed("closed CGM bundle allows at most 1 Patient"));
                }
                pat_entry = Some((fu, res));
            }
            "Device" => {
                if dev_entry.is_some() {
                    return Err(EngineError::Malformed("closed CGM bundle allows at most 1 Device"));
                }
                dev_entry = Some((fu, res));
            }
            "Observation" => obs_entries.push((fu, res)),
            _ => {
                return Err(EngineError::Malformed(
                    "unsupported resourceType in closed shc2-cgm-agp-bundle",
                ));
            }
        }
    }

    let Some((pat_fu, pat_res)) = pat_entry else {
        return Err(EngineError::Malformed("closed CGM bundle requires 1 Patient"));
    };
    let pat_id = pat_res.get("id").and_then(|v| v.as_str());
    let lean_pat = validate_and_canonicalize_patient(pat_res)?;

    let (dev_fu, dev_id, lean_dev) = if let Some((dfu, dres)) = dev_entry {
        let did = dres.get("id").and_then(|v| v.as_str());
        (dfu, did, Some(validate_and_canonicalize_device(dres)?))
    } else {
        (None, None, None)
    };

    // Pass 2: Partition Observations into raw 99504-3 readings vs ATTD summaries
    let mut raw_readings: Vec<(ParsedTs, String, u64)> = Vec::new();
    let mut summary_obs: Vec<(Option<&str>, &JsonValue)> = Vec::new();
    let mut expected_offset: Option<i16> = None;

    for &(fu, res) in &obs_entries {
        let code = extract_single_loinc(res.get("code"))?;
        if code == "99504-3" {
            if raw_readings.len() >= MAX_CLOSED_READINGS {
                return Err(EngineError::Limit(
                    "closed CGM bundle exceeds 16,384 readings limit",
                ));
            }
            check_allowed_keys(
                res,
                &[
                    "resourceType",
                    "id",
                    "meta",
                    "status",
                    "category",
                    "code",
                    "subject",
                    "device",
                    "effectiveDateTime",
                    "valueQuantity",
                ],
                "unsupported field in closed CGM sensor reading",
            )?;
            validate_closed_meta(res.get("meta"), PROF_READING, false)?;
            if res.get("status").and_then(|v| v.as_str()) != Some("final") {
                return Err(EngineError::Malformed("CGM reading status must be final"));
            }
            validate_lab_category(res.get("category"))?;
            let subj = res
                .get("subject")
                .ok_or(EngineError::Malformed("CGM reading missing subject"))?;
            check_ref_matches(subj, pat_fu, "Patient", pat_id, "dangling reading subject")?;

            if let Some(dref) = res.get("device") {
                if lean_dev.is_none() {
                    return Err(EngineError::Malformed("dangling reading device reference"));
                }
                check_ref_matches(dref, dev_fu, "Device", dev_id, "dangling reading device")?;
            }

            let ts_raw = check_non_empty_str(
                res.get("effectiveDateTime")
                    .ok_or(EngineError::Malformed("CGM reading missing effectiveDateTime"))?,
                "invalid reading effectiveDateTime",
            )?;
            let pts = parse_fhir_datetime(ts_raw)
                .ok_or(EngineError::Malformed("invalid reading effectiveDateTime"))?;
            if let Some(off) = expected_offset {
                if pts.offset_min != off {
                    return Err(EngineError::Malformed("mixed UTC offsets in closed CGM readings"));
                }
            } else {
                expected_offset = Some(pts.offset_min);
            }
            if let Some(prev) = raw_readings.last() {
                if pts.utc_secs <= prev.0.utc_secs {
                    return Err(EngineError::Malformed(
                        "closed CGM reading timestamps must be strictly increasing",
                    ));
                }
            }

            let vq = res
                .get("valueQuantity")
                .ok_or(EngineError::Malformed("CGM reading missing valueQuantity"))?;
            validate_qty_unit(vq, &["mg/dl", "mg/dL"], "mg/dL", "invalid CGM reading unit")?;
            let val = vq
                .get("value")
                .and_then(|v| v.as_exact_i64())
                .ok_or(EngineError::Malformed("CGM reading mg/dL must be exact integer"))?;
            if !(20..=600).contains(&val) {
                return Err(EngineError::Malformed("CGM reading mg/dL out of 20..=600 range"));
            }
            raw_readings.push((pts, canonicalize_ts(ts_raw), val as u64));
        } else if matches!(
            code,
            "107931-8" | "97507-8" | "106793-3" | "97506-0" | "104638-2" | "104636-6" | "104637-4"
        ) {
            summary_obs.push((fu, res));
        } else {
            return Err(EngineError::Malformed(
                "unsupported Observation LOINC code in closed shc2-cgm-agp-bundle",
            ));
        }
    }

    let mut lean_entries: Vec<JsonValue> = Vec::with_capacity(2 + raw_readings.len().max(1));
    lean_entries.push(obj(vec![("resource", lean_pat)]));
    if let Some(ld) = lean_dev {
        lean_entries.push(obj(vec![("resource", ld)]));
    }

    if !raw_readings.is_empty() {
        // Verify optional 7 codec-derived ATTD summaries if present
        if !summary_obs.is_empty() {
            let parsed_sum = validate_summary_set(&summary_obs, pat_fu, pat_id)?;
            if !parsed_sum.all_have_derived_tag {
                return Err(EngineError::Malformed(
                    "AGP summary Observations alongside raw readings must carry codec-derived tag",
                ));
            }
            let pairs: Vec<(ParsedTs, u64)> = raw_readings.iter().map(|r| (r.0, r.2)).collect();
            let computed = compute_summary(&pairs);
            let want_start = &raw_readings[0].1;
            let want_end = &raw_readings[raw_readings.len() - 1].1;
            if parsed_sum.metrics != computed
                || parsed_sum.start_ts != *want_start
                || parsed_sum.end_ts != *want_end
            {
                return Err(EngineError::Malformed(
                    "tampered codec-derived AGP summary does not match raw CGM readings",
                ));
            }
        }

        // Emit ultra-lean raw reading entries (NO fullUrl, id, meta, status, category, code, subject, device, unit!)
        for (_, ts_canon, mgdl) in raw_readings {
            lean_entries.push(obj(vec![(
                "resource",
                obj(vec![
                    ("resourceType", s("Observation")),
                    ("effectiveDateTime", s(&ts_canon)),
                    (
                        "valueQuantity",
                        obj(vec![("value", JsonValue::Number(format!("{mgdl}")))]),
                    ),
                ]),
            )]));
        }
    } else {
        // Summary-only mode: 0 raw readings + 7 non-derived summary Observations
        if summary_obs.is_empty() {
            return Err(EngineError::Malformed(
                "closed CGM bundle must contain raw readings or a 7-metric summary",
            ));
        }
        let parsed_sum = validate_summary_set(&summary_obs, pat_fu, pat_id)?;
        if parsed_sum.any_has_derived_tag {
            return Err(EngineError::Malformed(
                "summary-only closed CGM bundle must not carry codec-derived tag",
            ));
        }
        let m = parsed_sum.metrics;
        let data = format!(
            "{} {} {} {} {} {} {} {} {} {}",
            m.mean_tenths,
            m.very_low_tenths,
            m.low_tenths,
            m.target_tenths,
            m.high_tenths,
            m.very_high_tenths,
            m.gmi_tenths,
            m.cv_tenths,
            m.days_of_wear,
            m.active_tenths
        );
        lean_entries.push(obj(vec![(
            "resource",
            obj(vec![
                ("resourceType", s("Observation")),
                (
                    "effectivePeriod",
                    obj(vec![
                        ("start", s(&parsed_sum.start_ts)),
                        ("end", s(&parsed_sum.end_ts)),
                    ]),
                ),
                ("valueSampledData", obj(vec![("data", s(&data))])),
            ]),
        )]));
    }

    b_out.push(("entry", JsonValue::Array(lean_entries)));
    Ok(obj(b_out))
}

fn hydrate_closed_cgm_bundle(lean: &JsonValue) -> Result<JsonValue> {
    let entries = lean
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("lean closed CGM bundle missing entry"))?;
    if entries.len() < 2 {
        return Err(EngineError::Malformed("lean closed CGM bundle too short"));
    }

    // Entry 0: Patient
    let mut pat_fields: Vec<(&str, JsonValue)> = vec![
        ("resourceType", s("Patient")),
        ("id", s("0")),
        ("meta", obj(vec![("profile", JsonValue::Array(vec![s(PROF_PATIENT)]))])),
    ];
    let pat_src = entries[0]
        .get("resource")
        .ok_or(EngineError::Malformed("missing lean Patient resource"))?;
    if pat_src.get("resourceType").and_then(|v| v.as_str()) != Some("Patient") {
        return Err(EngineError::Malformed("entry 0 must be Patient"));
    }
    for k in ["identifier", "name", "gender", "birthDate"] {
        if let Some(v) = pat_src.get(k) {
            pat_fields.push((k, v.clone()));
        }
    }

    let mut out_entries: Vec<JsonValue> = Vec::new();
    out_entries.push(obj(vec![
        ("fullUrl", s("resource:0")),
        ("resource", obj(pat_fields)),
    ]));

    // Optional Entry 1: Device
    let has_device = entries
        .get(1)
        .and_then(|e| e.get("resource"))
        .and_then(|r| r.get("resourceType"))
        .and_then(|v| v.as_str())
        == Some("Device");

    let obs_start = if has_device {
        let dev_src = entries[1].get("resource").unwrap();
        let mut dev_fields: Vec<(&str, JsonValue)> = vec![
            ("resourceType", s("Device")),
            ("id", s("1")),
            ("meta", obj(vec![("profile", JsonValue::Array(vec![s(PROF_DEVICE)]))])),
        ];
        for k in ["identifier", "udiCarrier", "manufacturer", "serialNumber"] {
            if let Some(v) = dev_src.get(k) {
                dev_fields.push((k, v.clone()));
            }
        }
        if let Some(dns) = dev_src.get("deviceName").and_then(|v| v.as_array()) {
            let mut hydrated_dns = Vec::with_capacity(dns.len());
            for dn in dns {
                let mut dn_copy = dn.clone();
                if dn_copy.get("type").is_none() {
                    dn_copy.obj_set(String::from("type"), s("user-friendly-name"));
                }
                hydrated_dns.push(dn_copy);
            }
            dev_fields.push(("deviceName", JsonValue::Array(hydrated_dns)));
        }
        if let Some(mn) = dev_src.get("modelNumber") {
            dev_fields.push(("modelNumber", mn.clone()));
        }
        out_entries.push(obj(vec![
            ("fullUrl", s("resource:1")),
            ("resource", obj(dev_fields)),
        ]));
        2
    } else {
        1
    };

    if obs_start >= entries.len() {
        return Err(EngineError::Malformed("lean closed CGM bundle has no Observations"));
    }

    let first_obs = entries[obs_start]
        .get("resource")
        .ok_or(EngineError::Malformed("missing lean Observation resource"))?;

    // Check summary-only carrier vs raw readings
    if let Some(sd_data) = first_obs
        .get("valueSampledData")
        .and_then(|sd| sd.get("data"))
        .and_then(|d| d.as_str())
    {
        if entries.len() != obs_start + 1 {
            return Err(EngineError::Malformed("invalid summary-only lean entry count"));
        }
        let ep = first_obs
            .get("effectivePeriod")
            .ok_or(EngineError::Malformed("summary-only missing effectivePeriod"))?;
        let start_ts = ep
            .get("start")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("summary-only missing period start"))?;
        let end_ts = ep
            .get("end")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("summary-only missing period end"))?;
        let nums: Vec<u64> = sd_data
            .split(' ')
            .map(|tok| tok.parse::<u64>())
            .collect::<core::result::Result<Vec<_>, _>>()
            .map_err(|_| EngineError::Malformed("invalid summary-only data ints"))?;
        if nums.len() != 10 {
            return Err(EngineError::Malformed("summary-only requires 10 metric ints"));
        }
        let metrics = SummaryMetrics {
            mean_tenths: nums[0],
            very_low_tenths: nums[1],
            low_tenths: nums[2],
            target_tenths: nums[3],
            high_tenths: nums[4],
            very_high_tenths: nums[5],
            gmi_tenths: nums[6],
            cv_tenths: nums[7],
            days_of_wear: nums[8] as u32,
            active_tenths: nums[9],
        };
        let sum_entries = build_summary_entries(&metrics, start_ts, end_ts, obs_start, false);
        out_entries.extend(sum_entries);
    } else {
        // Raw readings -> synthesize 7 codec-derived summaries + hydrate all readings!
        let reading_count = entries.len() - obs_start;
        let mut parsed_readings: Vec<(ParsedTs, String, u64)> = Vec::with_capacity(reading_count);
        for e in &entries[obs_start..] {
            let r = e
                .get("resource")
                .ok_or(EngineError::Malformed("missing lean reading resource"))?;
            let ts = r
                .get("effectiveDateTime")
                .and_then(|v| v.as_str())
                .ok_or(EngineError::Malformed("missing lean reading effectiveDateTime"))?;
            let pts = parse_fhir_datetime(ts)
                .ok_or(EngineError::Malformed("invalid lean reading dateTime"))?;
            let val = r
                .get("valueQuantity")
                .and_then(|vq| vq.get("value"))
                .and_then(|v| v.as_exact_i64())
                .ok_or(EngineError::Malformed("missing lean reading value"))?;
            if !(20..=600).contains(&val) {
                return Err(EngineError::Malformed("lean reading mg/dL out of bounds"));
            }
            parsed_readings.push((pts, String::from(ts), val as u64));
        }

        let pairs: Vec<(ParsedTs, u64)> = parsed_readings.iter().map(|r| (r.0, r.2)).collect();
        let metrics = compute_summary(&pairs);
        let start_ts = &parsed_readings[0].1;
        let end_ts = &parsed_readings[parsed_readings.len() - 1].1;
        let sum_entries = build_summary_entries(&metrics, start_ts, end_ts, obs_start, true);
        out_entries.extend(sum_entries);

        let reading_base = obs_start + 7;
        for (idx, (_, ts, mgdl)) in parsed_readings.into_iter().enumerate() {
            let mut r_fields: Vec<(&str, JsonValue)> = vec![
                ("resourceType", s("Observation")),
                ("id", s(&format!("g-{idx}"))),
                ("meta", obj(vec![("profile", JsonValue::Array(vec![s(PROF_READING)]))])),
                ("status", s("final")),
                ("category", make_lab_category()),
                ("code", make_exact_cgm_reading_code()),
                ("subject", obj(vec![("reference", s("resource:0"))])),
            ];
            if has_device {
                r_fields.push(("device", obj(vec![("reference", s("resource:1"))])));
            }
            r_fields.push(("effectiveDateTime", s(&ts)));
            r_fields.push((
                "valueQuantity",
                obj(vec![
                    ("value", JsonValue::Number(format!("{mgdl}"))),
                    ("unit", s("mg/dl")),
                    ("system", s(SYS_UCUM)),
                    ("code", s("mg/dL")),
                ]),
            ));
            out_entries.push(obj(vec![
                ("fullUrl", s(&format!("resource:{}", reading_base + idx))),
                ("resource", obj(r_fields)),
            ]));
        }
    }

    let mut b_out: Vec<(&str, JsonValue)> = vec![
        ("resourceType", s("Bundle")),
        ("meta", obj(vec![("profile", JsonValue::Array(vec![s(PROF_BUNDLE)]))])),
    ];
    if let Some(id_val) = lean.get("identifier") {
        b_out.push(("identifier", id_val.clone()));
    }
    b_out.push(("type", s("collection")));
    if let Some(ts_val) = lean.get("timestamp") {
        b_out.push(("timestamp", ts_val.clone()));
    }
    b_out.push(("entry", JsonValue::Array(out_entries)));
    Ok(obj(b_out))
}

fn strip_open_world_cgm_bundle(bundle: &JsonValue) -> Result<JsonValue> {
    let mut b = bundle.clone();
    // Ensure `Bundle.type` is ALWAYS present in open-world lean form so hydrate()
    // unambiguously distinguishes open-world from closed-profile (which deletes `type`).
    match b.get("type").and_then(|v| v.as_str()) {
        None => {
            b.obj_set(String::from("type"), s(SENTINEL_ABSENT_TYPE));
        }
        Some(t) if t.starts_with(SENTINEL_ABSENT_TYPE) => {
            let escaped = format!("{t}!");
            b.obj_set(String::from("type"), s(&escaped));
        }
        _ => {}
    }

    // Strip ONLY exact `99504-3` default `code` matches (100% bijective; leaves 41653-7, 2339-0, etc. untouched!)
    if let Some(entries) = b.get_mut("entry").and_then(|v| v.as_array_mut()) {
        for e in entries.iter_mut() {
            let Some(r) = e.get_mut("resource") else {
                continue;
            };
            if r.get("resourceType").and_then(|v| v.as_str()) != Some("Observation") {
                continue;
            }
            match r.get("code") {
                Some(code_val) if is_exact_cgm_reading_code(code_val) => {
                    r.obj_remove("code");
                }
                None => {
                    r.obj_set(
                        String::from("code"),
                        obj(vec![("text", s(SENTINEL_MISSING_CODE))]),
                    );
                }
                Some(code_val) => {
                    // Escape hypothetical collision with SENTINEL_MISSING_CODE
                    if let Some(entries_c) = code_val.as_object() {
                        if entries_c.len() == 1 && entries_c[0].0 == "text" {
                            if let Some(txt) = entries_c[0].1.as_str() {
                                if txt.starts_with(SENTINEL_MISSING_CODE) {
                                    let escaped = format!("{txt}!");
                                    r.obj_set(
                                        String::from("code"),
                                        obj(vec![("text", s(&escaped))]),
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(b)
}

fn hydrate_open_world_cgm_bundle(lean: &JsonValue) -> Result<JsonValue> {
    let mut b = lean.clone();
    if let Some(t) = b.get("type").and_then(|v| v.as_str()) {
        if t == SENTINEL_ABSENT_TYPE {
            b.obj_remove("type");
        } else if let Some(unescaped) = t.strip_suffix('!') {
            if unescaped.starts_with(SENTINEL_ABSENT_TYPE) {
                let u = String::from(unescaped);
                b.obj_set(String::from("type"), JsonValue::String(u));
            }
        }
    }

    if let Some(entries) = b.get_mut("entry").and_then(|v| v.as_array_mut()) {
        for e in entries.iter_mut() {
            let Some(r) = e.get_mut("resource") else {
                continue;
            };
            if r.get("resourceType").and_then(|v| v.as_str()) != Some("Observation") {
                continue;
            }
            match r.get("code") {
                None => {
                    r.obj_set(String::from("code"), make_exact_cgm_reading_code());
                }
                Some(code_val) => {
                    if let Some(entries_c) = code_val.as_object() {
                        if entries_c.len() == 1 && entries_c[0].0 == "text" {
                            if let Some(txt) = entries_c[0].1.as_str() {
                                if txt == SENTINEL_MISSING_CODE {
                                    r.obj_remove("code");
                                } else if let Some(unescaped) = txt.strip_suffix('!') {
                                    if unescaped.starts_with(SENTINEL_MISSING_CODE) {
                                        let u = String::from(unescaped);
                                        r.obj_set(
                                            String::from("code"),
                                            obj(vec![("text", JsonValue::String(u))]),
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    Ok(b)
}

impl InvariantHook for CgmInvariantHook {
    fn id(&self) -> &'static str {
        "cgm-agp-invariants-v3"
    }

    fn strip(&self, bundle: &JsonValue) -> Result<JsonValue> {
        if has_shc2_cgm_bundle_profile(bundle) {
            strip_closed_cgm_bundle(bundle)
        } else {
            strip_open_world_cgm_bundle(bundle)
        }
    }

    fn hydrate(&self, lean: &JsonValue) -> Result<JsonValue> {
        // Closed-profile lean bundles ALWAYS omit `Bundle.type`; open-world bundles ALWAYS carry `type`
        // (either original Bundle.type or SENTINEL_ABSENT_TYPE).
        if lean.get("type").is_none() {
            hydrate_closed_cgm_bundle(lean)
        } else {
            hydrate_open_world_cgm_bundle(lean)
        }
    }
}
