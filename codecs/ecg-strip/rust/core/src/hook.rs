//! Hook 1 (`EcgInvariantHook`): Dual-mode FHIR-to-FHIR lossless invariant stripper & hydrator.
//!
//! - **Closed-Profile Mode** (when `Bundle.meta.profile` declares `shc2-ecg-strip-bundle`):
//!   Enforces strict closed-profile validation (rejecting all 10 `profiles/fixtures/negative/*.json`
//!   and any tampered `codec-derived` limb leads with `MALFORMED`), strips fixed profile/status/
//!   category/unit/origin scaffolding, verifies + elides `codec-derived` Einthoven/Goldberger
//!   limb leads (`III`, `aVR`, `aVL`, `aVF`), and deterministically re-hydrates canonical
//!   `Shc2EcgStripBundle`.
//! - **Open-World Mode** (when `Bundle.meta.profile` does NOT declare `shc2-ecg-strip-bundle`):
//!   100% lossless zero-coercion pass-through for arbitrary upstream ECG bundles (including 12-lead
//!   ECGs, extra observations, extensions, narratives), accelerated by Hook 2 (`EcgTermHook`) +
//!   Hook 3 (`EinthovenLeadHook`) + `Act6F-Rng`!

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use shc2_fhir_engine::{EngineError, InvariantHook, JsonValue, Result};

use crate::einthoven::einthoven_predict;

pub const PROF_BUNDLE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle";
pub const PROF_PATIENT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-patient";
pub const PROF_DEVICE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-device";
pub const PROF_LEAD_OBS: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-lead-observation";
pub const PROF_DERIVED_OBS: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-derived-lead-observation";

pub const SYS_MDC: &str = "urn:iso:std:iso:11073:10101";
pub const SYS_UCUM: &str = "http://unitsofmeasure.org";
pub const SYS_OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
pub const SYS_PROVENANCE: &str = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";

const DISP_DERIVED_TAG: &str =
    "Derived by codec from leads I and II via Einthoven/Goldberger equations";

const SENTINEL_ABSENT_TYPE: &str = "__shc2_absent_type__";
const MARKER_DERIVE_PATIENT_ID: &str = "D";

pub const MIN_SAMPLE_RATE_HZ: u64 = 50;
pub const MAX_SAMPLE_RATE_HZ: u64 = 1000;
pub const MIN_UV_PER_UNIT: u64 = 1;
pub const MAX_UV_PER_UNIT: u64 = 1000;
pub const MAX_LEADS: usize = 12;
pub const MAX_SAMPLES_PER_LEAD: usize = 12_000;
pub const MAX_TOTAL_SAMPLES: usize = 24_000;

struct BuiltinLead {
    name: &'static str,
    mdc_code: &'static str,
    mdc_display: &'static str,
}

const BUILTIN_LEADS: [BuiltinLead; 14] = [
    BuiltinLead { name: "I", mdc_code: "131329", mdc_display: "MDC_ECG_ELEC_POTL_I" },
    BuiltinLead { name: "II", mdc_code: "131330", mdc_display: "MDC_ECG_ELEC_POTL_II" },
    BuiltinLead { name: "III", mdc_code: "131389", mdc_display: "MDC_ECG_ELEC_POTL_III" },
    BuiltinLead { name: "aVR", mdc_code: "131390", mdc_display: "MDC_ECG_ELEC_POTL_AVR" },
    BuiltinLead { name: "aVL", mdc_code: "131391", mdc_display: "MDC_ECG_ELEC_POTL_AVL" },
    BuiltinLead { name: "aVF", mdc_code: "131392", mdc_display: "MDC_ECG_ELEC_POTL_AVF" },
    BuiltinLead { name: "V1", mdc_code: "131331", mdc_display: "MDC_ECG_ELEC_POTL_V1" },
    BuiltinLead { name: "V2", mdc_code: "131332", mdc_display: "MDC_ECG_ELEC_POTL_V2" },
    BuiltinLead { name: "V3", mdc_code: "131333", mdc_display: "MDC_ECG_ELEC_POTL_V3" },
    BuiltinLead { name: "V4", mdc_code: "131334", mdc_display: "MDC_ECG_ELEC_POTL_V4" },
    BuiltinLead { name: "V5", mdc_code: "131335", mdc_display: "MDC_ECG_ELEC_POTL_V5" },
    BuiltinLead { name: "V6", mdc_code: "131336", mdc_display: "MDC_ECG_ELEC_POTL_V6" },
    BuiltinLead { name: "MLII", mdc_code: "131330", mdc_display: "MDC_ECG_ELEC_POTL_II" },
    BuiltinLead { name: "MLIII", mdc_code: "131389", mdc_display: "MDC_ECG_ELEC_POTL_III" },
];

pub struct EcgInvariantHook;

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
            return Err(EngineError::Malformed("duplicate JSON key in closed ECG bundle"));
        }
        seen.push(k.as_str());
    }
    Ok(())
}

fn check_no_ctrl_str<'a>(val: &'a JsonValue, max_len: usize, ctx: &'static str) -> Result<&'a str> {
    let Some(st) = val.as_str() else {
        return Err(EngineError::Malformed(ctx));
    };
    if st.is_empty() || st.len() > max_len {
        return Err(EngineError::Malformed(ctx));
    }
    for &b in st.as_bytes() {
        if b < 0x20 || b == 0x7f {
            return Err(EngineError::Malformed(ctx));
        }
    }
    Ok(st)
}

fn check_multiline_str<'a>(val: &'a JsonValue, max_len: usize, ctx: &'static str) -> Result<&'a str> {
    let Some(st) = val.as_str() else {
        return Err(EngineError::Malformed(ctx));
    };
    if st.is_empty() || st.len() > max_len {
        return Err(EngineError::Malformed(ctx));
    }
    for &b in st.as_bytes() {
        if (b < 0x20 && !matches!(b, b'\n' | b'\r' | b'\t')) || b == 0x7f {
            return Err(EngineError::Malformed(ctx));
        }
    }
    Ok(st)
}

fn has_shc2_ecg_bundle_profile(bundle: &JsonValue) -> bool {
    let Some(profiles) = bundle
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
    else {
        return false;
    };
    profiles.iter().any(|p| p.as_str() == Some(PROF_BUNDLE))
}

fn is_leap(y: i32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)
}

fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if is_leap(y) { 29 } else { 28 },
        _ => 0,
    }
}

