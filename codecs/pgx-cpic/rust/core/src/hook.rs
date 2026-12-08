//! Hook 1 (`PgxInvariantHook`) for `pgx-cpic` v3:
//!
//! - **Dual-Mode Contract:**
//!   1. **Closed-Profile Mode** (`Bundle.meta.profile` declares `shc2-pgx-cpic-bundle`):
//!      - Enforces strict closed-profile validation (all 10 negative profile fixtures, anti-tamper
//!        checks on derived Phenotype / TherapeuticImplication / DiagnosticReport.conclusion,
//!        calendar date validation, no duplicate keys, no primitive extensions, no contained/ext).
//!      - Strips all profile-fixed boilerplate, derived Phenotypes, derived TherapeuticImplications,
//!        and `DiagnosticReport.conclusion` into a canonical lean FHIR Bundle (`Patient`, optional
//!        `Organization`, `DiagnosticReport.effectiveDateTime`, and a single flat `Observation.component[]`
//!        table using `https://cpicpgx.org/diplotype` TPK2 codings!).
//!      - Deterministically hydrates back to the exact canonical HL7 FHIR R4 Genomics Reporting 3.0.0
//!        Bundle (`Patient`, optional `Organization`, `DiagnosticReport`, per-gene Genotype + Phenotype
//!        Observations, and CPIC Therapeutic Implication Observations with `codec-derived` provenance).
//!   2. **Open-World Lossless Mode** (`Bundle.meta.profile` does NOT declare `shc2-pgx-cpic-bundle`):
//!      - Zero closed-profile rejections, zero coercion, 100% bit-for-bit lossless round-trip for
//!        arbitrary upstream HL7 Genomics Reporting / FHIR R4/R5 Bundles!

use alloc::collections::{BTreeMap, BTreeSet};
use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use shc2_fhir_engine::{EngineError, InvariantHook, JsonValue, Result};

use crate::cpic::{alerts_for, find_diplotype, find_gene, AlertRule, GeneDef, Phenotype, GENES, NUM_GENES};

pub const P_BUNDLE: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-bundle";
const P_PREFIX: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-";
const P_PATIENT: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-patient";
const P_ORGANIZATION: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-organization";
const P_GENOMIC_REPORT: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-genomic-report";
const P_GENOTYPE: &str = "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-genotype";
const P_PHENOTYPE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-phenotype";
const P_THERAPEUTIC_IMPLICATION: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-therapeutic-implication";

const SYS_LOINC: &str = "http://loinc.org";
const SYS_HGNC: &str = "http://www.genenames.org";
const SYS_V2_0074: &str = "http://terminology.hl7.org/CodeSystem/v2-0074";
const SYS_OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
const SYS_OBS_INTERP: &str = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
const SYS_RXNORM: &str = "http://www.nlm.nih.gov/research/umls/rxnorm";
pub const SYS_CPIC_DIP: &str = "https://cpicpgx.org/diplotype";
const SYS_TBD_CS: &str = "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs";
const SYS_CODEC_PROV: &str = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";

const CODEC_DERIVED_CODE: &str = "codec-derived";
const CODEC_DERIVED_DISP: &str =
    "Synthesized by deterministic WASM codec from CPIC guideline snapshot";
const CPIC_SNAPSHOT_NOTE: &str = " [CPIC guideline snapshot 2026-03 (immutable codec table)]";
const REPORT_CODE_TEXT: &str = "CPIC Pharmacogenomics Diplotype Panel";

// ---------------------------------------------------------------------------
// JSON Helpers
// ---------------------------------------------------------------------------

fn js(s: &str) -> JsonValue {
    JsonValue::String(String::from(s))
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

fn is_closed_pgx_bundle(bundle: &JsonValue) -> bool {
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
                        "primitive extensions (_*) are forbidden in closed pgx-cpic profile",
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
            return Err(EngineError::Malformed("unexpected field in closed pgx-cpic resource"));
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

fn is_valid_ymd(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let parse_num = |sl: &[u8]| -> Option<u32> {
        let mut acc = 0u32;
        for &c in sl {
            if !c.is_ascii_digit() {
                return None;
            }
            acc = acc * 10 + (c - b'0') as u32;
        }
        Some(acc)
    };
    let (Some(y), Some(m), Some(d)) = (
        parse_num(&b[0..4]),
        parse_num(&b[5..7]),
        parse_num(&b[8..10]),
    ) else {
        return false;
    };
    if !(1900..=2079).contains(&y) || !(1..=12).contains(&m) || d == 0 {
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

fn is_codec_derived_res(res: &JsonValue) -> bool {
    res.get("meta")
        .and_then(|m| m.get("tag"))
        .and_then(|t| t.as_array())
        .is_some_and(|tags| {
            tags.iter().any(|tag| {
                tag.get("system").and_then(|v| v.as_str()) == Some(SYS_CODEC_PROV)
                    && tag.get("code").and_then(|v| v.as_str()) == Some(CODEC_DERIVED_CODE)
            })
        })
}

fn check_primary_meta(res: &JsonValue, expected_profile: &str) -> Result<()> {
    let Some(meta) = res.get("meta") else {
        return Ok(());
    };
    check_keys(meta, &["profile"])?;
    if let Some(profs) = meta.get("profile") {
        let arr = profs
            .as_array()
            .ok_or(EngineError::Malformed("meta.profile must be an array"))?;
        for p in arr {
            let s = p
                .as_str()
                .ok_or(EngineError::Malformed("meta.profile entry must be string"))?;
            if s.starts_with(P_PREFIX) && s != expected_profile {
                return Err(EngineError::Malformed("mismatched shc2-pgx-cpic meta.profile"));
            }
        }
    }
    Ok(())
}

fn check_derived_meta(res: &JsonValue, expected_profile: &str) -> Result<()> {
    let meta = res
        .get("meta")
        .ok_or(EngineError::Malformed("derived Observation requires meta"))?;
    check_keys(meta, &["profile", "tag"])?;
    let tags = meta
        .get("tag")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("derived Observation requires meta.tag"))?;
    if tags.len() != 1 {
        return Err(EngineError::Malformed(
            "derived Observation must have exactly 1 meta.tag",
        ));
    }
    let t0 = &tags[0];
    check_keys(t0, &["system", "code", "display"])?;
    if t0.get("system").and_then(|v| v.as_str()) != Some(SYS_CODEC_PROV)
        || t0.get("code").and_then(|v| v.as_str()) != Some(CODEC_DERIVED_CODE)
    {
        return Err(EngineError::Malformed("invalid codec-derived meta.tag"));
    }
    if let Some(profs) = meta.get("profile") {
        let arr = profs
            .as_array()
            .ok_or(EngineError::Malformed("meta.profile must be an array"))?;
        for p in arr {
            let s = p
                .as_str()
                .ok_or(EngineError::Malformed("meta.profile entry must be string"))?;
            if s.starts_with(P_PREFIX) && s != expected_profile {
                return Err(EngineError::Malformed("mismatched shc2-pgx-cpic meta.profile"));
            }
        }
    }
    Ok(())
}

fn parse_ref_str<'a>(v: &'a JsonValue) -> Result<&'a str> {
    check_keys(v, &["reference"])?;
    let r = v
        .get("reference")
        .and_then(|x| x.as_str())
        .filter(|s| !s.is_empty())
        .ok_or(EngineError::Malformed("Reference.reference is required"))?;
    Ok(r)
}

fn check_valid_cc(v: &JsonValue, max_codings: usize) -> Result<()> {
    check_keys(v, &["coding", "text"])?;
    let mut has_any = false;
    if let Some(codings) = v.get("coding") {
        let arr = codings
            .as_array()
            .ok_or(EngineError::Malformed("CodeableConcept.coding must be an array"))?;
        if arr.len() > max_codings {
            return Err(EngineError::Malformed("too many codings in CodeableConcept"));
        }
        for c in arr {
            check_keys(c, &["system", "code", "display"])?;
            let mut c_has = false;
            if let Some(s) = c.get("system") {
                let st = s.as_str().ok_or(EngineError::Malformed("Coding.system must be string"))?;
                validate_text(st, 128)?;
                c_has = true;
            }
            if let Some(s) = c.get("code") {
                let st = s.as_str().ok_or(EngineError::Malformed("Coding.code must be string"))?;
                validate_text(st, 64)?;
                c_has = true;
            }
            if let Some(s) = c.get("display") {
                let st = s
                    .as_str()
                    .ok_or(EngineError::Malformed("Coding.display must be string"))?;
                validate_text(st, 160)?;
                c_has = true;
            }
            if !c_has {
                return Err(EngineError::Malformed("empty Coding not allowed"));
            }
            has_any = true;
        }
    }
    if let Some(t) = v.get("text") {
        let ts = t
            .as_str()
            .ok_or(EngineError::Malformed("CodeableConcept.text must be string"))?;
        validate_text(ts, 512)?;
        has_any = true;
    }
    if !has_any {
        return Err(EngineError::Malformed("empty CodeableConcept not allowed"));
    }
    Ok(())
}

fn check_exact_single_cc(
    v: &JsonValue,
    expected_sys: &str,
    expected_code: &str,
    expected_disp: Option<&str>,
    expected_text: Option<&str>,
) -> Result<()> {
    check_valid_cc(v, 1)?;
    let arr = v
        .get("coding")
        .and_then(|c| c.as_array())
        .filter(|a| a.len() == 1)
        .ok_or(EngineError::Malformed("CodeableConcept must have exactly 1 coding"))?;
    let c0 = &arr[0];
    if c0.get("system").and_then(|x| x.as_str()) != Some(expected_sys)
        || c0.get("code").and_then(|x| x.as_str()) != Some(expected_code)
    {
        return Err(EngineError::Malformed("unexpected CodeableConcept system or code"));
    }
    if let Some(d) = c0.get("display").and_then(|x| x.as_str()) {
        if Some(d) != expected_disp {
            return Err(EngineError::Malformed("unexpected Coding.display"));
        }
    }
    let got_text = v.get("text").and_then(|x| x.as_str());
    match (got_text, expected_text) {
        (None, None) => Ok(()),
        (Some(t), Some(et)) if t == et => Ok(()),
        _ => Err(EngineError::Malformed("unexpected CodeableConcept.text")),
    }
}

fn check_obs_categories(res: &JsonValue) -> Result<()> {
    let cats = res
        .get("category")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("Observation.category is required"))?;
    if cats.len() != 2 {
        return Err(EngineError::Malformed(
            "Observation.category must have length 2 (laboratory + GE)",
        ));
    }
    let mut has_lab = false;
    let mut has_ge = false;
    for cat in cats {
        if check_exact_single_cc(cat, SYS_OBS_CAT, "laboratory", Some("Laboratory"), None).is_ok() {
            has_lab = true;
        } else if check_exact_single_cc(cat, SYS_V2_0074, "GE", Some("Genetics"), None).is_ok() {
            has_ge = true;
        } else {
            return Err(EngineError::Malformed("unexpected Observation.category coding"));
        }
    }
    if !has_lab || !has_ge {
        return Err(EngineError::Malformed(
            "Observation.category must include both laboratory and GE",
        ));
    }
    Ok(())
}

