//! Strict `#![no_std]`, zero-float, zero-panic closed FHIR R4 `Shc2IpsBundle` & `shlink`
//! parser for `ips-full` under the single canonical card-contents contract:
//! `{ "bundle"?: Shc2IpsBundle, "shlink"?: ShlInput }`.

use crate::model::*;
use shc2_codec_kit::fhir_bundle::{
    check_dar_unknown_ext, check_domain_resource_closed, check_generated_narrative, check_keys,
    is_dar_unknown_ext, parse_annotation, parse_bundle_envelope, parse_card_input,
    parse_codeable_concept, parse_coding, parse_identifier, parse_period, parse_quantity_raw,
    parse_reference, parse_single_code_cc, CardInput, JsonDoc, NodeId, ParsedBundle,
};
use shc2_codec_kit::{
    alloc, at, limit, malformed, parse_compact_date, write_bundle_timestamp, Av, Buf, CompactDate,
    Mem, ShlInput, StrRef, R,
};

const LOINC_SYSTEM: &str = "http://loinc.org";
const UCUM_SYSTEM: &str = "http://unitsofmeasure.org";
const OBS_CATEGORY_SYSTEM: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
const COND_CATEGORY_SYSTEM: &str = "http://terminology.hl7.org/CodeSystem/condition-category";
const COND_CLINICAL_SYSTEM: &str = "http://terminology.hl7.org/CodeSystem/condition-clinical";
const COND_VER_SYSTEM: &str = "http://terminology.hl7.org/CodeSystem/condition-ver-status";
const ALLERGY_CLINICAL_SYSTEM: &str =
    "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical";
const ALLERGY_VER_SYSTEM: &str =
    "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification";
const LIST_EMPTY_SYSTEM: &str = "http://terminology.hl7.org/CodeSystem/list-empty-reason";
const CONSENT_SCOPE_SYSTEM: &str = "http://terminology.hl7.org/CodeSystem/consentscope";
const OBS_VAL_SYSTEM: &str = "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";
const DEFAULT_AD_POLICY_TEXT: &[u8] = b"Advance directive on file";

fn push_model_str<M: Mem>(m: &mut M, pool: &mut Buf, s: &str, max_len: usize) -> R<StrRef> {
    let b = s.as_bytes();
    if b.is_empty() {
        return Err(malformed("string must not be empty"));
    }
    if b.len() > max_len {
        return Err(limit("string exceeds max length"));
    }
    if b.contains(&0) {
        return Err(malformed("string contains embedded NUL byte"));
    }
    pool.push_str(m, b)
}

fn check_no_meta_tag(doc: &JsonDoc, obj: NodeId) -> R<()> {
    if let Some(meta) = doc.get_object(obj, "meta") {
        if doc.get(meta, "tag").is_some() {
            return Err(malformed("meta.tag is not allowed on SHC2 IPS entry resources"));
        }
    }
    Ok(())
}

fn parse_bundle_subsetted_tag(doc: &JsonDoc, bundle_node: NodeId) -> R<bool> {
    let Some(meta) = doc.get_object(bundle_node, "meta") else {
        return Ok(false);
    };
    let Some(tag_val) = doc.get(meta, "tag") else {
        return Ok(false);
    };
    let arr = doc
        .as_array(tag_val)
        .ok_or(malformed("Bundle.meta.tag must be an array"))?;
    if arr.len() != 1 {
        return Err(malformed("Bundle.meta.tag supports at most 1 SUBSETTED tag"));
    }
    let c = parse_coding(doc, at(arr, 0), 256)?;
    if c.system != Some(OBS_VAL_SYSTEM) || c.code != Some("SUBSETTED") {
        return Err(malformed("Bundle.meta.tag other than SUBSETTED"));
    }
    if let Some(disp) = c.display {
        if disp != "subsetted" {
            return Err(malformed("SUBSETTED tag display must be \"subsetted\""));
        }
    }
    Ok(true)
}

fn parse_opt_note<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    pool: &mut Buf,
) -> R<(bool, StrRef)> {
    if let Some(note_node) = opt_singleton_array(
        doc,
        node,
        "note",
        "resource.note must have exactly 1 entry",
    )? {
        let txt = parse_annotation(doc, note_node, MAX_NOTE_LEN)?;
        Ok((true, push_model_str(m, pool, txt, MAX_NOTE_LEN)?))
    } else {
        Ok((false, StrRef::EMPTY))
    }
}

fn parse_fhir_coding<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    pool: &mut Buf,
) -> R<Coding> {
    let pc = parse_coding(doc, node, MAX_STR_LEN)?;
    let mut c = Coding::default();
    if let Some(sys) = pc.system {
        c.has_system = true;
        c.system = push_model_str(m, pool, sys, MAX_STR_LEN)?;
    }
    if let Some(code) = pc.code {
        c.has_code = true;
        c.code = push_model_str(m, pool, code, MAX_STR_LEN)?;
    }
    if let Some(disp) = pc.display {
        c.has_display = true;
        c.display = push_model_str(m, pool, disp, MAX_STR_LEN)?;
    }
    Ok(c)
}

fn check_ips_resource(
    doc: &JsonDoc,
    obj: NodeId,
    expected_rt: &str,
    allowed_fields: &[&str],
) -> R<()> {
    check_domain_resource_closed(doc, obj, allowed_fields, false)?;
    check_no_meta_tag(doc, obj)?;
    if doc.get_str(obj, "resourceType") != Some(expected_rt) {
        return Err(malformed("unexpected resourceType"));
    }
    Ok(())
}

fn req_singleton_array<'a>(
    doc: &'a JsonDoc,
    obj: NodeId,
    key: &str,
    err_msg: &'static str,
) -> R<NodeId> {
    let arr = doc.get_array(obj, key).ok_or(malformed(err_msg))?;
    if arr.len() != 1 {
        return Err(malformed(err_msg));
    }
    Ok(at(arr, 0))
}

fn opt_singleton_array(
    doc: &JsonDoc,
    obj: NodeId,
    key: &str,
    err_msg: &'static str,
) -> R<Option<NodeId>> {
    let Some(val) = doc.get(obj, key) else {
        return Ok(None);
    };
    let arr = doc.as_array(val).ok_or(malformed(err_msg))?;
    if arr.len() != 1 {
        return Err(malformed(err_msg));
    }
    Ok(Some(at(arr, 0)))
}

fn parse_fhir_cc<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<CodeableConcept> {
    let pcc = parse_codeable_concept(doc, node, MAX_CODINGS_PER_CC, MAX_STR_LEN)?;
    let coding_start = codings.n as u32;
    let coding_len = pcc.coding_len() as u16;
    for i in 0..pcc.coding_len() {
        let pc = pcc.coding(doc, i).ok_or(malformed("missing coding"))?;
        let mut c = Coding::default();
        if let Some(sys) = pc.system {
            c.has_system = true;
            c.system = push_model_str(m, pool, sys, MAX_STR_LEN)?;
        }
        if let Some(code) = pc.code {
            c.has_code = true;
            c.code = push_model_str(m, pool, code, MAX_STR_LEN)?;
        }
        if let Some(disp) = pc.display {
            c.has_display = true;
            c.display = push_model_str(m, pool, disp, MAX_STR_LEN)?;
        }
        codings.push(m, c)?;
    }
    let (has_text, text) = if let Some(t) = pcc.text {
        (true, push_model_str(m, pool, t, MAX_STR_LEN)?)
    } else {
        (false, StrRef::EMPTY)
    };
    Ok(CodeableConcept { coding_start, coding_len, has_text, text })
}

fn parse_date_str<M: Mem>(m: &mut M, pool: &mut Buf, s: &str) -> R<CompactDate> {
    if s.as_bytes().contains(&0) {
        return Err(malformed("date contains embedded NUL byte"));
    }
    parse_compact_date(m, pool, s.as_bytes())
}

fn parse_opt_date<M: Mem>(
    doc: &JsonDoc,
    obj: NodeId,
    key: &str,
    m: &mut M,
    pool: &mut Buf,
) -> R<CompactDate> {
    let Some(s) = doc.opt_str(obj, key, 64)? else {
        return Ok(CompactDate::default());
    };
    parse_date_str(m, pool, s)
}

fn parse_req_date<M: Mem>(
    doc: &JsonDoc,
    obj: NodeId,
    key: &str,
    m: &mut M,
    pool: &mut Buf,
) -> R<CompactDate> {
    let s = doc.req_str(obj, key, 64)?;
    parse_date_str(m, pool, s)
}

/// Parse an instant/dateTime that `bundle.rs` always emits via `write_bundle_timestamp`.
/// Normalizes `YYYY`, `YYYY-MM`, and `YYYY-MM-DDT00:00:00Z` to `CompactDate` `kind = 3`
/// (`YYYY-MM-DD`, 17 bits on wire) so `shc_encode(shc_decode(wire)) === wire` bit-for-bit.
fn parse_instant_compact_date<M: Mem>(m: &mut M, pool: &mut Buf, s: &str) -> R<CompactDate> {
    let b = s.as_bytes();
    if b.is_empty() || b.len() > 64 || b.contains(&0) {
        return Err(malformed("invalid FHIR dateTime/instant"));
    }
    if b.len() == 20 && b.ends_with(b"T00:00:00Z") {
        if let Some(prefix) = b.get(..10) {
            if let Ok(d) = parse_compact_date(m, pool, prefix) {
                if d.kind == 3 {
                    return Ok(d);
                }
            }
        }
    }
    let d = parse_compact_date(m, pool, b)?;
    match d.kind {
        1 => Ok(CompactDate {
            kind: 3,
            year_off: d.year_off,
            month: 1,
            day: 1,
            raw: StrRef::EMPTY,
        }),
        2 => Ok(CompactDate {
            kind: 3,
            year_off: d.year_off,
            month: d.month,
            day: 1,
            raw: StrRef::EMPTY,
        }),
        _ => Ok(d),
    }
}