fn parse_u32_digits(b: &[u8]) -> Option<u32> {
    if b.is_empty() {
        return None;
    }
    let mut acc = 0u32;
    for &c in b {
        if !c.is_ascii_digit() {
            return None;
        }
        acc = acc.checked_mul(10)?.checked_add((c - b'0') as u32)?;
    }
    Some(acc)
}

fn is_valid_fhir_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let (Some(y), Some(mo), Some(d)) = (
        parse_u32_digits(&b[0..4]),
        parse_u32_digits(&b[5..7]),
        parse_u32_digits(&b[8..10]),
    ) else {
        return false;
    };
    let y = y as i32;
    (1800..=2099).contains(&y) && (1..=12).contains(&mo) && d >= 1 && d <= days_in_month(y, mo)
}

/// Validate FHIR date or dateTime (`YYYY-MM-DD`, `YYYY-MM-DDTHH:MM:SS(.fff)?(Z|±HH:MM)`).
fn is_valid_ecg_datetime(s: &str) -> bool {
    if is_valid_fhir_date(s) {
        return true;
    }
    let b = s.as_bytes();
    if b.len() < 20 || !is_valid_fhir_date(&s[..10]) || b[10] != b'T' || b[13] != b':' || b[16] != b':' {
        return false;
    }
    let (Some(hh), Some(mi), Some(ss)) = (
        parse_u32_digits(&b[11..13]),
        parse_u32_digits(&b[14..16]),
        parse_u32_digits(&b[17..19]),
    ) else {
        return false;
    };
    if hh > 23 || mi > 59 || ss > 59 {
        return false;
    }
    let mut pos = 19usize;
    if pos < b.len() && b[pos] == b'.' {
        pos += 1;
        let start = pos;
        while pos < b.len() && b[pos].is_ascii_digit() {
            pos += 1;
        }
        if pos == start || pos - start > 9 {
            return false;
        }
    }
    let tz = &b[pos..];
    if tz == b"Z" {
        return true;
    }
    if tz.len() == 6 && (tz[0] == b'+' || tz[0] == b'-') && tz[3] == b':' {
        let (Some(oh), Some(om)) = (parse_u32_digits(&tz[1..3]), parse_u32_digits(&tz[4..6])) else {
            return false;
        };
        if om < 60 && (oh < 14 || (oh == 14 && om == 0)) {
            return true;
        }
    }
    false
}

/// Parse positive decimal JSON number text into exact integer milli-units (`round(v * 1000)`),
/// rejecting numbers with >3 fractional digits or non-finite/negative forms.
fn parse_milli_x1000(num_str: &str) -> Option<u64> {
    if num_str.is_empty() || num_str.starts_with('-') || num_str.contains('e') || num_str.contains('E') {
        return None;
    }
    if let Some((w, f)) = num_str.split_once('.') {
        if f.is_empty() {
            return None;
        }
        let trimmed = f.trim_end_matches('0');
        if trimmed.len() > 3 {
            return None;
        }
        let whole: u64 = w.parse().ok()?;
        let mut frac: u64 = 0;
        let bytes = trimmed.as_bytes();
        for i in 0..3 {
            frac *= 10;
            if i < bytes.len() {
                if !bytes[i].is_ascii_digit() {
                    return None;
                }
                frac += (bytes[i] - b'0') as u64;
            }
        }
        whole.checked_mul(1000)?.checked_add(frac)
    } else {
        let whole: u64 = num_str.parse().ok()?;
        whole.checked_mul(1000)
    }
}

fn format_milli_x1000(milli: u64) -> String {
    let whole = milli / 1000;
    let frac = milli % 1000;
    if frac == 0 {
        format!("{whole}")
    } else if frac % 100 == 0 {
        format!("{whole}.{}", frac / 100)
    } else if frac % 10 == 0 {
        format!("{whole}.{:02}", frac / 10)
    } else {
        format!("{whole}.{frac:03}")
    }
}

fn validate_period_hz(period_str: &str) -> Result<u64> {
    let pm = parse_milli_x1000(period_str)
        .ok_or(EngineError::Malformed("invalid SampledData.period decimal"))?;
    if pm < 1000 || pm > 20_000 {
        return Err(EngineError::Malformed("SampledData.period out of 50..=1000 Hz range"));
    }
    let fs0 = (1_000_000 + pm / 2) / pm;
    for cand in [fs0.saturating_sub(1), fs0, fs0 + 1] {
        if (MIN_SAMPLE_RATE_HZ..=MAX_SAMPLE_RATE_HZ).contains(&cand) {
            let expected = (1_000_000 + cand / 2) / cand;
            if expected == pm {
                return Ok(pm);
            }
        }
    }
    Err(EngineError::Malformed("SampledData.period does not correspond to integer Hz (50..=1000)"))
}

fn validate_factor_uv(factor_str: &str) -> Result<u64> {
    let fm = parse_milli_x1000(factor_str)
        .ok_or(EngineError::Malformed("invalid SampledData.factor decimal"))?;
    if !(MIN_UV_PER_UNIT..=MAX_UV_PER_UNIT).contains(&fm) {
        return Err(EngineError::Malformed("SampledData.factor out of 1..=1000 uV/unit range"));
    }
    Ok(fm)
}

/// Strictly parse space-separated canonical integers (`-32768..=32767` for direct leads,
/// `-65535..=65535` for derived leads). Rejects leading zeros (`01`), `-0`, double spaces, floats!
fn parse_strict_samples(data: &str, min_v: i64, max_v: i64) -> Result<Vec<i64>> {
    if data.is_empty() || data.starts_with(' ') || data.ends_with(' ') {
        return Err(EngineError::Malformed("invalid SampledData.data whitespace"));
    }
    let mut out = Vec::new();
    for tok in data.split(' ') {
        if tok.is_empty() {
            return Err(EngineError::Malformed("double space in SampledData.data"));
        }
        let b = tok.as_bytes();
        let (neg, digits) = if b[0] == b'-' {
            if b.len() < 2 {
                return Err(EngineError::Malformed("bare minus in SampledData.data"));
            }
            (true, &b[1..])
        } else {
            (false, b)
        };
        if digits.len() > 1 && digits[0] == b'0' {
            return Err(EngineError::Malformed("leading zero in SampledData.data integer"));
        }
        if neg && digits == b"0" {
            return Err(EngineError::Malformed("-0 not allowed in SampledData.data"));
        }
        let mut acc: i64 = 0;
        for &c in digits {
            if !c.is_ascii_digit() {
                return Err(EngineError::Malformed("non-integer token in SampledData.data"));
            }
            acc = acc
                .checked_mul(10)
                .and_then(|v| v.checked_add((c - b'0') as i64))
                .ok_or(EngineError::Malformed("SampledData integer overflow"))?;
        }
        let val = if neg { -acc } else { acc };
        if val < min_v || val > max_v {
            return Err(EngineError::Malformed("SampledData sample out of allowed range"));
        }
        out.push(val);
        if out.len() > MAX_SAMPLES_PER_LEAD {
            return Err(EngineError::Limit("ECG lead exceeds 12,000 samples limit"));
        }
    }
    if out.is_empty() {
        return Err(EngineError::Malformed("empty SampledData.data"));
    }
    Ok(out)
}

