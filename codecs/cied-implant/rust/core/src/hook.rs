//! Hook 1 (`CiedInvariantHook`) for `cied-implant` v3:
//!
//! - **Dual-Mode Contract:**
//!   1. **Closed-Profile Mode** (`Bundle.meta.profile` declares `shc2-cied-implant-bundle`):
//!      - Enforces strict closed-profile FHIR R4 validation (US Core Patient / Implantable Device /
//!        Organization derivatives, exact bounds & 0.1 resolution on quantities, cross-resource MRI
//!        status and `effectiveDateTime` consistency, `entered-in-error` rejection, duplicate-key
//!        and primitive-extension rejection, dangling reference rejection, etc.).
//!      - Projects the validated CIED card into a lean canonical FHIR R4 `Bundle` (stripping
//!        profile-fixed invariants, `meta.profile`, `id`, `fullUrl`, UCUM boilerplate, derived
//!        `Organization`/`Practitioner` wrapper entries, and repeated generator manufacturer/dates)
//!        so `shc2-fhir-engine` compresses it tightly with 1-byte `TPK2` ordinals.
//!      - Hydrates back deterministically into the exact canonical HL7 FHIR R4 `Bundle`
//!        (`resource:0..N-1`, exact field order, verified SNOMED/MDC/CIED displays & texts).
//!   2. **Open-World Zero-Coercion Mode** (`Bundle.meta.profile` does NOT declare
//!      `shc2-cied-implant-bundle`):
//!      - Zero closed-profile rejections, zero coercion, zero dropped entries, 100% lossless
//!        round-trip for arbitrary upstream CardX CIED / US Core / FHIR R4 bundles!

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use shc2_fhir_engine::{EngineError, InvariantHook, JsonValue, Result};

use crate::tables::*;

const MAX_GIVEN: usize = 4;
const MAX_LEADS: usize = 6;
const MAX_LEAD_MEASUREMENTS: usize = 6;
const MAX_CC_CODINGS: usize = 4;

const MAX_IDENT_LEN: usize = 128;
const MAX_TIMESTAMP_LEN: usize = 64;
const MAX_NAME_LEN: usize = 64;
const MAX_MFR_LEN: usize = 64;
const MAX_MODEL_LEN: usize = 64;
const MAX_SERIAL_LEN: usize = 48;
const MAX_DISTINCT_ID_LEN: usize = 64;
const MAX_LOT_LEN: usize = 48;
const MAX_UDI_DI_LEN: usize = 48;
const MAX_UDI_HR_LEN: usize = 128;
const MAX_CENTER_LEN: usize = 96;
const MAX_PHONE_LEN: usize = 32;
const MAX_NOTE_LEN: usize = 160;
const MAX_CC_SYSTEM_LEN: usize = 128;
const MAX_CC_CODE_LEN: usize = 64;
const MAX_CC_DISPLAY_LEN: usize = 128;
const MAX_CC_TEXT_LEN: usize = 240;

// ---------------------------------------------------------------------------
// JSON Helpers
// ---------------------------------------------------------------------------

fn js(s: &str) -> JsonValue {
    JsonValue::String(String::from(s))
}

fn jnum_u64(n: u64) -> JsonValue {
    JsonValue::Number(n.to_string())
}

fn jnum_tenths(tenths: u32) -> JsonValue {
    let whole = tenths / 10;
    let frac = tenths % 10;
    if frac == 0 {
        JsonValue::Number(whole.to_string())
    } else {
        JsonValue::Number(format!("{whole}.{frac}"))
    }
}

fn jobj(pairs: Vec<(&str, JsonValue)>) -> JsonValue {
    JsonValue::Object(
        pairs
            .into_iter()
            .map(|(k, v)| (String::from(k), v))
            .collect(),
    )
}

fn jref(r: &str) -> JsonValue {
    jobj(vec![("reference", js(r))])
}

fn jmeta(profile: &str) -> JsonValue {
    jobj(vec![("profile", JsonValue::Array(vec![js(profile)]))])
}

fn jlean_coding(sys: &str, code: &str) -> JsonValue {
    jobj(vec![(
        "coding",
        JsonValue::Array(vec![jobj(vec![("system", js(sys)), ("code", js(code))])]),
    )])
}

fn jsingle_cc(sys: &str, code: &str, disp: &str, text: Option<&str>) -> JsonValue {
    let mut pairs = vec![(
        "coding",
        JsonValue::Array(vec![jobj(vec![
            ("system", js(sys)),
            ("code", js(code)),
            ("display", js(disp)),
        ])]),
    )];
    if let Some(t) = text {
        pairs.push(("text", js(t)));
    }
    jobj(pairs)
}

fn jdual_cc(
    sys1: &str,
    code1: &str,
    disp1: &str,
    sys2: &str,
    code2: &str,
    disp2: &str,
    text: Option<&str>,
) -> JsonValue {
    let mut pairs = vec![(
        "coding",
        JsonValue::Array(vec![
            jobj(vec![
                ("system", js(sys1)),
                ("code", js(code1)),
                ("display", js(disp1)),
            ]),
            jobj(vec![
                ("system", js(sys2)),
                ("code", js(code2)),
                ("display", js(disp2)),
            ]),
        ]),
    )];
    if let Some(t) = text {
        pairs.push(("text", js(t)));
    }
    jobj(pairs)
}

fn jqty(val: JsonValue, unit: &str, ucum_code: &str) -> JsonValue {
    jobj(vec![
        ("value", val),
        ("unit", js(unit)),
        ("system", js(SYS_UCUM)),
        ("code", js(ucum_code)),
    ])
}

pub fn json_eq(a: &JsonValue, b: &JsonValue) -> bool {
    match (a, b) {
        (JsonValue::Null, JsonValue::Null) => true,
        (JsonValue::Bool(x), JsonValue::Bool(y)) => x == y,
        (JsonValue::Number(x), JsonValue::Number(y)) => x == y,
        (JsonValue::String(x), JsonValue::String(y)) => x == y,
        (JsonValue::Array(x), JsonValue::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y.iter()).all(|(u, v)| json_eq(u, v))
        }
        (JsonValue::Object(x), JsonValue::Object(y)) => {
            if x.len() != y.len() {
                return false;
            }
            for (k, v) in x {
                match y.iter().find(|(yk, _)| yk == k) {
                    Some((_, yv)) => {
                        if !json_eq(v, yv) {
                            return false;
                        }
                    }
                    None => return false,
                }
            }
            true
        }
        _ => false,
    }
}

fn is_closed_cied_bundle(bundle: &JsonValue) -> bool {
    bundle
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
        .is_some_and(|arr| {
            arr.iter()
                .any(|u| u.as_str() == Some(SHC2_CIED_BUNDLE_PROFILE))
        })
}

// ---------------------------------------------------------------------------
// Open-World Marker Escaping (0 bytes on closed-profile & meta-bearing OOD)
// ---------------------------------------------------------------------------

fn strip_open_world(bundle: &JsonValue) -> JsonValue {
    let mut b = bundle.clone();
    if b.get("meta").is_none() {
        b.obj_set(String::from("meta"), jobj(vec![("versionId", js("@ow"))]));
    } else if let Some(meta) = b.get_mut("meta") {
        if let Some(JsonValue::String(vid)) = meta.get_mut("versionId") {
            if vid.starts_with("@ow") || vid.starts_with("@@") {
                vid.insert(0, '@');
            }
        }
    }
    b
}

fn hydrate_open_world(lean: &JsonValue) -> JsonValue {
    let mut b = lean.clone();
    if let Some(meta) = b.get("meta") {
        if json_eq(meta, &jobj(vec![("versionId", js("@ow"))])) {
            b.obj_remove("meta");
            return b;
        }
    }
    if let Some(meta) = b.get_mut("meta") {
        if let Some(JsonValue::String(vid)) = meta.get_mut("versionId") {
            if vid.starts_with("@@ow") || vid.starts_with("@@@") {
                vid.remove(0);
            }
        }
    }
    b
}

// ---------------------------------------------------------------------------
// Intermediate Domain Model (Pure In-Memory Validation + Projection)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
struct CustomCoding {
    system: Option<String>,
    code: Option<String>,
    display: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct CustomCc {
    codings: Vec<CustomCoding>,
    text: Option<String>,
}

impl CustomCc {
    fn to_json(&self) -> JsonValue {
        let mut pairs: Vec<(&str, JsonValue)> = Vec::new();
        if !self.codings.is_empty() {
            let arr: Vec<JsonValue> = self
                .codings
                .iter()
                .map(|c| {
                    let mut cp: Vec<(&str, JsonValue)> = Vec::new();
                    if let Some(s) = &c.system {
                        cp.push(("system", js(s)));
                    }
                    if let Some(code) = &c.code {
                        cp.push(("code", js(code)));
                    }
                    if let Some(d) = &c.display {
                        cp.push(("display", js(d)));
                    }
                    jobj(cp)
                })
                .collect();
            pairs.push(("coding", JsonValue::Array(arr)));
        }
        if let Some(t) = &self.text {
            pairs.push(("text", js(t)));
        }
        jobj(pairs)
    }

    fn has_coding(&self, sys: &str, code: &str) -> bool {
        self.codings
            .iter()
            .any(|c| c.system.as_deref() == Some(sys) && c.code.as_deref() == Some(code))
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum CodeOrCustom {
    BuiltIn(u8),
    Custom(CustomCc),
}

#[derive(Clone, Debug, Default)]
struct DeviceExtra {
    udi_di: Option<String>,
    udi_hr: Option<String>,
    distinct_id: Option<String>,
    mfr_date: Option<String>,
    exp_date: Option<String>,
    lot_number: Option<String>,
}

#[derive(Clone, Debug)]
struct PatientInfo {
    ident_system: String,
    ident_value: String,
    family: String,
    given: Vec<String>,
    gender: Option<String>,
    birth_date: String,
}

#[derive(Clone, Debug)]
struct Electrophysiologist {
    name: String,
    phone: Option<String>,
}

#[derive(Clone, Debug)]
struct GeneratorInfo {
    device_type: CodeOrCustom,
    manufacturer: String,
    model: String,
    serial_number: String,
    extra: DeviceExtra,
    implant_date: Option<String>,
    implant_site: Option<CodeOrCustom>,
    implanting_center: Option<String>,
    ep: Option<Electrophysiologist>,
}

#[derive(Clone, Debug)]
struct MriSafetyInfo {
    status: CodeOrCustom,
    max_field_tenths: Option<u8>,
    whole_body_allowed: Option<bool>,
    max_sar_tenths: Option<u8>,
    mri_mode_required: Option<bool>,
    abandoned_leads_present: Option<bool>,
    conditions_note: Option<String>,
}

#[derive(Clone, Debug)]
struct LeadInfo {
    chamber: Option<CodeOrCustom>,
    function: CodeOrCustom,
    status: CodeOrCustom,
    manufacturer: String,
    model: String,
    serial_number: String,
    extra: DeviceExtra,
    implant_date: Option<String>,
    polarity: Option<CodeOrCustom>,
}

#[derive(Clone, Debug)]
struct SettingsInfo {
    pacing_mode: CodeOrCustom,
    lower_rate_bpm: u8,
    upper_track_bpm: Option<u8>,
    upper_sensor_bpm: Option<u8>,
    vt_zone_bpm: Option<u16>,
    vf_zone_bpm: Option<u16>,
    magnet_response: Option<CodeOrCustom>,
    pacemaker_dependent: Option<bool>,
}

#[derive(Clone, Debug)]
struct LeadMeasurementInfo {
    chamber: CodeOrCustom,
    impedance_ohms: Option<u16>,
    threshold_tenths_v: Option<u8>,
    sensing_tenths_mv: Option<u16>,
}

#[derive(Clone, Debug)]
struct InterrogationInfo {
    date: String,
    battery_status: CodeOrCustom,
    battery_pct: Option<u8>,
    battery_yr_tenths: Option<u8>,
    atrial_burden_pct: Option<u8>,
    shock_count_12m: Option<u8>,
    measurements: Vec<LeadMeasurementInfo>,
}

#[derive(Clone, Debug)]
struct CiedCard {
    bundle_ident: Option<(Option<String>, String)>,
    bundle_timestamp: Option<String>,
    patient: PatientInfo,
    generator: GeneratorInfo,
    mri_safety: MriSafetyInfo,
    leads: Vec<LeadInfo>,
    settings: Option<SettingsInfo>,
    interrogation: Option<InterrogationInfo>,
}

// ---------------------------------------------------------------------------
// Validation Helpers
// ---------------------------------------------------------------------------

fn validate_text(s: &str, max_len: usize) -> Result<()> {
    if s.is_empty() {
        return Err(EngineError::Malformed("text field must not be empty"));
    }
    if s.len() > max_len {
        return Err(EngineError::Limit(
            "text field exceeds maximum UTF-8 byte length",
        ));
    }
    for &b in s.as_bytes() {
        if b < 0x20 || b == 0x7f {
            return Err(EngineError::Malformed(
                "control character not allowed in text field",
            ));
        }
    }
    Ok(())
}

fn check_no_dup_keys_and_prim_exts(v: &JsonValue, depth: usize) -> Result<()> {
    if depth > 64 {
        return Err(EngineError::Limit("JSON nesting depth exceeded"));
    }
    match v {
        JsonValue::Array(arr) => {
            for item in arr {
                check_no_dup_keys_and_prim_exts(item, depth + 1)?;
            }
        }
        JsonValue::Object(entries) => {
            for (i, (k, val)) in entries.iter().enumerate() {
                if k.starts_with('_') {
                    return Err(EngineError::Malformed(
                        "primitive extensions (_*) are forbidden in closed cied-implant profile",
                    ));
                }
                for (prev_k, _) in &entries[..i] {
                    if prev_k == k {
                        return Err(EngineError::Malformed("duplicate JSON object key"));
                    }
                }
                check_no_dup_keys_and_prim_exts(val, depth + 1)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn check_allowed_keys(v: &JsonValue, allowed: &[&str], msg: &'static str) -> Result<()> {
    let Some(entries) = v.as_object() else {
        return Err(EngineError::Malformed(msg));
    };
    for (k, _) in entries {
        if !allowed.contains(&k.as_str()) {
            return Err(EngineError::Malformed(msg));
        }
    }
    Ok(())
}

fn check_resource_closed(v: &JsonValue, extra_allowed: &[&str]) -> Result<()> {
    let Some(entries) = v.as_object() else {
        return Err(EngineError::Malformed("resource must be a JSON object"));
    };
    for (k, val) in entries {
        let ks = k.as_str();
        if matches!(
            ks,
            "contained" | "text" | "implicitRules" | "language" | "modifierExtension" | "extension"
        ) {
            return Err(EngineError::Malformed(
                "forbidden DomainResource field in closed cied-implant profile",
            ));
        }
        if ks == "meta" {
            let Some(m_entries) = val.as_object() else {
                return Err(EngineError::Malformed("resource.meta must be an object"));
            };
            for (mk, mv) in m_entries {
                if mk != "profile" {
                    return Err(EngineError::Malformed(
                        "resource.meta only allows profile in closed cied-implant profile",
                    ));
                }
                let Some(profs) = mv.as_array() else {
                    return Err(EngineError::Malformed("meta.profile must be an array"));
                };
                if profs.is_empty() || profs.iter().any(|p| p.as_str().is_none()) {
                    return Err(EngineError::Malformed(
                        "meta.profile entries must be strings",
                    ));
                }
            }
            continue;
        }
        if ks == "resourceType" || ks == "id" {
            continue;
        }
        if !extra_allowed.contains(&ks) {
            return Err(EngineError::Malformed(
                "unexpected field on closed cied-implant resource",
            ));
        }
    }
    Ok(())
}

fn parse_u32_digits(b: &[u8]) -> Option<u32> {
    if b.is_empty() {
        return None;
    }
    let mut v = 0u32;
    for &c in b {
        if !c.is_ascii_digit() {
            return None;
        }
        v = v.checked_mul(10)?.checked_add((c - b'0') as u32)?;
    }
    Some(v)
}

fn days_in_month(y: u32, m: u32) -> u32 {
    let leap = (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if leap { 29 } else { 28 },
        _ => 0,
    }
}

fn validate_iso_date(s: &str) -> Result<()> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return Err(EngineError::Malformed("expected YYYY-MM-DD date"));
    }
    let y = parse_u32_digits(&b[0..4]).ok_or(EngineError::Malformed("invalid date year"))?;
    let mo = parse_u32_digits(&b[5..7]).ok_or(EngineError::Malformed("invalid date month"))?;
    let d = parse_u32_digits(&b[8..10]).ok_or(EngineError::Malformed("invalid date day"))?;
    if !(1900..=2155).contains(&y) || !(1..=12).contains(&mo) || d < 1 || d > days_in_month(y, mo)
    {
        return Err(EngineError::Malformed(
            "calendar date out of range (1900-01-01..=2155-12-31)",
        ));
    }
    Ok(())
}

fn validate_fhir_instant(s: &str) -> Result<()> {
    validate_text(s, MAX_TIMESTAMP_LEN)?;
    let b = s.as_bytes();
    if b.len() < 20
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
        || b[16] != b':'
    {
        return Err(EngineError::Malformed("invalid FHIR instant format"));
    }
    let y = parse_u32_digits(&b[0..4]).ok_or(EngineError::Malformed("invalid instant year"))?;
    let mo = parse_u32_digits(&b[5..7]).ok_or(EngineError::Malformed("invalid instant month"))?;
    let d = parse_u32_digits(&b[8..10]).ok_or(EngineError::Malformed("invalid instant day"))?;
    let hh = parse_u32_digits(&b[11..13]).ok_or(EngineError::Malformed("invalid instant hour"))?;
    let mm =
        parse_u32_digits(&b[14..16]).ok_or(EngineError::Malformed("invalid instant minute"))?;
    let ss =
        parse_u32_digits(&b[17..19]).ok_or(EngineError::Malformed("invalid instant second"))?;
    if !(1900..=2155).contains(&y)
        || !(1..=12).contains(&mo)
        || d < 1
        || d > days_in_month(y, mo)
        || hh > 23
        || mm > 59
        || ss > 59
    {
        return Err(EngineError::Malformed(
            "invalid FHIR instant calendar/time value",
        ));
    }
    let mut p = 19usize;
    if p < b.len() && b[p] == b'.' {
        p += 1;
        let fstart = p;
        while p < b.len() && b[p].is_ascii_digit() {
            p += 1;
        }
        if p == fstart || p - fstart > 9 {
            return Err(EngineError::Malformed(
                "invalid FHIR instant fractional seconds",
            ));
        }
    }
    if p >= b.len() {
        return Err(EngineError::Malformed("FHIR instant requires timezone"));
    }
    let tz = b[p];
    if tz == b'Z' {
        if p + 1 != b.len() {
            return Err(EngineError::Malformed(
                "trailing bytes after Z in FHIR instant",
            ));
        }
        return Ok(());
    }
    if (tz == b'+' || tz == b'-') && p + 6 == b.len() && b[p + 3] == b':' {
        let tzh = parse_u32_digits(&b[p + 1..p + 3])
            .ok_or(EngineError::Malformed("invalid tz hour"))?;
        let tzm =
            parse_u32_digits(&b[p + 4..p + 6]).ok_or(EngineError::Malformed("invalid tz min"))?;
        if tzh > 14 || tzm > 59 || (tzh == 14 && tzm > 0) || (tz == b'-' && tzh == 0 && tzm == 0) {
            return Err(EngineError::Malformed("FHIR instant timezone out of range"));
        }
        return Ok(());
    }
    Err(EngineError::Malformed("invalid timezone in FHIR instant"))
}

fn req_str<'a>(v: &'a JsonValue, key: &str, max_len: usize) -> Result<&'a str> {
    let s = v
        .get(key)
        .and_then(|x| x.as_str())
        .ok_or(EngineError::Malformed("missing required string field"))?;
    validate_text(s, max_len)?;
    Ok(s)
}

fn opt_str<'a>(v: &'a JsonValue, key: &str, max_len: usize) -> Result<Option<&'a str>> {
    match v.get(key) {
        None => Ok(None),
        Some(x) => {
            let s = x
                .as_str()
                .ok_or(EngineError::Malformed("expected string field"))?;
            validate_text(s, max_len)?;
            Ok(Some(s))
        }
    }
}

/// Exact zero-float decimal parser for non-negative JSON number strings with at most 1 fractional digit.
fn parse_decimal_tenths(num_str: &str, min_tenths: u32, max_tenths: u32) -> Result<u32> {
    if num_str.starts_with('-') || num_str.contains('e') || num_str.contains('E') {
        return Err(EngineError::Malformed(
            "negative or exponential quantity value not allowed",
        ));
    }
    let tenths: u64 = if let Some((int_s, frac_s)) = num_str.split_once('.') {
        let whole = parse_u32_digits(int_s.as_bytes())
            .ok_or(EngineError::Malformed("invalid quantity integer part"))?
            as u64;
        let trimmed = frac_s.trim_end_matches('0');
        let frac = if trimmed.is_empty() {
            0u64
        } else if trimmed.len() == 1 {
            parse_u32_digits(trimmed.as_bytes())
                .ok_or(EngineError::Malformed("invalid quantity fractional part"))?
                as u64
        } else {
            return Err(EngineError::Malformed("quantity exceeds 0.1 resolution"));
        };
        whole
            .checked_mul(10)
            .and_then(|w| w.checked_add(frac))
            .ok_or(EngineError::Malformed("quantity overflow"))?
    } else {
        let whole = parse_u32_digits(num_str.as_bytes())
            .ok_or(EngineError::Malformed("invalid integer quantity"))? as u64;
        whole
            .checked_mul(10)
            .ok_or(EngineError::Malformed("quantity overflow"))?
    };
    if tenths < min_tenths as u64 || tenths > max_tenths as u64 {
        return Err(EngineError::Malformed("quantity value out of allowed range"));
    }
    Ok(tenths as u32)
}

fn parse_decimal_int(num_str: &str, min: u32, max: u32) -> Result<u32> {
    let tenths = parse_decimal_tenths(num_str, min * 10, max * 10)?;
    if tenths % 10 != 0 {
        return Err(EngineError::Malformed(
            "expected non-negative integer quantity value",
        ));
    }
    Ok(tenths / 10)
}

fn parse_ucum_qty<'a>(node: &'a JsonValue, expected_code: &str) -> Result<&'a str> {
    check_allowed_keys(
        node,
        &["value", "unit", "system", "code"],
        "unexpected field in Quantity",
    )?;
    if req_str(node, "system", 64)? != SYS_UCUM {
        return Err(EngineError::Malformed(
            "Quantity.system must be http://unitsofmeasure.org",
        ));
    }
    if req_str(node, "code", 32)? != expected_code {
        return Err(EngineError::Malformed("unexpected Quantity.code"));
    }
    let _ = req_str(node, "unit", 32)?;
    node.get("value")
        .and_then(|v| v.as_number_str())
        .ok_or(EngineError::Malformed("Quantity.value must be a number"))
}

