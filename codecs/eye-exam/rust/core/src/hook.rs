//! Hook 1 (`EyeExamInvariantHook`) for `eye-exam` v3:
//!
//! - **Dual-Mode Contract:**
//!   1. **Closed-Profile Mode** (`Bundle.meta.profile` declares `shc2-eye-exam-bundle`):
//!      - Enforces strict closed-profile validation (rejecting all 11 negative profile fixtures
//!        and all invalid bounds, scientific notation, `-0`, excess precision, non-15-min TZ
//!        offsets, forged Snellen equivalents, missing prescribers, dangling/orphan references,
//!        unauthorized extensions, primitive extensions, and duplicate JSON keys).
//!      - Projects longitudinal visits, baseline targets/pachymetry/diagnosis/drops, and optical
//!        prescriptions into a compact schema-valid FHIR R4 flat-tuple Bundle (zero custom binary
//!        format, zero wire bytes for deterministic OD/OS `BodyStructure` stubs and derived
//!        Snellen components), expanding losslessly back to the exact canonical HL7 FHIR R4 Bundle.
//!   2. **Open-World Lossless Mode** (`Bundle.meta.profile` does NOT declare `shc2-eye-exam-bundle`):
//!      - Zero closed-profile rejections, zero coercion, zero reordering, 100% bit-for-bit
//!        lossless round-trip for real upstream HL7 Eyes on FHIR bundles!

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use shc2_codec_kit::{civil_from_days, days_from_civil, days_in_month};
use shc2_fhir_engine::{EngineError, InvariantHook, JsonValue, Result};

pub const SHC2_EYE_BUNDLE_PROFILE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-bundle";
const PROF_PATIENT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-patient";
const PROF_PRACTITIONER: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-practitioner";
const PROF_ORGANIZATION: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-organization";
const PROF_BODY_STRUCTURE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-body-structure";
const PROF_CONDITION: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-condition";
const PROF_MED_STMT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-medication-statement";
const PROF_GOAL: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-target-iop-goal";
const PROF_PACHY: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-pachymetry-obs";
const PROF_IOP: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-iop-obs";
const PROF_VA: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-va-obs";
const PROF_CD: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-cup-disc-obs";
const PROF_VF: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-vf-obs";
const PROF_RNFL: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rnfl-obs";
const PROF_REFRACTION: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-refraction-obs";
const PROF_VISION_RX: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-vision-prescription";
const PROF_PD: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-pd-obs";

const EXT_RX_EXPIRATION: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration";
const EXT_BODY_SITE: &str = "http://hl7.org/fhir/StructureDefinition/bodySite";
const EXT_DAR: &str = "http://hl7.org/fhir/StructureDefinition/data-absent-reason";

const CS_LOINC: &str = "http://loinc.org";
const CS_SNOMED: &str = "http://snomed.info/sct";
const CS_UCUM: &str = "http://unitsofmeasure.org";
const CS_OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
const CS_COND_CLIN: &str = "http://terminology.hl7.org/CodeSystem/condition-clinical";
const CS_COND_VER: &str = "http://terminology.hl7.org/CodeSystem/condition-ver-status";
const CS_COND_CAT: &str = "http://terminology.hl7.org/CodeSystem/condition-category";
const CS_US_NPI: &str = "http://hl7.org/fhir/sid/us-npi";
const CS_EYE: &str = "https://lab.smarthealth.cards/CodeSystem/eye-exam";
const CS_PRODUCT: &str = "http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct";

const MIN_YEAR: i32 = 1900;
const MAX_YEAR: i32 = 2155;
const MAX_DATE_DAYS: u32 = 93_501;
const EPOCH_1900_DAYS: i64 = days_from_civil(1900, 1, 1);

const TZ_Q15_MIN: i8 = -48;
const TZ_Q15_MAX: i8 = 56;

const MAX_GIVEN: usize = 4;
const MAX_PRACTITIONERS: usize = 5;
const MAX_VISITS: usize = 64;
const MAX_PRESCRIPTIONS: usize = 4;
const MAX_LENS_SPECS: usize = 4;
const MAX_PRISM: usize = 2;
const MAX_EXPIRES_OFFSET: u32 = 4095;

const MAX_NAME_PART_LEN: usize = 64;
const MAX_CLINICIAN_NAME_LEN: usize = 80;
const MAX_CLINIC_NAME_LEN: usize = 96;
const MAX_PHONE_LEN: usize = 32;
const MAX_DROP_REGIMEN_LEN: usize = 160;
const MAX_VISIT_NOTE_LEN: usize = 160;
const MAX_LENS_COLOR_LEN: usize = 32;
const MAX_LENS_BRAND_LEN: usize = 64;
const MAX_LENS_NOTE_LEN: usize = 128;
const MAX_METHOD_SYSTEM_LEN: usize = 128;
const MAX_METHOD_CODE_LEN: usize = 64;
const MAX_METHOD_DISPLAY_LEN: usize = 80;
const MAX_METHOD_TEXT_LEN: usize = 80;
const MAX_CC_CODINGS: usize = 4;
const MAX_CC_SYSTEM_LEN: usize = 128;
const MAX_CC_CODE_LEN: usize = 64;
const MAX_CC_DISPLAY_LEN: usize = 128;
const MAX_CC_TEXT_LEN: usize = 160;

// Exact numeric bounds
const TARGET_IOP_MIN: i64 = 5;
const TARGET_IOP_MAX: i64 = 40;
const PACHY_MIN: i64 = 350;
const PACHY_MAX: i64 = 750;
const IOP_TENTHS_MIN: i64 = 30;
const IOP_TENTHS_MAX: i64 = 800;
const VA_LOGMAR_MIN: i64 = -30;
const VA_LOGMAR_MAX: i64 = 300;
const CD_TENTHS_MIN: i64 = 1;
const CD_TENTHS_MAX: i64 = 10;
const VF_MD_MIN: i64 = -350;
const VF_MD_MAX: i64 = 100;
const VF_PSD_MIN: i64 = 0;
const VF_PSD_MAX: i64 = 200;
const RNFL_MIN: i64 = 30;
const RNFL_MAX: i64 = 150;
const PD_BINOC_H_MIN: i64 = 90;
const PD_BINOC_H_MAX: i64 = 160;
const PD_MONO_H_MIN: i64 = 40;
const PD_MONO_H_MAX: i64 = 90;
const SPHERE_Q_MIN: i64 = -100;
const SPHERE_Q_MAX: i64 = 100;
const CYL_Q_MIN: i64 = -48;
const CYL_Q_MAX: i64 = 48;
const AXIS_MIN: i64 = 1;
const AXIS_MAX: i64 = 180;
const ADD_Q_MIN: i64 = 1;
const ADD_Q_MAX: i64 = 20;
const PRISM_Q_MIN: i64 = 1;
const PRISM_Q_MAX: i64 = 80;
const BACK_CURVE_C_MIN: i64 = 600;
const BACK_CURVE_C_MAX: i64 = 1100;
const DIAMETER_T_MIN: i64 = 80;
const DIAMETER_T_MAX: i64 = 180;
const DURATION_MIN: i64 = 1;
const DURATION_MAX: i64 = 365;

/// `round(1000 * 10^(r/100))` for `r = 0..99` (exact pure-integer Snellen conversion).
const POW10_X1000: [u16; 100] = [
    1000, 1023, 1047, 1072, 1096, 1122, 1148, 1175, 1202, 1230, 1259, 1288, 1318, 1349, 1380,
    1413, 1445, 1479, 1514, 1549, 1585, 1622, 1660, 1698, 1738, 1778, 1820, 1862, 1905, 1950,
    1995, 2042, 2089, 2138, 2188, 2239, 2291, 2344, 2399, 2455, 2512, 2570, 2630, 2692, 2754,
    2818, 2884, 2951, 3020, 3090, 3162, 3236, 3311, 3388, 3467, 3548, 3631, 3715, 3802, 3890,
    3981, 4074, 4169, 4266, 4365, 4467, 4571, 4677, 4786, 4898, 5012, 5129, 5248, 5370, 5495,
    5623, 5754, 5888, 6026, 6166, 6310, 6457, 6607, 6761, 6918, 7079, 7244, 7413, 7586, 7762,
    7943, 8128, 8318, 8511, 8710, 8913, 9120, 9333, 9550, 9772,
];

// ---------------------------------------------------------------------------
// JSON & Formatting Helpers
// ---------------------------------------------------------------------------

fn js(s: &str) -> JsonValue {
    JsonValue::String(String::from(s))
}

fn jnum(s: String) -> JsonValue {
    JsonValue::Number(s)
}

fn jobj(pairs: Vec<(&str, JsonValue)>) -> JsonValue {
    JsonValue::Object(
        pairs
            .into_iter()
            .map(|(k, v)| (String::from(k), v))
            .collect(),
    )
}

fn jcoding(system: &str, code: &str, display: &str) -> JsonValue {
    jobj(vec![
        ("system", js(system)),
        ("code", js(code)),
        ("display", js(display)),
    ])
}

fn jref(r: &str) -> JsonValue {
    jobj(vec![("reference", js(r))])
}

fn jmeta_prof(url: &str) -> JsonValue {
    jobj(vec![("profile", JsonValue::Array(vec![js(url)]))])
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

fn fmt_tenths(val: i32) -> String {
    let sign = if val < 0 { "-" } else { "" };
    let abs = val.unsigned_abs();
    let whole = abs / 10;
    let frac = abs % 10;
    if frac == 0 {
        format!("{sign}{whole}")
    } else {
        format!("{sign}{whole}.{frac}")
    }
}

fn fmt_hundredths(val: i32) -> String {
    let sign = if val < 0 { "-" } else { "" };
    let abs = val.unsigned_abs();
    let whole = abs / 100;
    let frac = abs % 100;
    if frac == 0 {
        format!("{sign}{whole}")
    } else if frac % 10 == 0 {
        format!("{sign}{whole}.{}", frac / 10)
    } else {
        format!("{sign}{whole}.{frac:02}")
    }
}

fn fmt_quarter(q: i32) -> String {
    let sign = if q < 0 { "-" } else { "" };
    let abs = q.unsigned_abs();
    let whole = abs / 4;
    match abs % 4 {
        0 => format!("{sign}{whole}"),
        1 => format!("{sign}{whole}.25"),
        2 => format!("{sign}{whole}.5"),
        _ => format!("{sign}{whole}.75"),
    }
}

fn fmt_half(h: u32) -> String {
    let whole = h / 2;
    if h % 2 == 1 {
        format!("{whole}.5")
    } else {
        whole.to_string()
    }
}

fn fmt_snellen(logmar_h: i16) -> String {
    let landmark: Option<&str> = match logmar_h {
        -30 => Some("20/10"),
        -20 => Some("20/12.5"),
        -10 => Some("20/16"),
        0 => Some("20/20"),
        10 => Some("20/25"),
        18 => Some("20/30"),
        20 => Some("20/32"),
        30 => Some("20/40"),
        40 => Some("20/50"),
        48 => Some("20/60"),
        50 => Some("20/63"),
        54 => Some("20/70"),
        60 => Some("20/80"),
        70 => Some("20/100"),
        80 => Some("20/125"),
        88 => Some("20/150"),
        90 => Some("20/160"),
        100 => Some("20/200"),
        110 => Some("20/250"),
        120 => Some("20/320"),
        130 => Some("20/400"),
        140 => Some("20/500"),
        150 => Some("20/630"),
        160 => Some("20/800"),
        170 => Some("20/1000"),
        180..=214 => Some("CF"),
        215..=254 => Some("HM"),
        255..=289 => Some("LP"),
        290..=300 => Some("NLP"),
        _ => None,
    };
    if let Some(s) = landmark {
        return String::from(s);
    }
    let shifted = (logmar_h as i32) + 100;
    let rem = (shifted % 100) as usize;
    let mant = POW10_X1000[rem] as u64;
    let denom = if logmar_h < 0 {
        (2 * mant + 500) / 1000
    } else if logmar_h < 100 {
        (20 * mant + 500) / 1000
    } else {
        (200 * mant + 500) / 1000
    };
    format!("20/{denom}")
}

fn fmt_iso_date(days: u32) -> String {
    let (y, mo, d) = civil_from_days(EPOCH_1900_DAYS + days as i64);
    format!("{y:04}-{mo:02}-{d:02}")
}

fn fmt_visit_effective(days: u32, has_time: bool, time_min: u16, tz_q15: i8) -> String {
    let base = fmt_iso_date(days);
    if !has_time {
        return base;
    }
    let hh = (time_min / 60) as u32;
    let mm = (time_min % 60) as u32;
    let sign = if tz_q15 < 0 { '-' } else { '+' };
    let abs_min = (tz_q15.unsigned_abs() as u32) * 15;
    let oh = abs_min / 60;
    let om = abs_min % 60;
    format!("{base}T{hh:02}:{mm:02}:00{sign}{oh:02}:{om:02}")
}

fn parse_digits_u32(b: &[u8]) -> Result<u32> {
    if b.is_empty() {
        return Err(EngineError::Malformed("expected digits"));
    }
    let mut v = 0u32;
    for &c in b {
        if !c.is_ascii_digit() {
            return Err(EngineError::Malformed("expected ASCII digit"));
        }
        v = v
            .checked_mul(10)
            .and_then(|x| x.checked_add((c - b'0') as u32))
            .ok_or(EngineError::Malformed("digit overflow"))?;
    }
    Ok(v)
}

fn parse_iso_date(s: &str) -> Result<u32> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return Err(EngineError::Malformed("expected YYYY-MM-DD date"));
    }
    let y = parse_digits_u32(&b[0..4])? as i32;
    let mo = parse_digits_u32(&b[5..7])?;
    let d = parse_digits_u32(&b[8..10])?;
    if !(MIN_YEAR..=MAX_YEAR).contains(&y)
        || !(1..=12).contains(&mo)
        || d < 1
        || d > days_in_month(y as u32, mo)
    {
        return Err(EngineError::Malformed("calendar date out of range"));
    }
    let days = days_from_civil(y, mo, d) - EPOCH_1900_DAYS;
    if days < 0 || days > MAX_DATE_DAYS as i64 {
        return Err(EngineError::Malformed("date offset out of range"));
    }
    Ok(days as u32)
}

fn parse_visit_effective(s: &str) -> Result<(u32, bool, u16, i8)> {
    let b = s.as_bytes();
    if b.len() == 10 {
        return Ok((parse_iso_date(s)?, false, 0, 0));
    }
    if b.len() != 20 && b.len() != 25 {
        return Err(EngineError::Malformed(
            "expected YYYY-MM-DD or YYYY-MM-DDTHH:MM:00±HH:MM",
        ));
    }
    let days = parse_iso_date(&s[0..10])?;
    if b[10] != b'T' || b[13] != b':' || b[16] != b':' || b[17] != b'0' || b[18] != b'0' {
        return Err(EngineError::Malformed("invalid visit effectiveDateTime format"));
    }
    let hh = parse_digits_u32(&b[11..13])?;
    let mm = parse_digits_u32(&b[14..16])?;
    if hh > 23 || mm > 59 {
        return Err(EngineError::Malformed("visit time out of range"));
    }
    let time_min = (hh * 60 + mm) as u16;
    if b.len() == 20 {
        if b[19] != b'Z' {
            return Err(EngineError::Malformed("expected Z or ±HH:MM timezone offset"));
        }
        return Ok((days, true, time_min, 0));
    }
    let sign_b = b[19];
    if (sign_b != b'+' && sign_b != b'-') || b[22] != b':' {
        return Err(EngineError::Malformed(
            "invalid timezone offset in effectiveDateTime",
        ));
    }
    let oh = parse_digits_u32(&b[20..22])?;
    let om = parse_digits_u32(&b[23..25])?;
    if oh > 14 || om >= 60 || om % 15 != 0 {
        return Err(EngineError::Malformed(
            "timezone offset must be a 15-minute multiple in -12:00..=+14:00",
        ));
    }
    if sign_b == b'-' && oh == 0 && om == 0 {
        return Err(EngineError::Malformed(
            "negative zero timezone offset -00:00 is not allowed",
        ));
    }
    let abs_q15 = (oh * 4 + om / 15) as i32;
    let q15 = if sign_b == b'-' { -abs_q15 } else { abs_q15 };
    if q15 < TZ_Q15_MIN as i32 || q15 > TZ_Q15_MAX as i32 {
        return Err(EngineError::Malformed(
            "timezone offset out of -12:00..=+14:00 range",
        ));
    }
    Ok((days, true, time_min, q15 as i8))
}

fn validate_text(s: &str, max_len: usize) -> Result<()> {
    let b = s.as_bytes();
    if b.is_empty() {
        return Err(EngineError::Malformed("text must not be empty"));
    }
    if b.len() > max_len {
        return Err(EngineError::Limit("text exceeds max length"));
    }
    if b.iter().any(|&c| c < 0x20 || c == 0x7f) {
        return Err(EngineError::Malformed("control character in text"));
    }
    Ok(())
}

fn parse_fixed_scaled_i64(
    raw: &str,
    max_dp: u8,
    scale_pow10: i64,
    step_div: i64,
    min: i64,
    max: i64,
) -> Result<i64> {
    let b = raw.as_bytes();
    if b.is_empty() {
        return Err(EngineError::Malformed("empty number"));
    }
    if b.iter().any(|&c| c == b'e' || c == b'E') {
        return Err(EngineError::Malformed("scientific notation is not allowed"));
    }
    let (neg, rest) = if b[0] == b'-' {
        (true, &b[1..])
    } else {
        (false, b)
    };
    if rest.is_empty() {
        return Err(EngineError::Malformed("invalid number"));
    }
    let mut dot_pos: Option<usize> = None;
    for (i, &c) in rest.iter().enumerate() {
        if c == b'.' {
            if dot_pos.is_some() {
                return Err(EngineError::Malformed("invalid number"));
            }
            dot_pos = Some(i);
        } else if !c.is_ascii_digit() {
            return Err(EngineError::Malformed("invalid digit in number"));
        }
    }
    let (int_part, frac_part_raw) = match dot_pos {
        Some(p) => (&rest[..p], &rest[p + 1..]),
        None => (rest, &[][..]),
    };
    if int_part.is_empty() || (int_part.len() > 1 && int_part[0] == b'0') {
        return Err(EngineError::Malformed("invalid integer part in number"));
    }
    if dot_pos.is_some() && frac_part_raw.is_empty() {
        return Err(EngineError::Malformed("trailing decimal point"));
    }
    let mut frac_len = frac_part_raw.len();
    while frac_len > 0 && frac_part_raw[frac_len - 1] == b'0' {
        frac_len -= 1;
    }
    if frac_len > max_dp as usize {
        return Err(EngineError::Malformed(
            "number exceeds permitted decimal precision",
        ));
    }
    let frac_part = &frac_part_raw[..frac_len];

    let mut whole: i64 = 0;
    for &c in int_part {
        whole = whole
            .checked_mul(10)
            .and_then(|x| x.checked_add((c - b'0') as i64))
            .ok_or(EngineError::Malformed("number overflow"))?;
    }
    let mut frac: i64 = 0;
    for &c in frac_part {
        frac = frac
            .checked_mul(10)
            .and_then(|x| x.checked_add((c - b'0') as i64))
            .ok_or(EngineError::Malformed("number overflow"))?;
    }
    for _ in 0..(max_dp as usize - frac_part.len()) {
        frac = frac
            .checked_mul(10)
            .ok_or(EngineError::Malformed("number overflow"))?;
    }
    let abs_scaled = whole
        .checked_mul(scale_pow10)
        .and_then(|x| x.checked_add(frac))
        .ok_or(EngineError::Malformed("number overflow"))?;
    if neg && abs_scaled == 0 {
        return Err(EngineError::Malformed("negative zero is not allowed"));
    }
    if abs_scaled % step_div != 0 {
        return Err(EngineError::Malformed(
            "number is not an exact multiple of required step",
        ));
    }
    let units = abs_scaled / step_div;
    let signed = if neg { -units } else { units };
    if signed < min || signed > max {
        return Err(EngineError::Malformed("number out of range"));
    }
    Ok(signed)
}

fn check_keys(v: &JsonValue, allowed: &[&str]) -> Result<()> {
    let Some(entries) = v.as_object() else {
        return Err(EngineError::Malformed("expected JSON object"));
    };
    for (k, _) in entries {
        if !allowed.iter().any(|&a| a == k.as_str()) {
            return Err(EngineError::Malformed(
                "unexpected key in closed eye-exam object",
            ));
        }
    }
    Ok(())
}