fn make_proc_category() -> JsonValue {
    JsonValue::Array(vec![obj(vec![(
        "coding",
        JsonValue::Array(vec![obj(vec![
            ("system", s(SYS_OBS_CAT)),
            ("code", s("procedure")),
            ("display", s("Procedure")),
        ])]),
    )])])
}

fn make_origin() -> JsonValue {
    obj(vec![
        ("value", JsonValue::Number(String::from("0"))),
        ("unit", s("mV")),
        ("system", s(SYS_UCUM)),
        ("code", s("mV")),
    ])
}

fn make_derived_tag() -> JsonValue {
    JsonValue::Array(vec![obj(vec![
        ("system", s(SYS_PROVENANCE)),
        ("code", s("codec-derived")),
        ("display", s(DISP_DERIVED_TAG)),
    ])])
}

fn make_builtin_lead_code(idx: usize) -> JsonValue {
    let m = &BUILTIN_LEADS[idx];
    obj(vec![
        (
            "coding",
            JsonValue::Array(vec![obj(vec![
                ("system", s(SYS_MDC)),
                ("code", s(m.mdc_code)),
                ("display", s(m.mdc_display)),
            ])]),
        ),
        ("text", s(&format!("ECG Lead {}", m.name))),
    ])
}

fn match_builtin_lead_code(cc: &JsonValue) -> Option<usize> {
    let codings = cc.get("coding")?.as_array()?;
    if codings.len() != 1 {
        return None;
    }
    let c0 = &codings[0];
    if c0.get("system").and_then(|v| v.as_str()) != Some(SYS_MDC) {
        return None;
    }
    let code = c0.get("code")?.as_str()?;
    let disp = c0.get("display").and_then(|v| v.as_str());
    if let Some(txt) = cc.get("text").and_then(|v| v.as_str()) {
        let rest = txt.strip_prefix("ECG Lead ")?;
        for (i, m) in BUILTIN_LEADS.iter().enumerate() {
            if m.name == rest
                && m.mdc_code == code
                && (disp.is_none() || disp == Some(m.mdc_display))
            {
                return Some(i);
            }
        }
        None
    } else {
        for (i, m) in BUILTIN_LEADS.iter().take(12).enumerate() {
            if m.mdc_code == code && (disp.is_none() || disp == Some(m.mdc_display)) {
                return Some(i);
            }
        }
        None
    }
}

fn validate_codeable_concept(cc: &JsonValue, is_interp: bool) -> Result<JsonValue> {
    check_allowed_keys(cc, &["coding", "text"], "invalid CodeableConcept in closed ECG bundle")?;
    let mut out: Vec<(&str, JsonValue)> = Vec::new();
    let mut has_any = false;
    if let Some(codings_val) = cc.get("coding") {
        let Some(arr) = codings_val.as_array() else {
            return Err(EngineError::Malformed("CodeableConcept.coding must be array"));
        };
        let max_c = if is_interp { 1 } else { 4 };
        if arr.is_empty() || arr.len() > max_c {
            return Err(EngineError::Malformed("CodeableConcept.coding length out of bounds"));
        }
        let mut c_out = Vec::with_capacity(arr.len());
        for c in arr {
            check_allowed_keys(c, &["system", "code", "display"], "invalid Coding in closed ECG bundle")?;
            let mut cf = Vec::new();
            let has_code_or_disp = c.get("code").is_some() || c.get("display").is_some();
            if is_interp && !has_code_or_disp {
                return Err(EngineError::Malformed(
                    "interpretation.coding requires code or display",
                ));
            }
            if let Some(sys) = c.get("system") {
                cf.push(("system", s(check_no_ctrl_str(sys, 160, "invalid Coding.system")?)));
            }
            if let Some(code) = c.get("code") {
                cf.push(("code", s(check_no_ctrl_str(code, 80, "invalid Coding.code")?)));
            }
            if let Some(disp) = c.get("display") {
                cf.push(("display", s(check_no_ctrl_str(disp, 160, "invalid Coding.display")?)));
            }
            if cf.is_empty() {
                return Err(EngineError::Malformed("empty Coding in closed ECG bundle"));
            }
            c_out.push(obj(cf));
        }
        out.push(("coding", JsonValue::Array(c_out)));
        has_any = true;
    }
    if let Some(txt) = cc.get("text") {
        let t = if is_interp {
            check_multiline_str(txt, 240, "invalid interpretation.text")?
        } else {
            check_no_ctrl_str(txt, 240, "invalid CodeableConcept.text")?
        };
        out.push(("text", s(t)));
        has_any = true;
    }
    if !has_any {
        return Err(EngineError::Malformed("CodeableConcept requires coding or text"));
    }
    Ok(obj(out))
}

fn check_ref_matches(
    ref_obj: &JsonValue,
    target_fu: Option<&str>,
    target_rt: &str,
    target_id: Option<&str>,
    ctx: &'static str,
) -> Result<()> {
    check_allowed_keys(ref_obj, &["reference"], ctx)?;
    let r = check_no_ctrl_str(
        ref_obj.get("reference").ok_or(EngineError::Malformed(ctx))?,
        160,
        ctx,
    )?;
    if let Some(fu) = target_fu {
        if r == fu {
            return Ok(());
        }
    }
    if let Some(id) = target_id {
        if let Some(rest) = r.strip_prefix(target_rt).and_then(|x| x.strip_prefix('/')) {
            if rest == id {
                return Ok(());
            }
        }
    }
    Err(EngineError::Malformed(ctx))
}