// ---------------------------------------------------------------------------
// CodeableConcept Parsing & Matching
// ---------------------------------------------------------------------------

fn parse_cc(v: &JsonValue) -> Result<CustomCc> {
    check_allowed_keys(v, &["coding", "text"], "unexpected field in CodeableConcept")?;
    let mut codings: Vec<CustomCoding> = Vec::new();
    if let Some(cn) = v.get("coding") {
        let arr = cn
            .as_array()
            .ok_or(EngineError::Malformed("CodeableConcept.coding must be an array"))?;
        if arr.len() > MAX_CC_CODINGS {
            return Err(EngineError::Limit(
                "CodeableConcept.coding exceeds maximum count",
            ));
        }
        for c in arr {
            check_allowed_keys(
                c,
                &["system", "code", "display"],
                "unexpected field in Coding",
            )?;
            let system = opt_str(c, "system", MAX_CC_SYSTEM_LEN)?.map(String::from);
            let code = opt_str(c, "code", MAX_CC_CODE_LEN)?.map(String::from);
            let display = opt_str(c, "display", MAX_CC_DISPLAY_LEN)?.map(String::from);
            if system.is_none() && code.is_none() && display.is_none() {
                return Err(EngineError::Malformed(
                    "Coding requires at least one of system, code, or display",
                ));
            }
            codings.push(CustomCoding {
                system,
                code,
                display,
            });
        }
    }
    let text = opt_str(v, "text", MAX_CC_TEXT_LEN)?.map(String::from);
    if codings.is_empty() && text.is_none() {
        return Err(EngineError::Malformed(
            "CodeableConcept requires non-empty coding or text",
        ));
    }
    Ok(CustomCc { codings, text })
}

fn match_single_builtin(cc: &CustomCc, spec: &SingleCodeSpec) -> bool {
    if cc.codings.len() != 1 {
        return false;
    }
    let c0 = &cc.codings[0];
    if c0.system.as_deref() != Some(spec.system) || c0.code.as_deref() != Some(spec.code) {
        return false;
    }
    if let Some(d) = c0.display.as_deref() {
        if d != spec.display {
            return false;
        }
    }
    if let Some(t) = cc.text.as_deref() {
        if t != spec.text && t != spec.display {
            return false;
        }
    }
    true
}

fn match_dual_builtin(cc: &CustomCc, spec: &DualCodeSpec) -> bool {
    if let Some(t) = cc.text.as_deref() {
        if t != spec.disp2 {
            return false;
        }
    }
    if cc.codings.len() == 1 {
        let c0 = &cc.codings[0];
        return c0.system.as_deref() == Some(spec.sys2)
            && c0.code.as_deref() == Some(spec.code2)
            && (c0.display.is_none() || c0.display.as_deref() == Some(spec.disp2));
    }
    if cc.codings.len() == 2 {
        let c0 = &cc.codings[0];
        let c1 = &cc.codings[1];
        let m1 = |c: &CustomCoding| {
            c.system.as_deref() == Some(spec.sys1)
                && c.code.as_deref() == Some(spec.code1)
                && (c.display.is_none() || c.display.as_deref() == Some(spec.disp1))
        };
        let m2 = |c: &CustomCoding| {
            c.system.as_deref() == Some(spec.sys2)
                && c.code.as_deref() == Some(spec.code2)
                && (c.display.is_none() || c.display.as_deref() == Some(spec.disp2))
        };
        return (m1(c0) && m2(c1)) || (m1(c1) && m2(c0));
    }
    false
}

fn parse_single_table_cc(v: &JsonValue, table: &[SingleCodeSpec]) -> Result<CodeOrCustom> {
    let cc = parse_cc(v)?;
    for (i, spec) in table.iter().enumerate() {
        if match_single_builtin(&cc, spec) {
            return Ok(CodeOrCustom::BuiltIn(i as u8));
        }
    }
    Ok(CodeOrCustom::Custom(cc))
}

fn parse_implant_site_cc(v: &JsonValue) -> Result<CodeOrCustom> {
    let cc = parse_cc(v)?;
    for (i, spec) in IMPLANT_SITES.iter().enumerate() {
        if match_dual_builtin(&cc, spec) {
            return Ok(CodeOrCustom::BuiltIn(i as u8));
        }
    }
    Ok(CodeOrCustom::Custom(cc))
}

fn parse_lead_func_cc(v: &JsonValue) -> Result<CodeOrCustom> {
    let cc = parse_cc(v)?;
    if match_single_builtin(&cc, &LEAD_FUNC_PACING) {
        return Ok(CodeOrCustom::BuiltIn(0));
    }
    if match_single_builtin(&cc, &LEAD_FUNC_DEFIB) {
        return Ok(CodeOrCustom::BuiltIn(1));
    }
    if match_dual_builtin(&cc, &LEAD_FUNC_SENSING) {
        return Ok(CodeOrCustom::BuiltIn(2));
    }
    Ok(CodeOrCustom::Custom(cc))
}

// ---------------------------------------------------------------------------
// Reference Map & Common Resource Parsers
// ---------------------------------------------------------------------------

fn resolve_ref_exact(
    ref_node: &JsonValue,
    ref_map: &BTreeMap<String, Option<usize>>,
    expected_idx: usize,
    err_msg: &'static str,
) -> Result<()> {
    check_allowed_keys(ref_node, &["reference"], "Reference only allows reference field")?;
    let r = req_str(ref_node, "reference", 128)?;
    match ref_map.get(r) {
        Some(Some(idx)) if *idx == expected_idx => Ok(()),
        _ => Err(EngineError::Malformed(err_msg)),
    }
}

fn parse_identifier(node: &JsonValue) -> Result<(Option<String>, String)> {
    check_allowed_keys(
        node,
        &["system", "value"],
        "Identifier only allows system and value",
    )?;
    let sys = opt_str(node, "system", MAX_IDENT_LEN)?.map(String::from);
    let val = String::from(req_str(node, "value", MAX_IDENT_LEN)?);
    Ok((sys, val))
}

fn parse_device_extra(dev: &JsonValue) -> Result<DeviceExtra> {
    let mut ex = DeviceExtra::default();
    if let Some(udi_node) = dev.get("udiCarrier") {
        let arr = udi_node
            .as_array()
            .ok_or(EngineError::Malformed("Device.udiCarrier must be an array"))?;
        if arr.len() != 1 {
            return Err(EngineError::Malformed(
                "Device.udiCarrier must have exactly 1 entry",
            ));
        }
        let u0 = &arr[0];
        check_allowed_keys(
            u0,
            &["deviceIdentifier", "carrierHRF"],
            "udiCarrier only allows deviceIdentifier and carrierHRF",
        )?;
        ex.udi_di = Some(String::from(req_str(u0, "deviceIdentifier", MAX_UDI_DI_LEN)?));
        ex.udi_hr = opt_str(u0, "carrierHRF", MAX_UDI_HR_LEN)?.map(String::from);
    }
    ex.distinct_id = opt_str(dev, "distinctIdentifier", MAX_DISTINCT_ID_LEN)?.map(String::from);
    if let Some(md) = opt_str(dev, "manufactureDate", 16)? {
        validate_iso_date(md)?;
        ex.mfr_date = Some(String::from(md));
    }
    if let Some(ed) = opt_str(dev, "expirationDate", 16)? {
        validate_iso_date(ed)?;
        ex.exp_date = Some(String::from(ed));
    }
    ex.lot_number = opt_str(dev, "lotNumber", MAX_LOT_LEN)?.map(String::from);
    Ok(ex)
}

fn parse_prop_single_value_code(prop: &JsonValue) -> Result<&JsonValue> {
    check_allowed_keys(
        prop,
        &["type", "valueCode"],
        "Device.property only allows type and valueCode",
    )?;
    let vc = prop
        .get("valueCode")
        .and_then(|x| x.as_array())
        .ok_or(EngineError::Malformed(
            "Device.property.valueCode must be an array",
        ))?;
    if vc.len() != 1 {
        return Err(EngineError::Malformed(
            "Device.property.valueCode must have exactly 1 entry",
        ));
    }
    Ok(&vc[0])
}

fn parse_date_value_code(vc: &JsonValue) -> Result<String> {
    let cc = parse_cc(vc)?;
    if !cc.codings.is_empty() {
        return Err(EngineError::Malformed(
            "implant date property valueCode must carry text only",
        ));
    }
    let dt = cc
        .text
        .ok_or(EngineError::Malformed("implant date property requires text"))?;
    validate_iso_date(&dt)?;
    Ok(dt)
}

fn classify_device(dev: &JsonValue) -> Result<bool> {
    let props = dev
        .get("property")
        .and_then(|x| x.as_array())
        .ok_or(EngineError::Malformed("Device.property is required"))?;
    let mut is_gen = false;
    let mut is_lead = false;
    for p in props {
        let t = p
            .get("type")
            .ok_or(EngineError::Malformed("Device.property.type is required"))?;
        let cc = parse_cc(t)?;
        if cc.has_coding(SYS_CIED, "mri-safety-status")
            || cc.has_coding(SYS_MDC, "720901")
            || cc.has_coding(SYS_SNOMED, "363698007")
        {
            is_gen = true;
        }
        if cc.has_coding(SYS_MDC, "720970")
            || cc.has_coding(SYS_MDC, "720966")
            || cc.has_coding(SYS_MDC, "720964")
            || cc.has_coding(SYS_MDC, "720965")
        {
            is_lead = true;
        }
    }
    match (is_gen, is_lead) {
        (true, false) => Ok(true),
        (false, true) => Ok(false),
        _ => Err(EngineError::Malformed(
            "Device must be unambiguously a Generator or a Lead",
        )),
    }
}

