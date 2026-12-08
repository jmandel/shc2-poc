//! Hook 1 (`BpSmbpInvariantHook`) for `bp-smbp` v3:
//!
//! - **Closed-Profile Mode** (`Bundle.meta.profile` declares `shc2-bp-smbp-bundle`):
//!   - Strict domain semantic validation (all 10 negative fixtures, CardX HTN / SMBP rules,
//!     standalone HR pairing, CodeableConcept escapes, ACC/AHA 2017 summary & category tamper
//!     verification, summary-only mode, `<= 512` readings limit).
//!   - Projects into a canonical flat-tuple R4 FHIR `Bundle` (`Patient` + optional `Device` +
//!     1 lean `Observation` carrying `SampledData.data` series for minute offsets, systolic,
//!     diastolic, heart rate, mode-default + sparse overrides for arm/posture/cuff/irregular-pulse,
//!     and sparse `note[]`), eliding all profile scaffolding and deterministically re-derived
//!     CardX SMBP average/category `Observation`s.
//!   - Hydrates deterministically back into the exact canonical `Shc2BpSmbpBundle`.
//! - **Open-World Zero-Coercion Mode** (`Bundle.meta.profile` does NOT declare
//!   `shc2-bp-smbp-bundle`):
//!   - 100% lossless pass-through with zero coercion, zero dropped entries, and zero rejected
//!     resources!

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use shc2_codec_kit::date::{civil_from_days, days_from_civil, days_in_month};
use shc2_fhir_engine::{EngineError, InvariantHook, JsonValue, Result};

pub const PROF_BUNDLE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle";
const PROF_PATIENT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-patient";
const PROF_DEVICE: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-device";
const PROF_GOAL: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-goal";
const PROF_AVERAGE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-average";
const PROF_CATEGORY: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-category";
const PROF_READING: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-reading";

const LOINC: &str = "http://loinc.org";
const UCUM: &str = "http://unitsofmeasure.org";
const SNOMED: &str = "http://snomed.info/sct";
const OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
const OBS_INTERP: &str = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
const BP_SMBP_CS: &str = "https://lab.smarthealth.cards/CodeSystem/bp-smbp";
const PROVENANCE_CS: &str = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
const PHD_CS: &str = "urn:iso:std:iso:11073:10101";
const CARDX_NUM_MEAS_EXT: &str =
    "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt";

const SENTINEL_ABSENT_TYPE: &str = "__shc2_bp_absent_type__";

const MAX_READINGS: usize = 512;
const MAX_GIVEN: usize = 4;
const MAX_CC_CODINGS: usize = 4;

const MIN_SYS: u16 = 50;
const MAX_SYS: u16 = 300;
const MIN_DIA: u16 = 30;
const MAX_DIA: u16 = 200;
const MIN_HR: u16 = 30;
const MAX_HR: u16 = 250;
const MAX_SUMMARY_MEASUREMENTS: u16 = 65_535;
const MIN_TARGET_SYS: u16 = 80;
const MAX_TARGET_SYS: u16 = 200;
const MIN_TARGET_DIA: u16 = 40;
const MAX_TARGET_DIA: u16 = 120;

const MAX_NAME_LEN: usize = 64;
const MAX_IDENT_LEN: usize = 128;
const MAX_INSTANT_LEN: usize = 64;
const MAX_DEVICE_NAME_LEN: usize = 80;
const MAX_DEVICE_FIELD_LEN: usize = 64;
const MAX_UDI_LEN: usize = 128;
const MAX_NOTE_LEN: usize = 160;
const MAX_CC_SYSTEM_LEN: usize = 128;
const MAX_CC_CODE_LEN: usize = 64;
const MAX_CC_DISPLAY_LEN: usize = 128;
const MAX_CC_TEXT_LEN: usize = 240;

const DAYS_1900_TO_1970: i64 = 25_567;
const MAX_DAYS_FROM_1900: u32 = 73_048;
const MAX_MINUTE_1970: u32 = 68_374_079;
const UTC_OFFSET_MIN: i16 = -720;
const UTC_OFFSET_MAX: i16 = 840;

const ARM_LEFT: u8 = 1;
const ARM_RIGHT: u8 = 2;
const ATTR_CUSTOM: u8 = 7;

const POSTURE_SITTING: u8 = 1;
const POSTURE_STANDING: u8 = 2;
const POSTURE_SUPINE: u8 = 3;

const CUFF_PEDIATRIC: u8 = 1;
const CUFF_SMALL: u8 = 2;
const CUFF_STANDARD: u8 = 3;
const CUFF_LARGE: u8 = 4;
const CUFF_XL: u8 = 5;

pub struct BpSmbpInvariantHook;

// ---------------------------------------------------------------------------
// JSON & Formatting Helpers
// ---------------------------------------------------------------------------

fn js(v: &str) -> JsonValue {
    JsonValue::String(String::from(v))
}

fn jnum(v: u64) -> JsonValue {
    JsonValue::Number(v.to_string())
}

fn jobj(pairs: Vec<(&str, JsonValue)>) -> JsonValue {
    JsonValue::Object(
        pairs
            .into_iter()
            .map(|(k, v)| (String::from(k), v))
            .collect(),
    )
}

fn jmeta(profile: &str) -> JsonValue {
    jobj(vec![("profile", JsonValue::Array(vec![js(profile)]))])
}

fn jmeta_derived(profile: &str) -> JsonValue {
    jobj(vec![
        ("profile", JsonValue::Array(vec![js(profile)])),
        (
            "tag",
            JsonValue::Array(vec![jobj(vec![
                ("system", js(PROVENANCE_CS)),
                ("code", js("codec-derived")),
                (
                    "display",
                    js("Computed deterministically by WASM codec from raw home BP readings"),
                ),
            ])]),
        ),
    ])
}

fn jvital_signs_cat() -> JsonValue {
    JsonValue::Array(vec![jobj(vec![(
        "coding",
        JsonValue::Array(vec![jobj(vec![
            ("system", js(OBS_CAT)),
            ("code", js("vital-signs")),
            ("display", js("Vital Signs")),
        ])]),
    )])])
}

fn parse_digits(b: &[u8]) -> Option<u32> {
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

fn check_text_strict(s: &str, max_len: usize, msg: &'static str) -> Result<()> {
    let b = s.as_bytes();
    if b.is_empty() {
        return Err(EngineError::Malformed(msg));
    }
    if b.len() > max_len {
        return Err(EngineError::Limit(msg));
    }
    for &c in b {
        if c < 0x20 || c == 0x7F {
            return Err(EngineError::Malformed(msg));
        }
    }
    Ok(())
}

fn parse_utc_offset(b: &[u8]) -> Option<i16> {
    if b.len() != 6 || b[3] != b':' {
        return None;
    }
    let sign = match b[0] {
        b'+' => 1i16,
        b'-' => -1i16,
        _ => return None,
    };
    let hh = parse_digits(&b[1..3])? as i16;
    let mm = parse_digits(&b[4..6])? as i16;
    if hh > 14 || mm >= 60 {
        return None;
    }
    if sign < 0 && hh == 0 && mm == 0 {
        return None;
    }
    let total = sign * (hh * 60 + mm);
    if !(UTC_OFFSET_MIN..=UTC_OFFSET_MAX).contains(&total) {
        return None;
    }
    Some(total)
}

fn fmt_utc_offset(off: i16) -> String {
    let (sign, abs) = if off < 0 {
        ('-', (-off) as u32)
    } else {
        ('+', off as u32)
    };
    format!("{sign}{:02}:{:02}", abs / 60, abs % 60)
}

fn parse_birth_date(s: &str) -> Option<u32> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return None;
    }
    let y = parse_digits(&b[0..4])?;
    let m = parse_digits(&b[5..7])?;
    let d = parse_digits(&b[8..10])?;
    if !(1900..=2099).contains(&y) || !(1..=12).contains(&m) || d < 1 || d > days_in_month(y, m) {
        return None;
    }
    let days_1900 = days_from_civil(y as i32, m, d) + DAYS_1900_TO_1970;
    if days_1900 < 0 || days_1900 > MAX_DAYS_FROM_1900 as i64 {
        return None;
    }
    Some(days_1900 as u32)
}

fn fmt_birth_date(days_1900: u32) -> String {
    let (y, m, d) = civil_from_days((days_1900 as i64) - DAYS_1900_TO_1970);
    format!("{:04}-{:02}-{:02}", y as u32, m, d)
}

fn valid_instant(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() < 20 || b.len() > MAX_INSTANT_LEN {
        return false;
    }
    if b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' || b[16] != b':' {
        return false;
    }
    let (Some(y), Some(m), Some(d), Some(hh), Some(mm), Some(ss)) = (
        parse_digits(&b[0..4]),
        parse_digits(&b[5..7]),
        parse_digits(&b[8..10]),
        parse_digits(&b[11..13]),
        parse_digits(&b[14..16]),
        parse_digits(&b[17..19]),
    ) else {
        return false;
    };
    if !(1900..=2099).contains(&y)
        || !(1..=12).contains(&m)
        || d < 1
        || d > days_in_month(y, m)
        || hh >= 24
        || mm >= 60
        || ss >= 60
    {
        return false;
    }
    let mut pos = 19usize;
    if pos < b.len() && b[pos] == b'.' {
        pos += 1;
        let fstart = pos;
        while pos < b.len() && b[pos].is_ascii_digit() {
            pos += 1;
        }
        if pos == fstart || pos - fstart > 9 {
            return false;
        }
    }
    let tz = &b[pos..];
    tz == b"Z" || parse_utc_offset(tz).is_some()
}

fn parse_local_ts(s: &str) -> Option<(u32, i16)> {
    let b = s.as_bytes();
    let off = if b.len() == 22 {
        parse_utc_offset(&b[16..22])?
    } else if b.len() == 25 {
        if &b[16..19] != b":00" {
            return None;
        }
        parse_utc_offset(&b[19..25])?
    } else if b.len() == 20 {
        if &b[16..20] != b":00Z" {
            return None;
        }
        0i16
    } else {
        return None;
    };
    if b[4] != b'-' || b[7] != b'-' || b[10] != b'T' || b[13] != b':' {
        return None;
    }
    let y = parse_digits(&b[0..4])?;
    let m = parse_digits(&b[5..7])?;
    let d = parse_digits(&b[8..10])?;
    let hh = parse_digits(&b[11..13])?;
    let mm = parse_digits(&b[14..16])?;
    if !(1970..=2099).contains(&y)
        || !(1..=12).contains(&m)
        || d < 1
        || d > days_in_month(y, m)
        || hh >= 24
        || mm >= 60
    {
        return None;
    }
    let days = days_from_civil(y as i32, m, d);
    if days < 0 {
        return None;
    }
    let mins = (days as u64) * 1440 + (hh as u64) * 60 + (mm as u64);
    if mins > MAX_MINUTE_1970 as u64 {
        return None;
    }
    Some((mins as u32, off))
}

fn fmt_local_ts(time_min: u32, utc_offset_min: i16) -> String {
    let days = (time_min / 1440) as i64;
    let rem = time_min % 1440;
    let hh = rem / 60;
    let mm = rem % 60;
    let (y, m, d) = civil_from_days(days);
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:00{}",
        y as u32,
        m,
        d,
        hh,
        mm,
        fmt_utc_offset(utc_offset_min)
    )
}

