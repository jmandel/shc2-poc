//! Hook 1 (`PedigreeInvariantHook`) for `genetic-pedigree` v3:
//!
//! - **Dual-Mode Contract:**
//!   1. **Closed-Profile Mode** (`Bundle.meta.profile` declares `shc2-genetic-pedigree-bundle`):
//!      - Enforces strict closed-profile validation (all 10 negative fixtures, `fhs-1`, `age-1`,
//!        `entered-in-error` rejection, `Group.member` proband-only enforcement, unauthorized
//!        extensions, duplicate keys, primitive extensions, dangling references, unique member IDs,
//!        and iterative 3-color DFS parent-graph cycle detection).
//!      - Projects the validated pedigree into a canonical flat-tuple R4 FHIR `Bundle` (1 optional
//!        `Group` header + `N` lean `FamilyMemberHistory` rows with zero `extension[]`, zero
//!        derived `note[]`, zero repeated dates/UCUM units, and 1-byte `TPK2` ordinals) so
//!        `shc2-fhir-engine`'s Hybrid-B columnar templates + Brotli-11/LZMA1 compress it tightly.
//!      - Hydrates back deterministically into the exact canonical HL7 FHIR R4 `Bundle`
//!        (`resource:0..N-1`, exact field order, derived `note[]`, and verified clinical displays).
//!   2. **Open-World Zero-Coercion Mode** (`Bundle.meta.profile` does NOT declare
//!      `shc2-genetic-pedigree-bundle`):
//!      - Zero closed-profile rejections, zero coercion, zero dropped entries, 100% lossless
//!        round-trip for arbitrary upstream HL7 Genomics Reporting / `FamilyMemberHistory` bundles!

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use shc2_fhir_engine::{EngineError, InvariantHook, JsonValue, Result};

use crate::tables::*;

pub const SHC2_PEDIGREE_BUNDLE_PROFILE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-bundle";
const EXT_PREFIX: &str = "https://lab.smarthealth.cards/StructureDefinition/";
const P_PATIENT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-patient";
const P_PRACTITIONER: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-practitioner";
const P_ORGANIZATION: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-organization";
const P_GROUP: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-group";
const P_CONDITION: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-condition";
const P_VARIANT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-variant";
const P_FMH: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-family-member-history";

const SNOMED_SYS: &str = "http://snomed.info/sct";
const LOINC_SYS: &str = "http://loinc.org";
const HGNC_SYS: &str = "http://www.genenames.org/geneId";
const ROLE_SYS: &str = "http://terminology.hl7.org/CodeSystem/v3-RoleCode";
const GENDER_SYS: &str = "http://hl7.org/fhir/administrative-gender";
const UCUM_SYS: &str = "http://unitsofmeasure.org";
const COND_CLIN_SYS: &str = "http://terminology.hl7.org/CodeSystem/condition-clinical";
const COND_VER_SYS: &str = "http://terminology.hl7.org/CodeSystem/condition-ver-status";
const OBS_CAT_SYS: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
const V2_0074_SYS: &str = "http://terminology.hl7.org/CodeSystem/v2-0074";

const MAX_MEMBERS: usize = 48;
const MAX_GIVEN: usize = 4;
const MAX_CONDITIONS: usize = 8;
const MAX_VARIANTS: usize = 4;
const MAX_CC_CODINGS: usize = 4;

const MIN_YEAR: u16 = 1850;
const MAX_YEAR: u16 = 2100;
const MIN_AGE_YEARS: u8 = 1;
const MAX_AGE_YEARS: u8 = 120;
const MAX_LIFE_SPAN: u16 = 130;

const MAX_COUNSELOR_LEN: usize = 128;
const MAX_CLINIC_LEN: usize = 128;
const MAX_INDICATION_LEN: usize = 240;
const MAX_ANCESTRY_LEN: usize = 240;
const MAX_MEMBER_ID_LEN: usize = 16;
const MAX_DISPLAY_LABEL_LEN: usize = 64;
const MAX_FAMILY_LEN: usize = 64;
const MAX_GIVEN_LEN: usize = 48;
const MAX_CUSTOM_LABEL_LEN: usize = 96;
const MAX_GENE_LEN: usize = 24;
const MAX_VARIANT_LEN: usize = 64;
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