fn validate_proc_category(cat: Option<&JsonValue>) -> Result<()> {
    let arr = cat
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("ECG Observation requires category"))?;
    if arr.len() != 1 {
        return Err(EngineError::Malformed("ECG Observation.category length must be 1"));
    }
    check_allowed_keys(&arr[0], &["coding"], "invalid ECG category")?;
    let codings = arr[0]
        .get("coding")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("ECG category.coding required"))?;
    if codings.len() != 1 {
        return Err(EngineError::Malformed("ECG category.coding length must be 1"));
    }
    check_allowed_keys(&codings[0], &["system", "code", "display"], "invalid ECG category coding")?;
    if codings[0].get("system").and_then(|v| v.as_str()) != Some(SYS_OBS_CAT)
        || codings[0].get("code").and_then(|v| v.as_str()) != Some("procedure")
    {
        return Err(EngineError::Malformed("ECG Observation.category must be procedure"));
    }
    Ok(())
}

fn validate_closed_meta(meta: Option<&JsonValue>, expected_profile: &str) -> Result<()> {
    let Some(m) = meta else {
        return Ok(());
    };
    check_allowed_keys(m, &["profile"], "unexpected meta field in closed ECG bundle")?;
    if let Some(p) = m.get("profile") {
        let Some(arr) = p.as_array() else {
            return Err(EngineError::Malformed("meta.profile must be array"));
        };
        if arr.len() != 1 || arr[0].as_str() != Some(expected_profile) {
            return Err(EngineError::Malformed("unexpected meta.profile in closed ECG bundle"));
        }
    }
    Ok(())
}

fn is_derived_obs(res: &JsonValue) -> bool {
    if res.get("derivedFrom").is_some() {
        return true;
    }
    if let Some(m) = res.get("meta") {
        if m.get("tag").is_some() {
            return true;
        }
        if let Some(arr) = m.get("profile").and_then(|v| v.as_array()) {
            if arr.iter().any(|p| p.as_str() == Some(PROF_DERIVED_OBS)) {
                return true;
            }
        }
    }
    false
}

fn validate_derived_meta(meta: Option<&JsonValue>) -> Result<()> {
    let m = meta.ok_or(EngineError::Malformed("derived lead Observation missing meta"))?;
    check_allowed_keys(m, &["profile", "tag"], "invalid derived lead meta")?;
    let profs = m
        .get("profile")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("derived lead missing meta.profile"))?;
    if profs.len() != 1 || profs[0].as_str() != Some(PROF_DERIVED_OBS) {
        return Err(EngineError::Malformed("derived lead wrong meta.profile"));
    }
    let tags = m
        .get("tag")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("derived lead missing required codec-derived meta.tag"))?;
    if tags.len() != 1 {
        return Err(EngineError::Malformed("derived lead meta.tag must have 1 tag"));
    }
    check_allowed_keys(&tags[0], &["system", "code", "display"], "invalid derived lead meta.tag")?;
    if tags[0].get("system").and_then(|v| v.as_str()) != Some(SYS_PROVENANCE)
        || tags[0].get("code").and_then(|v| v.as_str()) != Some("codec-derived")
    {
        return Err(EngineError::Malformed("derived lead meta.tag must be codec-derived"));
    }
    Ok(())
}

fn validate_patient(res: &JsonValue) -> Result<JsonValue> {
    check_allowed_keys(
        res,
        &["resourceType", "id", "meta", "name", "birthDate"],
        "unsupported field in closed ECG Patient",
    )?;
    validate_closed_meta(res.get("meta"), PROF_PATIENT)?;
    let mut out = vec![("resourceType", s("Patient"))];
    if let Some(names) = res.get("name") {
        let arr = names
            .as_array()
            .ok_or(EngineError::Malformed("Patient.name must be array"))?;
        if arr.len() != 1 {
            return Err(EngineError::Malformed("Patient.name length must be 1"));
        }
        check_allowed_keys(&arr[0], &["family", "given"], "unsupported Patient.name field")?;
        let mut nf = Vec::new();
        if let Some(f) = arr[0].get("family") {
            nf.push(("family", s(check_no_ctrl_str(f, 80, "invalid Patient.name.family")?)));
        }
        if let Some(g) = arr[0].get("given") {
            let garr = g
                .as_array()
                .ok_or(EngineError::Malformed("Patient.name.given must be array"))?;
            if garr.is_empty() || garr.len() > 4 {
                return Err(EngineError::Malformed("Patient.name.given count out of bounds"));
            }
            let mut go = Vec::with_capacity(garr.len());
            for item in garr {
                go.push(s(check_no_ctrl_str(item, 80, "invalid Patient.name.given")?));
            }
            nf.push(("given", JsonValue::Array(go)));
        }
        if nf.is_empty() {
            return Err(EngineError::Malformed("empty Patient.name"));
        }
        out.push(("name", JsonValue::Array(vec![obj(nf)])));
    }
    if let Some(bd) = res.get("birthDate") {
        let bds = check_no_ctrl_str(bd, 10, "invalid Patient.birthDate")?;
        if !is_valid_fhir_date(bds) {
            return Err(EngineError::Malformed("invalid Patient.birthDate format"));
        }
        out.push(("birthDate", s(bds)));
    }
    Ok(obj(out))
}

fn validate_device(res: &JsonValue) -> Result<JsonValue> {
    check_allowed_keys(
        res,
        &["resourceType", "id", "meta", "deviceName", "version"],
        "unsupported field in closed ECG Device",
    )?;
    validate_closed_meta(res.get("meta"), PROF_DEVICE)?;
    let mut out = vec![("resourceType", s("Device"))];
    let dns = res
        .get("deviceName")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("closed ECG Device requires deviceName"))?;
    if dns.len() != 1 {
        return Err(EngineError::Malformed("Device.deviceName length must be 1"));
    }
    check_allowed_keys(&dns[0], &["name", "type"], "invalid Device.deviceName")?;
    let dname = check_no_ctrl_str(
        dns[0]
            .get("name")
            .ok_or(EngineError::Malformed("Device.deviceName.name required"))?,
        160,
        "invalid Device.deviceName.name",
    )?;
    if let Some(dt) = dns[0].get("type") {
        if dt.as_str() != Some("user-friendly-name") {
            return Err(EngineError::Malformed("Device.deviceName.type must be user-friendly-name"));
        }
    }
    out.push(("deviceName", JsonValue::Array(vec![obj(vec![("name", s(dname))])])));
    if let Some(vers) = res.get("version") {
        let arr = vers
            .as_array()
            .ok_or(EngineError::Malformed("Device.version must be array"))?;
        if arr.len() != 1 {
            return Err(EngineError::Malformed("Device.version length must be 1"));
        }
        check_allowed_keys(&arr[0], &["value"], "invalid Device.version")?;
        let vv = check_no_ctrl_str(
            arr[0]
                .get("value")
                .ok_or(EngineError::Malformed("Device.version.value required"))?,
            80,
            "invalid Device.version.value",
        )?;
        out.push(("version", JsonValue::Array(vec![obj(vec![("value", s(vv))])])));
    }
    Ok(obj(out))
}

