//! Strict `#![no_std]`, zero-float, zero-panic Full FHIR Lockdown parser for `bp-smbp`.
//!
//! Accepts ONLY the canonical CODEC-ABI v0.2 card-contents envelope:
//! `{ "bundle": <Shc2BpSmbpBundle>, "shlink"?: <ShlInput> }`.
//!
//! Strictly validates every resource against the closed `Shc2BpSmbpBundle` profile family
//! (`Patient`, optional `Device`, optional `Goal`, `1..=512` BP reading `Observation`s,
//! optional paired standalone heart rate `Observation`s, and optional `codec-derived`
//! average/category `Observation`s whose computed values are verified against the primary readings),
//! then infers canonical wire defaults for bit-for-bit `shc_encode(shc_decode(wire)) === wire`.

use crate::model::*;
use crate::stats::{classify_acc_aha_2017, compute_summary, BpSummary, WindowAvg};
use shc2_codec_kit::fhir_bundle::{
    check_domain_resource_closed, check_keys, check_no_unexpected_primitive_exts,
    parse_annotation, parse_bundle_envelope, parse_card_input, parse_codeable_concept,
    parse_identifier, parse_period, parse_quantity_raw, parse_reference, CardInput, JsonDoc,
    NodeId, ParsedBundle, ParsedCodeableConcept, CODEC_DERIVED_CODE, CODEC_PROVENANCE_SYSTEM,
};
use shc2_codec_kit::mem::*;

const LOINC: &str = "http://loinc.org";
const UCUM: &str = "http://unitsofmeasure.org";
const SNOMED: &str = "http://snomed.info/sct";
const OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";
const OBS_INTERP: &str = "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
const BP_SMBP_CS: &str = "https://lab.smarthealth.cards/CodeSystem/bp-smbp";
const CARDX_NUM_MEAS_EXT: &str =
    "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt";

fn check_text_strict(s: &str, max_len: usize, err_msg: &'static str) -> R<()> {
    let b = s.as_bytes();
    if b.is_empty() {
        return Err(malformed(err_msg));
    }
    if b.len() > max_len {
        return Err(limit(err_msg));
    }
    if !valid_text(b, max_len) {
        return Err(malformed(err_msg));
    }
    Ok(())
}

fn push_checked_text<M: Mem>(
    mem: &mut M,
    buf: &mut Buf,
    s: &str,
    max_len: usize,
    err_msg: &'static str,
) -> R<StrRef> {
    check_text_strict(s, max_len, err_msg)?;
    buf.push_str(mem, s.as_bytes())
}

fn check_meta_no_tag(doc: &JsonDoc, res_node: NodeId) -> R<()> {
    if let Some(meta) = doc.get_object(res_node, "meta") {
        if doc.get(meta, "tag").is_some() {
            return Err(malformed("meta.tag is not allowed on non-derived resources"));
        }
    }
    Ok(())
}

fn check_derived_meta_tag(doc: &JsonDoc, res_node: NodeId) -> R<()> {
    if let Some(meta) = doc.get_object(res_node, "meta") {
        if let Some(tags) = doc.get_array(meta, "tag") {
            if tags.len() != 1 {
                return Err(malformed("derived Observation meta.tag must have at most 1 entry"));
            }
            let t0 = at(tags, 0);
            if doc.get_str(t0, "system") != Some(CODEC_PROVENANCE_SYSTEM)
                || doc.get_str(t0, "code") != Some(CODEC_DERIVED_CODE)
            {
                return Err(malformed("derived Observation meta.tag must be codec-derived"));
            }
        }
    }
    Ok(())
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

fn validate_closed_cc<'a>(doc: &'a JsonDoc, node: NodeId) -> R<ParsedCodeableConcept<'a>> {
    let cc = parse_codeable_concept(doc, node, MAX_CC_CODINGS, MAX_CC_TEXT_LEN)?;
    if let Some(t) = cc.text {
        check_text_strict(t, MAX_CC_TEXT_LEN, "invalid CodeableConcept.text")?;
    }
    for i in 0..cc.coding_len() {
        let Some(c) = cc.coding(doc, i) else {
            return Err(malformed("invalid Coding"));
        };
        if let Some(s) = c.system {
            check_text_strict(s, MAX_CC_SYSTEM_LEN, "invalid Coding.system")?;
        }
        if let Some(code) = c.code {
            check_text_strict(code, MAX_CC_CODE_LEN, "invalid Coding.code")?;
        }
        if let Some(disp) = c.display {
            check_text_strict(disp, MAX_CC_DISPLAY_LEN, "invalid Coding.display")?;
        }
    }
    Ok(cc)
}

fn cc_has_coding(doc: &JsonDoc, cc: &ParsedCodeableConcept<'_>, system: &str, code: &str) -> bool {
    for i in 0..cc.coding_len() {
        if let Some(c) = cc.coding(doc, i) {
            if c.system == Some(system) && c.code == Some(code) {
                return true;
            }
        }
    }
    false
}

fn cc_is_single_coding(
    doc: &JsonDoc,
    cc: &ParsedCodeableConcept<'_>,
    system: &str,
    code: &str,
) -> bool {
    if cc.coding_len() != 1 {
        return false;
    }
    match cc.coding(doc, 0) {
        Some(c) => c.system == Some(system) && c.code == Some(code),
        None => false,
    }
}