fn validate_obs_common(
    obs: &JsonValue,
    ref_map: &BTreeMap<String, Option<usize>>,
    allowed_fields: &[&str],
    expected_cat: &str,
    patient_idx: usize,
    prac_idx: Option<usize>,
) -> Result<Option<String>> {
    check_resource_closed(obs, allowed_fields)?;
    if obs.get("status").and_then(|x| x.as_str()) != Some("final") {
        return Err(EngineError::Malformed("Observation.status must be \"final\""));
    }
    let cat_arr = obs
        .get("category")
        .and_then(|x| x.as_array())
        .ok_or(EngineError::Malformed("Observation.category is required"))?;
    if cat_arr.len() != 1 {
        return Err(EngineError::Malformed(
            "Observation.category must have 1 entry",
        ));
    }
    let cat_cc = parse_cc(&cat_arr[0])?;
    if cat_cc.text.is_some()
        || cat_cc.codings.len() != 1
        || cat_cc.codings[0].system.as_deref() != Some(SYS_OBS_CAT)
        || cat_cc.codings[0].code.as_deref() != Some(expected_cat)
    {
        return Err(EngineError::Malformed("unexpected Observation.category code"));
    }
    let subj = obs
        .get("subject")
        .ok_or(EngineError::Malformed("Observation.subject is required"))?;
    resolve_ref_exact(
        subj,
        ref_map,
        patient_idx,
        "Observation.subject must reference Patient",
    )?;

    let eff_date = if let Some(s) = opt_str(obs, "effectiveDateTime", 16)? {
        validate_iso_date(s)?;
        Some(String::from(s))
    } else {
        None
    };

    match (obs.get("performer"), prac_idx) {
        (Some(p_node), Some(expected_prac)) => {
            let p_arr = p_node
                .as_array()
                .ok_or(EngineError::Malformed("Observation.performer must be an array"))?;
            if p_arr.len() != 1 {
                return Err(EngineError::Malformed(
                    "Observation.performer must have 1 entry",
                ));
            }
            resolve_ref_exact(
                &p_arr[0],
                ref_map,
                expected_prac,
                "Observation.performer must reference Practitioner",
            )?;
        }
        (None, None) => {}
        (Some(_), None) => {
            return Err(EngineError::Malformed(
                "Observation.performer present without Practitioner entry",
            ));
        }
        (None, Some(_)) => {
            return Err(EngineError::Malformed(
                "Observation.performer required when Practitioner entry is present",
            ));
        }
    }

    Ok(eff_date)
}

// ---------------------------------------------------------------------------
// Strict Closed-Profile Bundle Parser
// ---------------------------------------------------------------------------

