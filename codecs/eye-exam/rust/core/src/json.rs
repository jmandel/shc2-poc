//! Strict `#![no_std]`, zero-float, zero-panic Full FHIR Lockdown parser for `eye-exam`.
//!
//! Accepts ONLY the canonical CODEC-ABI v0.2 card-contents envelope:
//! `{ "bundle": <Shc2EyeExamBundle>, "shlink"?: <ShlInput> }`.
//!
//! Strictly validates every resource against the closed `shc2-eye-exam-*` FHIR R4 profile
//! family, resolves all internal references (`fullUrl` and `ResourceType/id`), enforces
//! exact fixed-point bounds and zero-float decimal precision, verifies derived Snellen
//! components when present, and projects into the canonical `EyeExamRecord` wire struct.

use crate::bundle::{write_snellen, EXT_RX_EXPIRATION};
use crate::model::*;
use shc2_codec_kit::fhir_bundle::{
    check_domain_resource_closed, check_keys, check_no_unexpected_primitive_exts, parse_annotation,
    parse_bundle_envelope, parse_card_input, parse_codeable_concept, parse_contact_point,
    parse_human_name, parse_identifier, parse_reference, parse_reference_or_dar, CardInput,
    JsonDoc, NodeId, ParsedBundle, ParsedCodeableConcept,
};
use shc2_codec_kit::{at, limit, malformed, put, Av, Buf, Mem, Pod, StrRef, R};

const LOINC: &str = "http://loinc.org";
const SNOMED: &str = "http://snomed.info/sct";
const UCUM: &str = "http://unitsofmeasure.org";
const OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
const COND_CLIN: &str = "http://terminology.hl7.org/CodeSystem/condition-clinical";
const COND_VER: &str = "http://terminology.hl7.org/CodeSystem/condition-ver-status";
const COND_CAT: &str = "http://terminology.hl7.org/CodeSystem/condition-category";
const US_NPI: &str = "http://hl7.org/fhir/sid/us-npi";
const EYE_CS: &str = "https://lab.smarthealth.cards/CodeSystem/eye-exam";
const EXT_RX_EXPIRATION_STR: &str =
    "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration";
const EXT_BODY_SITE_STR: &str = "http://hl7.org/fhir/StructureDefinition/bodySite";
const PRODUCT_SYSTEM_STR: &str =
    "http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct";

#[derive(Clone, Copy, PartialEq, Eq)]
enum PerfTarget {
    Prac(u8), // index into raw_pracs
    Org,
}

#[derive(Clone, Copy, Default)]
struct ParsedPd {
    prev_vp_idx: u8, // 0..4 or 0xFF
    date_days: u32,
    has_pd: bool,
    pd_h: u8,
    has_pd_right: bool,
    pd_right_h: u8,
    has_pd_left: bool,
    pd_left_h: u8,
    perf_kind: u8, // 0=none, 1=prac, 2=org
    perf_raw_prac: u8,
    paired: bool,
}
impl Pod for ParsedPd {}

impl ParsedPd {
    fn perf(&self) -> Option<PerfTarget> {
        match self.perf_kind {
            1 => Some(PerfTarget::Prac(self.perf_raw_prac)),
            2 => Some(PerfTarget::Org),
            _ => None,
        }
    }
}

fn check_meta_no_tag(doc: &JsonDoc, node: NodeId) -> R<()> {
    if let Some(meta) = doc.get_object(node, "meta") {
        if doc.get(meta, "tag").is_some() {
            return Err(malformed("meta.tag is not allowed in closed eye-exam Bundle"));
        }
    }
    Ok(())
}

fn push_checked_text<M: Mem>(
    m: &mut M,
    text: &mut Buf,
    s: &str,
    max_len: usize,
) -> R<StrRef> {
    let b = s.as_bytes();
    if b.is_empty() {
        return Err(malformed("text must not be empty"));
    }
    if b.len() > max_len {
        return Err(limit("text exceeds max length"));
    }
    validate_text(b, max_len)?;
    text.push_str(m, b)
}

/// Exact zero-float fixed-point parser from raw JSON number slice.
/// Rejects scientific notation, leading `+`, `-0`, excess precision, non-step multiples, and out-of-range values.
fn parse_fixed_scaled_i64(
    raw: &str,
    max_dp: u8,
    scale_pow10: i64,
    step_div: i64,
    min: i64,
    max: i64,
) -> R<i64> {
    let b = raw.as_bytes();
    if b.is_empty() {
        return Err(malformed("empty number"));
    }
    for &c in b {
        if c == b'e' || c == b'E' {
            return Err(malformed("scientific notation is not allowed"));
        }
    }
    let (neg, rest) = if at(b, 0) == b'-' {
        (true, b.get(1..).unwrap_or(&[]))
    } else {
        (false, b)
    };
    if rest.is_empty() {
        return Err(malformed("invalid number"));
    }
    let mut dot_pos: Option<usize> = None;
    for (i, &c) in rest.iter().enumerate() {
        if c == b'.' {
            if dot_pos.is_some() {
                return Err(malformed("invalid number"));
            }
            dot_pos = Some(i);
        } else if !c.is_ascii_digit() {
            return Err(malformed("invalid digit in number"));
        }
    }
    let (int_part, frac_part_raw) = match dot_pos {
        Some(p) => (rest.get(..p).unwrap_or(&[]), rest.get(p + 1..).unwrap_or(&[])),
        None => (rest, &[][..]),
    };
    if int_part.is_empty() {
        return Err(malformed("missing integer part"));
    }
    if int_part.len() > 1 && at(int_part, 0) == b'0' {
        return Err(malformed("leading zero in number"));
    }
    if dot_pos.is_some() && frac_part_raw.is_empty() {
        return Err(malformed("trailing decimal point"));
    }
    // Strip trailing fractional zeros for step check (e.g., 16.50 -> 16.5)
    let mut frac_len = frac_part_raw.len();
    while frac_len > 0 && at(frac_part_raw, frac_len - 1) == b'0' {
        frac_len -= 1;
    }
    if frac_len > max_dp as usize {
        return Err(malformed("number exceeds permitted decimal precision"));
    }
    let frac_part = frac_part_raw.get(..frac_len).unwrap_or(&[]);

    let mut whole: i64 = 0;
    for &c in int_part {
        whole = whole
            .checked_mul(10)
            .and_then(|x| x.checked_add((c - b'0') as i64))
            .ok_or(malformed("number overflow"))?;
    }
    let mut frac: i64 = 0;
    for &c in frac_part {
        frac = frac
            .checked_mul(10)
            .and_then(|x| x.checked_add((c - b'0') as i64))
            .ok_or(malformed("number overflow"))?;
    }
    let mut pad = (max_dp as usize).saturating_sub(frac_part.len());
    while pad > 0 {
        frac = frac.checked_mul(10).ok_or(malformed("number overflow"))?;
        pad -= 1;
    }
    let abs_scaled = whole
        .checked_mul(scale_pow10)
        .and_then(|x| x.checked_add(frac))
        .ok_or(malformed("number overflow"))?;
    if neg && abs_scaled == 0 {
        return Err(malformed("negative zero is not allowed"));
    }
    if abs_scaled % step_div != 0 {
        return Err(malformed("number is not an exact multiple of required step"));
    }
    let units = abs_scaled / step_div;
    let signed = if neg { -units } else { units };
    if signed < min || signed > max {
        return Err(malformed("number out of range"));
    }
    Ok(signed)
}

fn parse_node_scaled(
    doc: &JsonDoc,
    node: NodeId,
    max_dp: u8,
    scale_pow10: i64,
    step_div: i64,
    min: i64,
    max: i64,
) -> R<i64> {
    let raw = doc.as_number_str(node).ok_or(malformed("expected JSON number"))?;
    parse_fixed_scaled_i64(raw, max_dp, scale_pow10, step_div, min, max)
}

fn parse_closed_ucum_qty(
    doc: &JsonDoc,
    node: NodeId,
    expected_code: &str,
    alt_units: &[&str],
    max_dp: u8,
    scale_pow10: i64,
    step_div: i64,
    min: i64,
    max: i64,
) -> R<i64> {
    check_keys(doc, node, &["value", "unit", "system", "code"])?;
    let val_node = doc.get(node, "value").ok_or(malformed("Quantity.value is required"))?;
    let unit = doc.req_str(node, "unit", 32)?;
    let system = doc.req_str(node, "system", 64)?;
    let code = doc.req_str(node, "code", 32)?;
    if system != UCUM {
        return Err(malformed("Quantity.system must be http://unitsofmeasure.org"));
    }
    if code != expected_code {
        return Err(malformed("unexpected UCUM Quantity.code"));
    }
    let mut unit_ok = unit == expected_code;
    for &u in alt_units {
        if unit == u {
            unit_ok = true;
            break;
        }
    }
    if !unit_ok {
        return Err(malformed("unexpected Quantity.unit"));
    }
    parse_node_scaled(doc, val_node, max_dp, scale_pow10, step_div, min, max)
}