fn check_performer(
    res: &JsonValue,
    ref_map: &BTreeMap<String, usize>,
    org_idx: Option<usize>,
) -> Result<()> {
    match (res.get("performer"), org_idx) {
        (Some(p_val), Some(oi)) => {
            let arr = p_val
                .as_array()
                .ok_or(EngineError::Malformed("performer must be an array"))?;
            if arr.len() != 1 {
                return Err(EngineError::Malformed("performer must have length 1"));
            }
            let r = parse_ref_str(&arr[0])?;
            if ref_map.get(r).copied() != Some(oi) {
                return Err(EngineError::Malformed("performer must resolve to Organization"));
            }
            Ok(())
        }
        (None, None) => Ok(()),
        (Some(_), None) => Err(EngineError::Malformed(
            "performer present without Organization entry",
        )),
        (None, Some(_)) => Err(EngineError::Malformed(
            "Organization entry present without performer reference",
        )),
    }
}

fn match_builtin_gene(cc: &JsonValue) -> Result<Option<usize>> {
    let codings = cc.get("coding").and_then(|v| v.as_array());
    let text = cc.get("text").and_then(|v| v.as_str());
    let ncodings = codings.map_or(0, |a| a.len());
    if ncodings == 0 {
        if let Some(t) = text {
            if let Some(gi) = find_gene(t.as_bytes()) {
                return Ok(Some(gi));
            }
        }
        return Ok(None);
    }
    if ncodings == 1 {
        let c0 = &codings.unwrap()[0];
        if c0.get("system").and_then(|v| v.as_str()) == Some(SYS_HGNC) {
            let code = c0.get("code").and_then(|v| v.as_str());
            let disp = c0.get("display").and_then(|v| v.as_str());
            for (i, g) in GENES.iter().enumerate() {
                if code == Some(g.hgnc_id) {
                    let disp_ok = disp.is_none() || disp == Some(g.hgnc_symbol);
                    if g.gene == g.hgnc_symbol {
                        if !disp_ok {
                            return Err(EngineError::Malformed(
                                "mismatched HGNC display for built-in gene",
                            ));
                        }
                        if text.is_none() || text == Some(g.gene) {
                            return Ok(Some(i));
                        }
                        return Err(EngineError::Malformed(
                            "mismatched gene text for built-in HGNC gene",
                        ));
                    } else if disp_ok && text == Some(g.gene) {
                        return Ok(Some(i));
                    }
                }
            }
        }
    }
    Ok(None)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ObsKind {
    Genotype,
    Phenotype,
    TherapeuticImplication,
}

fn classify_obs_code(code_val: &JsonValue) -> Result<ObsKind> {
    check_valid_cc(code_val, 1)?;
    let arr = code_val
        .get("coding")
        .and_then(|v| v.as_array())
        .filter(|a| a.len() == 1)
        .ok_or(EngineError::Malformed("Observation.code must have 1 coding"))?;
    let c0 = &arr[0];
    let sys = c0.get("system").and_then(|v| v.as_str());
    let code = c0.get("code").and_then(|v| v.as_str());
    match (sys, code) {
        (Some(SYS_LOINC), Some("84413-4")) => Ok(ObsKind::Genotype),
        (Some(SYS_LOINC), Some("53040-2")) => Ok(ObsKind::Phenotype),
        (Some(SYS_TBD_CS), Some("therapeutic-implication")) => {
            Ok(ObsKind::TherapeuticImplication)
        }
        _ => Err(EngineError::Malformed("unsupported Observation.code in pgx-cpic Bundle")),
    }
}

fn conclusion_text(total_tested: usize, high: usize, moderate: usize, low: usize) -> String {
    let total_alerts = high + moderate + low;
    format!(
        "{total_tested} CPIC pharmacogenes analyzed; {total_alerts} actionable CPIC drug-gene therapeutic implications ({high} high, {moderate} moderate, {low} low)."
    )
}

struct TrackedGenotype {
    entry_idx: usize,
    is_builtin_gene: bool,
    gene_idx: usize,
    custom_cc: Option<JsonValue>,
    dip: String,
    pheno: Phenotype,
    is_builtin_dip: bool,
    seen_pheno: bool,
    seen_rules_mask: u32,
}

// ---------------------------------------------------------------------------
// Strip: Validate Closed Bundle & Emit Lean FHIR Bundle
// ---------------------------------------------------------------------------

fn strip_closed_pgx(bundle: &JsonValue) -> Result<JsonValue> {
    check_no_prim_exts(bundle, 0)?;
    check_keys(bundle, &["resourceType", "meta", "type", "entry"])?;
    check_primary_meta(bundle, P_BUNDLE)?;

    if bundle.get("type").and_then(|v| v.as_str()) != Some("collection") {
        return Err(EngineError::Malformed(
            "closed pgx-cpic Bundle.type must be \"collection\"",
        ));
    }

    let entries = bundle
        .get("entry")
        .and_then(|v| v.as_array())
        .filter(|a| !a.is_empty())
        .ok_or(EngineError::Malformed("Bundle.entry must be a non-empty array"))?;

    let mut ref_map: BTreeMap<String, usize> = BTreeMap::new();
    let mut full_urls: BTreeSet<String> = BTreeSet::new();

    let mut pat_idx: Option<usize> = None;
    let mut org_idx: Option<usize> = None;
    let mut rep_idx: Option<usize> = None;
    let mut geno_entries: Vec<usize> = Vec::new();
    let mut pheno_entries: Vec<usize> = Vec::new();
    let mut imp_entries: Vec<usize> = Vec::new();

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
        let derived = is_codec_derived_res(res);
        match rt {
            "Patient" => {
                if pat_idx.is_some() || derived {
                    return Err(EngineError::Malformed("invalid Patient entry"));
                }
                pat_idx = Some(ei);
            }
            "Organization" => {
                if org_idx.is_some() || derived {
                    return Err(EngineError::Malformed("invalid Organization entry"));
                }
                org_idx = Some(ei);
            }
            "DiagnosticReport" => {
                if rep_idx.is_some() || derived {
                    return Err(EngineError::Malformed("invalid DiagnosticReport entry"));
                }
                rep_idx = Some(ei);
            }
            "Observation" => {
                let code_val = res
                    .get("code")
                    .ok_or(EngineError::Malformed("Observation.code is required"))?;
                match classify_obs_code(code_val)? {
                    ObsKind::Genotype => {
                        if derived {
                            return Err(EngineError::Malformed(
                                "Genotype Observation cannot be codec-derived",
                            ));
                        }
                        geno_entries.push(ei);
                    }
                    ObsKind::Phenotype => {
                        if !derived {
                            return Err(EngineError::Malformed(
                                "Phenotype Observation must carry codec-derived tag",
                            ));
                        }
                        pheno_entries.push(ei);
                    }
                    ObsKind::TherapeuticImplication => {
                        if !derived {
                            return Err(EngineError::Malformed(
                                "TherapeuticImplication must carry codec-derived tag",
                            ));
                        }
                        imp_entries.push(ei);
                    }
                }
            }
            _ => {
                return Err(EngineError::Malformed(
                    "unsupported resourceType in closed pgx-cpic Bundle",
                ));
            }
        }
    }

    let pat_i = pat_idx.ok_or(EngineError::Malformed("Bundle missing required Patient"))?;
    let rep_i = rep_idx.ok_or(EngineError::Malformed(
        "Bundle missing required DiagnosticReport",
    ))?;
    if geno_entries.is_empty() {
        return Err(EngineError::Malformed(
            "Bundle must contain at least one Genotype Observation",
        ));
    }

    // 1. Validate Patient & extract lean Patient
    let pat_res = entries[pat_i].get("resource").unwrap();
    check_keys(pat_res, &["resourceType", "id", "meta", "name", "birthDate"])?;
    check_primary_meta(pat_res, P_PATIENT)?;
    let mut lean_pat = vec![("resourceType", js("Patient"))];
    if let Some(name_val) = pat_res.get("name") {
        let narr = name_val
            .as_array()
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("Patient.name must have length 1"))?;
        let hn = &narr[0];
        check_keys(hn, &["family", "given"])?;
        let mut lean_hn = Vec::new();
        if let Some(fam) = hn.get("family") {
            let fs = fam
                .as_str()
                .ok_or(EngineError::Malformed("Patient.name.family must be string"))?;
            validate_text(fs, 128)?;
            lean_hn.push(("family", js(fs)));
        }
        if let Some(giv) = hn.get("given") {
            let garr = giv
                .as_array()
                .filter(|a| !a.is_empty() && a.len() <= 8)
                .ok_or(EngineError::Malformed("Patient.name.given must have 1..=8 entries"))?;
            let mut g_out = Vec::new();
            for g in garr {
                let gs = g
                    .as_str()
                    .ok_or(EngineError::Malformed("Patient.name.given entries must be strings"))?;
                validate_text(gs, 64)?;
                g_out.push(js(gs));
            }
            lean_hn.push(("given", JsonValue::Array(g_out)));
        }
        if lean_hn.is_empty() {
            return Err(EngineError::Malformed(
                "Patient.name[0] must contain family and/or given",
            ));
        }
        lean_pat.push(("name", JsonValue::Array(vec![jobj(lean_hn)])));
    }
    if let Some(bd) = pat_res.get("birthDate") {
        let bds = bd
            .as_str()
            .ok_or(EngineError::Malformed("Patient.birthDate must be string"))?;
        if !is_valid_ymd(bds) {
            return Err(EngineError::Malformed("invalid Patient.birthDate"));
        }
        lean_pat.push(("birthDate", js(bds)));
    }

    // 2. Validate optional Organization
    let mut lean_org: Option<JsonValue> = None;
    if let Some(oi) = org_idx {
        let org_res = entries[oi].get("resource").unwrap();
        check_keys(org_res, &["resourceType", "id", "meta", "name"])?;
        check_primary_meta(org_res, P_ORGANIZATION)?;
        let name = org_res
            .get("name")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("Organization.name is required"))?;
        validate_text(name, 128)?;
        lean_org = Some(jobj(vec![
            ("resourceType", js("Organization")),
            ("name", js(name)),
        ]));
    }

    // 3. Validate DiagnosticReport
    let rep_res = entries[rep_i].get("resource").unwrap();
    check_keys(
        rep_res,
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
            "result",
            "conclusion",
        ],
    )?;
    check_primary_meta(rep_res, P_GENOMIC_REPORT)?;
    if rep_res.get("status").and_then(|v| v.as_str()) != Some("final") {
        return Err(EngineError::Malformed("DiagnosticReport.status must be \"final\""));
    }
    let rep_cats = rep_res
        .get("category")
        .and_then(|v| v.as_array())
        .filter(|a| a.len() == 1)
        .ok_or(EngineError::Malformed("DiagnosticReport.category must have length 1"))?;
    check_exact_single_cc(&rep_cats[0], SYS_V2_0074, "GE", Some("Genetics"), None)?;
    let rep_code = rep_res
        .get("code")
        .ok_or(EngineError::Malformed("DiagnosticReport.code is required"))?;
    if check_exact_single_cc(
        rep_code,
        SYS_LOINC,
        "51969-4",
        Some("Genetic analysis report"),
        Some(REPORT_CODE_TEXT),
    )
    .is_err()
        && check_exact_single_cc(
            rep_code,
            SYS_LOINC,
            "51969-4",
            Some("Genetic analysis report"),
            None,
        )
        .is_err()
    {
        return Err(EngineError::Malformed("invalid DiagnosticReport.code"));
    }
    let rep_subj = rep_res
        .get("subject")
        .ok_or(EngineError::Malformed("DiagnosticReport.subject is required"))?;
    if ref_map.get(parse_ref_str(rep_subj)?).copied() != Some(pat_i) {
        return Err(EngineError::Malformed(
            "DiagnosticReport.subject must resolve to Patient",
        ));
    }
    let test_date = rep_res
        .get("effectiveDateTime")
        .and_then(|v| v.as_str())
        .ok_or(EngineError::Malformed("DiagnosticReport.effectiveDateTime is required"))?;
    if !is_valid_ymd(test_date) {
        return Err(EngineError::Malformed("invalid DiagnosticReport.effectiveDateTime"));
    }
    check_performer(rep_res, &ref_map, org_idx)?;

    // Check DiagnosticReport.result[] covers every Observation exactly once
    let results = rep_res
        .get("result")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("DiagnosticReport.result is required"))?;
    let expected_obs_total = geno_entries.len() + pheno_entries.len() + imp_entries.len();
    if results.len() != expected_obs_total {
        return Err(EngineError::Malformed(
            "DiagnosticReport.result must reference every Observation exactly once",
        ));
    }
    let mut seen_obs: BTreeSet<usize> = BTreeSet::new();
    for rn in results {
        let r = parse_ref_str(rn)?;
        let target = ref_map
            .get(r)
            .copied()
            .ok_or(EngineError::Malformed("dangling DiagnosticReport.result reference"))?;
        let is_obs = geno_entries.contains(&target)
            || pheno_entries.contains(&target)
            || imp_entries.contains(&target);
        if !is_obs || !seen_obs.insert(target) {
            return Err(EngineError::Malformed(
                "invalid or duplicate DiagnosticReport.result reference",
            ));
        }
    }

    // 4. Validate all Genotype Observations
    let mut seen_builtin_mask: u16 = 0;
    let mut custom_ccs: Vec<JsonValue> = Vec::new();
    let mut tracked: Vec<TrackedGenotype> = Vec::new();

    for &ei in &geno_entries {
        let obs = entries[ei].get("resource").unwrap();
        check_keys(
            obs,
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
                "valueCodeableConcept",
                "component",
            ],
        )?;
        check_primary_meta(obs, P_GENOTYPE)?;
        if obs.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("Genotype Observation.status must be \"final\""));
        }
        check_obs_categories(obs)?;
        check_exact_single_cc(
            obs.get("code").unwrap(),
            SYS_LOINC,
            "84413-4",
            Some("Genotype display name"),
            None,
        )?;
        let subj = obs
            .get("subject")
            .ok_or(EngineError::Malformed("Genotype.subject is required"))?;
        if ref_map.get(parse_ref_str(subj)?).copied() != Some(pat_i) {
            return Err(EngineError::Malformed("Genotype.subject must resolve to Patient"));
        }
        if obs.get("effectiveDateTime").and_then(|v| v.as_str()) != Some(test_date) {
            return Err(EngineError::Malformed("Genotype.effectiveDateTime mismatch"));
        }
        check_performer(obs, &ref_map, org_idx)?;

        let comps = obs
            .get("component")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("Genotype.component must have length 1"))?;
        let comp0 = &comps[0];
        check_keys(comp0, &["code", "valueCodeableConcept"])?;
        check_exact_single_cc(
            comp0
                .get("code")
                .ok_or(EngineError::Malformed("component.code required"))?,
            SYS_LOINC,
            "48018-6",
            Some("Gene studied [ID]"),
            None,
        )?;
        let gene_cc = comp0
            .get("valueCodeableConcept")
            .ok_or(EngineError::Malformed("component.valueCodeableConcept required"))?;
        check_valid_cc(gene_cc, 4)?;

        let val_cc = obs
            .get("valueCodeableConcept")
            .ok_or(EngineError::Malformed("Genotype.valueCodeableConcept required"))?;
        check_valid_cc(val_cc, 1)?;
        let dip_str = val_cc
            .get("text")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("Genotype valueCodeableConcept.text required"))?;
        validate_text(dip_str, 64)?;
        let val_codings = val_cc.get("coding").and_then(|v| v.as_array());

        if let Some(gi) = match_builtin_gene(gene_cc)? {
            if ((seen_builtin_mask >> gi) & 1) != 0 {
                return Err(EngineError::Malformed("duplicate built-in pharmacogene"));
            }
            seen_builtin_mask |= 1u16 << gi;
            let g = &GENES[gi];
            if let Some(code_idx) = find_diplotype(gi, dip_str.as_bytes()) {
                if let Some(arr) = val_codings {
                    if !arr.is_empty() {
                        let expected = format!("{} {dip_str}", g.gene);
                        let c0 = &arr[0];
                        if c0.get("system").and_then(|v| v.as_str()) != Some(SYS_CPIC_DIP)
                            || c0.get("code").and_then(|v| v.as_str()) != Some(expected.as_str())
                        {
                            return Err(EngineError::Malformed("mismatched CPIC diplotype coding"));
                        }
                        if let Some(d) = c0.get("display").and_then(|v| v.as_str()) {
                            if d != expected {
                                return Err(EngineError::Malformed(
                                    "mismatched CPIC diplotype coding.display",
                                ));
                            }
                        }
                    }
                }
                let pheno = g.diplotypes[code_idx as usize].phenotype;
                tracked.push(TrackedGenotype {
                    entry_idx: ei,
                    is_builtin_gene: true,
                    gene_idx: gi,
                    custom_cc: None,
                    dip: String::from(dip_str),
                    pheno,
                    is_builtin_dip: true,
                    seen_pheno: false,
                    seen_rules_mask: 0,
                });
            } else {
                if val_codings.is_some_and(|a| !a.is_empty()) {
                    return Err(EngineError::Malformed(
                        "escape diplotype must not carry valueCodeableConcept.coding",
                    ));
                }
                tracked.push(TrackedGenotype {
                    entry_idx: ei,
                    is_builtin_gene: true,
                    gene_idx: gi,
                    custom_cc: None,
                    dip: String::from(dip_str),
                    pheno: Phenotype::Indeterminate,
                    is_builtin_dip: false,
                    seen_pheno: false,
                    seen_rules_mask: 0,
                });
            }
        } else {
            if val_codings.is_some_and(|a| !a.is_empty()) {
                return Err(EngineError::Malformed(
                    "custom gene diplotype must not carry valueCodeableConcept.coding",
                ));
            }
            if custom_ccs.iter().any(|prev| json_eq(prev, gene_cc)) {
                return Err(EngineError::Malformed("duplicate custom pharmacogene"));
            }
            custom_ccs.push(gene_cc.clone());
            tracked.push(TrackedGenotype {
                entry_idx: ei,
                is_builtin_gene: false,
                gene_idx: 0,
                custom_cc: Some(gene_cc.clone()),
                dip: String::from(dip_str),
                pheno: Phenotype::Indeterminate,
                is_builtin_dip: false,
                seen_pheno: false,
                seen_rules_mask: 0,
            });
        }
    }

    // 5. Anti-tamper validate all derived Phenotype Observations
    for &ei in &pheno_entries {
        let obs = entries[ei].get("resource").unwrap();
        check_keys(
            obs,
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
                "valueCodeableConcept",
                "interpretation",
                "derivedFrom",
                "component",
            ],
        )?;
        check_derived_meta(obs, P_PHENOTYPE)?;
        if obs.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("Phenotype.status must be \"final\""));
        }
        check_obs_categories(obs)?;
        check_exact_single_cc(
            obs.get("code").unwrap(),
            SYS_LOINC,
            "53040-2",
            Some("Genetic variation's effect on drug metabolism"),
            None,
        )?;
        let subj = obs
            .get("subject")
            .ok_or(EngineError::Malformed("Phenotype.subject required"))?;
        if ref_map.get(parse_ref_str(subj)?).copied() != Some(pat_i) {
            return Err(EngineError::Malformed("Phenotype.subject mismatch"));
        }
        if obs.get("effectiveDateTime").and_then(|v| v.as_str()) != Some(test_date) {
            return Err(EngineError::Malformed("Phenotype.effectiveDateTime mismatch"));
        }
        check_performer(obs, &ref_map, org_idx)?;

        let df = obs
            .get("derivedFrom")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("Phenotype.derivedFrom must have length 1"))?;
        let geno_idx = ref_map
            .get(parse_ref_str(&df[0])?)
            .copied()
            .ok_or(EngineError::Malformed("dangling Phenotype.derivedFrom"))?;
        let tg = tracked
            .iter_mut()
            .find(|t| t.entry_idx == geno_idx)
            .ok_or(EngineError::Malformed("Phenotype.derivedFrom must target Genotype"))?;
        if tg.seen_pheno {
            return Err(EngineError::Malformed("duplicate Phenotype for same Genotype"));
        }
        tg.seen_pheno = true;

        let pm = tg.pheno.meta();
        check_exact_single_cc(
            obs.get("valueCodeableConcept")
                .ok_or(EngineError::Malformed("Phenotype.valueCodeableConcept required"))?,
            SYS_LOINC,
            pm.loinc_code,
            Some(pm.loinc_display),
            Some(pm.display),
        )?;
        let interps = obs
            .get("interpretation")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("Phenotype.interpretation must have length 1"))?;
        check_exact_single_cc(
            &interps[0],
            SYS_OBS_INTERP,
            pm.interp_code,
            Some(pm.interp_display),
            None,
        )?;

        let comps = obs
            .get("component")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("Phenotype.component must have length 1"))?;
        let c0 = &comps[0];
        check_keys(c0, &["code", "valueCodeableConcept"])?;
        check_exact_single_cc(
            c0.get("code")
                .ok_or(EngineError::Malformed("component.code required"))?,
            SYS_LOINC,
            "48018-6",
            Some("Gene studied [ID]"),
            None,
        )?;
        let gene_vcc = c0
            .get("valueCodeableConcept")
            .ok_or(EngineError::Malformed("component.valueCodeableConcept required"))?;
        if tg.is_builtin_gene {
            let g = &GENES[tg.gene_idx];
            check_exact_single_cc(
                gene_vcc,
                SYS_HGNC,
                g.hgnc_id,
                Some(g.hgnc_symbol),
                Some(g.gene),
            )?;
        } else if let Some(ref exp_cc) = tg.custom_cc {
            if !json_eq(gene_vcc, exp_cc) {
                return Err(EngineError::Malformed("Phenotype gene-studied mismatch"));
            }
        }
    }

    // 6. Anti-tamper validate all derived TherapeuticImplication Observations
    for &ei in &imp_entries {
        let obs = entries[ei].get("resource").unwrap();
        check_keys(
            obs,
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
                "interpretation",
                "note",
                "derivedFrom",
                "component",
            ],
        )?;
        check_derived_meta(obs, P_THERAPEUTIC_IMPLICATION)?;
        if obs.get("status").and_then(|v| v.as_str()) != Some("final") {
            return Err(EngineError::Malformed("TherapeuticImplication.status must be \"final\""));
        }
        check_obs_categories(obs)?;
        let subj = obs
            .get("subject")
            .ok_or(EngineError::Malformed("TherapeuticImplication.subject required"))?;
        if ref_map.get(parse_ref_str(subj)?).copied() != Some(pat_i) {
            return Err(EngineError::Malformed("TherapeuticImplication.subject mismatch"));
        }
        if obs.get("effectiveDateTime").and_then(|v| v.as_str()) != Some(test_date) {
            return Err(EngineError::Malformed(
                "TherapeuticImplication.effectiveDateTime mismatch",
            ));
        }
        check_performer(obs, &ref_map, org_idx)?;

        let df = obs
            .get("derivedFrom")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed(
                "TherapeuticImplication.derivedFrom must have length 1",
            ))?;
        let geno_idx = ref_map
            .get(parse_ref_str(&df[0])?)
            .copied()
            .ok_or(EngineError::Malformed("dangling TherapeuticImplication.derivedFrom"))?;
        let tg = tracked
            .iter_mut()
            .find(|t| t.entry_idx == geno_idx)
            .ok_or(EngineError::Malformed(
                "TherapeuticImplication.derivedFrom must target Genotype",
            ))?;
        if !tg.is_builtin_gene || !tg.is_builtin_dip {
            return Err(EngineError::Malformed(
                "custom or escape genotype cannot have derived CPIC implications",
            ));
        }
        let g = &GENES[tg.gene_idx];
        let rules = alerts_for(tg.gene_idx, tg.pheno);
        if rules.is_empty() {
            return Err(EngineError::Malformed("genotype has 0 CPIC therapeutic implications"));
        }

        let comps = obs
            .get("component")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 3)
            .ok_or(EngineError::Malformed("TherapeuticImplication must have 3 components"))?;
        let mut imp_cn: Option<&JsonValue> = None;
        let mut med_cn: Option<&JsonValue> = None;
        let mut conc_cn: Option<&JsonValue> = None;
        for cn in comps {
            let cc = cn
                .get("code")
                .ok_or(EngineError::Malformed("component.code required"))?;
            if check_exact_single_cc(
                cc,
                SYS_TBD_CS,
                "therapeutic-implication",
                Some("Therapeutic Implication"),
                None,
            )
            .is_ok()
            {
                imp_cn = Some(cn);
            } else if check_exact_single_cc(
                cc,
                SYS_LOINC,
                "51963-7",
                Some("Medication assessed [ID]"),
                None,
            )
            .is_ok()
            {
                med_cn = Some(cn);
            } else if check_exact_single_cc(
                cc,
                SYS_TBD_CS,
                "conclusion-string",
                Some("Conclusion Text"),
                None,
            )
            .is_ok()
            {
                conc_cn = Some(cn);
            } else {
                return Err(EngineError::Malformed(
                    "unexpected TherapeuticImplication component.code",
                ));
            }
        }
        let (Some(imp_c), Some(med_c), Some(conc_c)) = (imp_cn, med_cn, conc_cn) else {
            return Err(EngineError::Malformed(
                "TherapeuticImplication missing required component",
            ));
        };
        check_keys(imp_c, &["code", "valueCodeableConcept"])?;
        check_keys(med_c, &["code", "valueCodeableConcept"])?;
        check_keys(conc_c, &["code", "valueString"])?;

        let med_vcc = med_c
            .get("valueCodeableConcept")
            .ok_or(EngineError::Malformed("medication valueCodeableConcept required"))?;
        check_valid_cc(med_vcc, 1)?;
        let med_c0 = &med_vcc
            .get("coding")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("medication coding required"))?[0];
        if med_c0.get("system").and_then(|v| v.as_str()) != Some(SYS_RXNORM) {
            return Err(EngineError::Malformed("medication must use RxNorm"));
        }
        let rxnorm_code = med_c0
            .get("code")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("medication RxNorm code required"))?;
        let med_text = med_vcc
            .get("text")
            .and_then(|v| v.as_str())
            .ok_or(EngineError::Malformed("medication text required"))?;

        let (rule_idx, rule) = rules
            .iter()
            .enumerate()
            .find(|(_, r)| r.rxnorm == rxnorm_code && r.drug == med_text)
            .ok_or(EngineError::Malformed(
                "TherapeuticImplication does not match any CPIC rule for this genotype",
            ))?;
        if let Some(d) = med_c0.get("display").and_then(|v| v.as_str()) {
            if d != rule.drug {
                return Err(EngineError::Malformed("mismatched medication display"));
            }
        }
        if rule_idx < 32 {
            let bit = 1u32 << (rule_idx as u32);
            if (tg.seen_rules_mask & bit) != 0 {
                return Err(EngineError::Malformed("duplicate TherapeuticImplication for rule"));
            }
            tg.seen_rules_mask |= bit;
        }

        // Verify code
        let exp_code_text = format!("CPIC Drug-Gene Implication: {} / {}", rule.drug, g.gene);
        let obs_code = obs.get("code").unwrap();
        if check_exact_single_cc(
            obs_code,
            SYS_TBD_CS,
            "therapeutic-implication",
            Some("Therapeutic Implication"),
            Some(&exp_code_text),
        )
        .is_err()
            && check_exact_single_cc(
                obs_code,
                SYS_TBD_CS,
                "therapeutic-implication",
                Some("Therapeutic Implication"),
                None,
            )
            .is_err()
        {
            return Err(EngineError::Malformed("mismatched TherapeuticImplication.code"));
        }

        // Verify severity interpretation
        let (sev_code, sev_disp) = rule.severity_interp();
        let interps = obs
            .get("interpretation")
            .and_then(|v| v.as_array())
            .filter(|a| a.len() == 1)
            .ok_or(EngineError::Malformed("TherapeuticImplication.interpretation required"))?;
        check_exact_single_cc(
            &interps[0],
            SYS_OBS_INTERP,
            sev_code,
            Some(sev_disp),
            Some(rule.severity),
        )?;

        // Verify component:therapeutic-implication
        let pm = tg.pheno.meta();
        let exp_imp_text = format!(
            "{} {} ({}): {}",
            g.gene, tg.dip, pm.display, rule.implication
        );
        check_exact_single_cc(
            imp_c
                .get("valueCodeableConcept")
                .ok_or(EngineError::Malformed("implication valueCodeableConcept required"))?,
            SYS_LOINC,
            pm.loinc_code,
            Some(pm.loinc_display),
            Some(&exp_imp_text),
        )?;

        // Verify component:conclusion-string
        if conc_c.get("valueString").and_then(|v| v.as_str()) != Some(rule.recommendation) {
            return Err(EngineError::Malformed(
                "TherapeuticImplication recommendation mismatch",
            ));
        }

        // Verify note[]
        let notes = obs
            .get("note")
            .and_then(|v| v.as_array())
            .ok_or(EngineError::Malformed("TherapeuticImplication.note required"))?;
        let expected_notes = if rule.guideline_url.is_empty() { 1 } else { 2 };
        if notes.len() != expected_notes {
            return Err(EngineError::Malformed("unexpected TherapeuticImplication.note count"));
        }
        check_keys(&notes[0], &["text"])?;
        let exp_n0 = format!("Recommendation: {}{CPIC_SNAPSHOT_NOTE}", rule.recommendation);
        if notes[0].get("text").and_then(|v| v.as_str()) != Some(exp_n0.as_str()) {
            return Err(EngineError::Malformed("TherapeuticImplication note[0] mismatch"));
        }
        if expected_notes == 2 {
            check_keys(&notes[1], &["text"])?;
            let exp_n1 = format!("CPIC Guideline: https://cpicpgx.org/guidelines/{}", rule.guideline_url);
            if notes[1].get("text").and_then(|v| v.as_str()) != Some(exp_n1.as_str()) {
                return Err(EngineError::Malformed("TherapeuticImplication note[1] mismatch"));
            }
        }
    }

    // 7. Anti-tamper validate DiagnosticReport.conclusion (if present)
    if let Some(conc) = rep_res.get("conclusion") {
        let cs = conc
            .as_str()
            .ok_or(EngineError::Malformed("DiagnosticReport.conclusion must be string"))?;
        let (mut high, mut moderate, mut low) = (0usize, 0usize, 0usize);
        for t in &tracked {
            if t.is_builtin_gene && t.is_builtin_dip {
                for r in alerts_for(t.gene_idx, t.pheno) {
                    match r.severity {
                        "high" => high += 1,
                        "moderate" => moderate += 1,
                        _ => low += 1,
                    }
                }
            }
        }
        let exp_conc = conclusion_text(tracked.len(), high, moderate, low);
        if cs != exp_conc {
            return Err(EngineError::Malformed(
                "DiagnosticReport.conclusion does not match deterministic CPIC summary",
            ));
        }
    }

    // 8. Canonicalize gene order (built-in 0..14 sorted by gene_idx, then custom in input order)
    let mut lean_components: Vec<JsonValue> = Vec::with_capacity(tracked.len());
    for gi in 0..NUM_GENES {
        if let Some(t) = tracked.iter().find(|x| x.is_builtin_gene && x.gene_idx == gi) {
            let g = &GENES[gi];
            if t.is_builtin_dip {
                // Single TPK2 concept! (1-2 bytes wire)
                let label = format!("{} {}", g.gene, t.dip);
                lean_components.push(jobj(vec![(
                    "code",
                    jobj(vec![(
                        "coding",
                        JsonValue::Array(vec![jobj(vec![
                            ("system", js(SYS_CPIC_DIP)),
                            ("code", js(&label)),
                        ])]),
                    )]),
                )]));
            } else {
                lean_components.push(jobj(vec![
                    ("code", jobj(vec![("text", js(g.gene))])),
                    ("valueString", js(&t.dip)),
                ]));
            }
        }
    }
    for t in &tracked {
        if !t.is_builtin_gene {
            if let Some(ref cc) = t.custom_cc {
                lean_components.push(jobj(vec![
                    ("code", cc.clone()),
                    ("valueString", js(&t.dip)),
                ]));
            }
        }
    }

    // Assemble super-lean FHIR Bundle
    let mut lean_entries = Vec::with_capacity(4);
    lean_entries.push(jobj(vec![("resource", jobj(lean_pat))]));
    if let Some(org) = lean_org {
        lean_entries.push(jobj(vec![("resource", org)]));
    }
    lean_entries.push(jobj(vec![(
        "resource",
        jobj(vec![
            ("resourceType", js("DiagnosticReport")),
            ("effectiveDateTime", js(test_date)),
        ]),
    )]));
    lean_entries.push(jobj(vec![(
        "resource",
        jobj(vec![
            ("resourceType", js("Observation")),
            ("component", JsonValue::Array(lean_components)),
        ]),
    )]));

    Ok(jobj(vec![
        ("resourceType", js("Bundle")),
        (
            "meta",
            jobj(vec![("profile", JsonValue::Array(vec![js(P_BUNDLE)]))]),
        ),
        ("type", js("collection")),
        ("entry", JsonValue::Array(lean_entries)),
    ]))
}