fn check_no_dup_prim_ctrl(v: &JsonValue, depth: usize) -> Result<()> {
    if depth > 64 {
        return Err(EngineError::Limit("JSON nesting depth exceeded"));
    }
    match v {
        JsonValue::String(s) => {
            if s.bytes().any(|b| b < 0x20 || b == 0x7f) {
                return Err(EngineError::Malformed(
                    "ASCII control characters are forbidden in closed eye-exam profile",
                ));
            }
        }
        JsonValue::Array(arr) => {
            for item in arr {
                check_no_dup_prim_ctrl(item, depth + 1)?;
            }
        }
        JsonValue::Object(entries) => {
            for (i, (k, val)) in entries.iter().enumerate() {
                if k.starts_with('_') {
                    return Err(EngineError::Malformed(
                        "primitive extensions (_*) are forbidden in closed eye-exam profile",
                    ));
                }
                if k == "contained" || k == "modifierExtension" {
                    return Err(EngineError::Malformed(
                        "contained/modifierExtension are forbidden in closed eye-exam profile",
                    ));
                }
                for (prev_k, _) in &entries[..i] {
                    if prev_k == k {
                        return Err(EngineError::Malformed("duplicate JSON object key"));
                    }
                }
                check_no_dup_prim_ctrl(val, depth + 1)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn check_resource_meta_closed(res: &JsonValue) -> Result<()> {
    if let Some(meta) = res.get("meta") {
        check_keys(meta, &["profile"])?;
        if let Some(profs) = meta.get("profile") {
            let arr = profs
                .as_array()
                .ok_or(EngineError::Malformed("meta.profile must be array"))?;
            for p in arr {
                let s = p
                    .as_str()
                    .ok_or(EngineError::Malformed("meta.profile item must be string"))?;
                validate_text(s, 256)?;
            }
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Closed-Profile Domain Model (Zero-Float, Lossless Bijection)
// ---------------------------------------------------------------------------

#[derive(Clone, Default)]
struct CcCoding {
    system: Option<String>,
    code: Option<String>,
    display: Option<String>,
}

#[derive(Clone, Default)]
struct CcVal {
    codings: Vec<CcCoding>,
    text: Option<String>,
}

impl CcVal {
    fn to_json(&self) -> JsonValue {
        let mut fields = Vec::new();
        if !self.codings.is_empty() {
            let cs = self
                .codings
                .iter()
                .map(|c| {
                    let mut cf = Vec::new();
                    if let Some(s) = &c.system {
                        cf.push(("system", js(s)));
                    }
                    if let Some(code) = &c.code {
                        cf.push(("code", js(code)));
                    }
                    if let Some(d) = &c.display {
                        cf.push(("display", js(d)));
                    }
                    jobj(cf)
                })
                .collect();
            fields.push(("coding", JsonValue::Array(cs)));
        }
        if let Some(t) = &self.text {
            fields.push(("text", js(t)));
        }
        jobj(fields)
    }
}

fn parse_closed_cc(v: &JsonValue) -> Result<CcVal> {
    check_keys(v, &["coding", "text"])?;
    let mut out = CcVal::default();
    if let Some(c_arr) = v.get("coding") {
        let arr = c_arr
            .as_array()
            .ok_or(EngineError::Malformed("CodeableConcept.coding must be array"))?;
        if arr.is_empty() || arr.len() > MAX_CC_CODINGS {
            return Err(EngineError::Malformed(
                "CodeableConcept.coding must have 1..=4 entries",
            ));
        }
        for c in arr {
            check_keys(c, &["system", "code", "display"])?;
            let system = match c.get("system") {
                Some(s) => {
                    let st = s
                        .as_str()
                        .ok_or(EngineError::Malformed("Coding.system must be string"))?;
                    validate_text(st, MAX_CC_SYSTEM_LEN)?;
                    Some(String::from(st))
                }
                None => None,
            };
            let code = match c.get("code") {
                Some(s) => {
                    let st = s
                        .as_str()
                        .ok_or(EngineError::Malformed("Coding.code must be string"))?;
                    validate_text(st, MAX_CC_CODE_LEN)?;
                    Some(String::from(st))
                }
                None => None,
            };
            let display = match c.get("display") {
                Some(s) => {
                    let st = s
                        .as_str()
                        .ok_or(EngineError::Malformed("Coding.display must be string"))?;
                    validate_text(st, MAX_CC_DISPLAY_LEN)?;
                    Some(String::from(st))
                }
                None => None,
            };
            if system.is_none() && code.is_none() && display.is_none() {
                return Err(EngineError::Malformed("empty Coding"));
            }
            out.codings.push(CcCoding {
                system,
                code,
                display,
            });
        }
    }
    if let Some(t) = v.get("text") {
        let ts = t
            .as_str()
            .ok_or(EngineError::Malformed("CodeableConcept.text must be string"))?;
        validate_text(ts, MAX_CC_TEXT_LEN)?;
        out.text = Some(String::from(ts));
    }
    if out.codings.is_empty() && out.text.is_none() {
        return Err(EngineError::Malformed("empty CodeableConcept"));
    }
    Ok(out)
}

fn check_single_coding_cc(v: &JsonValue, expected_sys: &str, expected_code: &str) -> Result<()> {
    let cc = parse_closed_cc(v)?;
    if cc.text.is_some() || cc.codings.len() != 1 {
        return Err(EngineError::Malformed(
            "expected single-coding CodeableConcept without text",
        ));
    }
    if cc.codings[0].system.as_deref() != Some(expected_sys)
        || cc.codings[0].code.as_deref() != Some(expected_code)
    {
        return Err(EngineError::Malformed("unexpected CodeableConcept coding"));
    }
    Ok(())
}

fn parse_closed_ucum_qty(
    v: &JsonValue,
    expected_code: &str,
    alt_units: &[&str],
    max_dp: u8,
    scale_pow10: i64,
    step_div: i64,
    min: i64,
    max: i64,
) -> Result<i64> {
    check_keys(v, &["value", "unit", "system", "code"])?;
    let val_raw = v
        .get("value")
        .and_then(|x| x.as_number_str())
        .ok_or(EngineError::Malformed("Quantity.value must be number"))?;
    let unit = v
        .get("unit")
        .and_then(|x| x.as_str())
        .ok_or(EngineError::Malformed("Quantity.unit required"))?;
    let system = v
        .get("system")
        .and_then(|x| x.as_str())
        .ok_or(EngineError::Malformed("Quantity.system required"))?;
    let code = v
        .get("code")
        .and_then(|x| x.as_str())
        .ok_or(EngineError::Malformed("Quantity.code required"))?;
    if system != CS_UCUM {
        return Err(EngineError::Malformed(
            "Quantity.system must be http://unitsofmeasure.org",
        ));
    }
    if code != expected_code {
        return Err(EngineError::Malformed("unexpected UCUM Quantity.code"));
    }
    if unit != expected_code && !alt_units.contains(&unit) {
        return Err(EngineError::Malformed("unexpected Quantity.unit"));
    }
    parse_fixed_scaled_i64(val_raw, max_dp, scale_pow10, step_div, min, max)
}

#[derive(Clone, Default)]
struct EyePatient {
    family: Option<String>,
    given: Vec<String>,
    gender: Option<String>,
    birth_date_days: Option<u32>,
}

#[derive(Clone, Default)]
struct EyePractitioner {
    npi: Option<String>, // exact 10 ASCII digits
    name: Option<String>,
    phone: Option<String>,
}

impl EyePractitioner {
    fn is_empty(&self) -> bool {
        self.npi.is_none() && self.name.is_none() && self.phone.is_none()
    }
}

#[derive(Clone, Default)]
struct EyeOrg {
    present: bool,
    name: String,
    phone: Option<String>,
}

#[derive(Clone, PartialEq, Eq)]
enum DxKind {
    None,
    Suspect,
    Poag,
    Pacg,
    Ntg,
    Secondary,
    Oht,
    Custom,
}

#[derive(Clone, Default)]
struct EyeBaseline {
    target_od: Option<u8>,
    target_os: Option<u8>,
    pachy_od: Option<u16>,
    pachy_os: Option<u16>,
    dx: Option<DxKind>,
    dx_unconfirmed: bool,
    dx_cc: Option<CcVal>,
    drop_regimen: Option<String>,
}

impl EyeBaseline {
    fn is_empty(&self) -> bool {
        self.target_od.is_none()
            && self.target_os.is_none()
            && self.pachy_od.is_none()
            && self.pachy_os.is_none()
            && self.dx.is_none()
            && self.drop_regimen.is_none()
    }
}

#[derive(Clone)]
enum TonoMethod {
    Goldmann,
    IcareRebound,
    Tonopen,
    NonContactAir,
    Pneumatonometry,
    Perkins,
    Other,
    Custom(CcVal),
}

#[derive(Clone, Default)]
struct Refraction {
    sphere_q: Option<i16>,
    cyl_q: Option<i16>,
    axis: Option<u8>,
}

#[derive(Clone, Default)]
struct EyeMeas {
    iop_tenths: Option<u16>,
    method: Option<TonoMethod>,
    va_uncorr: Option<i16>,
    va_habitual: Option<i16>,
    va_corr: Option<i16>,
    cd_tenths: Option<u8>,
    vf_md_tenths: Option<i16>,
    vf_psd_tenths: Option<u16>,
    rnfl_um: Option<u16>,
    refraction: Option<Refraction>,
}

impl EyeMeas {
    fn is_empty(&self) -> bool {
        self.iop_tenths.is_none()
            && self.va_uncorr.is_none()
            && self.va_habitual.is_none()
            && self.va_corr.is_none()
            && self.cd_tenths.is_none()
            && self.vf_md_tenths.is_none()
            && self.vf_psd_tenths.is_none()
            && self.rnfl_um.is_none()
            && self.refraction.is_none()
    }
}

#[derive(Clone, Default)]
struct EyeVisit {
    date_days: u32,
    has_time: bool,
    time_min: u16,
    tz_q15: i8,
    od: EyeMeas,
    os: EyeMeas,
    note: Option<String>,
}

impl EyeVisit {
    fn sort_key(&self) -> (u32, bool, u16, i8) {
        (self.date_days, self.has_time, self.time_min, self.tz_q15)
    }
}

#[derive(Clone)]
struct PrismVal {
    amount_q: u8,
    base: &'static str,
}

#[derive(Clone)]
struct LensDur {
    value: u16,
    unit: &'static str, // "d" | "wk" | "mo" | "a"
}

#[derive(Clone)]
enum ProductKind {
    Lens,
    Contact,
    Custom(CcVal),
}

#[derive(Clone)]
struct LensSpecVal {
    product: ProductKind,
    eye: &'static str, // "right" | "left"
    sphere_q: Option<i16>,
    cylinder_q: Option<i16>,
    axis: Option<u8>,
    prism: Vec<PrismVal>,
    add_q: Option<u8>,
    power_q: Option<i16>,
    back_curve_c: Option<u16>,
    diameter_t: Option<u8>,
    duration: Option<LensDur>,
    color: Option<String>,
    brand: Option<String>,
    note: Option<String>,
}

#[derive(Clone)]
struct EyeRx {
    date_written_days: u32,
    expires_offset: Option<u16>,
    prescriber_idx: Option<usize>, // canonical index 0..practitioners.len()
    pd_h: Option<u8>,
    pd_right_h: Option<u8>,
    pd_left_h: Option<u8>,
    specs: Vec<LensSpecVal>,
}

impl EyeRx {
    fn has_any_pd(&self) -> bool {
        self.pd_h.is_some() || self.pd_right_h.is_some() || self.pd_left_h.is_some()
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ExamPerf {
    None,
    Prac0,
    Org,
}

struct EyeExamClosed {
    patient: EyePatient,
    practitioners: Vec<EyePractitioner>,
    org: EyeOrg,
    exam_perf: ExamPerf,
    baseline: EyeBaseline,
    visits: Vec<EyeVisit>,
    prescriptions: Vec<EyeRx>,
}

// ---------------------------------------------------------------------------
// Strict Closed-Profile Bundle Parser -> EyeExamClosed
// ---------------------------------------------------------------------------

fn resolve_ref(v: &JsonValue, ref_map: &BTreeMap<String, usize>) -> Result<usize> {
    check_keys(v, &["reference"])?;
    let r = v
        .get("reference")
        .and_then(|x| x.as_str())
        .ok_or(EngineError::Malformed("Reference.reference must be string"))?;
    ref_map
        .get(r)
        .copied()
        .ok_or(EngineError::Malformed("dangling internal reference"))
}

fn resolve_ref_or_dar_unknown(
    v: &JsonValue,
    ref_map: &BTreeMap<String, usize>,
) -> Result<Option<usize>> {
    if v.get("reference").is_some() {
        return Ok(Some(resolve_ref(v, ref_map)?));
    }
    check_keys(v, &["extension"])?;
    let exts = v
        .get("extension")
        .and_then(|x| x.as_array())
        .ok_or(EngineError::Malformed(
            "Reference requires reference or data-absent-reason extension",
        ))?;
    if exts.len() != 1 {
        return Err(EngineError::Malformed(
            "Reference DAR extension must have 1 entry",
        ));
    }
    check_keys(&exts[0], &["url", "valueCode"])?;
    if exts[0].get("url").and_then(|x| x.as_str()) != Some(EXT_DAR)
        || exts[0].get("valueCode").and_then(|x| x.as_str()) != Some("unknown")
    {
        return Err(EngineError::Malformed(
            "prescriber DAR extension must be data-absent-reason: unknown",
        ));
    }
    Ok(None)
}

fn parse_body_structure_res(
    res: &JsonValue,
    ref_map: &BTreeMap<String, usize>,
    pat_idx: usize,
) -> Result<bool> {
    check_keys(
        res,
        &[
            "resourceType",
            "id",
            "meta",
            "location",
            "locationQualifier",
            "patient",
        ],
    )?;
    check_resource_meta_closed(res)?;
    let loc = res
        .get("location")
        .ok_or(EngineError::Malformed("BodyStructure.location required"))?;
    check_single_coding_cc(loc, CS_SNOMED, "244486005")?;
    let quals = res
        .get("locationQualifier")
        .and_then(|x| x.as_array())
        .ok_or(EngineError::Malformed(
            "BodyStructure.locationQualifier required",
        ))?;
    if quals.len() != 1 {
        return Err(EngineError::Malformed(
            "BodyStructure.locationQualifier must have 1 entry",
        ));
    }
    let qcc = parse_closed_cc(&quals[0])?;
    if qcc.text.is_some() || qcc.codings.len() != 1 {
        return Err(EngineError::Malformed(
            "BodyStructure.locationQualifier must have 1 coding without text",
        ));
    }
    if qcc.codings[0].system.as_deref() != Some(CS_SNOMED) {
        return Err(EngineError::Malformed(
            "BodyStructure.locationQualifier must use SNOMED CT",
        ));
    }
    let is_od = match qcc.codings[0].code.as_deref() {
        Some("24028007") => true,
        Some("7771000") => false,
        _ => {
            return Err(EngineError::Malformed(
                "BodyStructure.locationQualifier must be SNOMED 24028007 or 7771000",
            ))
        }
    };
    let pat = res
        .get("patient")
        .ok_or(EngineError::Malformed("BodyStructure.patient required"))?;
    if resolve_ref(pat, ref_map)? != pat_idx {
        return Err(EngineError::Malformed(
            "BodyStructure.patient must reference Patient",
        ));
    }
    Ok(is_od)
}

fn parse_eye_body_site(
    node: &JsonValue,
    ref_map: &BTreeMap<String, usize>,
    bs_od_idx: Option<usize>,
    bs_os_idx: Option<usize>,
) -> Result<bool> {
    check_keys(node, &["extension", "coding"])?;
    let codings = node
        .get("coding")
        .and_then(|x| x.as_array())
        .ok_or(EngineError::Malformed("bodySite.coding required"))?;
    if codings.len() != 1 {
        return Err(EngineError::Malformed(
            "bodySite must carry 1 SNOMED eye coding",
        ));
    }
    check_keys(&codings[0], &["system", "code", "display"])?;
    if codings[0].get("system").and_then(|x| x.as_str()) != Some(CS_SNOMED) {
        return Err(EngineError::Malformed("bodySite.system must be SNOMED CT"));
    }
    let is_od = match codings[0].get("code").and_then(|x| x.as_str()) {
        Some("1290032005") => true,
        Some("1290031003") => false,
        _ => {
            return Err(EngineError::Malformed(
                "bodySite must be SNOMED 1290032005 (OD) or 1290031003 (OS)",
            ))
        }
    };
    let expected_bs = if is_od { bs_od_idx } else { bs_os_idx };
    if let Some(ext_val) = node.get("extension") {
        let exts = ext_val
            .as_array()
            .ok_or(EngineError::Malformed("bodySite.extension must be array"))?;
        if exts.len() != 1 {
            return Err(EngineError::Malformed(
                "bodySite.extension must have 1 entry",
            ));
        }
        check_keys(&exts[0], &["url", "valueReference"])?;
        if exts[0].get("url").and_then(|x| x.as_str()) != Some(EXT_BODY_SITE) {
            return Err(EngineError::Malformed("unexpected extension on bodySite"));
        }
        let vref = exts[0]
            .get("valueReference")
            .ok_or(EngineError::Malformed("bodySite extension missing valueReference"))?;
        let target = resolve_ref(vref, ref_map)?;
        if expected_bs != Some(target) {
            return Err(EngineError::Malformed(
                "bodySite BodyStructure reference disagrees with eye laterality",
            ));
        }
    }
    Ok(is_od)
}

fn parse_closed_eye_bundle(bundle: &JsonValue) -> Result<EyeExamClosed> {
    check_no_dup_prim_ctrl(bundle, 0)?;
    check_keys(bundle, &["resourceType", "meta", "type", "entry"])?;
    if bundle.get("type").and_then(|v| v.as_str()) != Some("collection") {
        return Err(EngineError::Malformed(
            "closed eye-exam Bundle.type must be \"collection\"",
        ));
    }
    let meta = bundle
        .get("meta")
        .ok_or(EngineError::Malformed("Bundle.meta required"))?;
    check_keys(meta, &["profile"])?;
    let profs = meta
        .get("profile")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Bundle.meta.profile missing"))?;
    if profs.len() != 1 || profs[0].as_str() != Some(SHC2_EYE_BUNDLE_PROFILE) {
        return Err(EngineError::Malformed(
            "Bundle.meta.profile must declare only shc2-eye-exam-bundle",
        ));
    }

    let entries = bundle
        .get("entry")
        .and_then(|e| e.as_array())
        .ok_or(EngineError::Malformed("Bundle.entry must be array"))?;
    if entries.is_empty() {
        return Err(EngineError::Malformed("Bundle.entry cannot be empty"));
    }

    // Build ref map & validate entry envelopes
    let mut ref_map: BTreeMap<String, usize> = BTreeMap::new();
    let mut full_urls: BTreeSet<String> = BTreeSet::new();
    for (idx, e) in entries.iter().enumerate() {
        check_keys(e, &["fullUrl", "resource"])?;
        let fu = e
            .get("fullUrl")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or(EngineError::Malformed("Bundle.entry missing fullUrl"))?;
        if !full_urls.insert(String::from(fu)) {
            return Err(EngineError::Malformed("duplicate Bundle.entry.fullUrl"));
        }
        ref_map.insert(String::from(fu), idx);
        let res = e
            .get("resource")
            .ok_or(EngineError::Malformed("Bundle.entry missing resource"))?;
        let rt = res
            .get("resourceType")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("resource missing resourceType"))?;
        if let Some(id) = res.get("id").and_then(|v| v.as_str()) {
            if !id.is_empty() {
                ref_map.insert(format!("{rt}/{id}"), idx);
            }
        }
    }

    // Pass 1: Patient, Practitioners, Organization
    let mut pat_entry_idx: Option<usize> = None;
    let mut patient = EyePatient::default();
    let mut raw_prac_entries: Vec<usize> = Vec::new();
    let mut raw_pracs: Vec<EyePractitioner> = Vec::new();
    let mut org_entry_idx: Option<usize> = None;
    let mut org = EyeOrg::default();

    for (idx, e) in entries.iter().enumerate() {
        let res = e.get("resource").unwrap();
        let rt = res.get("resourceType").and_then(|v| v.as_str()).unwrap();
        match rt {
            "Patient" => {
                if pat_entry_idx.is_some() {
                    return Err(EngineError::Malformed(
                        "eye-exam Bundle must contain exactly 1 Patient",
                    ));
                }
                check_keys(
                    res,
                    &["resourceType", "id", "meta", "name", "gender", "birthDate"],
                )?;
                check_resource_meta_closed(res)?;
                if let Some(names_v) = res.get("name") {
                    let names = names_v
                        .as_array()
                        .ok_or(EngineError::Malformed("Patient.name must be array"))?;
                    if names.len() != 1 {
                        return Err(EngineError::Malformed(
                            "Patient.name must have 1 entry when present",
                        ));
                    }
                    check_keys(&names[0], &["family", "given"])?;
                    if let Some(fam) = names[0].get("family") {
                        let fs = fam
                            .as_str()
                            .ok_or(EngineError::Malformed("Patient.name.family must be string"))?;
                        validate_text(fs, MAX_NAME_PART_LEN)?;
                        patient.family = Some(String::from(fs));
                    }
                    if let Some(giv) = names[0].get("given") {
                        let ga = giv
                            .as_array()
                            .ok_or(EngineError::Malformed("Patient.name.given must be array"))?;
                        if ga.is_empty() || ga.len() > MAX_GIVEN {
                            return Err(EngineError::Malformed(
                                "Patient.name.given must have 1..=4 entries",
                            ));
                        }
                        for g in ga {
                            let gs = g
                                .as_str()
                                .ok_or(EngineError::Malformed("given must be string"))?;
                            validate_text(gs, MAX_NAME_PART_LEN)?;
                            patient.given.push(String::from(gs));
                        }
                    }
                    if patient.family.is_none() && patient.given.is_empty() {
                        return Err(EngineError::Malformed(
                            "Patient.name[0] requires family or given",
                        ));
                    }
                }
                if let Some(gv) = res.get("gender") {
                    let gs = gv
                        .as_str()
                        .ok_or(EngineError::Malformed("Patient.gender must be string"))?;
                    if !matches!(gs, "male" | "female" | "other" | "unknown") {
                        return Err(EngineError::Malformed("invalid Patient.gender"));
                    }
                    patient.gender = Some(String::from(gs));
                }
                if let Some(bd) = res.get("birthDate") {
                    let bs = bd
                        .as_str()
                        .ok_or(EngineError::Malformed("Patient.birthDate must be string"))?;
                    patient.birth_date_days = Some(parse_iso_date(bs)?);
                }
                pat_entry_idx = Some(idx);
            }
            "Practitioner" => {
                if raw_pracs.len() >= MAX_PRACTITIONERS {
                    return Err(EngineError::Limit("too many Practitioner resources (max 5)"));
                }
                check_keys(
                    res,
                    &["resourceType", "id", "meta", "identifier", "name", "telecom"],
                )?;
                check_resource_meta_closed(res)?;
                let mut pr = EyePractitioner::default();
                if let Some(ids_v) = res.get("identifier") {
                    let ids = ids_v
                        .as_array()
                        .ok_or(EngineError::Malformed("Practitioner.identifier must be array"))?;
                    if ids.len() != 1 {
                        return Err(EngineError::Malformed(
                            "Practitioner.identifier must have 1 entry",
                        ));
                    }
                    check_keys(&ids[0], &["system", "value"])?;
                    if ids[0].get("system").and_then(|v| v.as_str()) != Some(CS_US_NPI) {
                        return Err(EngineError::Malformed(
                            "Practitioner.identifier.system must be US NPI",
                        ));
                    }
                    let val = ids[0]
                        .get("value")
                        .and_then(|v| v.as_str())
                        .ok_or(EngineError::Malformed("Practitioner NPI missing value"))?;
                    if val.len() != 10 || !val.bytes().all(|b| b.is_ascii_digit()) {
                        return Err(EngineError::Malformed("npi must be 10 ASCII digits"));
                    }
                    pr.npi = Some(String::from(val));
                }
                if let Some(names_v) = res.get("name") {
                    let names = names_v
                        .as_array()
                        .ok_or(EngineError::Malformed("Practitioner.name must be array"))?;
                    if names.len() != 1 {
                        return Err(EngineError::Malformed("Practitioner.name must have 1 entry"));
                    }
                    check_keys(&names[0], &["text"])?;
                    let nt = names[0]
                        .get("text")
                        .and_then(|v| v.as_str())
                        .ok_or(EngineError::Malformed("Practitioner.name[0].text required"))?;
                    validate_text(nt, MAX_CLINICIAN_NAME_LEN)?;
                    pr.name = Some(String::from(nt));
                }
                if let Some(tels_v) = res.get("telecom") {
                    let tels = tels_v
                        .as_array()
                        .ok_or(EngineError::Malformed("Practitioner.telecom must be array"))?;
                    if tels.len() != 1 {
                        return Err(EngineError::Malformed(
                            "Practitioner.telecom must have 1 entry",
                        ));
                    }
                    check_keys(&tels[0], &["system", "value"])?;
                    if tels[0].get("system").and_then(|v| v.as_str()) != Some("phone") {
                        return Err(EngineError::Malformed(
                            "Practitioner.telecom must be phone",
                        ));
                    }
                    let pv = tels[0]
                        .get("value")
                        .and_then(|v| v.as_str())
                        .ok_or(EngineError::Malformed("Practitioner phone missing value"))?;
                    validate_text(pv, MAX_PHONE_LEN)?;
                    pr.phone = Some(String::from(pv));
                }
                if pr.is_empty() {
                    return Err(EngineError::Malformed(
                        "Practitioner must have identifier, name, or telecom",
                    ));
                }
                raw_prac_entries.push(idx);
                raw_pracs.push(pr);
            }
            "Organization" => {
                if org_entry_idx.is_some() {
                    return Err(EngineError::Malformed(
                        "eye-exam Bundle allows at most 1 Organization",
                    ));
                }
                check_keys(res, &["resourceType", "id", "meta", "name", "telecom"])?;
                check_resource_meta_closed(res)?;
                let name = res
                    .get("name")
                    .and_then(|v| v.as_str())
                    .ok_or(EngineError::Malformed("Organization.name required"))?;
                validate_text(name, MAX_CLINIC_NAME_LEN)?;
                let phone = if let Some(tels_v) = res.get("telecom") {
                    let tels = tels_v
                        .as_array()
                        .ok_or(EngineError::Malformed("Organization.telecom must be array"))?;
                    if tels.len() != 1 {
                        return Err(EngineError::Malformed(
                            "Organization.telecom must have 1 entry",
                        ));
                    }
                    check_keys(&tels[0], &["system", "value"])?;
                    if tels[0].get("system").and_then(|v| v.as_str()) != Some("phone") {
                        return Err(EngineError::Malformed(
                            "Organization.telecom must be phone",
                        ));
                    }
                    let pv = tels[0]
                        .get("value")
                        .and_then(|v| v.as_str())
                        .ok_or(EngineError::Malformed("Organization phone missing value"))?;
                    validate_text(pv, MAX_PHONE_LEN)?;
                    Some(String::from(pv))
                } else {
                    None
                };
                org = EyeOrg {
                    present: true,
                    name: String::from(name),
                    phone,
                };
                org_entry_idx = Some(idx);
            }
            "BodyStructure"
            | "Condition"
            | "MedicationStatement"
            | "Goal"
            | "Observation"
            | "VisionPrescription" => {}
            _ => {
                return Err(EngineError::Malformed(
                    "unsupported resourceType in eye-exam Bundle",
                ))
            }
        }
    }

    let pat_idx = pat_entry_idx.ok_or(EngineError::Malformed("eye-exam Bundle requires Patient"))?;

    // Pass 1b: BodyStructures
    let mut bs_od_idx: Option<usize> = None;
    let mut bs_os_idx: Option<usize> = None;
    for (idx, e) in entries.iter().enumerate() {
        let res = e.get("resource").unwrap();
        if res.get("resourceType").and_then(|v| v.as_str()) == Some("BodyStructure") {
            let is_od = parse_body_structure_res(res, &ref_map, pat_idx)?;
            if is_od {
                if bs_od_idx.is_some() {
                    return Err(EngineError::Malformed("duplicate OD BodyStructure"));
                }
                bs_od_idx = Some(idx);
            } else {
                if bs_os_idx.is_some() {
                    return Err(EngineError::Malformed("duplicate OS BodyStructure"));
                }
                bs_os_idx = Some(idx);
            }
        }
    }

    // Pass 2: Clinical resources
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum RawPerf {
        Prac(usize),
        Org,
    }

    struct ParsedPd {
        prev_vp_idx: Option<usize>,
        date_days: u32,
        pd_h: Option<u8>,
        pd_right_h: Option<u8>,
        pd_left_h: Option<u8>,
        perf: Option<RawPerf>,
        paired: bool,
    }

    let mut baseline = EyeBaseline::default();
    let mut visits: Vec<EyeVisit> = Vec::new();
    let mut prescriptions: Vec<EyeRx> = Vec::new();
    let mut rx_presc_raw: Vec<Option<usize>> = Vec::new();
    let mut pds: Vec<ParsedPd> = Vec::new();
    let mut has_exam_obs = false;
    let mut exam_perf_raw: Option<RawPerf> = None;
    let mut last_vp_idx: Option<usize> = None;

    for e in entries {
        let res = e.get("resource").unwrap();
        let rt = res.get("resourceType").and_then(|v| v.as_str()).unwrap();
        let prev_vp = last_vp_idx;
        last_vp_idx = None;

        match rt {
            "Patient" | "Practitioner" | "Organization" | "BodyStructure" => {}
            "Condition" => {
                if baseline.dx.is_some() {
                    return Err(EngineError::Malformed("duplicate Condition"));
                }
                check_keys(
                    res,
                    &[
                        "resourceType",
                        "id",
                        "meta",
                        "clinicalStatus",
                        "verificationStatus",
                        "category",
                        "code",
                        "subject",
                    ],
                )?;
                check_resource_meta_closed(res)?;
                let subj = res
                    .get("subject")
                    .ok_or(EngineError::Malformed("Condition.subject required"))?;
                if resolve_ref(subj, &ref_map)? != pat_idx {
                    return Err(EngineError::Malformed(
                        "Condition.subject must reference Patient",
                    ));
                }
                let cats = res
                    .get("category")
                    .and_then(|v| v.as_array())
                    .ok_or(EngineError::Malformed("Condition.category required"))?;
                if cats.len() != 1 {
                    return Err(EngineError::Malformed("Condition.category must have 1 entry"));
                }
                check_single_coding_cc(&cats[0], CS_COND_CAT, "problem-list-item")?;

                let ver_v = res
                    .get("verificationStatus")
                    .ok_or(EngineError::Malformed("Condition.verificationStatus required"))?;
                let ver_cc = parse_closed_cc(ver_v)?;
                if ver_cc.text.is_some() || ver_cc.codings.len() != 1 {
                    return Err(EngineError::Malformed(
                        "Condition.verificationStatus must have 1 coding",
                    ));
                }
                if ver_cc.codings[0].system.as_deref() != Some(CS_COND_VER) {
                    return Err(EngineError::Malformed(
                        "unexpected verificationStatus system",
                    ));
                }
                let ver_code = ver_cc.codings[0]
                    .code
                    .as_deref()
                    .ok_or(EngineError::Malformed("missing verificationStatus code"))?;
                let clin = res.get("clinicalStatus");
                match ver_code {
                    "refuted" => {
                        if clin.is_some() {
                            return Err(EngineError::Malformed(
                                "refuted Condition must omit clinicalStatus",
                            ));
                        }
                    }
                    "provisional" | "confirmed" | "unconfirmed" => {
                        let c = clin.ok_or(EngineError::Malformed(
                            "Condition.clinicalStatus required",
                        ))?;
                        check_single_coding_cc(c, CS_COND_CLIN, "active")?;
                    }
                    _ => {
                        return Err(EngineError::Malformed(
                            "unsupported Condition.verificationStatus",
                        ))
                    }
                }
                let code_v = res
                    .get("code")
                    .ok_or(EngineError::Malformed("Condition.code required"))?;
                let code_cc = parse_closed_cc(code_v)?;
                baseline.dx_unconfirmed = ver_code == "unconfirmed";
                match ver_code {
                    "refuted" => {
                        if code_cc.codings.len() != 1
                            || code_cc.codings[0].system.as_deref() != Some(CS_SNOMED)
                            || code_cc.codings[0].code.as_deref() != Some("23986001")
                            || (code_cc.codings[0].display.is_some()
                                && code_cc.codings[0].display.as_deref() != Some("Glaucoma"))
                            || (code_cc.text.is_some()
                                && code_cc.text.as_deref() != Some("No glaucoma"))
                        {
                            return Err(EngineError::Malformed(
                                "refuted Condition must be SNOMED 23986001 Glaucoma",
                            ));
                        }
                        baseline.dx = Some(DxKind::None);
                    }
                    "provisional" => {
                        if code_cc.codings.len() != 1
                            || code_cc.text.is_some()
                            || code_cc.codings[0].system.as_deref() != Some(CS_SNOMED)
                            || code_cc.codings[0].code.as_deref() != Some("833278008")
                            || (code_cc.codings[0].display.is_some()
                                && code_cc.codings[0].display.as_deref()
                                    != Some("Glaucoma suspect"))
                        {
                            return Err(EngineError::Malformed(
                                "provisional Condition must be SNOMED 833278008 Glaucoma suspect",
                            ));
                        }
                        baseline.dx = Some(DxKind::Suspect);
                    }
                    _ => {
                        let builtin = if code_cc.codings.len() == 1
                            && code_cc.text.is_none()
                            && code_cc.codings[0].system.as_deref() == Some(CS_SNOMED)
                        {
                            let d = code_cc.codings[0].display.as_deref();
                            match code_cc.codings[0].code.as_deref() {
                                Some("77075001")
                                    if d.is_none() || d == Some("Primary open angle glaucoma") =>
                                {
                                    Some(DxKind::Poag)
                                }
                                Some("392288006")
                                    if d.is_none()
                                        || d == Some("Primary angle-closure glaucoma") =>
                                {
                                    Some(DxKind::Pacg)
                                }
                                Some("50485007")
                                    if d.is_none() || d == Some("Low tension glaucoma") =>
                                {
                                    Some(DxKind::Ntg)
                                }
                                Some("95717004")
                                    if d.is_none() || d == Some("Secondary glaucoma") =>
                                {
                                    Some(DxKind::Secondary)
                                }
                                Some("4210003")
                                    if d.is_none() || d == Some("Ocular hypertension") =>
                                {
                                    Some(DxKind::Oht)
                                }
                                _ => None,
                            }
                        } else {
                            None
                        };
                        if let Some(dk) = builtin {
                            baseline.dx = Some(dk);
                        } else {
                            baseline.dx = Some(DxKind::Custom);
                            baseline.dx_cc = Some(code_cc);
                        }
                    }
                }
            }
            "MedicationStatement" => {
                if baseline.drop_regimen.is_some() {
                    return Err(EngineError::Malformed("duplicate MedicationStatement"));
                }
                check_keys(
                    res,
                    &[
                        "resourceType",
                        "id",
                        "meta",
                        "status",
                        "medicationCodeableConcept",
                        "subject",
                        "dosage",
                    ],
                )?;
                check_resource_meta_closed(res)?;
                if res.get("status").and_then(|v| v.as_str()) != Some("active") {
                    return Err(EngineError::Malformed(
                        "MedicationStatement.status must be active",
                    ));
                }
                let subj = res
                    .get("subject")
                    .ok_or(EngineError::Malformed("MedicationStatement.subject required"))?;
                if resolve_ref(subj, &ref_map)? != pat_idx {
                    return Err(EngineError::Malformed(
                        "MedicationStatement.subject must reference Patient",
                    ));
                }
                let med_cc = res.get("medicationCodeableConcept").ok_or(
                    EngineError::Malformed("medicationCodeableConcept required"),
                )?;
                check_keys(med_cc, &["text"])?;
                let med_txt = med_cc
                    .get("text")
                    .and_then(|v| v.as_str())
                    .ok_or(EngineError::Malformed("medicationCodeableConcept.text required"))?;
                validate_text(med_txt, MAX_DROP_REGIMEN_LEN)?;
                let dosage = res
                    .get("dosage")
                    .and_then(|v| v.as_array())
                    .ok_or(EngineError::Malformed("MedicationStatement.dosage required"))?;
                if dosage.len() != 1 {
                    return Err(EngineError::Malformed(
                        "MedicationStatement.dosage must have 1 entry",
                    ));
                }
                check_keys(&dosage[0], &["route"])?;
                let route = dosage[0]
                    .get("route")
                    .ok_or(EngineError::Malformed("dosage.route required"))?;
                check_single_coding_cc(route, CS_SNOMED, "54485002")?;
                baseline.drop_regimen = Some(String::from(med_txt));
            }
            "Goal" => {
                check_keys(
                    res,
                    &[
                        "resourceType",
                        "id",
                        "meta",
                        "lifecycleStatus",
                        "description",
                        "subject",
                        "target",
                    ],
                )?;
                check_resource_meta_closed(res)?;
                if res.get("lifecycleStatus").and_then(|v| v.as_str()) != Some("active") {
                    return Err(EngineError::Malformed("Goal.lifecycleStatus must be active"));
                }
                let desc = res
                    .get("description")
                    .ok_or(EngineError::Malformed("Goal.description required"))?;
                check_keys(desc, &["text"])?;
                let dt = desc
                    .get("text")
                    .and_then(|v| v.as_str())
                    .ok_or(EngineError::Malformed("Goal.description.text required"))?;
                validate_text(dt, 80)?;
                let subj = res
                    .get("subject")
                    .ok_or(EngineError::Malformed("Goal.subject required"))?;
                if resolve_ref(subj, &ref_map)? != pat_idx {
                    return Err(EngineError::Malformed("Goal.subject must reference Patient"));
                }
                let targets = res
                    .get("target")
                    .and_then(|v| v.as_array())
                    .ok_or(EngineError::Malformed("Goal.target required"))?;
                if targets.len() != 1 {
                    return Err(EngineError::Malformed("Goal.target must have 1 entry"));
                }
                check_keys(&targets[0], &["measure", "detailRange"])?;
                let measure = targets[0]
                    .get("measure")
                    .ok_or(EngineError::Malformed("Goal.target.measure required"))?;
                let mcc = parse_closed_cc(measure)?;
                if mcc.text.is_some()
                    || mcc.codings.len() != 1
                    || mcc.codings[0].system.as_deref() != Some(CS_LOINC)
                {
                    return Err(EngineError::Malformed(
                        "Goal.target.measure must have 1 LOINC coding",
                    ));
                }
                let is_od = match mcc.codings[0].code.as_deref() {
                    Some("79892-6") => true,
                    Some("79893-4") => false,
                    _ => {
                        return Err(EngineError::Malformed(
                            "Goal.target.measure must be LOINC 79892-6 or 79893-4",
                        ))
                    }
                };
                let dr = targets[0]
                    .get("detailRange")
                    .ok_or(EngineError::Malformed("Goal.target.detailRange required"))?;
                check_keys(dr, &["high"])?;
                let high = dr
                    .get("high")
                    .ok_or(EngineError::Malformed("detailRange.high required"))?;
                let mmhg = parse_closed_ucum_qty(
                    high,
                    "mm[Hg]",
                    &["mmHg"],
                    0,
                    1,
                    1,
                    TARGET_IOP_MIN,
                    TARGET_IOP_MAX,
                )? as u8;
                if is_od {
                    if baseline.target_od.is_some() {
                        return Err(EngineError::Malformed("duplicate OD target IOP Goal"));
                    }
                    baseline.target_od = Some(mmhg);
                } else {
                    if baseline.target_os.is_some() {
                        return Err(EngineError::Malformed("duplicate OS target IOP Goal"));
                    }
                    baseline.target_os = Some(mmhg);
                }
            }
            "Observation" => {
                check_keys(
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
                        "performer",
                        "valueQuantity",
                        "note",
                        "bodySite",
                        "method",
                        "component",
                    ],
                )?;
                check_resource_meta_closed(res)?;
                if res.get("status").and_then(|v| v.as_str()) != Some("final") {
                    return Err(EngineError::Malformed("Observation.status must be final"));
                }
                let cats = res
                    .get("category")
                    .and_then(|v| v.as_array())
                    .ok_or(EngineError::Malformed("Observation.category required"))?;
                if cats.len() != 1 {
                    return Err(EngineError::Malformed(
                        "Observation.category must have 1 entry",
                    ));
                }
                check_single_coding_cc(&cats[0], CS_OBS_CAT, "exam")?;
                let subj = res
                    .get("subject")
                    .ok_or(EngineError::Malformed("Observation.subject required"))?;
                if resolve_ref(subj, &ref_map)? != pat_idx {
                    return Err(EngineError::Malformed(
                        "Observation.subject must reference Patient",
                    ));
                }
                let perf: Option<RawPerf> = if let Some(pv) = res.get("performer") {
                    let pa = pv
                        .as_array()
                        .ok_or(EngineError::Malformed("Observation.performer must be array"))?;
                    if pa.len() != 1 {
                        return Err(EngineError::Malformed(
                            "Observation.performer must have 1 reference",
                        ));
                    }
                    let target = resolve_ref(&pa[0], &ref_map)?;
                    if let Some(pi) = raw_prac_entries.iter().position(|&pe| pe == target) {
                        Some(RawPerf::Prac(pi))
                    } else if org_entry_idx == Some(target) {
                        Some(RawPerf::Org)
                    } else {
                        return Err(EngineError::Malformed(
                            "Observation.performer must reference Practitioner or Organization",
                        ));
                    }
                } else {
                    None
                };

                let code_v = res
                    .get("code")
                    .ok_or(EngineError::Malformed("Observation.code required"))?;
                let code_cc = parse_closed_cc(code_v)?;
                if code_cc.codings.is_empty() {
                    return Err(EngineError::Malformed("Observation.code requires a coding"));
                }
                let c0 = &code_cc.codings[0];

                // 1. Pupillary Distance (LOINC 8639-7)
                if code_cc.codings.len() == 1
                    && c0.system.as_deref() == Some(CS_LOINC)
                    && c0.code.as_deref() == Some("8639-7")
                {
                    if code_cc.text.is_some()
                        || res.get("bodySite").is_some()
                        || res.get("method").is_some()
                        || res.get("note").is_some()
                    {
                        return Err(EngineError::Malformed(
                            "unexpected field on Pupillary Distance Observation",
                        ));
                    }
                    let eff_s = res
                        .get("effectiveDateTime")
                        .and_then(|v| v.as_str())
                        .ok_or(EngineError::Malformed("PD effectiveDateTime required"))?;
                    let date_days = parse_iso_date(eff_s)?;
                    let mut pd = ParsedPd {
                        prev_vp_idx: prev_vp,
                        date_days,
                        pd_h: None,
                        pd_right_h: None,
                        pd_left_h: None,
                        perf,
                        paired: false,
                    };
                    if let Some(vq) = res.get("valueQuantity") {
                        pd.pd_h = Some(parse_closed_ucum_qty(
                            vq,
                            "mm",
                            &[],
                            1,
                            10,
                            5,
                            PD_BINOC_H_MIN,
                            PD_BINOC_H_MAX,
                        )? as u8);
                    }
                    if let Some(comp_v) = res.get("component") {
                        let comps = comp_v
                            .as_array()
                            .ok_or(EngineError::Malformed("PD component must be array"))?;
                        if comps.is_empty() || comps.len() > 2 {
                            return Err(EngineError::Malformed(
                                "PD component must have 1..=2 entries",
                            ));
                        }
                        for cn in comps {
                            check_keys(cn, &["code", "valueQuantity"])?;
                            let c_code = cn
                                .get("code")
                                .ok_or(EngineError::Malformed("PD component.code required"))?;
                            check_keys(c_code, &["text"])?;
                            let c_txt = c_code
                                .get("text")
                                .and_then(|v| v.as_str())
                                .ok_or(EngineError::Malformed("PD component.code.text required"))?;
                            let vq = cn.get("valueQuantity").ok_or(EngineError::Malformed(
                                "PD component.valueQuantity required",
                            ))?;
                            let h = parse_closed_ucum_qty(
                                vq,
                                "mm",
                                &[],
                                1,
                                10,
                                5,
                                PD_MONO_H_MIN,
                                PD_MONO_H_MAX,
                            )? as u8;
                            if c_txt == "Right monocular pupillary distance" {
                                if pd.pd_right_h.is_some() {
                                    return Err(EngineError::Malformed("duplicate right PD"));
                                }
                                pd.pd_right_h = Some(h);
                            } else if c_txt == "Left monocular pupillary distance" {
                                if pd.pd_left_h.is_some() {
                                    return Err(EngineError::Malformed("duplicate left PD"));
                                }
                                pd.pd_left_h = Some(h);
                            } else {
                                return Err(EngineError::Malformed(
                                    "unexpected PD component.code.text",
                                ));
                            }
                        }
                    }
                    if pd.pd_h.is_none() && pd.pd_right_h.is_none() && pd.pd_left_h.is_none() {
                        return Err(EngineError::Malformed(
                            "PD Observation requires valueQuantity and/or component",
                        ));
                    }
                    if pds.len() >= MAX_PRESCRIPTIONS {
                        return Err(EngineError::Limit("too many PD Observations"));
                    }
                    pds.push(pd);
                    continue;
                }

                // Lateralized exam Observations require bodySite + shared exam_perf
                let bs_v = res
                    .get("bodySite")
                    .ok_or(EngineError::Malformed("exam Observation requires bodySite"))?;
                let is_od = parse_eye_body_site(bs_v, &ref_map, bs_od_idx, bs_os_idx)?;
                if !has_exam_obs {
                    has_exam_obs = true;
                    exam_perf_raw = perf;
                } else if exam_perf_raw != perf {
                    return Err(EngineError::Malformed(
                        "all exam Observations must share the same performer",
                    ));
                }

                // 2. Pachymetry (LOINC 79825-6 OD / 79826-4 OS)
                if code_cc.codings.len() == 1
                    && c0.system.as_deref() == Some(CS_LOINC)
                    && matches!(c0.code.as_deref(), Some("79825-6") | Some("79826-4"))
                {
                    if (c0.code.as_deref() == Some("79825-6")) != is_od {
                        return Err(EngineError::Malformed(
                            "Pachymetry LOINC code disagrees with bodySite",
                        ));
                    }
                    if code_cc.text.is_some()
                        || res.get("effectiveDateTime").is_some()
                        || res.get("method").is_some()
                        || res.get("note").is_some()
                        || res.get("component").is_some()
                    {
                        return Err(EngineError::Malformed(
                            "unexpected field on Pachymetry Observation",
                        ));
                    }
                    let vq = res.get("valueQuantity").ok_or(EngineError::Malformed(
                        "Pachymetry valueQuantity required",
                    ))?;
                    let um = parse_closed_ucum_qty(
                        vq,
                        "um",
                        &["µm"],
                        0,
                        1,
                        1,
                        PACHY_MIN,
                        PACHY_MAX,
                    )? as u16;
                    if is_od {
                        if baseline.pachy_od.is_some() {
                            return Err(EngineError::Malformed("duplicate OD Pachymetry"));
                        }
                        baseline.pachy_od = Some(um);
                    } else {
                        if baseline.pachy_os.is_some() {
                            return Err(EngineError::Malformed("duplicate OS Pachymetry"));
                        }
                        baseline.pachy_os = Some(um);
                    }
                    continue;
                }

                // Visit Observations
                let eff_s = res
                    .get("effectiveDateTime")
                    .and_then(|v| v.as_str())
                    .ok_or(EngineError::Malformed("visit effectiveDateTime required"))?;
                let eff = parse_visit_effective(eff_s)?;
                let v_idx = if let Some(pos) = visits.iter().position(|v| v.sort_key() == eff) {
                    pos
                } else {
                    if visits.len() >= MAX_VISITS {
                        return Err(EngineError::Limit("too many visits (max 64)"));
                    }
                    visits.push(EyeVisit {
                        date_days: eff.0,
                        has_time: eff.1,
                        time_min: eff.2,
                        tz_q15: eff.3,
                        ..EyeVisit::default()
                    });
                    visits.len() - 1
                };
                if let Some(nv) = res.get("note") {
                    let narr = nv
                        .as_array()
                        .ok_or(EngineError::Malformed("Observation.note must be array"))?;
                    if narr.len() != 1 {
                        return Err(EngineError::Malformed("Observation.note must have 1 entry"));
                    }
                    check_keys(&narr[0], &["text"])?;
                    let nt = narr[0]
                        .get("text")
                        .and_then(|v| v.as_str())
                        .ok_or(EngineError::Malformed("note.text required"))?;
                    validate_text(nt, MAX_VISIT_NOTE_LEN)?;
                    if let Some(prev) = &visits[v_idx].note {
                        if prev != nt {
                            return Err(EngineError::Malformed(
                                "conflicting notes within same eye-exam visit",
                            ));
                        }
                    } else {
                        visits[v_idx].note = Some(String::from(nt));
                    }
                }

                let eye = if is_od {
                    &mut visits[v_idx].od
                } else {
                    &mut visits[v_idx].os
                };

                // 2b. Clinical Refraction (SNOMED 251794006)
                if code_cc.codings.len() == 1
                    && c0.system.as_deref() == Some(CS_SNOMED)
                    && c0.code.as_deref() == Some("251794006")
                {
                    if code_cc.text.is_some()
                        || res.get("valueQuantity").is_some()
                        || res.get("method").is_some()
                    {
                        return Err(EngineError::Malformed(
                            "unexpected field on Clinical Refraction Observation",
                        ));
                    }
                    if eye.refraction.is_some() {
                        return Err(EngineError::Malformed("duplicate Clinical Refraction"));
                    }
                    let comps = res
                        .get("component")
                        .and_then(|v| v.as_array())
                        .ok_or(EngineError::Malformed(
                            "Clinical Refraction requires component[]",
                        ))?;
                    if comps.is_empty() || comps.len() > 3 {
                        return Err(EngineError::Malformed(
                            "refraction component must have 1..=3 entries",
                        ));
                    }
                    let mut rf = Refraction::default();
                    for cn in comps {
                        check_keys(cn, &["code", "valueQuantity"])?;
                        let ccc = parse_closed_cc(
                            cn.get("code")
                                .ok_or(EngineError::Malformed("refraction component.code"))?,
                        )?;
                        if ccc.text.is_some()
                            || ccc.codings.len() != 1
                            || ccc.codings[0].system.as_deref() != Some(CS_SNOMED)
                        {
                            return Err(EngineError::Malformed(
                                "refraction component.code must have 1 SNOMED coding",
                            ));
                        }
                        let cvq = cn
                            .get("valueQuantity")
                            .ok_or(EngineError::Malformed("refraction component.valueQuantity"))?;
                        match ccc.codings[0].code.as_deref() {
                            Some("251795007") => {
                                if rf.sphere_q.is_some() {
                                    return Err(EngineError::Malformed("duplicate sphere"));
                                }
                                rf.sphere_q = Some(parse_closed_ucum_qty(
                                    cvq,
                                    "[diop]",
                                    &["D", "diopter", "diopters"],
                                    2,
                                    100,
                                    25,
                                    SPHERE_Q_MIN,
                                    SPHERE_Q_MAX,
                                )? as i16);
                            }
                            Some("251797004") => {
                                if rf.cyl_q.is_some() {
                                    return Err(EngineError::Malformed("duplicate cylinder"));
                                }
                                rf.cyl_q = Some(parse_closed_ucum_qty(
                                    cvq,
                                    "[diop]",
                                    &["D", "diopter", "diopters"],
                                    2,
                                    100,
                                    25,
                                    CYL_Q_MIN,
                                    CYL_Q_MAX,
                                )? as i16);
                            }
                            Some("251799001") => {
                                if rf.axis.is_some() {
                                    return Err(EngineError::Malformed("duplicate axis"));
                                }
                                rf.axis = Some(parse_closed_ucum_qty(
                                    cvq,
                                    "deg",
                                    &["degree", "degrees", "°"],
                                    0,
                                    1,
                                    1,
                                    AXIS_MIN,
                                    AXIS_MAX,
                                )? as u8);
                            }
                            _ => {
                                return Err(EngineError::Malformed(
                                    "unsupported refraction component SNOMED code",
                                ))
                            }
                        }
                    }
                    eye.refraction = Some(rf);
                    continue;
                }

                let vq = res
                    .get("valueQuantity")
                    .ok_or(EngineError::Malformed("visit Observation requires valueQuantity"))?;

                // 3. IOP (2 codings: LOINC 79892-6/79893-4 + SNOMED 41633001)
                if code_cc.codings.len() == 2 {
                    if code_cc.text.is_some() || res.get("component").is_some() {
                        return Err(EngineError::Malformed("unexpected field on IOP Observation"));
                    }
                    let c1 = &code_cc.codings[1];
                    let (loinc_c, snomed_c) = if c0.system.as_deref() == Some(CS_LOINC)
                        && c1.system.as_deref() == Some(CS_SNOMED)
                    {
                        (c0, c1)
                    } else if c1.system.as_deref() == Some(CS_LOINC)
                        && c0.system.as_deref() == Some(CS_SNOMED)
                    {
                        (c1, c0)
                    } else {
                        return Err(EngineError::Malformed(
                            "IOP Observation requires LOINC and SNOMED codings",
                        ));
                    };
                    if snomed_c.code.as_deref() != Some("41633001") {
                        return Err(EngineError::Malformed("IOP SNOMED coding must be 41633001"));
                    }
                    let code_is_od = match loinc_c.code.as_deref() {
                        Some("79892-6") => true,
                        Some("79893-4") => false,
                        _ => {
                            return Err(EngineError::Malformed(
                                "IOP LOINC coding must be 79892-6 or 79893-4",
                            ))
                        }
                    };
                    if code_is_od != is_od {
                        return Err(EngineError::Malformed(
                            "IOP LOINC code disagrees with bodySite",
                        ));
                    }
                    if eye.iop_tenths.is_some() {
                        return Err(EngineError::Malformed("duplicate IOP in same visit"));
                    }
                    eye.iop_tenths = Some(parse_closed_ucum_qty(
                        vq,
                        "mm[Hg]",
                        &["mmHg"],
                        1,
                        10,
                        1,
                        IOP_TENTHS_MIN,
                        IOP_TENTHS_MAX,
                    )? as u16);
                    if let Some(mnode) = res.get("method") {
                        eye.method = Some(parse_tonometry_method(mnode)?);
                    }
                    continue;
                }

                if code_cc.codings.len() != 1 || res.get("method").is_some() {
                    return Err(EngineError::Malformed(
                        "unexpected coding count or method on visit Observation",
                    ));
                }

                match (c0.system.as_deref(), c0.code.as_deref()) {
                    (Some(CS_LOINC), Some("79882-7") | Some("79883-5")) => {
                        if (c0.code.as_deref() == Some("79882-7")) != is_od {
                            return Err(EngineError::Malformed(
                                "uncorrected VA LOINC disagrees with bodySite",
                            ));
                        }
                        if let Some(t) = code_cc.text.as_deref() {
                            if t != "Visual acuity uncorrected (LogMAR)" {
                                return Err(EngineError::Malformed(
                                    "unexpected uncorrected VA code.text",
                                ));
                            }
                        }
                        if eye.va_uncorr.is_some() {
                            return Err(EngineError::Malformed("duplicate uncorrected VA"));
                        }
                        let h = parse_closed_ucum_qty(
                            vq,
                            "{LogMAR}",
                            &["LogMAR"],
                            2,
                            100,
                            1,
                            VA_LOGMAR_MIN,
                            VA_LOGMAR_MAX,
                        )? as i16;
                        check_snellen_component(res, h)?;
                        eye.va_uncorr = Some(h);
                    }
                    (Some(CS_SNOMED), Some("397536007")) => {
                        if let Some(t) = code_cc.text.as_deref() {
                            if t != "Visual acuity habitual corrected (LogMAR)" {
                                return Err(EngineError::Malformed(
                                    "unexpected habitual VA code.text",
                                ));
                            }
                        }
                        if eye.va_habitual.is_some() {
                            return Err(EngineError::Malformed("duplicate habitual VA"));
                        }
                        let h = parse_closed_ucum_qty(
                            vq,
                            "{LogMAR}",
                            &["LogMAR"],
                            2,
                            100,
                            1,
                            VA_LOGMAR_MIN,
                            VA_LOGMAR_MAX,
                        )? as i16;
                        check_snellen_component(res, h)?;
                        eye.va_habitual = Some(h);
                    }
                    (Some(CS_LOINC), Some("79880-1") | Some("79881-9")) => {
                        if (c0.code.as_deref() == Some("79880-1")) != is_od {
                            return Err(EngineError::Malformed(
                                "best-corrected VA LOINC disagrees with bodySite",
                            ));
                        }
                        if let Some(t) = code_cc.text.as_deref() {
                            if t != "Visual acuity best corrected (LogMAR)" {
                                return Err(EngineError::Malformed(
                                    "unexpected best-corrected VA code.text",
                                ));
                            }
                        }
                        if eye.va_corr.is_some() {
                            return Err(EngineError::Malformed("duplicate best-corrected VA"));
                        }
                        let h = parse_closed_ucum_qty(
                            vq,
                            "{LogMAR}",
                            &["LogMAR"],
                            2,
                            100,
                            1,
                            VA_LOGMAR_MIN,
                            VA_LOGMAR_MAX,
                        )? as i16;
                        check_snellen_component(res, h)?;
                        eye.va_corr = Some(h);
                    }
                    (Some(CS_LOINC), Some("71485-7") | Some("71484-0")) => {
                        if (c0.code.as_deref() == Some("71485-7")) != is_od {
                            return Err(EngineError::Malformed("C/D LOINC disagrees with bodySite"));
                        }
                        if code_cc.text.is_some() || res.get("component").is_some() {
                            return Err(EngineError::Malformed("unexpected field on C/D Obs"));
                        }
                        if eye.cd_tenths.is_some() {
                            return Err(EngineError::Malformed("duplicate C/D ratio"));
                        }
                        eye.cd_tenths = Some(parse_closed_ucum_qty(
                            vq,
                            "{ratio}",
                            &["ratio"],
                            1,
                            10,
                            1,
                            CD_TENTHS_MIN,
                            CD_TENTHS_MAX,
                        )? as u8);
                    }
                    (Some(CS_EYE), Some("vf-mean-deviation")) => {
                        if code_cc.text.is_some() || res.get("component").is_some() {
                            return Err(EngineError::Malformed("unexpected field on VF MD Obs"));
                        }
                        if eye.vf_md_tenths.is_some() {
                            return Err(EngineError::Malformed("duplicate VF MD"));
                        }
                        eye.vf_md_tenths = Some(parse_closed_ucum_qty(
                            vq,
                            "dB",
                            &[],
                            1,
                            10,
                            1,
                            VF_MD_MIN,
                            VF_MD_MAX,
                        )? as i16);
                    }
                    (Some(CS_EYE), Some("vf-pattern-std-dev")) => {
                        if code_cc.text.is_some() || res.get("component").is_some() {
                            return Err(EngineError::Malformed("unexpected field on VF PSD Obs"));
                        }
                        if eye.vf_psd_tenths.is_some() {
                            return Err(EngineError::Malformed("duplicate VF PSD"));
                        }
                        eye.vf_psd_tenths = Some(parse_closed_ucum_qty(
                            vq,
                            "dB",
                            &[],
                            1,
                            10,
                            1,
                            VF_PSD_MIN,
                            VF_PSD_MAX,
                        )? as u16);
                    }
                    (Some(CS_EYE), Some("oct-rnfl-avg-thickness")) => {
                        if code_cc.text.is_some() || res.get("component").is_some() {
                            return Err(EngineError::Malformed("unexpected field on RNFL Obs"));
                        }
                        if eye.rnfl_um.is_some() {
                            return Err(EngineError::Malformed("duplicate OCT RNFL"));
                        }
                        eye.rnfl_um = Some(parse_closed_ucum_qty(
                            vq,
                            "um",
                            &["µm"],
                            0,
                            1,
                            1,
                            RNFL_MIN,
                            RNFL_MAX,
                        )? as u16);
                    }
                    _ => {
                        return Err(EngineError::Malformed(
                            "unsupported Observation.code in eye-exam Bundle",
                        ))
                    }
                }
            }
            "VisionPrescription" => {
                if prescriptions.len() >= MAX_PRESCRIPTIONS {
                    return Err(EngineError::Limit(
                        "too many VisionPrescription resources (max 4)",
                    ));
                }
                let (rx, praw) =
                    parse_vision_prescription_res(res, &ref_map, pat_idx, &raw_prac_entries)?;
                let idx = prescriptions.len();
                prescriptions.push(rx);
                rx_presc_raw.push(praw);
                last_vp_idx = Some(idx);
            }
            _ => return Err(EngineError::Malformed("unsupported resourceType")),
        }
    }

    if visits.is_empty() && prescriptions.is_empty() {
        return Err(EngineError::Malformed(
            "eye-exam Bundle must contain at least one visit Observation or VisionPrescription",
        ));
    }

    // Canonical practitioner table in strict first-use order
    let mut canon_pracs: Vec<EyePractitioner> = Vec::new();
    let mut raw_to_canon: Vec<Option<usize>> = vec![None; raw_pracs.len()];
    let exam_perf = match exam_perf_raw {
        Some(RawPerf::Prac(ri)) => {
            raw_to_canon[ri] = Some(0);
            canon_pracs.push(raw_pracs[ri].clone());
            ExamPerf::Prac0
        }
        Some(RawPerf::Org) => ExamPerf::Org,
        None => ExamPerf::None,
    };

    for (k, rx) in prescriptions.iter_mut().enumerate() {
        if let Some(ri) = rx_presc_raw[k] {
            let slot = if let Some(s) = raw_to_canon[ri] {
                s
            } else {
                let s = canon_pracs.len();
                raw_to_canon[ri] = Some(s);
                canon_pracs.push(raw_pracs[ri].clone());
                s
            };
            rx.prescriber_idx = Some(slot);
        }
    }

    if canon_pracs.len() != raw_pracs.len() {
        return Err(EngineError::Malformed(
            "unreferenced Practitioner resource in eye-exam Bundle",
        ));
    }

    // Reject unreferenced BodyStructures
    let used_od = baseline.pachy_od.is_some() || visits.iter().any(|v| !v.od.is_empty());
    let used_os = baseline.pachy_os.is_some() || visits.iter().any(|v| !v.os.is_empty());
    if (bs_od_idx.is_some() && !used_od) || (bs_os_idx.is_some() && !used_os) {
        return Err(EngineError::Malformed(
            "unreferenced BodyStructure resource in eye-exam Bundle",
        ));
    }

    // Pair PD Observations with VisionPrescriptions
    for pd in pds.iter_mut() {
        if let Some(k) = pd.prev_vp_idx {
            let rx = &mut prescriptions[k];
            let expected_perf = rx_presc_raw[k].map(RawPerf::Prac).or(exam_perf_raw);
            if !rx.has_any_pd() && pd.date_days == rx.date_written_days && pd.perf == expected_perf
            {
                rx.pd_h = pd.pd_h;
                rx.pd_right_h = pd.pd_right_h;
                rx.pd_left_h = pd.pd_left_h;
                pd.paired = true;
            }
        }
    }
    for pd in pds.iter_mut() {
        if pd.paired {
            continue;
        }
        let mut matched = false;
        for (k, rx) in prescriptions.iter_mut().enumerate() {
            let expected_perf = rx_presc_raw[k].map(RawPerf::Prac).or(exam_perf_raw);
            if !rx.has_any_pd() && pd.date_days == rx.date_written_days && pd.perf == expected_perf
            {
                rx.pd_h = pd.pd_h;
                rx.pd_right_h = pd.pd_right_h;
                rx.pd_left_h = pd.pd_left_h;
                pd.paired = true;
                matched = true;
                break;
            }
        }
        if !matched {
            return Err(EngineError::Malformed(
                "Pupillary Distance Observation does not match any VisionPrescription",
            ));
        }
    }

    // Sort visits strictly chronologically
    visits.sort_by_key(|v| v.sort_key());

    Ok(EyeExamClosed {
        patient,
        practitioners: canon_pracs,
        org,
        exam_perf,
        baseline,
        visits,
        prescriptions,
    })
}

fn parse_tonometry_method(v: &JsonValue) -> Result<TonoMethod> {
    let cc = parse_closed_cc(v)?;
    if cc.codings.len() != 1 {
        return Err(EngineError::Malformed(
            "IOP Observation.method requires exactly 1 coding",
        ));
    }
    let c0 = &cc.codings[0];
    let sys = c0.system.as_deref();
    let code = c0.code.as_deref();
    let disp = c0.display.as_deref();
    let txt = cc.text.as_deref();
    if sys == Some(CS_EYE) && code == Some("other-tonometry") {
        if (disp.is_none() || disp == Some("Other tonometry method"))
            && (txt.is_none() || txt == Some("Other tonometry method"))
        {
            return Ok(TonoMethod::Other);
        }
        return Err(EngineError::Malformed(
            "non-canonical display/text on other-tonometry",
        ));
    }
    if sys == Some(CS_SNOMED) {
        let builtin = match code {
            Some("389152008")
                if txt.is_none()
                    && (disp.is_none() || disp == Some("Goldmann applanation tonometry")) =>
            {
                Some(TonoMethod::Goldmann)
            }
            Some("1286870002")
                if (txt.is_none() || txt == Some("iCare rebound tonometry"))
                    && (disp.is_none() || disp == Some("Rebound tonometry")) =>
            {
                Some(TonoMethod::IcareRebound)
            }
            Some("252803002")
                if (txt.is_none() || txt == Some("Tono-Pen applanation tonometry"))
                    && (disp.is_none() || disp == Some("Applanation tonometry")) =>
            {
                Some(TonoMethod::Tonopen)
            }
            Some("389150000")
                if txt.is_none()
                    && (disp.is_none() || disp == Some("Non-contact tonometry")) =>
            {
                Some(TonoMethod::NonContactAir)
            }
            Some("252804008")
                if txt.is_none() && (disp.is_none() || disp == Some("Pneumatic tonometry")) =>
            {
                Some(TonoMethod::Pneumatonometry)
            }
            Some("389151001")
                if txt.is_none()
                    && (disp.is_none() || disp == Some("Perkins applanation tonometry")) =>
            {
                Some(TonoMethod::Perkins)
            }
            _ => None,
        };
        if let Some(m) = builtin {
            return Ok(m);
        }
        if matches!(
            code,
            Some(
                "389152008"
                    | "1286870002"
                    | "252803002"
                    | "389150000"
                    | "252804008"
                    | "389151001"
            )
        ) {
            return Err(EngineError::Malformed(
                "non-canonical display or text on built-in SNOMED tonometry method",
            ));
        }
    }
    let s = sys.ok_or(EngineError::Malformed(
        "custom tonometry method requires system",
    ))?;
    let c = code.ok_or(EngineError::Malformed(
        "custom tonometry method requires code",
    ))?;
    validate_text(s, MAX_METHOD_SYSTEM_LEN)?;
    validate_text(c, MAX_METHOD_CODE_LEN)?;
    if let Some(d) = disp {
        validate_text(d, MAX_METHOD_DISPLAY_LEN)?;
    }
    if let Some(t) = txt {
        validate_text(t, MAX_METHOD_TEXT_LEN)?;
    }
    Ok(TonoMethod::Custom(cc))
}

fn check_snellen_component(res: &JsonValue, logmar_h: i16) -> Result<()> {
    let Some(comp_v) = res.get("component") else {
        return Ok(());
    };
    let comps = comp_v
        .as_array()
        .ok_or(EngineError::Malformed("Observation.component must be array"))?;
    if comps.len() != 1 {
        return Err(EngineError::Malformed(
            "VA Observation.component must have at most 1 entry",
        ));
    }
    check_keys(&comps[0], &["code", "valueString"])?;
    let c_code = comps[0]
        .get("code")
        .ok_or(EngineError::Malformed("VA component.code required"))?;
    check_keys(c_code, &["text"])?;
    if c_code.get("text").and_then(|v| v.as_str()) != Some("Snellen equivalent (derived)") {
        return Err(EngineError::Malformed(
            "VA component.code.text must be \"Snellen equivalent (derived)\"",
        ));
    }
    let actual = comps[0]
        .get("valueString")
        .and_then(|v| v.as_str())
        .ok_or(EngineError::Malformed("VA component.valueString required"))?;
    if actual != fmt_snellen(logmar_h) {
        return Err(EngineError::Malformed(
            "derived Snellen equivalent does not match LogMAR value",
        ));
    }
    Ok(())
}

fn parse_vision_prescription_res(
    res: &JsonValue,
    ref_map: &BTreeMap<String, usize>,
    pat_idx: usize,
    raw_prac_entries: &[usize],
) -> Result<(EyeRx, Option<usize>)> {
    check_keys(
        res,
        &[
            "resourceType",
            "id",
            "meta",
            "extension",
            "status",
            "created",
            "patient",
            "dateWritten",
            "prescriber",
            "lensSpecification",
        ],
    )?;
    check_resource_meta_closed(res)?;
    if res.get("status").and_then(|v| v.as_str()) != Some("active") {
        return Err(EngineError::Malformed(
            "VisionPrescription.status must be active",
        ));
    }
    let created_s = res
        .get("created")
        .and_then(|v| v.as_str())
        .ok_or(EngineError::Malformed("VisionPrescription.created required"))?;
    let written_s = res
        .get("dateWritten")
        .and_then(|v| v.as_str())
        .ok_or(EngineError::Malformed(
            "VisionPrescription.dateWritten required",
        ))?;
    if created_s != written_s {
        return Err(EngineError::Malformed(
            "VisionPrescription.created must equal dateWritten",
        ));
    }
    let dw_days = parse_iso_date(written_s)?;
    let pat_v = res
        .get("patient")
        .ok_or(EngineError::Malformed("VisionPrescription.patient required"))?;
    if resolve_ref(pat_v, ref_map)? != pat_idx {
        return Err(EngineError::Malformed(
            "VisionPrescription.patient must reference Patient",
        ));
    }

    let mut expires_offset = None;
    if let Some(ext_v) = res.get("extension") {
        let exts = ext_v.as_array().ok_or(EngineError::Malformed(
            "VisionPrescription.extension must be array",
        ))?;
        if exts.len() != 1 {
            return Err(EngineError::Malformed(
                "VisionPrescription.extension allows at most 1 entry",
            ));
        }
        check_keys(&exts[0], &["url", "valueDate"])?;
        if exts[0].get("url").and_then(|v| v.as_str()) != Some(EXT_RX_EXPIRATION) {
            return Err(EngineError::Malformed(
                "unauthorized extension on VisionPrescription",
            ));
        }
        let exp_s = exts[0]
            .get("valueDate")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("expiration valueDate required"))?;
        let exp_days = parse_iso_date(exp_s)?;
        if exp_days <= dw_days || exp_days - dw_days > MAX_EXPIRES_OFFSET {
            return Err(EngineError::Malformed(
                "prescription expiration must be 1..=4095 days after dateWritten",
            ));
        }
        expires_offset = Some((exp_days - dw_days) as u16);
    }

    let presc_v = res.get("prescriber").ok_or(EngineError::Malformed(
        "VisionPrescription.prescriber is required (1..1 in FHIR R4)",
    ))?;
    let presc_raw = match resolve_ref_or_dar_unknown(presc_v, ref_map)? {
        None => None,
        Some(target) => {
            let pi = raw_prac_entries
                .iter()
                .position(|&pe| pe == target)
                .ok_or(EngineError::Malformed(
                    "VisionPrescription.prescriber must reference Practitioner",
                ))?;
            Some(pi)
        }
    };

    let specs_arr = res
        .get("lensSpecification")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed(
            "VisionPrescription.lensSpecification required",
        ))?;
    if specs_arr.is_empty() || specs_arr.len() > MAX_LENS_SPECS {
        return Err(EngineError::Malformed(
            "lensSpecification must have 1..=4 entries",
        ));
    }

    let mut specs = Vec::with_capacity(specs_arr.len());
    for sn in specs_arr {
        check_keys(
            sn,
            &[
                "product",
                "eye",
                "sphere",
                "cylinder",
                "axis",
                "prism",
                "add",
                "power",
                "backCurve",
                "diameter",
                "duration",
                "color",
                "brand",
                "note",
            ],
        )?;
        let prod_cc = parse_closed_cc(
            sn.get("product")
                .ok_or(EngineError::Malformed("lensSpecification.product required"))?,
        )?;
        let product = if prod_cc.codings.len() == 1
            && prod_cc.text.is_none()
            && prod_cc.codings[0].system.as_deref() == Some(CS_PRODUCT)
        {
            let d = prod_cc.codings[0].display.as_deref();
            match prod_cc.codings[0].code.as_deref() {
                Some("lens") if d.is_none() || d == Some("Lens") => ProductKind::Lens,
                Some("contact") if d.is_none() || d == Some("Contact Lens") => ProductKind::Contact,
                _ => ProductKind::Custom(prod_cc),
            }
        } else {
            ProductKind::Custom(prod_cc)
        };

        let eye = match sn.get("eye").and_then(|v| v.as_str()) {
            Some("right") => "right",
            Some("left") => "left",
            _ => {
                return Err(EngineError::Malformed(
                    "lensSpecification.eye must be right or left",
                ))
            }
        };

        let sphere_q = match sn.get("sphere") {
            Some(v) => {
                let raw = v
                    .as_number_str()
                    .ok_or(EngineError::Malformed("sphere must be number"))?;
                Some(parse_fixed_scaled_i64(raw, 2, 100, 25, SPHERE_Q_MIN, SPHERE_Q_MAX)? as i16)
            }
            None => None,
        };
        let cylinder_q = match sn.get("cylinder") {
            Some(v) => {
                let raw = v
                    .as_number_str()
                    .ok_or(EngineError::Malformed("cylinder must be number"))?;
                Some(parse_fixed_scaled_i64(raw, 2, 100, 25, CYL_Q_MIN, CYL_Q_MAX)? as i16)
            }
            None => None,
        };
        let axis = match sn.get("axis") {
            Some(v) => {
                let raw = v
                    .as_number_str()
                    .ok_or(EngineError::Malformed("axis must be number"))?;
                Some(parse_fixed_scaled_i64(raw, 0, 1, 1, AXIS_MIN, AXIS_MAX)? as u8)
            }
            None => None,
        };
        let mut prism = Vec::new();
        if let Some(pv) = sn.get("prism") {
            let parr = pv
                .as_array()
                .ok_or(EngineError::Malformed("prism must be array"))?;
            if parr.is_empty() || parr.len() > MAX_PRISM {
                return Err(EngineError::Malformed("prism must have 1..=2 entries"));
            }
            for pn in parr {
                check_keys(pn, &["amount", "base"])?;
                let raw = pn
                    .get("amount")
                    .and_then(|x| x.as_number_str())
                    .ok_or(EngineError::Malformed("prism.amount required"))?;
                let amount_q =
                    parse_fixed_scaled_i64(raw, 2, 100, 25, PRISM_Q_MIN, PRISM_Q_MAX)? as u8;
                let base = match pn.get("base").and_then(|x| x.as_str()) {
                    Some("up") => "up",
                    Some("down") => "down",
                    Some("in") => "in",
                    Some("out") => "out",
                    _ => return Err(EngineError::Malformed("invalid prism.base")),
                };
                prism.push(PrismVal { amount_q, base });
            }
        }
        let add_q = match sn.get("add") {
            Some(v) => {
                let raw = v
                    .as_number_str()
                    .ok_or(EngineError::Malformed("add must be number"))?;
                Some(parse_fixed_scaled_i64(raw, 2, 100, 25, ADD_Q_MIN, ADD_Q_MAX)? as u8)
            }
            None => None,
        };
        let power_q = match sn.get("power") {
            Some(v) => {
                let raw = v
                    .as_number_str()
                    .ok_or(EngineError::Malformed("power must be number"))?;
                Some(parse_fixed_scaled_i64(raw, 2, 100, 25, SPHERE_Q_MIN, SPHERE_Q_MAX)? as i16)
            }
            None => None,
        };
        let back_curve_c = match sn.get("backCurve") {
            Some(v) => {
                let raw = v
                    .as_number_str()
                    .ok_or(EngineError::Malformed("backCurve must be number"))?;
                Some(parse_fixed_scaled_i64(
                    raw,
                    2,
                    100,
                    1,
                    BACK_CURVE_C_MIN,
                    BACK_CURVE_C_MAX,
                )? as u16)
            }
            None => None,
        };
        let diameter_t = match sn.get("diameter") {
            Some(v) => {
                let raw = v
                    .as_number_str()
                    .ok_or(EngineError::Malformed("diameter must be number"))?;
                Some(parse_fixed_scaled_i64(raw, 1, 10, 1, DIAMETER_T_MIN, DIAMETER_T_MAX)? as u8)
            }
            None => None,
        };
        let duration = if let Some(dv) = sn.get("duration") {
            check_keys(dv, &["value", "unit", "system", "code"])?;
            let raw = dv
                .get("value")
                .and_then(|x| x.as_number_str())
                .ok_or(EngineError::Malformed("duration.value required"))?;
            let value = parse_fixed_scaled_i64(raw, 0, 1, 1, DURATION_MIN, DURATION_MAX)? as u16;
            let unit_s = dv
                .get("unit")
                .and_then(|x| x.as_str())
                .ok_or(EngineError::Malformed("duration.unit required"))?;
            let sys_s = dv
                .get("system")
                .and_then(|x| x.as_str())
                .ok_or(EngineError::Malformed("duration.system required"))?;
            let code_s = dv
                .get("code")
                .and_then(|x| x.as_str())
                .ok_or(EngineError::Malformed("duration.code required"))?;
            if sys_s != CS_UCUM || unit_s != code_s {
                return Err(EngineError::Malformed(
                    "duration must use UCUM system and matching unit/code",
                ));
            }
            let unit = match code_s {
                "d" => "d",
                "wk" => "wk",
                "mo" => "mo",
                "a" => "a",
                _ => {
                    return Err(EngineError::Malformed(
                        "duration unit must be d, wk, mo, or a",
                    ))
                }
            };
            Some(LensDur { value, unit })
        } else {
            None
        };
        let color = match sn.get("color") {
            Some(v) => {
                let s = v
                    .as_str()
                    .ok_or(EngineError::Malformed("color must be string"))?;
                validate_text(s, MAX_LENS_COLOR_LEN)?;
                Some(String::from(s))
            }
            None => None,
        };
        let brand = match sn.get("brand") {
            Some(v) => {
                let s = v
                    .as_str()
                    .ok_or(EngineError::Malformed("brand must be string"))?;
                validate_text(s, MAX_LENS_BRAND_LEN)?;
                Some(String::from(s))
            }
            None => None,
        };
        let note = if let Some(nv) = sn.get("note") {
            let narr = nv
                .as_array()
                .ok_or(EngineError::Malformed("lensSpecification.note must be array"))?;
            if narr.len() != 1 {
                return Err(EngineError::Malformed(
                    "lensSpecification.note must have 1 entry",
                ));
            }
            check_keys(&narr[0], &["text"])?;
            let s = narr[0]
                .get("text")
                .and_then(|x| x.as_str())
                .ok_or(EngineError::Malformed("note.text required"))?;
            validate_text(s, MAX_LENS_NOTE_LEN)?;
            Some(String::from(s))
        } else {
            None
        };

        specs.push(LensSpecVal {
            product,
            eye,
            sphere_q,
            cylinder_q,
            axis,
            prism,
            add_q,
            power_q,
            back_curve_c,
            diameter_t,
            duration,
            color,
            brand,
            note,
        });
    }

    Ok((
        EyeRx {
            date_written_days: dw_days,
            expires_offset,
            prescriber_idx: None,
            pd_h: None,
            pd_right_h: None,
            pd_left_h: None,
            specs,
        },
        presc_raw,
    ))
}

// ---------------------------------------------------------------------------
// Lean Schema-Valid Flat-Tuple Projection (strip / unstrip)
// ---------------------------------------------------------------------------

fn encode_eye_meas_str(e: &EyeMeas) -> String {
    let mut parts: Vec<String> = Vec::new();
    if let Some(v) = e.iop_tenths {
        parts.push(format!("i{}", fmt_tenths(v as i32)));
    }
    if let Some(m) = &e.method {
        let code = match m {
            TonoMethod::Goldmann => "g",
            TonoMethod::IcareRebound => "r",
            TonoMethod::Tonopen => "t",
            TonoMethod::NonContactAir => "a",
            TonoMethod::Pneumatonometry => "p",
            TonoMethod::Perkins => "k",
            TonoMethod::Other => "o",
            TonoMethod::Custom(_) => "c",
        };
        parts.push(format!("m{code}"));
    }
    if let Some(v) = e.va_uncorr {
        parts.push(format!("u{}", fmt_hundredths(v as i32)));
    }
    if let Some(v) = e.va_habitual {
        parts.push(format!("h{}", fmt_hundredths(v as i32)));
    }
    if let Some(v) = e.va_corr {
        parts.push(format!("v{}", fmt_hundredths(v as i32)));
    }
    if let Some(v) = e.cd_tenths {
        parts.push(format!("d{}", fmt_tenths(v as i32)));
    }
    if let Some(v) = e.vf_md_tenths {
        parts.push(format!("f{}", fmt_tenths(v as i32)));
    }
    if let Some(v) = e.vf_psd_tenths {
        parts.push(format!("s{}", fmt_tenths(v as i32)));
    }
    if let Some(v) = e.rnfl_um {
        parts.push(format!("n{v}"));
    }
    if let Some(rf) = &e.refraction {
        let s = rf
            .sphere_q
            .map(|q| fmt_quarter(q as i32))
            .unwrap_or_default();
        let c = rf.cyl_q.map(|q| fmt_quarter(q as i32)).unwrap_or_default();
        let a = rf.axis.map(|x| x.to_string()).unwrap_or_default();
        parts.push(format!("r{s}/{c}/{a}"));
    }
    parts.join(",")
}

fn decode_eye_meas_str(s: &str, custom_method: Option<CcVal>) -> Result<EyeMeas> {
    let mut e = EyeMeas::default();
    if s.is_empty() {
        return Ok(e);
    }
    for tok in s.split(',') {
        let mut chars = tok.chars();
        let tag = chars
            .next()
            .ok_or(EngineError::Malformed("empty eye token"))?;
        let rest = chars.as_str();
        match tag {
            'i' => {
                e.iop_tenths =
                    Some(parse_fixed_scaled_i64(rest, 1, 10, 1, IOP_TENTHS_MIN, IOP_TENTHS_MAX)?
                        as u16);
            }
            'm' => {
                e.method = Some(match rest {
                    "g" => TonoMethod::Goldmann,
                    "r" => TonoMethod::IcareRebound,
                    "t" => TonoMethod::Tonopen,
                    "a" => TonoMethod::NonContactAir,
                    "p" => TonoMethod::Pneumatonometry,
                    "k" => TonoMethod::Perkins,
                    "o" => TonoMethod::Other,
                    "c" => TonoMethod::Custom(
                        custom_method
                            .clone()
                            .ok_or(EngineError::Malformed("missing custom tonometry method"))?,
                    ),
                    _ => return Err(EngineError::Malformed("invalid tonometry tag")),
                });
            }
            'u' => {
                e.va_uncorr = Some(
                    parse_fixed_scaled_i64(rest, 2, 100, 1, VA_LOGMAR_MIN, VA_LOGMAR_MAX)? as i16,
                );
            }
            'h' => {
                e.va_habitual = Some(
                    parse_fixed_scaled_i64(rest, 2, 100, 1, VA_LOGMAR_MIN, VA_LOGMAR_MAX)? as i16,
                );
            }
            'v' => {
                e.va_corr = Some(
                    parse_fixed_scaled_i64(rest, 2, 100, 1, VA_LOGMAR_MIN, VA_LOGMAR_MAX)? as i16,
                );
            }
            'd' => {
                e.cd_tenths = Some(
                    parse_fixed_scaled_i64(rest, 1, 10, 1, CD_TENTHS_MIN, CD_TENTHS_MAX)? as u8,
                );
            }
            'f' => {
                e.vf_md_tenths =
                    Some(parse_fixed_scaled_i64(rest, 1, 10, 1, VF_MD_MIN, VF_MD_MAX)? as i16);
            }
            's' => {
                e.vf_psd_tenths =
                    Some(parse_fixed_scaled_i64(rest, 1, 10, 1, VF_PSD_MIN, VF_PSD_MAX)? as u16);
            }
            'n' => {
                e.rnfl_um =
                    Some(parse_fixed_scaled_i64(rest, 0, 1, 1, RNFL_MIN, RNFL_MAX)? as u16);
            }
            'r' => {
                let segs: Vec<&str> = rest.split('/').collect();
                if segs.len() != 3 {
                    return Err(EngineError::Malformed("invalid refraction tuple"));
                }
                let sphere_q = if segs[0].is_empty() {
                    None
                } else {
                    Some(parse_fixed_scaled_i64(
                        segs[0],
                        2,
                        100,
                        25,
                        SPHERE_Q_MIN,
                        SPHERE_Q_MAX,
                    )? as i16)
                };
                let cyl_q = if segs[1].is_empty() {
                    None
                } else {
                    Some(parse_fixed_scaled_i64(segs[1], 2, 100, 25, CYL_Q_MIN, CYL_Q_MAX)? as i16)
                };
                let axis = if segs[2].is_empty() {
                    None
                } else {
                    Some(parse_fixed_scaled_i64(segs[2], 0, 1, 1, AXIS_MIN, AXIS_MAX)? as u8)
                };
                e.refraction = Some(Refraction {
                    sphere_q,
                    cyl_q,
                    axis,
                });
            }
            _ => return Err(EngineError::Malformed("unknown eye measurement tag")),
        }
    }
    Ok(e)
}

fn closed_to_lean(rec: &EyeExamClosed) -> JsonValue {
    let mut entries: Vec<JsonValue> = Vec::new();
    let mut push_entry = |res: JsonValue| -> usize {
        let i = entries.len();
        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{i}"))),
            ("resource", res),
        ]));
        i
    };

    // 0. Patient
    let mut pf = vec![("resourceType", js("Patient"))];
    if rec.patient.family.is_some() || !rec.patient.given.is_empty() {
        let mut nf = Vec::new();
        if let Some(f) = &rec.patient.family {
            nf.push(("family", js(f)));
        }
        if !rec.patient.given.is_empty() {
            nf.push((
                "given",
                JsonValue::Array(rec.patient.given.iter().map(|g| js(g)).collect()),
            ));
        }
        pf.push(("name", JsonValue::Array(vec![jobj(nf)])));
    }
    if let Some(g) = &rec.patient.gender {
        pf.push(("gender", js(g)));
    }
    if let Some(bd) = rec.patient.birth_date_days {
        pf.push(("birthDate", js(&fmt_iso_date(bd))));
    }
    push_entry(jobj(pf));

    // 1..=N Practitioners
    for pr in &rec.practitioners {
        let mut f = vec![("resourceType", js("Practitioner"))];
        if let Some(npi) = &pr.npi {
            f.push((
                "identifier",
                JsonValue::Array(vec![jobj(vec![("value", js(npi))])]),
            ));
        }
        if let Some(n) = &pr.name {
            f.push(("name", JsonValue::Array(vec![jobj(vec![("text", js(n))])])));
        }
        if let Some(ph) = &pr.phone {
            f.push((
                "telecom",
                JsonValue::Array(vec![jobj(vec![("value", js(ph))])]),
            ));
        }
        push_entry(jobj(f));
    }

    // Optional Organization
    let mut org_idx: Option<usize> = None;
    if rec.org.present {
        let mut f = vec![
            ("resourceType", js("Organization")),
            ("name", js(&rec.org.name)),
        ];
        if let Some(ph) = &rec.org.phone {
            f.push((
                "telecom",
                JsonValue::Array(vec![jobj(vec![("value", js(ph))])]),
            ));
        }
        org_idx = Some(push_entry(jobj(f)));
    }

    // Optional Baseline/Header Observation
    if rec.exam_perf != ExamPerf::None || !rec.baseline.is_empty() {
        let mut f = vec![
            ("resourceType", js("Observation")),
            ("code", jobj(vec![("text", js("@bl"))])),
        ];
        match rec.exam_perf {
            ExamPerf::Prac0 => {
                f.push(("performer", JsonValue::Array(vec![jref("resource:1")])));
            }
            ExamPerf::Org => {
                if let Some(oi) = org_idx {
                    f.push((
                        "performer",
                        JsonValue::Array(vec![jref(&format!("resource:{oi}"))]),
                    ));
                }
            }
            ExamPerf::None => {}
        }
        let mut bl_parts: Vec<String> = Vec::new();
        if let Some(v) = rec.baseline.target_od {
            bl_parts.push(format!("to={v}"));
        }
        if let Some(v) = rec.baseline.target_os {
            bl_parts.push(format!("ts={v}"));
        }
        if let Some(v) = rec.baseline.pachy_od {
            bl_parts.push(format!("po={v}"));
        }
        if let Some(v) = rec.baseline.pachy_os {
            bl_parts.push(format!("ps={v}"));
        }
        if let Some(dk) = &rec.baseline.dx {
            let tag = match dk {
                DxKind::None => Some("none"),
                DxKind::Suspect => Some("susp"),
                DxKind::Poag => Some("poag"),
                DxKind::Pacg => Some("pacg"),
                DxKind::Ntg => Some("ntg"),
                DxKind::Secondary => Some("sec"),
                DxKind::Oht => Some("oht"),
                DxKind::Custom => None,
            };
            if let Some(t) = tag {
                if rec.baseline.dx_unconfirmed {
                    bl_parts.push(format!("dx={t}!"));
                } else {
                    bl_parts.push(format!("dx={t}"));
                }
            } else if let Some(cc) = &rec.baseline.dx_cc {
                f.push(("valueCodeableConcept", cc.to_json()));
                if rec.baseline.dx_unconfirmed {
                    f.push((
                        "interpretation",
                        JsonValue::Array(vec![jobj(vec![("text", js("u"))])]),
                    ));
                }
            }
        }
        if !bl_parts.is_empty() {
            f.push(("valueString", js(&bl_parts.join(";"))));
        }
        if let Some(dr) = &rec.baseline.drop_regimen {
            f.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(dr))])])));
        }
        push_entry(jobj(f));
    }

    // Visits: 1 entry for single-visit cards; 1 flat-tuple SampledData `@vs` Observation for multi-visit trajectories!
    if rec.visits.len() == 1 {
        let v = &rec.visits[0];
        let mut f = vec![
            ("resourceType", js("Observation")),
            (
                "effectiveDateTime",
                js(&fmt_visit_effective(
                    v.date_days,
                    v.has_time,
                    v.time_min,
                    v.tz_q15,
                )),
            ),
        ];
        let od_s = encode_eye_meas_str(&v.od);
        let os_s = encode_eye_meas_str(&v.os);
        let vs = if os_s.is_empty() {
            od_s
        } else {
            format!("{od_s}|{os_s}")
        };
        f.push(("valueString", js(&vs)));
        if let Some(n) = &v.note {
            f.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(n))])])));
        }
        let mut comps: Vec<JsonValue> = Vec::new();
        if let Some(TonoMethod::Custom(cc)) = &v.od.method {
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("mo"))])),
                ("valueCodeableConcept", cc.to_json()),
            ]));
        }
        if let Some(TonoMethod::Custom(cc)) = &v.os.method {
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("ms"))])),
                ("valueCodeableConcept", cc.to_json()),
            ]));
        }
        if !comps.is_empty() {
            f.push(("component", JsonValue::Array(comps)));
        }
        push_entry(jobj(f));
    } else if rec.visits.len() >= 2 {
        let eye_mask = |e: &EyeMeas| -> i64 {
            let mut m = 0i64;
            if e.iop_tenths.is_some() { m |= 1 << 0; }
            if e.method.is_some() { m |= 1 << 1; }
            if e.va_uncorr.is_some() { m |= 1 << 2; }
            if e.va_habitual.is_some() { m |= 1 << 3; }
            if e.va_corr.is_some() { m |= 1 << 4; }
            if e.cd_tenths.is_some() { m |= 1 << 5; }
            if e.vf_md_tenths.is_some() { m |= 1 << 6; }
            if e.vf_psd_tenths.is_some() { m |= 1 << 7; }
            if e.rnfl_um.is_some() { m |= 1 << 8; }
            if e.refraction.is_some() { m |= 1 << 9; }
            m
        };
        let push_delta = |out: &mut Vec<i64>, vals: &[i64]| {
            let mut prev = 0i64;
            for (i, &x) in vals.iter().enumerate() {
                if i == 0 {
                    out.push(x);
                } else {
                    out.push(x - prev);
                }
                prev = x;
            }
        };

        let n = rec.visits.len();
        let any_time = rec.visits.iter().any(|v| v.has_time);
        let od_masks: Vec<i64> = rec.visits.iter().map(|v| eye_mask(&v.od)).collect();
        let os_masks: Vec<i64> = rec.visits.iter().map(|v| eye_mask(&v.os)).collect();
        let has_od_any = od_masks.iter().any(|&m| m != 0);
        let has_os_any = os_masks.iter().any(|&m| m != 0);

        let mut hdr_flags = 0i64;
        if any_time { hdr_flags |= 1; }
        if has_od_any { hdr_flags |= 2; }
        if has_os_any { hdr_flags |= 4; }

        let mut series: Vec<i64> = Vec::with_capacity(n * 12);
        series.push(n as i64);
        series.push(hdr_flags);
        for w in rec.visits.windows(2) {
            series.push((w[1].date_days - w[0].date_days) as i64);
        }
        if any_time {
            let mut prev_tm = 0i64;
            let mut has_prev_tm = false;
            for v in &rec.visits {
                if v.has_time {
                    let t = v.time_min as i64;
                    series.push(if has_prev_tm { t - prev_tm } else { t });
                    prev_tm = t;
                    has_prev_tm = true;
                } else {
                    series.push(-2000);
                }
            }
            let tzs: Vec<i64> = rec
                .visits
                .iter()
                .filter(|v| v.has_time)
                .map(|v| v.tz_q15 as i64)
                .collect();
            push_delta(&mut series, &tzs);
        }

        let mut meth_str = String::new();
        let mut ref_strs: Vec<String> = Vec::new();
        let mut custom_comps: Vec<JsonValue> = Vec::new();

        for (is_od, has_any, masks, custom_tag) in [
            (true, has_od_any, &od_masks, "co"),
            (false, has_os_any, &os_masks, "cs"),
        ] {
            if !has_any {
                continue;
            }
            for (i, &m) in masks.iter().enumerate() {
                series.push(if i == 0 { m } else { m ^ masks[i - 1] });
            }
            let mut iops = Vec::new();
            let mut vau = Vec::new();
            let mut vah = Vec::new();
            let mut vac = Vec::new();
            let mut cds = Vec::new();
            let mut mds = Vec::new();
            let mut psds = Vec::new();
            let mut rnfls = Vec::new();
            for v in &rec.visits {
                let e = if is_od { &v.od } else { &v.os };
                if let Some(x) = e.iop_tenths { iops.push(x as i64); }
                if let Some(m) = &e.method {
                    meth_str.push(match m {
                        TonoMethod::Goldmann => 'g',
                        TonoMethod::IcareRebound => 'r',
                        TonoMethod::Tonopen => 't',
                        TonoMethod::NonContactAir => 'a',
                        TonoMethod::Pneumatonometry => 'p',
                        TonoMethod::Perkins => 'k',
                        TonoMethod::Other => 'o',
                        TonoMethod::Custom(cc) => {
                            custom_comps.push(jobj(vec![
                                ("code", jobj(vec![("text", js(custom_tag))])),
                                ("valueCodeableConcept", cc.to_json()),
                            ]));
                            'c'
                        }
                    });
                }
                if let Some(x) = e.va_uncorr { vau.push(x as i64); }
                if let Some(x) = e.va_habitual { vah.push(x as i64); }
                if let Some(x) = e.va_corr { vac.push(x as i64); }
                if let Some(x) = e.cd_tenths { cds.push(x as i64); }
                if let Some(x) = e.vf_md_tenths { mds.push(x as i64); }
                if let Some(x) = e.vf_psd_tenths { psds.push(x as i64); }
                if let Some(x) = e.rnfl_um { rnfls.push(x as i64); }
                if let Some(rf) = &e.refraction {
                    let s = rf.sphere_q.map(|q| fmt_quarter(q as i32)).unwrap_or_default();
                    let c = rf.cyl_q.map(|q| fmt_quarter(q as i32)).unwrap_or_default();
                    let a = rf.axis.map(|x| x.to_string()).unwrap_or_default();
                    ref_strs.push(format!("{s}/{c}/{a}"));
                }
            }
            push_delta(&mut series, &iops);
            push_delta(&mut series, &vau);
            push_delta(&mut series, &vah);
            push_delta(&mut series, &vac);
            push_delta(&mut series, &cds);
            push_delta(&mut series, &mds);
            push_delta(&mut series, &psds);
            push_delta(&mut series, &rnfls);
        }

        let mut sd_data = String::with_capacity(series.len() * 3);
        for (i, &x) in series.iter().enumerate() {
            if i > 0 {
                sd_data.push(' ');
            }
            sd_data.push_str(&x.to_string());
        }

        let mut f = vec![
            ("resourceType", js("Observation")),
            ("code", jobj(vec![("text", js("@vs"))])),
            ("effectiveDateTime", js(&fmt_iso_date(rec.visits[0].date_days))),
            ("valueSampledData", jobj(vec![("data", js(&sd_data))])),
        ];
        if !meth_str.is_empty() || !ref_strs.is_empty() {
            let meta_str = if ref_strs.is_empty() {
                meth_str
            } else {
                format!("{meth_str}|{}", ref_strs.join(";"))
            };
            f.push(("dataAbsentReason", jobj(vec![("text", js(&meta_str))])));
        }
        let notes: Vec<String> = rec
            .visits
            .iter()
            .enumerate()
            .filter_map(|(i, v)| v.note.as_ref().map(|n| format!("{i}:{n}")))
            .collect();
        if !notes.is_empty() {
            f.push((
                "note",
                JsonValue::Array(vec![jobj(vec![("text", js(&notes.join("\n")))])]),
            ));
        }
        if !custom_comps.is_empty() {
            f.push(("component", JsonValue::Array(custom_comps)));
        }
        push_entry(jobj(f));
    }

    // Prescriptions (optional paired PD packed into lean VisionPrescription.id)
    let dedup_str = |cur: &str, prev: Option<&str>| -> String {
        if prev == Some(cur) {
            String::from("=")
        } else if cur.starts_with('=') {
            format!("={cur}")
        } else {
            String::from(cur)
        }
    };
    for rx in &rec.prescriptions {
        let mut f = vec![("resourceType", js("VisionPrescription"))];
        if rx.has_any_pd() {
            let p0 = rx.pd_h.map(|h| fmt_half(h as u32)).unwrap_or_default();
            let pr = rx.pd_right_h.map(|h| fmt_half(h as u32)).unwrap_or_default();
            let pl = rx.pd_left_h.map(|h| fmt_half(h as u32)).unwrap_or_default();
            f.push(("id", js(&format!("{p0}/{pr}/{pl}"))));
        }
        if let Some(off) = rx.expires_offset {
            f.push(("created", js(&fmt_iso_date(rx.date_written_days + off as u32))));
        }
        f.push(("dateWritten", js(&fmt_iso_date(rx.date_written_days))));
        if let Some(pi) = rx.prescriber_idx {
            f.push(("prescriber", jref(&format!("resource:{}", 1 + pi))));
        }
        let mut lspecs = Vec::with_capacity(rx.specs.len());
        for (j, s) in rx.specs.iter().enumerate() {
            let prev_spec = if j > 0 { Some(&rx.specs[j - 1]) } else { None };
            let mut sf = Vec::new();
            match &s.product {
                ProductKind::Lens => {}
                ProductKind::Contact => {
                    sf.push(("product", jobj(vec![("text", js("c"))])));
                }
                ProductKind::Custom(cc) => {
                    let mut cc_j = cc.to_json();
                    if cc.codings.is_empty() {
                        if let Some(t) = &cc.text {
                            if t == "c" || t.starts_with("@") {
                                cc_j = jobj(vec![("text", js(&format!("@{t}")))]);
                            }
                        }
                    }
                    sf.push(("product", cc_j));
                }
            }
            sf.push(("eye", js(s.eye)));
            if let Some(q) = s.sphere_q {
                sf.push(("sphere", jnum(fmt_quarter(q as i32))));
            }
            if let Some(q) = s.cylinder_q {
                sf.push(("cylinder", jnum(fmt_quarter(q as i32))));
            }
            if let Some(a) = s.axis {
                sf.push(("axis", jnum(a.to_string())));
            }
            if !s.prism.is_empty() {
                let ps = s
                    .prism
                    .iter()
                    .map(|p| {
                        jobj(vec![
                            ("amount", jnum(fmt_quarter(p.amount_q as i32))),
                            ("base", js(p.base)),
                        ])
                    })
                    .collect();
                sf.push(("prism", JsonValue::Array(ps)));
            }
            if let Some(q) = s.add_q {
                sf.push(("add", jnum(fmt_quarter(q as i32))));
            }
            if let Some(q) = s.power_q {
                sf.push(("power", jnum(fmt_quarter(q as i32))));
            }
            if let Some(c) = s.back_curve_c {
                sf.push(("backCurve", jnum(fmt_hundredths(c as i32))));
            }
            if let Some(t) = s.diameter_t {
                sf.push(("diameter", jnum(fmt_tenths(t as i32))));
            }
            if let Some(d) = &s.duration {
                sf.push((
                    "duration",
                    jobj(vec![
                        ("value", jnum(d.value.to_string())),
                        ("code", js(d.unit)),
                    ]),
                ));
            }
            if let Some(c) = &s.color {
                sf.push(("color", js(&dedup_str(c, prev_spec.and_then(|p| p.color.as_deref())))));
            }
            if let Some(b) = &s.brand {
                sf.push(("brand", js(&dedup_str(b, prev_spec.and_then(|p| p.brand.as_deref())))));
            }
            if let Some(n) = &s.note {
                let nv = dedup_str(n, prev_spec.and_then(|p| p.note.as_deref()));
                sf.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(&nv))])])));
            }
            lspecs.push(jobj(sf));
        }
        f.push(("lensSpecification", JsonValue::Array(lspecs)));
        push_entry(jobj(f));
    }

    jobj(vec![
        ("resourceType", js("Bundle")),
        ("entry", JsonValue::Array(entries)),
    ])
}