fn parse_closed_cied_bundle(bundle: &JsonValue) -> Result<CiedCard> {
    check_no_dup_keys_and_prim_exts(bundle, 0)?;
    check_allowed_keys(
        bundle,
        &["resourceType", "id", "meta", "identifier", "type", "timestamp", "entry"],
        "unexpected field on closed cied-implant Bundle",
    )?;
    if bundle.get("resourceType").and_then(|x| x.as_str()) != Some("Bundle") {
        return Err(EngineError::Malformed("expected Bundle resourceType"));
    }
    if bundle.get("type").and_then(|x| x.as_str()) != Some("collection") {
        return Err(EngineError::Malformed("Bundle.type must be \"collection\""));
    }
    if let Some(meta) = bundle.get("meta") {
        check_allowed_keys(
            meta,
            &["profile"],
            "Bundle.meta only allows profile in closed cied-implant profile",
        )?;
    }
    let bundle_ident = match bundle.get("identifier") {
        Some(n) => Some(parse_identifier(n)?),
        None => None,
    };
    let bundle_timestamp = match opt_str(bundle, "timestamp", MAX_TIMESTAMP_LEN)? {
        Some(ts) => {
            validate_fhir_instant(ts)?;
            Some(String::from(ts))
        }
        None => None,
    };

    let entries = bundle
        .get("entry")
        .and_then(|x| x.as_array())
        .ok_or(EngineError::Malformed("Bundle.entry must be an array"))?;
    if entries.is_empty() {
        return Err(EngineError::Malformed("Bundle.entry must not be empty"));
    }

    let mut ref_map: BTreeMap<String, Option<usize>> = BTreeMap::new();
    let mut resources: Vec<&JsonValue> = Vec::with_capacity(entries.len());

    let mut patient_idx: Option<usize> = None;
    let mut gen_idx: Option<usize> = None;
    let mut org_idx: Option<usize> = None;
    let mut prac_idx: Option<usize> = None;
    let mut mri_idx: Option<usize> = None;
    let mut settings_idx: Option<usize> = None;
    let mut pm_dep_idx: Option<usize> = None;
    let mut battery_idx: Option<usize> = None;
    let mut lead_indices: Vec<usize> = Vec::new();
    let mut meas_indices: Vec<usize> = Vec::new();

    for (idx, e) in entries.iter().enumerate() {
        check_allowed_keys(
            e,
            &["fullUrl", "resource"],
            "Bundle.entry only allows fullUrl and resource",
        )?;
        let full_url = req_str(e, "fullUrl", 256)?;
        if ref_map.contains_key(full_url) {
            return Err(EngineError::Malformed("duplicate Bundle.entry.fullUrl"));
        }
        ref_map.insert(String::from(full_url), Some(idx));

        let res = e
            .get("resource")
            .ok_or(EngineError::Malformed("Bundle.entry.resource is required"))?;
        let rt = res
            .get("resourceType")
            .and_then(|x| x.as_str())
            .ok_or(EngineError::Malformed("resource.resourceType is required"))?;
        if let Some(id_s) = opt_str(res, "id", 64)? {
            let rel = format!("{rt}/{id_s}");
            ref_map
                .entry(rel)
                .and_modify(|slot| *slot = None)
                .or_insert(Some(idx));
        }
        resources.push(res);

        match rt {
            "Patient" => {
                if patient_idx.is_some() {
                    return Err(EngineError::Malformed("Bundle must contain exactly 1 Patient"));
                }
                patient_idx = Some(idx);
            }
            "Organization" => {
                if org_idx.is_some() {
                    return Err(EngineError::Malformed(
                        "Bundle may contain at most 1 Organization",
                    ));
                }
                org_idx = Some(idx);
            }
            "Practitioner" => {
                if prac_idx.is_some() {
                    return Err(EngineError::Malformed(
                        "Bundle may contain at most 1 Practitioner",
                    ));
                }
                prac_idx = Some(idx);
            }
            "Device" => {
                if classify_device(res)? {
                    if gen_idx.is_some() {
                        return Err(EngineError::Malformed(
                            "Bundle must contain exactly 1 Generator Device",
                        ));
                    }
                    gen_idx = Some(idx);
                } else {
                    if lead_indices.len() >= MAX_LEADS {
                        return Err(EngineError::Limit(
                            "Bundle exceeds maximum of 6 lead Devices",
                        ));
                    }
                    lead_indices.push(idx);
                }
            }
            "Observation" => {
                let code_node = res
                    .get("code")
                    .ok_or(EngineError::Malformed("Observation.code is required"))?;
                let code_cc = parse_cc(code_node)?;
                if code_cc.has_coding(SYS_CIED, "mri-safety-status") {
                    if mri_idx.is_some() {
                        return Err(EngineError::Malformed("duplicate MRI safety Observation"));
                    }
                    mri_idx = Some(idx);
                } else if code_cc.has_coding(SYS_MDC, "730752") {
                    if settings_idx.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate programmed settings Observation",
                        ));
                    }
                    settings_idx = Some(idx);
                } else if code_cc.has_coding(SYS_CIED, "pacemaker-dependent") {
                    if pm_dep_idx.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate pacemaker dependence Observation",
                        ));
                    }
                    pm_dep_idx = Some(idx);
                } else if code_cc.has_coding(SYS_MDC, "721280") {
                    if battery_idx.is_some() {
                        return Err(EngineError::Malformed("duplicate battery status Observation"));
                    }
                    battery_idx = Some(idx);
                } else if code_cc.has_coding(SYS_CIED, "lead-channel-measurements") {
                    if meas_indices.len() >= MAX_LEAD_MEASUREMENTS {
                        return Err(EngineError::Limit(
                            "Bundle exceeds maximum of 6 lead measurement Observations",
                        ));
                    }
                    meas_indices.push(idx);
                } else {
                    return Err(EngineError::Malformed(
                        "unsupported Observation.code in closed cied-implant Bundle",
                    ));
                }
            }
            _ => {
                return Err(EngineError::Malformed(
                    "unsupported resourceType in closed cied-implant Bundle",
                ));
            }
        }
    }

    let patient_idx =
        patient_idx.ok_or(EngineError::Malformed("Bundle requires a Patient entry"))?;
    let gen_idx = gen_idx.ok_or(EngineError::Malformed(
        "Bundle requires a Pulse Generator Device entry",
    ))?;
    let mri_idx = mri_idx.ok_or(EngineError::Malformed(
        "Bundle requires an MRI Safety Observation entry",
    ))?;
    if pm_dep_idx.is_some() && settings_idx.is_none() {
        return Err(EngineError::Malformed(
            "Pacemaker Dependence Observation requires Programmed Settings Observation",
        ));
    }
    if !meas_indices.is_empty() && battery_idx.is_none() {
        return Err(EngineError::Malformed(
            "Lead Measurement Observations require a Battery Interrogation Observation",
        ));
    }

    // Parse Patient
    let patient = {
        let pat = resources[patient_idx];
        check_resource_closed(pat, &["identifier", "name", "gender", "birthDate"])?;
        let id_arr = pat
            .get("identifier")
            .and_then(|x| x.as_array())
            .ok_or(EngineError::Malformed("Patient.identifier is required"))?;
        if id_arr.len() != 1 {
            return Err(EngineError::Malformed(
                "Patient.identifier must have exactly 1 entry",
            ));
        }
        let (sys_opt, val) = parse_identifier(&id_arr[0])?;
        let ident_system = sys_opt.ok_or(EngineError::Malformed(
            "Patient.identifier.system is required",
        ))?;

        let name_arr = pat
            .get("name")
            .and_then(|x| x.as_array())
            .ok_or(EngineError::Malformed("Patient.name is required"))?;
        if name_arr.len() != 1 {
            return Err(EngineError::Malformed(
                "Patient.name must have exactly 1 entry",
            ));
        }
        let n0 = &name_arr[0];
        check_allowed_keys(
            n0,
            &["family", "given"],
            "Patient.name only allows family and given",
        )?;
        let family = String::from(req_str(n0, "family", MAX_NAME_LEN)?);
        let g_arr = n0
            .get("given")
            .and_then(|x| x.as_array())
            .ok_or(EngineError::Malformed("Patient.name.given is required"))?;
        if g_arr.is_empty() || g_arr.len() > MAX_GIVEN {
            return Err(EngineError::Malformed(
                "Patient.name.given requires 1..=4 entries",
            ));
        }
        let mut given = Vec::with_capacity(g_arr.len());
        for g in g_arr {
            let gs = g
                .as_str()
                .ok_or(EngineError::Malformed("Patient.name.given must be strings"))?;
            validate_text(gs, MAX_NAME_LEN)?;
            given.push(String::from(gs));
        }
        let gender = if let Some(gs) = opt_str(pat, "gender", 16)? {
            if !matches!(gs, "male" | "female" | "other" | "unknown") {
                return Err(EngineError::Malformed("invalid Patient.gender"));
            }
            Some(String::from(gs))
        } else {
            None
        };
        let bd = req_str(pat, "birthDate", 16)?;
        validate_iso_date(bd)?;

        PatientInfo {
            ident_system,
            ident_value: val,
            family,
            given,
            gender,
            birth_date: String::from(bd),
        }
    };

    // Parse optional Organization
    let implanting_center = if let Some(oidx) = org_idx {
        let org = resources[oidx];
        check_resource_closed(org, &["active", "name"])?;
        if org.get("active").and_then(|x| x.as_bool()) != Some(true) {
            return Err(EngineError::Malformed("Organization.active must be true"));
        }
        Some(String::from(req_str(org, "name", MAX_CENTER_LEN)?))
    } else {
        None
    };

    // Parse optional Practitioner
    let ep = if let Some(pidx) = prac_idx {
        let prac = resources[pidx];
        check_resource_closed(prac, &["name", "telecom"])?;
        let name_arr = prac
            .get("name")
            .and_then(|x| x.as_array())
            .ok_or(EngineError::Malformed("Practitioner.name is required"))?;
        if name_arr.len() != 1 {
            return Err(EngineError::Malformed(
                "Practitioner.name must have exactly 1 entry",
            ));
        }
        check_allowed_keys(
            &name_arr[0],
            &["text"],
            "Practitioner.name must carry text only",
        )?;
        let pname = String::from(req_str(&name_arr[0], "text", MAX_NAME_LEN)?);
        let phone = if let Some(tc_node) = prac.get("telecom") {
            let tc_arr = tc_node
                .as_array()
                .ok_or(EngineError::Malformed("Practitioner.telecom must be an array"))?;
            if tc_arr.len() != 1 {
                return Err(EngineError::Malformed(
                    "Practitioner.telecom must have 1 entry",
                ));
            }
            check_allowed_keys(
                &tc_arr[0],
                &["system", "value", "use"],
                "unexpected field in Practitioner.telecom",
            )?;
            if req_str(&tc_arr[0], "system", 16)? != "phone"
                || req_str(&tc_arr[0], "use", 16)? != "work"
            {
                return Err(EngineError::Malformed(
                    "Practitioner.telecom must be system=phone, use=work",
                ));
            }
            Some(String::from(req_str(&tc_arr[0], "value", MAX_PHONE_LEN)?))
        } else {
            None
        };
        Some(Electrophysiologist { name: pname, phone })
    } else {
        None
    };

    // Parse Generator
    let (generator, gen_mri_status) = {
        let gen = resources[gen_idx];
        check_resource_closed(
            gen,
            &[
                "udiCarrier",
                "status",
                "distinctIdentifier",
                "manufacturer",
                "manufactureDate",
                "expirationDate",
                "lotNumber",
                "serialNumber",
                "modelNumber",
                "type",
                "property",
                "patient",
                "owner",
            ],
        )?;
        if gen.get("status").and_then(|x| x.as_str()) != Some("active") {
            return Err(EngineError::Malformed(
                "Generator Device.status must be \"active\"",
            ));
        }
        let manufacturer = String::from(req_str(gen, "manufacturer", MAX_MFR_LEN)?);
        let serial_number = String::from(req_str(gen, "serialNumber", MAX_SERIAL_LEN)?);
        let model = String::from(req_str(gen, "modelNumber", MAX_MODEL_LEN)?);
        let extra = parse_device_extra(gen)?;

        let type_node = gen
            .get("type")
            .ok_or(EngineError::Malformed("Generator Device.type is required"))?;
        let device_type = parse_single_table_cc(type_node, &DEVICE_TYPES)?;

        let pat_ref = gen
            .get("patient")
            .ok_or(EngineError::Malformed("Generator Device.patient is required"))?;
        resolve_ref_exact(
            pat_ref,
            &ref_map,
            patient_idx,
            "Generator Device.patient must reference Patient",
        )?;

        match (gen.get("owner"), org_idx) {
            (Some(owner_ref), Some(expected_org)) => {
                resolve_ref_exact(
                    owner_ref,
                    &ref_map,
                    expected_org,
                    "Generator Device.owner must reference Organization",
                )?;
            }
            (None, None) => {}
            (Some(_), None) => {
                return Err(EngineError::Malformed(
                    "Generator Device.owner without Organization entry",
                ));
            }
            (None, Some(_)) => {
                return Err(EngineError::Malformed(
                    "Organization entry requires Generator Device.owner",
                ));
            }
        }

        let props = gen
            .get("property")
            .and_then(|x| x.as_array())
            .ok_or(EngineError::Malformed(
                "Generator Device.property is required",
            ))?;
        if props.is_empty() || props.len() > 3 {
            return Err(EngineError::Malformed(
                "Generator Device.property must have 1..=3 entries",
            ));
        }

        let mut implant_date: Option<String> = None;
        let mut implant_site: Option<CodeOrCustom> = None;
        let mut mri_st: Option<CodeOrCustom> = None;

        for p in props {
            let vc = parse_prop_single_value_code(p)?;
            let pt_cc = parse_cc(
                p.get("type")
                    .ok_or(EngineError::Malformed("property.type is required"))?,
            )?;
            if pt_cc.has_coding(SYS_MDC, "720901") {
                if implant_date.is_some() {
                    return Err(EngineError::Malformed(
                        "duplicate generator implant date property",
                    ));
                }
                implant_date = Some(parse_date_value_code(vc)?);
            } else if pt_cc.has_coding(SYS_SNOMED, "363698007") {
                if implant_site.is_some() {
                    return Err(EngineError::Malformed(
                        "duplicate generator implant site property",
                    ));
                }
                implant_site = Some(parse_implant_site_cc(vc)?);
            } else if pt_cc.has_coding(SYS_CIED, "mri-safety-status") {
                if mri_st.is_some() {
                    return Err(EngineError::Malformed(
                        "duplicate generator MRI safety property",
                    ));
                }
                mri_st = Some(parse_single_table_cc(vc, &MRI_STATUSES)?);
            } else {
                return Err(EngineError::Malformed(
                    "unknown Generator Device.property type",
                ));
            }
        }
        let gen_mri_st = mri_st.ok_or(EngineError::Malformed(
            "Generator Device missing required MRI safety property",
        ))?;

        (
            GeneratorInfo {
                device_type,
                manufacturer,
                model,
                serial_number,
                extra,
                implant_date,
                implant_site,
                implanting_center,
                ep,
            },
            gen_mri_st,
        )
    };

    // Parse Leads
    let mut leads: Vec<LeadInfo> = Vec::with_capacity(lead_indices.len());
    for &lidx in &lead_indices {
        let lnode = resources[lidx];
        check_resource_closed(
            lnode,
            &[
                "udiCarrier",
                "status",
                "distinctIdentifier",
                "manufacturer",
                "manufactureDate",
                "expirationDate",
                "lotNumber",
                "serialNumber",
                "modelNumber",
                "type",
                "property",
                "patient",
                "parent",
            ],
        )?;
        let fhir_status = req_str(lnode, "status", 24)?;
        if !matches!(fhir_status, "active" | "inactive" | "unknown") {
            return Err(EngineError::Malformed(
                "Lead Device.status must be active, inactive, or unknown",
            ));
        }
        let manufacturer = String::from(req_str(lnode, "manufacturer", MAX_MFR_LEN)?);
        let serial_number = String::from(req_str(lnode, "serialNumber", MAX_SERIAL_LEN)?);
        let model = String::from(req_str(lnode, "modelNumber", MAX_MODEL_LEN)?);
        let extra = parse_device_extra(lnode)?;
        let function = parse_lead_func_cc(
            lnode
                .get("type")
                .ok_or(EngineError::Malformed("Lead Device.type is required"))?,
        )?;
        let pat_ref = lnode
            .get("patient")
            .ok_or(EngineError::Malformed("Lead Device.patient is required"))?;
        resolve_ref_exact(
            pat_ref,
            &ref_map,
            patient_idx,
            "Lead Device.patient must reference Patient",
        )?;

        let props = lnode
            .get("property")
            .and_then(|x| x.as_array())
            .ok_or(EngineError::Malformed("Lead Device.property is required"))?;
        if props.is_empty() || props.len() > 4 {
            return Err(EngineError::Malformed(
                "Lead Device.property must have 1..=4 entries",
            ));
        }

        let mut chamber: Option<CodeOrCustom> = None;
        let mut status: Option<CodeOrCustom> = None;
        let mut implant_date: Option<String> = None;
        let mut polarity: Option<CodeOrCustom> = None;

        for p in props {
            let vc = parse_prop_single_value_code(p)?;
            let pt_cc = parse_cc(
                p.get("type")
                    .ok_or(EngineError::Malformed("Lead property.type is required"))?,
            )?;
            if pt_cc.has_coding(SYS_MDC, "720966") {
                if chamber.is_some() {
                    return Err(EngineError::Malformed("duplicate lead chamber property"));
                }
                chamber = Some(parse_single_table_cc(vc, &CHAMBERS)?);
            } else if pt_cc.has_coding(SYS_MDC, "720970") {
                if status.is_some() {
                    return Err(EngineError::Malformed("duplicate lead status property"));
                }
                status = Some(parse_single_table_cc(vc, &LEAD_STATUSES)?);
            } else if pt_cc.has_coding(SYS_MDC, "720964") {
                if implant_date.is_some() {
                    return Err(EngineError::Malformed(
                        "duplicate lead implant date property",
                    ));
                }
                implant_date = Some(parse_date_value_code(vc)?);
            } else if pt_cc.has_coding(SYS_MDC, "720965") {
                if polarity.is_some() {
                    return Err(EngineError::Malformed("duplicate lead polarity property"));
                }
                polarity = Some(parse_single_table_cc(vc, &POLARITIES)?);
            } else {
                return Err(EngineError::Malformed("unknown Lead Device.property type"));
            }
        }
        let lstatus = status.ok_or(EngineError::Malformed(
            "Lead Device missing required lead status property",
        ))?;

        let expected_fhir_status = match lstatus {
            CodeOrCustom::BuiltIn(LEAD_STATUS_ACTIVE) => "active",
            CodeOrCustom::BuiltIn(
                LEAD_STATUS_ABANDONED | LEAD_STATUS_CAPPED | LEAD_STATUS_EXTRACTED,
            ) => "inactive",
            _ => "unknown",
        };
        if fhir_status != expected_fhir_status {
            return Err(EngineError::Malformed(
                "Lead Device.status disagrees with lead status property",
            ));
        }
        if lstatus == CodeOrCustom::BuiltIn(LEAD_STATUS_ACTIVE) {
            let par = lnode.get("parent").ok_or(EngineError::Malformed(
                "active Lead Device must reference Generator via parent",
            ))?;
            resolve_ref_exact(
                par,
                &ref_map,
                gen_idx,
                "Lead Device.parent must reference Generator",
            )?;
        } else if lnode.get("parent").is_some() {
            return Err(EngineError::Malformed(
                "inactive/unknown Lead Device must not set parent",
            ));
        }

        leads.push(LeadInfo {
            chamber,
            function,
            status: lstatus,
            manufacturer,
            model,
            serial_number,
            extra,
            implant_date,
            polarity,
        });
    }

    // Parse optional Battery / Interrogation + Lead Measurements
    let interrogation = if let Some(bidx) = battery_idx {
        let bnode = resources[bidx];
        let b_date = validate_obs_common(
            bnode,
            &ref_map,
            &[
                "status",
                "category",
                "code",
                "subject",
                "effectiveDateTime",
                "performer",
                "valueCodeableConcept",
                "device",
                "component",
            ],
            "procedure",
            patient_idx,
            prac_idx,
        )?
        .ok_or(EngineError::Malformed(
            "Battery Observation.effectiveDateTime is required",
        ))?;
        let dev_ref = bnode.get("device").ok_or(EngineError::Malformed(
            "Battery Observation.device is required",
        ))?;
        resolve_ref_exact(
            dev_ref,
            &ref_map,
            gen_idx,
            "Battery Observation.device must reference Generator",
        )?;
        let val_node = bnode
            .get("valueCodeableConcept")
            .ok_or(EngineError::Malformed(
                "Battery Observation.valueCodeableConcept is required",
            ))?;
        let battery_status = parse_single_table_cc(val_node, &BATTERY_STATUSES)?;

        let mut battery_pct: Option<u8> = None;
        let mut battery_yr_tenths: Option<u8> = None;
        let mut atrial_burden_pct: Option<u8> = None;
        let mut shock_count_12m: Option<u8> = None;

        if let Some(comp_node) = bnode.get("component") {
            let comps = comp_node.as_array().ok_or(EngineError::Malformed(
                "Battery Observation.component must be an array",
            ))?;
            if comps.is_empty() || comps.len() > 4 {
                return Err(EngineError::Malformed(
                    "Battery Observation.component count out of range",
                ));
            }
            for c in comps {
                check_allowed_keys(
                    c,
                    &["code", "valueQuantity"],
                    "Battery component only allows code and valueQuantity",
                )?;
                let c_cc = parse_cc(
                    c.get("code")
                        .ok_or(EngineError::Malformed("component.code is required"))?,
                )?;
                let vq = c.get("valueQuantity").ok_or(EngineError::Malformed(
                    "Battery component.valueQuantity is required",
                ))?;
                if c_cc.has_coding(SYS_MDC, "721536") {
                    if battery_pct.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate battery percentage component",
                        ));
                    }
                    let ns = parse_ucum_qty(vq, "%")?;
                    battery_pct = Some(parse_decimal_int(ns, 0, 100)? as u8);
                } else if c_cc.has_coding(SYS_MDC, "721472") {
                    if battery_yr_tenths.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate battery longevity component",
                        ));
                    }
                    let ns = parse_ucum_qty(vq, "a")?;
                    battery_yr_tenths = Some(parse_decimal_tenths(ns, 0, 250)? as u8);
                } else if c_cc.has_coding(SYS_MDC, "737696") {
                    if atrial_burden_pct.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate atrial burden component",
                        ));
                    }
                    let ns = parse_ucum_qty(vq, "%")?;
                    atrial_burden_pct = Some(parse_decimal_int(ns, 0, 100)? as u8);
                } else if c_cc.has_coding(SYS_MDC, "737824") {
                    if shock_count_12m.is_some() {
                        return Err(EngineError::Malformed("duplicate shock count component"));
                    }
                    let ns = parse_ucum_qty(vq, "1")?;
                    shock_count_12m = Some(parse_decimal_int(ns, 0, 255)? as u8);
                } else {
                    return Err(EngineError::Malformed(
                        "unknown Battery Observation component code",
                    ));
                }
            }
        }

        let mut measurements: Vec<LeadMeasurementInfo> = Vec::with_capacity(meas_indices.len());
        for &midx in &meas_indices {
            let mnode = resources[midx];
            let m_date = validate_obs_common(
                mnode,
                &ref_map,
                &[
                    "status",
                    "category",
                    "code",
                    "subject",
                    "effectiveDateTime",
                    "performer",
                    "bodySite",
                    "device",
                    "component",
                ],
                "procedure",
                patient_idx,
                prac_idx,
            )?;
            if m_date.as_deref() != Some(b_date.as_str()) {
                return Err(EngineError::Malformed(
                    "LeadMeasurement effectiveDateTime must match interrogation date",
                ));
            }
            let bs_node = mnode.get("bodySite").ok_or(EngineError::Malformed(
                "LeadMeasurement.bodySite is required",
            ))?;
            let chamber = parse_single_table_cc(bs_node, &CHAMBERS)?;

            if measurements.iter().any(|prev| prev.chamber == chamber) {
                return Err(EngineError::Malformed(
                    "duplicate chamber in LeadMeasurement Observations",
                ));
            }

            let mut expected_dev_idx = gen_idx;
            for (j, l) in leads.iter().enumerate() {
                if l.status == CodeOrCustom::BuiltIn(LEAD_STATUS_ACTIVE)
                    && l.chamber.as_ref() == Some(&chamber)
                {
                    expected_dev_idx = lead_indices[j];
                    break;
                }
            }
            let dev_ref = mnode
                .get("device")
                .ok_or(EngineError::Malformed("LeadMeasurement.device is required"))?;
            resolve_ref_exact(
                dev_ref,
                &ref_map,
                expected_dev_idx,
                "LeadMeasurement.device must reference matching active lead or generator",
            )?;

            let comps = mnode
                .get("component")
                .and_then(|x| x.as_array())
                .ok_or(EngineError::Malformed(
                    "LeadMeasurement.component is required",
                ))?;
            if comps.is_empty() || comps.len() > 3 {
                return Err(EngineError::Malformed(
                    "LeadMeasurement.component must have 1..=3 entries",
                ));
            }
            let mut impedance_ohms: Option<u16> = None;
            let mut threshold_tenths_v: Option<u8> = None;
            let mut sensing_tenths_mv: Option<u16> = None;

            for c in comps {
                check_allowed_keys(
                    c,
                    &["code", "valueQuantity"],
                    "LeadMeasurement component only allows code and valueQuantity",
                )?;
                let c_cc = parse_cc(
                    c.get("code")
                        .ok_or(EngineError::Malformed("component.code is required"))?,
                )?;
                let vq = c.get("valueQuantity").ok_or(EngineError::Malformed(
                    "LeadMeasurement component.valueQuantity is required",
                ))?;
                if c_cc.has_coding(SYS_CIED, "lead-impedance") {
                    if impedance_ohms.is_some() {
                        return Err(EngineError::Malformed("duplicate impedance component"));
                    }
                    let ns = parse_ucum_qty(vq, "Ohm")?;
                    impedance_ohms = Some(parse_decimal_int(ns, 100, 3000)? as u16);
                } else if c_cc.has_coding(SYS_CIED, "lead-pacing-threshold") {
                    if threshold_tenths_v.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate pacing threshold component",
                        ));
                    }
                    let ns = parse_ucum_qty(vq, "V")?;
                    threshold_tenths_v = Some(parse_decimal_tenths(ns, 1, 100)? as u8);
                } else if c_cc.has_coding(SYS_CIED, "lead-sensing-amplitude") {
                    if sensing_tenths_mv.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate sensing amplitude component",
                        ));
                    }
                    let ns = parse_ucum_qty(vq, "mV")?;
                    sensing_tenths_mv = Some(parse_decimal_tenths(ns, 1, 350)? as u16);
                } else {
                    return Err(EngineError::Malformed(
                        "unknown LeadMeasurement component code",
                    ));
                }
            }

            measurements.push(LeadMeasurementInfo {
                chamber,
                impedance_ohms,
                threshold_tenths_v,
                sensing_tenths_mv,
            });
        }

        Some(InterrogationInfo {
            date: b_date,
            battery_status,
            battery_pct,
            battery_yr_tenths,
            atrial_burden_pct,
            shock_count_12m,
            measurements,
        })
    } else {
        None
    };

    let expected_eff_date: Option<&str> = interrogation
        .as_ref()
        .map(|ig| ig.date.as_str())
        .or(generator.implant_date.as_deref());

    // Parse MRI Safety Observation
    let mri_safety = {
        let mnode = resources[mri_idx];
        let m_date = validate_obs_common(
            mnode,
            &ref_map,
            &[
                "status",
                "category",
                "code",
                "subject",
                "effectiveDateTime",
                "performer",
                "valueCodeableConcept",
                "note",
                "device",
                "component",
            ],
            "procedure",
            patient_idx,
            prac_idx,
        )?;
        if m_date.as_deref() != expected_eff_date {
            return Err(EngineError::Malformed(
                "MRI Safety effectiveDateTime must match interrogation/implant date",
            ));
        }
        let dev_ref = mnode
            .get("device")
            .ok_or(EngineError::Malformed("MRI Safety.device is required"))?;
        resolve_ref_exact(
            dev_ref,
            &ref_map,
            gen_idx,
            "MRI Safety.device must reference Generator",
        )?;

        let val_node = mnode
            .get("valueCodeableConcept")
            .ok_or(EngineError::Malformed(
                "MRI Safety.valueCodeableConcept is required",
            ))?;
        let status = parse_single_table_cc(val_node, &MRI_STATUSES)?;
        if status != gen_mri_status {
            return Err(EngineError::Malformed(
                "MRI Safety Observation status disagrees with Generator MRI safety property",
            ));
        }

        let conditions_note = if let Some(note_node) = mnode.get("note") {
            let narr = note_node
                .as_array()
                .ok_or(EngineError::Malformed("MRI Safety.note must be an array"))?;
            if narr.len() != 1 {
                return Err(EngineError::Malformed("MRI Safety.note must have 1 entry"));
            }
            check_allowed_keys(&narr[0], &["text"], "Annotation only allows text")?;
            Some(String::from(req_str(&narr[0], "text", MAX_NOTE_LEN)?))
        } else {
            None
        };

        let mut max_field_tenths: Option<u8> = None;
        let mut whole_body_allowed: Option<bool> = None;
        let mut max_sar_tenths: Option<u8> = None;
        let mut mri_mode_required: Option<bool> = None;
        let mut abandoned_leads_present: Option<bool> = None;

        if let Some(comp_node) = mnode.get("component") {
            let comps = comp_node
                .as_array()
                .ok_or(EngineError::Malformed("MRI Safety.component must be an array"))?;
            if comps.is_empty() || comps.len() > 5 {
                return Err(EngineError::Malformed(
                    "MRI Safety.component count out of range",
                ));
            }
            for c in comps {
                let c_cc = parse_cc(
                    c.get("code")
                        .ok_or(EngineError::Malformed("MRI component.code is required"))?,
                )?;
                if c_cc.has_coding(SYS_CIED, "mri-max-static-field") {
                    check_allowed_keys(c, &["code", "valueQuantity"], "unexpected MRI component field")?;
                    if max_field_tenths.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate mri-max-static-field component",
                        ));
                    }
                    let vq = c
                        .get("valueQuantity")
                        .ok_or(EngineError::Malformed("expected valueQuantity"))?;
                    let ns = parse_ucum_qty(vq, "T")?;
                    max_field_tenths = Some(parse_decimal_tenths(ns, 1, 70)? as u8);
                } else if c_cc.has_coding(SYS_CIED, "mri-whole-body-allowed") {
                    check_allowed_keys(c, &["code", "valueBoolean"], "unexpected MRI component field")?;
                    if whole_body_allowed.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate mri-whole-body-allowed component",
                        ));
                    }
                    whole_body_allowed = Some(
                        c.get("valueBoolean")
                            .and_then(|x| x.as_bool())
                            .ok_or(EngineError::Malformed("expected valueBoolean"))?,
                    );
                } else if c_cc.has_coding(SYS_CIED, "mri-max-whole-body-sar") {
                    check_allowed_keys(c, &["code", "valueQuantity"], "unexpected MRI component field")?;
                    if max_sar_tenths.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate mri-max-whole-body-sar component",
                        ));
                    }
                    let vq = c
                        .get("valueQuantity")
                        .ok_or(EngineError::Malformed("expected valueQuantity"))?;
                    let ns = parse_ucum_qty(vq, "W/kg")?;
                    max_sar_tenths = Some(parse_decimal_tenths(ns, 1, 100)? as u8);
                } else if c_cc.has_coding(SYS_CIED, "mri-mode-required") {
                    check_allowed_keys(c, &["code", "valueBoolean"], "unexpected MRI component field")?;
                    if mri_mode_required.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate mri-mode-required component",
                        ));
                    }
                    mri_mode_required = Some(
                        c.get("valueBoolean")
                            .and_then(|x| x.as_bool())
                            .ok_or(EngineError::Malformed("expected valueBoolean"))?,
                    );
                } else if c_cc.has_coding(SYS_CIED, "mri-abandoned-leads-present") {
                    check_allowed_keys(c, &["code", "valueBoolean"], "unexpected MRI component field")?;
                    if abandoned_leads_present.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate mri-abandoned-leads-present component",
                        ));
                    }
                    abandoned_leads_present = Some(
                        c.get("valueBoolean")
                            .and_then(|x| x.as_bool())
                            .ok_or(EngineError::Malformed("expected valueBoolean"))?,
                    );
                } else {
                    return Err(EngineError::Malformed("unknown MRI Safety component code"));
                }
            }
        }

        MriSafetyInfo {
            status,
            max_field_tenths,
            whole_body_allowed,
            max_sar_tenths,
            mri_mode_required,
            abandoned_leads_present,
            conditions_note,
        }
    };

    // Parse optional Settings + Pacemaker Dependence
    let settings = if let Some(sidx) = settings_idx {
        let snode = resources[sidx];
        let s_date = validate_obs_common(
            snode,
            &ref_map,
            &[
                "status",
                "category",
                "code",
                "subject",
                "effectiveDateTime",
                "performer",
                "valueCodeableConcept",
                "device",
                "component",
            ],
            "procedure",
            patient_idx,
            prac_idx,
        )?;
        if s_date.as_deref() != expected_eff_date {
            return Err(EngineError::Malformed(
                "Settings effectiveDateTime must match interrogation/implant date",
            ));
        }
        let dev_ref = snode
            .get("device")
            .ok_or(EngineError::Malformed("Settings.device is required"))?;
        resolve_ref_exact(
            dev_ref,
            &ref_map,
            gen_idx,
            "Settings.device must reference Generator",
        )?;
        let val_node = snode
            .get("valueCodeableConcept")
            .ok_or(EngineError::Malformed(
                "Settings.valueCodeableConcept is required",
            ))?;
        let pacing_mode = parse_single_table_cc(val_node, &PACING_MODES)?;

        let comps = snode
            .get("component")
            .and_then(|x| x.as_array())
            .ok_or(EngineError::Malformed("Settings.component is required"))?;
        if comps.is_empty() || comps.len() > 6 {
            return Err(EngineError::Malformed(
                "Settings.component must have 1..=6 entries",
            ));
        }

        let mut lower_rate_bpm: Option<u8> = None;
        let mut upper_track_bpm: Option<u8> = None;
        let mut upper_sensor_bpm: Option<u8> = None;
        let mut vt_zone_bpm: Option<u16> = None;
        let mut vf_zone_bpm: Option<u16> = None;
        let mut magnet_response: Option<CodeOrCustom> = None;

        for c in comps {
            let c_cc = parse_cc(
                c.get("code")
                    .ok_or(EngineError::Malformed("Settings component.code is required"))?,
            )?;
            if c_cc.has_coding(SYS_MDC, "730880") {
                check_allowed_keys(c, &["code", "valueQuantity"], "unexpected Settings component")?;
                if lower_rate_bpm.is_some() {
                    return Err(EngineError::Malformed("duplicate lower rate component"));
                }
                let ns = parse_ucum_qty(
                    c.get("valueQuantity")
                        .ok_or(EngineError::Malformed("expected valueQuantity"))?,
                    "/min",
                )?;
                lower_rate_bpm = Some(parse_decimal_int(ns, 30, 150)? as u8);
            } else if c_cc.has_coding(SYS_MDC, "731136") {
                check_allowed_keys(c, &["code", "valueQuantity"], "unexpected Settings component")?;
                if upper_track_bpm.is_some() {
                    return Err(EngineError::Malformed(
                        "duplicate upper tracking rate component",
                    ));
                }
                let ns = parse_ucum_qty(
                    c.get("valueQuantity")
                        .ok_or(EngineError::Malformed("expected valueQuantity"))?,
                    "/min",
                )?;
                upper_track_bpm = Some(parse_decimal_int(ns, 80, 220)? as u8);
            } else if c_cc.has_coding(SYS_MDC, "731200") {
                check_allowed_keys(c, &["code", "valueQuantity"], "unexpected Settings component")?;
                if upper_sensor_bpm.is_some() {
                    return Err(EngineError::Malformed(
                        "duplicate upper sensor rate component",
                    ));
                }
                let ns = parse_ucum_qty(
                    c.get("valueQuantity")
                        .ok_or(EngineError::Malformed("expected valueQuantity"))?,
                    "/min",
                )?;
                upper_sensor_bpm = Some(parse_decimal_int(ns, 80, 220)? as u8);
            } else if c_cc.has_coding(SYS_CIED, "vt-detection-zone-rate") {
                check_allowed_keys(c, &["code", "valueQuantity"], "unexpected Settings component")?;
                if vt_zone_bpm.is_some() {
                    return Err(EngineError::Malformed("duplicate VT zone component"));
                }
                let ns = parse_ucum_qty(
                    c.get("valueQuantity")
                        .ok_or(EngineError::Malformed("expected valueQuantity"))?,
                    "/min",
                )?;
                vt_zone_bpm = Some(parse_decimal_int(ns, 100, 260)? as u16);
            } else if c_cc.has_coding(SYS_CIED, "vf-detection-zone-rate") {
                check_allowed_keys(c, &["code", "valueQuantity"], "unexpected Settings component")?;
                if vf_zone_bpm.is_some() {
                    return Err(EngineError::Malformed("duplicate VF zone component"));
                }
                let ns = parse_ucum_qty(
                    c.get("valueQuantity")
                        .ok_or(EngineError::Malformed("expected valueQuantity"))?,
                    "/min",
                )?;
                vf_zone_bpm = Some(parse_decimal_int(ns, 150, 300)? as u16);
            } else if c_cc.has_coding(SYS_MDC, "729472") {
                check_allowed_keys(
                    c,
                    &["code", "valueCodeableConcept"],
                    "unexpected Settings component",
                )?;
                if magnet_response.is_some() {
                    return Err(EngineError::Malformed(
                        "duplicate magnet response component",
                    ));
                }
                let vc = c
                    .get("valueCodeableConcept")
                    .ok_or(EngineError::Malformed("expected valueCodeableConcept"))?;
                magnet_response = Some(parse_single_table_cc(vc, &MAGNET_RESPONSES)?);
            } else {
                return Err(EngineError::Malformed("unknown Settings component code"));
            }
        }
        let lower_rate_bpm = lower_rate_bpm.ok_or(EngineError::Malformed(
            "Settings requires lower rate limit component (MDC 730880)",
        ))?;

        let pacemaker_dependent = if let Some(didx) = pm_dep_idx {
            let dnode = resources[didx];
            let d_date = validate_obs_common(
                dnode,
                &ref_map,
                &[
                    "status",
                    "category",
                    "code",
                    "subject",
                    "effectiveDateTime",
                    "performer",
                    "valueBoolean",
                    "device",
                ],
                "exam",
                patient_idx,
                prac_idx,
            )?;
            if d_date.as_deref() != expected_eff_date {
                return Err(EngineError::Malformed(
                    "PacemakerDependence effectiveDateTime must match interrogation/implant date",
                ));
            }
            let dev_ref = dnode.get("device").ok_or(EngineError::Malformed(
                "PacemakerDependence.device is required",
            ))?;
            resolve_ref_exact(
                dev_ref,
                &ref_map,
                gen_idx,
                "PacemakerDependence.device must reference Generator",
            )?;
            Some(
                dnode
                    .get("valueBoolean")
                    .and_then(|x| x.as_bool())
                    .ok_or(EngineError::Malformed(
                        "PacemakerDependence.valueBoolean is required",
                    ))?,
            )
        } else {
            None
        };

        Some(SettingsInfo {
            pacing_mode,
            lower_rate_bpm,
            upper_track_bpm,
            upper_sensor_bpm,
            vt_zone_bpm,
            vf_zone_bpm,
            magnet_response,
            pacemaker_dependent,
        })
    } else {
        None
    };

    Ok(CiedCard {
        bundle_ident,
        bundle_timestamp,
        patient,
        generator,
        mri_safety,
        leads,
        settings,
        interrogation,
    })
}