// ---------------------------------------------------------------------------
// Hydrate: Deterministically Expand Lean FHIR Bundle -> Genomics Reporting 3.0.0
// ---------------------------------------------------------------------------

fn obs_meta(profile: &str, derived: bool) -> JsonValue {
    let mut fields = vec![("profile", JsonValue::Array(vec![js(profile)]))];
    if derived {
        fields.push((
            "tag",
            JsonValue::Array(vec![jcoding(
                SYS_CODEC_PROV,
                CODEC_DERIVED_CODE,
                CODEC_DERIVED_DISP,
            )]),
        ));
    }
    jobj(fields)
}

fn obs_categories() -> JsonValue {
    JsonValue::Array(vec![
        jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(SYS_OBS_CAT, "laboratory", "Laboratory")]),
        )]),
        jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(SYS_V2_0074, "GE", "Genetics")]),
        )]),
    ])
}

fn gene_component(g: &GeneDef) -> JsonValue {
    JsonValue::Array(vec![jobj(vec![
        (
            "code",
            jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(SYS_LOINC, "48018-6", "Gene studied [ID]")]),
            )]),
        ),
        (
            "valueCodeableConcept",
            jobj(vec![
                (
                    "coding",
                    JsonValue::Array(vec![jcoding(SYS_HGNC, g.hgnc_id, g.hgnc_symbol)]),
                ),
                ("text", js(g.gene)),
            ]),
        ),
    ])])
}