struct ParsedObs<'a> {
    full_url: Option<&'a str>,
    id: Option<&'a str>,
    derived: bool,
    builtin_lead: Option<usize>,
    code_cc: JsonValue,
    effective: String,
    period_milli: u64,
    factor_milli: u64,
    samples: Vec<i64>,
    interpretation: Option<JsonValue>,
    note: Option<String>,
    derived_from: Option<Vec<String>>,
}

fn validate_obs<'a>(
    full_url: Option<&'a str>,
    res: &'a JsonValue,
    pat_fu: Option<&str>,
    pat_id: Option<&str>,
    dev_fu: Option<&str>,
    dev_id: Option<&str>,
    has_device: bool,
) -> Result<ParsedObs<'a>> {
    let derived = is_derived_obs(res);
    if derived {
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
                "effectiveDateTime",
                "valueSampledData",
                "interpretation",
                "note",
                "device",
                "derivedFrom",
            ],
            "unsupported field in closed ECG derived lead Observation",
        )?;
        validate_derived_meta(res.get("meta"))?;
    } else {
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
                "effectiveDateTime",
                "valueSampledData",
                "interpretation",
                "note",
                "device",
            ],
            "unsupported field in closed ECG lead Observation",
        )?;
        validate_closed_meta(res.get("meta"), PROF_LEAD_OBS)?;
    }

    if res.get("status").and_then(|v| v.as_str()) != Some("final") {
        return Err(EngineError::Malformed("ECG Observation.status must be final"));
    }
    validate_proc_category(res.get("category"))?;

    let code_raw = res
        .get("code")
        .ok_or(EngineError::Malformed("ECG Observation missing code"))?;
    let code_cc = validate_codeable_concept(code_raw, false)?;
    let builtin_lead = match_builtin_lead_code(&code_cc);

    let subj = res
        .get("subject")
        .ok_or(EngineError::Malformed("ECG Observation missing subject"))?;
    check_ref_matches(subj, pat_fu, "Patient", pat_id, "dangling ECG subject reference")?;

    if has_device {
        let dref = res
            .get("device")
            .ok_or(EngineError::Malformed("ECG Observation missing device reference"))?;
        check_ref_matches(dref, dev_fu, "Device", dev_id, "dangling ECG device reference")?;
    } else if res.get("device").is_some() {
        return Err(EngineError::Malformed("dangling ECG device reference"));
    }

    let eff = check_no_ctrl_str(
        res.get("effectiveDateTime")
            .ok_or(EngineError::Malformed("ECG Observation missing effectiveDateTime"))?,
        40,
        "invalid effectiveDateTime",
    )?;
    if !is_valid_ecg_datetime(eff) {
        return Err(EngineError::Malformed("invalid ECG effectiveDateTime format"));
    }

    let sd = res
        .get("valueSampledData")
        .ok_or(EngineError::Malformed("ECG Observation missing valueSampledData"))?;
    check_allowed_keys(
        sd,
        &["origin", "period", "factor", "dimensions", "data"],
        "unsupported field in valueSampledData",
    )?;
    let origin = sd
        .get("origin")
        .ok_or(EngineError::Malformed("valueSampledData missing origin"))?;
    check_allowed_keys(
        origin,
        &["value", "unit", "system", "code"],
        "invalid valueSampledData.origin",
    )?;
    if origin.get("value").and_then(|v| v.as_exact_i64()) != Some(0)
        || origin.get("unit").and_then(|v| v.as_str()) != Some("mV")
        || origin.get("system").and_then(|v| v.as_str()) != Some(SYS_UCUM)
        || origin.get("code").and_then(|v| v.as_str()) != Some("mV")
    {
        return Err(EngineError::Malformed("valueSampledData.origin must be 0 mV"));
    }
    if sd.get("dimensions").and_then(|v| v.as_exact_i64()) != Some(1) {
        return Err(EngineError::Malformed("valueSampledData.dimensions must be 1"));
    }
    let period_str = sd
        .get("period")
        .and_then(|v| v.as_number_str())
        .ok_or(EngineError::Malformed("valueSampledData.period required"))?;
    let period_milli = validate_period_hz(period_str)?;

    let factor_str = sd
        .get("factor")
        .and_then(|v| v.as_number_str())
        .ok_or(EngineError::Malformed("valueSampledData.factor required"))?;
    let factor_milli = validate_factor_uv(factor_str)?;

    let data_str = sd
        .get("data")
        .and_then(|v| v.as_str())
        .ok_or(EngineError::Malformed("valueSampledData.data required"))?;
    let (min_s, max_s) = if derived {
        (-65535, 65535)
    } else {
        (-32768, 32767)
    };
    let samples = parse_strict_samples(data_str, min_s, max_s)?;

    let interpretation = if let Some(iv) = res.get("interpretation") {
        let arr = iv
            .as_array()
            .ok_or(EngineError::Malformed("interpretation must be array"))?;
        if arr.len() != 1 {
            return Err(EngineError::Malformed("interpretation length must be 1"));
        }
        Some(validate_codeable_concept(&arr[0], true)?)
    } else {
        None
    };

    let note = if let Some(nv) = res.get("note") {
        let arr = nv
            .as_array()
            .ok_or(EngineError::Malformed("note must be array"))?;
        if arr.len() != 1 {
            return Err(EngineError::Malformed("note length must be 1"));
        }
        check_allowed_keys(&arr[0], &["text"], "invalid Annotation in note")?;
        Some(String::from(check_multiline_str(
            arr[0]
                .get("text")
                .ok_or(EngineError::Malformed("note.text required"))?,
            240,
            "invalid note.text",
        )?))
    } else {
        None
    };

    let derived_from = if derived {
        let df = res
            .get("derivedFrom")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("derived lead missing derivedFrom"))?;
        if df.len() != 2 {
            return Err(EngineError::Malformed("derived lead derivedFrom must have 2 refs"));
        }
        let mut refs = Vec::with_capacity(2);
        for item in df {
            check_allowed_keys(item, &["reference"], "invalid derivedFrom reference")?;
            refs.push(String::from(check_no_ctrl_str(
                item.get("reference")
                    .ok_or(EngineError::Malformed("derivedFrom missing reference"))?,
                160,
                "invalid derivedFrom.reference",
            )?));
        }
        Some(refs)
    } else {
        None
    };

    Ok(ParsedObs {
        full_url,
        id: res.get("id").and_then(|v| v.as_str()),
        derived,
        builtin_lead,
        code_cc,
        effective: String::from(eff),
        period_milli,
        factor_milli,
        samples,
        interpretation,
        note,
        derived_from,
    })
}