fn jnum(n: u64) -> JsonValue {
    JsonValue::Number(n.to_string())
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

fn jage_full(years: u8) -> JsonValue {
    jobj(vec![
        ("value", jnum(years as u64)),
        ("unit", js("yr")),
        ("system", js(UCUM_SYS)),
        ("code", js("a")),
    ])
}

fn jext_int(suffix: &str, v: u64) -> JsonValue {
    jobj(vec![
        ("url", js(&format!("{EXT_PREFIX}{suffix}"))),
        ("valueInteger", jnum(v)),
    ])
}

fn jext_bool(suffix: &str, v: bool) -> JsonValue {
    jobj(vec![
        ("url", js(&format!("{EXT_PREFIX}{suffix}"))),
        ("valueBoolean", JsonValue::Bool(v)),
    ])
}

fn jext_str(suffix: &str, v: &str) -> JsonValue {
    jobj(vec![
        ("url", js(&format!("{EXT_PREFIX}{suffix}"))),
        ("valueString", js(v)),
    ])
}

fn jext_ref(suffix: &str, idx: usize) -> JsonValue {
    jobj(vec![
        ("url", js(&format!("{EXT_PREFIX}{suffix}"))),
        ("valueReference", jref(&format!("resource:{idx}"))),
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

fn is_closed_pedigree_bundle(bundle: &JsonValue) -> bool {
    bundle
        .get("meta")
        .and_then(|m| m.get("profile"))
        .and_then(|p| p.as_array())
        .is_some_and(|arr| {
            arr.iter()
                .any(|u| u.as_str() == Some(SHC2_PEDIGREE_BUNDLE_PROFILE))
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

#[derive(Clone, Debug)]
struct CustomCoding {
    system: Option<String>,
    code: Option<String>,
    display: Option<String>,
}

#[derive(Clone, Debug)]
struct CustomCc {
    codings: Vec<CustomCoding>,
    text: Option<String>,
}

impl CustomCc {
    fn summary(&self) -> &str {
        if let Some(t) = self.text.as_deref() {
            return t;
        }
        if let Some(c) = self.codings.first() {
            if let Some(d) = c.display.as_deref() {
                return d;
            }
            if let Some(code) = c.code.as_deref() {
                return code;
            }
            if let Some(sys) = c.system.as_deref() {
                return sys;
            }
        }
        "Custom"
    }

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
}

#[derive(Clone, Debug)]
enum RelationVal {
    BuiltIn(u8),
    Custom(CustomCc),
}

#[derive(Clone, Debug)]
enum ConditionCodeVal {
    BuiltIn { idx: u8, custom_label: Option<String> },
    OtherText(String),
    Custom(CustomCc),
}

#[derive(Clone, Debug)]
struct PedigreeCondition {
    code: ConditionCodeVal,
    onset_age: Option<u8>,
    contributed_to_death: bool,
    clinical_status: u8,
}

#[derive(Clone, Debug)]
enum GeneVal {
    BuiltIn(u8),
    Custom { symbol: String, hgnc: Option<String> },
}

#[derive(Clone, Debug)]
enum VariantStatusVal {
    BuiltIn(u8),
    Custom(CustomCc),
}

#[derive(Clone, Debug)]
struct GeneticVariant {
    gene: GeneVal,
    variant: Option<String>,
    status: VariantStatusVal,
}

#[derive(Clone, Debug)]
struct PedigreeMember {
    id: Option<String>,
    display_label: Option<String>,
    family: Option<String>,
    given: Vec<String>,
    sex: u8,
    vital_status: u8,
    fmh_status: u8,
    relation: RelationVal,
    birth_year: Option<u16>,
    age_years: Option<u8>,
    deceased_year: Option<u16>,
    mother_index: Option<u8>,
    father_index: Option<u8>,
    adopted: bool,
    twin_group: u8,
    monozygotic: bool,
    consang_partner_index: Option<u8>,
    conditions: Vec<PedigreeCondition>,
    variants: Vec<GeneticVariant>,
}

impl Default for PedigreeMember {
    fn default() -> Self {
        Self {
            id: None,
            display_label: None,
            family: None,
            given: Vec::new(),
            sex: 0,
            vital_status: VITAL_UNKNOWN,
            fmh_status: FMH_COMPLETED,
            relation: RelationVal::BuiltIn(REL_SELF),
            birth_year: None,
            age_years: None,
            deceased_year: None,
            mother_index: None,
            father_index: None,
            adopted: false,
            twin_group: 0,
            monozygotic: false,
            consang_partner_index: None,
            conditions: Vec::new(),
            variants: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Default)]
struct Pedigree {
    recorded_date: Option<String>,
    counselor_name: Option<String>,
    clinic_name: Option<String>,
    indication: Option<String>,
    ancestry_notes: Option<String>,
    members: Vec<PedigreeMember>,
}

// ---------------------------------------------------------------------------
// Strict Closed-Profile Validation & Parsing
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
                        "primitive extensions (_*) are forbidden in closed genetic-pedigree profile",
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
            "contained" | "text" | "implicitRules" | "language" | "modifierExtension"
        ) {
            return Err(EngineError::Malformed(
                "forbidden DomainResource field in closed genetic-pedigree profile",
            ));
        }
        if ks == "meta" {
            let Some(m_entries) = val.as_object() else {
                return Err(EngineError::Malformed("resource.meta must be an object"));
            };
            for (mk, mv) in m_entries {
                if mk != "profile" {
                    return Err(EngineError::Malformed(
                        "resource.meta only allows profile in closed genetic-pedigree profile",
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
                "unexpected field on closed genetic-pedigree resource",
            ));
        }
    }
    Ok(())
}

fn parse_digits_u32(b: &[u8]) -> Result<u32> {
    if b.is_empty() {
        return Err(EngineError::Malformed("expected numeric digits"));
    }
    let mut v = 0u32;
    for &c in b {
        if !c.is_ascii_digit() {
            return Err(EngineError::Malformed("expected ASCII digits"));
        }
        v = v.saturating_mul(10).saturating_add((c - b'0') as u32);
    }
    Ok(v)
}

fn is_valid_recorded_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let (Ok(y), Ok(mo), Ok(d)) = (
        parse_digits_u32(&b[0..4]),
        parse_digits_u32(&b[5..7]),
        parse_digits_u32(&b[8..10]),
    ) else {
        return false;
    };
    if !(1900..=2079).contains(&y) || !(1..=12).contains(&mo) || d == 0 {
        return false;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
    let max_d = match mo {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if leap { 29 } else { 28 },
        _ => return false,
    };
    d <= max_d
}

fn parse_year_str(s: &str) -> Result<u16> {
    let b = s.as_bytes();
    if b.len() != 4 {
        return Err(EngineError::Malformed("expected 4-digit YYYY year"));
    }
    let y = parse_digits_u32(b)? as u16;
    if !(MIN_YEAR..=MAX_YEAR).contains(&y) {
        return Err(EngineError::Malformed("year out of range (1850..=2100)"));
    }
    Ok(y)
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

fn as_u64_in_range(v: &JsonValue, min: u64, max: u64, msg: &'static str) -> Result<u64> {
    let n = v.as_exact_i64().ok_or(EngineError::Malformed(msg))?;
    if n < 0 {
        return Err(EngineError::Malformed(msg));
    }
    let u = n as u64;
    if u < min || u > max {
        return Err(EngineError::Malformed(msg));
    }
    Ok(u)
}

fn parse_age_quantity(v: &JsonValue) -> Result<u8> {
    check_allowed_keys(
        v,
        &["value", "unit", "system", "code"],
        "unexpected field in Age quantity",
    )?;
    let val_node = v
        .get("value")
        .ok_or(EngineError::Malformed("Age.value is required"))?;
    let val = as_u64_in_range(
        val_node,
        MIN_AGE_YEARS as u64,
        MAX_AGE_YEARS as u64,
        "Age.value out of range (1..=120)",
    )?;
    if req_str(v, "unit", 16)? != "yr" {
        return Err(EngineError::Malformed("Age.unit must be \"yr\""));
    }
    if req_str(v, "system", 64)? != UCUM_SYS {
        return Err(EngineError::Malformed("Age.system must be UCUM"));
    }
    if req_str(v, "code", 16)? != "a" {
        return Err(EngineError::Malformed("Age.code must be \"a\""));
    }
    Ok(val as u8)
}

fn parse_cc(v: &JsonValue, max_codings: usize, max_text: usize) -> Result<CustomCc> {
    check_allowed_keys(v, &["coding", "text"], "unexpected field in CodeableConcept")?;
    let mut codings: Vec<CustomCoding> = Vec::new();
    if let Some(cn) = v.get("coding") {
        let arr = cn
            .as_array()
            .ok_or(EngineError::Malformed("CodeableConcept.coding must be an array"))?;
        if arr.len() > max_codings {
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
    let text = opt_str(v, "text", max_text)?.map(String::from);
    if codings.is_empty() && text.is_none() {
        return Err(EngineError::Malformed(
            "CodeableConcept requires non-empty coding or text",
        ));
    }
    Ok(CustomCc { codings, text })
}

fn check_single_coding_cc(
    v: &JsonValue,
    expected_sys: &str,
    expected_code: &str,
    expected_disp: Option<&str>,
) -> Result<()> {
    let cc = parse_cc(v, 1, 128)?;
    if cc.text.is_some() || cc.codings.len() != 1 {
        return Err(EngineError::Malformed(
            "expected single-coding CodeableConcept without text",
        ));
    }
    let c = &cc.codings[0];
    if c.system.as_deref() != Some(expected_sys) || c.code.as_deref() != Some(expected_code) {
        return Err(EngineError::Malformed(
            "unexpected CodeableConcept system or code",
        ));
    }
    if let (Some(d), Some(ed)) = (c.display.as_deref(), expected_disp) {
        if d != ed {
            return Err(EngineError::Malformed("unexpected Coding.display"));
        }
    }
    Ok(())
}

fn parse_condition_code(v: &JsonValue) -> Result<ConditionCodeVal> {
    let cc = parse_cc(v, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    if cc.codings.len() == 1 {
        let c = &cc.codings[0];
        if c.system.as_deref() == Some(SNOMED_SYS) {
            if let Some(code_s) = c.code.as_deref() {
                if let Some(k) = lookup_condition_by_snomed(code_s) {
                    let spec = &CONDITIONS[k as usize];
                    let disp_ok = c.display.is_none() || c.display.as_deref() == Some(spec.snomed_display);
                    let text_fits = cc
                        .text
                        .as_deref()
                        .is_none_or(|t| t.len() <= MAX_CUSTOM_LABEL_LEN);
                    if disp_ok && text_fits {
                        return Ok(ConditionCodeVal::BuiltIn {
                            idx: k,
                            custom_label: cc.text,
                        });
                    }
                }
            }
        }
    }
    if cc.codings.is_empty() {
        if let Some(t) = cc.text.as_deref() {
            if t.len() <= MAX_CUSTOM_LABEL_LEN {
                return Ok(ConditionCodeVal::OtherText(String::from(t)));
            }
        }
    }
    Ok(ConditionCodeVal::Custom(cc))
}

fn parse_relation_cc(v: &JsonValue) -> Result<RelationVal> {
    let cc = parse_cc(v, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    if cc.codings.len() == 1 {
        let c = &cc.codings[0];
        if c.system.as_deref() == Some(ROLE_SYS) {
            if let Some(code_s) = c.code.as_deref() {
                if code_s == "ONESELF" {
                    return Err(EngineError::Malformed(
                        "FamilyMemberHistory cannot have relationship ONESELF",
                    ));
                }
                if cc.text.is_none() {
                    if let Some(r_idx) = lookup_relation_by_role_code(code_s) {
                        let spec = &RELATIONS[r_idx as usize];
                        if c.display.is_none() || c.display.as_deref() == Some(spec.role_display) {
                            return Ok(RelationVal::BuiltIn(r_idx));
                        }
                    }
                }
            }
        }
    }
    Ok(RelationVal::Custom(cc))
}

fn parse_variant_status_cc(v: &JsonValue) -> Result<VariantStatusVal> {
    let cc = parse_cc(v, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    if cc.codings.len() == 1 {
        let c = &cc.codings[0];
        if let (Some(sys), Some(code)) = (c.system.as_deref(), c.code.as_deref()) {
            if let Some(s_idx) = lookup_variant_status_by_coding(sys, code) {
                let spec = &VARIANT_STATUSES[s_idx as usize];
                let disp_ok = c.display.is_none() || c.display.as_deref() == Some(spec.display);
                let text_ok = cc.text.is_none()
                    || cc.text.as_deref() == Some(spec.slug)
                    || cc.text.as_deref() == Some(spec.display);
                if disp_ok && text_ok {
                    return Ok(VariantStatusVal::BuiltIn(s_idx));
                }
            }
        }
    }
    Ok(VariantStatusVal::Custom(cc))
}

fn resolve_ref(v: &JsonValue, ref_map: &BTreeMap<String, usize>) -> Result<usize> {
    check_allowed_keys(v, &["reference"], "Reference only allows reference field")?;
    let r = req_str(v, "reference", 128)?;
    ref_map
        .get(r)
        .copied()
        .ok_or(EngineError::Malformed("dangling internal Reference in Bundle"))
}

fn parse_ext_int(ext: &JsonValue, min: u64, max: u64) -> Result<u64> {
    check_allowed_keys(
        ext,
        &["url", "valueInteger"],
        "extension only allows url and valueInteger",
    )?;
    let vn = ext
        .get("valueInteger")
        .ok_or(EngineError::Malformed("extension missing valueInteger"))?;
    as_u64_in_range(vn, min, max, "extension valueInteger out of range")
}

fn parse_ext_bool(ext: &JsonValue) -> Result<bool> {
    check_allowed_keys(
        ext,
        &["url", "valueBoolean"],
        "extension only allows url and valueBoolean",
    )?;
    ext.get("valueBoolean")
        .and_then(|v| v.as_bool())
        .ok_or(EngineError::Malformed("extension missing valueBoolean"))
}

fn parse_ext_str<'a>(ext: &'a JsonValue, max_len: usize) -> Result<&'a str> {
    check_allowed_keys(
        ext,
        &["url", "valueString"],
        "extension only allows url and valueString",
    )?;
    req_str(ext, "valueString", max_len)
}

fn parse_ext_ref(ext: &JsonValue, ref_map: &BTreeMap<String, usize>) -> Result<usize> {
    check_allowed_keys(
        ext,
        &["url", "valueReference"],
        "extension only allows url and valueReference",
    )?;
    let rn = ext
        .get("valueReference")
        .ok_or(EngineError::Malformed("extension missing valueReference"))?;
    resolve_ref(rn, ref_map)
}

fn format_member_name(mem: &PedigreeMember) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for g in &mem.given {
        parts.push(g.as_str());
    }
    if let Some(f) = mem.family.as_deref() {
        parts.push(f);
    }
    parts.join(" ")
}

fn format_variant_note(var: &GeneticVariant) -> String {
    let mut out = String::from("Genetic finding: ");
    match &var.gene {
        GeneVal::BuiltIn(g_idx) => {
            let gs = &GENES[*g_idx as usize];
            out.push_str(gs.symbol);
            out.push_str(" (");
            out.push_str(gs.hgnc_id);
            out.push(')');
        }
        GeneVal::Custom { symbol, hgnc } => {
            out.push_str(symbol);
            if let Some(h) = hgnc.as_deref() {
                out.push_str(" (");
                out.push_str(h);
                out.push(')');
            }
        }
    }
    if let Some(v) = var.variant.as_deref() {
        out.push(' ');
        out.push_str(v);
    }
    out.push_str(" - ");
    match &var.status {
        VariantStatusVal::BuiltIn(s_idx) => out.push_str(VARIANT_STATUSES[*s_idx as usize].slug),
        VariantStatusVal::Custom(cc) => out.push_str(cc.summary()),
    }
    out
}

fn parse_fmh_variant_ext(ext: &JsonValue) -> Result<GeneticVariant> {
    check_allowed_keys(
        ext,
        &["url", "extension"],
        "pedigree-genetic-variant allows only url and extension",
    )?;
    let subs = ext
        .get("extension")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed(
            "pedigree-genetic-variant requires sub-extension array",
        ))?;
    if subs.is_empty() || subs.len() > 4 {
        return Err(EngineError::Malformed(
            "invalid pedigree-genetic-variant sub-extension count",
        ));
    }

    let mut gene_opt: Option<&str> = None;
    let mut hgnc_opt: Option<&str> = None;
    let mut variant_opt: Option<String> = None;
    let mut status_opt: Option<VariantStatusVal> = None;

    for sub in subs {
        let su = sub
            .get("url")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("variant sub-extension missing url"))?;
        match su {
            "gene" => {
                if gene_opt.is_some() {
                    return Err(EngineError::Malformed("duplicate gene sub-extension"));
                }
                gene_opt = Some(parse_ext_str(sub, MAX_GENE_LEN)?);
            }
            "hgnc" => {
                if hgnc_opt.is_some() {
                    return Err(EngineError::Malformed("duplicate hgnc sub-extension"));
                }
                hgnc_opt = Some(parse_ext_str(sub, MAX_GENE_LEN)?);
            }
            "variant" => {
                if variant_opt.is_some() {
                    return Err(EngineError::Malformed("duplicate variant sub-extension"));
                }
                variant_opt = Some(String::from(parse_ext_str(sub, MAX_VARIANT_LEN)?));
            }
            "status" => {
                if status_opt.is_some() {
                    return Err(EngineError::Malformed("duplicate status sub-extension"));
                }
                if sub.get("valueCode").is_some() {
                    check_allowed_keys(
                        sub,
                        &["url", "valueCode"],
                        "variant status valueCode sub-extension",
                    )?;
                    let cs = req_str(sub, "valueCode", 64)?;
                    let idx = lookup_variant_status(cs).ok_or(EngineError::Malformed(
                        "unknown pedigree-genetic-variant status valueCode",
                    ))?;
                    status_opt = Some(VariantStatusVal::BuiltIn(idx));
                } else if let Some(cc_node) = sub.get("valueCodeableConcept") {
                    check_allowed_keys(
                        sub,
                        &["url", "valueCodeableConcept"],
                        "variant status valueCodeableConcept sub-extension",
                    )?;
                    status_opt = Some(parse_variant_status_cc(cc_node)?);
                } else {
                    return Err(EngineError::Malformed(
                        "pedigree-genetic-variant status requires valueCode or valueCodeableConcept",
                    ));
                }
            }
            _ => {
                return Err(EngineError::Malformed(
                    "unknown sub-extension in pedigree-genetic-variant",
                ));
            }
        }
    }

    let gene_str = gene_opt.ok_or(EngineError::Malformed(
        "pedigree-genetic-variant requires gene",
    ))?;
    let status = status_opt.ok_or(EngineError::Malformed(
        "pedigree-genetic-variant requires status",
    ))?;

    let gene = if let Some(g_idx) = lookup_gene(gene_str) {
        if let Some(h) = hgnc_opt {
            if h != GENES[g_idx as usize].hgnc_id {
                return Err(EngineError::Malformed(
                    "pedigree-genetic-variant hgnc mismatches built-in gene",
                ));
            }
        }
        GeneVal::BuiltIn(g_idx)
    } else if let Some(h) = hgnc_opt {
        if lookup_gene_by_hgnc(h).is_some() {
            return Err(EngineError::Malformed(
                "built-in HGNC code must use its built-in gene symbol",
            ));
        }
        GeneVal::Custom {
            symbol: String::from(gene_str),
            hgnc: Some(String::from(h)),
        }
    } else {
        GeneVal::Custom {
            symbol: String::from(gene_str),
            hgnc: None,
        }
    };

    Ok(GeneticVariant {
        gene,
        variant: variant_opt,
        status,
    })
}

fn parse_proband_condition(
    res: &JsonValue,
    ref_map: &BTreeMap<String, usize>,
    pat_i: usize,
    recorded_date: Option<&str>,
) -> Result<PedigreeCondition> {
    check_resource_closed(
        res,
        &[
            "extension",
            "clinicalStatus",
            "verificationStatus",
            "code",
            "subject",
            "onsetAge",
            "recordedDate",
        ],
    )?;

    let mut contributed = false;
    if let Some(ext_node) = res.get("extension") {
        let exts = ext_node
            .as_array()
            .ok_or(EngineError::Malformed("Condition.extension must be an array"))?;
        if exts.len() != 1 {
            return Err(EngineError::Malformed("unexpected Condition.extension count"));
        }
        let ex = &exts[0];
        let url = ex
            .get("url")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("Condition.extension missing url"))?;
        if url.strip_prefix(EXT_PREFIX) != Some("pedigree-contributed-to-death") {
            return Err(EngineError::Malformed("unauthorized extension on Condition"));
        }
        contributed = parse_ext_bool(ex)?;
    }

    let cs_node = res
        .get("clinicalStatus")
        .ok_or(EngineError::Malformed("Condition.clinicalStatus is required"))?;
    let cs_cc = parse_cc(cs_node, 1, 64)?;
    if cs_cc.text.is_some() || cs_cc.codings.len() != 1 {
        return Err(EngineError::Malformed(
            "Condition.clinicalStatus must have 1 condition-clinical coding",
        ));
    }
    let cs_c = &cs_cc.codings[0];
    if cs_c.system.as_deref() != Some(COND_CLIN_SYS) {
        return Err(EngineError::Malformed(
            "Condition.clinicalStatus system must be condition-clinical",
        ));
    }
    let cs_code = cs_c
        .code
        .as_deref()
        .ok_or(EngineError::Malformed("Condition.clinicalStatus missing code"))?;
    let clinical_status = lookup_cond_clinical_status(cs_code)
        .ok_or(EngineError::Malformed("invalid Condition.clinicalStatus code"))?;
    if let Some(d) = cs_c.display.as_deref() {
        if COND_CLIN_DISPLAYS[clinical_status as usize] != d {
            return Err(EngineError::Malformed(
                "unexpected Condition.clinicalStatus display",
            ));
        }
    }

    let vs_node = res.get("verificationStatus").ok_or(EngineError::Malformed(
        "Condition.verificationStatus is required",
    ))?;
    check_single_coding_cc(vs_node, COND_VER_SYS, "confirmed", Some("Confirmed"))?;

    let subj = res
        .get("subject")
        .ok_or(EngineError::Malformed("Condition.subject is required"))?;
    if resolve_ref(subj, ref_map)? != pat_i {
        return Err(EngineError::Malformed(
            "Condition.subject must reference proband Patient",
        ));
    }

    match (opt_str(res, "recordedDate", 16)?, recorded_date) {
        (Some(rd), Some(ped_rd)) => {
            if !is_valid_recorded_date(rd) || rd != ped_rd {
                return Err(EngineError::Malformed(
                    "Condition.recordedDate must match pedigree recordedDate",
                ));
            }
        }
        (Some(_), None) => {
            return Err(EngineError::Malformed(
                "Condition.recordedDate present without pedigree recordedDate",
            ));
        }
        (None, Some(_)) => {
            return Err(EngineError::Malformed(
                "Condition.recordedDate is required when pedigree has recordedDate",
            ));
        }
        (None, None) => {}
    }

    let onset_age = match res.get("onsetAge") {
        Some(oa) => Some(parse_age_quantity(oa)?),
        None => None,
    };

    let code_node = res
        .get("code")
        .ok_or(EngineError::Malformed("Condition.code is required"))?;
    let code = parse_condition_code(code_node)?;

    Ok(PedigreeCondition {
        code,
        onset_age,
        contributed_to_death: contributed,
        clinical_status,
    })
}

fn parse_proband_variant(
    res: &JsonValue,
    ref_map: &BTreeMap<String, usize>,
    pat_i: usize,
    prac_idx: Option<usize>,
    recorded_date: Option<&str>,
) -> Result<GeneticVariant> {
    check_resource_closed(
        res,
        &[
            "status",
            "category",
            "code",
            "subject",
            "effectiveDateTime",
            "performer",
            "valueCodeableConcept",
            "component",
        ],
    )?;

    if req_str(res, "status", 16)? != "final" {
        return Err(EngineError::Malformed("Observation.status must be \"final\""));
    }

    let cats = res
        .get("category")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Observation.category is required"))?;
    if cats.len() != 2 {
        return Err(EngineError::Malformed(
            "Observation.category must contain laboratory and GE",
        ));
    }
    let mut has_lab = false;
    let mut has_ge = false;
    for cn in cats {
        if check_single_coding_cc(cn, OBS_CAT_SYS, "laboratory", Some("Laboratory")).is_ok() {
            if has_lab {
                return Err(EngineError::Malformed("duplicate laboratory category"));
            }
            has_lab = true;
        } else if check_single_coding_cc(cn, V2_0074_SYS, "GE", Some("Genetics")).is_ok() {
            if has_ge {
                return Err(EngineError::Malformed("duplicate GE category"));
            }
            has_ge = true;
        } else {
            return Err(EngineError::Malformed(
                "unexpected Observation.category coding",
            ));
        }
    }

    let code_node = res
        .get("code")
        .ok_or(EngineError::Malformed("Observation.code is required"))?;
    check_single_coding_cc(
        code_node,
        LOINC_SYS,
        "69548-6",
        Some("Genetic variant assessment"),
    )?;

    let subj = res
        .get("subject")
        .ok_or(EngineError::Malformed("Observation.subject is required"))?;
    if resolve_ref(subj, ref_map)? != pat_i {
        return Err(EngineError::Malformed(
            "Observation.subject must reference proband Patient",
        ));
    }

    match (opt_str(res, "effectiveDateTime", 16)?, recorded_date) {
        (Some(eff), Some(ped_rd)) => {
            if !is_valid_recorded_date(eff) || eff != ped_rd {
                return Err(EngineError::Malformed(
                    "Observation.effectiveDateTime must match pedigree recordedDate",
                ));
            }
        }
        (Some(_), None) => {
            return Err(EngineError::Malformed(
                "Observation.effectiveDateTime present without pedigree recordedDate",
            ));
        }
        (None, Some(_)) => {
            return Err(EngineError::Malformed(
                "Observation.effectiveDateTime is required when pedigree has recordedDate",
            ));
        }
        (None, None) => {}
    }

    if let Some(perf_node) = res.get("performer") {
        let perfs = perf_node
            .as_array()
            .ok_or(EngineError::Malformed("Observation.performer must be an array"))?;
        if perfs.len() != 1 {
            return Err(EngineError::Malformed(
                "Observation.performer must have length 1",
            ));
        }
        let pi = prac_idx.ok_or(EngineError::Malformed(
            "Observation.performer requires Practitioner entry",
        ))?;
        if resolve_ref(&perfs[0], ref_map)? != pi {
            return Err(EngineError::Malformed(
                "Observation.performer must reference Practitioner",
            ));
        }
    }

    let comps = res
        .get("component")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Observation.component is required"))?;
    if comps.len() < 2 || comps.len() > 3 {
        return Err(EngineError::Malformed(
            "Observation.component must contain 2 or 3 entries",
        ));
    }

    let mut gene_opt: Option<GeneVal> = None;
    let mut status_opt: Option<VariantStatusVal> = None;
    let mut variant_opt: Option<String> = None;

    for comp in comps {
        check_allowed_keys(
            comp,
            &["code", "valueCodeableConcept"],
            "unexpected field in Observation.component",
        )?;
        let cc_node = comp
            .get("code")
            .ok_or(EngineError::Malformed("component.code is required"))?;
        let vc_node = comp.get("valueCodeableConcept").ok_or(EngineError::Malformed(
            "component.valueCodeableConcept is required",
        ))?;

        if check_single_coding_cc(cc_node, LOINC_SYS, "48018-6", Some("Gene studied [ID]")).is_ok()
        {
            if gene_opt.is_some() {
                return Err(EngineError::Malformed("duplicate gene component 48018-6"));
            }
            let g_cc = parse_cc(vc_node, 1, MAX_CC_SYSTEM_LEN)?;
            if g_cc.codings.len() == 1 {
                let c = &g_cc.codings[0];
                if c.system.as_deref() != Some(HGNC_SYS) {
                    return Err(EngineError::Malformed("gene coding system must be HGNC"));
                }
                let hgnc_code = c
                    .code
                    .as_deref()
                    .ok_or(EngineError::Malformed("gene coding missing HGNC code"))?;
                if let Some(g_idx) = lookup_gene_by_hgnc(hgnc_code) {
                    let gs = &GENES[g_idx as usize];
                    if let Some(d) = c.display.as_deref() {
                        if d != gs.symbol {
                            return Err(EngineError::Malformed(
                                "gene coding display must match HGNC symbol",
                            ));
                        }
                    }
                    if let Some(t) = g_cc.text.as_deref() {
                        if t != gs.symbol {
                            return Err(EngineError::Malformed("gene text must match HGNC symbol"));
                        }
                    }
                    gene_opt = Some(GeneVal::BuiltIn(g_idx));
                } else {
                    validate_text(hgnc_code, MAX_GENE_LEN)?;
                    if let (Some(d), Some(t)) = (c.display.as_deref(), g_cc.text.as_deref()) {
                        if d != t {
                            return Err(EngineError::Malformed(
                                "custom gene display and text must match",
                            ));
                        }
                    }
                    let sym = c
                        .display
                        .as_deref()
                        .or(g_cc.text.as_deref())
                        .unwrap_or(hgnc_code);
                    validate_text(sym, MAX_GENE_LEN)?;
                    if lookup_gene(sym).is_some() {
                        return Err(EngineError::Malformed(
                            "built-in gene symbol must use built-in HGNC code",
                        ));
                    }
                    gene_opt = Some(GeneVal::Custom {
                        symbol: String::from(sym),
                        hgnc: Some(String::from(hgnc_code)),
                    });
                }
            } else if g_cc.codings.is_empty() {
                let t = g_cc
                    .text
                    .as_deref()
                    .ok_or(EngineError::Malformed("gene component requires text"))?;
                validate_text(t, MAX_GENE_LEN)?;
                if let Some(g_idx) = lookup_gene(t) {
                    gene_opt = Some(GeneVal::BuiltIn(g_idx));
                } else {
                    gene_opt = Some(GeneVal::Custom {
                        symbol: String::from(t),
                        hgnc: None,
                    });
                }
            } else {
                return Err(EngineError::Malformed(
                    "gene component allows at most 1 HGNC coding",
                ));
            }
        } else if check_single_coding_cc(
            cc_node,
            LOINC_SYS,
            "53037-8",
            Some("Genetic variation clinical significance [Imp]"),
        )
        .is_ok()
        {
            if status_opt.is_some() {
                return Err(EngineError::Malformed(
                    "duplicate clinical significance component 53037-8",
                ));
            }
            status_opt = Some(parse_variant_status_cc(vc_node)?);
        } else if check_single_coding_cc(
            cc_node,
            LOINC_SYS,
            "81252-9",
            Some("Discrete genetic variant"),
        )
        .is_ok()
        {
            if variant_opt.is_some() {
                return Err(EngineError::Malformed(
                    "duplicate discrete variant component 81252-9",
                ));
            }
            let v_cc = parse_cc(vc_node, 0, MAX_VARIANT_LEN)?;
            if !v_cc.codings.is_empty() {
                return Err(EngineError::Malformed(
                    "discrete variant component must be text-only",
                ));
            }
            let vt = v_cc
                .text
                .ok_or(EngineError::Malformed(
                    "discrete variant component requires text",
                ))?;
            variant_opt = Some(vt);
        } else {
            return Err(EngineError::Malformed(
                "unexpected Observation.component code",
            ));
        }
    }

    let gene = gene_opt.ok_or(EngineError::Malformed(
        "Observation requires gene component (48018-6)",
    ))?;
    let status = status_opt.ok_or(EngineError::Malformed(
        "Observation requires significance component (53037-8)",
    ))?;

    if let Some(val_cc) = res.get("valueCodeableConcept") {
        match &status {
            VariantStatusVal::Custom(_) => {
                return Err(EngineError::Malformed(
                    "Observation.valueCodeableConcept must be omitted for custom variant status escape",
                ));
            }
            VariantStatusVal::BuiltIn(s_idx) => {
                let st = &VARIANT_STATUSES[*s_idx as usize];
                check_single_coding_cc(
                    val_cc,
                    LOINC_SYS,
                    st.present_code,
                    Some(st.present_display),
                )?;
            }
        }
    }

    Ok(GeneticVariant {
        gene,
        variant: variant_opt,
        status,
    })
}

fn validate_pedigree_semantics(ped: &Pedigree) -> Result<()> {
    let n = ped.members.len();
    if n == 0 {
        return Err(EngineError::Malformed(
            "members array must contain at least 1 member (proband)",
        ));
    }
    if n > MAX_MEMBERS {
        return Err(EngineError::Limit("members array exceeds maximum of 48"));
    }

    let mut seen_ids: BTreeSet<&str> = BTreeSet::new();

    for (i, mem) in ped.members.iter().enumerate() {
        if i == 0 {
            if !matches!(mem.relation, RelationVal::BuiltIn(REL_SELF)) {
                return Err(EngineError::Malformed(
                    "members[0] (proband) must have relationToProband \"self\"",
                ));
            }
            if mem.fmh_status != FMH_COMPLETED {
                return Err(EngineError::Malformed(
                    "non-completed status is only valid on non-proband family members",
                ));
            }
        } else if matches!(mem.relation, RelationVal::BuiltIn(REL_SELF)) {
            return Err(EngineError::Malformed(
                "only members[0] (proband) may have relationToProband \"self\"",
            ));
        }

        if let Some(id_s) = mem.id.as_deref() {
            if !seen_ids.insert(id_s) {
                return Err(EngineError::Malformed("duplicate member id"));
            }
        }

        if let Some(dy) = mem.deceased_year {
            if mem.vital_status != VITAL_DECEASED {
                return Err(EngineError::Malformed(
                    "deceasedYear requires vitalStatus \"deceased\"",
                ));
            }
            if let Some(by) = mem.birth_year {
                if dy < by {
                    return Err(EngineError::Malformed(
                        "deceasedYear cannot precede birthYear",
                    ));
                }
                if dy - by > MAX_LIFE_SPAN {
                    return Err(EngineError::Malformed(
                        "deceasedYear - birthYear exceeds 130 years",
                    ));
                }
            }
        }

        if let Some(mi) = mem.mother_index {
            let m = mi as usize;
            if m >= n {
                return Err(EngineError::Malformed("motherIndex out of bounds"));
            }
            if m == i {
                return Err(EngineError::Malformed("member cannot be own mother"));
            }
        }
        if let Some(fi) = mem.father_index {
            let f = fi as usize;
            if f >= n {
                return Err(EngineError::Malformed("fatherIndex out of bounds"));
            }
            if f == i {
                return Err(EngineError::Malformed("member cannot be own father"));
            }
        }
        if let (Some(mi), Some(fi)) = (mem.mother_index, mem.father_index) {
            if mi == fi {
                return Err(EngineError::Malformed(
                    "motherIndex and fatherIndex must be distinct",
                ));
            }
        }
        if mem.twin_group > 7 {
            return Err(EngineError::Malformed("twinGroup out of range (1..=7)"));
        }
        if mem.twin_group == 0 && mem.monozygotic {
            return Err(EngineError::Malformed("monozygotic requires twinGroup"));
        }
        if let Some(ci) = mem.consang_partner_index {
            let c = ci as usize;
            if c >= n {
                return Err(EngineError::Malformed(
                    "consanguineousPartnerIndex out of bounds",
                ));
            }
            if c == i {
                return Err(EngineError::Malformed(
                    "member cannot be own consanguineous partner",
                ));
            }
        }

        if mem.conditions.len() > MAX_CONDITIONS {
            return Err(EngineError::Limit(
                "member conditions exceeds maximum of 8",
            ));
        }
        for cond in &mem.conditions {
            if let Some(oa) = cond.onset_age {
                if let Some(age) = mem.age_years {
                    if oa > age {
                        return Err(EngineError::Malformed(
                            "onsetAgeYears cannot exceed member ageYears",
                        ));
                    }
                }
            }
            if cond.contributed_to_death && mem.vital_status != VITAL_DECEASED {
                return Err(EngineError::Malformed(
                    "contributedToDeath requires vitalStatus \"deceased\"",
                ));
            }
            if i > 0 && cond.clinical_status != COND_CLIN_ACTIVE {
                return Err(EngineError::Malformed(
                    "Condition.clinicalStatus is only valid on proband Condition",
                ));
            }
        }
        if mem.variants.len() > MAX_VARIANTS {
            return Err(EngineError::Limit("member variants exceeds maximum of 4"));
        }
    }

    // Iterative 3-color DFS cycle check on parent DAG (0 = unvisited, 1 = visiting, 2 = done)
    let mut color = vec![0u8; n];
    let mut stack: Vec<(usize, u8)> = Vec::with_capacity(n);
    for start in 0..n {
        if color[start] != 0 {
            continue;
        }
        color[start] = 1;
        stack.push((start, 0));
        while let Some((u, phase)) = stack.last_mut() {
            let u_idx = *u;
            let mem = &ped.members[u_idx];
            let next_parent = if *phase == 0 {
                *phase = 1;
                mem.mother_index.map(|x| x as usize)
            } else if *phase == 1 {
                *phase = 2;
                mem.father_index.map(|x| x as usize)
            } else {
                color[u_idx] = 2;
                stack.pop();
                continue;
            };
            if let Some(p) = next_parent {
                if color[p] == 1 {
                    return Err(EngineError::Malformed(
                        "pedigree parent graph contains a cycle",
                    ));
                }
                if color[p] == 0 {
                    color[p] = 1;
                    stack.push((p, 0));
                }
            }
        }
    }

    Ok(())
}

fn parse_closed_pedigree_bundle(bundle: &JsonValue) -> Result<Pedigree> {
    check_no_dup_keys_and_prim_exts(bundle, 0)?;
    check_allowed_keys(
        bundle,
        &["resourceType", "meta", "type", "entry"],
        "unexpected top-level key in closed genetic-pedigree Bundle",
    )?;

    if bundle.get("type").and_then(|v| v.as_str()) != Some("collection") {
        return Err(EngineError::Malformed(
            "closed genetic-pedigree Bundle.type must be \"collection\"",
        ));
    }
    if let Some(meta) = bundle.get("meta") {
        let Some(m_entries) = meta.as_object() else {
            return Err(EngineError::Malformed("Bundle.meta must be an object"));
        };
        for (k, _) in m_entries {
            if k != "profile" {
                return Err(EngineError::Malformed(
                    "Bundle.meta only allows profile in closed genetic-pedigree profile",
                ));
            }
        }
        let profs = meta
            .get("profile")
            .and_then(|p| p.as_array())
            .ok_or(EngineError::Malformed("Bundle.meta.profile missing"))?;
        if profs.len() != 1 || profs[0].as_str() != Some(SHC2_PEDIGREE_BUNDLE_PROFILE) {
            return Err(EngineError::Malformed(
                "Bundle.meta.profile must declare only shc2-genetic-pedigree-bundle",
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

    let mut patient_idx: Option<usize> = None;
    let mut group_idx: Option<usize> = None;
    let mut prac_idx: Option<usize> = None;
    let mut org_idx: Option<usize> = None;
    let mut cond_idxs: Vec<usize> = Vec::new();
    let mut var_idxs: Vec<usize> = Vec::new();
    let mut fmh_idxs: Vec<usize> = Vec::new();

    for (ei, entry) in entries.iter().enumerate() {
        check_allowed_keys(
            entry,
            &["fullUrl", "resource"],
            "Bundle.entry only allows fullUrl and resource",
        )?;
        let fu = req_str(entry, "fullUrl", 128)?;
        if !full_urls.insert(String::from(fu)) {
            return Err(EngineError::Malformed("duplicate Bundle.entry.fullUrl"));
        }
        ref_map.insert(String::from(fu), ei);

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
                if patient_idx.is_some() {
                    return Err(EngineError::Malformed(
                        "Bundle must contain exactly one Patient",
                    ));
                }
                patient_idx = Some(ei);
            }
            "Group" => {
                if group_idx.is_some() {
                    return Err(EngineError::Malformed(
                        "Bundle must contain exactly one Group",
                    ));
                }
                group_idx = Some(ei);
            }
            "Practitioner" => {
                if prac_idx.is_some() {
                    return Err(EngineError::Malformed(
                        "Bundle allows at most one Practitioner",
                    ));
                }
                prac_idx = Some(ei);
            }
            "Organization" => {
                if org_idx.is_some() {
                    return Err(EngineError::Malformed(
                        "Bundle allows at most one Organization",
                    ));
                }
                org_idx = Some(ei);
            }
            "Condition" => {
                if cond_idxs.len() >= MAX_CONDITIONS {
                    return Err(EngineError::Limit(
                        "proband conditions exceeds maximum of 8",
                    ));
                }
                cond_idxs.push(ei);
            }
            "Observation" => {
                if var_idxs.len() >= MAX_VARIANTS {
                    return Err(EngineError::Limit("proband variants exceeds maximum of 4"));
                }
                var_idxs.push(ei);
            }
            "FamilyMemberHistory" => {
                if fmh_idxs.len() >= MAX_MEMBERS - 1 {
                    return Err(EngineError::Limit("members array exceeds maximum of 48"));
                }
                fmh_idxs.push(ei);
            }
            _ => {
                return Err(EngineError::Malformed(
                    "unsupported resourceType in genetic-pedigree Bundle",
                ));
            }
        }
    }

    let pat_i = patient_idx.ok_or(EngineError::Malformed("Bundle requires proband Patient"))?;
    let grp_i = group_idx.ok_or(EngineError::Malformed("Bundle requires pedigree Group"))?;
    let total_members = 1 + fmh_idxs.len();

    let mut ped = Pedigree::default();

    // 1. Optional Practitioner
    if let Some(pi) = prac_idx {
        let pnode = entries[pi]
            .get("resource")
            .ok_or(EngineError::Malformed("missing Practitioner"))?;
        check_resource_closed(pnode, &["name"])?;
        let names = pnode
            .get("name")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("Practitioner.name is required"))?;
        if names.len() != 1 {
            return Err(EngineError::Malformed(
                "Practitioner.name must have length 1",
            ));
        }
        check_allowed_keys(
            &names[0],
            &["text"],
            "Practitioner.name only allows text",
        )?;
        ped.counselor_name = Some(String::from(req_str(
            &names[0],
            "text",
            MAX_COUNSELOR_LEN,
        )?));
    }

    // 2. Optional Organization
    if let Some(oi) = org_idx {
        let onode = entries[oi]
            .get("resource")
            .ok_or(EngineError::Malformed("missing Organization"))?;
        check_resource_closed(onode, &["name"])?;
        ped.clinic_name = Some(String::from(req_str(onode, "name", MAX_CLINIC_LEN)?));
    }

    // 3. Family Pedigree Group
    {
        let gnode = entries[grp_i]
            .get("resource")
            .ok_or(EngineError::Malformed("missing Group"))?;
        check_resource_closed(
            gnode,
            &[
                "extension",
                "type",
                "actual",
                "name",
                "quantity",
                "managingEntity",
                "member",
            ],
        )?;
        if req_str(gnode, "type", 16)? != "person" {
            return Err(EngineError::Malformed("Group.type must be \"person\""));
        }
        if gnode.get("actual").and_then(|v| v.as_bool()) != Some(true) {
            return Err(EngineError::Malformed("Group.actual must be true"));
        }
        if req_str(gnode, "name", 64)? != "Family Pedigree" {
            return Err(EngineError::Malformed(
                "Group.name must be \"Family Pedigree\"",
            ));
        }
        let qty = gnode
            .get("quantity")
            .and_then(|v| v.as_exact_i64())
            .ok_or(EngineError::Malformed("Group.quantity is required"))?;
        if qty != total_members as i64 {
            return Err(EngineError::Malformed(
                "Group.quantity must equal total pedigree member count",
            ));
        }

        let gmembers = gnode
            .get("member")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("Group.member is required"))?;
        if gmembers.len() != 1 {
            return Err(EngineError::Malformed(
                "Group.member must contain exactly 1 entry referencing the proband Patient",
            ));
        }
        check_allowed_keys(&gmembers[0], &["entity"], "Group.member only allows entity")?;
        let ent = gmembers[0]
            .get("entity")
            .ok_or(EngineError::Malformed("Group.member.entity is required"))?;
        if resolve_ref(ent, &ref_map)? != pat_i {
            return Err(EngineError::Malformed(
                "Group.member.entity must reference the proband Patient (not FamilyMemberHistory)",
            ));
        }

        let expected_me = org_idx.or(prac_idx);
        if let Some(me) = gnode.get("managingEntity") {
            let target = resolve_ref(me, &ref_map)?;
            if Some(target) != expected_me {
                return Err(EngineError::Malformed(
                    "Group.managingEntity must reference Organization (or Practitioner when no Organization)",
                ));
            }
        } else if org_idx.is_some() {
            return Err(EngineError::Malformed(
                "Group.managingEntity is required when Organization is present",
            ));
        }

        let gexts = gnode
            .get("extension")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("Group.extension is required"))?;
        let mut has_proband_ext = false;
        let mut has_counselor_ext = false;
        for ex in gexts {
            let url = ex
                .get("url")
                .and_then(|v| v.as_str())
                .ok_or(EngineError::Malformed("Group.extension missing url"))?;
            let suffix = url
                .strip_prefix(EXT_PREFIX)
                .ok_or(EngineError::Malformed("unauthorized Group.extension"))?;
            match suffix {
                "pedigree-recorded-date" => {
                    if ped.recorded_date.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate pedigree-recorded-date extension",
                        ));
                    }
                    check_allowed_keys(
                        ex,
                        &["url", "valueDate"],
                        "pedigree-recorded-date only allows url and valueDate",
                    )?;
                    let ds = req_str(ex, "valueDate", 16)?;
                    if !is_valid_recorded_date(ds) {
                        return Err(EngineError::Malformed("invalid pedigree-recorded-date"));
                    }
                    ped.recorded_date = Some(String::from(ds));
                }
                "pedigree-proband" => {
                    if has_proband_ext {
                        return Err(EngineError::Malformed(
                            "duplicate pedigree-proband extension",
                        ));
                    }
                    if parse_ext_ref(ex, &ref_map)? != pat_i {
                        return Err(EngineError::Malformed(
                            "pedigree-proband must reference Patient",
                        ));
                    }
                    has_proband_ext = true;
                }
                "pedigree-counselor" => {
                    if has_counselor_ext {
                        return Err(EngineError::Malformed(
                            "duplicate pedigree-counselor extension",
                        ));
                    }
                    let pi = prac_idx.ok_or(EngineError::Malformed(
                        "pedigree-counselor requires Practitioner entry",
                    ))?;
                    if parse_ext_ref(ex, &ref_map)? != pi {
                        return Err(EngineError::Malformed(
                            "pedigree-counselor must reference Practitioner",
                        ));
                    }
                    has_counselor_ext = true;
                }
                "pedigree-indication" => {
                    if ped.indication.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate pedigree-indication extension",
                        ));
                    }
                    ped.indication = Some(String::from(parse_ext_str(ex, MAX_INDICATION_LEN)?));
                }
                "pedigree-ancestry-notes" => {
                    if ped.ancestry_notes.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate pedigree-ancestry-notes extension",
                        ));
                    }
                    ped.ancestry_notes = Some(String::from(parse_ext_str(ex, MAX_ANCESTRY_LEN)?));
                }
                _ => return Err(EngineError::Malformed("unauthorized extension on Group")),
            }
        }
        if !has_proband_ext {
            return Err(EngineError::Malformed(
                "Group requires pedigree-proband extension",
            ));
        }
        if prac_idx.is_some() && !has_counselor_ext {
            return Err(EngineError::Malformed(
                "Group requires pedigree-counselor when Practitioner is present",
            ));
        }
    }

    let mut slots: Vec<Option<PedigreeMember>> = vec![None; total_members];

    // 4. Proband Patient -> slots[0]
    {
        let pnode = entries[pat_i]
            .get("resource")
            .ok_or(EngineError::Malformed("missing Patient"))?;
        check_resource_closed(
            pnode,
            &[
                "extension",
                "name",
                "gender",
                "birthDate",
                "deceasedBoolean",
                "deceasedDateTime",
            ],
        )?;
        let mut proband = PedigreeMember::default();
        proband.relation = RelationVal::BuiltIn(REL_SELF);
        proband.fmh_status = FMH_COMPLETED;

        let pexts = pnode
            .get("extension")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("Patient.extension is required"))?;
        let mut has_idx = false;
        let mut has_adopted = false;
        let mut has_twin = false;
        let mut has_mono = false;

        for ex in pexts {
            let url = ex
                .get("url")
                .and_then(|v| v.as_str())
                .ok_or(EngineError::Malformed("Patient.extension missing url"))?;
            let suffix = url
                .strip_prefix(EXT_PREFIX)
                .ok_or(EngineError::Malformed("unauthorized Patient.extension"))?;
            match suffix {
                "pedigree-member-index" => {
                    if has_idx {
                        return Err(EngineError::Malformed("duplicate pedigree-member-index"));
                    }
                    if parse_ext_int(ex, 0, 0)? != 0 {
                        return Err(EngineError::Malformed(
                            "Patient pedigree-member-index must be 0",
                        ));
                    }
                    has_idx = true;
                }
                "pedigree-mother-index" => {
                    if proband.mother_index.is_some() {
                        return Err(EngineError::Malformed("duplicate pedigree-mother-index"));
                    }
                    proband.mother_index =
                        Some(parse_ext_int(ex, 0, (MAX_MEMBERS - 1) as u64)? as u8);
                }
                "pedigree-father-index" => {
                    if proband.father_index.is_some() {
                        return Err(EngineError::Malformed("duplicate pedigree-father-index"));
                    }
                    proband.father_index =
                        Some(parse_ext_int(ex, 0, (MAX_MEMBERS - 1) as u64)? as u8);
                }
                "pedigree-adopted" => {
                    if has_adopted {
                        return Err(EngineError::Malformed("duplicate pedigree-adopted"));
                    }
                    proband.adopted = parse_ext_bool(ex)?;
                    has_adopted = true;
                }
                "pedigree-twin-group" => {
                    if has_twin {
                        return Err(EngineError::Malformed("duplicate pedigree-twin-group"));
                    }
                    proband.twin_group = parse_ext_int(ex, 1, 7)? as u8;
                    has_twin = true;
                }
                "pedigree-monozygotic" => {
                    if has_mono {
                        return Err(EngineError::Malformed("duplicate pedigree-monozygotic"));
                    }
                    proband.monozygotic = parse_ext_bool(ex)?;
                    has_mono = true;
                }
                "pedigree-consanguineous-partner-index" => {
                    if proband.consang_partner_index.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate pedigree-consanguineous-partner-index",
                        ));
                    }
                    proband.consang_partner_index =
                        Some(parse_ext_int(ex, 0, (MAX_MEMBERS - 1) as u64)? as u8);
                }
                "pedigree-member-id" => {
                    if proband.id.is_some() {
                        return Err(EngineError::Malformed("duplicate pedigree-member-id"));
                    }
                    proband.id = Some(String::from(parse_ext_str(ex, MAX_MEMBER_ID_LEN)?));
                }
                "pedigree-display-label" => {
                    if proband.display_label.is_some() {
                        return Err(EngineError::Malformed("duplicate pedigree-display-label"));
                    }
                    proband.display_label =
                        Some(String::from(parse_ext_str(ex, MAX_DISPLAY_LABEL_LEN)?));
                }
                "pedigree-age-years" => {
                    if proband.age_years.is_some() {
                        return Err(EngineError::Malformed("duplicate pedigree-age-years"));
                    }
                    check_allowed_keys(
                        ex,
                        &["url", "valueQuantity"],
                        "pedigree-age-years requires valueQuantity",
                    )?;
                    let qn = ex
                        .get("valueQuantity")
                        .ok_or(EngineError::Malformed(
                            "pedigree-age-years requires valueQuantity",
                        ))?;
                    proband.age_years = Some(parse_age_quantity(qn)?);
                }
                _ => return Err(EngineError::Malformed("unauthorized extension on Patient")),
            }
        }
        if !has_idx {
            return Err(EngineError::Malformed(
                "Patient requires pedigree-member-index extension",
            ));
        }

        if let Some(names_node) = pnode.get("name") {
            let names = names_node
                .as_array()
                .ok_or(EngineError::Malformed("Patient.name must be an array"))?;
            if names.len() != 1 {
                return Err(EngineError::Malformed("Patient.name must have length 1"));
            }
            check_allowed_keys(
                &names[0],
                &["family", "given"],
                "Patient.name only allows family and given",
            )?;
            if let Some(fam) = opt_str(&names[0], "family", MAX_FAMILY_LEN)? {
                proband.family = Some(String::from(fam));
            }
            if let Some(g_node) = names[0].get("given") {
                let g_arr = g_node
                    .as_array()
                    .ok_or(EngineError::Malformed("Patient.name.given must be an array"))?;
                if g_arr.is_empty() {
                    return Err(EngineError::Malformed(
                        "Patient.name.given must not be empty",
                    ));
                }
                if g_arr.len() > MAX_GIVEN {
                    return Err(EngineError::Limit(
                        "Patient.name.given exceeds maximum of 4",
                    ));
                }
                for gv in g_arr {
                    let gs = gv.as_str().ok_or(EngineError::Malformed(
                        "Patient.name.given entries must be strings",
                    ))?;
                    validate_text(gs, MAX_GIVEN_LEN)?;
                    proband.given.push(String::from(gs));
                }
            }
            if proband.family.is_none() && proband.given.is_empty() {
                return Err(EngineError::Malformed(
                    "Patient.name requires family and/or given",
                ));
            }
        }

        let gender_s = req_str(pnode, "gender", 16)?;
        proband.sex =
            lookup_sex(gender_s).ok_or(EngineError::Malformed("invalid Patient.gender"))?;

        if let Some(bd) = opt_str(pnode, "birthDate", 16)? {
            proband.birth_year = Some(parse_year_str(bd)?);
        }

        let has_dec_bool = pnode.get("deceasedBoolean").is_some();
        let has_dec_dt = pnode.get("deceasedDateTime").is_some();
        if has_dec_bool && has_dec_dt {
            return Err(EngineError::Malformed(
                "Patient cannot have both deceasedBoolean and deceasedDateTime",
            ));
        }
        if has_dec_bool {
            let db = pnode
                .get("deceasedBoolean")
                .and_then(|v| v.as_bool())
                .ok_or(EngineError::Malformed(
                    "Patient.deceasedBoolean must be a boolean",
                ))?;
            proband.vital_status = if db { VITAL_DECEASED } else { VITAL_LIVING };
        } else if let Some(ddt) = opt_str(pnode, "deceasedDateTime", 16)? {
            proband.vital_status = VITAL_DECEASED;
            proband.deceased_year = Some(parse_year_str(ddt)?);
        } else {
            proband.vital_status = VITAL_UNKNOWN;
        }

        for &c_ei in &cond_idxs {
            let cnode = entries[c_ei]
                .get("resource")
                .ok_or(EngineError::Malformed("missing Condition"))?;
            proband.conditions.push(parse_proband_condition(
                cnode,
                &ref_map,
                pat_i,
                ped.recorded_date.as_deref(),
            )?);
        }

        for &v_ei in &var_idxs {
            let vnode = entries[v_ei]
                .get("resource")
                .ok_or(EngineError::Malformed("missing Observation"))?;
            proband.variants.push(parse_proband_variant(
                vnode,
                &ref_map,
                pat_i,
                prac_idx,
                ped.recorded_date.as_deref(),
            )?);
        }

        slots[0] = Some(proband);
    }

    // 5. Non-proband FamilyMemberHistory entries -> slots[1..total_members]
    for &f_ei in &fmh_idxs {
        let fnode = entries[f_ei]
            .get("resource")
            .ok_or(EngineError::Malformed("missing FamilyMemberHistory"))?;
        check_resource_closed(
            fnode,
            &[
                "extension",
                "status",
                "patient",
                "date",
                "name",
                "relationship",
                "sex",
                "bornString",
                "ageAge",
                "deceasedBoolean",
                "deceasedAge",
                "deceasedDate",
                "note",
                "condition",
            ],
        )?;

        let mut mem = PedigreeMember::default();

        let st_str = req_str(fnode, "status", 24)?;
        mem.fmh_status = lookup_fmh_status(st_str).ok_or(EngineError::Malformed(
            "invalid or disallowed FamilyMemberHistory.status",
        ))?;

        let pat_ref = fnode
            .get("patient")
            .ok_or(EngineError::Malformed("FamilyMemberHistory.patient is required"))?;
        if resolve_ref(pat_ref, &ref_map)? != pat_i {
            return Err(EngineError::Malformed(
                "FamilyMemberHistory.patient must reference proband Patient",
            ));
        }

        match (opt_str(fnode, "date", 16)?, ped.recorded_date.as_deref()) {
            (Some(ds), Some(ped_rd)) => {
                if !is_valid_recorded_date(ds) || ds != ped_rd {
                    return Err(EngineError::Malformed(
                        "FamilyMemberHistory.date must match pedigree recordedDate",
                    ));
                }
            }
            (Some(_), None) => {
                return Err(EngineError::Malformed(
                    "FamilyMemberHistory.date present without pedigree recordedDate",
                ));
            }
            (None, Some(_)) => {
                return Err(EngineError::Malformed(
                    "FamilyMemberHistory.date is required when pedigree has recordedDate",
                ));
            }
            (None, None) => {}
        }

        let rel_node = fnode.get("relationship").ok_or(EngineError::Malformed(
            "FamilyMemberHistory.relationship is required",
        ))?;
        mem.relation = parse_relation_cc(rel_node)?;

        let sex_node = fnode
            .get("sex")
            .ok_or(EngineError::Malformed("FamilyMemberHistory.sex is required"))?;
        let sex_cc = parse_cc(sex_node, 1, 64)?;
        if sex_cc.text.is_some() || sex_cc.codings.len() != 1 {
            return Err(EngineError::Malformed(
                "FamilyMemberHistory.sex must have 1 administrative-gender coding",
            ));
        }
        let sc = &sex_cc.codings[0];
        if sc.system.as_deref() != Some(GENDER_SYS) {
            return Err(EngineError::Malformed(
                "FamilyMemberHistory.sex system must be administrative-gender",
            ));
        }
        let sex_code_str = sc
            .code
            .as_deref()
            .ok_or(EngineError::Malformed("FamilyMemberHistory.sex missing code"))?;
        let sex_idx = lookup_sex(sex_code_str)
            .ok_or(EngineError::Malformed("invalid FamilyMemberHistory.sex"))?;
        if let Some(d) = sc.display.as_deref() {
            if SEX_DISPLAYS[sex_idx as usize] != d {
                return Err(EngineError::Malformed(
                    "unexpected FamilyMemberHistory.sex display",
                ));
            }
        }
        mem.sex = sex_idx;

        if let Some(bs) = opt_str(fnode, "bornString", 16)? {
            mem.birth_year = Some(parse_year_str(bs)?);
        }

        let fexts = fnode
            .get("extension")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed(
                "FamilyMemberHistory.extension is required",
            ))?;
        let mut member_idx_opt: Option<usize> = None;
        let mut has_adopted = false;
        let mut has_twin = false;
        let mut has_mono = false;
        let mut age_ext_val: Option<u8> = None;
        let mut dec_yr_ext_val: Option<u16> = None;

        for ex in fexts {
            let url = ex
                .get("url")
                .and_then(|v| v.as_str())
                .ok_or(EngineError::Malformed(
                    "FamilyMemberHistory.extension missing url",
                ))?;
            let suffix = url.strip_prefix(EXT_PREFIX).ok_or(EngineError::Malformed(
                "unauthorized FamilyMemberHistory.extension",
            ))?;
            match suffix {
                "pedigree-member-index" => {
                    if member_idx_opt.is_some() {
                        return Err(EngineError::Malformed("duplicate pedigree-member-index"));
                    }
                    let idx = parse_ext_int(ex, 1, (total_members - 1) as u64)? as usize;
                    if slots[idx].is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate pedigree-member-index across members",
                        ));
                    }
                    member_idx_opt = Some(idx);
                }
                "pedigree-mother-index" => {
                    if mem.mother_index.is_some() {
                        return Err(EngineError::Malformed("duplicate pedigree-mother-index"));
                    }
                    mem.mother_index =
                        Some(parse_ext_int(ex, 0, (MAX_MEMBERS - 1) as u64)? as u8);
                }
                "pedigree-father-index" => {
                    if mem.father_index.is_some() {
                        return Err(EngineError::Malformed("duplicate pedigree-father-index"));
                    }
                    mem.father_index =
                        Some(parse_ext_int(ex, 0, (MAX_MEMBERS - 1) as u64)? as u8);
                }
                "pedigree-adopted" => {
                    if has_adopted {
                        return Err(EngineError::Malformed("duplicate pedigree-adopted"));
                    }
                    mem.adopted = parse_ext_bool(ex)?;
                    has_adopted = true;
                }
                "pedigree-twin-group" => {
                    if has_twin {
                        return Err(EngineError::Malformed("duplicate pedigree-twin-group"));
                    }
                    mem.twin_group = parse_ext_int(ex, 1, 7)? as u8;
                    has_twin = true;
                }
                "pedigree-monozygotic" => {
                    if has_mono {
                        return Err(EngineError::Malformed("duplicate pedigree-monozygotic"));
                    }
                    mem.monozygotic = parse_ext_bool(ex)?;
                    has_mono = true;
                }
                "pedigree-consanguineous-partner-index" => {
                    if mem.consang_partner_index.is_some() {
                        return Err(EngineError::Malformed(
                            "duplicate pedigree-consanguineous-partner-index",
                        ));
                    }
                    mem.consang_partner_index =
                        Some(parse_ext_int(ex, 0, (MAX_MEMBERS - 1) as u64)? as u8);
                }
                "pedigree-member-id" => {
                    if mem.id.is_some() {
                        return Err(EngineError::Malformed("duplicate pedigree-member-id"));
                    }
                    mem.id = Some(String::from(parse_ext_str(ex, MAX_MEMBER_ID_LEN)?));
                }
                "pedigree-display-label" => {
                    if mem.display_label.is_some() {
                        return Err(EngineError::Malformed("duplicate pedigree-display-label"));
                    }
                    mem.display_label =
                        Some(String::from(parse_ext_str(ex, MAX_DISPLAY_LABEL_LEN)?));
                }
                "pedigree-person-family" => {
                    if mem.family.is_some() {
                        return Err(EngineError::Malformed("duplicate pedigree-person-family"));
                    }
                    mem.family = Some(String::from(parse_ext_str(ex, MAX_FAMILY_LEN)?));
                }
                "pedigree-person-given" => {
                    if mem.given.len() >= MAX_GIVEN {
                        return Err(EngineError::Limit(
                            "pedigree-person-given exceeds maximum of 4",
                        ));
                    }
                    mem.given
                        .push(String::from(parse_ext_str(ex, MAX_GIVEN_LEN)?));
                }
                "pedigree-age-years" => {
                    if age_ext_val.is_some() {
                        return Err(EngineError::Malformed("duplicate pedigree-age-years"));
                    }
                    check_allowed_keys(
                        ex,
                        &["url", "valueQuantity"],
                        "pedigree-age-years requires valueQuantity",
                    )?;
                    let qn = ex
                        .get("valueQuantity")
                        .ok_or(EngineError::Malformed(
                            "pedigree-age-years requires valueQuantity",
                        ))?;
                    age_ext_val = Some(parse_age_quantity(qn)?);
                }
                "pedigree-deceased-year" => {
                    if dec_yr_ext_val.is_some() {
                        return Err(EngineError::Malformed("duplicate pedigree-deceased-year"));
                    }
                    dec_yr_ext_val =
                        Some(parse_ext_int(ex, MIN_YEAR as u64, MAX_YEAR as u64)? as u16);
                }
                "pedigree-genetic-variant" => {
                    if mem.variants.len() >= MAX_VARIANTS {
                        return Err(EngineError::Limit("member variants exceeds maximum of 4"));
                    }
                    mem.variants.push(parse_fmh_variant_ext(ex)?);
                }
                _ => {
                    return Err(EngineError::Malformed(
                        "unauthorized extension on FamilyMemberHistory",
                    ));
                }
            }
        }
        let member_idx = member_idx_opt.ok_or(EngineError::Malformed(
            "FamilyMemberHistory requires pedigree-member-index",
        ))?;

        // Enforce FHIR R4 fhs-1 (`age.empty() or born.empty()`) and vital status rules
        let age_age_node = fnode.get("ageAge");
        if mem.birth_year.is_some() && age_age_node.is_some() {
            return Err(EngineError::Malformed(
                "FHIR R4 fhs-1 violation: FamilyMemberHistory cannot have both bornString and ageAge",
            ));
        }
        if age_age_node.is_some() && age_ext_val.is_some() {
            return Err(EngineError::Malformed(
                "FamilyMemberHistory cannot have both ageAge and pedigree-age-years",
            ));
        }

        let dec_bool_node = fnode.get("deceasedBoolean");
        let dec_age_node = fnode.get("deceasedAge");
        let dec_date_node = fnode.get("deceasedDate");
        let dec_count = (dec_bool_node.is_some() as u8)
            + (dec_age_node.is_some() as u8)
            + (dec_date_node.is_some() as u8);
        if dec_count > 1 {
            return Err(EngineError::Malformed(
                "FamilyMemberHistory allows at most one deceased[x] choice",
            ));
        }

        if let Some(dbn) = dec_bool_node {
            let db = dbn.as_bool().ok_or(EngineError::Malformed(
                "FamilyMemberHistory.deceasedBoolean must be a boolean",
            ))?;
            if !db {
                mem.vital_status = VITAL_LIVING;
                if dec_yr_ext_val.is_some() {
                    return Err(EngineError::Malformed(
                        "pedigree-deceased-year not allowed for living member",
                    ));
                }
                if let Some(an) = age_age_node {
                    mem.age_years = Some(parse_age_quantity(an)?);
                } else if let Some(av) = age_ext_val {
                    if mem.birth_year.is_none() {
                        return Err(EngineError::Malformed(
                            "pedigree-age-years on FamilyMemberHistory requires bornString (otherwise use ageAge)",
                        ));
                    }
                    mem.age_years = Some(av);
                }
            } else {
                mem.vital_status = VITAL_DECEASED;
                if age_age_node.is_some() || age_ext_val.is_some() || dec_yr_ext_val.is_some() {
                    return Err(EngineError::Malformed(
                        "deceasedBoolean=true cannot be combined with ageAge, pedigree-age-years, or pedigree-deceased-year",
                    ));
                }
            }
        } else if let Some(dan) = dec_age_node {
            mem.vital_status = VITAL_DECEASED;
            if age_age_node.is_some() || age_ext_val.is_some() {
                return Err(EngineError::Malformed(
                    "deceasedAge cannot be combined with ageAge or pedigree-age-years",
                ));
            }
            mem.age_years = Some(parse_age_quantity(dan)?);
            mem.deceased_year = dec_yr_ext_val;
        } else if let Some(ddn) = dec_date_node {
            mem.vital_status = VITAL_DECEASED;
            if age_age_node.is_some() || age_ext_val.is_some() || dec_yr_ext_val.is_some() {
                return Err(EngineError::Malformed(
                    "deceasedDate cannot be combined with ageAge, pedigree-age-years, or pedigree-deceased-year",
                ));
            }
            let dds = ddn
                .as_str()
                .ok_or(EngineError::Malformed("deceasedDate must be a string"))?;
            mem.deceased_year = Some(parse_year_str(dds)?);
        } else {
            mem.vital_status = VITAL_UNKNOWN;
            if dec_yr_ext_val.is_some() {
                return Err(EngineError::Malformed(
                    "pedigree-deceased-year requires deceasedAge",
                ));
            }
            if let Some(an) = age_age_node {
                mem.age_years = Some(parse_age_quantity(an)?);
            } else if let Some(av) = age_ext_val {
                if mem.birth_year.is_none() {
                    return Err(EngineError::Malformed(
                        "pedigree-age-years on FamilyMemberHistory requires bornString (otherwise use ageAge)",
                    ));
                }
                mem.age_years = Some(av);
            }
        }

        // Validate optional name consistency
        if let Some(name_str) = opt_str(fnode, "name", 256)? {
            if let Some(dl) = mem.display_label.as_deref() {
                if name_str != dl {
                    return Err(EngineError::Malformed(
                        "FamilyMemberHistory.name must match pedigree-display-label",
                    ));
                }
            } else if mem.family.is_some() || !mem.given.is_empty() {
                if name_str != format_member_name(&mem) {
                    return Err(EngineError::Malformed(
                        "FamilyMemberHistory.name must match pedigree-person-given + pedigree-person-family",
                    ));
                }
            } else {
                validate_text(name_str, MAX_DISPLAY_LABEL_LEN)?;
                mem.display_label = Some(String::from(name_str));
            }
        }

        // Validate optional note[] (must match derived genetic finding notes)
        if let Some(note_node) = fnode.get("note") {
            let notes = note_node
                .as_array()
                .ok_or(EngineError::Malformed("FamilyMemberHistory.note must be an array"))?;
            if notes.len() != mem.variants.len() {
                return Err(EngineError::Malformed(
                    "FamilyMemberHistory.note must correspond 1-to-1 with pedigree-genetic-variant extensions",
                ));
            }
            for (ni, nn) in notes.iter().enumerate() {
                check_allowed_keys(nn, &["text"], "FamilyMemberHistory.note only allows text")?;
                let nt = req_str(nn, "text", 512)?;
                if nt != format_variant_note(&mem.variants[ni]) {
                    return Err(EngineError::Malformed(
                        "FamilyMemberHistory.note text must match pedigree-genetic-variant finding",
                    ));
                }
            }
        }

        // Parse optional condition[]
        if let Some(cond_node) = fnode.get("condition") {
            let conds = cond_node.as_array().ok_or(EngineError::Malformed(
                "FamilyMemberHistory.condition must be an array",
            ))?;
            if conds.is_empty() {
                return Err(EngineError::Malformed(
                    "FamilyMemberHistory.condition must not be empty",
                ));
            }
            if conds.len() > MAX_CONDITIONS {
                return Err(EngineError::Limit(
                    "member conditions exceeds maximum of 8",
                ));
            }
            for cn in conds {
                check_allowed_keys(
                    cn,
                    &["code", "contributedToDeath", "onsetAge"],
                    "unexpected field in FamilyMemberHistory.condition",
                )?;
                let code_node = cn.get("code").ok_or(EngineError::Malformed(
                    "FamilyMemberHistory.condition.code is required",
                ))?;
                let code = parse_condition_code(code_node)?;
                let contributed = match cn.get("contributedToDeath") {
                    Some(v) => v.as_bool().ok_or(EngineError::Malformed(
                        "contributedToDeath must be a boolean",
                    ))?,
                    None => false,
                };
                let onset_age = match cn.get("onsetAge") {
                    Some(oa) => Some(parse_age_quantity(oa)?),
                    None => None,
                };
                mem.conditions.push(PedigreeCondition {
                    code,
                    onset_age,
                    contributed_to_death: contributed,
                    clinical_status: COND_CLIN_ACTIVE,
                });
            }
        }

        slots[member_idx] = Some(mem);
    }

    for slot in slots {
        let mem = slot.ok_or(EngineError::Malformed(
            "non-contiguous pedigree-member-index values",
        ))?;
        ped.members.push(mem);
    }

    validate_pedigree_semantics(&ped)?;
    Ok(ped)
}

