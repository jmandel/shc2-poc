//! Hook 1 (`GrowthChartInvariantHook`) for `growth-chart` v3:
//!
//! - **Closed-Profile Mode** (`Bundle.meta.profile` declares `shc2-growth-chart-bundle`):
//!   - Strict domain semantic validation (all 10 negative fixtures, exact precision/bounds,
//!     per-observation notes, dual-coded recumbent length `8302-2` + `8306-3`, `gestational-age`,
//!     `mid-parental-height`, and verified pure-integer `codec-derived` BMI `Observation`s).
//!   - Projects into a canonical flat-tuple R4 FHIR `Bundle` (`Patient` + optional
//!     `Practitioner`/`Organization` + 1 `Observation` carrying `SampledData.data` series for
//!     visit ages, heights, weights, head circumferences, bone ages, and optional `note[]`),
//!     eliding all profile scaffolding and derived BMI Observations.
//!   - Hydrates deterministically back to the exact canonical `Shc2GrowthChartBundle` with
//!     exact decimal formatting (`XX.X` cm, `X.XX` kg, `XX.X` kg/m2) and synthesized
//!     `codec-derived` BMI Observations (`>= 730` days).
//! - **Open-World Zero-Coercion Mode** (`Bundle.meta.profile` does NOT declare
//!   `shc2-growth-chart-bundle`):
//!   - 100% lossless pass-through with zero coercion, zero dropped entries, and zero rejected
//!     resources (arbitrary pediatric growth bundles, imperial units, extra Conditions/Observations,
//!     extensions, narratives, etc.).

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use shc2_codec_kit::{civil_from_days, days_from_civil, days_in_month};
use shc2_fhir_engine::{EngineError, InvariantHook, JsonValue, Result};

pub const PROF_BUNDLE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bundle";
const PROF_PATIENT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-patient";
const PROF_PRACTITIONER: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-practitioner";
const PROF_ORGANIZATION: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-organization";
const PROF_GA: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-gestational-age";
const PROF_MPH: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-mid-parental-height";
const PROF_HEIGHT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-height";
const PROF_WEIGHT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-weight";
const PROF_BMI: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bmi";
const PROF_HC: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-head-circumference";
const PROF_BONE_AGE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bone-age";

const LOINC: &str = "http://loinc.org";
const UCUM: &str = "http://unitsofmeasure.org";
const OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
const GROWTH_CS: &str = "https://lab.smarthealth.cards/CodeSystem/growth-chart";
const PROVENANCE_CS: &str = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";

const SENTINEL_ABSENT_TYPE: &str = "__shc2_gc_absent_type__";

const MAX_GIVEN_NAMES: usize = 4;
const MAX_NAME_LEN: usize = 64;
const MAX_PROVIDER_LEN: usize = 80;
const MAX_NOTE_LEN: usize = 160;
const MAX_VISITS: usize = 128;

const EPOCH_1900_DAYS: i64 = days_from_civil(1900, 1, 1);
const MAX_BIRTH_DAYS_1900: u32 = (days_from_civil(2099, 12, 31) - EPOCH_1900_DAYS) as u32;
const MAX_AGE_DAYS: u16 = 7670;
const AGE_24_MONTHS_DAYS: u16 = 730;

const MIN_GA_WEEKS: u8 = 22;
const MAX_GA_WEEKS: u8 = 44;
const MIN_GA_TOTAL_DAYS: u16 = (MIN_GA_WEEKS as u16) * 7;
const MAX_GA_TOTAL_DAYS: u16 = (MAX_GA_WEEKS as u16) * 7 + 6;

const MIN_MPH_MM: u16 = 1200;
const MAX_MPH_MM: u16 = 2100;
const MIN_HEIGHT_MM: u16 = 200;
const MAX_HEIGHT_MM: u16 = 2300;
const MIN_WEIGHT_DAG: u16 = 30;
const MAX_WEIGHT_DAG: u16 = 25000;
const MIN_HC_MM: u16 = 200;
const MAX_HC_MM: u16 = 700;
const MAX_BONE_AGE_MONTHS: u8 = 240;

const POS_RECUMBENT: u8 = 0;
const POS_STANDING: u8 = 1;

const FLAG_HEIGHT: u8 = 1 << 0;
const FLAG_WEIGHT: u8 = 1 << 1;
const FLAG_HC: u8 = 1 << 2;
const FLAG_BONE_AGE: u8 = 1 << 3;
const FLAG_POS_OVERRIDE: u8 = 1 << 4;

pub struct GrowthChartInvariantHook;

// ---------------------------------------------------------------------------
// JSON & Formatting Helpers
// ---------------------------------------------------------------------------

fn js(v: &str) -> JsonValue {
    JsonValue::String(String::from(v))
}

fn jnum_int(v: u64) -> JsonValue {
    JsonValue::Number(v.to_string())
}

fn jnum_tenths(v: u64) -> JsonValue {
    JsonValue::Number(format!("{}.{}", v / 10, v % 10))
}

fn jnum_hundredths(v: u64) -> JsonValue {
    JsonValue::Number(format!("{}.{:02}", v / 100, v % 100))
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

fn jcat(code: &str, display: &str) -> JsonValue {
    JsonValue::Array(vec![jobj(vec![(
        "coding",
        JsonValue::Array(vec![jobj(vec![
            ("system", js(OBS_CAT)),
            ("code", js(code)),
            ("display", js(display)),
        ])]),
    )])])
}

#[inline]
pub const fn compute_bmi_tenths(weight_dag: u16, height_mm: u16) -> u64 {
    let h = height_mm as u64;
    let denom = h * h;
    if denom == 0 {
        return 0;
    }
    ((weight_dag as u64) * 100_000 + denom / 2) / denom
}

#[inline]
fn default_height_pos(age_days: u16) -> u8 {
    if age_days < AGE_24_MONTHS_DAYS {
        POS_RECUMBENT
    } else {
        POS_STANDING
    }
}

fn format_date_from_1900(days_1900: u32) -> String {
    let (y, m, d) = civil_from_days(EPOCH_1900_DAYS + days_1900 as i64);
    format!("{:04}-{:02}-{:02}", y as u32, m, d)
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

fn parse_iso_date_epoch_days(s: &str) -> Result<i64> {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return Err(EngineError::Malformed("date must be YYYY-MM-DD"));
    }
    let y = parse_digits(&b[0..4]).ok_or(EngineError::Malformed("invalid date year"))?;
    let m = parse_digits(&b[5..7]).ok_or(EngineError::Malformed("invalid date month"))?;
    let d = parse_digits(&b[8..10]).ok_or(EngineError::Malformed("invalid date day"))?;
    if !(1..=12).contains(&m) || d < 1 || d > days_in_month(y, m) {
        return Err(EngineError::Malformed("invalid calendar date"));
    }
    Ok(days_from_civil(y as i32, m, d))
}

fn parse_birth_days(s: &str) -> Result<u32> {
    let epoch_days = parse_iso_date_epoch_days(s)?;
    let off = epoch_days - EPOCH_1900_DAYS;
    if off < 0 || off > MAX_BIRTH_DAYS_1900 as i64 {
        return Err(EngineError::Malformed(
            "birthDate must be in 1900-01-01..=2099-12-31",
        ));
    }
    Ok(off as u32)
}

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
        if b < 0x20 || b == 0x7F {
            return Err(EngineError::Malformed(
                "control character not allowed in text field",
            ));
        }
    }
    Ok(())
}

fn parse_exact_scaled(raw: &str, scale: u8) -> Result<u64> {
    let b = raw.as_bytes();
    if b.is_empty() {
        return Err(EngineError::Malformed("empty numeric value"));
    }
    let mut dot_pos: Option<usize> = None;
    for (i, &c) in b.iter().enumerate() {
        if c == b'.' {
            if dot_pos.is_some() {
                return Err(EngineError::Malformed("multiple decimal points"));
            }
            dot_pos = Some(i);
        } else if !c.is_ascii_digit() {
            return Err(EngineError::Malformed(
                "invalid character in positive decimal number",
            ));
        }
    }
    let (int_part, frac_part) = match dot_pos {
        Some(pos) => (&b[..pos], &b[pos + 1..]),
        None => (b, &[][..]),
    };
    if int_part.is_empty() || (int_part.len() > 1 && int_part[0] == b'0') {
        return Err(EngineError::Malformed("invalid integer part in numeric value"));
    }
    if dot_pos.is_some() && frac_part.is_empty() {
        return Err(EngineError::Malformed("trailing decimal point"));
    }
    if scale == 0 && dot_pos.is_some() {
        return Err(EngineError::Malformed("integer value required"));
    }

    let mut val = 0u64;
    for &c in int_part {
        val = val
            .checked_mul(10)
            .and_then(|x| x.checked_add((c - b'0') as u64))
            .ok_or(EngineError::Malformed("numeric overflow"))?;
    }
    let mut used_frac = 0u8;
    for &c in frac_part {
        if used_frac < scale {
            val = val
                .checked_mul(10)
                .and_then(|x| x.checked_add((c - b'0') as u64))
                .ok_or(EngineError::Malformed("numeric overflow"))?;
            used_frac += 1;
        } else if c != b'0' {
            return Err(EngineError::Malformed(
                "value exceeds supported decimal precision",
            ));
        }
    }
    while used_frac < scale {
        val = val
            .checked_mul(10)
            .ok_or(EngineError::Malformed("numeric overflow"))?;
        used_frac += 1;
    }
    Ok(val)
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
                        "primitive extensions (_*) are forbidden in closed growth-chart profile",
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
            "contained" | "text" | "implicitRules" | "language" | "modifierExtension" | "extension"
        ) {
            return Err(EngineError::Malformed(
                "forbidden DomainResource field in closed growth-chart profile",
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
                    return Err(EngineError::Malformed("meta.profile entries must be non-empty strings"));
                }
            }
            continue;
        }
        if ks == "resourceType" || ks == "id" {
            continue;
        }
        if !extra_allowed.contains(&ks) {
            return Err(EngineError::Malformed(
                "unexpected field in closed growth-chart resource",
            ));
        }
    }
    Ok(())
}

