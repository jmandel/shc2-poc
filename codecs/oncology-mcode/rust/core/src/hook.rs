//! Hook 1 (`OncologyInvariantHook`) for `oncology-mcode` v3:
//!
//! - **Dual-Mode Contract:**
//!   1. **Closed-Profile Mode** (`Bundle.meta.profile` declares `shc2-oncology-mcode-bundle`):
//!      - Enforces strict closed-profile validation (all 11 negative profile fixtures + all negative
//!        validation tests: `entered-in-error`, `contained`, primitive extensions `_*`, unauthorized
//!        extensions, `Patient.telecom`, `CancerDiseaseStatus.category`, `TNM.component`, missing RT
//!        `BodyStructure`, `Condition.recorder` pointing to Organization, non-cGy RT dose, tampered
//!        `codec-derived` `Flag`, duplicate keys, dangling references).
//!      - Strips profile-fixed boilerplate, folds `TNM` member Observations into `component[]`, folds
//!        `codec-derived` immunotherapy `Flag`s onto their `MedicationStatement`, folds RT `BodyStructure`
//!        and generated dose notes onto the RT `Procedure`, folds `Condition.stage`, and strips default
//!        displays/systems to 1-byte `TPK2` concepts.
//!      - Deterministically hydrates back to the exact canonical HL7 FHIR R4 `hl7.fhir.us.mcode#4.0.0`
//!        closed Bundle (`resource:0..N-1`, `hasMember[]` TNM, `BodyStructure` RT volumes, irAE `Flag`s).
//!   2. **Open-World Lossless Mode** (`Bundle.meta.profile` does NOT declare `shc2-oncology-mcode-bundle`):
//!      - Zero closed-profile rejections, zero coercion, 100% bit-for-bit lossless round-trip for
//!        arbitrary upstream mCODE STU3/STU4 / US Core / FHIR R4/R5 Bundles!

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use shc2_fhir_engine::{EngineError, InvariantHook, JsonValue, Result};

use crate::tables::*;

pub const P_BUNDLE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle";
const P_PATIENT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-patient";
const P_PRACTITIONER: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-practitioner";
const P_ORGANIZATION: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-organization";
const P_PRIMARY: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-primary-cancer-condition";
const P_SECONDARY: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-secondary-cancer-condition";
const P_TNM_GROUP: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-stage-group";
const P_TNM_T: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-primary-tumor";
const P_TNM_N: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-regional-nodes";
const P_TNM_M: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-distant-metastases";
const P_CANCER_STAGE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-cancer-stage";
const P_DISEASE_STATUS: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-cancer-disease-status";
const P_ECOG: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-ecog-performance-status";
const P_KPS: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-karnofsky-performance-status";
const P_TUMOR_MARKER: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tumor-marker-test";
const P_GENOMIC_VARIANT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-genomic-variant";
const P_MED_STMT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-medication-statement";
const P_FLAG: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-immunotherapy-flag";
const P_RT_VOL: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-radiotherapy-volume";
const P_RT_COURSE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-radiotherapy-course-summary";
const P_SURGERY: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-surgical-procedure";

const SNOMED: &str = "http://snomed.info/sct";
const LOINC: &str = "http://loinc.org";
const ICD10: &str = "http://hl7.org/fhir/sid/icd-10-cm";
const UCUM: &str = "http://unitsofmeasure.org";
const HGNC: &str = "http://www.genenames.org";
const HGNC_ALT: &str = "http://www.genenames.org/geneId";
const COND_CLIN: &str = "http://terminology.hl7.org/CodeSystem/condition-clinical";
const COND_VER: &str = "http://terminology.hl7.org/CodeSystem/condition-ver-status";
const COND_CAT: &str = "http://terminology.hl7.org/CodeSystem/condition-category";
const OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
const FLAG_CAT: &str = "http://terminology.hl7.org/CodeSystem/flag-category";
const CODEC_PROV_SYS: &str = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";

pub const EXT_LATERALITY: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier";
pub const EXT_HISTOLOGY_MORPH: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-histology-morphology-behavior";
pub const EXT_DISEASE_STATUS_EV: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-disease-status-evidence-type";
pub const EXT_COND_RELATED: &str = "http://hl7.org/fhir/StructureDefinition/condition-related";
pub const EXT_PROC_INTENT: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent";
pub const EXT_RT_SESSIONS: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions";
pub const EXT_RT_DOSE: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume";
pub const EXT_RT_MOD_TECH: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique";
pub const EXT_RT_MODALITY: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality";
pub const EXT_RT_TECHNIQUE: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-technique";

const MAX_DOSE_CGY: u32 = 50_000;
const MAX_FRACTIONS: u8 = 100;
const MAX_CYCLES: u8 = 99;

// ---------------------------------------------------------------------------
// JSON & Formatting Helpers
// ---------------------------------------------------------------------------

fn js(s: &str) -> JsonValue {
    JsonValue::String(String::from(s))
}

fn s_utf8(b: &[u8]) -> &str {
    core::str::from_utf8(b).unwrap_or("")
}

fn jobj(pairs: Vec<(&str, JsonValue)>) -> JsonValue {
    JsonValue::Object(
        pairs
            .into_iter()
            .map(|(k, v)| (String::from(k), v))
            .collect(),
    )
}

fn jcoding(system: &str, code: &str, display: Option<&str>) -> JsonValue {
    let mut pairs = vec![("system", js(system)), ("code", js(code))];
    if let Some(d) = display {
        if !d.is_empty() {
            pairs.push(("display", js(d)));
        }
    }
    jobj(pairs)
}

fn jref(idx: usize) -> JsonValue {
    jobj(vec![("reference", js(&format!("resource:{idx}")))])
}

fn jmeta(profile: &str) -> JsonValue {
    jobj(vec![("profile", JsonValue::Array(vec![js(profile)]))])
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

fn fmt_gy_from_cgy(cgy: u32) -> String {
    let whole = cgy / 100;
    let frac = cgy % 100;
    if frac == 0 {
        format!("{whole}")
    } else if frac % 10 == 0 {
        format!("{whole}.{}", frac / 10)
    } else {
        format!("{whole}.{frac:02}")
    }
}

fn cc_label(cc: &JsonValue) -> String {
    if let Some(t) = cc.get("text").and_then(|v| v.as_str()) {
        if !t.is_empty() {
            return String::from(t);
        }
    }
    if let Some(c0) = cc
        .get("coding")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
    {
        if let Some(d) = c0.get("display").and_then(|v| v.as_str()) {
            if !d.is_empty() {
                return String::from(d);
            }
        }
        if let Some(c) = c0.get("code").and_then(|v| v.as_str()) {
            if !c.is_empty() {
                return String::from(c);
            }
        }
    }
    String::new()
}

fn is_closed_oncology_bundle(bundle: &JsonValue) -> bool {
    bundle
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
        .is_some_and(|arr| arr.iter().any(|u| u.as_str() == Some(P_BUNDLE)))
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
                        "primitive extensions (_*) are forbidden in closed oncology-mcode profile",
                    ));
                }
                check_no_prim_exts(val, depth + 1)?;
            }
        }
        _ => {}
    }
    Ok(())
}

fn check_keys(v: &JsonValue, allowed: &[&str]) -> Result<()> {
    let entries = v
        .as_object()
        .ok_or(EngineError::Malformed("expected JSON object"))?;
    for (k, _) in entries {
        if !allowed.iter().any(|a| a == k) {
            return Err(EngineError::Malformed(
                "unexpected field in closed oncology-mcode resource",
            ));
        }
    }
    Ok(())
}

fn check_meta_no_tag(res: &JsonValue) -> Result<()> {
    let Some(meta) = res.get("meta") else {
        return Ok(());
    };
    check_keys(meta, &["profile"])?;
    if let Some(profs) = meta.get("profile") {
        let arr = profs
            .as_array()
            .ok_or(EngineError::Malformed("meta.profile must be an array"))?;
        for p in arr {
            if p.as_str().is_none() {
                return Err(EngineError::Malformed("meta.profile entry must be string"));
            }
        }
    }
    Ok(())
}

fn check_flag_meta(res: &JsonValue) -> Result<()> {
    let Some(meta) = res.get("meta") else {
        return Ok(());
    };
    check_keys(meta, &["profile", "tag"])?;
    if let Some(tags) = meta.get("tag") {
        let arr = tags
            .as_array()
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("Flag meta.tag must have 1 entry"))?;
        let t0 = &arr[0];
        if t0.get("system").and_then(|v| v.as_str()) != Some(CODEC_PROV_SYS)
            || t0.get("code").and_then(|v| v.as_str()) != Some("codec-derived")
        {
            return Err(EngineError::Malformed("Flag meta.tag must be codec-derived"));
        }
    }
    Ok(())
}

fn validate_text(s: &str, max_len: usize) -> Result<()> {
    if s.is_empty() {
        return Err(EngineError::Malformed("empty string not allowed"));
    }
    if s.len() > max_len {
        return Err(EngineError::Limit("string exceeds maximum length"));
    }
    for &b in s.as_bytes() {
        if b < 0x20 || b == 0x7f {
            return Err(EngineError::Malformed("control character not allowed in string"));
        }
    }
    Ok(())
}

fn validate_uri(s: &str, max_len: usize) -> Result<()> {
    validate_text(s, max_len)?;
    if s.as_bytes().contains(&b' ') {
        return Err(EngineError::Malformed("whitespace not allowed in URI"));
    }
    Ok(())
}