// ---------------------------------------------------------------------------
// Lean FHIR R4 Projection (strip)
// ---------------------------------------------------------------------------

fn lean_single_cc(val: &CodeOrCustom, table: &[SingleCodeSpec]) -> JsonValue {
    match val {
        CodeOrCustom::BuiltIn(i) => {
            let s = &table[*i as usize];
            jlean_coding(s.system, s.code)
        }
        CodeOrCustom::Custom(cc) => cc.to_json(),
    }
}

fn lean_implant_site_cc(val: &CodeOrCustom) -> JsonValue {
    match val {
        CodeOrCustom::BuiltIn(i) => {
            let s = &IMPLANT_SITES[*i as usize];
            jlean_coding(s.sys2, s.code2)
        }
        CodeOrCustom::Custom(cc) => cc.to_json(),
    }
}

fn lean_lead_func_cc(val: &CodeOrCustom) -> JsonValue {
    match val {
        CodeOrCustom::BuiltIn(0) => jlean_coding(LEAD_FUNC_PACING.system, LEAD_FUNC_PACING.code),
        CodeOrCustom::BuiltIn(1) => jlean_coding(LEAD_FUNC_DEFIB.system, LEAD_FUNC_DEFIB.code),
        CodeOrCustom::BuiltIn(2) => jlean_coding(LEAD_FUNC_SENSING.sys2, LEAD_FUNC_SENSING.code2),
        CodeOrCustom::BuiltIn(_) => jlean_coding(LEAD_FUNC_PACING.system, LEAD_FUNC_PACING.code),
        CodeOrCustom::Custom(cc) => cc.to_json(),
    }
}

fn push_device_extra_fields(pairs: &mut Vec<(&str, JsonValue)>, ex: &DeviceExtra) {
    if let Some(di) = &ex.udi_di {
        let mut u = vec![("deviceIdentifier", js(di))];
        if let Some(hr) = &ex.udi_hr {
            u.push(("carrierHRF", js(hr)));
        }
        pairs.push(("udiCarrier", JsonValue::Array(vec![jobj(u)])));
    }
    if let Some(did) = &ex.distinct_id {
        pairs.push(("distinctIdentifier", js(did)));
    }
    if let Some(md) = &ex.mfr_date {
        pairs.push(("manufactureDate", js(md)));
    }
    if let Some(ed) = &ex.exp_date {
        pairs.push(("expirationDate", js(ed)));
    }
    if let Some(lot) = &ex.lot_number {
        pairs.push(("lotNumber", js(lot)));
    }
}

fn join_opt_fields(parts: &[Option<String>]) -> String {
    let mut last = parts.len();
    while last > 0 && parts[last - 1].is_none() {
        last -= 1;
    }
    let mut out = String::new();
    for (i, p) in parts[..last].iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        if let Some(s) = p {
            out.push_str(s);
        }
    }
    out
}

fn format_tenths_str(tenths: u32) -> String {
    let whole = tenths / 10;
    let frac = tenths % 10;
    if frac == 0 {
        whole.to_string()
    } else {
        format!("{whole}.{frac}")
    }
}

fn format_opt_bool(b: Option<bool>) -> Option<String> {
    b.map(|v| String::from(if v { "1" } else { "0" }))
}

fn parse_opt_bool_slot(s: &str) -> Result<Option<bool>> {
    match s {
        "" => Ok(None),
        "0" => Ok(Some(false)),
        "1" => Ok(Some(true)),
        _ => Err(EngineError::Malformed("invalid lean boolean slot")),
    }
}

fn parse_opt_int_slot(s: &str, min: u32, max: u32) -> Result<Option<u32>> {
    if s.is_empty() {
        Ok(None)
    } else {
        Ok(Some(parse_decimal_int(s, min, max)?))
    }
}

fn parse_opt_tenths_slot(s: &str, min_t: u32, max_t: u32) -> Result<Option<u32>> {
    if s.is_empty() {
        Ok(None)
    } else {
        Ok(Some(parse_decimal_tenths(s, min_t, max_t)?))
    }
}

fn split_slots<'a>(s: &'a str, max_slots: usize) -> Result<Vec<&'a str>> {
    if s.is_empty() {
        return Ok(Vec::new());
    }
    let slots: Vec<&str> = s.split(',').collect();
    if slots.len() > max_slots {
        return Err(EngineError::Malformed("too many lean tuple slots"));
    }
    Ok(slots)
}

