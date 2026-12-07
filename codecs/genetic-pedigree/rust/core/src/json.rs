//! Strict `#![no_std]`, `#[forbid(unsafe_code)]`, zero-float closed FHIR R4 `Bundle`
//! card-contents parser for `genetic-pedigree` Full FHIR Lockdown.
//!
//! Accepts ONLY the canonical card-contents envelope `{ "bundle": Bundle, "shlink"?: ShlInput }`
//! where `bundle` conforms to `Shc2GeneticPedigreeBundle`. Rejects bare Bundles, empty `{}`,
//! link-only inputs, unknown/duplicate keys, `contained`, `text`, `implicitRules`, `language`,
//! `meta.tag`, `modifierExtension`, primitive extensions (`_*`), unauthorized extensions,
//! `entered-in-error` statuses, `fhs-1` (`born` + `age`) conflicts, illegal `Group.member`
//! targets, dangling references, and cyclic parent graphs.

use crate::bundle::{format_member_name_raw, format_variant_note_raw};
use crate::model::*;
use crate::tables::*;
use shc2_codec_kit::fhir_bundle::{
    check_domain_resource_closed, check_keys, check_no_unexpected_primitive_exts,
    parse_bundle_envelope, parse_card_input, parse_codeable_concept, parse_reference, CardInput,
    JsonDoc, NodeId, ParsedBundle,
};
use shc2_codec_kit::mem::*;

const EXT_PREFIX: &str = "https://lab.smarthealth.cards/StructureDefinition/";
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

fn reject_meta_tag(doc: &JsonDoc, obj: NodeId) -> R<()> {
    if let Some(meta) = doc.get_object(obj, "meta") {
        if doc.get(meta, "tag").is_some() {
            return Err(malformed("meta.tag is not allowed in genetic-pedigree"));
        }
    }
    Ok(())
}

fn parse_iso_date_str(s: &str) -> R<u16> {
    let b = s.as_bytes();
    if b.len() != 10 || at(b, 4) != b'-' || at(b, 7) != b'-' {
        return Err(malformed("expected YYYY-MM-DD date"));
    }
    let y = parse_digits_u32(b.get(0..4).unwrap_or(&[]))?;
    let mo = parse_digits_u32(b.get(5..7).unwrap_or(&[]))?;
    let d = parse_digits_u32(b.get(8..10).unwrap_or(&[]))?;
    civil_to_days1900(y, mo, d).ok_or(malformed("invalid or out-of-range calendar date"))
}

fn parse_year_str(s: &str) -> R<u16> {
    let b = s.as_bytes();
    if b.len() != 4 {
        return Err(malformed("expected 4-digit YYYY year"));
    }
    let y = parse_digits_u32(b)? as u16;
    if y < MIN_YEAR || y > MAX_YEAR {
        return Err(malformed("year out of range (1850..=2100)"));
    }
    Ok(y)
}

fn parse_digits_u32(b: &[u8]) -> R<u32> {
    if b.is_empty() {
        return Err(malformed("expected numeric digits"));
    }
    let mut v = 0u32;
    for &c in b {
        if !c.is_ascii_digit() {
            return Err(malformed("expected ASCII digits"));
        }
        v = v.saturating_mul(10).saturating_add((c - b'0') as u32);
    }
    Ok(v)
}

fn parse_age_quantity_node(doc: &JsonDoc, node: NodeId) -> R<u8> {
    check_keys(doc, node, &["value", "unit", "system", "code"])?;
    let val_node = doc.get(node, "value").ok_or(malformed("Age.value is required"))?;
    let val = doc
        .as_strict_u64(val_node)
        .ok_or(malformed("Age.value must be a positive integer"))?;
    if val < MIN_AGE_YEARS as u64 || val > MAX_AGE_YEARS as u64 {
        return Err(malformed("Age.value out of range (1..=120)"));
    }
    let unit = doc.req_str(node, "unit", 16)?;
    if unit != "yr" {
        return Err(malformed("Age.unit must be \"yr\""));
    }
    let sys = doc.req_str(node, "system", 64)?;
    if sys != UCUM_SYS {
        return Err(malformed("Age.system must be UCUM"));
    }
    let code = doc.req_str(node, "code", 16)?;
    if code != "a" {
        return Err(malformed("Age.code must be \"a\""));
    }
    Ok(val as u8)
}

fn check_single_coding_cc(
    doc: &JsonDoc,
    node: NodeId,
    expected_system: &str,
    expected_code: &str,
    expected_display: Option<&str>,
) -> R<()> {
    let cc = parse_codeable_concept(doc, node, 1, 128)?;
    if cc.text.is_some() || cc.coding_len() != 1 {
        return Err(malformed("expected single-coding CodeableConcept without text"));
    }
    let c = cc.coding(doc, 0).ok_or(malformed("missing coding"))?;
    if c.system != Some(expected_system) || c.code != Some(expected_code) {
        return Err(malformed("unexpected CodeableConcept system or code"));
    }
    if let Some(d) = c.display {
        if let Some(exp_d) = expected_display {
            if d != exp_d {
                return Err(malformed("unexpected Coding.display"));
            }
        }
    }
    Ok(())
}