fn custom_gene_component(cc: &JsonValue) -> JsonValue {
    JsonValue::Array(vec![jobj(vec![
        (
            "code",
            jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(SYS_LOINC, "48018-6", "Gene studied [ID]")]),
            )]),
        ),
        ("valueCodeableConcept", cc.clone()),
    ])])
}

fn build_genotype_obs(
    g: &GeneDef,
    dip: &str,
    is_builtin: bool,
    test_date: &str,
    has_lab: bool,
) -> JsonValue {
    let mut val_fields = Vec::new();
    if is_builtin {
        let label = format!("{} {dip}", g.gene);
        val_fields.push((
            "coding",
            JsonValue::Array(vec![jcoding(SYS_CPIC_DIP, &label, &label)]),
        ));
    }
    val_fields.push(("text", js(dip)));

    let mut fields = vec![
        ("resourceType", js("Observation")),
        ("id", js(&format!("geno-{}", g.slug))),
        ("meta", obs_meta(P_GENOTYPE, false)),
        ("status", js("final")),
        ("category", obs_categories()),
        (
            "code",
            jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(SYS_LOINC, "84413-4", "Genotype display name")]),
            )]),
        ),
        ("subject", jref("resource:0")),
        ("effectiveDateTime", js(test_date)),
    ];
    if has_lab {
        fields.push(("performer", JsonValue::Array(vec![jref("resource:1")])));
    }
    fields.push(("valueCodeableConcept", jobj(val_fields)));
    fields.push(("component", gene_component(g)));
    jobj(fields)
}

