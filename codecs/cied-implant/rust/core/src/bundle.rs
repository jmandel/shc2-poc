//! Deterministic, zero-float FHIR R4 `collection` Bundle renderer for `cied-implant`.
//! Emits bare FHIR R4 `Bundle` when no `shlink` is present, or `{"bundle":...,"shlink":...}`
//! when an embedded SMART Health Link is present (CODEC-ABI v0.2).

use crate::model::*;
use shc2_codec_kit::{at, emit_shlink_json, limit, Av, Buf, Mem, R};

const US_CORE_DEVICE_PROFILE: &[u8] =
    b"http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device";

fn write_jstr_inner<M: Mem>(m: &mut M, out: &mut Buf, xs: &[u8]) {
    for &c in xs {
        match c {
            b'"' => out.ws(m, b"\\\""),
            b'\\' => out.ws(m, b"\\\\"),
            0x08 => out.ws(m, b"\\b"),
            0x0c => out.ws(m, b"\\f"),
            b'\n' => out.ws(m, b"\\n"),
            b'\r' => out.ws(m, b"\\r"),
            b'\t' => out.ws(m, b"\\t"),
            0..=0x1f => {}
            _ => out.wb(m, c),
        }
    }
}

fn cc_summary<'a>(buf: &'a Buf, codings: &Av<Coding>, cc: CustomCc) -> &'a [u8] {
    if cc.has_text {
        return buf.slice_ref(cc.text);
    }
    if cc.coding_len > 0 {
        let c = codings.get(cc.coding_start as usize);
        if c.has_display {
            return buf.slice_ref(c.display);
        }
        if c.has_code {
            return buf.slice_ref(c.code);
        }
        if c.has_system {
            return buf.slice_ref(c.system);
        }
    }
    b"Custom"
}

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

fn device_type_snomed(dt: u8) -> (&'static [u8], &'static [u8], &'static [u8]) {
    // (snomed_code, snomed_display, text)
    match dt {
        0 => (b"14106009", b"Cardiac pacemaker", b"Cardiac pacemaker"),
        1 => (
            b"72506001",
            b"Automatic implantable cardioverter/defibrillator",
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
        4 => (b"14106009", b"Cardiac pacemaker", b"Leadless cardiac pacemaker"),
        5 => (
            b"72506001",
            b"Automatic implantable cardioverter/defibrillator",
            b"Subcutaneous implantable cardioverter-defibrillator (S-ICD)",
        ),
        _ => (
            b"468875000",
            b"Implantable cardiac monitor",
            b"Implantable loop recorder (ILR)",
        ),
    }
}

fn implant_site_snomed(site: u8) -> (&'static [u8], &'static [u8], &'static [u8]) {
    // (snomed_code, snomed_display, canonical_label)
    match site {
        0 => (b"78904004", b"Chest wall structure", b"left-pectoral"),
        1 => (b"78904004", b"Chest wall structure", b"right-pectoral"),
        2 => (b"818983003", b"Abdomen", b"abdominal"),
        3 => (b"78904004", b"Chest wall structure", b"left-midaxillary"),
        _ => (b"53085002", b"Right ventricular structure", b"intracardiac-rv"),
    }
}

fn mri_status_nci(st: u8) -> (&'static [u8], &'static [u8], &'static [u8]) {
    // (ncit_code, ncit_display, canonical_label)
    match st {
        MRI_CONDITIONAL => (b"C106046", b"MR Conditional", b"conditional"),
        MRI_UNSAFE => (b"C106047", b"MR Unsafe", b"unsafe"),
        MRI_MR_SAFE => (b"C106045", b"MR Safe", b"mr-safe"),
        _ => (b"C113844", b"MRI Safety Information Unknown", b"unknown"),
    }
}

fn chamber_info(ch: u8) -> (&'static [u8], &'static [u8]) {
    match ch {
        0 => (b"ra", b"Right atrium"),
        1 => (b"rv", b"Right ventricle"),
        2 => (b"lv-cs", b"Left ventricle / coronary sinus"),
        3 => (b"his-bundle", b"His bundle"),
        4 => (b"lbbap", b"Left bundle branch area"),
        _ => (b"subcutaneous", b"Subcutaneous"),
    }
}

fn lead_func_snomed(f: u8) -> (&'static [u8], &'static [u8], &'static [u8]) {
    match f {
        0 => (b"360129009", b"Cardiac pacemaker lead", b"pacing-sensing"),
        1 => (b"467060005", b"Implantable defibrillator electrode", b"defibrillation"),
        _ => (b"360129009", b"Cardiac pacemaker lead", b"sensing-only"),
    }
}

fn lead_status_str(st: u8) -> &'static [u8] {
    match st {
        LEAD_STATUS_ACTIVE => b"active",
        LEAD_STATUS_ABANDONED => b"abandoned",
        LEAD_STATUS_CAPPED => b"capped",
        LEAD_STATUS_EXTRACTED => b"extracted",
        _ => b"unknown",
    }
}