fn check_no_dup_keys(v: &JsonValue, depth: usize) -> Result<()> {
    if depth > 64 {
        return Err(EngineError::Limit("JSON nesting depth exceeded"));
    }
    match v {
        JsonValue::Array(arr) => {
            for item in arr {
                check_no_dup_keys(item, depth + 1)?;
            }
        }
        JsonValue::Object(entries) => {
            for (i, (k, val)) in entries.iter().enumerate() {
                for (prev_k, _) in &entries[..i] {
                    if prev_k == k {
                        return Err(EngineError::Malformed("duplicate JSON object key"));
                    }
                }
                check_no_dup_keys(val, depth + 1)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn check_no_prim_exts(v: &JsonValue, depth: usize) -> Result<()> {
    if depth > 64 {
        return Err(EngineError::Limit("JSON nesting depth exceeded"));
    }
    match v {
        JsonValue::Array(arr) => {
            for item in arr {
                check_no_prim_exts(item, depth + 1)?;
            }
        }
        JsonValue::Object(entries) => {
            for (k, val) in entries {
                if k.starts_with('_') {
                    return Err(EngineError::Malformed(
                        "primitive extensions (_*) are forbidden in closed bp-smbp profile",
                    ));
                }
                check_no_prim_exts(val, depth + 1)?;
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

fn check_closed_resource(
    res: &JsonValue,
    extra_allowed: &[&str],
    allow_derived_tag: bool,
) -> Result<()> {
    let Some(entries) = res.as_object() else {
        return Err(EngineError::Malformed("resource must be a JSON object"));
    };
    for (k, val) in entries {
        let ks = k.as_str();
        if matches!(
            ks,
            "contained" | "text" | "implicitRules" | "language" | "modifierExtension"
        ) {
            return Err(EngineError::Malformed(
                "forbidden DomainResource field in closed bp-smbp profile",
            ));
        }
        if ks == "meta" {
            let allowed_meta: &[&str] = if allow_derived_tag {
                &["profile", "tag"]
            } else {
                &["profile"]
            };
            check_allowed_keys(val, allowed_meta, "unexpected field in resource.meta")?;
            if let Some(profs) = val.get("profile") {
                let arr = profs
                    .as_array()
                    .ok_or(EngineError::Malformed("meta.profile must be an array"))?;
                if arr.is_empty() || arr.iter().any(|p| p.as_str().is_none_or(|s| s.is_empty())) {
                    return Err(EngineError::Malformed(
                        "meta.profile entries must be non-empty strings",
                    ));
                }
            }
            if allow_derived_tag {
                if let Some(tags) = val.get("tag") {
                    let arr = tags
                        .as_array()
                        .ok_or(EngineError::Malformed("meta.tag must be an array"))?;
                    if arr.len() != 1 {
                        return Err(EngineError::Malformed(
                            "derived Observation meta.tag must have 1 entry",
                        ));
                    }
                    check_allowed_keys(
                        &arr[0],
                        &["system", "code", "display"],
                        "invalid meta.tag Coding",
                    )?;
                    if arr[0].get("system").and_then(|v| v.as_str()) != Some(PROVENANCE_CS)
                        || arr[0].get("code").and_then(|v| v.as_str()) != Some("codec-derived")
                    {
                        return Err(EngineError::Malformed(
                            "derived Observation meta.tag must be codec-derived",
                        ));
                    }
                }
            }
            continue;
        }
        if ks == "resourceType" || ks == "id" {
            continue;
        }
        if !extra_allowed.contains(&ks) {
            return Err(EngineError::Malformed(
                "unexpected field in closed bp-smbp resource",
            ));
        }
    }
    Ok(())
}

fn is_closed_bp_bundle(bundle: &JsonValue) -> bool {
    bundle
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
        .is_some_and(|arr| arr.iter().any(|u| u.as_str() == Some(PROF_BUNDLE)))
}

fn req_str<'a>(v: &'a JsonValue, key: &str, max_len: usize, msg: &'static str) -> Result<&'a str> {
    let s = v
        .get(key)
        .and_then(|x| x.as_str())
        .ok_or(EngineError::Malformed(msg))?;
    check_text_strict(s, max_len, msg)?;
    Ok(s)
}

fn opt_str<'a>(
    v: &'a JsonValue,
    key: &str,
    max_len: usize,
    msg: &'static str,
) -> Result<Option<&'a str>> {
    match v.get(key) {
        None => Ok(None),
        Some(x) => {
            let s = x.as_str().ok_or(EngineError::Malformed(msg))?;
            check_text_strict(s, max_len, msg)?;
            Ok(Some(s))
        }
    }
}

fn resolve_ref(v: &JsonValue, ref_map: &BTreeMap<String, usize>) -> Result<usize> {
    check_allowed_keys(v, &["reference"], "Reference only allows reference field")?;
    let r = req_str(v, "reference", 128, "invalid Reference.reference")?;
    ref_map
        .get(r)
        .copied()
        .ok_or(EngineError::Malformed("dangling internal Reference in Bundle"))
}

fn resolve_ref_exact(
    v: &JsonValue,
    ref_map: &BTreeMap<String, usize>,
    expected: usize,
    msg: &'static str,
) -> Result<()> {
    if resolve_ref(v, ref_map)? != expected {
        return Err(EngineError::Malformed(msg));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Domain Model & Pure-Integer Clinical Statistics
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
            let arr = self
                .codings
                .iter()
                .map(|c| {
                    let mut cp = Vec::new();
                    if let Some(ref s) = c.system {
                        cp.push(("system", js(s)));
                    }
                    if let Some(ref code) = c.code {
                        cp.push(("code", js(code)));
                    }
                    if let Some(ref d) = c.display {
                        cp.push(("display", js(d)));
                    }
                    jobj(cp)
                })
                .collect();
            pairs.push(("coding", JsonValue::Array(arr)));
        }
        if let Some(ref t) = self.text {
            pairs.push(("text", js(t)));
        }
        jobj(pairs)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum AttrVal {
    None,
    BuiltIn(u8),
    Custom(CustomCc),
}

impl AttrVal {
    fn code_num(&self) -> u8 {
        match self {
            AttrVal::None => 0,
            AttrVal::BuiltIn(c) => *c,
            AttrVal::Custom(_) => ATTR_CUSTOM,
        }
    }
}

#[derive(Clone, Debug)]
struct Identifier {
    system: Option<String>,
    value: String,
}

impl Identifier {
    fn to_json(&self) -> JsonValue {
        let mut p = Vec::new();
        if let Some(ref s) = self.system {
            p.push(("system", js(s)));
        }
        p.push(("value", js(&self.value)));
        jobj(p)
    }
}

#[derive(Clone, Debug)]
struct DeviceInfo {
    name: String,
    manufacturer: Option<String>,
    model: Option<String>,
    serial: Option<String>,
    udi: Option<String>,
}

#[derive(Clone, Debug)]
struct Reading {
    time_min: u32,
    systolic: u16,
    diastolic: u16,
    heart_rate: u16, // 0 = absent
    arm: AttrVal,
    posture: AttrVal,
    cuff: AttrVal,
    irregular_pulse: bool,
    note: Option<String>,
}

#[derive(Clone, Copy, Debug)]
struct ExplicitBpSummary {
    start_min: u32,
    end_min: u32,
    num_measurements: u16,
    avg_sys: u16,
    avg_dia: u16,
    avg_hr: u16, // 0 = absent
}

#[derive(Clone, Debug)]
struct BpRecord {
    identifier: Option<Identifier>,
    timestamp: Option<String>,
    pat_identifier: Option<Identifier>,
    pat_family: Option<String>,
    pat_given: Vec<String>,
    pat_gender: Option<String>,
    pat_birth_day: Option<u32>,
    device: Option<DeviceInfo>,
    target: Option<(u16, u16)>,
    utc_offset_min: i16,
    readings: Vec<Reading>,
    summary_only: Option<ExplicitBpSummary>,
}

#[derive(Clone, Copy, Default)]
struct WindowAvg {
    count: u32,
    first_min: u32,
    last_min: u32,
    avg_sys: u32,
    avg_dia: u32,
    hr_count: u32,
    avg_hr: u32,
    min_sys: u16,
    max_sys: u16,
    min_dia: u16,
    max_dia: u16,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum BpCategory {
    Normal,
    Elevated,
    Stage1,
    Stage2,
    Crisis,
}

impl BpCategory {
    fn code(self) -> &'static str {
        match self {
            BpCategory::Normal => "normal",
            BpCategory::Elevated => "elevated",
            BpCategory::Stage1 => "stage-1-hypertension",
            BpCategory::Stage2 => "stage-2-hypertension",
            BpCategory::Crisis => "hypertensive-crisis",
        }
    }

    fn display(self) -> &'static str {
        match self {
            BpCategory::Normal => "Normal",
            BpCategory::Elevated => "Elevated",
            BpCategory::Stage1 => "Stage 1 Hypertension",
            BpCategory::Stage2 => "Stage 2 Hypertension",
            BpCategory::Crisis => "Hypertensive Crisis",
        }
    }

    fn interp_code(self) -> &'static str {
        match self {
            BpCategory::Normal => "N",
            BpCategory::Elevated => "A",
            BpCategory::Stage1 => "H",
            BpCategory::Stage2 => "H",
            BpCategory::Crisis => "HH",
        }
    }

    fn interp_display(self) -> &'static str {
        match self {
            BpCategory::Normal => "Normal",
            BpCategory::Elevated => "Abnormal",
            BpCategory::Stage1 => "High",
            BpCategory::Stage2 => "High",
            BpCategory::Crisis => "Critical high",
        }
    }
}

struct BpSummary {
    overall: WindowAvg,
    distinct_days: u32,
    has_7d: bool,
    recent_7d: WindowAvg,
    has_am: bool,
    am: WindowAvg,
    has_pm: bool,
    pm: WindowAvg,
    category: BpCategory,
}

#[inline]
fn div_round(num: u64, den: u64) -> u32 {
    if den == 0 {
        0
    } else {
        ((num + den / 2) / den) as u32
    }
}

fn classify_acc_aha_2017(avg_sys: u32, avg_dia: u32) -> BpCategory {
    if avg_sys >= 180 || avg_dia >= 120 {
        BpCategory::Crisis
    } else if avg_sys >= 140 || avg_dia >= 90 {
        BpCategory::Stage2
    } else if avg_sys >= 130 || avg_dia >= 80 {
        BpCategory::Stage1
    } else if avg_sys >= 120 {
        BpCategory::Elevated
    } else {
        BpCategory::Normal
    }
}

struct Accum {
    count: u32,
    first_min: u32,
    last_min: u32,
    sum_sys: u64,
    sum_dia: u64,
    hr_count: u32,
    sum_hr: u64,
    min_sys: u16,
    max_sys: u16,
    min_dia: u16,
    max_dia: u16,
}

impl Accum {
    fn new() -> Self {
        Self {
            count: 0,
            first_min: 0,
            last_min: 0,
            sum_sys: 0,
            sum_dia: 0,
            hr_count: 0,
            sum_hr: 0,
            min_sys: u16::MAX,
            max_sys: 0,
            min_dia: u16::MAX,
            max_dia: 0,
        }
    }

    fn push(&mut self, rd: &Reading) {
        if self.count == 0 {
            self.first_min = rd.time_min;
        }
        self.last_min = rd.time_min;
        self.count += 1;
        self.sum_sys += rd.systolic as u64;
        self.sum_dia += rd.diastolic as u64;
        if rd.systolic < self.min_sys {
            self.min_sys = rd.systolic;
        }
        if rd.systolic > self.max_sys {
            self.max_sys = rd.systolic;
        }
        if rd.diastolic < self.min_dia {
            self.min_dia = rd.diastolic;
        }
        if rd.diastolic > self.max_dia {
            self.max_dia = rd.diastolic;
        }
        if rd.heart_rate != 0 {
            self.hr_count += 1;
            self.sum_hr += rd.heart_rate as u64;
        }
    }

    fn finish(&self) -> WindowAvg {
        if self.count == 0 {
            return WindowAvg::default();
        }
        WindowAvg {
            count: self.count,
            first_min: self.first_min,
            last_min: self.last_min,
            avg_sys: div_round(self.sum_sys, self.count as u64),
            avg_dia: div_round(self.sum_dia, self.count as u64),
            hr_count: self.hr_count,
            avg_hr: div_round(self.sum_hr, self.hr_count as u64),
            min_sys: self.min_sys,
            max_sys: self.max_sys,
            min_dia: self.min_dia,
            max_dia: self.max_dia,
        }
    }
}

fn compute_summary(readings: &[Reading]) -> BpSummary {
    let n = readings.len();
    let mut overall_acc = Accum::new();
    let mut recent_acc = Accum::new();
    let mut am_acc = Accum::new();
    let mut pm_acc = Accum::new();

    let first_day = if n > 0 { readings[0].time_min / 1440 } else { 0 };
    let last_day = if n > 0 {
        readings[n - 1].time_min / 1440
    } else {
        0
    };
    let span_days = if n > 0 {
        last_day.saturating_sub(first_day) + 1
    } else {
        0
    };
    let cutoff_7d_day = last_day.saturating_sub(6);

    let mut distinct_days = 0u32;
    let mut prev_day = u32::MAX;

    for rd in readings {
        let day = rd.time_min / 1440;
        let tod = rd.time_min % 1440;
        if day != prev_day {
            distinct_days += 1;
            prev_day = day;
        }
        overall_acc.push(rd);
        if span_days >= 2 && day >= cutoff_7d_day {
            recent_acc.push(rd);
        }
        if (240..720).contains(&tod) {
            am_acc.push(rd);
        } else if tod >= 720 {
            pm_acc.push(rd);
        }
    }

    let overall = overall_acc.finish();
    let recent_7d = recent_acc.finish();
    let am = am_acc.finish();
    let pm = pm_acc.finish();
    let category = classify_acc_aha_2017(overall.avg_sys, overall.avg_dia);

    BpSummary {
        overall,
        distinct_days,
        has_7d: span_days >= 2 && recent_7d.count > 0,
        recent_7d,
        has_am: am.count > 0,
        am,
        has_pm: pm.count > 0,
        pm,
        category,
    }
}

// ---------------------------------------------------------------------------
// Strict Closed-Profile Parsing & Validation
// ---------------------------------------------------------------------------

fn parse_cc(v: &JsonValue) -> Result<CustomCc> {
    check_allowed_keys(v, &["coding", "text"], "unexpected field in CodeableConcept")?;
    let mut codings: Vec<CustomCoding> = Vec::new();
    if let Some(cn) = v.get("coding") {
        let arr = cn
            .as_array()
            .ok_or(EngineError::Malformed("CodeableConcept.coding must be array"))?;
        if arr.is_empty() {
            return Err(EngineError::Malformed(
                "CodeableConcept.coding must not be empty",
            ));
        }
        if arr.len() > MAX_CC_CODINGS {
            return Err(EngineError::Limit(
                "CodeableConcept.coding exceeds maximum of 4",
            ));
        }
        for c in arr {
            check_allowed_keys(
                c,
                &["system", "code", "display"],
                "unexpected field in Coding",
            )?;
            let system = opt_str(c, "system", MAX_CC_SYSTEM_LEN, "invalid Coding.system")?
                .map(String::from);
            let code =
                opt_str(c, "code", MAX_CC_CODE_LEN, "invalid Coding.code")?.map(String::from);
            let display = opt_str(c, "display", MAX_CC_DISPLAY_LEN, "invalid Coding.display")?
                .map(String::from);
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
    let text = opt_str(v, "text", MAX_CC_TEXT_LEN, "invalid CodeableConcept.text")?
        .map(String::from);
    if codings.is_empty() && text.is_none() {
        return Err(EngineError::Malformed(
            "CodeableConcept requires coding or text",
        ));
    }
    Ok(CustomCc { codings, text })
}

fn cc_has(cc: &CustomCc, sys: &str, code: &str) -> bool {
    cc.codings
        .iter()
        .any(|c| c.system.as_deref() == Some(sys) && c.code.as_deref() == Some(code))
}

fn cc_is_single(cc: &CustomCc, sys: &str, code: &str) -> bool {
    cc.codings.len() == 1
        && cc.codings[0].system.as_deref() == Some(sys)
        && cc.codings[0].code.as_deref() == Some(code)
}

fn parse_arm_attr(v: &JsonValue) -> Result<AttrVal> {
    let cc = parse_cc(v)?;
    if cc.text.is_none() && cc.codings.len() == 1 {
        let c = &cc.codings[0];
        if c.system.as_deref() == Some(SNOMED) {
            if c.code.as_deref() == Some("368208006")
                && (c.display.is_none() || c.display.as_deref() == Some("Left upper arm structure"))
            {
                return Ok(AttrVal::BuiltIn(ARM_LEFT));
            }
            if c.code.as_deref() == Some("368209003")
                && (c.display.is_none()
                    || c.display.as_deref() == Some("Right upper arm structure"))
            {
                return Ok(AttrVal::BuiltIn(ARM_RIGHT));
            }
        }
    }
    Ok(AttrVal::Custom(cc))
}

fn parse_posture_attr(v: &JsonValue) -> Result<AttrVal> {
    let cc = parse_cc(v)?;
    if cc.text.is_none() && cc.codings.len() == 1 {
        let c = &cc.codings[0];
        if c.system.as_deref() == Some(SNOMED) {
            if c.code.as_deref() == Some("33586001")
                && (c.display.is_none() || c.display.as_deref() == Some("Sitting position"))
            {
                return Ok(AttrVal::BuiltIn(POSTURE_SITTING));
            }
            if c.code.as_deref() == Some("10904000")
                && (c.display.is_none()
                    || c.display.as_deref() == Some("Orthostatic body position")
                    || c.display.as_deref() == Some("Standing position"))
            {
                return Ok(AttrVal::BuiltIn(POSTURE_STANDING));
            }
            if c.code.as_deref() == Some("40199007")
                && (c.display.is_none() || c.display.as_deref() == Some("Supine body position"))
            {
                return Ok(AttrVal::BuiltIn(POSTURE_SUPINE));
            }
        }
    }
    Ok(AttrVal::Custom(cc))
}

fn parse_cuff_attr(v: &JsonValue) -> Result<AttrVal> {
    let cc = parse_cc(v)?;
    if cc.text.is_none() && cc.codings.len() == 1 {
        let c = &cc.codings[0];
        if c.system.as_deref() == Some(BP_SMBP_CS) {
            let m = match c.code.as_deref() {
                Some("cuff-pediatric")
                    if c.display.is_none() || c.display.as_deref() == Some("Pediatric") =>
                {
                    Some(CUFF_PEDIATRIC)
                }
                Some("cuff-small")
                    if c.display.is_none() || c.display.as_deref() == Some("Small adult") =>
                {
                    Some(CUFF_SMALL)
                }
                Some("cuff-standard")
                    if c.display.is_none() || c.display.as_deref() == Some("Standard adult") =>
                {
                    Some(CUFF_STANDARD)
                }
                Some("cuff-large")
                    if c.display.is_none() || c.display.as_deref() == Some("Large adult") =>
                {
                    Some(CUFF_LARGE)
                }
                Some("cuff-xl")
                    if c.display.is_none()
                        || c.display.as_deref() == Some("Extra-large adult") =>
                {
                    Some(CUFF_XL)
                }
                _ => None,
            };
            if let Some(code) = m {
                return Ok(AttrVal::BuiltIn(code));
            }
        }
    }
    Ok(AttrVal::Custom(cc))
}

fn parse_identifier(v: &JsonValue) -> Result<Identifier> {
    check_allowed_keys(v, &["system", "value"], "invalid Identifier")?;
    let system = opt_str(v, "system", MAX_IDENT_LEN, "invalid Identifier.system")?.map(String::from);
    let value = String::from(req_str(
        v,
        "value",
        MAX_IDENT_LEN,
        "invalid Identifier.value",
    )?);
    Ok(Identifier { system, value })
}

fn parse_ucum_int_qty(
    vq: &JsonValue,
    expected_code: &str,
    expected_comp: Option<&str>,
    min_v: u64,
    max_v: u64,
    msg: &'static str,
) -> Result<u64> {
    let allowed: &[&str] = if expected_comp.is_some() {
        &["value", "comparator", "unit", "system", "code"]
    } else {
        &["value", "unit", "system", "code"]
    };
    check_allowed_keys(vq, allowed, msg)?;
    if vq.get("comparator").and_then(|v| v.as_str()) != expected_comp {
        return Err(EngineError::Malformed(msg));
    }
    if vq.get("system").and_then(|v| v.as_str()) != Some(UCUM)
        || vq.get("code").and_then(|v| v.as_str()) != Some(expected_code)
    {
        return Err(EngineError::Malformed(msg));
    }
    let _ = req_str(vq, "unit", 32, msg)?;
    let n = vq
        .get("value")
        .and_then(|v| v.as_exact_i64())
        .ok_or(EngineError::Malformed(msg))?;
    if n < 0 {
        return Err(EngineError::Malformed(msg));
    }
    let u = n as u64;
    if u < min_v || u > max_v {
        return Err(EngineError::Malformed(msg));
    }
    Ok(u)
}

fn check_vital_signs_cat(obs: &JsonValue) -> Result<()> {
    let cats = obs
        .get("category")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Observation.category is required"))?;
    if cats.len() != 1 {
        return Err(EngineError::Malformed(
            "Observation.category must have 1 entry",
        ));
    }
    let cc = parse_cc(&cats[0])?;
    if !cc_has(&cc, OBS_CAT, "vital-signs") {
        return Err(EngineError::Malformed(
            "Observation.category must be vital-signs",
        ));
    }
    Ok(())
}

fn parse_period(ep: &JsonValue) -> Result<(u32, i16, u32, i16)> {
    check_allowed_keys(ep, &["start", "end"], "invalid effectivePeriod")?;
    let s = req_str(ep, "start", 32, "invalid effectivePeriod.start")?;
    let e = req_str(ep, "end", 32, "invalid effectivePeriod.end")?;
    let (sm, so) =
        parse_local_ts(s).ok_or(EngineError::Malformed("invalid effectivePeriod.start"))?;
    let (em, eo) =
        parse_local_ts(e).ok_or(EngineError::Malformed("invalid effectivePeriod.end"))?;
    Ok((sm, so, em, eo))
}

fn window_matches(
    win: &WindowAvg,
    count: u32,
    start_min: u32,
    end_min: u32,
    avg_sys: u32,
    avg_dia: u32,
    avg_hr: Option<u32>,
) -> bool {
    if win.count != count
        || win.first_min != start_min
        || win.last_min != end_min
        || win.avg_sys != avg_sys
        || win.avg_dia != avg_dia
    {
        return false;
    }
    if win.hr_count > 0 {
        avg_hr == Some(win.avg_hr)
    } else {
        avg_hr.is_none()
    }
}

fn parse_closed_bp_bundle(bundle: &JsonValue) -> Result<BpRecord> {
    check_no_prim_exts(bundle, 0)?;
    check_allowed_keys(
        bundle,
        &[
            "resourceType",
            "meta",
            "identifier",
            "type",
            "timestamp",
            "entry",
        ],
        "unexpected top-level key in closed bp-smbp Bundle",
    )?;
    if bundle.get("type").and_then(|v| v.as_str()) != Some("collection") {
        return Err(EngineError::Malformed(
            "closed bp-smbp Bundle.type must be \"collection\"",
        ));
    }
    if let Some(meta) = bundle.get("meta") {
        check_allowed_keys(meta, &["profile"], "Bundle.meta only allows profile")?;
        let profs = meta
            .get("profile")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("Bundle.meta.profile missing"))?;
        if profs.len() != 1 || profs[0].as_str() != Some(PROF_BUNDLE) {
            return Err(EngineError::Malformed(
                "Bundle.meta.profile must declare only shc2-bp-smbp-bundle",
            ));
        }
    }

    let identifier = match bundle.get("identifier") {
        Some(v) => Some(parse_identifier(v)?),
        None => None,
    };
    let timestamp = match opt_str(bundle, "timestamp", MAX_INSTANT_LEN, "invalid Bundle.timestamp")?
    {
        Some(ts) => {
            if !valid_instant(ts) {
                return Err(EngineError::Malformed("invalid Bundle.timestamp instant"));
            }
            Some(String::from(ts))
        }
        None => None,
    };

    let entries = bundle
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Bundle.entry must be an array"))?;
    if entries.len() < 2 {
        return Err(EngineError::Malformed(
            "Shc2BpSmbpBundle requires Patient and at least 1 BP Observation",
        ));
    }

    let mut ref_map: BTreeMap<String, usize> = BTreeMap::new();
    let mut full_urls: BTreeSet<String> = BTreeSet::new();

    let mut pat_idx: Option<usize> = None;
    let mut dev_idx: Option<usize> = None;
    let mut goal_idx: Option<usize> = None;
    let mut cat_idx: Option<usize> = None;
    let mut reading_idxs: Vec<usize> = Vec::new();
    let mut hr_idxs: Vec<usize> = Vec::new();
    let mut avg_idxs: Vec<usize> = Vec::new();

    for (ei, entry) in entries.iter().enumerate() {
        check_allowed_keys(
            entry,
            &["fullUrl", "resource"],
            "Bundle.entry only allows fullUrl and resource",
        )?;
        if let Some(fu) = opt_str(entry, "fullUrl", 128, "invalid entry.fullUrl")? {
            if !full_urls.insert(String::from(fu)) {
                return Err(EngineError::Malformed("duplicate Bundle.entry.fullUrl"));
            }
            ref_map.insert(String::from(fu), ei);
        }
        let res = entry
            .get("resource")
            .ok_or(EngineError::Malformed("Bundle.entry missing resource"))?;
        let rt = res
            .get("resourceType")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("resource missing resourceType"))?;
        if let Some(id) = res.get("id").and_then(|v| v.as_str()) {
            if !id.is_empty() {
                ref_map.insert(format!("{rt}/{id}"), ei);
            }
        }
        match rt {
            "Patient" => {
                if pat_idx.is_some() {
                    return Err(EngineError::Malformed("Bundle allows at most 1 Patient"));
                }
                pat_idx = Some(ei);
            }
            "Device" => {
                if dev_idx.is_some() {
                    return Err(EngineError::Malformed("Bundle allows at most 1 Device"));
                }
                dev_idx = Some(ei);
            }
            "Goal" => {
                if goal_idx.is_some() {
                    return Err(EngineError::Malformed("Bundle allows at most 1 Goal"));
                }
                goal_idx = Some(ei);
            }
            "Observation" => {
                let code_node = res
                    .get("code")
                    .ok_or(EngineError::Malformed("Observation.code is required"))?;
                let code_cc = parse_cc(code_node)?;
                if cc_has(&code_cc, LOINC, "85354-9") {
                    if reading_idxs.len() >= MAX_READINGS {
                        return Err(EngineError::Limit("BP reading count exceeds 512"));
                    }
                    reading_idxs.push(ei);
                } else if cc_has(&code_cc, LOINC, "8867-4") {
                    if hr_idxs.len() >= MAX_READINGS {
                        return Err(EngineError::Limit("standalone HR count exceeds 512"));
                    }
                    hr_idxs.push(ei);
                } else if cc_has(&code_cc, LOINC, "96607-7") {
                    if avg_idxs.len() >= 4 {
                        return Err(EngineError::Malformed(
                            "Bundle allows at most 4 average BP Observations",
                        ));
                    }
                    avg_idxs.push(ei);
                } else if cc_has(&code_cc, BP_SMBP_CS, "acc-aha-2017-bp-category") {
                    if cat_idx.is_some() {
                        return Err(EngineError::Malformed(
                            "Bundle allows at most 1 category BP Observation",
                        ));
                    }
                    cat_idx = Some(ei);
                } else {
                    return Err(EngineError::Malformed(
                        "unsupported Observation.code in Shc2BpSmbpBundle",
                    ));
                }
            }
            _ => {
                return Err(EngineError::Malformed(
                    "unsupported resourceType in Shc2BpSmbpBundle",
                ));
            }
        }
    }

    let pidx = pat_idx.ok_or(EngineError::Malformed("Bundle requires 1 Patient"))?;

    // Parse Patient
    let pat_res = entries[pidx].get("resource").unwrap();
    check_closed_resource(pat_res, &["identifier", "name", "gender", "birthDate"], false)?;
    let pat_identifier = if let Some(id_node) = pat_res.get("identifier") {
        let arr = id_node
            .as_array()
            .ok_or(EngineError::Malformed("Patient.identifier must be array"))?;
        if arr.is_empty() {
            return Err(EngineError::Malformed("Patient.identifier cannot be empty"));
        }
        if arr.len() > 1 {
            return Err(EngineError::Limit("Patient.identifier exceeds 1 entry"));
        }
        Some(parse_identifier(&arr[0])?)
    } else {
        None
    };

    let mut pat_family: Option<String> = None;
    let mut pat_given: Vec<String> = Vec::new();
    if let Some(name_node) = pat_res.get("name") {
        let arr = name_node
            .as_array()
            .ok_or(EngineError::Malformed("Patient.name must be array"))?;
        if arr.is_empty() {
            return Err(EngineError::Malformed("Patient.name cannot be empty"));
        }
        if arr.len() > 1 {
            return Err(EngineError::Limit("Patient.name exceeds 1 entry"));
        }
        check_allowed_keys(&arr[0], &["family", "given"], "invalid Patient.name")?;
        if let Some(f) = opt_str(&arr[0], "family", MAX_NAME_LEN, "invalid Patient.name.family")? {
            pat_family = Some(String::from(f));
        }
        if let Some(g_node) = arr[0].get("given") {
            let garr = g_node
                .as_array()
                .ok_or(EngineError::Malformed("Patient.name.given must be array"))?;
            if garr.is_empty() {
                return Err(EngineError::Malformed("Patient.name.given cannot be empty"));
            }
            if garr.len() > MAX_GIVEN {
                return Err(EngineError::Limit("Patient.name.given exceeds 4 items"));
            }
            for g in garr {
                let s = g
                    .as_str()
                    .ok_or(EngineError::Malformed("Patient.name.given must be string"))?;
                check_text_strict(s, MAX_NAME_LEN, "invalid Patient.name.given")?;
                pat_given.push(String::from(s));
            }
        }
        if pat_family.is_none() && pat_given.is_empty() {
            return Err(EngineError::Malformed(
                "Patient.name requires family or given",
            ));
        }
    }

    let pat_gender = if let Some(g) = opt_str(pat_res, "gender", 16, "invalid Patient.gender")? {
        if !matches!(g, "male" | "female" | "other" | "unknown") {
            return Err(EngineError::Malformed("invalid Patient.gender"));
        }
        Some(String::from(g))
    } else {
        None
    };

    let pat_birth_day =
        if let Some(bd) = opt_str(pat_res, "birthDate", 16, "invalid Patient.birthDate")? {
            Some(parse_birth_date(bd).ok_or(EngineError::Malformed("invalid Patient.birthDate"))?)
        } else {
            None
        };

    // Parse optional Device
    let device = if let Some(didx) = dev_idx {
        let dres = entries[didx].get("resource").unwrap();
        check_closed_resource(
            dres,
            &[
                "udiCarrier",
                "manufacturer",
                "serialNumber",
                "deviceName",
                "modelNumber",
                "type",
            ],
            false,
        )?;
        let dn_arr = dres
            .get("deviceName")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("Device.deviceName is required"))?;
        if dn_arr.len() != 1 {
            return Err(EngineError::Malformed(
                "Device.deviceName must have 1 entry",
            ));
        }
        check_allowed_keys(&dn_arr[0], &["name", "type"], "invalid Device.deviceName")?;
        let name = String::from(req_str(
            &dn_arr[0],
            "name",
            MAX_DEVICE_NAME_LEN,
            "invalid Device.deviceName.name",
        )?);
        if req_str(&dn_arr[0], "type", 32, "invalid Device.deviceName.type")?
            != "user-friendly-name"
        {
            return Err(EngineError::Malformed(
                "Device.deviceName.type must be user-friendly-name",
            ));
        }
        let manufacturer = opt_str(
            dres,
            "manufacturer",
            MAX_DEVICE_FIELD_LEN,
            "invalid Device.manufacturer",
        )?
        .map(String::from);
        let model = opt_str(
            dres,
            "modelNumber",
            MAX_DEVICE_FIELD_LEN,
            "invalid Device.modelNumber",
        )?
        .map(String::from);
        let serial = opt_str(
            dres,
            "serialNumber",
            MAX_DEVICE_FIELD_LEN,
            "invalid Device.serialNumber",
        )?
        .map(String::from);
        let udi = if let Some(u_node) = dres.get("udiCarrier") {
            let uarr = u_node
                .as_array()
                .ok_or(EngineError::Malformed("Device.udiCarrier must be array"))?;
            if uarr.len() != 1 {
                return Err(EngineError::Malformed(
                    "Device.udiCarrier must have 1 entry",
                ));
            }
            check_allowed_keys(&uarr[0], &["carrierHRF"], "invalid Device.udiCarrier")?;
            Some(String::from(req_str(
                &uarr[0],
                "carrierHRF",
                MAX_UDI_LEN,
                "invalid carrierHRF",
            )?))
        } else {
            None
        };
        if let Some(ty) = dres.get("type") {
            let _ = parse_cc(ty)?;
        }
        Some(DeviceInfo {
            name,
            manufacturer,
            model,
            serial,
            udi,
        })
    } else {
        None
    };

    // Parse optional Goal
    let target = if let Some(gidx) = goal_idx {
        let gres = entries[gidx].get("resource").unwrap();
        check_closed_resource(
            gres,
            &["lifecycleStatus", "description", "subject", "target"],
            false,
        )?;
        if gres.get("lifecycleStatus").and_then(|v| v.as_str()) != Some("active") {
            return Err(EngineError::Malformed("Goal.lifecycleStatus must be active"));
        }
        let desc = gres
            .get("description")
            .ok_or(EngineError::Malformed("Goal.description is required"))?;
        let _ = parse_cc(desc)?;
        let subj = gres
            .get("subject")
            .ok_or(EngineError::Malformed("Goal.subject is required"))?;
        resolve_ref_exact(subj, &ref_map, pidx, "Goal.subject must resolve to Patient")?;
        let tarr = gres
            .get("target")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("Goal.target is required"))?;
        if tarr.len() != 2 {
            return Err(EngineError::Malformed("Goal.target must have 2 entries"));
        }
        let mut tsys: Option<u16> = None;
        let mut tdia: Option<u16> = None;
        for tn in tarr {
            check_allowed_keys(tn, &["measure", "detailQuantity"], "invalid Goal.target")?;
            let mcc = parse_cc(
                tn.get("measure")
                    .ok_or(EngineError::Malformed("Goal.target.measure required"))?,
            )?;
            let dq = tn
                .get("detailQuantity")
                .ok_or(EngineError::Malformed("Goal.target.detailQuantity required"))?;
            if cc_has(&mcc, LOINC, "8480-6") {
                if tsys.is_some() {
                    return Err(EngineError::Malformed("duplicate Goal systolic target"));
                }
                tsys = Some(parse_ucum_int_qty(
                    dq,
                    "mm[Hg]",
                    Some("<"),
                    MIN_TARGET_SYS as u64,
                    MAX_TARGET_SYS as u64,
                    "invalid Goal systolic target",
                )? as u16);
            } else if cc_has(&mcc, LOINC, "8462-4") {
                if tdia.is_some() {
                    return Err(EngineError::Malformed("duplicate Goal diastolic target"));
                }
                tdia = Some(parse_ucum_int_qty(
                    dq,
                    "mm[Hg]",
                    Some("<"),
                    MIN_TARGET_DIA as u64,
                    MAX_TARGET_DIA as u64,
                    "invalid Goal diastolic target",
                )? as u16);
            } else {
                return Err(EngineError::Malformed(
                    "Goal.target.measure must be LOINC 8480-6 or 8462-4",
                ));
            }
        }
        let (Some(s), Some(d)) = (tsys, tdia) else {
            return Err(EngineError::Malformed(
                "Goal requires both systolic and diastolic targets",
            ));
        };
        if d >= s {
            return Err(EngineError::Malformed("Goal target diastolic >= systolic"));
        }
        Some((s, d))
    } else {
        None
    };

    let validate_cat_obs = |cres: &JsonValue,
                            utc_off: i16,
                            first_min: u32,
                            last_min: u32,
                            cat: BpCategory|
     -> Result<()> {
        check_closed_resource(
            cres,
            &[
                "status",
                "category",
                "code",
                "subject",
                "effectivePeriod",
                "performer",
                "valueCodeableConcept",
                "interpretation",
                "derivedFrom",
            ],
            true,
        )?;
        if cres.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("bp-category status must be final"));
        }
        check_vital_signs_cat(cres)?;
        let subj = cres
            .get("subject")
            .ok_or(EngineError::Malformed("bp-category missing subject"))?;
        resolve_ref_exact(subj, &ref_map, pidx, "bp-category subject mismatch")?;
        let ep = cres
            .get("effectivePeriod")
            .ok_or(EngineError::Malformed("bp-category missing effectivePeriod"))?;
        let (sm, so, em, eo) = parse_period(ep)?;
        if so != utc_off || eo != utc_off || sm != first_min || em != last_min {
            return Err(EngineError::Malformed(
                "derived bp-category effectivePeriod mismatch",
            ));
        }
        let perf = cres
            .get("performer")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("bp-category missing performer"))?;
        if perf.len() != 1 {
            return Err(EngineError::Malformed("bp-category performer len != 1"));
        }
        resolve_ref_exact(&perf[0], &ref_map, pidx, "bp-category performer mismatch")?;
        let vcc = parse_cc(
            cres.get("valueCodeableConcept")
                .ok_or(EngineError::Malformed("bp-category missing valueCodeableConcept"))?,
        )?;
        if !cc_has(&vcc, BP_SMBP_CS, cat.code()) {
            return Err(EngineError::Malformed(
                "derived bp-category disagrees with computed ACC/AHA 2017 category",
            ));
        }
        let iarr = cres
            .get("interpretation")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("bp-category missing interpretation"))?;
        if iarr.len() != 1 {
            return Err(EngineError::Malformed("bp-category interpretation len != 1"));
        }
        let icc = parse_cc(&iarr[0])?;
        if !cc_has(&icc, OBS_INTERP, cat.interp_code()) {
            return Err(EngineError::Malformed(
                "derived bp-category interpretation mismatch",
            ));
        }
        let df = cres
            .get("derivedFrom")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("bp-category missing derivedFrom"))?;
        if df.len() != 1 {
            return Err(EngineError::Malformed("bp-category derivedFrom len != 1"));
        }
        let tidx = resolve_ref(&df[0], &ref_map)?;
        if !avg_idxs.contains(&tidx) {
            return Err(EngineError::Malformed(
                "bp-category derivedFrom must reference average BP Observation",
            ));
        }
        Ok(())
    };

    // Summary-only mode
    if reading_idxs.is_empty() {
        if !hr_idxs.is_empty() {
            return Err(EngineError::Malformed(
                "summary-only bundle cannot include standalone HR Observations",
            ));
        }
        if avg_idxs.len() != 1 {
            return Err(EngineError::Malformed(
                "bundle requires 1..=512 BP readings or 1 primary average BP Observation",
            ));
        }
        let ares = entries[avg_idxs[0]].get("resource").unwrap();
        check_closed_resource(
            ares,
            &[
                "extension",
                "status",
                "category",
                "code",
                "subject",
                "effectivePeriod",
                "issued",
                "performer",
                "interpretation",
                "device",
                "component",
            ],
            false,
        )?;
        let ext_arr = ares
            .get("extension")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed(
                "summary-only average BP requires NumberOfMeasurementsExt",
            ))?;
        if ext_arr.len() != 1 {
            return Err(EngineError::Malformed("expected 1 extension on average BP"));
        }
        check_allowed_keys(&ext_arr[0], &["url", "valueInteger"], "invalid extension")?;
        if ext_arr[0].get("url").and_then(|v| v.as_str()) != Some(CARDX_NUM_MEAS_EXT) {
            return Err(EngineError::Malformed("unexpected extension URL"));
        }
        let num_meas = ext_arr[0]
            .get("valueInteger")
            .and_then(|v| v.as_exact_i64())
            .ok_or(EngineError::Malformed("invalid NumberOfMeasurementsExt"))?;
        if !(1..=MAX_SUMMARY_MEASUREMENTS as i64).contains(&num_meas) {
            return Err(EngineError::Malformed("NumberOfMeasurementsExt out of range"));
        }
        if ares.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("average BP status must be final"));
        }
        check_vital_signs_cat(ares)?;
        resolve_ref_exact(
            ares.get("subject")
                .ok_or(EngineError::Malformed("missing subject"))?,
            &ref_map,
            pidx,
            "average BP subject mismatch",
        )?;
        let (sm, so, em, eo) = parse_period(
            ares.get("effectivePeriod")
                .ok_or(EngineError::Malformed("missing effectivePeriod"))?,
        )?;
        if so != eo || sm > em {
            return Err(EngineError::Malformed("invalid summary-only effectivePeriod"));
        }
        let issued = req_str(ares, "issued", MAX_INSTANT_LEN, "invalid issued")?;
        if !valid_instant(issued) {
            return Err(EngineError::Malformed("invalid issued instant"));
        }
        let perf = ares
            .get("performer")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("missing performer"))?;
        if perf.len() != 1 {
            return Err(EngineError::Malformed("performer len != 1"));
        }
        resolve_ref_exact(&perf[0], &ref_map, pidx, "performer mismatch")?;
        if let Some(dref) = ares.get("device") {
            let didx = dev_idx.ok_or(EngineError::Malformed("dangling device ref"))?;
            resolve_ref_exact(dref, &ref_map, didx, "device ref mismatch")?;
        }
        let mut interp_code: Option<String> = None;
        if let Some(inod) = ares.get("interpretation") {
            let iarr = inod
                .as_array()
                .ok_or(EngineError::Malformed("interpretation must be array"))?;
            if iarr.len() != 1 {
                return Err(EngineError::Malformed("interpretation len != 1"));
            }
            let icc = parse_cc(&iarr[0])?;
            let found = icc.codings.iter().find_map(|c| {
                if c.system.as_deref() == Some(OBS_INTERP) {
                    c.code.as_deref().filter(|k| matches!(*k, "N" | "A" | "H" | "HH"))
                } else {
                    None
                }
            });
            interp_code = Some(String::from(
                found.ok_or(EngineError::Malformed("invalid interpretation code"))?,
            ));
        }
        let comps = ares
            .get("component")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("missing component"))?;
        if !(2..=3).contains(&comps.len()) {
            return Err(EngineError::Malformed("component count out of range"));
        }
        let mut avg_sys: Option<u16> = None;
        let mut avg_dia: Option<u16> = None;
        let mut avg_hr: Option<u16> = None;
        for comp in comps {
            check_allowed_keys(comp, &["code", "valueQuantity"], "invalid component")?;
            let ccc = parse_cc(
                comp.get("code")
                    .ok_or(EngineError::Malformed("missing component.code"))?,
            )?;
            let vq = comp
                .get("valueQuantity")
                .ok_or(EngineError::Malformed("missing component.valueQuantity"))?;
            if cc_has(&ccc, LOINC, "8480-6") || cc_has(&ccc, LOINC, "96608-5") {
                if avg_sys.is_some() {
                    return Err(EngineError::Malformed("duplicate systolic component"));
                }
                avg_sys = Some(parse_ucum_int_qty(
                    vq,
                    "mm[Hg]",
                    None,
                    MIN_SYS as u64,
                    MAX_SYS as u64,
                    "invalid systolic",
                )? as u16);
            } else if cc_has(&ccc, LOINC, "8462-4") || cc_has(&ccc, LOINC, "96609-3") {
                if avg_dia.is_some() {
                    return Err(EngineError::Malformed("duplicate diastolic component"));
                }
                avg_dia = Some(parse_ucum_int_qty(
                    vq,
                    "mm[Hg]",
                    None,
                    MIN_DIA as u64,
                    MAX_DIA as u64,
                    "invalid diastolic",
                )? as u16);
            } else if cc_has(&ccc, LOINC, "8867-4") {
                if avg_hr.is_some() {
                    return Err(EngineError::Malformed("duplicate HR component"));
                }
                avg_hr = Some(parse_ucum_int_qty(
                    vq,
                    "/min",
                    None,
                    MIN_HR as u64,
                    MAX_HR as u64,
                    "invalid HR",
                )? as u16);
            } else {
                return Err(EngineError::Malformed("unsupported average BP component"));
            }
        }
        let (Some(s), Some(d)) = (avg_sys, avg_dia) else {
            return Err(EngineError::Malformed("missing systolic or diastolic"));
        };
        if d >= s {
            return Err(EngineError::Malformed("diastolic >= systolic"));
        }
        let cat = classify_acc_aha_2017(s as u32, d as u32);
        if let Some(ref ic) = interp_code {
            if ic.as_str() != cat.interp_code() {
                return Err(EngineError::Malformed("interpretation mismatch"));
            }
        }
        if let Some(cidx) = cat_idx {
            validate_cat_obs(entries[cidx].get("resource").unwrap(), so, sm, em, cat)?;
        }
        return Ok(BpRecord {
            identifier,
            timestamp,
            pat_identifier,
            pat_family,
            pat_given,
            pat_gender,
            pat_birth_day,
            device,
            target,
            utc_offset_min: so,
            readings: Vec::new(),
            summary_only: Some(ExplicitBpSummary {
                start_min: sm,
                end_min: em,
                num_measurements: num_meas as u16,
                avg_sys: s,
                avg_dia: d,
                avg_hr: avg_hr.unwrap_or(0),
            }),
        });
    }

    // Readings mode: parse all BP readings
    let mut readings: Vec<Reading> = Vec::with_capacity(reading_idxs.len());
    let mut utc_offset: Option<i16> = None;

    for &ridx in &reading_idxs {
        let res = entries[ridx].get("resource").unwrap();
        check_closed_resource(
            res,
            &[
                "status",
                "category",
                "code",
                "subject",
                "effectiveDateTime",
                "issued",
                "performer",
                "note",
                "bodySite",
                "device",
                "component",
            ],
            false,
        )?;
        if res.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("BP reading status must be final"));
        }
        check_vital_signs_cat(res)?;
        resolve_ref_exact(
            res.get("subject")
                .ok_or(EngineError::Malformed("missing subject"))?,
            &ref_map,
            pidx,
            "BP reading subject mismatch",
        )?;
        let eff_s = req_str(res, "effectiveDateTime", 32, "invalid effectiveDateTime")?;
        let (time_min, off) =
            parse_local_ts(eff_s).ok_or(EngineError::Malformed("invalid effectiveDateTime"))?;
        if let Some(exp_off) = utc_offset {
            if off != exp_off {
                return Err(EngineError::Malformed(
                    "all BP readings must share the same UTC offset",
                ));
            }
        } else {
            utc_offset = Some(off);
        }
        let iss_s = req_str(res, "issued", MAX_INSTANT_LEN, "invalid issued")?;
        if !valid_instant(iss_s) {
            return Err(EngineError::Malformed("invalid issued instant"));
        }
        let perf = res
            .get("performer")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("missing performer"))?;
        if perf.len() != 1 {
            return Err(EngineError::Malformed("performer len != 1"));
        }
        resolve_ref_exact(&perf[0], &ref_map, pidx, "performer mismatch")?;

        let note = if let Some(nn) = res.get("note") {
            let narr = nn
                .as_array()
                .ok_or(EngineError::Malformed("note must be array"))?;
            if narr.len() != 1 {
                return Err(EngineError::Malformed("note len != 1"));
            }
            check_allowed_keys(&narr[0], &["text"], "Annotation only allows text")?;
            Some(String::from(req_str(
                &narr[0],
                "text",
                MAX_NOTE_LEN,
                "invalid Observation.note",
            )?))
        } else {
            None
        };

        let arm = if let Some(bs) = res.get("bodySite") {
            parse_arm_attr(bs)?
        } else {
            AttrVal::None
        };

        if let Some(dref) = res.get("device") {
            let didx = dev_idx.ok_or(EngineError::Malformed("dangling device ref"))?;
            resolve_ref_exact(dref, &ref_map, didx, "device ref mismatch")?;
        }

        let comps = res
            .get("component")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("missing BP reading component"))?;
        if !(2..=6).contains(&comps.len()) {
            return Err(EngineError::Malformed("BP reading component count invalid"));
        }

        let mut seen: u8 = 0;
        let mut systolic = 0u16;
        let mut diastolic = 0u16;
        let mut heart_rate = 0u16;
        let mut posture = AttrVal::None;
        let mut cuff = AttrVal::None;
        let mut irregular_pulse = false;

        for comp in comps {
            let ccc = parse_cc(
                comp.get("code")
                    .ok_or(EngineError::Malformed("missing component.code"))?,
            )?;
            if cc_has(&ccc, LOINC, "8480-6") {
                if (seen & 1) != 0 {
                    return Err(EngineError::Malformed("duplicate systolic component"));
                }
                seen |= 1;
                check_allowed_keys(comp, &["code", "valueQuantity"], "invalid systolic comp")?;
                systolic = parse_ucum_int_qty(
                    comp.get("valueQuantity")
                        .ok_or(EngineError::Malformed("missing systolic valueQuantity"))?,
                    "mm[Hg]",
                    None,
                    MIN_SYS as u64,
                    MAX_SYS as u64,
                    "invalid systolic BP",
                )? as u16;
            } else if cc_has(&ccc, LOINC, "8462-4") {
                if (seen & 2) != 0 {
                    return Err(EngineError::Malformed("duplicate diastolic component"));
                }
                seen |= 2;
                check_allowed_keys(comp, &["code", "valueQuantity"], "invalid diastolic comp")?;
                diastolic = parse_ucum_int_qty(
                    comp.get("valueQuantity")
                        .ok_or(EngineError::Malformed("missing diastolic valueQuantity"))?,
                    "mm[Hg]",
                    None,
                    MIN_DIA as u64,
                    MAX_DIA as u64,
                    "invalid diastolic BP",
                )? as u16;
            } else if cc_is_single(&ccc, LOINC, "8867-4") {
                if (seen & 4) != 0 {
                    return Err(EngineError::Malformed("duplicate HR component"));
                }
                seen |= 4;
                check_allowed_keys(comp, &["code", "valueQuantity"], "invalid HR comp")?;
                heart_rate = parse_ucum_int_qty(
                    comp.get("valueQuantity")
                        .ok_or(EngineError::Malformed("missing HR valueQuantity"))?,
                    "/min",
                    None,
                    MIN_HR as u64,
                    MAX_HR as u64,
                    "invalid HR",
                )? as u16;
            } else if cc_is_single(&ccc, LOINC, "8361-8") {
                if (seen & 8) != 0 {
                    return Err(EngineError::Malformed("duplicate posture component"));
                }
                seen |= 8;
                check_allowed_keys(
                    comp,
                    &["code", "valueCodeableConcept"],
                    "invalid posture comp",
                )?;
                posture = parse_posture_attr(
                    comp.get("valueCodeableConcept")
                        .ok_or(EngineError::Malformed("missing posture valueCodeableConcept"))?,
                )?;
            } else if cc_is_single(&ccc, LOINC, "8358-4") {
                if (seen & 16) != 0 {
                    return Err(EngineError::Malformed("duplicate cuff component"));
                }
                seen |= 16;
                check_allowed_keys(comp, &["code", "valueCodeableConcept"], "invalid cuff comp")?;
                cuff = parse_cuff_attr(
                    comp.get("valueCodeableConcept")
                        .ok_or(EngineError::Malformed("missing cuff valueCodeableConcept"))?,
                )?;
            } else if cc_is_single(&ccc, BP_SMBP_CS, "irregular-pulse") {
                if (seen & 32) != 0 {
                    return Err(EngineError::Malformed("duplicate irregular-pulse comp"));
                }
                seen |= 32;
                check_allowed_keys(comp, &["code", "valueBoolean"], "invalid irregular comp")?;
                if comp.get("valueBoolean").and_then(|v| v.as_bool()) != Some(true) {
                    return Err(EngineError::Malformed(
                        "irregular-pulse requires valueBoolean: true",
                    ));
                }
                irregular_pulse = true;
            } else {
                return Err(EngineError::Malformed(
                    "unsupported component in BP reading Observation",
                ));
            }
        }
        if (seen & 3) != 3 {
            return Err(EngineError::Malformed(
                "BP reading requires systolic and diastolic",
            ));
        }
        if diastolic >= systolic {
            return Err(EngineError::Malformed("diastolic >= systolic"));
        }
        readings.push(Reading {
            time_min,
            systolic,
            diastolic,
            heart_rate,
            arm,
            posture,
            cuff,
            irregular_pulse,
            note,
        });
    }

    let utc_offset_min = utc_offset.unwrap_or(0);
    readings.sort_by_key(|r| r.time_min);
    for i in 1..readings.len() {
        if readings[i].time_min <= readings[i - 1].time_min {
            return Err(EngineError::Malformed(
                "duplicate BP reading minute timestamp",
            ));
        }
    }

    // Pair standalone HR Observations
    let mut hr_paired = vec![false; readings.len()];
    for &hidx in &hr_idxs {
        let hres = entries[hidx].get("resource").unwrap();
        check_closed_resource(
            hres,
            &[
                "status",
                "category",
                "code",
                "subject",
                "effectiveDateTime",
                "issued",
                "performer",
                "valueQuantity",
                "device",
            ],
            false,
        )?;
        if hres.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("HR status must be final"));
        }
        check_vital_signs_cat(hres)?;
        resolve_ref_exact(
            hres.get("subject")
                .ok_or(EngineError::Malformed("HR missing subject"))?,
            &ref_map,
            pidx,
            "HR subject mismatch",
        )?;
        let eff_s = req_str(hres, "effectiveDateTime", 32, "invalid HR effectiveDateTime")?;
        let (hr_min, hr_off) =
            parse_local_ts(eff_s).ok_or(EngineError::Malformed("invalid HR effectiveDateTime"))?;
        if hr_off != utc_offset_min {
            return Err(EngineError::Malformed("HR UTC offset mismatch"));
        }
        if let Some(iss) = opt_str(hres, "issued", MAX_INSTANT_LEN, "invalid HR issued")? {
            if !valid_instant(iss) {
                return Err(EngineError::Malformed("invalid HR issued instant"));
            }
        }
        let perf = hres
            .get("performer")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("HR missing performer"))?;
        if perf.len() != 1 {
            return Err(EngineError::Malformed("HR performer len != 1"));
        }
        resolve_ref_exact(&perf[0], &ref_map, pidx, "HR performer mismatch")?;
        if let Some(dref) = hres.get("device") {
            let didx = dev_idx.ok_or(EngineError::Malformed("HR dangling device ref"))?;
            resolve_ref_exact(dref, &ref_map, didx, "HR device mismatch")?;
        }
        let hr_val = parse_ucum_int_qty(
            hres.get("valueQuantity")
                .ok_or(EngineError::Malformed("HR missing valueQuantity"))?,
            "/min",
            None,
            MIN_HR as u64,
            MAX_HR as u64,
            "invalid standalone HR",
        )? as u16;
        let Ok(ri) = readings.binary_search_by_key(&hr_min, |r| r.time_min) else {
            return Err(EngineError::Malformed(
                "standalone HR Observation does not match any BP reading timestamp",
            ));
        };
        if hr_paired[ri] {
            return Err(EngineError::Malformed(
                "duplicate standalone HR Observation for timestamp",
            ));
        }
        hr_paired[ri] = true;
        if readings[ri].heart_rate != 0 && readings[ri].heart_rate != hr_val {
            return Err(EngineError::Malformed(
                "standalone HR conflicts with BP reading HR component",
            ));
        }
        readings[ri].heart_rate = hr_val;
    }

    // Verify optional codec-derived summary Observations
    if !avg_idxs.is_empty() || cat_idx.is_some() {
        let summary = compute_summary(&readings);
        let mut seen_win: u8 = 0;

        for &aidx in &avg_idxs {
            let ares = entries[aidx].get("resource").unwrap();
            check_closed_resource(
                ares,
                &[
                    "extension",
                    "status",
                    "category",
                    "code",
                    "subject",
                    "effectivePeriod",
                    "issued",
                    "performer",
                    "interpretation",
                    "note",
                    "device",
                    "derivedFrom",
                    "component",
                ],
                true,
            )?;
            let ext_arr = ares
                .get("extension")
                .and_then(|v| v.as_array())
                .ok_or(EngineError::Malformed("average BP missing extension"))?;
            if ext_arr.len() != 1 {
                return Err(EngineError::Malformed("average BP must have 1 extension"));
            }
            check_allowed_keys(&ext_arr[0], &["url", "valueInteger"], "invalid extension")?;
            if ext_arr[0].get("url").and_then(|v| v.as_str()) != Some(CARDX_NUM_MEAS_EXT) {
                return Err(EngineError::Malformed("unexpected average BP extension"));
            }
            let num_meas = ext_arr[0]
                .get("valueInteger")
                .and_then(|v| v.as_exact_i64())
                .ok_or(EngineError::Malformed("invalid NumberOfMeasurementsExt"))?;
            if !(1..=MAX_READINGS as i64).contains(&num_meas) {
                return Err(EngineError::Malformed("NumberOfMeasurementsExt out of range"));
            }
            if ares.get("status").and_then(|v| v.as_str()) != Some("final") {
                return Err(EngineError::Malformed("average BP status must be final"));
            }
            check_vital_signs_cat(ares)?;
            resolve_ref_exact(
                ares.get("subject")
                    .ok_or(EngineError::Malformed("average BP missing subject"))?,
                &ref_map,
                pidx,
                "average BP subject mismatch",
            )?;
            let (sm, so, em, eo) = parse_period(
                ares.get("effectivePeriod")
                    .ok_or(EngineError::Malformed("average BP missing effectivePeriod"))?,
            )?;
            if so != utc_offset_min || eo != utc_offset_min || sm > em {
                return Err(EngineError::Malformed(
                    "average BP effectivePeriod offset/bounds mismatch",
                ));
            }
            let iss = req_str(ares, "issued", MAX_INSTANT_LEN, "invalid average BP issued")?;
            if !valid_instant(iss) {
                return Err(EngineError::Malformed("invalid average BP issued instant"));
            }
            let perf = ares
                .get("performer")
                .and_then(|v| v.as_array())
                .ok_or(EngineError::Malformed("average BP missing performer"))?;
            if perf.len() != 1 {
                return Err(EngineError::Malformed("average BP performer len != 1"));
            }
            resolve_ref_exact(&perf[0], &ref_map, pidx, "average BP performer mismatch")?;

            let mut interp_code: Option<String> = None;
            if let Some(inod) = ares.get("interpretation") {
                let iarr = inod
                    .as_array()
                    .ok_or(EngineError::Malformed("interpretation must be array"))?;
                if iarr.len() != 1 {
                    return Err(EngineError::Malformed("interpretation len != 1"));
                }
                let icc = parse_cc(&iarr[0])?;
                let found = icc.codings.iter().find_map(|c| {
                    if c.system.as_deref() == Some(OBS_INTERP) {
                        c.code
                            .as_deref()
                            .filter(|k| matches!(*k, "N" | "A" | "H" | "HH"))
                    } else {
                        None
                    }
                });
                interp_code = Some(String::from(
                    found.ok_or(EngineError::Malformed("invalid interpretation code"))?,
                ));
            }
            if let Some(nn) = ares.get("note") {
                let narr = nn
                    .as_array()
                    .ok_or(EngineError::Malformed("average BP note must be array"))?;
                if narr.len() != 1 {
                    return Err(EngineError::Malformed("average BP note len != 1"));
                }
                check_allowed_keys(&narr[0], &["text"], "invalid average BP note")?;
                let _ = req_str(&narr[0], "text", 256, "invalid average BP note text")?;
            }
            if let Some(dref) = ares.get("device") {
                let didx = dev_idx.ok_or(EngineError::Malformed("dangling device ref"))?;
                resolve_ref_exact(dref, &ref_map, didx, "device ref mismatch")?;
            }
            if let Some(dfn) = ares.get("derivedFrom") {
                let dfarr = dfn
                    .as_array()
                    .ok_or(EngineError::Malformed("derivedFrom must be array"))?;
                if dfarr.is_empty() || dfarr.len() > MAX_READINGS {
                    return Err(EngineError::Malformed("derivedFrom count out of range"));
                }
                for item in dfarr {
                    let tidx = resolve_ref(item, &ref_map)?;
                    if !reading_idxs.contains(&tidx) {
                        return Err(EngineError::Malformed(
                            "average BP derivedFrom must reference BP reading",
                        ));
                    }
                }
                if dfarr.len() as i64 != num_meas {
                    return Err(EngineError::Malformed(
                        "derivedFrom count != NumberOfMeasurements",
                    ));
                }
            }

            let comps = ares
                .get("component")
                .and_then(|v| v.as_array())
                .ok_or(EngineError::Malformed("average BP missing component"))?;
            if !(2..=3).contains(&comps.len()) {
                return Err(EngineError::Malformed("average BP component count invalid"));
            }
            let mut avg_sys: Option<u32> = None;
            let mut avg_dia: Option<u32> = None;
            let mut avg_hr: Option<u32> = None;
            for comp in comps {
                check_allowed_keys(comp, &["code", "valueQuantity"], "invalid avg comp")?;
                let ccc = parse_cc(
                    comp.get("code")
                        .ok_or(EngineError::Malformed("missing avg comp code"))?,
                )?;
                let vq = comp
                    .get("valueQuantity")
                    .ok_or(EngineError::Malformed("missing avg comp valueQuantity"))?;
                if cc_has(&ccc, LOINC, "8480-6") || cc_has(&ccc, LOINC, "96608-5") {
                    if avg_sys.is_some() {
                        return Err(EngineError::Malformed("duplicate avg systolic"));
                    }
                    avg_sys = Some(parse_ucum_int_qty(
                        vq,
                        "mm[Hg]",
                        None,
                        MIN_SYS as u64,
                        MAX_SYS as u64,
                        "invalid avg systolic",
                    )? as u32);
                } else if cc_has(&ccc, LOINC, "8462-4") || cc_has(&ccc, LOINC, "96609-3") {
                    if avg_dia.is_some() {
                        return Err(EngineError::Malformed("duplicate avg diastolic"));
                    }
                    avg_dia = Some(parse_ucum_int_qty(
                        vq,
                        "mm[Hg]",
                        None,
                        MIN_DIA as u64,
                        MAX_DIA as u64,
                        "invalid avg diastolic",
                    )? as u32);
                } else if cc_has(&ccc, LOINC, "8867-4") {
                    if avg_hr.is_some() {
                        return Err(EngineError::Malformed("duplicate avg HR"));
                    }
                    avg_hr = Some(parse_ucum_int_qty(
                        vq,
                        "/min",
                        None,
                        MIN_HR as u64,
                        MAX_HR as u64,
                        "invalid avg HR",
                    )? as u32);
                } else {
                    return Err(EngineError::Malformed("unsupported avg BP component"));
                }
            }
            let (Some(s), Some(d)) = (avg_sys, avg_dia) else {
                return Err(EngineError::Malformed("missing avg systolic or diastolic"));
            };
            let count = num_meas as u32;
            let id_opt = ares.get("id").and_then(|v| v.as_str());

            let check_overall_interp = || -> Result<()> {
                if let Some(ref ic) = interp_code {
                    if ic.as_str() != summary.category.interp_code() {
                        return Err(EngineError::Malformed(
                            "derived overall average interpretation mismatch",
                        ));
                    }
                }
                Ok(())
            };

            match id_opt {
                Some("bp-average-overall") => {
                    if (seen_win & 1) != 0
                        || !window_matches(&summary.overall, count, sm, em, s, d, avg_hr)
                    {
                        return Err(EngineError::Malformed(
                            "derived bp-average-overall disagrees with primary readings",
                        ));
                    }
                    check_overall_interp()?;
                    seen_win |= 1;
                }
                Some("bp-average-7d") => {
                    if (seen_win & 2) != 0
                        || !summary.has_7d
                        || !window_matches(&summary.recent_7d, count, sm, em, s, d, avg_hr)
                    {
                        return Err(EngineError::Malformed(
                            "derived bp-average-7d disagrees with primary readings",
                        ));
                    }
                    seen_win |= 2;
                }
                Some("bp-average-am") => {
                    if (seen_win & 4) != 0
                        || !summary.has_am
                        || !window_matches(&summary.am, count, sm, em, s, d, avg_hr)
                    {
                        return Err(EngineError::Malformed(
                            "derived bp-average-am disagrees with primary readings",
                        ));
                    }
                    seen_win |= 4;
                }
                Some("bp-average-pm") => {
                    if (seen_win & 8) != 0
                        || !summary.has_pm
                        || !window_matches(&summary.pm, count, sm, em, s, d, avg_hr)
                    {
                        return Err(EngineError::Malformed(
                            "derived bp-average-pm disagrees with primary readings",
                        ));
                    }
                    seen_win |= 8;
                }
                _ => {
                    if (seen_win & 1) == 0
                        && window_matches(&summary.overall, count, sm, em, s, d, avg_hr)
                    {
                        check_overall_interp()?;
                        seen_win |= 1;
                    } else if (seen_win & 2) == 0
                        && summary.has_7d
                        && window_matches(&summary.recent_7d, count, sm, em, s, d, avg_hr)
                    {
                        seen_win |= 2;
                    } else if (seen_win & 4) == 0
                        && summary.has_am
                        && window_matches(&summary.am, count, sm, em, s, d, avg_hr)
                    {
                        seen_win |= 4;
                    } else if (seen_win & 8) == 0
                        && summary.has_pm
                        && window_matches(&summary.pm, count, sm, em, s, d, avg_hr)
                    {
                        seen_win |= 8;
                    } else {
                        return Err(EngineError::Malformed(
                            "derived average BP disagrees with primary readings",
                        ));
                    }
                }
            }
        }

        if let Some(cidx) = cat_idx {
            validate_cat_obs(
                entries[cidx].get("resource").unwrap(),
                utc_offset_min,
                summary.overall.first_min,
                summary.overall.last_min,
                summary.category,
            )?;
        }
    }

    Ok(BpRecord {
        identifier,
        timestamp,
        pat_identifier,
        pat_family,
        pat_given,
        pat_gender,
        pat_birth_day,
        device,
        target,
        utc_offset_min,
        readings,
        summary_only: None,
    })
}