fn build_phenotype_obs(
    g: &GeneDef,
    pheno: Phenotype,
    geno_ref: usize,
    test_date: &str,
    has_lab: bool,
) -> JsonValue {
    let pm = pheno.meta();
    let mut fields = vec![
        ("resourceType", js("Observation")),
        ("id", js(&format!("pheno-{}", g.slug))),
        ("meta", obs_meta(P_PHENOTYPE, true)),
        ("status", js("final")),
        ("category", obs_categories()),
        (
            "code",
            jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(
                    SYS_LOINC,
                    "53040-2",
                    "Genetic variation's effect on drug metabolism",
                )]),
            )]),
        ),
        ("subject", jref("resource:0")),
        ("effectiveDateTime", js(test_date)),
    ];
    if has_lab {
        fields.push(("performer", JsonValue::Array(vec![jref("resource:1")])));
    }
    fields.push((
        "valueCodeableConcept",
        jobj(vec![
            (
                "coding",
                JsonValue::Array(vec![jcoding(SYS_LOINC, pm.loinc_code, pm.loinc_display)]),
            ),
            ("text", js(pm.display)),
        ]),
    ));
    fields.push((
        "interpretation",
        JsonValue::Array(vec![jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(
                SYS_OBS_INTERP,
                pm.interp_code,
                pm.interp_display,
            )]),
        )])]),
    ));
    fields.push((
        "derivedFrom",
        JsonValue::Array(vec![jref(&format!("resource:{geno_ref}"))]),
    ));
    fields.push(("component", gene_component(g)));
    jobj(fields)
}

