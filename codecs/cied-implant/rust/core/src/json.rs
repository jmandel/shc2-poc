//! Strict `#![no_std]`, zero-float, zero-panic Full FHIR Lockdown parser for `cied-implant`.
//!
//! Accepts ONLY the canonical CODEC-ABI v0.2 card-contents envelope:
//! `{ "bundle": <Shc2CiedImplantBundle>, "shlink"?: <ShlInput> }`.
//!
//! Validates every resource against the closed `Shc2CiedImplantBundle` profile family
//! (derived from US Core Patient, US Core Implantable Device, US Core Organization, and FHIR R4)
//! and maps into the compact `CiedModel` wire representation with bit-for-bit idempotence
//! (`shc_encode(shc_decode(wire)) === wire`).

use crate::bundle::{device_type_snomed, implant_site_info, mri_status_info};
use crate::model::*;
use shc2_codec_kit::fhir_bundle::{
    check_domain_resource_closed, check_keys, check_no_unexpected_primitive_exts,
    parse_annotation, parse_bundle_envelope, parse_card_input, parse_codeable_concept,
    parse_contact_point, parse_human_name, parse_identifier, parse_quantity_raw, parse_reference,
    parse_single_code_cc, CardInput, JsonDoc, NodeId, ParsedBundle, ParsedCodeableConcept,
};
use shc2_codec_kit::{at, limit, malformed, put, Av, Buf, Mem, StrRef, R};

const SYS_SNOMED: &str = "http://snomed.info/sct";
const SYS_MDC: &str = "urn:iso:std:iso:11073:10101";
const SYS_CIED: &str = "https://lab.smarthealth.cards/CodeSystem/cied-implant";
const SYS_UCUM: &str = "http://unitsofmeasure.org";
const SYS_OBS_CAT: &str = "http://terminology.hl7.org/CodeSystem/observation-category";

fn push_checked<M: Mem>(m: &mut M, buf: &mut Buf, s: &str, max_len: usize) -> R<StrRef> {
    validate_text(s.as_bytes(), max_len)?;
    buf.push_str(m, s.as_bytes())
}