// ---------------------------------------------------------------------------
// Lean Flat-Tuple R4 FHIR Projection (Closed-Profile Mode)
// ---------------------------------------------------------------------------

fn join_u64s(vals: &[u64]) -> String {
    let mut s = String::with_capacity(vals.len() * 4);
    for (i, &v) in vals.iter().enumerate() {
        if i > 0 {
            s.push(' ');
        }
        s.push_str(&v.to_string());
    }
    s
}

fn parse_u64s(s: &str) -> Result<Vec<u64>> {
    if s.is_empty() {
        return Err(EngineError::Malformed("empty SampledData.data"));
    }
    let mut out = Vec::new();
    for tok in s.split(' ') {
        let v: u64 = tok
            .parse()
            .map_err(|_| EngineError::Malformed("invalid integer in SampledData.data"))?;
        out.push(v);
    }
    Ok(out)
}

fn infer_mode_attr<'a, F>(readings: &'a [Reading], get: F) -> AttrVal
where
    F: Fn(&'a Reading) -> &'a AttrVal,
{
    let mut best: AttrVal = AttrVal::None;
    let mut best_count: usize = 0;

    // Count None and BuiltIn(1..=5)
    let mut counts = [0usize; 6];
    let mut customs: Vec<(&CustomCc, usize)> = Vec::new();
    for r in readings {
        match get(r) {
            AttrVal::None => counts[0] += 1,
            AttrVal::BuiltIn(c) if (*c as usize) < 6 => counts[*c as usize] += 1,
            AttrVal::Custom(cc) => {
                if let Some(slot) = customs.iter_mut().find(|(c, _)| *c == cc) {
                    slot.1 += 1;
                } else {
                    customs.push((cc, 1));
                }
            }
            _ => {}
        }
    }
    for (code, &cnt) in counts.iter().enumerate() {
        if cnt > best_count {
            best_count = cnt;
            best = if code == 0 {
                AttrVal::None
            } else {
                AttrVal::BuiltIn(code as u8)
            };
        }
    }
    for (cc, cnt) in customs {
        if cnt > best_count {
            best_count = cnt;
            best = AttrVal::Custom(cc.clone());
        }
    }
    best
}

fn project_closed_to_lean(rec: &BpRecord) -> JsonValue {
    let mut entries: Vec<JsonValue> = Vec::with_capacity(3);

    // 0. Lean Patient
    let mut pat_fields: Vec<(&str, JsonValue)> = vec![("resourceType", js("Patient"))];
    if let Some(ref pid) = rec.pat_identifier {
        pat_fields.push(("identifier", JsonValue::Array(vec![pid.to_json()])));
    }
    if rec.pat_family.is_some() || !rec.pat_given.is_empty() {
        let mut nf = Vec::new();
        if let Some(ref fam) = rec.pat_family {
            nf.push(("family", js(fam)));
        }
        if !rec.pat_given.is_empty() {
            nf.push((
                "given",
                JsonValue::Array(rec.pat_given.iter().map(|g| js(g)).collect()),
            ));
        }
        pat_fields.push(("name", JsonValue::Array(vec![jobj(nf)])));
    }
    if let Some(ref g) = rec.pat_gender {
        pat_fields.push(("gender", js(g)));
    }
    if let Some(bd) = rec.pat_birth_day {
        pat_fields.push(("birthDate", js(&fmt_birth_date(bd))));
    }
    entries.push(jobj(vec![("resource", jobj(pat_fields))]));

    // Optional Lean Device (strips fixed type & deviceName[0].type)
    if let Some(ref dev) = rec.device {
        let mut df: Vec<(&str, JsonValue)> = vec![("resourceType", js("Device"))];
        if let Some(ref u) = dev.udi {
            df.push((
                "udiCarrier",
                JsonValue::Array(vec![jobj(vec![("carrierHRF", js(u))])]),
            ));
        }
        if let Some(ref m) = dev.manufacturer {
            df.push(("manufacturer", js(m)));
        }
        if let Some(ref s) = dev.serial {
            df.push(("serialNumber", js(s)));
        }
        df.push((
            "deviceName",
            JsonValue::Array(vec![jobj(vec![("name", js(&dev.name))])]),
        ));
        if let Some(ref m) = dev.model {
            df.push(("modelNumber", js(m)));
        }
        entries.push(jobj(vec![("resource", jobj(df))]));
    }

    // Single lean Observation carrying all readings OR summary-only payload
    let mut obs_fields: Vec<(&str, JsonValue)> = vec![("resourceType", js("Observation"))];
    let mut comps: Vec<JsonValue> = Vec::new();

    if let Some(es) = rec.summary_only {
        obs_fields.push((
            "effectiveDateTime",
            js(&fmt_local_ts(es.start_min, rec.utc_offset_min)),
        ));
        let delta = (es.end_min - es.start_min) as u64;
        let data = join_u64s(&[
            delta,
            es.num_measurements as u64,
            es.avg_sys as u64,
            es.avg_dia as u64,
            es.avg_hr as u64,
        ]);
        obs_fields.push(("valueSampledData", jobj(vec![("data", js(&data))])));
        if let Some((tsys, tdia)) = rec.target {
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("t"))])),
                (
                    "valueInteger",
                    jnum(((tsys as u64) << 16) | (tdia as u64)),
                ),
            ]));
        }
    } else {
        let first_min = rec.readings[0].time_min;
        obs_fields.push((
            "effectiveDateTime",
            js(&fmt_local_ts(first_min, rec.utc_offset_min)),
        ));
        let offsets: Vec<u64> = rec
            .readings
            .iter()
            .map(|r| (r.time_min - first_min) as u64)
            .collect();
        obs_fields.push((
            "valueSampledData",
            jobj(vec![("data", js(&join_u64s(&offsets)))]),
        ));

        let sys_vals: Vec<u64> = rec.readings.iter().map(|r| r.systolic as u64).collect();
        let dia_vals: Vec<u64> = rec.readings.iter().map(|r| r.diastolic as u64).collect();
        comps.push(jobj(vec![
            ("code", jobj(vec![("text", js("s"))])),
            (
                "valueSampledData",
                jobj(vec![("data", js(&join_u64s(&sys_vals)))]),
            ),
        ]));
        comps.push(jobj(vec![
            ("code", jobj(vec![("text", js("d"))])),
            (
                "valueSampledData",
                jobj(vec![("data", js(&join_u64s(&dia_vals)))]),
            ),
        ]));

        // Heart rate: dense if all present; sparse index list + dense values if mixed
        let hr_indices: Vec<u64> = rec
            .readings
            .iter()
            .enumerate()
            .filter_map(|(i, r)| if r.heart_rate != 0 { Some(i as u64) } else { None })
            .collect();
        if !hr_indices.is_empty() {
            let hr_vals: Vec<u64> = rec
                .readings
                .iter()
                .filter_map(|r| {
                    if r.heart_rate != 0 {
                        Some(r.heart_rate as u64)
                    } else {
                        None
                    }
                })
                .collect();
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("r"))])),
                (
                    "valueSampledData",
                    jobj(vec![("data", js(&join_u64s(&hr_vals)))]),
                ),
            ]));
            if hr_indices.len() < rec.readings.len() {
                comps.push(jobj(vec![
                    ("code", jobj(vec![("text", js("rm"))])),
                    (
                        "valueSampledData",
                        jobj(vec![("data", js(&join_u64s(&hr_indices)))]),
                    ),
                ]));
            }
        }

        // Mode-default + sparse overrides for arm, posture, cuff
        let def_arm = infer_mode_attr(&rec.readings, |r| &r.arm);
        let def_posture = infer_mode_attr(&rec.readings, |r| &r.posture);
        let def_cuff = infer_mode_attr(&rec.readings, |r| &r.cuff);
        let packed_def = (def_arm.code_num() as u64)
            | ((def_posture.code_num() as u64) << 4)
            | ((def_cuff.code_num() as u64) << 8);
        if packed_def != 0 {
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("p"))])),
                ("valueInteger", jnum(packed_def)),
            ]));
        }
        if let AttrVal::Custom(ref cc) = def_arm {
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("da"))])),
                ("valueCodeableConcept", cc.to_json()),
            ]));
        }
        if let AttrVal::Custom(ref cc) = def_posture {
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("dp"))])),
                ("valueCodeableConcept", cc.to_json()),
            ]));
        }
        if let AttrVal::Custom(ref cc) = def_cuff {
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("dc"))])),
                ("valueCodeableConcept", cc.to_json()),
            ]));
        }

        let mut arm_ov: Vec<u64> = Vec::new();
        let mut pos_ov: Vec<u64> = Vec::new();
        let mut cuff_ov: Vec<u64> = Vec::new();
        let mut irreg_idxs: Vec<u64> = Vec::new();
        let mut custom_ov_comps: Vec<JsonValue> = Vec::new();
        let mut notes: Vec<JsonValue> = Vec::new();

        for (i, r) in rec.readings.iter().enumerate() {
            if r.arm != def_arm {
                match &r.arm {
                    AttrVal::Custom(cc) => {
                        custom_ov_comps.push(jobj(vec![
                            ("code", jobj(vec![("text", js(&format!("a{i}")))])),
                            ("valueCodeableConcept", cc.to_json()),
                        ]));
                    }
                    other => arm_ov.push((i as u64) * 8 + (other.code_num() as u64)),
                }
            }
            if r.posture != def_posture {
                match &r.posture {
                    AttrVal::Custom(cc) => {
                        custom_ov_comps.push(jobj(vec![
                            ("code", jobj(vec![("text", js(&format!("p{i}")))])),
                            ("valueCodeableConcept", cc.to_json()),
                        ]));
                    }
                    other => pos_ov.push((i as u64) * 8 + (other.code_num() as u64)),
                }
            }
            if r.cuff != def_cuff {
                match &r.cuff {
                    AttrVal::Custom(cc) => {
                        custom_ov_comps.push(jobj(vec![
                            ("code", jobj(vec![("text", js(&format!("c{i}")))])),
                            ("valueCodeableConcept", cc.to_json()),
                        ]));
                    }
                    other => cuff_ov.push((i as u64) * 8 + (other.code_num() as u64)),
                }
            }
            if r.irregular_pulse {
                irreg_idxs.push(i as u64);
            }
            if let Some(ref nt) = r.note {
                notes.push(jobj(vec![
                    ("authorString", js(&i.to_string())),
                    ("text", js(nt)),
                ]));
            }
        }

        if !arm_ov.is_empty() {
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("ao"))])),
                (
                    "valueSampledData",
                    jobj(vec![("data", js(&join_u64s(&arm_ov)))]),
                ),
            ]));
        }
        if !pos_ov.is_empty() {
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("po"))])),
                (
                    "valueSampledData",
                    jobj(vec![("data", js(&join_u64s(&pos_ov)))]),
                ),
            ]));
        }
        if !cuff_ov.is_empty() {
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("co"))])),
                (
                    "valueSampledData",
                    jobj(vec![("data", js(&join_u64s(&cuff_ov)))]),
                ),
            ]));
        }
        comps.extend(custom_ov_comps);
        if !irreg_idxs.is_empty() {
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("i"))])),
                (
                    "valueSampledData",
                    jobj(vec![("data", js(&join_u64s(&irreg_idxs)))]),
                ),
            ]));
        }
        if let Some((tsys, tdia)) = rec.target {
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("t"))])),
                (
                    "valueInteger",
                    jnum(((tsys as u64) << 16) | (tdia as u64)),
                ),
            ]));
        }
        if !notes.is_empty() {
            obs_fields.push(("note", JsonValue::Array(notes)));
        }
    }

    if !comps.is_empty() {
        obs_fields.push(("component", JsonValue::Array(comps)));
    }
    entries.push(jobj(vec![("resource", jobj(obs_fields))]));

    let mut b_fields: Vec<(&str, JsonValue)> = vec![("resourceType", js("Bundle"))];
    if let Some(ref bid) = rec.identifier {
        b_fields.push(("identifier", bid.to_json()));
    }
    if let Some(ref ts) = rec.timestamp {
        b_fields.push(("timestamp", js(ts)));
    }
    b_fields.push(("entry", JsonValue::Array(entries)));
    jobj(b_fields)
}