fn is_closed_growth_chart_bundle(bundle: &JsonValue) -> bool {
    bundle
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
        .is_some_and(|arr| arr.iter().any(|u| u.as_str() == Some(PROF_BUNDLE)))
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

fn resolve_ref(v: &JsonValue, ref_map: &BTreeMap<String, usize>) -> Result<usize> {
    check_allowed_keys(v, &["reference"], "Reference only allows reference field")?;
    let r = req_str(v, "reference", 128)?;
    ref_map
        .get(r)
        .copied()
        .ok_or(EngineError::Malformed("dangling internal Reference in Bundle"))
}

// ---------------------------------------------------------------------------
// Intermediate Domain Model
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default)]
struct Visit {
    age_days: u16,
    height_mm: Option<u16>,
    height_pos: u8,
    height_note: Option<String>,
    weight_dag: Option<u16>,
    weight_note: Option<String>,
    hc_mm: Option<u16>,
    hc_note: Option<String>,
    bone_age_months: Option<u8>,
    bone_age_note: Option<String>,
}

impl Visit {
    fn derives_bmi(&self) -> bool {
        self.height_mm.is_some() && self.weight_dag.is_some() && self.age_days >= AGE_24_MONTHS_DAYS
    }

    fn flags(&self) -> u8 {
        let mut f = 0u8;
        if self.height_mm.is_some() {
            f |= FLAG_HEIGHT;
            if self.height_pos != default_height_pos(self.age_days) {
                f |= FLAG_POS_OVERRIDE;
            }
        }
        if self.weight_dag.is_some() {
            f |= FLAG_WEIGHT;
        }
        if self.hc_mm.is_some() {
            f |= FLAG_HC;
        }
        if self.bone_age_months.is_some() {
            f |= FLAG_BONE_AGE;
        }
        f
    }
}

#[derive(Clone, Debug)]
struct GrowthChart {
    family: Option<String>,
    given: Vec<String>,
    gender: String,
    birth_days: u32,
    ga: Option<(u8, Option<u8>)>, // (weeks, optional extra days)
    mph_mm: Option<u16>,
    practitioner_name: Option<String>,
    clinic_name: Option<String>,
    visits: Vec<Visit>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ObsKind {
    GestationalAge,
    MidParentalHeight,
    HeightStanding,
    HeightRecumbent,
    Weight,
    Bmi,
    HeadCircumference,
    BoneAge,
}

fn classify_obs_code(obs: &JsonValue) -> Result<ObsKind> {
    let code_node = obs
        .get("code")
        .ok_or(EngineError::Malformed("Observation.code is required"))?;
    check_allowed_keys(code_node, &["coding", "text"], "invalid Observation.code")?;
    let codings = code_node
        .get("coding")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Observation.code.coding is required"))?;
    if codings.is_empty() || codings.len() > 2 {
        return Err(EngineError::Malformed(
            "Observation.code.coding must have 1 or 2 codings",
        ));
    }
    let text = opt_str(code_node, "text", 128)?;

    fn parse_coding(c: &JsonValue) -> Result<(&str, &str)> {
        check_allowed_keys(c, &["system", "code", "display"], "invalid Coding")?;
        let sys = req_str(c, "system", 128)?;
        let code = req_str(c, "code", 64)?;
        let _ = opt_str(c, "display", 128)?;
        Ok((sys, code))
    }

    let (s0, k0) = parse_coding(&codings[0])?;
    if codings.len() == 1 {
        if s0 == GROWTH_CS && k0 == "mid-parental-height" {
            if let Some(t) = text {
                if t != "Mid-parental target height" {
                    return Err(EngineError::Malformed(
                        "mid-parental-height code.text mismatch",
                    ));
                }
            }
            return Ok(ObsKind::MidParentalHeight);
        }
        if text.is_some() {
            return Err(EngineError::Malformed("unexpected Observation.code.text"));
        }
        if s0 == LOINC {
            return match k0 {
                "76516-4" => Ok(ObsKind::GestationalAge),
                "8302-2" => Ok(ObsKind::HeightStanding),
                "29463-7" => Ok(ObsKind::Weight),
                "39156-5" => Ok(ObsKind::Bmi),
                "9843-4" => Ok(ObsKind::HeadCircumference),
                "85151-9" => Ok(ObsKind::BoneAge),
                _ => Err(EngineError::Malformed("unsupported LOINC Observation.code")),
            };
        }
        return Err(EngineError::Malformed("unsupported Observation.code"));
    }

    if text.is_some() {
        return Err(EngineError::Malformed("unexpected Observation.code.text"));
    }
    let (s1, k1) = parse_coding(&codings[1])?;
    if s0 != LOINC || s1 != LOINC {
        return Err(EngineError::Malformed(
            "dual-coded Observation must use http://loinc.org",
        ));
    }
    if (k0 == "8302-2" && k1 == "8306-3") || (k0 == "8306-3" && k1 == "8302-2") {
        return Ok(ObsKind::HeightRecumbent);
    }
    if (k0 == "76516-4" && k1 == "18185-9") || (k0 == "18185-9" && k1 == "76516-4") {
        return Ok(ObsKind::GestationalAge);
    }
    Err(EngineError::Malformed("unsupported dual Observation.code"))
}

fn check_single_category(obs: &JsonValue, expected: &str) -> Result<()> {
    let cats = obs
        .get("category")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Observation.category is required"))?;
    if cats.len() != 1 {
        return Err(EngineError::Malformed(
            "Observation.category must have 1 entry",
        ));
    }
    check_allowed_keys(&cats[0], &["coding"], "invalid Observation.category")?;
    let codings = cats[0]
        .get("coding")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("category.coding is required"))?;
    if codings.len() != 1 {
        return Err(EngineError::Malformed(
            "category.coding must have 1 entry",
        ));
    }
    check_allowed_keys(
        &codings[0],
        &["system", "code", "display"],
        "invalid category Coding",
    )?;
    if codings[0].get("system").and_then(|v| v.as_str()) != Some(OBS_CAT)
        || codings[0].get("code").and_then(|v| v.as_str()) != Some(expected)
    {
        return Err(EngineError::Malformed("unexpected Observation.category code"));
    }
    let _ = opt_str(&codings[0], "display", 64)?;
    Ok(())
}

fn check_subject_patient(
    obs: &JsonValue,
    ref_map: &BTreeMap<String, usize>,
    pat_idx: usize,
) -> Result<()> {
    let subj = obs
        .get("subject")
        .ok_or(EngineError::Malformed("Observation.subject is required"))?;
    if resolve_ref(subj, ref_map)? != pat_idx {
        return Err(EngineError::Malformed(
            "Observation.subject must resolve to Bundle Patient",
        ));
    }
    Ok(())
}

fn check_performer_exact(
    obs: &JsonValue,
    ref_map: &BTreeMap<String, usize>,
    pract_idx: Option<usize>,
    org_idx: Option<usize>,
) -> Result<()> {
    let expected = usize::from(pract_idx.is_some()) + usize::from(org_idx.is_some());
    let Some(perf_node) = obs.get("performer") else {
        if expected == 0 {
            return Ok(());
        }
        return Err(EngineError::Malformed(
            "Observation.performer must reference Bundle Practitioner/Organization",
        ));
    };
    if expected == 0 {
        return Err(EngineError::Malformed(
            "Observation.performer forbidden without Practitioner/Organization",
        ));
    }
    let arr = perf_node
        .as_array()
        .ok_or(EngineError::Malformed("Observation.performer must be array"))?;
    if arr.len() != expected {
        return Err(EngineError::Malformed("Observation.performer count mismatch"));
    }
    let mut saw_p = false;
    let mut saw_o = false;
    for item in arr {
        let idx = resolve_ref(item, ref_map)?;
        if Some(idx) == pract_idx && !saw_p {
            saw_p = true;
        } else if Some(idx) == org_idx && !saw_o {
            saw_o = true;
        } else {
            return Err(EngineError::Malformed(
                "Observation.performer mismatch",
            ));
        }
    }
    if pract_idx.is_some() != saw_p || org_idx.is_some() != saw_o {
        return Err(EngineError::Malformed("Observation.performer mismatch"));
    }
    Ok(())
}