fn is_valid_onc_date(s: &str) -> bool {
    let b = s.as_bytes();
    let parse_u = |sl: &[u8]| -> Option<u32> {
        let mut v = 0u32;
        for &c in sl {
            if !c.is_ascii_digit() {
                return None;
            }
            v = v * 10 + (c - b'0') as u32;
        }
        Some(v)
    };
    match b.len() {
        4 => parse_u(b).is_some_and(|y| (1900..=2155).contains(&y)),
        7 if b[4] == b'-' => {
            matches!((parse_u(&b[0..4]), parse_u(&b[5..7])), (Some(y), Some(m)) if (1900..=2155).contains(&y) && (1..=12).contains(&m))
        }
        10 if b[4] == b'-' && b[7] == b'-' => {
            let (Some(y), Some(m), Some(d)) =
                (parse_u(&b[0..4]), parse_u(&b[5..7]), parse_u(&b[8..10]))
            else {
                return false;
            };
            if !(1900..=2155).contains(&y) || !(1..=12).contains(&m) || d == 0 {
                return false;
            }
            let leap = (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
            let max_d = match m {
                1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
                4 | 6 | 9 | 11 => 30,
                2 => if leap { 29 } else { 28 },
                _ => return false,
            };
            d <= max_d
        }
        _ => false,
    }
}

fn parse_ref_str(v: &JsonValue) -> Result<&str> {
    check_keys(v, &["reference"])?;
    v.get("reference")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .ok_or(EngineError::Malformed("Reference.reference is required"))
}

fn resolve_ref_exact(
    ref_map: &BTreeMap<String, usize>,
    ref_val: &JsonValue,
    expected: usize,
    msg: &'static str,
) -> Result<()> {
    let r = parse_ref_str(ref_val)?;
    if ref_map.get(r).copied() == Some(expected) {
        Ok(())
    } else {
        Err(EngineError::Malformed(msg))
    }
}

fn check_cc_strict(v: &JsonValue) -> Result<()> {
    check_keys(v, &["coding", "text"])?;
    let mut has_any = false;
    if let Some(codings) = v.get("coding") {
        let arr = codings
            .as_array()
            .filter(|a| !a.is_empty() && a.len() <= 4)
            .ok_or(EngineError::Malformed("CodeableConcept.coding must have 1..=4 items"))?;
        for c in arr {
            check_keys(c, &["system", "code", "display"])?;
            let sys = c
                .get("system")
                .and_then(|x| x.as_str())
                .ok_or(EngineError::Malformed("Coding.system is required"))?;
            let code = c
                .get("code")
                .and_then(|x| x.as_str())
                .ok_or(EngineError::Malformed("Coding.code is required"))?;
            validate_uri(sys, 128)?;
            validate_text(code, 64)?;
            if let Some(d) = c.get("display") {
                let ds = d
                    .as_str()
                    .ok_or(EngineError::Malformed("Coding.display must be string"))?;
                validate_text(ds, 160)?;
            }
            has_any = true;
        }
    }
    if let Some(t) = v.get("text") {
        let ts = t
            .as_str()
            .ok_or(EngineError::Malformed("CodeableConcept.text must be string"))?;
        validate_text(ts, 256)?;
        has_any = true;
    }
    if !has_any {
        return Err(EngineError::Malformed("empty CodeableConcept not allowed"));
    }
    Ok(())
}

fn cc_has_coding(cc: &JsonValue, sys: &str, code: &str) -> bool {
    cc.get("coding")
        .and_then(|v| v.as_array())
        .is_some_and(|arr| {
            arr.iter().any(|c| {
                c.get("system").and_then(|x| x.as_str()) == Some(sys)
                    && c.get("code").and_then(|x| x.as_str()) == Some(code)
            })
        })
}

fn cc_first_coding(cc: &JsonValue) -> Option<(Option<&str>, Option<&str>, Option<&str>)> {
    let c0 = cc.get("coding")?.as_array()?.first()?;
    Some((
        c0.get("system").and_then(|x| x.as_str()),
        c0.get("code").and_then(|x| x.as_str()),
        c0.get("display").and_then(|x| x.as_str()),
    ))
}

fn cc_coding_len(cc: &JsonValue) -> usize {
    cc.get("coding")
        .and_then(|v| v.as_array())
        .map_or(0, |a| a.len())
}

fn check_single_category(res: &JsonValue, sys: &str, code: &str, msg: &'static str) -> Result<()> {
    let cats = res
        .get("category")
        .and_then(|v| v.as_array())
        .filter(|a| a.len() == 1)
        .ok_or(EngineError::Malformed(msg))?;
    check_cc_strict(&cats[0])?;
    if cc_coding_len(&cats[0]) != 1 || !cc_has_coding(&cats[0], sys, code) {
        return Err(EngineError::Malformed(msg));
    }
    Ok(())
}

fn check_tnm_category(res: &JsonValue) -> Result<()> {
    let cats = res
        .get("category")
        .and_then(|v| v.as_array())
        .filter(|a| a.len() == 1)
        .ok_or(EngineError::Malformed("TNM Observation.category must have 1 entry"))?;
    check_cc_strict(&cats[0])?;
    if cc_coding_len(&cats[0]) != 1 {
        return Err(EngineError::Malformed("TNM Observation.category must have 1 coding"));
    }
    let (sys, code, _) = cc_first_coding(&cats[0]).unwrap();
    if sys != Some(OBS_CAT)
        || !matches!(code, Some("exam" | "imaging" | "laboratory" | "procedure"))
    {
        return Err(EngineError::Malformed("invalid TNM Observation.category"));
    }
    Ok(())
}

fn parse_phone_telecom(res: &JsonValue) -> Result<Option<String>> {
    let Some(t_val) = res.get("telecom") else {
        return Ok(None);
    };
    let arr = t_val
        .as_array()
        .filter(|a| a.len() == 1)
        .ok_or(EngineError::Malformed("telecom must have 1 phone entry"))?;
    let t0 = &arr[0];
    check_keys(t0, &["system", "value"])?;
    if t0.get("system").and_then(|v| v.as_str()) != Some("phone") {
        return Err(EngineError::Malformed("telecom.system must be \"phone\""));
    }
    let val = t0
        .get("value")
        .and_then(|v| v.as_str())
        .ok_or(EngineError::Malformed("telecom.value required"))?;
    validate_text(val, 40)?;
    Ok(Some(String::from(val)))
}

fn parse_period(v: &JsonValue) -> Result<(String, Option<String>)> {
    check_keys(v, &["start", "end"])?;
    let start = v
        .get("start")
        .and_then(|x| x.as_str())
        .filter(|s| is_valid_onc_date(s))
        .ok_or(EngineError::Malformed("Period.start must be a valid date"))?;
    let end = if let Some(ev) = v.get("end") {
        let es = ev
            .as_str()
            .filter(|s| is_valid_onc_date(s))
            .ok_or(EngineError::Malformed("Period.end must be a valid date"))?;
        Some(String::from(es))
    } else {
        None
    };
    Ok((String::from(start), end))
}

fn parse_u8_bounded(s: &str, max_v: u8) -> Option<u8> {
    let b = s.as_bytes();
    if b.is_empty() || (b.len() > 1 && b[0] == b'0') {
        return None;
    }
    let mut v = 0u16;
    for &c in b {
        if !c.is_ascii_digit() {
            return None;
        }
        v = v * 10 + (c - b'0') as u16;
        if v > max_v as u16 {
            return None;
        }
    }
    Some(v as u8)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ObsKind {
    TnmGroup,
    TnmPrimaryTumor,
    TnmRegionalNodes,
    TnmDistantMetastases,
    CancerStage,
    CancerDiseaseStatus,
    Ecog,
    Karnofsky,
    GenomicVariant,
    TumorMarker,
}

fn classify_observation(res: &JsonValue) -> Result<ObsKind> {
    let code = res
        .get("code")
        .ok_or(EngineError::Malformed("Observation.code is required"))?;
    check_cc_strict(code)?;
    if cc_has_coding(code, SNOMED, "399537006")
        || cc_has_coding(code, SNOMED, "399588009")
        || cc_has_coding(code, LOINC, "21908-9")
        || cc_has_coding(code, LOINC, "21902-2")
    {
        return Ok(ObsKind::TnmGroup);
    }
    if cc_has_coding(code, SNOMED, "399504009")
        || cc_has_coding(code, SNOMED, "384625004")
        || cc_has_coding(code, LOINC, "21905-5")
        || cc_has_coding(code, LOINC, "21899-0")
    {
        return Ok(ObsKind::TnmPrimaryTumor);
    }
    if cc_has_coding(code, SNOMED, "399534004")
        || cc_has_coding(code, SNOMED, "371494008")
        || cc_has_coding(code, LOINC, "21906-3")
        || cc_has_coding(code, LOINC, "21900-6")
    {
        return Ok(ObsKind::TnmRegionalNodes);
    }
    if cc_has_coding(code, SNOMED, "399387003")
        || cc_has_coding(code, SNOMED, "371497001")
        || cc_has_coding(code, LOINC, "21907-1")
        || cc_has_coding(code, LOINC, "21901-4")
    {
        return Ok(ObsKind::TnmDistantMetastases);
    }
    if cc_has_coding(code, LOINC, "97509-4") {
        return Ok(ObsKind::CancerDiseaseStatus);
    }
    if cc_has_coding(code, LOINC, "89247-1") {
        return Ok(ObsKind::Ecog);
    }
    if cc_has_coding(code, LOINC, "89243-0") {
        return Ok(ObsKind::Karnofsky);
    }
    if cc_has_coding(code, LOINC, "69548-6") {
        return Ok(ObsKind::GenomicVariant);
    }
    let cats = res
        .get("category")
        .and_then(|v| v.as_array())
        .filter(|a| a.len() == 1)
        .ok_or(EngineError::Malformed("unrecognized Observation"))?;
    check_cc_strict(&cats[0])?;
    if cc_has_coding(&cats[0], OBS_CAT, "laboratory") {
        return Ok(ObsKind::TumorMarker);
    }
    if cc_has_coding(&cats[0], OBS_CAT, "exam") {
        return Ok(ObsKind::CancerStage);
    }
    Err(EngineError::Malformed(
        "unsupported Observation type in oncology-mcode Bundle",
    ))
}

fn is_secondary_condition(res: &JsonValue) -> bool {
    if let Some(exts) = res.get("extension").and_then(|v| v.as_array()) {
        if exts
            .iter()
            .any(|e| e.get("url").and_then(|u| u.as_str()) == Some(EXT_COND_RELATED))
        {
            return true;
        }
    }
    if let Some(profs) = res
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
    {
        if profs.iter().any(|p| p.as_str() == Some(P_SECONDARY)) {
            return true;
        }
    }
    false
}

fn is_radiotherapy_procedure(res: &JsonValue) -> bool {
    if let Some(code) = res.get("code") {
        if cc_has_coding(code, SNOMED, "1217123003") {
            return true;
        }
    }
    if let Some(profs) = res
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
    {
        if profs.iter().any(|p| p.as_str() == Some(P_RT_COURSE)) {
            return true;
        }
    }
    false
}

fn is_default_tnm_method(m: &JsonValue) -> bool {
    if m.get("text").is_some() || cc_coding_len(m) != 1 {
        return false;
    }
    let Some((sys, code, disp)) = cc_first_coding(m) else {
        return false;
    };
    sys == Some(SNOMED)
        && code == Some("897275008")
        && (disp.is_none()
            || disp == Some(s_utf8(DEFAULT_TNM_METHOD_DISPLAY))
            || disp
                == Some(
                    "American Joint Committee on Cancer, Cancer Staging Manual, 8th edition neoplasm staging system (tumor staging)",
                ))
}

// ---------------------------------------------------------------------------
// Strip: Strict Closed-Profile Validation & Lean FHIR Projection
// ---------------------------------------------------------------------------

fn strip_closed_oncology(bundle: &JsonValue) -> Result<JsonValue> {
    check_no_prim_exts(bundle, 0)?;
    check_keys(
        bundle,
        &["resourceType", "meta", "identifier", "timestamp", "type", "entry"],
    )?;
    check_meta_no_tag(bundle)?;

    if bundle.get("type").and_then(|v| v.as_str()) != Some("collection") {
        return Err(EngineError::Malformed(
            "closed oncology-mcode Bundle.type must be \"collection\"",
        ));
    }

    let entries = bundle
        .get("entry")
        .and_then(|v| v.as_array())
        .filter(|a| a.len() >= 2)
        .ok_or(EngineError::Malformed(
            "Bundle.entry must contain at least Patient and PrimaryCancerCondition",
        ))?;

    let mut ref_map: BTreeMap<String, usize> = BTreeMap::new();
    let mut full_urls: BTreeSet<String> = BTreeSet::new();

    let mut pat_idx: Option<usize> = None;
    let mut prac_idx: Option<usize> = None;
    let mut org_idx: Option<usize> = None;
    let mut primary_idx: Option<usize> = None;
    let mut secondary_idxs: Vec<usize> = Vec::new();
    let mut tnm_group_idx: Option<usize> = None;
    let mut tnm_t_idx: Option<usize> = None;
    let mut tnm_n_idx: Option<usize> = None;
    let mut tnm_m_idx: Option<usize> = None;
    let mut cancer_stage_idx: Option<usize> = None;
    let mut disease_status_idx: Option<usize> = None;
    let mut ecog_idx: Option<usize> = None;
    let mut kps_idx: Option<usize> = None;
    let mut bio_idxs: Vec<(usize, bool)> = Vec::new();
    let mut med_idxs: Vec<usize> = Vec::new();
    let mut flag_idxs: Vec<usize> = Vec::new();
    let mut rt_vol_idxs: Vec<usize> = Vec::new();
    let mut rt_course_idxs: Vec<usize> = Vec::new();
    let mut surg_idxs: Vec<usize> = Vec::new();

    for (ei, entry) in entries.iter().enumerate() {
        check_keys(entry, &["fullUrl", "resource"])?;
        let fu = entry
            .get("fullUrl")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .ok_or(EngineError::Malformed("Bundle.entry.fullUrl is required"))?;
        if !full_urls.insert(String::from(fu)) {
            return Err(EngineError::Malformed("duplicate Bundle.entry.fullUrl"));
        }
        ref_map.insert(String::from(fu), ei);

        let res = entry
            .get("resource")
            .ok_or(EngineError::Malformed("Bundle.entry.resource is required"))?;
        let rt = res
            .get("resourceType")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("resource.resourceType is required"))?;
        if let Some(id) = res.get("id").and_then(|v| v.as_str()) {
            if !id.is_empty() {
                ref_map.insert(format!("{rt}/{id}"), ei);
            }
        }
        match rt {
            "Patient" => {
                if pat_idx.is_some() {
                    return Err(EngineError::Malformed("Bundle must contain exactly one Patient"));
                }
                pat_idx = Some(ei);
            }
            "Practitioner" => {
                if prac_idx.is_some() {
                    return Err(EngineError::Malformed("at most one Practitioner allowed"));
                }
                prac_idx = Some(ei);
            }
            "Organization" => {
                if org_idx.is_some() {
                    return Err(EngineError::Malformed("at most one Organization allowed"));
                }
                org_idx = Some(ei);
            }
            "Condition" => {
                if is_secondary_condition(res) {
                    secondary_idxs.push(ei);
                } else {
                    if primary_idx.is_some() {
                        return Err(EngineError::Malformed(
                            "Bundle must contain exactly one primary cancer Condition",
                        ));
                    }
                    primary_idx = Some(ei);
                }
            }
            "Observation" => match classify_observation(res)? {
                ObsKind::TnmGroup => {
                    if tnm_group_idx.is_some() {
                        return Err(EngineError::Malformed("duplicate TNM Stage Group"));
                    }
                    tnm_group_idx = Some(ei);
                }
                ObsKind::TnmPrimaryTumor => {
                    if tnm_t_idx.is_some() {
                        return Err(EngineError::Malformed("duplicate TNM Primary Tumor"));
                    }
                    tnm_t_idx = Some(ei);
                }
                ObsKind::TnmRegionalNodes => {
                    if tnm_n_idx.is_some() {
                        return Err(EngineError::Malformed("duplicate TNM Regional Nodes"));
                    }
                    tnm_n_idx = Some(ei);
                }
                ObsKind::TnmDistantMetastases => {
                    if tnm_m_idx.is_some() {
                        return Err(EngineError::Malformed("duplicate TNM Distant Metastases"));
                    }
                    tnm_m_idx = Some(ei);
                }
                ObsKind::CancerStage => {
                    if cancer_stage_idx.is_some() {
                        return Err(EngineError::Malformed("duplicate non-TNM Cancer Stage"));
                    }
                    cancer_stage_idx = Some(ei);
                }
                ObsKind::CancerDiseaseStatus => {
                    if disease_status_idx.is_some() {
                        return Err(EngineError::Malformed("duplicate Cancer Disease Status"));
                    }
                    disease_status_idx = Some(ei);
                }
                ObsKind::Ecog => {
                    if ecog_idx.is_some() {
                        return Err(EngineError::Malformed("duplicate ECOG Observation"));
                    }
                    ecog_idx = Some(ei);
                }
                ObsKind::Karnofsky => {
                    if kps_idx.is_some() {
                        return Err(EngineError::Malformed("duplicate Karnofsky Observation"));
                    }
                    kps_idx = Some(ei);
                }
                ObsKind::GenomicVariant => bio_idxs.push((ei, true)),
                ObsKind::TumorMarker => bio_idxs.push((ei, false)),
            },
            "MedicationStatement" => med_idxs.push(ei),
            "Flag" => flag_idxs.push(ei),
            "BodyStructure" => rt_vol_idxs.push(ei),
            "Procedure" => {
                if is_radiotherapy_procedure(res) {
                    rt_course_idxs.push(ei);
                } else {
                    surg_idxs.push(ei);
                }
            }
            _ => {
                return Err(EngineError::Malformed(
                    "unsupported resourceType in closed oncology-mcode Bundle",
                ));
            }
        }
    }

    let pat_i = pat_idx.ok_or(EngineError::Malformed("Bundle must contain a Patient"))?;
    let prim_i =
        primary_idx.ok_or(EngineError::Malformed("Bundle must contain a primary Condition"))?;
    if tnm_group_idx.is_some() && cancer_stage_idx.is_some() {
        return Err(EngineError::Malformed(
            "cannot contain both TNM Stage Group and non-TNM Cancer Stage",
        ));
    }
    if (tnm_t_idx.is_some() || tnm_n_idx.is_some() || tnm_m_idx.is_some())
        && tnm_group_idx.is_none()
    {
        return Err(EngineError::Malformed(
            "TNM category Observation requires TNM Stage Group",
        ));
    }

    let mut lean_entries: Vec<JsonValue> = Vec::new();
    let push_lean = |list: &mut Vec<JsonValue>, res: JsonValue| {
        list.push(jobj(vec![("resource", res)]));
    };

    // 1. Patient
    {
        let pat = entries[pat_i].get("resource").unwrap();
        check_keys(
            pat,
            &[
                "resourceType",
                "id",
                "meta",
                "identifier",
                "name",
                "gender",
                "birthDate",
                "managingOrganization",
            ],
        )?;
        check_meta_no_tag(pat)?;
        let ids = pat
            .get("identifier")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("Patient.identifier must have 1 entry"))?;
        check_keys(&ids[0], &["system", "value"])?;
        let id_sys = ids[0]
            .get("system")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("Patient.identifier.system required"))?;
        let id_val = ids[0]
            .get("value")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("Patient.identifier.value required"))?;
        validate_uri(id_sys, 128)?;
        validate_text(id_val, 128)?;

        let names = pat
            .get("name")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("Patient.name must have 1 entry"))?;
        check_keys(&names[0], &["family", "given"])?;
        let fam = names[0]
            .get("family")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("Patient.name.family required"))?;
        validate_text(fam, 128)?;
        let givs = names[0]
            .get("given")
            .and_then(|v| v.as_array())
            .filter(|a| !a.is_empty() && a.len() <= 6)
            .ok_or(EngineError::Malformed("Patient.name.given must have 1..=6 entries"))?;
        for g in givs {
            let gs = g
                .as_str()
                .ok_or(EngineError::Malformed("Patient.name.given must be string"))?;
            validate_text(gs, 64)?;
        }

        let gender = pat
            .get("gender")
            .and_then(|v| v.as_str())
            .filter(|s| lookup_gender(s.as_bytes()).is_some())
            .ok_or(EngineError::Malformed("invalid Patient.gender"))?;
        let dob = pat
            .get("birthDate")
            .and_then(|v| v.as_str())
            .filter(|s| is_valid_onc_date(s))
            .ok_or(EngineError::Malformed("invalid Patient.birthDate"))?;

        if let Some(mo) = pat.get("managingOrganization") {
            let oi = org_idx.ok_or(EngineError::Malformed(
                "Patient.managingOrganization references missing Organization",
            ))?;
            resolve_ref_exact(&ref_map, mo, oi, "managingOrganization ref mismatch")?;
        }

        push_lean(
            &mut lean_entries,
            jobj(vec![
                ("resourceType", js("Patient")),
                (
                    "identifier",
                    JsonValue::Array(vec![jobj(vec![
                        ("system", js(id_sys)),
                        ("value", js(id_val)),
                    ])]),
                ),
                (
                    "name",
                    JsonValue::Array(vec![jobj(vec![
                        ("family", js(fam)),
                        ("given", JsonValue::Array(givs.to_vec())),
                    ])]),
                ),
                ("gender", js(gender)),
                ("birthDate", js(dob)),
            ]),
        );
    }

    // 2. Optional Practitioner
    if let Some(pi) = prac_idx {
        let p = entries[pi].get("resource").unwrap();
        check_keys(p, &["resourceType", "id", "meta", "name", "telecom"])?;
        check_meta_no_tag(p)?;
        let names = p
            .get("name")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("Practitioner.name must have 1 entry"))?;
        check_keys(&names[0], &["text"])?;
        let pname = names[0]
            .get("text")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("Practitioner.name.text required"))?;
        validate_text(pname, 128)?;
        let phone = parse_phone_telecom(p)?;

        let mut fields = vec![
            ("resourceType", js("Practitioner")),
            ("name", JsonValue::Array(vec![jobj(vec![("text", js(pname))])])),
        ];
        if let Some(ph) = phone {
            fields.push((
                "telecom",
                JsonValue::Array(vec![jobj(vec![("value", js(&ph))])]),
            ));
        }
        push_lean(&mut lean_entries, jobj(fields));
    }

    // 3. Optional Organization
    if let Some(oi) = org_idx {
        let o = entries[oi].get("resource").unwrap();
        check_keys(o, &["resourceType", "id", "meta", "name", "telecom"])?;
        check_meta_no_tag(o)?;
        let oname = o
            .get("name")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("Organization.name required"))?;
        validate_text(oname, 160)?;
        let phone = parse_phone_telecom(o)?;

        let mut fields = vec![("resourceType", js("Organization")), ("name", js(oname))];
        if let Some(ph) = phone {
            fields.push((
                "telecom",
                JsonValue::Array(vec![jobj(vec![("value", js(&ph))])]),
            ));
        }
        push_lean(&mut lean_entries, jobj(fields));
    }

    // 4. Primary Cancer Condition
    {
        let c = entries[prim_i].get("resource").unwrap();
        check_keys(
            c,
            &[
                "resourceType",
                "id",
                "meta",
                "extension",
                "clinicalStatus",
                "verificationStatus",
                "category",
                "code",
                "bodySite",
                "subject",
                "onsetDateTime",
                "recorder",
                "stage",
            ],
        )?;
        check_meta_no_tag(c)?;

        let mut hm_ext: Option<JsonValue> = None;
        if let Some(exts) = c.get("extension") {
            let arr = exts
                .as_array()
                .filter(|a| a.len() == 1)
                .ok_or(EngineError::Malformed("Primary.extension must have 1 entry"))?;
            check_keys(&arr[0], &["url", "valueCodeableConcept"])?;
            if arr[0].get("url").and_then(|v| v.as_str()) != Some(EXT_HISTOLOGY_MORPH) {
                return Err(EngineError::Malformed(
                    "unauthorized extension on PrimaryCancerCondition",
                ));
            }
            let vcc = arr[0]
                .get("valueCodeableConcept")
                .ok_or(EngineError::Malformed("histologyMorphologyBehavior value required"))?;
            check_cc_strict(vcc)?;
            hm_ext = Some(arr[0].clone());
        }

        let cs = c
            .get("clinicalStatus")
            .ok_or(EngineError::Malformed("Condition.clinicalStatus required"))?;
        check_cc_strict(cs)?;
        if cc_coding_len(cs) != 1 || cs.get("text").is_some() {
            return Err(EngineError::Malformed("invalid Condition.clinicalStatus"));
        }
        let (cs_sys, cs_code, _) = cc_first_coding(cs).unwrap();
        if cs_sys != Some(COND_CLIN) {
            return Err(EngineError::Malformed("invalid clinicalStatus system"));
        }
        let cs_code_str = cs_code
            .filter(|s| lookup_clinical_status(s.as_bytes()).is_some())
            .ok_or(EngineError::Malformed("invalid clinicalStatus code"))?;

        let vs = c
            .get("verificationStatus")
            .ok_or(EngineError::Malformed("Condition.verificationStatus required"))?;
        check_cc_strict(vs)?;
        if cc_coding_len(vs) != 1 || !cc_has_coding(vs, COND_VER, "confirmed") {
            return Err(EngineError::Malformed("verificationStatus must be confirmed"));
        }

        check_single_category(
            c,
            COND_CAT,
            "problem-list-item",
            "Condition.category must be problem-list-item",
        )?;

        resolve_ref_exact(
            &ref_map,
            c.get("subject")
                .ok_or(EngineError::Malformed("Condition.subject required"))?,
            pat_i,
            "Condition.subject must reference Patient",
        )?;

        let onset = c
            .get("onsetDateTime")
            .and_then(|v| v.as_str())
            .filter(|s| is_valid_onc_date(s))
            .ok_or(EngineError::Malformed("Condition.onsetDateTime invalid"))?;

        if let Some(rec) = c.get("recorder") {
            let pi = prac_idx.ok_or(EngineError::Malformed(
                "Condition.recorder references missing Practitioner",
            ))?;
            resolve_ref_exact(
                &ref_map,
                rec,
                pi,
                "Condition.recorder must reference Practitioner (not Organization)",
            )?;
        }

        // Code matching against built-in CANCER_SITES
        let code_cc = c
            .get("code")
            .ok_or(EngineError::Malformed("Condition.code required"))?;
        check_cc_strict(code_cc)?;
        let mut matched_site: Option<usize> = None;
        let mut custom_icd10: Option<(String, Option<String>)> = None;
        let mut custom_histology: Option<String> = None;
        let n_cod = cc_coding_len(code_cc);
        if (n_cod == 1 || n_cod == 2) && code_cc.get("text").is_some() {
            let codings = code_cc.get("coding").unwrap().as_array().unwrap();
            let (s0, c0, d0) = cc_first_coding(code_cc).unwrap();
            if s0 == Some(SNOMED) {
                if let Some(sc) = c0 {
                    if let Some(sidx) = lookup_cancer_site_by_snomed(sc.as_bytes()) {
                        let spec = &CANCER_SITES[sidx as usize];
                        let disp_ok = d0.is_none() || d0 == Some(s_utf8(spec.display));
                        let second_ok = if n_cod == 1 {
                            spec.icd10.is_empty()
                        } else {
                            let c1 = &codings[1];
                            c1.get("system").and_then(|v| v.as_str()) == Some(ICD10)
                                && c1.get("code").and_then(|v| v.as_str()).is_some()
                        };
                        if disp_ok && second_ok {
                            matched_site = Some(sidx as usize);
                            if n_cod == 2 {
                                let ic = codings[1].get("code").unwrap().as_str().unwrap();
                                let idisp = codings[1].get("display").and_then(|v| v.as_str());
                                let is_default_icd10 = ic.as_bytes() == spec.icd10
                                    && (idisp.is_none()
                                        || idisp == Some(s_utf8(spec.icd10_display)));
                                if !is_default_icd10 {
                                    custom_icd10 = Some((String::from(ic), idisp.map(String::from)));
                                }
                            }
                            let txt = code_cc.get("text").unwrap().as_str().unwrap();
                            if txt.as_bytes() != spec.display {
                                custom_histology = Some(String::from(txt));
                            }
                        }
                    }
                }
            }
        }

        // bodySite + optional laterality extension
        let mut laterality_idx: Option<usize> = None;
        let mut custom_body_site: Option<JsonValue> = None;
        if let Some(bs_val) = c.get("bodySite") {
            let bs_arr = bs_val
                .as_array()
                .filter(|a| a.len() == 1)
                .ok_or(EngineError::Malformed("Condition.bodySite must have 1 entry"))?;
            let bs = &bs_arr[0];
            check_keys(bs, &["extension", "coding", "text"])?;

            if let Some(exts) = bs.get("extension") {
                let earr = exts
                    .as_array()
                    .filter(|a| a.len() == 1)
                    .ok_or(EngineError::Malformed("bodySite.extension must have 1 entry"))?;
                check_keys(&earr[0], &["url", "valueCodeableConcept"])?;
                if earr[0].get("url").and_then(|v| v.as_str()) != Some(EXT_LATERALITY) {
                    return Err(EngineError::Malformed("unauthorized extension on bodySite"));
                }
                let lat_vcc = earr[0]
                    .get("valueCodeableConcept")
                    .ok_or(EngineError::Malformed("laterality value required"))?;
                check_cc_strict(lat_vcc)?;
                if cc_coding_len(lat_vcc) != 1 || lat_vcc.get("text").is_some() {
                    return Err(EngineError::Malformed("laterality must have 1 SNOMED coding"));
                }
                let (lsys, lcode, _) = cc_first_coding(lat_vcc).unwrap();
                if lsys != Some(SNOMED) {
                    return Err(EngineError::Malformed("laterality must use SNOMED"));
                }
                let li = lookup_laterality_by_code(lcode.unwrap().as_bytes())
                    .ok_or(EngineError::Malformed("invalid laterality code"))?;
                laterality_idx = Some((li - 1) as usize);
            }

            let has_bs_cod = bs.get("coding").is_some();
            let bs_txt = bs.get("text").and_then(|v| v.as_str());
            if !has_bs_cod && bs_txt.is_none() {
                return Err(EngineError::Malformed("bodySite requires coding or text"));
            }
            if let Some(t) = bs_txt {
                validate_text(t, 160)?;
            }
            if let Some(cods) = bs.get("coding") {
                let carr = cods
                    .as_array()
                    .filter(|a| !a.is_empty() && a.len() <= 4)
                    .ok_or(EngineError::Malformed("bodySite.coding invalid"))?;
                for cn in carr {
                    check_keys(cn, &["system", "code", "display"])?;
                    validate_uri(
                        cn.get("system")
                            .and_then(|v| v.as_str())
                            .ok_or(EngineError::Malformed("bodySite coding.system required"))?,
                        128,
                    )?;
                    validate_text(
                        cn.get("code")
                            .and_then(|v| v.as_str())
                            .ok_or(EngineError::Malformed("bodySite coding.code required"))?,
                        64,
                    )?;
                }
            }

            let mut is_default_bs = false;
            if let Some(si) = matched_site {
                let spec = &CANCER_SITES[si];
                if !spec.body_snomed.is_empty() {
                    if let Some(carr) = bs.get("coding").and_then(|v| v.as_array()) {
                        if carr.len() == 1 {
                            let c0 = &carr[0];
                            if c0.get("system").and_then(|v| v.as_str()) == Some(SNOMED)
                                && c0.get("code").and_then(|v| v.as_str())
                                    == Some(s_utf8(spec.body_snomed))
                                && (c0.get("display").is_none()
                                    || c0.get("display").and_then(|v| v.as_str())
                                        == Some(s_utf8(spec.body_display)))
                            {
                                let exp_txt = match laterality_idx {
                                    None => String::from(s_utf8(spec.body_display)),
                                    Some(li) => format!(
                                        "{} {}",
                                        s_utf8(LATERALITIES[li].display),
                                        s_utf8(spec.body_display)
                                    ),
                                };
                                if bs_txt.is_none() || bs_txt == Some(exp_txt.as_str()) {
                                    is_default_bs = true;
                                }
                            }
                        }
                    }
                } else if !has_bs_cod {
                    if let Some(li) = laterality_idx {
                        if bs_txt.is_none() || bs_txt == Some(s_utf8(LATERALITIES[li].display)) {
                            is_default_bs = true;
                        }
                    }
                }
            }

            if !is_default_bs {
                let mut bs_clean = Vec::new();
                if let Some(cod) = bs.get("coding") {
                    bs_clean.push(("coding", cod.clone()));
                }
                if let Some(t) = bs_txt {
                    bs_clean.push(("text", js(t)));
                }
                custom_body_site = Some(jobj(bs_clean));
            }
        } else if let Some(si) = matched_site {
            if !CANCER_SITES[si].body_snomed.is_empty() {
                // Explicit omission of bodySite on built-in site -> store code verbatim as custom!
                matched_site = None;
            }
        }

        // Validate stage[0] reference consistency
        let stage_target_idx = tnm_group_idx.or(cancer_stage_idx);
        if let Some(st_val) = c.get("stage") {
            let st_arr = st_val
                .as_array()
                .filter(|a| a.len() == 1)
                .ok_or(EngineError::Malformed("Condition.stage must have 1 entry"))?;
            check_keys(&st_arr[0], &["summary", "assessment"])?;
            check_cc_strict(
                st_arr[0]
                    .get("summary")
                    .ok_or(EngineError::Malformed("Condition.stage.summary required"))?,
            )?;
            let assess = st_arr[0]
                .get("assessment")
                .and_then(|v| v.as_array())
                .filter(|a| a.len() == 1)
                .ok_or(EngineError::Malformed("Condition.stage.assessment must have 1 ref"))?;
            let exp_sg = stage_target_idx
                .ok_or(EngineError::Malformed("stage.assessment references missing Stage"))?;
            resolve_ref_exact(&ref_map, &assess[0], exp_sg, "stage.assessment mismatch")?;
        } else if stage_target_idx.is_some() {
            return Err(EngineError::Malformed(
                "Stage Observation must be referenced by Condition.stage.assessment",
            ));
        }

        // Emit lean Primary Condition
        let mut p_fields = vec![("resourceType", js("Condition"))];
        if let Some(ext) = hm_ext {
            p_fields.push(("extension", JsonValue::Array(vec![ext])));
        }
        if cs_code_str != "active" {
            p_fields.push((
                "clinicalStatus",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(COND_CLIN, cs_code_str, None)]),
                )]),
            ));
        }
        if let Some(si) = matched_site {
            let spec = &CANCER_SITES[si];
            let mut codings = vec![jcoding(SNOMED, s_utf8(spec.snomed), None)];
            if let Some((ic, idisp)) = custom_icd10 {
                codings.push(jcoding(ICD10, &ic, idisp.as_deref()));
            }
            let mut code_fields = vec![("coding", JsonValue::Array(codings))];
            if let Some(hist) = custom_histology {
                code_fields.push(("text", js(&hist)));
            }
            p_fields.push(("code", jobj(code_fields)));
        } else {
            p_fields.push(("verificationStatus", jobj(vec![("text", js("cc"))])));
            p_fields.push(("code", code_cc.clone()));
        }

        if laterality_idx.is_some() || custom_body_site.is_some() {
            let mut bs_fields = Vec::new();
            if let Some(li) = laterality_idx {
                bs_fields.push((
                    "extension",
                    JsonValue::Array(vec![jobj(vec![
                        ("url", js(EXT_LATERALITY)),
                        (
                            "valueCodeableConcept",
                            jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jcoding(
                                    SNOMED,
                                    s_utf8(LATERALITIES[li].code),
                                    None,
                                )]),
                            )]),
                        ),
                    ])]),
                ));
            }
            if let Some(cbs) = custom_body_site {
                if let Some(cod) = cbs.get("coding") {
                    bs_fields.push(("coding", cod.clone()));
                }
                if let Some(t) = cbs.get("text") {
                    bs_fields.push(("text", t.clone()));
                }
            }
            p_fields.push(("bodySite", JsonValue::Array(vec![jobj(bs_fields)])));
        }
        p_fields.push(("onsetDateTime", js(onset)));
        push_lean(&mut lean_entries, jobj(p_fields));
    }

    // 5a. TNM Stage Group + hasMember[] T/N/M (folded into lean Observation.component[])
    if let Some(sg_i) = tnm_group_idx {
        let sg = entries[sg_i].get("resource").unwrap();
        check_keys(
            sg,
            &[
                "resourceType",
                "id",
                "meta",
                "status",
                "category",
                "code",
                "subject",
                "focus",
                "effectiveDateTime",
                "valueCodeableConcept",
                "method",
                "hasMember",
            ],
        )?;
        check_meta_no_tag(sg)?;
        if sg.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("TNM Stage Group status must be final"));
        }
        check_tnm_category(sg)?;
        let code_cc = sg.get("code").unwrap();
        let is_path =
            cc_has_coding(code_cc, SNOMED, "399588009") || cc_has_coding(code_cc, LOINC, "21902-2");

        resolve_ref_exact(
            &ref_map,
            sg.get("subject")
                .ok_or(EngineError::Malformed("TNM subject required"))?,
            pat_i,
            "TNM subject mismatch",
        )?;
        let foc = sg
            .get("focus")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("TNM focus must have 1 ref"))?;
        resolve_ref_exact(&ref_map, &foc[0], prim_i, "TNM focus mismatch")?;

        let st_date = if let Some(ed) = sg.get("effectiveDateTime") {
            let s = ed
                .as_str()
                .filter(|x| is_valid_onc_date(x))
                .ok_or(EngineError::Malformed("invalid TNM effectiveDateTime"))?;
            Some(String::from(s))
        } else {
            None
        };

        let val_cc = sg
            .get("valueCodeableConcept")
            .ok_or(EngineError::Malformed("TNM valueCodeableConcept required"))?;
        check_cc_strict(val_cc)?;
        let mut matched_sg: Option<&CodeSpec> = None;
        if cc_coding_len(val_cc) == 1 {
            if let Some((Some(SNOMED), Some(sc), disp)) = cc_first_coding(val_cc) {
                if let Some(sgi) = lookup_stage_group_by_code(sc.as_bytes()) {
                    let spec = &STAGE_GROUPS[sgi as usize];
                    let vtxt = val_cc.get("text").and_then(|v| v.as_str());
                    if (disp.is_none() || disp == Some(s_utf8(spec.display)))
                        && (vtxt.is_none() || vtxt == Some(s_utf8(spec.slug)))
                    {
                        matched_sg = Some(spec);
                    }
                }
            }
        }

        let method_cc = sg
            .get("method")
            .ok_or(EngineError::Malformed("TNM Observation.method required"))?;
        check_cc_strict(method_cc)?;
        let custom_method = if is_default_tnm_method(method_cc) {
            None
        } else {
            Some(method_cc.clone())
        };

        // Check hasMember[]
        let (mut seen_t, mut seen_n, mut seen_m) = (false, false, false);
        if let Some(hm) = sg.get("hasMember") {
            let arr = hm
                .as_array()
                .filter(|a| a.len() <= 3)
                .ok_or(EngineError::Malformed("TNM hasMember invalid"))?;
            for href in arr {
                let target = ref_map
                    .get(parse_ref_str(href)?)
                    .copied()
                    .ok_or(EngineError::Malformed("dangling TNM hasMember ref"))?;
                if Some(target) == tnm_t_idx && !seen_t {
                    seen_t = true;
                } else if Some(target) == tnm_n_idx && !seen_n {
                    seen_n = true;
                } else if Some(target) == tnm_m_idx && !seen_m {
                    seen_m = true;
                } else {
                    return Err(EngineError::Malformed("invalid/duplicate TNM hasMember"));
                }
            }
        }
        if tnm_t_idx.is_some() != seen_t
            || tnm_n_idx.is_some() != seen_n
            || tnm_m_idx.is_some() != seen_m
        {
            return Err(EngineError::Malformed(
                "all T/N/M Observations must be referenced by hasMember",
            ));
        }

        let validate_member =
            |mi: usize, path_codes: (&str, &str), clin_codes: (&str, &str)| -> Result<JsonValue> {
                let m = entries[mi].get("resource").unwrap();
                check_keys(
                    m,
                    &[
                        "resourceType",
                        "id",
                        "meta",
                        "status",
                        "category",
                        "code",
                        "subject",
                        "focus",
                        "effectiveDateTime",
                        "valueCodeableConcept",
                        "method",
                    ],
                )?;
                check_meta_no_tag(m)?;
                if m.get("status").and_then(|v| v.as_str()) != Some("final") {
                    return Err(EngineError::Malformed("TNM category status must be final"));
                }
                check_tnm_category(m)?;
                let mc = m.get("code").unwrap();
                let ok_code = if is_path {
                    cc_has_coding(mc, SNOMED, path_codes.0)
                        || cc_has_coding(mc, LOINC, path_codes.1)
                } else {
                    cc_has_coding(mc, SNOMED, clin_codes.0)
                        || cc_has_coding(mc, LOINC, clin_codes.1)
                };
                if !ok_code {
                    return Err(EngineError::Malformed("TNM category code mismatch"));
                }
                resolve_ref_exact(
                    &ref_map,
                    m.get("subject")
                        .ok_or(EngineError::Malformed("TNM category subject required"))?,
                    pat_i,
                    "TNM category subject mismatch",
                )?;
                if let Some(mf) = m.get("focus") {
                    let fa = mf
                        .as_array()
                        .filter(|a| a.len() == 1)
                        .ok_or(EngineError::Malformed("TNM category focus must have 1 ref"))?;
                    resolve_ref_exact(&ref_map, &fa[0], prim_i, "TNM category focus mismatch")?;
                }
                if let Some(med) = m.get("effectiveDateTime").and_then(|v| v.as_str()) {
                    if !is_valid_onc_date(med) {
                        return Err(EngineError::Malformed("invalid TNM category date"));
                    }
                    if let Some(ref sd) = st_date {
                        if med != sd {
                            return Err(EngineError::Malformed("TNM category date mismatch"));
                        }
                    }
                }
                let mm = m
                    .get("method")
                    .ok_or(EngineError::Malformed("TNM category method required"))?;
                check_cc_strict(mm)?;
                let m_custom = if is_default_tnm_method(mm) {
                    None
                } else {
                    Some(mm)
                };
                match (&custom_method, m_custom) {
                    (None, None) => {}
                    (Some(a), Some(b)) if json_eq(a, b) => {}
                    _ => return Err(EngineError::Malformed("TNM category method mismatch")),
                }
                let mv = m
                    .get("valueCodeableConcept")
                    .ok_or(EngineError::Malformed("TNM category value required"))?;
                check_cc_strict(mv)?;
                Ok(mv.clone())
            };

        let mut comps: Vec<JsonValue> = Vec::new();
        if let Some(ti) = tnm_t_idx {
            let tv = validate_member(ti, ("384625004", "21899-0"), ("399504009", "21905-5"))?;
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("T"))])),
                ("valueCodeableConcept", tv),
            ]));
        }
        if let Some(ni) = tnm_n_idx {
            let nv = validate_member(ni, ("371494008", "21900-6"), ("399534004", "21906-3"))?;
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("N"))])),
                ("valueCodeableConcept", nv),
            ]));
        }
        if let Some(mi) = tnm_m_idx {
            let mv = validate_member(mi, ("371497001", "21901-4"), ("399387003", "21907-1"))?;
            comps.push(jobj(vec![
                ("code", jobj(vec![("text", js("M"))])),
                ("valueCodeableConcept", mv),
            ]));
        }

        let mut fields = vec![
            ("resourceType", js("Observation")),
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(
                        SNOMED,
                        if is_path { "399588009" } else { "399537006" },
                        None,
                    )]),
                )]),
            ),
        ];
        if let Some(sd) = st_date {
            fields.push(("effectiveDateTime", js(&sd)));
        }
        if let Some(spec) = matched_sg {
            fields.push((
                "valueCodeableConcept",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(SNOMED, s_utf8(spec.code), None)]),
                )]),
            ));
        } else {
            fields.push(("valueCodeableConcept", val_cc.clone()));
            fields.push((
                "interpretation",
                JsonValue::Array(vec![jobj(vec![("text", js("cc"))])]),
            ));
        }
        if let Some(cm) = custom_method {
            fields.push(("method", cm));
        }
        if !comps.is_empty() {
            fields.push(("component", JsonValue::Array(comps)));
        }
        push_lean(&mut lean_entries, jobj(fields));
    }

    // 5b. Non-TNM Cancer Stage Observation
    if let Some(csi) = cancer_stage_idx {
        let cs = entries[csi].get("resource").unwrap();
        check_keys(
            cs,
            &[
                "resourceType",
                "id",
                "meta",
                "status",
                "category",
                "code",
                "subject",
                "focus",
                "effectiveDateTime",
                "valueCodeableConcept",
                "method",
            ],
        )?;
        check_meta_no_tag(cs)?;
        if cs.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("CancerStage status must be final"));
        }
        check_single_category(cs, OBS_CAT, "exam", "CancerStage category must be exam")?;
        let code_cc = cs.get("code").unwrap();
        resolve_ref_exact(
            &ref_map,
            cs.get("subject")
                .ok_or(EngineError::Malformed("CancerStage subject required"))?,
            pat_i,
            "CancerStage subject mismatch",
        )?;
        let foc = cs
            .get("focus")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("CancerStage focus must have 1 ref"))?;
        resolve_ref_exact(&ref_map, &foc[0], prim_i, "CancerStage focus mismatch")?;
        let val_cc = cs
            .get("valueCodeableConcept")
            .ok_or(EngineError::Malformed("CancerStage value required"))?;
        check_cc_strict(val_cc)?;

        let mut fields = vec![
            ("resourceType", js("Observation")),
            ("status", js("registered")),
            ("code", code_cc.clone()),
        ];
        if let Some(ed) = cs.get("effectiveDateTime") {
            let s = ed
                .as_str()
                .filter(|x| is_valid_onc_date(x))
                .ok_or(EngineError::Malformed("invalid CancerStage date"))?;
            fields.push(("effectiveDateTime", js(s)));
        }
        fields.push(("valueCodeableConcept", val_cc.clone()));
        if let Some(m) = cs.get("method") {
            check_cc_strict(m)?;
            fields.push(("method", m.clone()));
        }
        push_lean(&mut lean_entries, jobj(fields));
    }

    // 6a. Secondary / Metastatic Cancer Conditions
    let mut seen_met_sites: BTreeSet<String> = BTreeSet::new();
    for &si in &secondary_idxs {
        let s = entries[si].get("resource").unwrap();
        check_keys(
            s,
            &[
                "resourceType",
                "id",
                "meta",
                "extension",
                "clinicalStatus",
                "verificationStatus",
                "category",
                "code",
                "bodySite",
                "subject",
            ],
        )?;
        check_meta_no_tag(s)?;
        let exts = s
            .get("extension")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("Secondary requires condition-related extension"))?;
        check_keys(&exts[0], &["url", "valueReference"])?;
        if exts[0].get("url").and_then(|v| v.as_str()) != Some(EXT_COND_RELATED) {
            return Err(EngineError::Malformed("unauthorized extension on Secondary"));
        }
        resolve_ref_exact(
            &ref_map,
            exts[0]
                .get("valueReference")
                .ok_or(EngineError::Malformed("condition-related valueReference required"))?,
            prim_i,
            "condition-related must reference Primary",
        )?;

        let cs = s
            .get("clinicalStatus")
            .ok_or(EngineError::Malformed("Secondary clinicalStatus required"))?;
        check_cc_strict(cs)?;
        if cc_coding_len(cs) != 1 || cs.get("text").is_some() {
            return Err(EngineError::Malformed("invalid Secondary clinicalStatus"));
        }
        let (cs_sys, cs_code, _) = cc_first_coding(cs).unwrap();
        if cs_sys != Some(COND_CLIN) {
            return Err(EngineError::Malformed("invalid Secondary clinicalStatus system"));
        }
        let cs_code_str = cs_code
            .filter(|x| lookup_clinical_status(x.as_bytes()).is_some())
            .ok_or(EngineError::Malformed("invalid Secondary clinicalStatus code"))?;

        let vs = s
            .get("verificationStatus")
            .ok_or(EngineError::Malformed("Secondary verificationStatus required"))?;
        check_cc_strict(vs)?;
        if cc_coding_len(vs) != 1 || !cc_has_coding(vs, COND_VER, "confirmed") {
            return Err(EngineError::Malformed("Secondary verificationStatus must be confirmed"));
        }
        check_single_category(
            s,
            COND_CAT,
            "problem-list-item",
            "Secondary category must be problem-list-item",
        )?;
        let code = s
            .get("code")
            .ok_or(EngineError::Malformed("Secondary code required"))?;
        check_cc_strict(code)?;
        if !cc_has_coding(code, SNOMED, "128462008") {
            return Err(EngineError::Malformed("Secondary code must include SNOMED 128462008"));
        }
        resolve_ref_exact(
            &ref_map,
            s.get("subject")
                .ok_or(EngineError::Malformed("Secondary subject required"))?,
            pat_i,
            "Secondary subject mismatch",
        )?;

        let bs = s
            .get("bodySite")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("Secondary bodySite must have 1 entry"))?;
        check_cc_strict(&bs[0])?;
        let site_txt = bs[0]
            .get("text")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("Secondary bodySite.text required"))?;
        validate_text(site_txt, 64)?;
        if !seen_met_sites.insert(String::from(site_txt)) {
            return Err(EngineError::Malformed("duplicate metastatic site"));
        }

        let mut fields = vec![
            ("resourceType", js("Condition")),
            (
                "category",
                JsonValue::Array(vec![jobj(vec![("text", js("s"))])]),
            ),
            (
                "bodySite",
                JsonValue::Array(vec![jobj(vec![("text", js(site_txt))])]),
            ),
        ];
        if cs_code_str != "active" {
            fields.push((
                "clinicalStatus",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(COND_CLIN, cs_code_str, None)]),
                )]),
            ));
        }
        push_lean(&mut lean_entries, jobj(fields));
    }

    // 6b. Cancer Disease Status Observation (NO category allowed!)
    if let Some(dsi) = disease_status_idx {
        let ds = entries[dsi].get("resource").unwrap();
        check_keys(
            ds,
            &[
                "resourceType",
                "id",
                "meta",
                "extension",
                "status",
                "code",
                "subject",
                "focus",
                "effectiveDateTime",
                "valueCodeableConcept",
            ],
        )?;
        check_meta_no_tag(ds)?;
        if ds.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("CancerDiseaseStatus status must be final"));
        }
        resolve_ref_exact(
            &ref_map,
            ds.get("subject")
                .ok_or(EngineError::Malformed("CancerDiseaseStatus subject required"))?,
            pat_i,
            "CancerDiseaseStatus subject mismatch",
        )?;
        if let Some(foc) = ds.get("focus") {
            let fa = foc
                .as_array()
                .filter(|a| a.len() == 1)
                .ok_or(EngineError::Malformed("CancerDiseaseStatus focus must have 1 ref"))?;
            resolve_ref_exact(&ref_map, &fa[0], prim_i, "CancerDiseaseStatus focus mismatch")?;
        }

        let mut fields = vec![
            ("resourceType", js("Observation")),
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(LOINC, "97509-4", None)]),
                )]),
            ),
        ];
        if let Some(exts) = ds.get("extension") {
            let earr = exts
                .as_array()
                .filter(|a| a.len() <= 4)
                .ok_or(EngineError::Malformed("too many evidenceType extensions"))?;
            for ex in earr {
                check_keys(ex, &["url", "valueCodeableConcept"])?;
                if ex.get("url").and_then(|v| v.as_str()) != Some(EXT_DISEASE_STATUS_EV) {
                    return Err(EngineError::Malformed(
                        "unauthorized extension on CancerDiseaseStatus",
                    ));
                }
                check_cc_strict(
                    ex.get("valueCodeableConcept")
                        .ok_or(EngineError::Malformed("evidenceType value required"))?,
                )?;
            }
            fields.push(("extension", exts.clone()));
        }
        if let Some(ed) = ds.get("effectiveDateTime") {
            let s = ed
                .as_str()
                .filter(|x| is_valid_onc_date(x))
                .ok_or(EngineError::Malformed("invalid CancerDiseaseStatus date"))?;
            fields.push(("effectiveDateTime", js(s)));
        }
        let val_cc = ds
            .get("valueCodeableConcept")
            .ok_or(EngineError::Malformed("CancerDiseaseStatus value required"))?;
        check_cc_strict(val_cc)?;
        let mut matched_ds: Option<&CodeSpec> = None;
        if cc_coding_len(val_cc) == 1 && val_cc.get("text").is_none() {
            if let Some((Some(SNOMED), Some(vc), disp)) = cc_first_coding(val_cc) {
                if let Some(di) = lookup_disease_status_by_code(vc.as_bytes()) {
                    let spec = &DISEASE_STATUSES[di as usize];
                    if disp.is_none() || disp == Some(s_utf8(spec.display)) {
                        matched_ds = Some(spec);
                    }
                }
            }
        }
        if let Some(spec) = matched_ds {
            fields.push((
                "valueCodeableConcept",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(SNOMED, s_utf8(spec.code), None)]),
                )]),
            ));
        } else {
            fields.push(("valueCodeableConcept", val_cc.clone()));
            fields.push((
                "interpretation",
                JsonValue::Array(vec![jobj(vec![("text", js("cc"))])]),
            ));
        }
        push_lean(&mut lean_entries, jobj(fields));
    }

    // 7. ECOG & Karnofsky
    if let Some(ei) = ecog_idx {
        let e = entries[ei].get("resource").unwrap();
        check_keys(
            e,
            &[
                "resourceType",
                "id",
                "meta",
                "status",
                "category",
                "code",
                "subject",
                "effectiveDateTime",
                "valueInteger",
                "interpretation",
            ],
        )?;
        check_meta_no_tag(e)?;
        if e.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("ECOG status must be final"));
        }
        check_single_category(e, OBS_CAT, "exam", "ECOG category must be exam")?;
        resolve_ref_exact(
            &ref_map,
            e.get("subject")
                .ok_or(EngineError::Malformed("ECOG subject required"))?,
            pat_i,
            "ECOG subject mismatch",
        )?;
        let val = e
            .get("valueInteger")
            .and_then(|v| v.as_exact_i64())
            .filter(|&x| (0..=4).contains(&x))
            .ok_or(EngineError::Malformed("ECOG valueInteger must be 0..=4"))?;
        if let Some(interp) = e.get("interpretation") {
            let iarr = interp
                .as_array()
                .filter(|a| a.len() == 1)
                .ok_or(EngineError::Malformed("ECOG interpretation must have 1 entry"))?;
            check_cc_strict(&iarr[0])?;
            let exp_la = s_utf8(ECOG_GRADES[val as usize].loinc_answer);
            if !cc_has_coding(&iarr[0], LOINC, exp_la) {
                return Err(EngineError::Malformed("ECOG interpretation mismatch"));
            }
        }
        let mut fields = vec![
            ("resourceType", js("Observation")),
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(LOINC, "89247-1", None)]),
                )]),
            ),
            ("valueInteger", JsonValue::Number(val.to_string())),
        ];
        if let Some(ed) = e.get("effectiveDateTime") {
            let s = ed
                .as_str()
                .filter(|x| is_valid_onc_date(x))
                .ok_or(EngineError::Malformed("invalid ECOG date"))?;
            fields.push(("effectiveDateTime", js(s)));
        }
        push_lean(&mut lean_entries, jobj(fields));
    }

    if let Some(ki) = kps_idx {
        let k = entries[ki].get("resource").unwrap();
        check_keys(
            k,
            &[
                "resourceType",
                "id",
                "meta",
                "status",
                "category",
                "code",
                "subject",
                "effectiveDateTime",
                "valueInteger",
            ],
        )?;
        check_meta_no_tag(k)?;
        if k.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("Karnofsky status must be final"));
        }
        check_single_category(k, OBS_CAT, "exam", "Karnofsky category must be exam")?;
        resolve_ref_exact(
            &ref_map,
            k.get("subject")
                .ok_or(EngineError::Malformed("Karnofsky subject required"))?,
            pat_i,
            "Karnofsky subject mismatch",
        )?;
        let val = k
            .get("valueInteger")
            .and_then(|v| v.as_exact_i64())
            .filter(|&x| (10..=100).contains(&x) && x % 10 == 0)
            .ok_or(EngineError::Malformed("Karnofsky valueInteger must be 10..=100 step 10"))?;
        let mut fields = vec![
            ("resourceType", js("Observation")),
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(LOINC, "89243-0", None)]),
                )]),
            ),
            ("valueInteger", JsonValue::Number(val.to_string())),
        ];
        if let Some(kd) = k.get("effectiveDateTime") {
            let s = kd
                .as_str()
                .filter(|x| is_valid_onc_date(x))
                .ok_or(EngineError::Malformed("invalid Karnofsky date"))?;
            fields.push(("effectiveDateTime", js(s)));
        }
        push_lean(&mut lean_entries, jobj(fields));
    }

    // 8. Biomarkers (GenomicVariant & TumorMarker in exact order)
    for &(bi, is_variant) in &bio_idxs {
        let b = entries[bi].get("resource").unwrap();
        if is_variant {
            check_keys(
                b,
                &[
                    "resourceType",
                    "id",
                    "meta",
                    "status",
                    "category",
                    "code",
                    "subject",
                    "focus",
                    "effectiveDateTime",
                    "valueCodeableConcept",
                    "note",
                    "component",
                ],
            )?;
        } else {
            check_keys(
                b,
                &[
                    "resourceType",
                    "id",
                    "meta",
                    "status",
                    "category",
                    "code",
                    "subject",
                    "focus",
                    "effectiveDateTime",
                    "valueCodeableConcept",
                    "valueQuantity",
                    "interpretation",
                    "note",
                ],
            )?;
        }
        check_meta_no_tag(b)?;
        if b.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("biomarker status must be final"));
        }
        check_single_category(b, OBS_CAT, "laboratory", "biomarker category must be laboratory")?;
        resolve_ref_exact(
            &ref_map,
            b.get("subject")
                .ok_or(EngineError::Malformed("biomarker subject required"))?,
            pat_i,
            "biomarker subject mismatch",
        )?;
        if let Some(foc) = b.get("focus") {
            let fa = foc
                .as_array()
                .filter(|a| a.len() == 1)
                .ok_or(EngineError::Malformed("biomarker focus must have 1 ref"))?;
            resolve_ref_exact(&ref_map, &fa[0], prim_i, "biomarker focus mismatch")?;
        }

        let eff = if let Some(ed) = b.get("effectiveDateTime") {
            let s = ed
                .as_str()
                .filter(|x| is_valid_onc_date(x))
                .ok_or(EngineError::Malformed("invalid biomarker date"))?;
            Some(String::from(s))
        } else {
            None
        };
        let note_txt = if let Some(notes) = b.get("note") {
            let narr = notes
                .as_array()
                .filter(|a| a.len() == 1)
                .ok_or(EngineError::Malformed("biomarker note must have 1 entry"))?;
            check_keys(&narr[0], &["text"])?;
            let t = narr[0]
                .get("text")
                .and_then(|v| v.as_str())
                .ok_or(EngineError::Malformed("biomarker note.text required"))?;
            validate_text(t, 256)?;
            Some(String::from(t))
        } else {
            None
        };

        let mut fields = vec![
            ("resourceType", js("Observation")),
            ("status", js(if is_variant { "preliminary" } else { "final" })),
        ];

        if is_variant {
            let val_cc = b
                .get("valueCodeableConcept")
                .ok_or(EngineError::Malformed("GenomicVariant valueCodeableConcept required"))?;
            check_cc_strict(val_cc)?;
            if cc_coding_len(val_cc) != 1 {
                return Err(EngineError::Malformed("GenomicVariant value must have 1 coding"));
            }
            let (vs, vc, _) = cc_first_coding(val_cc).unwrap();
            if vs != Some(LOINC) {
                return Err(EngineError::Malformed("GenomicVariant value must use LOINC"));
            }
            let vcode = vc
                .filter(|x| lookup_variant_status_by_code(x.as_bytes()).is_some())
                .ok_or(EngineError::Malformed("invalid LL1971-2 variant status"))?;

            let comps = b
                .get("component")
                .and_then(|v| v.as_array())
                .filter(|a| a.len() == 1)
                .ok_or(EngineError::Malformed("GenomicVariant requires 1 gene-studied component"))?;
            check_keys(&comps[0], &["code", "valueCodeableConcept"])?;
            let c_code = comps[0]
                .get("code")
                .ok_or(EngineError::Malformed("component.code required"))?;
            check_cc_strict(c_code)?;
            if !cc_has_coding(c_code, LOINC, "48018-6") {
                return Err(EngineError::Malformed("GenomicVariant component must be LOINC 48018-6"));
            }
            let g_cc = comps[0]
                .get("valueCodeableConcept")
                .ok_or(EngineError::Malformed("gene-studied value required"))?;
            check_cc_strict(g_cc)?;

            let mut matched_gene: Option<usize> = None;
            if cc_coding_len(g_cc) == 1 {
                if let Some((Some(sys), Some(hc), _)) = cc_first_coding(g_cc) {
                    if sys == HGNC || sys == HGNC_ALT {
                        matched_gene = lookup_variant_by_hgnc(
                            hc.as_bytes(),
                            g_cc.get("text").and_then(|v| v.as_str()).map(str::as_bytes),
                        )
                        .map(|x| x as usize);
                    }
                }
            }
            if let Some(gi) = matched_gene {
                fields.push((
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(HGNC, s_utf8(BIOMARKERS[gi].hgnc_id), None)]),
                    )]),
                ));
            } else {
                fields.push(("code", g_cc.clone()));
                fields.push(("method", jobj(vec![("text", js("cc"))])));
            }
            if let Some(ed) = eff {
                fields.push(("effectiveDateTime", js(&ed)));
            }
            let mut v_fields = vec![(
                "coding",
                JsonValue::Array(vec![jcoding(LOINC, vcode, None)]),
            )];
            if let Some(st) = val_cc.get("text").and_then(|v| v.as_str()) {
                v_fields.push(("text", js(st)));
            }
            fields.push(("valueCodeableConcept", jobj(v_fields)));
        } else {
            let code_cc = b.get("code").unwrap();
            let mut matched_tm: Option<usize> = None;
            if cc_coding_len(code_cc) == 1 {
                if let Some((Some(LOINC), Some(lc), _)) = cc_first_coding(code_cc) {
                    matched_tm = lookup_tumor_marker_by_loinc(
                        lc.as_bytes(),
                        code_cc.get("text").and_then(|v| v.as_str()).map(str::as_bytes),
                    )
                    .map(|x| x as usize);
                }
            }
            if let Some(ti) = matched_tm {
                fields.push((
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            LOINC,
                            s_utf8(BIOMARKERS[ti].loinc_code),
                            None,
                        )]),
                    )]),
                ));
            } else {
                fields.push(("code", code_cc.clone()));
                fields.push(("method", jobj(vec![("text", js("cc"))])));
            }
            if let Some(ed) = eff {
                fields.push(("effectiveDateTime", js(&ed)));
            }
            let vcc = b.get("valueCodeableConcept");
            let vqty = b.get("valueQuantity");
            if vcc.is_some() && vqty.is_some() {
                return Err(EngineError::Malformed(
                    "TumorMarkerTest cannot carry both valueCodeableConcept and valueQuantity",
                ));
            }
            if let Some(val_cc) = vcc {
                check_cc_strict(val_cc)?;
                let mut matched_st: Option<usize> = None;
                if cc_coding_len(val_cc) == 1 {
                    if let Some((Some(vs), Some(vc), _)) = cc_first_coding(val_cc) {
                        matched_st = lookup_tumor_marker_status(
                            vs.as_bytes(),
                            vc.as_bytes(),
                            val_cc.get("text").and_then(|v| v.as_str()).map(str::as_bytes),
                        )
                        .map(|x| x as usize);
                    }
                }
                if let Some(si) = matched_st {
                    let st = &TUMOR_MARKER_STATUSES[si];
                    fields.push((
                        "valueCodeableConcept",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(
                                s_utf8(st.system),
                                s_utf8(st.code),
                                None,
                            )]),
                        )]),
                    ));
                } else {
                    fields.push(("valueCodeableConcept", val_cc.clone()));
                    fields.push(("bodySite", jobj(vec![("text", js("cc"))])));
                }
            } else if let Some(qty) = vqty {
                check_keys(qty, &["value", "comparator", "unit", "system", "code"])?;
                if qty.get("value").and_then(|v| v.as_number_str()).is_none() {
                    return Err(EngineError::Malformed("valueQuantity.value must be number"));
                }
                if let Some(comp) = qty.get("comparator") {
                    if !matches!(comp.as_str(), Some("<" | "<=" | ">=" | ">")) {
                        return Err(EngineError::Malformed("invalid valueQuantity.comparator"));
                    }
                }
                if qty.get("code").is_some() && qty.get("system").is_none() {
                    return Err(EngineError::Malformed("valueQuantity.code requires system"));
                }
                fields.push(("valueQuantity", qty.clone()));
            } else {
                return Err(EngineError::Malformed(
                    "TumorMarkerTest requires valueCodeableConcept or valueQuantity",
                ));
            }

            if let Some(interp) = b.get("interpretation") {
                let iarr = interp
                    .as_array()
                    .filter(|a| a.len() == 1)
                    .ok_or(EngineError::Malformed("TumorMarkerTest.interpretation must have 1 entry"))?;
                check_cc_strict(&iarr[0])?;
                fields.push(("interpretation", interp.clone()));
            }
        }

        if let Some(nt) = note_txt {
            fields.push((
                "note",
                JsonValue::Array(vec![jobj(vec![("text", js(&nt))])]),
            ));
        }
        push_lean(&mut lean_entries, jobj(fields));
    }

    // 9. Systemic Therapy Regimens + Emergency Immunotherapy irAE Flags
    struct ParsedMed {
        label: String,
        start: String,
        end: Option<String>,
        irae: bool,
        lean_fields: Vec<(&'static str, JsonValue)>,
    }
    let mut parsed_meds: Vec<ParsedMed> = Vec::with_capacity(med_idxs.len());

    for &mi in &med_idxs {
        let mn = entries[mi].get("resource").unwrap();
        check_keys(
            mn,
            &[
                "resourceType",
                "id",
                "meta",
                "extension",
                "status",
                "statusReason",
                "medicationCodeableConcept",
                "subject",
                "effectivePeriod",
                "reasonReference",
                "note",
            ],
        )?;
        check_meta_no_tag(mn)?;

        // extension: mcode-procedure-intent (1..1)
        let exts = mn
            .get("extension")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("MedicationStatement requires 1 extension"))?;
        check_keys(&exts[0], &["url", "valueCodeableConcept"])?;
        if exts[0].get("url").and_then(|v| v.as_str()) != Some(EXT_PROC_INTENT) {
            return Err(EngineError::Malformed("unauthorized MedicationStatement extension"));
        }
        let int_cc = exts[0]
            .get("valueCodeableConcept")
            .ok_or(EngineError::Malformed("procedure-intent value required"))?;
        check_cc_strict(int_cc)?;
        let lean_intent = if cc_coding_len(int_cc) == 1 {
            if let Some((Some(SNOMED), Some(ic), _)) = cc_first_coding(int_cc) {
                if let Some(ii) = lookup_therapy_intent_by_code(
                    ic.as_bytes(),
                    int_cc.get("text").and_then(|v| v.as_str()).map(str::as_bytes),
                ) {
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            SNOMED,
                            s_utf8(THERAPY_INTENTS[ii as usize].code),
                            None,
                        )]),
                    )])
                } else {
                    int_cc.clone()
                }
            } else {
                int_cc.clone()
            }
        } else {
            int_cc.clone()
        };

        let status = mn
            .get("status")
            .and_then(|v| v.as_str())
            .filter(|s| lookup_therapy_status(s.as_bytes()).is_some())
            .ok_or(EngineError::Malformed("invalid or disallowed MedicationStatement.status"))?;

        let mut lean_sr: Option<JsonValue> = None;
        if let Some(sr_val) = mn.get("statusReason") {
            let sr_arr = sr_val
                .as_array()
                .filter(|a| a.len() == 1)
                .ok_or(EngineError::Malformed("statusReason must have 1 entry"))?;
            check_cc_strict(&sr_arr[0])?;
            let sr_cc = &sr_arr[0];
            let compact_sr = if cc_coding_len(sr_cc) == 1 {
                if let Some((Some(SNOMED), Some(sc), _)) = cc_first_coding(sr_cc) {
                    if let Some(si) = lookup_therapy_stop_reason_by_code(
                        sc.as_bytes(),
                        sr_cc.get("text").and_then(|v| v.as_str()).map(str::as_bytes),
                    ) {
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(
                                SNOMED,
                                s_utf8(THERAPY_STOP_REASONS[si as usize].code),
                                None,
                            )]),
                        )])
                    } else {
                        sr_cc.clone()
                    }
                } else {
                    sr_cc.clone()
                }
            } else {
                sr_cc.clone()
            };
            lean_sr = Some(compact_sr);
        }

        let med_cc = mn
            .get("medicationCodeableConcept")
            .ok_or(EngineError::Malformed("medicationCodeableConcept required"))?;
        check_cc_strict(med_cc)?;
        let label = cc_label(med_cc);

        resolve_ref_exact(
            &ref_map,
            mn.get("subject")
                .ok_or(EngineError::Malformed("MedicationStatement.subject required"))?,
            pat_i,
            "MedicationStatement.subject mismatch",
        )?;
        let rr = mn
            .get("reasonReference")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("MedicationStatement.reasonReference required"))?;
        resolve_ref_exact(&ref_map, &rr[0], prim_i, "reasonReference mismatch")?;

        let (ep_start, ep_end) = parse_period(
            mn.get("effectivePeriod")
                .ok_or(EngineError::Malformed("MedicationStatement.effectivePeriod required"))?,
        )?;

        // Strict note[] validation (Cycles + Cardiotoxic cumulative dose)
        let mut norm_notes: Vec<JsonValue> = Vec::new();
        if let Some(notes) = mn.get("note") {
            let narr = notes
                .as_array()
                .filter(|a| a.len() <= 2)
                .ok_or(EngineError::Malformed("MedicationStatement.note max 2 entries"))?;
            let (mut seen_cyc, mut seen_card) = (false, false);
            for nn in narr {
                check_keys(nn, &["text"])?;
                let nt = nn
                    .get("text")
                    .and_then(|v| v.as_str())
                    .ok_or(EngineError::Malformed("note.text required"))?;
                validate_text(nt, 256)?;
                if let Some(rest) = nt.strip_prefix("Cycles: ") {
                    if seen_cyc {
                        return Err(EngineError::Malformed("duplicate cycle note"));
                    }
                    let (a, b) = rest
                        .split_once('/')
                        .ok_or(EngineError::Malformed("invalid Cycles: X/Y"))?;
                    parse_u8_bounded(a, MAX_CYCLES)
                        .ok_or(EngineError::Malformed("invalid cycles completed"))?;
                    parse_u8_bounded(b, MAX_CYCLES)
                        .ok_or(EngineError::Malformed("invalid cycles planned"))?;
                    seen_cyc = true;
                } else if let Some(rest) = nt.strip_prefix("Cycles completed: ") {
                    if seen_cyc {
                        return Err(EngineError::Malformed("duplicate cycle note"));
                    }
                    parse_u8_bounded(rest, MAX_CYCLES)
                        .ok_or(EngineError::Malformed("invalid cycles completed"))?;
                    seen_cyc = true;
                } else if let Some(rest) = nt.strip_prefix("Cycles planned: ") {
                    if seen_cyc {
                        return Err(EngineError::Malformed("duplicate cycle note"));
                    }
                    parse_u8_bounded(rest, MAX_CYCLES)
                        .ok_or(EngineError::Malformed("invalid cycles planned"))?;
                    seen_cyc = true;
                } else if let Some(rest) = nt.strip_prefix("Cardiotoxic cumulative dose: ") {
                    if seen_card {
                        return Err(EngineError::Malformed("duplicate cardiotoxic note"));
                    }
                    validate_text(rest, 160)?;
                    seen_card = true;
                } else {
                    return Err(EngineError::Malformed(
                        "unexpected MedicationStatement.note text",
                    ));
                }
                norm_notes.push(jobj(vec![("text", js(nt))]));
            }
        }

        let mut ep_fields = vec![("start", js(&ep_start))];
        if let Some(ref e) = ep_end {
            ep_fields.push(("end", js(e)));
        }
        let mut lean_fields = vec![
            ("resourceType", js("MedicationStatement")),
            ("reasonCode", JsonValue::Array(vec![lean_intent])),
            ("status", js(status)),
        ];
        if let Some(sr) = lean_sr {
            lean_fields.push(("statusReason", JsonValue::Array(vec![sr])));
        }
        lean_fields.push(("medicationCodeableConcept", med_cc.clone()));
        lean_fields.push(("effectivePeriod", jobj(ep_fields)));
        if !norm_notes.is_empty() {
            lean_fields.push(("note", JsonValue::Array(norm_notes)));
        }

        parsed_meds.push(ParsedMed {
            label,
            start: ep_start,
            end: ep_end,
            irae: false,
            lean_fields,
        });
    }

    // Verify all immunotherapy Flags against parsed_meds
    let expected_flag_author = prac_idx.or(org_idx);
    for &fi in &flag_idxs {
        let fl = entries[fi].get("resource").unwrap();
        check_keys(
            fl,
            &[
                "resourceType",
                "id",
                "meta",
                "status",
                "category",
                "code",
                "subject",
                "period",
                "author",
            ],
        )?;
        check_flag_meta(fl)?;
        if fl.get("status").and_then(|v| v.as_str()) != Some("active") {
            return Err(EngineError::Malformed("Flag status must be active"));
        }
        check_single_category(fl, FLAG_CAT, "drug", "Flag category must be drug")?;
        resolve_ref_exact(
            &ref_map,
            fl.get("subject")
                .ok_or(EngineError::Malformed("Flag subject required"))?,
            pat_i,
            "Flag subject must reference Patient",
        )?;
        if let Some(auth) = fl.get("author") {
            let ea = expected_flag_author
                .ok_or(EngineError::Malformed("Flag.author missing target"))?;
            resolve_ref_exact(&ref_map, auth, ea, "Flag.author mismatch")?;
        }
        let (f_start, f_end) = parse_period(
            fl.get("period")
                .ok_or(EngineError::Malformed("Flag.period required"))?,
        )?;
        let code_cc = fl
            .get("code")
            .ok_or(EngineError::Malformed("Flag.code required"))?;
        check_cc_strict(code_cc)?;
        if !cc_has_coding(code_cc, SNOMED, "76334006") {
            return Err(EngineError::Malformed("Flag.code must include SNOMED 76334006"));
        }
        let ftext = code_cc
            .get("text")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("Flag.code.text required"))?;
        let after_pfx = ftext
            .strip_prefix("IMMUNOTHERAPY ALERT (irAE risk): ")
            .ok_or(EngineError::Malformed("Flag.code.text invalid prefix"))?;
        let (reg_name, _) = after_pfx
            .split_once(" - ")
            .ok_or(EngineError::Malformed("Flag.code.text missing separator"))?;

        let matched = parsed_meds
            .iter_mut()
            .find(|m| m.label == reg_name && m.start == f_start && m.end == f_end)
            .ok_or(EngineError::Malformed(
                "immunotherapy Flag does not match any MedicationStatement",
            ))?;
        if matched.irae {
            return Err(EngineError::Malformed("duplicate immunotherapy Flag"));
        }
        matched.irae = true;
    }

    for mut pm in parsed_meds {
        if pm.irae {
            pm.lean_fields.push(("category", jobj(vec![("text", js("i"))])));
        }
        push_lean(&mut lean_entries, jobj(pm.lean_fields));
    }

    // 10. Radiotherapy Volumes (BodyStructure) & Course Summaries (folded 1-to-1)
    if rt_vol_idxs.len() != rt_course_idxs.len() {
        return Err(EngineError::Malformed(
            "each radiotherapy course must pair 1-to-1 with a BodyStructure",
        ));
    }
    let mut vol_descs: Vec<String> = Vec::with_capacity(rt_vol_idxs.len());
    let mut vol_used: Vec<bool> = vec![false; rt_vol_idxs.len()];
    for &vi in &rt_vol_idxs {
        let v = entries[vi].get("resource").unwrap();
        check_keys(v, &["resourceType", "id", "meta", "description", "patient"])?;
        check_meta_no_tag(v)?;
        let desc = v
            .get("description")
            .and_then(|x| x.as_str())
            .ok_or(EngineError::Malformed("BodyStructure.description required"))?;
        validate_text(desc, 128)?;
        resolve_ref_exact(
            &ref_map,
            v.get("patient")
                .ok_or(EngineError::Malformed("BodyStructure.patient required"))?,
            pat_i,
            "BodyStructure.patient mismatch",
        )?;
        vol_descs.push(String::from(desc));
    }

    for &ri in &rt_course_idxs {
        let r = entries[ri].get("resource").unwrap();
        check_keys(
            r,
            &[
                "resourceType",
                "id",
                "meta",
                "extension",
                "status",
                "category",
                "code",
                "subject",
                "performedPeriod",
                "reasonReference",
                "bodySite",
                "note",
            ],
        )?;
        check_meta_no_tag(r)?;
        resolve_ref_exact(
            &ref_map,
            r.get("subject")
                .ok_or(EngineError::Malformed("radiotherapy subject required"))?,
            pat_i,
            "radiotherapy subject mismatch",
        )?;
        let rr = r
            .get("reasonReference")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("radiotherapy reasonReference required"))?;
        resolve_ref_exact(&ref_map, &rr[0], prim_i, "radiotherapy reasonReference mismatch")?;

        let rcode = r
            .get("code")
            .ok_or(EngineError::Malformed("radiotherapy code required"))?;
        check_cc_strict(rcode)?;
        if !cc_has_coding(rcode, SNOMED, "1217123003") {
            return Err(EngineError::Malformed("radiotherapy code must include SNOMED 1217123003"));
        }
        if let Some(cat) = r.get("category") {
            check_cc_strict(cat)?;
        }

        let (pp_start, pp_end) = parse_period(
            r.get("performedPeriod")
                .ok_or(EngineError::Malformed("radiotherapy performedPeriod required"))?,
        )?;
        let status = r
            .get("status")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("radiotherapy status required"))?;
        if pp_end.is_some() {
            if status != "completed" {
                return Err(EngineError::Malformed("radiotherapy status must be completed"));
            }
        } else if status != "in-progress" {
            return Err(EngineError::Malformed("radiotherapy status must be in-progress"));
        }

        let exts = r
            .get("extension")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 3)
            .ok_or(EngineError::Malformed("radiotherapy requires 3 mCODE extensions"))?;
        let mut sessions: Option<u8> = None;
        let mut dose_cgy: Option<u32> = None;
        let mut vol_slot: Option<usize> = None;
        let mut frac_deliv: Option<u8> = None;
        let mut mod_builtin: Option<usize> = None;
        let mut mod_custom: Option<(JsonValue, Option<JsonValue>)> = None;

        for ex in exts {
            let url = ex
                .get("url")
                .and_then(|v| v.as_str())
                .ok_or(EngineError::Malformed("extension missing url"))?;
            match url {
                EXT_RT_SESSIONS => {
                    check_keys(ex, &["url", "valueUnsignedInt"])?;
                    let v = ex
                        .get("valueUnsignedInt")
                        .and_then(|x| x.as_exact_i64())
                        .filter(|&n| n >= 1 && n <= MAX_FRACTIONS as i64)
                        .ok_or(EngineError::Malformed("invalid radiotherapy sessions"))?;
                    sessions = Some(v as u8);
                }
                EXT_RT_DOSE => {
                    check_keys(ex, &["url", "extension"])?;
                    let subs = ex
                        .get("extension")
                        .and_then(|v| v.as_array())
                        .ok_or(EngineError::Malformed("doseDeliveredToVolume needs sub-exts"))?;
                    for sub in subs {
                        let surl = sub
                            .get("url")
                            .and_then(|v| v.as_str())
                            .ok_or(EngineError::Malformed("sub-ext missing url"))?;
                        match surl {
                            "volume" => {
                                check_keys(sub, &["url", "valueReference"])?;
                                let target = ref_map
                                    .get(parse_ref_str(
                                        sub.get("valueReference").ok_or(EngineError::Malformed(
                                            "volume.valueReference required",
                                        ))?,
                                    )?)
                                    .copied()
                                    .ok_or(EngineError::Malformed("dangling RT volume ref"))?;
                                let slot = rt_vol_idxs
                                    .iter()
                                    .position(|&x| x == target)
                                    .ok_or(EngineError::Malformed(
                                        "volume must reference BodyStructure",
                                    ))?;
                                if vol_used[slot] {
                                    return Err(EngineError::Malformed("duplicate RT volume use"));
                                }
                                vol_used[slot] = true;
                                vol_slot = Some(slot);
                            }
                            "totalDoseDelivered" => {
                                check_keys(sub, &["url", "valueQuantity"])?;
                                let q = sub
                                    .get("valueQuantity")
                                    .ok_or(EngineError::Malformed("totalDoseDelivered qty required"))?;
                                check_keys(q, &["value", "unit", "system", "code"])?;
                                if q.get("system").and_then(|v| v.as_str()) != Some(UCUM)
                                    || q.get("code").and_then(|v| v.as_str()) != Some("cGy")
                                    || q.get("unit").and_then(|v| v.as_str()) != Some("cGy")
                                {
                                    return Err(EngineError::Malformed(
                                        "totalDoseDelivered must be UCUM cGy",
                                    ));
                                }
                                let v = q
                                    .get("value")
                                    .and_then(|x| x.as_exact_i64())
                                    .filter(|&n| n >= 1 && n <= MAX_DOSE_CGY as i64)
                                    .ok_or(EngineError::Malformed("totalDoseDelivered cGy invalid"))?;
                                dose_cgy = Some(v as u32);
                            }
                            "fractionsDelivered" => {
                                check_keys(sub, &["url", "valueUnsignedInt"])?;
                                let fv = sub
                                    .get("valueUnsignedInt")
                                    .and_then(|x| x.as_exact_i64())
                                    .filter(|&n| n >= 1 && n <= MAX_FRACTIONS as i64)
                                    .ok_or(EngineError::Malformed("fractionsDelivered invalid"))?;
                                frac_deliv = Some(fv as u8);
                            }
                            _ => {
                                return Err(EngineError::Malformed(
                                    "unknown doseDeliveredToVolume sub-extension",
                                ));
                            }
                        }
                    }
                }
                EXT_RT_MOD_TECH => {
                    check_keys(ex, &["url", "extension"])?;
                    let subs = ex
                        .get("extension")
                        .and_then(|v| v.as_array())
                        .ok_or(EngineError::Malformed("modalityAndTechnique needs sub-exts"))?;
                    let mut m_vcc: Option<&JsonValue> = None;
                    let mut t_vcc: Option<&JsonValue> = None;
                    for sub in subs {
                        check_keys(sub, &["url", "valueCodeableConcept"])?;
                        let vcc = sub.get("valueCodeableConcept").unwrap();
                        check_cc_strict(vcc)?;
                        match sub.get("url").and_then(|v| v.as_str()) {
                            Some(EXT_RT_MODALITY) => m_vcc = Some(vcc),
                            Some(EXT_RT_TECHNIQUE) => t_vcc = Some(vcc),
                            _ => return Err(EngineError::Malformed("unknown RT mod/tech sub-ext")),
                        }
                    }
                    let mcc = m_vcc.ok_or(EngineError::Malformed("RT modality required"))?;
                    let mut matched: Option<usize> = None;
                    if cc_coding_len(mcc) == 1 && mcc.get("text").is_none() {
                        if let Some(tcc) = t_vcc {
                            if cc_coding_len(tcc) == 1 {
                                if let (
                                    Some((Some(ms), Some(mc), _)),
                                    Some((Some(ts), Some(tc), _)),
                                ) = (cc_first_coding(mcc), cc_first_coding(tcc))
                                {
                                    matched = lookup_radiation_mod_tech(
                                        ms.as_bytes(),
                                        mc.as_bytes(),
                                        ts.as_bytes(),
                                        tc.as_bytes(),
                                        tcc.get("text").and_then(|v| v.as_str()).map(str::as_bytes),
                                    )
                                    .map(|x| x as usize);
                                }
                            }
                        }
                    }
                    if let Some(mi) = matched {
                        mod_builtin = Some(mi);
                    } else {
                        mod_custom = Some((mcc.clone(), t_vcc.cloned()));
                    }
                }
                _ => return Err(EngineError::Malformed("unauthorized RT extension")),
            }
        }

        let fractions = sessions.ok_or(EngineError::Malformed("missing RT sessions"))?;
        if let Some(fd) = frac_deliv {
            if fd != fractions {
                return Err(EngineError::Malformed("fractionsDelivered != sessions"));
            }
        }
        let total_dose_cgy = dose_cgy.ok_or(EngineError::Malformed("missing RT totalDoseDelivered"))?;
        let slot = vol_slot.ok_or(EngineError::Malformed("missing RT volume"))?;
        let target_site = &vol_descs[slot];

        if let Some(bs) = r.get("bodySite") {
            let barr = bs
                .as_array()
                .filter(|a| a.len() == 1)
                .ok_or(EngineError::Malformed("RT bodySite must have 1 entry"))?;
            check_cc_strict(&barr[0])?;
            if let Some(bt) = barr[0].get("text").and_then(|v| v.as_str()) {
                if bt != target_site {
                    return Err(EngineError::Malformed(
                        "RT bodySite.text must match BodyStructure.description",
                    ));
                }
            }
        }
        if let Some(notes) = r.get("note") {
            let narr = notes
                .as_array()
                .filter(|a| a.len() == 1)
                .ok_or(EngineError::Malformed("RT note must have 1 entry"))?;
            check_keys(&narr[0], &["text"])?;
            let nt = narr[0]
                .get("text")
                .and_then(|v| v.as_str())
                .ok_or(EngineError::Malformed("RT note.text required"))?;
            if !nt.starts_with("Total dose: ") {
                return Err(EngineError::Malformed("RT note must start with 'Total dose: '"));
            }
        }

        let mut pp_fields = vec![("start", js(&pp_start))];
        if let Some(ref e) = pp_end {
            pp_fields.push(("end", js(e)));
        }
        let mut fields = vec![
            ("resourceType", js("Procedure")),
            ("status", js("completed")),
            (
                "extension",
                JsonValue::Array(vec![
                    jobj(vec![
                        ("url", js(EXT_RT_SESSIONS)),
                        ("valueUnsignedInt", JsonValue::Number(fractions.to_string())),
                    ]),
                    jobj(vec![
                        ("url", js(EXT_RT_DOSE)),
                        ("valueUnsignedInt", JsonValue::Number(total_dose_cgy.to_string())),
                    ]),
                ]),
            ),
            ("performedPeriod", jobj(pp_fields)),
            (
                "bodySite",
                JsonValue::Array(vec![jobj(vec![("text", js(target_site))])]),
            ),
        ];
        if let Some(mi) = mod_builtin {
            fields.push((
                "code",
                jobj(vec![("text", js(s_utf8(RADIATION_MODALITIES[mi].slug)))]),
            ));
        } else if let Some((mcc, tcc)) = mod_custom {
            fields.push(("code", mcc));
            fields.push(("outcome", jobj(vec![("text", js("cc"))])));
            if let Some(t) = tcc {
                fields.push(("usedCode", JsonValue::Array(vec![t])));
            }
        } else {
            return Err(EngineError::Malformed("missing RT modalityAndTechnique"));
        }
        push_lean(&mut lean_entries, jobj(fields));
    }

    // 11. Cancer Surgeries (Procedure)
    for &si in &surg_idxs {
        let s = entries[si].get("resource").unwrap();
        check_keys(
            s,
            &[
                "resourceType",
                "id",
                "meta",
                "status",
                "category",
                "code",
                "subject",
                "performedDateTime",
                "reasonReference",
                "outcome",
            ],
        )?;
        check_meta_no_tag(s)?;
        if s.get("status").and_then(|v| v.as_str()) != Some("completed") {
            return Err(EngineError::Malformed("surgical Procedure status must be completed"));
        }
        if let Some(cat) = s.get("category") {
            check_cc_strict(cat)?;
        }
        let code_cc = s
            .get("code")
            .ok_or(EngineError::Malformed("surgical Procedure.code required"))?;
        check_cc_strict(code_cc)?;
        resolve_ref_exact(
            &ref_map,
            s.get("subject")
                .ok_or(EngineError::Malformed("surgical subject required"))?,
            pat_i,
            "surgical subject mismatch",
        )?;
        let pd = s
            .get("performedDateTime")
            .and_then(|v| v.as_str())
            .filter(|x| is_valid_onc_date(x))
            .ok_or(EngineError::Malformed("surgical performedDateTime invalid"))?;
        let rr = s
            .get("reasonReference")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("surgical reasonReference required"))?;
        resolve_ref_exact(&ref_map, &rr[0], prim_i, "surgical reasonReference mismatch")?;

        let mut fields = vec![
            ("resourceType", js("Procedure")),
            ("code", code_cc.clone()),
            ("performedDateTime", js(pd)),
        ];
        if let Some(out) = s.get("outcome") {
            check_cc_strict(out)?;
            let compact_out = if cc_coding_len(out) == 1 {
                if let Some((Some(SNOMED), Some(oc), _)) = cc_first_coding(out) {
                    if let Some(mi) = lookup_surgery_margins_by_code(
                        oc.as_bytes(),
                        out.get("text").and_then(|v| v.as_str()).map(str::as_bytes),
                    ) {
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(
                                SNOMED,
                                s_utf8(SURGERY_MARGINS[(mi - 1) as usize].code),
                                None,
                            )]),
                        )])
                    } else {
                        out.clone()
                    }
                } else {
                    out.clone()
                }
            } else {
                out.clone()
            };
            fields.push(("outcome", compact_out));
        }
        push_lean(&mut lean_entries, jobj(fields));
    }

    Ok(jobj(vec![
        ("resourceType", js("Bundle")),
        ("meta", jmeta(P_BUNDLE)),
        ("type", js("collection")),
        ("entry", JsonValue::Array(lean_entries)),
    ]))
}