// ---------------------------------------------------------------------------
// Deterministic Hydration back to Canonical Shc2BpSmbpBundle
// ---------------------------------------------------------------------------

fn parse_lean_to_closed(lean: &JsonValue) -> Result<BpRecord> {
    let identifier = match lean.get("identifier") {
        Some(v) => Some(parse_identifier(v)?),
        None => None,
    };
    let timestamp = match opt_str(lean, "timestamp", MAX_INSTANT_LEN, "invalid lean timestamp")? {
        Some(ts) => {
            if !valid_instant(ts) {
                return Err(EngineError::Malformed("invalid lean Bundle.timestamp"));
            }
            Some(String::from(ts))
        }
        None => None,
    };

    let entries = lean
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("lean bp-smbp missing entry"))?;
    if entries.len() < 2 || entries.len() > 3 {
        return Err(EngineError::Malformed("invalid lean bp-smbp entry count"));
    }

    // Entry 0: Patient
    let pat = entries[0]
        .get("resource")
        .ok_or(EngineError::Malformed("missing lean Patient"))?;
    if pat.get("resourceType").and_then(|v| v.as_str()) != Some("Patient") {
        return Err(EngineError::Malformed("entry 0 must be Patient"));
    }
    let pat_identifier = if let Some(arr) = pat.get("identifier").and_then(|v| v.as_array()) {
        if arr.len() != 1 {
            return Err(EngineError::Malformed("invalid lean Patient.identifier"));
        }
        Some(parse_identifier(&arr[0])?)
    } else {
        None
    };
    let mut pat_family: Option<String> = None;
    let mut pat_given: Vec<String> = Vec::new();
    if let Some(arr) = pat.get("name").and_then(|v| v.as_array()) {
        if arr.len() != 1 {
            return Err(EngineError::Malformed("invalid lean Patient.name"));
        }
        if let Some(f) = opt_str(&arr[0], "family", MAX_NAME_LEN, "invalid lean family")? {
            pat_family = Some(String::from(f));
        }
        if let Some(garr) = arr[0].get("given").and_then(|v| v.as_array()) {
            if garr.len() > MAX_GIVEN {
                return Err(EngineError::Malformed("lean given > 4"));
            }
            for g in garr {
                let s = g
                    .as_str()
                    .ok_or(EngineError::Malformed("lean given not string"))?;
                check_text_strict(s, MAX_NAME_LEN, "invalid lean given")?;
                pat_given.push(String::from(s));
            }
        }
    }
    let pat_gender = if let Some(g) = opt_str(pat, "gender", 16, "invalid lean gender")? {
        if !matches!(g, "male" | "female" | "other" | "unknown") {
            return Err(EngineError::Malformed("invalid lean Patient.gender"));
        }
        Some(String::from(g))
    } else {
        None
    };
    let pat_birth_day = if let Some(bd) = opt_str(pat, "birthDate", 16, "invalid lean birthDate")? {
        Some(parse_birth_date(bd).ok_or(EngineError::Malformed("invalid lean birthDate"))?)
    } else {
        None
    };

    // Optional Entry 1: Device
    let mut cur = 1usize;
    let device = if entries.len() == 3 {
        let dev = entries[1]
            .get("resource")
            .ok_or(EngineError::Malformed("missing lean Device"))?;
        if dev.get("resourceType").and_then(|v| v.as_str()) != Some("Device") {
            return Err(EngineError::Malformed("entry 1 must be Device"));
        }
        let dn_arr = dev
            .get("deviceName")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("lean Device missing deviceName"))?;
        if dn_arr.len() != 1 {
            return Err(EngineError::Malformed("lean Device.deviceName len != 1"));
        }
        let name = String::from(req_str(
            &dn_arr[0],
            "name",
            MAX_DEVICE_NAME_LEN,
            "invalid lean deviceName",
        )?);
        let manufacturer = opt_str(dev, "manufacturer", MAX_DEVICE_FIELD_LEN, "invalid mfr")?
            .map(String::from);
        let model =
            opt_str(dev, "modelNumber", MAX_DEVICE_FIELD_LEN, "invalid model")?.map(String::from);
        let serial =
            opt_str(dev, "serialNumber", MAX_DEVICE_FIELD_LEN, "invalid serial")?.map(String::from);
        let udi = if let Some(uarr) = dev.get("udiCarrier").and_then(|v| v.as_array()) {
            if uarr.len() != 1 {
                return Err(EngineError::Malformed("lean udiCarrier len != 1"));
            }
            Some(String::from(req_str(
                &uarr[0],
                "carrierHRF",
                MAX_UDI_LEN,
                "invalid lean udi",
            )?))
        } else {
            None
        };
        cur = 2;
        Some(DeviceInfo {
            name,
            manufacturer,
            model,
            serial,
            udi,
        })
    } else {
        None
    };

    // Final Entry: lean Observation
    let obs = entries[cur]
        .get("resource")
        .ok_or(EngineError::Malformed("missing lean Observation"))?;
    if obs.get("resourceType").and_then(|v| v.as_str()) != Some("Observation") {
        return Err(EngineError::Malformed("final lean entry must be Observation"));
    }
    let ts_str = req_str(
        obs,
        "effectiveDateTime",
        32,
        "missing lean effectiveDateTime",
    )?;
    let (first_min, utc_offset_min) =
        parse_local_ts(ts_str).ok_or(EngineError::Malformed("invalid lean effectiveDateTime"))?;
    let sd_str = obs
        .get("valueSampledData")
        .and_then(|sd| sd.get("data"))
        .and_then(|d| d.as_str())
        .ok_or(EngineError::Malformed("missing lean valueSampledData"))?;
    let main_vals = parse_u64s(sd_str)?;

    let comps = obs
        .get("component")
        .and_then(|v| v.as_array())
        .unwrap_or(&[]);

    // Check if readings mode (has "s" component) vs summary-only mode
    let has_s = comps.iter().any(|c| {
        c.get("code")
            .and_then(|x| x.get("text"))
            .and_then(|t| t.as_str())
            == Some("s")
    });

    let mut target: Option<(u16, u16)> = None;

    if !has_s {
        // Summary-only mode
        if main_vals.len() != 5 {
            return Err(EngineError::Malformed(
                "lean summary-only requires 5 ints in SampledData",
            ));
        }
        let delta = main_vals[0];
        let num_meas = main_vals[1];
        let avg_sys = main_vals[2];
        let avg_dia = main_vals[3];
        let avg_hr = main_vals[4];
        let end_min = (first_min as u64)
            .checked_add(delta)
            .ok_or(EngineError::Malformed("summary-only end_min overflow"))?;
        if end_min > MAX_MINUTE_1970 as u64
            || !(1..=MAX_SUMMARY_MEASUREMENTS as u64).contains(&num_meas)
            || !(MIN_SYS as u64..=MAX_SYS as u64).contains(&avg_sys)
            || !(MIN_DIA as u64..=MAX_DIA as u64).contains(&avg_dia)
            || avg_dia >= avg_sys
            || (avg_hr != 0 && !(MIN_HR as u64..=MAX_HR as u64).contains(&avg_hr))
        {
            return Err(EngineError::Malformed("lean summary-only values out of range"));
        }
        for c in comps {
            let tag = c
                .get("code")
                .and_then(|x| x.get("text"))
                .and_then(|t| t.as_str())
                .ok_or(EngineError::Malformed("missing comp tag"))?;
            if tag == "t" {
                let packed = c
                    .get("valueInteger")
                    .and_then(|x| x.as_exact_i64())
                    .ok_or(EngineError::Malformed("invalid t valueInteger"))?
                    as u64;
                let ts = (packed >> 16) as u16;
                let td = (packed & 0xFFFF) as u16;
                if !(MIN_TARGET_SYS..=MAX_TARGET_SYS).contains(&ts)
                    || !(MIN_TARGET_DIA..=MAX_TARGET_DIA).contains(&td)
                    || td >= ts
                {
                    return Err(EngineError::Malformed("lean target out of range"));
                }
                target = Some((ts, td));
            } else {
                return Err(EngineError::Malformed("unexpected comp in summary-only"));
            }
        }
        return Ok(BpRecord {
            identifier,
            timestamp,
            pat_identifier,
            pat_family,
            pat_given,
            pat_gender,
            pat_birth_day,
            device,
            target,
            utc_offset_min,
            readings: Vec::new(),
            summary_only: Some(ExplicitBpSummary {
                start_min: first_min,
                end_min: end_min as u32,
                num_measurements: num_meas as u16,
                avg_sys: avg_sys as u16,
                avg_dia: avg_dia as u16,
                avg_hr: avg_hr as u16,
            }),
        });
    }

    // Readings mode
    let n = main_vals.len();
    if n == 0 || n > MAX_READINGS {
        return Err(EngineError::Malformed("lean reading count out of range"));
    }
    if main_vals[0] != 0 {
        return Err(EngineError::Malformed("lean first time offset must be 0"));
    }
    let mut times: Vec<u32> = Vec::with_capacity(n);
    for (i, &off) in main_vals.iter().enumerate() {
        let tm = (first_min as u64)
            .checked_add(off)
            .ok_or(EngineError::Malformed("time_min overflow"))?;
        if tm > MAX_MINUTE_1970 as u64 {
            return Err(EngineError::Malformed("time_min > 2099"));
        }
        if i > 0 && (tm as u32) <= times[i - 1] {
            return Err(EngineError::Malformed(
                "lean timestamps not strictly increasing",
            ));
        }
        times.push(tm as u32);
    }

    let mut sys_vals: Option<Vec<u64>> = None;
    let mut dia_vals: Option<Vec<u64>> = None;
    let mut hr_vals: Option<Vec<u64>> = None;
    let mut hr_mask: Option<Vec<u64>> = None;
    let mut packed_def: u64 = 0;
    let mut def_arm_cc: Option<CustomCc> = None;
    let mut def_pos_cc: Option<CustomCc> = None;
    let mut def_cuff_cc: Option<CustomCc> = None;
    let mut arm_ov: Vec<u64> = Vec::new();
    let mut pos_ov: Vec<u64> = Vec::new();
    let mut cuff_ov: Vec<u64> = Vec::new();
    let mut custom_ov: Vec<(u8, usize, CustomCc)> = Vec::new();
    let mut irreg_idxs: Vec<u64> = Vec::new();

    for c in comps {
        let tag = c
            .get("code")
            .and_then(|x| x.get("text"))
            .and_then(|t| t.as_str())
            .ok_or(EngineError::Malformed("lean comp missing code.text"))?;
        let get_sd = || -> Result<Vec<u64>> {
            let s = c
                .get("valueSampledData")
                .and_then(|sd| sd.get("data"))
                .and_then(|d| d.as_str())
                .ok_or(EngineError::Malformed("lean comp missing SampledData"))?;
            parse_u64s(s)
        };
        match tag {
            "s" => sys_vals = Some(get_sd()?),
            "d" => dia_vals = Some(get_sd()?),
            "r" => hr_vals = Some(get_sd()?),
            "rm" => hr_mask = Some(get_sd()?),
            "p" => {
                let v = c
                    .get("valueInteger")
                    .and_then(|x| x.as_exact_i64())
                    .ok_or(EngineError::Malformed("invalid p valueInteger"))?;
                if v < 0 {
                    return Err(EngineError::Malformed("negative p"));
                }
                packed_def = v as u64;
            }
            "da" => {
                def_arm_cc = Some(parse_cc(
                    c.get("valueCodeableConcept")
                        .ok_or(EngineError::Malformed("da missing valueCodeableConcept"))?,
                )?);
            }
            "dp" => {
                def_pos_cc = Some(parse_cc(
                    c.get("valueCodeableConcept")
                        .ok_or(EngineError::Malformed("dp missing valueCodeableConcept"))?,
                )?);
            }
            "dc" => {
                def_cuff_cc = Some(parse_cc(
                    c.get("valueCodeableConcept")
                        .ok_or(EngineError::Malformed("dc missing valueCodeableConcept"))?,
                )?);
            }
            "ao" => arm_ov = get_sd()?,
            "po" => pos_ov = get_sd()?,
            "co" => cuff_ov = get_sd()?,
            "i" => irreg_idxs = get_sd()?,
            "t" => {
                let packed = c
                    .get("valueInteger")
                    .and_then(|x| x.as_exact_i64())
                    .ok_or(EngineError::Malformed("invalid t valueInteger"))?
                    as u64;
                let ts = (packed >> 16) as u16;
                let td = (packed & 0xFFFF) as u16;
                if !(MIN_TARGET_SYS..=MAX_TARGET_SYS).contains(&ts)
                    || !(MIN_TARGET_DIA..=MAX_TARGET_DIA).contains(&td)
                    || td >= ts
                {
                    return Err(EngineError::Malformed("lean target out of range"));
                }
                target = Some((ts, td));
            }
            other if other.len() >= 2 => {
                let kind = other.as_bytes()[0];
                if !matches!(kind, b'a' | b'p' | b'c') {
                    return Err(EngineError::Malformed("unknown lean comp tag"));
                }
                let idx: usize = other[1..]
                    .parse()
                    .map_err(|_| EngineError::Malformed("invalid override index"))?;
                if idx >= n {
                    return Err(EngineError::Malformed("override index out of bounds"));
                }
                let cc = parse_cc(
                    c.get("valueCodeableConcept")
                        .ok_or(EngineError::Malformed("override missing valueCodeableConcept"))?,
                )?;
                custom_ov.push((kind, idx, cc));
            }
            _ => return Err(EngineError::Malformed("unknown lean comp tag")),
        }
    }

    let sys = sys_vals.ok_or(EngineError::Malformed("missing s series"))?;
    let dia = dia_vals.ok_or(EngineError::Malformed("missing d series"))?;
    if sys.len() != n || dia.len() != n {
        return Err(EngineError::Malformed("sys/dia length mismatch"));
    }

    let decode_def = |code: u8, max_b: u8, cc_opt: Option<CustomCc>| -> Result<AttrVal> {
        if code == 0 {
            Ok(AttrVal::None)
        } else if code <= max_b {
            Ok(AttrVal::BuiltIn(code))
        } else if code == ATTR_CUSTOM {
            Ok(AttrVal::Custom(
                cc_opt.ok_or(EngineError::Malformed("missing custom default CC"))?,
            ))
        } else {
            Err(EngineError::Malformed("invalid default attr code"))
        }
    };
    let def_arm = decode_def((packed_def & 0xF) as u8, ARM_RIGHT, def_arm_cc)?;
    let def_pos = decode_def(((packed_def >> 4) & 0xF) as u8, POSTURE_SUPINE, def_pos_cc)?;
    let def_cuff = decode_def(((packed_def >> 8) & 0xF) as u8, CUFF_XL, def_cuff_cc)?;

    let mut readings: Vec<Reading> = Vec::with_capacity(n);
    for i in 0..n {
        let s = sys[i];
        let d = dia[i];
        if !(MIN_SYS as u64..=MAX_SYS as u64).contains(&s)
            || !(MIN_DIA as u64..=MAX_DIA as u64).contains(&d)
            || d >= s
        {
            return Err(EngineError::Malformed("lean BP reading out of range"));
        }
        readings.push(Reading {
            time_min: times[i],
            systolic: s as u16,
            diastolic: d as u16,
            heart_rate: 0,
            arm: def_arm.clone(),
            posture: def_pos.clone(),
            cuff: def_cuff.clone(),
            irregular_pulse: false,
            note: None,
        });
    }

    if let Some(hrs) = hr_vals {
        match hr_mask {
            None => {
                if hrs.len() != n {
                    return Err(EngineError::Malformed("dense HR length mismatch"));
                }
                for (i, &h) in hrs.iter().enumerate() {
                    if !(MIN_HR as u64..=MAX_HR as u64).contains(&h) {
                        return Err(EngineError::Malformed("lean HR out of range"));
                    }
                    readings[i].heart_rate = h as u16;
                }
            }
            Some(mask) => {
                if mask.len() != hrs.len() {
                    return Err(EngineError::Malformed("sparse HR mask length mismatch"));
                }
                for (&idx, &h) in mask.iter().zip(hrs.iter()) {
                    let i = idx as usize;
                    if i >= n || !(MIN_HR as u64..=MAX_HR as u64).contains(&h) {
                        return Err(EngineError::Malformed("sparse HR out of bounds"));
                    }
                    readings[i].heart_rate = h as u16;
                }
            }
        }
    }

    for &v in &arm_ov {
        let idx = (v / 8) as usize;
        let code = (v % 8) as u8;
        if idx >= n || code > ARM_RIGHT {
            return Err(EngineError::Malformed("invalid arm override"));
        }
        readings[idx].arm = if code == 0 {
            AttrVal::None
        } else {
            AttrVal::BuiltIn(code)
        };
    }
    for &v in &pos_ov {
        let idx = (v / 8) as usize;
        let code = (v % 8) as u8;
        if idx >= n || code > POSTURE_SUPINE {
            return Err(EngineError::Malformed("invalid posture override"));
        }
        readings[idx].posture = if code == 0 {
            AttrVal::None
        } else {
            AttrVal::BuiltIn(code)
        };
    }
    for &v in &cuff_ov {
        let idx = (v / 8) as usize;
        let code = (v % 8) as u8;
        if idx >= n || code > CUFF_XL {
            return Err(EngineError::Malformed("invalid cuff override"));
        }
        readings[idx].cuff = if code == 0 {
            AttrVal::None
        } else {
            AttrVal::BuiltIn(code)
        };
    }
    for (kind, idx, cc) in custom_ov {
        match kind {
            b'a' => readings[idx].arm = AttrVal::Custom(cc),
            b'p' => readings[idx].posture = AttrVal::Custom(cc),
            b'c' => readings[idx].cuff = AttrVal::Custom(cc),
            _ => unreachable!(),
        }
    }
    for &idx in &irreg_idxs {
        let i = idx as usize;
        if i >= n {
            return Err(EngineError::Malformed("irregular pulse index out of bounds"));
        }
        readings[i].irregular_pulse = true;
    }

    if let Some(narr) = obs.get("note").and_then(|v| v.as_array()) {
        for nt in narr {
            let auth = req_str(nt, "authorString", 16, "invalid lean note author")?;
            let txt = req_str(nt, "text", MAX_NOTE_LEN, "invalid lean note text")?;
            let i: usize = auth
                .parse()
                .map_err(|_| EngineError::Malformed("invalid lean note index"))?;
            if i >= n || readings[i].note.is_some() {
                return Err(EngineError::Malformed("lean note index invalid or dup"));
            }
            readings[i].note = Some(String::from(txt));
        }
    }

    Ok(BpRecord {
        identifier,
        timestamp,
        pat_identifier,
        pat_family,
        pat_given,
        pat_gender,
        pat_birth_day,
        device,
        target,
        utc_offset_min,
        readings,
        summary_only: None,
    })
}

