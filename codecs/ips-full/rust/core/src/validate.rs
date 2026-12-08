//! Strict Closed-Profile Validator & Canonicalizer for `Shc2IpsBundle`.
//!
//! Invoked ONLY when `Bundle.meta.profile` explicitly declares
//! `https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle` (Closed-Profile Mode).
//! Bundles that do NOT declare `shc2-ips-bundle` bypass this validator completely and run in
//! 100% open-world zero-coercion lossless mode!

use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use shc2_fhir_engine::{EngineError, JsonValue, Result, Tpk2Chain};

use crate::hooks::{
    expected_ips_profile, find_ips_section, infer_ips_obs_profile, DAR_EXT_URL,
    SHC2_IPS_BUNDLE_PROFILE,
};

const MAX_STR_LEN: usize = 512;
const MAX_NOTE_LEN: usize = 1024;
const OBS_VAL_SYSTEM: &str = "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";
const UCUM_SYSTEM: &str = "http://unitsofmeasure.org";
const LOINC_SYSTEM: &str = "http://loinc.org";
const COND_CLIN_SYS: &str = "http://terminology.hl7.org/CodeSystem/condition-clinical";
const COND_VER_SYS: &str = "http://terminology.hl7.org/CodeSystem/condition-ver-status";
const COND_CAT_SYS: &str = "http://terminology.hl7.org/CodeSystem/condition-category";
const ALLERGY_CLIN_SYS: &str = "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical";
const ALLERGY_VER_SYS: &str =
    "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification";
const LIST_EMPTY_SYS: &str = "http://terminology.hl7.org/CodeSystem/list-empty-reason";
const CONSENT_SCOPE_SYS: &str = "http://terminology.hl7.org/CodeSystem/consentscope";

fn check_allowed_keys(obj: &JsonValue, allowed: &[&str], err: &'static str) -> Result<()> {
    let Some(entries) = obj.as_object() else {
        return Err(EngineError::Malformed(err));
    };
    for (k, _) in entries {
        if !allowed.iter().any(|&a| a == k.as_str()) {
            return Err(EngineError::Malformed(err));
        }
    }
    Ok(())
}