fn lean_to_closed(lean: &JsonValue) -> Result<EyeExamClosed> {
    let entries = lean
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("lean Bundle.entry missing"))?;
    if entries.is_empty() {
        return Err(EngineError::Malformed("lean Bundle.entry empty"));
    }

    let mut patient = EyePatient::default();
    let mut practitioners: Vec<EyePractitioner> = Vec::new();
    let mut org = EyeOrg::default();
    let mut org_idx: Option<usize> = None;
    let mut exam_perf = ExamPerf::None;
    let mut baseline = EyeBaseline::default();
    let mut visits: Vec<EyeVisit> = Vec::new();
    let mut prescriptions: Vec<EyeRx> = Vec::new();

    for (idx, e) in entries.iter().enumerate() {
        let res = e
            .get("resource")
            .ok_or(EngineError::Malformed("lean entry missing resource"))?;
        let rt = res
            .get("resourceType")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("lean resource missing resourceType"))?;
        match rt {
            "Patient" => {
                if let Some(n0) = res
                    .get("name")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                {
                    patient.family = n0.get("family").and_then(|v| v.as_str()).map(String::from);
                    if let Some(ga) = n0.get("given").and_then(|v| v.as_array()) {
                        for g in ga {
                            if let Some(gs) = g.as_str() {
                                patient.given.push(String::from(gs));
                            }
                        }
                    }
                }
                patient.gender = res.get("gender").and_then(|v| v.as_str()).map(String::from);
                if let Some(bd) = res.get("birthDate").and_then(|v| v.as_str()) {
                    patient.birth_date_days = Some(parse_iso_date(bd)?);
                }
            }
            "Practitioner" => {
                let npi = res
                    .get("identifier")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|i| i.get("value"))
                    .and_then(|v| v.as_str())
                    .map(String::from);
                let name = res
                    .get("name")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|n| n.get("text"))
                    .and_then(|v| v.as_str())
                    .map(String::from);
                let phone = res
                    .get("telecom")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|t| t.get("value"))
                    .and_then(|v| v.as_str())
                    .map(String::from);
                practitioners.push(EyePractitioner { npi, name, phone });
            }
            "Organization" => {
                org_idx = Some(idx);
                org.present = true;
                org.name = res
                    .get("name")
                    .and_then(|v| v.as_str())
                    .ok_or(EngineError::Malformed("lean Org missing name"))?
                    .to_string();
                org.phone = res
                    .get("telecom")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|t| t.get("value"))
                    .and_then(|v| v.as_str())
                    .map(String::from);
            }
            "Observation" => {
                let code_txt = res
                    .get("code")
                    .and_then(|c| c.get("text"))
                    .and_then(|v| v.as_str());
                if code_txt == Some("@bl") {
                    if let Some(pref) = res
                        .get("performer")
                        .and_then(|v| v.as_array())
                        .and_then(|a| a.first())
                        .and_then(|p| p.get("reference"))
                        .and_then(|v| v.as_str())
                    {
                        if pref == "resource:1" && !practitioners.is_empty() {
                            exam_perf = ExamPerf::Prac0;
                        } else if org_idx.is_some_and(|oi| pref == format!("resource:{oi}")) {
                            exam_perf = ExamPerf::Org;
                        } else {
                            return Err(EngineError::Malformed("invalid lean exam performer"));
                        }
                    }
                    if let Some(vs) = res.get("valueString").and_then(|v| v.as_str()) {
                        for item in vs.split(';') {
                            if let Some((k, v)) = item.split_once('=') {
                                match k {
                                    "to" => {
                                        baseline.target_od = Some(parse_fixed_scaled_i64(
                                            v,
                                            0,
                                            1,
                                            1,
                                            TARGET_IOP_MIN,
                                            TARGET_IOP_MAX,
                                        )?
                                            as u8);
                                    }
                                    "ts" => {
                                        baseline.target_os = Some(parse_fixed_scaled_i64(
                                            v,
                                            0,
                                            1,
                                            1,
                                            TARGET_IOP_MIN,
                                            TARGET_IOP_MAX,
                                        )?
                                            as u8);
                                    }
                                    "po" => {
                                        baseline.pachy_od = Some(parse_fixed_scaled_i64(
                                            v, 0, 1, 1, PACHY_MIN, PACHY_MAX,
                                        )?
                                            as u16);
                                    }
                                    "ps" => {
                                        baseline.pachy_os = Some(parse_fixed_scaled_i64(
                                            v, 0, 1, 1, PACHY_MIN, PACHY_MAX,
                                        )?
                                            as u16);
                                    }
                                    "dx" => {
                                        let (raw_dx, unconf) = match v.strip_suffix('!') {
                                            Some(base) => (base, true),
                                            None => (v, false),
                                        };
                                        baseline.dx_unconfirmed = unconf;
                                        baseline.dx = Some(match raw_dx {
                                            "none" => DxKind::None,
                                            "susp" => DxKind::Suspect,
                                            "poag" => DxKind::Poag,
                                            "pacg" => DxKind::Pacg,
                                            "ntg" => DxKind::Ntg,
                                            "sec" => DxKind::Secondary,
                                            "oht" => DxKind::Oht,
                                            _ => {
                                                return Err(EngineError::Malformed(
                                                    "invalid lean dx tag",
                                                ))
                                            }
                                        });
                                    }
                                    _ => {
                                        return Err(EngineError::Malformed(
                                            "unknown lean baseline key",
                                        ))
                                    }
                                }
                            }
                        }
                    }
                    if let Some(vcc) = res.get("valueCodeableConcept") {
                        baseline.dx = Some(DxKind::Custom);
                        baseline.dx_cc = Some(parse_closed_cc(vcc)?);
                        baseline.dx_unconfirmed = res
                            .get("interpretation")
                            .and_then(|v| v.as_array())
                            .and_then(|a| a.first())
                            .and_then(|i| i.get("text"))
                            .and_then(|v| v.as_str())
                            == Some("u");
                    }
                    if let Some(nt) = res
                        .get("note")
                        .and_then(|v| v.as_array())
                        .and_then(|a| a.first())
                        .and_then(|n| n.get("text"))
                        .and_then(|v| v.as_str())
                    {
                        baseline.drop_regimen = Some(String::from(nt));
                    }
                } else if code_txt == Some("@pd") {
                    let rx = prescriptions
                        .last_mut()
                        .ok_or(EngineError::Malformed("orphan lean PD Observation"))?;
                    let vs = res
                        .get("valueString")
                        .and_then(|v| v.as_str())
                        .ok_or(EngineError::Malformed("lean PD missing valueString"))?;
                    let segs: Vec<&str> = vs.split('/').collect();
                    if segs.len() != 3 {
                        return Err(EngineError::Malformed("invalid lean PD tuple"));
                    }
                    if !segs[0].is_empty() {
                        rx.pd_h = Some(parse_fixed_scaled_i64(
                            segs[0],
                            1,
                            10,
                            5,
                            PD_BINOC_H_MIN,
                            PD_BINOC_H_MAX,
                        )? as u8);
                    }
                    if !segs[1].is_empty() {
                        rx.pd_right_h = Some(parse_fixed_scaled_i64(
                            segs[1],
                            1,
                            10,
                            5,
                            PD_MONO_H_MIN,
                            PD_MONO_H_MAX,
                        )? as u8);
                    }
                    if !segs[2].is_empty() {
                        rx.pd_left_h = Some(parse_fixed_scaled_i64(
                            segs[2],
                            1,
                            10,
                            5,
                            PD_MONO_H_MIN,
                            PD_MONO_H_MAX,
                        )? as u8);
                    }
                } else if code_txt == Some("@vs") {
                    let d0_s = res
                        .get("effectiveDateTime")
                        .and_then(|v| v.as_str())
                        .ok_or(EngineError::Malformed("lean @vs missing effectiveDateTime"))?;
                    let d0 = parse_iso_date(d0_s)?;
                    let sd_s = res
                        .get("valueSampledData")
                        .and_then(|v| v.get("data"))
                        .and_then(|v| v.as_str())
                        .ok_or(EngineError::Malformed("lean @vs missing SampledData.data"))?;
                    let mut series: Vec<i64> = Vec::new();
                    for tok in sd_s.split_whitespace() {
                        let val: i64 = tok
                            .parse()
                            .map_err(|_| EngineError::Malformed("invalid integer in @vs"))?;
                        series.push(val);
                    }
                    let mut pos = 0usize;
                    let next_i64 = |pos: &mut usize| -> Result<i64> {
                        let v = *series
                            .get(*pos)
                            .ok_or(EngineError::Malformed("@vs series underflow"))?;
                        *pos += 1;
                        Ok(v)
                    };
                    let n_i = next_i64(&mut pos)?;
                    if !(2..=MAX_VISITS as i64).contains(&n_i) {
                        return Err(EngineError::Malformed("invalid @vs visit count"));
                    }
                    let n = n_i as usize;
                    let hdr_flags = next_i64(&mut pos)?;
                    let any_time = (hdr_flags & 1) != 0;
                    let has_od_any = (hdr_flags & 2) != 0;
                    let has_os_any = (hdr_flags & 4) != 0;

                    let mut cur_day = d0;
                    let mut vs_list: Vec<EyeVisit> = Vec::with_capacity(n);
                    vs_list.push(EyeVisit {
                        date_days: cur_day,
                        ..EyeVisit::default()
                    });
                    for _ in 1..n {
                        let delta = next_i64(&mut pos)?;
                        if delta < 0 || cur_day as i64 + delta > MAX_DATE_DAYS as i64 {
                            return Err(EngineError::Malformed("invalid visit date delta"));
                        }
                        cur_day = (cur_day as i64 + delta) as u32;
                        vs_list.push(EyeVisit {
                            date_days: cur_day,
                            ..EyeVisit::default()
                        });
                    }
                    if any_time {
                        let mut prev_tm = 0i64;
                        let mut has_prev_tm = false;
                        let mut n_timed = 0usize;
                        for v in vs_list.iter_mut() {
                            let raw = next_i64(&mut pos)?;
                            if raw == -2000 {
                                v.has_time = false;
                            } else {
                                let t = if has_prev_tm { prev_tm + raw } else { raw };
                                if !(0..=1439).contains(&t) {
                                    return Err(EngineError::Malformed("invalid time_min"));
                                }
                                v.has_time = true;
                                v.time_min = t as u16;
                                prev_tm = t;
                                has_prev_tm = true;
                                n_timed += 1;
                            }
                        }
                        let mut prev_tz = 0i64;
                        let mut tz_idx = 0usize;
                        for v in vs_list.iter_mut() {
                            if v.has_time {
                                let raw = next_i64(&mut pos)?;
                                let tz = if tz_idx == 0 { raw } else { prev_tz + raw };
                                if tz < TZ_Q15_MIN as i64 || tz > TZ_Q15_MAX as i64 {
                                    return Err(EngineError::Malformed("invalid tz_q15"));
                                }
                                v.tz_q15 = tz as i8;
                                prev_tz = tz;
                                tz_idx += 1;
                            }
                        }
                        let _ = n_timed;
                    }

                    let (meth_bytes, ref_items): (&[u8], Vec<&str>) = match res
                        .get("dataAbsentReason")
                        .and_then(|d| d.get("text"))
                        .and_then(|v| v.as_str())
                    {
                        Some(s) => match s.split_once('|') {
                            Some((m, r)) => (m.as_bytes(), r.split(';').collect()),
                            None => (s.as_bytes(), Vec::new()),
                        },
                        None => (&[], Vec::new()),
                    };
                    let mut custom_co: Vec<CcVal> = Vec::new();
                    let mut custom_cs: Vec<CcVal> = Vec::new();
                    if let Some(comps) = res.get("component").and_then(|v| v.as_array()) {
                        for c in comps {
                            let tag = c
                                .get("code")
                                .and_then(|x| x.get("text"))
                                .and_then(|x| x.as_str());
                            let vcc = c
                                .get("valueCodeableConcept")
                                .ok_or(EngineError::Malformed("missing custom method CC"))?;
                            match tag {
                                Some("co") => custom_co.push(parse_closed_cc(vcc)?),
                                Some("cs") => custom_cs.push(parse_closed_cc(vcc)?),
                                _ => {
                                    return Err(EngineError::Malformed("unknown @vs component tag"))
                                }
                            }
                        }
                    }

                    let mut p_m = 0usize;
                    let mut p_r = 0usize;
                    let take_delta_vec = |pos: &mut usize, count: usize| -> Result<Vec<i64>> {
                        let mut out = Vec::with_capacity(count);
                        let mut prev = 0i64;
                        for k in 0..count {
                            let raw = next_i64(pos)?;
                            let val = if k == 0 { raw } else { prev + raw };
                            out.push(val);
                            prev = val;
                        }
                        Ok(out)
                    };

                    for (is_od, has_any, custom_list) in [
                        (true, has_od_any, &custom_co),
                        (false, has_os_any, &custom_cs),
                    ] {
                        if !has_any {
                            continue;
                        }
                        let mut masks = Vec::with_capacity(n);
                        let mut prev_m = 0i64;
                        for k in 0..n {
                            let raw = next_i64(&mut pos)?;
                            let m = if k == 0 { raw } else { prev_m ^ raw };
                            masks.push(m);
                            prev_m = m;
                        }
                        let cnt = |bit: u32| masks.iter().filter(|&&m| (m & (1 << bit)) != 0).count();
                        let iops = take_delta_vec(&mut pos, cnt(0))?;
                        let vau = take_delta_vec(&mut pos, cnt(2))?;
                        let vah = take_delta_vec(&mut pos, cnt(3))?;
                        let vac = take_delta_vec(&mut pos, cnt(4))?;
                        let cds = take_delta_vec(&mut pos, cnt(5))?;
                        let mds = take_delta_vec(&mut pos, cnt(6))?;
                        let psds = take_delta_vec(&mut pos, cnt(7))?;
                        let rnfls = take_delta_vec(&mut pos, cnt(8))?;

                        let (mut pi, mut pu, mut ph, mut pv, mut pd, mut pf, mut ps, mut pn, mut pcm) =
                            (0, 0, 0, 0, 0, 0, 0, 0, 0);
                        for (i, &mask) in masks.iter().enumerate() {
                            let eye = if is_od {
                                &mut vs_list[i].od
                            } else {
                                &mut vs_list[i].os
                            };
                            if (mask & (1 << 0)) != 0 {
                                let x = iops[pi]; pi += 1;
                                if !(IOP_TENTHS_MIN..=IOP_TENTHS_MAX).contains(&x) {
                                    return Err(EngineError::Malformed("iop out of range"));
                                }
                                eye.iop_tenths = Some(x as u16);
                            }
                            if (mask & (1 << 1)) != 0 {
                                let ch = *meth_bytes
                                    .get(p_m)
                                    .ok_or(EngineError::Malformed("method underflow"))?;
                                p_m += 1;
                                eye.method = Some(match ch {
                                    b'g' => TonoMethod::Goldmann,
                                    b'r' => TonoMethod::IcareRebound,
                                    b't' => TonoMethod::Tonopen,
                                    b'a' => TonoMethod::NonContactAir,
                                    b'p' => TonoMethod::Pneumatonometry,
                                    b'k' => TonoMethod::Perkins,
                                    b'o' => TonoMethod::Other,
                                    b'c' => {
                                        let cc = custom_list
                                            .get(pcm)
                                            .ok_or(EngineError::Malformed("custom method underflow"))?
                                            .clone();
                                        pcm += 1;
                                        TonoMethod::Custom(cc)
                                    }
                                    _ => return Err(EngineError::Malformed("invalid method code")),
                                });
                            }
                            if (mask & (1 << 2)) != 0 {
                                let x = vau[pu]; pu += 1;
                                if !(VA_LOGMAR_MIN..=VA_LOGMAR_MAX).contains(&x) {
                                    return Err(EngineError::Malformed("va out of range"));
                                }
                                eye.va_uncorr = Some(x as i16);
                            }
                            if (mask & (1 << 3)) != 0 {
                                let x = vah[ph]; ph += 1;
                                if !(VA_LOGMAR_MIN..=VA_LOGMAR_MAX).contains(&x) {
                                    return Err(EngineError::Malformed("va out of range"));
                                }
                                eye.va_habitual = Some(x as i16);
                            }
                            if (mask & (1 << 4)) != 0 {
                                let x = vac[pv]; pv += 1;
                                if !(VA_LOGMAR_MIN..=VA_LOGMAR_MAX).contains(&x) {
                                    return Err(EngineError::Malformed("va out of range"));
                                }
                                eye.va_corr = Some(x as i16);
                            }
                            if (mask & (1 << 5)) != 0 {
                                let x = cds[pd]; pd += 1;
                                if !(CD_TENTHS_MIN..=CD_TENTHS_MAX).contains(&x) {
                                    return Err(EngineError::Malformed("cd out of range"));
                                }
                                eye.cd_tenths = Some(x as u8);
                            }
                            if (mask & (1 << 6)) != 0 {
                                let x = mds[pf]; pf += 1;
                                if !(VF_MD_MIN..=VF_MD_MAX).contains(&x) {
                                    return Err(EngineError::Malformed("vf_md out of range"));
                                }
                                eye.vf_md_tenths = Some(x as i16);
                            }
                            if (mask & (1 << 7)) != 0 {
                                let x = psds[ps]; ps += 1;
                                if !(VF_PSD_MIN..=VF_PSD_MAX).contains(&x) {
                                    return Err(EngineError::Malformed("vf_psd out of range"));
                                }
                                eye.vf_psd_tenths = Some(x as u16);
                            }
                            if (mask & (1 << 8)) != 0 {
                                let x = rnfls[pn]; pn += 1;
                                if !(RNFL_MIN..=RNFL_MAX).contains(&x) {
                                    return Err(EngineError::Malformed("rnfl out of range"));
                                }
                                eye.rnfl_um = Some(x as u16);
                            }
                            if (mask & (1 << 9)) != 0 {
                                let r_str = *ref_items
                                    .get(p_r)
                                    .ok_or(EngineError::Malformed("refraction underflow"))?;
                                p_r += 1;
                                let segs: Vec<&str> = r_str.split('/').collect();
                                if segs.len() != 3 {
                                    return Err(EngineError::Malformed("invalid refraction tuple"));
                                }
                                let sphere_q = if segs[0].is_empty() {
                                    None
                                } else {
                                    Some(parse_fixed_scaled_i64(
                                        segs[0], 2, 100, 25, SPHERE_Q_MIN, SPHERE_Q_MAX,
                                    )? as i16)
                                };
                                let cyl_q = if segs[1].is_empty() {
                                    None
                                } else {
                                    Some(parse_fixed_scaled_i64(
                                        segs[1], 2, 100, 25, CYL_Q_MIN, CYL_Q_MAX,
                                    )? as i16)
                                };
                                let axis = if segs[2].is_empty() {
                                    None
                                } else {
                                    Some(parse_fixed_scaled_i64(
                                        segs[2], 0, 1, 1, AXIS_MIN, AXIS_MAX,
                                    )? as u8)
                                };
                                eye.refraction = Some(Refraction {
                                    sphere_q,
                                    cyl_q,
                                    axis,
                                });
                            }
                        }
                    }
                    if pos != series.len() {
                        return Err(EngineError::Malformed("trailing values in @vs series"));
                    }
                    if let Some(nt) = res
                        .get("note")
                        .and_then(|v| v.as_array())
                        .and_then(|a| a.first())
                        .and_then(|n| n.get("text"))
                        .and_then(|v| v.as_str())
                    {
                        for line in nt.split('\n') {
                            let (idx_s, body) = line
                                .split_once(':')
                                .ok_or(EngineError::Malformed("lean @vs note missing idx"))?;
                            let vi: usize = idx_s
                                .parse()
                                .map_err(|_| EngineError::Malformed("invalid @vs note idx"))?;
                            if vi >= vs_list.len() {
                                return Err(EngineError::Malformed("@vs note idx out of bounds"));
                            }
                            vs_list[vi].note = Some(String::from(body));
                        }
                    }
                    visits.extend(vs_list);
                } else {
                    // Single-visit Observation
                    let eff_s = res
                        .get("effectiveDateTime")
                        .and_then(|v| v.as_str())
                        .ok_or(EngineError::Malformed("lean visit missing effectiveDateTime"))?;
                    let (date_days, has_time, time_min, tz_q15) = parse_visit_effective(eff_s)?;
                    let vs = res
                        .get("valueString")
                        .and_then(|v| v.as_str())
                        .ok_or(EngineError::Malformed("lean visit missing valueString"))?;
                    let mut custom_mo: Option<CcVal> = None;
                    let mut custom_ms: Option<CcVal> = None;
                    if let Some(comps) = res.get("component").and_then(|v| v.as_array()) {
                        for c in comps {
                            let tag = c
                                .get("code")
                                .and_then(|x| x.get("text"))
                                .and_then(|x| x.as_str());
                            let vcc = c
                                .get("valueCodeableConcept")
                                .ok_or(EngineError::Malformed("missing custom method CC"))?;
                            let parsed = parse_closed_cc(vcc)?;
                            match tag {
                                Some("mo") => custom_mo = Some(parsed),
                                Some("ms") => custom_ms = Some(parsed),
                                _ => {
                                    return Err(EngineError::Malformed(
                                        "unknown lean visit component",
                                    ))
                                }
                            }
                        }
                    }
                    let (od_s, os_s) = match vs.split_once('|') {
                        Some((a, b)) => (a, b),
                        None => (vs, ""),
                    };
                    let od = decode_eye_meas_str(od_s, custom_mo)?;
                    let os = decode_eye_meas_str(os_s, custom_ms)?;
                    let note = res
                        .get("note")
                        .and_then(|v| v.as_array())
                        .and_then(|a| a.first())
                        .and_then(|n| n.get("text"))
                        .and_then(|v| v.as_str())
                        .map(String::from);
                    visits.push(EyeVisit {
                        date_days,
                        has_time,
                        time_min,
                        tz_q15,
                        od,
                        os,
                        note,
                    });
                }
            }
            "VisionPrescription" => {
                let dw_s = res
                    .get("dateWritten")
                    .and_then(|v| v.as_str())
                    .ok_or(EngineError::Malformed("lean Rx missing dateWritten"))?;
                let date_written_days = parse_iso_date(dw_s)?;
                let expires_offset = if let Some(exp_s) = res.get("created").and_then(|v| v.as_str())
                {
                    let ed = parse_iso_date(exp_s)?;
                    if ed <= date_written_days || ed - date_written_days > MAX_EXPIRES_OFFSET {
                        return Err(EngineError::Malformed("invalid lean Rx expiration"));
                    }
                    Some((ed - date_written_days) as u16)
                } else {
                    None
                };
                let prescriber_idx = if let Some(pref) = res
                    .get("prescriber")
                    .and_then(|p| p.get("reference"))
                    .and_then(|v| v.as_str())
                {
                    let num: usize = pref
                        .strip_prefix("resource:")
                        .and_then(|s| s.parse().ok())
                        .ok_or(EngineError::Malformed("invalid lean Rx prescriber ref"))?;
                    if num == 0 || num - 1 >= practitioners.len() {
                        return Err(EngineError::Malformed("lean Rx prescriber out of bounds"));
                    }
                    Some(num - 1)
                } else {
                    None
                };
                let specs_arr = res
                    .get("lensSpecification")
                    .and_then(|v| v.as_array())
                    .ok_or(EngineError::Malformed("lean Rx missing lensSpecification"))?;
                let mut specs = Vec::with_capacity(specs_arr.len());
                for sn in specs_arr {
                    let product = match sn.get("product") {
                        None => ProductKind::Lens,
                        Some(pv) => {
                            let mut cc = parse_closed_cc(pv)?;
                            if cc.codings.is_empty() && cc.text.as_deref() == Some("c") {
                                ProductKind::Contact
                            } else {
                                if cc.codings.is_empty() {
                                    if let Some(t) = cc.text.as_mut() {
                                        if t.starts_with("@") {
                                            t.remove(0);
                                        }
                                    }
                                }
                                ProductKind::Custom(cc)
                            }
                        }
                    };
                    let eye = match sn.get("eye").and_then(|v| v.as_str()) {
                        Some("right") => "right",
                        Some("left") => "left",
                        _ => return Err(EngineError::Malformed("invalid lean eye")),
                    };
                    let sphere_q = match sn.get("sphere").and_then(|v| v.as_number_str()) {
                        Some(r) => Some(
                            parse_fixed_scaled_i64(r, 2, 100, 25, SPHERE_Q_MIN, SPHERE_Q_MAX)?
                                as i16,
                        ),
                        None => None,
                    };
                    let cylinder_q = match sn.get("cylinder").and_then(|v| v.as_number_str()) {
                        Some(r) => {
                            Some(parse_fixed_scaled_i64(r, 2, 100, 25, CYL_Q_MIN, CYL_Q_MAX)?
                                as i16)
                        }
                        None => None,
                    };
                    let axis = match sn.get("axis").and_then(|v| v.as_number_str()) {
                        Some(r) => Some(parse_fixed_scaled_i64(r, 0, 1, 1, AXIS_MIN, AXIS_MAX)?
                            as u8),
                        None => None,
                    };
                    let mut prism = Vec::new();
                    if let Some(pa) = sn.get("prism").and_then(|v| v.as_array()) {
                        for pn in pa {
                            let raw = pn
                                .get("amount")
                                .and_then(|v| v.as_number_str())
                                .ok_or(EngineError::Malformed("lean prism missing amount"))?;
                            let amount_q = parse_fixed_scaled_i64(
                                raw,
                                2,
                                100,
                                25,
                                PRISM_Q_MIN,
                                PRISM_Q_MAX,
                            )? as u8;
                            let base = match pn.get("base").and_then(|v| v.as_str()) {
                                Some("up") => "up",
                                Some("down") => "down",
                                Some("in") => "in",
                                Some("out") => "out",
                                _ => return Err(EngineError::Malformed("invalid lean prism.base")),
                            };
                            prism.push(PrismVal { amount_q, base });
                        }
                    }
                    let add_q = match sn.get("add").and_then(|v| v.as_number_str()) {
                        Some(r) => {
                            Some(parse_fixed_scaled_i64(r, 2, 100, 25, ADD_Q_MIN, ADD_Q_MAX)? as u8)
                        }
                        None => None,
                    };
                    let power_q = match sn.get("power").and_then(|v| v.as_number_str()) {
                        Some(r) => Some(
                            parse_fixed_scaled_i64(r, 2, 100, 25, SPHERE_Q_MIN, SPHERE_Q_MAX)?
                                as i16,
                        ),
                        None => None,
                    };
                    let back_curve_c = match sn.get("backCurve").and_then(|v| v.as_number_str()) {
                        Some(r) => Some(parse_fixed_scaled_i64(
                            r,
                            2,
                            100,
                            1,
                            BACK_CURVE_C_MIN,
                            BACK_CURVE_C_MAX,
                        )? as u16),
                        None => None,
                    };
                    let diameter_t = match sn.get("diameter").and_then(|v| v.as_number_str()) {
                        Some(r) => Some(parse_fixed_scaled_i64(
                            r,
                            1,
                            10,
                            1,
                            DIAMETER_T_MIN,
                            DIAMETER_T_MAX,
                        )? as u8),
                        None => None,
                    };
                    let duration = if let Some(dv) = sn.get("duration") {
                        let raw = dv
                            .get("value")
                            .and_then(|v| v.as_number_str())
                            .ok_or(EngineError::Malformed("lean duration missing value"))?;
                        let value =
                            parse_fixed_scaled_i64(raw, 0, 1, 1, DURATION_MIN, DURATION_MAX)?
                                as u16;
                        let unit = match dv.get("code").and_then(|v| v.as_str()) {
                            Some("d") => "d",
                            Some("wk") => "wk",
                            Some("mo") => "mo",
                            Some("a") => "a",
                            _ => return Err(EngineError::Malformed("invalid lean duration unit")),
                        };
                        Some(LensDur { value, unit })
                    } else {
                        None
                    };
                    let undedup = |raw: &str, prev: Option<&str>| -> Result<String> {
                        if raw == "=" {
                            prev.map(String::from)
                                .ok_or(EngineError::Malformed("invalid = dedup in first lensSpec"))
                        } else if let Some(rest) = raw.strip_prefix('=') {
                            Ok(String::from(rest))
                        } else {
                            Ok(String::from(raw))
                        }
                    };
                    let prev_spec: Option<&LensSpecVal> = specs.last();
                    let color = match sn.get("color").and_then(|v| v.as_str()) {
                        Some(r) => Some(undedup(r, prev_spec.and_then(|p| p.color.as_deref()))?),
                        None => None,
                    };
                    let brand = match sn.get("brand").and_then(|v| v.as_str()) {
                        Some(r) => Some(undedup(r, prev_spec.and_then(|p| p.brand.as_deref()))?),
                        None => None,
                    };
                    let note = match sn
                        .get("note")
                        .and_then(|v| v.as_array())
                        .and_then(|a| a.first())
                        .and_then(|n| n.get("text"))
                        .and_then(|v| v.as_str())
                    {
                        Some(r) => Some(undedup(r, prev_spec.and_then(|p| p.note.as_deref()))?),
                        None => None,
                    };
                    specs.push(LensSpecVal {
                        product,
                        eye,
                        sphere_q,
                        cylinder_q,
                        axis,
                        prism,
                        add_q,
                        power_q,
                        back_curve_c,
                        diameter_t,
                        duration,
                        color,
                        brand,
                        note,
                    });
                }
                let mut pd_h = None;
                let mut pd_right_h = None;
                let mut pd_left_h = None;
                if let Some(pd_s) = res.get("id").and_then(|v| v.as_str()) {
                    let segs: Vec<&str> = pd_s.split('/').collect();
                    if segs.len() != 3 {
                        return Err(EngineError::Malformed("invalid lean Rx PD id"));
                    }
                    if !segs[0].is_empty() {
                        pd_h = Some(parse_fixed_scaled_i64(
                            segs[0],
                            1,
                            10,
                            5,
                            PD_BINOC_H_MIN,
                            PD_BINOC_H_MAX,
                        )? as u8);
                    }
                    if !segs[1].is_empty() {
                        pd_right_h = Some(parse_fixed_scaled_i64(
                            segs[1],
                            1,
                            10,
                            5,
                            PD_MONO_H_MIN,
                            PD_MONO_H_MAX,
                        )? as u8);
                    }
                    if !segs[2].is_empty() {
                        pd_left_h = Some(parse_fixed_scaled_i64(
                            segs[2],
                            1,
                            10,
                            5,
                            PD_MONO_H_MIN,
                            PD_MONO_H_MAX,
                        )? as u8);
                    }
                }
                prescriptions.push(EyeRx {
                    date_written_days,
                    expires_offset,
                    prescriber_idx,
                    pd_h,
                    pd_right_h,
                    pd_left_h,
                    specs,
                });
            }
            _ => {
                return Err(EngineError::Malformed(
                    "unexpected resourceType in lean eye-exam Bundle",
                ))
            }
        }
    }

    Ok(EyeExamClosed {
        patient,
        practitioners,
        org,
        exam_perf,
        baseline,
        visits,
        prescriptions,
    })
}