fn build_bp_avg_obs(
    id: &str,
    title: &str,
    avg: &WindowAvg,
    utc_offset_min: i16,
    interp: Option<BpCategory>,
    note_text: Option<String>,
    emit_derived_tag: bool,
    emit_device_ref: bool,
) -> JsonValue {
    let start_ts = fmt_local_ts(avg.first_min, utc_offset_min);
    let end_ts = fmt_local_ts(avg.last_min, utc_offset_min);

    let mut f: Vec<(&str, JsonValue)> = vec![
        ("resourceType", js("Observation")),
        ("id", js(id)),
        (
            "meta",
            if emit_derived_tag {
                jmeta_derived(PROF_AVERAGE)
            } else {
                jmeta(PROF_AVERAGE)
            },
        ),
        (
            "extension",
            JsonValue::Array(vec![jobj(vec![
                ("url", js(CARDX_NUM_MEAS_EXT)),
                ("valueInteger", jnum(avg.count as u64)),
            ])]),
        ),
        ("status", js("final")),
        ("category", jvital_signs_cat()),
        (
            "code",
            jobj(vec![
                (
                    "coding",
                    JsonValue::Array(vec![jobj(vec![
                        ("system", js(LOINC)),
                        ("code", js("96607-7")),
                        (
                            "display",
                            js("Blood pressure panel mean systolic and mean diastolic"),
                        ),
                    ])]),
                ),
                ("text", js(title)),
            ]),
        ),
        ("subject", jobj(vec![("reference", js("resource:0"))])),
        (
            "effectivePeriod",
            jobj(vec![("start", js(&start_ts)), ("end", js(&end_ts))]),
        ),
        ("issued", js(&end_ts)),
        (
            "performer",
            JsonValue::Array(vec![jobj(vec![("reference", js("resource:0"))])]),
        ),
    ];

    if let Some(cat) = interp {
        f.push((
            "interpretation",
            JsonValue::Array(vec![jobj(vec![
                (
                    "coding",
                    JsonValue::Array(vec![jobj(vec![
                        ("system", js(OBS_INTERP)),
                        ("code", js(cat.interp_code())),
                        ("display", js(cat.interp_display())),
                    ])]),
                ),
                ("text", js(cat.display())),
            ])]),
        ));
    }

    if let Some(nt) = note_text {
        f.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(&nt))])])));
    }

    if emit_device_ref {
        f.push(("device", jobj(vec![("reference", js("resource:1"))])));
    }

    let mut comps = vec![
        jobj(vec![
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![
                        jobj(vec![
                            ("system", js(LOINC)),
                            ("code", js("8480-6")),
                            ("display", js("Systolic blood pressure")),
                        ]),
                        jobj(vec![
                            ("system", js(LOINC)),
                            ("code", js("96608-5")),
                            ("display", js("Systolic blood pressure mean")),
                        ]),
                    ]),
                )]),
            ),
            (
                "valueQuantity",
                jobj(vec![
                    ("value", jnum(avg.avg_sys as u64)),
                    ("unit", js("mmHg")),
                    ("system", js(UCUM)),
                    ("code", js("mm[Hg]")),
                ]),
            ),
        ]),
        jobj(vec![
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![
                        jobj(vec![
                            ("system", js(LOINC)),
                            ("code", js("8462-4")),
                            ("display", js("Diastolic blood pressure")),
                        ]),
                        jobj(vec![
                            ("system", js(LOINC)),
                            ("code", js("96609-3")),
                            ("display", js("Diastolic blood pressure mean")),
                        ]),
                    ]),
                )]),
            ),
            (
                "valueQuantity",
                jobj(vec![
                    ("value", jnum(avg.avg_dia as u64)),
                    ("unit", js("mmHg")),
                    ("system", js(UCUM)),
                    ("code", js("mm[Hg]")),
                ]),
            ),
        ]),
    ];

    if avg.hr_count > 0 {
        comps.push(jobj(vec![
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jobj(vec![
                        ("system", js(LOINC)),
                        ("code", js("8867-4")),
                        ("display", js("Heart rate")),
                    ])]),
                )]),
            ),
            (
                "valueQuantity",
                jobj(vec![
                    ("value", jnum(avg.avg_hr as u64)),
                    ("unit", js("/min")),
                    ("system", js(UCUM)),
                    ("code", js("/min")),
                ]),
            ),
        ]));
    }

    f.push(("component", JsonValue::Array(comps)));
    jobj(f)
}

