//! Deterministic, zero-float closed FHIR R4 `collection` Bundle renderer for `cied-implant`.
//! Always emits canonical CODEC-ABI v0.2 card contents: `{"bundle":<Bundle>}` or
//! `{"bundle":<Bundle>,"shlink":<ShLink>}` via `shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl`.

use crate::model::*;
use shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl;
use shc2_codec_kit::{at, limit, Av, Buf, Mem, R};

const PROF_BUNDLE: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-bundle";
const PROF_PATIENT: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-patient";
const PROF_GENERATOR: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-generator";
const PROF_LEAD: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-lead";
const PROF_ORG: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-organization";
const PROF_PRAC: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-practitioner";
const PROF_MRI: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-mri-safety";
const PROF_SETTINGS: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-settings";
const PROF_PM_DEP: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-pacemaker-dependence";
const PROF_BATTERY: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-battery";
const PROF_LEAD_MEAS: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-lead-measurement";

const SYS_SNOMED: &[u8] = b"http://snomed.info/sct";
const SYS_MDC: &[u8] = b"urn:iso:std:iso:11073:10101";
const SYS_CIED: &[u8] = b"https://lab.smarthealth.cards/CodeSystem/cied-implant";
const SYS_UCUM: &[u8] = b"http://unitsofmeasure.org";

#[inline(never)]
fn write_custom_cc<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    buf: &Buf,
    codings: &Av<Coding>,
    cc: CustomCc,
) {
    out.wb(m, b'{');
    let mut comma = false;
    let n = cc.coding_len as usize;
    if n > 0 {
        out.ws(m, b"\"coding\":[");
        let start = cc.coding_start as usize;
        for i in 0..n {
            if i > 0 {
                out.wb(m, b',');
            }
            let c = codings.get(start + i);
            out.wb(m, b'{');
            let mut cf = false;
            if c.has_system {
                out.ws(m, b"\"system\":");
                out.wjstr(m, buf.slice_ref(c.system));
                cf = true;
            }
            if c.has_code {
                if cf {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"code\":");
                out.wjstr(m, buf.slice_ref(c.code));
                cf = true;
            }
            if c.has_display {
                if cf {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"display\":");
                out.wjstr(m, buf.slice_ref(c.display));
            }
            out.wb(m, b'}');
        }
        out.wb(m, b']');
        comma = true;
    }
    if cc.has_text {
        if comma {
            out.wb(m, b',');
        }
        out.ws(m, b"\"text\":");
        out.wjstr(m, buf.slice_ref(cc.text));
    }
    out.wb(m, b'}');
}

fn write_single_coding_cc<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    sys: &[u8],
    code: &[u8],
    disp: &[u8],
    text: Option<&[u8]>,
) {
    out.ws(m, b"{\"coding\":[{\"system\":\"");
    out.ws(m, sys);
    out.ws(m, b"\",\"code\":\"");
    out.ws(m, code);
    out.ws(m, b"\",\"display\":\"");
    out.ws(m, disp);
    out.ws(m, b"\"}]");
    if let Some(t) = text {
        out.ws(m, b",\"text\":");
        out.wjstr(m, t);
    }
    out.wb(m, b'}');
}

fn write_dual_coding_cc<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    sys1: &[u8],
    code1: &[u8],
    disp1: &[u8],
    sys2: &[u8],
    code2: &[u8],
    disp2: &[u8],
    text: Option<&[u8]>,
) {
    out.ws(m, b"{\"coding\":[{\"system\":\"");
    out.ws(m, sys1);
    out.ws(m, b"\",\"code\":\"");
    out.ws(m, code1);
    out.ws(m, b"\",\"display\":\"");
    out.ws(m, disp1);
    out.ws(m, b"\"},{\"system\":\"");
    out.ws(m, sys2);
    out.ws(m, b"\",\"code\":\"");
    out.ws(m, code2);
    out.ws(m, b"\",\"display\":\"");
    out.ws(m, disp2);
    out.ws(m, b"\"}]");
    if let Some(t) = text {
        out.ws(m, b",\"text\":");
        out.wjstr(m, t);
    }
    out.wb(m, b'}');
}

pub fn device_type_snomed(dt: u8) -> (&'static [u8], &'static [u8], &'static [u8]) {
    // Verified SNOMED CT codes in http://hl7.org/fhir/ValueSet/device-kind
    match dt {
        0 => (b"14106009", b"Cardiac pacemaker", b"Cardiac pacemaker"),
        1 => (
            b"72506001",
            b"Implantable defibrillator",
            b"Implantable cardioverter-defibrillator (ICD)",
        ),
        2 => (
            b"704707009",
            b"Cardiac resynchronization therapy implantable defibrillator",
            b"Cardiac resynchronization therapy defibrillator (CRT-D)",
        ),
        3 => (
            b"704708004",
            b"Cardiac resynchronization therapy implantable pacemaker",
            b"Cardiac resynchronization therapy pacemaker (CRT-P)",
        ),
        4 => (
            b"1204291003",
            b"Leadless implantable cardiac pacemaker",
            b"Leadless cardiac pacemaker",
        ),
        5 => (
            b"1236894001",
            b"Subcutaneous implantable cardioverter defibrillator",
            b"Subcutaneous implantable cardioverter-defibrillator (S-ICD)",
        ),
        _ => (
            b"470646006",
            b"Implantable cardiac monitor",
            b"Implantable loop recorder (ILR)",
        ),
    }
}

pub fn implant_site_info(
    site: u8,
) -> (&'static [u8], &'static [u8], &'static [u8], &'static [u8]) {
    // (snomed_code, snomed_display, cied_code, cied_display/text)
    match site {
        0 => (b"78904004", b"Chest wall structure", b"site-left-pectoral", b"Left pectoral"),
        1 => (b"78904004", b"Chest wall structure", b"site-right-pectoral", b"Right pectoral"),
        2 => (b"818983003", b"Abdomen", b"site-abdominal", b"Abdominal"),
        3 => (b"78904004", b"Chest wall structure", b"site-left-midaxillary", b"Left midaxillary"),
        _ => (
            b"53085002",
            b"Right cardiac ventricular structure",
            b"site-intracardiac-rv",
            b"Intracardiac right ventricle",
        ),
    }
}