fn cied_to_lean_bundle(card: &CiedCard) -> JsonValue {
    let mut entries: Vec<JsonValue> = Vec::new();

    // Entry 0: Lean Patient
    let p = &card.patient;
    let mut pat_pairs: Vec<(&str, JsonValue)> = vec![
        ("resourceType", js("Patient")),
        (
            "identifier",
            JsonValue::Array(vec![jobj(vec![
                ("system", js(&p.ident_system)),
                ("value", js(&p.ident_value)),
            ])]),
        ),
        (
            "name",
            JsonValue::Array(vec![jobj(vec![
                ("family", js(&p.family)),
                ("given", JsonValue::Array(p.given.iter().map(|g| js(g)).collect())),
            ])]),
        ),
    ];
    if let Some(g) = &p.gender {
        pat_pairs.push(("gender", js(g)));
    }
    pat_pairs.push(("birthDate", js(&p.birth_date)));
    entries.push(jobj(vec![("resource", jobj(pat_pairs))]));

    // Entry 1: Lean Pulse Generator Device (carries MRI status, implant site/date, Org, EP)
    let g = &card.generator;
    let mut gen_pairs: Vec<(&str, JsonValue)> = vec![("resourceType", js("Device"))];
    push_device_extra_fields(&mut gen_pairs, &g.extra);
    if let Some(site) = &g.implant_site {
        gen_pairs.push(("statusReason", JsonValue::Array(vec![lean_implant_site_cc(site)])));
    }
    gen_pairs.push(("manufacturer", js(&g.manufacturer)));
    gen_pairs.push(("serialNumber", js(&g.serial_number)));
    gen_pairs.push(("modelNumber", js(&g.model)));
    gen_pairs.push(("type", lean_single_cc(&g.device_type, &DEVICE_TYPES)));
    if let Some(d) = &g.implant_date {
        gen_pairs.push(("version", JsonValue::Array(vec![jobj(vec![("value", js(d))])])));
    }
    if let Some(center) = &g.implanting_center {
        gen_pairs.push(("owner", jobj(vec![("display", js(center))])));
    }
    if let Some(ep) = &g.ep {
        let mut contacts = vec![jobj(vec![("value", js(&ep.name))])];
        if let Some(ph) = &ep.phone {
            contacts.push(jobj(vec![("system", js("phone")), ("value", js(ph))]));
        }
        gen_pairs.push(("contact", JsonValue::Array(contacts)));
    }
    gen_pairs.push((
        "safety",
        JsonValue::Array(vec![lean_single_cc(&card.mri_safety.status, &MRI_STATUSES)]),
    ));
    entries.push(jobj(vec![("resource", jobj(gen_pairs))]));

    // Entries 2..2+nleads: Lean Lead Devices
    for l in &card.leads {
        let mut lp: Vec<(&str, JsonValue)> = vec![("resourceType", js("Device"))];
        push_device_extra_fields(&mut lp, &l.extra);
        if let Some(ch) = &l.chamber {
            lp.push((
                "statusReason",
                JsonValue::Array(vec![lean_single_cc(ch, &CHAMBERS)]),
            ));
        }
        if l.manufacturer != g.manufacturer {
            lp.push(("manufacturer", js(&l.manufacturer)));
        }
        lp.push(("serialNumber", js(&l.serial_number)));
        lp.push(("modelNumber", js(&l.model)));
        lp.push(("type", lean_lead_func_cc(&l.function)));
        if let Some(d) = &l.implant_date {
            let v = if g.implant_date.as_deref() == Some(d.as_str()) {
                "="
            } else {
                d.as_str()
            };
            lp.push(("version", JsonValue::Array(vec![jobj(vec![("value", js(v))])])));
        }
        let mut safety = vec![lean_single_cc(&l.status, &LEAD_STATUSES)];
        if let Some(pol) = &l.polarity {
            safety.push(lean_single_cc(pol, &POLARITIES));
        }
        lp.push(("safety", JsonValue::Array(safety)));
        entries.push(jobj(vec![("resource", jobj(lp))]));
    }

    // Optional Lean MRI Safety Observation (only when note or any MRI parameter is present)
    let ms = &card.mri_safety;
    let mri_tuple = join_opt_fields(&[
        ms.max_field_tenths.map(|v| format_tenths_str(v as u32)),
        format_opt_bool(ms.whole_body_allowed),
        ms.max_sar_tenths.map(|v| format_tenths_str(v as u32)),
        format_opt_bool(ms.mri_mode_required),
        format_opt_bool(ms.abandoned_leads_present),
    ]);
    if ms.conditions_note.is_some() || !mri_tuple.is_empty() {
        let mut mp = vec![
            ("resourceType", js("Observation")),
            ("code", jlean_coding(SYS_CIED, "mri-safety-status")),
        ];
        if !mri_tuple.is_empty() {
            mp.push(("valueString", js(&mri_tuple)));
        }
        if let Some(note) = &ms.conditions_note {
            mp.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(note))])])));
        }
        entries.push(jobj(vec![("resource", jobj(mp))]));
    }

    // Optional Lean Settings Observation (rates + pacemaker-dep in note[0].text, magnet in interpretation[0])
    if let Some(s) = &card.settings {
        let s_tuple = join_opt_fields(&[
            Some(s.lower_rate_bpm.to_string()),
            s.upper_track_bpm.map(|v| v.to_string()),
            s.upper_sensor_bpm.map(|v| v.to_string()),
            s.vt_zone_bpm.map(|v| v.to_string()),
            s.vf_zone_bpm.map(|v| v.to_string()),
            format_opt_bool(s.pacemaker_dependent),
        ]);
        let mut sp = vec![
            ("resourceType", js("Observation")),
            ("code", jlean_coding(SYS_MDC, "730752")),
            (
                "valueCodeableConcept",
                lean_single_cc(&s.pacing_mode, &PACING_MODES),
            ),
        ];
        if let Some(mr) = &s.magnet_response {
            sp.push((
                "interpretation",
                JsonValue::Array(vec![lean_single_cc(mr, &MAGNET_RESPONSES)]),
            ));
        }
        sp.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(&s_tuple))])])));
        entries.push(jobj(vec![("resource", jobj(sp))]));
    }

    // Optional Lean Battery / Interrogation + Lead Measurements
    if let Some(ig) = &card.interrogation {
        let b_tuple = join_opt_fields(&[
            ig.battery_pct.map(|v| v.to_string()),
            ig.battery_yr_tenths.map(|v| format_tenths_str(v as u32)),
            ig.atrial_burden_pct.map(|v| v.to_string()),
            ig.shock_count_12m.map(|v| v.to_string()),
        ]);
        let mut bp = vec![
            ("resourceType", js("Observation")),
            ("code", jlean_coding(SYS_MDC, "721280")),
            ("effectiveDateTime", js(&ig.date)),
            (
                "valueCodeableConcept",
                lean_single_cc(&ig.battery_status, &BATTERY_STATUSES),
            ),
        ];
        if !b_tuple.is_empty() {
            bp.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(&b_tuple))])])));
        }
        entries.push(jobj(vec![("resource", jobj(bp))]));

        for lm in &ig.measurements {
            let lm_tuple = join_opt_fields(&[
                lm.impedance_ohms.map(|v| v.to_string()),
                lm.threshold_tenths_v.map(|v| format_tenths_str(v as u32)),
                lm.sensing_tenths_mv.map(|v| format_tenths_str(v as u32)),
            ]);
            entries.push(jobj(vec![(
                "resource",
                jobj(vec![
                    ("resourceType", js("Observation")),
                    ("code", jlean_coding(SYS_CIED, "lead-channel-measurements")),
                    ("valueString", js(&lm_tuple)),
                    ("bodySite", lean_single_cc(&lm.chamber, &CHAMBERS)),
                ]),
            )]));
        }
    }

    // Closed-profile lean Bundle deliberately omits `meta` and `type` (signals Closed-Profile Mode).
    let mut bp: Vec<(&str, JsonValue)> = vec![("resourceType", js("Bundle"))];
    if let Some((sys_opt, val)) = &card.bundle_ident {
        let mut idp = Vec::new();
        if let Some(s) = sys_opt {
            idp.push(("system", js(s)));
        }
        idp.push(("value", js(val)));
        bp.push(("identifier", jobj(idp)));
    }
    if let Some(ts) = &card.bundle_timestamp {
        bp.push(("timestamp", js(ts)));
    }
    bp.push(("entry", JsonValue::Array(entries)));
    jobj(bp)
}

// ---------------------------------------------------------------------------
// Lean Bundle Parsing & Canonical HL7 FHIR R4 Hydration (hydrate)
// ---------------------------------------------------------------------------

fn lean_bundle_to_cied(lean: &JsonValue) -> Result<CiedCard> {
    let bundle_ident = match lean.get("identifier") {
        Some(n) => Some(parse_identifier(n)?),
        None => None,
    };
    let bundle_timestamp = match opt_str(lean, "timestamp", MAX_TIMESTAMP_LEN)? {
        Some(ts) => {
            validate_fhir_instant(ts)?;
            Some(String::from(ts))
        }
        None => None,
    };
    let entries = lean
        .get("entry")
        .and_then(|x| x.as_array())
        .ok_or(EngineError::Malformed("lean Bundle missing entry[]"))?;
    if entries.len() < 2 {
        return Err(EngineError::Malformed(
            "lean cied-implant Bundle requires Patient and Generator",
        ));
    }

    // 0: Patient
    let pat = entries[0]
        .get("resource")
        .ok_or(EngineError::Malformed("missing lean Patient"))?;
    let id_arr = pat
        .get("identifier")
        .and_then(|x| x.as_array())
        .ok_or(EngineError::Malformed("lean Patient missing identifier"))?;
    if id_arr.len() != 1 {
        return Err(EngineError::Malformed("lean Patient identifier len != 1"));
    }
    let (sys_opt, ident_value) = parse_identifier(&id_arr[0])?;
    let ident_system = sys_opt.ok_or(EngineError::Malformed("lean Patient missing ident system"))?;
    let name_arr = pat
        .get("name")
        .and_then(|x| x.as_array())
        .ok_or(EngineError::Malformed("lean Patient missing name"))?;
    if name_arr.len() != 1 {
        return Err(EngineError::Malformed("lean Patient name len != 1"));
    }
    let family = String::from(req_str(&name_arr[0], "family", MAX_NAME_LEN)?);
    let g_arr = name_arr[0]
        .get("given")
        .and_then(|x| x.as_array())
        .ok_or(EngineError::Malformed("lean Patient missing given"))?;
    let mut given = Vec::with_capacity(g_arr.len());
    for g in g_arr {
        let gs = g
            .as_str()
            .ok_or(EngineError::Malformed("lean Patient given not string"))?;
        given.push(String::from(gs));
    }
    let gender = opt_str(pat, "gender", 16)?.map(String::from);
    let birth_date = String::from(req_str(pat, "birthDate", 16)?);
    validate_iso_date(&birth_date)?;
    let patient = PatientInfo {
        ident_system,
        ident_value,
        family,
        given,
        gender,
        birth_date,
    };

    // 1: Generator
    let gen = entries[1]
        .get("resource")
        .ok_or(EngineError::Malformed("missing lean Generator"))?;
    let gen_manufacturer = String::from(req_str(gen, "manufacturer", MAX_MFR_LEN)?);
    let gen_serial = String::from(req_str(gen, "serialNumber", MAX_SERIAL_LEN)?);
    let gen_model = String::from(req_str(gen, "modelNumber", MAX_MODEL_LEN)?);
    let gen_extra = parse_device_extra(gen)?;
    let device_type = parse_single_table_cc(
        gen.get("type")
            .ok_or(EngineError::Malformed("lean Generator missing type"))?,
        &DEVICE_TYPES,
    )?;
    let implant_site = match gen
        .get("statusReason")
        .and_then(|x| x.as_array())
        .and_then(|a| a.first())
    {
        Some(n) => Some(parse_implant_site_cc(n)?),
        None => None,
    };
    let implant_date = match gen
        .get("version")
        .and_then(|x| x.as_array())
        .and_then(|a| a.first())
        .and_then(|v| v.get("value"))
        .and_then(|v| v.as_str())
    {
        Some(d) => {
            validate_iso_date(d)?;
            Some(String::from(d))
        }
        None => None,
    };
    let implanting_center = gen
        .get("owner")
        .and_then(|o| o.get("display"))
        .and_then(|d| d.as_str())
        .map(String::from);
    let ep = if let Some(contacts) = gen.get("contact").and_then(|x| x.as_array()) {
        if contacts.is_empty() || contacts.len() > 2 {
            return Err(EngineError::Malformed("lean Generator contact len invalid"));
        }
        let name = String::from(req_str(&contacts[0], "value", MAX_NAME_LEN)?);
        let phone = if contacts.len() == 2 {
            Some(String::from(req_str(&contacts[1], "value", MAX_PHONE_LEN)?))
        } else {
            None
        };
        Some(Electrophysiologist { name, phone })
    } else {
        None
    };
    let mri_status = parse_single_table_cc(
        gen.get("safety")
            .and_then(|x| x.as_array())
            .and_then(|a| a.first())
            .ok_or(EngineError::Malformed("lean Generator missing safety[0]"))?,
        &MRI_STATUSES,
    )?;

    let generator = GeneratorInfo {
        device_type,
        manufacturer: gen_manufacturer,
        model: gen_model,
        serial_number: gen_serial,
        extra: gen_extra,
        implant_date,
        implant_site,
        implanting_center,
        ep,
    };

    let mut mri_safety = MriSafetyInfo {
        status: mri_status,
        max_field_tenths: None,
        whole_body_allowed: None,
        max_sar_tenths: None,
        mri_mode_required: None,
        abandoned_leads_present: None,
        conditions_note: None,
    };
    let mut leads: Vec<LeadInfo> = Vec::new();
    let mut settings: Option<SettingsInfo> = None;
    let mut interrogation: Option<InterrogationInfo> = None;

    for e in &entries[2..] {
        let res = e
            .get("resource")
            .ok_or(EngineError::Malformed("lean entry missing resource"))?;
        let rt = res
            .get("resourceType")
            .and_then(|x| x.as_str())
            .ok_or(EngineError::Malformed("lean resource missing resourceType"))?;
        match rt {
            "Device" => {
                let manufacturer = match opt_str(res, "manufacturer", MAX_MFR_LEN)? {
                    Some(s) => String::from(s),
                    None => generator.manufacturer.clone(),
                };
                let serial_number = String::from(req_str(res, "serialNumber", MAX_SERIAL_LEN)?);
                let model = String::from(req_str(res, "modelNumber", MAX_MODEL_LEN)?);
                let extra = parse_device_extra(res)?;
                let function = parse_lead_func_cc(
                    res.get("type")
                        .ok_or(EngineError::Malformed("lean Lead missing type"))?,
                )?;
                let chamber = match res
                    .get("statusReason")
                    .and_then(|x| x.as_array())
                    .and_then(|a| a.first())
                {
                    Some(n) => Some(parse_single_table_cc(n, &CHAMBERS)?),
                    None => None,
                };
                let implant_date = match res
                    .get("version")
                    .and_then(|x| x.as_array())
                    .and_then(|a| a.first())
                    .and_then(|v| v.get("value"))
                    .and_then(|v| v.as_str())
                {
                    Some("=") => generator.implant_date.clone(),
                    Some(d) => {
                        validate_iso_date(d)?;
                        Some(String::from(d))
                    }
                    None => None,
                };
                let safety = res
                    .get("safety")
                    .and_then(|x| x.as_array())
                    .ok_or(EngineError::Malformed("lean Lead missing safety"))?;
                if safety.is_empty() || safety.len() > 2 {
                    return Err(EngineError::Malformed("lean Lead safety len invalid"));
                }
                let status = parse_single_table_cc(&safety[0], &LEAD_STATUSES)?;
                let polarity = if safety.len() == 2 {
                    Some(parse_single_table_cc(&safety[1], &POLARITIES)?)
                } else {
                    None
                };
                leads.push(LeadInfo {
                    chamber,
                    function,
                    status,
                    manufacturer,
                    model,
                    serial_number,
                    extra,
                    implant_date,
                    polarity,
                });
            }
            "Observation" => {
                let code_cc = parse_cc(
                    res.get("code")
                        .ok_or(EngineError::Malformed("lean Obs missing code"))?,
                )?;
                if code_cc.has_coding(SYS_CIED, "mri-safety-status") {
                    mri_safety.conditions_note = res
                        .get("note")
                        .and_then(|x| x.as_array())
                        .and_then(|a| a.first())
                        .and_then(|n| n.get("text"))
                        .and_then(|t| t.as_str())
                        .map(String::from);
                    if let Some(vs) = res.get("valueString").and_then(|x| x.as_str()) {
                        let slots = split_slots(vs, 5)?;
                        if let Some(&s) = slots.first() {
                            mri_safety.max_field_tenths =
                                parse_opt_tenths_slot(s, 1, 70)?.map(|v| v as u8);
                        }
                        if let Some(&s) = slots.get(1) {
                            mri_safety.whole_body_allowed = parse_opt_bool_slot(s)?;
                        }
                        if let Some(&s) = slots.get(2) {
                            mri_safety.max_sar_tenths =
                                parse_opt_tenths_slot(s, 1, 100)?.map(|v| v as u8);
                        }
                        if let Some(&s) = slots.get(3) {
                            mri_safety.mri_mode_required = parse_opt_bool_slot(s)?;
                        }
                        if let Some(&s) = slots.get(4) {
                            mri_safety.abandoned_leads_present = parse_opt_bool_slot(s)?;
                        }
                    }
                } else if code_cc.has_coding(SYS_MDC, "730752") {
                    let pacing_mode = parse_single_table_cc(
                        res.get("valueCodeableConcept")
                            .ok_or(EngineError::Malformed("lean Settings missing value"))?,
                        &PACING_MODES,
                    )?;
                    let magnet_response = match res
                        .get("interpretation")
                        .and_then(|x| x.as_array())
                        .and_then(|a| a.first())
                    {
                        Some(n) => Some(parse_single_table_cc(n, &MAGNET_RESPONSES)?),
                        None => None,
                    };
                    let tuple = res
                        .get("note")
                        .and_then(|x| x.as_array())
                        .and_then(|a| a.first())
                        .and_then(|n| n.get("text"))
                        .and_then(|t| t.as_str())
                        .ok_or(EngineError::Malformed("lean Settings missing note tuple"))?;
                    let slots = split_slots(tuple, 6)?;
                    let lower_rate_bpm = slots
                        .first()
                        .ok_or(EngineError::Malformed("lean Settings missing lower_rate"))
                        .and_then(|s| parse_decimal_int(s, 30, 150))?
                        as u8;
                    let upper_track_bpm = match slots.get(1) {
                        Some(&s) => parse_opt_int_slot(s, 80, 220)?.map(|v| v as u8),
                        None => None,
                    };
                    let upper_sensor_bpm = match slots.get(2) {
                        Some(&s) => parse_opt_int_slot(s, 80, 220)?.map(|v| v as u8),
                        None => None,
                    };
                    let vt_zone_bpm = match slots.get(3) {
                        Some(&s) => parse_opt_int_slot(s, 100, 260)?.map(|v| v as u16),
                        None => None,
                    };
                    let vf_zone_bpm = match slots.get(4) {
                        Some(&s) => parse_opt_int_slot(s, 150, 300)?.map(|v| v as u16),
                        None => None,
                    };
                    let pacemaker_dependent = match slots.get(5) {
                        Some(&s) => parse_opt_bool_slot(s)?,
                        None => None,
                    };
                    settings = Some(SettingsInfo {
                        pacing_mode,
                        lower_rate_bpm,
                        upper_track_bpm,
                        upper_sensor_bpm,
                        vt_zone_bpm,
                        vf_zone_bpm,
                        magnet_response,
                        pacemaker_dependent,
                    });
                } else if code_cc.has_coding(SYS_MDC, "721280") {
                    let date = String::from(req_str(res, "effectiveDateTime", 16)?);
                    validate_iso_date(&date)?;
                    let battery_status = parse_single_table_cc(
                        res.get("valueCodeableConcept")
                            .ok_or(EngineError::Malformed("lean Battery missing value"))?,
                        &BATTERY_STATUSES,
                    )?;
                    let mut battery_pct: Option<u8> = None;
                    let mut battery_yr_tenths: Option<u8> = None;
                    let mut atrial_burden_pct: Option<u8> = None;
                    let mut shock_count_12m: Option<u8> = None;
                    if let Some(tuple) = res
                        .get("note")
                        .and_then(|x| x.as_array())
                        .and_then(|a| a.first())
                        .and_then(|n| n.get("text"))
                        .and_then(|t| t.as_str())
                    {
                        let slots = split_slots(tuple, 4)?;
                        if let Some(&s) = slots.first() {
                            battery_pct = parse_opt_int_slot(s, 0, 100)?.map(|v| v as u8);
                        }
                        if let Some(&s) = slots.get(1) {
                            battery_yr_tenths =
                                parse_opt_tenths_slot(s, 0, 250)?.map(|v| v as u8);
                        }
                        if let Some(&s) = slots.get(2) {
                            atrial_burden_pct = parse_opt_int_slot(s, 0, 100)?.map(|v| v as u8);
                        }
                        if let Some(&s) = slots.get(3) {
                            shock_count_12m = parse_opt_int_slot(s, 0, 255)?.map(|v| v as u8);
                        }
                    }
                    interrogation = Some(InterrogationInfo {
                        date,
                        battery_status,
                        battery_pct,
                        battery_yr_tenths,
                        atrial_burden_pct,
                        shock_count_12m,
                        measurements: Vec::new(),
                    });
                } else if code_cc.has_coding(SYS_CIED, "lead-channel-measurements") {
                    let ig = interrogation.as_mut().ok_or(EngineError::Malformed(
                        "lean LeadMeasurement without Battery",
                    ))?;
                    let chamber = parse_single_table_cc(
                        res.get("bodySite")
                            .ok_or(EngineError::Malformed("lean LeadMeas missing bodySite"))?,
                        &CHAMBERS,
                    )?;
                    let tuple = res
                        .get("valueString")
                        .and_then(|x| x.as_str())
                        .ok_or(EngineError::Malformed("lean LeadMeas missing valueString"))?;
                    let slots = split_slots(tuple, 3)?;
                    let impedance_ohms = match slots.first() {
                        Some(&s) => parse_opt_int_slot(s, 100, 3000)?.map(|v| v as u16),
                        None => None,
                    };
                    let threshold_tenths_v = match slots.get(1) {
                        Some(&s) => parse_opt_tenths_slot(s, 1, 100)?.map(|v| v as u8),
                        None => None,
                    };
                    let sensing_tenths_mv = match slots.get(2) {
                        Some(&s) => parse_opt_tenths_slot(s, 1, 350)?.map(|v| v as u16),
                        None => None,
                    };
                    ig.measurements.push(LeadMeasurementInfo {
                        chamber,
                        impedance_ohms,
                        threshold_tenths_v,
                        sensing_tenths_mv,
                    });
                } else {
                    return Err(EngineError::Malformed("unknown lean Observation code"));
                }
            }
            _ => return Err(EngineError::Malformed("unknown lean resourceType")),
        }
    }

    Ok(CiedCard {
        bundle_ident,
        bundle_timestamp,
        patient,
        generator,
        mri_safety,
        leads,
        settings,
        interrogation,
    })
}