// ---------------------------------------------------------------------------
// Canonical FHIR R4 Bundle Hydrator (Exact Key Order Matching examples/*.json)
// ---------------------------------------------------------------------------

fn build_obs_entry(
    idx: usize,
    profile: &str,
    code: JsonValue,
    eff: Option<String>,
    perf_idx: Option<usize>,
    body_site: Option<(bool, usize)>,
    extra: Vec<(&str, JsonValue)>,
) -> JsonValue {
    let mut rf = vec![
        ("resourceType", js("Observation")),
        ("id", js(&idx.to_string())),
        ("meta", jmeta_prof(profile)),
        ("status", js("final")),
        (
            "category",
            JsonValue::Array(vec![jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(CS_OBS_CAT, "exam", "Exam")]),
            )])]),
        ),
        ("code", code),
        ("subject", jref("resource:0")),
    ];
    if let Some(e) = eff {
        rf.push(("effectiveDateTime", js(&e)));
    }
    if let Some(pi) = perf_idx {
        rf.push((
            "performer",
            JsonValue::Array(vec![jref(&format!("resource:{pi}"))]),
        ));
    }
    if let Some((is_od, bs_idx)) = body_site {
        let (code_s, disp_s) = if is_od {
            ("1290032005", "Structure of right eye proper")
        } else {
            ("1290031003", "Structure of left eye proper")
        };
        rf.push((
            "bodySite",
            jobj(vec![
                (
                    "extension",
                    JsonValue::Array(vec![jobj(vec![
                        ("url", js(EXT_BODY_SITE)),
                        ("valueReference", jref(&format!("resource:{bs_idx}"))),
                    ])]),
                ),
                (
                    "coding",
                    JsonValue::Array(vec![jcoding(CS_SNOMED, code_s, disp_s)]),
                ),
            ]),
        ));
    }
    rf.extend(extra);
    jobj(vec![
        ("fullUrl", js(&format!("resource:{idx}"))),
        ("resource", jobj(rf)),
    ])
}