fn parse_optional_note(obs: &JsonValue) -> Result<Option<String>> {
    let Some(n_node) = obs.get("note") else {
        return Ok(None);
    };
    let arr = n_node
        .as_array()
        .ok_or(EngineError::Malformed("Observation.note must be an array"))?;
    if arr.len() != 1 {
        return Err(EngineError::Malformed(
            "Observation.note must have exactly 1 entry",
        ));
    }
    check_allowed_keys(&arr[0], &["text"], "Annotation only allows text")?;
    Ok(Some(String::from(req_str(&arr[0], "text", MAX_NOTE_LEN)?)))
}

fn parse_ucum_qty<'a>(
    obs: &'a JsonValue,
    expected_code: &str,
    expected_unit: &str,
) -> Result<&'a str> {
    let vq = obs
        .get("valueQuantity")
        .ok_or(EngineError::Malformed("Observation.valueQuantity is required"))?;
    check_allowed_keys(
        vq,
        &["value", "unit", "system", "code"],
        "unexpected field in valueQuantity",
    )?;
    if vq.get("system").and_then(|v| v.as_str()) != Some(UCUM) {
        return Err(EngineError::Malformed(
            "valueQuantity.system must be http://unitsofmeasure.org",
        ));
    }
    if vq.get("code").and_then(|v| v.as_str()) != Some(expected_code)
        || vq.get("unit").and_then(|v| v.as_str()) != Some(expected_unit)
    {
        return Err(EngineError::Malformed("unexpected valueQuantity unit/code"));
    }
    vq.get("value")
        .and_then(|v| v.as_number_str())
        .ok_or(EngineError::Malformed("valueQuantity.value must be a number"))
}

fn parse_visit_age(obs: &JsonValue, birth_epoch_days: i64) -> Result<u16> {
    let eff = req_str(obs, "effectiveDateTime", 16)?;
    let epoch = parse_iso_date_epoch_days(eff)?;
    let diff = epoch - birth_epoch_days;
    if diff < 0 || diff > MAX_AGE_DAYS as i64 {
        return Err(EngineError::Malformed(
            "visit date must be 0..=7670 days after Patient.birthDate",
        ));
    }
    Ok(diff as u16)
}