pub fn mri_status_info(st: u8) -> (&'static [u8], &'static [u8]) {
    match st {
        MRI_CONDITIONAL => (b"mr-conditional", b"MR Conditional"),
        MRI_UNSAFE => (b"mr-unsafe", b"MR Unsafe"),
        MRI_MR_SAFE => (b"mr-safe", b"MR Safe"),
        _ => (b"mri-safety-unknown", b"MRI Safety Information Unknown"),
    }
}

fn write_chamber_cc<M: Mem>(m: &mut M, out: &mut Buf, model: &CiedModel, ch: u8, cc: CustomCc) {
    if ch == CHAMBER_CUSTOM {
        write_custom_cc(m, out, &model.text, &model.codings, cc);
        return;
    }
    match ch {
        0 => write_single_coding_cc(
            m,
            out,
            SYS_MDC,
            b"753859",
            b"MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_RA",
            Some(b"Right atrium (RA)"),
        ),
        1 => write_single_coding_cc(
            m,
            out,
            SYS_MDC,
            b"753860",
            b"MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_RV",
            Some(b"Right ventricle (RV)"),
        ),
        2 => write_single_coding_cc(
            m,
            out,
            SYS_MDC,
            b"753858",
            b"MDC_IDC_ENUM_LEAD_LOCATION_CHAMBER_LV",
            Some(b"Left ventricle / coronary sinus (LV)"),
        ),
        3 => write_single_coding_cc(
            m,
            out,
            SYS_CIED,
            b"chamber-his-bundle",
            b"His bundle",
            Some(b"His bundle"),
        ),
        4 => write_single_coding_cc(
            m,
            out,
            SYS_CIED,
            b"chamber-lbbap",
            b"Left bundle branch area",
            Some(b"Left bundle branch area"),
        ),
        _ => write_single_coding_cc(
            m,
            out,
            SYS_CIED,
            b"chamber-subcutaneous",
            b"Subcutaneous",
            Some(b"Subcutaneous"),
        ),
    }
}

fn write_lead_status_cc<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    model: &CiedModel,
    st: u8,
    cc: CustomCc,
) {
    if st == LEAD_STATUS_CUSTOM {
        write_custom_cc(m, out, &model.text, &model.codings, cc);
        return;
    }
    match st {
        LEAD_STATUS_ACTIVE => write_single_coding_cc(
            m,
            out,
            SYS_MDC,
            b"753985",
            b"MDC_IDC_ENUM_LEAD_STATUS_Connected",
            Some(b"active"),
        ),
        LEAD_STATUS_ABANDONED => write_single_coding_cc(
            m,
            out,
            SYS_MDC,
            b"753986",
            b"MDC_IDC_ENUM_LEAD_STATUS_Abandoned",
            Some(b"abandoned"),
        ),
        LEAD_STATUS_CAPPED => write_single_coding_cc(
            m,
            out,
            SYS_CIED,
            b"lead-status-capped",
            b"Capped",
            Some(b"capped"),
        ),
        LEAD_STATUS_EXTRACTED => write_single_coding_cc(
            m,
            out,
            SYS_CIED,
            b"lead-status-extracted",
            b"Extracted",
            Some(b"extracted"),
        ),
        _ => write_single_coding_cc(
            m,
            out,
            SYS_CIED,
            b"lead-status-unknown",
            b"Unknown",
            Some(b"unknown"),
        ),
    }
}

fn write_polarity_cc<M: Mem>(m: &mut M, out: &mut Buf, model: &CiedModel, p: u8, cc: CustomCc) {
    if p == POLARITY_CUSTOM {
        write_custom_cc(m, out, &model.text, &model.codings, cc);
        return;
    }
    match p {
        POLARITY_BIPOLAR => write_single_coding_cc(
            m,
            out,
            SYS_MDC,
            b"753794",
            b"MDC_IDC_ENUM_LEAD_POLARITY_TYPE_BI",
            Some(b"bipolar"),
        ),
        POLARITY_UNIPOLAR => write_single_coding_cc(
            m,
            out,
            SYS_MDC,
            b"753793",
            b"MDC_IDC_ENUM_LEAD_POLARITY_TYPE_UNI",
            Some(b"unipolar"),
        ),
        POLARITY_INTEGRATED_BIPOLAR => write_single_coding_cc(
            m,
            out,
            SYS_CIED,
            b"polarity-integrated-bipolar",
            b"Integrated bipolar",
            Some(b"integrated-bipolar"),
        ),
        _ => write_single_coding_cc(
            m,
            out,
            SYS_MDC,
            b"753796",
            b"MDC_IDC_ENUM_LEAD_POLARITY_TYPE_QUAD",
            Some(b"quadripolar"),
        ),
    }
}

