//! Strict `#![no_std]`, zero-float, zero-panic Full FHIR Lockdown parser for `oncology-mcode`.
//!
//! Accepts ONLY the canonical CODEC-ABI v0.2 card-contents envelope:
//! `{ "bundle": <Shc2OncologyMcodeBundle>, "shlink"?: <ShlInput> }`.
//!
//! Strictly validates every resource against the closed `Shc2OncologyMcodeBundle` profile family
//! (derived from `hl7.fhir.us.mcode#4.0.0`), rejects unknown fields, `contained`, primitive
//! extensions, unauthorized extensions, `entered-in-error`, dangling references, and invalid
//! `codec-derived` `Flag` resources, and guarantees `shc_encode(shc_decode(wire)) === wire`
//! bit-for-bit.

use crate::model::*;
use crate::tables::*;
use shc2_codec_kit::fhir_bundle::{
    check_domain_resource_closed, check_keys, check_no_unexpected_primitive_exts, parse_annotation,
    parse_bundle_envelope, parse_card_input, parse_codeable_concept, parse_human_name,
    parse_identifier, parse_period, parse_quantity_raw, parse_reference, CardInput, JsonDoc,
    NodeId, ParsedBundle, ParsedCodeableConcept, CODEC_DERIVED_CODE, CODEC_PROVENANCE_SYSTEM,
};
use shc2_codec_kit::mem::*;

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

const EXT_LATERALITY: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier";
const EXT_HISTOLOGY_MORPH: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-histology-morphology-behavior";
const EXT_DISEASE_STATUS_EV: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-disease-status-evidence-type";
const EXT_COND_RELATED: &str = "http://hl7.org/fhir/StructureDefinition/condition-related";
const EXT_PROC_INTENT: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent";
const EXT_RT_SESSIONS: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions";
const EXT_RT_DOSE: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume";
const EXT_RT_MOD_TECH: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique";
const EXT_RT_MODALITY: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality";
const EXT_RT_TECHNIQUE: &str =
    "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-technique";

const P_SECONDARY: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-secondary-cancer-condition";
const P_RT_COURSE: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-radiotherapy-course-summary";

fn check_meta_no_tag(doc: &JsonDoc, res_node: NodeId) -> R<()> {
    if let Some(meta) = doc.get_object(res_node, "meta") {
        if doc.get(meta, "tag").is_some() {
            return Err(malformed("meta.tag is not allowed on non-derived resources"));
        }
    }
    Ok(())
}

fn check_flag_meta_tag(doc: &JsonDoc, res_node: NodeId) -> R<()> {
    if let Some(meta) = doc.get_object(res_node, "meta") {
        if let Some(tags) = doc.get_array(meta, "tag") {
            if tags.len() != 1 {
                return Err(malformed("Flag meta.tag must contain at most 1 entry"));
            }
            let t0 = at(tags, 0);
            if doc.get_str(t0, "system") != Some(CODEC_PROVENANCE_SYSTEM)
                || doc.get_str(t0, "code") != Some(CODEC_DERIVED_CODE)
            {
                return Err(malformed("Flag meta.tag must be codec-derived"));
            }
        }
    }
    Ok(())
}

fn push_text<M: Mem>(m: &mut M, text: &mut Buf, s: &str, max_len: usize) -> R<StrRef> {
    validate_text(s.as_bytes(), max_len)?;
    text.push_str(m, s.as_bytes())
}

fn push_uri<M: Mem>(m: &mut M, text: &mut Buf, s: &str, max_len: usize) -> R<StrRef> {
    validate_uri(s.as_bytes(), max_len)?;
    text.push_str(m, s.as_bytes())
}

fn resolve_ref_exact(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    ref_node: NodeId,
    expected_idx: usize,
    err_msg: &'static str,
) -> R<()> {
    let r = parse_reference(doc, ref_node)?;
    match bundle.resolve_ref(doc, r) {
        Some(idx) if idx == expected_idx => Ok(()),
        _ => Err(malformed(err_msg)),
    }
}

fn parse_cc_strict<'a>(doc: &'a JsonDoc, node: NodeId) -> R<ParsedCodeableConcept<'a>> {
    let cc = parse_codeable_concept(doc, node, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    if let Some(t) = cc.text {
        validate_text(t.as_bytes(), MAX_CC_TEXT_LEN)?;
    }
    for i in 0..cc.coding_len() {
        let Some(c) = cc.coding(doc, i) else {
            return Err(malformed("invalid Coding"));
        };
        let sys = c.system.ok_or(malformed("Coding.system is required"))?;
        let code = c.code.ok_or(malformed("Coding.code is required"))?;
        validate_uri(sys.as_bytes(), MAX_CODING_SYSTEM_LEN)?;
        validate_text(code.as_bytes(), MAX_CODING_CODE_LEN)?;
        if let Some(d) = c.display {
            validate_text(d.as_bytes(), MAX_CODING_DISPLAY_LEN)?;
        }
    }
    Ok(cc)
}

fn store_cc<M: Mem>(
    doc: &JsonDoc,
    cc: &ParsedCodeableConcept<'_>,
    m: &mut M,
    text: &mut Buf,
) -> R<CodeableConcept> {
    let mut out = CodeableConcept {
        coding_len: cc.coding_len() as u8,
        ..CodeableConcept::default()
    };
    for i in 0..cc.coding_len() {
        let c = cc.coding(doc, i).ok_or(malformed("invalid Coding"))?;
        let sys = c.system.ok_or(malformed("Coding.system is required"))?;
        let code_s = c.code.ok_or(malformed("Coding.code is required"))?;
        let (system_kind, system) = if let Some(k) = lookup_builtin_system(sys.as_bytes()) {
            (k, StrRef::EMPTY)
        } else {
            (0u8, push_uri(m, text, sys, MAX_CODING_SYSTEM_LEN)?)
        };
        let code = push_text(m, text, code_s, MAX_CODING_CODE_LEN)?;
        let display = if let Some(d) = c.display {
            push_text(m, text, d, MAX_CODING_DISPLAY_LEN)?
        } else {
            StrRef::EMPTY
        };
        put(&mut out.codings, i, Coding { system_kind, system, code, display });
    }
    if let Some(t) = cc.text {
        out.text = push_text(m, text, t, MAX_CC_TEXT_LEN)?;
    }
    Ok(out)
}

fn cc_has_coding(doc: &JsonDoc, cc: &ParsedCodeableConcept<'_>, sys: &str, code: &str) -> bool {
    for i in 0..cc.coding_len() {
        if let Some(c) = cc.coding(doc, i) {
            if c.system == Some(sys) && c.code == Some(code) {
                return true;
            }
        }
    }
    false
}

fn check_single_category(
    doc: &JsonDoc,
    res_node: NodeId,
    expected_sys: &str,
    expected_code: &str,
    err_msg: &'static str,
) -> R<()> {
    let cats = doc.get_array(res_node, "category").ok_or(malformed(err_msg))?;
    if cats.len() != 1 {
        return Err(malformed(err_msg));
    }
    let cc = parse_cc_strict(doc, at(cats, 0))?;
    if cc.coding_len() != 1 || !cc_has_coding(doc, &cc, expected_sys, expected_code) {
        return Err(malformed(err_msg));
    }
    Ok(())
}

fn check_tnm_category_field(doc: &JsonDoc, res_node: NodeId) -> R<()> {
    let cats = doc
        .get_array(res_node, "category")
        .ok_or(malformed("TNM Observation.category is required"))?;
    if cats.len() != 1 {
        return Err(malformed("TNM Observation.category must have 1 entry"));
    }
    let cc = parse_cc_strict(doc, at(cats, 0))?;
    if cc.coding_len() != 1 {
        return Err(malformed("TNM Observation.category must have 1 coding"));
    }
    let c0 = cc.coding(doc, 0).ok_or(malformed("missing category coding"))?;
    if c0.system != Some(OBS_CAT)
        || !matches!(c0.code, Some("exam") | Some("imaging") | Some("laboratory") | Some("procedure"))
    {
        return Err(malformed("invalid TNM Observation.category"));
    }
    Ok(())
}

fn parse_phone_telecom<M: Mem>(
    doc: &JsonDoc,
    res_node: NodeId,
    m: &mut M,
    text: &mut Buf,
) -> R<StrRef> {
    let Some(t_arr) = doc.get_array(res_node, "telecom") else {
        return Ok(StrRef::EMPTY);
    };
    if t_arr.len() != 1 {
        return Err(malformed("telecom must have 1 phone entry when present"));
    }
    let t0 = at(t_arr, 0);
    check_keys(doc, t0, &["system", "value"])?;
    if doc.get_str(t0, "system") != Some("phone") {
        return Err(malformed("telecom.system must be \"phone\""));
    }
    let val = doc.req_str(t0, "value", MAX_PHONE_LEN)?;
    push_text(m, text, val, MAX_PHONE_LEN)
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

fn classify_observation(doc: &JsonDoc, node: NodeId) -> R<ObsKind> {
    let code_node = doc.get_object(node, "code").ok_or(malformed("Observation.code is required"))?;
    let cc = parse_cc_strict(doc, code_node)?;
    if cc_has_coding(doc, &cc, SNOMED, "399537006")
        || cc_has_coding(doc, &cc, SNOMED, "399588009")
        || cc_has_coding(doc, &cc, LOINC, "21908-9")
        || cc_has_coding(doc, &cc, LOINC, "21902-2")
    {
        return Ok(ObsKind::TnmGroup);
    }
    if cc_has_coding(doc, &cc, SNOMED, "399504009")
        || cc_has_coding(doc, &cc, SNOMED, "384625004")
        || cc_has_coding(doc, &cc, LOINC, "21905-5")
        || cc_has_coding(doc, &cc, LOINC, "21899-0")
    {
        return Ok(ObsKind::TnmPrimaryTumor);
    }
    if cc_has_coding(doc, &cc, SNOMED, "399534004")
        || cc_has_coding(doc, &cc, SNOMED, "371494008")
        || cc_has_coding(doc, &cc, LOINC, "21906-3")
        || cc_has_coding(doc, &cc, LOINC, "21900-6")
    {
        return Ok(ObsKind::TnmRegionalNodes);
    }
    if cc_has_coding(doc, &cc, SNOMED, "399387003")
        || cc_has_coding(doc, &cc, SNOMED, "371497001")
        || cc_has_coding(doc, &cc, LOINC, "21907-1")
        || cc_has_coding(doc, &cc, LOINC, "21901-4")
    {
        return Ok(ObsKind::TnmDistantMetastases);
    }
    if cc_has_coding(doc, &cc, LOINC, "97509-4") {
        return Ok(ObsKind::CancerDiseaseStatus);
    }
    if cc_has_coding(doc, &cc, LOINC, "89247-1") {
        return Ok(ObsKind::Ecog);
    }
    if cc_has_coding(doc, &cc, LOINC, "89243-0") {
        return Ok(ObsKind::Karnofsky);
    }
    if cc_has_coding(doc, &cc, LOINC, "69548-6") {
        return Ok(ObsKind::GenomicVariant);
    }
    // Otherwise must be a laboratory TumorMarkerTest or an exam non-TNM CancerStage
    let cats = doc
        .get_array(node, "category")
        .ok_or(malformed("unrecognized Observation (missing category)"))?;
    if cats.len() == 1 {
        let cat_cc = parse_cc_strict(doc, at(cats, 0))?;
        if cc_has_coding(doc, &cat_cc, OBS_CAT, "laboratory") {
            return Ok(ObsKind::TumorMarker);
        }
        if cc_has_coding(doc, &cat_cc, OBS_CAT, "exam") {
            return Ok(ObsKind::CancerStage);
        }
    }
    Err(malformed("unsupported Observation type in oncology-mcode Bundle"))
}

fn is_secondary_condition(doc: &JsonDoc, node: NodeId) -> bool {
    if let Some(exts) = doc.get_array(node, "extension") {
        for &ex in exts {
            if doc.get_str(ex, "url") == Some(EXT_COND_RELATED) {
                return true;
            }
        }
    }
    if let Some(meta) = doc.get_object(node, "meta") {
        if let Some(profs) = doc.get_array(meta, "profile") {
            for &p in profs {
                if doc.as_str(p) == Some(P_SECONDARY) {
                    return true;
                }
            }
        }
    }
    false
}

fn is_radiotherapy_procedure(doc: &JsonDoc, node: NodeId) -> bool {
    if let Some(code_node) = doc.get_object(node, "code") {
        if let Ok(cc) = parse_cc_strict(doc, code_node) {
            if cc_has_coding(doc, &cc, SNOMED, "1217123003") {
                return true;
            }
        }
    }
    if let Some(meta) = doc.get_object(node, "meta") {
        if let Some(profs) = doc.get_array(meta, "profile") {
            for &p in profs {
                if doc.as_str(p) == Some(P_RT_COURSE) {
                    return true;
                }
            }
        }
    }
    false
}

fn parse_u8_ascii_bounded(s: &[u8], max_val: u8) -> Option<u8> {
    if s.is_empty() || (s.len() > 1 && at(s, 0) == b'0') {
        return None;
    }
    let mut v = 0u16;
    for &b in s {
        if !b.is_ascii_digit() {
            return None;
        }
        v = v * 10 + (b - b'0') as u16;
        if v > max_val as u16 {
            return None;
        }
    }
    Some(v as u8)
}

fn parse_tnm_method<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text: &mut Buf,
) -> R<(bool, CodeableConcept)> {
    let m_node = doc
        .get_object(node, "method")
        .ok_or(malformed("TNM Observation.method is required"))?;
    let cc = parse_cc_strict(doc, m_node)?;
    if cc.text.is_none() && cc.coding_len() == 1 {
        if let Some(c0) = cc.coding(doc, 0) {
            if c0.system == Some(SNOMED)
                && c0.code == Some("897275008")
                && (c0.display.is_none()
                    || c0.display == Some("American Joint Committee on Cancer, Cancer Staging Manual, 8th edition neoplasm staging system")
                    || c0.display == Some("American Joint Committee on Cancer, Cancer Staging Manual, 8th edition neoplasm staging system (tumor staging)"))
            {
                return Ok((false, CodeableConcept::default()));
            }
        }
    }
    let stored = store_cc(doc, &cc, m, text)?;
    Ok((true, stored))
}