fn ucum_qty(val: String, unit: &str, code: &str) -> JsonValue {
    jobj(vec![
        ("value", jnum(val)),
        ("unit", js(unit)),
        ("system", js(CS_UCUM)),
        ("code", js(code)),
    ])
}

fn tonometry_method_json(m: &TonoMethod) -> JsonValue {
    match m {
        TonoMethod::Goldmann => jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(
                CS_SNOMED,
                "389152008",
                "Goldmann applanation tonometry",
            )]),
        )]),
        TonoMethod::IcareRebound => jobj(vec![
            (
                "coding",
                JsonValue::Array(vec![jcoding(CS_SNOMED, "1286870002", "Rebound tonometry")]),
            ),
            ("text", js("iCare rebound tonometry")),
        ]),
        TonoMethod::Tonopen => jobj(vec![
            (
                "coding",
                JsonValue::Array(vec![jcoding(
                    CS_SNOMED,
                    "252803002",
                    "Applanation tonometry",
                )]),
            ),
            ("text", js("Tono-Pen applanation tonometry")),
        ]),
        TonoMethod::NonContactAir => jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(
                CS_SNOMED,
                "389150000",
                "Non-contact tonometry",
            )]),
        )]),
        TonoMethod::Pneumatonometry => jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(CS_SNOMED, "252804008", "Pneumatic tonometry")]),
        )]),
        TonoMethod::Perkins => jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(
                CS_SNOMED,
                "389151001",
                "Perkins applanation tonometry",
            )]),
        )]),
        TonoMethod::Other => jobj(vec![
            (
                "coding",
                JsonValue::Array(vec![jcoding(
                    CS_EYE,
                    "other-tonometry",
                    "Other tonometry method",
                )]),
            ),
            ("text", js("Other tonometry method")),
        ]),
        TonoMethod::Custom(cc) => cc.to_json(),
    }
}