fn validate_closed_cc<'a>(doc: &'a JsonDoc, node: NodeId) -> R<ParsedCodeableConcept<'a>> {
    let cc = parse_codeable_concept(doc, node, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    if let Some(t) = cc.text {
        validate_text(t.as_bytes(), MAX_CC_TEXT_LEN)?;
    }
    for i in 0..cc.coding_len() {
        let Some(c) = cc.coding(doc, i) else {
            return Err(malformed("invalid Coding"));
        };
        if let Some(s) = c.system {
            validate_text(s.as_bytes(), MAX_CC_SYSTEM_LEN)?;
        }
        if let Some(code) = c.code {
            validate_text(code.as_bytes(), MAX_CC_CODE_LEN)?;
        }
        if let Some(disp) = c.display {
            validate_text(disp.as_bytes(), MAX_CC_DISPLAY_LEN)?;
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
    let mut out = CodeableConcept { ncodings: cc.coding_len() as u8, ..CodeableConcept::default() };
    for i in 0..cc.coding_len() {
        let Some(c) = cc.coding(doc, i) else {
            return Err(malformed("invalid Coding"));
        };
        let mut co = Coding::default();
        if let Some(s) = c.system {
            co.system = push_checked_text(m, text, s, MAX_CC_SYSTEM_LEN)?;
        }
        if let Some(code) = c.code {
            co.code = push_checked_text(m, text, code, MAX_CC_CODE_LEN)?;
        }
        if let Some(disp) = c.display {
            co.display = push_checked_text(m, text, disp, MAX_CC_DISPLAY_LEN)?;
        }
        put(&mut out.codings, i, co);
    }
    if let Some(t) = cc.text {
        out.text = push_checked_text(m, text, t, MAX_CC_TEXT_LEN)?;
    }
    Ok(out)
}

fn check_single_coding_cc(
    doc: &JsonDoc,
    node: NodeId,
    expected_sys: &str,
    expected_code: &str,
) -> R<()> {
    let cc = validate_closed_cc(doc, node)?;
    if cc.text.is_some() || cc.coding_len() != 1 {
        return Err(malformed("expected single-coding CodeableConcept without text"));
    }
    let Some(c0) = cc.coding(doc, 0) else {
        return Err(malformed("missing coding"));
    };
    if c0.system != Some(expected_sys) || c0.code != Some(expected_code) {
        return Err(malformed("unexpected CodeableConcept coding"));
    }
    Ok(())
}

fn check_ref_to_patient(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_entry_idx: usize,
) -> R<()> {
    let r = parse_reference(doc, node)?;
    if bundle.resolve_ref(doc, r) != Some(pat_entry_idx) {
        return Err(malformed("reference must resolve to Bundle Patient"));
    }
    Ok(())
}

fn parse_body_structure(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_entry_idx: usize,
) -> R<bool> {
    check_domain_resource_closed(
        doc,
        node,
        &["location", "locationQualifier", "patient"],
        false,
    )?;
    check_meta_no_tag(doc, node)?;
    let loc = doc.get(node, "location").ok_or(malformed("BodyStructure.location is required"))?;
    check_single_coding_cc(doc, loc, SNOMED, "244486005")?;

    let quals = doc
        .get_array(node, "locationQualifier")
        .ok_or(malformed("BodyStructure.locationQualifier is required"))?;
    if quals.len() != 1 {
        return Err(malformed("BodyStructure.locationQualifier must have 1 entry"));
    }
    let qcc = validate_closed_cc(doc, at(quals, 0))?;
    if qcc.text.is_some() || qcc.coding_len() != 1 {
        return Err(malformed("BodyStructure.locationQualifier must have 1 coding without text"));
    }
    let qc0 = qcc.coding(doc, 0).ok_or(malformed("missing locationQualifier coding"))?;
    if qc0.system != Some(SNOMED) {
        return Err(malformed("BodyStructure.locationQualifier must use SNOMED CT"));
    }
    let is_od = match qc0.code {
        Some("24028007") => true,  // Right (OD)
        Some("7771000") => false,  // Left (OS)
        _ => return Err(malformed("BodyStructure.locationQualifier must be SNOMED 24028007 (Right) or 7771000 (Left)")),
    };

    let pat = doc.get(node, "patient").ok_or(malformed("BodyStructure.patient is required"))?;
    check_ref_to_patient(doc, bundle, pat, pat_entry_idx)?;
    Ok(is_od)
}

fn parse_eye_body_site(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    bs_od_entry_idx: Option<usize>,
    bs_os_entry_idx: Option<usize>,
) -> R<bool> {
    check_keys(doc, node, &["extension", "coding"])?;
    let codings = doc.get_array(node, "coding").ok_or(malformed("bodySite.coding is required"))?;
    if codings.len() != 1 {
        return Err(malformed("bodySite must carry exactly one SNOMED eye coding"));
    }
    let c0_node = at(codings, 0);
    check_keys(doc, c0_node, &["system", "code", "display"])?;
    let sys = doc.get_str(c0_node, "system");
    let code = doc.get_str(c0_node, "code");
    if sys != Some(SNOMED) {
        return Err(malformed("bodySite.system must be SNOMED CT"));
    }
    let is_od = match code {
        Some("1290032005") => true,  // OD
        Some("1290031003") => false, // OS
        _ => return Err(malformed("bodySite must be SNOMED 1290032005 (OD) or 1290031003 (OS)")),
    };

    let expected_bs = if is_od { bs_od_entry_idx } else { bs_os_entry_idx };
    if let Some(ext_node) = doc.get(node, "extension") {
        let exts = doc.as_array(ext_node).ok_or(malformed("bodySite.extension must be array"))?;
        if exts.len() != 1 {
            return Err(malformed("bodySite.extension must have 1 entry"));
        }
        let e0 = at(exts, 0);
        check_keys(doc, e0, &["url", "valueReference"])?;
        if doc.get_str(e0, "url") != Some(EXT_BODY_SITE_STR) {
            return Err(malformed("unexpected extension URL on bodySite"));
        }
        let vref = doc.get(e0, "valueReference").ok_or(malformed("bodySite extension missing valueReference"))?;
        let r = parse_reference(doc, vref)?;
        let resolved = bundle.resolve_ref(doc, r).ok_or(malformed("dangling bodySite BodyStructure reference"))?;
        if expected_bs != Some(resolved) {
            return Err(malformed("bodySite BodyStructure reference does not match eye laterality"));
        }
    }
    Ok(is_od)
}

fn parse_patient<M: Mem>(doc: &JsonDoc, node: NodeId, m: &mut M, text: &mut Buf) -> R<Patient> {
    check_domain_resource_closed(doc, node, &["name", "gender", "birthDate"], false)?;
    check_meta_no_tag(doc, node)?;
    let mut pat = Patient::default();
    if let Some(names_node) = doc.get(node, "name") {
        let names = doc.as_array(names_node).ok_or(malformed("Patient.name must be an array"))?;
        if names.len() != 1 {
            return Err(malformed("Patient.name must have 1 entry when present"));
        }
        let hn = parse_human_name(doc, at(names, 0), MAX_NAME_PART_LEN, MAX_GIVEN)?;
        if hn.text.is_some() {
            return Err(malformed("Patient.name[0].text is not allowed"));
        }
        if hn.family.is_none() && hn.given_len() == 0 {
            return Err(malformed("Patient.name[0] requires family or given"));
        }
        if let Some(fam) = hn.family {
            pat.family = push_checked_text(m, text, fam, MAX_NAME_PART_LEN)?;
        }
        pat.ngiven = hn.given_len() as u8;
        for i in 0..hn.given_len() {
            let g = hn.given(doc, i).ok_or(malformed("invalid given name"))?;
            let gref = push_checked_text(m, text, g, MAX_NAME_PART_LEN)?;
            put(&mut pat.given, i, gref);
        }
    }
    if let Some(g) = doc.opt_str(node, "gender", 16)? {
        pat.gender = match g {
            "male" => GENDER_MALE,
            "female" => GENDER_FEMALE,
            "other" => GENDER_OTHER,
            "unknown" => GENDER_UNKNOWN,
            _ => return Err(malformed("invalid Patient.gender")),
        };
    }
    if let Some(bd) = doc.opt_str(node, "birthDate", 16)? {
        pat.birth_days = parse_iso_date(bd.as_bytes())?;
        pat.has_birth_date = true;
    }
    Ok(pat)
}

fn parse_practitioner<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text: &mut Buf,
) -> R<Practitioner> {
    check_domain_resource_closed(doc, node, &["identifier", "name", "telecom"], false)?;
    check_meta_no_tag(doc, node)?;
    let mut prac = Practitioner::default();
    if let Some(ids_node) = doc.get(node, "identifier") {
        let ids =
            doc.as_array(ids_node).ok_or(malformed("Practitioner.identifier must be an array"))?;
        if ids.len() != 1 {
            return Err(malformed("Practitioner.identifier must have 1 entry"));
        }
        let (sys, val) = parse_identifier(doc, at(ids, 0), 64)?;
        if sys != Some(US_NPI) {
            return Err(malformed("Practitioner.identifier.system must be US NPI"));
        }
        prac.npi = parse_npi(val.as_bytes())?;
        prac.has_npi = true;
    }
    if let Some(names_node) = doc.get(node, "name") {
        let names =
            doc.as_array(names_node).ok_or(malformed("Practitioner.name must be an array"))?;
        if names.len() != 1 {
            return Err(malformed("Practitioner.name must have 1 entry"));
        }
        let hn = parse_human_name(doc, at(names, 0), MAX_CLINICIAN_NAME_LEN, 0)?;
        if hn.family.is_some() || hn.given_len() > 0 {
            return Err(malformed("Practitioner.name must carry text only"));
        }
        let t = hn.text.ok_or(malformed("Practitioner.name[0].text is required"))?;
        prac.name = push_checked_text(m, text, t, MAX_CLINICIAN_NAME_LEN)?;
    }
    if let Some(tels_node) = doc.get(node, "telecom") {
        let tels =
            doc.as_array(tels_node).ok_or(malformed("Practitioner.telecom must be an array"))?;
        if tels.len() != 1 {
            return Err(malformed("Practitioner.telecom must have 1 entry"));
        }
        let cp = parse_contact_point(doc, at(tels, 0))?;
        if cp.system != "phone" || cp.use_code.is_some() {
            return Err(malformed("Practitioner.telecom must be phone without use"));
        }
        prac.phone = push_checked_text(m, text, cp.value, MAX_PHONE_LEN)?;
    }
    if prac.is_empty() {
        return Err(malformed("Practitioner must have identifier, name, or telecom"));
    }
    Ok(prac)
}

fn parse_organization<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text: &mut Buf,
) -> R<Organization> {
    check_domain_resource_closed(doc, node, &["name", "telecom"], false)?;
    check_meta_no_tag(doc, node)?;
    let name = doc.req_str(node, "name", MAX_CLINIC_NAME_LEN)?;
    let mut org = Organization {
        present: true,
        name: push_checked_text(m, text, name, MAX_CLINIC_NAME_LEN)?,
        phone: StrRef::EMPTY,
    };
    if let Some(tels_node) = doc.get(node, "telecom") {
        let tels =
            doc.as_array(tels_node).ok_or(malformed("Organization.telecom must be an array"))?;
        if tels.len() != 1 {
            return Err(malformed("Organization.telecom must have 1 entry"));
        }
        let cp = parse_contact_point(doc, at(tels, 0))?;
        if cp.system != "phone" || cp.use_code.is_some() {
            return Err(malformed("Organization.telecom must be phone without use"));
        }
        org.phone = push_checked_text(m, text, cp.value, MAX_PHONE_LEN)?;
    }
    Ok(org)
}