fn check_no_forbidden_extensions(val: &JsonValue, allow_dar_obj: bool) -> Result<()> {
    match val {
        JsonValue::Array(arr) => {
            for item in arr {
                check_no_forbidden_extensions(item, false)?;
            }
        }
        JsonValue::Object(entries) => {
            for (k, v) in entries {
                if k == "contained" {
                    return Err(EngineError::Malformed("contained resources are forbidden"));
                }
                if k == "modifierExtension" {
                    return Err(EngineError::Malformed("modifierExtension is forbidden"));
                }
                if k == "extension" {
                    if !allow_dar_obj || !is_dar_unknown_ext_array(v) {
                        return Err(EngineError::Malformed("unexpected extension in closed IPS profile"));
                    }
                    continue;
                }
                if k.starts_with('_') {
                    // Only allowed on IPS mandatory DAR fields checked by resource validators
                    let ok = matches!(
                        k.as_str(),
                        "_effectiveDateTime" | "_performedDateTime" | "_timingDateTime"
                    ) && is_dar_unknown_wrapper(v);
                    if !ok {
                        return Err(EngineError::Malformed(
                            "primitive extension is forbidden in closed IPS profile",
                        ));
                    }
                    continue;
                }
                let child_allow_dar = k == "performer";
                if child_allow_dar {
                    if let Some(arr) = v.as_array() {
                        for item in arr {
                            let is_dar = is_dar_unknown_wrapper(item);
                            check_no_forbidden_extensions(item, is_dar)?;
                        }
                        continue;
                    }
                }
                check_no_forbidden_extensions(v, false)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn is_dar_unknown_ext_array(v: &JsonValue) -> bool {
    let Some(arr) = v.as_array() else {
        return false;
    };
    if arr.len() != 1 {
        return false;
    }
    let Some(entries) = arr[0].as_object() else {
        return false;
    };
    entries.len() == 2
        && arr[0].get("url").and_then(|u| u.as_str()) == Some(DAR_EXT_URL)
        && arr[0].get("valueCode").and_then(|c| c.as_str()) == Some("unknown")
}

fn is_dar_unknown_wrapper(v: &JsonValue) -> bool {
    let Some(entries) = v.as_object() else {
        return false;
    };
    entries.len() == 1
        && v.get("extension")
            .is_some_and(is_dar_unknown_ext_array)
}

fn check_str_bounded(v: &JsonValue, max_len: usize, err: &'static str) -> Result<()> {
    let Some(s) = v.as_str() else {
        return Err(EngineError::Malformed(err));
    };
    if s.is_empty() {
        return Err(EngineError::Malformed(err));
    }
    if s.len() > max_len {
        return Err(EngineError::Limit("string exceeds closed profile max length"));
    }
    Ok(())
}

fn validate_coding(v: &JsonValue) -> Result<()> {
    check_allowed_keys(v, &["system", "code", "display"], "invalid Coding field")?;
    let mut any = false;
    if let Some(s) = v.get("system") {
        check_str_bounded(s, MAX_STR_LEN, "invalid Coding.system")?;
        any = true;
    }
    if let Some(c) = v.get("code") {
        check_str_bounded(c, MAX_STR_LEN, "invalid Coding.code")?;
        any = true;
    }
    if let Some(d) = v.get("display") {
        check_str_bounded(d, MAX_STR_LEN, "invalid Coding.display")?;
        any = true;
    }
    if !any {
        return Err(EngineError::Malformed("Coding must have system, code, or display"));
    }
    Ok(())
}

fn validate_cc(v: &JsonValue) -> Result<()> {
    check_allowed_keys(v, &["coding", "text"], "invalid CodeableConcept field")?;
    let mut any = false;
    if let Some(codings) = v.get("coding") {
        let Some(arr) = codings.as_array() else {
            return Err(EngineError::Malformed("CodeableConcept.coding must be array"));
        };
        if arr.len() > 8 {
            return Err(EngineError::Limit("CodeableConcept.coding exceeds max 8"));
        }
        for c in arr {
            validate_coding(c)?;
            any = true;
        }
    }
    if let Some(t) = v.get("text") {
        check_str_bounded(t, MAX_STR_LEN, "invalid CodeableConcept.text")?;
        any = true;
    }
    if !any {
        return Err(EngineError::Malformed("CodeableConcept must have coding or text"));
    }
    Ok(())
}

fn validate_note(r: &JsonValue) -> Result<()> {
    let Some(note) = r.get("note") else {
        return Ok(());
    };
    let Some(arr) = note.as_array() else {
        return Err(EngineError::Malformed("note must be an array"));
    };
    if arr.len() != 1 {
        return Err(EngineError::Malformed("note must have exactly 1 entry"));
    }
    check_allowed_keys(&arr[0], &["text"], "note only allows text (no author/time)")?;
    let Some(t) = arr[0].get("text").and_then(|v| v.as_str()) else {
        return Err(EngineError::Malformed("note.text is required"));
    };
    if t.is_empty() {
        return Err(EngineError::Malformed("note.text must not be empty"));
    }
    if t.len() > MAX_NOTE_LEN {
        return Err(EngineError::Limit("note.text exceeds 1024-byte limit"));
    }
    Ok(())
}

fn validate_period(v: &JsonValue) -> Result<()> {
    check_allowed_keys(v, &["start", "end"], "invalid Period field")?;
    let has_s = v.get("start").and_then(|x| x.as_str()).is_some_and(|s| !s.is_empty());
    let has_e = v.get("end").and_then(|x| x.as_str()).is_some_and(|s| !s.is_empty());
    if !has_s && !has_e {
        return Err(EngineError::Malformed("Period must have start or end"));
    }
    Ok(())
}

fn validate_quantity(v: &JsonValue, allow_comparator: bool) -> Result<()> {
    let allowed: &[&str] = if allow_comparator {
        &["value", "comparator", "unit", "system", "code"]
    } else {
        &["value", "unit", "system", "code"]
    };
    check_allowed_keys(v, allowed, "invalid Quantity field")?;
    if v.get("value").and_then(|x| x.as_number_str()).is_none() {
        return Err(EngineError::Malformed("Quantity.value must be numeric"));
    }
    if v.get("system").and_then(|x| x.as_str()) != Some(UCUM_SYSTEM) {
        return Err(EngineError::Malformed("Quantity.system must be UCUM"));
    }
    check_str_bounded(
        v.get("unit").ok_or(EngineError::Malformed("Quantity.unit required"))?,
        64,
        "invalid Quantity.unit",
    )?;
    check_str_bounded(
        v.get("code").ok_or(EngineError::Malformed("Quantity.code required"))?,
        64,
        "invalid Quantity.code",
    )?;
    if let Some(cmp) = v.get("comparator").and_then(|x| x.as_str()) {
        if !matches!(cmp, "<" | "<=" | ">=" | ">") {
            return Err(EngineError::Malformed("invalid Quantity.comparator"));
        }
    }
    Ok(())
}

fn validate_ref_obj(v: &JsonValue, allow_dar: bool) -> Result<Option<&str>> {
    if allow_dar && is_dar_unknown_wrapper(v) {
        return Ok(None);
    }
    check_allowed_keys(v, &["reference"], "Reference only allows reference field")?;
    let Some(r) = v.get("reference").and_then(|x| x.as_str()) else {
        return Err(EngineError::Malformed("Reference.reference required"));
    };
    if r.is_empty() {
        return Err(EngineError::Malformed("Reference.reference empty"));
    }
    Ok(Some(r))
}

fn validate_entry_meta(r: &JsonValue) -> Result<()> {
    let Some(meta) = r.get("meta") else {
        return Ok(());
    };
    check_allowed_keys(meta, &["profile"], "entry meta only allows profile (no tag/versionId)")?;
    if let Some(profs) = meta.get("profile") {
        let Some(arr) = profs.as_array() else {
            return Err(EngineError::Malformed("meta.profile must be array"));
        };
        if arr.is_empty() {
            return Err(EngineError::Malformed("meta.profile must not be empty"));
        }
    }
    Ok(())
}

fn cc_first_sys_code(cc: &JsonValue) -> (Option<&str>, Option<&str>) {
    let Some(c0) = cc
        .get("coding")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
    else {
        return (None, None);
    };
    (
        c0.get("system").and_then(|v| v.as_str()),
        c0.get("code").and_then(|v| v.as_str()),
    )
}

fn validate_dosage_arr(r: &JsonValue, key: &str) -> Result<()> {
    let Some(d) = r.get(key) else {
        return Ok(());
    };
    let Some(arr) = d.as_array() else {
        return Err(EngineError::Malformed("dosage must be array"));
    };
    if arr.len() != 1 {
        return Err(EngineError::Malformed("dosage supports at most 1 entry"));
    }
    check_allowed_keys(
        &arr[0],
        &["text", "asNeededBoolean", "route", "doseAndRate"],
        "invalid dosage field",
    )?;
    if let Some(t) = arr[0].get("text") {
        check_str_bounded(t, MAX_STR_LEN, "invalid dosage.text")?;
    }
    if let Some(rt) = arr[0].get("route") {
        validate_cc(rt)?;
    }
    if let Some(dar) = arr[0].get("doseAndRate") {
        let Some(darr) = dar.as_array() else {
            return Err(EngineError::Malformed("doseAndRate must be array"));
        };
        if darr.len() != 1 {
            return Err(EngineError::Malformed("doseAndRate must have 1 entry"));
        }
        check_allowed_keys(&darr[0], &["doseQuantity"], "invalid doseAndRate field")?;
        let dq = darr[0]
            .get("doseQuantity")
            .ok_or(EngineError::Malformed("doseQuantity required"))?;
        validate_quantity(dq, false)?;
    }
    Ok(())
}

/// Resolve a reference string against the bundle entry index map (matching `fullUrl` or `Type/id`).
fn resolve_ref(
    ref_str: &str,
    full_urls: &[String],
    type_ids: &[Option<String>],
) -> Option<usize> {
    if let Some(pos) = full_urls.iter().position(|fu| fu == ref_str) {
        return Some(pos);
    }
    type_ids
        .iter()
        .position(|tid| tid.as_deref() == Some(ref_str))
}

fn rewrite_refs_in_value(
    val: &mut JsonValue,
    full_urls: &[String],
    type_ids: &[Option<String>],
) -> Result<()> {
    match val {
        JsonValue::Array(arr) => {
            for item in arr {
                rewrite_refs_in_value(item, full_urls, type_ids)?;
            }
        }
        JsonValue::Object(entries) => {
            for (k, v) in entries.iter_mut() {
                if k == "reference" {
                    if let Some(rs) = v.as_str() {
                        let idx = resolve_ref(rs, full_urls, type_ids)
                            .ok_or(EngineError::Malformed("dangling internal reference"))?;
                        *v = JsonValue::String(format!("resource:{idx}"));
                    }
                } else {
                    rewrite_refs_in_value(v, full_urls, type_ids)?;
                }
            }
        }
        _ => {}
    }
    Ok(())
}

/// Official closed-profile display override when a FHIR core / IPS ValueSet display must match
/// exact HL7 / `ips-full` canonical casing.
fn fixed_display_override(sys: &str, code: &str) -> Option<&'static str> {
    match (sys, code) {
        (OBS_VAL_SYSTEM, "SUBSETTED") => Some("subsetted"),
        (COND_CAT_SYS, "problem-list-item") => Some("Problem List Item"),
        (COND_CLIN_SYS, "active") => Some("Active"),
        (COND_CLIN_SYS, "recurrence") => Some("Recurrence"),
        (COND_CLIN_SYS, "relapse") => Some("Relapse"),
        (COND_CLIN_SYS, "inactive") => Some("Inactive"),
        (COND_CLIN_SYS, "remission") => Some("Remission"),
        (COND_CLIN_SYS, "resolved") => Some("Resolved"),
        (COND_VER_SYS, "unconfirmed") => Some("Unconfirmed"),
        (COND_VER_SYS, "provisional") => Some("Provisional"),
        (COND_VER_SYS, "differential") => Some("Differential"),
        (COND_VER_SYS, "confirmed") => Some("Confirmed"),
        (COND_VER_SYS, "refuted") => Some("Refuted"),
        (COND_VER_SYS, "entered-in-error") => Some("Entered in Error"),
        (ALLERGY_CLIN_SYS, "active") => Some("Active"),
        (ALLERGY_CLIN_SYS, "inactive") => Some("Inactive"),
        (ALLERGY_CLIN_SYS, "resolved") => Some("Resolved"),
        (ALLERGY_VER_SYS, "unconfirmed") => Some("Unconfirmed"),
        (ALLERGY_VER_SYS, "confirmed") => Some("Confirmed"),
        (ALLERGY_VER_SYS, "refuted") => Some("Refuted"),
        (ALLERGY_VER_SYS, "entered-in-error") => Some("Entered in Error"),
        (CONSENT_SCOPE_SYS, "adr") => Some("Advanced Care Directive"),
        (LIST_EMPTY_SYS, "nilknown") => Some("Nil Known"),
        (LIST_EMPTY_SYS, "unavailable") => Some("Unavailable"),
        (LIST_EMPTY_SYS, "notasked") => Some("Not Asked"),
        (LIST_EMPTY_SYS, "closed") => Some("Closed"),
        (LOINC_SYSTEM, "60591-5") => Some("Patient summary Document"),
        (LOINC_SYSTEM, "48765-2") => Some("Allergies and adverse reactions Document"),
        (LOINC_SYSTEM, "10160-0") => Some("History of Medication use Narrative"),
        (LOINC_SYSTEM, "11450-4") => Some("Problem list - Reported"),
        (LOINC_SYSTEM, "11369-6") => Some("History of Immunization note"),
        (LOINC_SYSTEM, "47519-4") => Some("History of Procedures Document"),
        (LOINC_SYSTEM, "30954-2") => Some("Relevant diagnostic tests/laboratory data note"),
        (LOINC_SYSTEM, "8716-3") => Some("Vital signs note"),
        (LOINC_SYSTEM, "46264-8") => Some("History of medical device use"),
        (LOINC_SYSTEM, "29762-2") => Some("Social history note"),
        (LOINC_SYSTEM, "10162-6") => Some("History of pregnancies Narrative"),
        (LOINC_SYSTEM, "42348-3") => Some("Advance Healthcare Directives"),
        (LOINC_SYSTEM, "104605-1") => Some("Alert"),
        ("http://terminology.hl7.org/CodeSystem/consentaction", "disclose") => Some("Disclose"),
        ("http://terminology.hl7.org/CodeSystem/consentaction", "use") => Some("Use"),
        ("http://terminology.hl7.org/CodeSystem/v3-ActReason", "HRESCH") => Some("healthcare research"),
        ("http://terminology.hl7.org/CodeSystem/v3-ActReason", "HMARKT") => Some("healthcare marketing"),
        ("http://terminology.hl7.org/CodeSystem/v3-ActReason", "TREAT") => Some("treatment"),
        ("http://terminology.hl7.org/CodeSystem/v3-ActCode", "OPTIN") => Some("opt-in"),
        ("http://terminology.hl7.org/CodeSystem/v3-ActCode", "OPTOUT") => Some("opt-out"),
        _ => None,
    }
}

fn is_hydrated_clinical_system(sys: &str) -> bool {
    matches!(
        sys,
        "http://snomed.info/sct"
            | "http://loinc.org"
            | "http://www.nlm.nih.gov/research/umls/rxnorm"
            | "http://hl7.org/fhir/sid/icd-10-cm"
            | "http://www.whocc.no/atc"
            | "http://standardterms.edqm.eu"
            | "http://unitsofmeasure.org"
            | "http://hl7.org/fhir/sid/cvx"
            | "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets"
            | "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips"
            | "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation"
    )
}

/// Hydrate omitted `Coding.display` from `Tpk2Chain` for the 10 IPS clinical terminologies and
/// canonical HL7 IPS ValueSets so `encode(without display)` and `encode(with official display)`
/// produce identical wire bytes and `fromBundle` round-trips with exact `deepStrictEqual`!
fn hydrate_omitted_coding_displays(val: &mut JsonValue, tpk: &Tpk2Chain<'_>) -> Result<()> {
    match val {
        JsonValue::Array(arr) => {
            for item in arr {
                hydrate_omitted_coding_displays(item, tpk)?;
            }
        }
        JsonValue::Object(entries) => {
            // Detect Coding object (has system & code strings, no resourceType, no value)
            let is_coding_like = entries.iter().any(|(k, _)| k == "system")
                && entries.iter().any(|(k, _)| k == "code")
                && !entries.iter().any(|(k, _)| k == "resourceType" || k == "value" || k == "unit");
            if is_coding_like && !entries.iter().any(|(k, _)| k == "display") {
                let sys = entries
                    .iter()
                    .find(|(k, _)| k == "system")
                    .and_then(|(_, v)| v.as_str())
                    .map(String::from);
                let code = entries
                    .iter()
                    .find(|(k, _)| k == "code")
                    .and_then(|(_, v)| v.as_str())
                    .map(String::from);
                if let (Some(s), Some(c)) = (sys, code) {
                    if let Some(ov) = fixed_display_override(&s, &c) {
                        entries.push((String::from("display"), JsonValue::String(String::from(ov))));
                    } else if is_hydrated_clinical_system(&s) {
                        if let Some(pc) = tpk.lookup(&s, &c)? {
                            if !pc.pt.is_empty() {
                                entries.push((String::from("display"), JsonValue::String(pc.pt)));
                            }
                        }
                    }
                }
            }
            for (_, v) in entries.iter_mut() {
                hydrate_omitted_coding_displays(v, tpk)?;
            }
        }
        _ => {}
    }
    Ok(())
}

/// Validate a closed-profile `Shc2IpsBundle` WITHOUT requiring Tier-2 packs (fast-reject path!).
pub fn validate_closed_ips(bundle: &JsonValue) -> Result<()> {
    let _ = validate_closed_ips_inner(bundle)?;
    Ok(())
}

/// Validate a closed-profile `Shc2IpsBundle`, normalize `fullUrl`/`id`/`meta.profile`/omitted
/// official `Coding.display`, and return `(canonical_bundle, had_identifier)`.
pub fn validate_and_canonicalize_closed_ips(
    bundle: &JsonValue,
    tpk: &Tpk2Chain<'_>,
) -> Result<(JsonValue, bool)> {
    let (full_urls, type_ids, had_identifier) = validate_closed_ips_inner(bundle)?;

    // Clone and canonicalize: rewrite all refs -> resource:N, set fullUrl/id/meta.profile, hydrate omitted displays
    let mut canon = bundle.clone();
    // Normalize Bundle.meta.profile to exact unversioned [SHC2_IPS_BUNDLE_PROFILE]
    if let Some(meta) = canon.get_mut("meta") {
        meta.obj_set(
            String::from("profile"),
            JsonValue::Array(vec![JsonValue::String(String::from(SHC2_IPS_BUNDLE_PROFILE))]),
        );
    }

    // Rewrite every Reference.reference to resource:N (and reject any dangling ref!)
    if let Some(canon_entries) = canon.get_mut("entry").and_then(|v| v.as_array_mut()) {
        for (i, entry) in canon_entries.iter_mut().enumerate() {
            entry.obj_set(
                String::from("fullUrl"),
                JsonValue::String(format!("resource:{i}")),
            );
            if let Some(r) = entry.get_mut("resource") {
                rewrite_refs_in_value(r, &full_urls, &type_ids)?;
                if r.get("id").is_none()
                    || r.get("id").and_then(|v| v.as_str()) != Some(i.to_string().as_str())
                {
                    r.obj_remove("id");
                    if let Some(ents) = r.as_object_mut() {
                        let pos = ents
                            .iter()
                            .position(|(k, _)| k == "resourceType")
                            .map(|p| p + 1)
                            .unwrap_or(0);
                        ents.insert(pos, (String::from("id"), JsonValue::String(i.to_string())));
                    }
                }
                if let Some(exp_prof) = expected_ips_profile(r) {
                    let want = JsonValue::Object(vec![(
                        String::from("profile"),
                        JsonValue::Array(vec![JsonValue::String(String::from(exp_prof))]),
                    )]);
                    if r.get("meta").is_none() {
                        if let Some(ents) = r.as_object_mut() {
                            let pos = ents
                                .iter()
                                .position(|(k, _)| k == "id")
                                .map(|p| p + 1)
                                .unwrap_or(1);
                            ents.insert(pos, (String::from("meta"), want));
                        }
                    } else {
                        r.obj_set(String::from("meta"), want);
                    }
                }
            }
        }
    }

    // Hydrate omitted Coding.display from Tpk2Chain
    hydrate_omitted_coding_displays(&mut canon, tpk)?;

    Ok((canon, had_identifier))
}

fn check_refs_resolve(
    val: &JsonValue,
    full_urls: &[String],
    type_ids: &[Option<String>],
) -> Result<()> {
    match val {
        JsonValue::Array(arr) => {
            for item in arr {
                check_refs_resolve(item, full_urls, type_ids)?;
            }
        }
        JsonValue::Object(entries) => {
            for (k, v) in entries {
                if k == "reference" {
                    if let Some(rs) = v.as_str() {
                        if resolve_ref(rs, full_urls, type_ids).is_none() {
                            return Err(EngineError::Malformed("dangling internal reference"));
                        }
                    }
                } else {
                    check_refs_resolve(v, full_urls, type_ids)?;
                }
            }
        }
        _ => {}
    }
    Ok(())
}

fn validate_closed_ips_inner(
    bundle: &JsonValue,
) -> Result<(Vec<String>, Vec<Option<String>>, bool)> {
    check_allowed_keys(
        bundle,
        &["resourceType", "meta", "identifier", "type", "timestamp", "entry"],
        "unexpected field on closed Shc2IpsBundle",
    )?;
    if bundle.get("resourceType").and_then(|v| v.as_str()) != Some("Bundle") {
        return Err(EngineError::Malformed("expected resourceType Bundle"));
    }
    if bundle.get("type").and_then(|v| v.as_str()) != Some("document") {
        return Err(EngineError::Malformed("closed IPS Bundle.type must be document"));
    }
    check_str_bounded(
        bundle
            .get("timestamp")
            .ok_or(EngineError::Malformed("Bundle.timestamp is required"))?,
        64,
        "invalid Bundle.timestamp",
    )?;

    // Validate Bundle.meta (profile + optional single SUBSETTED tag)
    if let Some(meta) = bundle.get("meta") {
        check_allowed_keys(meta, &["profile", "tag"], "invalid Bundle.meta field")?;
        if let Some(tag) = meta.get("tag") {
            let Some(arr) = tag.as_array() else {
                return Err(EngineError::Malformed("Bundle.meta.tag must be array"));
            };
            if arr.len() != 1 {
                return Err(EngineError::Malformed("Bundle.meta.tag supports at most 1 SUBSETTED tag"));
            }
            validate_coding(&arr[0])?;
            let sys = arr[0].get("system").and_then(|v| v.as_str());
            let code = arr[0].get("code").and_then(|v| v.as_str());
            let disp = arr[0].get("display").and_then(|v| v.as_str());
            if sys != Some(OBS_VAL_SYSTEM) || code != Some("SUBSETTED") {
                return Err(EngineError::Malformed("Bundle.meta.tag other than SUBSETTED"));
            }
            if let Some(d) = disp {
                if d != "subsetted" {
                    return Err(EngineError::Malformed("SUBSETTED tag display must be subsetted"));
                }
            }
        }
    }

    // Validate optional Bundle.identifier
    let had_identifier = if let Some(id) = bundle.get("identifier") {
        check_allowed_keys(id, &["system", "value"], "invalid Bundle.identifier field")?;
        if let Some(sys) = id.get("system") {
            check_str_bounded(sys, MAX_STR_LEN, "invalid Bundle.identifier.system")?;
        }
        check_str_bounded(
            id.get("value")
                .ok_or(EngineError::Malformed("Bundle.identifier.value required"))?,
            MAX_STR_LEN,
            "invalid Bundle.identifier.value",
        )?;
        true
    } else {
        false
    };

    // Global forbidden check: contained, modifierExtension, non-DAR extension, non-DAR _primitive
    check_no_forbidden_extensions(bundle, false)?;

    let entries = bundle
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Bundle.entry must be array"))?;
    if entries.len() < 3 {
        return Err(EngineError::Malformed(
            "closed IPS Bundle requires Composition, Patient, and Organization",
        ));
    }

    let mut full_urls: Vec<String> = Vec::with_capacity(entries.len());
    let mut type_ids: Vec<Option<String>> = Vec::with_capacity(entries.len());
    let mut patient_count = 0usize;
    let mut org_count = 0usize;

    for (idx, entry) in entries.iter().enumerate() {
        check_allowed_keys(entry, &["fullUrl", "resource"], "invalid Bundle.entry field")?;
        let fu = entry
            .get("fullUrl")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("Bundle.entry.fullUrl required"))?;
        if fu.is_empty() || full_urls.iter().any(|x| x == fu) {
            return Err(EngineError::Malformed("duplicate or empty Bundle.entry.fullUrl"));
        }
        full_urls.push(String::from(fu));

        let r = entry
            .get("resource")
            .ok_or(EngineError::Malformed("Bundle.entry.resource required"))?;
        validate_entry_meta(r)?;
        let rt = r
            .get("resourceType")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("resource missing resourceType"))?;
        let rid = r.get("id").and_then(|v| v.as_str());
        type_ids.push(rid.map(|id| format!("{rt}/{id}")));

        if idx == 0 && rt != "Composition" {
            return Err(EngineError::Malformed("entry[0] must be Composition"));
        }
        if idx > 0 && rt == "Composition" {
            return Err(EngineError::Malformed("multiple Composition entries forbidden"));
        }

        match rt {
            "Composition" => validate_composition(r)?,
            "Patient" => {
                patient_count += 1;
                if patient_count > 1 {
                    return Err(EngineError::Malformed("closed IPS Bundle allows exactly 1 Patient"));
                }
                validate_patient(r)?;
            }
            "Organization" => {
                org_count += 1;
                validate_organization(r)?;
            }
            "AllergyIntolerance" => validate_allergy(r)?,
            "Condition" => validate_condition(r)?,
            "Medication" => validate_medication(r)?,
            "MedicationStatement" => validate_med_statement(r)?,
            "MedicationRequest" => validate_med_request(r)?,
            "Immunization" => validate_immunization(r)?,
            "Procedure" => validate_procedure(r)?,
            "Observation" => validate_observation(r)?,
            "Device" => validate_device(r)?,
            "DeviceUseStatement" => validate_device_use(r)?,
            "Consent" => validate_consent(r)?,
            "Flag" => validate_flag(r)?,
            _ => {
                return Err(EngineError::Malformed(
                    "unsupported resourceType in closed IPS Bundle",
                ));
            }
        }
    }

    if patient_count != 1 {
        return Err(EngineError::Malformed("closed IPS Bundle requires exactly 1 Patient"));
    }
    if org_count < 1 {
        return Err(EngineError::Malformed("closed IPS Bundle requires at least 1 Organization"));
    }

    // Verify every internal reference resolves before decompressing Tier-2 packs!
    for entry in entries {
        if let Some(r) = entry.get("resource") {
            check_refs_resolve(r, &full_urls, &type_ids)?;
        }
    }

    Ok((full_urls, type_ids, had_identifier))
}

fn validate_composition(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &[
            "resourceType",
            "id",
            "meta",
            "status",
            "type",
            "subject",
            "date",
            "author",
            "title",
            "custodian",
            "section",
        ],
        "invalid Composition field in closed IPS profile",
    )?;
    if r.get("status").and_then(|v| v.as_str()) != Some("final") {
        return Err(EngineError::Malformed("Composition.status must be final"));
    }
    let ty = r.get("type").ok_or(EngineError::Malformed("Composition.type required"))?;
    validate_cc(ty)?;
    let (sys, code) = cc_first_sys_code(ty);
    if sys != Some(LOINC_SYSTEM) || code != Some("60591-5") {
        return Err(EngineError::Malformed("Composition.type must be LOINC 60591-5"));
    }
    validate_ref_obj(
        r.get("subject").ok_or(EngineError::Malformed("Composition.subject required"))?,
        false,
    )?;
    check_str_bounded(
        r.get("date").ok_or(EngineError::Malformed("Composition.date required"))?,
        64,
        "invalid Composition.date",
    )?;
    let author = r
        .get("author")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Composition.author required"))?;
    if author.len() != 1 {
        return Err(EngineError::Malformed("Composition.author must have 1 entry"));
    }
    validate_ref_obj(&author[0], false)?;
    check_str_bounded(
        r.get("title").ok_or(EngineError::Malformed("Composition.title required"))?,
        MAX_STR_LEN,
        "invalid Composition.title",
    )?;
    validate_ref_obj(
        r.get("custodian").ok_or(EngineError::Malformed("Composition.custodian required"))?,
        false,
    )?;

    let secs = r
        .get("section")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Composition.section required"))?;
    for sec in secs {
        check_allowed_keys(
            sec,
            &["title", "code", "text", "entry", "emptyReason"],
            "invalid Composition.section field",
        )?;
        check_str_bounded(
            sec.get("title").ok_or(EngineError::Malformed("section.title required"))?,
            MAX_STR_LEN,
            "invalid section.title",
        )?;
        let sc = sec.get("code").ok_or(EngineError::Malformed("section.code required"))?;
        validate_cc(sc)?;
        let (sc_sys, sc_code) = cc_first_sys_code(sc);
        if sc_sys != Some(LOINC_SYSTEM) {
            return Err(EngineError::Malformed("section.code must be LOINC"));
        }
        let Some(def) = sc_code.and_then(find_ips_section) else {
            return Err(EngineError::Malformed("unsupported Composition.section LOINC code"));
        };
        let txt = sec.get("text").ok_or(EngineError::Malformed("section.text required"))?;
        check_allowed_keys(txt, &["status", "div"], "invalid section.text")?;
        if txt.get("status").and_then(|v| v.as_str()) != Some("generated") {
            return Err(EngineError::Malformed("section.text.status must be generated"));
        }
        if txt.get("div").and_then(|v| v.as_str()).is_none() {
            return Err(EngineError::Malformed("section.text.div required"));
        }
        let has_entries = sec.get("entry").and_then(|v| v.as_array()).is_some_and(|a| !a.is_empty());
        let has_empty = sec.get("emptyReason").is_some();
        if has_empty {
            if def.empty_plural.is_none() || has_entries {
                return Err(EngineError::Malformed("emptyReason only allowed on empty mandatory sections"));
            }
            let er = sec.get("emptyReason").unwrap();
            validate_cc(er)?;
            let (er_sys, er_code) = cc_first_sys_code(er);
            if er_sys != Some(LIST_EMPTY_SYS)
                || !matches!(er_code, Some("nilknown" | "unavailable" | "notasked" | "closed"))
            {
                return Err(EngineError::Malformed("invalid section.emptyReason code"));
            }
        } else if !has_entries {
            return Err(EngineError::Malformed("section requires entry or emptyReason"));
        } else if let Some(arr) = sec.get("entry").and_then(|v| v.as_array()) {
            for e in arr {
                validate_ref_obj(e, false)?;
            }
        }
    }
    Ok(())
}