fn check_derived_bmi_meta(obs: &JsonValue) -> Result<()> {
    let meta = obs
        .get("meta")
        .ok_or(EngineError::Malformed(
            "BMI Observation must carry codec-derived meta.tag",
        ))?;
    let tags = meta
        .get("tag")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed(
            "BMI Observation must carry codec-derived meta.tag",
        ))?;
    if tags.len() != 1 {
        return Err(EngineError::Malformed(
            "derived BMI meta.tag must have 1 entry",
        ));
    }
    check_allowed_keys(
        &tags[0],
        &["system", "code", "display"],
        "invalid meta.tag Coding",
    )?;
    if tags[0].get("system").and_then(|v| v.as_str()) != Some(PROVENANCE_CS)
        || tags[0].get("code").and_then(|v| v.as_str()) != Some("codec-derived")
    {
        return Err(EngineError::Malformed(
            "derived BMI meta.tag must be codec-derived",
        ));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Strict Closed-Profile Parsing & Validation
// ---------------------------------------------------------------------------

fn parse_closed_growth_chart(bundle: &JsonValue) -> Result<GrowthChart> {
    check_no_prim_exts(bundle, 0)?;
    check_allowed_keys(
        bundle,
        &["resourceType", "meta", "type", "entry"],
        "unexpected top-level key in closed growth-chart Bundle",
    )?;
    if bundle.get("type").and_then(|v| v.as_str()) != Some("collection") {
        return Err(EngineError::Malformed(
            "closed growth-chart Bundle.type must be \"collection\"",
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
                "Bundle.meta.profile must declare only shc2-growth-chart-bundle",
            ));
        }
    }

    let entries = bundle
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Bundle.entry must be an array"))?;
    if entries.is_empty() {
        return Err(EngineError::Malformed("Bundle.entry cannot be empty"));
    }

    let mut ref_map: BTreeMap<String, usize> = BTreeMap::new();
    let mut full_urls: BTreeSet<String> = BTreeSet::new();
    let mut pat_idx: Option<usize> = None;
    let mut pract_idx: Option<usize> = None;
    let mut org_idx: Option<usize> = None;
    let mut obs_idxs: Vec<usize> = Vec::new();

    for (ei, entry) in entries.iter().enumerate() {
        check_allowed_keys(
            entry,
            &["fullUrl", "resource"],
            "Bundle.entry only allows fullUrl and resource",
        )?;
        if let Some(fu) = opt_str(entry, "fullUrl", 128)? {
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
                    return Err(EngineError::Malformed(
                        "Bundle must contain at most 1 Patient",
                    ));
                }
                pat_idx = Some(ei);
            }
            "Practitioner" => {
                if pract_idx.is_some() {
                    return Err(EngineError::Malformed(
                        "Bundle must contain at most 1 Practitioner",
                    ));
                }
                pract_idx = Some(ei);
            }
            "Organization" => {
                if org_idx.is_some() {
                    return Err(EngineError::Malformed(
                        "Bundle must contain at most 1 Organization",
                    ));
                }
                org_idx = Some(ei);
            }
            "Observation" => obs_idxs.push(ei),
            _ => {
                return Err(EngineError::Malformed(
                    "unsupported resourceType in growth-chart Bundle",
                ));
            }
        }
    }

    let pat_i = pat_idx.ok_or(EngineError::Malformed("Bundle must contain 1 Patient"))?;
    let pat_res = entries[pat_i].get("resource").unwrap();
    check_closed_resource(pat_res, &["name", "gender", "birthDate"], false)?;

    let mut family: Option<String> = None;
    let mut given: Vec<String> = Vec::new();
    if let Some(name_node) = pat_res.get("name") {
        let arr = name_node
            .as_array()
            .ok_or(EngineError::Malformed("Patient.name must be an array"))?;
        if arr.len() != 1 {
            return Err(EngineError::Malformed(
                "Patient.name must have exactly 1 entry",
            ));
        }
        check_allowed_keys(&arr[0], &["family", "given"], "invalid Patient.name field")?;
        if let Some(f) = opt_str(&arr[0], "family", MAX_NAME_LEN)? {
            family = Some(String::from(f));
        }
        if let Some(g_node) = arr[0].get("given") {
            let garr = g_node
                .as_array()
                .ok_or(EngineError::Malformed("Patient.name.given must be array"))?;
            if garr.is_empty() {
                return Err(EngineError::Malformed(
                    "Patient.name.given cannot be empty",
                ));
            }
            if garr.len() > MAX_GIVEN_NAMES {
                return Err(EngineError::Limit("Patient.name.given exceeds max 4"));
            }
            for g in garr {
                let gs = g
                    .as_str()
                    .ok_or(EngineError::Malformed("given name must be string"))?;
                validate_text(gs, MAX_NAME_LEN)?;
                given.push(String::from(gs));
            }
        }
        if family.is_none() && given.is_empty() {
            return Err(EngineError::Malformed(
                "Patient.name requires family or given",
            ));
        }
    }

    let gender = req_str(pat_res, "gender", 16)?;
    if !matches!(gender, "male" | "female" | "other" | "unknown") {
        return Err(EngineError::Malformed(
            "Patient.gender must be male, female, other, or unknown",
        ));
    }
    let birth_str = req_str(pat_res, "birthDate", 16)?;
    let birth_days = parse_birth_days(birth_str)?;
    let birth_epoch_days = EPOCH_1900_DAYS + birth_days as i64;
    let birth_canon = format_date_from_1900(birth_days);

    let practitioner_name = if let Some(pi) = pract_idx {
        let pres = entries[pi].get("resource").unwrap();
        check_closed_resource(pres, &["name"], false)?;
        let arr = pres
            .get("name")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("Practitioner.name is required"))?;
        if arr.len() != 1 {
            return Err(EngineError::Malformed(
                "Practitioner.name must have 1 entry",
            ));
        }
        check_allowed_keys(&arr[0], &["text"], "Practitioner.name only allows text")?;
        Some(String::from(req_str(&arr[0], "text", MAX_PROVIDER_LEN)?))
    } else {
        None
    };

    let clinic_name = if let Some(oi) = org_idx {
        let ores = entries[oi].get("resource").unwrap();
        check_closed_resource(ores, &["name"], false)?;
        Some(String::from(req_str(ores, "name", MAX_PROVIDER_LEN)?))
    } else {
        None
    };

    // Pass 2: Collect all Observations
    let mut ga: Option<(u8, Option<u8>)> = None;
    let mut mph_mm: Option<u16> = None;
    let mut visits_by_age: BTreeMap<u16, (Visit, Option<usize>, Option<usize>, bool)> =
        BTreeMap::new();
    let mut pending_bmis: Vec<(u16, u64, usize, usize)> = Vec::new();

    for eidx in obs_idxs {
        let obs = entries[eidx].get("resource").unwrap();
        if obs.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("Observation.status must be \"final\""));
        }
        let kind = classify_obs_code(obs)?;
        match kind {
            ObsKind::GestationalAge => {
                if ga.is_some() {
                    return Err(EngineError::Malformed(
                        "duplicate gestational age Observation",
                    ));
                }
                check_closed_resource(
                    obs,
                    &[
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectiveDateTime",
                        "valueQuantity",
                    ],
                    false,
                )?;
                check_single_category(obs, "exam")?;
                check_subject_patient(obs, &ref_map, pat_i)?;
                let eff = req_str(obs, "effectiveDateTime", 16)?;
                if eff != birth_canon {
                    return Err(EngineError::Malformed(
                        "gestational-age effectiveDateTime must equal Patient.birthDate",
                    ));
                }
                let vq = obs
                    .get("valueQuantity")
                    .ok_or(EngineError::Malformed("gestational-age missing valueQuantity"))?;
                check_allowed_keys(
                    vq,
                    &["value", "unit", "system", "code"],
                    "invalid gestational-age valueQuantity",
                )?;
                if vq.get("system").and_then(|v| v.as_str()) != Some(UCUM) {
                    return Err(EngineError::Malformed("gestational-age system must be UCUM"));
                }
                let raw = vq
                    .get("value")
                    .and_then(|v| v.as_number_str())
                    .ok_or(EngineError::Malformed("gestational-age value must be number"))?;
                let code = vq.get("code").and_then(|v| v.as_str());
                let unit = vq.get("unit").and_then(|v| v.as_str());
                if code == Some("wk") && unit == Some("wk") {
                    let wk = parse_exact_scaled(raw, 0)?;
                    if !(MIN_GA_WEEKS as u64..=MAX_GA_WEEKS as u64).contains(&wk) {
                        return Err(EngineError::Malformed(
                            "gestational age weeks must be 22..=44",
                        ));
                    }
                    ga = Some((wk as u8, None));
                } else if code == Some("d") && unit == Some("d") {
                    let total_d = parse_exact_scaled(raw, 0)?;
                    if !(MIN_GA_TOTAL_DAYS as u64..=MAX_GA_TOTAL_DAYS as u64).contains(&total_d) {
                        return Err(EngineError::Malformed(
                            "gestational age days must be 154..=314",
                        ));
                    }
                    ga = Some(((total_d / 7) as u8, Some((total_d % 7) as u8)));
                } else {
                    return Err(EngineError::Malformed(
                        "gestational-age unit/code must be wk or d",
                    ));
                }
            }
            ObsKind::MidParentalHeight => {
                if mph_mm.is_some() {
                    return Err(EngineError::Malformed(
                        "duplicate mid-parental-height Observation",
                    ));
                }
                check_closed_resource(
                    obs,
                    &["status", "category", "code", "subject", "valueQuantity"],
                    false,
                )?;
                check_single_category(obs, "exam")?;
                check_subject_patient(obs, &ref_map, pat_i)?;
                let raw = parse_ucum_qty(obs, "cm", "cm")?;
                let mm = parse_exact_scaled(raw, 1)?;
                if !(MIN_MPH_MM as u64..=MAX_MPH_MM as u64).contains(&mm) {
                    return Err(EngineError::Malformed(
                        "mid-parental height must be 120.0..=210.0 cm",
                    ));
                }
                mph_mm = Some(mm as u16);
            }
            ObsKind::HeightStanding | ObsKind::HeightRecumbent => {
                check_closed_resource(
                    obs,
                    &[
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectiveDateTime",
                        "performer",
                        "valueQuantity",
                        "note",
                    ],
                    false,
                )?;
                check_single_category(obs, "vital-signs")?;
                check_subject_patient(obs, &ref_map, pat_i)?;
                check_performer_exact(obs, &ref_map, pract_idx, org_idx)?;
                let age = parse_visit_age(obs, birth_epoch_days)?;
                let raw = parse_ucum_qty(obs, "cm", "cm")?;
                let mm = parse_exact_scaled(raw, 1)?;
                if !(MIN_HEIGHT_MM as u64..=MAX_HEIGHT_MM as u64).contains(&mm) {
                    return Err(EngineError::Malformed("height must be 20.0..=230.0 cm"));
                }
                let note = parse_optional_note(obs)?;
                if !visits_by_age.contains_key(&age) && visits_by_age.len() >= MAX_VISITS {
                    return Err(EngineError::Limit(
                        "distinct visit dates exceed maximum of 128",
                    ));
                }
                let slot = visits_by_age.entry(age).or_insert_with(|| {
                    (
                        Visit {
                            age_days: age,
                            ..Visit::default()
                        },
                        None,
                        None,
                        false,
                    )
                });
                if slot.0.height_mm.is_some() {
                    return Err(EngineError::Malformed(
                        "duplicate height Observation on same visit date",
                    ));
                }
                slot.0.height_mm = Some(mm as u16);
                slot.0.height_pos = if kind == ObsKind::HeightRecumbent {
                    POS_RECUMBENT
                } else {
                    POS_STANDING
                };
                slot.0.height_note = note;
                slot.1 = Some(eidx);
            }
            ObsKind::Weight => {
                check_closed_resource(
                    obs,
                    &[
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectiveDateTime",
                        "performer",
                        "valueQuantity",
                        "note",
                    ],
                    false,
                )?;
                check_single_category(obs, "vital-signs")?;
                check_subject_patient(obs, &ref_map, pat_i)?;
                check_performer_exact(obs, &ref_map, pract_idx, org_idx)?;
                let age = parse_visit_age(obs, birth_epoch_days)?;
                let raw = parse_ucum_qty(obs, "kg", "kg")?;
                let dag = parse_exact_scaled(raw, 2)?;
                if !(MIN_WEIGHT_DAG as u64..=MAX_WEIGHT_DAG as u64).contains(&dag) {
                    return Err(EngineError::Malformed("weight must be 0.30..=250.00 kg"));
                }
                let note = parse_optional_note(obs)?;
                if !visits_by_age.contains_key(&age) && visits_by_age.len() >= MAX_VISITS {
                    return Err(EngineError::Limit(
                        "distinct visit dates exceed maximum of 128",
                    ));
                }
                let slot = visits_by_age.entry(age).or_insert_with(|| {
                    (
                        Visit {
                            age_days: age,
                            ..Visit::default()
                        },
                        None,
                        None,
                        false,
                    )
                });
                if slot.0.weight_dag.is_some() {
                    return Err(EngineError::Malformed(
                        "duplicate weight Observation on same visit date",
                    ));
                }
                slot.0.weight_dag = Some(dag as u16);
                slot.0.weight_note = note;
                slot.2 = Some(eidx);
            }
            ObsKind::HeadCircumference => {
                check_closed_resource(
                    obs,
                    &[
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectiveDateTime",
                        "performer",
                        "valueQuantity",
                        "note",
                    ],
                    false,
                )?;
                check_single_category(obs, "vital-signs")?;
                check_subject_patient(obs, &ref_map, pat_i)?;
                check_performer_exact(obs, &ref_map, pract_idx, org_idx)?;
                let age = parse_visit_age(obs, birth_epoch_days)?;
                let raw = parse_ucum_qty(obs, "cm", "cm")?;
                let mm = parse_exact_scaled(raw, 1)?;
                if !(MIN_HC_MM as u64..=MAX_HC_MM as u64).contains(&mm) {
                    return Err(EngineError::Malformed(
                        "head circumference must be 20.0..=70.0 cm",
                    ));
                }
                let note = parse_optional_note(obs)?;
                if !visits_by_age.contains_key(&age) && visits_by_age.len() >= MAX_VISITS {
                    return Err(EngineError::Limit(
                        "distinct visit dates exceed maximum of 128",
                    ));
                }
                let slot = visits_by_age.entry(age).or_insert_with(|| {
                    (
                        Visit {
                            age_days: age,
                            ..Visit::default()
                        },
                        None,
                        None,
                        false,
                    )
                });
                if slot.0.hc_mm.is_some() {
                    return Err(EngineError::Malformed(
                        "duplicate head circumference Observation on same visit date",
                    ));
                }
                slot.0.hc_mm = Some(mm as u16);
                slot.0.hc_note = note;
            }
            ObsKind::BoneAge => {
                check_closed_resource(
                    obs,
                    &[
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectiveDateTime",
                        "performer",
                        "valueQuantity",
                        "note",
                    ],
                    false,
                )?;
                check_single_category(obs, "imaging")?;
                check_subject_patient(obs, &ref_map, pat_i)?;
                check_performer_exact(obs, &ref_map, pract_idx, org_idx)?;
                let age = parse_visit_age(obs, birth_epoch_days)?;
                let raw = parse_ucum_qty(obs, "mo", "mo")?;
                let mo = parse_exact_scaled(raw, 0)?;
                if mo > MAX_BONE_AGE_MONTHS as u64 {
                    return Err(EngineError::Malformed("bone age must be 0..=240 mo"));
                }
                let note = parse_optional_note(obs)?;
                if !visits_by_age.contains_key(&age) && visits_by_age.len() >= MAX_VISITS {
                    return Err(EngineError::Limit(
                        "distinct visit dates exceed maximum of 128",
                    ));
                }
                let slot = visits_by_age.entry(age).or_insert_with(|| {
                    (
                        Visit {
                            age_days: age,
                            ..Visit::default()
                        },
                        None,
                        None,
                        false,
                    )
                });
                if slot.0.bone_age_months.is_some() {
                    return Err(EngineError::Malformed(
                        "duplicate bone age Observation on same visit date",
                    ));
                }
                slot.0.bone_age_months = Some(mo as u8);
                slot.0.bone_age_note = note;
            }
            ObsKind::Bmi => {
                check_closed_resource(
                    obs,
                    &[
                        "status",
                        "category",
                        "code",
                        "subject",
                        "effectiveDateTime",
                        "valueQuantity",
                        "derivedFrom",
                    ],
                    true,
                )?;
                check_derived_bmi_meta(obs)?;
                check_single_category(obs, "vital-signs")?;
                check_subject_patient(obs, &ref_map, pat_i)?;
                let age = parse_visit_age(obs, birth_epoch_days)?;
                if age < AGE_24_MONTHS_DAYS {
                    return Err(EngineError::Malformed(
                        "derived BMI requires visit age >= 730 days",
                    ));
                }
                let raw = parse_ucum_qty(obs, "kg/m2", "kg/m2")?;
                let bmi_tenths = parse_exact_scaled(raw, 1)?;
                let df_arr = obs
                    .get("derivedFrom")
                    .and_then(|v| v.as_array())
                    .ok_or(EngineError::Malformed("derived BMI requires derivedFrom"))?;
                if df_arr.len() != 2 {
                    return Err(EngineError::Malformed(
                        "derived BMI derivedFrom must have 2 references",
                    ));
                }
                let ra = resolve_ref(&df_arr[0], &ref_map)?;
                let rb = resolve_ref(&df_arr[1], &ref_map)?;
                if ra == rb {
                    return Err(EngineError::Malformed(
                        "duplicate derivedFrom reference in BMI Observation",
                    ));
                }
                if pending_bmis.len() >= MAX_VISITS {
                    return Err(EngineError::Limit("BMI Observations exceed max visits"));
                }
                pending_bmis.push((age, bmi_tenths, ra, rb));
            }
        }
    }

    if visits_by_age.is_empty() {
        return Err(EngineError::Malformed(
            "Bundle must contain at least one direct anthropometric visit Observation",
        ));
    }

    // Pass 3: Verify every optional codec-derived BMI Observation
    for (age, bmi_tenths, ra, rb) in pending_bmis {
        let Some((v, hidx, widx, has_bmi)) = visits_by_age.get_mut(&age) else {
            return Err(EngineError::Malformed(
                "derived BMI has no matching visit Observations",
            ));
        };
        if !v.derives_bmi() {
            return Err(EngineError::Malformed(
                "derived BMI requires both height and weight at age >= 730 days",
            ));
        }
        if *has_bmi {
            return Err(EngineError::Malformed(
                "duplicate derived BMI Observation on same visit date",
            ));
        }
        let (Some(hi), Some(wi)) = (*hidx, *widx) else {
            return Err(EngineError::Malformed(
                "derived BMI missing height/weight references",
            ));
        };
        if !((ra == hi && rb == wi) || (ra == wi && rb == hi)) {
            return Err(EngineError::Malformed(
                "derived BMI derivedFrom must reference visit's height and weight",
            ));
        }
        let expected = compute_bmi_tenths(v.weight_dag.unwrap(), v.height_mm.unwrap());
        if bmi_tenths != expected {
            return Err(EngineError::Malformed(
                "derived BMI valueQuantity does not match exact pure-integer BMI formula",
            ));
        }
        *has_bmi = true;
    }

    // BTreeMap is already sorted chronologically by age_days!
    let visits: Vec<Visit> = visits_by_age.into_values().map(|(v, _, _, _)| v).collect();

    Ok(GrowthChart {
        family,
        given,
        gender: String::from(gender),
        birth_days,
        ga,
        mph_mm,
        practitioner_name,
        clinic_name,
        visits,
    })
}