fn parse_condition<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_entry_idx: usize,
    m: &mut M,
    text: &mut Buf,
    baseline: &mut Baseline,
) -> R<()> {
    if baseline.has_dx {
        return Err(malformed("duplicate Condition in eye-exam Bundle"));
    }
    check_domain_resource_closed(
        doc,
        node,
        &["clinicalStatus", "verificationStatus", "category", "code", "subject"],
        false,
    )?;
    check_meta_no_tag(doc, node)?;

    let subj = doc.get(node, "subject").ok_or(malformed("Condition.subject is required"))?;
    check_ref_to_patient(doc, bundle, subj, pat_entry_idx)?;

    let cat_arr = doc
        .get_array(node, "category")
        .ok_or(malformed("Condition.category is required"))?;
    if cat_arr.len() != 1 {
        return Err(malformed("Condition.category must have 1 entry"));
    }
    check_single_coding_cc(doc, at(cat_arr, 0), COND_CAT, "problem-list-item")?;

    let ver_node = doc
        .get(node, "verificationStatus")
        .ok_or(malformed("Condition.verificationStatus is required"))?;
    let ver_cc = validate_closed_cc(doc, ver_node)?;
    if ver_cc.text.is_some() || ver_cc.coding_len() != 1 {
        return Err(malformed("Condition.verificationStatus must have 1 coding"));
    }
    let Some(vc0) = ver_cc.coding(doc, 0) else {
        return Err(malformed("missing verificationStatus coding"));
    };
    if vc0.system != Some(COND_VER) {
        return Err(malformed("unexpected verificationStatus system"));
    }
    let ver_code = vc0.code.ok_or(malformed("missing verificationStatus code"))?;

    let clin_node = doc.get(node, "clinicalStatus");
    match ver_code {
        "refuted" => {
            if clin_node.is_some() {
                return Err(malformed("refuted Condition must omit clinicalStatus (con-3)"));
            }
        }
        "provisional" | "confirmed" | "unconfirmed" => {
            let cn = clin_node.ok_or(malformed("Condition.clinicalStatus is required"))?;
            check_single_coding_cc(doc, cn, COND_CLIN, "active")?;
        }
        _ => return Err(malformed("unsupported Condition.verificationStatus (entered-in-error forbidden)")),
    }

    let code_node = doc.get(node, "code").ok_or(malformed("Condition.code is required"))?;
    let code_cc = validate_closed_cc(doc, code_node)?;

    baseline.has_dx = true;
    baseline.dx_unconfirmed = ver_code == "unconfirmed";
    match ver_code {
        "refuted" => {
            if code_cc.coding_len() != 1 {
                return Err(malformed("refuted glaucoma Condition must use SNOMED 23986001"));
            }
            let c0 = code_cc.coding(doc, 0).ok_or(malformed("missing coding"))?;
            if c0.system != Some(SNOMED)
                || c0.code != Some("23986001")
                || (c0.display.is_some() && c0.display != Some("Glaucoma"))
                || (code_cc.text.is_some() && code_cc.text != Some("No glaucoma"))
            {
                return Err(malformed("refuted Condition must be SNOMED 23986001 Glaucoma"));
            }
            baseline.dx = DX_NONE;
        }
        "provisional" => {
            if code_cc.coding_len() != 1 || code_cc.text.is_some() {
                return Err(malformed("provisional Condition must be SNOMED 833278008 Glaucoma suspect"));
            }
            let c0 = code_cc.coding(doc, 0).ok_or(malformed("missing coding"))?;
            if c0.system != Some(SNOMED)
                || c0.code != Some("833278008")
                || (c0.display.is_some() && c0.display != Some("Glaucoma suspect"))
            {
                return Err(malformed("provisional Condition must be SNOMED 833278008 Glaucoma suspect"));
            }
            baseline.dx = DX_SUSPECT;
        }
        _ => {
            // confirmed
            if code_cc.coding_len() == 1 && code_cc.text.is_none() {
                if let Some(c0) = code_cc.coding(doc, 0) {
                    if c0.system == Some(SNOMED) {
                        let builtin = match c0.code {
                            Some("77075001")
                                if c0.display.is_none()
                                    || c0.display == Some("Primary open angle glaucoma") =>
                            {
                                Some(DX_POAG)
                            }
                            Some("392288006")
                                if c0.display.is_none()
                                    || c0.display == Some("Primary angle-closure glaucoma") =>
                            {
                                Some(DX_PACG)
                            }
                            Some("50485007")
                                if c0.display.is_none()
                                    || c0.display == Some("Low tension glaucoma") =>
                            {
                                Some(DX_NTG)
                            }
                            Some("95717004")
                                if c0.display.is_none()
                                    || c0.display == Some("Secondary glaucoma") =>
                            {
                                Some(DX_SECONDARY)
                            }
                            Some("4210003")
                                if c0.display.is_none()
                                    || c0.display == Some("Ocular hypertension") =>
                            {
                                Some(DX_OHT)
                            }
                            _ => None,
                        };
                        if let Some(dx_code) = builtin {
                            baseline.dx = dx_code;
                            return Ok(());
                        }
                    }
                }
            }
            baseline.dx = DX_CUSTOM;
            baseline.dx_cc = store_cc(doc, &code_cc, m, text)?;
        }
    }
    Ok(())
}

fn parse_medication_statement<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_entry_idx: usize,
    m: &mut M,
    text: &mut Buf,
    baseline: &mut Baseline,
) -> R<()> {
    if !baseline.drop_regimen.is_empty() {
        return Err(malformed("duplicate MedicationStatement in eye-exam Bundle"));
    }
    check_domain_resource_closed(
        doc,
        node,
        &["status", "medicationCodeableConcept", "subject", "dosage"],
        false,
    )?;
    check_meta_no_tag(doc, node)?;
    if doc.get_str(node, "status") != Some("active") {
        return Err(malformed("MedicationStatement.status must be \"active\""));
    }
    let subj =
        doc.get(node, "subject").ok_or(malformed("MedicationStatement.subject is required"))?;
    check_ref_to_patient(doc, bundle, subj, pat_entry_idx)?;

    let med_cc_node = doc
        .get(node, "medicationCodeableConcept")
        .ok_or(malformed("medicationCodeableConcept is required"))?;
    check_keys(doc, med_cc_node, &["text"])?;
    let med_text = doc.req_str(med_cc_node, "text", MAX_DROP_REGIMEN_LEN)?;
    baseline.drop_regimen = push_checked_text(m, text, med_text, MAX_DROP_REGIMEN_LEN)?;

    let dosage_arr = doc
        .get_array(node, "dosage")
        .ok_or(malformed("MedicationStatement.dosage is required"))?;
    if dosage_arr.len() != 1 {
        return Err(malformed("MedicationStatement.dosage must have 1 entry"));
    }
    let d0 = at(dosage_arr, 0);
    check_keys(doc, d0, &["route"])?;
    let route = doc.get(d0, "route").ok_or(malformed("dosage.route is required"))?;
    check_single_coding_cc(doc, route, SNOMED, "54485002")?;
    Ok(())
}

fn parse_goal(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_entry_idx: usize,
    baseline: &mut Baseline,
) -> R<()> {
    check_domain_resource_closed(
        doc,
        node,
        &["lifecycleStatus", "description", "subject", "target"],
        false,
    )?;
    check_meta_no_tag(doc, node)?;
    if doc.get_str(node, "lifecycleStatus") != Some("active") {
        return Err(malformed("Goal.lifecycleStatus must be \"active\""));
    }
    let desc = doc.get(node, "description").ok_or(malformed("Goal.description is required"))?;
    check_keys(doc, desc, &["text"])?;
    let desc_txt = doc.req_str(desc, "text", 80)?;
    validate_text(desc_txt.as_bytes(), 80)?;

    let subj = doc.get(node, "subject").ok_or(malformed("Goal.subject is required"))?;
    check_ref_to_patient(doc, bundle, subj, pat_entry_idx)?;

    let targets = doc.get_array(node, "target").ok_or(malformed("Goal.target is required"))?;
    if targets.len() != 1 {
        return Err(malformed("Goal.target must have 1 entry"));
    }
    let t0 = at(targets, 0);
    check_keys(doc, t0, &["measure", "detailRange"])?;
    let measure = doc.get(t0, "measure").ok_or(malformed("Goal.target.measure is required"))?;
    let mcc = validate_closed_cc(doc, measure)?;
    if mcc.text.is_some() || mcc.coding_len() != 1 {
        return Err(malformed("Goal.target.measure must have 1 LOINC coding"));
    }
    let c0 = mcc.coding(doc, 0).ok_or(malformed("missing measure coding"))?;
    if c0.system != Some(LOINC) {
        return Err(malformed("Goal.target.measure must be LOINC"));
    }
    let is_od = match c0.code {
        Some("79892-6") => true,
        Some("79893-4") => false,
        _ => return Err(malformed("Goal.target.measure must be LOINC 79892-6 or 79893-4")),
    };

    let dr = doc.get(t0, "detailRange").ok_or(malformed("Goal.target.detailRange is required"))?;
    check_keys(doc, dr, &["high"])?;
    let high = doc.get(dr, "high").ok_or(malformed("Goal.target.detailRange.high is required"))?;
    let mmhg = parse_closed_ucum_qty(
        doc,
        high,
        "mm[Hg]",
        &["mmHg"],
        0,
        1,
        1,
        TARGET_IOP_MIN as i64,
        TARGET_IOP_MAX as i64,
    )? as u8;

    if is_od {
        if baseline.has_target_od {
            return Err(malformed("duplicate OD target IOP Goal"));
        }
        baseline.has_target_od = true;
        baseline.target_od = mmhg;
    } else {
        if baseline.has_target_os {
            return Err(malformed("duplicate OS target IOP Goal"));
        }
        baseline.has_target_os = true;
        baseline.target_os = mmhg;
    }
    Ok(())
}