fn validate_patient(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &["resourceType", "id", "meta", "identifier", "name", "gender", "birthDate"],
        "invalid Patient field in closed IPS profile",
    )?;
    if let Some(id_arr) = r.get("identifier") {
        let Some(arr) = id_arr.as_array() else {
            return Err(EngineError::Malformed("Patient.identifier must be array"));
        };
        if arr.len() != 1 {
            return Err(EngineError::Malformed("Patient.identifier supports at most 1 entry"));
        }
        check_allowed_keys(&arr[0], &["system", "value"], "invalid Patient.identifier field")?;
        check_str_bounded(
            arr[0].get("value").ok_or(EngineError::Malformed("Patient.identifier.value required"))?,
            MAX_STR_LEN,
            "invalid Patient.identifier.value",
        )?;
    }
    let names = r
        .get("name")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Patient.name required"))?;
    if names.len() != 1 {
        return Err(EngineError::Malformed("Patient.name must have 1 entry"));
    }
    check_allowed_keys(&names[0], &["family", "given"], "invalid Patient.name field")?;
    check_str_bounded(
        names[0].get("family").ok_or(EngineError::Malformed("Patient.name.family required"))?,
        MAX_STR_LEN,
        "invalid Patient.name.family",
    )?;
    let given = names[0]
        .get("given")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Patient.name.given required"))?;
    if given.is_empty() || given.len() > 8 {
        return Err(EngineError::Malformed("Patient.name.given must have 1..8 entries"));
    }
    for g in given {
        check_str_bounded(g, MAX_STR_LEN, "invalid Patient.name.given item")?;
    }
    let gender = r.get("gender").and_then(|v| v.as_str());
    if !matches!(gender, Some("male" | "female" | "other" | "unknown")) {
        return Err(EngineError::Malformed("invalid Patient.gender"));
    }
    check_str_bounded(
        r.get("birthDate").ok_or(EngineError::Malformed("Patient.birthDate required"))?,
        32,
        "invalid Patient.birthDate",
    )?;
    Ok(())
}