fn expanded_instant_eq<M: Mem>(
    m: &mut M,
    pool: &Buf,
    a: CompactDate,
    b: CompactDate,
) -> R<bool> {
    let mut ba = Buf::new(m, 64)?;
    let mut bb = Buf::new(m, 64)?;
    write_bundle_timestamp(m, &mut ba, pool, a)?;
    write_bundle_timestamp(m, &mut bb, pool, b)?;
    Ok(ba.as_slice() == bb.as_slice())
}

fn parse_fhir_period<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    pool: &mut Buf,
) -> R<Period> {
    let (start_s, end_s) = parse_period(doc, node)?;
    let start = match start_s {
        Some(s) => parse_date_str(m, pool, s)?,
        None => CompactDate::default(),
    };
    let end = match end_s {
        Some(s) => parse_date_str(m, pool, s)?,
        None => CompactDate::default(),
    };
    Ok(Period { start, end })
}

fn parse_fhir_quantity<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    pool: &mut Buf,
    allow_comparator: bool,
) -> R<Quantity> {
    let pq = parse_quantity_raw(doc, node, allow_comparator)?;
    if pq.system != Some(UCUM_SYSTEM) {
        return Err(malformed("Quantity.system must be http://unitsofmeasure.org"));
    }
    let unit_str = pq.unit.ok_or(malformed("Quantity.unit is required"))?;
    if unit_str.is_empty() || unit_str.len() > 64 || unit_str.as_bytes().contains(&0) {
        return Err(malformed("invalid Quantity.unit"));
    }
    let code_str = pq.code.ok_or(malformed("Quantity.code is required"))?;
    let unit = push_model_str(m, pool, code_str, 64)?;
    let comparator = match pq.comparator {
        None => 0,
        Some("<") => 1,
        Some("<=") => 2,
        Some(">=") => 3,
        Some(">") => 4,
        _ => return Err(malformed("invalid Quantity.comparator")),
    };
    Ok(Quantity { present: true, value: pq.decimal, unit, comparator })
}

fn parse_fhir_dosage<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<Dosage> {
    check_keys(doc, node, &["text", "asNeededBoolean", "route", "doseAndRate"])?;
    let mut d = Dosage { present: true, ..Dosage::default() };
    if let Some(t) = doc.opt_str(node, "text", MAX_STR_LEN)? {
        d.has_text = true;
        d.text = push_model_str(m, pool, t, MAX_STR_LEN)?;
    }
    if let Some(an_node) = doc.get(node, "asNeededBoolean") {
        let b = doc
            .as_bool(an_node)
            .ok_or(malformed("Dosage.asNeededBoolean must be boolean"))?;
        d.as_needed = if b { 2 } else { 1 };
    }
    if let Some(r_node) = doc.get(node, "route") {
        d.route = parse_fhir_cc(doc, r_node, m, pool, codings)?;
        d.has_route = true;
    }
    if let Some(dar_node) = opt_singleton_array(
        doc,
        node,
        "doseAndRate",
        "Dosage.doseAndRate must have exactly 1 entry",
    )? {
        check_keys(doc, dar_node, &["doseQuantity"])?;
        let dq_node = doc
            .get(dar_node, "doseQuantity")
            .ok_or(malformed("Dosage.doseAndRate requires doseQuantity"))?;
        d.dose_quantity = parse_fhir_quantity(doc, dq_node, m, pool, false)?;
    }
    if !d.has_text && !d.has_route && d.as_needed == 0 && !d.dose_quantity.present {
        return Err(malformed(
            "Dosage requires at least one of text, route, asNeededBoolean, or doseAndRate",
        ));
    }
    Ok(d)
}

fn parse_fhir_ref_range<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    pool: &mut Buf,
) -> R<ObsRefRange> {
    check_keys(doc, node, &["low", "high", "text"])?;
    let mut rr = ObsRefRange { present: true, ..ObsRefRange::default() };
    if let Some(low_node) = doc.get(node, "low") {
        rr.low = parse_fhir_quantity(doc, low_node, m, pool, false)?;
    }
    if let Some(high_node) = doc.get(node, "high") {
        rr.high = parse_fhir_quantity(doc, high_node, m, pool, false)?;
    }
    if let Some(t) = doc.opt_str(node, "text", MAX_REF_RANGE_TEXT_LEN)? {
        rr.has_text = true;
        rr.text = push_model_str(m, pool, t, MAX_REF_RANGE_TEXT_LEN)?;
    }
    if !rr.low.present && !rr.high.present && !rr.has_text {
        return Err(malformed("Observation.referenceRange requires low, high, or text"));
    }
    Ok(rr)
}

fn parse_fhir_component<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<ObsComponent> {
    check_keys(
        doc,
        node,
        &["code", "valueQuantity", "valueCodeableConcept", "valueString", "interpretation"],
    )?;
    let mut comp = ObsComponent::default();
    let code_node = doc.get(node, "code").ok_or(malformed("Observation.component requires code"))?;
    comp.code = parse_fhir_cc(doc, code_node, m, pool, codings)?;

    let mut val_count = 0u8;
    if let Some(vq) = doc.get(node, "valueQuantity") {
        comp.val_qty = parse_fhir_quantity(doc, vq, m, pool, true)?;
        comp.val_kind = 1;
        val_count += 1;
    }
    if let Some(vcc) = doc.get(node, "valueCodeableConcept") {
        comp.val_cc = parse_fhir_cc(doc, vcc, m, pool, codings)?;
        comp.val_kind = 2;
        val_count += 1;
    }
    if let Some(vs) = doc.opt_str(node, "valueString", MAX_STR_LEN)? {
        comp.val_str = push_model_str(m, pool, vs, MAX_STR_LEN)?;
        comp.val_kind = 3;
        val_count += 1;
    }
    if val_count != 1 {
        return Err(malformed("Observation.component requires exactly one value[x]"));
    }
    if let Some(interp_node) = opt_singleton_array(
        doc,
        node,
        "interpretation",
        "Observation.component.interpretation must have exactly 1 entry",
    )? {
        comp.interpretation_cc = parse_fhir_cc(doc, interp_node, m, pool, codings)?;
        comp.interpretation = 7;
    }
    Ok(comp)
}

fn resolve_patient_ref(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    obj: NodeId,
    key: &str,
    pat_idx: usize,
) -> R<()> {
    let ref_node = doc.get(obj, key).ok_or(malformed("missing required Patient reference"))?;
    let r = parse_reference(doc, ref_node)?;
    let idx = bundle.resolve_ref(doc, r).ok_or(malformed("dangling Patient reference"))?;
    if idx != pat_idx {
        return Err(malformed("resource subject/patient must reference the Bundle Patient"));
    }
    Ok(())
}

fn parse_fhir_patient<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    pool: &mut Buf,
    givens: &mut Av<StrRef>,
) -> R<Patient> {
    check_ips_resource(doc, node, "Patient", &["identifier", "name", "gender", "birthDate"])?;
    let mut p = Patient { given_start: givens.n as u32, ..Patient::default() };

    if let Some(id_node) = opt_singleton_array(
        doc,
        node,
        "identifier",
        "Patient.identifier must have exactly 1 entry",
    )? {
        let (sys_opt, val) = parse_identifier(doc, id_node, MAX_STR_LEN)?;
        p.has_identifier = true;
        p.identifier_value = push_model_str(m, pool, val, MAX_STR_LEN)?;
        if let Some(sys) = sys_opt {
            p.has_identifier_system = true;
            p.identifier_system = push_model_str(m, pool, sys, MAX_STR_LEN)?;
        }
    }

    let name_node = req_singleton_array(doc, node, "name", "Patient.name must have exactly 1 entry")?;
    check_keys(doc, name_node, &["family", "given"])?;
    let family_s = doc.req_str(name_node, "family", MAX_STR_LEN)?;
    p.family = push_model_str(m, pool, family_s, MAX_STR_LEN)?;

    let given_arr = doc
        .get_array(name_node, "given")
        .ok_or(malformed("HumanName.given is required"))?;
    if given_arr.is_empty() {
        return Err(malformed("HumanName.given must not be empty"));
    }
    if given_arr.len() > MAX_GIVEN {
        return Err(limit("too many HumanName.given names"));
    }
    p.given_start = givens.n as u32;
    for &gn in given_arr {
        let gs = doc.as_str(gn).ok_or(malformed("HumanName.given must be strings"))?;
        let g = push_model_str(m, pool, gs, MAX_STR_LEN)?;
        givens.push(m, g)?;
    }
    p.given_len = given_arr.len() as u8;

    p.gender = match doc.req_str(node, "gender", 16)? {
        "male" => 0,
        "female" => 1,
        "other" => 2,
        "unknown" => 3,
        _ => return Err(malformed("invalid Patient.gender")),
    };
    p.birth_date = parse_req_date(doc, node, "birthDate", m, pool)?;
    Ok(p)
}