fn build_custom_genotype_obs(
    custom_num: usize,
    gene_cc: &JsonValue,
    dip: &str,
    test_date: &str,
    has_lab: bool,
) -> JsonValue {
    let mut fields = vec![
        ("resourceType", js("Observation")),
        ("id", js(&format!("geno-custom-{custom_num}"))),
        ("meta", obs_meta(P_GENOTYPE, false)),
        ("status", js("final")),
        ("category", obs_categories()),
        (
            "code",
            jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(SYS_LOINC, "84413-4", "Genotype display name")]),
            )]),
        ),
        ("subject", jref("resource:0")),
        ("effectiveDateTime", js(test_date)),
    ];
    if has_lab {
        fields.push(("performer", JsonValue::Array(vec![jref("resource:1")])));
    }
    fields.push(("valueCodeableConcept", jobj(vec![("text", js(dip))])));
    fields.push(("component", custom_gene_component(gene_cc)));
    jobj(fields)
}

fn build_custom_phenotype_obs(
    custom_num: usize,
    gene_cc: &JsonValue,
    geno_ref: usize,
    test_date: &str,
    has_lab: bool,
) -> JsonValue {
    let pm = Phenotype::Indeterminate.meta();
    let mut fields = vec![
        ("resourceType", js("Observation")),
        ("id", js(&format!("pheno-custom-{custom_num}"))),
        ("meta", obs_meta(P_PHENOTYPE, true)),
        ("status", js("final")),
        ("category", obs_categories()),
        (
            "code",
            jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(
                    SYS_LOINC,
                    "53040-2",
                    "Genetic variation's effect on drug metabolism",
                )]),
            )]),
        ),
        ("subject", jref("resource:0")),
        ("effectiveDateTime", js(test_date)),
    ];
    if has_lab {
        fields.push(("performer", JsonValue::Array(vec![jref("resource:1")])));
    }
    fields.push((
        "valueCodeableConcept",
        jobj(vec![
            (
                "coding",
                JsonValue::Array(vec![jcoding(SYS_LOINC, pm.loinc_code, pm.loinc_display)]),
            ),
            ("text", js(pm.display)),
        ]),
    ));
    fields.push((
        "interpretation",
        JsonValue::Array(vec![jobj(vec![(
            "coding",
            JsonValue::Array(vec![jcoding(
                SYS_OBS_INTERP,
                pm.interp_code,
                pm.interp_display,
            )]),
        )])]),
    ));
    fields.push((
        "derivedFrom",
        JsonValue::Array(vec![jref(&format!("resource:{geno_ref}"))]),
    ));
    fields.push(("component", custom_gene_component(gene_cc)));
    jobj(fields)
}