fn validate_organization(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &["resourceType", "id", "meta", "name", "address"],
        "invalid Organization field in closed IPS profile",
    )?;
    check_str_bounded(
        r.get("name").ok_or(EngineError::Malformed("Organization.name required"))?,
        MAX_STR_LEN,
        "invalid Organization.name",
    )?;
    if let Some(addr) = r.get("address") {
        let Some(arr) = addr.as_array() else {
            return Err(EngineError::Malformed("Organization.address must be array"));
        };
        if arr.len() != 1 {
            return Err(EngineError::Malformed("Organization.address supports at most 1 entry"));
        }
        check_allowed_keys(&arr[0], &["country"], "Organization.address only allows country")?;
        check_str_bounded(
            arr[0].get("country").ok_or(EngineError::Malformed("Organization.address.country required"))?,
            64,
            "invalid Organization.address.country",
        )?;
    }
    Ok(())
}

fn validate_allergy(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &[
            "resourceType",
            "id",
            "meta",
            "clinicalStatus",
            "verificationStatus",
            "type",
            "category",
            "criticality",
            "code",
            "patient",
            "onsetDateTime",
            "note",
            "reaction",
        ],
        "invalid AllergyIntolerance field in closed IPS profile",
    )?;
    if let Some(cs) = r.get("clinicalStatus") {
        validate_cc(cs)?;
        let (s, c) = cc_first_sys_code(cs);
        if s != Some(ALLERGY_CLIN_SYS) || !matches!(c, Some("active" | "inactive" | "resolved")) {
            return Err(EngineError::Malformed("invalid AllergyIntolerance.clinicalStatus"));
        }
    }
    if let Some(vs) = r.get("verificationStatus") {
        validate_cc(vs)?;
        let (s, c) = cc_first_sys_code(vs);
        if s != Some(ALLERGY_VER_SYS) || !matches!(c, Some("unconfirmed" | "confirmed" | "refuted")) {
            return Err(EngineError::Malformed("invalid AllergyIntolerance.verificationStatus"));
        }
    }
    if let Some(ty) = r.get("type").and_then(|v| v.as_str()) {
        if !matches!(ty, "allergy" | "intolerance") {
            return Err(EngineError::Malformed("invalid AllergyIntolerance.type"));
        }
    }
    if let Some(crit) = r.get("criticality").and_then(|v| v.as_str()) {
        if !matches!(crit, "low" | "high" | "unable-to-assess") {
            return Err(EngineError::Malformed("invalid AllergyIntolerance.criticality"));
        }
    }
    validate_cc(r.get("code").ok_or(EngineError::Malformed("AllergyIntolerance.code required"))?)?;
    validate_ref_obj(
        r.get("patient").ok_or(EngineError::Malformed("AllergyIntolerance.patient required"))?,
        false,
    )?;
    validate_note(r)?;
    if let Some(rx) = r.get("reaction") {
        let Some(arr) = rx.as_array() else {
            return Err(EngineError::Malformed("AllergyIntolerance.reaction must be array"));
        };
        if arr.len() != 1 {
            return Err(EngineError::Malformed("AllergyIntolerance.reaction supports at most 1 entry"));
        }
        check_allowed_keys(&arr[0], &["manifestation", "severity"], "invalid reaction field")?;
        let manifs = arr[0]
            .get("manifestation")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("reaction.manifestation required"))?;
        if manifs.is_empty() {
            return Err(EngineError::Malformed("reaction.manifestation empty"));
        }
        for m in manifs {
            validate_cc(m)?;
        }
        if let Some(sev) = arr[0].get("severity").and_then(|v| v.as_str()) {
            if !matches!(sev, "mild" | "moderate" | "severe") {
                return Err(EngineError::Malformed("invalid reaction.severity"));
            }
        }
    }
    Ok(())
}