// ---------------------------------------------------------------------------
// Lean Flat-Tuple R4 FHIR Projection (Closed-Profile Mode)
// ---------------------------------------------------------------------------

fn join_ints(vals: &[u64]) -> String {
    let mut s = String::with_capacity(vals.len() * 5);
    for (i, &v) in vals.iter().enumerate() {
        if i > 0 {
            s.push(' ');
        }
        s.push_str(&v.to_string());
    }
    s
}

fn parse_space_ints(s: &str) -> Result<Vec<u64>> {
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

fn project_closed_to_lean(gc: &GrowthChart) -> JsonValue {
    let mut entries: Vec<JsonValue> = Vec::with_capacity(4);

    // 0. Lean Patient (no id, no meta)
    let mut pat_fields: Vec<(&str, JsonValue)> = vec![("resourceType", js("Patient"))];
    if gc.family.is_some() || !gc.given.is_empty() {
        let mut nf: Vec<(&str, JsonValue)> = Vec::new();
        if let Some(ref fam) = gc.family {
            nf.push(("family", js(fam)));
        }
        if !gc.given.is_empty() {
            nf.push((
                "given",
                JsonValue::Array(gc.given.iter().map(|g| js(g)).collect()),
            ));
        }
        pat_fields.push(("name", JsonValue::Array(vec![jobj(nf)])));
    }
    pat_fields.push(("gender", js(&gc.gender)));
    pat_fields.push(("birthDate", js(&format_date_from_1900(gc.birth_days))));
    entries.push(jobj(vec![("resource", jobj(pat_fields))]));

    // Optional Practitioner
    if let Some(ref pname) = gc.practitioner_name {
        entries.push(jobj(vec![(
            "resource",
            jobj(vec![
                ("resourceType", js("Practitioner")),
                ("name", JsonValue::Array(vec![jobj(vec![("text", js(pname))])])),
            ]),
        )]));
    }

    // Optional Organization
    if let Some(ref cname) = gc.clinic_name {
        entries.push(jobj(vec![(
            "resource",
            jobj(vec![
                ("resourceType", js("Organization")),
                ("name", js(cname)),
            ]),
        )]));
    }

    // Single lean Observation carrying all longitudinal series via SampledData.data
    let ages: Vec<u64> = gc.visits.iter().map(|v| v.age_days as u64).collect();
    let flags: Vec<u64> = gc.visits.iter().map(|v| v.flags() as u64).collect();
    let heights: Vec<u64> = gc
        .visits
        .iter()
        .filter_map(|v| v.height_mm.map(|x| x as u64))
        .collect();
    let weights: Vec<u64> = gc
        .visits
        .iter()
        .filter_map(|v| v.weight_dag.map(|x| x as u64))
        .collect();
    let hcs: Vec<u64> = gc
        .visits
        .iter()
        .filter_map(|v| v.hc_mm.map(|x| x as u64))
        .collect();
    let bone_ages: Vec<u64> = gc
        .visits
        .iter()
        .filter_map(|v| v.bone_age_months.map(|x| x as u64))
        .collect();

    let mut comps: Vec<JsonValue> = Vec::new();
    let uniform_flag = flags.first().copied().unwrap_or(0);
    if flags.iter().all(|&f| f == uniform_flag) {
        comps.push(jobj(vec![
            ("code", jobj(vec![("text", js("u"))])),
            ("valueInteger", jnum_int(uniform_flag)),
        ]));
    } else {
        comps.push(jobj(vec![
            ("code", jobj(vec![("text", js("f"))])),
            ("valueSampledData", jobj(vec![("data", js(&join_ints(&flags)))])),
        ]));
    }
    if !heights.is_empty() {
        comps.push(jobj(vec![
            ("code", jobj(vec![("text", js("h"))])),
            (
                "valueSampledData",
                jobj(vec![("data", js(&join_ints(&heights)))]),
            ),
        ]));
    }
    if !weights.is_empty() {
        comps.push(jobj(vec![
            ("code", jobj(vec![("text", js("w"))])),
            (
                "valueSampledData",
                jobj(vec![("data", js(&join_ints(&weights)))]),
            ),
        ]));
    }
    if !hcs.is_empty() {
        comps.push(jobj(vec![
            ("code", jobj(vec![("text", js("c"))])),
            ("valueSampledData", jobj(vec![("data", js(&join_ints(&hcs)))])),
        ]));
    }
    if !bone_ages.is_empty() {
        comps.push(jobj(vec![
            ("code", jobj(vec![("text", js("b"))])),
            (
                "valueSampledData",
                jobj(vec![("data", js(&join_ints(&bone_ages)))]),
            ),
        ]));
    }
    if let Some((wk, extra_d)) = gc.ga {
        let encoded = match extra_d {
            Some(d) => 1000u64 + (wk as u64) * 7 + (d as u64),
            None => wk as u64,
        };
        comps.push(jobj(vec![
            ("code", jobj(vec![("text", js("g"))])),
            ("valueInteger", jnum_int(encoded)),
        ]));
    }
    if let Some(mph) = gc.mph_mm {
        comps.push(jobj(vec![
            ("code", jobj(vec![("text", js("m"))])),
            ("valueInteger", jnum_int(mph as u64)),
        ]));
    }

    let mut notes: Vec<JsonValue> = Vec::new();
    for (vi, v) in gc.visits.iter().enumerate() {
        if let Some(ref t) = v.height_note {
            notes.push(jobj(vec![
                ("authorString", js(&format!("{vi}h"))),
                ("text", js(t)),
            ]));
        }
        if let Some(ref t) = v.weight_note {
            notes.push(jobj(vec![
                ("authorString", js(&format!("{vi}w"))),
                ("text", js(t)),
            ]));
        }
        if let Some(ref t) = v.hc_note {
            notes.push(jobj(vec![
                ("authorString", js(&format!("{vi}c"))),
                ("text", js(t)),
            ]));
        }
        if let Some(ref t) = v.bone_age_note {
            notes.push(jobj(vec![
                ("authorString", js(&format!("{vi}b"))),
                ("text", js(t)),
            ]));
        }
    }

    let mut obs_fields: Vec<(&str, JsonValue)> = vec![
        ("resourceType", js("Observation")),
        ("valueSampledData", jobj(vec![("data", js(&join_ints(&ages)))])),
        ("component", JsonValue::Array(comps)),
    ];
    if !notes.is_empty() {
        obs_fields.push(("note", JsonValue::Array(notes)));
    }
    entries.push(jobj(vec![("resource", jobj(obs_fields))]));

    // Omit Bundle.meta and Bundle.type -> unambiguously marks closed-profile lean Bundle!
    jobj(vec![
        ("resourceType", js("Bundle")),
        ("entry", JsonValue::Array(entries)),
    ])
}

// ---------------------------------------------------------------------------
// Deterministic Hydration back to Canonical Shc2GrowthChartBundle
// ---------------------------------------------------------------------------

fn parse_lean_to_closed(lean: &JsonValue) -> Result<GrowthChart> {
    let entries = lean
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("lean growth-chart missing entry"))?;
    if entries.len() < 2 || entries.len() > 4 {
        return Err(EngineError::Malformed("invalid lean growth-chart entry count"));
    }

    // Entry 0: Patient
    let pat = entries[0]
        .get("resource")
        .ok_or(EngineError::Malformed("missing lean Patient"))?;
    if pat.get("resourceType").and_then(|v| v.as_str()) != Some("Patient") {
        return Err(EngineError::Malformed("entry 0 must be Patient"));
    }
    let mut family: Option<String> = None;
    let mut given: Vec<String> = Vec::new();
    if let Some(names) = pat.get("name").and_then(|v| v.as_array()) {
        if names.len() != 1 {
            return Err(EngineError::Malformed("invalid lean Patient.name"));
        }
        if let Some(f) = opt_str(&names[0], "family", MAX_NAME_LEN)? {
            family = Some(String::from(f));
        }
        if let Some(garr) = names[0].get("given").and_then(|v| v.as_array()) {
            if garr.len() > MAX_GIVEN_NAMES {
                return Err(EngineError::Malformed("lean Patient.name.given > 4"));
            }
            for g in garr {
                let gs = g
                    .as_str()
                    .ok_or(EngineError::Malformed("lean given name not string"))?;
                validate_text(gs, MAX_NAME_LEN)?;
                given.push(String::from(gs));
            }
        }
    }
    let gender = req_str(pat, "gender", 16)?;
    if !matches!(gender, "male" | "female" | "other" | "unknown") {
        return Err(EngineError::Malformed("invalid lean Patient.gender"));
    }
    let birth_days = parse_birth_days(req_str(pat, "birthDate", 16)?)?;

    let mut cur = 1usize;
    let mut practitioner_name: Option<String> = None;
    let mut clinic_name: Option<String> = None;

    if cur < entries.len() - 1 {
        let r = entries[cur]
            .get("resource")
            .ok_or(EngineError::Malformed("missing lean resource"))?;
        if r.get("resourceType").and_then(|v| v.as_str()) == Some("Practitioner") {
            let arr = r
                .get("name")
                .and_then(|v| v.as_array())
                .ok_or(EngineError::Malformed("missing lean Practitioner.name"))?;
            if arr.len() != 1 {
                return Err(EngineError::Malformed("invalid lean Practitioner.name"));
            }
            practitioner_name = Some(String::from(req_str(&arr[0], "text", MAX_PROVIDER_LEN)?));
            cur += 1;
        }
    }
    if cur < entries.len() - 1 {
        let r = entries[cur]
            .get("resource")
            .ok_or(EngineError::Malformed("missing lean resource"))?;
        if r.get("resourceType").and_then(|v| v.as_str()) == Some("Organization") {
            clinic_name = Some(String::from(req_str(r, "name", MAX_PROVIDER_LEN)?));
            cur += 1;
        }
    }
    if cur != entries.len() - 1 {
        return Err(EngineError::Malformed("unexpected extra entries in lean growth-chart"));
    }

    let obs = entries[cur]
        .get("resource")
        .ok_or(EngineError::Malformed("missing lean Observation"))?;
    if obs.get("resourceType").and_then(|v| v.as_str()) != Some("Observation") {
        return Err(EngineError::Malformed("final lean entry must be Observation"));
    }
    let ages_str = obs
        .get("valueSampledData")
        .and_then(|sd| sd.get("data"))
        .and_then(|d| d.as_str())
        .ok_or(EngineError::Malformed("missing lean age_days SampledData"))?;
    let ages = parse_space_ints(ages_str)?;
    if ages.is_empty() || ages.len() > MAX_VISITS {
        return Err(EngineError::Malformed("lean visit count out of range"));
    }
    for (i, &a) in ages.iter().enumerate() {
        if a > MAX_AGE_DAYS as u64 {
            return Err(EngineError::Malformed("lean age_days > 7670"));
        }
        if i > 0 && a <= ages[i - 1] {
            return Err(EngineError::Malformed("lean age_days not strictly increasing"));
        }
    }

    let comps = obs
        .get("component")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("missing lean component array"))?;

    let mut uniform_flag: Option<u8> = None;
    let mut flags_vec: Option<Vec<u64>> = None;
    let mut heights: Vec<u64> = Vec::new();
    let mut weights: Vec<u64> = Vec::new();
    let mut hcs: Vec<u64> = Vec::new();
    let mut bone_ages: Vec<u64> = Vec::new();
    let mut ga: Option<(u8, Option<u8>)> = None;
    let mut mph_mm: Option<u16> = None;

    for comp in comps {
        let tag = comp
            .get("code")
            .and_then(|c| c.get("text"))
            .and_then(|t| t.as_str())
            .ok_or(EngineError::Malformed("lean component missing code.text"))?;
        match tag {
            "u" => {
                let v = comp
                    .get("valueInteger")
                    .and_then(|x| x.as_exact_i64())
                    .ok_or(EngineError::Malformed("invalid u valueInteger"))?;
                if !(1..=31).contains(&v) {
                    return Err(EngineError::Malformed("u flag out of range"));
                }
                uniform_flag = Some(v as u8);
            }
            "f" => {
                let ds = comp
                    .get("valueSampledData")
                    .and_then(|sd| sd.get("data"))
                    .and_then(|d| d.as_str())
                    .ok_or(EngineError::Malformed("missing f SampledData"))?;
                flags_vec = Some(parse_space_ints(ds)?);
            }
            "h" => {
                let ds = comp
                    .get("valueSampledData")
                    .and_then(|sd| sd.get("data"))
                    .and_then(|d| d.as_str())
                    .ok_or(EngineError::Malformed("missing h SampledData"))?;
                heights = parse_space_ints(ds)?;
            }
            "w" => {
                let ds = comp
                    .get("valueSampledData")
                    .and_then(|sd| sd.get("data"))
                    .and_then(|d| d.as_str())
                    .ok_or(EngineError::Malformed("missing w SampledData"))?;
                weights = parse_space_ints(ds)?;
            }
            "c" => {
                let ds = comp
                    .get("valueSampledData")
                    .and_then(|sd| sd.get("data"))
                    .and_then(|d| d.as_str())
                    .ok_or(EngineError::Malformed("missing c SampledData"))?;
                hcs = parse_space_ints(ds)?;
            }
            "b" => {
                let ds = comp
                    .get("valueSampledData")
                    .and_then(|sd| sd.get("data"))
                    .and_then(|d| d.as_str())
                    .ok_or(EngineError::Malformed("missing b SampledData"))?;
                bone_ages = parse_space_ints(ds)?;
            }
            "g" => {
                let v = comp
                    .get("valueInteger")
                    .and_then(|x| x.as_exact_i64())
                    .ok_or(EngineError::Malformed("invalid g valueInteger"))?;
                if v >= 1000 {
                    let td = v - 1000;
                    if !(MIN_GA_TOTAL_DAYS as i64..=MAX_GA_TOTAL_DAYS as i64).contains(&td) {
                        return Err(EngineError::Malformed("lean GA days out of range"));
                    }
                    ga = Some(((td / 7) as u8, Some((td % 7) as u8)));
                } else {
                    if !(MIN_GA_WEEKS as i64..=MAX_GA_WEEKS as i64).contains(&v) {
                        return Err(EngineError::Malformed("lean GA weeks out of range"));
                    }
                    ga = Some((v as u8, None));
                }
            }
            "m" => {
                let v = comp
                    .get("valueInteger")
                    .and_then(|x| x.as_exact_i64())
                    .ok_or(EngineError::Malformed("invalid m valueInteger"))?;
                if !(MIN_MPH_MM as i64..=MAX_MPH_MM as i64).contains(&v) {
                    return Err(EngineError::Malformed("lean MPH out of range"));
                }
                mph_mm = Some(v as u16);
            }
            _ => return Err(EngineError::Malformed("unknown lean component tag")),
        }
    }

    let flags: Vec<u8> = match (uniform_flag, flags_vec) {
        (Some(u), None) => vec![u; ages.len()],
        (None, Some(fv)) => {
            if fv.len() != ages.len() {
                return Err(EngineError::Malformed("lean flags length mismatch"));
            }
            let mut out = Vec::with_capacity(fv.len());
            for f in fv {
                if f == 0 || f > 31 {
                    return Err(EngineError::Malformed("lean visit flag out of range"));
                }
                out.push(f as u8);
            }
            out
        }
        _ => return Err(EngineError::Malformed("lean must specify exactly one of u or f")),
    };

    let mut hi = 0usize;
    let mut wi = 0usize;
    let mut ci = 0usize;
    let mut bi = 0usize;
    let mut visits: Vec<Visit> = Vec::with_capacity(ages.len());

    for (&age_u64, &fl) in ages.iter().zip(flags.iter()) {
        let age = age_u64 as u16;
        if (fl & (FLAG_HEIGHT | FLAG_WEIGHT | FLAG_HC | FLAG_BONE_AGE)) == 0 {
            return Err(EngineError::Malformed("lean visit has no measurements"));
        }
        let mut v = Visit {
            age_days: age,
            ..Visit::default()
        };
        if (fl & FLAG_HEIGHT) != 0 {
            let val = *heights
                .get(hi)
                .ok_or(EngineError::Malformed("lean heights underrun"))?;
            hi += 1;
            if !(MIN_HEIGHT_MM as u64..=MAX_HEIGHT_MM as u64).contains(&val) {
                return Err(EngineError::Malformed("lean height out of range"));
            }
            v.height_mm = Some(val as u16);
            let def = default_height_pos(age);
            v.height_pos = if (fl & FLAG_POS_OVERRIDE) != 0 {
                1 - def
            } else {
                def
            };
        } else if (fl & FLAG_POS_OVERRIDE) != 0 {
            return Err(EngineError::Malformed("pos override without height"));
        }
        if (fl & FLAG_WEIGHT) != 0 {
            let val = *weights
                .get(wi)
                .ok_or(EngineError::Malformed("lean weights underrun"))?;
            wi += 1;
            if !(MIN_WEIGHT_DAG as u64..=MAX_WEIGHT_DAG as u64).contains(&val) {
                return Err(EngineError::Malformed("lean weight out of range"));
            }
            v.weight_dag = Some(val as u16);
        }
        if (fl & FLAG_HC) != 0 {
            let val = *hcs
                .get(ci)
                .ok_or(EngineError::Malformed("lean hc underrun"))?;
            ci += 1;
            if !(MIN_HC_MM as u64..=MAX_HC_MM as u64).contains(&val) {
                return Err(EngineError::Malformed("lean hc out of range"));
            }
            v.hc_mm = Some(val as u16);
        }
        if (fl & FLAG_BONE_AGE) != 0 {
            let val = *bone_ages
                .get(bi)
                .ok_or(EngineError::Malformed("lean bone_age underrun"))?;
            bi += 1;
            if val > MAX_BONE_AGE_MONTHS as u64 {
                return Err(EngineError::Malformed("lean bone_age out of range"));
            }
            v.bone_age_months = Some(val as u8);
        }
        visits.push(v);
    }

    if hi != heights.len() || wi != weights.len() || ci != hcs.len() || bi != bone_ages.len() {
        return Err(EngineError::Malformed("lean series length mismatch"));
    }

    if let Some(notes_arr) = obs.get("note").and_then(|v| v.as_array()) {
        for n in notes_arr {
            let auth = req_str(n, "authorString", 16)?;
            let txt = req_str(n, "text", MAX_NOTE_LEN)?;
            if auth.len() < 2 {
                return Err(EngineError::Malformed("invalid lean note authorString"));
            }
            let kind = auth.as_bytes()[auth.len() - 1];
            let vi: usize = auth[..auth.len() - 1]
                .parse()
                .map_err(|_| EngineError::Malformed("invalid lean note visit index"))?;
            let Some(v) = visits.get_mut(vi) else {
                return Err(EngineError::Malformed("lean note visit index out of bounds"));
            };
            match kind {
                b'h' if v.height_mm.is_some() && v.height_note.is_none() => {
                    v.height_note = Some(String::from(txt));
                }
                b'w' if v.weight_dag.is_some() && v.weight_note.is_none() => {
                    v.weight_note = Some(String::from(txt));
                }
                b'c' if v.hc_mm.is_some() && v.hc_note.is_none() => {
                    v.hc_note = Some(String::from(txt));
                }
                b'b' if v.bone_age_months.is_some() && v.bone_age_note.is_none() => {
                    v.bone_age_note = Some(String::from(txt));
                }
                _ => return Err(EngineError::Malformed("invalid lean note target")),
            }
        }
    }

    Ok(GrowthChart {
        family,
        given,
        gender: String::from(gender),
        birth_days,
        ga,
        mph_mm,
        practitioner_name,
        clinic_name,
        visits,
    })
}