fn emit_eye_observations_json(
    entries: &mut Vec<JsonValue>,
    perf_idx: Option<usize>,
    eff: &str,
    is_od: bool,
    bs_idx: usize,
    eye: &EyeMeas,
    note_pending: &mut Option<String>,
) {
    let take_note = |np: &mut Option<String>, extra: &mut Vec<(&str, JsonValue)>| {
        if let Some(n) = np.take() {
            extra.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(&n))])])));
        }
    };
    let bs = Some((is_od, bs_idx));

    // 1. IOP
    if let Some(iop) = eye.iop_tenths {
        let code = jobj(vec![(
            "coding",
            JsonValue::Array(vec![
                if is_od {
                    jcoding(CS_LOINC, "79892-6", "Right eye Intraocular pressure")
                } else {
                    jcoding(CS_LOINC, "79893-4", "Left eye Intraocular pressure")
                },
                jcoding(CS_SNOMED, "41633001", "Intraocular pressure"),
            ]),
        )]);
        let mut extra = vec![(
            "valueQuantity",
            ucum_qty(fmt_tenths(iop as i32), "mmHg", "mm[Hg]"),
        )];
        if let Some(m) = &eye.method {
            extra.push(("method", tonometry_method_json(m)));
        }
        take_note(note_pending, &mut extra);
        let idx = entries.len();
        entries.push(build_obs_entry(
            idx,
            PROF_IOP,
            code,
            Some(String::from(eff)),
            perf_idx,
            bs,
            extra,
        ));
    }

    // 2. VA Uncorrected
    if let Some(va) = eye.va_uncorr {
        let code = jobj(vec![
            (
                "coding",
                JsonValue::Array(vec![if is_od {
                    jcoding(
                        CS_LOINC,
                        "79882-7",
                        "Visual acuity uncorrected Right eye by Snellen eye chart",
                    )
                } else {
                    jcoding(
                        CS_LOINC,
                        "79883-5",
                        "Visual acuity uncorrected Left eye by Snellen eye chart",
                    )
                }]),
            ),
            ("text", js("Visual acuity uncorrected (LogMAR)")),
        ]);
        let mut extra = vec![(
            "valueQuantity",
            ucum_qty(fmt_hundredths(va as i32), "LogMAR", "{LogMAR}"),
        )];
        take_note(note_pending, &mut extra);
        extra.push((
            "component",
            JsonValue::Array(vec![jobj(vec![
                ("code", jobj(vec![("text", js("Snellen equivalent (derived)"))])),
                ("valueString", js(&fmt_snellen(va))),
            ])]),
        ));
        let idx = entries.len();
        entries.push(build_obs_entry(
            idx,
            PROF_VA,
            code,
            Some(String::from(eff)),
            perf_idx,
            bs,
            extra,
        ));
    }

    // 2b. VA Habitual
    if let Some(va) = eye.va_habitual {
        let code = jobj(vec![
            (
                "coding",
                JsonValue::Array(vec![jcoding(
                    CS_SNOMED,
                    "397536007",
                    "Corrected visual acuity",
                )]),
            ),
            ("text", js("Visual acuity habitual corrected (LogMAR)")),
        ]);
        let mut extra = vec![(
            "valueQuantity",
            ucum_qty(fmt_hundredths(va as i32), "LogMAR", "{LogMAR}"),
        )];
        take_note(note_pending, &mut extra);
        extra.push((
            "component",
            JsonValue::Array(vec![jobj(vec![
                ("code", jobj(vec![("text", js("Snellen equivalent (derived)"))])),
                ("valueString", js(&fmt_snellen(va))),
            ])]),
        ));
        let idx = entries.len();
        entries.push(build_obs_entry(
            idx,
            PROF_VA,
            code,
            Some(String::from(eff)),
            perf_idx,
            bs,
            extra,
        ));
    }

    // 3. VA Best Corrected
    if let Some(va) = eye.va_corr {
        let code = jobj(vec![
            (
                "coding",
                JsonValue::Array(vec![if is_od {
                    jcoding(
                        CS_LOINC,
                        "79880-1",
                        "Visual acuity best corrected Right eye by Snellen eye chart",
                    )
                } else {
                    jcoding(
                        CS_LOINC,
                        "79881-9",
                        "Visual acuity best corrected Left eye by Snellen eye chart",
                    )
                }]),
            ),
            ("text", js("Visual acuity best corrected (LogMAR)")),
        ]);
        let mut extra = vec![(
            "valueQuantity",
            ucum_qty(fmt_hundredths(va as i32), "LogMAR", "{LogMAR}"),
        )];
        take_note(note_pending, &mut extra);
        extra.push((
            "component",
            JsonValue::Array(vec![jobj(vec![
                ("code", jobj(vec![("text", js("Snellen equivalent (derived)"))])),
                ("valueString", js(&fmt_snellen(va))),
            ])]),
        ));
        let idx = entries.len();
        entries.push(build_obs_entry(
            idx,
            PROF_VA,
            code,
            Some(String::from(eff)),
            perf_idx,
            bs,
            extra,
        ));
    }

    // 4. Cup-to-Disc
    if let Some(cd) = eye.cd_tenths {
        let code = jobj(vec![(
            "coding",
            JsonValue::Array(vec![if is_od {
                jcoding(
                    CS_LOINC,
                    "71485-7",
                    "Right optic nerve Cup-disc ratio by Ophthalmoscopy",
                )
            } else {
                jcoding(
                    CS_LOINC,
                    "71484-0",
                    "Left optic nerve Cup-disc ratio by Ophthalmoscopy",
                )
            }]),
        )]);
        let mut extra = vec![(
            "valueQuantity",
            ucum_qty(fmt_tenths(cd as i32), "{ratio}", "{ratio}"),
        )];
        take_note(note_pending, &mut extra);
        let idx = entries.len();
        entries.push(build_obs_entry(
            idx,
            PROF_CD,
            code,
            Some(String::from(eff)),
            perf_idx,
            bs,
            extra,
        ));
    }

    // 5. VF MD
    if let Some(md) = eye.vf_md_tenths {
        let code = jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(
                CS_EYE,
                "vf-mean-deviation",
                "Visual field mean deviation",
            )]),
        )]);
        let mut extra = vec![("valueQuantity", ucum_qty(fmt_tenths(md as i32), "dB", "dB"))];
        take_note(note_pending, &mut extra);
        let idx = entries.len();
        entries.push(build_obs_entry(
            idx,
            PROF_VF,
            code,
            Some(String::from(eff)),
            perf_idx,
            bs,
            extra,
        ));
    }

    // 6. VF PSD
    if let Some(psd) = eye.vf_psd_tenths {
        let code = jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(
                CS_EYE,
                "vf-pattern-std-dev",
                "Visual field pattern standard deviation",
            )]),
        )]);
        let mut extra = vec![("valueQuantity", ucum_qty(fmt_tenths(psd as i32), "dB", "dB"))];
        take_note(note_pending, &mut extra);
        let idx = entries.len();
        entries.push(build_obs_entry(
            idx,
            PROF_VF,
            code,
            Some(String::from(eff)),
            perf_idx,
            bs,
            extra,
        ));
    }

    // 7. OCT RNFL
    if let Some(rnfl) = eye.rnfl_um {
        let code = jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(
                CS_EYE,
                "oct-rnfl-avg-thickness",
                "Peripapillary retinal nerve fiber layer average thickness by OCT",
            )]),
        )]);
        let mut extra = vec![("valueQuantity", ucum_qty(rnfl.to_string(), "um", "um"))];
        take_note(note_pending, &mut extra);
        let idx = entries.len();
        entries.push(build_obs_entry(
            idx,
            PROF_RNFL,
            code,
            Some(String::from(eff)),
            perf_idx,
            bs,
            extra,
        ));
    }

    // 8. Clinical Refraction
    if let Some(rf) = &eye.refraction {
        let code = jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(CS_SNOMED, "251794006", "Clinical refraction")]),
        )]);
        let mut extra = Vec::new();
        take_note(note_pending, &mut extra);
        let mut comps = Vec::new();
        if let Some(q) = rf.sphere_q {
            comps.push(jobj(vec![
                (
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            CS_SNOMED,
                            "251795007",
                            "Spherical lens power",
                        )]),
                    )]),
                ),
                ("valueQuantity", ucum_qty(fmt_quarter(q as i32), "D", "[diop]")),
            ]));
        }
        if let Some(q) = rf.cyl_q {
            comps.push(jobj(vec![
                (
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            CS_SNOMED,
                            "251797004",
                            "Cylindrical lens power",
                        )]),
                    )]),
                ),
                ("valueQuantity", ucum_qty(fmt_quarter(q as i32), "D", "[diop]")),
            ]));
        }
        if let Some(ax) = rf.axis {
            comps.push(jobj(vec![
                (
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            CS_SNOMED,
                            "251799001",
                            "Axis of cylinder",
                        )]),
                    )]),
                ),
                ("valueQuantity", ucum_qty(ax.to_string(), "deg", "deg")),
            ]));
        }
        extra.push(("component", JsonValue::Array(comps)));
        let idx = entries.len();
        entries.push(build_obs_entry(
            idx,
            PROF_REFRACTION,
            code,
            Some(String::from(eff)),
            perf_idx,
            bs,
            extra,
        ));
    }
}