fn polarity_str(p: u8) -> &'static [u8] {
    match p {
        POLARITY_BIPOLAR => b"bipolar",
        POLARITY_UNIPOLAR => b"unipolar",
        POLARITY_INTEGRATED_BIPOLAR => b"integrated-bipolar",
        _ => b"quadripolar",
    }
}

fn pacing_mode_str(mode: u8) -> &'static [u8] {
    match mode {
        0 => b"DDD",
        1 => b"DDDR",
        2 => b"VVI",
        3 => b"VVIR",
        4 => b"AAI",
        5 => b"AAIR",
        6 => b"DDI",
        7 => b"VOO",
        8 => b"DOO",
        9 => b"ODO",
        10 => b"CRT-DDD",
        _ => b"CRT-DDDR",
    }
}

fn magnet_response_str(mr: u8) -> &'static [u8] {
    match mr {
        MAGNET_ASYNC_PACING => b"async-pacing",
        MAGNET_TACHY_INHIBIT => b"tachy-inhibit",
        MAGNET_MONITOR_ONLY => b"monitor-only",
        _ => b"off",
    }
}

fn battery_status_info(st: u8) -> (&'static [u8], &'static [u8], &'static [u8]) {
    match st {
        0 => (b"BOS", b"Beginning of Service (OK)", b"ok"),
        1 => (b"ERI", b"Elective Replacement Indicator (ERI)", b"eri"),
        _ => (b"EOL", b"End of Life (EOL)", b"eol"),
    }
}

fn emit_entry_start<M: Mem>(m: &mut M, out: &mut Buf, idx: u32, rtype: &[u8]) {
    if idx > 0 {
        out.wb(m, b',');
    }
    out.ws(m, b"{\"fullUrl\":\"resource:");
    out.wu(m, idx as u64);
    out.ws(m, b"\",\"resource\":{\"resourceType\":\"");
    out.ws(m, rtype);
    out.ws(m, b"\",\"id\":\"");
    out.wu(m, idx as u64);
    out.wb(m, b'"');
}