fn build_bp_category_obs(
    overall_idx: usize,
    cat: BpCategory,
    first_min: u32,
    last_min: u32,
    utc_offset_min: i16,
) -> JsonValue {
    let start_ts = fmt_local_ts(first_min, utc_offset_min);
    let end_ts = fmt_local_ts(last_min, utc_offset_min);
    jobj(vec![
        ("resourceType", js("Observation")),
        ("id", js("bp-category")),
        ("meta", jmeta_derived(PROF_CATEGORY)),
        ("status", js("final")),
        ("category", jvital_signs_cat()),
        (
            "code",
            jobj(vec![
                (
                    "coding",
                    JsonValue::Array(vec![jobj(vec![
                        ("system", js(BP_SMBP_CS)),
                        ("code", js("acc-aha-2017-bp-category")),
                        ("display", js("ACC/AHA 2017 Blood Pressure Category")),
                    ])]),
                ),
                ("text", js("ACC/AHA 2017 Blood Pressure Category")),
            ]),
        ),
        ("subject", jobj(vec![("reference", js("resource:0"))])),
        (
            "effectivePeriod",
            jobj(vec![("start", js(&start_ts)), ("end", js(&end_ts))]),
        ),
        (
            "performer",
            JsonValue::Array(vec![jobj(vec![("reference", js("resource:0"))])]),
        ),
        (
            "valueCodeableConcept",
            jobj(vec![
                (
                    "coding",
                    JsonValue::Array(vec![jobj(vec![
                        ("system", js(BP_SMBP_CS)),
                        ("code", js(cat.code())),
                        ("display", js(cat.display())),
                    ])]),
                ),
                ("text", js(cat.display())),
            ]),
        ),
        (
            "interpretation",
            JsonValue::Array(vec![jobj(vec![(
                "coding",
                JsonValue::Array(vec![jobj(vec![
                    ("system", js(OBS_INTERP)),
                    ("code", js(cat.interp_code())),
                    ("display", js(cat.interp_display())),
                ])]),
            )])]),
        ),
        (
            "derivedFrom",
            JsonValue::Array(vec![jobj(vec![(
                "reference",
                js(&format!("resource:{overall_idx}")),
            )])]),
        ),
    ])
}