#[allow(clippy::too_many_arguments)]
fn build_implication_obs(
    imp_num: usize,
    g: &GeneDef,
    dip: &str,
    pheno: Phenotype,
    rule: &AlertRule,
    geno_ref: usize,
    test_date: &str,
    has_lab: bool,
) -> JsonValue {
    let pm = pheno.meta();
    let (sev_code, sev_disp) = rule.severity_interp();

    let mut notes = vec![jobj(vec![(
        "text",
        js(&format!("Recommendation: {}{CPIC_SNAPSHOT_NOTE}", rule.recommendation)),
    )])];
    if !rule.guideline_url.is_empty() {
        notes.push(jobj(vec![(
            "text",
            js(&format!("CPIC Guideline: https://cpicpgx.org/guidelines/{}", rule.guideline_url)),
        )]));
    }

    let components = JsonValue::Array(vec![
        jobj(vec![
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(
                        SYS_TBD_CS,
                        "therapeutic-implication",
                        "Therapeutic Implication",
                    )]),
                )]),
            ),
            (
                "valueCodeableConcept",
                jobj(vec![
                    (
                        "coding",
                        JsonValue::Array(vec![jcoding(SYS_LOINC, pm.loinc_code, pm.loinc_display)]),
                    ),
                    (
                        "text",
                        js(&format!(
                            "{} {dip} ({}): {}",
                            g.gene, pm.display, rule.implication
                        )),
                    ),
                ]),
            ),
        ]),
        jobj(vec![
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(
                        SYS_LOINC,
                        "51963-7",
                        "Medication assessed [ID]",
                    )]),
                )]),
            ),
            (
                "valueCodeableConcept",
                jobj(vec![
                    (
                        "coding",
                        JsonValue::Array(vec![jcoding(SYS_RXNORM, rule.rxnorm, rule.drug)]),
                    ),
                    ("text", js(rule.drug)),
                ]),
            ),
        ]),
        jobj(vec![
            (
                "code",
                jobj(vec![(
                    "coding",
                    JsonValue::Array(vec![jcoding(
                        SYS_TBD_CS,
                        "conclusion-string",
                        "Conclusion Text",
                    )]),
                )]),
            ),
            ("valueString", js(rule.recommendation)),
        ]),
    ]);

    let mut fields = vec![
        ("resourceType", js("Observation")),
        ("id", js(&format!("implication-{imp_num}"))),
        ("meta", obs_meta(P_THERAPEUTIC_IMPLICATION, true)),
        ("status", js("final")),
        ("category", obs_categories()),
        (
            "code",
            jobj(vec![
                (
                    "coding",
                    JsonValue::Array(vec![jcoding(
                        SYS_TBD_CS,
                        "therapeutic-implication",
                        "Therapeutic Implication",
                    )]),
                ),
                (
                    "text",
                    js(&format!("CPIC Drug-Gene Implication: {} / {}", rule.drug, g.gene)),
                ),
            ]),
        ),
        ("subject", jref("resource:0")),
        ("effectiveDateTime", js(test_date)),
    ];
    if has_lab {
        fields.push(("performer", JsonValue::Array(vec![jref("resource:1")])));
    }
    fields.push((
        "interpretation",
        JsonValue::Array(vec![jobj(vec![
            (
                "coding",
                JsonValue::Array(vec![jcoding(SYS_OBS_INTERP, sev_code, sev_disp)]),
            ),
            ("text", js(rule.severity)),
        ])]),
    ));
    fields.push(("note", JsonValue::Array(notes)));
    fields.push((
        "derivedFrom",
        JsonValue::Array(vec![jref(&format!("resource:{geno_ref}"))]),
    ));
    fields.push(("component", components));
    jobj(fields)
}