// ---------------------------------------------------------------------------
// Canonical Flat-Tuple FHIR Projection (`strip`: Pedigree -> Lean R4 Bundle)
// ---------------------------------------------------------------------------

fn encode_graph_note(mem: &PedigreeMember) -> Option<String> {
    let mut s = String::new();
    match (mem.mother_index, mem.father_index) {
        (Some(m), Some(f)) => {
            s.push_str(&m.to_string());
            s.push(',');
            s.push_str(&f.to_string());
        }
        (Some(m), None) => {
            s.push_str(&m.to_string());
        }
        (None, Some(f)) => {
            s.push(',');
            s.push_str(&f.to_string());
        }
        (None, None) => {}
    }
    let mut extra = String::new();
    if mem.adopted {
        extra.push('a');
    }
    if mem.twin_group > 0 {
        if !extra.is_empty() {
            extra.push(',');
        }
        extra.push('t');
        extra.push((b'0' + mem.twin_group) as char);
        if mem.monozygotic {
            extra.push('m');
        }
    }
    if let Some(c) = mem.consang_partner_index {
        if !extra.is_empty() {
            extra.push(',');
        }
        extra.push('c');
        extra.push_str(&c.to_string());
    }
    if !extra.is_empty() {
        s.push(';');
        s.push_str(&extra);
    }
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn decode_graph_note(s: &str, mem: &mut PedigreeMember) -> Result<()> {
    let (parents_part, extra_part) = match s.split_once(';') {
        Some((p, e)) => (p, Some(e)),
        None => (s, None),
    };
    if !parents_part.is_empty() {
        match parents_part.split_once(',') {
            Some((m_str, f_str)) => {
                if !m_str.is_empty() {
                    mem.mother_index = Some(
                        m_str
                            .parse::<u8>()
                            .map_err(|_| EngineError::Malformed("invalid mother index"))?,
                    );
                }
                if !f_str.is_empty() {
                    mem.father_index = Some(
                        f_str
                            .parse::<u8>()
                            .map_err(|_| EngineError::Malformed("invalid father index"))?,
                    );
                }
            }
            None => {
                mem.mother_index = Some(
                    parents_part
                        .parse::<u8>()
                        .map_err(|_| EngineError::Malformed("invalid mother index"))?,
                );
            }
        }
    }
    if let Some(ep) = extra_part {
        for tok in ep.split(',') {
            if tok == "a" {
                mem.adopted = true;
            } else if let Some(rest) = tok.strip_prefix('t') {
                let (num_s, mono) = match rest.strip_suffix('m') {
                    Some(n) => (n, true),
                    None => (rest, false),
                };
                mem.twin_group = num_s
                    .parse::<u8>()
                    .map_err(|_| EngineError::Malformed("invalid twin group"))?;
                mem.monozygotic = mono;
            } else if let Some(rest) = tok.strip_prefix('c') {
                mem.consang_partner_index = Some(
                    rest.parse::<u8>()
                        .map_err(|_| EngineError::Malformed("invalid consang partner index"))?,
                );
            } else {
                return Err(EngineError::Malformed("unknown graph note token"));
            }
        }
    }
    Ok(())
}

fn default_sex_for_relation(rel_idx: u8) -> Option<u8> {
    match rel_idx {
        // female: mother, sister, daughter, maternal/paternal grandmother, maternal/paternal aunt, niece, half-sister
        1 | 3 | 5 | 7 | 9 | 11 | 13 | 17 | 19 => Some(0),
        // male: father, brother, son, maternal/paternal grandfather, maternal/paternal uncle, nephew, half-brother
        2 | 4 | 6 | 8 | 10 | 12 | 14 | 18 | 20 => Some(1),
        _ => None,
    }
}

fn recorded_year_of(recorded_date: Option<&str>) -> Option<u16> {
    recorded_date
        .filter(|d| d.len() >= 4)
        .and_then(|d| d[..4].parse::<u16>().ok())
}

fn pedigree_to_lean_bundle(ped: &Pedigree) -> JsonValue {
    let mut entries: Vec<JsonValue> = Vec::with_capacity(ped.members.len() + 1);
    let rec_year = recorded_year_of(ped.recorded_date.as_deref());
    let mut last_variant: Option<&str> = None;

    // Optional Entry 0: Lean Group header (only if any header metadata is present)
    if ped.counselor_name.is_some()
        || ped.clinic_name.is_some()
        || ped.indication.is_some()
        || ped.ancestry_notes.is_some()
    {
        let mut gf: Vec<(&str, JsonValue)> = vec![("resourceType", js("Group"))];
        if let Some(cn) = ped.counselor_name.as_deref() {
            gf.push(("name", js(cn)));
        }
        if let Some(cl) = ped.clinic_name.as_deref() {
            gf.push(("managingEntity", jobj(vec![("display", js(cl))])));
        }
        if let Some(ind) = ped.indication.as_deref() {
            gf.push(("code", jobj(vec![("text", js(ind))])));
        }
        if let Some(anc) = ped.ancestry_notes.as_deref() {
            gf.push((
                "characteristic",
                JsonValue::Array(vec![jobj(vec![("code", jobj(vec![("text", js(anc))]))])]),
            ));
        }
        entries.push(jobj(vec![("resource", jobj(gf))]));
    }

    // Flat-tuple member rows: 1 lean FamilyMemberHistory per member 0..N-1
    // (Hybrid-B templates columnarize automatically when N >= 4!)
    for (i, mem) in ped.members.iter().enumerate() {
        let mut mf: Vec<(&str, JsonValue)> = vec![("resourceType", js("FamilyMemberHistory"))];

        if let Some(id) = mem.id.as_deref() {
            mf.push(("id", js(id)));
        }
        if mem.fmh_status != FMH_COMPLETED {
            mf.push(("status", js(FMH_STATUS_NAMES[mem.fmh_status as usize])));
        }
        if i == 0 {
            if let Some(rd) = ped.recorded_date.as_deref() {
                mf.push(("date", js(rd)));
            }
        }
        if let Some(dl) = mem.display_label.as_deref() {
            let is_default = matches!(mem.relation, RelationVal::BuiltIn(r) if RELATIONS[r as usize].default_label == dl);
            if is_default {
                mf.push(("name", js("@")));
            } else if dl.starts_with('@') {
                mf.push(("name", js(&format!("@{dl}"))));
            } else {
                mf.push(("name", js(dl)));
            }
        }
        if mem.family.is_some() || !mem.given.is_empty() {
            let mut ids: Vec<JsonValue> = Vec::new();
            if let Some(f) = mem.family.as_deref() {
                ids.push(jobj(vec![("use", js("official")), ("value", js(f))]));
            }
            for g in &mem.given {
                ids.push(jobj(vec![("use", js("usual")), ("value", js(g))]));
            }
            mf.push(("identifier", JsonValue::Array(ids)));
        }
        let mut sex_implied = false;
        if i > 0 {
            match &mem.relation {
                RelationVal::BuiltIn(r) => {
                    if default_sex_for_relation(*r) == Some(mem.sex) {
                        sex_implied = true;
                    }
                    mf.push((
                        "relationship",
                        jobj(vec![(
                            "coding",
                            JsonValue::Array(vec![jobj(vec![
                                ("system", js(ROLE_SYS)),
                                ("code", js(RELATIONS[*r as usize].role_code)),
                            ])]),
                        )]),
                    ));
                }
                RelationVal::Custom(cc) => {
                    mf.push(("relationship", cc.to_json()));
                }
            }
        }
        if !sex_implied {
            mf.push((
                "sex",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jobj(vec![
                        ("system", js(GENDER_SYS)),
                        ("code", js(SEX_NAMES[mem.sex as usize])),
                    ])]),
                )]),
            ));
        }

        if let Some(by) = mem.birth_year {
            mf.push(("bornDate", js(&by.to_string())));
        }

        // Compact bijective vitalStatus + ageYears + deceasedYear mapping using native R4 fields
        match mem.vital_status {
            VITAL_LIVING => {
                let default_age = rec_year.zip(mem.birth_year).and_then(|(ry, by)| {
                    if ry > by && ry - by <= MAX_AGE_YEARS as u16 {
                        Some((ry - by) as u8)
                    } else {
                        None
                    }
                });
                match (default_age, mem.age_years) {
                    (Some(def_a), Some(age)) if age == def_a => {
                        // Implicit default: omit both ageAge and deceasedBoolean
                    }
                    (Some(_), None) => {
                        // Explicitly no age recorded despite (recordedYear, birthYear)
                        mf.push(("deceasedBoolean", JsonValue::Bool(false)));
                    }
                    (_, Some(age)) => {
                        mf.push(("ageAge", jobj(vec![("value", jnum(age as u64))])));
                    }
                    (None, None) => {}
                }
            }
            VITAL_UNKNOWN => {
                mf.push(("estimatedAge", JsonValue::Bool(true)));
                if let Some(age) = mem.age_years {
                    mf.push(("ageAge", jobj(vec![("value", jnum(age as u64))])));
                }
            }
            VITAL_DECEASED => match (mem.age_years, mem.deceased_year) {
                (Some(age), Some(dy)) => {
                    let matches_diff = mem.birth_year.is_some_and(|by| {
                        dy > by && dy - by <= MAX_AGE_YEARS as u16 && age == (dy - by) as u8
                    });
                    if !matches_diff {
                        mf.push(("ageAge", jobj(vec![("value", jnum(age as u64))])));
                    }
                    mf.push(("deceasedDate", js(&dy.to_string())));
                }
                (Some(age), None) => {
                    mf.push(("deceasedAge", jobj(vec![("value", jnum(age as u64))])));
                }
                (None, Some(dy)) => {
                    let has_diff = mem
                        .birth_year
                        .is_some_and(|by| dy > by && dy - by <= MAX_AGE_YEARS as u16);
                    if has_diff {
                        mf.push(("deceasedString", js(&dy.to_string())));
                    } else {
                        mf.push(("deceasedDate", js(&dy.to_string())));
                    }
                }
                (None, None) => {
                    mf.push(("deceasedBoolean", JsonValue::Bool(true)));
                }
            },
            _ => {}
        }

        if let Some(gn) = encode_graph_note(mem) {
            mf.push(("note", JsonValue::Array(vec![jobj(vec![("text", js(&gn))])])));
        }

        // Variants in reasonCode[] (each variant = 1 flat CodeableConcept; zero extensions!)
        if !mem.variants.is_empty() {
            let mut rcs: Vec<JsonValue> = Vec::with_capacity(mem.variants.len());
            for var in &mem.variants {
                let mut g_fields: Vec<(&str, JsonValue)> = Vec::new();
                match &var.gene {
                    GeneVal::BuiltIn(g_idx) => {
                        g_fields.push(("system", js(HGNC_SYS)));
                        g_fields.push(("code", js(GENES[*g_idx as usize].hgnc_id)));
                    }
                    GeneVal::Custom { symbol, hgnc } => {
                        if let Some(h) = hgnc.as_deref() {
                            g_fields.push(("system", js(HGNC_SYS)));
                            g_fields.push(("code", js(h)));
                        }
                        g_fields.push(("display", js(symbol)));
                    }
                }
                if let Some(vs) = var.variant.as_deref() {
                    if last_variant == Some(vs) {
                        g_fields.push(("userSelected", JsonValue::Bool(true)));
                    } else {
                        g_fields.push(("version", js(vs)));
                        last_variant = Some(vs);
                    }
                }
                let mut codings: Vec<JsonValue> = vec![jobj(g_fields)];
                let mut cc_fields: Vec<(&str, JsonValue)> = Vec::new();
                match &var.status {
                    VariantStatusVal::BuiltIn(s_idx) => {
                        let st = &VARIANT_STATUSES[*s_idx as usize];
                        codings.push(jobj(vec![
                            ("system", js(st.system)),
                            ("code", js(st.code)),
                        ]));
                        cc_fields.push(("coding", JsonValue::Array(codings)));
                    }
                    VariantStatusVal::Custom(scc) => {
                        for c in &scc.codings {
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
                            codings.push(jobj(cp));
                        }
                        cc_fields.push(("coding", JsonValue::Array(codings)));
                        if let Some(t) = &scc.text {
                            cc_fields.push(("text", js(t)));
                        }
                    }
                }
                rcs.push(jobj(cc_fields));
            }
            mf.push(("reasonCode", JsonValue::Array(rcs)));
        }

        // Conditions in condition[] (strip SNOMED display & UCUM Age boilerplate)
        if !mem.conditions.is_empty() {
            let mut conds_json: Vec<JsonValue> = Vec::with_capacity(mem.conditions.len());
            for cond in &mem.conditions {
                let mut cf: Vec<(&str, JsonValue)> = Vec::new();
                let code_val = match &cond.code {
                    ConditionCodeVal::BuiltIn { idx, custom_label } => {
                        let mut cp: Vec<(&str, JsonValue)> = vec![(
                            "coding",
                            JsonValue::Array(vec![jobj(vec![
                                ("system", js(SNOMED_SYS)),
                                ("code", js(CONDITIONS[*idx as usize].snomed_code)),
                            ])]),
                        )];
                        if let Some(lbl) = custom_label.as_deref() {
                            cp.push(("text", js(lbl)));
                        }
                        jobj(cp)
                    }
                    ConditionCodeVal::OtherText(t) => jobj(vec![("text", js(t))]),
                    ConditionCodeVal::Custom(cc) => cc.to_json(),
                };
                cf.push(("code", code_val));
                if cond.contributed_to_death {
                    cf.push(("contributedToDeath", JsonValue::Bool(true)));
                }
                if let Some(oa) = cond.onset_age {
                    cf.push(("onsetAge", jobj(vec![("value", jnum(oa as u64))])));
                }
                if i == 0 && cond.clinical_status != COND_CLIN_ACTIVE {
                    cf.push((
                        "outcome",
                        jobj(vec![(
                            "text",
                            js(COND_CLIN_CODES[cond.clinical_status as usize]),
                        )]),
                    ));
                }
                conds_json.push(jobj(cf));
            }
            mf.push(("condition", JsonValue::Array(conds_json)));
        }

        entries.push(jobj(vec![("resource", jobj(mf))]));
    }

    jobj(vec![
        ("resourceType", js("Bundle")),
        ("entry", JsonValue::Array(entries)),
    ])
}