fn parse_fhir_org<M: Mem>(doc: &JsonDoc, node: NodeId, m: &mut M, pool: &mut Buf) -> R<Organization> {
    check_ips_resource(doc, node, "Organization", &["name", "address"])?;
    let name_s = doc.req_str(node, "name", MAX_STR_LEN)?;
    let name = push_model_str(m, pool, name_s, MAX_STR_LEN)?;
    let mut o = Organization { present: true, name, has_country: false, country: StrRef::EMPTY };
    if let Some(addr_node) = opt_singleton_array(
        doc,
        node,
        "address",
        "Organization.address must have exactly 1 entry",
    )? {
        check_keys(doc, addr_node, &["country"])?;
        let c_s = doc.req_str(addr_node, "country", 64)?;
        o.has_country = true;
        o.country = push_model_str(m, pool, c_s, 64)?;
    }
    Ok(o)
}

pub fn validate_obs(
    pool: &Buf,
    codings: &Av<Coding>,
    components: &Av<ObsComponent>,
    obs: ResultObs,
    section: ObsSection,
) -> R<()> {
    match section {
        ObsSection::Result => {
            if obs.val_kind == 0 && obs.comp_len == 0 {
                return Err(malformed("ResultObservation requires a value or component"));
            }
            if obs.val_kind == 4 {
                return Err(malformed("ResultObservation does not allow valueDateTime"));
            }
            if obs.category == 1 && !date_has_day_precision(pool, obs.effective_date_time) {
                return Err(malformed(
                    "radiology Observation effectiveDateTime must be at least YYYY-MM-DD (ips-1)",
                ));
            }
        }
        ObsSection::VitalSign => {
            if obs.ref_range.present {
                return Err(malformed("VitalSignObservation does not allow referenceRange"));
            }
            if obs.val_kind != 0 && obs.val_kind != 1 {
                return Err(malformed("VitalSignObservation value must be valueQuantity"));
            }
            if obs.val_kind == 0 && obs.comp_len == 0 {
                return Err(malformed(
                    "VitalSignObservation requires valueQuantity or component",
                ));
            }
            for i in 0..(obs.comp_len as usize) {
                let c = components.get(obs.comp_start as usize + i);
                if c.val_kind != 1 {
                    return Err(malformed(
                        "VitalSignObservation component value must be valueQuantity",
                    ));
                }
            }
        }
        ObsSection::SocialHistory => {
            if obs.ref_range.present || obs.comp_len > 0 {
                return Err(malformed(
                    "SocialHistoryObservation does not allow referenceRange or component",
                ));
            }
            match classify_social(pool, codings, obs.code) {
                Some(SocialKind::TobaccoUse) => {
                    if obs.val_kind != 2 {
                        return Err(malformed(
                            "tobacco use Observation (72166-2) requires valueCodeableConcept",
                        ));
                    }
                }
                Some(SocialKind::AlcoholUse) => {
                    if obs.val_kind != 1 {
                        return Err(malformed(
                            "alcohol use Observation (74013-4) requires valueQuantity",
                        ));
                    }
                }
                None => {
                    return Err(malformed(
                        "SocialHistoryObservation code must be LOINC 72166-2 or 74013-4",
                    ));
                }
            }
        }
        ObsSection::Pregnancy => {
            if obs.ref_range.present || obs.comp_len > 0 {
                return Err(malformed(
                    "PregnancyObservation does not allow referenceRange or component",
                ));
            }
            match classify_pregnancy(pool, codings, obs.code) {
                Some(PregnancyKind::Status) => {
                    if obs.val_kind != 2 {
                        return Err(malformed(
                            "pregnancy status Observation (82810-3) requires valueCodeableConcept",
                        ));
                    }
                }
                Some(PregnancyKind::Edd) => {
                    if obs.val_kind != 4 {
                        return Err(malformed(
                            "pregnancy EDD Observation requires valueDateTime",
                        ));
                    }
                }
                Some(PregnancyKind::Outcome) => {
                    if obs.val_kind != 1 {
                        return Err(malformed(
                            "pregnancy outcome Observation requires valueQuantity",
                        ));
                    }
                }
                None => {
                    return Err(malformed(
                        "PregnancyObservation code must be an IPS pregnancy status, EDD, or outcome LOINC code",
                    ));
                }
            }
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn parse_fhir_obs<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_idx: usize,
    author_idx: usize,
    custodian_idx: usize,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
    components: &mut Av<ObsComponent>,
    section: ObsSection,
) -> R<(ResultObs, Option<usize>)> {
    let allowed: &[&str] = match section {
        ObsSection::Result => &[
            "status",
            "category",
            "code",
            "subject",
            "effectiveDateTime",
            "performer",
            "valueQuantity",
            "valueCodeableConcept",
            "valueString",
            "interpretation",
            "note",
            "referenceRange",
            "component",
        ],
        ObsSection::VitalSign => &[
            "status",
            "category",
            "code",
            "subject",
            "effectiveDateTime",
            "valueQuantity",
            "interpretation",
            "note",
            "component",
        ],
        ObsSection::SocialHistory => &[
            "status",
            "category",
            "code",
            "subject",
            "effectiveDateTime",
            "valueQuantity",
            "valueCodeableConcept",
            "interpretation",
            "note",
        ],
        ObsSection::Pregnancy => &[
            "status",
            "category",
            "code",
            "subject",
            "effectiveDateTime",
            "valueQuantity",
            "valueCodeableConcept",
            "valueDateTime",
            "interpretation",
            "note",
            "hasMember",
        ],
    };
    check_ips_resource(doc, node, "Observation", allowed)?;
    resolve_patient_ref(doc, bundle, node, "subject", pat_idx)?;

    let mut obs = ResultObs { comp_start: components.n as u32, ..ResultObs::default() };

    let st_s = doc.req_str(node, "status", 24)?;
    obs.status = match section {
        ObsSection::Result => match st_s {
            "final" => 0,
            "preliminary" => 1,
            "amended" => 2,
            "corrected" => 3,
            _ => return Err(malformed("invalid ResultObservation.status")),
        },
        _ => {
            if st_s != "final" {
                return Err(malformed("Observation.status must be \"final\""));
            }
            0
        }
    };

    match section {
        ObsSection::Result => {
            let cat_node = req_singleton_array(
                doc,
                node,
                "category",
                "ResultObservation.category must have exactly 1 entry",
            )?;
            obs.category = match parse_single_code_cc(doc, cat_node, OBS_CATEGORY_SYSTEM)? {
                "laboratory" => 0,
                "imaging" => 1,
                _ => return Err(malformed("ResultObservation.category must be laboratory or imaging")),
            };

            let perf_node = req_singleton_array(
                doc,
                node,
                "performer",
                "ResultObservation.performer must have exactly 1 entry",
            )?;
            if !is_dar_unknown_ext(doc, perf_node) {
                let perf_ref = parse_reference(doc, perf_node)?;
                let perf_idx = bundle
                    .resolve_ref(doc, perf_ref)
                    .ok_or(malformed("dangling Observation.performer reference"))?;
                if perf_idx != author_idx && perf_idx != custodian_idx {
                    return Err(malformed(
                        "ResultObservation.performer must be data-absent-reason unknown or reference the Bundle author/custodian Organization",
                    ));
                }
            }
        }
        ObsSection::VitalSign => {
            let cat_node = req_singleton_array(
                doc,
                node,
                "category",
                "VitalSignObservation.category must have exactly 1 entry",
            )?;
            if parse_single_code_cc(doc, cat_node, OBS_CATEGORY_SYSTEM)? != "vital-signs" {
                return Err(malformed("VitalSignObservation.category must be vital-signs"));
            }
        }
        ObsSection::SocialHistory => {
            let cat_node = req_singleton_array(
                doc,
                node,
                "category",
                "SocialHistoryObservation.category must have exactly 1 entry",
            )?;
            if parse_single_code_cc(doc, cat_node, OBS_CATEGORY_SYSTEM)? != "social-history" {
                return Err(malformed("SocialHistoryObservation.category must be social-history"));
            }
        }
        ObsSection::Pregnancy => {
            if let Some(cat_node) = opt_singleton_array(
                doc,
                node,
                "category",
                "PregnancyObservation.category must have at most 1 entry",
            )? {
                if parse_single_code_cc(doc, cat_node, OBS_CATEGORY_SYSTEM)? != "exam" {
                    return Err(malformed("PregnancyObservation.category must be exam"));
                }
            }
        }
    }

    let code_node = doc.get(node, "code").ok_or(malformed("Observation.code is required"))?;
    obs.code = parse_fhir_cc(doc, code_node, m, pool, codings)?;
    obs.effective_date_time = parse_req_date(doc, node, "effectiveDateTime", m, pool)?;

    let mut val_count = 0u8;
    if let Some(vq) = doc.get(node, "valueQuantity") {
        obs.val_qty = parse_fhir_quantity(doc, vq, m, pool, true)?;
        obs.val_kind = 1;
        val_count += 1;
    }
    if let Some(vcc) = doc.get(node, "valueCodeableConcept") {
        obs.val_cc = parse_fhir_cc(doc, vcc, m, pool, codings)?;
        obs.val_kind = 2;
        val_count += 1;
    }
    if let Some(vs) = doc.opt_str(node, "valueString", MAX_STR_LEN)? {
        obs.val_str = push_model_str(m, pool, vs, MAX_STR_LEN)?;
        obs.val_kind = 3;
        val_count += 1;
    }
    if let Some(vd) = doc.opt_str(node, "valueDateTime", 64)? {
        obs.val_date = parse_date_str(m, pool, vd)?;
        obs.val_kind = 4;
        val_count += 1;
    }
    if val_count > 1 {
        return Err(malformed("Observation may have at most one value[x]"));
    }

    if let Some(interp_node) = opt_singleton_array(
        doc,
        node,
        "interpretation",
        "Observation.interpretation must have exactly 1 entry",
    )? {
        obs.interpretation_cc = parse_fhir_cc(doc, interp_node, m, pool, codings)?;
        obs.interpretation = 7;
    }

    let (obs_has_note, obs_note) = parse_opt_note(doc, node, m, pool)?;
    obs.has_note = obs_has_note;
    obs.note = obs_note;

    if let Some(rr_node) = opt_singleton_array(
        doc,
        node,
        "referenceRange",
        "Observation.referenceRange must have exactly 1 entry",
    )? {
        obs.ref_range = parse_fhir_ref_range(doc, rr_node, m, pool)?;
    }

    if let Some(comp_val) = doc.get(node, "component") {
        let arr = doc
            .as_array(comp_val)
            .ok_or(malformed("Observation.component must be an array"))?;
        if arr.is_empty() {
            return Err(malformed("Observation.component must not be empty"));
        }
        if arr.len() > MAX_COMPONENTS {
            return Err(limit("too many components in Observation"));
        }
        obs.comp_start = components.n as u32;
        for &cn in arr {
            let c = parse_fhir_component(doc, cn, m, pool, codings)?;
            components.push(m, c)?;
        }
        obs.comp_len = arr.len() as u8;
    }

    let mut has_member_idx: Option<usize> = None;
    if let Some(hm_node) = opt_singleton_array(
        doc,
        node,
        "hasMember",
        "Observation.hasMember must have exactly 1 entry",
    )? {
        if section != ObsSection::Pregnancy
            || classify_pregnancy(pool, codings, obs.code) != Some(PregnancyKind::Status)
        {
            return Err(malformed(
                "Observation.hasMember is only allowed on PregnancyStatus (LOINC 82810-3)",
            ));
        }
        let hm_ref = parse_reference(doc, hm_node)?;
        let idx = bundle
            .resolve_ref(doc, hm_ref)
            .ok_or(malformed("dangling Observation.hasMember reference"))?;
        has_member_idx = Some(idx);
    }

    validate_obs(pool, codings, components, obs, section)?;
    Ok((obs, has_member_idx))
}

fn parse_fhir_allergy<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_idx: usize,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<Allergy> {
    check_ips_resource(
        doc,
        node,
        "AllergyIntolerance",
        &[
            "clinicalStatus",
            "verificationStatus",
            "type",
            "category",
            "criticality",
            "code",
            "patient",
            "onsetDateTime",
            "note",
            "reaction",
        ],
    )?;
    resolve_patient_ref(doc, bundle, node, "patient", pat_idx)?;

    let mut al = Allergy::default();
    let code_node = doc.get(node, "code").ok_or(malformed("AllergyIntolerance.code is required"))?;
    al.code = parse_fhir_cc(doc, code_node, m, pool, codings)?;

    if let Some(cs_node) = doc.get(node, "clinicalStatus") {
        al.clinical_status = match parse_single_code_cc(doc, cs_node, ALLERGY_CLINICAL_SYSTEM)? {
            "active" => 0,
            "resolved" => 1,
            "inactive" => 2,
            _ => return Err(malformed("invalid AllergyIntolerance.clinicalStatus")),
        };
    }
    if let Some(vs_node) = doc.get(node, "verificationStatus") {
        al.verification_status = match parse_single_code_cc(doc, vs_node, ALLERGY_VER_SYSTEM)? {
            "unconfirmed" => 1,
            "confirmed" => 2,
            "refuted" => 3,
            _ => return Err(malformed("invalid AllergyIntolerance.verificationStatus")),
        };
    }
    if let Some(ty) = doc.opt_str(node, "type", 16)? {
        al.allergy_type = match ty {
            "allergy" => 1,
            "intolerance" => 2,
            _ => return Err(malformed("invalid AllergyIntolerance.type")),
        };
    }
    if let Some(cat_node) = opt_singleton_array(
        doc,
        node,
        "category",
        "AllergyIntolerance.category must have exactly 1 entry",
    )? {
        let cat = doc.as_str(cat_node).ok_or(malformed("AllergyIntolerance.category must be string"))?;
        al.category = match cat {
            "food" => 1,
            "medication" => 2,
            "environment" => 3,
            "biologic" => 4,
            _ => return Err(malformed("invalid AllergyIntolerance.category")),
        };
    }
    if let Some(crit) = doc.opt_str(node, "criticality", 24)? {
        al.criticality = match crit {
            "low" => 1,
            "high" => 2,
            "unable-to-assess" => 3,
            _ => return Err(malformed("invalid AllergyIntolerance.criticality")),
        };
    }
    al.onset_date_time = parse_opt_date(doc, node, "onsetDateTime", m, pool)?;
    let (al_has_note, al_note) = parse_opt_note(doc, node, m, pool)?;
    al.has_note = al_has_note;
    al.note = al_note;

    if let Some(rx_node) = opt_singleton_array(
        doc,
        node,
        "reaction",
        "AllergyIntolerance.reaction must have exactly 1 entry",
    )? {
        check_keys(doc, rx_node, &["manifestation", "severity"])?;
        let manif_node = req_singleton_array(
            doc,
            rx_node,
            "manifestation",
            "AllergyIntolerance.reaction.manifestation must have exactly 1 entry",
        )?;
        al.has_reaction = true;
        al.manifestation = parse_fhir_cc(doc, manif_node, m, pool, codings)?;
        if let Some(sev) = doc.opt_str(rx_node, "severity", 16)? {
            al.reaction_severity = match sev {
                "mild" => 1,
                "moderate" => 2,
                "severe" => 3,
                _ => return Err(malformed("invalid AllergyIntolerance.reaction.severity")),
            };
        }
    }
    Ok(al)
}

fn parse_fhir_condition<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_idx: usize,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<Problem> {
    check_ips_resource(
        doc,
        node,
        "Condition",
        &[
            "clinicalStatus",
            "verificationStatus",
            "category",
            "severity",
            "code",
            "subject",
            "onsetDateTime",
            "abatementDateTime",
            "recordedDate",
            "note",
        ],
    )?;
    resolve_patient_ref(doc, bundle, node, "subject", pat_idx)?;

    let cat_node = req_singleton_array(
        doc,
        node,
        "category",
        "Condition.category must have exactly 1 entry",
    )?;
    if parse_single_code_cc(doc, cat_node, COND_CATEGORY_SYSTEM)? != "problem-list-item" {
        return Err(malformed("Condition.category must be problem-list-item"));
    }

    let mut pr = Problem::default();
    let code_node = doc.get(node, "code").ok_or(malformed("Condition.code is required"))?;
    pr.code = parse_fhir_cc(doc, code_node, m, pool, codings)?;

    if let Some(cs_node) = doc.get(node, "clinicalStatus") {
        pr.clinical_status = match parse_single_code_cc(doc, cs_node, COND_CLINICAL_SYSTEM)? {
            "active" => 1,
            "recurrence" => 2,
            "relapse" => 3,
            "inactive" => 4,
            "remission" => 5,
            "resolved" => 6,
            _ => return Err(malformed("invalid Condition.clinicalStatus")),
        };
    }
    if let Some(vs_node) = doc.get(node, "verificationStatus") {
        pr.verification_status = match parse_single_code_cc(doc, vs_node, COND_VER_SYSTEM)? {
            "unconfirmed" => 1,
            "provisional" => 2,
            "differential" => 3,
            "confirmed" => 4,
            "refuted" => 5,
            _ => return Err(malformed("invalid Condition.verificationStatus")),
        };
    }
    if let Some(sev_node) = doc.get(node, "severity") {
        pr.severity = 4;
        pr.severity_cc = parse_fhir_cc(doc, sev_node, m, pool, codings)?;
    }
    pr.onset_date_time = parse_opt_date(doc, node, "onsetDateTime", m, pool)?;
    pr.abatement_date_time = parse_opt_date(doc, node, "abatementDateTime", m, pool)?;
    pr.recorded_date = parse_opt_date(doc, node, "recordedDate", m, pool)?;
    let (pr_has_note, pr_note) = parse_opt_note(doc, node, m, pool)?;
    pr.has_note = pr_has_note;
    pr.note = pr_note;

    // FHIR R4 con-4: if abatementDateTime is present, clinicalStatus must be inactive, remission, or resolved.
    if pr.abatement_date_time.kind != 0 && !matches!(pr.clinical_status, 4 | 5 | 6) {
        return Err(malformed(
            "Condition.abatementDateTime requires clinicalStatus inactive, remission, or resolved (con-4)",
        ));
    }
    Ok(pr)
}

#[allow(clippy::too_many_arguments)]
fn parse_fhir_medication_entry<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_idx: usize,
    accounted: &mut [u8],
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<Medication> {
    let rt = doc.req_str(node, "resourceType", 32)?;
    let mut med = Medication::default();

    let is_request = match rt {
        "MedicationStatement" => false,
        "MedicationRequest" => true,
        _ => return Err(malformed("Medications section entry must be MedicationStatement or MedicationRequest")),
    };
    med.is_request = is_request;

    if is_request {
        check_ips_resource(
            doc,
            node,
            "MedicationRequest",
            &[
                "status",
                "intent",
                "medicationCodeableConcept",
                "medicationReference",
                "subject",
                "authoredOn",
                "note",
                "dosageInstruction",
            ],
        )?;
        resolve_patient_ref(doc, bundle, node, "subject", pat_idx)?;
        med.status = match doc.req_str(node, "status", 24)? {
            "active" => 0,
            "completed" => 1,
            "stopped" => 3,
            "on-hold" => 4,
            "unknown" => 5,
            _ => return Err(malformed("invalid MedicationRequest.status")),
        };
        med.intent = match doc.req_str(node, "intent", 24)? {
            "order" => 0,
            "plan" => 1,
            "instance-order" => 2,
            _ => return Err(malformed("invalid MedicationRequest.intent")),
        };
        med.authored_on = parse_opt_date(doc, node, "authoredOn", m, pool)?;
        let (has_note, note) = parse_opt_note(doc, node, m, pool)?;
        med.has_note = has_note;
        med.note = note;
        if let Some(dos_node) = opt_singleton_array(
            doc,
            node,
            "dosageInstruction",
            "MedicationRequest.dosageInstruction must have exactly 1 entry",
        )? {
            med.dosage = parse_fhir_dosage(doc, dos_node, m, pool, codings)?;
        }
    } else {
        check_ips_resource(
            doc,
            node,
            "MedicationStatement",
            &[
                "status",
                "medicationCodeableConcept",
                "medicationReference",
                "subject",
                "effectiveDateTime",
                "_effectiveDateTime",
                "effectivePeriod",
                "note",
                "dosage",
            ],
        )?;
        resolve_patient_ref(doc, bundle, node, "subject", pat_idx)?;
        med.status = match doc.req_str(node, "status", 24)? {
            "active" => 0,
            "completed" => 1,
            "intended" => 2,
            "stopped" => 3,
            "on-hold" => 4,
            "unknown" => 5,
            "not-taken" => 6,
            _ => return Err(malformed("invalid MedicationStatement.status")),
        };

        let mut eff_count = 0u8;
        if let Some(edt) = doc.opt_str(node, "effectiveDateTime", 64)? {
            med.effective.kind = 1;
            med.effective.dt = parse_date_str(m, pool, edt)?;
            eff_count += 1;
        }
        if let Some(ep_node) = doc.get(node, "effectivePeriod") {
            med.effective.kind = 2;
            med.effective.period = parse_fhir_period(doc, ep_node, m, pool)?;
            eff_count += 1;
        }
        if let Some(dar_node) = doc.get(node, "_effectiveDateTime") {
            check_dar_unknown_ext(doc, dar_node)?;
            med.effective.kind = 0;
            eff_count += 1;
        }
        if eff_count != 1 {
            return Err(malformed(
                "MedicationStatement requires exactly one of effectiveDateTime, effectivePeriod, or _effectiveDateTime (DAR unknown)",
            ));
        }

        let (has_note, note) = parse_opt_note(doc, node, m, pool)?;
        med.has_note = has_note;
        med.note = note;
        if let Some(dos_node) = opt_singleton_array(
            doc,
            node,
            "dosage",
            "MedicationStatement.dosage must have exactly 1 entry",
        )? {
            med.dosage = parse_fhir_dosage(doc, dos_node, m, pool, codings)?;
        }
    }

    let med_cc_opt = doc.get(node, "medicationCodeableConcept");
    let med_ref_opt = doc.get(node, "medicationReference");
    match (med_cc_opt, med_ref_opt) {
        (Some(cc_node), None) => {
            med.is_med_resource = false;
            med.medication = parse_fhir_cc(doc, cc_node, m, pool, codings)?;
        }
        (None, Some(ref_node)) => {
            med.is_med_resource = true;
            let ref_s = parse_reference(doc, ref_node)?;
            let med_idx = bundle
                .resolve_ref(doc, ref_s)
                .ok_or(malformed("dangling medicationReference"))?;
            let med_entry = bundle.entry(med_idx).ok_or(malformed("missing Medication entry"))?;
            check_ips_resource(doc, med_entry.resource, "Medication", &["code", "form"])?;
            let mcode_node = doc
                .get(med_entry.resource, "code")
                .ok_or(malformed("Medication.code is required"))?;
            med.medication = parse_fhir_cc(doc, mcode_node, m, pool, codings)?;
            if let Some(form_node) = doc.get(med_entry.resource, "form") {
                med.has_form = true;
                med.form = parse_fhir_cc(doc, form_node, m, pool, codings)?;
            }
            if let Some(slot) = accounted.get_mut(med_idx) {
                *slot = 1;
            }
        }
        _ => {
            return Err(malformed(
                "MedicationStatement/MedicationRequest requires exactly one of medicationCodeableConcept or medicationReference",
            ));
        }
    }
    Ok(med)
}

fn parse_fhir_immunization<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_idx: usize,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<Immunization> {
    check_ips_resource(
        doc,
        node,
        "Immunization",
        &["status", "vaccineCode", "patient", "occurrenceDateTime", "lotNumber", "note"],
    )?;
    resolve_patient_ref(doc, bundle, node, "patient", pat_idx)?;
    let status = match doc.req_str(node, "status", 24)? {
        "completed" => 0,
        "not-done" => 1,
        _ => return Err(malformed("invalid Immunization.status")),
    };
    let vc_node = doc.get(node, "vaccineCode").ok_or(malformed("Immunization.vaccineCode is required"))?;
    let vaccine_code = parse_fhir_cc(doc, vc_node, m, pool, codings)?;
    let occurrence_date_time = parse_req_date(doc, node, "occurrenceDateTime", m, pool)?;
    let (has_lot, lot_number) = if let Some(lot) = doc.opt_str(node, "lotNumber", 64)? {
        (true, push_model_str(m, pool, lot, 64)?)
    } else {
        (false, StrRef::EMPTY)
    };
    let (has_note, note) = parse_opt_note(doc, node, m, pool)?;
    Ok(Immunization { vaccine_code, occurrence_date_time, status, has_lot, lot_number, has_note, note })
}

fn parse_fhir_procedure<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_idx: usize,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<Procedure> {
    check_ips_resource(
        doc,
        node,
        "Procedure",
        &["status", "code", "subject", "performedDateTime", "_performedDateTime", "note"],
    )?;
    resolve_patient_ref(doc, bundle, node, "subject", pat_idx)?;
    let status = match doc.req_str(node, "status", 24)? {
        "completed" => 0,
        "preparation" => 1,
        "in-progress" => 2,
        "not-done" => 3,
        "on-hold" => 4,
        "stopped" => 5,
        "unknown" => 6,
        _ => return Err(malformed("invalid Procedure.status")),
    };
    let code_node = doc.get(node, "code").ok_or(malformed("Procedure.code is required"))?;
    let code = parse_fhir_cc(doc, code_node, m, pool, codings)?;
    let mut performed_date_time = CompactDate::default();
    let mut p_count = 0u8;
    if let Some(pdt) = doc.opt_str(node, "performedDateTime", 64)? {
        performed_date_time = parse_date_str(m, pool, pdt)?;
        p_count += 1;
    }
    if let Some(dar_node) = doc.get(node, "_performedDateTime") {
        check_dar_unknown_ext(doc, dar_node)?;
        performed_date_time = CompactDate::default();
        p_count += 1;
    }
    if p_count != 1 {
        return Err(malformed(
            "Procedure requires exactly one of performedDateTime or _performedDateTime (DAR unknown)",
        ));
    }
    let (has_note, note) = parse_opt_note(doc, node, m, pool)?;
    Ok(Procedure { code, performed_date_time, status, has_note, note })
}

#[allow(clippy::too_many_arguments)]
fn parse_fhir_device_use<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_idx: usize,
    accounted: &mut [u8],
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<MedicalDevice> {
    check_ips_resource(
        doc,
        node,
        "DeviceUseStatement",
        &["status", "subject", "timingDateTime", "_timingDateTime", "timingPeriod", "device", "note"],
    )?;
    resolve_patient_ref(doc, bundle, node, "subject", pat_idx)?;
    let status = match doc.req_str(node, "status", 24)? {
        "active" => 0,
        "completed" => 1,
        "intended" => 2,
        "stopped" => 3,
        "on-hold" => 4,
        _ => return Err(malformed("invalid DeviceUseStatement.status")),
    };

    let mut timing = TimingChoice::default();
    let mut t_count = 0u8;
    if let Some(tdt) = doc.opt_str(node, "timingDateTime", 64)? {
        timing.kind = 1;
        timing.dt = parse_date_str(m, pool, tdt)?;
        t_count += 1;
    }
    if let Some(tp_node) = doc.get(node, "timingPeriod") {
        timing.kind = 2;
        timing.period = parse_fhir_period(doc, tp_node, m, pool)?;
        t_count += 1;
    }
    if let Some(dar_node) = doc.get(node, "_timingDateTime") {
        check_dar_unknown_ext(doc, dar_node)?;
        timing.kind = 0;
        t_count += 1;
    }
    if t_count != 1 {
        return Err(malformed(
            "DeviceUseStatement requires exactly one of timingDateTime, timingPeriod, or _timingDateTime (DAR unknown)",
        ));
    }

    let dev_ref_node = doc.get(node, "device").ok_or(malformed("DeviceUseStatement.device is required"))?;
    let dev_ref = parse_reference(doc, dev_ref_node)?;
    let dev_idx = bundle
        .resolve_ref(doc, dev_ref)
        .ok_or(malformed("dangling DeviceUseStatement.device reference"))?;
    let dev_entry = bundle.entry(dev_idx).ok_or(malformed("missing Device entry"))?;
    check_ips_resource(doc, dev_entry.resource, "Device", &["type", "patient"])?;
    resolve_patient_ref(doc, bundle, dev_entry.resource, "patient", pat_idx)?;
    let type_node = doc.get(dev_entry.resource, "type").ok_or(malformed("Device.type is required"))?;
    let device_type = parse_fhir_cc(doc, type_node, m, pool, codings)?;
    if let Some(slot) = accounted.get_mut(dev_idx) {
        *slot = 1;
    }

    let (has_note, note) = parse_opt_note(doc, node, m, pool)?;
    Ok(MedicalDevice { device_type, status, timing, has_note, note })
}

#[allow(clippy::too_many_arguments)]
fn parse_fhir_consent<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_idx: usize,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
    provision_actions: &mut Av<CodeableConcept>,
    provision_purposes: &mut Av<Coding>,
    provision_codes: &mut Av<CodeableConcept>,
) -> R<AdvanceDirective> {
    check_ips_resource(
        doc,
        node,
        "Consent",
        &["status", "scope", "category", "patient", "dateTime", "policy", "policyRule", "provision"],
    )?;
    resolve_patient_ref(doc, bundle, node, "patient", pat_idx)?;
    let status = match doc.req_str(node, "status", 24)? {
        "active" => 0,
        "draft" => 1,
        "proposed" => 2,
        "rejected" => 3,
        "inactive" => 4,
        _ => return Err(malformed("invalid Consent.status")),
    };
    let scope_node = doc.get(node, "scope").ok_or(malformed("Consent.scope is required"))?;
    if parse_single_code_cc(doc, scope_node, CONSENT_SCOPE_SYSTEM)? != "adr" {
        return Err(malformed("Consent.scope must be adr"));
    }
    let cat_node = req_singleton_array(
        doc,
        node,
        "category",
        "Consent.category must have exactly 1 entry",
    )?;
    let category = parse_fhir_cc(doc, cat_node, m, pool, codings)?;
    let date_time = parse_opt_date(doc, node, "dateTime", m, pool)?;

    let (has_policy_uri, policy_uri) = if let Some(pol_node) = opt_singleton_array(
        doc,
        node,
        "policy",
        "Consent.policy must have exactly 1 entry",
    )? {
        check_keys(doc, pol_node, &["uri"])?;
        let uri = doc.req_str(pol_node, "uri", MAX_STR_LEN)?;
        (true, push_model_str(m, pool, uri, MAX_STR_LEN)?)
    } else {
        (false, StrRef::EMPTY)
    };

    let (has_policy_rule, policy_rule) = if let Some(pr_node) = doc.get(node, "policyRule") {
        let pr_cc = parse_fhir_cc(doc, pr_node, m, pool, codings)?;
        let is_default_policy = !has_policy_uri
            && pr_cc.coding_len == 0
            && pr_cc.has_text
            && pool.slice_ref(pr_cc.text) == DEFAULT_AD_POLICY_TEXT;
        if is_default_policy {
            (false, CodeableConcept::default())
        } else {
            (true, pr_cc)
        }
    } else {
        if !has_policy_uri {
            return Err(malformed("Consent requires policy.uri or policyRule (ppc-1)"));
        }
        (false, CodeableConcept::default())
    };

    let mut has_provision = false;
    let mut has_provision_type = false;
    let mut provision_type = 0u8;
    let provision_action_start = provision_actions.n as u32;
    let mut provision_action_len = 0u8;
    let provision_purpose_start = provision_purposes.n as u32;
    let mut provision_purpose_len = 0u8;
    let provision_code_start = provision_codes.n as u32;
    let mut provision_code_len = 0u8;

    if let Some(prov_node) = doc.get(node, "provision") {
        check_keys(doc, prov_node, &["type", "action", "purpose", "code"])?;
        has_provision = true;
        if let Some(ptype) = doc.opt_str(prov_node, "type", 16)? {
            has_provision_type = true;
            provision_type = match ptype {
                "permit" => 0,
                "deny" => 1,
                _ => return Err(malformed("Consent.provision.type must be permit or deny")),
            };
        }
        if let Some(act_val) = doc.get(prov_node, "action") {
            let arr = doc
                .as_array(act_val)
                .ok_or(malformed("Consent.provision.action must be an array"))?;
            if arr.is_empty() {
                return Err(malformed("Consent.provision.action must not be empty"));
            }
            if arr.len() > MAX_PROVISION_ACTIONS {
                return Err(limit("too many Consent.provision.action entries"));
            }
            for &an in arr {
                let cc = parse_fhir_cc(doc, an, m, pool, codings)?;
                provision_actions.push(m, cc)?;
            }
            provision_action_len = arr.len() as u8;
        }
        if let Some(purp_val) = doc.get(prov_node, "purpose") {
            let arr = doc
                .as_array(purp_val)
                .ok_or(malformed("Consent.provision.purpose must be an array"))?;
            if arr.is_empty() {
                return Err(malformed("Consent.provision.purpose must not be empty"));
            }
            if arr.len() > MAX_PROVISION_PURPOSES {
                return Err(limit("too many Consent.provision.purpose entries"));
            }
            for &pn in arr {
                let c = parse_fhir_coding(doc, pn, m, pool)?;
                provision_purposes.push(m, c)?;
            }
            provision_purpose_len = arr.len() as u8;
        }
        if let Some(code_val) = doc.get(prov_node, "code") {
            let arr = doc
                .as_array(code_val)
                .ok_or(malformed("Consent.provision.code must be an array"))?;
            if arr.is_empty() {
                return Err(malformed("Consent.provision.code must not be empty"));
            }
            if arr.len() > MAX_PROVISION_CODES {
                return Err(limit("too many Consent.provision.code entries"));
            }
            for &cn in arr {
                let cc = parse_fhir_cc(doc, cn, m, pool, codings)?;
                provision_codes.push(m, cc)?;
            }
            provision_code_len = arr.len() as u8;
        }
        if !has_provision_type
            && provision_action_len == 0
            && provision_purpose_len == 0
            && provision_code_len == 0
        {
            return Err(malformed(
                "Consent.provision must carry at least one of type, action, purpose, or code",
            ));
        }
    }

    Ok(AdvanceDirective {
        category,
        status,
        date_time,
        has_policy_uri,
        policy_uri,
        has_policy_rule,
        policy_rule,
        has_provision,
        has_provision_type,
        provision_type,
        provision_action_start,
        provision_action_len,
        provision_purpose_start,
        provision_purpose_len,
        provision_code_start,
        provision_code_len,
    })
}

fn parse_fhir_flag<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    node: NodeId,
    pat_idx: usize,
    m: &mut M,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<Alert> {
    check_ips_resource(doc, node, "Flag", &["status", "code", "subject", "period"])?;
    resolve_patient_ref(doc, bundle, node, "subject", pat_idx)?;
    if doc.req_str(node, "status", 16)? != "active" {
        return Err(malformed("Flag.status must be \"active\""));
    }
    let code_node = doc.get(node, "code").ok_or(malformed("Flag.code is required"))?;
    let code = parse_fhir_cc(doc, code_node, m, pool, codings)?;
    let period = if let Some(p_node) = doc.get(node, "period") {
        parse_fhir_period(doc, p_node, m, pool)?
    } else {
        Period::default()
    };
    Ok(Alert { code, period })
}

fn parse_empty_reason_cc(doc: &JsonDoc, node: NodeId) -> R<u8> {
    match parse_single_code_cc(doc, node, LIST_EMPTY_SYSTEM)? {
        "nilknown" => Ok(0),
        "unavailable" => Ok(1),
        "notasked" => Ok(2),
        "closed" => Ok(3),
        _ => Err(malformed("invalid Composition.section.emptyReason")),
    }
}

fn classify_section_code(doc: &JsonDoc, code_node: NodeId) -> R<usize> {
    let pcc = parse_codeable_concept(doc, code_node, MAX_CODINGS_PER_CC, MAX_STR_LEN)?;
    for i in 0..pcc.coding_len() {
        if let Some(c) = pcc.coding(doc, i) {
            if c.system == Some(LOINC_SYSTEM) {
                match c.code {
                    Some("48765-2") => return Ok(0),  // Allergies (mandatory)
                    Some("10160-0") => return Ok(1),  // Medications (mandatory)
                    Some("11450-4") => return Ok(2),  // Problems (mandatory)
                    Some("11369-6") => return Ok(3),  // Immunizations
                    Some("47519-4") => return Ok(4),  // Procedures
                    Some("30954-2") => return Ok(5),  // Diagnostic Results
                    Some("8716-3") => return Ok(6),   // Vital Signs
                    Some("46264-8") => return Ok(7),  // Medical Devices
                    Some("29762-2") => return Ok(8),  // Social History
                    Some("10162-6") => return Ok(9),  // Pregnancy
                    Some("42348-3") => return Ok(10), // Advance Directives
                    Some("104605-1") => return Ok(11), // Alerts
                    _ => {}
                }
            }
        }
    }
    Err(malformed("unsupported Composition.section.code"))
}

fn mark_entry_once(accounted: &mut [u8], idx: usize) -> R<()> {
    let slot = accounted
        .get_mut(idx)
        .ok_or(malformed("entry index out of bounds"))?;
    if *slot != 0 {
        return Err(malformed("duplicate or conflicting Bundle.entry reference"));
    }
    *slot = 1;
    Ok(())
}

pub fn parse_model<M: Mem>(m: &mut M, input: &[u8]) -> R<Model> {
    let doc = JsonDoc::parse(m, input)?;
    let mut pool = Buf::new(m, 2048)?;
    let mut codings = Av::with_cap(m, 32)?;
    let mut givens = Av::with_cap(m, 8)?;
    let mut components = Av::empty();
    let mut provision_actions = Av::empty();
    let mut provision_purposes = Av::empty();
    let mut provision_codes = Av::empty();
    let mut problems = Av::empty();
    let mut allergies = Av::empty();
    let mut medications = Av::empty();
    let mut immunizations = Av::empty();
    let mut procedures = Av::empty();
    let mut results = Av::empty();
    let mut vital_signs = Av::empty();
    let mut devices = Av::empty();
    let mut social_history = Av::empty();
    let mut pregnancy = Av::empty();
    let mut advance_directives = Av::empty();
    let mut alerts = Av::empty();

    let card = parse_card_input(&doc, doc.root, m, &mut pool, true)?;
    let (bundle_opt, shlink) = match card {
        CardInput::BundleOnly(b) => (Some(b), ShlInput::default()),
        CardInput::BundleAndShlink(b, s) => (Some(b), s),
        CardInput::ShlinkOnly(s) => (None, s),
    };

    let mut has_clinical = false;
    let mut subsetted = false;
    let mut has_bundle_identifier = false;
    let mut has_bundle_identifier_system = false;
    let mut bundle_identifier_system = StrRef::EMPTY;
    let mut bundle_identifier_value = StrRef::EMPTY;
    let mut timestamp = CompactDate::default();
    let mut patient = Patient::default();
    let mut author = Organization::default();
    let mut custodian = Organization::default();
    let mut date = CompactDate::default();
    let mut empty_reason_allergies = 0u8;
    let mut empty_reason_medications = 0u8;
    let mut empty_reason_problems = 0u8;

    if let Some(bundle_node) = bundle_opt {
        has_clinical = true;
        let bundle = parse_bundle_envelope(&doc, m, bundle_node, "document", true, true)?;
        subsetted = parse_bundle_subsetted_tag(&doc, bundle_node)?;

        if let Some(ident_node) = bundle.identifier {
            let (sys_opt, val) = parse_identifier(&doc, ident_node, MAX_STR_LEN)?;
            has_bundle_identifier = true;
            bundle_identifier_value = push_model_str(m, &mut pool, val, MAX_STR_LEN)?;
            if let Some(sys) = sys_opt {
                has_bundle_identifier_system = true;
                bundle_identifier_system = push_model_str(m, &mut pool, sys, MAX_STR_LEN)?;
            }
        }

        let accounted = alloc::<M, u8>(m, bundle.len())?;

        // Entry[0] MUST be Composition
        let comp_entry = bundle.entry(0).ok_or(malformed("Bundle.entry[0] missing"))?;
        let comp_node = comp_entry.resource;
        check_ips_resource(
            &doc,
            comp_node,
            "Composition",
            &["status", "type", "subject", "date", "author", "title", "custodian", "section"],
        )?;
        mark_entry_once(accounted, 0)?;

        if doc.req_str(comp_node, "status", 16)? != "final" {
            return Err(malformed("Composition.status must be \"final\""));
        }

        // Verify Composition.type contains LOINC 60591-5
        let type_node = doc
            .get(comp_node, "type")
            .ok_or(malformed("Composition.type is required"))?;
        let type_cc = parse_codeable_concept(&doc, type_node, MAX_CODINGS_PER_CC, MAX_STR_LEN)?;
        let mut is_ips_doc = false;
        for i in 0..type_cc.coding_len() {
            if let Some(c) = type_cc.coding(&doc, i) {
                if c.system == Some(LOINC_SYSTEM) && c.code == Some("60591-5") {
                    is_ips_doc = true;
                    break;
                }
            }
        }
        if !is_ips_doc {
            return Err(malformed("Composition.type must be LOINC 60591-5"));
        }

        let _title = doc.req_str(comp_node, "title", MAX_STR_LEN)?;
        if _title.as_bytes().contains(&0) {
            return Err(malformed("Composition.title contains NUL byte"));
        }

        let comp_date_s = doc.req_str(comp_node, "date", 64)?;
        date = parse_instant_compact_date(m, &mut pool, comp_date_s)?;

        // Fold Bundle.timestamp to None if equal to expanded Composition.date
        if let Some(ts_ref) = bundle.timestamp {
            let ts_s = doc.str_from_ref(ts_ref);
            if !ts_s.as_bytes().contains(&b'T') {
                return Err(malformed("Bundle.timestamp must be a FHIR instant"));
            }
            let ts_cd = parse_instant_compact_date(m, &mut pool, ts_s)?;
            if !expanded_instant_eq(m, &pool, ts_cd, date)? {
                timestamp = ts_cd;
            }
        }

        // Resolve Composition.subject -> Patient
        let subj_node = doc
            .get(comp_node, "subject")
            .ok_or(malformed("Composition.subject is required"))?;
        let subj_ref = parse_reference(&doc, subj_node)?;
        let pat_idx = bundle
            .resolve_ref(&doc, subj_ref)
            .ok_or(malformed("dangling Composition.subject reference"))?;
        mark_entry_once(accounted, pat_idx)?;
        let pat_entry = bundle.entry(pat_idx).ok_or(malformed("missing Patient entry"))?;
        patient = parse_fhir_patient(&doc, pat_entry.resource, m, &mut pool, &mut givens)?;

        // Resolve Composition.author[0] -> Organization
        let auth_node = req_singleton_array(
            &doc,
            comp_node,
            "author",
            "Composition.author must have exactly 1 entry",
        )?;
        let auth_ref = parse_reference(&doc, auth_node)?;
        let author_idx = bundle
            .resolve_ref(&doc, auth_ref)
            .ok_or(malformed("dangling Composition.author reference"))?;
        mark_entry_once(accounted, author_idx)?;
        let auth_entry = bundle.entry(author_idx).ok_or(malformed("missing Author Organization"))?;
        author = parse_fhir_org(&doc, auth_entry.resource, m, &mut pool)?;

        // Resolve Composition.custodian -> Organization (optional distinct custodian)
        let cust_node = doc
            .get(comp_node, "custodian")
            .ok_or(malformed("Composition.custodian is required"))?;
        let cust_ref = parse_reference(&doc, cust_node)?;
        let custodian_idx = bundle
            .resolve_ref(&doc, cust_ref)
            .ok_or(malformed("dangling Composition.custodian reference"))?;
        if custodian_idx != author_idx {
            mark_entry_once(accounted, custodian_idx)?;
            let cust_entry =
                bundle.entry(custodian_idx).ok_or(malformed("missing Custodian Organization"))?;
            custodian = parse_fhir_org(&doc, cust_entry.resource, m, &mut pool)?;
        }

        // Walk Composition.section[] strictly
        let sec_arr = doc
            .get_array(comp_node, "section")
            .ok_or(malformed("Composition.section is required"))?;
        if sec_arr.is_empty() {
            return Err(malformed("Composition.section must not be empty"));
        }

        let mut seen_mask: u16 = 0;
        for &sec_node in sec_arr {
            check_keys(&doc, sec_node, &["title", "code", "text", "entry", "emptyReason"])?;
            let sec_title = doc.req_str(sec_node, "title", MAX_STR_LEN)?;
            if sec_title.as_bytes().contains(&0) {
                return Err(malformed("Composition.section.title contains NUL byte"));
            }
            let text_node = doc
                .get(sec_node, "text")
                .ok_or(malformed("Composition.section.text is required"))?;
            check_generated_narrative(&doc, text_node)?;

            let code_node = doc
                .get(sec_node, "code")
                .ok_or(malformed("Composition.section.code is required"))?;
            let sec_id = classify_section_code(&doc, code_node)?;
            let sec_bit = 1u16 << ((sec_id as u32) & 15);
            if (seen_mask & sec_bit) != 0 {
                return Err(malformed("duplicate Composition.section code"));
            }
            seen_mask |= sec_bit;

            let entry_opt = doc.get(sec_node, "entry");
            let empty_opt = doc.get(sec_node, "emptyReason");
            let is_mandatory = sec_id < 3;

            if is_mandatory {
                match (entry_opt, empty_opt) {
                    (Some(_), Some(_)) => {
                        return Err(malformed(
                            "Composition.section cannot have both entry and emptyReason",
                        ));
                    }
                    (None, None) => {
                        return Err(malformed(
                            "mandatory Composition.section requires entry or emptyReason",
                        ));
                    }
                    (None, Some(er_node)) => {
                        let er = parse_empty_reason_cc(&doc, er_node)?;
                        match sec_id {
                            0 => empty_reason_allergies = er,
                            1 => empty_reason_medications = er,
                            _ => empty_reason_problems = er,
                        }
                        continue;
                    }
                    (Some(_), None) => {}
                }
            } else {
                if empty_opt.is_some() {
                    return Err(malformed(
                        "optional Composition.section cannot have emptyReason",
                    ));
                }
                if entry_opt.is_none() {
                    return Err(malformed("optional Composition.section requires entry"));
                }
            }

            let entry_refs = doc
                .as_array(entry_opt.ok_or(malformed("missing section.entry"))?)
                .ok_or(malformed("Composition.section.entry must be an array"))?;
            if entry_refs.is_empty() {
                return Err(malformed("Composition.section.entry must not be empty"));
            }

            // Track pregnancy status hasMember ordering invariant (statuses with EDD must not follow status without EDD)
            let mut saw_preg_status_without_edd = false;

            for &ref_node in entry_refs {
                let ref_s = parse_reference(&doc, ref_node)?;
                let idx = bundle
                    .resolve_ref(&doc, ref_s)
                    .ok_or(malformed("dangling Composition.section.entry reference"))?;
                mark_entry_once(accounted, idx)?;
                let target = bundle.entry(idx).ok_or(malformed("missing Bundle entry"))?;
                let rnode = target.resource;

                match sec_id {
                    0 => {
                        if allergies.n >= MAX_ALLERGIES {
                            return Err(limit("too many allergies"));
                        }
                        let al = parse_fhir_allergy(
                            &doc,
                            &bundle,
                            rnode,
                            pat_idx,
                            m,
                            &mut pool,
                            &mut codings,
                        )?;
                        allergies.push(m, al)?;
                    }
                    1 => {
                        if medications.n >= MAX_MEDS {
                            return Err(limit("too many medications"));
                        }
                        let med = parse_fhir_medication_entry(
                            &doc,
                            &bundle,
                            rnode,
                            pat_idx,
                            accounted,
                            m,
                            &mut pool,
                            &mut codings,
                        )?;
                        medications.push(m, med)?;
                    }
                    2 => {
                        if problems.n >= MAX_PROBLEMS {
                            return Err(limit("too many problems"));
                        }
                        let pr = parse_fhir_condition(
                            &doc,
                            &bundle,
                            rnode,
                            pat_idx,
                            m,
                            &mut pool,
                            &mut codings,
                        )?;
                        problems.push(m, pr)?;
                    }
                    3 => {
                        if immunizations.n >= MAX_IMMS {
                            return Err(limit("too many immunizations"));
                        }
                        let im = parse_fhir_immunization(
                            &doc,
                            &bundle,
                            rnode,
                            pat_idx,
                            m,
                            &mut pool,
                            &mut codings,
                        )?;
                        immunizations.push(m, im)?;
                    }
                    4 => {
                        if procedures.n >= MAX_PROCS {
                            return Err(limit("too many procedures"));
                        }
                        let pr = parse_fhir_procedure(
                            &doc,
                            &bundle,
                            rnode,
                            pat_idx,
                            m,
                            &mut pool,
                            &mut codings,
                        )?;
                        procedures.push(m, pr)?;
                    }
                    5 => {
                        if results.n >= MAX_RESULTS {
                            return Err(limit("too many results"));
                        }
                        let (obs, _) = parse_fhir_obs(
                            &doc,
                            &bundle,
                            rnode,
                            pat_idx,
                            author_idx,
                            custodian_idx,
                            m,
                            &mut pool,
                            &mut codings,
                            &mut components,
                            ObsSection::Result,
                        )?;
                        results.push(m, obs)?;
                    }
                    6 => {
                        if vital_signs.n >= MAX_VITALS {
                            return Err(limit("too many vitalSigns"));
                        }
                        let (obs, _) = parse_fhir_obs(
                            &doc,
                            &bundle,
                            rnode,
                            pat_idx,
                            author_idx,
                            custodian_idx,
                            m,
                            &mut pool,
                            &mut codings,
                            &mut components,
                            ObsSection::VitalSign,
                        )?;
                        vital_signs.push(m, obs)?;
                    }
                    7 => {
                        if devices.n >= MAX_DEVICES {
                            return Err(limit("too many devices"));
                        }
                        let dv = parse_fhir_device_use(
                            &doc,
                            &bundle,
                            rnode,
                            pat_idx,
                            accounted,
                            m,
                            &mut pool,
                            &mut codings,
                        )?;
                        devices.push(m, dv)?;
                    }
                    8 => {
                        if social_history.n >= MAX_SOCIAL {
                            return Err(limit("too many socialHistory entries"));
                        }
                        let (obs, _) = parse_fhir_obs(
                            &doc,
                            &bundle,
                            rnode,
                            pat_idx,
                            author_idx,
                            custodian_idx,
                            m,
                            &mut pool,
                            &mut codings,
                            &mut components,
                            ObsSection::SocialHistory,
                        )?;
                        social_history.push(m, obs)?;
                    }
                    9 => {
                        if pregnancy.n >= MAX_PREGNANCY {
                            return Err(limit("too many pregnancy entries"));
                        }
                        let (obs, hm_opt) = parse_fhir_obs(
                            &doc,
                            &bundle,
                            rnode,
                            pat_idx,
                            author_idx,
                            custodian_idx,
                            m,
                            &mut pool,
                            &mut codings,
                            &mut components,
                            ObsSection::Pregnancy,
                        )?;
                        let kind = classify_pregnancy(&pool, &codings, obs.code);
                        if kind == Some(PregnancyKind::Status) {
                            if hm_opt.is_some() && saw_preg_status_without_edd {
                                return Err(malformed(
                                    "PregnancyStatus with hasMember cannot follow PregnancyStatus without hasMember",
                                ));
                            }
                            if hm_opt.is_none() {
                                saw_preg_status_without_edd = true;
                            }
                        }
                        pregnancy.push(m, obs)?;
                        if let Some(edd_idx) = hm_opt {
                            if pregnancy.n >= MAX_PREGNANCY {
                                return Err(limit("too many pregnancy entries"));
                            }
                            mark_entry_once(accounted, edd_idx)?;
                            let edd_entry =
                                bundle.entry(edd_idx).ok_or(malformed("missing Pregnancy EDD"))?;
                            let (edd_obs, edd_hm) = parse_fhir_obs(
                                &doc,
                                &bundle,
                                edd_entry.resource,
                                pat_idx,
                                author_idx,
                                custodian_idx,
                                m,
                                &mut pool,
                                &mut codings,
                                &mut components,
                                ObsSection::Pregnancy,
                            )?;
                            if edd_hm.is_some()
                                || classify_pregnancy(&pool, &codings, edd_obs.code)
                                    != Some(PregnancyKind::Edd)
                            {
                                return Err(malformed(
                                    "PregnancyStatus.hasMember must reference a PregnancyEdd Observation",
                                ));
                            }
                            pregnancy.push(m, edd_obs)?;
                        }
                    }
                    10 => {
                        if advance_directives.n >= MAX_ADVANCE_DIRECTIVES {
                            return Err(limit("too many advanceDirectives"));
                        }
                        let ad = parse_fhir_consent(
                            &doc,
                            &bundle,
                            rnode,
                            pat_idx,
                            m,
                            &mut pool,
                            &mut codings,
                            &mut provision_actions,
                            &mut provision_purposes,
                            &mut provision_codes,
                        )?;
                        advance_directives.push(m, ad)?;
                    }
                    _ => {
                        if alerts.n >= MAX_ALERTS {
                            return Err(limit("too many alerts"));
                        }
                        let al = parse_fhir_flag(
                            &doc,
                            &bundle,
                            rnode,
                            pat_idx,
                            m,
                            &mut pool,
                            &mut codings,
                        )?;
                        alerts.push(m, al)?;
                    }
                }
            }
        }

        // Verify all 3 mandatory IPS sections (Allergies, Medications, Problems) are present
        if (seen_mask & 0b111) != 0b111 {
            return Err(malformed(
                "Composition must include all 3 mandatory IPS sections (Allergies 48765-2, Medications 10160-0, Problems 11450-4)",
            ));
        }

        // Verify EVERY Bundle.entry[] was accounted for (rejects 2nd Patient, ImagingStudy, orphan entries, etc.)
        for &flag in accounted.iter() {
            if flag == 0 {
                return Err(malformed("unreferenced or unsupported entry in Bundle"));
            }
        }
    }

    Ok(Model {
        pool,
        codings,
        givens,
        components,
        provision_actions,
        provision_purposes,
        provision_codes,
        has_clinical,
        subsetted,
        has_bundle_identifier,
        has_bundle_identifier_system,
        bundle_identifier_system,
        bundle_identifier_value,
        timestamp,
        patient,
        author,
        custodian,
        date,
        empty_reason_allergies,
        empty_reason_medications,
        empty_reason_problems,
        problems,
        allergies,
        medications,
        immunizations,
        procedures,
        results,
        vital_signs,
        devices,
        social_history,
        pregnancy,
        advance_directives,
        alerts,
        shlink,
    })
}