fn parse_obs_performer(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    raw_prac_entries: &[usize],
    org_entry_idx: Option<usize>,
) -> R<Option<PerfTarget>> {
    let Some(perf_node) = doc.get(node, "performer") else {
        return Ok(None);
    };
    let arr = doc.as_array(perf_node).ok_or(malformed("Observation.performer must be an array"))?;
    if arr.len() != 1 {
        return Err(malformed("Observation.performer must have 1 reference"));
    }
    let r = parse_reference(doc, at(arr, 0))?;
    let idx = bundle.resolve_ref(doc, r).ok_or(malformed("dangling Observation.performer reference"))?;
    for (i, &pe) in raw_prac_entries.iter().enumerate() {
        if pe == idx {
            return Ok(Some(PerfTarget::Prac(i as u8)));
        }
    }
    if org_entry_idx == Some(idx) {
        return Ok(Some(PerfTarget::Org));
    }
    Err(malformed("Observation.performer must reference Bundle Practitioner or Organization"))
}

fn parse_tonometry_method<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text: &mut Buf,
    eye: &mut EyeMeasurement,
) -> R<()> {
    let cc = validate_closed_cc(doc, node)?;
    if cc.coding_len() != 1 {
        return Err(malformed("IOP Observation.method requires exactly 1 coding (Eyes on FHIR observation-iop)"));
    }
    let c0 = cc.coding(doc, 0).ok_or(malformed("missing coding"))?;
    if c0.system == Some(EYE_CS) && c0.code == Some("other-tonometry") {
        if (c0.display.is_none() || c0.display == Some("Other tonometry method"))
            && (cc.text.is_none() || cc.text == Some("Other tonometry method"))
        {
            eye.method = TONO_OTHER;
            return Ok(());
        }
        return Err(malformed("non-canonical display or text on built-in other-tonometry method"));
    }
    if c0.system == Some(SNOMED) {
        let builtin = match c0.code {
            Some("389152008")
                if cc.text.is_none()
                    && (c0.display.is_none()
                        || c0.display == Some("Goldmann applanation tonometry")) =>
            {
                Some(TONO_GOLDMANN)
            }
            Some("1286870002")
                if (cc.text.is_none() || cc.text == Some("iCare rebound tonometry"))
                    && (c0.display.is_none() || c0.display == Some("Rebound tonometry")) =>
            {
                Some(TONO_ICARE_REBOUND)
            }
            Some("252803002")
                if (cc.text.is_none() || cc.text == Some("Tono-Pen applanation tonometry"))
                    && (c0.display.is_none() || c0.display == Some("Applanation tonometry")) =>
            {
                Some(TONO_TONOPEN)
            }
            Some("389150000")
                if cc.text.is_none()
                    && (c0.display.is_none()
                        || c0.display == Some("Non-contact tonometry")) =>
            {
                Some(TONO_NON_CONTACT_AIR)
            }
            Some("252804008")
                if cc.text.is_none()
                    && (c0.display.is_none()
                        || c0.display == Some("Pneumatic tonometry")) =>
            {
                Some(TONO_PNEUMATONOMETRY)
            }
            Some("389151001")
                if cc.text.is_none()
                    && (c0.display.is_none()
                        || c0.display == Some("Perkins applanation tonometry")) =>
            {
                Some(TONO_PERKINS)
            }
            _ => None,
        };
        if let Some(mcode) = builtin {
            eye.method = mcode;
            return Ok(());
        }
        if let Some(code_str) = c0.code {
            if is_builtin_tonometry_coding(SNOMED.as_bytes(), code_str.as_bytes()) {
                return Err(malformed(
                    "non-canonical display or text on built-in SNOMED tonometry method",
                ));
            }
        }
    }
    // Custom coded escape: requires both system and code
    let sys = c0.system.ok_or(malformed("custom tonometry method coding requires system"))?;
    let code = c0.code.ok_or(malformed("custom tonometry method coding requires code"))?;
    eye.method = TONO_CUSTOM;
    eye.method_system = push_checked_text(m, text, sys, MAX_METHOD_SYSTEM_LEN)?;
    eye.method_code = push_checked_text(m, text, code, MAX_METHOD_CODE_LEN)?;
    if let Some(disp) = c0.display {
        eye.method_display = push_checked_text(m, text, disp, MAX_METHOD_DISPLAY_LEN)?;
    }
    if let Some(t) = cc.text {
        eye.method_text = push_checked_text(m, text, t, MAX_METHOD_TEXT_LEN)?;
    }
    Ok(())
}

fn check_snellen_component<M: Mem>(doc: &JsonDoc, node: NodeId, logmar_h: i16, m: &mut M) -> R<()> {
    let Some(comp_node) = doc.get(node, "component") else {
        return Ok(());
    };
    let comps = doc.as_array(comp_node).ok_or(malformed("Observation.component must be an array"))?;
    if comps.len() != 1 {
        return Err(malformed("VA Observation.component must have at most 1 entry"));
    }
    let c0 = at(comps, 0);
    check_keys(doc, c0, &["code", "valueString"])?;
    let cc_node = doc.get(c0, "code").ok_or(malformed("component.code is required"))?;
    check_keys(doc, cc_node, &["text"])?;
    if doc.get_str(cc_node, "text") != Some("Snellen equivalent (derived)") {
        return Err(malformed("VA component.code.text must be \"Snellen equivalent (derived)\""));
    }
    let actual = doc.req_str(c0, "valueString", 16)?;
    let mut expected = Buf::new(m, 16)?;
    write_snellen(m, &mut expected, logmar_h)?;
    if actual.as_bytes() != expected.as_slice() {
        return Err(malformed("derived Snellen equivalent does not match LogMAR value"));
    }
    Ok(())
}

fn parse_visit_note<M: Mem>(doc: &JsonDoc, node: NodeId, m: &mut M, text: &mut Buf) -> R<Option<StrRef>> {
    let Some(notes_node) = doc.get(node, "note") else {
        return Ok(None);
    };
    let notes = doc.as_array(notes_node).ok_or(malformed("Observation.note must be an array"))?;
    if notes.len() != 1 {
        return Err(malformed("Observation.note must have 1 entry"));
    }
    let txt = parse_annotation(doc, at(notes, 0), MAX_VISIT_NOTE_LEN)?;
    let r = push_checked_text(m, text, txt, MAX_VISIT_NOTE_LEN)?;
    Ok(Some(r))
}

fn record_exam_perf(
    has_exam_obs: &mut bool,
    exam_perf: &mut Option<PerfTarget>,
    cur_perf: Option<PerfTarget>,
) -> R<()> {
    if !*has_exam_obs {
        *has_exam_obs = true;
        *exam_perf = cur_perf;
        Ok(())
    } else if *exam_perf == cur_perf {
        Ok(())
    } else {
        Err(malformed("all exam Observations must share the same performer"))
    }
}

fn find_or_create_visit<M: Mem>(
    m: &mut M,
    visits: &mut Av<Visit>,
    eff: (u32, bool, u16, i8),
) -> R<usize> {
    for i in 0..visits.n {
        let v = visits.get(i);
        if v.date_days == eff.0
            && v.has_time == eff.1
            && v.time_min == eff.2
            && v.tz_q15 == eff.3
        {
            return Ok(i);
        }
    }
    if visits.n >= MAX_VISITS {
        return Err(limit("too many visits (max 64)"));
    }
    let idx = visits.n;
    visits.push(
        m,
        Visit {
            date_days: eff.0,
            has_time: eff.1,
            time_min: eff.2,
            tz_q15: eff.3,
            ..Visit::default()
        },
    )?;
    Ok(idx)
}