// ---------------------------------------------------------------------------
// Lean Bundle -> Pedigree -> Exact Canonical HL7 FHIR R4 Bundle (`hydrate`)
// ---------------------------------------------------------------------------

fn lean_bundle_to_pedigree(lean: &JsonValue) -> Result<Pedigree> {
    let entries = lean
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("lean Bundle missing entry array"))?;
    if entries.is_empty() {
        return Err(EngineError::Malformed("lean Bundle entry array is empty"));
    }

    let mut ped = Pedigree::default();
    let mut start = 0usize;

    if entries[0]
        .get("resource")
        .and_then(|r| r.get("resourceType"))
        .and_then(|v| v.as_str())
        == Some("Group")
    {
        let g = entries[0]
            .get("resource")
            .ok_or(EngineError::Malformed("missing lean Group"))?;
        if let Some(cn) = g.get("name").and_then(|v| v.as_str()) {
            ped.counselor_name = Some(String::from(cn));
        }
        if let Some(cl) = g
            .get("managingEntity")
            .and_then(|m| m.get("display"))
            .and_then(|v| v.as_str())
        {
            ped.clinic_name = Some(String::from(cl));
        }
        if let Some(ind) = g
            .get("code")
            .and_then(|c| c.get("text"))
            .and_then(|v| v.as_str())
        {
            ped.indication = Some(String::from(ind));
        }
        if let Some(anc) = g
            .get("characteristic")
            .and_then(|c| c.as_array())
            .and_then(|a| a.first())
            .and_then(|c0| c0.get("code"))
            .and_then(|cd| cd.get("text"))
            .and_then(|v| v.as_str())
        {
            ped.ancestry_notes = Some(String::from(anc));
        }
        start = 1;
    }

    let member_entries = &entries[start..];
    if member_entries.is_empty() || member_entries.len() > MAX_MEMBERS {
        return Err(EngineError::Malformed(
            "invalid member count in lean pedigree Bundle",
        ));
    }

    let mut last_variant: Option<String> = None;

    for (i, entry) in member_entries.iter().enumerate() {
        let r = entry
            .get("resource")
            .ok_or(EngineError::Malformed("missing lean member resource"))?;
        if r.get("resourceType").and_then(|v| v.as_str()) != Some("FamilyMemberHistory") {
            return Err(EngineError::Malformed(
                "expected FamilyMemberHistory row in lean pedigree Bundle",
            ));
        }
        let mut mem = PedigreeMember::default();

        if let Some(id) = r.get("id").and_then(|v| v.as_str()) {
            mem.id = Some(String::from(id));
        }
        if let Some(st) = r.get("status").and_then(|v| v.as_str()) {
            mem.fmh_status = lookup_fmh_status(st)
                .ok_or(EngineError::Malformed("invalid lean fmh_status"))?;
        }
        if i == 0 {
            if let Some(rd) = r.get("date").and_then(|v| v.as_str()) {
                if !is_valid_recorded_date(rd) {
                    return Err(EngineError::Malformed("invalid lean recordedDate"));
                }
                ped.recorded_date = Some(String::from(rd));
            }
            mem.relation = RelationVal::BuiltIn(REL_SELF);
        } else {
            let rel_node = r
                .get("relationship")
                .ok_or(EngineError::Malformed("lean member missing relationship"))?;
            mem.relation = parse_relation_cc(rel_node)?;
        }

        if let Some(nm) = r.get("name").and_then(|v| v.as_str()) {
            if nm == "@" {
                match &mem.relation {
                    RelationVal::BuiltIn(r_idx) => {
                        mem.display_label =
                            Some(String::from(RELATIONS[*r_idx as usize].default_label));
                    }
                    RelationVal::Custom(_) => {
                        return Err(EngineError::Malformed(
                            "default label marker invalid for custom relationship",
                        ));
                    }
                }
            } else if let Some(rest) = nm.strip_prefix("@@") {
                mem.display_label = Some(format!("@{rest}"));
            } else {
                mem.display_label = Some(String::from(nm));
            }
        }

        if let Some(ids) = r.get("identifier").and_then(|v| v.as_array()) {
            for id_obj in ids {
                let u = id_obj.get("use").and_then(|v| v.as_str());
                let val = id_obj
                    .get("value")
                    .and_then(|v| v.as_str())
                    .ok_or(EngineError::Malformed("lean name identifier missing value"))?;
                if u == Some("official") {
                    mem.family = Some(String::from(val));
                } else {
                    mem.given.push(String::from(val));
                }
            }
        }

        if let Some(sex_code) = r
            .get("sex")
            .and_then(|s| s.get("coding"))
            .and_then(|c| c.as_array())
            .and_then(|a| a.first())
            .and_then(|c0| c0.get("code"))
            .and_then(|v| v.as_str())
        {
            mem.sex = lookup_sex(sex_code).ok_or(EngineError::Malformed("invalid lean sex"))?;
        } else if let RelationVal::BuiltIn(r_idx) = mem.relation {
            mem.sex = default_sex_for_relation(r_idx)
                .ok_or(EngineError::Malformed("lean member missing sex"))?;
        } else {
            return Err(EngineError::Malformed("lean member missing sex"));
        }

        if let Some(by_s) = r.get("bornDate").and_then(|v| v.as_str()) {
            mem.birth_year = Some(parse_year_str(by_s)?);
        }

        let age_val = r
            .get("ageAge")
            .and_then(|a| a.get("value"))
            .map(|v| as_u64_in_range(v, MIN_AGE_YEARS as u64, MAX_AGE_YEARS as u64, "invalid age"))
            .transpose()?
            .map(|x| x as u8);
        let dec_age_val = r
            .get("deceasedAge")
            .and_then(|a| a.get("value"))
            .map(|v| as_u64_in_range(v, MIN_AGE_YEARS as u64, MAX_AGE_YEARS as u64, "invalid age"))
            .transpose()?
            .map(|x| x as u8);
        let dec_date_val = r
            .get("deceasedDate")
            .and_then(|v| v.as_str())
            .map(parse_year_str)
            .transpose()?;
        let dec_str_val = r
            .get("deceasedString")
            .and_then(|v| v.as_str())
            .map(parse_year_str)
            .transpose()?;
        let dec_bool_opt = r.get("deceasedBoolean").and_then(|v| v.as_bool());
        let is_unknown = r.get("estimatedAge").and_then(|v| v.as_bool()) == Some(true);

        if let Some(dy) = dec_str_val {
            mem.vital_status = VITAL_DECEASED;
            mem.deceased_year = Some(dy);
            mem.age_years = None;
        } else if dec_bool_opt == Some(true) || dec_age_val.is_some() || dec_date_val.is_some() {
            mem.vital_status = VITAL_DECEASED;
            mem.deceased_year = dec_date_val;
            if let Some(a) = dec_age_val.or(age_val) {
                mem.age_years = Some(a);
            } else if let (Some(dy), Some(by)) = (dec_date_val, mem.birth_year) {
                if dy > by && dy - by <= MAX_AGE_YEARS as u16 {
                    mem.age_years = Some((dy - by) as u8);
                }
            }
        } else if is_unknown {
            mem.vital_status = VITAL_UNKNOWN;
            mem.age_years = age_val;
        } else {
            mem.vital_status = VITAL_LIVING;
            if let Some(a) = age_val {
                mem.age_years = Some(a);
            } else if dec_bool_opt == Some(false) {
                mem.age_years = None;
            } else if let (Some(ry), Some(by)) =
                (recorded_year_of(ped.recorded_date.as_deref()), mem.birth_year)
            {
                if ry > by && ry - by <= MAX_AGE_YEARS as u16 {
                    mem.age_years = Some((ry - by) as u8);
                }
            }
        }

        if let Some(gn) = r
            .get("note")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|n0| n0.get("text"))
            .and_then(|v| v.as_str())
        {
            decode_graph_note(gn, &mut mem)?;
        }

        if let Some(rcs) = r.get("reasonCode").and_then(|v| v.as_array()) {
            for rc in rcs {
                let codings = rc
                    .get("coding")
                    .and_then(|v| v.as_array())
                    .ok_or(EngineError::Malformed("lean variant missing coding"))?;
                if codings.is_empty() {
                    return Err(EngineError::Malformed("lean variant coding empty"));
                }
                let g0 = &codings[0];
                let variant = if g0.get("userSelected").and_then(|v| v.as_bool()) == Some(true) {
                    Some(
                        last_variant
                            .clone()
                            .ok_or(EngineError::Malformed("variant reuse without prior variant"))?,
                    )
                } else if let Some(vs) = g0.get("version").and_then(|v| v.as_str()) {
                    last_variant = Some(String::from(vs));
                    Some(String::from(vs))
                } else {
                    None
                };
                let g_sys = g0.get("system").and_then(|v| v.as_str());
                let g_code = g0.get("code").and_then(|v| v.as_str());
                let g_disp = g0.get("display").and_then(|v| v.as_str());

                let gene = if g_sys == Some(HGNC_SYS) {
                    if let Some(code_s) = g_code {
                        if let Some(g_idx) = lookup_gene_by_hgnc(code_s) {
                            GeneVal::BuiltIn(g_idx)
                        } else {
                            let sym = g_disp.ok_or(EngineError::Malformed(
                                "custom HGNC gene missing display",
                            ))?;
                            GeneVal::Custom {
                                symbol: String::from(sym),
                                hgnc: Some(String::from(code_s)),
                            }
                        }
                    } else {
                        return Err(EngineError::Malformed("HGNC gene coding missing code"));
                    }
                } else {
                    let sym = g_disp.ok_or(EngineError::Malformed("custom gene missing symbol"))?;
                    GeneVal::Custom {
                        symbol: String::from(sym),
                        hgnc: None,
                    }
                };

                let rc_text = rc.get("text").and_then(|v| v.as_str()).map(String::from);
                let st_codings = &codings[1..];
                let status = if rc_text.is_none() && st_codings.len() == 1 {
                    let s0 = &st_codings[0];
                    if s0.get("display").is_none() {
                        if let (Some(sys), Some(code)) = (
                            s0.get("system").and_then(|v| v.as_str()),
                            s0.get("code").and_then(|v| v.as_str()),
                        ) {
                            if let Some(s_idx) = lookup_variant_status_by_coding(sys, code) {
                                VariantStatusVal::BuiltIn(s_idx)
                            } else {
                                VariantStatusVal::Custom(CustomCc {
                                    codings: vec![CustomCoding {
                                        system: Some(String::from(sys)),
                                        code: Some(String::from(code)),
                                        display: None,
                                    }],
                                    text: None,
                                })
                            }
                        } else {
                            let mut cs = Vec::new();
                            cs.push(CustomCoding {
                                system: s0.get("system").and_then(|v| v.as_str()).map(String::from),
                                code: s0.get("code").and_then(|v| v.as_str()).map(String::from),
                                display: None,
                            });
                            VariantStatusVal::Custom(CustomCc {
                                codings: cs,
                                text: None,
                            })
                        }
                    } else {
                        VariantStatusVal::Custom(CustomCc {
                            codings: vec![CustomCoding {
                                system: s0.get("system").and_then(|v| v.as_str()).map(String::from),
                                code: s0.get("code").and_then(|v| v.as_str()).map(String::from),
                                display: s0
                                    .get("display")
                                    .and_then(|v| v.as_str())
                                    .map(String::from),
                            }],
                            text: None,
                        })
                    }
                } else {
                    let mut cs: Vec<CustomCoding> = Vec::with_capacity(st_codings.len());
                    for sc in st_codings {
                        cs.push(CustomCoding {
                            system: sc.get("system").and_then(|v| v.as_str()).map(String::from),
                            code: sc.get("code").and_then(|v| v.as_str()).map(String::from),
                            display: sc.get("display").and_then(|v| v.as_str()).map(String::from),
                        });
                    }
                    VariantStatusVal::Custom(CustomCc {
                        codings: cs,
                        text: rc_text,
                    })
                };

                mem.variants.push(GeneticVariant {
                    gene,
                    variant,
                    status,
                });
            }
        }

        if let Some(conds) = r.get("condition").and_then(|v| v.as_array()) {
            for cn in conds {
                let code_node = cn
                    .get("code")
                    .ok_or(EngineError::Malformed("lean condition missing code"))?;
                let code = parse_condition_code(code_node)?;
                let contributed =
                    cn.get("contributedToDeath").and_then(|v| v.as_bool()) == Some(true);
                let onset_age = cn
                    .get("onsetAge")
                    .and_then(|oa| oa.get("value"))
                    .map(|v| {
                        as_u64_in_range(
                            v,
                            MIN_AGE_YEARS as u64,
                            MAX_AGE_YEARS as u64,
                            "invalid onsetAge",
                        )
                    })
                    .transpose()?
                    .map(|x| x as u8);
                let clinical_status = match cn
                    .get("outcome")
                    .and_then(|o| o.get("text"))
                    .and_then(|v| v.as_str())
                {
                    Some(cs) => lookup_cond_clinical_status(cs)
                        .ok_or(EngineError::Malformed("invalid lean clinicalStatus"))?,
                    None => COND_CLIN_ACTIVE,
                };
                mem.conditions.push(PedigreeCondition {
                    code,
                    onset_age,
                    contributed_to_death: contributed,
                    clinical_status,
                });
            }
        }

        ped.members.push(mem);
    }

    validate_pedigree_semantics(&ped)?;
    Ok(ped)
}