fn hydrate_bp_record(rec: &BpRecord) -> JsonValue {
    let mut entries: Vec<JsonValue> = Vec::new();
    let push = |entries: &mut Vec<JsonValue>, res: JsonValue| -> usize {
        let idx = entries.len();
        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{idx}"))),
            ("resource", res),
        ]));
        idx
    };

    // 0. Patient
    let mut pf: Vec<(&str, JsonValue)> = vec![
        ("resourceType", js("Patient")),
        ("id", js("0")),
        ("meta", jmeta(PROF_PATIENT)),
    ];
    if let Some(ref pid) = rec.pat_identifier {
        pf.push(("identifier", JsonValue::Array(vec![pid.to_json()])));
    }
    if rec.pat_family.is_some() || !rec.pat_given.is_empty() {
        let mut nf = Vec::new();
        if let Some(ref fam) = rec.pat_family {
            nf.push(("family", js(fam)));
        }
        if !rec.pat_given.is_empty() {
            nf.push((
                "given",
                JsonValue::Array(rec.pat_given.iter().map(|g| js(g)).collect()),
            ));
        }
        pf.push(("name", JsonValue::Array(vec![jobj(nf)])));
    }
    if let Some(ref g) = rec.pat_gender {
        pf.push(("gender", js(g)));
    }
    if let Some(bd) = rec.pat_birth_day {
        pf.push(("birthDate", js(&fmt_birth_date(bd))));
    }
    push(&mut entries, jobj(pf));

    // Optional Device (resource:1)
    if let Some(ref dev) = rec.device {
        let mut df: Vec<(&str, JsonValue)> = vec![
            ("resourceType", js("Device")),
            ("id", js("1")),
            ("meta", jmeta(PROF_DEVICE)),
        ];
        if let Some(ref u) = dev.udi {
            df.push((
                "udiCarrier",
                JsonValue::Array(vec![jobj(vec![("carrierHRF", js(u))])]),
            ));
        }
        if let Some(ref m) = dev.manufacturer {
            df.push(("manufacturer", js(m)));
        }
        if let Some(ref s) = dev.serial {
            df.push(("serialNumber", js(s)));
        }
        df.push((
            "deviceName",
            JsonValue::Array(vec![jobj(vec![
                ("name", js(&dev.name)),
                ("type", js("user-friendly-name")),
            ])]),
        ));
        if let Some(ref m) = dev.model {
            df.push(("modelNumber", js(m)));
        }
        df.push((
            "type",
            jobj(vec![
                (
                    "coding",
                    JsonValue::Array(vec![jobj(vec![
                        ("system", js(PHD_CS)),
                        ("code", js("528391")),
                        ("display", js("MDC_DEV_SPEC_PROFILE_BP")),
                    ])]),
                ),
                ("text", js("Blood pressure monitor")),
            ]),
        ));
        push(&mut entries, jobj(df));
    }

    // Optional Target Goal
    if let Some((tsys, tdia)) = rec.target {
        push(
            &mut entries,
            jobj(vec![
                ("resourceType", js("Goal")),
                ("id", js("bp-target")),
                ("meta", jmeta(PROF_GOAL)),
                ("lifecycleStatus", js("active")),
                ("description", jobj(vec![("text", js("Target home blood pressure"))])),
                ("subject", jobj(vec![("reference", js("resource:0"))])),
                (
                    "target",
                    JsonValue::Array(vec![
                        jobj(vec![
                            (
                                "measure",
                                jobj(vec![(
                                    "coding",
                                    JsonValue::Array(vec![jobj(vec![
                                        ("system", js(LOINC)),
                                        ("code", js("8480-6")),
                                        ("display", js("Systolic blood pressure")),
                                    ])]),
                                )]),
                            ),
                            (
                                "detailQuantity",
                                jobj(vec![
                                    ("value", jnum(tsys as u64)),
                                    ("comparator", js("<")),
                                    ("unit", js("mmHg")),
                                    ("system", js(UCUM)),
                                    ("code", js("mm[Hg]")),
                                ]),
                            ),
                        ]),
                        jobj(vec![
                            (
                                "measure",
                                jobj(vec![(
                                    "coding",
                                    JsonValue::Array(vec![jobj(vec![
                                        ("system", js(LOINC)),
                                        ("code", js("8462-4")),
                                        ("display", js("Diastolic blood pressure")),
                                    ])]),
                                )]),
                            ),
                            (
                                "detailQuantity",
                                jobj(vec![
                                    ("value", jnum(tdia as u64)),
                                    ("comparator", js("<")),
                                    ("unit", js("mmHg")),
                                    ("system", js(UCUM)),
                                    ("code", js("mm[Hg]")),
                                ]),
                            ),
                        ]),
                    ]),
                ),
            ]),
        );
    }

    // Summary Observations
    if let Some(es) = rec.summary_only {
        let win = WindowAvg {
            count: es.num_measurements as u32,
            first_min: es.start_min,
            last_min: es.end_min,
            avg_sys: es.avg_sys as u32,
            avg_dia: es.avg_dia as u32,
            hr_count: if es.avg_hr != 0 { 1 } else { 0 },
            avg_hr: es.avg_hr as u32,
            min_sys: 0,
            max_sys: 0,
            min_dia: 0,
            max_dia: 0,
        };
        let cat = classify_acc_aha_2017(win.avg_sys, win.avg_dia);
        let overall_idx = push(
            &mut entries,
            build_bp_avg_obs(
                "bp-average-overall",
                "Overall Average Blood Pressure",
                &win,
                rec.utc_offset_min,
                Some(cat),
                None,
                false,
                rec.device.is_some(),
            ),
        );
        push(
            &mut entries,
            build_bp_category_obs(overall_idx, cat, win.first_min, win.last_min, rec.utc_offset_min),
        );
    } else {
        let summary = compute_summary(&rec.readings);
        let ov_note = format!(
            "{} {} across {} {} (range {}-{}/{}-{} mmHg)",
            summary.overall.count,
            if summary.overall.count == 1 {
                "reading"
            } else {
                "readings"
            },
            summary.distinct_days,
            if summary.distinct_days == 1 {
                "day"
            } else {
                "days"
            },
            summary.overall.min_sys,
            summary.overall.max_sys,
            summary.overall.min_dia,
            summary.overall.max_dia
        );
        let overall_idx = push(
            &mut entries,
            build_bp_avg_obs(
                "bp-average-overall",
                "Overall Average Blood Pressure",
                &summary.overall,
                rec.utc_offset_min,
                Some(summary.category),
                Some(ov_note),
                true,
                false,
            ),
        );
        if summary.has_7d {
            let n7 = format!(
                "{} {} in recent 7-day window",
                summary.recent_7d.count,
                if summary.recent_7d.count == 1 {
                    "reading"
                } else {
                    "readings"
                }
            );
            push(
                &mut entries,
                build_bp_avg_obs(
                    "bp-average-7d",
                    "7-Day Recent Average Blood Pressure",
                    &summary.recent_7d,
                    rec.utc_offset_min,
                    None,
                    Some(n7),
                    true,
                    false,
                ),
            );
        }
        if summary.has_am {
            let nam = format!(
                "{} morning (04:00-11:59) {}",
                summary.am.count,
                if summary.am.count == 1 {
                    "reading"
                } else {
                    "readings"
                }
            );
            push(
                &mut entries,
                build_bp_avg_obs(
                    "bp-average-am",
                    "Morning (AM 04:00-11:59) Average Blood Pressure",
                    &summary.am,
                    rec.utc_offset_min,
                    None,
                    Some(nam),
                    true,
                    false,
                ),
            );
        }
        if summary.has_pm {
            let npm = format!(
                "{} afternoon/evening (12:00-23:59) {}",
                summary.pm.count,
                if summary.pm.count == 1 {
                    "reading"
                } else {
                    "readings"
                }
            );
            push(
                &mut entries,
                build_bp_avg_obs(
                    "bp-average-pm",
                    "Afternoon/Evening (PM 12:00-23:59) Average Blood Pressure",
                    &summary.pm,
                    rec.utc_offset_min,
                    None,
                    Some(npm),
                    true,
                    false,
                ),
            );
        }
        push(
            &mut entries,
            build_bp_category_obs(
                overall_idx,
                summary.category,
                summary.overall.first_min,
                summary.overall.last_min,
                rec.utc_offset_min,
            ),
        );

        // Individual BP Readings
        for (i, rd) in rec.readings.iter().enumerate() {
            let ts = fmt_local_ts(rd.time_min, rec.utc_offset_min);
            let mut rf: Vec<(&str, JsonValue)> = vec![
                ("resourceType", js("Observation")),
                ("id", js(&format!("bp-{i}"))),
                ("meta", jmeta(PROF_READING)),
                ("status", js("final")),
                ("category", jvital_signs_cat()),
                (
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jobj(vec![
                            ("system", js(LOINC)),
                            ("code", js("85354-9")),
                            (
                                "display",
                                js("Blood pressure panel with all children optional"),
                            ),
                        ])]),
                    )]),
                ),
                ("subject", jobj(vec![("reference", js("resource:0"))])),
                ("effectiveDateTime", js(&ts)),
                ("issued", js(&ts)),
                (
                    "performer",
                    JsonValue::Array(vec![jobj(vec![("reference", js("resource:0"))])]),
                ),
            ];
            if let Some(ref nt) = rd.note {
                rf.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(nt))])])));
            }
            match &rd.arm {
                AttrVal::None => {}
                AttrVal::BuiltIn(ARM_LEFT) => {
                    rf.push((
                        "bodySite",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jobj(vec![
                                ("system", js(SNOMED)),
                                ("code", js("368208006")),
                                ("display", js("Left upper arm structure")),
                            ])]),
                        )]),
                    ));
                }
                AttrVal::BuiltIn(ARM_RIGHT) => {
                    rf.push((
                        "bodySite",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jobj(vec![
                                ("system", js(SNOMED)),
                                ("code", js("368209003")),
                                ("display", js("Right upper arm structure")),
                            ])]),
                        )]),
                    ));
                }
                AttrVal::Custom(cc) => {
                    rf.push(("bodySite", cc.to_json()));
                }
                _ => {}
            }
            if rec.device.is_some() {
                rf.push(("device", jobj(vec![("reference", js("resource:1"))])));
            }

            let mut comps = vec![
                jobj(vec![
                    (
                        "code",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jobj(vec![
                                ("system", js(LOINC)),
                                ("code", js("8480-6")),
                                ("display", js("Systolic blood pressure")),
                            ])]),
                        )]),
                    ),
                    (
                        "valueQuantity",
                        jobj(vec![
                            ("value", jnum(rd.systolic as u64)),
                            ("unit", js("mmHg")),
                            ("system", js(UCUM)),
                            ("code", js("mm[Hg]")),
                        ]),
                    ),
                ]),
                jobj(vec![
                    (
                        "code",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jobj(vec![
                                ("system", js(LOINC)),
                                ("code", js("8462-4")),
                                ("display", js("Diastolic blood pressure")),
                            ])]),
                        )]),
                    ),
                    (
                        "valueQuantity",
                        jobj(vec![
                            ("value", jnum(rd.diastolic as u64)),
                            ("unit", js("mmHg")),
                            ("system", js(UCUM)),
                            ("code", js("mm[Hg]")),
                        ]),
                    ),
                ]),
            ];
            if rd.heart_rate != 0 {
                comps.push(jobj(vec![
                    (
                        "code",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jobj(vec![
                                ("system", js(LOINC)),
                                ("code", js("8867-4")),
                                ("display", js("Heart rate")),
                            ])]),
                        )]),
                    ),
                    (
                        "valueQuantity",
                        jobj(vec![
                            ("value", jnum(rd.heart_rate as u64)),
                            ("unit", js("/min")),
                            ("system", js(UCUM)),
                            ("code", js("/min")),
                        ]),
                    ),
                ]));
            }
            match &rd.posture {
                AttrVal::None => {}
                AttrVal::BuiltIn(p) => {
                    let (pcode, pdisp) = match *p {
                        POSTURE_SITTING => ("33586001", "Sitting position"),
                        POSTURE_STANDING => ("10904000", "Orthostatic body position"),
                        _ => ("40199007", "Supine body position"),
                    };
                    comps.push(jobj(vec![
                        (
                            "code",
                            jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jobj(vec![
                                    ("system", js(LOINC)),
                                    ("code", js("8361-8")),
                                    ("display", js("Bdy position with respect to gravity")),
                                ])]),
                            )]),
                        ),
                        (
                            "valueCodeableConcept",
                            jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jobj(vec![
                                    ("system", js(SNOMED)),
                                    ("code", js(pcode)),
                                    ("display", js(pdisp)),
                                ])]),
                            )]),
                        ),
                    ]));
                }
                AttrVal::Custom(cc) => {
                    comps.push(jobj(vec![
                        (
                            "code",
                            jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jobj(vec![
                                    ("system", js(LOINC)),
                                    ("code", js("8361-8")),
                                    ("display", js("Bdy position with respect to gravity")),
                                ])]),
                            )]),
                        ),
                        ("valueCodeableConcept", cc.to_json()),
                    ]));
                }
            }
            match &rd.cuff {
                AttrVal::None => {}
                AttrVal::BuiltIn(c) => {
                    let (ccode, cdisp) = match *c {
                        CUFF_PEDIATRIC => ("cuff-pediatric", "Pediatric"),
                        CUFF_SMALL => ("cuff-small", "Small adult"),
                        CUFF_STANDARD => ("cuff-standard", "Standard adult"),
                        CUFF_LARGE => ("cuff-large", "Large adult"),
                        _ => ("cuff-xl", "Extra-large adult"),
                    };
                    comps.push(jobj(vec![
                        (
                            "code",
                            jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jobj(vec![
                                    ("system", js(LOINC)),
                                    ("code", js("8358-4")),
                                    ("display", js("Blood pressure device Cuff size")),
                                ])]),
                            )]),
                        ),
                        (
                            "valueCodeableConcept",
                            jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jobj(vec![
                                    ("system", js(BP_SMBP_CS)),
                                    ("code", js(ccode)),
                                    ("display", js(cdisp)),
                                ])]),
                            )]),
                        ),
                    ]));
                }
                AttrVal::Custom(cc) => {
                    comps.push(jobj(vec![
                        (
                            "code",
                            jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jobj(vec![
                                    ("system", js(LOINC)),
                                    ("code", js("8358-4")),
                                    ("display", js("Blood pressure device Cuff size")),
                                ])]),
                            )]),
                        ),
                        ("valueCodeableConcept", cc.to_json()),
                    ]));
                }
            }
            if rd.irregular_pulse {
                comps.push(jobj(vec![
                    (
                        "code",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jobj(vec![
                                ("system", js(BP_SMBP_CS)),
                                ("code", js("irregular-pulse")),
                                ("display", js("Irregular pulse detected")),
                            ])]),
                        )]),
                    ),
                    ("valueBoolean", JsonValue::Bool(true)),
                ]));
            }
            rf.push(("component", JsonValue::Array(comps)));
            push(&mut entries, jobj(rf));
        }
    }

    let mut b_fields: Vec<(&str, JsonValue)> = vec![
        ("resourceType", js("Bundle")),
        ("meta", jmeta(PROF_BUNDLE)),
    ];
    if let Some(ref bid) = rec.identifier {
        b_fields.push(("identifier", bid.to_json()));
    }
    b_fields.push(("type", js("collection")));
    if let Some(ref ts) = rec.timestamp {
        b_fields.push(("timestamp", js(ts)));
    }
    b_fields.push(("entry", JsonValue::Array(entries)));
    jobj(b_fields)
}