// ---------------------------------------------------------------------------
// Canonical HL7 FHIR R4 Hydration
// ---------------------------------------------------------------------------

fn emit_single_cc(val: &CodeOrCustom, table: &[SingleCodeSpec]) -> JsonValue {
    match val {
        CodeOrCustom::BuiltIn(i) => {
            let s = &table[*i as usize];
            jsingle_cc(s.system, s.code, s.display, Some(s.text))
        }
        CodeOrCustom::Custom(cc) => cc.to_json(),
    }
}

fn emit_implant_site_cc(val: &CodeOrCustom) -> JsonValue {
    match val {
        CodeOrCustom::BuiltIn(i) => {
            let s = &IMPLANT_SITES[*i as usize];
            jdual_cc(
                s.sys1,
                s.code1,
                s.disp1,
                s.sys2,
                s.code2,
                s.disp2,
                Some(s.disp2),
            )
        }
        CodeOrCustom::Custom(cc) => cc.to_json(),
    }
}

fn emit_lead_func_cc(val: &CodeOrCustom) -> JsonValue {
    match val {
        CodeOrCustom::BuiltIn(0) => jsingle_cc(
            LEAD_FUNC_PACING.system,
            LEAD_FUNC_PACING.code,
            LEAD_FUNC_PACING.display,
            Some(LEAD_FUNC_PACING.text),
        ),
        CodeOrCustom::BuiltIn(1) => jsingle_cc(
            LEAD_FUNC_DEFIB.system,
            LEAD_FUNC_DEFIB.code,
            LEAD_FUNC_DEFIB.display,
            Some(LEAD_FUNC_DEFIB.text),
        ),
        CodeOrCustom::BuiltIn(2) => jdual_cc(
            LEAD_FUNC_SENSING.sys1,
            LEAD_FUNC_SENSING.code1,
            LEAD_FUNC_SENSING.disp1,
            LEAD_FUNC_SENSING.sys2,
            LEAD_FUNC_SENSING.code2,
            LEAD_FUNC_SENSING.disp2,
            Some(LEAD_FUNC_SENSING.disp2),
        ),
        CodeOrCustom::BuiltIn(_) => jsingle_cc(
            LEAD_FUNC_PACING.system,
            LEAD_FUNC_PACING.code,
            LEAD_FUNC_PACING.display,
            Some(LEAD_FUNC_PACING.text),
        ),
        CodeOrCustom::Custom(cc) => cc.to_json(),
    }
}

fn push_device_uscore_fields(
    pairs: &mut Vec<(&str, JsonValue)>,
    status: &str,
    manufacturer: &str,
    serial_number: &str,
    model_number: &str,
    ex: &DeviceExtra,
) {
    if let Some(di) = &ex.udi_di {
        let mut u = vec![("deviceIdentifier", js(di))];
        if let Some(hr) = &ex.udi_hr {
            u.push(("carrierHRF", js(hr)));
        }
        pairs.push(("udiCarrier", JsonValue::Array(vec![jobj(u)])));
    }
    pairs.push(("status", js(status)));
    if let Some(did) = &ex.distinct_id {
        pairs.push(("distinctIdentifier", js(did)));
    }
    pairs.push(("manufacturer", js(manufacturer)));
    if let Some(md) = &ex.mfr_date {
        pairs.push(("manufactureDate", js(md)));
    }
    if let Some(ed) = &ex.exp_date {
        pairs.push(("expirationDate", js(ed)));
    }
    if let Some(lot) = &ex.lot_number {
        pairs.push(("lotNumber", js(lot)));
    }
    pairs.push(("serialNumber", js(serial_number)));
    pairs.push(("modelNumber", js(model_number)));
}

fn make_entry(idx: usize, res: JsonValue) -> JsonValue {
    jobj(vec![
        ("fullUrl", js(&format!("resource:{idx}"))),
        ("resource", res),
    ])
}

fn make_obs_base(
    idx: usize,
    profile: &str,
    cat_code: &str,
    cat_disp: &str,
    code_sys: &str,
    code: &str,
    code_disp: &str,
    code_text: &str,
    eff_date: Option<&str>,
    prac_idx: Option<usize>,
) -> Vec<(&'static str, JsonValue)> {
    let mut pairs: Vec<(&'static str, JsonValue)> = vec![
        ("resourceType", js("Observation")),
        ("id", js(&idx.to_string())),
        ("meta", jmeta(profile)),
        ("status", js("final")),
        (
            "category",
            JsonValue::Array(vec![jsingle_cc(SYS_OBS_CAT, cat_code, cat_disp, None)]),
        ),
        ("code", jsingle_cc(code_sys, code, code_disp, Some(code_text))),
        ("subject", jref("resource:0")),
    ];
    if let Some(d) = eff_date {
        pairs.push(("effectiveDateTime", js(d)));
    }
    if let Some(pidx) = prac_idx {
        pairs.push((
            "performer",
            JsonValue::Array(vec![jref(&format!("resource:{pidx}"))]),
        ));
    }
    pairs
}

fn emit_qty_comp(
    sys: &str,
    code: &str,
    disp: &str,
    text: &str,
    val: JsonValue,
    unit: &str,
    ucum_code: &str,
) -> JsonValue {
    jobj(vec![
        ("code", jsingle_cc(sys, code, disp, Some(text))),
        ("valueQuantity", jqty(val, unit, ucum_code)),
    ])
}

fn emit_bool_comp(sys: &str, code: &str, disp: &str, val: bool) -> JsonValue {
    jobj(vec![
        ("code", jsingle_cc(sys, code, disp, Some(disp))),
        ("valueBoolean", JsonValue::Bool(val)),
    ])
}

