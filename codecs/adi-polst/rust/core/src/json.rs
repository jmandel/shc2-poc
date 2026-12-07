//! Strict Full FHIR Lockdown closed FHIR R4 `Bundle` parser for `adi-polst`
//! (derived from HL7 PACIO ADI 2.0.0-ballot, US Core 8.0.0, & National POLST).
//!
//! Accepts ONLY the canonical CODEC-ABI v0.2 card contents envelope:
//! `{ "bundle": Shc2AdiPolstBundle, "shlink"?: ShlInput }`.

use crate::model::*;
use shc2_codec_kit::fhir_bundle::{
    check_domain_resource_closed, check_generated_narrative, check_keys,
    check_no_unexpected_primitive_exts, parse_bundle_envelope, parse_card_input,
    parse_codeable_concept, parse_coding, parse_human_name, parse_identifier, parse_reference,
    CardInput, JsonDoc, NodeId, ParsedBundle, ParsedCodeableConcept,
};
use shc2_codec_kit::{limit, malformed, Buf, Mem, StrRef, R};

const LOINC: &str = "http://loinc.org";
const SCT: &str = "http://snomed.info/sct";
const V3_ROLE: &str = "http://terminology.hl7.org/CodeSystem/v3-RoleCode";
const V3_NULL: &str = "http://terminology.hl7.org/CodeSystem/v3-NullFlavor";
const V3_DOC_COMP: &str = "http://terminology.hl7.org/CodeSystem/v3-DocumentCompletion";
const V3_DATA_OP: &str = "http://terminology.hl7.org/CodeSystem/v3-DataOperation";
const CONSENT_SCOPE: &str = "http://terminology.hl7.org/CodeSystem/consentscope";
const PROV_PART_TYPE: &str = "http://terminology.hl7.org/CodeSystem/provenance-participant-type";
const V2_0360: &str = "http://terminology.hl7.org/CodeSystem/v2-0360";
const ASTM_SIG: &str = "urn:iso-astm:E1762-95:2013";
const US_NPI: &str = "http://hl7.org/fhir/sid/us-npi";

fn push_validated<M: Mem>(m: &mut M, pool: &mut Buf, s: &str, max_len: usize) -> R<StrRef> {
    validate_text(s.as_bytes(), max_len)?;
    pool.push_str(m, s.as_bytes())
}