fn validate_condition(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &[
            "resourceType",
            "id",
            "meta",
            "clinicalStatus",
            "verificationStatus",
            "category",
            "severity",
            "code",
            "subject",
            "onsetDateTime",
            "abatementDateTime",
            "recordedDate",
            "note",
        ],
        "invalid Condition field in closed IPS profile",
    )?;
    let mut clin_code: Option<&str> = None;
    if let Some(cs) = r.get("clinicalStatus") {
        validate_cc(cs)?;
        let (s, c) = cc_first_sys_code(cs);
        if s != Some(COND_CLIN_SYS)
            || !matches!(
                c,
                Some("active" | "recurrence" | "relapse" | "inactive" | "remission" | "resolved")
            )
        {
            return Err(EngineError::Malformed("invalid Condition.clinicalStatus"));
        }
        clin_code = c;
    }
    if let Some(vs) = r.get("verificationStatus") {
        validate_cc(vs)?;
        let (s, c) = cc_first_sys_code(vs);
        if s != Some(COND_VER_SYS)
            || !matches!(
                c,
                Some("unconfirmed" | "provisional" | "differential" | "confirmed" | "refuted")
            )
        {
            return Err(EngineError::Malformed("invalid Condition.verificationStatus"));
        }
    }
    // FHIR R4 con-4: if Condition is abated, clinicalStatus must not be active/recurrence/relapse
    if r.get("abatementDateTime").is_some()
        && matches!(clin_code, Some("active" | "recurrence" | "relapse"))
    {
        return Err(EngineError::Malformed("Condition violates con-4 (abatement with active status)"));
    }
    let cat = r
        .get("category")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Condition.category required"))?;
    if cat.len() != 1 {
        return Err(EngineError::Malformed("Condition.category must have 1 entry"));
    }
    validate_cc(&cat[0])?;
    let (cs, cc) = cc_first_sys_code(&cat[0]);
    if cs != Some(COND_CAT_SYS) || cc != Some("problem-list-item") {
        return Err(EngineError::Malformed("Condition.category must be problem-list-item"));
    }
    if let Some(sev) = r.get("severity") {
        validate_cc(sev)?;
    }
    validate_cc(r.get("code").ok_or(EngineError::Malformed("Condition.code required"))?)?;
    validate_ref_obj(
        r.get("subject").ok_or(EngineError::Malformed("Condition.subject required"))?,
        false,
    )?;
    validate_note(r)?;
    Ok(())
}