#[allow(clippy::too_many_arguments)]
fn parse_observation<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_entry_idx: usize,
    raw_prac_entries: &[usize],
    org_entry_idx: Option<usize>,
    bs_od_entry_idx: Option<usize>,
    bs_os_entry_idx: Option<usize>,
    prev_vp_idx: u8,
    m: &mut M,
    text: &mut Buf,
    baseline: &mut Baseline,
    visits: &mut Av<Visit>,
    pds: &mut Av<ParsedPd>,
    has_exam_obs: &mut bool,
    exam_perf: &mut Option<PerfTarget>,
) -> R<()> {
    check_domain_resource_closed(
        doc,
        node,
        &[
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
        false,
    )?;
    check_meta_no_tag(doc, node)?;

    if doc.get_str(node, "status") != Some("final") {
        return Err(malformed("Observation.status must be \"final\" (entered-in-error forbidden)"));
    }
    let cats = doc.get_array(node, "category").ok_or(malformed("Observation.category is required"))?;
    if cats.len() != 1 {
        return Err(malformed("Observation.category must have 1 entry"));
    }
    check_single_coding_cc(doc, at(cats, 0), OBS_CAT, "exam")?;

    let subj = doc.get(node, "subject").ok_or(malformed("Observation.subject is required"))?;
    check_ref_to_patient(doc, bundle, subj, pat_entry_idx)?;

    let perf = parse_obs_performer(doc, bundle, node, raw_prac_entries, org_entry_idx)?;

    let code_node = doc.get(node, "code").ok_or(malformed("Observation.code is required"))?;
    let code_cc = validate_closed_cc(doc, code_node)?;
    if code_cc.coding_len() == 0 {
        return Err(malformed("Observation.code requires a coding"));
    }
    let c0 = code_cc.coding(doc, 0).ok_or(malformed("missing Observation.code.coding[0]"))?;

    // 1. Pupillary Distance (LOINC 8639-7)
    if code_cc.coding_len() == 1 && c0.system == Some(LOINC) && c0.code == Some("8639-7") {
        if code_cc.text.is_some()
            || doc.get(node, "bodySite").is_some()
            || doc.get(node, "method").is_some()
            || doc.get(node, "note").is_some()
        {
            return Err(malformed("unexpected field on Pupillary Distance Observation"));
        }
        let eff_s = doc.req_str(node, "effectiveDateTime", 32)?;
        let date_days = parse_iso_date(eff_s.as_bytes())?;
        let mut pd = ParsedPd {
            prev_vp_idx,
            date_days,
            ..ParsedPd::default()
        };
        match perf {
            Some(PerfTarget::Prac(idx)) => {
                pd.perf_kind = 1;
                pd.perf_raw_prac = idx;
            }
            Some(PerfTarget::Org) => {
                pd.perf_kind = 2;
            }
            None => {}
        }
        if let Some(vq) = doc.get(node, "valueQuantity") {
            let h = parse_closed_ucum_qty(
                doc,
                vq,
                "mm",
                &[],
                1,
                10,
                5,
                PD_BINOC_H_MIN as i64,
                PD_BINOC_H_MAX as i64,
            )? as u8;
            pd.has_pd = true;
            pd.pd_h = h;
        }
        if let Some(comp_node) = doc.get(node, "component") {
            let comps = doc.as_array(comp_node).ok_or(malformed("PD component must be array"))?;
            if comps.is_empty() || comps.len() > 2 {
                return Err(malformed("PD component must have 1..2 entries"));
            }
            for &cn in comps {
                check_keys(doc, cn, &["code", "valueQuantity"])?;
                let c_code = doc.get(cn, "code").ok_or(malformed("PD component.code required"))?;
                check_keys(doc, c_code, &["text"])?;
                let c_txt = doc.req_str(c_code, "text", 64)?;
                let vq = doc
                    .get(cn, "valueQuantity")
                    .ok_or(malformed("PD component.valueQuantity required"))?;
                let h = parse_closed_ucum_qty(
                    doc,
                    vq,
                    "mm",
                    &[],
                    1,
                    10,
                    5,
                    PD_MONO_H_MIN as i64,
                    PD_MONO_H_MAX as i64,
                )? as u8;
                if c_txt == "Right monocular pupillary distance" {
                    if pd.has_pd_right {
                        return Err(malformed("duplicate right monocular PD"));
                    }
                    pd.has_pd_right = true;
                    pd.pd_right_h = h;
                } else if c_txt == "Left monocular pupillary distance" {
                    if pd.has_pd_left {
                        return Err(malformed("duplicate left monocular PD"));
                    }
                    pd.has_pd_left = true;
                    pd.pd_left_h = h;
                } else {
                    return Err(malformed("unexpected PD component.code.text"));
                }
            }
        }
        if !pd.has_pd && !pd.has_pd_right && !pd.has_pd_left {
            return Err(malformed("PD Observation requires valueQuantity and/or component"));
        }
        if pds.n >= MAX_PRESCRIPTIONS {
            return Err(limit("too many Pupillary Distance Observations"));
        }
        pds.push(m, pd)?;
        return Ok(());
    }

    // All remaining Observations are lateralized exam Observations requiring bodySite
    let bs_node = doc.get(node, "bodySite").ok_or(malformed("exam Observation requires bodySite"))?;
    let is_od = parse_eye_body_site(doc, bundle, bs_node, bs_od_entry_idx, bs_os_entry_idx)?;
    record_exam_perf(has_exam_obs, exam_perf, perf)?;

    // 2. Pachymetry (LOINC 79825-6 OD / 79826-4 OS)
    if code_cc.coding_len() == 1
        && c0.system == Some(LOINC)
        && (c0.code == Some("79825-6") || c0.code == Some("79826-4"))
    {
        let code_is_od = c0.code == Some("79825-6");
        if code_is_od != is_od {
            return Err(malformed("Pachymetry LOINC code disagrees with bodySite laterality"));
        }
        if code_cc.text.is_some()
            || doc.get(node, "effectiveDateTime").is_some()
            || doc.get(node, "method").is_some()
            || doc.get(node, "note").is_some()
            || doc.get(node, "component").is_some()
        {
            return Err(malformed("unexpected field on Pachymetry Observation"));
        }
        let vq = doc.get(node, "valueQuantity").ok_or(malformed("Pachymetry valueQuantity required"))?;
        let um = parse_closed_ucum_qty(
            doc,
            vq,
            "um",
            &["µm"],
            0,
            1,
            1,
            PACHY_MIN as i64,
            PACHY_MAX as i64,
        )? as u16;
        if is_od {
            if baseline.has_pachy_od {
                return Err(malformed("duplicate OD Pachymetry Observation"));
            }
            baseline.has_pachy_od = true;
            baseline.pachy_od = um;
        } else {
            if baseline.has_pachy_os {
                return Err(malformed("duplicate OS Pachymetry Observation"));
            }
            baseline.has_pachy_os = true;
            baseline.pachy_os = um;
        }
        return Ok(());
    }

    // All remaining exam Observations are timed/dated visit Observations
    let eff_s = doc.req_str(node, "effectiveDateTime", 32)?;
    let eff = parse_visit_effective(eff_s.as_bytes())?;
    let v_idx = find_or_create_visit(m, visits, eff)?;
    let note_opt = parse_visit_note(doc, node, m, text)?;

    let mut visit = visits.get(v_idx);
    if let Some(nr) = note_opt {
        if !visit.note.is_empty() && text.slice_ref(visit.note) != text.slice_ref(nr) {
            return Err(malformed("conflicting notes within the same eye-exam visit"));
        }
        visit.note = nr;
    }
    let eye = if is_od {
        visit.has_od = true;
        &mut visit.od
    } else {
        visit.has_os = true;
        &mut visit.os
    };

    // 2b. Clinical Refraction Observation (Eyes on FHIR SNOMED 251794006; component-only, no valueQuantity)
    if code_cc.coding_len() == 1 && c0.system == Some(SNOMED) && c0.code == Some("251794006") {
        if code_cc.text.is_some()
            || doc.get(node, "valueQuantity").is_some()
            || doc.get(node, "method").is_some()
        {
            return Err(malformed("unexpected field on Clinical Refraction Observation"));
        }
        if (eye.mask & EYE_HAS_REFRACTION) != 0 {
            return Err(malformed("duplicate Clinical Refraction for eye in same visit"));
        }
        let comp_node = doc
            .get(node, "component")
            .ok_or(malformed("Clinical Refraction Observation requires component[]"))?;
        let comps = doc.as_array(comp_node).ok_or(malformed("refraction component must be array"))?;
        if comps.is_empty() || comps.len() > 3 {
            return Err(malformed("refraction component must have 1..=3 entries"));
        }
        let mut rmask: u8 = 0;
        let mut sph_q: i16 = 0;
        let mut cyl_q: i16 = 0;
        let mut ax: u8 = 0;
        for &cn in comps {
            check_keys(doc, cn, &["code", "valueQuantity"])?;
            let c_code_node = doc.get(cn, "code").ok_or(malformed("refraction component.code required"))?;
            let ccc = validate_closed_cc(doc, c_code_node)?;
            if ccc.text.is_some() || ccc.coding_len() != 1 {
                return Err(malformed("refraction component.code must have 1 SNOMED coding"));
            }
            let cc0 = ccc.coding(doc, 0).ok_or(malformed("missing refraction component coding"))?;
            if cc0.system != Some(SNOMED) {
                return Err(malformed("refraction component.code must use SNOMED CT"));
            }
            let cvq = doc
                .get(cn, "valueQuantity")
                .ok_or(malformed("refraction component.valueQuantity required"))?;
            match cc0.code {
                Some("251795007") => {
                    if (rmask & REF_HAS_SPHERE) != 0 {
                        return Err(malformed("duplicate refraction sphere component"));
                    }
                    sph_q = parse_closed_ucum_qty(
                        doc,
                        cvq,
                        "[diop]",
                        &["D", "diopter", "diopters"],
                        2,
                        100,
                        25,
                        SPHERE_Q_MIN as i64,
                        SPHERE_Q_MAX as i64,
                    )? as i16;
                    rmask |= REF_HAS_SPHERE;
                }
                Some("251797004") => {
                    if (rmask & REF_HAS_CYL) != 0 {
                        return Err(malformed("duplicate refraction cylinder component"));
                    }
                    cyl_q = parse_closed_ucum_qty(
                        doc,
                        cvq,
                        "[diop]",
                        &["D", "diopter", "diopters"],
                        2,
                        100,
                        25,
                        CYL_Q_MIN as i64,
                        CYL_Q_MAX as i64,
                    )? as i16;
                    rmask |= REF_HAS_CYL;
                }
                Some("251799001") => {
                    if (rmask & REF_HAS_AXIS) != 0 {
                        return Err(malformed("duplicate refraction axis component"));
                    }
                    ax = parse_closed_ucum_qty(
                        doc,
                        cvq,
                        "deg",
                        &["degree", "degrees", "°"],
                        0,
                        1,
                        1,
                        AXIS_MIN as i64,
                        AXIS_MAX as i64,
                    )? as u8;
                    rmask |= REF_HAS_AXIS;
                }
                _ => return Err(malformed("unsupported refraction component SNOMED code")),
            }
        }
        eye.mask |= EYE_HAS_REFRACTION;
        eye.ref_mask = rmask;
        eye.ref_sphere_q = sph_q;
        eye.ref_cyl_q = cyl_q;
        eye.ref_axis = ax;
        put(visits.b, v_idx, visit);
        return Ok(());
    }

    let vq = doc.get(node, "valueQuantity").ok_or(malformed("visit Observation requires valueQuantity"))?;

    // 3. IOP (2 codings: LOINC 79892-6/79893-4 + SNOMED 41633001)
    if code_cc.coding_len() == 2 {
        if code_cc.text.is_some() || doc.get(node, "component").is_some() {
            return Err(malformed("unexpected field on IOP Observation"));
        }
        let c1 = code_cc.coding(doc, 1).ok_or(malformed("missing IOP coding[1]"))?;
        let (loinc_c, snomed_c) = if c0.system == Some(LOINC) && c1.system == Some(SNOMED) {
            (c0, c1)
        } else if c1.system == Some(LOINC) && c0.system == Some(SNOMED) {
            (c1, c0)
        } else {
            return Err(malformed("IOP Observation requires LOINC and SNOMED codings"));
        };
        if snomed_c.code != Some("41633001") {
            return Err(malformed("IOP SNOMED coding must be 41633001"));
        }
        let code_is_od = match loinc_c.code {
            Some("79892-6") => true,
            Some("79893-4") => false,
            _ => return Err(malformed("IOP LOINC coding must be 79892-6 or 79893-4")),
        };
        if code_is_od != is_od {
            return Err(malformed("IOP LOINC code disagrees with bodySite laterality"));
        }
        if (eye.mask & EYE_HAS_IOP) != 0 {
            return Err(malformed("duplicate IOP measurement for eye in same visit"));
        }
        let tenths = parse_closed_ucum_qty(
            doc,
            vq,
            "mm[Hg]",
            &["mmHg"],
            1,
            10,
            1,
            IOP_TENTHS_MIN as i64,
            IOP_TENTHS_MAX as i64,
        )? as u16;
        eye.mask |= EYE_HAS_IOP;
        eye.iop_tenths = tenths;
        if let Some(mnode) = doc.get(node, "method") {
            parse_tonometry_method(doc, mnode, m, text, eye)?;
            eye.mask |= EYE_HAS_METHOD;
        }
        put(visits.b, v_idx, visit);
        return Ok(());
    }

    // All other visit metrics have exactly 1 coding and forbid `method`
    if code_cc.coding_len() != 1 || doc.get(node, "method").is_some() {
        return Err(malformed("unexpected coding count or method on visit Observation"));
    }

    match (c0.system, c0.code) {
        // 4. Uncorrected Visual Acuity
        (Some(LOINC), Some("79882-7") | Some("79883-5")) => {
            let code_is_od = c0.code == Some("79882-7");
            if code_is_od != is_od {
                return Err(malformed("uncorrected VA LOINC code disagrees with bodySite"));
            }
            if let Some(t) = code_cc.text {
                if t != "Visual acuity uncorrected (LogMAR)" {
                    return Err(malformed("unexpected uncorrected VA code.text"));
                }
            }
            if (eye.mask & EYE_HAS_VA_UNCORR) != 0 {
                return Err(malformed("duplicate uncorrected VA for eye in same visit"));
            }
            let h = parse_closed_ucum_qty(
                doc,
                vq,
                "{LogMAR}",
                &["LogMAR"],
                2,
                100,
                1,
                VA_LOGMAR_MIN as i64,
                VA_LOGMAR_MAX as i64,
            )? as i16;
            check_snellen_component(doc, node, h, m)?;
            eye.mask |= EYE_HAS_VA_UNCORR;
            eye.va_uncorr = h;
        }
        // 4b. Habitual / Corrected Visual Acuity (Eyes on FHIR SNOMED 397536007)
        (Some(SNOMED), Some("397536007")) => {
            if let Some(t) = code_cc.text {
                if t != "Visual acuity habitual corrected (LogMAR)" {
                    return Err(malformed("unexpected habitual corrected VA code.text"));
                }
            }
            if (eye.mask & EYE_HAS_VA_HABITUAL) != 0 {
                return Err(malformed("duplicate habitual corrected VA for eye in same visit"));
            }
            let h = parse_closed_ucum_qty(
                doc,
                vq,
                "{LogMAR}",
                &["LogMAR"],
                2,
                100,
                1,
                VA_LOGMAR_MIN as i64,
                VA_LOGMAR_MAX as i64,
            )? as i16;
            check_snellen_component(doc, node, h, m)?;
            eye.mask |= EYE_HAS_VA_HABITUAL;
            eye.va_habitual = h;
        }
        // 5. Best-Corrected Visual Acuity
        (Some(LOINC), Some("79880-1") | Some("79881-9")) => {
            let code_is_od = c0.code == Some("79880-1");
            if code_is_od != is_od {
                return Err(malformed("best-corrected VA LOINC code disagrees with bodySite"));
            }
            if let Some(t) = code_cc.text {
                if t != "Visual acuity best corrected (LogMAR)" {
                    return Err(malformed("unexpected best-corrected VA code.text"));
                }
            }
            if (eye.mask & EYE_HAS_VA_CORR) != 0 {
                return Err(malformed("duplicate best-corrected VA for eye in same visit"));
            }
            let h = parse_closed_ucum_qty(
                doc,
                vq,
                "{LogMAR}",
                &["LogMAR"],
                2,
                100,
                1,
                VA_LOGMAR_MIN as i64,
                VA_LOGMAR_MAX as i64,
            )? as i16;
            check_snellen_component(doc, node, h, m)?;
            eye.mask |= EYE_HAS_VA_CORR;
            eye.va_corr = h;
        }
        // 6. Cup-to-Disc Ratio
        (Some(LOINC), Some("71485-7") | Some("71484-0")) => {
            let code_is_od = c0.code == Some("71485-7");
            if code_is_od != is_od {
                return Err(malformed("C/D ratio LOINC code disagrees with bodySite"));
            }
            if code_cc.text.is_some() || doc.get(node, "component").is_some() {
                return Err(malformed("unexpected field on C/D Observation"));
            }
            if (eye.mask & EYE_HAS_CD) != 0 {
                return Err(malformed("duplicate C/D ratio for eye in same visit"));
            }
            let tenths = parse_closed_ucum_qty(
                doc,
                vq,
                "{ratio}",
                &["ratio"],
                1,
                10,
                1,
                CD_TENTHS_MIN as i64,
                CD_TENTHS_MAX as i64,
            )? as u8;
            eye.mask |= EYE_HAS_CD;
            eye.cd_tenths = tenths;
        }
        // 7. Visual Field Mean Deviation
        (Some(EYE_CS), Some("vf-mean-deviation")) => {
            if code_cc.text.is_some() || doc.get(node, "component").is_some() {
                return Err(malformed("unexpected field on VF MD Observation"));
            }
            if (eye.mask & EYE_HAS_VF_MD) != 0 {
                return Err(malformed("duplicate VF MD for eye in same visit"));
            }
            let tenths = parse_closed_ucum_qty(
                doc,
                vq,
                "dB",
                &[],
                1,
                10,
                1,
                VF_MD_MIN as i64,
                VF_MD_MAX as i64,
            )? as i16;
            eye.mask |= EYE_HAS_VF_MD;
            eye.vf_md_tenths = tenths;
        }
        // 8. Visual Field Pattern Standard Deviation
        (Some(EYE_CS), Some("vf-pattern-std-dev")) => {
            if code_cc.text.is_some() || doc.get(node, "component").is_some() {
                return Err(malformed("unexpected field on VF PSD Observation"));
            }
            if (eye.mask & EYE_HAS_VF_PSD) != 0 {
                return Err(malformed("duplicate VF PSD for eye in same visit"));
            }
            let tenths = parse_closed_ucum_qty(
                doc,
                vq,
                "dB",
                &[],
                1,
                10,
                1,
                VF_PSD_MIN as i64,
                VF_PSD_MAX as i64,
            )? as u16;
            eye.mask |= EYE_HAS_VF_PSD;
            eye.vf_psd_tenths = tenths;
        }
        // 9. OCT RNFL Average Thickness
        (Some(EYE_CS), Some("oct-rnfl-avg-thickness")) => {
            if code_cc.text.is_some() || doc.get(node, "component").is_some() {
                return Err(malformed("unexpected field on OCT RNFL Observation"));
            }
            if (eye.mask & EYE_HAS_RNFL) != 0 {
                return Err(malformed("duplicate OCT RNFL for eye in same visit"));
            }
            let um = parse_closed_ucum_qty(
                doc,
                vq,
                "um",
                &["µm"],
                0,
                1,
                1,
                RNFL_MIN as i64,
                RNFL_MAX as i64,
            )? as u16;
            eye.mask |= EYE_HAS_RNFL;
            eye.rnfl_um = um;
        }
        _ => return Err(malformed("unsupported Observation.code in eye-exam Bundle")),
    }

    put(visits.b, v_idx, visit);
    Ok(())
}

fn parse_vision_prescription<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_entry_idx: usize,
    raw_prac_entries: &[usize],
    m: &mut M,
    text: &mut Buf,
) -> R<(EyePrescription, Option<u8>)> {
    check_domain_resource_closed(
        doc,
        node,
        &[
            "extension",
            "status",
            "created",
            "patient",
            "dateWritten",
            "prescriber",
            "lensSpecification",
        ],
        false,
    )?;
    check_meta_no_tag(doc, node)?;

    if doc.get_str(node, "status") != Some("active") {
        return Err(malformed("VisionPrescription.status must be \"active\""));
    }
    let created_s = doc.req_str(node, "created", 16)?;
    let written_s = doc.req_str(node, "dateWritten", 16)?;
    if created_s != written_s {
        return Err(malformed("VisionPrescription.created must equal dateWritten"));
    }
    let dw_days = parse_iso_date(written_s.as_bytes())?;

    let pat_node =
        doc.get(node, "patient").ok_or(malformed("VisionPrescription.patient is required"))?;
    check_ref_to_patient(doc, bundle, pat_node, pat_entry_idx)?;

    let mut rx = EyePrescription {
        date_written_days: dw_days,
        ..EyePrescription::default()
    };

    // Optional authorized expiration extension
    if let Some(ext_node) = doc.get(node, "extension") {
        let exts = doc
            .as_array(ext_node)
            .ok_or(malformed("VisionPrescription.extension must be an array"))?;
        if exts.len() != 1 {
            return Err(malformed("VisionPrescription.extension allows at most 1 entry"));
        }
        let e0 = at(exts, 0);
        check_keys(doc, e0, &["url", "valueDate"])?;
        let url = doc.req_str(e0, "url", 128)?;
        if url != EXT_RX_EXPIRATION_STR || url.as_bytes() != EXT_RX_EXPIRATION {
            return Err(malformed("unauthorized extension on VisionPrescription"));
        }
        let exp_s = doc.req_str(e0, "valueDate", 16)?;
        let exp_days = parse_iso_date(exp_s.as_bytes())?;
        if exp_days <= dw_days || exp_days - dw_days > MAX_EXPIRES_OFFSET as u32 {
            return Err(malformed("prescription expiration must be 1..=4095 days after dateWritten"));
        }
        rx.has_expires = true;
        rx.expires_offset = (exp_days - dw_days) as u16;
    }

    // Required 1..1 prescriber: Practitioner reference OR data-absent-reason: unknown
    let presc_node = doc
        .get(node, "prescriber")
        .ok_or(malformed("VisionPrescription.prescriber is required (1..1 in FHIR R4)"))?;
    let presc_raw: Option<u8> = match parse_reference_or_dar(doc, presc_node)? {
        None => None,
        Some(ref_str) => {
            let idx = bundle
                .resolve_ref(doc, ref_str)
                .ok_or(malformed("dangling VisionPrescription.prescriber reference"))?;
            let mut found = None;
            for (i, &pe) in raw_prac_entries.iter().enumerate() {
                if pe == idx {
                    found = Some(i as u8);
                    break;
                }
            }
            Some(found.ok_or(malformed("VisionPrescription.prescriber must reference Practitioner"))?)
        }
    };

    let specs_arr = doc
        .get_array(node, "lensSpecification")
        .ok_or(malformed("VisionPrescription.lensSpecification is required"))?;
    if specs_arr.is_empty() || specs_arr.len() > MAX_LENS_SPECS {
        return Err(malformed("lensSpecification must have 1..=4 entries"));
    }
    rx.nspecs = specs_arr.len() as u8;

    for (j, &sn) in specs_arr.iter().enumerate() {
        check_keys(
            doc,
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
        let mut s = LensSpec::default();
        let prod_node = doc.get(sn, "product").ok_or(malformed("lensSpecification.product required"))?;
        let prod_cc = validate_closed_cc(doc, prod_node)?;
        if prod_cc.coding_len() == 1 && prod_cc.text.is_none() {
            if let Some(c0) = prod_cc.coding(doc, 0) {
                if c0.system == Some(PRODUCT_SYSTEM_STR) {
                    if c0.code == Some("lens")
                        && (c0.display.is_none() || c0.display == Some("Lens"))
                    {
                        s.product = PROD_LENS;
                    } else if c0.code == Some("contact")
                        && (c0.display.is_none() || c0.display == Some("Contact Lens"))
                    {
                        s.product = PROD_CONTACT;
                    } else {
                        s.product = PROD_CUSTOM;
                        s.product_cc = store_cc(doc, &prod_cc, m, text)?;
                    }
                } else {
                    s.product = PROD_CUSTOM;
                    s.product_cc = store_cc(doc, &prod_cc, m, text)?;
                }
            } else {
                return Err(malformed("invalid lensSpecification.product"));
            }
        } else {
            s.product = PROD_CUSTOM;
            s.product_cc = store_cc(doc, &prod_cc, m, text)?;
        }

        s.eye = match doc.req_str(sn, "eye", 8)? {
            "right" => EYE_RIGHT,
            "left" => EYE_LEFT,
            _ => return Err(malformed("lensSpecification.eye must be right or left")),
        };

        if let Some(v) = doc.get(sn, "sphere") {
            s.sphere_q = parse_node_scaled(doc, v, 2, 100, 25, SPHERE_Q_MIN as i64, SPHERE_Q_MAX as i64)? as i16;
            s.has_sphere = true;
        }
        if let Some(v) = doc.get(sn, "cylinder") {
            s.cylinder_q = parse_node_scaled(doc, v, 2, 100, 25, CYL_Q_MIN as i64, CYL_Q_MAX as i64)? as i16;
            s.has_cylinder = true;
        }
        if let Some(v) = doc.get(sn, "axis") {
            let ax = doc.as_strict_u64(v).ok_or(malformed("axis must be an integer"))?;
            if ax < AXIS_MIN as u64 || ax > AXIS_MAX as u64 {
                return Err(malformed("axis out of 1..=180 range"));
            }
            s.axis = ax as u8;
            s.has_axis = true;
        }
        if let Some(v) = doc.get(sn, "prism") {
            let parr = doc.as_array(v).ok_or(malformed("prism must be an array"))?;
            if parr.is_empty() || parr.len() > MAX_PRISM {
                return Err(malformed("prism must have 1..=2 entries"));
            }
            s.nprism = parr.len() as u8;
            for (k, &pn) in parr.iter().enumerate() {
                check_keys(doc, pn, &["amount", "base"])?;
                let amt_n = doc.get(pn, "amount").ok_or(malformed("prism.amount required"))?;
                let amt_q = parse_node_scaled(
                    doc,
                    amt_n,
                    2,
                    100,
                    25,
                    PRISM_Q_MIN as i64,
                    PRISM_Q_MAX as i64,
                )? as u8;
                let base = match doc.req_str(pn, "base", 8)? {
                    "up" => BASE_UP,
                    "down" => BASE_DOWN,
                    "in" => BASE_IN,
                    "out" => BASE_OUT,
                    _ => return Err(malformed("invalid prism.base")),
                };
                put(&mut s.prism, k, Prism { amount_q: amt_q, base });
            }
        }
        if let Some(v) = doc.get(sn, "add") {
            s.add_q = parse_node_scaled(doc, v, 2, 100, 25, ADD_Q_MIN as i64, ADD_Q_MAX as i64)? as u8;
            s.has_add = true;
        }
        if let Some(v) = doc.get(sn, "power") {
            s.power_q = parse_node_scaled(doc, v, 2, 100, 25, POWER_Q_MIN as i64, POWER_Q_MAX as i64)? as i16;
            s.has_power = true;
        }
        if let Some(v) = doc.get(sn, "backCurve") {
            s.back_curve_c = parse_node_scaled(
                doc,
                v,
                2,
                100,
                1,
                BACK_CURVE_C_MIN as i64,
                BACK_CURVE_C_MAX as i64,
            )? as u16;
            s.has_back_curve = true;
        }
        if let Some(v) = doc.get(sn, "diameter") {
            s.diameter_t = parse_node_scaled(
                doc,
                v,
                1,
                10,
                1,
                DIAMETER_T_MIN as i64,
                DIAMETER_T_MAX as i64,
            )? as u8;
            s.has_diameter = true;
        }
        if let Some(dur_node) = doc.get(sn, "duration") {
            check_keys(doc, dur_node, &["value", "unit", "system", "code"])?;
            let val_n = doc.get(dur_node, "value").ok_or(malformed("duration.value required"))?;
            let val = parse_node_scaled(
                doc,
                val_n,
                0,
                1,
                1,
                DURATION_MIN as i64,
                DURATION_MAX as i64,
            )? as u16;
            let unit = doc.req_str(dur_node, "unit", 8)?;
            let sys = doc.req_str(dur_node, "system", 64)?;
            let code = doc.req_str(dur_node, "code", 8)?;
            if sys != UCUM || unit != code {
                return Err(malformed("duration must use UCUM system and matching unit/code"));
            }
            let u = match code {
                "d" => DUR_DAY,
                "wk" => DUR_WEEK,
                "mo" => DUR_MONTH,
                "a" => DUR_YEAR,
                _ => return Err(malformed("duration unit must be d, wk, mo, or a")),
            };
            s.duration = LensDuration { value: val, unit: u };
            s.has_duration = true;
        }
        if let Some(c) = doc.opt_str(sn, "color", MAX_LENS_COLOR_LEN)? {
            s.color = push_checked_text(m, text, c, MAX_LENS_COLOR_LEN)?;
        }
        if let Some(br) = doc.opt_str(sn, "brand", MAX_LENS_BRAND_LEN)? {
            s.brand = push_checked_text(m, text, br, MAX_LENS_BRAND_LEN)?;
        }
        if let Some(note_node) = doc.get(sn, "note") {
            let narr = doc.as_array(note_node).ok_or(malformed("lensSpecification.note must be array"))?;
            if narr.len() != 1 {
                return Err(malformed("lensSpecification.note must have 1 entry"));
            }
            let txt = parse_annotation(doc, at(narr, 0), MAX_LENS_NOTE_LEN)?;
            s.note = push_checked_text(m, text, txt, MAX_LENS_NOTE_LEN)?;
        }

        put(&mut rx.specs, j, s);
    }

    Ok((rx, presc_raw))
}

fn sort_visits(visits: &mut Av<Visit>) {
    // Insertion sort by strict canonical chronological order (n <= 64).
    for i in 1..visits.n {
        let key = visits.get(i);
        let mut j = i;
        while j > 0 {
            let prev = visits.get(j - 1);
            if key.strictly_after(&prev) {
                break;
            }
            put(visits.b, j, prev);
            j -= 1;
        }
        put(visits.b, j, key);
    }
}

pub fn parse_model_json<M: Mem>(m: &mut M, input: &[u8], text: &mut Buf) -> R<EyeExamRecord> {
    let doc = JsonDoc::parse(m, input)?;
    let mut rec = EyeExamRecord::empty();

    let bundle_node = match parse_card_input(&doc, doc.root, m, text, false)? {
        CardInput::BundleOnly(b) => b,
        CardInput::BundleAndShlink(b, shl) => {
            validate_text(text.slice_ref(shl.url), shc2_codec_kit::shlink::MAX_SHL_URL_LEN)?;
            if shl.has_flag {
                validate_text(
                    text.slice_ref(shl.flag),
                    shc2_codec_kit::shlink::MAX_SHL_FLAG_LEN,
                )?;
            }
            if shl.has_label {
                validate_text(
                    text.slice_ref(shl.label),
                    shc2_codec_kit::shlink::MAX_SHL_LABEL_LEN,
                )?;
            }
            rec.shlink = shl;
            b
        }
        CardInput::ShlinkOnly(_) => {
            return Err(malformed("bundle is required"));
        }
    };

    check_no_unexpected_primitive_exts(&doc, bundle_node, &[])?;
    check_meta_no_tag(&doc, bundle_node)?;

    let bundle = parse_bundle_envelope(&doc, m, bundle_node, "collection", false, false)?;

    // Pass 1: Locate Patient, Practitioners, Organization, BodyStructures
    let mut pat_entry_idx: Option<usize> = None;
    let mut n_raw_pracs: usize = 0;
    let mut raw_prac_entries = [0usize; MAX_PRACTITIONERS];
    let mut raw_pracs = [Practitioner::default(); MAX_PRACTITIONERS];
    let mut org_entry_idx: Option<usize> = None;
    let mut bs_od_entry_idx: Option<usize> = None;
    let mut bs_os_entry_idx: Option<usize> = None;

    for e in bundle.entries() {
        let rt = doc.str_from_ref(e.resource_type);
        match rt {
            "Patient" => {
                if pat_entry_idx.is_some() {
                    return Err(malformed("eye-exam Bundle must contain exactly 1 Patient"));
                }
                pat_entry_idx = Some(e.index as usize);
                rec.patient = parse_patient(&doc, e.resource, m, text)?;
            }
            "Practitioner" => {
                if n_raw_pracs >= MAX_PRACTITIONERS {
                    return Err(limit("too many Practitioner resources (max 5)"));
                }
                let p = parse_practitioner(&doc, e.resource, m, text)?;
                put(&mut raw_prac_entries, n_raw_pracs, e.index as usize);
                put(&mut raw_pracs, n_raw_pracs, p);
                n_raw_pracs += 1;
            }
            "Organization" => {
                if org_entry_idx.is_some() {
                    return Err(malformed("eye-exam Bundle allows at most 1 Organization"));
                }
                org_entry_idx = Some(e.index as usize);
                rec.organization = parse_organization(&doc, e.resource, m, text)?;
            }
            "BodyStructure"
            | "Condition"
            | "MedicationStatement"
            | "Goal"
            | "Observation"
            | "VisionPrescription" => {}
            _ => return Err(malformed("unsupported resourceType in eye-exam Bundle")),
        }
    }

    let pat_idx = pat_entry_idx.ok_or(malformed("eye-exam Bundle requires a Patient"))?;

    // Pass 1b: Validate optional Eyes on FHIR BodyStructure OD/OS stubs
    for e in bundle.entries() {
        if doc.str_from_ref(e.resource_type) == "BodyStructure" {
            let is_od = parse_body_structure(&doc, &bundle, e.resource, pat_idx)?;
            if is_od {
                if bs_od_entry_idx.is_some() {
                    return Err(malformed("duplicate right-eye BodyStructure in eye-exam Bundle"));
                }
                bs_od_entry_idx = Some(e.index as usize);
            } else {
                if bs_os_entry_idx.is_some() {
                    return Err(malformed("duplicate left-eye BodyStructure in eye-exam Bundle"));
                }
                bs_os_entry_idx = Some(e.index as usize);
            }
        }
    }

    // Pass 2: Parse clinical resources & collect Observations / VisionPrescriptions / PDs
    let mut visits: Av<Visit> = Av::with_cap(m, 16)?;
    let mut prescriptions: Av<EyePrescription> = Av::with_cap(m, MAX_PRESCRIPTIONS)?;
    let mut rx_presc_raw = [PRESCRIBER_NONE; MAX_PRESCRIPTIONS];
    let mut pds: Av<ParsedPd> = Av::with_cap(m, MAX_PRESCRIPTIONS)?;
    let mut has_exam_obs = false;
    let mut exam_perf_raw: Option<PerfTarget> = None;
    let mut last_vp_idx: u8 = 0xFF;

    let prac_entry_slice = raw_prac_entries.get(..n_raw_pracs).unwrap_or(&[]);

    for e in bundle.entries() {
        let rt = doc.str_from_ref(e.resource_type);
        let prev_vp = last_vp_idx;
        last_vp_idx = 0xFF;

        match rt {
            "Patient" | "Practitioner" | "Organization" | "BodyStructure" => {}
            "Condition" => {
                parse_condition(&doc, &bundle, e.resource, pat_idx, m, text, &mut rec.baseline)?;
            }
            "MedicationStatement" => {
                parse_medication_statement(
                    &doc,
                    &bundle,
                    e.resource,
                    pat_idx,
                    m,
                    text,
                    &mut rec.baseline,
                )?;
            }
            "Goal" => {
                parse_goal(&doc, &bundle, e.resource, pat_idx, &mut rec.baseline)?;
            }
            "Observation" => {
                parse_observation(
                    &doc,
                    &bundle,
                    e.resource,
                    pat_idx,
                    prac_entry_slice,
                    org_entry_idx,
                    bs_od_entry_idx,
                    bs_os_entry_idx,
                    prev_vp,
                    m,
                    text,
                    &mut rec.baseline,
                    &mut visits,
                    &mut pds,
                    &mut has_exam_obs,
                    &mut exam_perf_raw,
                )?;
            }
            "VisionPrescription" => {
                if prescriptions.n >= MAX_PRESCRIPTIONS {
                    return Err(limit("too many VisionPrescription resources (max 4)"));
                }
                let (rx, praw) = parse_vision_prescription(
                    &doc,
                    &bundle,
                    e.resource,
                    pat_idx,
                    prac_entry_slice,
                    m,
                    text,
                )?;
                let idx = prescriptions.n;
                if let Some(ri) = praw {
                    put(&mut rx_presc_raw, idx, ri);
                }
                prescriptions.push(m, rx)?;
                last_vp_idx = idx as u8;
            }
            _ => return Err(malformed("unsupported resourceType")),
        }
    }

    if visits.n == 0 && prescriptions.n == 0 {
        return Err(malformed(
            "eye-exam Bundle must contain at least one visit Observation or VisionPrescription",
        ));
    }

    // Build canonical practitioner table in strict first-use order:
    // exam performer Practitioner first (slot 0), then prescription prescribers in Rx order.
    let mut raw_to_canon = [PRESCRIBER_NONE; MAX_PRACTITIONERS];
    match exam_perf_raw {
        Some(PerfTarget::Prac(raw_i)) => {
            put(&mut raw_to_canon, raw_i as usize, 0);
            put(&mut rec.practitioners, 0, at(&raw_pracs, raw_i as usize));
            rec.npractitioners = 1;
            rec.exam_perf = EXAM_PERF_PRAC0;
        }
        Some(PerfTarget::Org) => {
            rec.exam_perf = EXAM_PERF_ORG;
        }
        None => {
            rec.exam_perf = EXAM_PERF_NONE;
        }
    }

    for k in 0..prescriptions.n {
        let ri = at(&rx_presc_raw, k);
        if ri != PRESCRIBER_NONE {
            let mut slot = at(&raw_to_canon, ri as usize);
            if slot == PRESCRIBER_NONE {
                slot = rec.npractitioners;
                put(&mut raw_to_canon, ri as usize, slot);
                put(&mut rec.practitioners, slot as usize, at(&raw_pracs, ri as usize));
                rec.npractitioners += 1;
            }
            let mut rx = prescriptions.get(k);
            rx.prescriber_idx = slot;
            put(prescriptions.b, k, rx);
        }
    }

    // Reject unreferenced / orphan Practitioner entries so nothing is silently dropped
    if rec.npractitioners as usize != n_raw_pracs {
        return Err(malformed("unreferenced Practitioner resource in eye-exam Bundle"));
    }

    // Reject unreferenced / orphan BodyStructure entries
    let mut used_od = rec.baseline.has_pachy_od;
    let mut used_os = rec.baseline.has_pachy_os;
    for i in 0..visits.n {
        let v = visits.get(i);
        if v.has_od {
            used_od = true;
        }
        if v.has_os {
            used_os = true;
        }
    }
    if (bs_od_entry_idx.is_some() && !used_od) || (bs_os_entry_idx.is_some() && !used_os) {
        return Err(malformed("unreferenced BodyStructure resource in eye-exam Bundle"));
    }

    // Pair Pupillary Distance Observations with VisionPrescriptions:
    // Pass A: immediately following a VisionPrescription
    for i in 0..pds.n {
        let mut pd = pds.get(i);
        if pd.prev_vp_idx != 0xFF {
            let k = pd.prev_vp_idx as usize;
            let mut rx = prescriptions.get(k);
            let expected_perf = if at(&rx_presc_raw, k) != PRESCRIBER_NONE {
                Some(PerfTarget::Prac(at(&rx_presc_raw, k)))
            } else {
                exam_perf_raw
            };
            if !rx.has_any_pd()
                && pd.date_days == rx.date_written_days
                && pd.perf() == expected_perf
            {
                rx.has_pd = pd.has_pd;
                rx.pd_h = pd.pd_h;
                rx.has_pd_right = pd.has_pd_right;
                rx.pd_right_h = pd.pd_right_h;
                rx.has_pd_left = pd.has_pd_left;
                rx.pd_left_h = pd.pd_left_h;
                put(prescriptions.b, k, rx);
                pd.paired = true;
                put(pds.b, i, pd);
            }
        }
    }
    // Pass B: fallback matching by dateWritten + performer for non-adjacent PD Observations
    for i in 0..pds.n {
        let mut pd = pds.get(i);
        if pd.paired {
            continue;
        }
        let mut matched = false;
        for k in 0..prescriptions.n {
            let mut rx = prescriptions.get(k);
            let expected_perf = if at(&rx_presc_raw, k) != PRESCRIBER_NONE {
                Some(PerfTarget::Prac(at(&rx_presc_raw, k)))
            } else {
                exam_perf_raw
            };
            if !rx.has_any_pd()
                && pd.date_days == rx.date_written_days
                && pd.perf() == expected_perf
            {
                rx.has_pd = pd.has_pd;
                rx.pd_h = pd.pd_h;
                rx.has_pd_right = pd.has_pd_right;
                rx.pd_right_h = pd.pd_right_h;
                rx.has_pd_left = pd.has_pd_left;
                rx.pd_left_h = pd.pd_left_h;
                put(prescriptions.b, k, rx);
                pd.paired = true;
                put(pds.b, i, pd);
                matched = true;
                break;
            }
        }
        if !matched {
            return Err(malformed(
                "Pupillary Distance Observation does not match any VisionPrescription",
            ));
        }
    }

    sort_visits(&mut visits);
    rec.visits = visits;
    rec.prescriptions = prescriptions;
    Ok(rec)
}