// ---------------------------------------------------------------------------
// Canonical HL7 FHIR R4 Bundle Emitter (Exact Canonical Key Order)
// ---------------------------------------------------------------------------

fn emit_condition_code(code: &ConditionCodeVal) -> JsonValue {
    match code {
        ConditionCodeVal::BuiltIn { idx, custom_label } => {
            let spec = &CONDITIONS[*idx as usize];
            let mut pairs: Vec<(&str, JsonValue)> = vec![(
                "coding",
                JsonValue::Array(vec![jobj(vec![
                    ("system", js(SNOMED_SYS)),
                    ("code", js(spec.snomed_code)),
                    ("display", js(spec.snomed_display)),
                ])]),
            )];
            if let Some(lbl) = custom_label.as_deref() {
                pairs.push(("text", js(lbl)));
            }
            jobj(pairs)
        }
        ConditionCodeVal::OtherText(t) => jobj(vec![("text", js(t))]),
        ConditionCodeVal::Custom(cc) => cc.to_json(),
    }
}

fn push_graph_extensions(exts: &mut Vec<JsonValue>, idx: usize, mem: &PedigreeMember) {
    exts.push(jext_int("pedigree-member-index", idx as u64));
    if let Some(m) = mem.mother_index {
        exts.push(jext_int("pedigree-mother-index", m as u64));
    }
    if let Some(f) = mem.father_index {
        exts.push(jext_int("pedigree-father-index", f as u64));
    }
    if mem.adopted {
        exts.push(jext_bool("pedigree-adopted", true));
    }
    if mem.twin_group > 0 {
        exts.push(jext_int("pedigree-twin-group", mem.twin_group as u64));
        if mem.monozygotic {
            exts.push(jext_bool("pedigree-monozygotic", true));
        }
    }
    if let Some(c) = mem.consang_partner_index {
        exts.push(jext_int("pedigree-consanguineous-partner-index", c as u64));
    }
}