fn check_no_meta_tag(doc: &JsonDoc, res_node: NodeId) -> R<()> {
    if let Some(meta) = doc.get_object(res_node, "meta") {
        if doc.get(meta, "tag").is_some() {
            return Err(malformed("meta.tag is not allowed in adi-polst"));
        }
    }
    Ok(())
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

fn store_custom_cc<M: Mem>(
    doc: &JsonDoc,
    m: &mut M,
    model: &mut AdiPolstModel,
    cc: &ParsedCodeableConcept<'_>,
) -> R<CustomCc> {
    let n = cc.coding_len();
    if n > MAX_CC_CODINGS || (n == 0 && cc.text.is_none()) {
        return Err(malformed("invalid CodeableConcept"));
    }
    if model.codings.n > u16::MAX as usize {
        return Err(limit("too many codings in card"));
    }
    let coding_start = model.codings.n as u16;
    for i in 0..n {
        let c = cc.coding(doc, i).ok_or(malformed("missing coding"))?;
        let (has_system, system) = if let Some(s) = c.system {
            (true, push_validated(m, &mut model.pool, s, MAX_CC_SYSTEM_LEN)?)
        } else {
            (false, StrRef::EMPTY)
        };
        let (has_code, code) = if let Some(s) = c.code {
            (true, push_validated(m, &mut model.pool, s, MAX_CC_CODE_LEN)?)
        } else {
            (false, StrRef::EMPTY)
        };
        let (has_display, display) = if let Some(s) = c.display {
            (true, push_validated(m, &mut model.pool, s, MAX_CC_DISPLAY_LEN)?)
        } else {
            (false, StrRef::EMPTY)
        };
        if !has_system && !has_code && !has_display {
            return Err(malformed("empty Coding"));
        }
        model.codings.push(
            m,
            Coding { has_system, system, has_code, code, has_display, display },
        )?;
    }
    let (has_text, text) = if let Some(t) = cc.text {
        (true, push_validated(m, &mut model.pool, t, MAX_CC_TEXT_LEN)?)
    } else {
        (false, StrRef::EMPTY)
    };
    Ok(CustomCc { coding_start, coding_len: n as u8, has_text, text })
}

fn parse_enclosed_precondition_ext<M: Mem>(
    doc: &JsonDoc,
    m: &mut M,
    model: &mut AdiPolstModel,
    parent_node: NodeId,
) -> R<(bool, CustomCc)> {
    let Some(ext_node) = doc.get(parent_node, "extension") else {
        return Ok((false, CustomCc::default()));
    };
    let exts = doc
        .as_array(ext_node)
        .ok_or(malformed("extension must be an array"))?;
    if exts.len() != 1 {
        return Err(malformed("expected at most one adi-enclosedPrecondition-extension"));
    }
    let e0 = *exts.first().ok_or(malformed("missing extension[0]"))?;
    check_keys(doc, e0, &["url", "valueCodeableConcept"])?;
    if doc.get_str(e0, "url") != Some(PACIO_ENCLOSED_PRECONDITION_EXT) {
        return Err(malformed("unexpected extension URL (only adi-enclosedPrecondition-extension allowed)"));
    }
    let vcc_n = doc
        .get(e0, "valueCodeableConcept")
        .ok_or(malformed("adi-enclosedPrecondition-extension requires valueCodeableConcept"))?;
    let vcc = parse_codeable_concept(doc, vcc_n, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    let stored = store_custom_cc(doc, m, model, &vcc)?;
    Ok((true, stored))
}

fn resolve_ref_exact(doc: &JsonDoc, bdl: &ParsedBundle, ref_node: NodeId, expected_idx: usize) -> R<()> {
    let ref_str = parse_reference(doc, ref_node)?;
    let resolved = bdl.resolve_ref(doc, ref_str).ok_or(malformed("dangling FHIR reference"))?;
    if resolved != expected_idx {
        return Err(malformed("FHIR reference points to unexpected resource"));
    }
    Ok(())
}

fn parse_date_or_instant_days(s: &str) -> R<u32> {
    let b = s.as_bytes();
    if b.len() == 10 {
        parse_iso_date(b)
    } else {
        parse_fhir_instant_days(b)
    }
}

fn parse_document_type<M: Mem>(
    doc: &JsonDoc,
    m: &mut M,
    model: &mut AdiPolstModel,
    type_node: NodeId,
    title: &str,
) -> R<()> {
    let cc = parse_codeable_concept(doc, type_node, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    let n = cc.coding_len();
    if n == 1 && cc.text.is_none() {
        if let Some(c0) = cc.coding(doc, 0) {
            if c0.system == Some(LOINC) && c0.code == Some("100821-8") {
                if c0.display.is_none()
                    || c0.display == Some("National POLST form: portable medical order panel")
                {
                    if title == "Portable Medical Orders (POLST)" {
                        model.document_type = DOC_POLST;
                        return Ok(());
                    }
                }
            }
            if c0.system == Some(LOINC) && c0.code == Some("42348-3") {
                if c0.display.is_none() || c0.display == Some("Advance Healthcare Directives") {
                    if title == "Advance Healthcare Directive" {
                        model.document_type = DOC_ADVANCE_DIRECTIVE;
                        return Ok(());
                    }
                }
            }
        }
    } else if n == 2
        && cc_has_coding(doc, &cc, LOINC, "100821-8")
        && cc_has_coding(doc, &cc, LOINC, "42348-3")
        && (cc.text.is_none()
            || cc.text == Some("Advance Directive and Portable Medical Orders (POLST)"))
        && title == "Advance Healthcare Directive and Portable Medical Orders (POLST)"
    {
        model.document_type = DOC_COMBINED;
        return Ok(());
    }
    model.document_type = DOC_CUSTOM;
    model.document_type_cc = store_custom_cc(doc, m, model, &cc)?;
    Ok(())
}

fn parse_proxy_relationship<M: Mem>(
    doc: &JsonDoc,
    m: &mut M,
    model: &mut AdiPolstModel,
    rel_node: NodeId,
) -> R<(u8, CustomCc)> {
    let cc = parse_codeable_concept(doc, rel_node, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    if cc.coding_len() == 1 && cc.text.is_none() {
        if let Some(c0) = cc.coding(doc, 0) {
            let builtin = match (c0.system, c0.code) {
                (Some(V3_ROLE), Some("SPS")) => Some((REL_SPOUSE, "spouse")),
                (Some(V3_ROLE), Some("CHILD")) => Some((REL_CHILD, "child")),
                (Some(V3_ROLE), Some("PRN")) => Some((REL_PARENT, "parent")),
                (Some(V3_ROLE), Some("SIB")) => Some((REL_SIBLING, "sibling")),
                (Some(V3_ROLE), Some("DOMPART")) => Some((REL_DOMESTIC_PARTNER, "domestic partner")),
                (Some(V3_ROLE), Some("FRND")) => Some((REL_FRIEND, "unrelated friend")),
                (Some(V3_ROLE), Some("POWATT")) => Some((REL_ATTORNEY, "power of attorney")),
                (Some(V3_ROLE), Some("GUARD")) => Some((REL_GUARDIAN, "guardian")),
                (Some(V3_NULL), Some("OTH")) => Some((REL_OTHER, "other")),
                _ => None,
            };
            if let Some((code, expected_disp)) = builtin {
                if c0.display.is_none() || c0.display == Some(expected_disp) {
                    return Ok((code, CustomCc::default()));
                }
            }
        }
    }
    let custom = store_custom_cc(doc, m, model, &cc)?;
    Ok((REL_CUSTOM, custom))
}

fn parse_proxy_scope<M: Mem>(
    doc: &JsonDoc,
    m: &mut M,
    model: &mut AdiPolstModel,
    role_node: NodeId,
) -> R<(u8, CustomCc)> {
    let cc = parse_codeable_concept(doc, role_node, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    if cc.coding_len() == 1 {
        if let Some(c0) = cc.coding(doc, 0) {
            if c0.system == Some(V3_ROLE)
                && c0.code == Some("HPOWATT")
                && (c0.display.is_none() || c0.display == Some("healthcare power of attorney"))
            {
                match cc.text {
                    Some("Full healthcare authority") => return Ok((SCOPE_FULL, CustomCc::default())),
                    Some("End-of-life decisions only") => return Ok((SCOPE_EOL, CustomCc::default())),
                    Some("Full healthcare including mental health") => {
                        return Ok((SCOPE_MENTAL_HEALTH, CustomCc::default()));
                    }
                    _ => {}
                }
            }
        }
    }
    let custom = store_custom_cc(doc, m, model, &cc)?;
    Ok((SCOPE_CUSTOM, custom))
}

fn parse_detail_order<M: Mem>(
    doc: &JsonDoc,
    m: &mut M,
    model: &mut AdiPolstModel,
    sr_node: NodeId,
    dnp_opt: Option<bool>,
    kw1: (&str, u8, bool),
    kw2: (&str, u8, bool),
    kw3: (&str, u8, bool),
    custom_code: u8,
) -> R<(u8, CustomCc)> {
    let od_arr = doc
        .get_array(sr_node, "orderDetail")
        .ok_or(malformed("POLST detail ServiceRequest requires orderDetail"))?;
    if od_arr.len() != 1 {
        return Err(malformed("ServiceRequest.orderDetail must have length 1"));
    }
    let od_node = *od_arr.first().ok_or(malformed("missing orderDetail[0]"))?;
    let cc = parse_codeable_concept(doc, od_node, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    if let Some(dnp) = dnp_opt {
        if cc.coding_len() == 0 {
            if let Some(txt) = cc.text {
                if txt == kw1.0 && dnp == kw1.2 {
                    return Ok((kw1.1, CustomCc::default()));
                }
                if txt == kw2.0 && dnp == kw2.2 {
                    return Ok((kw2.1, CustomCc::default()));
                }
                if txt == kw3.0 && dnp == kw3.2 {
                    return Ok((kw3.1, CustomCc::default()));
                }
            }
        }
        return Err(malformed("ServiceRequest.doNotPerform does not match built-in orderDetail"));
    }
    let custom = store_custom_cc(doc, m, model, &cc)?;
    Ok((custom_code, custom))
}

pub fn parse_model<M: Mem>(m: &mut M, input: &[u8]) -> R<AdiPolstModel> {
    let doc = JsonDoc::parse(m, input)?;
    let mut model = AdiPolstModel::new(m)?;

    let bundle_node = match parse_card_input(&doc, doc.root, m, &mut model.pool, false)? {
        CardInput::BundleOnly(b) => b,
        CardInput::BundleAndShlink(b, shl) => {
            model.shlink = shl;
            b
        }
        CardInput::ShlinkOnly(_) => {
            return Err(malformed("bundle is required (link-only input not supported)"));
        }
    };

    check_no_meta_tag(&doc, bundle_node)?;
    check_no_unexpected_primitive_exts(&doc, bundle_node, &[])?;

    let bdl = parse_bundle_envelope(&doc, m, bundle_node, "document", true, true)?;
    if bdl.len() < 4 || bdl.len() > 21 {
        return Err(malformed("Bundle.entry count out of closed adi-polst bounds (4..=21)"));
    }

    // Optional explicit Bundle.identifier (bdl-9 requires both system and value when present)
    if let Some(ident_node) = bdl.identifier {
        let (sys_opt, val) = parse_identifier(&doc, ident_node, MAX_BUNDLE_IDENT_LEN)?;
        let sys = sys_opt.ok_or(malformed("Bundle.identifier.system is required (bdl-9)"))?;
        model.has_bundle_identifier = true;
        model.bundle_identifier_system = push_validated(m, &mut model.pool, sys, MAX_BUNDLE_IDENT_LEN)?;
        model.bundle_identifier_value = push_validated(m, &mut model.pool, val, MAX_BUNDLE_IDENT_LEN)?;
    }

    // Classify every entry strictly
    let mut comp_idx: Option<usize> = None;
    let mut pat_idx: Option<usize> = None;
    let mut consent_idx: Option<usize> = None;
    let mut pract_idx: Option<usize> = None;
    let mut prov_idx: Option<usize> = None;
    let mut goal_idx: Option<usize> = None;

    let mut rp_indices = [0usize; MAX_PROXIES];
    let mut n_rp = 0usize;
    let mut sr_indices = [0usize; 7];
    let mut n_sr = 0usize;
    let mut obs_indices = [0usize; 4];
    let mut n_obs = 0usize;

    for e in bdl.entries() {
        let idx = e.index as usize;
        check_no_meta_tag(&doc, e.resource)?;
        let rt = doc.str_from_ref(e.resource_type);
        match rt {
            "Composition" => {
                if idx != 0 || comp_idx.is_some() {
                    return Err(malformed("Composition must appear once as Bundle.entry[0]"));
                }
                comp_idx = Some(idx);
            }
            "Patient" => {
                if pat_idx.is_some() {
                    return Err(malformed("Bundle must contain exactly one Patient"));
                }
                pat_idx = Some(idx);
            }
            "RelatedPerson" => {
                if n_rp >= MAX_PROXIES {
                    return Err(limit("Bundle exceeds maximum of 4 RelatedPerson proxies"));
                }
                if let Some(slot) = rp_indices.get_mut(n_rp) {
                    *slot = idx;
                }
                n_rp += 1;
            }
            "Consent" => {
                if consent_idx.is_some() {
                    return Err(malformed("Bundle must contain exactly one Consent"));
                }
                consent_idx = Some(idx);
            }
            "ServiceRequest" => {
                if n_sr >= 7 {
                    return Err(limit("Bundle exceeds maximum of 7 ServiceRequest orders"));
                }
                if let Some(slot) = sr_indices.get_mut(n_sr) {
                    *slot = idx;
                }
                n_sr += 1;
            }
            "Observation" => {
                if n_obs >= 4 {
                    return Err(limit("Bundle exceeds maximum of 4 preference Observations"));
                }
                if let Some(slot) = obs_indices.get_mut(n_obs) {
                    *slot = idx;
                }
                n_obs += 1;
            }
            "Goal" => {
                if goal_idx.is_some() {
                    return Err(malformed("Bundle allows at most one Goal"));
                }
                goal_idx = Some(idx);
            }
            "Practitioner" => {
                if pract_idx.is_some() {
                    return Err(malformed("Bundle allows at most one Practitioner"));
                }
                pract_idx = Some(idx);
            }
            "Provenance" => {
                if prov_idx.is_some() {
                    return Err(malformed("Bundle allows at most one Provenance"));
                }
                prov_idx = Some(idx);
            }
            _ => return Err(malformed("unsupported resourceType in adi-polst Bundle")),
        }
    }

    let comp_i = comp_idx.ok_or(malformed("Bundle.entry[0] must be Composition"))?;
    let pat_i = pat_idx.ok_or(malformed("Bundle requires a Patient entry"))?;
    let consent_i = consent_idx.ok_or(malformed("Bundle requires a Consent entry"))?;

    if pract_idx.is_some() && prov_idx.is_none() {
        return Err(malformed("Practitioner entry requires a Provenance attestation entry"));
    }
    if n_sr == 0 && n_rp == 0 && n_obs == 0 && goal_idx.is_none() {
        return Err(malformed("Bundle must contain orders, proxies, or preferences"));
    }

    let comp_node = bdl.entry(comp_i).ok_or(malformed("missing Composition"))?.resource;
    let pat_node = bdl.entry(pat_i).ok_or(malformed("missing Patient"))?.resource;
    let consent_node = bdl.entry(consent_i).ok_or(malformed("missing Consent"))?.resource;

    // -----------------------------------------------------------------------
    // 1. Parse Patient (US Core 8.0.0 Patient)
    // -----------------------------------------------------------------------
    check_domain_resource_closed(
        &doc,
        pat_node,
        &["identifier", "name", "gender", "birthDate", "address"],
        false,
    )?;
    let name_arr = doc.get_array(pat_node, "name").ok_or(malformed("Patient.name is required"))?;
    if name_arr.len() != 1 {
        return Err(malformed("Patient.name must have length 1"));
    }
    let hn = parse_human_name(
        &doc,
        *name_arr.first().ok_or(malformed("missing Patient.name[0]"))?,
        MAX_NAME_PART_LEN,
        MAX_GIVEN,
    )?;
    if hn.text.is_some() {
        return Err(malformed("Patient.name.text is not allowed (use family + given)"));
    }
    let family = hn.family.ok_or(malformed("Patient.name.family is required"))?;
    if hn.given_len() < 1 || hn.given_len() > MAX_GIVEN {
        return Err(malformed("Patient.name.given must have 1..=4 entries"));
    }
    model.patient.family = push_validated(m, &mut model.pool, family, MAX_NAME_PART_LEN)?;
    model.patient.ngiven = hn.given_len() as u8;
    for i in 0..hn.given_len() {
        let g = hn.given(&doc, i).ok_or(malformed("missing given name"))?;
        let gr = push_validated(m, &mut model.pool, g, MAX_NAME_PART_LEN)?;
        if let Some(slot) = model.patient.given.get_mut(i) {
            *slot = gr;
        }
    }
    if let Some(g_str) = doc.opt_str(pat_node, "gender", 16)? {
        model.patient.gender = match g_str {
            "male" => GENDER_MALE,
            "female" => GENDER_FEMALE,
            "other" => GENDER_OTHER,
            "unknown" => GENDER_UNKNOWN,
            _ => return Err(malformed("invalid Patient.gender")),
        };
    }
    let bd_str = doc.req_str(pat_node, "birthDate", 16)?;
    model.patient.birth_days = parse_iso_date(bd_str.as_bytes())?;
    if let Some(id_node) = doc.get(pat_node, "identifier") {
        let arr = doc.as_array(id_node).ok_or(malformed("Patient.identifier must be an array"))?;
        if arr.len() != 1 {
            return Err(malformed("Patient.identifier must have length 1"));
        }
        let (sys_opt, val) = parse_identifier(&doc, *arr.first().ok_or(malformed("missing Patient.identifier[0]"))?, MAX_BUNDLE_IDENT_LEN)?;
        let sys = sys_opt.ok_or(malformed("Patient.identifier.system is required"))?;
        // Fold deterministic UUID v5 identifier to 0 extra wire bytes
        let mut is_default_uuid = false;
        if sys == "urn:ietf:rfc:3986" && val.len() == 45 && val.starts_with("urn:uuid:") {
            let def_uuid = patient_default_uuid(m, &model.pool, &model.patient)?;
            if val.as_bytes().get(9..45) == Some(def_uuid.as_slice()) {
                is_default_uuid = true;
            }
        }
        if !is_default_uuid {
            model.patient.has_identifier = true;
            model.patient.identifier_system = push_validated(m, &mut model.pool, sys, MAX_BUNDLE_IDENT_LEN)?;
            model.patient.identifier_value = push_validated(m, &mut model.pool, val, MAX_BUNDLE_IDENT_LEN)?;
        }
    }
    if let Some(addr_arr) = doc.get(pat_node, "address") {
        let arr = doc.as_array(addr_arr).ok_or(malformed("Patient.address must be an array"))?;
        if arr.len() != 1 {
            return Err(malformed("Patient.address must have length 1"));
        }
        let a0 = *arr.first().ok_or(malformed("missing address[0]"))?;
        check_keys(&doc, a0, &["text"])?;
        let atxt = doc.req_str(a0, "text", MAX_ADDR_LEN)?;
        model.patient.has_address = true;
        model.patient.address_city_state = push_validated(m, &mut model.pool, atxt, MAX_ADDR_LEN)?;
    }

    // -----------------------------------------------------------------------
    // 2. Parse Consent (effectiveDate, reviewDate, jurisdiction/policyRule, proxy actor ordering)
    // -----------------------------------------------------------------------
    check_domain_resource_closed(
        &doc,
        consent_node,
        &[
            "status",
            "scope",
            "category",
            "patient",
            "dateTime",
            "performer",
            "policyRule",
            "provision",
        ],
        false,
    )?;
    if doc.get_str(consent_node, "status") != Some("active") {
        return Err(malformed("Consent.status must be \"active\""));
    }
    let scope_node = doc.get(consent_node, "scope").ok_or(malformed("Consent.scope is required"))?;
    let scope_cc = parse_codeable_concept(&doc, scope_node, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    if !cc_has_coding(&doc, &scope_cc, CONSENT_SCOPE, "adr") {
        return Err(malformed("Consent.scope must include consentscope#adr"));
    }
    let cat_arr = doc.get_array(consent_node, "category").ok_or(malformed("Consent.category is required"))?;
    if cat_arr.is_empty() || cat_arr.len() > 2 {
        return Err(malformed("Consent.category must have 1..=2 items"));
    }
    let cat0 = parse_codeable_concept(
        &doc,
        *cat_arr.first().ok_or(malformed("missing Consent.category[0]"))?,
        MAX_CC_CODINGS,
        MAX_CC_TEXT_LEN,
    )?;
    if !cc_has_coding(&doc, &cat0, LOINC, "42348-3") {
        return Err(malformed("Consent.category[0] must include LOINC#42348-3"));
    }
    if let Some(&cat1_node) = cat_arr.get(1) {
        let _ = parse_codeable_concept(&doc, cat1_node, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    }
    let cpat_node = doc.get(consent_node, "patient").ok_or(malformed("Consent.patient is required"))?;
    resolve_ref_exact(&doc, &bdl, cpat_node, pat_i)?;

    let dt_str = doc.req_str(consent_node, "dateTime", 32)?;
    model.effective_days = parse_iso_date(dt_str.as_bytes())?;

    // Optional explicit Bundle.timestamp (fold default `<effectiveDate>T00:00:00Z` to 0 bytes)
    if let Some(ts_ref) = bdl.timestamp {
        let ts_str = doc.str_from_ref(ts_ref);
        let _ = parse_fhir_instant_days(ts_str.as_bytes())?;
        if !is_default_day_instant(ts_str.as_bytes(), model.effective_days) {
            model.has_bundle_timestamp = true;
            model.bundle_timestamp = push_validated(m, &mut model.pool, ts_str, MAX_BUNDLE_TS_LEN)?;
        }
    }

    let consent_has_performer = if let Some(perf_node) = doc.get(consent_node, "performer") {
        let arr = doc.as_array(perf_node).ok_or(malformed("Consent.performer must be an array"))?;
        if arr.len() != 1 {
            return Err(malformed("Consent.performer must have length 1"));
        }
        resolve_ref_exact(&doc, &bdl, *arr.first().ok_or(malformed("missing performer[0]"))?, pat_i)?;
        true
    } else {
        false
    };

    // Consent.policyRule is REQUIRED (FHIR R4 ppc-1)
    let pr_node = doc
        .get(consent_node, "policyRule")
        .ok_or(malformed("Consent.policyRule is required (FHIR R4 ppc-1)"))?;
    check_keys(&doc, pr_node, &["text"])?;
    let pr_text = doc.req_str(pr_node, "text", MAX_CC_TEXT_LEN)?;
    if pr_text == UNSPECIFIED_JURISDICTION {
        model.has_jurisdiction = false;
    } else {
        model.has_jurisdiction = true;
        model.jurisdiction = push_validated(m, &mut model.pool, pr_text, MAX_JURISDICTION_LEN)?;
    }

    // Consent.provision
    let prov_obj = doc.get_object(consent_node, "provision").ok_or(malformed("Consent.provision is required"))?;
    check_keys(&doc, prov_obj, &["type", "period", "actor"])?;
    if doc.get_str(prov_obj, "type") != Some("permit") {
        return Err(malformed("Consent.provision.type must be \"permit\""));
    }
    let period_obj = doc.get_object(prov_obj, "period").ok_or(malformed("Consent.provision.period is required"))?;
    check_keys(&doc, period_obj, &["start", "end"])?;
    let p_start = parse_iso_date(doc.req_str(period_obj, "start", 16)?.as_bytes())?;
    if p_start != model.effective_days {
        return Err(malformed("Consent.provision.period.start must match Consent.dateTime"));
    }
    if let Some(p_end_str) = doc.opt_str(period_obj, "end", 16)? {
        let rev = parse_iso_date(p_end_str.as_bytes())?;
        if rev < model.effective_days {
            return Err(malformed("Consent.provision.period.end cannot precede start"));
        }
        model.has_review_date = true;
        model.review_days = rev;
    }

    // Consent.provision.actor[] establishes exact proxy priority order
    let mut ordered_rp = [0usize; MAX_PROXIES];
    let mut actor_role_nodes = [NodeId::default(); MAX_PROXIES];
    if let Some(act_node) = doc.get(prov_obj, "actor") {
        let actors = doc.as_array(act_node).ok_or(malformed("Consent.provision.actor must be an array"))?;
        if actors.len() != n_rp || actors.is_empty() {
            return Err(malformed("Consent.provision.actor count must match RelatedPerson entries"));
        }
        for (i, &an) in actors.iter().enumerate() {
            check_keys(&doc, an, &["role", "reference"])?;
            let role_n = doc.get(an, "role").ok_or(malformed("actor.role is required"))?;
            let ref_n = doc.get(an, "reference").ok_or(malformed("actor.reference is required"))?;
            let ref_s = parse_reference(&doc, ref_n)?;
            let target = bdl.resolve_ref(&doc, ref_s).ok_or(malformed("dangling proxy actor reference"))?;
            if bdl.resource_type(&doc, target) != Some("RelatedPerson") {
                return Err(malformed("Consent.provision.actor.reference must resolve to RelatedPerson"));
            }
            for j in 0..i {
                if ordered_rp.get(j).copied() == Some(target) {
                    return Err(malformed("duplicate RelatedPerson in Consent.provision.actor"));
                }
            }
            if let Some(slot) = ordered_rp.get_mut(i) {
                *slot = target;
            }
            if let Some(slot) = actor_role_nodes.get_mut(i) {
                *slot = role_n;
            }
        }
    } else if n_rp > 0 {
        return Err(malformed("RelatedPerson proxies must be linked via Consent.provision.actor"));
    }

    // -----------------------------------------------------------------------
    // 3. Parse Healthcare Proxies (RelatedPerson — PACIO ADI-HealthcareAgentParticipant, Rule A)
    // -----------------------------------------------------------------------
    model.nproxies = n_rp as u8;
    for i in 0..n_rp {
        let rp_i = ordered_rp.get(i).copied().unwrap_or(0);
        let rp_node = bdl.entry(rp_i).ok_or(malformed("missing RelatedPerson"))?.resource;
        check_domain_resource_closed(
            &doc,
            rp_node,
            &["active", "patient", "relationship", "name", "telecom"],
            true,
        )?;
        if doc.get_bool(rp_node, "active") != Some(true) {
            return Err(malformed("RelatedPerson.active must be true"));
        }
        let rpat = doc.get(rp_node, "patient").ok_or(malformed("RelatedPerson.patient is required"))?;
        resolve_ref_exact(&doc, &bdl, rpat, pat_i)?;

        let rels = doc.get_array(rp_node, "relationship").ok_or(malformed("RelatedPerson.relationship is required"))?;
        if rels.len() != 2 {
            return Err(malformed("RelatedPerson.relationship must have length 2"));
        }
        let rel0 = parse_codeable_concept(
            &doc,
            *rels.first().ok_or(malformed("missing relationship[0]"))?,
            MAX_CC_CODINGS,
            MAX_CC_TEXT_LEN,
        )?;
        if !cc_has_coding(&doc, &rel0, V3_ROLE, "HPOWATT") || rel0.text.is_none() {
            return Err(malformed("RelatedPerson.relationship[0] must include HPOWATT and text"));
        }
        let (rel_code, rel_cc) = parse_proxy_relationship(
            &doc,
            m,
            &mut model,
            *rels.get(1).ok_or(malformed("missing relationship[1]"))?,
        )?;
        let (scope_code, scope_cc) = parse_proxy_scope(
            &doc,
            m,
            &mut model,
            actor_role_nodes.get(i).copied().unwrap_or_default(),
        )?;

        let n_arr = doc.get_array(rp_node, "name").ok_or(malformed("RelatedPerson.name is required"))?;
        if n_arr.len() != 1 {
            return Err(malformed("RelatedPerson.name must have length 1"));
        }
        let n0 = *n_arr.first().ok_or(malformed("missing RelatedPerson.name[0]"))?;
        check_keys(&doc, n0, &["text"])?;
        let name_str = doc.req_str(n0, "text", MAX_FULL_NAME_LEN)?;
        let name_ref = push_validated(m, &mut model.pool, name_str, MAX_FULL_NAME_LEN)?;

        let t_arr = doc.get_array(rp_node, "telecom").ok_or(malformed("RelatedPerson.telecom is required"))?;
        if t_arr.is_empty() || t_arr.len() > 3 {
            return Err(malformed("RelatedPerson.telecom must have 1..=3 entries"));
        }
        let mut phone1: Option<&str> = None;
        let mut phone2: Option<&str> = None;
        let mut email_val: Option<&str> = None;
        for &tn in t_arr {
            check_keys(&doc, tn, &["system", "value", "use", "rank"])?;
            let sys = doc.req_str(tn, "system", 16)?;
            match sys {
                "phone" => {
                    let val = doc.req_str(tn, "value", MAX_PHONE_LEN)?;
                    if let Some(u) = doc.opt_str(tn, "use", 16)? {
                        if u != "mobile" && u != "home" {
                            return Err(malformed("invalid proxy phone telecom.use"));
                        }
                    }
                    let rank = if let Some(rn) = doc.get(tn, "rank") {
                        let rv = doc.as_strict_u64(rn).ok_or(malformed("telecom.rank must be positive integer"))?;
                        if rv != 1 && rv != 2 {
                            return Err(malformed("proxy telecom.rank must be 1 or 2"));
                        }
                        Some(rv)
                    } else {
                        None
                    };
                    if rank == Some(1) {
                        if phone1.is_some() {
                            return Err(malformed("duplicate rank 1 phone"));
                        }
                        phone1 = Some(val);
                    } else if rank == Some(2) {
                        if phone2.is_some() {
                            return Err(malformed("duplicate rank 2 phone"));
                        }
                        phone2 = Some(val);
                    } else if phone1.is_none() {
                        phone1 = Some(val);
                    } else if phone2.is_none() {
                        phone2 = Some(val);
                    } else {
                        return Err(malformed("proxy supports at most 2 phone numbers"));
                    }
                }
                "email" => {
                    if email_val.is_some() {
                        return Err(malformed("proxy supports at most 1 email"));
                    }
                    if doc.get(tn, "use").is_some() || doc.get(tn, "rank").is_some() {
                        return Err(malformed("email telecom must not carry use or rank"));
                    }
                    email_val = Some(doc.req_str(tn, "value", MAX_EMAIL_LEN)?);
                }
                _ => return Err(malformed("proxy telecom.system must be phone or email")),
            }
        }
        if phone1.is_none() && phone2.is_some() {
            return Err(malformed("rank 2 phone requires rank 1 primary phone"));
        }
        if phone1.is_none() && email_val.is_none() {
            return Err(malformed("proxy requires at least one phone or email"));
        }
        let (has_phone, phone_ref) = if let Some(p1) = phone1 {
            (true, push_validated(m, &mut model.pool, p1, MAX_PHONE_LEN)?)
        } else {
            (false, StrRef::EMPTY)
        };
        let (has_alt_phone, alt_phone) = if let Some(ap) = phone2 {
            (true, push_validated(m, &mut model.pool, ap, MAX_PHONE_LEN)?)
        } else {
            (false, StrRef::EMPTY)
        };
        let (has_email, email) = if let Some(em) = email_val {
            (true, push_validated(m, &mut model.pool, em, MAX_EMAIL_LEN)?)
        } else {
            (false, StrRef::EMPTY)
        };
        if let Some(slot) = model.proxies.get_mut(i) {
            *slot = HealthcareProxy {
                name: name_ref,
                relationship: rel_code,
                relationship_cc: rel_cc,
                has_phone,
                phone: phone_ref,
                has_alt_phone,
                alt_phone,
                has_email,
                email,
                scope: scope_code,
                scope_cc,
            };
        }
    }

    // -----------------------------------------------------------------------
    // 4. Parse Portable Medical Orders (ServiceRequest — 1..=7 independent slots, order|directive)
    // -----------------------------------------------------------------------
    if n_sr > 0 {
        model.orders.present = true;
        let mut has_cpr = false;
        let mut has_interv = false;
        let mut has_intub = false;
        let mut has_nutr = false;
        let mut has_iv = false;
        let mut has_abx = false;
        let mut has_xfer = false;

        for k in 0..n_sr {
            let sr_i = sr_indices.get(k).copied().unwrap_or(0);
            let sr_node = bdl.entry(sr_i).ok_or(malformed("missing ServiceRequest"))?.resource;
            check_domain_resource_closed(
                &doc,
                sr_node,
                &[
                    "status",
                    "intent",
                    "category",
                    "doNotPerform",
                    "code",
                    "orderDetail",
                    "subject",
                    "authoredOn",
                    "requester",
                    "note",
                ],
                false,
            )?;
            if doc.get_str(sr_node, "status") != Some("active") {
                return Err(malformed("ServiceRequest.status must be \"active\""));
            }
            let is_directive = match doc.get_str(sr_node, "intent") {
                Some("order") => false,
                Some("directive") => true,
                _ => return Err(malformed("ServiceRequest.intent must be \"order\" or \"directive\"")),
            };
            let sub_n = doc.get(sr_node, "subject").ok_or(malformed("ServiceRequest.subject is required"))?;
            resolve_ref_exact(&doc, &bdl, sub_n, pat_i)?;
            let auth_on = parse_iso_date(doc.req_str(sr_node, "authoredOn", 16)?.as_bytes())?;
            if auth_on != model.effective_days {
                return Err(malformed("ServiceRequest.authoredOn must match effectiveDate"));
            }
            if let Some(req_n) = doc.get(sr_node, "requester") {
                let pi = pract_idx.ok_or(malformed("ServiceRequest.requester requires Practitioner entry"))?;
                resolve_ref_exact(&doc, &bdl, req_n, pi)?;
            }

            let cats = doc.get_array(sr_node, "category").ok_or(malformed("ServiceRequest.category is required"))?;
            if cats.len() != 1 {
                return Err(malformed("ServiceRequest.category must have length 1"));
            }
            let cat_cc = parse_codeable_concept(
                &doc,
                *cats.first().ok_or(malformed("missing category[0]"))?,
                MAX_CC_CODINGS,
                MAX_CC_TEXT_LEN,
            )?;
            if !cc_has_coding(&doc, &cat_cc, LOINC, "93037-0") {
                return Err(malformed("ServiceRequest.category must include LOINC#93037-0"));
            }

            let code_node = doc.get(sr_node, "code").ok_or(malformed("ServiceRequest.code is required"))?;
            let code_cc = parse_codeable_concept(&doc, code_node, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
            let dnp_opt = if let Some(dn) = doc.get(sr_node, "doNotPerform") {
                Some(doc.as_bool(dn).ok_or(malformed("doNotPerform must be boolean"))?)
            } else {
                None
            };
            let has_note = doc.get(sr_node, "note").is_some();

            if cc_has_coding(&doc, &cat_cc, LOINC, "100822-6") {
                // CPR order
                if has_cpr || has_note || doc.get(sr_node, "orderDetail").is_some() {
                    return Err(malformed("invalid or duplicate CPR ServiceRequest"));
                }
                has_cpr = true;
                model.orders.has_cpr = true;
                model.orders.cpr_directive = is_directive;
                let mut matched_builtin = false;
                if let Some(dnp) = dnp_opt {
                    if dnp
                        && code_cc.coding_len() == 1
                        && cc_has_coding(&doc, &code_cc, SCT, "304253006")
                        && (code_cc.text.is_none() || code_cc.text == Some("Do Not Attempt Resuscitation (DNR)"))
                    {
                        model.orders.cpr = CPR_DNR;
                        matched_builtin = true;
                    } else if !dnp
                        && code_cc.coding_len() == 1
                        && cc_has_coding(&doc, &code_cc, SCT, "304252001")
                        && (code_cc.text.is_none() || code_cc.text == Some("Attempt Resuscitation / CPR (Full Code)"))
                    {
                        model.orders.cpr = CPR_ATTEMPT;
                        matched_builtin = true;
                    }
                }
                if !matched_builtin {
                    model.orders.cpr = CPR_CUSTOM;
                    model.orders.cpr_dnp = match dnp_opt {
                        None => DNP_OMITTED,
                        Some(false) => DNP_FALSE,
                        Some(true) => DNP_TRUE,
                    };
                    model.orders.cpr_cc = store_custom_cc(&doc, m, &mut model, &code_cc)?;
                }
            } else if cc_has_coding(&doc, &cat_cc, LOINC, "100823-4") {
                // Medical Interventions order
                if has_interv || dnp_opt.is_some() || doc.get(sr_node, "orderDetail").is_some() {
                    return Err(malformed("invalid or duplicate Medical Interventions ServiceRequest"));
                }
                has_interv = true;
                model.orders.has_medical_interventions = true;
                model.orders.interv_directive = is_directive;
                if code_cc.coding_len() == 2
                    && cc_has_coding(&doc, &code_cc, LOINC, "LA33473-2")
                    && cc_has_coding(&doc, &code_cc, SCT, "304252001")
                    && (code_cc.text.is_none() || code_cc.text == Some("Full treatment"))
                {
                    model.orders.medical_interventions = INTERV_FULL;
                } else if code_cc.coding_len() == 1
                    && cc_has_coding(&doc, &code_cc, LOINC, "LA33474-0")
                    && (code_cc.text.is_none() || code_cc.text == Some("Selective treatment"))
                {
                    model.orders.medical_interventions = INTERV_SELECTIVE;
                } else if code_cc.coding_len() == 2
                    && cc_has_coding(&doc, &code_cc, LOINC, "LA33475-7")
                    && cc_has_coding(&doc, &code_cc, SCT, "133918004")
                    && (code_cc.text.is_none() || code_cc.text == Some("Comfort-focused treatment"))
                {
                    model.orders.medical_interventions = INTERV_COMFORT;
                } else {
                    model.orders.medical_interventions = INTERV_CUSTOM;
                    model.orders.medical_interventions_cc =
                        store_custom_cc(&doc, m, &mut model, &code_cc)?;
                }
                if let Some(n_arr) = doc.get(sr_node, "note") {
                    let arr = doc.as_array(n_arr).ok_or(malformed("ServiceRequest.note must be an array"))?;
                    if arr.len() != 1 {
                        return Err(malformed("ServiceRequest.note must have length 1"));
                    }
                    let n0 = *arr.first().ok_or(malformed("missing note[0]"))?;
                    check_keys(&doc, n0, &["text"])?;
                    let txt = doc.req_str(n0, "text", MAX_ORDER_TEXT_LEN)?;
                    model.orders.has_additional_text = true;
                    model.orders.additional_text =
                        push_validated(m, &mut model.pool, txt, MAX_ORDER_TEXT_LEN)?;
                }
            } else if cc_has_coding(&doc, &code_cc, SCT, "112798008") {
                if has_intub || has_note {
                    return Err(malformed("invalid or duplicate Intubation ServiceRequest"));
                }
                has_intub = true;
                model.orders.intub_directive = is_directive;
                let (v, cc) = parse_detail_order(
                    &doc,
                    m,
                    &mut model,
                    sr_node,
                    dnp_opt,
                    ("allowed", INTUB_ALLOWED, false),
                    ("trial-only", INTUB_TRIAL, false),
                    ("do-not-intubate", INTUB_DNI, true),
                    INTUB_CUSTOM,
                )?;
                model.orders.intubation = v;
                model.orders.intubation_cc = cc;
            } else if cc_has_coding(&doc, &cat_cc, LOINC, "100825-9")
                || cc_has_coding(&doc, &code_cc, SCT, "229912004")
            {
                if has_nutr || has_note {
                    return Err(malformed("invalid or duplicate Nutrition ServiceRequest"));
                }
                has_nutr = true;
                model.orders.nutr_directive = is_directive;
                let (v, cc) = parse_detail_order(
                    &doc,
                    m,
                    &mut model,
                    sr_node,
                    dnp_opt,
                    ("long-term", NUTR_LONG_TERM, false),
                    ("trial-only", NUTR_TRIAL, false),
                    ("none", NUTR_NONE, true),
                    NUTR_CUSTOM,
                )?;
                model.orders.artificial_nutrition = v;
                model.orders.artificial_nutrition_cc = cc;
            } else if cc_has_coding(&doc, &code_cc, SCT, "281800008") {
                if has_iv || has_note {
                    return Err(malformed("invalid or duplicate IV Fluids ServiceRequest"));
                }
                has_iv = true;
                model.orders.iv_directive = is_directive;
                let (v, cc) = parse_detail_order(
                    &doc,
                    m,
                    &mut model,
                    sr_node,
                    dnp_opt,
                    ("allowed", IV_ALLOWED, false),
                    ("comfort-only", IV_COMFORT, false),
                    ("none", IV_NONE, true),
                    IV_CUSTOM,
                )?;
                model.orders.iv_fluids = v;
                model.orders.iv_fluids_cc = cc;
            } else if cc_has_coding(&doc, &code_cc, SCT, "281789004") {
                if has_abx || has_note {
                    return Err(malformed("invalid or duplicate Antibiotics ServiceRequest"));
                }
                has_abx = true;
                model.orders.abx_directive = is_directive;
                let (v, cc) = parse_detail_order(
                    &doc,
                    m,
                    &mut model,
                    sr_node,
                    dnp_opt,
                    ("full", ABX_FULL, false),
                    ("comfort-only", ABX_COMFORT, false),
                    ("none", ABX_NONE, true),
                    ABX_CUSTOM,
                )?;
                model.orders.antibiotics = v;
                model.orders.antibiotics_cc = cc;
            } else if cc_has_coding(&doc, &code_cc, SCT, "19712007") {
                if has_xfer || has_note {
                    return Err(malformed("invalid or duplicate Hospital Transfer ServiceRequest"));
                }
                has_xfer = true;
                model.orders.xfer_directive = is_directive;
                let (v, cc) = parse_detail_order(
                    &doc,
                    m,
                    &mut model,
                    sr_node,
                    dnp_opt,
                    ("transfer-if-needed", XFER_IF_NEEDED, false),
                    ("comfort-only-transfer", XFER_COMFORT, false),
                    ("do-not-transfer", XFER_DO_NOT, true),
                    XFER_CUSTOM,
                )?;
                model.orders.hospital_transfer = v;
                model.orders.hospital_transfer_cc = cc;
            } else {
                return Err(malformed("unsupported ServiceRequest code/category"));
            }
        }
    }

    // -----------------------------------------------------------------------
    // 5. Parse Care Experience Preferences (Observation) & Goal
    // -----------------------------------------------------------------------
    if n_obs > 0 || goal_idx.is_some() {
        model.preferences.present = true;
        let mut seen_organ = false;
        let mut seen_autopsy = false;
        let mut seen_place = false;
        let mut seen_relig = false;

        for k in 0..n_obs {
            let obs_i = obs_indices.get(k).copied().unwrap_or(0);
            let obs_node = bdl.entry(obs_i).ok_or(malformed("missing Observation"))?.resource;
            check_domain_resource_closed(
                &doc,
                obs_node,
                &[
                    "extension",
                    "status",
                    "category",
                    "code",
                    "subject",
                    "effectiveDateTime",
                    "valueCodeableConcept",
                    "valueString",
                ],
                true,
            )?;
            let (has_precond, precond_cc) =
                parse_enclosed_precondition_ext(&doc, m, &mut model, obs_node)?;
            if doc.get_str(obs_node, "status") != Some("final") {
                return Err(malformed("Observation.status must be \"final\""));
            }
            let cats = doc.get_array(obs_node, "category").ok_or(malformed("Observation.category is required"))?;
            if cats.len() != 1 {
                return Err(malformed("Observation.category must have length 1"));
            }
            let cat_cc = parse_codeable_concept(
                &doc,
                *cats.first().ok_or(malformed("missing Observation.category[0]"))?,
                MAX_CC_CODINGS,
                MAX_CC_TEXT_LEN,
            )?;
            if !cc_has_coding(&doc, &cat_cc, LOINC, "81337-8") {
                return Err(malformed("Observation.category must include LOINC#81337-8"));
            }
            let sub_n = doc.get(obs_node, "subject").ok_or(malformed("Observation.subject is required"))?;
            resolve_ref_exact(&doc, &bdl, sub_n, pat_i)?;
            let eff_dt = parse_iso_date(doc.req_str(obs_node, "effectiveDateTime", 16)?.as_bytes())?;
            if eff_dt != model.effective_days {
                return Err(malformed("Observation.effectiveDateTime must match effectiveDate"));
            }

            let code_n = doc.get(obs_node, "code").ok_or(malformed("Observation.code is required"))?;
            let code_cc = parse_codeable_concept(&doc, code_n, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
            let vcc_node = doc.get(obs_node, "valueCodeableConcept");
            let vstr_opt = doc.opt_str(obs_node, "valueString", MAX_RELIGIOUS_NOTE_LEN)?;
            if vcc_node.is_some() == vstr_opt.is_some() {
                return Err(malformed("Observation requires exactly one of valueCodeableConcept or valueString"));
            }

            if cc_has_coding(&doc, &code_cc, LOINC, "75781-5") {
                if seen_organ {
                    return Err(malformed("duplicate organ donation Observation"));
                }
                seen_organ = true;
                model.preferences.has_organ_precond = has_precond;
                model.preferences.organ_precond_cc = precond_cc;
                let vn = vcc_node.ok_or(malformed("organ donation Observation requires valueCodeableConcept"))?;
                let vcc = parse_codeable_concept(&doc, vn, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
                if vcc.coding_len() == 1
                    && cc_has_coding(&doc, &vcc, SCT, "105461009")
                    && vcc.text == Some("Yes - any needed organs or tissues")
                {
                    model.preferences.organ_donation = ORGAN_YES_ANY;
                } else if vcc.coding_len() == 1
                    && cc_has_coding(&doc, &vcc, SCT, "105461009")
                    && vcc.text == Some("Yes - specified organs or tissues only")
                {
                    model.preferences.organ_donation = ORGAN_YES_SPECIFIED;
                } else if vcc.coding_len() == 1
                    && cc_has_coding(&doc, &vcc, SCT, "161034004")
                    && vcc.text == Some("No organ or tissue donation")
                {
                    model.preferences.organ_donation = ORGAN_NO;
                } else {
                    model.preferences.organ_donation = ORGAN_CUSTOM;
                    model.preferences.organ_donation_cc = store_custom_cc(&doc, m, &mut model, &vcc)?;
                }
            } else if cc_has_coding(&doc, &code_cc, LOINC, "75782-3") {
                if seen_autopsy {
                    return Err(malformed("duplicate autopsy Observation"));
                }
                seen_autopsy = true;
                model.preferences.has_autopsy_precond = has_precond;
                model.preferences.autopsy_precond_cc = precond_cc;
                if let Some(vs) = vstr_opt {
                    match vs {
                        "Allowed" => model.preferences.autopsy = AUTOPSY_ALLOWED,
                        "Not wanted" => model.preferences.autopsy = AUTOPSY_NOT_WANTED,
                        _ => return Err(malformed("invalid autopsy valueString")),
                    }
                } else if let Some(vn) = vcc_node {
                    let vcc = parse_codeable_concept(&doc, vn, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
                    model.preferences.autopsy = AUTOPSY_CUSTOM;
                    model.preferences.autopsy_cc = store_custom_cc(&doc, m, &mut model, &vcc)?;
                }
            } else if cc_has_coding(&doc, &code_cc, LOINC, "75780-7") {
                if seen_place {
                    return Err(malformed("duplicate preferred location Observation"));
                }
                seen_place = true;
                model.preferences.has_place_precond = has_precond;
                model.preferences.place_precond_cc = precond_cc;
                if let Some(vs) = vstr_opt {
                    match vs {
                        "Home" => model.preferences.preferred_place = PLACE_HOME,
                        "Hospice" => model.preferences.preferred_place = PLACE_HOSPICE,
                        "Hospital" => model.preferences.preferred_place = PLACE_HOSPITAL,
                        _ => return Err(malformed("invalid preferred location valueString")),
                    }
                } else if let Some(vn) = vcc_node {
                    let vcc = parse_codeable_concept(&doc, vn, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
                    model.preferences.preferred_place = PLACE_CUSTOM;
                    model.preferences.preferred_place_cc = store_custom_cc(&doc, m, &mut model, &vcc)?;
                }
            } else if cc_has_coding(&doc, &code_cc, LOINC, "81364-2") {
                if seen_relig {
                    return Err(malformed("duplicate religious/cultural beliefs Observation"));
                }
                seen_relig = true;
                model.preferences.has_religious_precond = has_precond;
                model.preferences.religious_precond_cc = precond_cc;
                let vs = vstr_opt.ok_or(malformed("religious/cultural Observation requires valueString"))?;
                model.preferences.has_religious_note = true;
                model.preferences.religious_note =
                    push_validated(m, &mut model.pool, vs, MAX_RELIGIOUS_NOTE_LEN)?;
            } else {
                return Err(malformed("unsupported preference Observation LOINC code"));
            }
        }

        if let Some(gi) = goal_idx {
            let goal_node = bdl.entry(gi).ok_or(malformed("missing Goal"))?.resource;
            check_domain_resource_closed(
                &doc,
                goal_node,
                &["lifecycleStatus", "category", "description", "subject", "expressedBy"],
                true,
            )?;
            let ls_str = doc
                .get_str(goal_node, "lifecycleStatus")
                .ok_or(malformed("Goal.lifecycleStatus is required"))?;
            model.preferences.goal_lifecycle_status = parse_goal_lifecycle(ls_str)?;
            let cats = doc.get_array(goal_node, "category").ok_or(malformed("Goal.category is required"))?;
            if cats.len() != 1 {
                return Err(malformed("Goal.category must have length 1"));
            }
            let cat_cc = parse_codeable_concept(
                &doc,
                *cats.first().ok_or(malformed("missing Goal.category[0]"))?,
                MAX_CC_CODINGS,
                MAX_CC_TEXT_LEN,
            )?;
            if !cc_has_coding(&doc, &cat_cc, LOINC, "87528-6") {
                return Err(malformed("Goal.category must include LOINC#87528-6"));
            }
            let desc_n = doc.get_object(goal_node, "description").ok_or(malformed("Goal.description is required"))?;
            check_keys(&doc, desc_n, &["extension", "text"])?;
            let (has_gp, gp_cc) = parse_enclosed_precondition_ext(&doc, m, &mut model, desc_n)?;
            let wm = doc.req_str(desc_n, "text", MAX_WHAT_MATTERS_LEN)?;
            let sub_n = doc.get(goal_node, "subject").ok_or(malformed("Goal.subject is required"))?;
            resolve_ref_exact(&doc, &bdl, sub_n, pat_i)?;
            let exp_n = doc.get(goal_node, "expressedBy").ok_or(malformed("Goal.expressedBy is required"))?;
            resolve_ref_exact(&doc, &bdl, exp_n, pat_i)?;
            model.preferences.has_what_matters = true;
            model.preferences.what_matters =
                push_validated(m, &mut model.pool, wm, MAX_WHAT_MATTERS_LEN)?;
            model.preferences.has_goal_precond = has_gp;
            model.preferences.goal_precond_cc = gp_cc;
        }
    }

    // -----------------------------------------------------------------------
    // 6. Parse Practitioner & Provenance (Attestation)
    // -----------------------------------------------------------------------
    if let Some(pi) = pract_idx {
        let pr_node = bdl.entry(pi).ok_or(malformed("missing Practitioner"))?.resource;
        check_domain_resource_closed(
            &doc,
            pr_node,
            &["identifier", "name", "telecom", "qualification"],
            false,
        )?;
        if let Some(id_node) = doc.get(pr_node, "identifier") {
            let arr = doc.as_array(id_node).ok_or(malformed("Practitioner.identifier must be an array"))?;
            if arr.len() != 1 {
                return Err(malformed("Practitioner.identifier must have length 1"));
            }
            let (sys_opt, val) = parse_identifier(&doc, *arr.first().ok_or(malformed("missing identifier[0]"))?, 64)?;
            if sys_opt != Some(US_NPI) {
                return Err(malformed("Practitioner.identifier.system must be US NPI"));
            }
            model.attestation.has_clinician_npi = true;
            model.attestation.clinician_npi = parse_npi(val.as_bytes())?;
        }
        if let Some(n_node) = doc.get(pr_node, "name") {
            let arr = doc.as_array(n_node).ok_or(malformed("Practitioner.name must be an array"))?;
            if arr.len() != 1 {
                return Err(malformed("Practitioner.name must have length 1"));
            }
            let n0 = *arr.first().ok_or(malformed("missing Practitioner.name[0]"))?;
            check_keys(&doc, n0, &["text"])?;
            let cname = doc.req_str(n0, "text", MAX_FULL_NAME_LEN)?;
            model.attestation.has_clinician_name = true;
            model.attestation.clinician_name =
                push_validated(m, &mut model.pool, cname, MAX_FULL_NAME_LEN)?;
        }
        if let Some(t_node) = doc.get(pr_node, "telecom") {
            let arr = doc.as_array(t_node).ok_or(malformed("Practitioner.telecom must be an array"))?;
            if arr.len() != 1 {
                return Err(malformed("Practitioner.telecom must have length 1"));
            }
            let t0 = *arr.first().ok_or(malformed("missing Practitioner.telecom[0]"))?;
            check_keys(&doc, t0, &["system", "value"])?;
            if doc.get_str(t0, "system") != Some("phone") {
                return Err(malformed("Practitioner.telecom.system must be \"phone\""));
            }
            let ph = doc.req_str(t0, "value", MAX_PHONE_LEN)?;
            model.attestation.has_clinician_phone = true;
            model.attestation.clinician_phone =
                push_validated(m, &mut model.pool, ph, MAX_PHONE_LEN)?;
        }
        if let Some(q_node) = doc.get(pr_node, "qualification") {
            let arr = doc.as_array(q_node).ok_or(malformed("Practitioner.qualification must be an array"))?;
            if arr.len() != 1 {
                return Err(malformed("Practitioner.qualification must have length 1"));
            }
            let q0 = *arr.first().ok_or(malformed("missing qualification[0]"))?;
            check_keys(&doc, q0, &["code"])?;
            let qcode = doc.get(q0, "code").ok_or(malformed("qualification.code is required"))?;
            let qcc = parse_codeable_concept(&doc, qcode, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
            let mut matched_builtin = false;
            if qcc.coding_len() == 1 {
                if let Some(c0) = qcc.coding(&doc, 0) {
                    if c0.system == Some(V2_0360) {
                        match c0.code {
                            Some("MD")
                                if (c0.display.is_none() || c0.display == Some("Doctor of Medicine"))
                                    && (qcc.text.is_none() || qcc.text == Some("MD/DO")) =>
                            {
                                model.attestation.clinician_role = ROLE_MD_DO;
                                matched_builtin = true;
                            }
                            Some("NP")
                                if (c0.display.is_none() || c0.display == Some("Nurse Practitioner"))
                                    && (qcc.text.is_none() || qcc.text == Some("NP")) =>
                            {
                                model.attestation.clinician_role = ROLE_NP;
                                matched_builtin = true;
                            }
                            Some("PA")
                                if (c0.display.is_none() || c0.display == Some("Physician Assistant"))
                                    && (qcc.text.is_none() || qcc.text == Some("PA")) =>
                            {
                                model.attestation.clinician_role = ROLE_PA;
                                matched_builtin = true;
                            }
                            _ => {}
                        }
                    }
                }
            }
            if !matched_builtin {
                model.attestation.clinician_role = ROLE_CUSTOM;
                model.attestation.clinician_role_cc = store_custom_cc(&doc, m, &mut model, &qcc)?;
            }
        }
        if !model.attestation.has_clinician_identity() {
            return Err(malformed("Practitioner must carry at least one identity field"));
        }
    }

    if let Some(pvi) = prov_idx {
        model.attestation.present = true;
        let pv_node = bdl.entry(pvi).ok_or(malformed("missing Provenance"))?.resource;
        check_domain_resource_closed(
            &doc,
            pv_node,
            &["target", "recorded", "activity", "agent", "signature"],
            false,
        )?;
        let targets = doc.get_array(pv_node, "target").ok_or(malformed("Provenance.target is required"))?;
        if targets.len() != 1 {
            return Err(malformed("Provenance.target must have length 1"));
        }
        resolve_ref_exact(&doc, &bdl, *targets.first().ok_or(malformed("missing target[0]"))?, comp_i)?;

        let rec_str = doc.req_str(pv_node, "recorded", MAX_BUNDLE_TS_LEN)?;
        let _ = parse_fhir_instant_days(rec_str.as_bytes())?;

        // Verified THO Provenance.activity: v3-DocumentCompletion#LA (notarized) or v3-DataOperation#CREATE
        let act_n = doc.get(pv_node, "activity").ok_or(malformed("Provenance.activity is required"))?;
        let act_cc = parse_codeable_concept(&doc, act_n, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
        if cc_has_coding(&doc, &act_cc, V3_DOC_COMP, "LA") && act_cc.coding_len() == 1 {
            model.attestation.notarized = true;
        } else if cc_has_coding(&doc, &act_cc, V3_DATA_OP, "CREATE") && act_cc.coding_len() == 1 {
            model.attestation.notarized = false;
        } else {
            return Err(malformed(
                "Provenance.activity must use verified THO v3-DocumentCompletion#LA or v3-DataOperation#CREATE",
            ));
        }

        let agents = doc.get_array(pv_node, "agent").ok_or(malformed("Provenance.agent is required"))?;
        if agents.is_empty() || agents.len() > 4 {
            return Err(malformed("Provenance.agent must have 1..=4 entries"));
        }
        let mut seen_author = false;
        let mut seen_verifier = false;
        for &ag in agents {
            check_keys(&doc, ag, &["type", "who"])?;
            let t_n = doc.get(ag, "type").ok_or(malformed("Provenance.agent.type is required"))?;
            let t_cc = parse_codeable_concept(&doc, t_n, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
            let who_n = doc.get_object(ag, "who").ok_or(malformed("Provenance.agent.who is required"))?;
            if cc_has_coding(&doc, &t_cc, PROV_PART_TYPE, "author") {
                if seen_author {
                    return Err(malformed("duplicate Provenance author agent"));
                }
                seen_author = true;
                resolve_ref_exact(&doc, &bdl, who_n, pat_i)?;
            } else if cc_has_coding(&doc, &t_cc, PROV_PART_TYPE, "verifier") {
                if seen_verifier {
                    return Err(malformed("duplicate Provenance verifier agent"));
                }
                seen_verifier = true;
                let pi = pract_idx.ok_or(malformed("Provenance verifier requires Practitioner entry"))?;
                resolve_ref_exact(&doc, &bdl, who_n, pi)?;
            } else if cc_has_coding(&doc, &t_cc, PROV_PART_TYPE, "attester") {
                check_keys(&doc, who_n, &["display"])?;
                let wname = doc.req_str(who_n, "display", MAX_FULL_NAME_LEN)?;
                let idx = model.attestation.nwitnesses as usize;
                if idx >= MAX_WITNESSES {
                    return Err(limit("Provenance exceeds maximum of 2 witness attesters"));
                }
                let wref = push_validated(m, &mut model.pool, wname, MAX_FULL_NAME_LEN)?;
                if let Some(slot) = model.attestation.witnesses.get_mut(idx) {
                    *slot = wref;
                }
                model.attestation.nwitnesses += 1;
            } else {
                return Err(malformed("unsupported Provenance.agent.type"));
            }
        }
        if pract_idx.is_some() && !seen_verifier {
            return Err(malformed("Practitioner entry must be listed as Provenance verifier agent"));
        }

        if let Some(sig_arr_n) = doc.get(pv_node, "signature") {
            let sigs = doc.as_array(sig_arr_n).ok_or(malformed("Provenance.signature must be an array"))?;
            if sigs.is_empty() || sigs.len() > 2 {
                return Err(malformed("Provenance.signature must have 1..=2 entries"));
            }
            for &sn in sigs {
                check_keys(&doc, sn, &["type", "when", "who"])?;
                let st_arr = doc.get_array(sn, "type").ok_or(malformed("signature.type is required"))?;
                if st_arr.len() != 1 {
                    return Err(malformed("signature.type must have length 1"));
                }
                let sc = parse_coding(
                    &doc,
                    *st_arr.first().ok_or(malformed("missing signature.type[0]"))?,
                    MAX_CC_DISPLAY_LEN,
                )?;
                let when_days = parse_fhir_instant_days(doc.req_str(sn, "when", MAX_BUNDLE_TS_LEN)?.as_bytes())?;
                let who_n = doc.get_object(sn, "who").ok_or(malformed("signature.who is required"))?;
                if sc.system == Some(ASTM_SIG) && sc.code == Some("1.2.840.10065.1.12.1.1") {
                    if model.attestation.has_patient_signed {
                        return Err(malformed("duplicate patient signature"));
                    }
                    resolve_ref_exact(&doc, &bdl, who_n, pat_i)?;
                    model.attestation.has_patient_signed = true;
                    model.attestation.patient_signed_days = when_days;
                } else if sc.system == Some(ASTM_SIG) && sc.code == Some("1.2.840.10065.1.12.1.5") {
                    if model.attestation.has_clinician_signed {
                        return Err(malformed("duplicate clinician signature"));
                    }
                    if let Some(pi) = pract_idx {
                        resolve_ref_exact(&doc, &bdl, who_n, pi)?;
                    } else {
                        check_keys(&doc, who_n, &["display"])?;
                        let _ = doc.req_str(who_n, "display", MAX_FULL_NAME_LEN)?;
                    }
                    model.attestation.has_clinician_signed = true;
                    model.attestation.clinician_signed_days = when_days;
                } else {
                    return Err(malformed("unsupported Provenance.signature.type"));
                }
            }
        }

        if model.attestation.is_empty_values() {
            return Err(malformed("Provenance attestation must carry at least one attestation fact"));
        }
    }

    if consent_has_performer && !model.attestation.has_patient_signed {
        return Err(malformed("Consent.performer requires patient signature in Provenance"));
    }

    // -----------------------------------------------------------------------
    // 7. Parse & Cross-Check Composition (entry[0])
    // -----------------------------------------------------------------------
    check_domain_resource_closed(
        &doc,
        comp_node,
        &[
            "extension",
            "status",
            "type",
            "category",
            "subject",
            "date",
            "author",
            "title",
            "attester",
            "section",
        ],
        false,
    )?;
    if let Some(ext_node) = doc.get(comp_node, "extension") {
        let exts = doc.as_array(ext_node).ok_or(malformed("Composition.extension must be an array"))?;
        if exts.len() != 1 {
            return Err(malformed("Composition allows at most one adi-document-revoke-status extension"));
        }
        let e0 = *exts.first().ok_or(malformed("missing Composition.extension[0]"))?;
        check_keys(&doc, e0, &["url", "valueCode"])?;
        if doc.get_str(e0, "url") != Some(PACIO_REVOKE_STATUS_EXT) {
            return Err(malformed("unexpected Composition extension URL"));
        }
        let vc = doc.req_str(e0, "valueCode", 32)?;
        model.revoke_status = parse_revoke_status(vc)?;
    }
    if doc.get_str(comp_node, "status") != Some("final") {
        return Err(malformed("Composition.status must be \"final\""));
    }
    let title = doc.req_str(comp_node, "title", MAX_CC_TEXT_LEN)?;
    validate_text(title.as_bytes(), MAX_CC_TEXT_LEN)?;
    let type_n = doc.get(comp_node, "type").ok_or(malformed("Composition.type is required"))?;
    parse_document_type(&doc, m, &mut model, type_n, title)?;

    let comp_cats = doc.get_array(comp_node, "category").ok_or(malformed("Composition.category is required"))?;
    if comp_cats.len() != 1 {
        return Err(malformed("Composition.category must have length 1"));
    }
    let comp_cat_cc = parse_codeable_concept(
        &doc,
        *comp_cats.first().ok_or(malformed("missing Composition.category[0]"))?,
        MAX_CC_CODINGS,
        MAX_CC_TEXT_LEN,
    )?;
    if !cc_has_coding(&doc, &comp_cat_cc, LOINC, "42348-3") {
        return Err(malformed("Composition.category must include LOINC#42348-3"));
    }

    let csub = doc.get(comp_node, "subject").ok_or(malformed("Composition.subject is required"))?;
    resolve_ref_exact(&doc, &bdl, csub, pat_i)?;

    let cdate = parse_date_or_instant_days(doc.req_str(comp_node, "date", MAX_BUNDLE_TS_LEN)?)?;
    if cdate != model.effective_days {
        return Err(malformed("Composition.date must match Consent.dateTime"));
    }

    let cauths = doc.get_array(comp_node, "author").ok_or(malformed("Composition.author is required"))?;
    if cauths.len() != 1 {
        return Err(malformed("Composition.author must have length 1"));
    }
    let expected_author = pract_idx.unwrap_or(pat_i);
    resolve_ref_exact(
        &doc,
        &bdl,
        *cauths.first().ok_or(malformed("missing Composition.author[0]"))?,
        expected_author,
    )?;

    if let Some(att_node) = doc.get(comp_node, "attester") {
        let atts = doc.as_array(att_node).ok_or(malformed("Composition.attester must be an array"))?;
        if atts.is_empty() || atts.len() > 2 {
            return Err(malformed("Composition.attester must have 1..=2 entries"));
        }
        for &an in atts {
            check_keys(&doc, an, &["mode", "time", "party"])?;
            let mode = doc.req_str(an, "mode", 16)?;
            let atime = parse_date_or_instant_days(doc.req_str(an, "time", MAX_BUNDLE_TS_LEN)?)?;
            let party = doc.get(an, "party").ok_or(malformed("Composition.attester.party is required"))?;
            match mode {
                "personal" => {
                    resolve_ref_exact(&doc, &bdl, party, pat_i)?;
                    if !model.attestation.has_patient_signed || model.attestation.patient_signed_days != atime {
                        return Err(malformed("Composition personal attester must match Provenance patient signature"));
                    }
                }
                "professional" => {
                    let pi = pract_idx.ok_or(malformed("professional attester requires Practitioner"))?;
                    resolve_ref_exact(&doc, &bdl, party, pi)?;
                    if !model.attestation.has_clinician_signed || model.attestation.clinician_signed_days != atime {
                        return Err(malformed("Composition professional attester must match Provenance clinician signature"));
                    }
                }
                _ => return Err(malformed("invalid Composition.attester.mode")),
            }
        }
    }

    // Closed Composition.section[] validation
    let secs = doc.get_array(comp_node, "section").ok_or(malformed("Composition.section is required"))?;
    if secs.is_empty() || secs.len() > 4 {
        return Err(malformed("Composition.section must have 1..=4 sections"));
    }
    let mut seen_sec_orders = false;
    let mut seen_sec_proxies = false;
    let mut seen_sec_prefs = false;
    let mut seen_sec_auth = false;

    for &sn in secs {
        check_keys(&doc, sn, &["title", "code", "text", "entry"])?;
        let _ = doc.req_str(sn, "title", MAX_CC_TEXT_LEN)?;
        let txt_n = doc.get(sn, "text").ok_or(malformed("Composition.section.text is required"))?;
        check_generated_narrative(&doc, txt_n)?;
        let scode_n = doc.get(sn, "code").ok_or(malformed("Composition.section.code is required"))?;
        let scode_cc = parse_codeable_concept(&doc, scode_n, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
        let entries = doc.get_array(sn, "entry").ok_or(malformed("Composition.section.entry is required"))?;
        if entries.is_empty() {
            return Err(malformed("Composition.section.entry must not be empty"));
        }

        if cc_has_coding(&doc, &scode_cc, LOINC, "93037-0") {
            if seen_sec_orders || entries.len() != n_sr {
                return Err(malformed("orders section mismatch with Bundle ServiceRequest entries"));
            }
            seen_sec_orders = true;
            for &en in entries {
                let r = parse_reference(&doc, en)?;
                let idx = bdl.resolve_ref(&doc, r).ok_or(malformed("dangling section order ref"))?;
                if bdl.resource_type(&doc, idx) != Some("ServiceRequest") {
                    return Err(malformed("orders section entry must reference ServiceRequest"));
                }
            }
        } else if cc_has_coding(&doc, &scode_cc, LOINC, "81335-2") {
            if seen_sec_proxies || entries.len() != n_rp {
                return Err(malformed("proxies section mismatch with Bundle RelatedPerson entries"));
            }
            seen_sec_proxies = true;
            for &en in entries {
                let r = parse_reference(&doc, en)?;
                let idx = bdl.resolve_ref(&doc, r).ok_or(malformed("dangling section proxy ref"))?;
                if bdl.resource_type(&doc, idx) != Some("RelatedPerson") {
                    return Err(malformed("proxies section entry must reference RelatedPerson"));
                }
            }
        } else if cc_has_coding(&doc, &scode_cc, LOINC, "81337-8") {
            let expected_prefs = n_obs + if goal_idx.is_some() { 1 } else { 0 };
            if seen_sec_prefs || entries.len() != expected_prefs {
                return Err(malformed("preferences section mismatch with Bundle Observation/Goal entries"));
            }
            seen_sec_prefs = true;
            for &en in entries {
                let r = parse_reference(&doc, en)?;
                let idx = bdl.resolve_ref(&doc, r).ok_or(malformed("dangling section preference ref"))?;
                let rt = bdl.resource_type(&doc, idx);
                if rt != Some("Observation") && rt != Some("Goal") {
                    return Err(malformed("preferences section entry must reference Observation or Goal"));
                }
            }
        } else if cc_has_coding(&doc, &scode_cc, LOINC, "42348-3") {
            let expected_auth = 1 + if prov_idx.is_some() { 1 } else { 0 };
            if seen_sec_auth || entries.len() != expected_auth {
                return Err(malformed("authority section mismatch with Bundle Consent/Provenance entries"));
            }
            seen_sec_auth = true;
            for &en in entries {
                let r = parse_reference(&doc, en)?;
                let idx = bdl.resolve_ref(&doc, r).ok_or(malformed("dangling section authority ref"))?;
                let rt = bdl.resource_type(&doc, idx);
                if rt != Some("Consent") && rt != Some("Provenance") {
                    return Err(malformed("authority section entry must reference Consent or Provenance"));
                }
            }
        } else {
            return Err(malformed("unsupported Composition.section.code"));
        }
    }

    if !seen_sec_auth
        || (n_sr > 0 && !seen_sec_orders)
        || (n_rp > 0 && !seen_sec_proxies)
        || ((n_obs > 0 || goal_idx.is_some()) && !seen_sec_prefs)
    {
        return Err(malformed("Composition.section[] must cover all Bundle clinical/authority sections"));
    }

    Ok(model)
}