fn validate_medication(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &["resourceType", "id", "meta", "code", "form"],
        "invalid Medication field in closed IPS profile",
    )?;
    validate_cc(r.get("code").ok_or(EngineError::Malformed("Medication.code required"))?)?;
    if let Some(f) = r.get("form") {
        validate_cc(f)?;
    }
    Ok(())
}

fn validate_med_statement(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &[
            "resourceType",
            "id",
            "meta",
            "status",
            "medicationCodeableConcept",
            "medicationReference",
            "subject",
            "effectiveDateTime",
            "_effectiveDateTime",
            "effectivePeriod",
            "note",
            "dosage",
        ],
        "invalid MedicationStatement field in closed IPS profile",
    )?;
    let status = r.get("status").and_then(|v| v.as_str());
    if !matches!(
        status,
        Some("active" | "completed" | "intended" | "stopped" | "on-hold" | "unknown" | "not-taken")
    ) {
        return Err(EngineError::Malformed("invalid MedicationStatement.status"));
    }
    match (r.get("medicationCodeableConcept"), r.get("medicationReference")) {
        (Some(cc), None) => validate_cc(cc)?,
        (None, Some(rf)) => {
            validate_ref_obj(rf, false)?;
        }
        _ => {
            return Err(EngineError::Malformed(
                "MedicationStatement requires medicationCodeableConcept or medicationReference",
            ));
        }
    }
    validate_ref_obj(
        r.get("subject").ok_or(EngineError::Malformed("MedicationStatement.subject required"))?,
        false,
    )?;
    let has_eff = r.get("effectiveDateTime").is_some()
        || r.get("effectivePeriod").is_some()
        || r.get("_effectiveDateTime").is_some_and(is_dar_unknown_wrapper);
    if !has_eff {
        return Err(EngineError::Malformed("MedicationStatement.effective[x] required"));
    }
    if let Some(ep) = r.get("effectivePeriod") {
        validate_period(ep)?;
    }
    validate_note(r)?;
    validate_dosage_arr(r, "dosage")?;
    Ok(())
}