fn cc_eq(a: &CodeableConcept, b: &CodeableConcept, text: &Buf) -> bool {
    if a.coding_len != b.coding_len || text.slice_ref(a.text) != text.slice_ref(b.text) {
        return false;
    }
    for i in 0..a.coding_len as usize {
        let Some(ca) = a.codings.get(i) else { return false };
        let Some(cb) = b.codings.get(i) else { return false };
        if ca.system_bytes(text) != cb.system_bytes(text)
            || text.slice_ref(ca.code) != text.slice_ref(cb.code)
            || text.slice_ref(ca.display) != text.slice_ref(cb.display)
        {
            return false;
        }
    }
    true
}

/// Strictly parse `{ "bundle": <Shc2OncologyMcodeBundle>, "shlink"?: <ShlInput> }` into `OncologySummary`.
pub fn parse_model_json<M: Mem>(
    m: &mut M,
    input: &[u8],
    text: &mut Buf,
    sum: &mut OncologySummary,
) -> R<()> {
    *sum = OncologySummary::default();
    let doc = JsonDoc::parse(m, input)?;
    let card = parse_card_input(&doc, doc.root, m, text, false)?;
    let bundle_node = match card {
        CardInput::BundleOnly(b) => b,
        CardInput::BundleAndShlink(b, shl) => {
            sum.shlink = shl;
            b
        }
        CardInput::ShlinkOnly(_) => {
            return Err(malformed("bundle is required (link-only not supported)"));
        }
    };

    check_no_unexpected_primitive_exts(&doc, bundle_node, &[])?;
    check_meta_no_tag(&doc, bundle_node)?;

    let bundle = parse_bundle_envelope(&doc, m, bundle_node, "collection", true, true)?;
    if bundle.len() < 2 {
        return Err(malformed("Bundle.entry must contain at least Patient and PrimaryCancerCondition"));
    }

    // -----------------------------------------------------------------------
    // Pass 1: Classify every Bundle entry strictly
    // -----------------------------------------------------------------------
    let mut pat_idx: Option<usize> = None;
    let mut prac_idx: Option<usize> = None;
    let mut org_idx: Option<usize> = None;
    let mut primary_idx: Option<usize> = None;
    let mut secondary_idxs = [0usize; MAX_METASTATIC_SITES];
    let mut secondary_len = 0usize;

    let mut tnm_group_idx: Option<usize> = None;
    let mut tnm_t_idx: Option<usize> = None;
    let mut tnm_n_idx: Option<usize> = None;
    let mut tnm_m_idx: Option<usize> = None;
    let mut cancer_stage_idx: Option<usize> = None;
    let mut disease_status_idx: Option<usize> = None;

    let mut ecog_idx: Option<usize> = None;
    let mut kps_idx: Option<usize> = None;

    let mut bio_idxs = [(0usize, false); MAX_BIOMARKERS]; // (entry_idx, is_variant)
    let mut bio_len = 0usize;

    let mut med_idxs = [0usize; MAX_REGIMENS];
    let mut med_len = 0usize;

    let mut flag_idxs = [0usize; MAX_REGIMENS];
    let mut flag_len = 0usize;

    let mut rt_vol_idxs = [0usize; MAX_RADIATION];
    let mut rt_vol_len = 0usize;

    let mut rt_course_idxs = [0usize; MAX_RADIATION];
    let mut rt_course_len = 0usize;

    let mut surg_idxs = [0usize; MAX_SURGERIES];
    let mut surg_len = 0usize;

    for e in bundle.entries() {
        let rt = doc.str_from_ref(e.resource_type);
        let idx = e.index as usize;
        match rt {
            "Patient" => {
                if pat_idx.is_some() {
                    return Err(malformed("Bundle must contain exactly one Patient"));
                }
                pat_idx = Some(idx);
            }
            "Practitioner" => {
                if prac_idx.is_some() {
                    return Err(malformed("Bundle may contain at most one Practitioner"));
                }
                prac_idx = Some(idx);
            }
            "Organization" => {
                if org_idx.is_some() {
                    return Err(malformed("Bundle may contain at most one Organization"));
                }
                org_idx = Some(idx);
            }
            "Condition" => {
                if is_secondary_condition(&doc, e.resource) {
                    if secondary_len >= MAX_METASTATIC_SITES {
                        return Err(limit("too many secondary cancer Conditions (max 8)"));
                    }
                    put(&mut secondary_idxs, secondary_len, idx);
                    secondary_len += 1;
                } else {
                    if primary_idx.is_some() {
                        return Err(malformed("Bundle must contain exactly one primary cancer Condition"));
                    }
                    primary_idx = Some(idx);
                }
            }
            "Observation" => match classify_observation(&doc, e.resource)? {
                ObsKind::TnmGroup => {
                    if tnm_group_idx.is_some() {
                        return Err(malformed("duplicate TNM Stage Group Observation"));
                    }
                    tnm_group_idx = Some(idx);
                }
                ObsKind::TnmPrimaryTumor => {
                    if tnm_t_idx.is_some() {
                        return Err(malformed("duplicate TNM Primary Tumor Observation"));
                    }
                    tnm_t_idx = Some(idx);
                }
                ObsKind::TnmRegionalNodes => {
                    if tnm_n_idx.is_some() {
                        return Err(malformed("duplicate TNM Regional Nodes Observation"));
                    }
                    tnm_n_idx = Some(idx);
                }
                ObsKind::TnmDistantMetastases => {
                    if tnm_m_idx.is_some() {
                        return Err(malformed("duplicate TNM Distant Metastases Observation"));
                    }
                    tnm_m_idx = Some(idx);
                }
                ObsKind::CancerStage => {
                    if cancer_stage_idx.is_some() {
                        return Err(malformed("duplicate non-TNM Cancer Stage Observation"));
                    }
                    cancer_stage_idx = Some(idx);
                }
                ObsKind::CancerDiseaseStatus => {
                    if disease_status_idx.is_some() {
                        return Err(malformed("duplicate Cancer Disease Status Observation"));
                    }
                    disease_status_idx = Some(idx);
                }
                ObsKind::Ecog => {
                    if ecog_idx.is_some() {
                        return Err(malformed("duplicate ECOG Performance Status Observation"));
                    }
                    ecog_idx = Some(idx);
                }
                ObsKind::Karnofsky => {
                    if kps_idx.is_some() {
                        return Err(malformed("duplicate Karnofsky Performance Status Observation"));
                    }
                    kps_idx = Some(idx);
                }
                ObsKind::GenomicVariant => {
                    if bio_len >= MAX_BIOMARKERS {
                        return Err(limit("too many biomarker Observations (max 24)"));
                    }
                    put(&mut bio_idxs, bio_len, (idx, true));
                    bio_len += 1;
                }
                ObsKind::TumorMarker => {
                    if bio_len >= MAX_BIOMARKERS {
                        return Err(limit("too many biomarker Observations (max 24)"));
                    }
                    put(&mut bio_idxs, bio_len, (idx, false));
                    bio_len += 1;
                }
            },
            "MedicationStatement" => {
                if med_len >= MAX_REGIMENS {
                    return Err(limit("too many MedicationStatement regimens (max 12)"));
                }
                put(&mut med_idxs, med_len, idx);
                med_len += 1;
            }
            "Flag" => {
                if flag_len >= MAX_REGIMENS {
                    return Err(limit("too many immunotherapy Flag resources (max 12)"));
                }
                put(&mut flag_idxs, flag_len, idx);
                flag_len += 1;
            }
            "BodyStructure" => {
                if rt_vol_len >= MAX_RADIATION {
                    return Err(limit("too many Radiotherapy Volume BodyStructures (max 6)"));
                }
                put(&mut rt_vol_idxs, rt_vol_len, idx);
                rt_vol_len += 1;
            }
            "Procedure" => {
                if is_radiotherapy_procedure(&doc, e.resource) {
                    if rt_course_len >= MAX_RADIATION {
                        return Err(limit("too many radiotherapy course Procedures (max 6)"));
                    }
                    put(&mut rt_course_idxs, rt_course_len, idx);
                    rt_course_len += 1;
                } else {
                    if surg_len >= MAX_SURGERIES {
                        return Err(limit("too many surgical Procedures (max 6)"));
                    }
                    put(&mut surg_idxs, surg_len, idx);
                    surg_len += 1;
                }
            }
            _ => return Err(malformed("unsupported resourceType in oncology-mcode Bundle")),
        }
    }

    let pat_i = pat_idx.ok_or(malformed("Bundle must contain a Patient"))?;
    let prim_i = primary_idx.ok_or(malformed("Bundle must contain a primary cancer Condition"))?;

    if tnm_group_idx.is_some() && cancer_stage_idx.is_some() {
        return Err(malformed("Bundle cannot contain both TNM Stage Group and non-TNM Cancer Stage Observation"));
    }
    if (tnm_t_idx.is_some() || tnm_n_idx.is_some() || tnm_m_idx.is_some()) && tnm_group_idx.is_none()
    {
        return Err(malformed("TNM category Observation requires TNM Stage Group Observation"));
    }

    // -----------------------------------------------------------------------
    // Pass 2.1: Patient (Shc2OncologyMcodePatient)
    // -----------------------------------------------------------------------
    {
        let pat_node = bundle.entry(pat_i).ok_or(malformed("missing Patient"))?.resource;
        check_domain_resource_closed(
            &doc,
            pat_node,
            &["identifier", "name", "gender", "birthDate", "managingOrganization"],
            false,
        )?;
        check_meta_no_tag(&doc, pat_node)?;

        let id_arr = doc
            .get_array(pat_node, "identifier")
            .ok_or(malformed("Patient.identifier is required"))?;
        if id_arr.len() != 1 {
            return Err(malformed("Patient.identifier must contain exactly 1 entry"));
        }
        let (sys_opt, val_s) = parse_identifier(&doc, at(id_arr, 0), MAX_ID_VALUE_LEN)?;
        let sys_s = sys_opt.ok_or(malformed("Patient.identifier.system is required"))?;
        sum.patient.id_system = push_uri(m, text, sys_s, MAX_ID_SYSTEM_LEN)?;
        sum.patient.id_value = push_text(m, text, val_s, MAX_ID_VALUE_LEN)?;

        let name_arr = doc
            .get_array(pat_node, "name")
            .ok_or(malformed("Patient.name is required"))?;
        if name_arr.len() != 1 {
            return Err(malformed("Patient.name must contain exactly 1 HumanName"));
        }
        let hn = parse_human_name(&doc, at(name_arr, 0), MAX_FAMILY_LEN, MAX_GIVEN)?;
        if hn.text.is_some() {
            return Err(malformed("Patient.name.text is not allowed (use family and given)"));
        }
        let fam = hn.family.ok_or(malformed("Patient.name.family is required"))?;
        if hn.given_len() == 0 {
            return Err(malformed("Patient.name.given is required"));
        }
        sum.patient.family = push_text(m, text, fam, MAX_FAMILY_LEN)?;
        sum.patient.given_len = hn.given_len() as u8;
        for i in 0..hn.given_len() {
            let g = hn.given(&doc, i).ok_or(malformed("missing given name"))?;
            let gr = push_text(m, text, g, MAX_GIVEN_LEN)?;
            put(&mut sum.patient.given, i, gr);
        }

        let g_str = doc.req_str(pat_node, "gender", 16)?;
        sum.patient.gender = lookup_gender(g_str.as_bytes())
            .ok_or(malformed("invalid Patient.gender"))?;

        let dob_str = doc.req_str(pat_node, "birthDate", 16)?;
        sum.patient.birth_date = parse_onc_date(dob_str.as_bytes())?;

        if let Some(mo_node) = doc.get_object(pat_node, "managingOrganization") {
            let expected_org = org_idx.ok_or(malformed("Patient.managingOrganization references missing Organization"))?;
            resolve_ref_exact(
                &doc,
                &bundle,
                mo_node,
                expected_org,
                "Patient.managingOrganization must resolve to Organization entry",
            )?;
        }
    }

    // -----------------------------------------------------------------------
    // Pass 2.2: Optional Practitioner
    // -----------------------------------------------------------------------
    if let Some(pi) = prac_idx {
        let p_node = bundle.entry(pi).ok_or(malformed("missing Practitioner"))?.resource;
        check_domain_resource_closed(&doc, p_node, &["name", "telecom"], false)?;
        check_meta_no_tag(&doc, p_node)?;
        let name_arr = doc
            .get_array(p_node, "name")
            .ok_or(malformed("Practitioner.name is required"))?;
        if name_arr.len() != 1 {
            return Err(malformed("Practitioner.name must have 1 entry"));
        }
        let hn = parse_human_name(&doc, at(name_arr, 0), MAX_ONC_NAME_LEN, 1)?;
        if hn.family.is_some() || hn.given_len() > 0 {
            return Err(malformed("Practitioner.name must use text only"));
        }
        let pname = hn.text.ok_or(malformed("Practitioner.name.text is required"))?;
        sum.practitioner.present = true;
        sum.practitioner.name = push_text(m, text, pname, MAX_ONC_NAME_LEN)?;
        sum.practitioner.phone = parse_phone_telecom(&doc, p_node, m, text)?;
    }

    // -----------------------------------------------------------------------
    // Pass 2.3: Optional Organization
    // -----------------------------------------------------------------------
    if let Some(oi) = org_idx {
        let o_node = bundle.entry(oi).ok_or(malformed("missing Organization"))?.resource;
        check_domain_resource_closed(&doc, o_node, &["name", "telecom"], false)?;
        check_meta_no_tag(&doc, o_node)?;
        let oname = doc.req_str(o_node, "name", MAX_CENTER_NAME_LEN)?;
        sum.organization.present = true;
        sum.organization.name = push_text(m, text, oname, MAX_CENTER_NAME_LEN)?;
        sum.organization.phone = parse_phone_telecom(&doc, o_node, m, text)?;
    }

    // -----------------------------------------------------------------------
    // Pass 2.4: Primary Cancer Condition
    // -----------------------------------------------------------------------
    {
        let c_node = bundle.entry(prim_i).ok_or(malformed("missing PrimaryCancerCondition"))?.resource;
        check_domain_resource_closed(
            &doc,
            c_node,
            &[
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
            false,
        )?;
        check_meta_no_tag(&doc, c_node)?;

        // optional mcode-histology-morphology-behavior extension (0..1)
        if let Some(exts) = doc.get_array(c_node, "extension") {
            if exts.len() != 1 {
                return Err(malformed("PrimaryCancerCondition.extension must have 1 histologyMorphologyBehavior entry"));
            }
            let ex0 = at(exts, 0);
            check_keys(&doc, ex0, &["url", "valueCodeableConcept"])?;
            if doc.get_str(ex0, "url") != Some(EXT_HISTOLOGY_MORPH) {
                return Err(malformed("unauthorized extension on PrimaryCancerCondition"));
            }
            let hm_val = doc
                .get_object(ex0, "valueCodeableConcept")
                .ok_or(malformed("histologyMorphologyBehavior valueCodeableConcept is required"))?;
            let hm_cc = parse_cc_strict(&doc, hm_val)?;
            sum.primary_cancer.has_histology_morph = true;
            sum.primary_cancer.histology_morph_cc = store_cc(&doc, &hm_cc, m, text)?;
        }

        // clinicalStatus
        let cs_node = doc
            .get_object(c_node, "clinicalStatus")
            .ok_or(malformed("Condition.clinicalStatus is required"))?;
        let cs_cc = parse_cc_strict(&doc, cs_node)?;
        if cs_cc.coding_len() != 1 || cs_cc.text.is_some() {
            return Err(malformed("Condition.clinicalStatus must have 1 coding and no text"));
        }
        let cs0 = cs_cc.coding(&doc, 0).ok_or(malformed("missing clinicalStatus coding"))?;
        if cs0.system != Some(COND_CLIN) {
            return Err(malformed("invalid Condition.clinicalStatus system"));
        }
        let cs_code = cs0.code.ok_or(malformed("missing clinicalStatus code"))?;
        sum.primary_cancer.clinical_status = lookup_clinical_status(cs_code.as_bytes())
            .ok_or(malformed("invalid Condition.clinicalStatus code"))?;

        // verificationStatus = confirmed
        let vs_node = doc
            .get_object(c_node, "verificationStatus")
            .ok_or(malformed("Condition.verificationStatus is required"))?;
        let vs_cc = parse_cc_strict(&doc, vs_node)?;
        if vs_cc.coding_len() != 1 || !cc_has_coding(&doc, &vs_cc, COND_VER, "confirmed") {
            return Err(malformed("Condition.verificationStatus must be confirmed"));
        }

        // category = problem-list-item
        check_single_category(
            &doc,
            c_node,
            COND_CAT,
            "problem-list-item",
            "Condition.category must be problem-list-item",
        )?;

        // subject -> Patient
        let sub_node = doc
            .get_object(c_node, "subject")
            .ok_or(malformed("Condition.subject is required"))?;
        resolve_ref_exact(&doc, &bundle, sub_node, pat_i, "Condition.subject must reference Patient")?;

        // onsetDateTime
        let onset_s = doc.req_str(c_node, "onsetDateTime", 16)?;
        sum.primary_cancer.diagnosis_date = parse_onc_date(onset_s.as_bytes())?;

        // optional recorder -> Practitioner (never Organization)
        if let Some(rec_node) = doc.get_object(c_node, "recorder") {
            let expected_prac = prac_idx.ok_or(malformed("Condition.recorder references missing Practitioner"))?;
            resolve_ref_exact(
                &doc,
                &bundle,
                rec_node,
                expected_prac,
                "Condition.recorder must reference Practitioner",
            )?;
        }

        // code -> recognize built-in CANCER_SITES[i] or store verbatim SITE_CC_CODE
        let code_node = doc
            .get_object(c_node, "code")
            .ok_or(malformed("Condition.code is required"))?;
        let code_cc = parse_cc_strict(&doc, code_node)?;
        let mut matched_site: Option<u8> = None;
        if (code_cc.coding_len() == 1 || code_cc.coding_len() == 2) && code_cc.text.is_some() {
            if let Some(c0) = code_cc.coding(&doc, 0) {
                if c0.system == Some(SNOMED) {
                    if let Some(sc) = c0.code {
                        if let Some(idx) = lookup_cancer_site_by_snomed(sc.as_bytes()) {
                            let Some(spec) = CANCER_SITES.get(idx as usize) else {
                                return Err(malformed("invalid cancer site"));
                            };
                            let disp_ok = c0.display.is_none()
                                || c0.display == Some(core::str::from_utf8(spec.display).unwrap_or(""));
                            let second_ok = if code_cc.coding_len() == 1 {
                                spec.icd10.is_empty()
                            } else if let Some(c1) = code_cc.coding(&doc, 1) {
                                c1.system == Some(ICD10) && c1.code.is_some() && c1.display.is_none()
                            } else {
                                false
                            };
                            if disp_ok && second_ok {
                                matched_site = Some(idx);
                                sum.primary_cancer.site = idx;
                                if code_cc.coding_len() == 2 {
                                    if let Some(c1) = code_cc.coding(&doc, 1) {
                                        if let Some(ic) = c1.code {
                                            if ic.as_bytes() != spec.icd10 {
                                                sum.primary_cancer.icd10 =
                                                    push_text(m, text, ic, MAX_ICD10_LEN)?;
                                            }
                                        }
                                    }
                                }
                                if let Some(t) = code_cc.text {
                                    if t.as_bytes() != spec.display {
                                        sum.primary_cancer.histology =
                                            push_text(m, text, t, MAX_HISTOLOGY_LEN)?;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if matched_site.is_none() {
            sum.primary_cancer.site = SITE_CC_CODE;
            sum.primary_cancer.site_cc = store_cc(&doc, &code_cc, m, text)?;
        }

        // optional bodySite[0] + optional mcode-laterality-qualifier extension
        if let Some(bs_arr) = doc.get_array(c_node, "bodySite") {
            if bs_arr.len() != 1 {
                return Err(malformed("Condition.bodySite must have 1 entry when present"));
            }
            let bs = at(bs_arr, 0);
            check_keys(&doc, bs, &["extension", "coding", "text"])?;

            if let Some(exts) = doc.get_array(bs, "extension") {
                if exts.len() != 1 {
                    return Err(malformed("Condition.bodySite.extension must have 1 laterality entry"));
                }
                let ex = at(exts, 0);
                check_keys(&doc, ex, &["url", "valueCodeableConcept"])?;
                if doc.get_str(ex, "url") != Some(EXT_LATERALITY) {
                    return Err(malformed("unauthorized extension on Condition.bodySite"));
                }
                let lat_val = doc
                    .get_object(ex, "valueCodeableConcept")
                    .ok_or(malformed("laterality valueCodeableConcept is required"))?;
                let lat_cc = parse_cc_strict(&doc, lat_val)?;
                if lat_cc.coding_len() != 1 || lat_cc.text.is_some() {
                    return Err(malformed("laterality qualifier must have 1 SNOMED coding"));
                }
                let lc0 = lat_cc.coding(&doc, 0).ok_or(malformed("missing laterality coding"))?;
                if lc0.system != Some(SNOMED) {
                    return Err(malformed("laterality qualifier system must be SNOMED CT"));
                }
                let lcode = lc0.code.ok_or(malformed("missing laterality code"))?;
                sum.primary_cancer.laterality = lookup_laterality_by_code(lcode.as_bytes())
                    .ok_or(malformed("invalid mcode-laterality-qualifier code"))?;
            }

            // Extract bodySite coding & text (ignoring extension)
            let has_bs_coding = doc.get(bs, "coding").is_some();
            let bs_text = doc.opt_str(bs, "text", MAX_HISTOLOGY_LEN)?;
            if !has_bs_coding && bs_text.is_none() {
                return Err(malformed("Condition.bodySite requires coding or text"));
            }

            // Check whether bodySite matches the hydrated default for matched_site
            let mut is_default_bs = false;
            if let Some(si) = matched_site {
                let Some(spec) = CANCER_SITES.get(si as usize) else {
                    return Err(malformed("invalid cancer site"));
                };
                if !spec.body_snomed.is_empty() {
                    if let Some(codings) = doc.get_array(bs, "coding") {
                        if codings.len() == 1 {
                            let c0 = at(codings, 0);
                            check_keys(&doc, c0, &["system", "code", "display"])?;
                            if doc.get_str(c0, "system") == Some(SNOMED)
                                && doc.get_str(c0, "code").map(|s| s.as_bytes())
                                    == Some(spec.body_snomed)
                                && (doc.get_str(c0, "display").is_none()
                                    || doc.get_str(c0, "display").map(|s| s.as_bytes())
                                        == Some(spec.body_display))
                            {
                                // Check expected text ("<Lat> <body_display>" or "<body_display>")
                                let text_matches = match (bs_text, sum.primary_cancer.laterality) {
                                    (None, _) => true,
                                    (Some(t), 0) => t.as_bytes() == spec.body_display,
                                    (Some(t), lat) => {
                                        if let Some(ls) = LATERALITIES.get((lat - 1) as usize) {
                                            let tb = t.as_bytes();
                                            tb.len() == ls.display.len() + 1 + spec.body_display.len()
                                                && tb.starts_with(ls.display)
                                                && tb.get(ls.display.len()) == Some(&b' ')
                                                && tb.ends_with(spec.body_display)
                                        } else {
                                            false
                                        }
                                    }
                                };
                                if text_matches {
                                    is_default_bs = true;
                                }
                            }
                        }
                    }
                } else if !has_bs_coding && sum.primary_cancer.laterality > 0 {
                    if let Some(ls) = LATERALITIES.get((sum.primary_cancer.laterality - 1) as usize) {
                        if bs_text.is_none() || bs_text.map(|s| s.as_bytes()) == Some(ls.display) {
                            is_default_bs = true;
                        }
                    }
                }
            }

            if !is_default_bs {
                sum.primary_cancer.has_body_site = true;
                let mut bs_cc = CodeableConcept::default();
                if let Some(codings) = doc.get_array(bs, "coding") {
                    if codings.is_empty() || codings.len() > MAX_CC_CODINGS {
                        return Err(malformed("Condition.bodySite.coding count out of range"));
                    }
                    bs_cc.coding_len = codings.len() as u8;
                    for (ci, &cn) in codings.iter().enumerate() {
                        check_keys(&doc, cn, &["system", "code", "display"])?;
                        let sys = doc.req_str(cn, "system", MAX_CODING_SYSTEM_LEN)?;
                        let code_s = doc.req_str(cn, "code", MAX_CODING_CODE_LEN)?;
                        let disp_opt = doc.opt_str(cn, "display", MAX_CODING_DISPLAY_LEN)?;
                        let (system_kind, system) =
                            if let Some(k) = lookup_builtin_system(sys.as_bytes()) {
                                (k, StrRef::EMPTY)
                            } else {
                                (0u8, push_uri(m, text, sys, MAX_CODING_SYSTEM_LEN)?)
                            };
                        let code = push_text(m, text, code_s, MAX_CODING_CODE_LEN)?;
                        let display = if let Some(d) = disp_opt {
                            push_text(m, text, d, MAX_CODING_DISPLAY_LEN)?
                        } else {
                            StrRef::EMPTY
                        };
                        put(&mut bs_cc.codings, ci, Coding { system_kind, system, code, display });
                    }
                }
                if let Some(t) = bs_text {
                    bs_cc.text = push_text(m, text, t, MAX_HISTOLOGY_LEN)?;
                }
                sum.primary_cancer.body_site_cc = bs_cc;
            }
        } else if let Some(si) = matched_site {
            if CANCER_SITES
                .get(si as usize)
                .map(|s| !s.body_snomed.is_empty())
                .unwrap_or(false)
            {
                // Explicit omission of bodySite on a built-in site must not silently re-hydrate a bodySite;
                // store code as SITE_CC_CODE so round-trip preserves exact absence of bodySite!
                sum.primary_cancer.site = SITE_CC_CODE;
                sum.primary_cancer.icd10 = StrRef::EMPTY;
                sum.primary_cancer.snomed = StrRef::EMPTY;
                sum.primary_cancer.histology = StrRef::EMPTY;
                sum.primary_cancer.site_cc = store_cc(&doc, &code_cc, m, text)?;
            }
        }

        // stage[0] check against tnm_group_idx or cancer_stage_idx
        let stage_target_idx = tnm_group_idx.or(cancer_stage_idx);
        if let Some(st_arr) = doc.get_array(c_node, "stage") {
            if st_arr.len() != 1 {
                return Err(malformed("Condition.stage must have 1 entry when present"));
            }
            let st0 = at(st_arr, 0);
            check_keys(&doc, st0, &["summary", "assessment"])?;
            let sum_node = doc
                .get_object(st0, "summary")
                .ok_or(malformed("Condition.stage.summary is required"))?;
            let _ = parse_cc_strict(&doc, sum_node)?;
            let assess = doc
                .get_array(st0, "assessment")
                .ok_or(malformed("Condition.stage.assessment is required"))?;
            if assess.len() != 1 {
                return Err(malformed("Condition.stage.assessment must have 1 reference"));
            }
            let expected_sg =
                stage_target_idx.ok_or(malformed("Condition.stage.assessment references missing Stage Observation"))?;
            resolve_ref_exact(
                &doc,
                &bundle,
                at(assess, 0),
                expected_sg,
                "Condition.stage.assessment must reference Stage Observation",
            )?;
        } else if stage_target_idx.is_some() {
            return Err(malformed("Stage Observation must be referenced by Condition.stage.assessment"));
        }
    }

    // -----------------------------------------------------------------------
    // Pass 2.5: TNM Stage Group + hasMember[] T/N/M Category Observations
    // -----------------------------------------------------------------------
    if let Some(sg_i) = tnm_group_idx {
        let sg_node = bundle.entry(sg_i).ok_or(malformed("missing TNM Stage Group"))?.resource;
        check_domain_resource_closed(
            &doc,
            sg_node,
            &[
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
            false,
        )?;
        check_meta_no_tag(&doc, sg_node)?;
        if doc.get_str(sg_node, "status") != Some("final") {
            return Err(malformed("TNM Stage Group status must be \"final\""));
        }
        check_tnm_category_field(&doc, sg_node)?;

        let code_cc = parse_cc_strict(
            &doc,
            doc.get_object(sg_node, "code").ok_or(malformed("missing TNM code"))?,
        )?;
        let is_path = cc_has_coding(&doc, &code_cc, SNOMED, "399588009")
            || cc_has_coding(&doc, &code_cc, LOINC, "21902-2");
        sum.primary_cancer.staging.present = true;
        sum.primary_cancer.staging.staging_kind = if is_path { 1 } else { 0 };

        let sub = doc.get_object(sg_node, "subject").ok_or(malformed("missing TNM subject"))?;
        resolve_ref_exact(&doc, &bundle, sub, pat_i, "TNM subject must reference Patient")?;

        let focus = doc.get_array(sg_node, "focus").ok_or(malformed("TNM focus is required"))?;
        if focus.len() != 1 {
            return Err(malformed("TNM focus must have 1 reference"));
        }
        resolve_ref_exact(&doc, &bundle, at(focus, 0), prim_i, "TNM focus must reference PrimaryCancerCondition")?;

        if let Some(ed) = doc.opt_str(sg_node, "effectiveDateTime", 16)? {
            sum.primary_cancer.staging.staging_date = parse_onc_date(ed.as_bytes())?;
        }

        let val_node = doc
            .get_object(sg_node, "valueCodeableConcept")
            .ok_or(malformed("TNM valueCodeableConcept is required"))?;
        let val_cc = parse_cc_strict(&doc, val_node)?;
        let mut matched_sg = false;
        if val_cc.coding_len() == 1 {
            if let Some(c0) = val_cc.coding(&doc, 0) {
                if c0.system == Some(SNOMED) {
                    if let Some(sc) = c0.code {
                        if let Some(sg_code_idx) = lookup_stage_group_by_code(sc.as_bytes()) {
                            let Some(spec) = STAGE_GROUPS.get(sg_code_idx as usize) else {
                                return Err(malformed("invalid stage group"));
                            };
                            if (c0.display.is_none()
                                || c0.display == Some(core::str::from_utf8(spec.display).unwrap_or("")))
                                && (val_cc.text.is_none()
                                    || val_cc.text == Some(core::str::from_utf8(spec.slug).unwrap_or("")))
                            {
                                sum.primary_cancer.staging.stage_group = sg_code_idx;
                                matched_sg = true;
                            }
                        }
                    }
                }
            }
        }
        if !matched_sg {
            sum.primary_cancer.staging.stage_group = STAGE_GROUP_CC_CODE;
            sum.primary_cancer.staging.stage_group_cc = store_cc(&doc, &val_cc, m, text)?;
        }

        let (has_cm, cm_cc) = parse_tnm_method(&doc, sg_node, m, text)?;
        sum.primary_cancer.staging.has_custom_method = has_cm;
        sum.primary_cancer.staging.method_cc = cm_cc;

        // Verify hasMember[] matches the T/N/M Observations in the Bundle exactly
        let mut seen_t = false;
        let mut seen_n = false;
        let mut seen_m = false;
        if let Some(hm) = doc.get_array(sg_node, "hasMember") {
            if hm.len() > 3 {
                return Err(malformed("TNM hasMember may contain at most 3 references"));
            }
            for &href in hm {
                let r = parse_reference(&doc, href)?;
                let target_idx = bundle
                    .resolve_ref(&doc, r)
                    .ok_or(malformed("dangling reference in TNM Stage Group hasMember"))?;
                if Some(target_idx) == tnm_t_idx {
                    if seen_t {
                        return Err(malformed("duplicate T category in TNM hasMember"));
                    }
                    seen_t = true;
                } else if Some(target_idx) == tnm_n_idx {
                    if seen_n {
                        return Err(malformed("duplicate N category in TNM hasMember"));
                    }
                    seen_n = true;
                } else if Some(target_idx) == tnm_m_idx {
                    if seen_m {
                        return Err(malformed("duplicate M category in TNM hasMember"));
                    }
                    seen_m = true;
                } else {
                    return Err(malformed("TNM hasMember must reference T/N/M category Observations"));
                }
            }
        }
        if tnm_t_idx.is_some() != seen_t
            || tnm_n_idx.is_some() != seen_n
            || tnm_m_idx.is_some() != seen_m
        {
            return Err(malformed("all T/N/M category Observations must be referenced by TNM Stage Group hasMember"));
        }

        // Validate each T/N/M category Observation
        let parse_member = |member_idx: usize,
                            expected_path_code: (&str, &str),
                            expected_clin_code: (&str, &str),
                            m: &mut M,
                            text: &mut Buf|
         -> R<CodeableConcept> {
            let mn = bundle.entry(member_idx).ok_or(malformed("missing TNM category"))?.resource;
            check_domain_resource_closed(
                &doc,
                mn,
                &[
                    "status",
                    "category",
                    "code",
                    "subject",
                    "focus",
                    "effectiveDateTime",
                    "valueCodeableConcept",
                    "method",
                ],
                false,
            )?;
            check_meta_no_tag(&doc, mn)?;
            if doc.get_str(mn, "status") != Some("final") {
                return Err(malformed("TNM category status must be \"final\""));
            }
            check_tnm_category_field(&doc, mn)?;
            let mcc = parse_cc_strict(
                &doc,
                doc.get_object(mn, "code").ok_or(malformed("missing TNM category code"))?,
            )?;
            let ok_code = if is_path {
                cc_has_coding(&doc, &mcc, SNOMED, expected_path_code.0)
                    || cc_has_coding(&doc, &mcc, LOINC, expected_path_code.1)
            } else {
                cc_has_coding(&doc, &mcc, SNOMED, expected_clin_code.0)
                    || cc_has_coding(&doc, &mcc, LOINC, expected_clin_code.1)
            };
            if !ok_code {
                return Err(malformed("TNM category clinical/pathologic code mismatch with Stage Group"));
            }
            let msub = doc.get_object(mn, "subject").ok_or(malformed("missing TNM category subject"))?;
            resolve_ref_exact(&doc, &bundle, msub, pat_i, "TNM category subject must reference Patient")?;
            if let Some(mf) = doc.get_array(mn, "focus") {
                if mf.len() != 1 {
                    return Err(malformed("TNM category focus must have 1 reference"));
                }
                resolve_ref_exact(&doc, &bundle, at(mf, 0), prim_i, "TNM category focus must reference PrimaryCancerCondition")?;
            }
            if let Some(med) = doc.opt_str(mn, "effectiveDateTime", 16)? {
                let d = parse_onc_date(med.as_bytes())?;
                if sum.primary_cancer.staging.staging_date.is_present()
                    && d != sum.primary_cancer.staging.staging_date
                {
                    return Err(malformed("TNM category effectiveDateTime must match Stage Group"));
                }
            }
            let (m_cm, m_cm_cc) = parse_tnm_method(&doc, mn, m, text)?;
            if m_cm != has_cm || (m_cm && !cc_eq(&m_cm_cc, &cm_cc, text)) {
                return Err(malformed("TNM category method must match Stage Group method"));
            }
            let mv = doc
                .get_object(mn, "valueCodeableConcept")
                .ok_or(malformed("TNM category valueCodeableConcept is required"))?;
            let mv_cc = parse_cc_strict(&doc, mv)?;
            store_cc(&doc, &mv_cc, m, text)
        };

        if let Some(ti) = tnm_t_idx {
            sum.primary_cancer.staging.has_t = true;
            sum.primary_cancer.staging.t_cc =
                parse_member(ti, ("384625004", "21899-0"), ("399504009", "21905-5"), m, text)?;
        }
        if let Some(ni) = tnm_n_idx {
            sum.primary_cancer.staging.has_n = true;
            sum.primary_cancer.staging.n_cc =
                parse_member(ni, ("371494008", "21900-6"), ("399534004", "21906-3"), m, text)?;
        }
        if let Some(mi) = tnm_m_idx {
            sum.primary_cancer.staging.has_m = true;
            sum.primary_cancer.staging.m_cc =
                parse_member(mi, ("371497001", "21901-4"), ("399387003", "21907-1"), m, text)?;
        }
    }

    // -----------------------------------------------------------------------
    // Pass 2.5b: Non-TNM Cancer Stage Observation (mcode-cancer-stage)
    // -----------------------------------------------------------------------
    if let Some(cs_i) = cancer_stage_idx {
        let cs_node = bundle.entry(cs_i).ok_or(malformed("missing CancerStage Observation"))?.resource;
        check_domain_resource_closed(
            &doc,
            cs_node,
            &[
                "status",
                "category",
                "code",
                "subject",
                "focus",
                "effectiveDateTime",
                "valueCodeableConcept",
                "method",
            ],
            false,
        )?;
        check_meta_no_tag(&doc, cs_node)?;
        if doc.get_str(cs_node, "status") != Some("final") {
            return Err(malformed("CancerStage status must be \"final\""));
        }
        check_single_category(&doc, cs_node, OBS_CAT, "exam", "CancerStage category must be exam")?;

        let code_cc = parse_cc_strict(
            &doc,
            doc.get_object(cs_node, "code").ok_or(malformed("missing CancerStage code"))?,
        )?;
        let sub = doc.get_object(cs_node, "subject").ok_or(malformed("missing CancerStage subject"))?;
        resolve_ref_exact(&doc, &bundle, sub, pat_i, "CancerStage subject must reference Patient")?;

        let focus = doc.get_array(cs_node, "focus").ok_or(malformed("CancerStage focus is required"))?;
        if focus.len() != 1 {
            return Err(malformed("CancerStage focus must have 1 reference"));
        }
        resolve_ref_exact(&doc, &bundle, at(focus, 0), prim_i, "CancerStage focus must reference PrimaryCancerCondition")?;

        let val_cc = parse_cc_strict(
            &doc,
            doc.get_object(cs_node, "valueCodeableConcept")
                .ok_or(malformed("CancerStage valueCodeableConcept is required"))?,
        )?;

        sum.primary_cancer.staging.present = true;
        sum.primary_cancer.staging.staging_kind = STAGING_KIND_NON_TNM;
        sum.primary_cancer.staging.stage_group = STAGE_GROUP_CC_CODE;
        sum.primary_cancer.staging.stage_code_cc = store_cc(&doc, &code_cc, m, text)?;
        sum.primary_cancer.staging.stage_group_cc = store_cc(&doc, &val_cc, m, text)?;
        if let Some(ed) = doc.opt_str(cs_node, "effectiveDateTime", 16)? {
            sum.primary_cancer.staging.staging_date = parse_onc_date(ed.as_bytes())?;
        }
        if let Some(m_node) = doc.get_object(cs_node, "method") {
            let m_cc = parse_cc_strict(&doc, m_node)?;
            sum.primary_cancer.staging.has_custom_method = true;
            sum.primary_cancer.staging.method_cc = store_cc(&doc, &m_cc, m, text)?;
        }
    }

    // -----------------------------------------------------------------------
    // Pass 2.6: Secondary / Metastatic Cancer Conditions
    // -----------------------------------------------------------------------
    sum.primary_cancer.metastatic_len = secondary_len as u8;
    for i in 0..secondary_len {
        let si = at(&secondary_idxs, i);
        let s_node = bundle.entry(si).ok_or(malformed("missing SecondaryCancerCondition"))?.resource;
        check_domain_resource_closed(
            &doc,
            s_node,
            &[
                "extension",
                "clinicalStatus",
                "verificationStatus",
                "category",
                "code",
                "bodySite",
                "subject",
            ],
            false,
        )?;
        check_meta_no_tag(&doc, s_node)?;

        let exts = doc
            .get_array(s_node, "extension")
            .ok_or(malformed("SecondaryCancerCondition requires condition-related extension"))?;
        if exts.len() != 1 {
            return Err(malformed("SecondaryCancerCondition must have exactly 1 extension"));
        }
        let ex = at(exts, 0);
        check_keys(&doc, ex, &["url", "valueReference"])?;
        if doc.get_str(ex, "url") != Some(EXT_COND_RELATED) {
            return Err(malformed("unauthorized extension on SecondaryCancerCondition"));
        }
        let vref = doc
            .get_object(ex, "valueReference")
            .ok_or(malformed("condition-related.valueReference is required"))?;
        resolve_ref_exact(
            &doc,
            &bundle,
            vref,
            prim_i,
            "condition-related must reference PrimaryCancerCondition",
        )?;

        // clinicalStatus (full FHIR R4 condition-clinical ValueSet), verificationStatus = confirmed, category = problem-list-item
        let cs_cc = parse_cc_strict(
            &doc,
            doc.get_object(s_node, "clinicalStatus")
                .ok_or(malformed("secondary clinicalStatus required"))?,
        )?;
        if cs_cc.coding_len() != 1 || cs_cc.text.is_some() {
            return Err(malformed("secondary clinicalStatus must have 1 coding and no text"));
        }
        let scs0 = cs_cc.coding(&doc, 0).ok_or(malformed("missing secondary clinicalStatus coding"))?;
        if scs0.system != Some(COND_CLIN) {
            return Err(malformed("invalid secondary clinicalStatus system"));
        }
        let sec_cs_code = scs0.code.ok_or(malformed("missing secondary clinicalStatus code"))?;
        let sec_clinical_status = lookup_clinical_status(sec_cs_code.as_bytes())
            .ok_or(malformed("invalid secondary clinicalStatus code"))?;
        let vs_cc = parse_cc_strict(
            &doc,
            doc.get_object(s_node, "verificationStatus")
                .ok_or(malformed("secondary verificationStatus required"))?,
        )?;
        if vs_cc.coding_len() != 1 || !cc_has_coding(&doc, &vs_cc, COND_VER, "confirmed") {
            return Err(malformed("secondary verificationStatus must be confirmed"));
        }
        check_single_category(
            &doc,
            s_node,
            COND_CAT,
            "problem-list-item",
            "secondary category must be problem-list-item",
        )?;

        let code_cc = parse_cc_strict(
            &doc,
            doc.get_object(s_node, "code").ok_or(malformed("secondary code required"))?,
        )?;
        if !cc_has_coding(&doc, &code_cc, SNOMED, "128462008") {
            return Err(malformed("secondary Condition.code must include SNOMED 128462008"));
        }

        let sub = doc.get_object(s_node, "subject").ok_or(malformed("secondary subject required"))?;
        resolve_ref_exact(&doc, &bundle, sub, pat_i, "secondary subject must reference Patient")?;

        let bs_arr = doc
            .get_array(s_node, "bodySite")
            .ok_or(malformed("secondary bodySite is required"))?;
        if bs_arr.len() != 1 {
            return Err(malformed("secondary bodySite must have 1 entry"));
        }
        let bs_cc = parse_cc_strict(&doc, at(bs_arr, 0))?;
        let site_s = bs_cc.text.ok_or(malformed("secondary bodySite.text is required"))?;
        validate_text(site_s.as_bytes(), MAX_MET_SITE_LEN)?;

        let (mcode, mcustom) = if let Some(bidx) = lookup_metastatic_site(site_s.as_bytes()) {
            (bidx, StrRef::EMPTY)
        } else {
            (METASTATIC_CUSTOM_CODE, push_text(m, text, site_s, MAX_MET_SITE_LEN)?)
        };

        // Enforce uniqueness
        for j in 0..i {
            if let Some(prev) = sum.primary_cancer.metastatic.get(j) {
                let dup = if mcode != METASTATIC_CUSTOM_CODE {
                    prev.code == mcode
                } else {
                    prev.code == METASTATIC_CUSTOM_CODE
                        && text.slice_ref(prev.custom) == text.slice_ref(mcustom)
                };
                if dup {
                    return Err(malformed("duplicate metastatic site in Bundle"));
                }
            }
        }
        put(
            &mut sum.primary_cancer.metastatic,
            i,
            MetastaticSite { code: mcode, custom: mcustom, clinical_status: sec_clinical_status },
        );
    }

    // -----------------------------------------------------------------------
    // Pass 2.6b: Cancer Disease Status Observation (mcode-cancer-disease-status)
    // -----------------------------------------------------------------------
    if let Some(ds_i) = disease_status_idx {
        let ds_node = bundle.entry(ds_i).ok_or(malformed("missing CancerDiseaseStatus"))?.resource;
        check_domain_resource_closed(
            &doc,
            ds_node,
            &[
                "extension",
                "status",
                "code",
                "subject",
                "focus",
                "effectiveDateTime",
                "valueCodeableConcept",
            ],
            false,
        )?;
        check_meta_no_tag(&doc, ds_node)?;
        if doc.get_str(ds_node, "status") != Some("final") {
            return Err(malformed("CancerDiseaseStatus status must be \"final\""));
        }
        let sub = doc.get_object(ds_node, "subject").ok_or(malformed("CancerDiseaseStatus subject required"))?;
        resolve_ref_exact(&doc, &bundle, sub, pat_i, "CancerDiseaseStatus subject must reference Patient")?;
        if let Some(foc) = doc.get_array(ds_node, "focus") {
            if foc.len() != 1 {
                return Err(malformed("CancerDiseaseStatus focus must have 1 reference"));
            }
            resolve_ref_exact(
                &doc,
                &bundle,
                at(foc, 0),
                prim_i,
                "CancerDiseaseStatus focus must reference PrimaryCancerCondition",
            )?;
        }
        sum.disease_status.present = true;
        if let Some(ed) = doc.opt_str(ds_node, "effectiveDateTime", 16)? {
            sum.disease_status.date = parse_onc_date(ed.as_bytes())?;
        }
        if let Some(exts) = doc.get_array(ds_node, "extension") {
            if exts.len() > MAX_DISEASE_EVIDENCE {
                return Err(limit("too many CancerDiseaseStatus evidenceType extensions (max 4)"));
            }
            sum.disease_status.evidence_types_len = exts.len() as u8;
            for (ei, &ex) in exts.iter().enumerate() {
                check_keys(&doc, ex, &["url", "valueCodeableConcept"])?;
                if doc.get_str(ex, "url") != Some(EXT_DISEASE_STATUS_EV) {
                    return Err(malformed("unauthorized extension on CancerDiseaseStatus"));
                }
                let ev_val = doc
                    .get_object(ex, "valueCodeableConcept")
                    .ok_or(malformed("evidenceType valueCodeableConcept required"))?;
                let ev_cc = parse_cc_strict(&doc, ev_val)?;
                put(&mut sum.disease_status.evidence_types, ei, store_cc(&doc, &ev_cc, m, text)?);
            }
        }
        let val_cc = parse_cc_strict(
            &doc,
            doc.get_object(ds_node, "valueCodeableConcept")
                .ok_or(malformed("CancerDiseaseStatus valueCodeableConcept required"))?,
        )?;
        let mut matched_ds = None;
        if val_cc.coding_len() == 1 && val_cc.text.is_none() {
            if let Some(vc0) = val_cc.coding(&doc, 0) {
                if vc0.system == Some(SNOMED) {
                    if let Some(vc) = vc0.code {
                        if let Some(ds_idx) = lookup_disease_status_by_code(vc.as_bytes()) {
                            if let Some(spec) = DISEASE_STATUSES.get(ds_idx as usize) {
                                if vc0.display.is_none()
                                    || vc0.display
                                        == Some(core::str::from_utf8(spec.display).unwrap_or(""))
                                {
                                    matched_ds = Some(ds_idx);
                                }
                            }
                        }
                    }
                }
            }
        }
        if let Some(ds_idx) = matched_ds {
            sum.disease_status.status = ds_idx;
        } else {
            sum.disease_status.status = DISEASE_STATUS_CC_CODE;
            sum.disease_status.status_cc = store_cc(&doc, &val_cc, m, text)?;
        }
    }

    // -----------------------------------------------------------------------
    // Pass 2.7: Performance Status (ECOG & Karnofsky)
    // -----------------------------------------------------------------------
    if let Some(ei) = ecog_idx {
        let en = bundle.entry(ei).ok_or(malformed("missing ECOG"))?.resource;
        check_domain_resource_closed(
            &doc,
            en,
            &["status", "category", "code", "subject", "effectiveDateTime", "valueInteger", "interpretation"],
            false,
        )?;
        check_meta_no_tag(&doc, en)?;
        if doc.get_str(en, "status") != Some("final") {
            return Err(malformed("ECOG status must be \"final\""));
        }
        check_single_category(&doc, en, OBS_CAT, "exam", "ECOG category must be exam")?;
        let sub = doc.get_object(en, "subject").ok_or(malformed("ECOG subject required"))?;
        resolve_ref_exact(&doc, &bundle, sub, pat_i, "ECOG subject must reference Patient")?;
        let val_node = doc.get(en, "valueInteger").ok_or(malformed("ECOG valueInteger required"))?;
        let val = doc.as_strict_u64(val_node).ok_or(malformed("ECOG valueInteger must be integer 0..4"))?;
        if val > 4 {
            return Err(malformed("ECOG valueInteger must be 0..=4"));
        }
        if let Some(interp_arr) = doc.get_array(en, "interpretation") {
            if interp_arr.len() != 1 {
                return Err(malformed("ECOG interpretation must have 1 entry"));
            }
            let icc = parse_cc_strict(&doc, at(interp_arr, 0))?;
            let expected_la = ECOG_GRADES
                .get(val as usize)
                .and_then(|g| core::str::from_utf8(g.loinc_answer).ok())
                .unwrap_or("");
            if !cc_has_coding(&doc, &icc, LOINC, expected_la) {
                return Err(malformed("ECOG interpretation does not match valueInteger"));
            }
        }
        sum.has_ecog = true;
        sum.ecog = val as u8;
        if let Some(ed) = doc.opt_str(en, "effectiveDateTime", 16)? {
            sum.ecog_date = parse_onc_date(ed.as_bytes())?;
        }
    }

    if let Some(ki) = kps_idx {
        let kn = bundle.entry(ki).ok_or(malformed("missing Karnofsky"))?.resource;
        check_domain_resource_closed(
            &doc,
            kn,
            &["status", "category", "code", "subject", "effectiveDateTime", "valueInteger"],
            false,
        )?;
        check_meta_no_tag(&doc, kn)?;
        if doc.get_str(kn, "status") != Some("final") {
            return Err(malformed("Karnofsky status must be \"final\""));
        }
        check_single_category(&doc, kn, OBS_CAT, "exam", "Karnofsky category must be exam")?;
        let sub = doc.get_object(kn, "subject").ok_or(malformed("Karnofsky subject required"))?;
        resolve_ref_exact(&doc, &bundle, sub, pat_i, "Karnofsky subject must reference Patient")?;
        let val_node = doc.get(kn, "valueInteger").ok_or(malformed("Karnofsky valueInteger required"))?;
        let val = doc.as_strict_u64(val_node).ok_or(malformed("Karnofsky valueInteger must be integer"))?;
        if !(10..=100).contains(&val) || val % 10 != 0 {
            return Err(malformed("Karnofsky valueInteger must be 10..=100 in steps of 10"));
        }
        sum.has_karnofsky = true;
        sum.karnofsky = val as u8;
        if let Some(kd) = doc.opt_str(kn, "effectiveDateTime", 16)? {
            sum.karnofsky_date = parse_onc_date(kd.as_bytes())?;
        }
    }

    // -----------------------------------------------------------------------
    // Pass 2.8: Biomarkers (TumorMarkerTest & GenomicVariant in order)
    // -----------------------------------------------------------------------
    sum.biomarkers_len = bio_len as u8;
    for i in 0..bio_len {
        let (bi, is_variant) = at(&bio_idxs, i);
        let bn = bundle.entry(bi).ok_or(malformed("missing biomarker Observation"))?.resource;
        if is_variant {
            check_domain_resource_closed(
                &doc,
                bn,
                &[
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
                false,
            )?;
        } else {
            check_domain_resource_closed(
                &doc,
                bn,
                &[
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
                false,
            )?;
        }
        check_meta_no_tag(&doc, bn)?;
        if doc.get_str(bn, "status") != Some("final") {
            return Err(malformed("biomarker Observation status must be \"final\""));
        }
        check_single_category(&doc, bn, OBS_CAT, "laboratory", "biomarker category must be laboratory")?;

        let sub = doc.get_object(bn, "subject").ok_or(malformed("biomarker subject required"))?;
        resolve_ref_exact(&doc, &bundle, sub, pat_i, "biomarker subject must reference Patient")?;
        if let Some(foc) = doc.get_array(bn, "focus") {
            if foc.len() != 1 {
                return Err(malformed("biomarker focus must have 1 reference"));
            }
            resolve_ref_exact(&doc, &bundle, at(foc, 0), prim_i, "biomarker focus must reference PrimaryCancerCondition")?;
        }

        let test_date = if let Some(ed) = doc.opt_str(bn, "effectiveDateTime", 16)? {
            parse_onc_date(ed.as_bytes())?
        } else {
            OncDate::default()
        };

        let note_ref = if let Some(notes) = doc.get_array(bn, "note") {
            if notes.len() != 1 {
                return Err(malformed("biomarker note must have at most 1 entry"));
            }
            let nt = parse_annotation(&doc, at(notes, 0), MAX_VARIANT_NOTE_LEN)?;
            push_text(m, text, nt, MAX_VARIANT_NOTE_LEN)?
        } else {
            StrRef::EMPTY
        };

        let mut b = Biomarker {
            is_variant,
            note: note_ref,
            test_date,
            ..Biomarker::default()
        };

        if is_variant {
            let val_node = doc
                .get_object(bn, "valueCodeableConcept")
                .ok_or(malformed("GenomicVariant valueCodeableConcept is required"))?;
            let val_cc = parse_cc_strict(&doc, val_node)?;
            // valueCodeableConcept MUST carry a required LL1971-2 LOINC coding
            if val_cc.coding_len() != 1 {
                return Err(malformed("GenomicVariant valueCodeableConcept must have 1 LL1971-2 coding"));
            }
            let vc0 = val_cc.coding(&doc, 0).ok_or(malformed("missing variant status coding"))?;
            if vc0.system != Some(LOINC) {
                return Err(malformed("GenomicVariant valueCodeableConcept must use LOINC LL1971-2"));
            }
            let vcode = vc0.code.ok_or(malformed("missing LL1971-2 code"))?;
            b.status = lookup_variant_status_by_code(vcode.as_bytes())
                .ok_or(malformed("invalid LL1971-2 code on GenomicVariant"))?;
            if let Some(st) = val_cc.text {
                b.status_text = push_text(m, text, st, MAX_CC_TEXT_LEN)?;
            }

            // component[gene-studied] (1..1, LOINC 48018-6)
            let comps = doc
                .get_array(bn, "component")
                .ok_or(malformed("GenomicVariant requires gene-studied component"))?;
            if comps.len() != 1 {
                return Err(malformed("GenomicVariant must have exactly 1 gene-studied component"));
            }
            let c0 = at(comps, 0);
            check_keys(&doc, c0, &["code", "valueCodeableConcept"])?;
            let c_code = parse_cc_strict(
                &doc,
                doc.get_object(c0, "code").ok_or(malformed("component.code required"))?,
            )?;
            if !cc_has_coding(&doc, &c_code, LOINC, "48018-6") {
                return Err(malformed("GenomicVariant component must be LOINC 48018-6 (gene-studied)"));
            }
            let g_cc = parse_cc_strict(
                &doc,
                doc.get_object(c0, "valueCodeableConcept")
                    .ok_or(malformed("gene-studied valueCodeableConcept required"))?,
            )?;
            let mut matched_gene = None;
            if g_cc.coding_len() == 1 {
                if let Some(gc0) = g_cc.coding(&doc, 0) {
                    if gc0.system == Some(HGNC) || gc0.system == Some(HGNC_ALT) {
                        if let Some(hgnc_code) = gc0.code {
                            matched_gene = lookup_variant_by_hgnc(
                                hgnc_code.as_bytes(),
                                g_cc.text.map(|s| s.as_bytes()),
                            );
                        }
                    }
                }
            }
            if let Some(idx) = matched_gene {
                b.marker_code = idx;
            } else {
                b.marker_code = BIOMARKER_CUSTOM_CODE;
                b.custom_cc = store_cc(&doc, &g_cc, m, text)?;
            }
        } else {
            // TumorMarkerTest
            let code_cc = parse_cc_strict(
                &doc,
                doc.get_object(bn, "code").ok_or(malformed("TumorMarkerTest code required"))?,
            )?;
            let mut matched_tm = None;
            if code_cc.coding_len() == 1 {
                if let Some(mc0) = code_cc.coding(&doc, 0) {
                    if mc0.system == Some(LOINC) {
                        if let Some(lc) = mc0.code {
                            matched_tm = lookup_tumor_marker_by_loinc(
                                lc.as_bytes(),
                                code_cc.text.map(|s| s.as_bytes()),
                            );
                        }
                    }
                }
            }
            if let Some(idx) = matched_tm {
                b.marker_code = idx;
            } else {
                b.marker_code = BIOMARKER_CUSTOM_CODE;
                b.custom_cc = store_cc(&doc, &code_cc, m, text)?;
            }

            let vcc_node = doc.get_object(bn, "valueCodeableConcept");
            let vqty_node = doc.get_object(bn, "valueQuantity");
            if vcc_node.is_some() && vqty_node.is_some() {
                return Err(malformed("TumorMarkerTest cannot carry both valueCodeableConcept and valueQuantity"));
            }
            if let Some(val_node) = vcc_node {
                let val_cc = parse_cc_strict(&doc, val_node)?;
                let mut matched_st = None;
                if val_cc.coding_len() == 1 {
                    if let Some(vc0) = val_cc.coding(&doc, 0) {
                        if let (Some(vs), Some(vc)) = (vc0.system, vc0.code) {
                            matched_st = lookup_tumor_marker_status(
                                vs.as_bytes(),
                                vc.as_bytes(),
                                val_cc.text.map(|s| s.as_bytes()),
                            );
                        }
                    }
                }
                if let Some(st_idx) = matched_st {
                    b.status = st_idx;
                } else {
                    b.status = BIOMARKER_STATUS_CC_CODE;
                    b.status_cc = store_cc(&doc, &val_cc, m, text)?;
                }
            } else if let Some(qty_node) = vqty_node {
                let q = parse_quantity_raw(&doc, qty_node, true)?;
                let dec = q.decimal.normalize();
                if dec.scale > MAX_DECIMAL_SCALE || dec.mantissa > MAX_DECIMAL_MANTISSA {
                    return Err(malformed("TumorMarkerTest valueQuantity decimal out of range"));
                }
                if q.code.is_some() && q.system.is_none() {
                    return Err(malformed("TumorMarkerTest valueQuantity.code requires system"));
                }
                let comparator = match q.comparator {
                    None => QTY_COMP_NONE,
                    Some("<") => QTY_COMP_LT,
                    Some("<=") => QTY_COMP_LE,
                    Some(">=") => QTY_COMP_GE,
                    Some(">") => QTY_COMP_GT,
                    _ => return Err(malformed("invalid TumorMarkerTest valueQuantity.comparator")),
                };
                let unit = if let Some(u) = q.unit {
                    push_text(m, text, u, MAX_UNIT_LEN)?
                } else {
                    StrRef::EMPTY
                };
                let (system_kind, system) = match q.system {
                    None => (QTY_SYS_NONE, StrRef::EMPTY),
                    Some(UCUM) => (QTY_SYS_UCUM, StrRef::EMPTY),
                    Some(other) => (QTY_SYS_CUSTOM, push_uri(m, text, other, MAX_CODING_SYSTEM_LEN)?),
                };
                let code = if let Some(c) = q.code {
                    push_text(m, text, c, MAX_UNIT_LEN)?
                } else {
                    StrRef::EMPTY
                };
                b.status = BIOMARKER_STATUS_QTY_CODE;
                b.val_qty = OncQuantity { value: dec, comparator, unit, system_kind, system, code };
            } else {
                return Err(malformed("TumorMarkerTest requires valueCodeableConcept or valueQuantity"));
            }

            if let Some(interp_arr) = doc.get_array(bn, "interpretation") {
                if interp_arr.len() != 1 {
                    return Err(malformed("TumorMarkerTest.interpretation must have 1 entry"));
                }
                let icc = parse_cc_strict(&doc, at(interp_arr, 0))?;
                b.has_interpretation = true;
                b.interpretation_cc = store_cc(&doc, &icc, m, text)?;
            }
        }

        put(&mut sum.biomarkers, i, b);
    }

    // -----------------------------------------------------------------------
    // Pass 2.9: Systemic Therapy Regimens (MedicationStatement)
    // -----------------------------------------------------------------------
    sum.regimens_len = med_len as u8;
    for i in 0..med_len {
        let mi = at(&med_idxs, i);
        let mn = bundle.entry(mi).ok_or(malformed("missing MedicationStatement"))?.resource;
        check_domain_resource_closed(
            &doc,
            mn,
            &[
                "extension",
                "status",
                "statusReason",
                "medicationCodeableConcept",
                "subject",
                "effectivePeriod",
                "reasonReference",
                "note",
            ],
            false,
        )?;
        check_meta_no_tag(&doc, mn)?;

        // extension: mcode-procedure-intent (1..1)
        let exts = doc
            .get_array(mn, "extension")
            .ok_or(malformed("MedicationStatement requires mcode-procedure-intent extension"))?;
        if exts.len() != 1 {
            return Err(malformed("MedicationStatement must have exactly 1 extension"));
        }
        let ex0 = at(exts, 0);
        check_keys(&doc, ex0, &["url", "valueCodeableConcept"])?;
        if doc.get_str(ex0, "url") != Some(EXT_PROC_INTENT) {
            return Err(malformed("unauthorized extension on MedicationStatement"));
        }
        let int_cc = parse_cc_strict(
            &doc,
            doc.get_object(ex0, "valueCodeableConcept")
                .ok_or(malformed("mcode-procedure-intent valueCodeableConcept required"))?,
        )?;
        let (intent, intent_cc) = if int_cc.coding_len() == 1 {
            if let Some(ic0) = int_cc.coding(&doc, 0) {
                if ic0.system == Some(SNOMED) {
                    if let Some(ic_code) = ic0.code {
                        if let Some(idx) = lookup_therapy_intent_by_code(
                            ic_code.as_bytes(),
                            int_cc.text.map(|s| s.as_bytes()),
                        ) {
                            (idx, CodeableConcept::default())
                        } else {
                            (THERAPY_INTENT_CC_CODE, store_cc(&doc, &int_cc, m, text)?)
                        }
                    } else {
                        (THERAPY_INTENT_CC_CODE, store_cc(&doc, &int_cc, m, text)?)
                    }
                } else {
                    (THERAPY_INTENT_CC_CODE, store_cc(&doc, &int_cc, m, text)?)
                }
            } else {
                (THERAPY_INTENT_CC_CODE, store_cc(&doc, &int_cc, m, text)?)
            }
        } else {
            (THERAPY_INTENT_CC_CODE, store_cc(&doc, &int_cc, m, text)?)
        };

        // status (excludes entered-in-error!)
        let st_str = doc.req_str(mn, "status", 24)?;
        let status = lookup_therapy_status(st_str.as_bytes())
            .ok_or(malformed("invalid or disallowed MedicationStatement.status"))?;

        // optional statusReason[0]
        let (has_sr, sr, sr_cc) = if let Some(sr_arr) = doc.get_array(mn, "statusReason") {
            if sr_arr.len() != 1 {
                return Err(malformed("MedicationStatement.statusReason must have 1 entry"));
            }
            let scc = parse_cc_strict(&doc, at(sr_arr, 0))?;
            if scc.coding_len() == 1 {
                if let Some(sc0) = scc.coding(&doc, 0) {
                    if sc0.system == Some(SNOMED) {
                        if let Some(sc_code) = sc0.code {
                            if let Some(idx) = lookup_therapy_stop_reason_by_code(
                                sc_code.as_bytes(),
                                scc.text.map(|s| s.as_bytes()),
                            ) {
                                (true, idx, CodeableConcept::default())
                            } else {
                                (true, STATUS_REASON_CC_CODE, store_cc(&doc, &scc, m, text)?)
                            }
                        } else {
                            (true, STATUS_REASON_CC_CODE, store_cc(&doc, &scc, m, text)?)
                        }
                    } else {
                        (true, STATUS_REASON_CC_CODE, store_cc(&doc, &scc, m, text)?)
                    }
                } else {
                    (true, STATUS_REASON_CC_CODE, store_cc(&doc, &scc, m, text)?)
                }
            } else {
                (true, STATUS_REASON_CC_CODE, store_cc(&doc, &scc, m, text)?)
            }
        } else {
            (false, 0u8, CodeableConcept::default())
        };

        // medicationCodeableConcept
        let med_node = doc
            .get_object(mn, "medicationCodeableConcept")
            .ok_or(malformed("MedicationStatement.medicationCodeableConcept is required"))?;
        let mcc = parse_cc_strict(&doc, med_node)?;
        let (has_med_cc, name, med_cc) = if mcc.coding_len() == 0 {
            let t = mcc.text.ok_or(malformed("medicationCodeableConcept.text is required"))?;
            (false, push_text(m, text, t, MAX_REGIMEN_NAME_LEN)?, CodeableConcept::default())
        } else {
            (true, StrRef::EMPTY, store_cc(&doc, &mcc, m, text)?)
        };

        // subject & reasonReference
        let sub = doc.get_object(mn, "subject").ok_or(malformed("MedicationStatement.subject required"))?;
        resolve_ref_exact(&doc, &bundle, sub, pat_i, "MedicationStatement.subject must reference Patient")?;
        let rr = doc
            .get_array(mn, "reasonReference")
            .ok_or(malformed("MedicationStatement.reasonReference is required"))?;
        if rr.len() != 1 {
            return Err(malformed("MedicationStatement.reasonReference must have 1 reference"));
        }
        resolve_ref_exact(
            &doc,
            &bundle,
            at(rr, 0),
            prim_i,
            "MedicationStatement.reasonReference must reference PrimaryCancerCondition",
        )?;

        // effectivePeriod
        let ep_node = doc
            .get_object(mn, "effectivePeriod")
            .ok_or(malformed("MedicationStatement.effectivePeriod is required"))?;
        let (ep_start, ep_end) = parse_period(&doc, ep_node)?;
        let start_s = ep_start.ok_or(malformed("MedicationStatement.effectivePeriod.start is required"))?;
        let start_date = parse_onc_date(start_s.as_bytes())?;
        let end_date = if let Some(es) = ep_end {
            parse_onc_date(es.as_bytes())?
        } else {
            OncDate::default()
        };

        // optional note[] (strictly cycle count note and/or cardiotoxic cumulative dose note)
        let mut has_cc = false;
        let mut cycles_completed = 0u8;
        let mut has_cp = false;
        let mut cycles_planned = 0u8;
        let mut cardiotoxic_note = StrRef::EMPTY;
        if let Some(notes) = doc.get_array(mn, "note") {
            if notes.len() > 2 {
                return Err(malformed("MedicationStatement.note may have at most 2 entries"));
            }
            for &nn in notes {
                let nt = parse_annotation(&doc, nn, MAX_CC_TEXT_LEN)?;
                let nb = nt.as_bytes();
                if let Some(rest) = nb.strip_prefix(b"Cycles: ") {
                    if has_cc || has_cp {
                        return Err(malformed("duplicate cycle count note"));
                    }
                    let slash = rest
                        .iter()
                        .position(|&c| c == b'/')
                        .ok_or(malformed("invalid Cycles: X/Y note"))?;
                    let c_done = parse_u8_ascii_bounded(rest.get(..slash).unwrap_or(b""), MAX_CYCLES)
                        .ok_or(malformed("invalid cycles completed in note"))?;
                    let c_plan =
                        parse_u8_ascii_bounded(rest.get(slash + 1..).unwrap_or(b""), MAX_CYCLES)
                            .ok_or(malformed("invalid cycles planned in note"))?;
                    has_cc = true;
                    cycles_completed = c_done;
                    has_cp = true;
                    cycles_planned = c_plan;
                } else if let Some(rest) = nb.strip_prefix(b"Cycles completed: ") {
                    if has_cc || has_cp {
                        return Err(malformed("duplicate cycle count note"));
                    }
                    cycles_completed = parse_u8_ascii_bounded(rest, MAX_CYCLES)
                        .ok_or(malformed("invalid cycles completed in note"))?;
                    has_cc = true;
                } else if let Some(rest) = nb.strip_prefix(b"Cycles planned: ") {
                    if has_cc || has_cp {
                        return Err(malformed("duplicate cycle count note"));
                    }
                    cycles_planned = parse_u8_ascii_bounded(rest, MAX_CYCLES)
                        .ok_or(malformed("invalid cycles planned in note"))?;
                    has_cp = true;
                } else if let Some(rest) = nb.strip_prefix(b"Cardiotoxic cumulative dose: ") {
                    if !cardiotoxic_note.is_empty() {
                        return Err(malformed("duplicate cardiotoxic cumulative dose note"));
                    }
                    let rest_str = core::str::from_utf8(rest).map_err(|_| malformed("invalid UTF-8"))?;
                    cardiotoxic_note = push_text(m, text, rest_str, MAX_CARDIOTOXIC_LEN)?;
                } else {
                    return Err(malformed(
                        "MedicationStatement.note must be 'Cycles: X/Y', 'Cycles completed: X', 'Cycles planned: Y', or 'Cardiotoxic cumulative dose: ...'",
                    ));
                }
            }
        }

        put(
            &mut sum.regimens,
            i,
            Regimen {
                has_med_cc,
                name,
                med_cc,
                intent,
                intent_cc,
                status,
                has_status_reason: has_sr,
                status_reason: sr,
                status_reason_cc: sr_cc,
                start_date,
                end_date,
                has_cycles_completed: has_cc,
                cycles_completed,
                has_cycles_planned: has_cp,
                cycles_planned,
                cardiotoxic_note,
                immunotherapy_alert: false,
            },
        );
    }

    // -----------------------------------------------------------------------
    // Pass 2.10: Emergency Immunotherapy irAE Flags (verify against regimens!)
    // -----------------------------------------------------------------------
    let expected_flag_author = prac_idx.or(org_idx);
    for i in 0..flag_len {
        let fi = at(&flag_idxs, i);
        let fn_node = bundle.entry(fi).ok_or(malformed("missing Flag"))?.resource;
        check_domain_resource_closed(
            &doc,
            fn_node,
            &["status", "category", "code", "subject", "period", "author"],
            false,
        )?;
        check_flag_meta_tag(&doc, fn_node)?;

        if doc.get_str(fn_node, "status") != Some("active") {
            return Err(malformed("immunotherapy Flag status must be \"active\""));
        }
        check_single_category(&doc, fn_node, FLAG_CAT, "drug", "Flag category must be drug")?;
        let sub = doc.get_object(fn_node, "subject").ok_or(malformed("Flag subject required"))?;
        resolve_ref_exact(&doc, &bundle, sub, pat_i, "Flag subject must reference Patient")?;

        if let Some(auth_node) = doc.get_object(fn_node, "author") {
            let exp_auth = expected_flag_author.ok_or(malformed("Flag.author references missing Practitioner/Organization"))?;
            resolve_ref_exact(&doc, &bundle, auth_node, exp_auth, "Flag.author must reference Practitioner or Organization")?;
        }

        let per_node = doc.get_object(fn_node, "period").ok_or(malformed("Flag.period is required"))?;
        let (ps, pe) = parse_period(&doc, per_node)?;
        let f_start = parse_onc_date(ps.ok_or(malformed("Flag.period.start is required"))?.as_bytes())?;
        let f_end = if let Some(es) = pe {
            parse_onc_date(es.as_bytes())?
        } else {
            OncDate::default()
        };

        let code_cc = parse_cc_strict(
            &doc,
            doc.get_object(fn_node, "code").ok_or(malformed("Flag.code is required"))?,
        )?;
        if !cc_has_coding(&doc, &code_cc, SNOMED, "76334006") {
            return Err(malformed("immunotherapy Flag.code must include SNOMED 76334006"));
        }
        let ftext = code_cc.text.ok_or(malformed("immunotherapy Flag.code.text is required"))?;
        let after_prefix = ftext
            .as_bytes()
            .strip_prefix(b"IMMUNOTHERAPY ALERT (irAE risk): ")
            .ok_or(malformed("immunotherapy Flag.code.text has invalid prefix"))?;
        let suffix_pos = after_prefix
            .windows(3)
            .position(|w| w == b" - ")
            .ok_or(malformed("immunotherapy Flag.code.text missing ' - ' separator"))?;
        let flag_reg_name = after_prefix.get(..suffix_pos).unwrap_or(b"");

        let mut matched_reg: Option<usize> = None;
        for r_i in 0..med_len {
            if let Some(reg) = sum.regimens.get(r_i) {
                let rlabel = if reg.has_med_cc {
                    reg.med_cc.label(text)
                } else {
                    text.slice_ref(reg.name)
                };
                if rlabel == flag_reg_name && reg.start_date == f_start && reg.end_date == f_end {
                    if reg.immunotherapy_alert {
                        return Err(malformed("duplicate immunotherapy Flag for same regimen"));
                    }
                    matched_reg = Some(r_i);
                    break;
                }
            }
        }
        let Some(ri) = matched_reg else {
            return Err(malformed("immunotherapy Flag does not match any MedicationStatement regimen"));
        };
        if let Some(reg) = sum.regimens.get_mut(ri) {
            reg.immunotherapy_alert = true;
        }
    }

    // -----------------------------------------------------------------------
    // Pass 2.11: Radiotherapy Volumes (BodyStructure) & Course Summaries
    // -----------------------------------------------------------------------
    if rt_vol_len != rt_course_len {
        return Err(malformed("each radiotherapy course must pair 1-to-1 with a RadiotherapyVolume BodyStructure"));
    }
    let mut vol_descriptions = [StrRef::EMPTY; MAX_RADIATION];
    let mut vol_used = [false; MAX_RADIATION];
    for i in 0..rt_vol_len {
        let vi = at(&rt_vol_idxs, i);
        let vn = bundle.entry(vi).ok_or(malformed("missing BodyStructure"))?.resource;
        check_domain_resource_closed(&doc, vn, &["description", "patient"], false)?;
        check_meta_no_tag(&doc, vn)?;
        let desc = doc.req_str(vn, "description", MAX_TARGET_SITE_LEN)?;
        let pat_ref = doc.get_object(vn, "patient").ok_or(malformed("BodyStructure.patient required"))?;
        resolve_ref_exact(&doc, &bundle, pat_ref, pat_i, "BodyStructure.patient must reference Patient")?;
        put(&mut vol_descriptions, i, push_text(m, text, desc, MAX_TARGET_SITE_LEN)?);
    }

    sum.radiation_len = rt_course_len as u8;
    for i in 0..rt_course_len {
        let ri = at(&rt_course_idxs, i);
        let rn = bundle.entry(ri).ok_or(malformed("missing radiotherapy Procedure"))?.resource;
        check_domain_resource_closed(
            &doc,
            rn,
            &[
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
            false,
        )?;
        check_meta_no_tag(&doc, rn)?;

        // subject & reasonReference
        let sub = doc.get_object(rn, "subject").ok_or(malformed("radiotherapy subject required"))?;
        resolve_ref_exact(&doc, &bundle, sub, pat_i, "radiotherapy subject must reference Patient")?;
        let rr = doc
            .get_array(rn, "reasonReference")
            .ok_or(malformed("radiotherapy reasonReference required"))?;
        if rr.len() != 1 {
            return Err(malformed("radiotherapy reasonReference must have 1 reference"));
        }
        resolve_ref_exact(&doc, &bundle, at(rr, 0), prim_i, "radiotherapy reasonReference must reference PrimaryCancerCondition")?;

        // code must carry SNOMED 1217123003
        let code_cc = parse_cc_strict(
            &doc,
            doc.get_object(rn, "code").ok_or(malformed("radiotherapy code required"))?,
        )?;
        if !cc_has_coding(&doc, &code_cc, SNOMED, "1217123003") {
            return Err(malformed("radiotherapy course code must carry SNOMED 1217123003"));
        }

        // optional category
        if let Some(cat_node) = doc.get_object(rn, "category") {
            let _ = parse_cc_strict(&doc, cat_node)?;
        }

        // performedPeriod & status consistency
        let pp_node = doc
            .get_object(rn, "performedPeriod")
            .ok_or(malformed("radiotherapy performedPeriod required"))?;
        let (ps, pe) = parse_period(&doc, pp_node)?;
        let start_date = parse_onc_date(ps.ok_or(malformed("radiotherapy performedPeriod.start required"))?.as_bytes())?;
        let end_date = if let Some(es) = pe {
            parse_onc_date(es.as_bytes())?
        } else {
            OncDate::default()
        };
        let status = doc.req_str(rn, "status", 24)?;
        if end_date.is_present() {
            if status != "completed" {
                return Err(malformed("radiotherapy status must be \"completed\" when performedPeriod.end is present"));
            }
        } else if status != "in-progress" {
            return Err(malformed("radiotherapy status must be \"in-progress\" when performedPeriod.end is absent"));
        }

        // Extensions: sessions, doseDeliveredToVolume, modalityAndTechnique
        let exts = doc
            .get_array(rn, "extension")
            .ok_or(malformed("radiotherapy course requires mCODE extensions"))?;
        if exts.len() != 3 {
            return Err(malformed("radiotherapy course must carry exactly 3 mCODE extensions"));
        }
        let mut sessions_opt: Option<u8> = None;
        let mut dose_cgy_opt: Option<u32> = None;
        let mut vol_slot_opt: Option<usize> = None;
        let mut mod_opt: Option<(u8, CodeableConcept, bool, CodeableConcept)> = None;

        for &ex in exts {
            let url = doc.req_str(ex, "url", 128)?;
            match url {
                EXT_RT_SESSIONS => {
                    check_keys(&doc, ex, &["url", "valueUnsignedInt"])?;
                    if sessions_opt.is_some() {
                        return Err(malformed("duplicate mcode-radiotherapy-sessions extension"));
                    }
                    let vn = doc.get(ex, "valueUnsignedInt").ok_or(malformed("sessions valueUnsignedInt required"))?;
                    let v = doc.as_strict_u64(vn).ok_or(malformed("sessions must be unsignedInt"))?;
                    if v < 1 || v > MAX_FRACTIONS as u64 {
                        return Err(malformed("radiotherapy fractions out of range 1..=100"));
                    }
                    sessions_opt = Some(v as u8);
                }
                EXT_RT_DOSE => {
                    check_keys(&doc, ex, &["url", "extension"])?;
                    if dose_cgy_opt.is_some() {
                        return Err(malformed("duplicate doseDeliveredToVolume extension"));
                    }
                    let subs = doc
                        .get_array(ex, "extension")
                        .ok_or(malformed("doseDeliveredToVolume requires sub-extensions"))?;
                    let mut sub_vol: Option<usize> = None;
                    let mut sub_dose: Option<u32> = None;
                    let mut sub_frac: Option<u8> = None;
                    for &sub in subs {
                        let surl = doc.req_str(sub, "url", 64)?;
                        match surl {
                            "volume" => {
                                check_keys(&doc, sub, &["url", "valueReference"])?;
                                let vref = doc.get_object(sub, "valueReference").ok_or(malformed("volume.valueReference required"))?;
                                let target_idx = bundle
                                    .resolve_ref(&doc, parse_reference(&doc, vref)?)
                                    .ok_or(malformed("dangling radiotherapy volume reference"))?;
                                let mut found_slot = None;
                                for vi in 0..rt_vol_len {
                                    if at(&rt_vol_idxs, vi) == target_idx {
                                        found_slot = Some(vi);
                                        break;
                                    }
                                }
                                let slot = found_slot.ok_or(malformed("volume must reference a BodyStructure entry"))?;
                                if at(&vol_used, slot) {
                                    return Err(malformed("BodyStructure referenced by multiple radiotherapy courses"));
                                }
                                put(&mut vol_used, slot, true);
                                sub_vol = Some(slot);
                            }
                            "totalDoseDelivered" => {
                                check_keys(&doc, sub, &["url", "valueQuantity"])?;
                                let q = parse_quantity_raw(
                                    &doc,
                                    doc.get_object(sub, "valueQuantity")
                                        .ok_or(malformed("totalDoseDelivered valueQuantity required"))?,
                                    false,
                                )?;
                                if q.system != Some(UCUM) || q.code != Some("cGy") || q.unit != Some("cGy") {
                                    return Err(malformed("totalDoseDelivered must be UCUM cGy"));
                                }
                                if q.decimal.neg || q.decimal.scale != 0 {
                                    return Err(malformed("totalDoseDelivered value must be an integer cGy"));
                                }
                                let v = q.decimal.mantissa;
                                if v < 1 || v > MAX_DOSE_CGY as u64 {
                                    return Err(malformed("totalDoseDelivered cGy out of range 1..=50000"));
                                }
                                sub_dose = Some(v as u32);
                            }
                            "fractionsDelivered" => {
                                check_keys(&doc, sub, &["url", "valueUnsignedInt"])?;
                                let fn_v = doc.get(sub, "valueUnsignedInt").ok_or(malformed("fractionsDelivered valueUnsignedInt required"))?;
                                let fv = doc.as_strict_u64(fn_v).ok_or(malformed("fractionsDelivered must be unsignedInt"))?;
                                if fv < 1 || fv > MAX_FRACTIONS as u64 {
                                    return Err(malformed("fractionsDelivered out of range"));
                                }
                                sub_frac = Some(fv as u8);
                            }
                            _ => return Err(malformed("unknown sub-extension in doseDeliveredToVolume")),
                        }
                    }
                    vol_slot_opt = Some(sub_vol.ok_or(malformed("doseDeliveredToVolume.volume is required"))?);
                    dose_cgy_opt = Some(sub_dose.ok_or(malformed("doseDeliveredToVolume.totalDoseDelivered is required"))?);
                    if let (Some(sf), Some(sess)) = (sub_frac, sessions_opt) {
                        if sf != sess {
                            return Err(malformed("fractionsDelivered must equal actualNumberOfSessions"));
                        }
                    }
                }
                EXT_RT_MOD_TECH => {
                    check_keys(&doc, ex, &["url", "extension"])?;
                    if mod_opt.is_some() {
                        return Err(malformed("duplicate modalityAndTechnique extension"));
                    }
                    let subs = doc
                        .get_array(ex, "extension")
                        .ok_or(malformed("modalityAndTechnique requires sub-extensions"))?;
                    let mut m_node: Option<NodeId> = None;
                    let mut t_node: Option<NodeId> = None;
                    for &sub in subs {
                        let surl = doc.req_str(sub, "url", 128)?;
                        check_keys(&doc, sub, &["url", "valueCodeableConcept"])?;
                        let vcc = doc.get_object(sub, "valueCodeableConcept").ok_or(malformed("valueCodeableConcept required"))?;
                        match surl {
                            EXT_RT_MODALITY => {
                                if m_node.is_some() {
                                    return Err(malformed("duplicate modality sub-extension"));
                                }
                                m_node = Some(vcc);
                            }
                            EXT_RT_TECHNIQUE => {
                                if t_node.is_some() {
                                    return Err(malformed("at most 1 technique sub-extension supported"));
                                }
                                t_node = Some(vcc);
                            }
                            _ => return Err(malformed("unknown sub-extension in modalityAndTechnique")),
                        }
                    }
                    let mcc = parse_cc_strict(&doc, m_node.ok_or(malformed("modality sub-extension is required"))?)?;
                    let tcc_opt = if let Some(tn) = t_node {
                        Some(parse_cc_strict(&doc, tn)?)
                    } else {
                        None
                    };

                    let mut matched_mt = None;
                    if mcc.coding_len() == 1 && mcc.text.is_none() {
                        if let Some(tcc) = tcc_opt {
                            if tcc.coding_len() == 1 {
                                if let (Some(mc0), Some(tc0)) = (mcc.coding(&doc, 0), tcc.coding(&doc, 0)) {
                                    if let (Some(ms), Some(mc), Some(ts), Some(tc)) =
                                        (mc0.system, mc0.code, tc0.system, tc0.code)
                                    {
                                        matched_mt = lookup_radiation_mod_tech(
                                            ms.as_bytes(),
                                            mc.as_bytes(),
                                            ts.as_bytes(),
                                            tc.as_bytes(),
                                            tcc.text.map(|s| s.as_bytes()),
                                        );
                                    }
                                }
                            }
                        }
                    }
                    if let Some(m_idx) = matched_mt {
                        mod_opt = Some((m_idx, CodeableConcept::default(), false, CodeableConcept::default()));
                    } else {
                        let stored_m = store_cc(&doc, &mcc, m, text)?;
                        let (has_t, stored_t) = if let Some(tcc) = tcc_opt {
                            (true, store_cc(&doc, &tcc, m, text)?)
                        } else {
                            (false, CodeableConcept::default())
                        };
                        mod_opt = Some((RADIATION_MODALITY_CC_CODE, stored_m, has_t, stored_t));
                    }
                }
                _ => return Err(malformed("unauthorized extension on radiotherapy Procedure")),
            }
        }

        let fractions = sessions_opt.ok_or(malformed("missing mcode-radiotherapy-sessions"))?;
        let total_dose_cgy = dose_cgy_opt.ok_or(malformed("missing totalDoseDelivered"))?;
        let vol_slot = vol_slot_opt.ok_or(malformed("missing radiotherapy volume reference"))?;
        let (modality, modality_cc, has_technique_cc, technique_cc) =
            mod_opt.ok_or(malformed("missing modalityAndTechnique"))?;
        let target_site = at(&vol_descriptions, vol_slot);

        // Optional bodySite[0].text must match BodyStructure.description if present
        if let Some(bs_arr) = doc.get_array(rn, "bodySite") {
            if bs_arr.len() != 1 {
                return Err(malformed("radiotherapy bodySite must have 1 entry"));
            }
            let bs_cc = parse_cc_strict(&doc, at(bs_arr, 0))?;
            if let Some(bt) = bs_cc.text {
                if bt.as_bytes() != text.slice_ref(target_site) {
                    return Err(malformed("radiotherapy bodySite.text must match BodyStructure.description"));
                }
            }
        }

        // Optional note[0] must be a closed Annotation
        if let Some(notes) = doc.get_array(rn, "note") {
            if notes.len() != 1 {
                return Err(malformed("radiotherapy note must have at most 1 entry"));
            }
            let nt = parse_annotation(&doc, at(notes, 0), MAX_CC_TEXT_LEN)?;
            if !nt.starts_with("Total dose: ") {
                return Err(malformed("radiotherapy note must start with 'Total dose: '"));
            }
        }

        put(
            &mut sum.radiation,
            i,
            RadiationCourse {
                target_site,
                modality,
                modality_cc,
                has_technique_cc,
                technique_cc,
                total_dose_cgy,
                fractions,
                start_date,
                end_date,
            },
        );
    }

    // -----------------------------------------------------------------------
    // Pass 2.12: Cancer Surgeries (Procedure)
    // -----------------------------------------------------------------------
    sum.surgeries_len = surg_len as u8;
    for i in 0..surg_len {
        let si = at(&surg_idxs, i);
        let sn = bundle.entry(si).ok_or(malformed("missing surgical Procedure"))?.resource;
        check_domain_resource_closed(
            &doc,
            sn,
            &["status", "category", "code", "subject", "performedDateTime", "reasonReference", "outcome"],
            false,
        )?;
        check_meta_no_tag(&doc, sn)?;
        if doc.get_str(sn, "status") != Some("completed") {
            return Err(malformed("surgical Procedure status must be \"completed\""));
        }
        if let Some(cat_node) = doc.get_object(sn, "category") {
            let _ = parse_cc_strict(&doc, cat_node)?;
        }
        let code_cc = parse_cc_strict(
            &doc,
            doc.get_object(sn, "code").ok_or(malformed("surgical Procedure.code required"))?,
        )?;
        let (has_proc_cc, procedure, proc_cc) = if code_cc.coding_len() == 0 {
            let t = code_cc.text.ok_or(malformed("surgical Procedure.code.text required"))?;
            (false, push_text(m, text, t, MAX_PROCEDURE_LEN)?, CodeableConcept::default())
        } else {
            (true, StrRef::EMPTY, store_cc(&doc, &code_cc, m, text)?)
        };

        let sub = doc.get_object(sn, "subject").ok_or(malformed("surgical Procedure.subject required"))?;
        resolve_ref_exact(&doc, &bundle, sub, pat_i, "surgical Procedure.subject must reference Patient")?;
        let pd = doc.req_str(sn, "performedDateTime", 16)?;
        let date = parse_onc_date(pd.as_bytes())?;
        let rr = doc
            .get_array(sn, "reasonReference")
            .ok_or(malformed("surgical Procedure.reasonReference required"))?;
        if rr.len() != 1 {
            return Err(malformed("surgical Procedure.reasonReference must have 1 reference"));
        }
        resolve_ref_exact(&doc, &bundle, at(rr, 0), prim_i, "surgical Procedure.reasonReference must reference PrimaryCancerCondition")?;

        let (margins, margins_cc) = if let Some(out_node) = doc.get_object(sn, "outcome") {
            let occ = parse_cc_strict(&doc, out_node)?;
            if occ.coding_len() == 1 {
                if let Some(oc0) = occ.coding(&doc, 0) {
                    if oc0.system == Some(SNOMED) {
                        if let Some(oc_code) = oc0.code {
                            if let Some(midx) = lookup_surgery_margins_by_code(
                                oc_code.as_bytes(),
                                occ.text.map(|s| s.as_bytes()),
                            ) {
                                (midx, CodeableConcept::default())
                            } else {
                                (SURGERY_MARGINS_CC_CODE, store_cc(&doc, &occ, m, text)?)
                            }
                        } else {
                            (SURGERY_MARGINS_CC_CODE, store_cc(&doc, &occ, m, text)?)
                        }
                    } else {
                        (SURGERY_MARGINS_CC_CODE, store_cc(&doc, &occ, m, text)?)
                    }
                } else {
                    (SURGERY_MARGINS_CC_CODE, store_cc(&doc, &occ, m, text)?)
                }
            } else {
                (SURGERY_MARGINS_CC_CODE, store_cc(&doc, &occ, m, text)?)
            }
        } else {
            (0u8, CodeableConcept::default())
        };

        put(
            &mut sum.surgeries,
            i,
            Surgery { has_proc_cc, procedure, proc_cc, date, margins, margins_cc },
        );
    }

    Ok(())
}