fn hydrate_growth_chart(gc: &GrowthChart) -> JsonValue {
    let mut entries: Vec<JsonValue> = Vec::new();
    let birth_str = format_date_from_1900(gc.birth_days);

    let push_entry = |entries: &mut Vec<JsonValue>, res: JsonValue| -> usize {
        let idx = entries.len();
        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{idx}"))),
            ("resource", res),
        ]));
        idx
    };

    // 0. Patient
    let mut pat_fields: Vec<(&str, JsonValue)> = vec![
        ("resourceType", js("Patient")),
        ("id", js("0")),
        ("meta", jmeta(PROF_PATIENT)),
    ];
    if gc.family.is_some() || !gc.given.is_empty() {
        let mut nf: Vec<(&str, JsonValue)> = Vec::new();
        if let Some(ref fam) = gc.family {
            nf.push(("family", js(fam)));
        }
        if !gc.given.is_empty() {
            nf.push((
                "given",
                JsonValue::Array(gc.given.iter().map(|g| js(g)).collect()),
            ));
        }
        pat_fields.push(("name", JsonValue::Array(vec![jobj(nf)])));
    }
    pat_fields.push(("gender", js(&gc.gender)));
    pat_fields.push(("birthDate", js(&birth_str)));
    push_entry(&mut entries, jobj(pat_fields));

    // Optional Practitioner
    let pract_idx = gc.practitioner_name.as_ref().map(|pname| {
        let cur = entries.len();
        push_entry(
            &mut entries,
            jobj(vec![
                ("resourceType", js("Practitioner")),
                ("id", js(&cur.to_string())),
                ("meta", jmeta(PROF_PRACTITIONER)),
                ("name", JsonValue::Array(vec![jobj(vec![("text", js(pname))])])),
            ]),
        )
    });

    // Optional Organization
    let org_idx = gc.clinic_name.as_ref().map(|cname| {
        let cur = entries.len();
        push_entry(
            &mut entries,
            jobj(vec![
                ("resourceType", js("Organization")),
                ("id", js(&cur.to_string())),
                ("meta", jmeta(PROF_ORGANIZATION)),
                ("name", js(cname)),
            ]),
        )
    });

    let make_performer = || -> Option<JsonValue> {
        if pract_idx.is_none() && org_idx.is_none() {
            return None;
        }
        let mut refs = Vec::new();
        if let Some(pi) = pract_idx {
            refs.push(jobj(vec![("reference", js(&format!("resource:{pi}")))]));
        }
        if let Some(oi) = org_idx {
            refs.push(jobj(vec![("reference", js(&format!("resource:{oi}")))]));
        }
        Some(JsonValue::Array(refs))
    };

    // Optional Gestational Age
    if let Some((wk, extra_d)) = gc.ga {
        let vq = match extra_d {
            Some(d) => jobj(vec![
                ("value", jnum_int((wk as u64) * 7 + (d as u64))),
                ("unit", js("d")),
                ("system", js(UCUM)),
                ("code", js("d")),
            ]),
            None => jobj(vec![
                ("value", jnum_int(wk as u64)),
                ("unit", js("wk")),
                ("system", js(UCUM)),
                ("code", js("wk")),
            ]),
        };
        push_entry(
            &mut entries,
            jobj(vec![
                ("resourceType", js("Observation")),
                ("id", js("gestational-age")),
                ("meta", jmeta(PROF_GA)),
                ("status", js("final")),
                ("category", jcat("exam", "Exam")),
                (
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![
                            jobj(vec![
                                ("system", js(LOINC)),
                                ("code", js("76516-4")),
                                ("display", js("Gestational age--at birth")),
                            ]),
                            jobj(vec![
                                ("system", js(LOINC)),
                                ("code", js("18185-9")),
                                ("display", js("Gestational age")),
                            ]),
                        ]),
                    )]),
                ),
                ("subject", jobj(vec![("reference", js("resource:0"))])),
                ("effectiveDateTime", js(&birth_str)),
                ("valueQuantity", vq),
            ]),
        );
    }

    // Optional Mid-Parental Target Height
    if let Some(mph) = gc.mph_mm {
        push_entry(
            &mut entries,
            jobj(vec![
                ("resourceType", js("Observation")),
                ("id", js("mid-parental-height")),
                ("meta", jmeta(PROF_MPH)),
                ("status", js("final")),
                ("category", jcat("exam", "Exam")),
                (
                    "code",
                    jobj(vec![
                        (
                            "coding",
                            JsonValue::Array(vec![jobj(vec![
                                ("system", js(GROWTH_CS)),
                                ("code", js("mid-parental-height")),
                                ("display", js("Mid-parental target height")),
                            ])]),
                        ),
                        ("text", js("Mid-parental target height")),
                    ]),
                ),
                ("subject", jobj(vec![("reference", js("resource:0"))])),
                (
                    "valueQuantity",
                    jobj(vec![
                        ("value", jnum_tenths(mph as u64)),
                        ("unit", js("cm")),
                        ("system", js(UCUM)),
                        ("code", js("cm")),
                    ]),
                ),
            ]),
        );
    }

    // Per-visit Observations in chronological order
    for (vi, v) in gc.visits.iter().enumerate() {
        let date_str = format_date_from_1900(gc.birth_days + v.age_days as u32);
        let mut height_ref: Option<usize> = None;
        let mut weight_ref: Option<usize> = None;

        // 1. Height / Recumbent Length
        if let Some(h_mm) = v.height_mm {
            let codings = if v.height_pos == POS_RECUMBENT {
                vec![
                    jobj(vec![
                        ("system", js(LOINC)),
                        ("code", js("8302-2")),
                        ("display", js("Body height")),
                    ]),
                    jobj(vec![
                        ("system", js(LOINC)),
                        ("code", js("8306-3")),
                        ("display", js("Body height --lying")),
                    ]),
                ]
            } else {
                vec![jobj(vec![
                    ("system", js(LOINC)),
                    ("code", js("8302-2")),
                    ("display", js("Body height")),
                ])]
            };
            let mut f = vec![
                ("resourceType", js("Observation")),
                ("id", js(&format!("v-{vi}-height"))),
                ("meta", jmeta(PROF_HEIGHT)),
                ("status", js("final")),
                ("category", jcat("vital-signs", "Vital Signs")),
                ("code", jobj(vec![("coding", JsonValue::Array(codings))])),
                ("subject", jobj(vec![("reference", js("resource:0"))])),
                ("effectiveDateTime", js(&date_str)),
            ];
            if let Some(p) = make_performer() {
                f.push(("performer", p));
            }
            f.push((
                "valueQuantity",
                jobj(vec![
                    ("value", jnum_tenths(h_mm as u64)),
                    ("unit", js("cm")),
                    ("system", js(UCUM)),
                    ("code", js("cm")),
                ]),
            ));
            if let Some(ref nt) = v.height_note {
                f.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(nt))])])));
            }
            height_ref = Some(push_entry(&mut entries, jobj(f)));
        }

        // 2. Body Weight
        if let Some(w_dag) = v.weight_dag {
            let mut f = vec![
                ("resourceType", js("Observation")),
                ("id", js(&format!("v-{vi}-weight"))),
                ("meta", jmeta(PROF_WEIGHT)),
                ("status", js("final")),
                ("category", jcat("vital-signs", "Vital Signs")),
                (
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jobj(vec![
                            ("system", js(LOINC)),
                            ("code", js("29463-7")),
                            ("display", js("Body weight")),
                        ])]),
                    )]),
                ),
                ("subject", jobj(vec![("reference", js("resource:0"))])),
                ("effectiveDateTime", js(&date_str)),
            ];
            if let Some(p) = make_performer() {
                f.push(("performer", p));
            }
            f.push((
                "valueQuantity",
                jobj(vec![
                    ("value", jnum_hundredths(w_dag as u64)),
                    ("unit", js("kg")),
                    ("system", js(UCUM)),
                    ("code", js("kg")),
                ]),
            ));
            if let Some(ref nt) = v.weight_note {
                f.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(nt))])])));
            }
            weight_ref = Some(push_entry(&mut entries, jobj(f)));
        }

        // 3. Derived BMI (>= 730 days, tagged codec-derived)
        if v.derives_bmi() {
            if let (Some(href), Some(wref)) = (height_ref, weight_ref) {
                let bmi_tenths = compute_bmi_tenths(v.weight_dag.unwrap(), v.height_mm.unwrap());
                push_entry(
                    &mut entries,
                    jobj(vec![
                        ("resourceType", js("Observation")),
                        ("id", js(&format!("v-{vi}-bmi"))),
                        (
                            "meta",
                            jobj(vec![
                                ("profile", JsonValue::Array(vec![js(PROF_BMI)])),
                                (
                                    "tag",
                                    JsonValue::Array(vec![jobj(vec![
                                        ("system", js(PROVENANCE_CS)),
                                        ("code", js("codec-derived")),
                                        (
                                            "display",
                                            js("Computed deterministically by WASM codec from height and weight"),
                                        ),
                                    ])]),
                                ),
                            ]),
                        ),
                        ("status", js("final")),
                        ("category", jcat("vital-signs", "Vital Signs")),
                        (
                            "code",
                            jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jobj(vec![
                                    ("system", js(LOINC)),
                                    ("code", js("39156-5")),
                                    ("display", js("Body mass index (BMI) [Ratio]")),
                                ])]),
                            )]),
                        ),
                        ("subject", jobj(vec![("reference", js("resource:0"))])),
                        ("effectiveDateTime", js(&date_str)),
                        (
                            "valueQuantity",
                            jobj(vec![
                                ("value", jnum_tenths(bmi_tenths)),
                                ("unit", js("kg/m2")),
                                ("system", js(UCUM)),
                                ("code", js("kg/m2")),
                            ]),
                        ),
                        (
                            "derivedFrom",
                            JsonValue::Array(vec![
                                jobj(vec![("reference", js(&format!("resource:{href}")))]),
                                jobj(vec![("reference", js(&format!("resource:{wref}")))]),
                            ]),
                        ),
                    ]),
                );
            }
        }

        // 4. Head Circumference
        if let Some(hc_mm) = v.hc_mm {
            let mut f = vec![
                ("resourceType", js("Observation")),
                ("id", js(&format!("v-{vi}-head-circ"))),
                ("meta", jmeta(PROF_HC)),
                ("status", js("final")),
                ("category", jcat("vital-signs", "Vital Signs")),
                (
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jobj(vec![
                            ("system", js(LOINC)),
                            ("code", js("9843-4")),
                            ("display", js("Head Occipital-frontal circumference")),
                        ])]),
                    )]),
                ),
                ("subject", jobj(vec![("reference", js("resource:0"))])),
                ("effectiveDateTime", js(&date_str)),
            ];
            if let Some(p) = make_performer() {
                f.push(("performer", p));
            }
            f.push((
                "valueQuantity",
                jobj(vec![
                    ("value", jnum_tenths(hc_mm as u64)),
                    ("unit", js("cm")),
                    ("system", js(UCUM)),
                    ("code", js("cm")),
                ]),
            ));
            if let Some(ref nt) = v.hc_note {
                f.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(nt))])])));
            }
            push_entry(&mut entries, jobj(f));
        }

        // 5. Bone Age
        if let Some(ba_mo) = v.bone_age_months {
            let mut f = vec![
                ("resourceType", js("Observation")),
                ("id", js(&format!("v-{vi}-bone-age"))),
                ("meta", jmeta(PROF_BONE_AGE)),
                ("status", js("final")),
                ("category", jcat("imaging", "Imaging")),
                (
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jobj(vec![
                            ("system", js(LOINC)),
                            ("code", js("85151-9")),
                            ("display", js("XR Bone age")),
                        ])]),
                    )]),
                ),
                ("subject", jobj(vec![("reference", js("resource:0"))])),
                ("effectiveDateTime", js(&date_str)),
            ];
            if let Some(p) = make_performer() {
                f.push(("performer", p));
            }
            f.push((
                "valueQuantity",
                jobj(vec![
                    ("value", jnum_int(ba_mo as u64)),
                    ("unit", js("mo")),
                    ("system", js(UCUM)),
                    ("code", js("mo")),
                ]),
            ));
            if let Some(ref nt) = v.bone_age_note {
                f.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(nt))])])));
            }
            push_entry(&mut entries, jobj(f));
        }
    }

    jobj(vec![
        ("resourceType", js("Bundle")),
        ("meta", jmeta(PROF_BUNDLE)),
        ("type", js("collection")),
        ("entry", JsonValue::Array(entries)),
    ])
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

impl InvariantHook for GrowthChartInvariantHook {
    fn id(&self) -> &'static str {
        "growth-chart-v3"
    }

    fn strip(&self, bundle: &JsonValue) -> Result<JsonValue> {
        check_no_dup_keys(bundle, 0)?;
        if is_closed_growth_chart_bundle(bundle) {
            let gc = parse_closed_growth_chart(bundle)?;
            Ok(project_closed_to_lean(&gc))
        } else {
            Ok(strip_open_world(bundle))
        }
    }

    fn hydrate(&self, lean: &JsonValue) -> Result<JsonValue> {
        if lean.get("type").is_none() {
            let gc = parse_lean_to_closed(lean)?;
            Ok(hydrate_growth_chart(&gc))
        } else {
            Ok(hydrate_open_world(lean))
        }
    }
}