fn validate_med_request(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &[
            "resourceType",
            "id",
            "meta",
            "status",
            "intent",
            "medicationCodeableConcept",
            "medicationReference",
            "subject",
            "authoredOn",
            "note",
            "dosageInstruction",
        ],
        "invalid MedicationRequest field in closed IPS profile",
    )?;
    let status = r.get("status").and_then(|v| v.as_str());
    if !matches!(status, Some("active" | "on-hold" | "stopped" | "completed" | "unknown")) {
        return Err(EngineError::Malformed("invalid MedicationRequest.status"));
    }
    let intent = r.get("intent").and_then(|v| v.as_str());
    if !matches!(intent, Some("order" | "plan" | "instance-order")) {
        return Err(EngineError::Malformed("invalid MedicationRequest.intent"));
    }
    match (r.get("medicationCodeableConcept"), r.get("medicationReference")) {
        (Some(cc), None) => validate_cc(cc)?,
        (None, Some(rf)) => {
            validate_ref_obj(rf, false)?;
        }
        _ => {
            return Err(EngineError::Malformed(
                "MedicationRequest requires medicationCodeableConcept or medicationReference",
            ));
        }
    }
    validate_ref_obj(
        r.get("subject").ok_or(EngineError::Malformed("MedicationRequest.subject required"))?,
        false,
    )?;
    validate_note(r)?;
    validate_dosage_arr(r, "dosageInstruction")?;
    Ok(())
}

fn validate_immunization(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &[
            "resourceType",
            "id",
            "meta",
            "status",
            "vaccineCode",
            "patient",
            "occurrenceDateTime",
            "lotNumber",
            "note",
        ],
        "invalid Immunization field in closed IPS profile",
    )?;
    let status = r.get("status").and_then(|v| v.as_str());
    if !matches!(status, Some("completed" | "not-done")) {
        return Err(EngineError::Malformed("invalid Immunization.status"));
    }
    validate_cc(r.get("vaccineCode").ok_or(EngineError::Malformed("Immunization.vaccineCode required"))?)?;
    validate_ref_obj(
        r.get("patient").ok_or(EngineError::Malformed("Immunization.patient required"))?,
        false,
    )?;
    check_str_bounded(
        r.get("occurrenceDateTime")
            .ok_or(EngineError::Malformed("Immunization.occurrenceDateTime required"))?,
        64,
        "invalid Immunization.occurrenceDateTime",
    )?;
    if let Some(lot) = r.get("lotNumber") {
        check_str_bounded(lot, 64, "invalid Immunization.lotNumber")?;
    }
    validate_note(r)?;
    Ok(())
}

fn validate_procedure(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &[
            "resourceType",
            "id",
            "meta",
            "status",
            "code",
            "subject",
            "performedDateTime",
            "_performedDateTime",
            "note",
        ],
        "invalid Procedure field in closed IPS profile",
    )?;
    let status = r.get("status").and_then(|v| v.as_str());
    if !matches!(
        status,
        Some(
            "preparation"
                | "in-progress"
                | "not-done"
                | "on-hold"
                | "stopped"
                | "completed"
                | "unknown"
        )
    ) {
        return Err(EngineError::Malformed("invalid Procedure.status"));
    }
    validate_cc(r.get("code").ok_or(EngineError::Malformed("Procedure.code required"))?)?;
    validate_ref_obj(
        r.get("subject").ok_or(EngineError::Malformed("Procedure.subject required"))?,
        false,
    )?;
    let has_perf = r.get("performedDateTime").is_some()
        || r.get("_performedDateTime").is_some_and(is_dar_unknown_wrapper);
    if !has_perf {
        return Err(EngineError::Malformed("Procedure.performedDateTime required"));
    }
    validate_note(r)?;
    Ok(())
}

fn validate_observation(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &[
            "resourceType",
            "id",
            "meta",
            "status",
            "category",
            "code",
            "subject",
            "effectiveDateTime",
            "performer",
            "valueQuantity",
            "valueCodeableConcept",
            "valueString",
            "valueDateTime",
            "interpretation",
            "note",
            "referenceRange",
            "hasMember",
            "component",
        ],
        "invalid Observation field in closed IPS profile",
    )?;
    let Some(prof) = infer_ips_obs_profile(r) else {
        return Err(EngineError::Malformed("Observation does not match any closed IPS profile"));
    };
    let is_lab_or_rad = prof.ends_with("-lab") || prof.ends_with("-radiology");
    let status = r.get("status").and_then(|v| v.as_str());
    if is_lab_or_rad {
        if !matches!(status, Some("final" | "preliminary" | "amended" | "corrected")) {
            return Err(EngineError::Malformed("invalid Observation result status"));
        }
    } else if status != Some("final") {
        return Err(EngineError::Malformed("Observation.status must be final"));
    }
    validate_cc(r.get("code").ok_or(EngineError::Malformed("Observation.code required"))?)?;
    validate_ref_obj(
        r.get("subject").ok_or(EngineError::Malformed("Observation.subject required"))?,
        false,
    )?;
    let eff = r
        .get("effectiveDateTime")
        .and_then(|v| v.as_str())
        .ok_or(EngineError::Malformed("Observation.effectiveDateTime required"))?;
    if eff.is_empty() {
        return Err(EngineError::Malformed("Observation.effectiveDateTime empty"));
    }
    // IPS ips-1: Radiology effectiveDateTime must be at least YYYY-MM-DD (not YYYY or YYYY-MM)
    if prof.ends_with("-radiology") && eff.len() < 10 {
        return Err(EngineError::Malformed(
            "Radiology Observation.effectiveDateTime violates ips-1 (requires YYYY-MM-DD)",
        ));
    }
    if is_lab_or_rad {
        let perf = r
            .get("performer")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("Result Observation.performer required"))?;
        if perf.len() != 1 {
            return Err(EngineError::Malformed("Result Observation.performer must have 1 entry"));
        }
        validate_ref_obj(&perf[0], true)?;
    } else if r.get("performer").is_some() {
        return Err(EngineError::Malformed("Observation.performer forbidden on non-result profiles"));
    }
    if let Some(vq) = r.get("valueQuantity") {
        validate_quantity(vq, true)?;
    }
    if let Some(vcc) = r.get("valueCodeableConcept") {
        validate_cc(vcc)?;
    }
    if let Some(interp) = r.get("interpretation") {
        let Some(arr) = interp.as_array() else {
            return Err(EngineError::Malformed("Observation.interpretation must be array"));
        };
        if arr.len() != 1 {
            return Err(EngineError::Malformed("Observation.interpretation max 1"));
        }
        validate_cc(&arr[0])?;
    }
    if let Some(rr) = r.get("referenceRange") {
        let Some(arr) = rr.as_array() else {
            return Err(EngineError::Malformed("referenceRange must be array"));
        };
        if arr.len() != 1 {
            return Err(EngineError::Malformed("referenceRange max 1"));
        }
        check_allowed_keys(&arr[0], &["low", "high", "text"], "invalid referenceRange field")?;
        if let Some(lo) = arr[0].get("low") {
            validate_quantity(lo, false)?;
        }
        if let Some(hi) = arr[0].get("high") {
            validate_quantity(hi, false)?;
        }
        if let Some(t) = arr[0].get("text") {
            check_str_bounded(t, 128, "invalid referenceRange.text")?;
        }
    }
    if let Some(hm) = r.get("hasMember") {
        if !prof.ends_with("-pregnancy-status") {
            return Err(EngineError::Malformed("hasMember only allowed on pregnancy-status"));
        }
        let Some(arr) = hm.as_array() else {
            return Err(EngineError::Malformed("hasMember must be array"));
        };
        if arr.len() != 1 {
            return Err(EngineError::Malformed("hasMember max 1"));
        }
        validate_ref_obj(&arr[0], false)?;
    }
    if let Some(comp) = r.get("component") {
        let Some(arr) = comp.as_array() else {
            return Err(EngineError::Malformed("component must be array"));
        };
        if arr.len() > 8 {
            return Err(EngineError::Limit("Observation.component max 8"));
        }
        for c in arr {
            check_allowed_keys(
                c,
                &["code", "valueQuantity", "valueCodeableConcept", "valueString", "interpretation"],
                "invalid Observation.component field",
            )?;
            validate_cc(c.get("code").ok_or(EngineError::Malformed("component.code required"))?)?;
            if let Some(vq) = c.get("valueQuantity") {
                validate_quantity(vq, true)?;
            }
            if let Some(vcc) = c.get("valueCodeableConcept") {
                validate_cc(vcc)?;
            }
        }
    }
    validate_note(r)?;
    Ok(())
}