fn emit_obs_head<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    idx: u32,
    category_code: &[u8],
    category_disp: &[u8],
    code_sys: &[u8],
    code: &[u8],
    code_disp: &[u8],
    code_text: &[u8],
    effective_days: u32,
    device_idx: u32,
    prac_idx: Option<u32>,
) {
    emit_entry_start(m, out, idx, b"Observation");
    out.ws(
        m,
        b",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"",
    );
    out.ws(m, category_code);
    out.ws(m, b"\",\"display\":\"");
    out.ws(m, category_disp);
    out.ws(m, b"\"}]}],\"code\":{\"coding\":[{\"system\":\"");
    out.ws(m, code_sys);
    out.ws(m, b"\",\"code\":\"");
    out.ws(m, code);
    out.ws(m, b"\",\"display\":\"");
    out.ws(m, code_disp);
    out.ws(m, b"\"}],\"text\":");
    out.wjstr(m, code_text);
    out.ws(m, b"},\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"");
    write_iso_date_days(m, out, effective_days);
    out.wb(m, b'"');
    if let Some(pidx) = prac_idx {
        out.ws(m, b",\"performer\":[{\"reference\":\"resource:");
        out.wu(m, pidx as u64);
        out.ws(m, b"\"}]");
    }
    out.ws(m, b",\"device\":{\"reference\":\"resource:");
    out.wu(m, device_idx as u64);
    out.ws(m, b"\"}");
}

fn emit_mdc_qty_component<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    comma: &mut bool,
    mdc_code: &[u8],
    mdc_disp: &[u8],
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
    out.ws(
        m,
        b"{\"code\":{\"coding\":[{\"system\":\"urn:iso:std:iso:11073:10101\",\"code\":\"",
    );
    out.ws(m, mdc_code);
    out.ws(m, b"\",\"display\":\"");
    out.ws(m, mdc_disp);
    out.ws(m, b"\"}],\"text\":");
    out.wjstr(m, text);
    out.ws(m, b"},\"valueQuantity\":{\"value\":");
    if is_tenths {
        write_tenths(m, out, val as u32);
    } else {
        out.wu(m, val);
    }
    out.ws(m, b",\"unit\":\"");
    out.ws(m, unit);
    out.ws(m, b"\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"");
    out.ws(m, ucum_code);
    out.ws(m, b"\"}}");
}

fn emit_bundle<M: Mem>(m: &mut M, out: &mut Buf, model: &CiedModel) {
    out.ws(m, b"{\"resourceType\":\"Bundle\",\"type\":\"collection\",\"entry\":[");

    let nleads = model.nleads as u32;
    let org_idx = if model.generator.has_center { Some(2 + nleads) } else { None };
    let prac_idx = if model.generator.ep.present {
        Some(2 + nleads + if org_idx.is_some() { 1 } else { 0 })
    } else {
        None
    };

    // 0. Patient
    emit_entry_start(m, out, 0, b"Patient");
    out.ws(m, b",\"name\":[{\"family\":");
    out.wjstr(m, model.text.slice_ref(model.patient.family));
    out.ws(m, b",\"given\":[");
    for i in 0..model.patient.ngiven as usize {
        if i > 0 {
            out.wb(m, b',');
        }
        out.wjstr(m, model.text.slice_ref(at(&model.patient.given, i)));
    }
    out.ws(m, b"]}]");
    if model.patient.gender != 0 {
        let gs: &[u8] = match model.patient.gender {
            1 => b"male",
            2 => b"female",
            3 => b"other",
            _ => b"unknown",
        };
        out.ws(m, b",\"gender\":\"");
        out.ws(m, gs);
        out.wb(m, b'"');
    }
    out.ws(m, b",\"birthDate\":\"");
    write_iso_date_days(m, out, model.patient.birth_days);
    out.ws(m, b"\"}}");

    // 1. Pulse Generator Device
    let g = &model.generator;
    emit_entry_start(m, out, 1, b"Device");
    out.ws(m, b",\"meta\":{\"profile\":[\"");
    out.ws(m, US_CORE_DEVICE_PROFILE);
    out.ws(m, b"\"]}");
    if g.has_udi_di || g.has_udi_hr {
        out.ws(m, b",\"udiCarrier\":[{");
        let mut uc = false;
        if g.has_udi_di {
            out.ws(m, b"\"deviceIdentifier\":");
            out.wjstr(m, model.text.slice_ref(g.udi_di));
            uc = true;
        }
        if g.has_udi_hr {
            if uc {
                out.wb(m, b',');
            }
            out.ws(m, b"\"carrierHRF\":");
            out.wjstr(m, model.text.slice_ref(g.udi_hr));
        }
        out.ws(m, b"}]");
    }
    out.ws(m, b",\"status\":\"active\",\"manufacturer\":");
    out.wjstr(m, model.mfr_slice(g.mfr_code, g.mfr_custom));
    out.ws(m, b",\"serialNumber\":");
    out.wjstr(m, model.text.slice_ref(g.serial_number));
    out.ws(m, b",\"modelNumber\":");
    out.wjstr(m, model.text.slice_ref(g.model));

    out.ws(m, b",\"type\":");
    if g.device_type == DEVICE_TYPE_CUSTOM {
        write_custom_cc(m, out, &model.text, &model.codings, g.device_type_cc);
    } else {
        let (dt_code, dt_disp, dt_text) = device_type_snomed(g.device_type);
        out.ws(m, b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"");
        out.ws(m, dt_code);
        out.ws(m, b"\",\"display\":\"");
        out.ws(m, dt_disp);
        out.ws(m, b"\"}],\"text\":\"");
        out.ws(m, dt_text);
        out.ws(m, b"\"}");
    }
    out.ws(m, b",\"patient\":{\"reference\":\"resource:0\"}");
    if let Some(oidx) = org_idx {
        out.ws(m, b",\"owner\":{\"reference\":\"resource:");
        out.wu(m, oidx as u64);
        out.ws(m, b"\"}");
    }
    // Generator properties: implant date, implant site, MRI safety status
    out.ws(
        m,
        b",\"property\":[{\"type\":{\"coding\":[{\"system\":\"urn:iso:std:iso:11073:10101\",\"code\":\"737568\",\"display\":\"MDC_IDC_PG_IMPLANT_DT\"}],\"text\":\"Implant date\"},\"valueCode\":[{\"text\":\"",
    );
    write_iso_date_days(m, out, g.implant_days);
    out.ws(
        m,
        b"\"}]},{\"type\":{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"363698007\",\"display\":\"Finding site\"}],\"text\":\"Implant site\"},\"valueCode\":[",
    );
    if g.implant_site == IMPLANT_SITE_CUSTOM {
        write_custom_cc(m, out, &model.text, &model.codings, g.implant_site_cc);
    } else {
        let (site_code, site_disp, site_text) = implant_site_snomed(g.implant_site);
        out.ws(m, b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"");
        out.ws(m, site_code);
        out.ws(m, b"\",\"display\":\"");
        out.ws(m, site_disp);
        out.ws(m, b"\"}],\"text\":\"");
        out.ws(m, site_text);
        out.ws(m, b"\"}");
    }
    out.ws(
        m,
        b"]},{\"type\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"75529-8\",\"display\":\"MRI safety status\"}],\"text\":\"MRI safety status\"},\"valueCode\":[",
    );
    if model.mri_safety.status == MRI_CUSTOM {
        write_custom_cc(m, out, &model.text, &model.codings, model.mri_safety.status_cc);
    } else {
        let (mri_code, mri_disp, mri_text) = mri_status_nci(model.mri_safety.status);
        out.ws(m, b"{\"coding\":[{\"system\":\"http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl\",\"code\":\"");
        out.ws(m, mri_code);
        out.ws(m, b"\",\"display\":\"");
        out.ws(m, mri_disp);
        out.ws(m, b"\"}],\"text\":\"");
        out.ws(m, mri_text);
        out.ws(m, b"\"}");
    }
    out.ws(m, b"]}]}}");

    // 2..2+nleads: Lead Devices
    let mut idx = 2u32;
    for i in 0..model.nleads as usize {
        if let Some(l) = model.leads.get(i) {
            emit_entry_start(m, out, idx, b"Device");
            out.ws(m, b",\"meta\":{\"profile\":[\"");
            out.ws(m, US_CORE_DEVICE_PROFILE);
            out.ws(m, b"\"]},\"status\":\"");
            match l.status {
                LEAD_STATUS_ACTIVE => out.ws(m, b"active"),
                LEAD_STATUS_ABANDONED | LEAD_STATUS_CAPPED | LEAD_STATUS_EXTRACTED => {
                    out.ws(m, b"inactive")
                }
                _ => out.ws(m, b"unknown"),
            }
            out.ws(m, b"\",\"manufacturer\":");
            out.wjstr(m, model.mfr_slice(l.mfr_code, l.mfr_custom));
            out.ws(m, b",\"serialNumber\":");
            out.wjstr(m, model.text.slice_ref(l.serial_number));
            out.ws(m, b",\"modelNumber\":");
            out.wjstr(m, model.text.slice_ref(l.model));
            out.ws(m, b",\"type\":");
            if l.function == LEAD_FUNC_CUSTOM {
                write_custom_cc(m, out, &model.text, &model.codings, l.function_cc);
            } else {
                let (lf_code, lf_disp, lf_text) = lead_func_snomed(l.function);
                out.ws(m, b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"");
                out.ws(m, lf_code);
                out.ws(m, b"\",\"display\":\"");
                out.ws(m, lf_disp);
                out.ws(m, b"\"}],\"text\":\"");
                out.ws(m, lf_text);
                out.ws(m, b"\"}");
            }
            out.ws(m, b",\"patient\":{\"reference\":\"resource:0\"}");
            if l.status == LEAD_STATUS_ACTIVE {
                out.ws(m, b",\"parent\":{\"reference\":\"resource:1\"}");
            }
            out.ws(
                m,
                b",\"property\":[{\"type\":{\"coding\":[{\"system\":\"urn:iso:std:iso:11073:10101\",\"code\":\"737776\",\"display\":\"MDC_IDC_LEAD_LOCATION\"}],\"text\":\"Chamber\"},\"valueCode\":[",
            );
            if l.chamber == CHAMBER_CUSTOM {
                write_custom_cc(m, out, &model.text, &model.codings, l.chamber_cc);
            } else {
                let (ch_code, ch_disp) = chamber_info(l.chamber);
                out.ws(m, b"{\"text\":\"");
                out.ws(m, ch_code);
                out.ws(m, b" (");
                out.ws(m, ch_disp);
                out.ws(m, b")\"}");
            }
            out.ws(
                m,
                b"]},{\"type\":{\"coding\":[{\"system\":\"urn:iso:std:iso:11073:10101\",\"code\":\"737792\",\"display\":\"MDC_IDC_LEAD_STATUS\"}],\"text\":\"Lead status\"},\"valueCode\":[",
            );
            if l.status == LEAD_STATUS_CUSTOM {
                write_custom_cc(m, out, &model.text, &model.codings, l.status_cc);
            } else {
                out.ws(m, b"{\"text\":\"");
                out.ws(m, lead_status_str(l.status));
                out.ws(m, b"\"}");
            }
            out.ws(
                m,
                b"]},{\"type\":{\"coding\":[{\"system\":\"urn:iso:std:iso:11073:10101\",\"code\":\"737744\",\"display\":\"MDC_IDC_LEAD_IMPLANT_DT\"}],\"text\":\"Implant date\"},\"valueCode\":[{\"text\":\"",
            );
            write_iso_date_days(m, out, l.implant_days);
            out.ws(m, b"\"}]}");
            if l.polarity != POLARITY_NONE {
                out.ws(
                    m,
                    b",{\"type\":{\"coding\":[{\"system\":\"urn:iso:std:iso:11073:10101\",\"code\":\"737808\",\"display\":\"MDC_IDC_LEAD_POLARITY_TYPE\"}],\"text\":\"Polarity\"},\"valueCode\":[",
                );
                if l.polarity == POLARITY_CUSTOM {
                    write_custom_cc(m, out, &model.text, &model.codings, l.polarity_cc);
                } else {
                    out.ws(m, b"{\"text\":\"");
                    out.ws(m, polarity_str(l.polarity));
                    out.ws(m, b"\"}");
                }
                out.ws(m, b"]}");
            }
            out.ws(m, b"]}}");
            idx += 1;
        }
    }

    // Optional Organization (implantingCenter)
    if g.has_center {
        emit_entry_start(m, out, idx, b"Organization");
        out.ws(m, b",\"name\":");
        out.wjstr(m, model.text.slice_ref(g.implanting_center));
        out.ws(m, b"}}");
        idx += 1;
    }

    // Optional Practitioner (electrophysiologist)
    if g.ep.present {
        emit_entry_start(m, out, idx, b"Practitioner");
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

    let eff_days = if model.interrogation.present {
        model.interrogation.date_days
    } else {
        g.implant_days
    };

    // MRI Safety Observation (always emitted)
    let ms = &model.mri_safety;
    emit_obs_head(
        m,
        out,
        idx,
        b"procedure",
        b"Procedure",
        b"http://loinc.org",
        b"75529-8",
        b"MRI safety status",
        b"CIED MRI Safety Status",
        eff_days,
        1,
        prac_idx,
    );
    out.ws(m, b",\"valueCodeableConcept\":");
    if ms.status == MRI_CUSTOM {
        write_custom_cc(m, out, &model.text, &model.codings, ms.status_cc);
    } else {
        let (mri_code, mri_disp, mri_text) = mri_status_nci(ms.status);
        out.ws(
            m,
            b"{\"coding\":[{\"system\":\"http://ncicb.nci.nih.gov/xml/owl/EVS/Thesaurus.owl\",\"code\":\"",
        );
        out.ws(m, mri_code);
        out.ws(m, b"\",\"display\":\"");
        out.ws(m, mri_disp);
        out.ws(m, b"\"}],\"text\":\"");
        out.ws(m, mri_text);
        out.ws(m, b"\"}");
    }
    if ms.has_note {
        out.ws(m, b",\"note\":[{\"text\":");
        out.wjstr(m, model.text.slice_ref(ms.conditions_note));
        out.ws(m, b"}]");
    }
    let has_mri_comp = ms.has_max_field
        || ms.whole_body_allowed != TRI_NONE
        || ms.has_max_sar
        || ms.mri_mode_required != TRI_NONE
        || ms.abandoned_leads_present != TRI_NONE;
    if has_mri_comp {
        out.ws(m, b",\"component\":[");
        let mut comma = false;
        if ms.has_max_field {
            if comma {
                out.wb(m, b',');
            }
            comma = true;
            out.ws(
                m,
                b"{\"code\":{\"text\":\"Maximum static magnetic field strength\"},\"valueQuantity\":{\"value\":",
            );
            write_tenths(m, out, ms.max_field_tenths as u32);
            out.ws(m, b",\"unit\":\"T\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"T\"}}");
        }
        if ms.whole_body_allowed != TRI_NONE {
            if comma {
                out.wb(m, b',');
            }
            comma = true;
            out.ws(m, b"{\"code\":{\"text\":\"Whole-body MRI scan allowed\"},\"valueBoolean\":");
            out.ws(m, if ms.whole_body_allowed == TRI_TRUE { b"true" } else { b"false" });
            out.wb(m, b'}');
        }
        if ms.has_max_sar {
            if comma {
                out.wb(m, b',');
            }
            comma = true;
            out.ws(
                m,
                b"{\"code\":{\"text\":\"Maximum whole-body SAR\"},\"valueQuantity\":{\"value\":",
            );
            write_tenths(m, out, ms.max_sar_tenths as u32);
            out.ws(
                m,
                b",\"unit\":\"W/kg\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"W/kg\"}}",
            );
        }
        if ms.mri_mode_required != TRI_NONE {
            if comma {
                out.wb(m, b',');
            }
            comma = true;
            out.ws(
                m,
                b"{\"code\":{\"text\":\"MRI programming mode required\"},\"valueBoolean\":",
            );
            out.ws(m, if ms.mri_mode_required == TRI_TRUE { b"true" } else { b"false" });
            out.wb(m, b'}');
        }
        if ms.abandoned_leads_present != TRI_NONE {
            if comma {
                out.wb(m, b',');
            }
            out.ws(m, b"{\"code\":{\"text\":\"Abandoned leads present\"},\"valueBoolean\":");
            out.ws(m, if ms.abandoned_leads_present == TRI_TRUE { b"true" } else { b"false" });
            out.wb(m, b'}');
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
            b"procedure",
            b"Procedure",
            b"urn:iso:std:iso:11073:10101",
            b"739536",
            b"MDC_IDC_SET_BRADY_MODE",
            b"Programmed pacing mode and rate settings",
            eff_days,
            1,
            prac_idx,
        );
        out.ws(m, b",\"valueCodeableConcept\":");
        if s.pacing_mode == PACING_MODE_CUSTOM {
            write_custom_cc(m, out, &model.text, &model.codings, s.pacing_mode_cc);
        } else {
            out.ws(m, b"{\"text\":\"");
            out.ws(m, pacing_mode_str(s.pacing_mode));
            out.ws(m, b"\"}");
        }
        out.ws(m, b",\"component\":[");
        let mut comma = false;
        emit_mdc_qty_component(
            m,
            out,
            &mut comma,
            b"739552",
            b"MDC_IDC_SET_BRADY_LOWRATE",
            b"Lower rate limit",
            s.lower_rate_bpm as u64,
            false,
            b"beats/min",
            b"/min",
        );
        if s.has_upper_track {
            emit_mdc_qty_component(
                m,
                out,
                &mut comma,
                b"739600",
                b"MDC_IDC_SET_BRADY_MAX_TRACKING_RATE",
                b"Upper tracking rate",
                s.upper_track_bpm as u64,
                false,
                b"beats/min",
                b"/min",
            );
        }
        if s.has_upper_sensor {
            emit_mdc_qty_component(
                m,
                out,
                &mut comma,
                b"739616",
                b"MDC_IDC_SET_BRADY_MAX_SENSOR_RATE",
                b"Upper sensor rate",
                s.upper_sensor_bpm as u64,
                false,
                b"beats/min",
                b"/min",
            );
        }
        if s.has_vt_zone {
            emit_mdc_qty_component(
                m,
                out,
                &mut comma,
                b"740096",
                b"MDC_IDC_SET_TACHYTHERAPY_VT",
                b"VT detection zone",
                s.vt_zone_bpm as u64,
                false,
                b"beats/min",
                b"/min",
            );
        }
        if s.has_vf_zone {
            emit_mdc_qty_component(
                m,
                out,
                &mut comma,
                b"740112",
                b"MDC_IDC_SET_TACHYTHERAPY_VF",
                b"VF detection zone",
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
            out.ws(
                m,
                b"{\"code\":{\"coding\":[{\"system\":\"urn:iso:std:iso:11073:10101\",\"code\":\"739712\",\"display\":\"MDC_IDC_SET_MAGNET_RESPONSE\"}],\"text\":\"Magnet response\"},\"valueCodeableConcept\":",
            );
            if s.magnet_response == MAGNET_CUSTOM {
                write_custom_cc(m, out, &model.text, &model.codings, s.magnet_response_cc);
            } else {
                out.ws(m, b"{\"text\":\"");
                out.ws(m, magnet_response_str(s.magnet_response));
                out.ws(m, b"\"}");
            }
            out.wb(m, b'}');
        }
        out.ws(m, b"]}}");
        idx += 1;

        // Pacemaker Dependence Observation (SNOMED CT 441509002)
        if s.pacemaker_dependent != TRI_NONE {
            emit_obs_head(
                m,
                out,
                idx,
                b"exam",
                b"Exam",
                b"http://snomed.info/sct",
                b"441509002",
                b"Cardiac pacemaker dependency",
                b"Pacemaker dependent",
                eff_days,
                1,
                prac_idx,
            );
            out.ws(m, b",\"valueBoolean\":");
            out.ws(m, if s.pacemaker_dependent == TRI_TRUE { b"true" } else { b"false" });
            out.ws(m, b"}}");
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
            b"procedure",
            b"Procedure",
            b"urn:iso:std:iso:11073:10101",
            b"738000",
            b"MDC_IDC_STAT_BATT_STATUS",
            b"CIED Battery Status and Interrogation Summary",
            ig.date_days,
            1,
            prac_idx,
        );
        out.ws(m, b",\"valueCodeableConcept\":");
        if ig.battery_status == BATTERY_CUSTOM {
            write_custom_cc(m, out, &model.text, &model.codings, ig.battery_status_cc);
        } else {
            let (bs_code, bs_disp, bs_text) = battery_status_info(ig.battery_status);
            out.ws(
                m,
                b"{\"coding\":[{\"system\":\"urn:iso:std:iso:11073:10101\",\"code\":\"",
            );
            out.ws(m, bs_code);
            out.ws(m, b"\",\"display\":\"");
            out.ws(m, bs_disp);
            out.ws(m, b"\"}],\"text\":\"");
            out.ws(m, bs_text);
            out.ws(m, b"\"}");
        }

        let has_ig_comp = ig.has_battery_pct
            || ig.has_battery_yr
            || ig.has_atrial_burden
            || ig.has_shock_count;
        if has_ig_comp {
            out.ws(m, b",\"component\":[");
            let mut comma = false;
            if ig.has_battery_pct {
                emit_mdc_qty_component(
                    m,
                    out,
                    &mut comma,
                    b"738048",
                    b"MDC_IDC_MSMT_BATTERY_REMAINING_PERCENTAGE",
                    b"Battery remaining percentage",
                    ig.battery_pct as u64,
                    false,
                    b"%",
                    b"%",
                );
            }
            if ig.has_battery_yr {
                emit_mdc_qty_component(
                    m,
                    out,
                    &mut comma,
                    b"738032",
                    b"MDC_IDC_STAT_BATT_REMAINING_LONGEVITY",
                    b"Estimated battery longevity remaining",
                    ig.battery_yr_tenths as u64,
                    true,
                    b"yr",
                    b"a",
                );
            }
            if ig.has_atrial_burden {
                emit_mdc_qty_component(
                    m,
                    out,
                    &mut comma,
                    b"740624",
                    b"MDC_IDC_STAT_AT_BURDEN_PERCENT",
                    b"Atrial arrhythmia (AT/AF) burden",
                    ig.atrial_burden_pct as u64,
                    false,
                    b"%",
                    b"%",
                );
            }
            if ig.has_shock_count {
                emit_mdc_qty_component(
                    m,
                    out,
                    &mut comma,
                    b"740880",
                    b"MDC_IDC_STAT_TACHYTHERAPY_SHOCKS_DELIVERED_RECENT",
                    b"Defibrillation shocks delivered (12 months)",
                    ig.shock_count_12m as u64,
                    false,
                    b"shocks",
                    b"{shocks}",
                );
            }
            out.wb(m, b']');
        }
        out.ws(m, b"}}");
        idx += 1;

        // Per-chamber Lead Measurement Observations
        for i in 0..ig.nmeas as usize {
            if let Some(lm) = ig.measurements.get(i) {
                // Reference matching active lead Device if present, otherwise generator Device (resource:1).
                let mut dev_idx = 1u32;
                for j in 0..model.nleads as usize {
                    if let Some(l) = model.leads.get(j) {
                        if l.status == LEAD_STATUS_ACTIVE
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
                emit_entry_start(m, out, idx, b"Observation");
                out.ws(
                    m,
                    b",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"procedure\",\"display\":\"Procedure\"}]}],\"code\":{\"coding\":[{\"system\":\"urn:iso:std:iso:11073:10101\",\"code\":\"738512\",\"display\":\"MDC_IDC_MSMT_LEADCHNL\"}],\"text\":\"Lead measurements (",
                );
                if lm.chamber == CHAMBER_CUSTOM {
                    write_jstr_inner(m, out, cc_summary(&model.text, &model.codings, lm.chamber_cc));
                } else {
                    let (ch_code, _) = chamber_info(lm.chamber);
                    out.ws(m, ch_code);
                }
                out.ws(m, b")\"},\"subject\":{\"reference\":\"resource:0\"},\"effectiveDateTime\":\"");
                write_iso_date_days(m, out, ig.date_days);
                out.wb(m, b'"');
                if let Some(pidx) = prac_idx {
                    out.ws(m, b",\"performer\":[{\"reference\":\"resource:");
                    out.wu(m, pidx as u64);
                    out.ws(m, b"\"}]");
                }
                if lm.chamber == CHAMBER_CUSTOM {
                    out.ws(m, b",\"bodySite\":");
                    write_custom_cc(m, out, &model.text, &model.codings, lm.chamber_cc);
                }
                out.ws(m, b",\"device\":{\"reference\":\"resource:");
                out.wu(m, dev_idx as u64);
                out.ws(m, b"\"},\"component\":[");
                let mut comma = false;
                if lm.has_impedance {
                    emit_mdc_qty_component(
                        m,
                        out,
                        &mut comma,
                        b"738512",
                        b"MDC_IDC_MSMT_LEADCHNL_IMPEDANCE_VALUE",
                        b"Lead impedance",
                        lm.impedance_ohms as u64,
                        false,
                        b"Ohm",
                        b"Ohm",
                    );
                }
                if lm.has_threshold {
                    emit_mdc_qty_component(
                        m,
                        out,
                        &mut comma,
                        b"738432",
                        b"MDC_IDC_MSMT_LEADCHNL_PACING_THRESHOLD_AMPLITUDE",
                        b"Pacing capture threshold",
                        lm.threshold_tenths_v as u64,
                        true,
                        b"V",
                        b"V",
                    );
                }
                if lm.has_sensing {
                    emit_mdc_qty_component(
                        m,
                        out,
                        &mut comma,
                        b"738320",
                        b"MDC_IDC_MSMT_LEADCHNL_SENSING_INTR_AMPL_MEAN",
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
    let mut out = Buf::new(m, 4096)?;
    if model.shlink.present {
        out.ws(m, b"{\"bundle\":");
        emit_bundle(m, &mut out, model);
        out.ws(m, b",\"shlink\":");
        emit_shlink_json(m, &mut out, &model.text, &model.shlink);
        out.wb(m, b'}');
    } else {
        emit_bundle(m, &mut out, model);
    }
    if out.oom {
        return Err(limit("out of memory"));
    }
    Ok(out.into_slice())
}