fn store_custom_cc<M: Mem>(
    doc: &JsonDoc,
    cc: &ParsedCodeableConcept<'_>,
    mem: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<CustomCc> {
    if codings.n > u16::MAX as usize {
        return Err(limit("too many codings in card"));
    }
    let coding_start = codings.n as u16;
    let n = cc.coding_len();
    for i in 0..n {
        let Some(c) = cc.coding(doc, i) else {
            return Err(malformed("invalid Coding"));
        };
        let (has_system, system) = if let Some(s) = c.system {
            (true, text.push_str(mem, s.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        let (has_code, code) = if let Some(s) = c.code {
            (true, text.push_str(mem, s.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        let (has_display, display) = if let Some(s) = c.display {
            (true, text.push_str(mem, s.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        codings.push(
            mem,
            Coding {
                has_system,
                system,
                has_code,
                code,
                has_display,
                display,
            },
        )?;
    }
    let (has_text, cc_text) = if let Some(t) = cc.text {
        (true, text.push_str(mem, t.as_bytes())?)
    } else {
        (false, StrRef::EMPTY)
    };
    Ok(CustomCc {
        coding_start,
        coding_len: n as u8,
        has_text,
        text: cc_text,
    })
}

fn parse_arm_cc<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    mem: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<(u8, CustomCc)> {
    let cc = validate_closed_cc(doc, node)?;
    if cc.text.is_none() && cc.coding_len() == 1 {
        if let Some(c0) = cc.coding(doc, 0) {
            if c0.system == Some(SNOMED) {
                if c0.code == Some("368208006")
                    && (c0.display.is_none() || c0.display == Some("Left upper arm structure"))
                {
                    return Ok((ARM_LEFT, CustomCc::default()));
                }
                if c0.code == Some("368209003")
                    && (c0.display.is_none() || c0.display == Some("Right upper arm structure"))
                {
                    return Ok((ARM_RIGHT, CustomCc::default()));
                }
            }
        }
    }
    let custom = store_custom_cc(doc, &cc, mem, text, codings)?;
    Ok((ARM_CUSTOM, custom))
}

fn parse_posture_cc<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    mem: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<(u8, CustomCc)> {
    let cc = validate_closed_cc(doc, node)?;
    if cc.text.is_none() && cc.coding_len() == 1 {
        if let Some(c0) = cc.coding(doc, 0) {
            if c0.system == Some(SNOMED) {
                if c0.code == Some("33586001")
                    && (c0.display.is_none() || c0.display == Some("Sitting position"))
                {
                    return Ok((POSTURE_SITTING, CustomCc::default()));
                }
                if c0.code == Some("10904000")
                    && (c0.display.is_none()
                        || c0.display == Some("Orthostatic body position")
                        || c0.display == Some("Standing position"))
                {
                    return Ok((POSTURE_STANDING, CustomCc::default()));
                }
                if c0.code == Some("40199007")
                    && (c0.display.is_none() || c0.display == Some("Supine body position"))
                {
                    return Ok((POSTURE_SUPINE, CustomCc::default()));
                }
            }
        }
    }
    let custom = store_custom_cc(doc, &cc, mem, text, codings)?;
    Ok((POSTURE_CUSTOM, custom))
}

fn parse_cuff_cc<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    mem: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<(u8, CustomCc)> {
    let cc = validate_closed_cc(doc, node)?;
    if cc.text.is_none() && cc.coding_len() == 1 {
        if let Some(c0) = cc.coding(doc, 0) {
            if c0.system == Some(BP_SMBP_CS) {
                let matched = match c0.code {
                    Some("cuff-pediatric")
                        if c0.display.is_none() || c0.display == Some("Pediatric") =>
                    {
                        Some(CUFF_PEDIATRIC)
                    }
                    Some("cuff-small")
                        if c0.display.is_none() || c0.display == Some("Small adult") =>
                    {
                        Some(CUFF_SMALL)
                    }
                    Some("cuff-standard")
                        if c0.display.is_none() || c0.display == Some("Standard adult") =>
                    {
                        Some(CUFF_STANDARD)
                    }
                    Some("cuff-large")
                        if c0.display.is_none() || c0.display == Some("Large adult") =>
                    {
                        Some(CUFF_LARGE)
                    }
                    Some("cuff-xl")
                        if c0.display.is_none() || c0.display == Some("Extra-large adult") =>
                    {
                        Some(CUFF_XL)
                    }
                    _ => None,
                };
                if let Some(code) = matched {
                    return Ok((code, CustomCc::default()));
                }
            }
        }
    }
    let custom = store_custom_cc(doc, &cc, mem, text, codings)?;
    Ok((CUFF_CUSTOM, custom))
}

fn check_vital_signs_category(doc: &JsonDoc, res_node: NodeId) -> R<()> {
    let arr = doc
        .get_array(res_node, "category")
        .ok_or(malformed("Observation.category is required"))?;
    if arr.len() != 1 {
        return Err(malformed("Observation.category must have exactly 1 entry"));
    }
    let cc = validate_closed_cc(doc, at(arr, 0))?;
    if !cc_has_coding(doc, &cc, OBS_CAT, "vital-signs") {
        return Err(malformed("Observation.category must be vital-signs"));
    }
    Ok(())
}

fn parse_strict_ucum_int_quantity(
    doc: &JsonDoc,
    node: NodeId,
    expected_code: &str,
    expected_comparator: Option<&str>,
    min_val: u64,
    max_val: u64,
    err_msg: &'static str,
) -> R<u64> {
    let q = parse_quantity_raw(doc, node, expected_comparator.is_some())?;
    if q.comparator != expected_comparator {
        return Err(malformed(err_msg));
    }
    if q.system != Some(UCUM) || q.code != Some(expected_code) {
        return Err(malformed(err_msg));
    }
    let unit = q.unit.ok_or(malformed(err_msg))?;
    check_text_strict(unit, 32, err_msg)?;
    let val_node = doc.get(node, "value").ok_or(malformed(err_msg))?;
    let v = doc.as_strict_u64(val_node).ok_or(malformed(err_msg))?;
    if v < min_val || v > max_val {
        return Err(malformed(err_msg));
    }
    Ok(v)
}

fn parse_patient<M: Mem>(
    doc: &JsonDoc,
    res_node: NodeId,
    mem: &mut M,
    rec: &mut Record,
) -> R<()> {
    check_domain_resource_closed(doc, res_node, &["identifier", "name", "gender", "birthDate"], false)?;
    check_meta_no_tag(doc, res_node)?;

    if let Some(id_arr_node) = doc.get(res_node, "identifier") {
        let arr = doc
            .as_array(id_arr_node)
            .ok_or(malformed("Patient.identifier must be an array"))?;
        if arr.is_empty() {
            return Err(malformed("Patient.identifier must not be empty"));
        }
        if arr.len() > 1 {
            return Err(limit("Patient.identifier exceeds 1 entry"));
        }
        let (sys, val) = parse_identifier(doc, at(arr, 0), MAX_IDENT_LEN)?;
        if let Some(s) = sys {
            rec.pat_ident_system =
                push_checked_text(mem, &mut rec.text, s, MAX_IDENT_LEN, "invalid Patient.identifier.system")?;
        }
        rec.pat_ident_value =
            push_checked_text(mem, &mut rec.text, val, MAX_IDENT_LEN, "invalid Patient.identifier.value")?;
        rec.has_pat_identifier = true;
    }

    if let Some(name_arr_node) = doc.get(res_node, "name") {
        let arr = doc
            .as_array(name_arr_node)
            .ok_or(malformed("Patient.name must be an array"))?;
        if arr.is_empty() {
            return Err(malformed("Patient.name must not be empty"));
        }
        if arr.len() > 1 {
            return Err(limit("Patient.name exceeds 1 entry"));
        }
        let n0 = at(arr, 0);
        check_keys(doc, n0, &["family", "given"])?;
        if let Some(fam) = doc.opt_str(n0, "family", MAX_NAME_LEN)? {
            rec.pat_family =
                push_checked_text(mem, &mut rec.text, fam, MAX_NAME_LEN, "invalid Patient.name.family")?;
        }
        if let Some(g_node) = doc.get(n0, "given") {
            let g_arr = doc
                .as_array(g_node)
                .ok_or(malformed("Patient.name.given must be an array"))?;
            if g_arr.is_empty() {
                return Err(malformed("Patient.name.given must not be empty"));
            }
            if g_arr.len() > MAX_GIVEN {
                return Err(limit("Patient.name.given exceeds 4 items"));
            }
            for (k, &item) in g_arr.iter().enumerate() {
                let s = doc
                    .as_str(item)
                    .ok_or(malformed("Patient.name.given items must be strings"))?;
                let sr = push_checked_text(
                    mem,
                    &mut rec.text,
                    s,
                    MAX_NAME_LEN,
                    "invalid Patient.name.given item",
                )?;
                put(&mut rec.pat_given, k, sr);
            }
            rec.pat_ngiven = g_arr.len();
        }
        if rec.pat_family.is_empty() && rec.pat_ngiven == 0 {
            return Err(malformed("Patient.name requires family or given"));
        }
    }

    if let Some(g_node) = doc.get(res_node, "gender") {
        let gs = doc
            .as_str(g_node)
            .ok_or(malformed("Patient.gender must be a string"))?;
        rec.pat_gender = parse_gender(gs.as_bytes()).ok_or(malformed("invalid Patient.gender"))?;
    }

    if let Some(bd_node) = doc.get(res_node, "birthDate") {
        let bds = doc
            .as_str(bd_node)
            .ok_or(malformed("Patient.birthDate must be a string"))?;
        rec.pat_birth_day =
            parse_birth_date(bds.as_bytes()).ok_or(malformed("invalid Patient.birthDate"))?;
    }

    rec.has_patient = !rec.pat_family.is_empty()
        || rec.pat_ngiven > 0
        || rec.pat_birth_day != BIRTH_DATE_NONE
        || rec.pat_gender != GENDER_NONE
        || rec.has_pat_identifier;
    Ok(())
}

fn parse_device<M: Mem>(
    doc: &JsonDoc,
    res_node: NodeId,
    mem: &mut M,
    rec: &mut Record,
) -> R<()> {
    check_domain_resource_closed(
        doc,
        res_node,
        &[
            "udiCarrier",
            "manufacturer",
            "serialNumber",
            "deviceName",
            "modelNumber",
            "type",
        ],
        false,
    )?;
    check_meta_no_tag(doc, res_node)?;

    let dn_arr = doc
        .get_array(res_node, "deviceName")
        .ok_or(malformed("Device.deviceName is required"))?;
    if dn_arr.len() != 1 {
        return Err(malformed("Device.deviceName must have exactly 1 entry"));
    }
    let dn0 = at(dn_arr, 0);
    check_keys(doc, dn0, &["name", "type"])?;
    let dn_name = doc.req_str(dn0, "name", MAX_DEVICE_NAME_LEN)?;
    rec.dev_name = push_checked_text(
        mem,
        &mut rec.text,
        dn_name,
        MAX_DEVICE_NAME_LEN,
        "invalid Device.deviceName.name",
    )?;
    let dn_type = doc.req_str(dn0, "type", 32)?;
    if dn_type != "user-friendly-name" {
        return Err(malformed("Device.deviceName.type must be \"user-friendly-name\""));
    }

    if let Some(mfr) = doc.opt_str(res_node, "manufacturer", MAX_DEVICE_FIELD_LEN)? {
        rec.dev_manufacturer = push_checked_text(
            mem,
            &mut rec.text,
            mfr,
            MAX_DEVICE_FIELD_LEN,
            "invalid Device.manufacturer",
        )?;
    }
    if let Some(mdl) = doc.opt_str(res_node, "modelNumber", MAX_DEVICE_FIELD_LEN)? {
        rec.dev_model = push_checked_text(
            mem,
            &mut rec.text,
            mdl,
            MAX_DEVICE_FIELD_LEN,
            "invalid Device.modelNumber",
        )?;
    }
    if let Some(ser) = doc.opt_str(res_node, "serialNumber", MAX_DEVICE_FIELD_LEN)? {
        rec.dev_serial = push_checked_text(
            mem,
            &mut rec.text,
            ser,
            MAX_DEVICE_FIELD_LEN,
            "invalid Device.serialNumber",
        )?;
    }
    if let Some(udi_node) = doc.get(res_node, "udiCarrier") {
        let udi_arr = doc
            .as_array(udi_node)
            .ok_or(malformed("Device.udiCarrier must be an array"))?;
        if udi_arr.len() != 1 {
            return Err(malformed("Device.udiCarrier must have exactly 1 entry"));
        }
        let u0 = at(udi_arr, 0);
        check_keys(doc, u0, &["carrierHRF"])?;
        let hrf = doc.req_str(u0, "carrierHRF", MAX_UDI_LEN)?;
        rec.dev_udi = push_checked_text(
            mem,
            &mut rec.text,
            hrf,
            MAX_UDI_LEN,
            "invalid Device.udiCarrier.carrierHRF",
        )?;
    }
    if let Some(ty_node) = doc.get(res_node, "type") {
        let _ = validate_closed_cc(doc, ty_node)?;
    }

    rec.has_device = true;
    Ok(())
}

fn parse_goal(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    res_node: NodeId,
    patient_idx: usize,
    rec: &mut Record,
) -> R<()> {
    check_domain_resource_closed(
        doc,
        res_node,
        &["lifecycleStatus", "description", "subject", "target"],
        false,
    )?;
    check_meta_no_tag(doc, res_node)?;

    if doc.get_str(res_node, "lifecycleStatus") != Some("active") {
        return Err(malformed("Goal.lifecycleStatus must be \"active\""));
    }

    let desc_node = doc
        .get(res_node, "description")
        .ok_or(malformed("Goal.description is required"))?;
    let _ = validate_closed_cc(doc, desc_node)?;

    let subj_node = doc
        .get(res_node, "subject")
        .ok_or(malformed("Goal.subject is required"))?;
    resolve_ref_exact(doc, bundle, subj_node, patient_idx, "Goal.subject must resolve to Patient")?;

    let targets = doc
        .get_array(res_node, "target")
        .ok_or(malformed("Goal.target is required"))?;
    if targets.len() != 2 {
        return Err(malformed("Goal.target must have exactly 2 entries (systolic and diastolic)"));
    }

    let mut sys_opt: Option<u16> = None;
    let mut dia_opt: Option<u16> = None;
    for &tn in targets {
        check_keys(doc, tn, &["measure", "detailQuantity"])?;
        let m_node = doc
            .get(tn, "measure")
            .ok_or(malformed("Goal.target.measure is required"))?;
        let mcc = validate_closed_cc(doc, m_node)?;
        let dq_node = doc
            .get(tn, "detailQuantity")
            .ok_or(malformed("Goal.target.detailQuantity is required"))?;

        if cc_has_coding(doc, &mcc, LOINC, "8480-6") {
            if sys_opt.is_some() {
                return Err(malformed("duplicate Goal systolic target"));
            }
            let v = parse_strict_ucum_int_quantity(
                doc,
                dq_node,
                "mm[Hg]",
                Some("<"),
                MIN_TARGET_SYS as u64,
                MAX_TARGET_SYS as u64,
                "invalid Goal systolic detailQuantity",
            )?;
            sys_opt = Some(v as u16);
        } else if cc_has_coding(doc, &mcc, LOINC, "8462-4") {
            if dia_opt.is_some() {
                return Err(malformed("duplicate Goal diastolic target"));
            }
            let v = parse_strict_ucum_int_quantity(
                doc,
                dq_node,
                "mm[Hg]",
                Some("<"),
                MIN_TARGET_DIA as u64,
                MAX_TARGET_DIA as u64,
                "invalid Goal diastolic detailQuantity",
            )?;
            dia_opt = Some(v as u16);
        } else {
            return Err(malformed("Goal.target.measure must be LOINC 8480-6 or 8462-4"));
        }
    }

    let (Some(sys), Some(dia)) = (sys_opt, dia_opt) else {
        return Err(malformed("Goal requires both systolic and diastolic targets"));
    };
    if dia >= sys {
        return Err(malformed("Goal target diastolic must be < systolic"));
    }
    rec.has_target = true;
    rec.target_sys = sys;
    rec.target_dia = dia;
    Ok(())
}

fn parse_bp_reading<M: Mem>(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    res_node: NodeId,
    patient_idx: usize,
    device_idx: Option<usize>,
    mem: &mut M,
    rec: &mut Record,
) -> R<(Reading, i16)> {
    check_domain_resource_closed(
        doc,
        res_node,
        &[
            "status",
            "category",
            "code",
            "subject",
            "effectiveDateTime",
            "issued",
            "performer",
            "note",
            "bodySite",
            "device",
            "component",
        ],
        false,
    )?;
    check_meta_no_tag(doc, res_node)?;

    if doc.get_str(res_node, "status") != Some("final") {
        return Err(malformed("BP reading Observation.status must be \"final\""));
    }
    check_vital_signs_category(doc, res_node)?;

    let code_node = doc
        .get(res_node, "code")
        .ok_or(malformed("Observation.code is required"))?;
    let code_cc = validate_closed_cc(doc, code_node)?;
    if !cc_has_coding(doc, &code_cc, LOINC, "85354-9") {
        return Err(malformed("BP reading Observation.code must carry LOINC 85354-9"));
    }

    let subj_node = doc
        .get(res_node, "subject")
        .ok_or(malformed("Observation.subject is required"))?;
    resolve_ref_exact(
        doc,
        bundle,
        subj_node,
        patient_idx,
        "Observation.subject must resolve to Patient",
    )?;

    let eff_str = doc.req_str(res_node, "effectiveDateTime", 32)?;
    let (time_min, utc_off) = parse_local_ts(eff_str.as_bytes())
        .ok_or(malformed("invalid BP reading effectiveDateTime"))?;

    let issued_str = doc.req_str(res_node, "issued", MAX_INSTANT_LEN)?;
    if !valid_instant(issued_str.as_bytes()) {
        return Err(malformed("invalid BP reading issued instant"));
    }

    let perf_arr = doc
        .get_array(res_node, "performer")
        .ok_or(malformed("Observation.performer is required"))?;
    if perf_arr.len() != 1 {
        return Err(malformed("Observation.performer must have exactly 1 entry"));
    }
    resolve_ref_exact(
        doc,
        bundle,
        at(perf_arr, 0),
        patient_idx,
        "Observation.performer must resolve to Patient",
    )?;

    let note = if let Some(n_node) = doc.get(res_node, "note") {
        let n_arr = doc
            .as_array(n_node)
            .ok_or(malformed("Observation.note must be an array"))?;
        if n_arr.len() != 1 {
            return Err(malformed("Observation.note must have 1 entry"));
        }
        let txt = parse_annotation(doc, at(n_arr, 0), MAX_NOTE_LEN)?;
        push_checked_text(mem, &mut rec.text, txt, MAX_NOTE_LEN, "invalid Observation.note")?
    } else {
        StrRef::EMPTY
    };

    let (arm, arm_cc) = if let Some(bs_node) = doc.get(res_node, "bodySite") {
        parse_arm_cc(doc, bs_node, mem, &mut rec.text, &mut rec.codings)?
    } else {
        (ARM_NONE, CustomCc::default())
    };

    if let Some(dev_ref) = doc.get(res_node, "device") {
        let Some(didx) = device_idx else {
            return Err(malformed("Observation.device reference has no Device entry in Bundle"));
        };
        resolve_ref_exact(
            doc,
            bundle,
            dev_ref,
            didx,
            "Observation.device must resolve to Bundle Device",
        )?;
    }

    let comps = doc
        .get_array(res_node, "component")
        .ok_or(malformed("BP reading Observation.component is required"))?;
    if comps.len() < 2 || comps.len() > 6 {
        return Err(malformed("BP reading Observation.component count out of range"));
    }

    let mut seen: u8 = 0;
    let mut systolic: u16 = 0;
    let mut diastolic: u16 = 0;
    let mut heart_rate: u16 = 0;
    let mut posture: u8 = POSTURE_NONE;
    let mut posture_cc = CustomCc::default();
    let mut cuff_size: u8 = CUFF_NONE;
    let mut cuff_cc = CustomCc::default();
    let mut irregular_pulse: u8 = 0;

    for &comp in comps {
        let cc_node = doc
            .get(comp, "code")
            .ok_or(malformed("component.code is required"))?;
        let ccc = validate_closed_cc(doc, cc_node)?;

        if cc_has_coding(doc, &ccc, LOINC, "8480-6") {
            if (seen & 1) != 0 {
                return Err(malformed("duplicate systolic BP component"));
            }
            seen |= 1;
            check_keys(doc, comp, &["code", "valueQuantity"])?;
            let vq = doc
                .get(comp, "valueQuantity")
                .ok_or(malformed("systolic component requires valueQuantity"))?;
            let v = parse_strict_ucum_int_quantity(
                doc,
                vq,
                "mm[Hg]",
                None,
                MIN_SYS as u64,
                MAX_SYS as u64,
                "invalid systolic BP valueQuantity",
            )?;
            systolic = v as u16;
        } else if cc_has_coding(doc, &ccc, LOINC, "8462-4") {
            if (seen & 2) != 0 {
                return Err(malformed("duplicate diastolic BP component"));
            }
            seen |= 2;
            check_keys(doc, comp, &["code", "valueQuantity"])?;
            let vq = doc
                .get(comp, "valueQuantity")
                .ok_or(malformed("diastolic component requires valueQuantity"))?;
            let v = parse_strict_ucum_int_quantity(
                doc,
                vq,
                "mm[Hg]",
                None,
                MIN_DIA as u64,
                MAX_DIA as u64,
                "invalid diastolic BP valueQuantity",
            )?;
            diastolic = v as u16;
        } else if cc_is_single_coding(doc, &ccc, LOINC, "8867-4") {
            if (seen & 4) != 0 {
                return Err(malformed("duplicate heart rate component"));
            }
            seen |= 4;
            check_keys(doc, comp, &["code", "valueQuantity"])?;
            let vq = doc
                .get(comp, "valueQuantity")
                .ok_or(malformed("heart rate component requires valueQuantity"))?;
            let v = parse_strict_ucum_int_quantity(
                doc,
                vq,
                "/min",
                None,
                MIN_HR as u64,
                MAX_HR as u64,
                "invalid heart rate valueQuantity",
            )?;
            heart_rate = v as u16;
        } else if cc_is_single_coding(doc, &ccc, LOINC, "8361-8") {
            if (seen & 8) != 0 {
                return Err(malformed("duplicate posture component"));
            }
            seen |= 8;
            check_keys(doc, comp, &["code", "valueCodeableConcept"])?;
            let vc = doc
                .get(comp, "valueCodeableConcept")
                .ok_or(malformed("posture component requires valueCodeableConcept"))?;
            let (p, pcc) = parse_posture_cc(doc, vc, mem, &mut rec.text, &mut rec.codings)?;
            posture = p;
            posture_cc = pcc;
        } else if cc_is_single_coding(doc, &ccc, LOINC, "8358-4") {
            if (seen & 16) != 0 {
                return Err(malformed("duplicate cuffSize component"));
            }
            seen |= 16;
            check_keys(doc, comp, &["code", "valueCodeableConcept"])?;
            let vc = doc
                .get(comp, "valueCodeableConcept")
                .ok_or(malformed("cuffSize component requires valueCodeableConcept"))?;
            let (c, ccc_val) = parse_cuff_cc(doc, vc, mem, &mut rec.text, &mut rec.codings)?;
            cuff_size = c;
            cuff_cc = ccc_val;
        } else if cc_is_single_coding(doc, &ccc, BP_SMBP_CS, "irregular-pulse") {
            if (seen & 32) != 0 {
                return Err(malformed("duplicate irregular-pulse component"));
            }
            seen |= 32;
            check_keys(doc, comp, &["code", "valueBoolean"])?;
            if doc.get_bool(comp, "valueBoolean") != Some(true) {
                return Err(malformed("irregular-pulse component requires valueBoolean: true"));
            }
            irregular_pulse = 1;
        } else {
            return Err(malformed("unsupported component in BP reading Observation"));
        }
    }

    if (seen & 3) != 3 {
        return Err(malformed("BP reading Observation requires systolic and diastolic components"));
    }
    if diastolic >= systolic {
        return Err(malformed("diastolic BP must be strictly less than systolic BP"));
    }

    Ok((
        Reading {
            time_min,
            systolic,
            diastolic,
            heart_rate,
            arm,
            arm_cc,
            posture,
            posture_cc,
            cuff_size,
            cuff_cc,
            irregular_pulse,
            note,
        },
        utc_off,
    ))
}

fn parse_standalone_hr(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    res_node: NodeId,
    patient_idx: usize,
    device_idx: Option<usize>,
    expected_utc_off: i16,
) -> R<(u32, u16)> {
    check_domain_resource_closed(
        doc,
        res_node,
        &[
            "status",
            "category",
            "code",
            "subject",
            "effectiveDateTime",
            "issued",
            "performer",
            "valueQuantity",
            "device",
        ],
        false,
    )?;
    check_meta_no_tag(doc, res_node)?;

    if doc.get_str(res_node, "status") != Some("final") {
        return Err(malformed("heart rate Observation.status must be \"final\""));
    }
    check_vital_signs_category(doc, res_node)?;

    let code_node = doc
        .get(res_node, "code")
        .ok_or(malformed("heart rate Observation.code is required"))?;
    let code_cc = validate_closed_cc(doc, code_node)?;
    if !cc_has_coding(doc, &code_cc, LOINC, "8867-4") {
        return Err(malformed("heart rate Observation.code must carry LOINC 8867-4"));
    }

    let subj_node = doc
        .get(res_node, "subject")
        .ok_or(malformed("heart rate Observation.subject is required"))?;
    resolve_ref_exact(
        doc,
        bundle,
        subj_node,
        patient_idx,
        "heart rate Observation.subject must resolve to Patient",
    )?;

    let eff_str = doc.req_str(res_node, "effectiveDateTime", 32)?;
    let (time_min, utc_off) = parse_local_ts(eff_str.as_bytes())
        .ok_or(malformed("invalid heart rate effectiveDateTime"))?;
    if utc_off != expected_utc_off {
        return Err(malformed("heart rate UTC offset does not match BP readings"));
    }

    if let Some(issued_str) = doc.opt_str(res_node, "issued", MAX_INSTANT_LEN)? {
        if !valid_instant(issued_str.as_bytes()) {
            return Err(malformed("invalid heart rate issued instant"));
        }
    }

    let perf_arr = doc
        .get_array(res_node, "performer")
        .ok_or(malformed("heart rate Observation.performer is required"))?;
    if perf_arr.len() != 1 {
        return Err(malformed("heart rate Observation.performer must have exactly 1 entry"));
    }
    resolve_ref_exact(
        doc,
        bundle,
        at(perf_arr, 0),
        patient_idx,
        "heart rate Observation.performer must resolve to Patient",
    )?;

    if let Some(dev_ref) = doc.get(res_node, "device") {
        let Some(didx) = device_idx else {
            return Err(malformed("heart rate Observation.device has no Device entry in Bundle"));
        };
        resolve_ref_exact(
            doc,
            bundle,
            dev_ref,
            didx,
            "heart rate Observation.device must resolve to Bundle Device",
        )?;
    }

    let vq = doc
        .get(res_node, "valueQuantity")
        .ok_or(malformed("heart rate Observation.valueQuantity is required"))?;
    let hr = parse_strict_ucum_int_quantity(
        doc,
        vq,
        "/min",
        None,
        MIN_HR as u64,
        MAX_HR as u64,
        "invalid standalone heart rate valueQuantity",
    )?;
    Ok((time_min, hr as u16))
}

fn window_matches(
    win: &WindowAvg,
    count: u32,
    start_min: u32,
    end_min: u32,
    avg_sys: u32,
    avg_dia: u32,
    avg_hr: Option<u32>,
) -> bool {
    if win.count != count
        || win.first_min != start_min
        || win.last_min != end_min
        || win.avg_sys != avg_sys
        || win.avg_dia != avg_dia
    {
        return false;
    }
    if win.hr_count > 0 {
        avg_hr == Some(win.avg_hr)
    } else {
        avg_hr.is_none()
    }
}

fn validate_average_obs(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    res_node: NodeId,
    patient_idx: usize,
    device_idx: Option<usize>,
    reading_indices: &Av<u32>,
    rec: &Record,
    summary: &crate::stats::BpSummary,
    seen_windows: &mut u8,
) -> R<()> {
    check_domain_resource_closed(
        doc,
        res_node,
        &[
            "extension",
            "status",
            "category",
            "code",
            "subject",
            "effectivePeriod",
            "issued",
            "performer",
            "interpretation",
            "note",
            "device",
            "derivedFrom",
            "component",
        ],
        false,
    )?;
    check_derived_meta_tag(doc, res_node)?;

    // CardX NumberOfMeasurementsExt (required, 1..1)
    let ext_arr = doc
        .get_array(res_node, "extension")
        .ok_or(malformed("average BP Observation requires NumberOfMeasurementsExt"))?;
    if ext_arr.len() != 1 {
        return Err(malformed("average BP Observation must have exactly 1 extension"));
    }
    let ext0 = at(ext_arr, 0);
    check_keys(doc, ext0, &["url", "valueInteger"])?;
    if doc.get_str(ext0, "url") != Some(CARDX_NUM_MEAS_EXT) {
        return Err(malformed("unexpected extension on average BP Observation"));
    }
    let num_node = doc
        .get(ext0, "valueInteger")
        .ok_or(malformed("NumberOfMeasurementsExt requires valueInteger"))?;
    let num_meas = doc
        .as_strict_u64(num_node)
        .ok_or(malformed("NumberOfMeasurementsExt.valueInteger must be a positive integer"))?;
    if num_meas == 0 || num_meas > MAX_READINGS as u64 {
        return Err(malformed("NumberOfMeasurementsExt out of range"));
    }

    if doc.get_str(res_node, "status") != Some("final") {
        return Err(malformed("average BP Observation.status must be \"final\""));
    }
    check_vital_signs_category(doc, res_node)?;

    let code_node = doc
        .get(res_node, "code")
        .ok_or(malformed("average BP Observation.code is required"))?;
    let code_cc = validate_closed_cc(doc, code_node)?;
    if !cc_has_coding(doc, &code_cc, LOINC, "96607-7") {
        return Err(malformed("average BP Observation.code must carry LOINC 96607-7"));
    }

    let subj_node = doc
        .get(res_node, "subject")
        .ok_or(malformed("average BP Observation.subject is required"))?;
    resolve_ref_exact(
        doc,
        bundle,
        subj_node,
        patient_idx,
        "average BP Observation.subject must resolve to Patient",
    )?;

    let ep_node = doc
        .get(res_node, "effectivePeriod")
        .ok_or(malformed("average BP Observation.effectivePeriod is required"))?;
    let (start_opt, end_opt) = parse_period(doc, ep_node)?;
    let (Some(start_s), Some(end_s)) = (start_opt, end_opt) else {
        return Err(malformed("average BP Observation.effectivePeriod requires start and end"));
    };
    let (start_min, start_off) = parse_local_ts(start_s.as_bytes())
        .ok_or(malformed("invalid average BP effectivePeriod.start"))?;
    let (end_min, end_off) = parse_local_ts(end_s.as_bytes())
        .ok_or(malformed("invalid average BP effectivePeriod.end"))?;
    if start_off != rec.utc_offset_min || end_off != rec.utc_offset_min || start_min > end_min {
        return Err(malformed("average BP effectivePeriod offset or bounds mismatch"));
    }

    let issued_str = doc.req_str(res_node, "issued", MAX_INSTANT_LEN)?;
    if !valid_instant(issued_str.as_bytes()) {
        return Err(malformed("invalid average BP issued instant"));
    }

    let perf_arr = doc
        .get_array(res_node, "performer")
        .ok_or(malformed("average BP Observation.performer is required"))?;
    if perf_arr.len() != 1 {
        return Err(malformed("average BP Observation.performer must have 1 entry"));
    }
    resolve_ref_exact(
        doc,
        bundle,
        at(perf_arr, 0),
        patient_idx,
        "average BP Observation.performer must resolve to Patient",
    )?;

    let mut interp_code_opt: Option<&str> = None;
    if let Some(i_node) = doc.get(res_node, "interpretation") {
        let i_arr = doc
            .as_array(i_node)
            .ok_or(malformed("average BP interpretation must be an array"))?;
        if i_arr.len() != 1 {
            return Err(malformed("average BP interpretation must have 1 entry"));
        }
        let icc = validate_closed_cc(doc, at(i_arr, 0))?;
        let mut found: Option<&str> = None;
        for k in 0..icc.coding_len() {
            if let Some(c) = icc.coding(doc, k) {
                if c.system == Some(OBS_INTERP) {
                    if let Some(code) = c.code {
                        if matches!(code, "N" | "A" | "H" | "HH") {
                            found = Some(code);
                        }
                    }
                }
            }
        }
        if found.is_none() {
            return Err(malformed("invalid average BP interpretation code"));
        }
        interp_code_opt = found;
    }

    if let Some(n_node) = doc.get(res_node, "note") {
        let n_arr = doc
            .as_array(n_node)
            .ok_or(malformed("average BP note must be an array"))?;
        if n_arr.len() != 1 {
            return Err(malformed("average BP note must have 1 entry"));
        }
        let txt = parse_annotation(doc, at(n_arr, 0), 256)?;
        check_text_strict(txt, 256, "invalid average BP note")?;
    }

    if let Some(dev_ref) = doc.get(res_node, "device") {
        let Some(didx) = device_idx else {
            return Err(malformed("average BP Observation.device has no Device entry in Bundle"));
        };
        resolve_ref_exact(
            doc,
            bundle,
            dev_ref,
            didx,
            "average BP Observation.device must resolve to Bundle Device",
        )?;
    }

    if let Some(df_node) = doc.get(res_node, "derivedFrom") {
        let df_arr = doc
            .as_array(df_node)
            .ok_or(malformed("average BP derivedFrom must be an array"))?;
        if df_arr.is_empty() || df_arr.len() > MAX_READINGS {
            return Err(malformed("average BP derivedFrom count out of range"));
        }
        for &ref_node in df_arr {
            let r = parse_reference(doc, ref_node)?;
            let Some(target_idx) = bundle.resolve_ref(doc, r) else {
                return Err(malformed("unresolved average BP derivedFrom reference"));
            };
            let mut is_reading = false;
            for &ri in reading_indices.as_slice() {
                if ri as usize == target_idx {
                    is_reading = true;
                    break;
                }
            }
            if !is_reading {
                return Err(malformed("average BP derivedFrom must reference BP reading"));
            }
        }
        if df_arr.len() as u64 != num_meas {
            return Err(malformed("average BP derivedFrom count does not match NumberOfMeasurements"));
        }
    }

    // Components: systolic (8480-6 / 96608-5), diastolic (8462-4 / 96609-3), optional HR (8867-4)
    let comps = doc
        .get_array(res_node, "component")
        .ok_or(malformed("average BP Observation.component is required"))?;
    if comps.len() < 2 || comps.len() > 3 {
        return Err(malformed("average BP Observation.component count out of range"));
    }

    let mut avg_sys_opt: Option<u32> = None;
    let mut avg_dia_opt: Option<u32> = None;
    let mut avg_hr_opt: Option<u32> = None;

    for &comp in comps {
        check_keys(doc, comp, &["code", "valueQuantity"])?;
        let cc_node = doc
            .get(comp, "code")
            .ok_or(malformed("average BP component.code is required"))?;
        let ccc = validate_closed_cc(doc, cc_node)?;
        let vq = doc
            .get(comp, "valueQuantity")
            .ok_or(malformed("average BP component.valueQuantity is required"))?;

        if cc_has_coding(doc, &ccc, LOINC, "8480-6") || cc_has_coding(doc, &ccc, LOINC, "96608-5") {
            if avg_sys_opt.is_some() {
                return Err(malformed("duplicate systolic component in average BP"));
            }
            let v = parse_strict_ucum_int_quantity(
                doc,
                vq,
                "mm[Hg]",
                None,
                MIN_SYS as u64,
                MAX_SYS as u64,
                "invalid average BP systolic valueQuantity",
            )?;
            avg_sys_opt = Some(v as u32);
        } else if cc_has_coding(doc, &ccc, LOINC, "8462-4")
            || cc_has_coding(doc, &ccc, LOINC, "96609-3")
        {
            if avg_dia_opt.is_some() {
                return Err(malformed("duplicate diastolic component in average BP"));
            }
            let v = parse_strict_ucum_int_quantity(
                doc,
                vq,
                "mm[Hg]",
                None,
                MIN_DIA as u64,
                MAX_DIA as u64,
                "invalid average BP diastolic valueQuantity",
            )?;
            avg_dia_opt = Some(v as u32);
        } else if cc_has_coding(doc, &ccc, LOINC, "8867-4") {
            if avg_hr_opt.is_some() {
                return Err(malformed("duplicate HR component in average BP"));
            }
            let v = parse_strict_ucum_int_quantity(
                doc,
                vq,
                "/min",
                None,
                MIN_HR as u64,
                MAX_HR as u64,
                "invalid average BP heart rate valueQuantity",
            )?;
            avg_hr_opt = Some(v as u32);
        } else {
            return Err(malformed("unsupported component in average BP Observation"));
        }
    }

    let (Some(avg_sys), Some(avg_dia)) = (avg_sys_opt, avg_dia_opt) else {
        return Err(malformed("average BP Observation requires systolic and diastolic components"));
    };

    let count = num_meas as u32;
    let id_opt = doc.get_str(res_node, "id");

    let check_overall_interp = || -> R<()> {
        if let Some(ic) = interp_code_opt {
            if ic.as_bytes() != summary.category.interp_code() {
                return Err(malformed("derived overall average interpretation mismatches computed category"));
            }
        }
        Ok(())
    };

    match id_opt {
        Some("bp-average-overall") => {
            if (*seen_windows & 1) != 0 {
                return Err(malformed("duplicate bp-average-overall Observation"));
            }
            if !window_matches(&summary.overall, count, start_min, end_min, avg_sys, avg_dia, avg_hr_opt) {
                return Err(malformed("derived bp-average-overall disagrees with primary readings"));
            }
            check_overall_interp()?;
            *seen_windows |= 1;
        }
        Some("bp-average-7d") => {
            if (*seen_windows & 2) != 0 || !summary.has_7d {
                return Err(malformed("unexpected or duplicate bp-average-7d Observation"));
            }
            if !window_matches(&summary.recent_7d, count, start_min, end_min, avg_sys, avg_dia, avg_hr_opt) {
                return Err(malformed("derived bp-average-7d disagrees with primary readings"));
            }
            *seen_windows |= 2;
        }
        Some("bp-average-am") => {
            if (*seen_windows & 4) != 0 || !summary.has_am {
                return Err(malformed("unexpected or duplicate bp-average-am Observation"));
            }
            if !window_matches(&summary.am, count, start_min, end_min, avg_sys, avg_dia, avg_hr_opt) {
                return Err(malformed("derived bp-average-am disagrees with primary readings"));
            }
            *seen_windows |= 4;
        }
        Some("bp-average-pm") => {
            if (*seen_windows & 8) != 0 || !summary.has_pm {
                return Err(malformed("unexpected or duplicate bp-average-pm Observation"));
            }
            if !window_matches(&summary.pm, count, start_min, end_min, avg_sys, avg_dia, avg_hr_opt) {
                return Err(malformed("derived bp-average-pm disagrees with primary readings"));
            }
            *seen_windows |= 8;
        }
        _ => {
            // Unlabeled / urn:uuid derived average: match against an unused active deterministic window
            if (*seen_windows & 1) == 0
                && window_matches(&summary.overall, count, start_min, end_min, avg_sys, avg_dia, avg_hr_opt)
            {
                check_overall_interp()?;
                *seen_windows |= 1;
            } else if (*seen_windows & 2) == 0
                && summary.has_7d
                && window_matches(&summary.recent_7d, count, start_min, end_min, avg_sys, avg_dia, avg_hr_opt)
            {
                *seen_windows |= 2;
            } else if (*seen_windows & 4) == 0
                && summary.has_am
                && window_matches(&summary.am, count, start_min, end_min, avg_sys, avg_dia, avg_hr_opt)
            {
                *seen_windows |= 4;
            } else if (*seen_windows & 8) == 0
                && summary.has_pm
                && window_matches(&summary.pm, count, start_min, end_min, avg_sys, avg_dia, avg_hr_opt)
            {
                *seen_windows |= 8;
            } else {
                return Err(malformed("derived average BP Observation disagrees with primary readings"));
            }
        }
    }

    Ok(())
}

fn parse_summary_only_average_obs(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    res_node: NodeId,
    patient_idx: usize,
    device_idx: Option<usize>,
) -> R<(ExplicitBpSummary, i16)> {
    check_domain_resource_closed(
        doc,
        res_node,
        &[
            "extension",
            "status",
            "category",
            "code",
            "subject",
            "effectivePeriod",
            "issued",
            "performer",
            "interpretation",
            "device",
            "component",
        ],
        false,
    )?;
    check_meta_no_tag(doc, res_node)?;

    // CardX NumberOfMeasurementsExt (required, 1..1)
    let ext_arr = doc
        .get_array(res_node, "extension")
        .ok_or(malformed("summary-only average BP Observation requires NumberOfMeasurementsExt"))?;
    if ext_arr.len() != 1 {
        return Err(malformed("summary-only average BP Observation must have exactly 1 extension"));
    }
    let ext0 = at(ext_arr, 0);
    check_keys(doc, ext0, &["url", "valueInteger"])?;
    if doc.get_str(ext0, "url") != Some(CARDX_NUM_MEAS_EXT) {
        return Err(malformed("unexpected extension on summary-only average BP Observation"));
    }
    let num_node = doc
        .get(ext0, "valueInteger")
        .ok_or(malformed("NumberOfMeasurementsExt requires valueInteger"))?;
    let num_meas = doc
        .as_strict_u64(num_node)
        .ok_or(malformed("NumberOfMeasurementsExt.valueInteger must be a positive integer"))?;
    if num_meas == 0 || num_meas > MAX_SUMMARY_MEASUREMENTS as u64 {
        return Err(malformed("NumberOfMeasurementsExt out of range for summary-only mode"));
    }

    if doc.get_str(res_node, "status") != Some("final") {
        return Err(malformed("summary-only average BP Observation.status must be \"final\""));
    }
    check_vital_signs_category(doc, res_node)?;

    let code_node = doc
        .get(res_node, "code")
        .ok_or(malformed("summary-only average BP Observation.code is required"))?;
    let code_cc = validate_closed_cc(doc, code_node)?;
    if !cc_has_coding(doc, &code_cc, LOINC, "96607-7") {
        return Err(malformed("summary-only average BP Observation.code must carry LOINC 96607-7"));
    }

    let subj_node = doc
        .get(res_node, "subject")
        .ok_or(malformed("summary-only average BP Observation.subject is required"))?;
    resolve_ref_exact(
        doc,
        bundle,
        subj_node,
        patient_idx,
        "summary-only average BP Observation.subject must resolve to Patient",
    )?;

    let ep_node = doc
        .get(res_node, "effectivePeriod")
        .ok_or(malformed("summary-only average BP Observation.effectivePeriod is required"))?;
    let (start_opt, end_opt) = parse_period(doc, ep_node)?;
    let (Some(start_s), Some(end_s)) = (start_opt, end_opt) else {
        return Err(malformed("summary-only average BP Observation.effectivePeriod requires start and end"));
    };
    let (start_min, start_off) = parse_local_ts(start_s.as_bytes())
        .ok_or(malformed("invalid summary-only average BP effectivePeriod.start"))?;
    let (end_min, end_off) = parse_local_ts(end_s.as_bytes())
        .ok_or(malformed("invalid summary-only average BP effectivePeriod.end"))?;
    if start_off != end_off || start_min > end_min {
        return Err(malformed("summary-only average BP effectivePeriod offset or bounds mismatch"));
    }

    let issued_str = doc.req_str(res_node, "issued", MAX_INSTANT_LEN)?;
    if !valid_instant(issued_str.as_bytes()) {
        return Err(malformed("invalid summary-only average BP issued instant"));
    }

    let perf_arr = doc
        .get_array(res_node, "performer")
        .ok_or(malformed("summary-only average BP Observation.performer is required"))?;
    if perf_arr.len() != 1 {
        return Err(malformed("summary-only average BP Observation.performer must have 1 entry"));
    }
    resolve_ref_exact(
        doc,
        bundle,
        at(perf_arr, 0),
        patient_idx,
        "summary-only average BP Observation.performer must resolve to Patient",
    )?;

    let mut interp_code_opt: Option<&str> = None;
    if let Some(i_node) = doc.get(res_node, "interpretation") {
        let i_arr = doc
            .as_array(i_node)
            .ok_or(malformed("summary-only average BP interpretation must be an array"))?;
        if i_arr.len() != 1 {
            return Err(malformed("summary-only average BP interpretation must have 1 entry"));
        }
        let icc = validate_closed_cc(doc, at(i_arr, 0))?;
        let mut found: Option<&str> = None;
        for k in 0..icc.coding_len() {
            if let Some(c) = icc.coding(doc, k) {
                if c.system == Some(OBS_INTERP) {
                    if let Some(code) = c.code {
                        if matches!(code, "N" | "A" | "H" | "HH") {
                            found = Some(code);
                        }
                    }
                }
            }
        }
        if found.is_none() {
            return Err(malformed("invalid summary-only average BP interpretation code"));
        }
        interp_code_opt = found;
    }

    if let Some(dev_ref) = doc.get(res_node, "device") {
        let Some(didx) = device_idx else {
            return Err(malformed("summary-only average BP Observation.device has no Device entry in Bundle"));
        };
        resolve_ref_exact(
            doc,
            bundle,
            dev_ref,
            didx,
            "summary-only average BP Observation.device must resolve to Bundle Device",
        )?;
    }

    let comps = doc
        .get_array(res_node, "component")
        .ok_or(malformed("summary-only average BP Observation.component is required"))?;
    if comps.len() < 2 || comps.len() > 3 {
        return Err(malformed("summary-only average BP Observation.component count out of range"));
    }

    let mut avg_sys_opt: Option<u16> = None;
    let mut avg_dia_opt: Option<u16> = None;
    let mut avg_hr_opt: Option<u16> = None;

    for &comp in comps {
        check_keys(doc, comp, &["code", "valueQuantity"])?;
        let cc_node = doc
            .get(comp, "code")
            .ok_or(malformed("summary-only average BP component.code is required"))?;
        let ccc = validate_closed_cc(doc, cc_node)?;
        let vq = doc
            .get(comp, "valueQuantity")
            .ok_or(malformed("summary-only average BP component.valueQuantity is required"))?;

        if cc_has_coding(doc, &ccc, LOINC, "8480-6") || cc_has_coding(doc, &ccc, LOINC, "96608-5") {
            if avg_sys_opt.is_some() {
                return Err(malformed("duplicate systolic component in summary-only average BP"));
            }
            let v = parse_strict_ucum_int_quantity(
                doc,
                vq,
                "mm[Hg]",
                None,
                MIN_SYS as u64,
                MAX_SYS as u64,
                "invalid summary-only average BP systolic valueQuantity",
            )?;
            avg_sys_opt = Some(v as u16);
        } else if cc_has_coding(doc, &ccc, LOINC, "8462-4")
            || cc_has_coding(doc, &ccc, LOINC, "96609-3")
        {
            if avg_dia_opt.is_some() {
                return Err(malformed("duplicate diastolic component in summary-only average BP"));
            }
            let v = parse_strict_ucum_int_quantity(
                doc,
                vq,
                "mm[Hg]",
                None,
                MIN_DIA as u64,
                MAX_DIA as u64,
                "invalid summary-only average BP diastolic valueQuantity",
            )?;
            avg_dia_opt = Some(v as u16);
        } else if cc_has_coding(doc, &ccc, LOINC, "8867-4") {
            if avg_hr_opt.is_some() {
                return Err(malformed("duplicate HR component in summary-only average BP"));
            }
            let v = parse_strict_ucum_int_quantity(
                doc,
                vq,
                "/min",
                None,
                MIN_HR as u64,
                MAX_HR as u64,
                "invalid summary-only average BP heart rate valueQuantity",
            )?;
            avg_hr_opt = Some(v as u16);
        } else {
            return Err(malformed("unsupported component in summary-only average BP Observation"));
        }
    }

    let (Some(avg_sys), Some(avg_dia)) = (avg_sys_opt, avg_dia_opt) else {
        return Err(malformed("summary-only average BP Observation requires systolic and diastolic components"));
    };
    if avg_dia >= avg_sys {
        return Err(malformed("summary-only average BP diastolic must be strictly less than systolic"));
    }

    if let Some(ic) = interp_code_opt {
        let cat = classify_acc_aha_2017(avg_sys as u32, avg_dia as u32);
        if ic.as_bytes() != cat.interp_code() {
            return Err(malformed("summary-only average BP interpretation mismatches ACC/AHA 2017 category"));
        }
    }

    Ok((
        ExplicitBpSummary {
            start_min,
            end_min,
            num_measurements: num_meas as u16,
            avg_sys,
            avg_dia,
            avg_hr: avg_hr_opt.unwrap_or(0),
        },
        start_off,
    ))
}

fn validate_category_obs(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    res_node: NodeId,
    patient_idx: usize,
    avg_indices: &Av<u32>,
    rec: &Record,
    summary: &crate::stats::BpSummary,
) -> R<()> {
    check_domain_resource_closed(
        doc,
        res_node,
        &[
            "status",
            "category",
            "code",
            "subject",
            "effectivePeriod",
            "performer",
            "valueCodeableConcept",
            "interpretation",
            "derivedFrom",
        ],
        false,
    )?;
    check_derived_meta_tag(doc, res_node)?;

    if doc.get_str(res_node, "status") != Some("final") {
        return Err(malformed("category BP Observation.status must be \"final\""));
    }
    check_vital_signs_category(doc, res_node)?;

    let code_node = doc
        .get(res_node, "code")
        .ok_or(malformed("category BP Observation.code is required"))?;
    let code_cc = validate_closed_cc(doc, code_node)?;
    if !cc_has_coding(doc, &code_cc, BP_SMBP_CS, "acc-aha-2017-bp-category") {
        return Err(malformed("category BP Observation.code must carry acc-aha-2017-bp-category"));
    }

    let subj_node = doc
        .get(res_node, "subject")
        .ok_or(malformed("category BP Observation.subject is required"))?;
    resolve_ref_exact(
        doc,
        bundle,
        subj_node,
        patient_idx,
        "category BP Observation.subject must resolve to Patient",
    )?;

    let ep_node = doc
        .get(res_node, "effectivePeriod")
        .ok_or(malformed("category BP Observation.effectivePeriod is required"))?;
    let (start_opt, end_opt) = parse_period(doc, ep_node)?;
    let (Some(start_s), Some(end_s)) = (start_opt, end_opt) else {
        return Err(malformed("category BP effectivePeriod requires start and end"));
    };
    let (start_min, start_off) = parse_local_ts(start_s.as_bytes())
        .ok_or(malformed("invalid category BP effectivePeriod.start"))?;
    let (end_min, end_off) = parse_local_ts(end_s.as_bytes())
        .ok_or(malformed("invalid category BP effectivePeriod.end"))?;
    if start_off != rec.utc_offset_min
        || end_off != rec.utc_offset_min
        || start_min != summary.overall.first_min
        || end_min != summary.overall.last_min
    {
        return Err(malformed("derived bp-category effectivePeriod disagrees with primary readings"));
    }

    let perf_arr = doc
        .get_array(res_node, "performer")
        .ok_or(malformed("category BP Observation.performer is required"))?;
    if perf_arr.len() != 1 {
        return Err(malformed("category BP Observation.performer must have 1 entry"));
    }
    resolve_ref_exact(
        doc,
        bundle,
        at(perf_arr, 0),
        patient_idx,
        "category BP Observation.performer must resolve to Patient",
    )?;

    let val_node = doc
        .get(res_node, "valueCodeableConcept")
        .ok_or(malformed("category BP Observation.valueCodeableConcept is required"))?;
    let vcc = validate_closed_cc(doc, val_node)?;
    let expected_cat_code = core::str::from_utf8(summary.category.code()).unwrap_or("");
    if !cc_has_coding(doc, &vcc, BP_SMBP_CS, expected_cat_code) {
        return Err(malformed("derived bp-category value disagrees with computed ACC/AHA 2017 category"));
    }

    let i_arr = doc
        .get_array(res_node, "interpretation")
        .ok_or(malformed("category BP Observation.interpretation is required"))?;
    if i_arr.len() != 1 {
        return Err(malformed("category BP Observation.interpretation must have 1 entry"));
    }
    let icc = validate_closed_cc(doc, at(i_arr, 0))?;
    let expected_interp = core::str::from_utf8(summary.category.interp_code()).unwrap_or("");
    if !cc_has_coding(doc, &icc, OBS_INTERP, expected_interp) {
        return Err(malformed("derived bp-category interpretation disagrees with computed category"));
    }

    let df_arr = doc
        .get_array(res_node, "derivedFrom")
        .ok_or(malformed("category BP Observation.derivedFrom is required"))?;
    if df_arr.len() != 1 {
        return Err(malformed("category BP Observation.derivedFrom must have 1 entry"));
    }
    let df_ref = parse_reference(doc, at(df_arr, 0))?;
    let Some(target_idx) = bundle.resolve_ref(doc, df_ref) else {
        return Err(malformed("unresolved category BP derivedFrom reference"));
    };
    let mut is_avg = false;
    for &ai in avg_indices.as_slice() {
        if ai as usize == target_idx {
            is_avg = true;
            break;
        }
    }
    if !is_avg {
        return Err(malformed("category BP derivedFrom must reference an average BP Observation"));
    }

    Ok(())
}

/// Strictly parse `{ "bundle": <Shc2BpSmbpBundle>, "shlink"?: <ShlInput> }` into internal `Record`.
pub fn parse_record<M: Mem>(mem: &mut M, inp: &[u8]) -> R<Record> {
    let mut rec = Record::new(mem)?;
    let doc = JsonDoc::parse(mem, inp)?;

    let bundle_node = match parse_card_input(&doc, doc.root, mem, &mut rec.text, false)? {
        CardInput::BundleOnly(b) => b,
        CardInput::BundleAndShlink(b, shl) => {
            check_text_strict(
                core::str::from_utf8(rec.text.slice_ref(shl.url)).unwrap_or(""),
                MAX_SHL_URL_LEN,
                "invalid shlink.url",
            )?;
            if shl.has_flag {
                check_text_strict(
                    core::str::from_utf8(rec.text.slice_ref(shl.flag)).unwrap_or(""),
                    MAX_SHL_FLAG_LEN,
                    "invalid shlink.flag",
                )?;
            }
            if shl.has_label {
                check_text_strict(
                    core::str::from_utf8(rec.text.slice_ref(shl.label)).unwrap_or(""),
                    MAX_SHL_LABEL_LEN,
                    "invalid shlink.label",
                )?;
            }
            rec.shlink = shl;
            b
        }
        CardInput::ShlinkOnly(_) => {
            return Err(malformed("bundle is required (link-only input not supported)"));
        }
    };

    // Reject any primitive extension (`_*`) anywhere under Bundle
    check_no_unexpected_primitive_exts(&doc, bundle_node, &[])?;

    let bundle = parse_bundle_envelope(&doc, mem, bundle_node, "collection", true, true)?;
    check_meta_no_tag(&doc, bundle_node)?;

    if let Some(ident_node) = bundle.identifier {
        let (sys, val) = parse_identifier(&doc, ident_node, MAX_IDENT_LEN)?;
        if let Some(s) = sys {
            rec.ident_system =
                push_checked_text(mem, &mut rec.text, s, MAX_IDENT_LEN, "invalid Bundle.identifier.system")?;
        }
        rec.ident_value =
            push_checked_text(mem, &mut rec.text, val, MAX_IDENT_LEN, "invalid Bundle.identifier.value")?;
        rec.has_identifier = true;
    }

    if let Some(ts_ref) = bundle.timestamp {
        let ts_s = doc.str_from_ref(ts_ref);
        check_text_strict(ts_s, MAX_INSTANT_LEN, "invalid Bundle.timestamp")?;
        if !valid_instant(ts_s.as_bytes()) {
            return Err(malformed("invalid FHIR instant Bundle.timestamp"));
        }
        rec.timestamp = rec.text.push_str(mem, ts_s.as_bytes())?;
        rec.has_timestamp = true;
    }

    if bundle.len() < 2 {
        return Err(malformed("Shc2BpSmbpBundle requires at least Patient and 1 BP reading"));
    }

    // Pass 1: Classify entries & enforce closed bundle slicing cardinalities
    let mut patient_idx: Option<usize> = None;
    let mut device_idx: Option<usize> = None;
    let mut goal_idx: Option<usize> = None;
    let mut cat_idx: Option<usize> = None;
    let mut reading_indices: Av<u32> = Av::with_cap(mem, 16)?;
    let mut hr_indices: Av<u32> = Av::empty();
    let mut avg_indices: Av<u32> = Av::empty();

    for e in bundle.entries() {
        let rt = doc.str_from_ref(e.resource_type);
        let idx = e.index as usize;
        match rt {
            "Patient" => {
                if patient_idx.is_some() {
                    return Err(malformed("Shc2BpSmbpBundle allows at most 1 Patient"));
                }
                patient_idx = Some(idx);
            }
            "Device" => {
                if device_idx.is_some() {
                    return Err(malformed("Shc2BpSmbpBundle allows at most 1 Device"));
                }
                device_idx = Some(idx);
            }
            "Goal" => {
                if goal_idx.is_some() {
                    return Err(malformed("Shc2BpSmbpBundle allows at most 1 Goal"));
                }
                goal_idx = Some(idx);
            }
            "Observation" => {
                let code_node = doc
                    .get(e.resource, "code")
                    .ok_or(malformed("Observation.code is required"))?;
                let code_cc = validate_closed_cc(&doc, code_node)?;
                if cc_has_coding(&doc, &code_cc, LOINC, "85354-9") {
                    if reading_indices.n >= MAX_READINGS {
                        return Err(limit("BP reading count exceeds 512"));
                    }
                    reading_indices.push(mem, e.index)?;
                } else if cc_has_coding(&doc, &code_cc, LOINC, "8867-4") {
                    if hr_indices.n >= MAX_READINGS {
                        return Err(limit("standalone heart rate count exceeds 512"));
                    }
                    hr_indices.push(mem, e.index)?;
                } else if cc_has_coding(&doc, &code_cc, LOINC, "96607-7") {
                    if avg_indices.n >= 4 {
                        return Err(malformed("Shc2BpSmbpBundle allows at most 4 average BP Observations"));
                    }
                    avg_indices.push(mem, e.index)?;
                } else if cc_has_coding(&doc, &code_cc, BP_SMBP_CS, "acc-aha-2017-bp-category") {
                    if cat_idx.is_some() {
                        return Err(malformed("Shc2BpSmbpBundle allows at most 1 category BP Observation"));
                    }
                    cat_idx = Some(idx);
                } else {
                    return Err(malformed("unsupported Observation.code in Shc2BpSmbpBundle"));
                }
            }
            _ => {
                return Err(malformed("unsupported resourceType in Shc2BpSmbpBundle"));
            }
        }
    }

    let Some(pidx) = patient_idx else {
        return Err(malformed("Shc2BpSmbpBundle requires exactly 1 Patient"));
    };

    // Pass 2: Parse Patient, optional Device, optional Goal
    let p_entry = bundle
        .entry(pidx)
        .ok_or(malformed("missing Patient entry"))?;
    parse_patient(&doc, p_entry.resource, mem, &mut rec)?;

    if let Some(didx) = device_idx {
        let d_entry = bundle
            .entry(didx)
            .ok_or(malformed("missing Device entry"))?;
        parse_device(&doc, d_entry.resource, mem, &mut rec)?;
    }

    if let Some(gidx) = goal_idx {
        let g_entry = bundle.entry(gidx).ok_or(malformed("missing Goal entry"))?;
        parse_goal(&doc, &bundle, g_entry.resource, pidx, &mut rec)?;
    }

    // Summary-only mode: 0 raw readings, 0 standalone HR, exactly 1 primary AverageSMBP Observation
    if reading_indices.n == 0 {
        if hr_indices.n != 0 {
            return Err(malformed("summary-only Shc2BpSmbpBundle cannot include standalone heart rate Observations"));
        }
        if avg_indices.n != 1 {
            return Err(malformed(
                "Shc2BpSmbpBundle requires 1..=512 BP readings or 1 primary average BP summary Observation",
            ));
        }
        let aidx = avg_indices.get(0) as usize;
        let a_entry = bundle
            .entry(aidx)
            .ok_or(malformed("missing summary-only average BP entry"))?;
        let (es, off) =
            parse_summary_only_average_obs(&doc, &bundle, a_entry.resource, pidx, device_idx)?;
        rec.utc_offset_min = off;
        rec.summary_only = Some(es);

        if let Some(cidx) = cat_idx {
            let c_entry = bundle
                .entry(cidx)
                .ok_or(malformed("missing category BP entry"))?;
            let synth_summary = BpSummary {
                overall: WindowAvg {
                    count: es.num_measurements as u32,
                    first_min: es.start_min,
                    last_min: es.end_min,
                    avg_sys: es.avg_sys as u32,
                    avg_dia: es.avg_dia as u32,
                    hr_count: if es.avg_hr != 0 { 1 } else { 0 },
                    avg_hr: es.avg_hr as u32,
                    min_sys: 0,
                    max_sys: 0,
                    min_dia: 0,
                    max_dia: 0,
                },
                distinct_days: 0,
                span_days: 0,
                has_7d: false,
                recent_7d: WindowAvg::default(),
                has_am: false,
                am: WindowAvg::default(),
                has_pm: false,
                pm: WindowAvg::default(),
                category: classify_acc_aha_2017(es.avg_sys as u32, es.avg_dia as u32),
            };
            validate_category_obs(
                &doc,
                &bundle,
                c_entry.resource,
                pidx,
                &avg_indices,
                &rec,
                &synth_summary,
            )?;
        }
        return Ok(rec);
    }

    // Pass 3: Parse all BP readings
    rec.readings = Av::with_cap(mem, reading_indices.n)?;
    let mut have_offset = false;
    for &ridx in reading_indices.as_slice() {
        let r_entry = bundle
            .entry(ridx as usize)
            .ok_or(malformed("missing BP reading entry"))?;
        let (rd, off) =
            parse_bp_reading(&doc, &bundle, r_entry.resource, pidx, device_idx, mem, &mut rec)?;
        if !have_offset {
            rec.utc_offset_min = off;
            have_offset = true;
        } else if off != rec.utc_offset_min {
            return Err(malformed("all BP readings must share the same UTC offset"));
        }
        rec.readings.push(mem, rd)?;
    }

    // Sort readings chronologically by time_min (insertion sort; <= 512 elements)
    let n = rec.readings.n;
    for i in 1..n {
        let key = rec.readings.get(i);
        let mut j = i;
        while j > 0 && rec.readings.get(j - 1).time_min > key.time_min {
            let prev = rec.readings.get(j - 1);
            put(rec.readings.b, j, prev);
            j -= 1;
        }
        put(rec.readings.b, j, key);
    }

    // Enforce strictly increasing unique minute timestamps
    for i in 1..n {
        if rec.readings.get(i).time_min <= rec.readings.get(i - 1).time_min {
            return Err(malformed("duplicate BP reading minute timestamp"));
        }
    }

    // Pass 4: Parse & pair standalone Heart Rate Observations
    let mut hr_paired = [0u64; 8]; // 512 bits
    for &hidx in hr_indices.as_slice() {
        let h_entry = bundle
            .entry(hidx as usize)
            .ok_or(malformed("missing heart rate entry"))?;
        let (hr_min, hr_val) = parse_standalone_hr(
            &doc,
            &bundle,
            h_entry.resource,
            pidx,
            device_idx,
            rec.utc_offset_min,
        )?;

        // Binary search in sorted rec.readings
        let mut lo = 0usize;
        let mut hi = n;
        let mut found_idx: Option<usize> = None;
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            let t = rec.readings.get(mid).time_min;
            if t == hr_min {
                found_idx = Some(mid);
                break;
            } else if t < hr_min {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        let Some(ri) = found_idx else {
            return Err(malformed(
                "standalone heart rate Observation does not match any BP reading timestamp",
            ));
        };
        let word = ri / 64;
        let bit = 1u64 << (ri % 64);
        let cur_mask = at(&hr_paired, word);
        if (cur_mask & bit) != 0 {
            return Err(malformed("duplicate standalone heart rate Observation for timestamp"));
        }
        put(&mut hr_paired, word, cur_mask | bit);

        let mut rd = rec.readings.get(ri);
        if rd.heart_rate != 0 && rd.heart_rate != hr_val {
            return Err(malformed("standalone heart rate conflicts with BP reading heart rate component"));
        }
        rd.heart_rate = hr_val;
        put(rec.readings.b, ri, rd);
    }

    // Pass 5: Verify optional codec-derived summary Observations against computed summary
    if avg_indices.n > 0 || cat_idx.is_some() {
        let summary = compute_summary(&rec);
        let mut seen_windows: u8 = 0;
        for &aidx in avg_indices.as_slice() {
            let a_entry = bundle
                .entry(aidx as usize)
                .ok_or(malformed("missing average BP entry"))?;
            validate_average_obs(
                &doc,
                &bundle,
                a_entry.resource,
                pidx,
                device_idx,
                &reading_indices,
                &rec,
                &summary,
                &mut seen_windows,
            )?;
        }
        if let Some(cidx) = cat_idx {
            let c_entry = bundle
                .entry(cidx)
                .ok_or(malformed("missing category BP entry"))?;
            validate_category_obs(
                &doc,
                &bundle,
                c_entry.resource,
                pidx,
                &avg_indices,
                &rec,
                &summary,
            )?;
        }
    }

    // Infer canonical mode defaults for bit-for-bit shc_encode(shc_decode(wire)) === wire
    infer_defaults(&mut rec);

    Ok(rec)
}