fn write_pacing_mode_cc<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    model: &CiedModel,
    mode: u8,
    cc: CustomCc,
) {
    if mode == PACING_MODE_CUSTOM {
        write_custom_cc(m, out, &model.text, &model.codings, cc);
        return;
    }
    let (sys, code, disp, text): (&[u8], &[u8], &[u8], &[u8]) = match mode {
        0 => (SYS_MDC, b"754760", b"MDC_IDC_ENUM_BRADY_MODE_DDD", b"DDD"),
        1 => (SYS_MDC, b"754761", b"MDC_IDC_ENUM_BRADY_MODE_DDDR", b"DDDR"),
        2 => (SYS_MDC, b"754773", b"MDC_IDC_ENUM_BRADY_MODE_VVI", b"VVI"),
        3 => (SYS_MDC, b"754774", b"MDC_IDC_ENUM_BRADY_MODE_VVIR", b"VVIR"),
        4 => (SYS_MDC, b"754753", b"MDC_IDC_ENUM_BRADY_MODE_AAI", b"AAI"),
        5 => (SYS_MDC, b"754754", b"MDC_IDC_ENUM_BRADY_MODE_AAIR", b"AAIR"),
        6 => (SYS_MDC, b"754762", b"MDC_IDC_ENUM_BRADY_MODE_DDI", b"DDI"),
        7 => (SYS_MDC, b"754771", b"MDC_IDC_ENUM_BRADY_MODE_VOO", b"VOO"),
        8 => (SYS_MDC, b"754764", b"MDC_IDC_ENUM_BRADY_MODE_DOO", b"DOO"),
        9 => (SYS_MDC, b"754780", b"MDC_IDC_ENUM_BRADY_MODE_ODO", b"ODO"),
        10 => (SYS_CIED, b"pacing-mode-crt-ddd", b"CRT-DDD", b"CRT-DDD"),
        _ => (SYS_CIED, b"pacing-mode-crt-dddr", b"CRT-DDDR", b"CRT-DDDR"),
    };
    write_single_coding_cc(m, out, sys, code, disp, Some(text));
}

fn write_magnet_response_cc<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    model: &CiedModel,
    mr: u8,
    cc: CustomCc,
) {
    if mr == MAGNET_CUSTOM {
        write_custom_cc(m, out, &model.text, &model.codings, cc);
        return;
    }
    let (code, disp): (&[u8], &[u8]) = match mr {
        MAGNET_ASYNC_PACING => (b"magnet-async-pacing", b"Asynchronous pacing"),
        MAGNET_TACHY_INHIBIT => (b"magnet-tachy-inhibit", b"Tachycardia therapy inhibited"),
        MAGNET_MONITOR_ONLY => (b"magnet-monitor-only", b"Monitor only"),
        _ => (b"magnet-off", b"Magnet response off"),
    };
    write_single_coding_cc(m, out, SYS_CIED, code, disp, Some(disp));
}

fn write_battery_status_cc<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    model: &CiedModel,
    st: u8,
    cc: CustomCc,
) {
    if st == BATTERY_CUSTOM {
        write_custom_cc(m, out, &model.text, &model.codings, cc);
        return;
    }
    let (code, disp, text): (&[u8], &[u8], &[u8]) = match st {
        0 => (b"754113", b"MDC_IDC_ENUM_BATTERY_STATUS_BOS", b"BOS (OK)"),
        1 => (b"754115", b"MDC_IDC_ENUM_BATTERY_STATUS_RRT", b"ERI / RRT"),
        _ => (b"754114", b"MDC_IDC_ENUM_BATTERY_STATUS_EOS", b"EOL / EOS"),
    };
    write_single_coding_cc(m, out, SYS_MDC, code, disp, Some(text));
}

fn emit_entry_start<M: Mem>(m: &mut M, out: &mut Buf, idx: u32, rtype: &[u8], profile: &[u8]) {
    if idx > 0 {
        out.wb(m, b',');
    }
    out.ws(m, b"{\"fullUrl\":\"resource:");
    out.wu(m, idx as u64);
    out.ws(m, b"\",\"resource\":{\"resourceType\":\"");
    out.ws(m, rtype);
    out.ws(m, b"\",\"id\":\"");
    out.wu(m, idx as u64);
    out.ws(m, b"\",\"meta\":{\"profile\":[\"");
    out.ws(m, profile);
    out.ws(m, b"\"]}");
}

fn emit_device_uscore_fields<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    text: &Buf,
    status: &[u8],
    manufacturer: &[u8],
    serial_number: &[u8],
    model_number: &[u8],
    ex: &DeviceUsCoreExtra,
) {
    // FHIR R4 Device field order: udiCarrier, status, distinctIdentifier, manufacturer,
    // manufactureDate, expirationDate, lotNumber, serialNumber, modelNumber
    if ex.has_udi {
        out.ws(m, b",\"udiCarrier\":[{\"deviceIdentifier\":");
        out.wjstr(m, text.slice_ref(ex.udi_di));
        if ex.has_udi_hr {
            out.ws(m, b",\"carrierHRF\":");
            out.wjstr(m, text.slice_ref(ex.udi_hr));
        }
        out.ws(m, b"}]");
    }
    out.ws(m, b",\"status\":\"");
    out.ws(m, status);
    out.wb(m, b'"');
    if ex.has_distinct_id {
        out.ws(m, b",\"distinctIdentifier\":");
        out.wjstr(m, text.slice_ref(ex.distinct_id));
    }
    out.ws(m, b",\"manufacturer\":");
    out.wjstr(m, manufacturer);
    if ex.has_mfr_date {
        out.ws(m, b",\"manufactureDate\":\"");
        write_iso_date_days(m, out, ex.mfr_date_days);
        out.wb(m, b'"');
    }
    if ex.has_exp_date {
        out.ws(m, b",\"expirationDate\":\"");
        write_iso_date_days(m, out, ex.exp_date_days);
        out.wb(m, b'"');
    }
    if ex.has_lot_number {
        out.ws(m, b",\"lotNumber\":");
        out.wjstr(m, text.slice_ref(ex.lot_number));
    }
    out.ws(m, b",\"serialNumber\":");
    out.wjstr(m, serial_number);
    out.ws(m, b",\"modelNumber\":");
    out.wjstr(m, model_number);
}