fn closed_to_canonical_bundle(rec: &EyeExamClosed) -> JsonValue {
    let mut entries: Vec<JsonValue> = Vec::new();

    // 1. Patient (resource:0)
    {
        let mut rf = vec![
            ("resourceType", js("Patient")),
            ("id", js("0")),
            ("meta", jmeta_prof(PROF_PATIENT)),
        ];
        if rec.patient.family.is_some() || !rec.patient.given.is_empty() {
            let mut nf = Vec::new();
            if let Some(f) = &rec.patient.family {
                nf.push(("family", js(f)));
            }
            if !rec.patient.given.is_empty() {
                nf.push((
                    "given",
                    JsonValue::Array(rec.patient.given.iter().map(|g| js(g)).collect()),
                ));
            }
            rf.push(("name", JsonValue::Array(vec![jobj(nf)])));
        }
        if let Some(g) = &rec.patient.gender {
            rf.push(("gender", js(g)));
        }
        if let Some(bd) = rec.patient.birth_date_days {
            rf.push(("birthDate", js(&fmt_iso_date(bd))));
        }
        entries.push(jobj(vec![("fullUrl", js("resource:0")), ("resource", jobj(rf))]));
    }

    // 2. Practitioners (resource:1..=n)
    for pr in &rec.practitioners {
        let idx = entries.len();
        let mut rf = vec![
            ("resourceType", js("Practitioner")),
            ("id", js(&idx.to_string())),
            ("meta", jmeta_prof(PROF_PRACTITIONER)),
        ];
        if let Some(npi) = &pr.npi {
            rf.push((
                "identifier",
                JsonValue::Array(vec![jobj(vec![
                    ("system", js(CS_US_NPI)),
                    ("value", js(npi)),
                ])]),
            ));
        }
        if let Some(n) = &pr.name {
            rf.push(("name", JsonValue::Array(vec![jobj(vec![("text", js(n))])])));
        }
        if let Some(ph) = &pr.phone {
            rf.push((
                "telecom",
                JsonValue::Array(vec![jobj(vec![
                    ("system", js("phone")),
                    ("value", js(ph)),
                ])]),
            ));
        }
        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{idx}"))),
            ("resource", jobj(rf)),
        ]));
    }

    // 3. Optional Organization
    let mut org_entry_idx: Option<usize> = None;
    if rec.org.present {
        let idx = entries.len();
        org_entry_idx = Some(idx);
        let mut rf = vec![
            ("resourceType", js("Organization")),
            ("id", js(&idx.to_string())),
            ("meta", jmeta_prof(PROF_ORGANIZATION)),
            ("name", js(&rec.org.name)),
        ];
        if let Some(ph) = &rec.org.phone {
            rf.push((
                "telecom",
                JsonValue::Array(vec![jobj(vec![
                    ("system", js("phone")),
                    ("value", js(ph)),
                ])]),
            ));
        }
        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{idx}"))),
            ("resource", jobj(rf)),
        ]));
    }

    let exam_perf_idx = match rec.exam_perf {
        ExamPerf::Prac0 => Some(1),
        ExamPerf::Org => org_entry_idx,
        ExamPerf::None => None,
    };

    // 3b. Deterministic BodyStructure OD / OS
    let need_od = rec.baseline.pachy_od.is_some() || rec.visits.iter().any(|v| !v.od.is_empty());
    let need_os = rec.baseline.pachy_os.is_some() || rec.visits.iter().any(|v| !v.os.is_empty());
    let bs_od_idx = if need_od {
        let idx = entries.len();
        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{idx}"))),
            (
                "resource",
                jobj(vec![
                    ("resourceType", js("BodyStructure")),
                    ("id", js(&idx.to_string())),
                    ("meta", jmeta_prof(PROF_BODY_STRUCTURE)),
                    (
                        "location",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(CS_SNOMED, "244486005", "Entire eye")]),
                        )]),
                    ),
                    (
                        "locationQualifier",
                        JsonValue::Array(vec![jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(CS_SNOMED, "24028007", "Right")]),
                        )])]),
                    ),
                    ("patient", jref("resource:0")),
                ]),
            ),
        ]));
        Some(idx)
    } else {
        None
    };
    let bs_os_idx = if need_os {
        let idx = entries.len();
        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{idx}"))),
            (
                "resource",
                jobj(vec![
                    ("resourceType", js("BodyStructure")),
                    ("id", js(&idx.to_string())),
                    ("meta", jmeta_prof(PROF_BODY_STRUCTURE)),
                    (
                        "location",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(CS_SNOMED, "244486005", "Entire eye")]),
                        )]),
                    ),
                    (
                        "locationQualifier",
                        JsonValue::Array(vec![jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(CS_SNOMED, "7771000", "Left")]),
                        )])]),
                    ),
                    ("patient", jref("resource:0")),
                ]),
            ),
        ]));
        Some(idx)
    } else {
        None
    };

    // 4. Optional Condition
    if let Some(dk) = &rec.baseline.dx {
        let idx = entries.len();
        let mut rf = vec![
            ("resourceType", js("Condition")),
            ("id", js(&idx.to_string())),
            ("meta", jmeta_prof(PROF_CONDITION)),
        ];
        if *dk == DxKind::None {
            rf.push((
                "verificationStatus",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(CS_COND_VER, "refuted", "Refuted")]),
                )]),
            ));
        } else {
            rf.push((
                "clinicalStatus",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(CS_COND_CLIN, "active", "Active")]),
                )]),
            ));
            let (vc, vd) = if *dk == DxKind::Suspect {
                ("provisional", "Provisional")
            } else if rec.baseline.dx_unconfirmed {
                ("unconfirmed", "Unconfirmed")
            } else {
                ("confirmed", "Confirmed")
            };
            rf.push((
                "verificationStatus",
                jobj(vec![("coding", JsonValue::Array(vec![jcoding(CS_COND_VER, vc, vd)]))]),
            ));
        }
        rf.push((
            "category",
            JsonValue::Array(vec![jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(
                    CS_COND_CAT,
                    "problem-list-item",
                    "Problem List Item",
                )]),
            )])]),
        ));
        let code_j = match dk {
            DxKind::None => jobj(vec![
                (
                    "coding",
                    JsonValue::Array(vec![jcoding(CS_SNOMED, "23986001", "Glaucoma")]),
                ),
                ("text", js("No glaucoma")),
            ]),
            DxKind::Suspect => jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(CS_SNOMED, "833278008", "Glaucoma suspect")]),
            )]),
            DxKind::Poag => jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(
                    CS_SNOMED,
                    "77075001",
                    "Primary open angle glaucoma",
                )]),
            )]),
            DxKind::Pacg => jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(
                    CS_SNOMED,
                    "392288006",
                    "Primary angle-closure glaucoma",
                )]),
            )]),
            DxKind::Ntg => jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(CS_SNOMED, "50485007", "Low tension glaucoma")]),
            )]),
            DxKind::Secondary => jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(CS_SNOMED, "95717004", "Secondary glaucoma")]),
            )]),
            DxKind::Oht => jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(CS_SNOMED, "4210003", "Ocular hypertension")]),
            )]),
            DxKind::Custom => rec
                .baseline
                .dx_cc
                .as_ref()
                .map(|c| c.to_json())
                .unwrap_or_else(|| jobj(vec![])),
        };
        rf.push(("code", code_j));
        rf.push(("subject", jref("resource:0")));
        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{idx}"))),
            ("resource", jobj(rf)),
        ]));
    }

    // 5. Optional MedicationStatement
    if let Some(dr) = &rec.baseline.drop_regimen {
        let idx = entries.len();
        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{idx}"))),
            (
                "resource",
                jobj(vec![
                    ("resourceType", js("MedicationStatement")),
                    ("id", js(&idx.to_string())),
                    ("meta", jmeta_prof(PROF_MED_STMT)),
                    ("status", js("active")),
                    ("medicationCodeableConcept", jobj(vec![("text", js(dr))])),
                    ("subject", jref("resource:0")),
                    (
                        "dosage",
                        JsonValue::Array(vec![jobj(vec![(
                            "route",
                            jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jcoding(
                                    CS_SNOMED,
                                    "54485002",
                                    "Ophthalmic route",
                                )]),
                            )]),
                        )])]),
                    ),
                ]),
            ),
        ]));
    }

    // 6. Optional Target IOP Goals (OD then OS)
    for (is_od, opt_val) in [(true, rec.baseline.target_od), (false, rec.baseline.target_os)] {
        if let Some(mmhg) = opt_val {
            let idx = entries.len();
            let (desc, code, disp) = if is_od {
                (
                    "Target intraocular pressure (OD - Right eye)",
                    "79892-6",
                    "Right eye Intraocular pressure",
                )
            } else {
                (
                    "Target intraocular pressure (OS - Left eye)",
                    "79893-4",
                    "Left eye Intraocular pressure",
                )
            };
            entries.push(jobj(vec![
                ("fullUrl", js(&format!("resource:{idx}"))),
                (
                    "resource",
                    jobj(vec![
                        ("resourceType", js("Goal")),
                        ("id", js(&idx.to_string())),
                        ("meta", jmeta_prof(PROF_GOAL)),
                        ("lifecycleStatus", js("active")),
                        ("description", jobj(vec![("text", js(desc))])),
                        ("subject", jref("resource:0")),
                        (
                            "target",
                            JsonValue::Array(vec![jobj(vec![
                                (
                                    "measure",
                                    jobj(vec![(
                                        "coding",
                                        JsonValue::Array(vec![jcoding(CS_LOINC, code, disp)]),
                                    )]),
                                ),
                                (
                                    "detailRange",
                                    jobj(vec![("high", ucum_qty(mmhg.to_string(), "mmHg", "mm[Hg]"))]),
                                ),
                            ])]),
                        ),
                    ]),
                ),
            ]));
        }
    }

    // 7. Optional Pachymetry Observations (OD then OS)
    if let (Some(um), Some(bs_id)) = (rec.baseline.pachy_od, bs_od_idx) {
        let idx = entries.len();
        let code = jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(
                CS_LOINC,
                "79825-6",
                "Right cornea Central corneal thickness Pachymetry",
            )]),
        )]);
        entries.push(build_obs_entry(
            idx,
            PROF_PACHY,
            code,
            None,
            exam_perf_idx,
            Some((true, bs_id)),
            vec![("valueQuantity", ucum_qty(um.to_string(), "um", "um"))],
        ));
    }
    if let (Some(um), Some(bs_id)) = (rec.baseline.pachy_os, bs_os_idx) {
        let idx = entries.len();
        let code = jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(
                CS_LOINC,
                "79826-4",
                "Left cornea Central corneal thickness Pachymetry",
            )]),
        )]);
        entries.push(build_obs_entry(
            idx,
            PROF_PACHY,
            code,
            None,
            exam_perf_idx,
            Some((false, bs_id)),
            vec![("valueQuantity", ucum_qty(um.to_string(), "um", "um"))],
        ));
    }

    // 8. Visits
    for v in &rec.visits {
        let eff = fmt_visit_effective(v.date_days, v.has_time, v.time_min, v.tz_q15);
        let mut note_pending = v.note.clone();
        if !v.od.is_empty() {
            if let Some(bs_id) = bs_od_idx {
                emit_eye_observations_json(
                    &mut entries,
                    exam_perf_idx,
                    &eff,
                    true,
                    bs_id,
                    &v.od,
                    &mut note_pending,
                );
            }
        }
        if !v.os.is_empty() {
            if let Some(bs_id) = bs_os_idx {
                emit_eye_observations_json(
                    &mut entries,
                    exam_perf_idx,
                    &eff,
                    false,
                    bs_id,
                    &v.os,
                    &mut note_pending,
                );
            }
        }
    }

    // 9. Prescriptions (+ optional PD Observation)
    for rx in &rec.prescriptions {
        let rx_perf = rx.prescriber_idx.map(|pi| 1 + pi);
        let idx = entries.len();
        let mut rf = vec![
            ("resourceType", js("VisionPrescription")),
            ("id", js(&idx.to_string())),
            ("meta", jmeta_prof(PROF_VISION_RX)),
        ];
        if let Some(off) = rx.expires_offset {
            rf.push((
                "extension",
                JsonValue::Array(vec![jobj(vec![
                    ("url", js(EXT_RX_EXPIRATION)),
                    ("valueDate", js(&fmt_iso_date(rx.date_written_days + off as u32))),
                ])]),
            ));
        }
        let dw_s = fmt_iso_date(rx.date_written_days);
        rf.push(("status", js("active")));
        rf.push(("created", js(&dw_s)));
        rf.push(("patient", jref("resource:0")));
        rf.push(("dateWritten", js(&dw_s)));
        if let Some(pidx) = rx_perf {
            rf.push(("prescriber", jref(&format!("resource:{pidx}"))));
        } else {
            rf.push((
                "prescriber",
                jobj(vec![(
                    "extension",
                    JsonValue::Array(vec![jobj(vec![
                        ("url", js(EXT_DAR)),
                        ("valueCode", js("unknown")),
                    ])]),
                )]),
            ));
        }

        let mut lspecs = Vec::with_capacity(rx.specs.len());
        for s in &rx.specs {
            let prod_j = match &s.product {
                ProductKind::Lens => jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(CS_PRODUCT, "lens", "Lens")]),
                )]),
                ProductKind::Contact => jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(CS_PRODUCT, "contact", "Contact Lens")]),
                )]),
                ProductKind::Custom(cc) => cc.to_json(),
            };
            let mut sf = vec![("product", prod_j), ("eye", js(s.eye))];
            if let Some(q) = s.sphere_q {
                sf.push(("sphere", jnum(fmt_quarter(q as i32))));
            }
            if let Some(q) = s.cylinder_q {
                sf.push(("cylinder", jnum(fmt_quarter(q as i32))));
            }
            if let Some(a) = s.axis {
                sf.push(("axis", jnum(a.to_string())));
            }
            if !s.prism.is_empty() {
                let ps = s
                    .prism
                    .iter()
                    .map(|p| {
                        jobj(vec![
                            ("amount", jnum(fmt_quarter(p.amount_q as i32))),
                            ("base", js(p.base)),
                        ])
                    })
                    .collect();
                sf.push(("prism", JsonValue::Array(ps)));
            }
            if let Some(q) = s.add_q {
                sf.push(("add", jnum(fmt_quarter(q as i32))));
            }
            if let Some(q) = s.power_q {
                sf.push(("power", jnum(fmt_quarter(q as i32))));
            }
            if let Some(c) = s.back_curve_c {
                sf.push(("backCurve", jnum(fmt_hundredths(c as i32))));
            }
            if let Some(t) = s.diameter_t {
                sf.push(("diameter", jnum(fmt_tenths(t as i32))));
            }
            if let Some(d) = &s.duration {
                sf.push(("duration", ucum_qty(d.value.to_string(), d.unit, d.unit)));
            }
            if let Some(c) = &s.color {
                sf.push(("color", js(c)));
            }
            if let Some(b) = &s.brand {
                sf.push(("brand", js(b)));
            }
            if let Some(n) = &s.note {
                sf.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(n))])])));
            }
            lspecs.push(jobj(sf));
        }
        rf.push(("lensSpecification", JsonValue::Array(lspecs)));
        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{idx}"))),
            ("resource", jobj(rf)),
        ]));

        if rx.has_any_pd() {
            let pd_idx = entries.len();
            let code = jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(
                    CS_LOINC,
                    "8639-7",
                    "Eye Pupillary distance.binocular",
                )]),
            )]);
            let mut extra = Vec::new();
            if let Some(h) = rx.pd_h {
                extra.push(("valueQuantity", ucum_qty(fmt_half(h as u32), "mm", "mm")));
            }
            let mut comps = Vec::new();
            if let Some(h) = rx.pd_right_h {
                comps.push(jobj(vec![
                    (
                        "code",
                        jobj(vec![("text", js("Right monocular pupillary distance"))]),
                    ),
                    ("valueQuantity", ucum_qty(fmt_half(h as u32), "mm", "mm")),
                ]));
            }
            if let Some(h) = rx.pd_left_h {
                comps.push(jobj(vec![
                    (
                        "code",
                        jobj(vec![("text", js("Left monocular pupillary distance"))]),
                    ),
                    ("valueQuantity", ucum_qty(fmt_half(h as u32), "mm", "mm")),
                ]));
            }
            if !comps.is_empty() {
                extra.push(("component", JsonValue::Array(comps)));
            }
            entries.push(build_obs_entry(
                pd_idx,
                PROF_PD,
                code,
                Some(dw_s),
                rx_perf.or(exam_perf_idx),
                None,
                extra,
            ));
        }
    }

    jobj(vec![
        ("resourceType", js("Bundle")),
        ("meta", jmeta_prof(SHC2_EYE_BUNDLE_PROFILE)),
        ("type", js("collection")),
        ("entry", JsonValue::Array(entries)),
    ])
}