fn emit_canonical_cied_bundle(card: &CiedCard) -> Result<JsonValue> {
    let mut entries: Vec<JsonValue> = Vec::new();
    let nleads = card.leads.len();
    let org_idx = card.generator.implanting_center.as_ref().map(|_| 2 + nleads);
    let prac_idx = card
        .generator
        .ep
        .as_ref()
        .map(|_| 2 + nleads + usize::from(org_idx.is_some()));

    // 0. Patient
    let p = &card.patient;
    let mut pat_pairs: Vec<(&str, JsonValue)> = vec![
        ("resourceType", js("Patient")),
        ("id", js("0")),
        ("meta", jmeta(PROF_PATIENT)),
        (
            "identifier",
            JsonValue::Array(vec![jobj(vec![
                ("system", js(&p.ident_system)),
                ("value", js(&p.ident_value)),
            ])]),
        ),
        (
            "name",
            JsonValue::Array(vec![jobj(vec![
                ("family", js(&p.family)),
                (
                    "given",
                    JsonValue::Array(p.given.iter().map(|g| js(g)).collect()),
                ),
            ])]),
        ),
    ];
    if let Some(g) = &p.gender {
        pat_pairs.push(("gender", js(g)));
    }
    pat_pairs.push(("birthDate", js(&p.birth_date)));
    entries.push(make_entry(0, jobj(pat_pairs)));

    // 1. Pulse Generator Device
    let g = &card.generator;
    let mut gen_pairs: Vec<(&str, JsonValue)> = vec![
        ("resourceType", js("Device")),
        ("id", js("1")),
        ("meta", jmeta(PROF_GENERATOR)),
    ];
    push_device_uscore_fields(
        &mut gen_pairs,
        "active",
        &g.manufacturer,
        &g.serial_number,
        &g.model,
        &g.extra,
    );
    gen_pairs.push(("type", emit_single_cc(&g.device_type, &DEVICE_TYPES)));
    let mut gen_props: Vec<JsonValue> = Vec::new();
    if let Some(d) = &g.implant_date {
        gen_props.push(jobj(vec![
            (
                "type",
                jsingle_cc(
                    SYS_MDC,
                    "720901",
                    "MDC_IDC_DEV_IMPLANT_DT",
                    Some("Implant date"),
                ),
            ),
            ("valueCode", JsonValue::Array(vec![jobj(vec![("text", js(d))])])),
        ]));
    }
    if let Some(site) = &g.implant_site {
        gen_props.push(jobj(vec![
            (
                "type",
                jsingle_cc(SYS_SNOMED, "363698007", "Finding site", Some("Implant site")),
            ),
            ("valueCode", JsonValue::Array(vec![emit_implant_site_cc(site)])),
        ]));
    }
    gen_props.push(jobj(vec![
        (
            "type",
            jsingle_cc(
                SYS_CIED,
                "mri-safety-status",
                "MRI safety status",
                Some("MRI safety status"),
            ),
        ),
        (
            "valueCode",
            JsonValue::Array(vec![emit_single_cc(&card.mri_safety.status, &MRI_STATUSES)]),
        ),
    ]));
    gen_pairs.push(("property", JsonValue::Array(gen_props)));
    gen_pairs.push(("patient", jref("resource:0")));
    if let Some(oidx) = org_idx {
        gen_pairs.push(("owner", jref(&format!("resource:{oidx}"))));
    }
    entries.push(make_entry(1, jobj(gen_pairs)));

    // 2..2+nleads: Lead Devices
    let mut idx = 2usize;
    for l in &card.leads {
        let status_str = match l.status {
            CodeOrCustom::BuiltIn(LEAD_STATUS_ACTIVE) => "active",
            CodeOrCustom::BuiltIn(
                LEAD_STATUS_ABANDONED | LEAD_STATUS_CAPPED | LEAD_STATUS_EXTRACTED,
            ) => "inactive",
            _ => "unknown",
        };
        let mut lp: Vec<(&str, JsonValue)> = vec![
            ("resourceType", js("Device")),
            ("id", js(&idx.to_string())),
            ("meta", jmeta(PROF_LEAD)),
        ];
        push_device_uscore_fields(
            &mut lp,
            status_str,
            &l.manufacturer,
            &l.serial_number,
            &l.model,
            &l.extra,
        );
        lp.push(("type", emit_lead_func_cc(&l.function)));
        let mut lprops: Vec<JsonValue> = Vec::new();
        if let Some(ch) = &l.chamber {
            lprops.push(jobj(vec![
                (
                    "type",
                    jsingle_cc(SYS_MDC, "720966", "MDC_IDC_LEAD_LOCATION", Some("Chamber")),
                ),
                ("valueCode", JsonValue::Array(vec![emit_single_cc(ch, &CHAMBERS)])),
            ]));
        }
        lprops.push(jobj(vec![
            (
                "type",
                jsingle_cc(
                    SYS_MDC,
                    "720970",
                    "MDC_IDC_LEAD_CONNECTION_STATUS",
                    Some("Lead status"),
                ),
            ),
            (
                "valueCode",
                JsonValue::Array(vec![emit_single_cc(&l.status, &LEAD_STATUSES)]),
            ),
        ]));
        if let Some(d) = &l.implant_date {
            lprops.push(jobj(vec![
                (
                    "type",
                    jsingle_cc(
                        SYS_MDC,
                        "720964",
                        "MDC_IDC_LEAD_IMPLANT_DT",
                        Some("Implant date"),
                    ),
                ),
                ("valueCode", JsonValue::Array(vec![jobj(vec![("text", js(d))])])),
            ]));
        }
        if let Some(pol) = &l.polarity {
            lprops.push(jobj(vec![
                (
                    "type",
                    jsingle_cc(
                        SYS_MDC,
                        "720965",
                        "MDC_IDC_LEAD_POLARITY_TYPE",
                        Some("Polarity"),
                    ),
                ),
                ("valueCode", JsonValue::Array(vec![emit_single_cc(pol, &POLARITIES)])),
            ]));
        }
        lp.push(("property", JsonValue::Array(lprops)));
        lp.push(("patient", jref("resource:0")));
        if l.status == CodeOrCustom::BuiltIn(LEAD_STATUS_ACTIVE) {
            lp.push(("parent", jref("resource:1")));
        }
        entries.push(make_entry(idx, jobj(lp)));
        idx += 1;
    }

    // Optional Organization
    if let Some(center) = &g.implanting_center {
        entries.push(make_entry(
            idx,
            jobj(vec![
                ("resourceType", js("Organization")),
                ("id", js(&idx.to_string())),
                ("meta", jmeta(PROF_ORG)),
                ("active", JsonValue::Bool(true)),
                ("name", js(center)),
            ]),
        ));
        idx += 1;
    }

    // Optional Practitioner
    if let Some(ep) = &g.ep {
        let mut pp = vec![
            ("resourceType", js("Practitioner")),
            ("id", js(&idx.to_string())),
            ("meta", jmeta(PROF_PRAC)),
            ("name", JsonValue::Array(vec![jobj(vec![("text", js(&ep.name))])])),
        ];
        if let Some(ph) = &ep.phone {
            pp.push((
                "telecom",
                JsonValue::Array(vec![jobj(vec![
                    ("system", js("phone")),
                    ("value", js(ph)),
                    ("use", js("work")),
                ])]),
            ));
        }
        entries.push(make_entry(idx, jobj(pp)));
        idx += 1;
    }

    let eff_date: Option<&str> = card
        .interrogation
        .as_ref()
        .map(|ig| ig.date.as_str())
        .or(g.implant_date.as_deref());

    // MRI Safety Observation (always emitted)
    let ms = &card.mri_safety;
    let mut mp = make_obs_base(
        idx,
        PROF_MRI,
        "procedure",
        "Procedure",
        SYS_CIED,
        "mri-safety-status",
        "MRI safety status",
        "CIED MRI Safety Status",
        eff_date,
        prac_idx,
    );
    mp.push((
        "valueCodeableConcept",
        emit_single_cc(&ms.status, &MRI_STATUSES),
    ));
    if let Some(note) = &ms.conditions_note {
        mp.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(note))])])));
    }
    mp.push(("device", jref("resource:1")));
    let mut mcomps: Vec<JsonValue> = Vec::new();
    if let Some(v) = ms.max_field_tenths {
        mcomps.push(emit_qty_comp(
            SYS_CIED,
            "mri-max-static-field",
            "Maximum static magnetic field strength",
            "Maximum static magnetic field strength",
            jnum_tenths(v as u32),
            "T",
            "T",
        ));
    }
    if let Some(b) = ms.whole_body_allowed {
        mcomps.push(emit_bool_comp(
            SYS_CIED,
            "mri-whole-body-allowed",
            "Whole-body MRI scan allowed",
            b,
        ));
    }
    if let Some(v) = ms.max_sar_tenths {
        mcomps.push(emit_qty_comp(
            SYS_CIED,
            "mri-max-whole-body-sar",
            "Maximum whole-body SAR",
            "Maximum whole-body SAR",
            jnum_tenths(v as u32),
            "W/kg",
            "W/kg",
        ));
    }
    if let Some(b) = ms.mri_mode_required {
        mcomps.push(emit_bool_comp(
            SYS_CIED,
            "mri-mode-required",
            "MRI programming mode required",
            b,
        ));
    }
    if let Some(b) = ms.abandoned_leads_present {
        mcomps.push(emit_bool_comp(
            SYS_CIED,
            "mri-abandoned-leads-present",
            "Abandoned leads present",
            b,
        ));
    }
    if !mcomps.is_empty() {
        mp.push(("component", JsonValue::Array(mcomps)));
    }
    entries.push(make_entry(idx, jobj(mp)));
    idx += 1;

    // Optional Programmed Settings + Pacemaker Dependence
    if let Some(s) = &card.settings {
        let mut sp = make_obs_base(
            idx,
            PROF_SETTINGS,
            "procedure",
            "Procedure",
            SYS_MDC,
            "730752",
            "MDC_IDC_SET_BRADY_MODE",
            "Programmed pacing mode and rate settings",
            eff_date,
            prac_idx,
        );
        sp.push((
            "valueCodeableConcept",
            emit_single_cc(&s.pacing_mode, &PACING_MODES),
        ));
        sp.push(("device", jref("resource:1")));
        let mut scomps = vec![emit_qty_comp(
            SYS_MDC,
            "730880",
            "MDC_IDC_SET_BRADY_LOWRATE",
            "Lower rate limit",
            jnum_u64(s.lower_rate_bpm as u64),
            "beats/min",
            "/min",
        )];
        if let Some(v) = s.upper_track_bpm {
            scomps.push(emit_qty_comp(
                SYS_MDC,
                "731136",
                "MDC_IDC_SET_BRADY_MAX_TRACKING_RATE",
                "Upper tracking rate",
                jnum_u64(v as u64),
                "beats/min",
                "/min",
            ));
        }
        if let Some(v) = s.upper_sensor_bpm {
            scomps.push(emit_qty_comp(
                SYS_MDC,
                "731200",
                "MDC_IDC_SET_BRADY_MAX_SENSOR_RATE",
                "Upper sensor rate",
                jnum_u64(v as u64),
                "beats/min",
                "/min",
            ));
        }
        if let Some(v) = s.vt_zone_bpm {
            scomps.push(emit_qty_comp(
                SYS_CIED,
                "vt-detection-zone-rate",
                "VT detection zone rate",
                "VT detection zone rate",
                jnum_u64(v as u64),
                "beats/min",
                "/min",
            ));
        }
        if let Some(v) = s.vf_zone_bpm {
            scomps.push(emit_qty_comp(
                SYS_CIED,
                "vf-detection-zone-rate",
                "VF detection zone rate",
                "VF detection zone rate",
                jnum_u64(v as u64),
                "beats/min",
                "/min",
            ));
        }
        if let Some(mr) = &s.magnet_response {
            scomps.push(jobj(vec![
                (
                    "code",
                    jsingle_cc(SYS_MDC, "729472", "MDC_IDC_SET_MAGNET_RESP", Some("Magnet response")),
                ),
                (
                    "valueCodeableConcept",
                    emit_single_cc(mr, &MAGNET_RESPONSES),
                ),
            ]));
        }
        sp.push(("component", JsonValue::Array(scomps)));
        entries.push(make_entry(idx, jobj(sp)));
        idx += 1;

        if let Some(dep) = s.pacemaker_dependent {
            let mut dp = make_obs_base(
                idx,
                PROF_PM_DEP,
                "exam",
                "Exam",
                SYS_CIED,
                "pacemaker-dependent",
                "Pacemaker dependent",
                "Pacemaker dependent",
                eff_date,
                prac_idx,
            );
            dp.push(("valueBoolean", JsonValue::Bool(dep)));
            dp.push(("device", jref("resource:1")));
            entries.push(make_entry(idx, jobj(dp)));
            idx += 1;
        }
    }

    // Optional Interrogation: Battery + Lead Measurements
    if let Some(ig) = &card.interrogation {
        let mut bp = make_obs_base(
            idx,
            PROF_BATTERY,
            "procedure",
            "Procedure",
            SYS_MDC,
            "721280",
            "MDC_IDC_MSMT_BATTERY_STATUS",
            "CIED Battery Status and Interrogation Summary",
            Some(&ig.date),
            prac_idx,
        );
        bp.push((
            "valueCodeableConcept",
            emit_single_cc(&ig.battery_status, &BATTERY_STATUSES),
        ));
        bp.push(("device", jref("resource:1")));
        let mut bcomps: Vec<JsonValue> = Vec::new();
        if let Some(v) = ig.battery_pct {
            bcomps.push(emit_qty_comp(
                SYS_MDC,
                "721536",
                "MDC_IDC_MSMT_BATTERY_REMAINING_PERCENTAGE",
                "Battery remaining percentage",
                jnum_u64(v as u64),
                "%",
                "%",
            ));
        }
        if let Some(v) = ig.battery_yr_tenths {
            bcomps.push(emit_qty_comp(
                SYS_MDC,
                "721472",
                "MDC_IDC_MSMT_BATTERY_REMAINING_LONGEVITY",
                "Estimated battery longevity remaining",
                jnum_tenths(v as u32),
                "yr",
                "a",
            ));
        }
        if let Some(v) = ig.atrial_burden_pct {
            bcomps.push(emit_qty_comp(
                SYS_MDC,
                "737696",
                "MDC_IDC_STAT_AT_BURDEN_PERCENT",
                "Atrial arrhythmia (AT/AF) burden",
                jnum_u64(v as u64),
                "%",
                "%",
            ));
        }
        if let Some(v) = ig.shock_count_12m {
            bcomps.push(emit_qty_comp(
                SYS_MDC,
                "737824",
                "MDC_IDC_STAT_TACHYTHERAPY_SHOCKS_DELIVERED_RECENT",
                "Defibrillation shocks delivered (12 months)",
                jnum_u64(v as u64),
                "shocks",
                "1",
            ));
        }
        if !bcomps.is_empty() {
            bp.push(("component", JsonValue::Array(bcomps)));
        }
        entries.push(make_entry(idx, jobj(bp)));
        idx += 1;

        for lm in &ig.measurements {
            let mut dev_idx = 1usize;
            for (j, l) in card.leads.iter().enumerate() {
                if l.status == CodeOrCustom::BuiltIn(LEAD_STATUS_ACTIVE)
                    && l.chamber.as_ref() == Some(&lm.chamber)
                {
                    dev_idx = 2 + j;
                    break;
                }
            }
            let mut lmp = make_obs_base(
                idx,
                PROF_LEAD_MEAS,
                "procedure",
                "Procedure",
                SYS_CIED,
                "lead-channel-measurements",
                "Lead channel electrical measurements",
                "Lead channel electrical measurements",
                Some(&ig.date),
                prac_idx,
            );
            lmp.push(("bodySite", emit_single_cc(&lm.chamber, &CHAMBERS)));
            lmp.push(("device", jref(&format!("resource:{dev_idx}"))));
            let ch_opt = match lm.chamber {
                CodeOrCustom::BuiltIn(c) => Some(c),
                CodeOrCustom::Custom(_) => None,
            };
            let ((imp_c, imp_d), (thr_c, thr_d), (sns_c, sns_d)) = lead_mdc_codes(ch_opt);
            let mut lmcomps: Vec<JsonValue> = Vec::new();
            if let Some(v) = lm.impedance_ohms {
                lmcomps.push(jobj(vec![
                    (
                        "code",
                        jdual_cc(
                            SYS_MDC,
                            imp_c,
                            imp_d,
                            SYS_CIED,
                            "lead-impedance",
                            "Lead impedance",
                            Some("Lead impedance"),
                        ),
                    ),
                    ("valueQuantity", jqty(jnum_u64(v as u64), "Ohm", "Ohm")),
                ]));
            }
            if let Some(v) = lm.threshold_tenths_v {
                lmcomps.push(jobj(vec![
                    (
                        "code",
                        jdual_cc(
                            SYS_MDC,
                            thr_c,
                            thr_d,
                            SYS_CIED,
                            "lead-pacing-threshold",
                            "Pacing capture threshold",
                            Some("Pacing capture threshold"),
                        ),
                    ),
                    ("valueQuantity", jqty(jnum_tenths(v as u32), "V", "V")),
                ]));
            }
            if let Some(v) = lm.sensing_tenths_mv {
                lmcomps.push(jobj(vec![
                    (
                        "code",
                        jdual_cc(
                            SYS_MDC,
                            sns_c,
                            sns_d,
                            SYS_CIED,
                            "lead-sensing-amplitude",
                            "Intrinsic sensing amplitude",
                            Some("Intrinsic sensing amplitude"),
                        ),
                    ),
                    ("valueQuantity", jqty(jnum_tenths(v as u32), "mV", "mV")),
                ]));
            }
            lmp.push(("component", JsonValue::Array(lmcomps)));
            entries.push(make_entry(idx, jobj(lmp)));
            idx += 1;
        }
    }

    let mut b_pairs: Vec<(&str, JsonValue)> = vec![
        ("resourceType", js("Bundle")),
        ("meta", jmeta(SHC2_CIED_BUNDLE_PROFILE)),
    ];
    if let Some((sys_opt, val)) = &card.bundle_ident {
        let mut idp = Vec::new();
        if let Some(s) = sys_opt {
            idp.push(("system", js(s)));
        }
        idp.push(("value", js(val)));
        b_pairs.push(("identifier", jobj(idp)));
    }
    b_pairs.push(("type", js("collection")));
    if let Some(ts) = &card.bundle_timestamp {
        b_pairs.push(("timestamp", js(ts)));
    }
    b_pairs.push(("entry", JsonValue::Array(entries)));
    Ok(jobj(b_pairs))
}

// ---------------------------------------------------------------------------
// CiedInvariantHook Implementation
// ---------------------------------------------------------------------------

pub struct CiedInvariantHook;

impl InvariantHook for CiedInvariantHook {
    fn id(&self) -> &'static str {
        "cied-implant-v3-lean"
    }

    fn strip(&self, bundle: &JsonValue) -> Result<JsonValue> {
        if !is_closed_cied_bundle(bundle) {
            return Ok(strip_open_world(bundle));
        }
        let card = parse_closed_cied_bundle(bundle)?;
        Ok(cied_to_lean_bundle(&card))
    }

    fn hydrate(&self, lean: &JsonValue) -> Result<JsonValue> {
        // Presence of Bundle.meta signals Open-World Mode!
        if lean.get("meta").is_some() {
            return Ok(hydrate_open_world(lean));
        }
        let card = lean_bundle_to_cied(lean)?;
        emit_canonical_cied_bundle(&card)
    }
}