fn emit_obs_head<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    idx: u32,
    profile: &[u8],
    category_code: &[u8],
    category_disp: &[u8],
    code_sys: &[u8],
    code: &[u8],
    code_disp: &[u8],
    code_text: &[u8],
    effective_days: Option<u32>,
    prac_idx: Option<u32>,
) {
    emit_entry_start(m, out, idx, b"Observation", profile);
    out.ws(
        m,
        b",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"",
    );
    out.ws(m, category_code);
    out.ws(m, b"\",\"display\":\"");
    out.ws(m, category_disp);
    out.ws(m, b"\"}]}],\"code\":");
    write_single_coding_cc(m, out, code_sys, code, code_disp, Some(code_text));
    out.ws(m, b",\"subject\":{\"reference\":\"resource:0\"}");
    if let Some(d) = effective_days {
        out.ws(m, b",\"effectiveDateTime\":\"");
        write_iso_date_days(m, out, d);
        out.wb(m, b'"');
    }
    if let Some(pidx) = prac_idx {
        out.ws(m, b",\"performer\":[{\"reference\":\"resource:");
        out.wu(m, pidx as u64);
        out.ws(m, b"\"}]");
    }
}

fn emit_qty_component<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    comma: &mut bool,
    sys: &[u8],
    code: &[u8],
    disp: &[u8],
    text: &[u8],
    val: u64,
    is_tenths: bool,
    unit: &[u8],
    ucum_code: &[u8],
) {
    if *comma {
        out.wb(m, b',');
    }
    *comma = true;
    out.ws(m, b"{\"code\":");
    write_single_coding_cc(m, out, sys, code, disp, Some(text));
    out.ws(m, b",\"valueQuantity\":{\"value\":");
    if is_tenths {
        write_tenths(m, out, val as u32);
    } else {
        out.wu(m, val);
    }
    out.ws(m, b",\"unit\":\"");
    out.ws(m, unit);
    out.ws(m, b"\",\"system\":\"");
    out.ws(m, SYS_UCUM);
    out.ws(m, b"\",\"code\":\"");
    out.ws(m, ucum_code);
    out.ws(m, b"\"}}");
}

fn emit_bool_component<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    comma: &mut bool,
    sys: &[u8],
    code: &[u8],
    disp: &[u8],
    val: bool,
) {
    if *comma {
        out.wb(m, b',');
    }
    *comma = true;
    out.ws(m, b"{\"code\":");
    write_single_coding_cc(m, out, sys, code, disp, Some(disp));
    out.ws(m, b",\"valueBoolean\":");
    out.ws(m, if val { b"true" } else { b"false" });
    out.wb(m, b'}');
}

fn lead_mdc_codes(chamber: u8) -> (
    (&'static [u8], &'static [u8]),
    (&'static [u8], &'static [u8]),
    (&'static [u8], &'static [u8]),
) {
    match chamber {
        0 => (
            (b"722432", b"MDC_IDC_MSMT_LEADCHNL_RA_IMPEDANCE_VALUE"),
            (b"722176", b"MDC_IDC_MSMT_LEADCHNL_RA_PACING_THRESHOLD_AMPLITUDE"),
            (b"722051", b"MDC_IDC_MSMT_LEADCHNL_RA_SENSING_INTR_AMPL_MEAN"),
        ),
        1 => (
            (b"722433", b"MDC_IDC_MSMT_LEADCHNL_RV_IMPEDANCE_VALUE"),
            (b"722177", b"MDC_IDC_MSMT_LEADCHNL_RV_PACING_THRESHOLD_AMPLITUDE"),
            (b"722055", b"MDC_IDC_MSMT_LEADCHNL_RV_SENSING_INTR_AMPL_MEAN"),
        ),
        2 => (
            (b"722435", b"MDC_IDC_MSMT_LEADCHNL_LV_IMPEDANCE_VALUE"),
            (b"722179", b"MDC_IDC_MSMT_LEADCHNL_LV_PACING_THRESHOLD_AMPLITUDE"),
            (b"722063", b"MDC_IDC_MSMT_LEADCHNL_LV_SENSING_INTR_AMPL_MEAN"),
        ),
        _ => (
            (b"722436", b"MDC_IDC_MSMT_LEADCHNL_MIXED_IMPEDANCE_VALUE"),
            (b"722180", b"MDC_IDC_MSMT_LEADCHNL_MIXED_PACING_THRESHOLD_AMPLITUDE"),
            (b"722067", b"MDC_IDC_MSMT_LEADCHNL_MIXED_SENSING_INTR_AMPL_MEAN"),
        ),
    }
}

fn emit_lead_meas_component<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    comma: &mut bool,
    mdc_code: &[u8],
    mdc_disp: &[u8],
    cied_code: &[u8],
    cied_disp: &[u8],
    val: u64,
    is_tenths: bool,
    unit: &[u8],
    ucum_code: &[u8],
) {
    if *comma {
        out.wb(m, b',');
    }
    *comma = true;
    out.ws(m, b"{\"code\":");
    write_dual_coding_cc(
        m,
        out,
        SYS_MDC,
        mdc_code,
        mdc_disp,
        SYS_CIED,
        cied_code,
        cied_disp,
        Some(cied_disp),
    );
    out.ws(m, b",\"valueQuantity\":{\"value\":");
    if is_tenths {
        write_tenths(m, out, val as u32);
    } else {
        out.wu(m, val);
    }
    out.ws(m, b",\"unit\":\"");
    out.ws(m, unit);
    out.ws(m, b"\",\"system\":\"");
    out.ws(m, SYS_UCUM);
    out.ws(m, b"\",\"code\":\"");
    out.ws(m, ucum_code);
    out.ws(m, b"\"}}");
}