// ---------------------------------------------------------------------------
// Open-World Zero-Coercion Mode (0-byte overhead on real FHIR Bundles)
// ---------------------------------------------------------------------------

fn strip_open_world(bundle: &JsonValue) -> JsonValue {
    let mut b = bundle.clone();
    match b.get("type").and_then(|v| v.as_str()) {
        None => {
            b.obj_set(String::from("type"), js(SENTINEL_ABSENT_TYPE));
        }
        Some(t) if t.starts_with(SENTINEL_ABSENT_TYPE) => {
            let escaped = format!("{t}!");
            b.obj_set(String::from("type"), js(&escaped));
        }
        _ => {}
    }
    b
}

fn hydrate_open_world(lean: &JsonValue) -> JsonValue {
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
    b
}

impl InvariantHook for BpSmbpInvariantHook {
    fn id(&self) -> &'static str {
        "bp-smbp-v3"
    }

    fn strip(&self, bundle: &JsonValue) -> Result<JsonValue> {
        check_no_dup_keys(bundle, 0)?;
        if is_closed_bp_bundle(bundle) {
            let rec = parse_closed_bp_bundle(bundle)?;
            Ok(project_closed_to_lean(&rec))
        } else {
            Ok(strip_open_world(bundle))
        }
    }

    fn hydrate(&self, lean: &JsonValue) -> Result<JsonValue> {
        if lean.get("type").is_none() {
            let rec = parse_lean_to_closed(lean)?;
            Ok(hydrate_bp_record(&rec))
        } else {
            Ok(hydrate_open_world(lean))
        }
    }
}