fn ref_matches_obs(r: &str, obs: &ParsedObs<'_>) -> bool {
    if let Some(fu) = obs.full_url {
        if r == fu {
            return true;
        }
    }
    if let Some(id) = obs.id {
        if let Some(rest) = r.strip_prefix("Observation/") {
            if rest == id {
                return true;
            }
        }
    }
    false
}

fn format_samples(samples: &[i64]) -> String {
    let mut out = String::with_capacity(samples.len() * 5);
    for (i, &v) in samples.iter().enumerate() {
        if i > 0 {
            out.push(' ');
        }
        use core::fmt::Write;
        let _ = write!(&mut out, "{v}");
    }
    out
}

fn strip_closed_ecg_bundle(bundle: &JsonValue) -> Result<JsonValue> {
    check_allowed_keys(
        bundle,
        &["resourceType", "meta", "type", "entry"],
        "unsupported field in closed shc2-ecg-strip-bundle",
    )?;
    validate_closed_meta(bundle.get("meta"), PROF_BUNDLE)?;
    if bundle.get("type").and_then(|v| v.as_str()) != Some("collection") {
        return Err(EngineError::Malformed("closed ECG Bundle.type must be collection"));
    }

    let entries = bundle
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("closed ECG Bundle requires entry array"))?;

    let mut pat_entry: Option<(Option<&str>, &JsonValue)> = None;
    let mut dev_entry: Option<(Option<&str>, &JsonValue)> = None;
    let mut obs_raw: Vec<(Option<&str>, &JsonValue)> = Vec::new();

    for e in entries {
        check_allowed_keys(e, &["fullUrl", "resource"], "unsupported Bundle.entry field")?;
        let fu = match e.get("fullUrl") {
            Some(v) => Some(check_no_ctrl_str(v, 160, "invalid entry.fullUrl")?),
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
                    return Err(EngineError::Malformed("closed ECG bundle allows at most 1 Patient"));
                }
                pat_entry = Some((fu, res));
            }
            "Device" => {
                if dev_entry.is_some() {
                    return Err(EngineError::Malformed("closed ECG bundle allows at most 1 Device"));
                }
                dev_entry = Some((fu, res));
            }
            "Observation" => obs_raw.push((fu, res)),
            _ => {
                return Err(EngineError::Malformed(
                    "unsupported resourceType in closed shc2-ecg-strip-bundle",
                ));
            }
        }
    }

    let Some((pat_fu, pat_res)) = pat_entry else {
        return Err(EngineError::Malformed("closed ECG bundle requires 1 Patient"));
    };
    let pat_id = pat_res.get("id").and_then(|v| v.as_str());
    let mut lean_pat = validate_patient(pat_res)?;

    let (dev_fu, dev_id, lean_dev) = if let Some((dfu, dres)) = dev_entry {
        let did = dres.get("id").and_then(|v| v.as_str());
        (dfu, did, Some(validate_device(dres)?))
    } else {
        (None, None, None)
    };

    if obs_raw.is_empty() {
        return Err(EngineError::Malformed("closed ECG bundle requires at least 1 lead Observation"));
    }

    let mut direct: Vec<ParsedObs<'_>> = Vec::new();
    let mut derived: Vec<ParsedObs<'_>> = Vec::new();
    for (fu, res) in obs_raw {
        let po = validate_obs(fu, res, pat_fu, pat_id, dev_fu, dev_id, lean_dev.is_some())?;
        if po.derived {
            derived.push(po);
        } else {
            direct.push(po);
        }
    }

    if direct.is_empty() || direct.len() > MAX_LEADS {
        return Err(EngineError::Malformed("closed ECG direct lead count out of 1..=12"));
    }

    // Verify consistent metadata across ALL observations (direct + derived)
    let eff0 = &direct[0].effective;
    let period0 = direct[0].period_milli;
    let factor0 = direct[0].factor_milli;
    let n_samples = direct[0].samples.len();
    let interp0 = &direct[0].interpretation;
    let note0 = &direct[0].note;

    let mut total_direct_samples = 0usize;
    for o in direct.iter().chain(derived.iter()) {
        if o.effective != *eff0
            || o.period_milli != period0
            || o.factor_milli != factor0
            || o.samples.len() != n_samples
            || o.interpretation != *interp0
            || o.note != *note0
        {
            return Err(EngineError::Malformed(
                "all closed ECG lead Observations must share effectiveDateTime, period, factor, sample count, interpretation, and note",
            ));
        }
    }
    for o in &direct {
        total_direct_samples = total_direct_samples.saturating_add(o.samples.len());
    }
    if total_direct_samples > MAX_TOTAL_SAMPLES {
        return Err(EngineError::Limit("ECG bundle exceeds 24,000 total samples limit"));
    }

    // Verify & elide codec-derived Einthoven/Goldberger limb leads if present!
    let derive_limb_leads = if !derived.is_empty() {
        if direct.len() != 2 || direct[0].builtin_lead != Some(0) || direct[1].builtin_lead != Some(1) {
            return Err(EngineError::Malformed(
                "codec-derived limb leads require direct leads [I, II] in exact order",
            ));
        }
        if derived.len() != 4 {
            return Err(EngineError::Malformed(
                "codec-derived limb leads must include all 4 leads [III, aVR, aVL, aVF]",
            ));
        }
        let expected_ids: [(usize, u8); 4] = [(2, 1), (3, 2), (4, 3), (5, 4)];
        for (k, &(want_builtin, sub_tag)) in expected_ids.iter().enumerate() {
            let d_obs = &derived[k];
            if d_obs.builtin_lead != Some(want_builtin) {
                return Err(EngineError::Malformed(
                    "codec-derived limb leads must appear in exact order [III, aVR, aVL, aVF]",
                ));
            }
            let Some(ref df) = d_obs.derived_from else {
                return Err(EngineError::Malformed("derived lead missing derivedFrom"));
            };
            if !ref_matches_obs(&df[0], &direct[0]) || !ref_matches_obs(&df[1], &direct[1]) {
                return Err(EngineError::Malformed(
                    "derived lead derivedFrom must reference [Lead I, Lead II]",
                ));
            }
            // Exact integer sample-by-sample Einthoven/Goldberger verification!
            for i in 0..n_samples {
                let want_val = einthoven_predict(sub_tag, direct[0].samples[i], direct[1].samples[i])
                    .ok_or(EngineError::Malformed("internal einthoven formula error"))?;
                if d_obs.samples[i] != want_val {
                    return Err(EngineError::Malformed(
                        "tampered codec-derived ECG limb lead waveform does not match leads I & II",
                    ));
                }
            }
        }
        true
    } else {
        false
    };

    if derive_limb_leads {
        lean_pat.obj_set(String::from("id"), s(MARKER_DERIVE_PATIENT_ID));
    }

    let mut lean_entries: Vec<JsonValue> = Vec::with_capacity(2 + direct.len());
    lean_entries.push(obj(vec![("resource", lean_pat)]));
    if let Some(ld) = lean_dev {
        lean_entries.push(obj(vec![("resource", ld)]));
    }

    for (k, o) in direct.iter().enumerate() {
        let mut r_fields: Vec<(&str, JsonValue)> = vec![("resourceType", s("Observation"))];
        if let Some(bi) = o.builtin_lead {
            // Compact built-in lead code to {"text": "<name>"}
            r_fields.push(("code", obj(vec![("text", s(BUILTIN_LEADS[bi].name))])));
        } else {
            // Escape hypothetical custom text-only CodeableConcept whose text matches a built-in name or starts with "!"
            let mut cc = o.code_cc.clone();
            if cc.get("coding").is_none() {
                if let Some(t) = cc.get("text").and_then(|v| v.as_str()) {
                    let needs_esc =
                        t.starts_with('!') || BUILTIN_LEADS.iter().any(|b| b.name == t);
                    if needs_esc {
                        let esc = format!("!{t}");
                        cc.obj_set(String::from("text"), s(&esc));
                    }
                }
            }
            r_fields.push(("code", cc));
        }

        let mut sd_fields: Vec<(&str, JsonValue)> = Vec::new();
        if k == 0 {
            r_fields.push(("effectiveDateTime", s(&o.effective)));
            sd_fields.push(("period", JsonValue::Number(format_milli_x1000(o.period_milli))));
            sd_fields.push(("factor", JsonValue::Number(format_milli_x1000(o.factor_milli))));
        }
        sd_fields.push(("data", s(&format_samples(&o.samples))));
        r_fields.push(("valueSampledData", obj(sd_fields)));

        if k == 0 {
            if let Some(ref iv) = o.interpretation {
                r_fields.push(("interpretation", JsonValue::Array(vec![iv.clone()])));
            }
            if let Some(ref nv) = o.note {
                r_fields.push(("note", JsonValue::Array(vec![obj(vec![("text", s(nv))])])));
            }
        }
        lean_entries.push(obj(vec![("resource", obj(r_fields))]));
    }

    Ok(obj(vec![
        ("resourceType", s("Bundle")),
        ("entry", JsonValue::Array(lean_entries)),
    ]))
}