fn store_custom_cc<M: Mem>(
    doc: &JsonDoc,
    m: &mut M,
    node: NodeId,
    text_pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<CustomCc> {
    let parsed = parse_codeable_concept(doc, node, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    if codings.n > u16::MAX as usize {
        return Err(limit("too many codings in card"));
    }
    let coding_start = codings.n as u16;
    let n = parsed.coding_len();
    let mut i = 0usize;
    while i < n {
        let pc = parsed.coding(doc, i).ok_or(malformed("missing coding"))?;
        let (has_system, system) = if let Some(s) = pc.system {
            validate_text(s.as_bytes(), MAX_CC_SYSTEM_LEN)?;
            (true, text_pool.push_str(m, s.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        let (has_code, code) = if let Some(c) = pc.code {
            validate_text(c.as_bytes(), MAX_CC_CODE_LEN)?;
            (true, text_pool.push_str(m, c.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        let (has_display, display) = if let Some(d) = pc.display {
            validate_text(d.as_bytes(), MAX_CC_DISPLAY_LEN)?;
            (true, text_pool.push_str(m, d.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        codings.push(
            m,
            Coding {
                has_system,
                system,
                has_code,
                code,
                has_display,
                display,
            },
        )?;
        i += 1;
    }
    let (has_text, text_ref) = if let Some(t) = parsed.text {
        validate_text(t.as_bytes(), MAX_CC_TEXT_LEN)?;
        (true, text_pool.push_str(m, t.as_bytes())?)
    } else {
        (false, StrRef::EMPTY)
    };
    Ok(CustomCc {
        coding_start,
        coding_len: n as u8,
        has_text,
        text: text_ref,
    })
}

fn parse_condition_code<M: Mem>(
    doc: &JsonDoc,
    m: &mut M,
    node: NodeId,
    ped: &mut Pedigree,
) -> R<(u8, CustomCc, bool, StrRef)> {
    let cc = parse_codeable_concept(doc, node, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;

    // 1. Check built-in SNOMED CT condition (1 coding, SNOMED, matching code & display, text <= 96 B)
    if cc.coding_len() == 1 {
        if let Some(c) = cc.coding(doc, 0) {
            if c.system == Some(SNOMED_SYS) {
                if let Some(code_str) = c.code {
                    if let Some(k) = lookup_condition_by_snomed(code_str.as_bytes()) {
                        if let Some(spec) = CONDITIONS.get(k as usize) {
                            let disp_ok = c.display.is_none()
                                || c.display.map(|d| d.as_bytes()) == Some(spec.snomed_display);
                            let text_fits = cc.text.map_or(true, |t| t.len() <= MAX_CUSTOM_LABEL_LEN);
                            if disp_ok && text_fits {
                                let (has_label, label_ref) = if let Some(t) = cc.text {
                                    validate_text(t.as_bytes(), MAX_CUSTOM_LABEL_LEN)?;
                                    (true, ped.text.push_str(m, t.as_bytes())?)
                                } else {
                                    (false, StrRef::EMPTY)
                                };
                                return Ok((k, CustomCc::default(), has_label, label_ref));
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Check built-in text-only "other" slot (0 codings, text <= 96 B)
    if cc.coding_len() == 0 {
        if let Some(t) = cc.text {
            if t.len() <= MAX_CUSTOM_LABEL_LEN {
                validate_text(t.as_bytes(), MAX_CUSTOM_LABEL_LEN)?;
                let label_ref = ped.text.push_str(m, t.as_bytes())?;
                return Ok((COND_OTHER, CustomCc::default(), true, label_ref));
            }
        }
    }

    // 3. Full lossless CodeableConcept escape
    let custom = store_custom_cc(doc, m, node, &mut ped.text, &mut ped.codings)?;
    Ok((COND_CUSTOM, custom, false, StrRef::EMPTY))
}

fn parse_relation_cc<M: Mem>(
    doc: &JsonDoc,
    m: &mut M,
    node: NodeId,
    ped: &mut Pedigree,
) -> R<(u8, CustomCc)> {
    let cc = parse_codeable_concept(doc, node, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    if cc.coding_len() == 1 {
        if let Some(c) = cc.coding(doc, 0) {
            if c.system == Some(ROLE_SYS) {
                if let Some(code_str) = c.code {
                    if code_str == "ONESELF" {
                        return Err(malformed("FamilyMemberHistory cannot have relationship ONESELF"));
                    }
                    if cc.text.is_none() {
                        if let Some(r_idx) = lookup_relation_by_role_code(code_str.as_bytes()) {
                            if let Some(spec) = RELATIONS.get(r_idx as usize) {
                                if c.display.is_none()
                                    || c.display.map(|d| d.as_bytes()) == Some(spec.role_display)
                                {
                                    return Ok((r_idx, CustomCc::default()));
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    let custom = store_custom_cc(doc, m, node, &mut ped.text, &mut ped.codings)?;
    Ok((REL_CUSTOM, custom))
}

fn parse_variant_status_cc<M: Mem>(
    doc: &JsonDoc,
    m: &mut M,
    node: NodeId,
    ped: &mut Pedigree,
) -> R<(u8, CustomCc)> {
    let cc = parse_codeable_concept(doc, node, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    if cc.coding_len() == 1 {
        if let Some(c) = cc.coding(doc, 0) {
            if let (Some(sys), Some(code)) = (c.system, c.code) {
                if let Some(s_idx) = lookup_variant_status_by_coding(sys.as_bytes(), code.as_bytes())
                {
                    if let Some(spec) = VARIANT_STATUSES.get(s_idx as usize) {
                        let disp_ok = c.display.is_none()
                            || c.display.map(|d| d.as_bytes()) == Some(spec.display);
                        let text_ok = cc.text.is_none()
                            || cc.text.map(|t| t.as_bytes()) == Some(spec.slug)
                            || cc.text.map(|t| t.as_bytes()) == Some(spec.display);
                        if disp_ok && text_ok {
                            return Ok((s_idx, CustomCc::default()));
                        }
                    }
                }
            }
        }
    }
    let custom = store_custom_cc(doc, m, node, &mut ped.text, &mut ped.codings)?;
    Ok((STATUS_CUSTOM, custom))
}

fn strip_ext_suffix<'a>(url: &'a str) -> Option<&'a str> {
    url.strip_prefix(EXT_PREFIX)
}

fn parse_ext_int_u8(doc: &JsonDoc, ext: NodeId, min: u64, max: u64) -> R<u8> {
    check_keys(doc, ext, &["url", "valueInteger"])?;
    let vn = doc.get(ext, "valueInteger").ok_or(malformed("extension missing valueInteger"))?;
    let v = doc.as_strict_u64(vn).ok_or(malformed("extension valueInteger must be unsigned integer"))?;
    if v < min || v > max {
        return Err(malformed("extension valueInteger out of range"));
    }
    Ok(v as u8)
}

fn parse_ext_int_u16(doc: &JsonDoc, ext: NodeId, min: u64, max: u64) -> R<u16> {
    check_keys(doc, ext, &["url", "valueInteger"])?;
    let vn = doc.get(ext, "valueInteger").ok_or(malformed("extension missing valueInteger"))?;
    let v = doc.as_strict_u64(vn).ok_or(malformed("extension valueInteger must be unsigned integer"))?;
    if v < min || v > max {
        return Err(malformed("extension valueInteger out of range"));
    }
    Ok(v as u16)
}

fn parse_ext_bool(doc: &JsonDoc, ext: NodeId) -> R<bool> {
    check_keys(doc, ext, &["url", "valueBoolean"])?;
    doc.get_bool(ext, "valueBoolean")
        .ok_or(malformed("extension missing valueBoolean"))
}

fn parse_ext_str<'a>(doc: &'a JsonDoc, ext: NodeId, max_len: usize) -> R<&'a str> {
    check_keys(doc, ext, &["url", "valueString"])?;
    let s = doc.req_str(ext, "valueString", max_len)?;
    validate_text(s.as_bytes(), max_len)?;
    Ok(s)
}

fn parse_ext_ref(doc: &JsonDoc, ext: NodeId, bundle: &ParsedBundle) -> R<usize> {
    check_keys(doc, ext, &["url", "valueReference"])?;
    let rn = doc
        .get_object(ext, "valueReference")
        .ok_or(malformed("extension missing valueReference"))?;
    let rstr = parse_reference(doc, rn)?;
    bundle
        .resolve_ref(doc, rstr)
        .ok_or(malformed("dangling reference in extension"))
}

fn resolve_ref_node(doc: &JsonDoc, node: NodeId, bundle: &ParsedBundle) -> R<usize> {
    let rstr = parse_reference(doc, node)?;
    bundle
        .resolve_ref(doc, rstr)
        .ok_or(malformed("dangling internal Reference in Bundle"))
}

fn parse_fmh_variant_ext<M: Mem>(
    doc: &JsonDoc,
    m: &mut M,
    ext: NodeId,
    ped: &mut Pedigree,
) -> R<GeneticVariant> {
    check_keys(doc, ext, &["url", "extension"])?;
    let subs = doc
        .get_array(ext, "extension")
        .ok_or(malformed("pedigree-genetic-variant requires sub-extension array"))?;
    if subs.is_empty() || subs.len() > 4 {
        return Err(malformed("invalid pedigree-genetic-variant sub-extension count"));
    }

    let mut has_gene = false;
    let mut gene_str: &str = "";
    let mut has_hgnc = false;
    let mut hgnc_str: &str = "";
    let mut has_variant = false;
    let mut variant_ref = StrRef::EMPTY;
    let mut has_status = false;
    let mut status_code: u8 = 0;
    let mut status_cc = CustomCc::default();

    for &sub in subs {
        let su = doc
            .get_str(sub, "url")
            .ok_or(malformed("variant sub-extension missing url"))?;
        match su {
            "gene" => {
                if has_gene {
                    return Err(malformed("duplicate gene sub-extension"));
                }
                check_keys(doc, sub, &["url", "valueString"])?;
                gene_str = doc.req_str(sub, "valueString", MAX_GENE_LEN)?;
                validate_text(gene_str.as_bytes(), MAX_GENE_LEN)?;
                has_gene = true;
            }
            "hgnc" => {
                if has_hgnc {
                    return Err(malformed("duplicate hgnc sub-extension"));
                }
                check_keys(doc, sub, &["url", "valueString"])?;
                hgnc_str = doc.req_str(sub, "valueString", MAX_GENE_LEN)?;
                validate_text(hgnc_str.as_bytes(), MAX_GENE_LEN)?;
                has_hgnc = true;
            }
            "variant" => {
                if has_variant {
                    return Err(malformed("duplicate variant sub-extension"));
                }
                check_keys(doc, sub, &["url", "valueString"])?;
                let vs = doc.req_str(sub, "valueString", MAX_VARIANT_LEN)?;
                validate_text(vs.as_bytes(), MAX_VARIANT_LEN)?;
                variant_ref = ped.text.push_str(m, vs.as_bytes())?;
                has_variant = true;
            }
            "status" => {
                if has_status {
                    return Err(malformed("duplicate status sub-extension"));
                }
                if doc.get(sub, "valueCode").is_some() {
                    check_keys(doc, sub, &["url", "valueCode"])?;
                    let cs = doc.req_str(sub, "valueCode", 64)?;
                    status_code = lookup_variant_status(cs.as_bytes())
                        .ok_or(malformed("unknown pedigree-genetic-variant status valueCode"))?;
                } else if let Some(cc_node) = doc.get_object(sub, "valueCodeableConcept") {
                    check_keys(doc, sub, &["url", "valueCodeableConcept"])?;
                    let (sc, scc) = parse_variant_status_cc(doc, m, cc_node, ped)?;
                    status_code = sc;
                    status_cc = scc;
                } else {
                    return Err(malformed(
                        "pedigree-genetic-variant status requires valueCode or valueCodeableConcept",
                    ));
                }
                has_status = true;
            }
            _ => return Err(malformed("unknown sub-extension in pedigree-genetic-variant")),
        }
    }

    if !has_gene || !has_status {
        return Err(malformed("pedigree-genetic-variant requires gene and status"));
    }

    let (gene_code, custom_gene, has_custom_hgnc, custom_hgnc) =
        if let Some(g_idx) = lookup_gene(gene_str.as_bytes()) {
            if has_hgnc {
                if let Some(gs) = GENES.get(g_idx as usize) {
                    if hgnc_str.as_bytes() != gs.hgnc_id {
                        return Err(malformed(
                            "pedigree-genetic-variant hgnc mismatches built-in gene",
                        ));
                    }
                }
            }
            (g_idx, StrRef::EMPTY, false, StrRef::EMPTY)
        } else if has_hgnc {
            if lookup_gene_by_hgnc(hgnc_str.as_bytes()).is_some() {
                return Err(malformed(
                    "built-in HGNC code must use its built-in gene symbol",
                ));
            }
            (
                GENE_ESCAPE,
                ped.text.push_str(m, gene_str.as_bytes())?,
                true,
                ped.text.push_str(m, hgnc_str.as_bytes())?,
            )
        } else {
            (
                GENE_ESCAPE,
                ped.text.push_str(m, gene_str.as_bytes())?,
                false,
                StrRef::EMPTY,
            )
        };

    Ok(GeneticVariant {
        gene_code,
        custom_gene,
        has_custom_hgnc,
        custom_hgnc,
        has_variant,
        variant: variant_ref,
        status: status_code,
        status_cc,
    })
}

fn parse_proband_condition<M: Mem>(
    doc: &JsonDoc,
    m: &mut M,
    node: NodeId,
    bundle: &ParsedBundle,
    patient_idx: usize,
    ped: &mut Pedigree,
) -> R<PedigreeCondition> {
    check_domain_resource_closed(
        doc,
        node,
        &[
            "extension",
            "clinicalStatus",
            "verificationStatus",
            "code",
            "subject",
            "onsetAge",
            "recordedDate",
        ],
        false,
    )?;

    let mut contributed = false;
    if let Some(ext_node) = doc.get(node, "extension") {
        let exts = doc
            .as_array(ext_node)
            .ok_or(malformed("Condition.extension must be an array"))?;
        if exts.is_empty() || exts.len() > 1 {
            return Err(malformed("unexpected Condition.extension count"));
        }
        let ex = at(exts, 0);
        let url = doc
            .get_str(ex, "url")
            .ok_or(malformed("Condition.extension missing url"))?;
        if strip_ext_suffix(url) != Some("pedigree-contributed-to-death") {
            return Err(malformed("unauthorized extension on Condition"));
        }
        contributed = parse_ext_bool(doc, ex)?;
    }

    let cs_node = doc
        .get_object(node, "clinicalStatus")
        .ok_or(malformed("Condition.clinicalStatus is required"))?;
    let cs_cc = parse_codeable_concept(doc, cs_node, 1, 64)?;
    if cs_cc.text.is_some() || cs_cc.coding_len() != 1 {
        return Err(malformed("Condition.clinicalStatus must have 1 condition-clinical coding"));
    }
    let cs_c = cs_cc.coding(doc, 0).ok_or(malformed("missing clinicalStatus coding"))?;
    if cs_c.system != Some(COND_CLIN_SYS) {
        return Err(malformed("Condition.clinicalStatus system must be condition-clinical"));
    }
    let cs_code_str = cs_c.code.ok_or(malformed("Condition.clinicalStatus missing code"))?;
    let clinical_status = lookup_cond_clinical_status(cs_code_str.as_bytes())
        .ok_or(malformed("invalid Condition.clinicalStatus code"))?;
    if let Some(d) = cs_c.display {
        if COND_CLIN_DISPLAYS.get(clinical_status as usize).copied() != Some(d.as_bytes()) {
            return Err(malformed("unexpected Condition.clinicalStatus display"));
        }
    }

    let vs_node = doc
        .get_object(node, "verificationStatus")
        .ok_or(malformed("Condition.verificationStatus is required"))?;
    check_single_coding_cc(doc, vs_node, COND_VER_SYS, "confirmed", Some("Confirmed"))?;

    let subj = doc
        .get_object(node, "subject")
        .ok_or(malformed("Condition.subject is required"))?;
    if resolve_ref_node(doc, subj, bundle)? != patient_idx {
        return Err(malformed("Condition.subject must reference proband Patient"));
    }

    if let Some(rec_date_str) = doc.opt_str(node, "recordedDate", 16)? {
        if !ped.has_recorded_date {
            return Err(malformed("Condition.recordedDate present without pedigree recordedDate"));
        }
        let rec_days = parse_iso_date_str(rec_date_str)?;
        if rec_days != ped.recorded_days {
            return Err(malformed("Condition.recordedDate must match pedigree recordedDate"));
        }
    } else if ped.has_recorded_date {
        return Err(malformed("Condition.recordedDate is required when pedigree has recordedDate"));
    }

    let (has_onset_age, onset_age) = if let Some(oa) = doc.get_object(node, "onsetAge") {
        (true, parse_age_quantity_node(doc, oa)?)
    } else if doc.get(node, "onsetAge").is_some() {
        return Err(malformed("Condition.onsetAge must be an object"));
    } else {
        (false, 0)
    };

    let code_node = doc
        .get_object(node, "code")
        .ok_or(malformed("Condition.code is required"))?;
    let (condition, condition_cc, has_custom_label, custom_label) =
        parse_condition_code(doc, m, code_node, ped)?;

    Ok(PedigreeCondition {
        condition,
        condition_cc,
        has_custom_label,
        custom_label,
        has_onset_age,
        onset_age,
        contributed_to_death: contributed,
        clinical_status,
    })
}

fn parse_proband_variant<M: Mem>(
    doc: &JsonDoc,
    m: &mut M,
    node: NodeId,
    bundle: &ParsedBundle,
    patient_idx: usize,
    prac_idx: Option<usize>,
    ped: &mut Pedigree,
) -> R<GeneticVariant> {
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
            "valueCodeableConcept",
            "component",
        ],
        false,
    )?;

    if doc.req_str(node, "status", 16)? != "final" {
        return Err(malformed("Observation.status must be \"final\""));
    }

    let cats = doc
        .get_array(node, "category")
        .ok_or(malformed("Observation.category is required"))?;
    if cats.len() != 2 {
        return Err(malformed("Observation.category must contain laboratory and GE"));
    }
    let mut has_lab = false;
    let mut has_ge = false;
    for &cn in cats {
        if check_single_coding_cc(doc, cn, OBS_CAT_SYS, "laboratory", Some("Laboratory")).is_ok() {
            if has_lab {
                return Err(malformed("duplicate laboratory category"));
            }
            has_lab = true;
        } else if check_single_coding_cc(doc, cn, V2_0074_SYS, "GE", Some("Genetics")).is_ok() {
            if has_ge {
                return Err(malformed("duplicate GE category"));
            }
            has_ge = true;
        } else {
            return Err(malformed("unexpected Observation.category coding"));
        }
    }

    let code_node = doc
        .get_object(node, "code")
        .ok_or(malformed("Observation.code is required"))?;
    check_single_coding_cc(
        doc,
        code_node,
        LOINC_SYS,
        "69548-6",
        Some("Genetic variant assessment"),
    )?;

    let subj = doc
        .get_object(node, "subject")
        .ok_or(malformed("Observation.subject is required"))?;
    if resolve_ref_node(doc, subj, bundle)? != patient_idx {
        return Err(malformed("Observation.subject must reference proband Patient"));
    }

    if let Some(eff_str) = doc.opt_str(node, "effectiveDateTime", 16)? {
        if !ped.has_recorded_date {
            return Err(malformed("Observation.effectiveDateTime present without pedigree recordedDate"));
        }
        if parse_iso_date_str(eff_str)? != ped.recorded_days {
            return Err(malformed("Observation.effectiveDateTime must match pedigree recordedDate"));
        }
    } else if ped.has_recorded_date {
        return Err(malformed("Observation.effectiveDateTime is required when pedigree has recordedDate"));
    }

    if let Some(perf_node) = doc.get(node, "performer") {
        let perfs = doc
            .as_array(perf_node)
            .ok_or(malformed("Observation.performer must be an array"))?;
        if perfs.len() != 1 {
            return Err(malformed("Observation.performer must have length 1"));
        }
        let pi = prac_idx.ok_or(malformed("Observation.performer requires Practitioner entry"))?;
        if resolve_ref_node(doc, at(perfs, 0), bundle)? != pi {
            return Err(malformed("Observation.performer must reference Practitioner"));
        }
    }

    let comps = doc
        .get_array(node, "component")
        .ok_or(malformed("Observation.component is required"))?;
    if comps.len() < 2 || comps.len() > 3 {
        return Err(malformed("Observation.component must contain 2 or 3 entries"));
    }

    let mut has_gene = false;
    let mut gene_code: u8 = 0;
    let mut custom_gene = StrRef::EMPTY;
    let mut has_custom_hgnc = false;
    let mut custom_hgnc = StrRef::EMPTY;
    let mut has_status = false;
    let mut status: u8 = 0;
    let mut status_cc = CustomCc::default();
    let mut has_variant = false;
    let mut variant_ref = StrRef::EMPTY;

    for &comp in comps {
        check_keys(doc, comp, &["code", "valueCodeableConcept"])?;
        let cc_node = doc
            .get_object(comp, "code")
            .ok_or(malformed("component.code is required"))?;
        let vc_node = doc
            .get_object(comp, "valueCodeableConcept")
            .ok_or(malformed("component.valueCodeableConcept is required"))?;

        if check_single_coding_cc(doc, cc_node, LOINC_SYS, "48018-6", Some("Gene studied [ID]"))
            .is_ok()
        {
            if has_gene {
                return Err(malformed("duplicate gene component 48018-6"));
            }
            let g_cc = parse_codeable_concept(doc, vc_node, 1, MAX_CC_SYSTEM_LEN)?;
            if g_cc.coding_len() == 1 {
                let c = g_cc.coding(doc, 0).ok_or(malformed("missing gene coding"))?;
                if c.system != Some(HGNC_SYS) {
                    return Err(malformed("gene coding system must be HGNC"));
                }
                let hgnc_code = c.code.ok_or(malformed("gene coding missing HGNC code"))?;
                if let Some(g_idx) = lookup_gene_by_hgnc(hgnc_code.as_bytes()) {
                    let gs = GENES.get(g_idx as usize).ok_or(malformed("invalid gene index"))?;
                    if let Some(d) = c.display {
                        if d.as_bytes() != gs.symbol {
                            return Err(malformed("gene coding display must match HGNC symbol"));
                        }
                    }
                    if let Some(t) = g_cc.text {
                        if t.as_bytes() != gs.symbol {
                            return Err(malformed("gene text must match HGNC symbol"));
                        }
                    }
                    gene_code = g_idx;
                } else {
                    validate_text(hgnc_code.as_bytes(), MAX_GENE_LEN)?;
                    if let (Some(d), Some(t)) = (c.display, g_cc.text) {
                        if d != t {
                            return Err(malformed("custom gene display and text must match"));
                        }
                    }
                    let sym = c.display.or(g_cc.text).unwrap_or(hgnc_code);
                    validate_text(sym.as_bytes(), MAX_GENE_LEN)?;
                    if lookup_gene(sym.as_bytes()).is_some() {
                        return Err(malformed("built-in gene symbol must use built-in HGNC code"));
                    }
                    gene_code = GENE_ESCAPE;
                    custom_gene = ped.text.push_str(m, sym.as_bytes())?;
                    has_custom_hgnc = true;
                    custom_hgnc = ped.text.push_str(m, hgnc_code.as_bytes())?;
                }
            } else if g_cc.coding_len() == 0 {
                let t = g_cc.text.ok_or(malformed("gene component requires text"))?;
                validate_text(t.as_bytes(), MAX_GENE_LEN)?;
                if let Some(g_idx) = lookup_gene(t.as_bytes()) {
                    gene_code = g_idx;
                } else {
                    gene_code = GENE_ESCAPE;
                    custom_gene = ped.text.push_str(m, t.as_bytes())?;
                }
            } else {
                return Err(malformed("gene component allows at most 1 HGNC coding"));
            }
            has_gene = true;
        } else if check_single_coding_cc(
            doc,
            cc_node,
            LOINC_SYS,
            "53037-8",
            Some("Genetic variation clinical significance [Imp]"),
        )
        .is_ok()
        {
            if has_status {
                return Err(malformed("duplicate clinical significance component 53037-8"));
            }
            let (sc, scc) = parse_variant_status_cc(doc, m, vc_node, ped)?;
            status = sc;
            status_cc = scc;
            has_status = true;
        } else if check_single_coding_cc(
            doc,
            cc_node,
            LOINC_SYS,
            "81252-9",
            Some("Discrete genetic variant"),
        )
        .is_ok()
        {
            if has_variant {
                return Err(malformed("duplicate discrete variant component 81252-9"));
            }
            let v_cc = parse_codeable_concept(doc, vc_node, 0, MAX_VARIANT_LEN)?;
            if v_cc.coding_len() != 0 {
                return Err(malformed("discrete variant component must be text-only"));
            }
            let vt = v_cc.text.ok_or(malformed("discrete variant component requires text"))?;
            validate_text(vt.as_bytes(), MAX_VARIANT_LEN)?;
            variant_ref = ped.text.push_str(m, vt.as_bytes())?;
            has_variant = true;
        } else {
            return Err(malformed("unexpected Observation.component code"));
        }
    }

    if !has_gene || !has_status {
        return Err(malformed("Observation requires both gene (48018-6) and significance (53037-8)"));
    }

    // Validate valueCodeableConcept consistency
    if let Some(val_cc) = doc.get_object(node, "valueCodeableConcept") {
        if status == STATUS_CUSTOM {
            return Err(malformed(
                "Observation.valueCodeableConcept must be omitted for custom variant status escape",
            ));
        }
        let st = VARIANT_STATUSES
            .get(status as usize)
            .ok_or(malformed("invalid variant status"))?;
        let exp_code = core::str::from_utf8(st.present_code).unwrap_or("LA9633-4");
        let exp_disp = core::str::from_utf8(st.present_display).unwrap_or("Present");
        check_single_coding_cc(doc, val_cc, LOINC_SYS, exp_code, Some(exp_disp))?;
    } else if doc.get(node, "valueCodeableConcept").is_some() {
        return Err(malformed("Observation.valueCodeableConcept must be an object"));
    }

    Ok(GeneticVariant {
        gene_code,
        custom_gene,
        has_custom_hgnc,
        custom_hgnc,
        has_variant,
        variant: variant_ref,
        status,
        status_cc,
    })
}

/// Strictly parse `{ "bundle": Shc2GeneticPedigreeBundle, "shlink"?: ShlInput }` into a validated [`Pedigree`].
pub fn parse_pedigree_json<M: Mem>(m: &mut M, input: &[u8]) -> R<Pedigree> {
    let doc = JsonDoc::parse(m, input)?;
    let mut ped = Pedigree::new(m)?;

    let bundle_node = match parse_card_input(&doc, doc.root, m, &mut ped.text, false)? {
        CardInput::BundleOnly(b) => b,
        CardInput::BundleAndShlink(b, shl) => {
            ped.shlink = shl;
            b
        }
        CardInput::ShlinkOnly(_) => {
            return Err(malformed("genetic-pedigree requires bundle"));
        }
    };

    reject_meta_tag(&doc, bundle_node)?;
    check_no_unexpected_primitive_exts(&doc, bundle_node, &[])?;

    let bundle = parse_bundle_envelope(&doc, m, bundle_node, "collection", true, true)?;

    // Classify all Bundle entries strictly
    let mut patient_idx: Option<usize> = None;
    let mut group_idx: Option<usize> = None;
    let mut prac_idx: Option<usize> = None;
    let mut org_idx: Option<usize> = None;
    let mut cond_idxs = [0usize; MAX_CONDITIONS];
    let mut cond_count = 0usize;
    let mut var_idxs = [0usize; MAX_VARIANTS];
    let mut var_count = 0usize;
    let mut fmh_idxs = [0usize; MAX_MEMBERS];
    let mut fmh_count = 0usize;

    for e in bundle.entries() {
        reject_meta_tag(&doc, e.resource)?;
        let rt = doc.str_from_ref(e.resource_type);
        let ei = e.index as usize;
        match rt {
            "Patient" => {
                if patient_idx.is_some() {
                    return Err(malformed("Bundle must contain exactly one Patient"));
                }
                patient_idx = Some(ei);
            }
            "Group" => {
                if group_idx.is_some() {
                    return Err(malformed("Bundle must contain exactly one Group"));
                }
                group_idx = Some(ei);
            }
            "Practitioner" => {
                if prac_idx.is_some() {
                    return Err(malformed("Bundle allows at most one Practitioner"));
                }
                prac_idx = Some(ei);
            }
            "Organization" => {
                if org_idx.is_some() {
                    return Err(malformed("Bundle allows at most one Organization"));
                }
                org_idx = Some(ei);
            }
            "Condition" => {
                if cond_count >= MAX_CONDITIONS {
                    return Err(limit("proband conditions exceeds maximum of 8"));
                }
                put(&mut cond_idxs, cond_count, ei);
                cond_count += 1;
            }
            "Observation" => {
                if var_count >= MAX_VARIANTS {
                    return Err(limit("proband variants exceeds maximum of 4"));
                }
                put(&mut var_idxs, var_count, ei);
                var_count += 1;
            }
            "FamilyMemberHistory" => {
                if fmh_count >= MAX_MEMBERS - 1 {
                    return Err(limit("members array exceeds maximum of 48"));
                }
                put(&mut fmh_idxs, fmh_count, ei);
                fmh_count += 1;
            }
            _ => return Err(malformed("unsupported resourceType in genetic-pedigree Bundle")),
        }
    }

    let pat_i = patient_idx.ok_or(malformed("Bundle requires proband Patient"))?;
    let grp_i = group_idx.ok_or(malformed("Bundle requires pedigree Group"))?;
    let total_members = 1 + fmh_count;

    // 1. Optional Practitioner
    if let Some(pi) = prac_idx {
        let pnode = bundle.entry(pi).ok_or(malformed("missing Practitioner"))?.resource;
        check_domain_resource_closed(&doc, pnode, &["name"], false)?;
        let names = doc
            .get_array(pnode, "name")
            .ok_or(malformed("Practitioner.name is required"))?;
        if names.len() != 1 {
            return Err(malformed("Practitioner.name must have length 1"));
        }
        let n0 = at(names, 0);
        check_keys(&doc, n0, &["text"])?;
        let txt = doc.req_str(n0, "text", MAX_COUNSELOR_LEN)?;
        validate_text(txt.as_bytes(), MAX_COUNSELOR_LEN)?;
        ped.has_counselor = true;
        ped.counselor_name = ped.text.push_str(m, txt.as_bytes())?;
    }

    // 2. Optional Organization
    if let Some(oi) = org_idx {
        let onode = bundle.entry(oi).ok_or(malformed("missing Organization"))?.resource;
        check_domain_resource_closed(&doc, onode, &["name"], false)?;
        let nm = doc.req_str(onode, "name", MAX_CLINIC_LEN)?;
        validate_text(nm.as_bytes(), MAX_CLINIC_LEN)?;
        ped.has_clinic = true;
        ped.clinic_name = ped.text.push_str(m, nm.as_bytes())?;
    }

    // 3. Family Pedigree Group
    {
        let gnode = bundle.entry(grp_i).ok_or(malformed("missing Group"))?.resource;
        check_domain_resource_closed(
            &doc,
            gnode,
            &["extension", "type", "actual", "name", "quantity", "managingEntity", "member"],
            false,
        )?;
        if doc.req_str(gnode, "type", 16)? != "person" {
            return Err(malformed("Group.type must be \"person\""));
        }
        if doc.get_bool(gnode, "actual") != Some(true) {
            return Err(malformed("Group.actual must be true"));
        }
        if doc.req_str(gnode, "name", 64)? != "Family Pedigree" {
            return Err(malformed("Group.name must be \"Family Pedigree\""));
        }
        let q_node = doc.get(gnode, "quantity").ok_or(malformed("Group.quantity is required"))?;
        let qty = doc
            .as_strict_u64(q_node)
            .ok_or(malformed("Group.quantity must be an unsigned integer"))?;
        if qty != total_members as u64 {
            return Err(malformed("Group.quantity must equal total pedigree member count"));
        }

        // Strict Group.member: exactly 1 entry referencing proband Patient (NO FamilyMemberHistory!)
        let gmembers = doc
            .get_array(gnode, "member")
            .ok_or(malformed("Group.member is required"))?;
        if gmembers.len() != 1 {
            return Err(malformed(
                "Group.member must contain exactly 1 entry referencing the proband Patient",
            ));
        }
        let gm0 = at(gmembers, 0);
        check_keys(&doc, gm0, &["entity"])?;
        let ent = doc
            .get_object(gm0, "entity")
            .ok_or(malformed("Group.member.entity is required"))?;
        if resolve_ref_node(&doc, ent, &bundle)? != pat_i {
            return Err(malformed(
                "Group.member.entity must reference the proband Patient (not FamilyMemberHistory)",
            ));
        }

        // Optional managingEntity
        let expected_me = org_idx.or(prac_idx);
        if let Some(me_node) = doc.get_object(gnode, "managingEntity") {
            let target = resolve_ref_node(&doc, me_node, &bundle)?;
            if Some(target) != expected_me {
                return Err(malformed(
                    "Group.managingEntity must reference Organization (or Practitioner when no Organization)",
                ));
            }
        } else if doc.get(gnode, "managingEntity").is_some() {
            return Err(malformed("Group.managingEntity must be an object"));
        } else if org_idx.is_some() {
            return Err(malformed("Group.managingEntity is required when Organization is present"));
        }

        // Strict Group.extension[]
        let gexts = doc
            .get_array(gnode, "extension")
            .ok_or(malformed("Group.extension is required"))?;
        let mut has_rec_date = false;
        let mut has_proband_ext = false;
        let mut has_counselor_ext = false;
        for &ex in gexts {
            let url = doc.get_str(ex, "url").ok_or(malformed("Group.extension missing url"))?;
            let suffix = strip_ext_suffix(url).ok_or(malformed("unauthorized Group.extension"))?;
            match suffix {
                "pedigree-recorded-date" => {
                    if has_rec_date {
                        return Err(malformed("duplicate pedigree-recorded-date extension"));
                    }
                    check_keys(&doc, ex, &["url", "valueDate"])?;
                    let ds = doc.req_str(ex, "valueDate", 16)?;
                    ped.recorded_days = parse_iso_date_str(ds)?;
                    has_rec_date = true;
                }
                "pedigree-proband" => {
                    if has_proband_ext {
                        return Err(malformed("duplicate pedigree-proband extension"));
                    }
                    if parse_ext_ref(&doc, ex, &bundle)? != pat_i {
                        return Err(malformed("pedigree-proband must reference Patient"));
                    }
                    has_proband_ext = true;
                }
                "pedigree-counselor" => {
                    if has_counselor_ext {
                        return Err(malformed("duplicate pedigree-counselor extension"));
                    }
                    let pi = prac_idx
                        .ok_or(malformed("pedigree-counselor requires Practitioner entry"))?;
                    if parse_ext_ref(&doc, ex, &bundle)? != pi {
                        return Err(malformed("pedigree-counselor must reference Practitioner"));
                    }
                    has_counselor_ext = true;
                }
                "pedigree-indication" => {
                    if ped.has_indication {
                        return Err(malformed("duplicate pedigree-indication extension"));
                    }
                    let s = parse_ext_str(&doc, ex, MAX_INDICATION_LEN)?;
                    ped.has_indication = true;
                    ped.indication = ped.text.push_str(m, s.as_bytes())?;
                }
                "pedigree-ancestry-notes" => {
                    if ped.has_ancestry {
                        return Err(malformed("duplicate pedigree-ancestry-notes extension"));
                    }
                    let s = parse_ext_str(&doc, ex, MAX_ANCESTRY_LEN)?;
                    ped.has_ancestry = true;
                    ped.ancestry_notes = ped.text.push_str(m, s.as_bytes())?;
                }
                _ => return Err(malformed("unauthorized extension on Group")),
            }
        }
        ped.has_recorded_date = has_rec_date;
        if !has_proband_ext {
            return Err(malformed("Group requires pedigree-proband extension"));
        }
        if prac_idx.is_some() && !has_counselor_ext {
            return Err(malformed("Group requires pedigree-counselor when Practitioner is present"));
        }
    }

    // Allocate ordered member slots 0..total_members
    let mut slots = [PedigreeMember::default(); MAX_MEMBERS];
    let mut filled = [false; MAX_MEMBERS];

    // 4. Parse Proband Patient -> slots[0]
    {
        let pnode = bundle.entry(pat_i).ok_or(malformed("missing Patient"))?.resource;
        check_domain_resource_closed(
            &doc,
            pnode,
            &["extension", "name", "gender", "birthDate", "deceasedBoolean", "deceasedDateTime"],
            false,
        )?;
        let mut proband = PedigreeMember::default();
        proband.relation = REL_SELF;
        proband.fmh_status = FMH_COMPLETED;

        let pexts = doc
            .get_array(pnode, "extension")
            .ok_or(malformed("Patient.extension is required"))?;
        let mut has_idx = false;
        let mut has_adopted_ext = false;
        let mut has_twin_ext = false;
        let mut has_mono_ext = false;

        for &ex in pexts {
            let url = doc.get_str(ex, "url").ok_or(malformed("Patient.extension missing url"))?;
            let suffix = strip_ext_suffix(url).ok_or(malformed("unauthorized Patient.extension"))?;
            match suffix {
                "pedigree-member-index" => {
                    if has_idx {
                        return Err(malformed("duplicate pedigree-member-index"));
                    }
                    if parse_ext_int_u8(&doc, ex, 0, 0)? != 0 {
                        return Err(malformed("Patient pedigree-member-index must be 0"));
                    }
                    has_idx = true;
                }
                "pedigree-mother-index" => {
                    if proband.has_mother {
                        return Err(malformed("duplicate pedigree-mother-index"));
                    }
                    proband.has_mother = true;
                    proband.mother_index = parse_ext_int_u8(&doc, ex, 0, (MAX_MEMBERS - 1) as u64)?;
                }
                "pedigree-father-index" => {
                    if proband.has_father {
                        return Err(malformed("duplicate pedigree-father-index"));
                    }
                    proband.has_father = true;
                    proband.father_index = parse_ext_int_u8(&doc, ex, 0, (MAX_MEMBERS - 1) as u64)?;
                }
                "pedigree-adopted" => {
                    if has_adopted_ext {
                        return Err(malformed("duplicate pedigree-adopted"));
                    }
                    proband.adopted = parse_ext_bool(&doc, ex)?;
                    has_adopted_ext = true;
                }
                "pedigree-twin-group" => {
                    if has_twin_ext {
                        return Err(malformed("duplicate pedigree-twin-group"));
                    }
                    proband.twin_group = parse_ext_int_u8(&doc, ex, 1, 7)?;
                    has_twin_ext = true;
                }
                "pedigree-monozygotic" => {
                    if has_mono_ext {
                        return Err(malformed("duplicate pedigree-monozygotic"));
                    }
                    proband.monozygotic = parse_ext_bool(&doc, ex)?;
                    has_mono_ext = true;
                }
                "pedigree-consanguineous-partner-index" => {
                    if proband.has_consang {
                        return Err(malformed("duplicate pedigree-consanguineous-partner-index"));
                    }
                    proband.has_consang = true;
                    proband.consang_partner_index =
                        parse_ext_int_u8(&doc, ex, 0, (MAX_MEMBERS - 1) as u64)?;
                }
                "pedigree-member-id" => {
                    if proband.has_id {
                        return Err(malformed("duplicate pedigree-member-id"));
                    }
                    let s = parse_ext_str(&doc, ex, MAX_MEMBER_ID_LEN)?;
                    proband.has_id = true;
                    proband.id = ped.text.push_str(m, s.as_bytes())?;
                }
                "pedigree-display-label" => {
                    if proband.has_display_label {
                        return Err(malformed("duplicate pedigree-display-label"));
                    }
                    let s = parse_ext_str(&doc, ex, MAX_DISPLAY_LABEL_LEN)?;
                    proband.has_display_label = true;
                    proband.display_label = ped.text.push_str(m, s.as_bytes())?;
                }
                "pedigree-age-years" => {
                    if proband.has_age_years {
                        return Err(malformed("duplicate pedigree-age-years"));
                    }
                    check_keys(&doc, ex, &["url", "valueQuantity"])?;
                    let qn = doc
                        .get_object(ex, "valueQuantity")
                        .ok_or(malformed("pedigree-age-years requires valueQuantity"))?;
                    proband.has_age_years = true;
                    proband.age_years = parse_age_quantity_node(&doc, qn)?;
                }
                _ => return Err(malformed("unauthorized extension on Patient")),
            }
        }
        if !has_idx {
            return Err(malformed("Patient requires pedigree-member-index extension"));
        }

        if let Some(names_node) = doc.get(pnode, "name") {
            let names = doc
                .as_array(names_node)
                .ok_or(malformed("Patient.name must be an array"))?;
            if names.len() != 1 {
                return Err(malformed("Patient.name must have length 1"));
            }
            let n0 = at(names, 0);
            check_keys(&doc, n0, &["family", "given"])?;
            if let Some(fam) = doc.opt_str(n0, "family", MAX_FAMILY_LEN)? {
                validate_text(fam.as_bytes(), MAX_FAMILY_LEN)?;
                proband.has_family = true;
                proband.family = ped.text.push_str(m, fam.as_bytes())?;
            }
            if let Some(g_node) = doc.get(n0, "given") {
                let g_arr = doc
                    .as_array(g_node)
                    .ok_or(malformed("Patient.name.given must be an array"))?;
                if g_arr.is_empty() {
                    return Err(malformed("Patient.name.given must not be empty"));
                }
                if g_arr.len() > MAX_GIVEN {
                    return Err(limit("Patient.name.given exceeds maximum of 4"));
                }
                let mut gi = 0usize;
                while gi < g_arr.len() {
                    let gs = doc
                        .as_str(at(g_arr, gi))
                        .ok_or(malformed("Patient.name.given entries must be strings"))?;
                    validate_text(gs.as_bytes(), MAX_GIVEN_LEN)?;
                    let gref = ped.text.push_str(m, gs.as_bytes())?;
                    put(&mut proband.given, gi, gref);
                    gi += 1;
                }
                proband.given_len = g_arr.len() as u8;
            }
            if !proband.has_family && proband.given_len == 0 {
                return Err(malformed("Patient.name requires family and/or given"));
            }
        }

        let gender_s = doc.req_str(pnode, "gender", 16)?;
        proband.sex = lookup_sex(gender_s.as_bytes()).ok_or(malformed("invalid Patient.gender"))?;

        if let Some(bd) = doc.opt_str(pnode, "birthDate", 16)? {
            proband.has_birth_year = true;
            proband.birth_year = parse_year_str(bd)?;
        }

        let has_dec_bool = doc.get(pnode, "deceasedBoolean").is_some();
        let has_dec_dt = doc.get(pnode, "deceasedDateTime").is_some();
        if has_dec_bool && has_dec_dt {
            return Err(malformed("Patient cannot have both deceasedBoolean and deceasedDateTime"));
        }
        if has_dec_bool {
            let db = doc
                .get_bool(pnode, "deceasedBoolean")
                .ok_or(malformed("Patient.deceasedBoolean must be a boolean"))?;
            proband.vital_status = if db { VITAL_DECEASED } else { VITAL_LIVING };
        } else if let Some(ddt) = doc.opt_str(pnode, "deceasedDateTime", 16)? {
            proband.vital_status = VITAL_DECEASED;
            proband.has_deceased_year = true;
            proband.deceased_year = parse_year_str(ddt)?;
        } else {
            proband.vital_status = VITAL_UNKNOWN;
        }

        // Proband Conditions
        let mut ci = 0usize;
        while ci < cond_count {
            let c_ei = at(&cond_idxs, ci);
            let cnode = bundle.entry(c_ei).ok_or(malformed("missing Condition"))?.resource;
            let cond = parse_proband_condition(&doc, m, cnode, &bundle, pat_i, &mut ped)?;
            put(&mut proband.conds, ci, cond);
            ci += 1;
        }
        proband.cond_len = cond_count as u8;

        // Proband Variants
        let mut vi = 0usize;
        while vi < var_count {
            let v_ei = at(&var_idxs, vi);
            let vnode = bundle.entry(v_ei).ok_or(malformed("missing Observation"))?.resource;
            let var = parse_proband_variant(&doc, m, vnode, &bundle, pat_i, prac_idx, &mut ped)?;
            put(&mut proband.vars, vi, var);
            vi += 1;
        }
        proband.var_len = var_count as u8;

        put(&mut slots, 0, proband);
        put(&mut filled, 0, true);
    }

    // 5. Parse Non-Proband FamilyMemberHistory entries -> slots[1..total_members]
    let mut fi = 0usize;
    while fi < fmh_count {
        let f_ei = at(&fmh_idxs, fi);
        let fnode = bundle
            .entry(f_ei)
            .ok_or(malformed("missing FamilyMemberHistory"))?
            .resource;
        check_domain_resource_closed(
            &doc,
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
            false,
        )?;

        let mut mem = PedigreeMember::default();

        // status (excludes entered-in-error!)
        let st_str = doc.req_str(fnode, "status", 24)?;
        mem.fmh_status = lookup_fmh_status(st_str.as_bytes())
            .ok_or(malformed("invalid or disallowed FamilyMemberHistory.status"))?;

        // patient ref
        let pat_ref = doc
            .get_object(fnode, "patient")
            .ok_or(malformed("FamilyMemberHistory.patient is required"))?;
        if resolve_ref_node(&doc, pat_ref, &bundle)? != pat_i {
            return Err(malformed("FamilyMemberHistory.patient must reference proband Patient"));
        }

        // date (optional, must match Group pedigree-recorded-date presence & value)
        if let Some(date_str) = doc.opt_str(fnode, "date", 16)? {
            if !ped.has_recorded_date {
                return Err(malformed("FamilyMemberHistory.date present without pedigree recordedDate"));
            }
            if parse_iso_date_str(date_str)? != ped.recorded_days {
                return Err(malformed("FamilyMemberHistory.date must match pedigree recordedDate"));
            }
        } else if ped.has_recorded_date {
            return Err(malformed("FamilyMemberHistory.date is required when pedigree has recordedDate"));
        }

        // relationship
        let rel_node = doc
            .get_object(fnode, "relationship")
            .ok_or(malformed("FamilyMemberHistory.relationship is required"))?;
        let (rel_code, rel_cc) = parse_relation_cc(&doc, m, rel_node, &mut ped)?;
        mem.relation = rel_code;
        mem.relation_cc = rel_cc;

        // sex
        let sex_node = doc
            .get_object(fnode, "sex")
            .ok_or(malformed("FamilyMemberHistory.sex is required"))?;
        let sex_cc = parse_codeable_concept(&doc, sex_node, 1, 64)?;
        if sex_cc.text.is_some() || sex_cc.coding_len() != 1 {
            return Err(malformed("FamilyMemberHistory.sex must have 1 administrative-gender coding"));
        }
        let sc = sex_cc.coding(&doc, 0).ok_or(malformed("missing sex coding"))?;
        if sc.system != Some(GENDER_SYS) {
            return Err(malformed("FamilyMemberHistory.sex system must be administrative-gender"));
        }
        let sex_code_str = sc.code.ok_or(malformed("FamilyMemberHistory.sex missing code"))?;
        let sex_idx =
            lookup_sex(sex_code_str.as_bytes()).ok_or(malformed("invalid FamilyMemberHistory.sex"))?;
        if let Some(d) = sc.display {
            if SEX_DISPLAYS.get(sex_idx as usize).copied() != Some(d.as_bytes()) {
                return Err(malformed("unexpected FamilyMemberHistory.sex display"));
            }
        }
        mem.sex = sex_idx;

        // bornString
        if let Some(bs) = doc.opt_str(fnode, "bornString", 16)? {
            mem.has_birth_year = true;
            mem.birth_year = parse_year_str(bs)?;
        }

        // Extensions on FamilyMemberHistory
        let fexts = doc
            .get_array(fnode, "extension")
            .ok_or(malformed("FamilyMemberHistory.extension is required"))?;
        let mut member_idx_opt: Option<usize> = None;
        let mut has_adopted_ext = false;
        let mut has_twin_ext = false;
        let mut has_mono_ext = false;
        let mut has_age_ext = false;
        let mut age_ext_val: u8 = 0;
        let mut has_dec_yr_ext = false;
        let mut dec_yr_ext_val: u16 = 0;

        for &ex in fexts {
            let url = doc
                .get_str(ex, "url")
                .ok_or(malformed("FamilyMemberHistory.extension missing url"))?;
            let suffix =
                strip_ext_suffix(url).ok_or(malformed("unauthorized FamilyMemberHistory.extension"))?;
            match suffix {
                "pedigree-member-index" => {
                    if member_idx_opt.is_some() {
                        return Err(malformed("duplicate pedigree-member-index"));
                    }
                    let idx = parse_ext_int_u8(&doc, ex, 1, (total_members - 1) as u64)? as usize;
                    if at(&filled, idx) {
                        return Err(malformed("duplicate pedigree-member-index across members"));
                    }
                    member_idx_opt = Some(idx);
                }
                "pedigree-mother-index" => {
                    if mem.has_mother {
                        return Err(malformed("duplicate pedigree-mother-index"));
                    }
                    mem.has_mother = true;
                    mem.mother_index = parse_ext_int_u8(&doc, ex, 0, (MAX_MEMBERS - 1) as u64)?;
                }
                "pedigree-father-index" => {
                    if mem.has_father {
                        return Err(malformed("duplicate pedigree-father-index"));
                    }
                    mem.has_father = true;
                    mem.father_index = parse_ext_int_u8(&doc, ex, 0, (MAX_MEMBERS - 1) as u64)?;
                }
                "pedigree-adopted" => {
                    if has_adopted_ext {
                        return Err(malformed("duplicate pedigree-adopted"));
                    }
                    mem.adopted = parse_ext_bool(&doc, ex)?;
                    has_adopted_ext = true;
                }
                "pedigree-twin-group" => {
                    if has_twin_ext {
                        return Err(malformed("duplicate pedigree-twin-group"));
                    }
                    mem.twin_group = parse_ext_int_u8(&doc, ex, 1, 7)?;
                    has_twin_ext = true;
                }
                "pedigree-monozygotic" => {
                    if has_mono_ext {
                        return Err(malformed("duplicate pedigree-monozygotic"));
                    }
                    mem.monozygotic = parse_ext_bool(&doc, ex)?;
                    has_mono_ext = true;
                }
                "pedigree-consanguineous-partner-index" => {
                    if mem.has_consang {
                        return Err(malformed("duplicate pedigree-consanguineous-partner-index"));
                    }
                    mem.has_consang = true;
                    mem.consang_partner_index =
                        parse_ext_int_u8(&doc, ex, 0, (MAX_MEMBERS - 1) as u64)?;
                }
                "pedigree-member-id" => {
                    if mem.has_id {
                        return Err(malformed("duplicate pedigree-member-id"));
                    }
                    let s = parse_ext_str(&doc, ex, MAX_MEMBER_ID_LEN)?;
                    mem.has_id = true;
                    mem.id = ped.text.push_str(m, s.as_bytes())?;
                }
                "pedigree-display-label" => {
                    if mem.has_display_label {
                        return Err(malformed("duplicate pedigree-display-label"));
                    }
                    let s = parse_ext_str(&doc, ex, MAX_DISPLAY_LABEL_LEN)?;
                    mem.has_display_label = true;
                    mem.display_label = ped.text.push_str(m, s.as_bytes())?;
                }
                "pedigree-person-family" => {
                    if mem.has_family {
                        return Err(malformed("duplicate pedigree-person-family"));
                    }
                    let s = parse_ext_str(&doc, ex, MAX_FAMILY_LEN)?;
                    mem.has_family = true;
                    mem.family = ped.text.push_str(m, s.as_bytes())?;
                }
                "pedigree-person-given" => {
                    if mem.given_len as usize >= MAX_GIVEN {
                        return Err(limit("pedigree-person-given exceeds maximum of 4"));
                    }
                    let s = parse_ext_str(&doc, ex, MAX_GIVEN_LEN)?;
                    let gref = ped.text.push_str(m, s.as_bytes())?;
                    put(&mut mem.given, mem.given_len as usize, gref);
                    mem.given_len += 1;
                }
                "pedigree-age-years" => {
                    if has_age_ext {
                        return Err(malformed("duplicate pedigree-age-years"));
                    }
                    check_keys(&doc, ex, &["url", "valueQuantity"])?;
                    let qn = doc
                        .get_object(ex, "valueQuantity")
                        .ok_or(malformed("pedigree-age-years requires valueQuantity"))?;
                    age_ext_val = parse_age_quantity_node(&doc, qn)?;
                    has_age_ext = true;
                }
                "pedigree-deceased-year" => {
                    if has_dec_yr_ext {
                        return Err(malformed("duplicate pedigree-deceased-year"));
                    }
                    dec_yr_ext_val =
                        parse_ext_int_u16(&doc, ex, MIN_YEAR as u64, MAX_YEAR as u64)?;
                    has_dec_yr_ext = true;
                }
                "pedigree-genetic-variant" => {
                    if mem.var_len as usize >= MAX_VARIANTS {
                        return Err(limit("member variants exceeds maximum of 4"));
                    }
                    let var = parse_fmh_variant_ext(&doc, m, ex, &mut ped)?;
                    put(&mut mem.vars, mem.var_len as usize, var);
                    mem.var_len += 1;
                }
                _ => return Err(malformed("unauthorized extension on FamilyMemberHistory")),
            }
        }
        let member_idx =
            member_idx_opt.ok_or(malformed("FamilyMemberHistory requires pedigree-member-index"))?;

        // Enforce FHIR R4 fhs-1 (`age.empty() or born.empty()`) and vital status / age rules
        let has_age_age = doc.get(fnode, "ageAge").is_some();
        if mem.has_birth_year && has_age_age {
            return Err(malformed("FHIR R4 fhs-1 violation: FamilyMemberHistory cannot have both bornString and ageAge"));
        }
        if has_age_age && has_age_ext {
            return Err(malformed("FamilyMemberHistory cannot have both ageAge and pedigree-age-years"));
        }

        let has_dec_bool = doc.get(fnode, "deceasedBoolean").is_some();
        let has_dec_age = doc.get(fnode, "deceasedAge").is_some();
        let has_dec_date = doc.get(fnode, "deceasedDate").is_some();
        let dec_count = (has_dec_bool as u8) + (has_dec_age as u8) + (has_dec_date as u8);
        if dec_count > 1 {
            return Err(malformed("FamilyMemberHistory allows at most one deceased[x] choice"));
        }

        if has_dec_bool {
            let db = doc
                .get_bool(fnode, "deceasedBoolean")
                .ok_or(malformed("FamilyMemberHistory.deceasedBoolean must be a boolean"))?;
            if !db {
                // Living
                mem.vital_status = VITAL_LIVING;
                if has_dec_yr_ext {
                    return Err(malformed("pedigree-deceased-year not allowed for living member"));
                }
                if has_age_age {
                    let an = doc.get_object(fnode, "ageAge").ok_or(malformed("ageAge must be object"))?;
                    mem.has_age_years = true;
                    mem.age_years = parse_age_quantity_node(&doc, an)?;
                } else if has_age_ext {
                    if !mem.has_birth_year {
                        return Err(malformed(
                            "pedigree-age-years on FamilyMemberHistory requires bornString (otherwise use ageAge)",
                        ));
                    }
                    mem.has_age_years = true;
                    mem.age_years = age_ext_val;
                }
            } else {
                // Deceased (boolean true only)
                mem.vital_status = VITAL_DECEASED;
                if has_age_age || has_age_ext || has_dec_yr_ext {
                    return Err(malformed(
                        "deceasedBoolean=true cannot be combined with ageAge, pedigree-age-years, or pedigree-deceased-year",
                    ));
                }
            }
        } else if has_dec_age {
            mem.vital_status = VITAL_DECEASED;
            if has_age_age || has_age_ext {
                return Err(malformed("deceasedAge cannot be combined with ageAge or pedigree-age-years"));
            }
            let dn = doc
                .get_object(fnode, "deceasedAge")
                .ok_or(malformed("deceasedAge must be an object"))?;
            mem.has_age_years = true;
            mem.age_years = parse_age_quantity_node(&doc, dn)?;
            if has_dec_yr_ext {
                mem.has_deceased_year = true;
                mem.deceased_year = dec_yr_ext_val;
            }
        } else if has_dec_date {
            mem.vital_status = VITAL_DECEASED;
            if has_age_age || has_age_ext || has_dec_yr_ext {
                return Err(malformed(
                    "deceasedDate cannot be combined with ageAge, pedigree-age-years, or pedigree-deceased-year",
                ));
            }
            let dds = doc.req_str(fnode, "deceasedDate", 16)?;
            mem.has_deceased_year = true;
            mem.deceased_year = parse_year_str(dds)?;
        } else {
            // Unknown vital status
            mem.vital_status = VITAL_UNKNOWN;
            if has_dec_yr_ext {
                return Err(malformed("pedigree-deceased-year requires deceasedAge"));
            }
            if has_age_age {
                let an = doc.get_object(fnode, "ageAge").ok_or(malformed("ageAge must be object"))?;
                mem.has_age_years = true;
                mem.age_years = parse_age_quantity_node(&doc, an)?;
            } else if has_age_ext {
                if !mem.has_birth_year {
                    return Err(malformed(
                        "pedigree-age-years on FamilyMemberHistory requires bornString (otherwise use ageAge)",
                    ));
                }
                mem.has_age_years = true;
                mem.age_years = age_ext_val;
            }
        }

        // Validate optional name consistency
        if let Some(name_str) = doc.opt_str(fnode, "name", 256)? {
            validate_text(name_str.as_bytes(), 256)?;
            if mem.has_display_label {
                if name_str.as_bytes() != ped.text.slice_ref(mem.display_label) {
                    return Err(malformed("FamilyMemberHistory.name must match pedigree-display-label"));
                }
            } else if mem.has_family || mem.given_len > 0 {
                let mut expected_name = Buf::new(m, 128)?;
                format_member_name_raw(m, &mut expected_name, &ped.text, &mem);
                if expected_name.oom || name_str.as_bytes() != expected_name.as_slice() {
                    return Err(malformed(
                        "FamilyMemberHistory.name must match pedigree-person-given + pedigree-person-family",
                    ));
                }
            } else {
                validate_text(name_str.as_bytes(), MAX_DISPLAY_LABEL_LEN)?;
                mem.has_display_label = true;
                mem.display_label = ped.text.push_str(m, name_str.as_bytes())?;
            }
        }

        // Validate optional note[] (only deterministic genetic finding notes matching variants)
        if let Some(note_node) = doc.get(fnode, "note") {
            let notes = doc
                .as_array(note_node)
                .ok_or(malformed("FamilyMemberHistory.note must be an array"))?;
            if notes.len() != mem.var_len as usize {
                return Err(malformed(
                    "FamilyMemberHistory.note must correspond 1-to-1 with pedigree-genetic-variant extensions",
                ));
            }
            let mut ni = 0usize;
            while ni < notes.len() {
                let nn = at(notes, ni);
                check_keys(&doc, nn, &["text"])?;
                let nt = doc.req_str(nn, "text", 512)?;
                let var = mem.vars.get(ni).ok_or(malformed("variant index out of bounds"))?;
                let mut exp = Buf::new(m, 128)?;
                format_variant_note_raw(m, &mut exp, &ped.text, &ped.codings, var);
                if exp.oom || nt.as_bytes() != exp.as_slice() {
                    return Err(malformed(
                        "FamilyMemberHistory.note text must match pedigree-genetic-variant finding",
                    ));
                }
                ni += 1;
            }
        }

        // Parse optional condition[]
        if let Some(cond_node) = doc.get(fnode, "condition") {
            let conds = doc
                .as_array(cond_node)
                .ok_or(malformed("FamilyMemberHistory.condition must be an array"))?;
            if conds.is_empty() {
                return Err(malformed("FamilyMemberHistory.condition must not be empty"));
            }
            if conds.len() > MAX_CONDITIONS {
                return Err(limit("member conditions exceeds maximum of 8"));
            }
            let mut ci = 0usize;
            while ci < conds.len() {
                let cn = at(conds, ci);
                check_keys(&doc, cn, &["code", "contributedToDeath", "onsetAge"])?;
                let code_node = doc
                    .get_object(cn, "code")
                    .ok_or(malformed("FamilyMemberHistory.condition.code is required"))?;
                let (condition, condition_cc, has_custom_label, custom_label) =
                    parse_condition_code(&doc, m, code_node, &mut ped)?;
                let contributed = if let Some(ctd_node) = doc.get(cn, "contributedToDeath") {
                    doc.as_bool(ctd_node)
                        .ok_or(malformed("contributedToDeath must be a boolean"))?
                } else {
                    false
                };
                let (has_onset_age, onset_age) = if let Some(oa) = doc.get_object(cn, "onsetAge") {
                    (true, parse_age_quantity_node(&doc, oa)?)
                } else if doc.get(cn, "onsetAge").is_some() {
                    return Err(malformed("condition.onsetAge must be an object"));
                } else {
                    (false, 0)
                };
                put(
                    &mut mem.conds,
                    ci,
                    PedigreeCondition {
                        condition,
                        condition_cc,
                        has_custom_label,
                        custom_label,
                        has_onset_age,
                        onset_age,
                        contributed_to_death: contributed,
                        clinical_status: COND_CLIN_ACTIVE,
                    },
                );
                ci += 1;
            }
            mem.cond_len = conds.len() as u8;
        }

        put(&mut slots, member_idx, mem);
        put(&mut filled, member_idx, true);
        fi += 1;
    }

    // Assemble ordered members array
    let mut mi = 0usize;
    while mi < total_members {
        if !at(&filled, mi) {
            return Err(malformed("non-contiguous pedigree-member-index values"));
        }
        ped.members.push(m, at(&slots, mi))?;
        mi += 1;
    }

    ped.validate()?;
    Ok(ped)
}