fn emit_canonical_pedigree_bundle(ped: &Pedigree) -> Result<JsonValue> {
    let proband = ped
        .members
        .first()
        .ok_or(EngineError::Malformed("missing proband"))?;

    let mut next_idx = 1usize;
    let prac_idx = if ped.counselor_name.is_some() {
        let idx = next_idx;
        next_idx += 1;
        Some(idx)
    } else {
        None
    };
    let org_idx = if ped.clinic_name.is_some() {
        let idx = next_idx;
        next_idx += 1;
        Some(idx)
    } else {
        None
    };
    let group_idx = next_idx;
    next_idx += 1;

    let proband_cond_base = next_idx;
    next_idx += proband.conditions.len();
    let proband_var_base = next_idx;
    next_idx += proband.variants.len();
    let fmh_base = next_idx;

    let mut entries: Vec<JsonValue> = Vec::new();

    // 1. Proband Patient (resource:0)
    {
        let mut exts: Vec<JsonValue> = Vec::new();
        push_graph_extensions(&mut exts, 0, proband);
        if let Some(id) = proband.id.as_deref() {
            exts.push(jext_str("pedigree-member-id", id));
        }
        if let Some(dl) = proband.display_label.as_deref() {
            exts.push(jext_str("pedigree-display-label", dl));
        }
        if let Some(age) = proband.age_years {
            exts.push(jobj(vec![
                ("url", js(&format!("{EXT_PREFIX}pedigree-age-years"))),
                ("valueQuantity", jage_full(age)),
            ]));
        }

        let mut pf: Vec<(&str, JsonValue)> = vec![
            ("resourceType", js("Patient")),
            ("id", js("0")),
            ("meta", jmeta(P_PATIENT)),
            ("extension", JsonValue::Array(exts)),
        ];

        if proband.family.is_some() || !proband.given.is_empty() {
            let mut nf: Vec<(&str, JsonValue)> = Vec::new();
            if let Some(fam) = proband.family.as_deref() {
                nf.push(("family", js(fam)));
            }
            if !proband.given.is_empty() {
                nf.push((
                    "given",
                    JsonValue::Array(proband.given.iter().map(|g| js(g)).collect()),
                ));
            }
            pf.push(("name", JsonValue::Array(vec![jobj(nf)])));
        }

        pf.push(("gender", js(SEX_NAMES[proband.sex as usize])));

        if let Some(by) = proband.birth_year {
            pf.push(("birthDate", js(&by.to_string())));
        }

        if proband.vital_status == VITAL_LIVING {
            pf.push(("deceasedBoolean", JsonValue::Bool(false)));
        } else if proband.vital_status == VITAL_DECEASED {
            if let Some(dy) = proband.deceased_year {
                pf.push(("deceasedDateTime", js(&dy.to_string())));
            } else {
                pf.push(("deceasedBoolean", JsonValue::Bool(true)));
            }
        }

        entries.push(jobj(vec![
            ("fullUrl", js("resource:0")),
            ("resource", jobj(pf)),
        ]));
    }

    // 2. Optional Practitioner
    if let (Some(pi), Some(cn)) = (prac_idx, ped.counselor_name.as_deref()) {
        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{pi}"))),
            (
                "resource",
                jobj(vec![
                    ("resourceType", js("Practitioner")),
                    ("id", js("counselor")),
                    ("meta", jmeta(P_PRACTITIONER)),
                    ("name", JsonValue::Array(vec![jobj(vec![("text", js(cn))])])),
                ]),
            ),
        ]));
    }

    // 3. Optional Organization
    if let (Some(oi), Some(cl)) = (org_idx, ped.clinic_name.as_deref()) {
        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{oi}"))),
            (
                "resource",
                jobj(vec![
                    ("resourceType", js("Organization")),
                    ("id", js("clinic")),
                    ("meta", jmeta(P_ORGANIZATION)),
                    ("name", js(cl)),
                ]),
            ),
        ]));
    }

    // 4. Family Pedigree Group
    {
        let mut gexts: Vec<JsonValue> = Vec::new();
        if let Some(rd) = ped.recorded_date.as_deref() {
            gexts.push(jobj(vec![
                ("url", js(&format!("{EXT_PREFIX}pedigree-recorded-date"))),
                ("valueDate", js(rd)),
            ]));
        }
        gexts.push(jext_ref("pedigree-proband", 0));
        if let Some(pi) = prac_idx {
            gexts.push(jext_ref("pedigree-counselor", pi));
        }
        if let Some(ind) = ped.indication.as_deref() {
            gexts.push(jext_str("pedigree-indication", ind));
        }
        if let Some(anc) = ped.ancestry_notes.as_deref() {
            gexts.push(jext_str("pedigree-ancestry-notes", anc));
        }

        let mut gf: Vec<(&str, JsonValue)> = vec![
            ("resourceType", js("Group")),
            ("id", js("pedigree")),
            ("meta", jmeta(P_GROUP)),
            ("extension", JsonValue::Array(gexts)),
            ("type", js("person")),
            ("actual", JsonValue::Bool(true)),
            ("name", js("Family Pedigree")),
            ("quantity", jnum(ped.members.len() as u64)),
        ];
        if let Some(me) = org_idx.or(prac_idx) {
            gf.push(("managingEntity", jref(&format!("resource:{me}"))));
        }
        gf.push((
            "member",
            JsonValue::Array(vec![jobj(vec![("entity", jref("resource:0"))])]),
        ));

        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{group_idx}"))),
            ("resource", jobj(gf)),
        ]));
    }

    // 5. Proband Conditions
    for (ci, cond) in proband.conditions.iter().enumerate() {
        let mut cf: Vec<(&str, JsonValue)> = vec![
            ("resourceType", js("Condition")),
            ("id", js(&format!("proband-cond-{}", ci + 1))),
            ("meta", jmeta(P_CONDITION)),
        ];
        if cond.contributed_to_death {
            cf.push((
                "extension",
                JsonValue::Array(vec![jext_bool("pedigree-contributed-to-death", true)]),
            ));
        }
        cf.push((
            "clinicalStatus",
            jobj(vec![(
                "coding",
                JsonValue::Array(vec![jobj(vec![
                    ("system", js(COND_CLIN_SYS)),
                    ("code", js(COND_CLIN_CODES[cond.clinical_status as usize])),
                    ("display", js(COND_CLIN_DISPLAYS[cond.clinical_status as usize])),
                ])]),
            )]),
        ));
        cf.push((
            "verificationStatus",
            jobj(vec![(
                "coding",
                JsonValue::Array(vec![jobj(vec![
                    ("system", js(COND_VER_SYS)),
                    ("code", js("confirmed")),
                    ("display", js("Confirmed")),
                ])]),
            )]),
        ));
        cf.push(("code", emit_condition_code(&cond.code)));
        cf.push(("subject", jref("resource:0")));
        if let Some(oa) = cond.onset_age {
            cf.push(("onsetAge", jage_full(oa)));
        }
        if let Some(rd) = ped.recorded_date.as_deref() {
            cf.push(("recordedDate", js(rd)));
        }

        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{}", proband_cond_base + ci))),
            ("resource", jobj(cf)),
        ]));
    }

    // 6. Proband Genetic Variant Observations
    for (vi, var) in proband.variants.iter().enumerate() {
        let mut of: Vec<(&str, JsonValue)> = vec![
            ("resourceType", js("Observation")),
            ("id", js(&format!("proband-var-{}", vi + 1))),
            ("meta", jmeta(P_VARIANT)),
            ("status", js("final")),
            (
                "category",
                JsonValue::Array(vec![
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jobj(vec![
                            ("system", js(OBS_CAT_SYS)),
                            ("code", js("laboratory")),
                            ("display", js("Laboratory")),
                        ])]),
                    )]),
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jobj(vec![
                            ("system", js(V2_0074_SYS)),
                            ("code", js("GE")),
                            ("display", js("Genetics")),
                        ])]),
                    )]),
                ]),
            ),
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jobj(vec![
                        ("system", js(LOINC_SYS)),
                        ("code", js("69548-6")),
                        ("display", js("Genetic variant assessment")),
                    ])]),
                )]),
            ),
            ("subject", jref("resource:0")),
        ];
        if let Some(rd) = ped.recorded_date.as_deref() {
            of.push(("effectiveDateTime", js(rd)));
        }
        if let Some(pi) = prac_idx {
            of.push((
                "performer",
                JsonValue::Array(vec![jref(&format!("resource:{pi}"))]),
            ));
        }
        if let VariantStatusVal::BuiltIn(s_idx) = &var.status {
            let st = &VARIANT_STATUSES[*s_idx as usize];
            of.push((
                "valueCodeableConcept",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jobj(vec![
                        ("system", js(LOINC_SYS)),
                        ("code", js(st.present_code)),
                        ("display", js(st.present_display)),
                    ])]),
                )]),
            ));
        }

        let gene_vc = match &var.gene {
            GeneVal::BuiltIn(g_idx) => {
                let gs = &GENES[*g_idx as usize];
                jobj(vec![
                    (
                        "coding",
                        JsonValue::Array(vec![jobj(vec![
                            ("system", js(HGNC_SYS)),
                            ("code", js(gs.hgnc_id)),
                            ("display", js(gs.symbol)),
                        ])]),
                    ),
                    ("text", js(gs.symbol)),
                ])
            }
            GeneVal::Custom { symbol, hgnc } => {
                if let Some(h) = hgnc.as_deref() {
                    jobj(vec![
                        (
                            "coding",
                            JsonValue::Array(vec![jobj(vec![
                                ("system", js(HGNC_SYS)),
                                ("code", js(h)),
                                ("display", js(symbol)),
                            ])]),
                        ),
                        ("text", js(symbol)),
                    ])
                } else {
                    jobj(vec![("text", js(symbol))])
                }
            }
        };

        let status_vc = match &var.status {
            VariantStatusVal::BuiltIn(s_idx) => {
                let st = &VARIANT_STATUSES[*s_idx as usize];
                jobj(vec![
                    (
                        "coding",
                        JsonValue::Array(vec![jobj(vec![
                            ("system", js(st.system)),
                            ("code", js(st.code)),
                            ("display", js(st.display)),
                        ])]),
                    ),
                    ("text", js(st.slug)),
                ])
            }
            VariantStatusVal::Custom(cc) => cc.to_json(),
        };

        let mut comps: Vec<JsonValue> = vec![
            jobj(vec![
                (
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jobj(vec![
                            ("system", js(LOINC_SYS)),
                            ("code", js("48018-6")),
                            ("display", js("Gene studied [ID]")),
                        ])]),
                    )]),
                ),
                ("valueCodeableConcept", gene_vc),
            ]),
            jobj(vec![
                (
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jobj(vec![
                            ("system", js(LOINC_SYS)),
                            ("code", js("53037-8")),
                            ("display", js("Genetic variation clinical significance [Imp]")),
                        ])]),
                    )]),
                ),
                ("valueCodeableConcept", status_vc),
            ]),
        ];
        if let Some(vs) = var.variant.as_deref() {
            comps.push(jobj(vec![
                (
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jobj(vec![
                            ("system", js(LOINC_SYS)),
                            ("code", js("81252-9")),
                            ("display", js("Discrete genetic variant")),
                        ])]),
                    )]),
                ),
                ("valueCodeableConcept", jobj(vec![("text", js(vs))])),
            ]));
        }
        of.push(("component", JsonValue::Array(comps)));

        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{}", proband_var_base + vi))),
            ("resource", jobj(of)),
        ]));
    }

    // 7. Non-proband FamilyMemberHistory entries
    for (mi, mem) in ped.members.iter().enumerate().skip(1) {
        let mut exts: Vec<JsonValue> = Vec::new();
        push_graph_extensions(&mut exts, mi, mem);
        if let Some(id) = mem.id.as_deref() {
            exts.push(jext_str("pedigree-member-id", id));
        }
        if let Some(dl) = mem.display_label.as_deref() {
            exts.push(jext_str("pedigree-display-label", dl));
        }
        if let Some(fam) = mem.family.as_deref() {
            exts.push(jext_str("pedigree-person-family", fam));
        }
        for g in &mem.given {
            exts.push(jext_str("pedigree-person-given", g));
        }
        // FHIR R4 fhs-1: carry age in pedigree-age-years when bornString is present
        if mem.vital_status != VITAL_DECEASED && mem.birth_year.is_some() {
            if let Some(age) = mem.age_years {
                exts.push(jobj(vec![
                    ("url", js(&format!("{EXT_PREFIX}pedigree-age-years"))),
                    ("valueQuantity", jage_full(age)),
                ]));
            }
        }
        if mem.vital_status == VITAL_DECEASED && mem.age_years.is_some() {
            if let Some(dy) = mem.deceased_year {
                exts.push(jext_int("pedigree-deceased-year", dy as u64));
            }
        }
        for var in &mem.variants {
            let mut vsubs: Vec<JsonValue> = Vec::new();
            match &var.gene {
                GeneVal::BuiltIn(g_idx) => {
                    let gs = &GENES[*g_idx as usize];
                    vsubs.push(jobj(vec![("url", js("gene")), ("valueString", js(gs.symbol))]));
                    vsubs.push(jobj(vec![
                        ("url", js("hgnc")),
                        ("valueString", js(gs.hgnc_id)),
                    ]));
                }
                GeneVal::Custom { symbol, hgnc } => {
                    vsubs.push(jobj(vec![("url", js("gene")), ("valueString", js(symbol))]));
                    if let Some(h) = hgnc.as_deref() {
                        vsubs.push(jobj(vec![("url", js("hgnc")), ("valueString", js(h))]));
                    }
                }
            }
            if let Some(vs) = var.variant.as_deref() {
                vsubs.push(jobj(vec![("url", js("variant")), ("valueString", js(vs))]));
            }
            match &var.status {
                VariantStatusVal::BuiltIn(s_idx) => {
                    vsubs.push(jobj(vec![
                        ("url", js("status")),
                        ("valueCode", js(VARIANT_STATUSES[*s_idx as usize].slug)),
                    ]));
                }
                VariantStatusVal::Custom(cc) => {
                    vsubs.push(jobj(vec![
                        ("url", js("status")),
                        ("valueCodeableConcept", cc.to_json()),
                    ]));
                }
            }
            exts.push(jobj(vec![
                ("url", js(&format!("{EXT_PREFIX}pedigree-genetic-variant"))),
                ("extension", JsonValue::Array(vsubs)),
            ]));
        }

        let mut ff: Vec<(&str, JsonValue)> = vec![
            ("resourceType", js("FamilyMemberHistory")),
            ("id", js(&format!("member-{mi}"))),
            ("meta", jmeta(P_FMH)),
            ("extension", JsonValue::Array(exts)),
            ("status", js(FMH_STATUS_NAMES[mem.fmh_status as usize])),
            ("patient", jref("resource:0")),
        ];
        if let Some(rd) = ped.recorded_date.as_deref() {
            ff.push(("date", js(rd)));
        }
        if let Some(dl) = mem.display_label.as_deref() {
            ff.push(("name", js(dl)));
        } else if mem.family.is_some() || !mem.given.is_empty() {
            ff.push(("name", js(&format_member_name(mem))));
        }

        let rel_json = match &mem.relation {
            RelationVal::BuiltIn(r_idx) => {
                let rel = &RELATIONS[*r_idx as usize];
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jobj(vec![
                        ("system", js(ROLE_SYS)),
                        ("code", js(rel.role_code)),
                        ("display", js(rel.role_display)),
                    ])]),
                )])
            }
            RelationVal::Custom(cc) => cc.to_json(),
        };
        ff.push(("relationship", rel_json));

        ff.push((
            "sex",
            jobj(vec![(
                "coding",
                JsonValue::Array(vec![jobj(vec![
                    ("system", js(GENDER_SYS)),
                    ("code", js(SEX_NAMES[mem.sex as usize])),
                    ("display", js(SEX_DISPLAYS[mem.sex as usize])),
                ])]),
            )]),
        ));

        if let Some(by) = mem.birth_year {
            ff.push(("bornString", js(&by.to_string())));
        }

        if mem.vital_status == VITAL_LIVING {
            if mem.birth_year.is_none() {
                if let Some(age) = mem.age_years {
                    ff.push(("ageAge", jage_full(age)));
                }
            }
            ff.push(("deceasedBoolean", JsonValue::Bool(false)));
        } else if mem.vital_status == VITAL_DECEASED {
            if let Some(age) = mem.age_years {
                ff.push(("deceasedAge", jage_full(age)));
            } else if let Some(dy) = mem.deceased_year {
                ff.push(("deceasedDate", js(&dy.to_string())));
            } else {
                ff.push(("deceasedBoolean", JsonValue::Bool(true)));
            }
        } else if mem.birth_year.is_none() {
            if let Some(age) = mem.age_years {
                ff.push(("ageAge", jage_full(age)));
            }
        }

        if !mem.variants.is_empty() {
            let notes: Vec<JsonValue> = mem
                .variants
                .iter()
                .map(|v| jobj(vec![("text", js(&format_variant_note(v)))]))
                .collect();
            ff.push(("note", JsonValue::Array(notes)));
        }

        if !mem.conditions.is_empty() {
            let conds: Vec<JsonValue> = mem
                .conditions
                .iter()
                .map(|c| {
                    let mut cf: Vec<(&str, JsonValue)> = vec![("code", emit_condition_code(&c.code))];
                    if c.contributed_to_death {
                        cf.push(("contributedToDeath", JsonValue::Bool(true)));
                    }
                    if let Some(oa) = c.onset_age {
                        cf.push(("onsetAge", jage_full(oa)));
                    }
                    jobj(cf)
                })
                .collect();
            ff.push(("condition", JsonValue::Array(conds)));
        }

        entries.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{}", fmh_base + (mi - 1)))),
            ("resource", jobj(ff)),
        ]));
    }

    Ok(jobj(vec![
        ("resourceType", js("Bundle")),
        ("meta", jmeta(SHC2_PEDIGREE_BUNDLE_PROFILE)),
        ("type", js("collection")),
        ("entry", JsonValue::Array(entries)),
    ]))
}

// ---------------------------------------------------------------------------
// PedigreeInvariantHook Implementation
// ---------------------------------------------------------------------------

pub struct PedigreeInvariantHook;

impl InvariantHook for PedigreeInvariantHook {
    fn id(&self) -> &'static str {
        "genetic-pedigree-v3-flattuple"
    }

    fn strip(&self, bundle: &JsonValue) -> Result<JsonValue> {
        if !is_closed_pedigree_bundle(bundle) {
            return Ok(strip_open_world(bundle));
        }
        let ped = parse_closed_pedigree_bundle(bundle)?;
        Ok(pedigree_to_lean_bundle(&ped))
    }

    fn hydrate(&self, lean: &JsonValue) -> Result<JsonValue> {
        // Presence of Bundle.meta signals Open-World Mode!
        if lean.get("meta").is_some() {
            return Ok(hydrate_open_world(lean));
        }
        let ped = lean_bundle_to_pedigree(lean)?;
        emit_canonical_pedigree_bundle(&ped)
    }
}