fn validate_device(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &["resourceType", "id", "meta", "type", "patient"],
        "invalid Device field in closed IPS profile",
    )?;
    validate_cc(r.get("type").ok_or(EngineError::Malformed("Device.type required"))?)?;
    validate_ref_obj(
        r.get("patient").ok_or(EngineError::Malformed("Device.patient required"))?,
        false,
    )?;
    Ok(())
}

fn validate_device_use(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &[
            "resourceType",
            "id",
            "meta",
            "status",
            "subject",
            "timingDateTime",
            "_timingDateTime",
            "timingPeriod",
            "device",
            "note",
        ],
        "invalid DeviceUseStatement field in closed IPS profile",
    )?;
    let status = r.get("status").and_then(|v| v.as_str());
    if !matches!(status, Some("active" | "completed" | "intended" | "stopped" | "on-hold")) {
        return Err(EngineError::Malformed("invalid DeviceUseStatement.status"));
    }
    validate_ref_obj(
        r.get("subject").ok_or(EngineError::Malformed("DeviceUseStatement.subject required"))?,
        false,
    )?;
    let has_timing = r.get("timingDateTime").is_some()
        || r.get("timingPeriod").is_some()
        || r.get("_timingDateTime").is_some_and(is_dar_unknown_wrapper);
    if !has_timing {
        return Err(EngineError::Malformed("DeviceUseStatement.timing[x] required"));
    }
    if let Some(tp) = r.get("timingPeriod") {
        validate_period(tp)?;
    }
    validate_ref_obj(
        r.get("device").ok_or(EngineError::Malformed("DeviceUseStatement.device required"))?,
        false,
    )?;
    validate_note(r)?;
    Ok(())
}

fn validate_consent(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &[
            "resourceType",
            "id",
            "meta",
            "status",
            "scope",
            "category",
            "patient",
            "dateTime",
            "policy",
            "policyRule",
            "provision",
        ],
        "invalid Consent field in closed IPS profile",
    )?;
    let status = r.get("status").and_then(|v| v.as_str());
    if !matches!(status, Some("draft" | "proposed" | "active" | "rejected" | "inactive")) {
        return Err(EngineError::Malformed("invalid Consent.status"));
    }
    let scope = r.get("scope").ok_or(EngineError::Malformed("Consent.scope required"))?;
    validate_cc(scope)?;
    let (sc_s, sc_c) = cc_first_sys_code(scope);
    if sc_s != Some(CONSENT_SCOPE_SYS) || sc_c != Some("adr") {
        return Err(EngineError::Malformed("Consent.scope must be adr"));
    }
    let cat = r
        .get("category")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Consent.category required"))?;
    if cat.len() != 1 {
        return Err(EngineError::Malformed("Consent.category must have 1 entry"));
    }
    validate_cc(&cat[0])?;
    validate_ref_obj(
        r.get("patient").ok_or(EngineError::Malformed("Consent.patient required"))?,
        false,
    )?;

    // FHIR R4 ppc-1: either policy or policyRule must be present
    let has_policy = if let Some(pol) = r.get("policy") {
        let Some(arr) = pol.as_array() else {
            return Err(EngineError::Malformed("Consent.policy must be array"));
        };
        if arr.len() != 1 {
            return Err(EngineError::Malformed("Consent.policy supports at most 1 entry"));
        }
        check_allowed_keys(&arr[0], &["uri"], "Consent.policy only allows uri")?;
        check_str_bounded(
            arr[0].get("uri").ok_or(EngineError::Malformed("Consent.policy.uri required"))?,
            MAX_STR_LEN,
            "invalid Consent.policy.uri",
        )?;
        true
    } else {
        false
    };
    let has_policy_rule = if let Some(pr) = r.get("policyRule") {
        validate_cc(pr)?;
        true
    } else {
        false
    };
    if !has_policy && !has_policy_rule {
        return Err(EngineError::Malformed("Consent violates ppc-1 (requires policy or policyRule)"));
    }

    if let Some(prov) = r.get("provision") {
        check_allowed_keys(
            prov,
            &["type", "action", "purpose", "code"],
            "invalid Consent.provision field",
        )?;
        let mut any = false;
        if let Some(pt) = prov.get("type").and_then(|v| v.as_str()) {
            if !matches!(pt, "deny" | "permit") {
                return Err(EngineError::Malformed("invalid Consent.provision.type"));
            }
            any = true;
        }
        if let Some(act) = prov.get("action") {
            let Some(arr) = act.as_array() else {
                return Err(EngineError::Malformed("provision.action must be array"));
            };
            if arr.is_empty() || arr.len() > 8 {
                return Err(EngineError::Malformed("provision.action must have 1..8 entries"));
            }
            for a in arr {
                validate_cc(a)?;
            }
            any = true;
        }
        if let Some(purp) = prov.get("purpose") {
            let Some(arr) = purp.as_array() else {
                return Err(EngineError::Malformed("provision.purpose must be array"));
            };
            if arr.is_empty() || arr.len() > 24 {
                return Err(EngineError::Malformed("provision.purpose must have 1..24 entries"));
            }
            for p in arr {
                validate_coding(p)?;
            }
            any = true;
        }
        if let Some(code) = prov.get("code") {
            let Some(arr) = code.as_array() else {
                return Err(EngineError::Malformed("provision.code must be array"));
            };
            if arr.is_empty() || arr.len() > 8 {
                return Err(EngineError::Malformed("provision.code must have 1..8 entries"));
            }
            for c in arr {
                validate_cc(c)?;
            }
            any = true;
        }
        if !any {
            return Err(EngineError::Malformed("Consent.provision must not be empty"));
        }
    }
    Ok(())
}

fn validate_flag(r: &JsonValue) -> Result<()> {
    check_allowed_keys(
        r,
        &["resourceType", "id", "meta", "status", "code", "subject", "period"],
        "invalid Flag field in closed IPS profile",
    )?;
    if r.get("status").and_then(|v| v.as_str()) != Some("active") {
        return Err(EngineError::Malformed("Flag.status must be active"));
    }
    validate_cc(r.get("code").ok_or(EngineError::Malformed("Flag.code required"))?)?;
    validate_ref_obj(
        r.get("subject").ok_or(EngineError::Malformed("Flag.subject required"))?,
        false,
    )?;
    if let Some(p) = r.get("period") {
        validate_period(p)?;
    }
    Ok(())
}