fn emit_bundle<M: Mem>(m: &mut M, out: &mut Buf, model: &CiedModel) {
    out.ws(m, b"{\"resourceType\":\"Bundle\",\"meta\":{\"profile\":[\"");
    out.ws(m, PROF_BUNDLE);
    out.ws(m, b"\"]}");
    if model.has_bundle_ident {
        out.ws(m, b",\"identifier\":{");
        if model.has_bundle_ident_system {
            out.ws(m, b"\"system\":");
            out.wjstr(m, model.text.slice_ref(model.bundle_ident_system));
            out.wb(m, b',');
        }
        out.ws(m, b"\"value\":");
        out.wjstr(m, model.text.slice_ref(model.bundle_ident_value));
        out.wb(m, b'}');
    }
    out.ws(m, b",\"type\":\"collection\"");
    if model.has_bundle_timestamp {
        out.ws(m, b",\"timestamp\":");
        out.wjstr(m, model.text.slice_ref(model.bundle_timestamp));
    }
    out.ws(m, b",\"entry\":[");

    let nleads = model.nleads as u32;
    let org_idx = if model.generator.has_center { Some(2 + nleads) } else { None };
    let prac_idx = if model.generator.ep.present {
        Some(2 + nleads + if org_idx.is_some() { 1 } else { 0 })
    } else {
        None
    };

    // 0. Patient (US Core Patient derivative)
    emit_entry_start(m, out, 0, b"Patient", PROF_PATIENT);
    out.ws(m, b",\"identifier\":[{\"system\":");
    out.wjstr(m, model.text.slice_ref(model.patient.ident_system));
    out.ws(m, b",\"value\":");
    out.wjstr(m, model.text.slice_ref(model.patient.ident_value));
    out.ws(m, b"}],\"name\":[{\"family\":");
    out.wjstr(m, model.text.slice_ref(model.patient.family));
    out.ws(m, b",\"given\":[");
    for i in 0..model.patient.ngiven as usize {
        if i > 0 {
            out.wb(m, b',');
        }
        out.wjstr(m, model.text.slice_ref(at(&model.patient.given, i)));
    }
    out.ws(m, b"]}]");
    if model.patient.has_gender {
        let gs: &[u8] = match model.patient.gender {
            0 => b"male",
            1 => b"female",
            2 => b"other",
            _ => b"unknown",
        };
        out.ws(m, b",\"gender\":\"");
        out.ws(m, gs);
        out.wb(m, b'"');
    }
    out.ws(m, b",\"birthDate\":\"");
    write_iso_date_days(m, out, model.patient.birth_days);
    out.ws(m, b"\"}}");

    // 1. Pulse Generator Device (US Core Implantable Device derivative)
    let g = &model.generator;
    emit_entry_start(m, out, 1, b"Device", PROF_GENERATOR);
    emit_device_uscore_fields(
        m,
        out,
        &model.text,
        b"active",
        model.mfr_slice(g.mfr_code, g.mfr_custom),
        model.text.slice_ref(g.serial_number),
        model.text.slice_ref(g.model),
        &g.extra,
    );
    out.ws(m, b",\"type\":");
    if g.device_type == DEVICE_TYPE_CUSTOM {
        write_custom_cc(m, out, &model.text, &model.codings, g.device_type_cc);
    } else {
        let (dt_code, dt_disp, dt_text) = device_type_snomed(g.device_type);
        write_single_coding_cc(m, out, SYS_SNOMED, dt_code, dt_disp, Some(dt_text));
    }
    // Generator properties: optional implantDate, optional implantSite, required mriSafety
    out.ws(m, b",\"property\":[");
    let mut gp_comma = false;
    if g.has_implant_date {
        out.ws(m, b"{\"type\":");
        write_single_coding_cc(
            m,
            out,
            SYS_MDC,
            b"720901",
            b"MDC_IDC_DEV_IMPLANT_DT",
            Some(b"Implant date"),
        );
        out.ws(m, b",\"valueCode\":[{\"text\":\"");
        write_iso_date_days(m, out, g.implant_days);
        out.ws(m, b"\"}]}");
        gp_comma = true;
    }
    if g.has_implant_site {
        if gp_comma {
            out.wb(m, b',');
        }
        out.ws(m, b"{\"type\":");
        write_single_coding_cc(
            m,
            out,
            SYS_SNOMED,
            b"363698007",
            b"Finding site",
            Some(b"Implant site"),
        );
        out.ws(m, b",\"valueCode\":[");
        if g.implant_site == IMPLANT_SITE_CUSTOM {
            write_custom_cc(m, out, &model.text, &model.codings, g.implant_site_cc);
        } else {
            let (sct_code, sct_disp, cied_code, cied_disp) = implant_site_info(g.implant_site);
            write_dual_coding_cc(
                m,
                out,
                SYS_SNOMED,
                sct_code,
                sct_disp,
                SYS_CIED,
                cied_code,
                cied_disp,
                Some(cied_disp),
            );
        }
        out.ws(m, b"]}");
        gp_comma = true;
    }
    if gp_comma {
        out.wb(m, b',');
    }
    out.ws(m, b"{\"type\":");
    write_single_coding_cc(
        m,
        out,
        SYS_CIED,
        b"mri-safety-status",
        b"MRI safety status",
        Some(b"MRI safety status"),
    );
    out.ws(m, b",\"valueCode\":[");
    if model.mri_safety.status == MRI_CUSTOM {
        write_custom_cc(m, out, &model.text, &model.codings, model.mri_safety.status_cc);
    } else {
        let (mri_code, mri_disp) = mri_status_info(model.mri_safety.status);
        write_single_coding_cc(m, out, SYS_CIED, mri_code, mri_disp, Some(mri_disp));
    }
    out.ws(m, b"]}]");
    out.ws(m, b",\"patient\":{\"reference\":\"resource:0\"}");
    if let Some(oidx) = org_idx {
        out.ws(m, b",\"owner\":{\"reference\":\"resource:");
        out.wu(m, oidx as u64);
        out.ws(m, b"\"}");
    }
    out.ws(m, b"}}");

    // 2..2+nleads: Lead Devices (US Core Implantable Device derivative)
    let mut idx = 2u32;
    for i in 0..model.nleads as usize {
        if let Some(l) = model.leads.get(i) {
            emit_entry_start(m, out, idx, b"Device", PROF_LEAD);
            let status_bytes: &[u8] = match l.status {
                LEAD_STATUS_ACTIVE => b"active",
                LEAD_STATUS_ABANDONED | LEAD_STATUS_CAPPED | LEAD_STATUS_EXTRACTED => b"inactive",
                _ => b"unknown",
            };
            emit_device_uscore_fields(
                m,
                out,
                &model.text,
                status_bytes,
                model.mfr_slice(l.mfr_code, l.mfr_custom),
                model.text.slice_ref(l.serial_number),
                model.text.slice_ref(l.model),
                &l.extra,
            );
            out.ws(m, b",\"type\":");
            if l.function == LEAD_FUNC_CUSTOM {
                write_custom_cc(m, out, &model.text, &model.codings, l.function_cc);
            } else {
                match l.function {
                    0 => write_single_coding_cc(
                        m,
                        out,
                        SYS_SNOMED,
                        b"360129009",
                        b"Cardiac pacemaker lead",
                        Some(b"Pacing and sensing lead"),
                    ),
                    1 => write_single_coding_cc(
                        m,
                        out,
                        SYS_SNOMED,
                        b"705939002",
                        b"Internal defibrillator electrode",
                        Some(b"Defibrillation lead"),
                    ),
                    _ => write_dual_coding_cc(
                        m,
                        out,
                        SYS_SNOMED,
                        b"360129009",
                        b"Cardiac pacemaker lead",
                        SYS_CIED,
                        b"lead-function-sensing-only",
                        b"Sensing-only lead",
                        Some(b"Sensing-only lead"),
                    ),
                }
            }
            out.ws(m, b",\"property\":[");
            let mut lp_comma = false;
            if l.has_chamber {
                out.ws(m, b"{\"type\":");
                write_single_coding_cc(
                    m,
                    out,
                    SYS_MDC,
                    b"720966",
                    b"MDC_IDC_LEAD_LOCATION",
                    Some(b"Chamber"),
                );
                out.ws(m, b",\"valueCode\":[");
                write_chamber_cc(m, out, model, l.chamber, l.chamber_cc);
                out.ws(m, b"]}");
                lp_comma = true;
            }
            if lp_comma {
                out.wb(m, b',');
            }
            out.ws(m, b"{\"type\":");
            write_single_coding_cc(
                m,
                out,
                SYS_MDC,
                b"720970",
                b"MDC_IDC_LEAD_CONNECTION_STATUS",
                Some(b"Lead status"),
            );
            out.ws(m, b",\"valueCode\":[");
            write_lead_status_cc(m, out, model, l.status, l.status_cc);
            out.ws(m, b"]}");
            if l.has_implant_date {
                out.ws(m, b",{\"type\":");
                write_single_coding_cc(
                    m,
                    out,
                    SYS_MDC,
                    b"720964",
                    b"MDC_IDC_LEAD_IMPLANT_DT",
                    Some(b"Implant date"),
                );
                out.ws(m, b",\"valueCode\":[{\"text\":\"");
                write_iso_date_days(m, out, l.implant_days);
                out.ws(m, b"\"}]}");
            }
            if l.polarity != POLARITY_NONE {
                out.ws(m, b",{\"type\":");
                write_single_coding_cc(
                    m,
                    out,
                    SYS_MDC,
                    b"720965",
                    b"MDC_IDC_LEAD_POLARITY_TYPE",
                    Some(b"Polarity"),
                );
                out.ws(m, b",\"valueCode\":[");
                write_polarity_cc(m, out, model, l.polarity, l.polarity_cc);
                out.ws(m, b"]}");
            }
            out.ws(m, b"],\"patient\":{\"reference\":\"resource:0\"}");
            if l.status == LEAD_STATUS_ACTIVE {
                out.ws(m, b",\"parent\":{\"reference\":\"resource:1\"}");
            }
            out.ws(m, b"}}");
            idx += 1;
        }
    }

    // Optional Organization (implantingCenter, US Core Organization derivative)
    if g.has_center {
        emit_entry_start(m, out, idx, b"Organization", PROF_ORG);
        out.ws(m, b",\"active\":true,\"name\":");
        out.wjstr(m, model.text.slice_ref(g.implanting_center));
        out.ws(m, b"}}");
        idx += 1;
    }

    // Optional Practitioner (electrophysiologist)
    if g.ep.present {
        emit_entry_start(m, out, idx, b"Practitioner", PROF_PRAC);
        out.ws(m, b",\"name\":[{\"text\":");
        out.wjstr(m, model.text.slice_ref(g.ep.name));
        out.ws(m, b"}]");
        if g.ep.has_phone {
            out.ws(m, b",\"telecom\":[{\"system\":\"phone\",\"value\":");
            out.wjstr(m, model.text.slice_ref(g.ep.phone));
            out.ws(m, b",\"use\":\"work\"}]");
        }
        out.ws(m, b"}}");
        idx += 1;
    }

    let eff_days: Option<u32> = if model.interrogation.present {
        Some(model.interrogation.date_days)
    } else if g.has_implant_date {
        Some(g.implant_days)
    } else {
        None
    };

    // MRI Safety Observation (always emitted)
    let ms = &model.mri_safety;
    emit_obs_head(
        m,
        out,
        idx,
        PROF_MRI,
        b"procedure",
        b"Procedure",
        SYS_CIED,
        b"mri-safety-status",
        b"MRI safety status",
        b"CIED MRI Safety Status",
        eff_days,
        prac_idx,
    );
    out.ws(m, b",\"valueCodeableConcept\":");
    if ms.status == MRI_CUSTOM {
        write_custom_cc(m, out, &model.text, &model.codings, ms.status_cc);
    } else {
        let (mri_code, mri_disp) = mri_status_info(ms.status);
        write_single_coding_cc(m, out, SYS_CIED, mri_code, mri_disp, Some(mri_disp));
    }
    if ms.has_note {
        out.ws(m, b",\"note\":[{\"text\":");
        out.wjstr(m, model.text.slice_ref(ms.conditions_note));
        out.ws(m, b"}]");
    }
    out.ws(m, b",\"device\":{\"reference\":\"resource:1\"}");
    let has_mri_comp = ms.has_max_field
        || ms.whole_body_allowed != TRI_NONE
        || ms.has_max_sar
        || ms.mri_mode_required != TRI_NONE
        || ms.abandoned_leads_present != TRI_NONE;
    if has_mri_comp {
        out.ws(m, b",\"component\":[");
        let mut comma = false;
        if ms.has_max_field {
            emit_qty_component(
                m,
                out,
                &mut comma,
                SYS_CIED,
                b"mri-max-static-field",
                b"Maximum static magnetic field strength",
                b"Maximum static magnetic field strength",
                ms.max_field_tenths as u64,
                true,
                b"T",
                b"T",
            );
        }
        if ms.whole_body_allowed != TRI_NONE {
            emit_bool_component(
                m,
                out,
                &mut comma,
                SYS_CIED,
                b"mri-whole-body-allowed",
                b"Whole-body MRI scan allowed",
                ms.whole_body_allowed == TRI_TRUE,
            );
        }
        if ms.has_max_sar {
            emit_qty_component(
                m,
                out,
                &mut comma,
                SYS_CIED,
                b"mri-max-whole-body-sar",
                b"Maximum whole-body SAR",
                b"Maximum whole-body SAR",
                ms.max_sar_tenths as u64,
                true,
                b"W/kg",
                b"W/kg",
            );
        }
        if ms.mri_mode_required != TRI_NONE {
            emit_bool_component(
                m,
                out,
                &mut comma,
                SYS_CIED,
                b"mri-mode-required",
                b"MRI programming mode required",
                ms.mri_mode_required == TRI_TRUE,
            );
        }
        if ms.abandoned_leads_present != TRI_NONE {
            emit_bool_component(
                m,
                out,
                &mut comma,
                SYS_CIED,
                b"mri-abandoned-leads-present",
                b"Abandoned leads present",
                ms.abandoned_leads_present == TRI_TRUE,
            );
        }
        out.wb(m, b']');
    }
    out.ws(m, b"}}");
    idx += 1;

    // Programmed Settings Observation (optional)
    if model.settings.present {
        let s = &model.settings;
        emit_obs_head(
            m,
            out,
            idx,
            PROF_SETTINGS,
            b"procedure",
            b"Procedure",
            SYS_MDC,
            b"730752",
            b"MDC_IDC_SET_BRADY_MODE",
            b"Programmed pacing mode and rate settings",
            eff_days,
            prac_idx,
        );
        out.ws(m, b",\"valueCodeableConcept\":");
        write_pacing_mode_cc(m, out, model, s.pacing_mode, s.pacing_mode_cc);
        out.ws(m, b",\"device\":{\"reference\":\"resource:1\"},\"component\":[");
        let mut comma = false;
        emit_qty_component(
            m,
            out,
            &mut comma,
            SYS_MDC,
            b"730880",
            b"MDC_IDC_SET_BRADY_LOWRATE",
            b"Lower rate limit",
            s.lower_rate_bpm as u64,
            false,
            b"beats/min",
            b"/min",
        );
        if s.has_upper_track {
            emit_qty_component(
                m,
                out,
                &mut comma,
                SYS_MDC,
                b"731136",
                b"MDC_IDC_SET_BRADY_MAX_TRACKING_RATE",
                b"Upper tracking rate",
                s.upper_track_bpm as u64,
                false,
                b"beats/min",
                b"/min",
            );
        }
        if s.has_upper_sensor {
            emit_qty_component(
                m,
                out,
                &mut comma,
                SYS_MDC,
                b"731200",
                b"MDC_IDC_SET_BRADY_MAX_SENSOR_RATE",
                b"Upper sensor rate",
                s.upper_sensor_bpm as u64,
                false,
                b"beats/min",
                b"/min",
            );
        }
        if s.has_vt_zone {
            emit_qty_component(
                m,
                out,
                &mut comma,
                SYS_CIED,
                b"vt-detection-zone-rate",
                b"VT detection zone rate",
                b"VT detection zone rate",
                s.vt_zone_bpm as u64,
                false,
                b"beats/min",
                b"/min",
            );
        }
        if s.has_vf_zone {
            emit_qty_component(
                m,
                out,
                &mut comma,
                SYS_CIED,
                b"vf-detection-zone-rate",
                b"VF detection zone rate",
                b"VF detection zone rate",
                s.vf_zone_bpm as u64,
                false,
                b"beats/min",
                b"/min",
            );
        }
        if s.magnet_response != MAGNET_NONE {
            if comma {
                out.wb(m, b',');
            }
            out.ws(m, b"{\"code\":");
            write_single_coding_cc(
                m,
                out,
                SYS_MDC,
                b"729472",
                b"MDC_IDC_SET_MAGNET_RESP",
                Some(b"Magnet response"),
            );
            out.ws(m, b",\"valueCodeableConcept\":");
            write_magnet_response_cc(m, out, model, s.magnet_response, s.magnet_response_cc);
            out.wb(m, b'}');
        }
        out.ws(m, b"]}}");
        idx += 1;

        // Pacemaker Dependence Observation
        if s.pacemaker_dependent != TRI_NONE {
            emit_obs_head(
                m,
                out,
                idx,
                PROF_PM_DEP,
                b"exam",
                b"Exam",
                SYS_CIED,
                b"pacemaker-dependent",
                b"Pacemaker dependent",
                b"Pacemaker dependent",
                eff_days,
                prac_idx,
            );
            out.ws(m, b",\"valueBoolean\":");
            out.ws(m, if s.pacemaker_dependent == TRI_TRUE { b"true" } else { b"false" });
            out.ws(m, b",\"device\":{\"reference\":\"resource:1\"}}}");
            idx += 1;
        }
    }

    // Latest Interrogation: Battery & Arrhythmia Status Observation + Lead Measurement Observations
    if model.interrogation.present {
        let ig = &model.interrogation;
        emit_obs_head(
            m,
            out,
            idx,
            PROF_BATTERY,
            b"procedure",
            b"Procedure",
            SYS_MDC,
            b"721280",
            b"MDC_IDC_MSMT_BATTERY_STATUS",
            b"CIED Battery Status and Interrogation Summary",
            Some(ig.date_days),
            prac_idx,
        );
        out.ws(m, b",\"valueCodeableConcept\":");
        write_battery_status_cc(m, out, model, ig.battery_status, ig.battery_status_cc);
        out.ws(m, b",\"device\":{\"reference\":\"resource:1\"}");

        let has_ig_comp = ig.has_battery_pct
            || ig.has_battery_yr
            || ig.has_atrial_burden
            || ig.has_shock_count;
        if has_ig_comp {
            out.ws(m, b",\"component\":[");
            let mut comma = false;
            if ig.has_battery_pct {
                emit_qty_component(
                    m,
                    out,
                    &mut comma,
                    SYS_MDC,
                    b"721536",
                    b"MDC_IDC_MSMT_BATTERY_REMAINING_PERCENTAGE",
                    b"Battery remaining percentage",
                    ig.battery_pct as u64,
                    false,
                    b"%",
                    b"%",
                );
            }
            if ig.has_battery_yr {
                emit_qty_component(
                    m,
                    out,
                    &mut comma,
                    SYS_MDC,
                    b"721472",
                    b"MDC_IDC_MSMT_BATTERY_REMAINING_LONGEVITY",
                    b"Estimated battery longevity remaining",
                    ig.battery_yr_tenths as u64,
                    true,
                    b"yr",
                    b"a",
                );
            }
            if ig.has_atrial_burden {
                emit_qty_component(
                    m,
                    out,
                    &mut comma,
                    SYS_MDC,
                    b"737696",
                    b"MDC_IDC_STAT_AT_BURDEN_PERCENT",
                    b"Atrial arrhythmia (AT/AF) burden",
                    ig.atrial_burden_pct as u64,
                    false,
                    b"%",
                    b"%",
                );
            }
            if ig.has_shock_count {
                emit_qty_component(
                    m,
                    out,
                    &mut comma,
                    SYS_MDC,
                    b"737824",
                    b"MDC_IDC_STAT_TACHYTHERAPY_SHOCKS_DELIVERED_RECENT",
                    b"Defibrillation shocks delivered (12 months)",
                    ig.shock_count_12m as u64,
                    false,
                    b"shocks",
                    b"1",
                );
            }
            out.wb(m, b']');
        }
        out.ws(m, b"}}");
        idx += 1;

        // Per-chamber Lead Measurement Observations
        for i in 0..ig.nmeas as usize {
            if let Some(lm) = ig.measurements.get(i) {
                let mut dev_idx = 1u32;
                for j in 0..model.nleads as usize {
                    if let Some(l) = model.leads.get(j) {
                        if l.has_chamber
                            && l.status == LEAD_STATUS_ACTIVE
                            && chambers_equal(
                                &model.text,
                                &model.codings,
                                l.chamber,
                                l.chamber_cc,
                                lm.chamber,
                                lm.chamber_cc,
                            )
                        {
                            dev_idx = 2 + j as u32;
                            break;
                        }
                    }
                }
                emit_obs_head(
                    m,
                    out,
                    idx,
                    PROF_LEAD_MEAS,
                    b"procedure",
                    b"Procedure",
                    SYS_CIED,
                    b"lead-channel-measurements",
                    b"Lead channel electrical measurements",
                    b"Lead channel electrical measurements",
                    Some(ig.date_days),
                    prac_idx,
                );
                out.ws(m, b",\"bodySite\":");
                write_chamber_cc(m, out, model, lm.chamber, lm.chamber_cc);
                out.ws(m, b",\"device\":{\"reference\":\"resource:");
                out.wu(m, dev_idx as u64);
                out.ws(m, b"\"},\"component\":[");
                let ((imp_c, imp_d), (thr_c, thr_d), (sns_c, sns_d)) = lead_mdc_codes(lm.chamber);
                let mut comma = false;
                if lm.has_impedance {
                    emit_lead_meas_component(
                        m,
                        out,
                        &mut comma,
                        imp_c,
                        imp_d,
                        b"lead-impedance",
                        b"Lead impedance",
                        lm.impedance_ohms as u64,
                        false,
                        b"Ohm",
                        b"Ohm",
                    );
                }
                if lm.has_threshold {
                    emit_lead_meas_component(
                        m,
                        out,
                        &mut comma,
                        thr_c,
                        thr_d,
                        b"lead-pacing-threshold",
                        b"Pacing capture threshold",
                        lm.threshold_tenths_v as u64,
                        true,
                        b"V",
                        b"V",
                    );
                }
                if lm.has_sensing {
                    emit_lead_meas_component(
                        m,
                        out,
                        &mut comma,
                        sns_c,
                        sns_d,
                        b"lead-sensing-amplitude",
                        b"Intrinsic sensing amplitude",
                        lm.sensing_tenths_mv as u64,
                        true,
                        b"mV",
                        b"mV",
                    );
                }
                out.ws(m, b"]}}");
                idx += 1;
            }
        }
    }

    out.ws(m, b"]}");
}

#[inline(never)]
pub fn render_output<M: Mem>(m: &mut M, model: &CiedModel) -> R<&'static [u8]> {
    let mut bundle_buf = Buf::new(m, 4096)?;
    emit_bundle(m, &mut bundle_buf, model);
    if bundle_buf.oom {
        return Err(limit("out of memory"));
    }
    let bundle_bytes = bundle_buf.into_slice();
    let mut out = Buf::new(m, bundle_bytes.len().saturating_add(512))?;
    emit_card_contents_with_shl(
        m,
        &mut out,
        Some(bundle_bytes),
        &model.text,
        if model.shlink.present { Some(&model.shlink) } else { None },
    )?;
    if out.oom {
        return Err(limit("out of memory"));
    }
    Ok(out.into_slice())
}