// ---------------------------------------------------------------------------
// Open-World Mode Marker Escaping (0 bytes overhead on closed-profile bundles)
// ---------------------------------------------------------------------------

fn is_closed_eye_bundle(bundle: &JsonValue) -> bool {
    bundle
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
        .is_some_and(|arr| {
            arr.iter()
                .any(|u| u.as_str() == Some(SHC2_EYE_BUNDLE_PROFILE))
        })
}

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
// EyeExamInvariantHook
// ---------------------------------------------------------------------------

pub struct EyeExamInvariantHook;

impl InvariantHook for EyeExamInvariantHook {
    fn id(&self) -> &'static str {
        "eye-exam-v3-flattuple"
    }

    fn strip(&self, bundle: &JsonValue) -> Result<JsonValue> {
        if !is_closed_eye_bundle(bundle) {
            return Ok(strip_open_world(bundle));
        }
        let closed = parse_closed_eye_bundle(bundle)?;
        Ok(closed_to_lean(&closed))
    }

    fn hydrate(&self, lean: &JsonValue) -> Result<JsonValue> {
        if lean.get("meta").is_some() {
            return Ok(hydrate_open_world(lean));
        }
        let closed = lean_to_closed(lean)?;
        Ok(closed_to_canonical_bundle(&closed))
    }
}