fn hydrate_closed_pgx(lean: &JsonValue) -> Result<JsonValue> {
    let entries = lean
        .get("entry")
        .and_then(|v| v.as_array())
        .ok_or(EngineError::Malformed("lean pgx-cpic Bundle missing entry"))?;

    let mut pat_src: Option<&JsonValue> = None;
    let mut org_name: Option<&str> = None;
    let mut test_date: Option<&str> = None;
    let mut obs_comps: Option<&[JsonValue]> = None;

    for e in entries {
        let res = e
            .get("resource")
            .ok_or(EngineError::Malformed("lean entry missing resource"))?;
        match res.get("resourceType").and_then(|v| v.as_str()) {
            Some("Patient") => pat_src = Some(res),
            Some("Organization") => {
                org_name = res.get("name").and_then(|v| v.as_str());
            }
            Some("DiagnosticReport") => {
                test_date = res.get("effectiveDateTime").and_then(|v| v.as_str());
            }
            Some("Observation") => {
                obs_comps = res.get("component").and_then(|v| v.as_array());
            }
            _ => return Err(EngineError::Malformed("unexpected resource in lean pgx-cpic bundle")),
        }
    }

    let pat_src = pat_src.ok_or(EngineError::Malformed("lean pgx-cpic missing Patient"))?;
    let test_date = test_date
        .filter(|d| is_valid_ymd(d))
        .ok_or(EngineError::Malformed("lean pgx-cpic missing valid testDate"))?;
    let obs_comps = obs_comps
        .filter(|a| !a.is_empty())
        .ok_or(EngineError::Malformed("lean pgx-cpic missing genotype components"))?;

    let mut builtin_calls: Vec<(usize, String, Phenotype, bool)> = Vec::new();
    let mut custom_calls: Vec<(JsonValue, String)> = Vec::new();

    for comp in obs_comps {
        let code = comp
            .get("code")
            .ok_or(EngineError::Malformed("lean component missing code"))?;
        if let Some(vs) = comp.get("valueString").and_then(|v| v.as_str()) {
            // Either escape diplotype on built-in gene OR custom gene
            if code.get("coding").is_none() {
                if let Some(gname) = code.get("text").and_then(|v| v.as_str()) {
                    if let Some(gi) = find_gene(gname.as_bytes()) {
                        builtin_calls.push((gi, String::from(vs), Phenotype::Indeterminate, false));
                        continue;
                    }
                }
            }
            custom_calls.push((code.clone(), String::from(vs)));
        } else {
            // Built-in CPIC diplotype coding: "GENE DIP"
            let c0 = code
                .get("coding")
                .and_then(|v| v.as_array())
                .and_then(|a| a.first())
                .ok_or(EngineError::Malformed("lean built-in component missing coding"))?;
            let label = c0
                .get("code")
                .and_then(|v| v.as_str())
                .ok_or(EngineError::Malformed("lean built-in component missing code"))?;
            let (gname, dip) = label
                .split_once(' ')
                .ok_or(EngineError::Malformed("invalid CPIC diplotype label"))?;
            let gi = find_gene(gname.as_bytes())
                .ok_or(EngineError::Malformed("unknown built-in gene in lean bundle"))?;
            let dip_idx = find_diplotype(gi, dip.as_bytes())
                .ok_or(EngineError::Malformed("unknown built-in diplotype in lean bundle"))?;
            let pheno = GENES[gi].diplotypes[dip_idx as usize].phenotype;
            builtin_calls.push((gi, String::from(dip), pheno, true));
        }
    }

    let has_lab = org_name.is_some();
    let report_idx = if has_lab { 2 } else { 1 };
    let obs_base = report_idx + 1;
    let total_tested = builtin_calls.len() + custom_calls.len();

    let (mut high, mut moderate, mut low) = (0usize, 0usize, 0usize);
    for &(gi, _, pheno, is_builtin) in &builtin_calls {
        if is_builtin {
            for r in alerts_for(gi, pheno) {
                match r.severity {
                    "high" => high += 1,
                    "moderate" => moderate += 1,
                    _ => low += 1,
                }
            }
        }
    }
    let total_alerts = high + moderate + low;
    let imp_base = obs_base + total_tested * 2;

    let mut out_entries: Vec<JsonValue> = Vec::with_capacity(imp_base + total_alerts);
    let push_entry = |list: &mut Vec<JsonValue>, res: JsonValue| {
        let idx = list.len();
        list.push(jobj(vec![
            ("fullUrl", js(&format!("resource:{idx}"))),
            ("resource", res),
        ]));
    };

    // 1. Patient
    let mut pat_fields = vec![
        ("resourceType", js("Patient")),
        ("id", js("0")),
        (
            "meta",
            jobj(vec![("profile", JsonValue::Array(vec![js(P_PATIENT)]))]),
        ),
    ];
    if let Some(n) = pat_src.get("name") {
        pat_fields.push(("name", n.clone()));
    }
    if let Some(bd) = pat_src.get("birthDate") {
        pat_fields.push(("birthDate", bd.clone()));
    }
    push_entry(&mut out_entries, jobj(pat_fields));

    // 2. Optional Organization
    if let Some(lab) = org_name {
        push_entry(
            &mut out_entries,
            jobj(vec![
                ("resourceType", js("Organization")),
                ("id", js("1")),
                (
                    "meta",
                    jobj(vec![("profile", JsonValue::Array(vec![js(P_ORGANIZATION)]))]),
                ),
                ("name", js(lab)),
            ]),
        );
    }

    // 3. DiagnosticReport
    let mut result_refs: Vec<JsonValue> = Vec::with_capacity(total_tested * 2 + total_alerts);
    for ti in 0..total_tested {
        let geno_ref = obs_base + ti * 2;
        result_refs.push(jref(&format!("resource:{geno_ref}")));
        result_refs.push(jref(&format!("resource:{}", geno_ref + 1)));
    }
    for ai in 0..total_alerts {
        result_refs.push(jref(&format!("resource:{}", imp_base + ai)));
    }
    let mut rep_fields = vec![
        ("resourceType", js("DiagnosticReport")),
        ("id", js("pgx-report")),
        (
            "meta",
            jobj(vec![("profile", JsonValue::Array(vec![js(P_GENOMIC_REPORT)]))]),
        ),
        ("status", js("final")),
        (
            "category",
            JsonValue::Array(vec![jobj(vec![(
                "coding",
                JsonValue::Array(vec![jcoding(SYS_V2_0074, "GE", "Genetics")]),
            )])]),
        ),
        (
            "code",
            jobj(vec![
                (
                    "coding",
                    JsonValue::Array(vec![jcoding(
                        SYS_LOINC,
                        "51969-4",
                        "Genetic analysis report",
                    )]),
                ),
                ("text", js(REPORT_CODE_TEXT)),
            ]),
        ),
        ("subject", jref("resource:0")),
        ("effectiveDateTime", js(test_date)),
    ];
    if has_lab {
        rep_fields.push(("performer", JsonValue::Array(vec![jref("resource:1")])));
    }
    rep_fields.push(("result", JsonValue::Array(result_refs)));
    rep_fields.push((
        "conclusion",
        js(&conclusion_text(total_tested, high, moderate, low)),
    ));
    push_entry(&mut out_entries, jobj(rep_fields));

    // 4a. Built-in Genotype & Phenotype Observations
    for (ti, (gi, dip, pheno, is_builtin)) in builtin_calls.iter().enumerate() {
        let g = &GENES[*gi];
        let geno_ref = obs_base + ti * 2;
        push_entry(
            &mut out_entries,
            build_genotype_obs(g, dip, *is_builtin, test_date, has_lab),
        );
        push_entry(
            &mut out_entries,
            build_phenotype_obs(g, *pheno, geno_ref, test_date, has_lab),
        );
    }

    // 4b. Custom Genotype & Indeterminate Phenotype Observations
    for (ci, (gene_cc, dip)) in custom_calls.iter().enumerate() {
        let geno_ref = obs_base + (builtin_calls.len() + ci) * 2;
        push_entry(
            &mut out_entries,
            build_custom_genotype_obs(ci + 1, gene_cc, dip, test_date, has_lab),
        );
        push_entry(
            &mut out_entries,
            build_custom_phenotype_obs(ci + 1, gene_cc, geno_ref, test_date, has_lab),
        );
    }

    // 5. Deterministically expanded CPIC Therapeutic Implication Observations
    let mut imp_num = 0usize;
    for (ti, (gi, dip, pheno, is_builtin)) in builtin_calls.iter().enumerate() {
        if !*is_builtin {
            continue;
        }
        let g = &GENES[*gi];
        let geno_ref = obs_base + ti * 2;
        for rule in alerts_for(*gi, *pheno) {
            imp_num += 1;
            push_entry(
                &mut out_entries,
                build_implication_obs(imp_num, g, dip, *pheno, rule, geno_ref, test_date, has_lab),
            );
        }
    }

    Ok(jobj(vec![
        ("resourceType", js("Bundle")),
        (
            "meta",
            jobj(vec![("profile", JsonValue::Array(vec![js(P_BUNDLE)]))]),
        ),
        ("type", js("collection")),
        ("entry", JsonValue::Array(out_entries)),
    ]))
}

// ---------------------------------------------------------------------------
// Hook 1 Implementation
// ---------------------------------------------------------------------------

pub struct PgxInvariantHook;

impl InvariantHook for PgxInvariantHook {
    fn id(&self) -> &'static str {
        "pgx-cpic-v3"
    }

    fn strip(&self, bundle: &JsonValue) -> Result<JsonValue> {
        check_no_dup_keys(bundle, 0)?;
        if !is_closed_pgx_bundle(bundle) {
            // Open-world zero-coercion lossless mode!
            return Ok(bundle.clone());
        }
        strip_closed_pgx(bundle)
    }

    fn hydrate(&self, lean: &JsonValue) -> Result<JsonValue> {
        if !is_closed_pgx_bundle(lean) {
            // Open-world zero-coercion lossless mode!
            return Ok(lean.clone());
        }
        hydrate_closed_pgx(lean)
    }
}