fn check_meta_no_tag(doc: &JsonDoc, res_node: NodeId) -> R<()> {
    if let Some(meta) = doc.get_object(res_node, "meta") {
        if doc.get(meta, "tag").is_some() {
            return Err(malformed("meta.tag is not allowed on closed cied-implant resources"));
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

fn store_custom_cc<M: Mem>(
    doc: &JsonDoc,
    cc: &ParsedCodeableConcept<'_>,
    m: &mut M,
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
            (true, text.push_str(m, s.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        let (has_code, code) = if let Some(s) = c.code {
            (true, text.push_str(m, s.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        let (has_display, display) = if let Some(s) = c.display {
            (true, text.push_str(m, s.as_bytes())?)
        } else {
            (false, StrRef::EMPTY)
        };
        codings.push(m, Coding { has_system, system, has_code, code, has_display, display })?;
    }
    let (has_text, cc_text) = if let Some(t) = cc.text {
        (true, text.push_str(m, t.as_bytes())?)
    } else {
        (false, StrRef::EMPTY)
    };
    Ok(CustomCc { coding_start, coding_len: n as u8, has_text, text: cc_text })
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

/// True iff `cc` has exactly 1 coding matching `(sys, code)` with optional canonical display,
/// and `cc.text` is either omitted or equals `canon_text` (or `canon_disp`).
fn match_single_builtin(
    doc: &JsonDoc,
    cc: &ParsedCodeableConcept<'_>,
    sys: &str,
    code: &str,
    canon_disp: &str,
    canon_text: &str,
) -> bool {
    if cc.coding_len() != 1 {
        return false;
    }
    let Some(c0) = cc.coding(doc, 0) else {
        return false;
    };
    if c0.system != Some(sys) || c0.code != Some(code) {
        return false;
    }
    if let Some(d) = c0.display {
        if d != canon_disp {
            return false;
        }
    }
    if let Some(t) = cc.text {
        if t != canon_text && t != canon_disp {
            return false;
        }
    }
    true
}

/// True iff `cc` matches a 2-coding canonical built-in `(sys1, code1, disp1) + (sys2, code2, disp2)`
/// (in either order) OR just `(sys2, code2, disp2)` alone, with optional canonical text.
fn match_dual_builtin(
    doc: &JsonDoc,
    cc: &ParsedCodeableConcept<'_>,
    sys1: &str,
    code1: &str,
    disp1: &str,
    sys2: &str,
    code2: &str,
    disp2: &str,
) -> bool {
    if let Some(t) = cc.text {
        if t != disp2 {
            return false;
        }
    }
    if cc.coding_len() == 1 {
        let Some(c0) = cc.coding(doc, 0) else {
            return false;
        };
        return c0.system == Some(sys2)
            && c0.code == Some(code2)
            && (c0.display.is_none() || c0.display == Some(disp2));
    }
    if cc.coding_len() == 2 {
        let (Some(c0), Some(c1)) = (cc.coding(doc, 0), cc.coding(doc, 1)) else {
            return false;
        };
        let m1 = |c: shc2_codec_kit::fhir_bundle::ParsedCoding<'_>| {
            c.system == Some(sys1)
                && c.code == Some(code1)
                && (c.display.is_none() || c.display == Some(disp1))
        };
        let m2 = |c: shc2_codec_kit::fhir_bundle::ParsedCoding<'_>| {
            c.system == Some(sys2)
                && c.code == Some(code2)
                && (c.display.is_none() || c.display == Some(disp2))
        };
        return (m1(c0) && m2(c1)) || (m1(c1) && m2(c0));
    }
    false
}

fn parse_device_type_cc<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<(u8, CustomCc)> {
    let cc = validate_closed_cc(doc, node)?;
    for dt in 0..=DEVICE_TYPE_MAX_BUILTIN {
        let (c, d, t) = device_type_snomed(dt);
        let cs = core::str::from_utf8(c).unwrap_or("");
        let ds = core::str::from_utf8(d).unwrap_or("");
        let ts = core::str::from_utf8(t).unwrap_or("");
        if match_single_builtin(doc, &cc, SYS_SNOMED, cs, ds, ts) {
            return Ok((dt, CustomCc::default()));
        }
    }
    let custom = store_custom_cc(doc, &cc, m, text, codings)?;
    Ok((DEVICE_TYPE_CUSTOM, custom))
}

fn parse_implant_site_cc<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<(u8, CustomCc)> {
    let cc = validate_closed_cc(doc, node)?;
    for site in 0..=IMPLANT_SITE_MAX_BUILTIN {
        let (sc, sd, cc_code, cc_disp) = implant_site_info(site);
        if match_dual_builtin(
            doc,
            &cc,
            SYS_SNOMED,
            core::str::from_utf8(sc).unwrap_or(""),
            core::str::from_utf8(sd).unwrap_or(""),
            SYS_CIED,
            core::str::from_utf8(cc_code).unwrap_or(""),
            core::str::from_utf8(cc_disp).unwrap_or(""),
        ) {
            return Ok((site, CustomCc::default()));
        }
    }
    let custom = store_custom_cc(doc, &cc, m, text, codings)?;
    Ok((IMPLANT_SITE_CUSTOM, custom))
}

fn parse_mri_status_cc<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<(u8, CustomCc)> {
    let cc = validate_closed_cc(doc, node)?;
    for st in 0..=MRI_MR_SAFE {
        let (c, d) = mri_status_info(st);
        let cs = core::str::from_utf8(c).unwrap_or("");
        let ds = core::str::from_utf8(d).unwrap_or("");
        if match_single_builtin(doc, &cc, SYS_CIED, cs, ds, ds) {
            return Ok((st, CustomCc::default()));
        }
    }
    let custom = store_custom_cc(doc, &cc, m, text, codings)?;
    Ok((MRI_CUSTOM, custom))
}

fn parse_chamber_cc<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<(u8, CustomCc)> {
    let cc = validate_closed_cc(doc, node)?;
    if match_single_builtin(
        doc,
        &cc,
        SYS_MDC,
        "753859",
        "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_RA",
        "Right atrium (RA)",
    ) {
        return Ok((0, CustomCc::default()));
    }
    if match_single_builtin(
        doc,
        &cc,
        SYS_MDC,
        "753860",
        "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_RV",
        "Right ventricle (RV)",
    ) {
        return Ok((1, CustomCc::default()));
    }
    if match_single_builtin(
        doc,
        &cc,
        SYS_MDC,
        "753858",
        "MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_LV",
        "Left ventricle / coronary sinus (LV)",
    ) {
        return Ok((2, CustomCc::default()));
    }
    if match_single_builtin(doc, &cc, SYS_CIED, "chamber-his-bundle", "His bundle", "His bundle") {
        return Ok((3, CustomCc::default()));
    }
    if match_single_builtin(
        doc,
        &cc,
        SYS_CIED,
        "chamber-lbbap",
        "Left bundle branch area",
        "Left bundle branch area",
    ) {
        return Ok((4, CustomCc::default()));
    }
    if match_single_builtin(
        doc,
        &cc,
        SYS_CIED,
        "chamber-subcutaneous",
        "Subcutaneous",
        "Subcutaneous",
    ) {
        return Ok((5, CustomCc::default()));
    }
    let custom = store_custom_cc(doc, &cc, m, text, codings)?;
    Ok((CHAMBER_CUSTOM, custom))
}

fn parse_lead_func_cc<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<(u8, CustomCc)> {
    let cc = validate_closed_cc(doc, node)?;
    if match_single_builtin(
        doc,
        &cc,
        SYS_SNOMED,
        "360129009",
        "Cardiac pacemaker lead",
        "Pacing and sensing lead",
    ) {
        return Ok((0, CustomCc::default()));
    }
    if match_single_builtin(
        doc,
        &cc,
        SYS_SNOMED,
        "705939002",
        "Internal defibrillator electrode",
        "Defibrillation lead",
    ) {
        return Ok((1, CustomCc::default()));
    }
    if match_dual_builtin(
        doc,
        &cc,
        SYS_SNOMED,
        "360129009",
        "Cardiac pacemaker lead",
        SYS_CIED,
        "lead-function-sensing-only",
        "Sensing-only lead",
    ) {
        return Ok((2, CustomCc::default()));
    }
    let custom = store_custom_cc(doc, &cc, m, text, codings)?;
    Ok((LEAD_FUNC_CUSTOM, custom))
}

fn parse_lead_status_cc<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<(u8, CustomCc)> {
    let cc = validate_closed_cc(doc, node)?;
    if match_single_builtin(
        doc,
        &cc,
        SYS_MDC,
        "753985",
        "MDC_IDC_ENUM_LEAD_STATUS_Connected",
        "active",
    ) {
        return Ok((LEAD_STATUS_ACTIVE, CustomCc::default()));
    }
    if match_single_builtin(
        doc,
        &cc,
        SYS_MDC,
        "753986",
        "MDC_IDC_ENUM_LEAD_STATUS_Abandoned",
        "abandoned",
    ) {
        return Ok((LEAD_STATUS_ABANDONED, CustomCc::default()));
    }
    if match_single_builtin(doc, &cc, SYS_CIED, "lead-status-capped", "Capped", "capped") {
        return Ok((LEAD_STATUS_CAPPED, CustomCc::default()));
    }
    if match_single_builtin(doc, &cc, SYS_CIED, "lead-status-extracted", "Extracted", "extracted") {
        return Ok((LEAD_STATUS_EXTRACTED, CustomCc::default()));
    }
    if match_single_builtin(doc, &cc, SYS_CIED, "lead-status-unknown", "Unknown", "unknown") {
        return Ok((LEAD_STATUS_UNKNOWN, CustomCc::default()));
    }
    let custom = store_custom_cc(doc, &cc, m, text, codings)?;
    Ok((LEAD_STATUS_CUSTOM, custom))
}

fn parse_polarity_cc<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<(u8, CustomCc)> {
    let cc = validate_closed_cc(doc, node)?;
    if match_single_builtin(
        doc,
        &cc,
        SYS_MDC,
        "753794",
        "MDC_IDC_ENUM_LEAD_POLARITY_TYPE_BI",
        "bipolar",
    ) {
        return Ok((POLARITY_BIPOLAR, CustomCc::default()));
    }
    if match_single_builtin(
        doc,
        &cc,
        SYS_MDC,
        "753793",
        "MDC_IDC_ENUM_LEAD_POLARITY_TYPE_UNI",
        "unipolar",
    ) {
        return Ok((POLARITY_UNIPOLAR, CustomCc::default()));
    }
    if match_single_builtin(
        doc,
        &cc,
        SYS_CIED,
        "polarity-integrated-bipolar",
        "Integrated bipolar",
        "integrated-bipolar",
    ) {
        return Ok((POLARITY_INTEGRATED_BIPOLAR, CustomCc::default()));
    }
    if match_single_builtin(
        doc,
        &cc,
        SYS_MDC,
        "753796",
        "MDC_IDC_ENUM_LEAD_POLARITY_TYPE_QUAD",
        "quadripolar",
    ) {
        return Ok((POLARITY_QUADRIPOLAR, CustomCc::default()));
    }
    let custom = store_custom_cc(doc, &cc, m, text, codings)?;
    Ok((POLARITY_CUSTOM, custom))
}

fn parse_pacing_mode_cc<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<(u8, CustomCc)> {
    let cc = validate_closed_cc(doc, node)?;
    let builtins: [(u8, &str, &str, &str, &str); 12] = [
        (0, SYS_MDC, "754760", "MDC_IDC_ENUM_BRADY_MODE_DDD", "DDD"),
        (1, SYS_MDC, "754761", "MDC_IDC_ENUM_BRADY_MODE_DDDR", "DDDR"),
        (2, SYS_MDC, "754773", "MDC_IDC_ENUM_BRADY_MODE_VVI", "VVI"),
        (3, SYS_MDC, "754774", "MDC_IDC_ENUM_BRADY_MODE_VVIR", "VVIR"),
        (4, SYS_MDC, "754753", "MDC_IDC_ENUM_BRADY_MODE_AAI", "AAI"),
        (5, SYS_MDC, "754754", "MDC_IDC_ENUM_BRADY_MODE_AAIR", "AAIR"),
        (6, SYS_MDC, "754762", "MDC_IDC_ENUM_BRADY_MODE_DDI", "DDI"),
        (7, SYS_MDC, "754771", "MDC_IDC_ENUM_BRADY_MODE_VOO", "VOO"),
        (8, SYS_MDC, "754764", "MDC_IDC_ENUM_BRADY_MODE_DOO", "DOO"),
        (9, SYS_MDC, "754780", "MDC_IDC_ENUM_BRADY_MODE_ODO", "ODO"),
        (10, SYS_CIED, "pacing-mode-crt-ddd", "CRT-DDD", "CRT-DDD"),
        (11, SYS_CIED, "pacing-mode-crt-dddr", "CRT-DDDR", "CRT-DDDR"),
    ];
    for (idx, sys, code, disp, txt) in builtins {
        if match_single_builtin(doc, &cc, sys, code, disp, txt) {
            return Ok((idx, CustomCc::default()));
        }
    }
    let custom = store_custom_cc(doc, &cc, m, text, codings)?;
    Ok((PACING_MODE_CUSTOM, custom))
}

fn parse_magnet_response_cc<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<(u8, CustomCc)> {
    let cc = validate_closed_cc(doc, node)?;
    let builtins: [(u8, &str, &str); 4] = [
        (MAGNET_ASYNC_PACING, "magnet-async-pacing", "Asynchronous pacing"),
        (MAGNET_TACHY_INHIBIT, "magnet-tachy-inhibit", "Tachycardia therapy inhibited"),
        (MAGNET_MONITOR_ONLY, "magnet-monitor-only", "Monitor only"),
        (MAGNET_OFF, "magnet-off", "Magnet response off"),
    ];
    for (idx, code, disp) in builtins {
        if match_single_builtin(doc, &cc, SYS_CIED, code, disp, disp) {
            return Ok((idx, CustomCc::default()));
        }
    }
    let custom = store_custom_cc(doc, &cc, m, text, codings)?;
    Ok((MAGNET_CUSTOM, custom))
}

fn parse_battery_status_cc<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    m: &mut M,
    text: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<(u8, CustomCc)> {
    let cc = validate_closed_cc(doc, node)?;
    if match_single_builtin(
        doc,
        &cc,
        SYS_MDC,
        "754113",
        "MDC_IDC_ENUM_BATTERY_STATUS_BOS",
        "BOS (OK)",
    ) {
        return Ok((0, CustomCc::default()));
    }
    if match_single_builtin(
        doc,
        &cc,
        SYS_MDC,
        "754115",
        "MDC_IDC_ENUM_BATTERY_STATUS_RRT",
        "ERI / RRT",
    ) {
        return Ok((1, CustomCc::default()));
    }
    if match_single_builtin(
        doc,
        &cc,
        SYS_MDC,
        "754114",
        "MDC_IDC_ENUM_BATTERY_STATUS_EOS",
        "EOL / EOS",
    ) {
        return Ok((2, CustomCc::default()));
    }
    let custom = store_custom_cc(doc, &cc, m, text, codings)?;
    Ok((BATTERY_CUSTOM, custom))
}

fn parse_device_extra<M: Mem>(
    doc: &JsonDoc,
    dev_node: NodeId,
    m: &mut M,
    text: &mut Buf,
) -> R<DeviceUsCoreExtra> {
    let mut ex = DeviceUsCoreExtra::default();
    if let Some(udi_node) = doc.get(dev_node, "udiCarrier") {
        let arr = doc
            .as_array(udi_node)
            .ok_or(malformed("Device.udiCarrier must be an array"))?;
        if arr.len() != 1 {
            return Err(malformed("Device.udiCarrier must have exactly 1 entry"));
        }
        let u0 = at(arr, 0);
        check_keys(doc, u0, &["deviceIdentifier", "carrierHRF"])?;
        let di = doc.req_str(u0, "deviceIdentifier", MAX_UDI_DI_LEN)?;
        ex.has_udi = true;
        ex.udi_di = push_checked(m, text, di, MAX_UDI_DI_LEN)?;
        if let Some(hr) = doc.opt_str(u0, "carrierHRF", MAX_UDI_HR_LEN)? {
            ex.has_udi_hr = true;
            ex.udi_hr = push_checked(m, text, hr, MAX_UDI_HR_LEN)?;
        }
    }
    if let Some(did) = doc.opt_str(dev_node, "distinctIdentifier", MAX_DISTINCT_ID_LEN)? {
        ex.has_distinct_id = true;
        ex.distinct_id = push_checked(m, text, did, MAX_DISTINCT_ID_LEN)?;
    }
    if let Some(md) = doc.opt_str(dev_node, "manufactureDate", 16)? {
        ex.has_mfr_date = true;
        ex.mfr_date_days = parse_iso_date_days(md.as_bytes())?;
    }
    if let Some(ed) = doc.opt_str(dev_node, "expirationDate", 16)? {
        ex.has_exp_date = true;
        ex.exp_date_days = parse_iso_date_days(ed.as_bytes())?;
    }
    if let Some(lot) = doc.opt_str(dev_node, "lotNumber", MAX_LOT_LEN)? {
        ex.has_lot_number = true;
        ex.lot_number = push_checked(m, text, lot, MAX_LOT_LEN)?;
    }
    Ok(ex)
}

fn parse_mfr<M: Mem>(doc: &JsonDoc, dev_node: NodeId, m: &mut M, text: &mut Buf) -> R<(u8, StrRef)> {
    let s = doc.req_str(dev_node, "manufacturer", MAX_MFR_LEN)?;
    validate_text(s.as_bytes(), MAX_MFR_LEN)?;
    if let Some(code) = lookup_manufacturer(s.as_bytes()) {
        Ok((code, StrRef::EMPTY))
    } else {
        Ok((MFR_CUSTOM, text.push_str(m, s.as_bytes())?))
    }
}

fn parse_prop_single_value_code(doc: &JsonDoc, prop_node: NodeId) -> R<NodeId> {
    check_keys(doc, prop_node, &["type", "valueCode"])?;
    let vc_arr = doc
        .get_array(prop_node, "valueCode")
        .ok_or(malformed("Device.property.valueCode must be an array"))?;
    if vc_arr.len() != 1 {
        return Err(malformed("Device.property.valueCode must have exactly 1 entry"));
    }
    Ok(at(vc_arr, 0))
}

fn parse_date_value_code(doc: &JsonDoc, vc_node: NodeId) -> R<u32> {
    let cc = validate_closed_cc(doc, vc_node)?;
    if cc.coding_len() != 0 {
        return Err(malformed("implant date property valueCode must carry text only"));
    }
    let dt = cc.text.ok_or(malformed("implant date property requires text"))?;
    parse_iso_date_days(dt.as_bytes())
}

fn parse_ucum_qty(
    doc: &JsonDoc,
    node: NodeId,
    expected_code: &str,
) -> R<shc2_codec_kit::Decimal> {
    let q = parse_quantity_raw(doc, node, false)?;
    if q.system != Some(SYS_UCUM) {
        return Err(malformed("Quantity.system must be http://unitsofmeasure.org"));
    }
    if q.code != Some(expected_code) {
        return Err(malformed("unexpected Quantity.code"));
    }
    let u = q.unit.ok_or(malformed("Quantity.unit is required"))?;
    validate_text(u.as_bytes(), 32)?;
    Ok(q.decimal)
}

fn validate_obs_common(
    doc: &JsonDoc,
    bundle: &ParsedBundle,
    obs_node: NodeId,
    allowed_fields: &[&str],
    expected_cat: &str,
    patient_idx: usize,
    prac_idx: Option<usize>,
) -> R<Option<u32>> {
    check_domain_resource_closed(doc, obs_node, allowed_fields, false)?;
    check_meta_no_tag(doc, obs_node)?;
    if doc.get_str(obs_node, "status") != Some("final") {
        return Err(malformed("Observation.status must be \"final\""));
    }
    let cat_arr = doc
        .get_array(obs_node, "category")
        .ok_or(malformed("Observation.category is required"))?;
    if cat_arr.len() != 1 {
        return Err(malformed("Observation.category must have 1 entry"));
    }
    let cat_code = parse_single_code_cc(doc, at(cat_arr, 0), SYS_OBS_CAT)?;
    if cat_code != expected_cat {
        return Err(malformed("unexpected Observation.category code"));
    }
    let subj = doc
        .get(obs_node, "subject")
        .ok_or(malformed("Observation.subject is required"))?;
    resolve_ref_exact(doc, bundle, subj, patient_idx, "Observation.subject must reference Patient")?;

    let eff_days = if let Some(eff_s) = doc.opt_str(obs_node, "effectiveDateTime", 16)? {
        Some(parse_iso_date_days(eff_s.as_bytes())?)
    } else {
        None
    };

    match (doc.get(obs_node, "performer"), prac_idx) {
        (Some(p_node), Some(expected_prac)) => {
            let p_arr = doc
                .as_array(p_node)
                .ok_or(malformed("Observation.performer must be an array"))?;
            if p_arr.len() != 1 {
                return Err(malformed("Observation.performer must have 1 entry"));
            }
            resolve_ref_exact(
                doc,
                bundle,
                at(p_arr, 0),
                expected_prac,
                "Observation.performer must reference Practitioner",
            )?;
        }
        (None, None) => {}
        (Some(_), None) => {
            return Err(malformed("Observation.performer present without Practitioner entry"));
        }
        (None, Some(_)) => {
            return Err(malformed("Observation.performer required when Practitioner entry is present"));
        }
    }
    Ok(eff_days)
}

fn classify_device(doc: &JsonDoc, dev_node: NodeId) -> R<bool> {
    // Returns Ok(true) for Generator (has property mri-safety-status / MDC#720901 / SCT#363698007),
    // Ok(false) for Lead (has MDC#720970 / MDC#720966 / MDC#720964 / MDC#720965).
    let props = doc
        .get_array(dev_node, "property")
        .ok_or(malformed("Device.property is required"))?;
    let mut is_gen = false;
    let mut is_lead = false;
    for &p in props {
        let Some(t) = doc.get(p, "type") else {
            return Err(malformed("Device.property.type is required"));
        };
        let cc = validate_closed_cc(doc, t)?;
        if cc_has_coding(doc, &cc, SYS_CIED, "mri-safety-status")
            || cc_has_coding(doc, &cc, SYS_MDC, "720901")
            || cc_has_coding(doc, &cc, SYS_SNOMED, "363698007")
        {
            is_gen = true;
        }
        if cc_has_coding(doc, &cc, SYS_MDC, "720970")
            || cc_has_coding(doc, &cc, SYS_MDC, "720966")
            || cc_has_coding(doc, &cc, SYS_MDC, "720964")
            || cc_has_coding(doc, &cc, SYS_MDC, "720965")
        {
            is_lead = true;
        }
    }
    match (is_gen, is_lead) {
        (true, false) => Ok(true),
        (false, true) => Ok(false),
        _ => Err(malformed("Device must be unambiguously a Generator or a Lead")),
    }
}

/// Strictly parse `{ "bundle": <Shc2CiedImplantBundle>, "shlink"?: <ShlInput> }` into `CiedModel`.
#[inline(never)]
pub fn parse_model<M: Mem>(m: &mut M, inp: &[u8]) -> R<CiedModel> {
    let mut model = CiedModel::new(m)?;
    let doc = JsonDoc::parse(m, inp)?;

    let bundle_node = match parse_card_input(&doc, doc.root, m, &mut model.text, false)? {
        CardInput::BundleOnly(b) => b,
        CardInput::BundleAndShlink(b, shl) => {
            validate_text(model.text.slice_ref(shl.url), 512)?;
            if shl.has_flag {
                validate_text(model.text.slice_ref(shl.flag), 16)?;
            }
            if shl.has_label {
                validate_text(model.text.slice_ref(shl.label), 128)?;
            }
            model.shlink = shl;
            b
        }
        CardInput::ShlinkOnly(_) => {
            return Err(malformed("bundle is required (link-only input not supported)"));
        }
    };

    check_no_unexpected_primitive_exts(&doc, bundle_node, &[])?;

    let bundle = parse_bundle_envelope(&doc, m, bundle_node, "collection", true, true)?;
    check_meta_no_tag(&doc, bundle_node)?;

    if let Some(ident_node) = bundle.identifier {
        let (sys, val) = parse_identifier(&doc, ident_node, MAX_IDENT_LEN)?;
        model.has_bundle_ident = true;
        if let Some(s) = sys {
            model.has_bundle_ident_system = true;
            model.bundle_ident_system = push_checked(m, &mut model.text, s, MAX_IDENT_LEN)?;
        }
        model.bundle_ident_value = push_checked(m, &mut model.text, val, MAX_IDENT_LEN)?;
    }

    if let Some(ts_ref) = bundle.timestamp {
        let ts_s = doc.str_from_ref(ts_ref);
        validate_fhir_instant(ts_s.as_bytes())?;
        model.has_bundle_timestamp = true;
        model.bundle_timestamp = model.text.push_str(m, ts_s.as_bytes())?;
    }

    // Pass 1: Classify every Bundle.entry
    let mut patient_idx: Option<usize> = None;
    let mut gen_idx: Option<usize> = None;
    let mut org_idx: Option<usize> = None;
    let mut prac_idx: Option<usize> = None;
    let mut mri_idx: Option<usize> = None;
    let mut settings_idx: Option<usize> = None;
    let mut pm_dep_idx: Option<usize> = None;
    let mut battery_idx: Option<usize> = None;
    let mut lead_indices: [usize; MAX_LEADS] = [0; MAX_LEADS];
    let mut nleads: usize = 0;
    let mut meas_indices: [usize; MAX_LEAD_MEASUREMENTS] = [0; MAX_LEAD_MEASUREMENTS];
    let mut nmeas: usize = 0;

    for e in bundle.entries() {
        let idx = e.index as usize;
        let rt = doc.str_from_ref(e.resource_type);
        match rt {
            "Patient" => {
                if patient_idx.is_some() {
                    return Err(malformed("Bundle must contain exactly 1 Patient"));
                }
                patient_idx = Some(idx);
            }
            "Organization" => {
                if org_idx.is_some() {
                    return Err(malformed("Bundle may contain at most 1 Organization"));
                }
                org_idx = Some(idx);
            }
            "Practitioner" => {
                if prac_idx.is_some() {
                    return Err(malformed("Bundle may contain at most 1 Practitioner"));
                }
                prac_idx = Some(idx);
            }
            "Device" => {
                if classify_device(&doc, e.resource)? {
                    if gen_idx.is_some() {
                        return Err(malformed("Bundle must contain exactly 1 Generator Device"));
                    }
                    gen_idx = Some(idx);
                } else {
                    if nleads >= MAX_LEADS {
                        return Err(limit("Bundle exceeds maximum of 6 lead Devices"));
                    }
                    put(&mut lead_indices, nleads, idx);
                    nleads += 1;
                }
            }
            "Observation" => {
                let code_node = doc
                    .get(e.resource, "code")
                    .ok_or(malformed("Observation.code is required"))?;
                let code_cc = validate_closed_cc(&doc, code_node)?;
                if cc_has_coding(&doc, &code_cc, SYS_CIED, "mri-safety-status") {
                    if mri_idx.is_some() {
                        return Err(malformed("duplicate MRI safety Observation"));
                    }
                    mri_idx = Some(idx);
                } else if cc_has_coding(&doc, &code_cc, SYS_MDC, "730752") {
                    if settings_idx.is_some() {
                        return Err(malformed("duplicate programmed settings Observation"));
                    }
                    settings_idx = Some(idx);
                } else if cc_has_coding(&doc, &code_cc, SYS_CIED, "pacemaker-dependent") {
                    if pm_dep_idx.is_some() {
                        return Err(malformed("duplicate pacemaker dependence Observation"));
                    }
                    pm_dep_idx = Some(idx);
                } else if cc_has_coding(&doc, &code_cc, SYS_MDC, "721280") {
                    if battery_idx.is_some() {
                        return Err(malformed("duplicate battery status Observation"));
                    }
                    battery_idx = Some(idx);
                } else if cc_has_coding(&doc, &code_cc, SYS_CIED, "lead-channel-measurements") {
                    if nmeas >= MAX_LEAD_MEASUREMENTS {
                        return Err(limit("Bundle exceeds maximum of 6 lead measurement Observations"));
                    }
                    put(&mut meas_indices, nmeas, idx);
                    nmeas += 1;
                } else {
                    return Err(malformed("unsupported Observation.code in closed cied-implant Bundle"));
                }
            }
            _ => return Err(malformed("unsupported resourceType in closed cied-implant Bundle")),
        }
    }

    let Some(patient_idx) = patient_idx else {
        return Err(malformed("Bundle requires a Patient entry"));
    };
    let Some(gen_idx) = gen_idx else {
        return Err(malformed("Bundle requires a Pulse Generator Device entry"));
    };
    let Some(mri_idx) = mri_idx else {
        return Err(malformed("Bundle requires an MRI Safety Observation entry"));
    };
    if pm_dep_idx.is_some() && settings_idx.is_none() {
        return Err(malformed("Pacemaker Dependence Observation requires Programmed Settings Observation"));
    }
    if nmeas > 0 && battery_idx.is_none() {
        return Err(malformed("Lead Measurement Observations require a Battery Interrogation Observation"));
    }

    // Pass 2: Parse Patient
    {
        let pat_node = bundle.entry(patient_idx).ok_or(malformed("missing Patient"))?.resource;
        check_domain_resource_closed(
            &doc,
            pat_node,
            &["identifier", "name", "gender", "birthDate"],
            false,
        )?;
        check_meta_no_tag(&doc, pat_node)?;

        let id_arr = doc
            .get_array(pat_node, "identifier")
            .ok_or(malformed("Patient.identifier is required"))?;
        if id_arr.len() != 1 {
            return Err(malformed("Patient.identifier must have exactly 1 entry"));
        }
        let (sys_opt, val) = parse_identifier(&doc, at(id_arr, 0), MAX_IDENT_LEN)?;
        let sys = sys_opt.ok_or(malformed("Patient.identifier.system is required"))?;
        model.patient.ident_system = push_checked(m, &mut model.text, sys, MAX_IDENT_LEN)?;
        model.patient.ident_value = push_checked(m, &mut model.text, val, MAX_IDENT_LEN)?;

        let name_arr = doc
            .get_array(pat_node, "name")
            .ok_or(malformed("Patient.name is required"))?;
        if name_arr.len() != 1 {
            return Err(malformed("Patient.name must have exactly 1 entry"));
        }
        let hn = parse_human_name(&doc, at(name_arr, 0), MAX_NAME_LEN, MAX_GIVEN)?;
        if hn.text.is_some() {
            return Err(malformed("Patient.name.text is not allowed (use family and given)"));
        }
        let fam = hn.family.ok_or(malformed("Patient.name.family is required"))?;
        model.patient.family = push_checked(m, &mut model.text, fam, MAX_NAME_LEN)?;
        if hn.given_len() < 1 || hn.given_len() > MAX_GIVEN {
            return Err(malformed("Patient.name.given requires 1..=4 entries"));
        }
        model.patient.ngiven = hn.given_len() as u8;
        for i in 0..hn.given_len() {
            let g = hn.given(&doc, i).ok_or(malformed("invalid Patient.name.given"))?;
            let r = push_checked(m, &mut model.text, g, MAX_NAME_LEN)?;
            put(&mut model.patient.given, i, r);
        }

        if let Some(gender_s) = doc.opt_str(pat_node, "gender", 16)? {
            model.patient.has_gender = true;
            model.patient.gender = match gender_s {
                "male" => 0,
                "female" => 1,
                "other" => 2,
                "unknown" => 3,
                _ => return Err(malformed("invalid Patient.gender")),
            };
        }

        let bd_s = doc.req_str(pat_node, "birthDate", 16)?;
        model.patient.birth_days = parse_iso_date_days(bd_s.as_bytes())?;
    }

    // Pass 3: Parse optional Organization
    if let Some(oidx) = org_idx {
        let org_node = bundle.entry(oidx).ok_or(malformed("missing Organization"))?.resource;
        check_domain_resource_closed(&doc, org_node, &["active", "name"], false)?;
        check_meta_no_tag(&doc, org_node)?;
        if doc.get_bool(org_node, "active") != Some(true) {
            return Err(malformed("Organization.active must be true"));
        }
        let name = doc.req_str(org_node, "name", MAX_CENTER_LEN)?;
        model.generator.has_center = true;
        model.generator.implanting_center = push_checked(m, &mut model.text, name, MAX_CENTER_LEN)?;
    }

    // Pass 4: Parse optional Practitioner
    if let Some(pidx) = prac_idx {
        let prac_node = bundle.entry(pidx).ok_or(malformed("missing Practitioner"))?.resource;
        check_domain_resource_closed(&doc, prac_node, &["name", "telecom"], false)?;
        check_meta_no_tag(&doc, prac_node)?;
        let name_arr = doc
            .get_array(prac_node, "name")
            .ok_or(malformed("Practitioner.name is required"))?;
        if name_arr.len() != 1 {
            return Err(malformed("Practitioner.name must have exactly 1 entry"));
        }
        let hn = parse_human_name(&doc, at(name_arr, 0), MAX_NAME_LEN, MAX_GIVEN)?;
        if hn.family.is_some() || hn.given_len() > 0 {
            return Err(malformed("Practitioner.name must carry text only"));
        }
        let pname = hn.text.ok_or(malformed("Practitioner.name.text is required"))?;
        model.generator.ep.present = true;
        model.generator.ep.name = push_checked(m, &mut model.text, pname, MAX_NAME_LEN)?;
        if let Some(tc_node) = doc.get(prac_node, "telecom") {
            let tc_arr = doc
                .as_array(tc_node)
                .ok_or(malformed("Practitioner.telecom must be an array"))?;
            if tc_arr.len() != 1 {
                return Err(malformed("Practitioner.telecom must have 1 entry"));
            }
            let cp = parse_contact_point(&doc, at(tc_arr, 0))?;
            if cp.system != "phone" || cp.use_code != Some("work") {
                return Err(malformed("Practitioner.telecom must be system=phone, use=work"));
            }
            model.generator.ep.has_phone = true;
            model.generator.ep.phone = push_checked(m, &mut model.text, cp.value, MAX_PHONE_LEN)?;
        }
    }

    // Pass 5: Parse Pulse Generator Device
    let gen_mri_status: u8;
    let gen_mri_status_cc: CustomCc;
    {
        let gen_node = bundle.entry(gen_idx).ok_or(malformed("missing Generator"))?.resource;
        check_domain_resource_closed(
            &doc,
            gen_node,
            &[
                "udiCarrier",
                "status",
                "distinctIdentifier",
                "manufacturer",
                "manufactureDate",
                "expirationDate",
                "lotNumber",
                "serialNumber",
                "modelNumber",
                "type",
                "property",
                "patient",
                "owner",
            ],
            false,
        )?;
        check_meta_no_tag(&doc, gen_node)?;
        if doc.get_str(gen_node, "status") != Some("active") {
            return Err(malformed("Generator Device.status must be \"active\""));
        }
        let (mfr_code, mfr_custom) = parse_mfr(&doc, gen_node, m, &mut model.text)?;
        model.generator.mfr_code = mfr_code;
        model.generator.mfr_custom = mfr_custom;
        let serial = doc.req_str(gen_node, "serialNumber", MAX_SERIAL_LEN)?;
        model.generator.serial_number = push_checked(m, &mut model.text, serial, MAX_SERIAL_LEN)?;
        let model_num = doc.req_str(gen_node, "modelNumber", MAX_MODEL_LEN)?;
        model.generator.model = push_checked(m, &mut model.text, model_num, MAX_MODEL_LEN)?;
        model.generator.extra = parse_device_extra(&doc, gen_node, m, &mut model.text)?;

        let type_node = doc.get(gen_node, "type").ok_or(malformed("Generator Device.type is required"))?;
        let (dt, dt_cc) = parse_device_type_cc(&doc, type_node, m, &mut model.text, &mut model.codings)?;
        model.generator.device_type = dt;
        model.generator.device_type_cc = dt_cc;

        let pat_ref = doc
            .get(gen_node, "patient")
            .ok_or(malformed("Generator Device.patient is required"))?;
        resolve_ref_exact(&doc, &bundle, pat_ref, patient_idx, "Generator Device.patient must reference Patient")?;

        match (doc.get(gen_node, "owner"), org_idx) {
            (Some(owner_ref), Some(expected_org)) => {
                resolve_ref_exact(
                    &doc,
                    &bundle,
                    owner_ref,
                    expected_org,
                    "Generator Device.owner must reference Organization",
                )?;
            }
            (None, None) => {}
            (Some(_), None) => return Err(malformed("Generator Device.owner without Organization entry")),
            (None, Some(_)) => return Err(malformed("Organization entry requires Generator Device.owner")),
        }

        let props = doc
            .get_array(gen_node, "property")
            .ok_or(malformed("Generator Device.property is required"))?;
        if props.is_empty() || props.len() > 3 {
            return Err(malformed("Generator Device.property must have 1..=3 entries"));
        }
        let mut seen_date = false;
        let mut seen_site = false;
        let mut seen_mri = false;
        let mut tmp_mri_st = 0u8;
        let mut tmp_mri_cc = CustomCc::default();

        for &p in props {
            let vc = parse_prop_single_value_code(&doc, p)?;
            let ptype = doc.get(p, "type").ok_or(malformed("property.type is required"))?;
            let pt_cc = validate_closed_cc(&doc, ptype)?;
            if cc_has_coding(&doc, &pt_cc, SYS_MDC, "720901") {
                if seen_date {
                    return Err(malformed("duplicate generator implant date property"));
                }
                seen_date = true;
                model.generator.has_implant_date = true;
                model.generator.implant_days = parse_date_value_code(&doc, vc)?;
            } else if cc_has_coding(&doc, &pt_cc, SYS_SNOMED, "363698007") {
                if seen_site {
                    return Err(malformed("duplicate generator implant site property"));
                }
                seen_site = true;
                let (site, site_cc) =
                    parse_implant_site_cc(&doc, vc, m, &mut model.text, &mut model.codings)?;
                model.generator.has_implant_site = true;
                model.generator.implant_site = site;
                model.generator.implant_site_cc = site_cc;
            } else if cc_has_coding(&doc, &pt_cc, SYS_CIED, "mri-safety-status") {
                if seen_mri {
                    return Err(malformed("duplicate generator MRI safety property"));
                }
                seen_mri = true;
                let (mst, mcc) =
                    parse_mri_status_cc(&doc, vc, m, &mut model.text, &mut model.codings)?;
                tmp_mri_st = mst;
                tmp_mri_cc = mcc;
            } else {
                return Err(malformed("unknown Generator Device.property type"));
            }
        }
        if !seen_mri {
            return Err(malformed("Generator Device missing required MRI safety property"));
        }
        gen_mri_status = tmp_mri_st;
        gen_mri_status_cc = tmp_mri_cc;
    }

    // Pass 6: Parse Lead Devices
    model.nleads = nleads as u8;
    for i in 0..nleads {
        let lidx = at(&lead_indices, i);
        let lnode = bundle.entry(lidx).ok_or(malformed("missing Lead"))?.resource;
        check_domain_resource_closed(
            &doc,
            lnode,
            &[
                "udiCarrier",
                "status",
                "distinctIdentifier",
                "manufacturer",
                "manufactureDate",
                "expirationDate",
                "lotNumber",
                "serialNumber",
                "modelNumber",
                "type",
                "property",
                "patient",
                "parent",
            ],
            false,
        )?;
        check_meta_no_tag(&doc, lnode)?;

        let fhir_status = doc.req_str(lnode, "status", 24)?;
        if !matches!(fhir_status, "active" | "inactive" | "unknown") {
            return Err(malformed("Lead Device.status must be active, inactive, or unknown"));
        }
        let (lmfr_code, lmfr_custom) = parse_mfr(&doc, lnode, m, &mut model.text)?;
        let lserial = push_checked(
            m,
            &mut model.text,
            doc.req_str(lnode, "serialNumber", MAX_SERIAL_LEN)?,
            MAX_SERIAL_LEN,
        )?;
        let lmodel = push_checked(
            m,
            &mut model.text,
            doc.req_str(lnode, "modelNumber", MAX_MODEL_LEN)?,
            MAX_MODEL_LEN,
        )?;
        let lextra = parse_device_extra(&doc, lnode, m, &mut model.text)?;

        let type_node = doc.get(lnode, "type").ok_or(malformed("Lead Device.type is required"))?;
        let (lfunc, lfunc_cc) =
            parse_lead_func_cc(&doc, type_node, m, &mut model.text, &mut model.codings)?;

        let pat_ref = doc.get(lnode, "patient").ok_or(malformed("Lead Device.patient is required"))?;
        resolve_ref_exact(&doc, &bundle, pat_ref, patient_idx, "Lead Device.patient must reference Patient")?;

        let props = doc
            .get_array(lnode, "property")
            .ok_or(malformed("Lead Device.property is required"))?;
        if props.is_empty() || props.len() > 4 {
            return Err(malformed("Lead Device.property must have 1..=4 entries"));
        }

        let mut seen_chamber = false;
        let mut seen_status = false;
        let mut seen_date = false;
        let mut seen_polarity = false;
        let mut chamber = 0u8;
        let mut chamber_cc = CustomCc::default();
        let mut lstatus = 0u8;
        let mut lstatus_cc = CustomCc::default();
        let mut limplant_days = 0u32;
        let mut polarity = POLARITY_NONE;
        let mut polarity_cc = CustomCc::default();

        for &p in props {
            let vc = parse_prop_single_value_code(&doc, p)?;
            let ptype = doc.get(p, "type").ok_or(malformed("Lead property.type is required"))?;
            let pt_cc = validate_closed_cc(&doc, ptype)?;
            if cc_has_coding(&doc, &pt_cc, SYS_MDC, "720966") {
                if seen_chamber {
                    return Err(malformed("duplicate lead chamber property"));
                }
                seen_chamber = true;
                let (c, cc) = parse_chamber_cc(&doc, vc, m, &mut model.text, &mut model.codings)?;
                chamber = c;
                chamber_cc = cc;
            } else if cc_has_coding(&doc, &pt_cc, SYS_MDC, "720970") {
                if seen_status {
                    return Err(malformed("duplicate lead status property"));
                }
                seen_status = true;
                let (st, cc) =
                    parse_lead_status_cc(&doc, vc, m, &mut model.text, &mut model.codings)?;
                lstatus = st;
                lstatus_cc = cc;
            } else if cc_has_coding(&doc, &pt_cc, SYS_MDC, "720964") {
                if seen_date {
                    return Err(malformed("duplicate lead implant date property"));
                }
                seen_date = true;
                limplant_days = parse_date_value_code(&doc, vc)?;
            } else if cc_has_coding(&doc, &pt_cc, SYS_MDC, "720965") {
                if seen_polarity {
                    return Err(malformed("duplicate lead polarity property"));
                }
                seen_polarity = true;
                let (pol, cc) =
                    parse_polarity_cc(&doc, vc, m, &mut model.text, &mut model.codings)?;
                polarity = pol;
                polarity_cc = cc;
            } else {
                return Err(malformed("unknown Lead Device.property type"));
            }
        }
        if !seen_status {
            return Err(malformed("Lead Device missing required lead status property"));
        }

        let expected_fhir_status = match lstatus {
            LEAD_STATUS_ACTIVE => "active",
            LEAD_STATUS_ABANDONED | LEAD_STATUS_CAPPED | LEAD_STATUS_EXTRACTED => "inactive",
            _ => "unknown",
        };
        if fhir_status != expected_fhir_status {
            return Err(malformed("Lead Device.status disagrees with lead status property"));
        }
        if lstatus == LEAD_STATUS_ACTIVE {
            let par = doc
                .get(lnode, "parent")
                .ok_or(malformed("active Lead Device must reference Generator via parent"))?;
            resolve_ref_exact(&doc, &bundle, par, gen_idx, "Lead Device.parent must reference Generator")?;
        } else if doc.get(lnode, "parent").is_some() {
            return Err(malformed("inactive/unknown Lead Device must not set parent"));
        }

        put(
            &mut model.leads,
            i,
            CiedLead {
                has_chamber: seen_chamber,
                chamber,
                chamber_cc,
                function: lfunc,
                function_cc: lfunc_cc,
                status: lstatus,
                status_cc: lstatus_cc,
                mfr_code: lmfr_code,
                mfr_custom: lmfr_custom,
                model: lmodel,
                serial_number: lserial,
                extra: lextra,
                has_implant_date: seen_date,
                implant_days: limplant_days,
                polarity,
                polarity_cc,
            },
        );
    }

    // Pass 7: Parse optional Battery / Interrogation first so expected effectiveDateTime is known
    if let Some(bidx) = battery_idx {
        let bnode = bundle.entry(bidx).ok_or(malformed("missing Battery Observation"))?.resource;
        let b_days = validate_obs_common(
            &doc,
            &bundle,
            bnode,
            &[
                "status",
                "category",
                "code",
                "subject",
                "effectiveDateTime",
                "performer",
                "valueCodeableConcept",
                "device",
                "component",
            ],
            "procedure",
            patient_idx,
            prac_idx,
        )?
        .ok_or(malformed("Battery Observation.effectiveDateTime is required"))?;
        let dev_ref = doc.get(bnode, "device").ok_or(malformed("Battery Observation.device is required"))?;
        resolve_ref_exact(&doc, &bundle, dev_ref, gen_idx, "Battery Observation.device must reference Generator")?;

        let val_node = doc
            .get(bnode, "valueCodeableConcept")
            .ok_or(malformed("Battery Observation.valueCodeableConcept is required"))?;
        let (bs, bs_cc) =
            parse_battery_status_cc(&doc, val_node, m, &mut model.text, &mut model.codings)?;

        model.interrogation.present = true;
        model.interrogation.date_days = b_days;
        model.interrogation.battery_status = bs;
        model.interrogation.battery_status_cc = bs_cc;

        if let Some(comp_node) = doc.get(bnode, "component") {
            let comps = doc
                .as_array(comp_node)
                .ok_or(malformed("Battery Observation.component must be an array"))?;
            if comps.is_empty() || comps.len() > 4 {
                return Err(malformed("Battery Observation.component count out of range"));
            }
            for &c in comps {
                check_keys(&doc, c, &["code", "valueQuantity"])?;
                let ccode = doc.get(c, "code").ok_or(malformed("component.code is required"))?;
                let c_cc = validate_closed_cc(&doc, ccode)?;
                let vq = doc
                    .get(c, "valueQuantity")
                    .ok_or(malformed("Battery component.valueQuantity is required"))?;
                if cc_has_coding(&doc, &c_cc, SYS_MDC, "721536") {
                    if model.interrogation.has_battery_pct {
                        return Err(malformed("duplicate battery percentage component"));
                    }
                    let d = parse_ucum_qty(&doc, vq, "%")?;
                    model.interrogation.has_battery_pct = true;
                    model.interrogation.battery_pct = decimal_to_int(d, 0, 100)? as u8;
                } else if cc_has_coding(&doc, &c_cc, SYS_MDC, "721472") {
                    if model.interrogation.has_battery_yr {
                        return Err(malformed("duplicate battery longevity component"));
                    }
                    let d = parse_ucum_qty(&doc, vq, "a")?;
                    model.interrogation.has_battery_yr = true;
                    model.interrogation.battery_yr_tenths = decimal_to_tenths(d, 0, 250)? as u8;
                } else if cc_has_coding(&doc, &c_cc, SYS_MDC, "737696") {
                    if model.interrogation.has_atrial_burden {
                        return Err(malformed("duplicate atrial burden component"));
                    }
                    let d = parse_ucum_qty(&doc, vq, "%")?;
                    model.interrogation.has_atrial_burden = true;
                    model.interrogation.atrial_burden_pct = decimal_to_int(d, 0, 100)? as u8;
                } else if cc_has_coding(&doc, &c_cc, SYS_MDC, "737824") {
                    if model.interrogation.has_shock_count {
                        return Err(malformed("duplicate shock count component"));
                    }
                    let d = parse_ucum_qty(&doc, vq, "1")?;
                    model.interrogation.has_shock_count = true;
                    model.interrogation.shock_count_12m = decimal_to_int(d, 0, 255)? as u8;
                } else {
                    return Err(malformed("unknown Battery Observation component code"));
                }
            }
        }

        // Parse Lead Measurement Observations
        model.interrogation.nmeas = nmeas as u8;
        for i in 0..nmeas {
            let midx = at(&meas_indices, i);
            let mnode = bundle.entry(midx).ok_or(malformed("missing LeadMeasurement"))?.resource;
            let m_days = validate_obs_common(
                &doc,
                &bundle,
                mnode,
                &[
                    "status",
                    "category",
                    "code",
                    "subject",
                    "effectiveDateTime",
                    "performer",
                    "bodySite",
                    "device",
                    "component",
                ],
                "procedure",
                patient_idx,
                prac_idx,
            )?;
            if m_days != Some(b_days) {
                return Err(malformed("LeadMeasurement effectiveDateTime must match interrogation date"));
            }
            let bs_node = doc
                .get(mnode, "bodySite")
                .ok_or(malformed("LeadMeasurement.bodySite is required"))?;
            let (ch, ch_cc) =
                parse_chamber_cc(&doc, bs_node, m, &mut model.text, &mut model.codings)?;

            // Reject duplicate chamber across measurements
            for prev in 0..i {
                let pm = at(&model.interrogation.measurements, prev);
                if chambers_equal(&model.text, &model.codings, pm.chamber, pm.chamber_cc, ch, ch_cc) {
                    return Err(malformed("duplicate chamber in LeadMeasurement Observations"));
                }
            }

            // Expected device reference: first matching active lead, else generator
            let mut expected_dev_idx = gen_idx;
            for j in 0..nleads {
                let l = at(&model.leads, j);
                if l.has_chamber
                    && l.status == LEAD_STATUS_ACTIVE
                    && chambers_equal(&model.text, &model.codings, l.chamber, l.chamber_cc, ch, ch_cc)
                {
                    expected_dev_idx = at(&lead_indices, j);
                    break;
                }
            }
            let dev_ref = doc
                .get(mnode, "device")
                .ok_or(malformed("LeadMeasurement.device is required"))?;
            resolve_ref_exact(
                &doc,
                &bundle,
                dev_ref,
                expected_dev_idx,
                "LeadMeasurement.device must reference matching active lead or generator",
            )?;

            let comps = doc
                .get_array(mnode, "component")
                .ok_or(malformed("LeadMeasurement.component is required"))?;
            if comps.is_empty() || comps.len() > 3 {
                return Err(malformed("LeadMeasurement.component must have 1..=3 entries"));
            }
            let mut lm = LeadMeasurement {
                chamber: ch,
                chamber_cc: ch_cc,
                ..LeadMeasurement::default()
            };
            for &c in comps {
                check_keys(&doc, c, &["code", "valueQuantity"])?;
                let ccode = doc.get(c, "code").ok_or(malformed("component.code is required"))?;
                let c_cc = validate_closed_cc(&doc, ccode)?;
                let vq = doc
                    .get(c, "valueQuantity")
                    .ok_or(malformed("LeadMeasurement component.valueQuantity is required"))?;
                if cc_has_coding(&doc, &c_cc, SYS_CIED, "lead-impedance") {
                    if lm.has_impedance {
                        return Err(malformed("duplicate impedance component"));
                    }
                    let d = parse_ucum_qty(&doc, vq, "Ohm")?;
                    lm.has_impedance = true;
                    lm.impedance_ohms = decimal_to_int(d, 100, 3000)? as u16;
                } else if cc_has_coding(&doc, &c_cc, SYS_CIED, "lead-pacing-threshold") {
                    if lm.has_threshold {
                        return Err(malformed("duplicate pacing threshold component"));
                    }
                    let d = parse_ucum_qty(&doc, vq, "V")?;
                    lm.has_threshold = true;
                    lm.threshold_tenths_v = decimal_to_tenths(d, 1, 100)? as u8;
                } else if cc_has_coding(&doc, &c_cc, SYS_CIED, "lead-sensing-amplitude") {
                    if lm.has_sensing {
                        return Err(malformed("duplicate sensing amplitude component"));
                    }
                    let d = parse_ucum_qty(&doc, vq, "mV")?;
                    lm.has_sensing = true;
                    lm.sensing_tenths_mv = decimal_to_tenths(d, 1, 350)? as u16;
                } else {
                    return Err(malformed("unknown LeadMeasurement component code"));
                }
            }
            put(&mut model.interrogation.measurements, i, lm);
        }
    }

    let expected_eff_days: Option<u32> = if model.interrogation.present {
        Some(model.interrogation.date_days)
    } else if model.generator.has_implant_date {
        Some(model.generator.implant_days)
    } else {
        None
    };

    // Pass 8: Parse MRI Safety Observation
    {
        let mnode = bundle.entry(mri_idx).ok_or(malformed("missing MRI Safety Observation"))?.resource;
        let m_days = validate_obs_common(
            &doc,
            &bundle,
            mnode,
            &[
                "status",
                "category",
                "code",
                "subject",
                "effectiveDateTime",
                "performer",
                "valueCodeableConcept",
                "note",
                "device",
                "component",
            ],
            "procedure",
            patient_idx,
            prac_idx,
        )?;
        if m_days != expected_eff_days {
            return Err(malformed("MRI Safety effectiveDateTime must match interrogation/implant date"));
        }
        let dev_ref = doc.get(mnode, "device").ok_or(malformed("MRI Safety.device is required"))?;
        resolve_ref_exact(&doc, &bundle, dev_ref, gen_idx, "MRI Safety.device must reference Generator")?;

        let val_node = doc
            .get(mnode, "valueCodeableConcept")
            .ok_or(malformed("MRI Safety.valueCodeableConcept is required"))?;
        let (mst, mcc) =
            parse_mri_status_cc(&doc, val_node, m, &mut model.text, &mut model.codings)?;
        // Verify consistency with generator property[mriSafety]
        if mst != gen_mri_status
            || (mst == MRI_CUSTOM && !cc_equal(&model.text, &model.codings, mcc, gen_mri_status_cc))
        {
            return Err(malformed("MRI Safety Observation status disagrees with Generator MRI safety property"));
        }
        model.mri_safety.status = mst;
        model.mri_safety.status_cc = mcc;

        if let Some(note_node) = doc.get(mnode, "note") {
            let narr = doc.as_array(note_node).ok_or(malformed("MRI Safety.note must be an array"))?;
            if narr.len() != 1 {
                return Err(malformed("MRI Safety.note must have 1 entry"));
            }
            let nt = parse_annotation(&doc, at(narr, 0), MAX_NOTE_LEN)?;
            model.mri_safety.has_note = true;
            model.mri_safety.conditions_note = push_checked(m, &mut model.text, nt, MAX_NOTE_LEN)?;
        }

        if let Some(comp_node) = doc.get(mnode, "component") {
            let comps = doc
                .as_array(comp_node)
                .ok_or(malformed("MRI Safety.component must be an array"))?;
            if comps.is_empty() || comps.len() > 5 {
                return Err(malformed("MRI Safety.component count out of range"));
            }
            for &c in comps {
                let ccode = doc.get(c, "code").ok_or(malformed("MRI component.code is required"))?;
                let c_cc = validate_closed_cc(&doc, ccode)?;
                if cc_has_coding(&doc, &c_cc, SYS_CIED, "mri-max-static-field") {
                    check_keys(&doc, c, &["code", "valueQuantity"])?;
                    if model.mri_safety.has_max_field {
                        return Err(malformed("duplicate mri-max-static-field component"));
                    }
                    let vq = doc.get(c, "valueQuantity").ok_or(malformed("expected valueQuantity"))?;
                    let d = parse_ucum_qty(&doc, vq, "T")?;
                    model.mri_safety.has_max_field = true;
                    model.mri_safety.max_field_tenths = decimal_to_tenths(d, 1, 70)? as u8;
                } else if cc_has_coding(&doc, &c_cc, SYS_CIED, "mri-whole-body-allowed") {
                    check_keys(&doc, c, &["code", "valueBoolean"])?;
                    if model.mri_safety.whole_body_allowed != TRI_NONE {
                        return Err(malformed("duplicate mri-whole-body-allowed component"));
                    }
                    let b = doc.get_bool(c, "valueBoolean").ok_or(malformed("expected valueBoolean"))?;
                    model.mri_safety.whole_body_allowed = if b { TRI_TRUE } else { TRI_FALSE };
                } else if cc_has_coding(&doc, &c_cc, SYS_CIED, "mri-max-whole-body-sar") {
                    check_keys(&doc, c, &["code", "valueQuantity"])?;
                    if model.mri_safety.has_max_sar {
                        return Err(malformed("duplicate mri-max-whole-body-sar component"));
                    }
                    let vq = doc.get(c, "valueQuantity").ok_or(malformed("expected valueQuantity"))?;
                    let d = parse_ucum_qty(&doc, vq, "W/kg")?;
                    model.mri_safety.has_max_sar = true;
                    model.mri_safety.max_sar_tenths = decimal_to_tenths(d, 1, 100)? as u8;
                } else if cc_has_coding(&doc, &c_cc, SYS_CIED, "mri-mode-required") {
                    check_keys(&doc, c, &["code", "valueBoolean"])?;
                    if model.mri_safety.mri_mode_required != TRI_NONE {
                        return Err(malformed("duplicate mri-mode-required component"));
                    }
                    let b = doc.get_bool(c, "valueBoolean").ok_or(malformed("expected valueBoolean"))?;
                    model.mri_safety.mri_mode_required = if b { TRI_TRUE } else { TRI_FALSE };
                } else if cc_has_coding(&doc, &c_cc, SYS_CIED, "mri-abandoned-leads-present") {
                    check_keys(&doc, c, &["code", "valueBoolean"])?;
                    if model.mri_safety.abandoned_leads_present != TRI_NONE {
                        return Err(malformed("duplicate mri-abandoned-leads-present component"));
                    }
                    let b = doc.get_bool(c, "valueBoolean").ok_or(malformed("expected valueBoolean"))?;
                    model.mri_safety.abandoned_leads_present = if b { TRI_TRUE } else { TRI_FALSE };
                } else {
                    return Err(malformed("unknown MRI Safety component code"));
                }
            }
        }
    }

    // Pass 9: Parse optional Programmed Settings & Pacemaker Dependence
    if let Some(sidx) = settings_idx {
        let snode = bundle.entry(sidx).ok_or(malformed("missing Settings Observation"))?.resource;
        let s_days = validate_obs_common(
            &doc,
            &bundle,
            snode,
            &[
                "status",
                "category",
                "code",
                "subject",
                "effectiveDateTime",
                "performer",
                "valueCodeableConcept",
                "device",
                "component",
            ],
            "procedure",
            patient_idx,
            prac_idx,
        )?;
        if s_days != expected_eff_days {
            return Err(malformed("Settings effectiveDateTime must match interrogation/implant date"));
        }
        let dev_ref = doc.get(snode, "device").ok_or(malformed("Settings.device is required"))?;
        resolve_ref_exact(&doc, &bundle, dev_ref, gen_idx, "Settings.device must reference Generator")?;

        let val_node = doc
            .get(snode, "valueCodeableConcept")
            .ok_or(malformed("Settings.valueCodeableConcept is required"))?;
        let (pm, pm_cc) =
            parse_pacing_mode_cc(&doc, val_node, m, &mut model.text, &mut model.codings)?;

        model.settings.present = true;
        model.settings.pacing_mode = pm;
        model.settings.pacing_mode_cc = pm_cc;

        let comps = doc
            .get_array(snode, "component")
            .ok_or(malformed("Settings.component is required"))?;
        if comps.is_empty() || comps.len() > 6 {
            return Err(malformed("Settings.component must have 1..=6 entries"));
        }
        let mut seen_lower = false;
        for &c in comps {
            let ccode = doc.get(c, "code").ok_or(malformed("Settings component.code is required"))?;
            let c_cc = validate_closed_cc(&doc, ccode)?;
            if cc_has_coding(&doc, &c_cc, SYS_MDC, "730880") {
                check_keys(&doc, c, &["code", "valueQuantity"])?;
                if seen_lower {
                    return Err(malformed("duplicate lower rate component"));
                }
                seen_lower = true;
                let vq = doc.get(c, "valueQuantity").ok_or(malformed("expected valueQuantity"))?;
                let d = parse_ucum_qty(&doc, vq, "/min")?;
                model.settings.lower_rate_bpm = decimal_to_int(d, 30, 150)? as u8;
            } else if cc_has_coding(&doc, &c_cc, SYS_MDC, "731136") {
                check_keys(&doc, c, &["code", "valueQuantity"])?;
                if model.settings.has_upper_track {
                    return Err(malformed("duplicate upper tracking rate component"));
                }
                let vq = doc.get(c, "valueQuantity").ok_or(malformed("expected valueQuantity"))?;
                let d = parse_ucum_qty(&doc, vq, "/min")?;
                model.settings.has_upper_track = true;
                model.settings.upper_track_bpm = decimal_to_int(d, 80, 220)? as u8;
            } else if cc_has_coding(&doc, &c_cc, SYS_MDC, "731200") {
                check_keys(&doc, c, &["code", "valueQuantity"])?;
                if model.settings.has_upper_sensor {
                    return Err(malformed("duplicate upper sensor rate component"));
                }
                let vq = doc.get(c, "valueQuantity").ok_or(malformed("expected valueQuantity"))?;
                let d = parse_ucum_qty(&doc, vq, "/min")?;
                model.settings.has_upper_sensor = true;
                model.settings.upper_sensor_bpm = decimal_to_int(d, 80, 220)? as u8;
            } else if cc_has_coding(&doc, &c_cc, SYS_CIED, "vt-detection-zone-rate") {
                check_keys(&doc, c, &["code", "valueQuantity"])?;
                if model.settings.has_vt_zone {
                    return Err(malformed("duplicate VT zone component"));
                }
                let vq = doc.get(c, "valueQuantity").ok_or(malformed("expected valueQuantity"))?;
                let d = parse_ucum_qty(&doc, vq, "/min")?;
                model.settings.has_vt_zone = true;
                model.settings.vt_zone_bpm = decimal_to_int(d, 100, 260)? as u16;
            } else if cc_has_coding(&doc, &c_cc, SYS_CIED, "vf-detection-zone-rate") {
                check_keys(&doc, c, &["code", "valueQuantity"])?;
                if model.settings.has_vf_zone {
                    return Err(malformed("duplicate VF zone component"));
                }
                let vq = doc.get(c, "valueQuantity").ok_or(malformed("expected valueQuantity"))?;
                let d = parse_ucum_qty(&doc, vq, "/min")?;
                model.settings.has_vf_zone = true;
                model.settings.vf_zone_bpm = decimal_to_int(d, 150, 300)? as u16;
            } else if cc_has_coding(&doc, &c_cc, SYS_MDC, "729472") {
                check_keys(&doc, c, &["code", "valueCodeableConcept"])?;
                if model.settings.magnet_response != MAGNET_NONE {
                    return Err(malformed("duplicate magnet response component"));
                }
                let vc = doc
                    .get(c, "valueCodeableConcept")
                    .ok_or(malformed("expected valueCodeableConcept"))?;
                let (mr, mr_cc) =
                    parse_magnet_response_cc(&doc, vc, m, &mut model.text, &mut model.codings)?;
                model.settings.magnet_response = mr;
                model.settings.magnet_response_cc = mr_cc;
            } else {
                return Err(malformed("unknown Settings component code"));
            }
        }
        if !seen_lower {
            return Err(malformed("Settings requires lower rate limit component (MDC 730880)"));
        }

        if let Some(didx) = pm_dep_idx {
            let dnode = bundle.entry(didx).ok_or(malformed("missing PacemakerDependence"))?.resource;
            let d_days = validate_obs_common(
                &doc,
                &bundle,
                dnode,
                &[
                    "status",
                    "category",
                    "code",
                    "subject",
                    "effectiveDateTime",
                    "performer",
                    "valueBoolean",
                    "device",
                ],
                "exam",
                patient_idx,
                prac_idx,
            )?;
            if d_days != expected_eff_days {
                return Err(malformed("PacemakerDependence effectiveDateTime must match interrogation/implant date"));
            }
            let dev_ref = doc
                .get(dnode, "device")
                .ok_or(malformed("PacemakerDependence.device is required"))?;
            resolve_ref_exact(
                &doc,
                &bundle,
                dev_ref,
                gen_idx,
                "PacemakerDependence.device must reference Generator",
            )?;
            let b = doc
                .get_bool(dnode, "valueBoolean")
                .ok_or(malformed("PacemakerDependence.valueBoolean is required"))?;
            model.settings.pacemaker_dependent = if b { TRI_TRUE } else { TRI_FALSE };
        }
    }

    Ok(model)
}