fn hydrate_closed_ecg_bundle(lean: &JsonValue) -> Result<JsonValue> {
    let entries = lean
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("lean closed ECG bundle missing entry"))?;
    if entries.len() < 2 {
        return Err(EngineError::Malformed("lean closed ECG bundle too short"));
    }

    let pat_src = entries[0]
        .get("resource")
        .ok_or(EngineError::Malformed("missing lean ECG Patient"))?;
    if pat_src.get("resourceType").and_then(|v| v.as_str()) != Some("Patient") {
        return Err(EngineError::Malformed("entry 0 must be Patient"));
    }
    let derive_limb_leads = pat_src.get("id").and_then(|v| v.as_str()) == Some(MARKER_DERIVE_PATIENT_ID);

    let mut pat_fields: Vec<(&str, JsonValue)> = vec![
        ("resourceType", s("Patient")),
        ("id", s("0")),
        ("meta", obj(vec![("profile", JsonValue::Array(vec![s(PROF_PATIENT)]))])),
    ];
    for k in ["name", "birthDate"] {
        if let Some(v) = pat_src.get(k) {
            pat_fields.push((k, v.clone()));
        }
    }

    let mut out_entries: Vec<JsonValue> = Vec::new();
    out_entries.push(obj(vec![
        ("fullUrl", s("resource:0")),
        ("resource", obj(pat_fields)),
    ]));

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
        if let Some(dns) = dev_src.get("deviceName").and_then(|v| v.as_array()) {
            let mut hdns = Vec::with_capacity(dns.len());
            for dn in dns {
                let mut dnc = dn.clone();
                if dnc.get("type").is_none() {
                    dnc.obj_set(String::from("type"), s("user-friendly-name"));
                }
                hdns.push(dnc);
            }
            dev_fields.push(("deviceName", JsonValue::Array(hdns)));
        }
        if let Some(ver) = dev_src.get("version") {
            dev_fields.push(("version", ver.clone()));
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
        return Err(EngineError::Malformed("lean closed ECG bundle missing lead Observations"));
    }

    let first_r = entries[obs_start]
        .get("resource")
        .ok_or(EngineError::Malformed("missing lean ECG lead 0"))?;
    let shared_eff = first_r
        .get("effectiveDateTime")
        .ok_or(EngineError::Malformed("lean ECG lead 0 missing effectiveDateTime"))?
        .clone();
    let first_sd = first_r
        .get("valueSampledData")
        .ok_or(EngineError::Malformed("lean ECG lead 0 missing valueSampledData"))?;
    let shared_period = first_sd
        .get("period")
        .ok_or(EngineError::Malformed("lean ECG lead 0 missing period"))?
        .clone();
    let shared_factor = first_sd
        .get("factor")
        .ok_or(EngineError::Malformed("lean ECG lead 0 missing factor"))?
        .clone();
    let shared_interp = first_r.get("interpretation").cloned();
    let shared_note = first_r.get("note").cloned();

    let mut direct_samples: Vec<Vec<i64>> = Vec::new();

    for (k, e) in entries[obs_start..].iter().enumerate() {
        let oid = obs_start + k;
        let r = e
            .get("resource")
            .ok_or(EngineError::Malformed("missing lean ECG Observation"))?;
        let code_src = r
            .get("code")
            .ok_or(EngineError::Malformed("lean ECG Observation missing code"))?;
        let code_hydrated = if code_src.get("coding").is_none() {
            if let Some(t) = code_src.get("text").and_then(|v| v.as_str()) {
                if let Some(unesc) = t.strip_prefix('!') {
                    obj(vec![("text", s(unesc))])
                } else if let Some(bi) = BUILTIN_LEADS.iter().position(|b| b.name == t) {
                    make_builtin_lead_code(bi)
                } else {
                    code_src.clone()
                }
            } else {
                code_src.clone()
            }
        } else {
            code_src.clone()
        };

        let data_str = r
            .get("valueSampledData")
            .and_then(|sd| sd.get("data"))
            .and_then(|d| d.as_str())
            .ok_or(EngineError::Malformed("lean ECG Observation missing data"))?;
        if derive_limb_leads && k < 2 {
            direct_samples.push(parse_strict_samples(data_str, -32768, 32767)?);
        }

        let mut r_fields: Vec<(&str, JsonValue)> = vec![
            ("resourceType", s("Observation")),
            ("id", s(&format!("{oid}"))),
            ("meta", obj(vec![("profile", JsonValue::Array(vec![s(PROF_LEAD_OBS)]))])),
            ("status", s("final")),
            ("category", make_proc_category()),
            ("code", code_hydrated),
            ("subject", obj(vec![("reference", s("resource:0"))])),
            ("effectiveDateTime", shared_eff.clone()),
            (
                "valueSampledData",
                obj(vec![
                    ("origin", make_origin()),
                    ("period", shared_period.clone()),
                    ("factor", shared_factor.clone()),
                    ("dimensions", JsonValue::Number(String::from("1"))),
                    ("data", s(data_str)),
                ]),
            ),
        ];
        if let Some(ref iv) = shared_interp {
            r_fields.push(("interpretation", iv.clone()));
        }
        if let Some(ref nv) = shared_note {
            r_fields.push(("note", nv.clone()));
        }
        if has_device {
            r_fields.push(("device", obj(vec![("reference", s("resource:1"))])));
        }

        out_entries.push(obj(vec![
            ("fullUrl", s(&format!("resource:{oid}"))),
            ("resource", obj(r_fields)),
        ]));
    }

    if derive_limb_leads {
        if direct_samples.len() != 2 || direct_samples[0].len() != direct_samples[1].len() {
            return Err(EngineError::Malformed(
                "cannot hydrate derived limb leads without simultaneous leads I & II",
            ));
        }
        let s1 = &direct_samples[0];
        let s2 = &direct_samples[1];
        let derived_from = JsonValue::Array(vec![
            obj(vec![("reference", s(&format!("resource:{obs_start}")))]),
            obj(vec![("reference", s(&format!("resource:{}", obs_start + 1)))]),
        ]);
        let derived_specs: [(usize, u8); 4] = [(2, 1), (3, 2), (4, 3), (5, 4)];
        for (d_idx, &(builtin_idx, sub_tag)) in derived_specs.iter().enumerate() {
            let oid = obs_start + 2 + d_idx;
            let mut derived_vals = Vec::with_capacity(s1.len());
            for i in 0..s1.len() {
                derived_vals.push(einthoven_predict(sub_tag, s1[i], s2[i]).unwrap());
            }
            let mut r_fields: Vec<(&str, JsonValue)> = vec![
                ("resourceType", s("Observation")),
                ("id", s(&format!("{oid}"))),
                (
                    "meta",
                    obj(vec![
                        ("profile", JsonValue::Array(vec![s(PROF_DERIVED_OBS)])),
                        ("tag", make_derived_tag()),
                    ]),
                ),
                ("status", s("final")),
                ("category", make_proc_category()),
                ("code", make_builtin_lead_code(builtin_idx)),
                ("subject", obj(vec![("reference", s("resource:0"))])),
                ("effectiveDateTime", shared_eff.clone()),
                (
                    "valueSampledData",
                    obj(vec![
                        ("origin", make_origin()),
                        ("period", shared_period.clone()),
                        ("factor", shared_factor.clone()),
                        ("dimensions", JsonValue::Number(String::from("1"))),
                        ("data", s(&format_samples(&derived_vals))),
                    ]),
                ),
            ];
            if let Some(ref iv) = shared_interp {
                r_fields.push(("interpretation", iv.clone()));
            }
            if let Some(ref nv) = shared_note {
                r_fields.push(("note", nv.clone()));
            }
            if has_device {
                r_fields.push(("device", obj(vec![("reference", s("resource:1"))])));
            }
            r_fields.push(("derivedFrom", derived_from.clone()));

            out_entries.push(obj(vec![
                ("fullUrl", s(&format!("resource:{oid}"))),
                ("resource", obj(r_fields)),
            ]));
        }
    }

    Ok(obj(vec![
        ("resourceType", s("Bundle")),
        ("meta", obj(vec![("profile", JsonValue::Array(vec![s(PROF_BUNDLE)]))])),
        ("type", s("collection")),
        ("entry", JsonValue::Array(out_entries)),
    ]))
}

fn strip_open_world_ecg_bundle(bundle: &JsonValue) -> Result<JsonValue> {
    let mut b = bundle.clone();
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
    Ok(b)
}

fn hydrate_open_world_ecg_bundle(lean: &JsonValue) -> Result<JsonValue> {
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
    Ok(b)
}

impl InvariantHook for EcgInvariantHook {
    fn id(&self) -> &'static str {
        "ecg-strip-invariants-v3"
    }

    fn strip(&self, bundle: &JsonValue) -> Result<JsonValue> {
        if has_shc2_ecg_bundle_profile(bundle) {
            strip_closed_ecg_bundle(bundle)
        } else {
            strip_open_world_ecg_bundle(bundle)
        }
    }

    fn hydrate(&self, lean: &JsonValue) -> Result<JsonValue> {
        if lean.get("type").is_none() {
            hydrate_closed_ecg_bundle(lean)
        } else {
            hydrate_open_world_ecg_bundle(lean)
        }
    }
}