// ---------------------------------------------------------------------------
// Hydrate: Deterministically Expand Lean FHIR Bundle -> mCODE 4.0.0 Bundle
// ---------------------------------------------------------------------------

fn tnm_method_json(custom: Option<&JsonValue>) -> JsonValue {
    if let Some(cm) = custom {
        cm.clone()
    } else {
        jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(
                SNOMED,
                s_utf8(DEFAULT_TNM_METHOD_CODE),
                Some(s_utf8(DEFAULT_TNM_METHOD_DISPLAY)),
            )]),
        )])
    }
}

fn hydrate_closed_oncology(lean: &JsonValue) -> Result<JsonValue> {
    let entries = lean
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("lean oncology Bundle missing entry"))?;

    let mut pat_src: Option<&JsonValue> = None;
    let mut prac_src: Option<&JsonValue> = None;
    let mut org_src: Option<&JsonValue> = None;
    let mut prim_src: Option<&JsonValue> = None;
    let mut sec_srcs: Vec<&JsonValue> = Vec::new();
    let mut stage_src: Option<(&JsonValue, bool)> = None; // (res, is_non_tnm)
    let mut ds_src: Option<&JsonValue> = None;
    let mut ecog_src: Option<&JsonValue> = None;
    let mut kps_src: Option<&JsonValue> = None;
    let mut bio_srcs: Vec<(&JsonValue, bool)> = Vec::new();
    let mut med_srcs: Vec<&JsonValue> = Vec::new();
    let mut rt_srcs: Vec<&JsonValue> = Vec::new();
    let mut surg_srcs: Vec<&JsonValue> = Vec::new();

    for e in entries {
        let res = e
            .get("resource")
            .ok_or(EngineError::Malformed("lean entry missing resource"))?;
        match res.get("resourceType").and_then(|v| v.as_str()) {
            Some("Patient") => pat_src = Some(res),
            Some("Practitioner") => prac_src = Some(res),
            Some("Organization") => org_src = Some(res),
            Some("Condition") => {
                let is_sec = res
                    .get("category")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|c| c.get("text"))
                    .and_then(|t| t.as_str())
                    == Some("s");
                if is_sec {
                    sec_srcs.push(res);
                } else {
                    prim_src = Some(res);
                }
            }
            Some("Observation") => {
                match res.get("status").and_then(|v| v.as_str()) {
                    Some("registered") => stage_src = Some((res, true)),
                    Some("preliminary") => bio_srcs.push((res, true)),
                    Some("final") => bio_srcs.push((res, false)),
                    _ => {
                        let code = res
                            .get("code")
                            .ok_or(EngineError::Malformed("lean Observation missing code"))?;
                        if cc_has_coding(code, SNOMED, "399537006")
                            || cc_has_coding(code, SNOMED, "399588009")
                        {
                            stage_src = Some((res, false));
                        } else if cc_has_coding(code, LOINC, "97509-4") {
                            ds_src = Some(res);
                        } else if cc_has_coding(code, LOINC, "89247-1") {
                            ecog_src = Some(res);
                        } else if cc_has_coding(code, LOINC, "89243-0") {
                            kps_src = Some(res);
                        } else {
                            return Err(EngineError::Malformed(
                                "unrecognized lean oncology Observation",
                            ));
                        }
                    }
                }
            }
            Some("MedicationStatement") => med_srcs.push(res),
            Some("Procedure") => {
                if res.get("status").and_then(|v| v.as_str()) == Some("completed") {
                    rt_srcs.push(res);
                } else {
                    surg_srcs.push(res);
                }
            }
            _ => return Err(EngineError::Malformed("unexpected lean oncology resource")),
        }
    }

    let pat_src = pat_src.ok_or(EngineError::Malformed("lean oncology missing Patient"))?;
    let prim_src = prim_src.ok_or(EngineError::Malformed("lean oncology missing Primary"))?;

    let prac_idx = if prac_src.is_some() { Some(1usize) } else { None };
    let org_idx = if org_src.is_some() {
        Some(1usize + usize::from(prac_src.is_some()))
    } else {
        None
    };
    let flag_author = prac_idx.or(org_idx);

    let mut out_entries: Vec<JsonValue> = Vec::new();
    let push_entry = |list: &mut Vec<JsonValue>, mut fields: Vec<(&str, JsonValue)>| -> usize {
        let idx = list.len();
        // Insert id right after resourceType
        fields.insert(1, ("id", js(&idx.to_string())));
        list.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{idx}"))),
            ("resource", jobj(fields)),
        ]));
        idx
    };

    // 1. Patient (resource:0)
    {
        let mut fields = vec![
            ("resourceType", js("Patient")),
            ("meta", jmeta(P_PATIENT)),
            (
                "identifier",
                pat_src
                    .get("identifier")
                    .ok_or(EngineError::Malformed("lean Patient missing identifier"))?
                    .clone(),
            ),
            (
                "name",
                pat_src
                    .get("name")
                    .ok_or(EngineError::Malformed("lean Patient missing name"))?
                    .clone(),
            ),
            (
                "gender",
                pat_src
                    .get("gender")
                    .ok_or(EngineError::Malformed("lean Patient missing gender"))?
                    .clone(),
            ),
            (
                "birthDate",
                pat_src
                    .get("birthDate")
                    .ok_or(EngineError::Malformed("lean Patient missing birthDate"))?
                    .clone(),
            ),
        ];
        if let Some(oi) = org_idx {
            fields.push(("managingOrganization", jref(oi)));
        }
        push_entry(&mut out_entries, fields);
    }

    // 2. Optional Practitioner
    if let Some(p) = prac_src {
        let mut fields = vec![
            ("resourceType", js("Practitioner")),
            ("meta", jmeta(P_PRACTITIONER)),
            (
                "name",
                p.get("name")
                    .ok_or(EngineError::Malformed("lean Practitioner missing name"))?
                    .clone(),
            ),
        ];
        if let Some(ph) = p
            .get("telecom")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|t| t.get("value"))
            .and_then(|v| v.as_str())
        {
            fields.push((
                "telecom",
                JsonValue::Array(vec![jobj(vec![
                    ("system", js("phone")),
                    ("value", js(ph)),
                ])]),
            ));
        }
        push_entry(&mut out_entries, fields);
    }

    // 3. Optional Organization
    if let Some(o) = org_src {
        let mut fields = vec![
            ("resourceType", js("Organization")),
            ("meta", jmeta(P_ORGANIZATION)),
            (
                "name",
                o.get("name")
                    .ok_or(EngineError::Malformed("lean Organization missing name"))?
                    .clone(),
            ),
        ];
        if let Some(ph) = o
            .get("telecom")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|t| t.get("value"))
            .and_then(|v| v.as_str())
        {
            fields.push((
                "telecom",
                JsonValue::Array(vec![jobj(vec![
                    ("system", js("phone")),
                    ("value", js(ph)),
                ])]),
            ));
        }
        push_entry(&mut out_entries, fields);
    }

    // Precompute Primary & Stage indices
    let primary_idx = out_entries.len();
    let stage_obs_idx = primary_idx + 1;

    // Pre-hydrate stage summary for Primary Condition.stage[0]
    let stage_summary: Option<JsonValue> = if let Some((st, is_non_tnm)) = stage_src {
        if is_non_tnm {
            let val = st
                .get("valueCodeableConcept")
                .ok_or(EngineError::Malformed("lean non-TNM stage missing value"))?;
            Some(jobj(vec![
                ("summary", val.clone()),
                ("assessment", JsonValue::Array(vec![jref(stage_obs_idx)])),
            ]))
        } else {
            let is_custom_sg = st
                .get("interpretation")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
                .and_then(|x| x.get("text"))
                .and_then(|t| t.as_str())
                == Some("cc");
            let val = st
                .get("valueCodeableConcept")
                .ok_or(EngineError::Malformed("lean TNM stage missing value"))?;
            let comps = st.get("component").and_then(|v| v.as_array());
            let mut tnm_parts: Vec<String> = Vec::new();
            if let Some(carr) = comps {
                for comp in carr {
                    if let Some(vc) = comp.get("valueCodeableConcept") {
                        let lbl = cc_label(vc);
                        if !lbl.is_empty() {
                            tnm_parts.push(lbl);
                        }
                    }
                }
            }
            let suffix = if tnm_parts.is_empty() {
                String::new()
            } else {
                format!(" ({})", tnm_parts.join(" "))
            };
            let summary_cc = if is_custom_sg {
                let mut sf = Vec::new();
                if let Some(cod) = val.get("coding") {
                    sf.push(("coding", cod.clone()));
                }
                if !tnm_parts.is_empty() || val.get("text").is_some() {
                    sf.push(("text", js(&format!("{}{suffix}", cc_label(val)))));
                }
                jobj(sf)
            } else {
                let (_, sc, _) = cc_first_coding(val)
                    .ok_or(EngineError::Malformed("lean TNM value missing coding"))?;
                let sgi = lookup_stage_group_by_code(sc.unwrap_or("").as_bytes())
                    .ok_or(EngineError::Malformed("unknown TNM stage group code"))?;
                let spec = &STAGE_GROUPS[sgi as usize];
                jobj(vec![
                    (
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            SNOMED,
                            s_utf8(spec.code),
                            Some(s_utf8(spec.display)),
                        )]),
                    ),
                    ("text", js(&format!("Stage {}{suffix}", s_utf8(spec.slug)))),
                ])
            };
            Some(jobj(vec![
                ("summary", summary_cc),
                ("assessment", JsonValue::Array(vec![jref(stage_obs_idx)])),
            ]))
        }
    } else {
        None
    };

    // 4. Primary Cancer Condition
    {
        let mut fields = vec![
            ("resourceType", js("Condition")),
            ("meta", jmeta(P_PRIMARY)),
        ];
        if let Some(ext) = prim_src.get("extension") {
            fields.push(("extension", ext.clone()));
        }
        let cs_code = prim_src
            .get("clinicalStatus")
            .and_then(|c| cc_first_coding(c))
            .and_then(|(_, code, _)| code)
            .unwrap_or("active");
        let cs_idx = lookup_clinical_status(cs_code.as_bytes())
            .ok_or(EngineError::Malformed("unknown clinicalStatus"))?;
        let cs_spec = &CLINICAL_STATUSES[cs_idx as usize];
        fields.push((
            "clinicalStatus",
            jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(
                    COND_CLIN,
                    s_utf8(cs_spec.code),
                    Some(s_utf8(cs_spec.display)),
                )]),
            )]),
        ));
        fields.push((
            "verificationStatus",
            jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(COND_VER, "confirmed", Some("Confirmed"))]),
            )]),
        ));
        fields.push((
            "category",
            JsonValue::Array(vec![jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(
                    COND_CAT,
                    "problem-list-item",
                    Some("Problem List Item"),
                )]),
            )])]),
        ));

        let is_site_cc = prim_src
            .get("verificationStatus")
            .and_then(|v| v.get("text"))
            .and_then(|t| t.as_str())
            == Some("cc");
        let raw_code = prim_src
            .get("code")
            .ok_or(EngineError::Malformed("lean Primary missing code"))?;

        let mut builtin_spec: Option<&CancerSiteSpec> = None;
        if is_site_cc {
            fields.push(("code", raw_code.clone()));
        } else {
            let codings = raw_code
                .get("coding")
                .and_then(|v| v.as_array())
                .ok_or(EngineError::Malformed("lean Primary code missing coding"))?;
            let sc = codings[0]
                .get("code")
                .and_then(|v| v.as_str())
                .ok_or(EngineError::Malformed("lean Primary SNOMED missing"))?;
            let si = lookup_cancer_site_by_snomed(sc.as_bytes())
                .ok_or(EngineError::Malformed("unknown built-in cancer site"))?;
            let spec = &CANCER_SITES[si as usize];
            builtin_spec = Some(spec);

            let mut out_cods = vec![jcoding(SNOMED, s_utf8(spec.snomed), Some(s_utf8(spec.display)))];
            if let Some(c1) = codings.get(1) {
                if let Some(ic) = c1.get("code").and_then(|v| v.as_str()) {
                    let idisp = c1.get("display").and_then(|v| v.as_str());
                    out_cods.push(jcoding(ICD10, ic, idisp));
                }
            } else if !spec.icd10.is_empty() {
                out_cods.push(jcoding(
                    ICD10,
                    s_utf8(spec.icd10),
                    Some(s_utf8(spec.icd10_display)),
                ));
            }
            let cond_txt = raw_code
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or(s_utf8(spec.display));
            fields.push((
                "code",
                jobj(vec![
                    ("coding", JsonValue::Array(out_cods)),
                    ("text", js(cond_txt)),
                ]),
            ));
        }

        // Hydrate bodySite + laterality extension
        let lean_bs = prim_src
            .get("bodySite")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first());
        let lat_spec: Option<&CodeSpec> = lean_bs
            .and_then(|b| b.get("extension"))
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|e| e.get("valueCodeableConcept"))
            .and_then(cc_first_coding)
            .and_then(|(_, lc, _)| lc)
            .and_then(|lc| lookup_laterality_by_code(lc.as_bytes()))
            .map(|li| &LATERALITIES[(li - 1) as usize]);
        let has_custom_bs =
            lean_bs.is_some_and(|b| b.get("coding").is_some() || b.get("text").is_some());

        if has_custom_bs {
            let b = lean_bs.unwrap();
            let mut bsf = Vec::new();
            if let Some(ls) = lat_spec {
                bsf.push((
                    "extension",
                    JsonValue::Array(vec![jobj(vec![
                        ("url", js(EXT_LATERALITY)),
                        (
                            "valueCodeableConcept",
                            jobj(vec![(
                                "coding",
                                JsonValue::Array(vec![jcoding(
                                    SNOMED,
                                    s_utf8(ls.code),
                                    Some(s_utf8(ls.display)),
                                )]),
                            )]),
                        ),
                    ])]),
                ));
            }
            if let Some(cod) = b.get("coding") {
                bsf.push(("coding", cod.clone()));
            }
            if let Some(t) = b.get("text") {
                bsf.push(("text", t.clone()));
            }
            fields.push(("bodySite", JsonValue::Array(vec![jobj(bsf)])));
        } else {
            let def_body = builtin_spec.filter(|s| !s.body_snomed.is_empty());
            if def_body.is_some() || lat_spec.is_some() {
                let mut bsf = Vec::new();
                if let Some(ls) = lat_spec {
                    bsf.push((
                        "extension",
                        JsonValue::Array(vec![jobj(vec![
                            ("url", js(EXT_LATERALITY)),
                            (
                                "valueCodeableConcept",
                                jobj(vec![(
                                    "coding",
                                    JsonValue::Array(vec![jcoding(
                                        SNOMED,
                                        s_utf8(ls.code),
                                        Some(s_utf8(ls.display)),
                                    )]),
                                )]),
                            ),
                        ])]),
                    ));
                }
                if let Some(spec) = def_body {
                    bsf.push((
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            SNOMED,
                            s_utf8(spec.body_snomed),
                            Some(s_utf8(spec.body_display)),
                        )]),
                    ));
                }
                let bs_txt = match (lat_spec, def_body) {
                    (Some(ls), Some(spec)) => {
                        format!("{} {}", s_utf8(ls.display), s_utf8(spec.body_display))
                    }
                    (None, Some(spec)) => String::from(s_utf8(spec.body_display)),
                    (Some(ls), None) => String::from(s_utf8(ls.display)),
                    (None, None) => String::new(),
                };
                bsf.push(("text", js(&bs_txt)));
                fields.push(("bodySite", JsonValue::Array(vec![jobj(bsf)])));
            }
        }

        fields.push(("subject", jref(0)));
        fields.push((
            "onsetDateTime",
            prim_src
                .get("onsetDateTime")
                .ok_or(EngineError::Malformed("lean Primary missing onsetDateTime"))?
                .clone(),
        ));
        if let Some(pi) = prac_idx {
            fields.push(("recorder", jref(pi)));
        }
        if let Some(st_sum) = stage_summary {
            fields.push(("stage", JsonValue::Array(vec![st_sum])));
        }
        push_entry(&mut out_entries, fields);
    }

    // 5. Staging Observation(s)
    if let Some((st, is_non_tnm)) = stage_src {
        if is_non_tnm {
            let mut fields = vec![
                ("resourceType", js("Observation")),
                ("meta", jmeta(P_CANCER_STAGE)),
                ("status", js("final")),
                (
                    "category",
                    JsonValue::Array(vec![jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(OBS_CAT, "exam", Some("Exam"))]),
                    )])]),
                ),
                (
                    "code",
                    st.get("code")
                        .ok_or(EngineError::Malformed("lean non-TNM missing code"))?
                        .clone(),
                ),
                ("subject", jref(0)),
                ("focus", JsonValue::Array(vec![jref(primary_idx)])),
            ];
            if let Some(ed) = st.get("effectiveDateTime") {
                fields.push(("effectiveDateTime", ed.clone()));
            }
            fields.push((
                "valueCodeableConcept",
                st.get("valueCodeableConcept")
                    .ok_or(EngineError::Malformed("lean non-TNM missing value"))?
                    .clone(),
            ));
            if let Some(m) = st.get("method") {
                fields.push(("method", m.clone()));
            }
            push_entry(&mut out_entries, fields);
        } else {
            let is_path = cc_has_coding(st.get("code").unwrap(), SNOMED, "399588009");
            let (stage_sct, stage_disp, t_sct, t_disp, n_sct, n_disp, m_sct, m_disp) = if is_path {
                (
                    "399588009",
                    "Pathologic TNM stage grouping",
                    "384625004",
                    "pT category",
                    "371494008",
                    "pN category",
                    "371497001",
                    "pM category",
                )
            } else {
                (
                    "399537006",
                    "Clinical TNM stage grouping",
                    "399504009",
                    "cT category",
                    "399534004",
                    "cN category",
                    "399387003",
                    "cM category",
                )
            };

            let comps = st.get("component").and_then(|v| v.as_array()).unwrap_or(&[]);
            let member_base = out_entries.len() + 1;
            let has_members: Vec<JsonValue> = (0..comps.len())
                .map(|k| jref(member_base + k))
                .collect();

            let is_custom_sg = st
                .get("interpretation")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
                .and_then(|x| x.get("text"))
                .and_then(|t| t.as_str())
                == Some("cc");
            let raw_val = st
                .get("valueCodeableConcept")
                .ok_or(EngineError::Malformed("lean TNM missing value"))?;
            let hydrated_val = if is_custom_sg {
                raw_val.clone()
            } else {
                let (_, sc, _) = cc_first_coding(raw_val)
                    .ok_or(EngineError::Malformed("lean TNM value missing coding"))?;
                let sgi = lookup_stage_group_by_code(sc.unwrap_or("").as_bytes())
                    .ok_or(EngineError::Malformed("unknown TNM stage group"))?;
                let spec = &STAGE_GROUPS[sgi as usize];
                jobj(vec![
                    (
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            SNOMED,
                            s_utf8(spec.code),
                            Some(s_utf8(spec.display)),
                        )]),
                    ),
                    ("text", js(s_utf8(spec.slug))),
                ])
            };

            let method_json = tnm_method_json(st.get("method"));
            let mut fields = vec![
                ("resourceType", js("Observation")),
                ("meta", jmeta(P_TNM_GROUP)),
                ("status", js("final")),
                (
                    "category",
                    JsonValue::Array(vec![jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(OBS_CAT, "exam", Some("Exam"))]),
                    )])]),
                ),
                (
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(SNOMED, stage_sct, Some(stage_disp))]),
                    )]),
                ),
                ("subject", jref(0)),
                ("focus", JsonValue::Array(vec![jref(primary_idx)])),
            ];
            if let Some(ed) = st.get("effectiveDateTime") {
                fields.push(("effectiveDateTime", ed.clone()));
            }
            fields.push(("valueCodeableConcept", hydrated_val));
            fields.push(("method", method_json.clone()));
            if !has_members.is_empty() {
                fields.push(("hasMember", JsonValue::Array(has_members)));
            }
            push_entry(&mut out_entries, fields);

            for comp in comps {
                let kind = comp
                    .get("code")
                    .and_then(|c| c.get("text"))
                    .and_then(|t| t.as_str())
                    .unwrap_or("");
                let (prof, sct, disp) = match kind {
                    "T" => (P_TNM_T, t_sct, t_disp),
                    "N" => (P_TNM_N, n_sct, n_disp),
                    "M" => (P_TNM_M, m_sct, m_disp),
                    _ => return Err(EngineError::Malformed("unknown TNM member kind")),
                };
                let mv = comp
                    .get("valueCodeableConcept")
                    .ok_or(EngineError::Malformed("TNM member missing value"))?;
                let mut mf = vec![
                    ("resourceType", js("Observation")),
                    ("meta", jmeta(prof)),
                    ("status", js("final")),
                    (
                        "category",
                        JsonValue::Array(vec![jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(OBS_CAT, "exam", Some("Exam"))]),
                        )])]),
                    ),
                    (
                        "code",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(SNOMED, sct, Some(disp))]),
                        )]),
                    ),
                    ("subject", jref(0)),
                    ("focus", JsonValue::Array(vec![jref(primary_idx)])),
                ];
                if let Some(ed) = st.get("effectiveDateTime") {
                    mf.push(("effectiveDateTime", ed.clone()));
                }
                mf.push(("valueCodeableConcept", mv.clone()));
                mf.push(("method", method_json.clone()));
                push_entry(&mut out_entries, mf);
            }
        }
    }

    // 6a. Secondary / Metastatic Cancer Conditions
    for s in sec_srcs {
        let cs_code = s
            .get("clinicalStatus")
            .and_then(cc_first_coding)
            .and_then(|(_, c, _)| c)
            .unwrap_or("active");
        let cs_idx = lookup_clinical_status(cs_code.as_bytes())
            .ok_or(EngineError::Malformed("unknown secondary clinicalStatus"))?;
        let cs_spec = &CLINICAL_STATUSES[cs_idx as usize];
        let site_txt = s
            .get("bodySite")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|b| b.get("text"))
            .and_then(|t| t.as_str())
            .ok_or(EngineError::Malformed("lean Secondary missing bodySite.text"))?;

        let mut code_codings = vec![jcoding(
            SNOMED,
            "128462008",
            Some("Metastatic malignant neoplasm"),
        )];
        let mut bs_fields: Vec<(&str, JsonValue)> = Vec::new();
        if let Some(mi) = lookup_metastatic_site(site_txt.as_bytes()) {
            let spec = &METASTATIC_SITES[mi as usize];
            code_codings.push(jcoding(
                ICD10,
                s_utf8(spec.icd10),
                Some(s_utf8(spec.icd10_display)),
            ));
            bs_fields.push((
                "coding",
                JsonValue::Array(vec![jcoding(
                    SNOMED,
                    s_utf8(spec.body_snomed),
                    Some(s_utf8(spec.body_display)),
                )]),
            ));
        }
        bs_fields.push(("text", js(site_txt)));

        push_entry(
            &mut out_entries,
            vec![
                ("resourceType", js("Condition")),
                ("meta", jmeta(P_SECONDARY)),
                (
                    "extension",
                    JsonValue::Array(vec![jobj(vec![
                        ("url", js(EXT_COND_RELATED)),
                        ("valueReference", jref(primary_idx)),
                    ])]),
                ),
                (
                    "clinicalStatus",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            COND_CLIN,
                            s_utf8(cs_spec.code),
                            Some(s_utf8(cs_spec.display)),
                        )]),
                    )]),
                ),
                (
                    "verificationStatus",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(COND_VER, "confirmed", Some("Confirmed"))]),
                    )]),
                ),
                (
                    "category",
                    JsonValue::Array(vec![jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            COND_CAT,
                            "problem-list-item",
                            Some("Problem List Item"),
                        )]),
                    )])]),
                ),
                (
                    "code",
                    jobj(vec![
                        ("coding", JsonValue::Array(code_codings)),
                        ("text", js(&format!("Metastatic neoplasm of {site_txt}"))),
                    ]),
                ),
                ("bodySite", JsonValue::Array(vec![jobj(bs_fields)])),
                ("subject", jref(0)),
            ],
        );
    }

    // 6b. Cancer Disease Status Observation
    if let Some(ds) = ds_src {
        let mut fields = vec![
            ("resourceType", js("Observation")),
            ("meta", jmeta(P_DISEASE_STATUS)),
        ];
        if let Some(ext) = ds.get("extension") {
            fields.push(("extension", ext.clone()));
        }
        fields.push(("status", js("final")));
        fields.push((
            "code",
            jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(
                    LOINC,
                    "97509-4",
                    Some("Cancer Disease Progression"),
                )]),
            )]),
        ));
        fields.push(("subject", jref(0)));
        fields.push(("focus", JsonValue::Array(vec![jref(primary_idx)])));
        if let Some(ed) = ds.get("effectiveDateTime") {
            fields.push(("effectiveDateTime", ed.clone()));
        }
        let is_custom = ds
            .get("interpretation")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|x| x.get("text"))
            .and_then(|t| t.as_str())
            == Some("cc");
        let raw_val = ds
            .get("valueCodeableConcept")
            .ok_or(EngineError::Malformed("lean DiseaseStatus missing value"))?;
        let val = if is_custom {
            raw_val.clone()
        } else {
            let (_, vc, _) = cc_first_coding(raw_val)
                .ok_or(EngineError::Malformed("lean DiseaseStatus missing coding"))?;
            let di = lookup_disease_status_by_code(vc.unwrap_or("").as_bytes())
                .ok_or(EngineError::Malformed("unknown DiseaseStatus code"))?;
            let spec = &DISEASE_STATUSES[di as usize];
            jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(
                    SNOMED,
                    s_utf8(spec.code),
                    Some(s_utf8(spec.display)),
                )]),
            )])
        };
        fields.push(("valueCodeableConcept", val));
        push_entry(&mut out_entries, fields);
    }

    // 7. ECOG & Karnofsky
    if let Some(e) = ecog_src {
        let val = e
            .get("valueInteger")
            .and_then(|v| v.as_exact_i64())
            .filter(|&x| (0..=4).contains(&x))
            .ok_or(EngineError::Malformed("invalid lean ECOG"))?;
        let spec = &ECOG_GRADES[val as usize];
        let mut fields = vec![
            ("resourceType", js("Observation")),
            ("meta", jmeta(P_ECOG)),
            ("status", js("final")),
            (
                "category",
                JsonValue::Array(vec![jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(OBS_CAT, "exam", Some("Exam"))]),
                )])]),
            ),
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(
                        LOINC,
                        "89247-1",
                        Some("ECOG Performance Status score"),
                    )]),
                )]),
            ),
            ("subject", jref(0)),
        ];
        if let Some(ed) = e.get("effectiveDateTime") {
            fields.push(("effectiveDateTime", ed.clone()));
        }
        fields.push(("valueInteger", JsonValue::Number(val.to_string())));
        fields.push((
            "interpretation",
            JsonValue::Array(vec![jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(
                    LOINC,
                    s_utf8(spec.loinc_answer),
                    Some(s_utf8(spec.display)),
                )]),
            )])]),
        ));
        push_entry(&mut out_entries, fields);
    }

    if let Some(k) = kps_src {
        let val = k
            .get("valueInteger")
            .and_then(|v| v.as_exact_i64())
            .filter(|&x| (10..=100).contains(&x) && x % 10 == 0)
            .ok_or(EngineError::Malformed("invalid lean Karnofsky"))?;
        let mut fields = vec![
            ("resourceType", js("Observation")),
            ("meta", jmeta(P_KPS)),
            ("status", js("final")),
            (
                "category",
                JsonValue::Array(vec![jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(OBS_CAT, "exam", Some("Exam"))]),
                )])]),
            ),
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(
                        LOINC,
                        "89243-0",
                        Some("Karnofsky Performance Status score"),
                    )]),
                )]),
            ),
            ("subject", jref(0)),
        ];
        if let Some(kd) = k.get("effectiveDateTime") {
            fields.push(("effectiveDateTime", kd.clone()));
        }
        fields.push(("valueInteger", JsonValue::Number(val.to_string())));
        push_entry(&mut out_entries, fields);
    }

    // 8. Biomarkers
    for (b, is_variant) in bio_srcs {
        let is_custom_code = b
            .get("method")
            .and_then(|m| m.get("text"))
            .and_then(|t| t.as_str())
            == Some("cc");
        let raw_code = b
            .get("code")
            .ok_or(EngineError::Malformed("lean biomarker missing code"))?;

        let mut fields = vec![
            ("resourceType", js("Observation")),
            (
                "meta",
                jmeta(if is_variant {
                    P_GENOMIC_VARIANT
                } else {
                    P_TUMOR_MARKER
                }),
            ),
            ("status", js("final")),
            (
                "category",
                JsonValue::Array(vec![jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(OBS_CAT, "laboratory", Some("Laboratory"))]),
                )])]),
            ),
        ];

        let mut variant_gene_cc: Option<JsonValue> = None;
        if is_variant {
            let (gene_label, g_cc) = if is_custom_code {
                (cc_label(raw_code), raw_code.clone())
            } else {
                let (_, hc, _) = cc_first_coding(raw_code)
                    .ok_or(EngineError::Malformed("lean variant missing HGNC"))?;
                let bi = lookup_variant_by_hgnc(hc.unwrap_or("").as_bytes(), None)
                    .ok_or(EngineError::Malformed("unknown built-in variant gene"))?;
                let spec = &BIOMARKERS[bi as usize];
                let cc = jobj(vec![
                    (
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            HGNC,
                            s_utf8(spec.hgnc_id),
                            Some(s_utf8(spec.hgnc_symbol)),
                        )]),
                    ),
                    ("text", js(s_utf8(spec.name))),
                ]);
                (String::from(s_utf8(spec.name)), cc)
            };
            variant_gene_cc = Some(g_cc);
            let mut cf = vec![(
                "coding",
                JsonValue::Array(vec![jcoding(
                    LOINC,
                    "69548-6",
                    Some("Genetic variant assessment"),
                )]),
            )];
            if !gene_label.is_empty() {
                cf.push(("text", js(&gene_label)));
            }
            fields.push(("code", jobj(cf)));
        } else if is_custom_code {
            fields.push(("code", raw_code.clone()));
        } else {
            let (_, lc, _) = cc_first_coding(raw_code)
                .ok_or(EngineError::Malformed("lean tumor marker missing LOINC"))?;
            let bi = lookup_tumor_marker_by_loinc(lc.unwrap_or("").as_bytes(), None)
                .ok_or(EngineError::Malformed("unknown built-in tumor marker"))?;
            let spec = &BIOMARKERS[bi as usize];
            fields.push((
                "code",
                jobj(vec![
                    (
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            LOINC,
                            s_utf8(spec.loinc_code),
                            Some(s_utf8(spec.loinc_display)),
                        )]),
                    ),
                    ("text", js(s_utf8(spec.name))),
                ]),
            ));
        }

        fields.push(("subject", jref(0)));
        fields.push(("focus", JsonValue::Array(vec![jref(primary_idx)])));
        if let Some(ed) = b.get("effectiveDateTime") {
            fields.push(("effectiveDateTime", ed.clone()));
        }

        if is_variant {
            let raw_val = b
                .get("valueCodeableConcept")
                .ok_or(EngineError::Malformed("lean variant missing value"))?;
            let (_, vc, _) = cc_first_coding(raw_val)
                .ok_or(EngineError::Malformed("lean variant value missing coding"))?;
            let vi = lookup_variant_status_by_code(vc.unwrap_or("").as_bytes())
                .ok_or(EngineError::Malformed("unknown LL1971-2 status"))?;
            let spec = &VARIANT_STATUSES[vi as usize];
            let mut vf = vec![(
                "coding",
                JsonValue::Array(vec![jcoding(
                    LOINC,
                    s_utf8(spec.code),
                    Some(s_utf8(spec.display)),
                )]),
            )];
            if let Some(st) = raw_val.get("text") {
                vf.push(("text", st.clone()));
            }
            fields.push(("valueCodeableConcept", jobj(vf)));
        } else if let Some(qty) = b.get("valueQuantity") {
            fields.push(("valueQuantity", qty.clone()));
        } else if let Some(raw_val) = b.get("valueCodeableConcept") {
            let is_custom_val = b
                .get("bodySite")
                .and_then(|x| x.get("text"))
                .and_then(|t| t.as_str())
                == Some("cc");
            if is_custom_val {
                fields.push(("valueCodeableConcept", raw_val.clone()));
            } else {
                let (vs, vc, _) = cc_first_coding(raw_val)
                    .ok_or(EngineError::Malformed("lean tumor marker value missing coding"))?;
                let spec = TUMOR_MARKER_STATUSES
                    .iter()
                    .find(|s| {
                        Some(s_utf8(s.system)) == vs && Some(s_utf8(s.code)) == vc
                    })
                    .ok_or(EngineError::Malformed("unknown built-in tumor marker status"))?;
                fields.push((
                    "valueCodeableConcept",
                    jobj(vec![
                        (
                            "coding",
                            JsonValue::Array(vec![jcoding(
                                s_utf8(spec.system),
                                s_utf8(spec.code),
                                Some(s_utf8(spec.display)),
                            )]),
                        ),
                        ("text", js(s_utf8(spec.slug))),
                    ]),
                ));
            }
        } else {
            return Err(EngineError::Malformed("lean tumor marker missing value"));
        }

        if !is_variant {
            if let Some(interp) = b.get("interpretation") {
                fields.push(("interpretation", interp.clone()));
            }
        }
        if let Some(note) = b.get("note") {
            fields.push(("note", note.clone()));
        }
        if let Some(g_cc) = variant_gene_cc {
            fields.push((
                "component",
                JsonValue::Array(vec![jobj(vec![
                    (
                        "code",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(
                                LOINC,
                                "48018-6",
                                Some("Gene studied [ID]"),
                            )]),
                        )]),
                    ),
                    ("valueCodeableConcept", g_cc),
                ])]),
            ));
        }

        push_entry(&mut out_entries, fields);
    }

    // 9. Systemic Therapy Regimens + synthesized irAE Flags
    for m in med_srcs {
        let raw_int = m
            .get("reasonCode")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .ok_or(EngineError::Malformed("lean MedicationStatement missing intent"))?;
        let hydrated_int = if cc_coding_len(raw_int) == 1 && raw_int.get("text").is_none() {
            if let Some((Some(SNOMED), Some(ic), None)) = cc_first_coding(raw_int) {
                if let Some(ii) = lookup_therapy_intent_by_code(ic.as_bytes(), None) {
                    let spec = &THERAPY_INTENTS[ii as usize];
                    jobj(vec![
                        (
                            "coding",
                            JsonValue::Array(vec![jcoding(
                                SNOMED,
                                s_utf8(spec.code),
                                Some(s_utf8(spec.display)),
                            )]),
                        ),
                        ("text", js(s_utf8(spec.slug))),
                    ])
                } else {
                    raw_int.clone()
                }
            } else {
                raw_int.clone()
            }
        } else {
            raw_int.clone()
        };

        let med_cc = m
            .get("medicationCodeableConcept")
            .ok_or(EngineError::Malformed("lean MedStmt missing medication"))?;
        let reg_label = cc_label(med_cc);
        let ep = m
            .get("effectivePeriod")
            .ok_or(EngineError::Malformed("lean MedStmt missing effectivePeriod"))?;

        let mut fields = vec![
            ("resourceType", js("MedicationStatement")),
            ("meta", jmeta(P_MED_STMT)),
            (
                "extension",
                JsonValue::Array(vec![jobj(vec![
                    ("url", js(EXT_PROC_INTENT)),
                    ("valueCodeableConcept", hydrated_int),
                ])]),
            ),
            (
                "status",
                m.get("status")
                    .ok_or(EngineError::Malformed("lean MedStmt missing status"))?
                    .clone(),
            ),
        ];

        if let Some(raw_sr) = m
            .get("statusReason")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
        {
            let hydrated_sr = if cc_coding_len(raw_sr) == 1 && raw_sr.get("text").is_none() {
                if let Some((Some(SNOMED), Some(sc), None)) = cc_first_coding(raw_sr) {
                    if let Some(si) = lookup_therapy_stop_reason_by_code(sc.as_bytes(), None) {
                        let spec = &THERAPY_STOP_REASONS[si as usize];
                        jobj(vec![
                            (
                                "coding",
                                JsonValue::Array(vec![jcoding(
                                    SNOMED,
                                    s_utf8(spec.code),
                                    Some(s_utf8(spec.display)),
                                )]),
                            ),
                            ("text", js(s_utf8(spec.slug))),
                        ])
                    } else {
                        raw_sr.clone()
                    }
                } else {
                    raw_sr.clone()
                }
            } else {
                raw_sr.clone()
            };
            fields.push(("statusReason", JsonValue::Array(vec![hydrated_sr])));
        }

        fields.push(("medicationCodeableConcept", med_cc.clone()));
        fields.push(("subject", jref(0)));
        fields.push(("effectivePeriod", ep.clone()));
        fields.push(("reasonReference", JsonValue::Array(vec![jref(primary_idx)])));
        if let Some(note) = m.get("note") {
            fields.push(("note", note.clone()));
        }
        push_entry(&mut out_entries, fields);

        // Synthesize codec-derived emergency irAE Flag if marked
        if m.get("category")
            .and_then(|c| c.get("text"))
            .and_then(|t| t.as_str())
            == Some("i")
        {
            let mut flag_fields = vec![
                ("resourceType", js("Flag")),
                (
                    "meta",
                    jobj(vec![
                        ("profile", JsonValue::Array(vec![js(P_FLAG)])),
                        (
                            "tag",
                            JsonValue::Array(vec![jcoding(
                                CODEC_PROV_SYS,
                                "codec-derived",
                                Some(
                                    "Synthesized by deterministic WASM codec for immune checkpoint inhibitor safety",
                                ),
                            )]),
                        ),
                    ]),
                ),
                ("status", js("active")),
                (
                    "category",
                    JsonValue::Array(vec![jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(FLAG_CAT, "drug", Some("Drug"))]),
                    )])]),
                ),
                (
                    "code",
                    jobj(vec![
                        (
                            "coding",
                            JsonValue::Array(vec![jcoding(
                                SNOMED,
                                "76334006",
                                Some("Immunological therapy"),
                            )]),
                        ),
                        (
                            "text",
                            js(&format!(
                                "IMMUNOTHERAPY ALERT (irAE risk): {reg_label} - Evaluate for immune-related adverse events (colitis, pneumonitis, myocarditis, hepatitis, endocrinopathy); consult oncology urgently."
                            )),
                        ),
                    ]),
                ),
                ("subject", jref(0)),
                ("period", ep.clone()),
            ];
            if let Some(auth) = flag_author {
                flag_fields.push(("author", jref(auth)));
            }
            push_entry(&mut out_entries, flag_fields);
        }
    }

    // 10. Radiotherapy Volumes (BodyStructure) & Course Summaries
    for r in rt_srcs {
        let target = r
            .get("bodySite")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|b| b.get("text"))
            .and_then(|t| t.as_str())
            .ok_or(EngineError::Malformed("lean RT missing bodySite.text"))?;
        let exts = r
            .get("extension")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("lean RT missing extensions"))?;
        let fractions = exts
            .iter()
            .find(|e| e.get("url").and_then(|u| u.as_str()) == Some(EXT_RT_SESSIONS))
            .and_then(|e| e.get("valueUnsignedInt"))
            .and_then(|v| v.as_exact_i64())
            .filter(|&n| n >= 1 && n <= MAX_FRACTIONS as i64)
            .ok_or(EngineError::Malformed("lean RT missing valid sessions"))? as u32;
        let dose_cgy = exts
            .iter()
            .find(|e| e.get("url").and_then(|u| u.as_str()) == Some(EXT_RT_DOSE))
            .and_then(|e| e.get("valueUnsignedInt"))
            .and_then(|v| v.as_exact_i64())
            .filter(|&n| n >= 1 && n <= MAX_DOSE_CGY as i64)
            .ok_or(EngineError::Malformed("lean RT missing valid dose"))? as u32;

        // 10a. BodyStructure
        let vol_idx = push_entry(
            &mut out_entries,
            vec![
                ("resourceType", js("BodyStructure")),
                ("meta", jmeta(P_RT_VOL)),
                ("description", js(target)),
                ("patient", jref(0)),
            ],
        );

        // 10b. Radiotherapy Course Summary Procedure
        let is_custom_mod = r
            .get("outcome")
            .and_then(|o| o.get("text"))
            .and_then(|t| t.as_str())
            == Some("cc");
        let raw_code = r
            .get("code")
            .ok_or(EngineError::Malformed("lean RT missing code"))?;

        let (mod_display, mod_slug, mod_tech_subexts) = if is_custom_mod {
            let tech = r
                .get("usedCode")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first());
            let disp = if let Some(t) = tech {
                cc_label(t)
            } else {
                cc_label(raw_code)
            };
            let mut subs = vec![jobj(vec![
                ("url", js(EXT_RT_MODALITY)),
                ("valueCodeableConcept", raw_code.clone()),
            ])];
            if let Some(t) = tech {
                subs.push(jobj(vec![
                    ("url", js(EXT_RT_TECHNIQUE)),
                    ("valueCodeableConcept", t.clone()),
                ]));
            }
            (disp.clone(), disp, subs)
        } else {
            let slug = raw_code
                .get("text")
                .and_then(|v| v.as_str())
                .ok_or(EngineError::Malformed("lean RT missing modality slug"))?;
            let spec = RADIATION_MODALITIES
                .iter()
                .find(|m| s_utf8(m.slug) == slug)
                .ok_or(EngineError::Malformed("unknown built-in RT modality"))?;
            let mut tech_fields = vec![(
                "coding",
                JsonValue::Array(vec![jcoding(
                    s_utf8(spec.tech_system),
                    s_utf8(spec.tech_code),
                    Some(s_utf8(spec.tech_display)),
                )]),
            )];
            if !spec.tech_text.is_empty() {
                tech_fields.push(("text", js(s_utf8(spec.tech_text))));
            }
            let subs = vec![
                jobj(vec![
                    ("url", js(EXT_RT_MODALITY)),
                    (
                        "valueCodeableConcept",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jcoding(
                                s_utf8(spec.mod_system),
                                s_utf8(spec.mod_code),
                                Some(s_utf8(spec.mod_display)),
                            )]),
                        )]),
                    ),
                ]),
                jobj(vec![
                    ("url", js(EXT_RT_TECHNIQUE)),
                    ("valueCodeableConcept", jobj(tech_fields)),
                ]),
            ];
            (
                String::from(s_utf8(spec.label)),
                String::from(s_utf8(spec.slug)),
                subs,
            )
        };

        let pp = r
            .get("performedPeriod")
            .ok_or(EngineError::Malformed("lean RT missing performedPeriod"))?;
        let status = if pp.get("end").is_some() {
            "completed"
        } else {
            "in-progress"
        };
        let gy_str = fmt_gy_from_cgy(dose_cgy);

        push_entry(
            &mut out_entries,
            vec![
                ("resourceType", js("Procedure")),
                ("meta", jmeta(P_RT_COURSE)),
                (
                    "extension",
                    JsonValue::Array(vec![
                        jobj(vec![
                            ("url", js(EXT_RT_SESSIONS)),
                            ("valueUnsignedInt", JsonValue::Number(fractions.to_string())),
                        ]),
                        jobj(vec![
                            ("url", js(EXT_RT_DOSE)),
                            (
                                "extension",
                                JsonValue::Array(vec![
                                    jobj(vec![("url", js("volume")), ("valueReference", jref(vol_idx))]),
                                    jobj(vec![
                                        ("url", js("totalDoseDelivered")),
                                        (
                                            "valueQuantity",
                                            jobj(vec![
                                                ("value", JsonValue::Number(dose_cgy.to_string())),
                                                ("unit", js("cGy")),
                                                ("system", js(UCUM)),
                                                ("code", js("cGy")),
                                            ]),
                                        ),
                                    ]),
                                    jobj(vec![
                                        ("url", js("fractionsDelivered")),
                                        ("valueUnsignedInt", JsonValue::Number(fractions.to_string())),
                                    ]),
                                ]),
                            ),
                        ]),
                        jobj(vec![
                            ("url", js(EXT_RT_MOD_TECH)),
                            ("extension", JsonValue::Array(mod_tech_subexts)),
                        ]),
                    ]),
                ),
                ("status", js(status)),
                (
                    "category",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jcoding(
                            SNOMED,
                            "108290001",
                            Some("Radiation oncology AND/OR radiotherapy"),
                        )]),
                    )]),
                ),
                (
                    "code",
                    jobj(vec![
                        (
                            "coding",
                            JsonValue::Array(vec![jcoding(
                                SNOMED,
                                "1217123003",
                                Some("Radiotherapy course of treatment"),
                            )]),
                        ),
                        ("text", js(&format!("{mod_display} to {target}"))),
                    ]),
                ),
                ("subject", jref(0)),
                ("performedPeriod", pp.clone()),
                ("reasonReference", JsonValue::Array(vec![jref(primary_idx)])),
                (
                    "bodySite",
                    JsonValue::Array(vec![jobj(vec![("text", js(target))])]),
                ),
                (
                    "note",
                    JsonValue::Array(vec![jobj(vec![(
                        "text",
                        js(&format!(
                            "Total dose: {gy_str} Gy ({dose_cgy} cGy) in {fractions} fractions ({mod_slug})."
                        )),
                    )])]),
                ),
            ],
        );
    }

    // 11. Cancer Surgeries
    for s in surg_srcs {
        let mut fields = vec![
            ("resourceType", js("Procedure")),
            ("meta", jmeta(P_SURGERY)),
            ("status", js("completed")),
            (
                "category",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(SNOMED, "387713003", Some("Surgical procedure"))]),
                )]),
            ),
            (
                "code",
                s.get("code")
                    .ok_or(EngineError::Malformed("lean Surgery missing code"))?
                    .clone(),
            ),
            ("subject", jref(0)),
            (
                "performedDateTime",
                s.get("performedDateTime")
                    .ok_or(EngineError::Malformed("lean Surgery missing performedDateTime"))?
                    .clone(),
            ),
            ("reasonReference", JsonValue::Array(vec![jref(primary_idx)])),
        ];
        if let Some(raw_out) = s.get("outcome") {
            let hydrated_out = if cc_coding_len(raw_out) == 1 && raw_out.get("text").is_none() {
                if let Some((Some(SNOMED), Some(oc), None)) = cc_first_coding(raw_out) {
                    if let Some(mi) = lookup_surgery_margins_by_code(oc.as_bytes(), None) {
                        let spec = &SURGERY_MARGINS[(mi - 1) as usize];
                        jobj(vec![
                            (
                                "coding",
                                JsonValue::Array(vec![jcoding(
                                    SNOMED,
                                    s_utf8(spec.code),
                                    Some(s_utf8(spec.display)),
                                )]),
                            ),
                            ("text", js(s_utf8(spec.slug))),
                        ])
                    } else {
                        raw_out.clone()
                    }
                } else {
                    raw_out.clone()
                }
            } else {
                raw_out.clone()
            };
            fields.push(("outcome", hydrated_out));
        }
        push_entry(&mut out_entries, fields);
    }

    Ok(jobj(vec![
        ("resourceType", js("Bundle")),
        ("meta", jmeta(P_BUNDLE)),
        ("type", js("collection")),
        ("entry", JsonValue::Array(out_entries)),
    ]))
}

// ---------------------------------------------------------------------------
// Hook 1 Implementation
// ---------------------------------------------------------------------------

pub struct OncologyInvariantHook;

impl InvariantHook for OncologyInvariantHook {
    fn id(&self) -> &'static str {
        "oncology-mcode-v3"
    }

    fn strip(&self, bundle: &JsonValue) -> Result<JsonValue> {
        check_no_dup_keys(bundle, 0)?;
        if !is_closed_oncology_bundle(bundle) {
            // Open-world zero-coercion lossless mode!
            return Ok(bundle.clone());
        }
        strip_closed_oncology(bundle)
    }

    fn hydrate(&self, lean: &JsonValue) -> Result<JsonValue> {
        if !is_closed_oncology_bundle(lean) {
            // Open-world zero-coercion lossless mode!
            return Ok(lean.clone());
        }
        hydrate_closed_oncology(lean)
    }
}
