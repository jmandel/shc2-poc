//! Deterministic HL7 FHIR R4 IPS 2.0.1 Document Bundle & `1A` (`bundle` / `shlink`) JSON emitter.
//!
//! Target output shape (`1A`):
//! - Clinical only       -> bare FHIR R4 IPS `Bundle` (`{"resourceType":"Bundle",...}`)
//! - Clinical + SHLink   -> `{"bundle":{...},"shlink":{...}}`
//! - SHLink only         -> `{"shlink":{...}}`

use crate::model::*;
use shc2_codec_kit::json::{emit_coding, emit_patient, emit_quantity};
use shc2_codec_kit::{
    emit_shlink_json, limit, write_bundle_timestamp, write_compact_date, Buf, CompactDate, Mem, R,
};

fn write_cc_json<M: Mem>(m: &mut M, out: &mut Buf, model: &Model, cc: CodeableConcept) {
    out.wb(m, b'{');
    let mut need_comma = false;
    if cc.coding_len > 0 {
        out.ws(m, b"\"coding\":[");
        for i in 0..(cc.coding_len as usize) {
            if i > 0 {
                out.wb(m, b',');
            }
            let c = model.codings.get(cc.coding_start as usize + i);
            emit_coding(
                m,
                out,
                if c.has_system { Some(model.pool.slice_ref(c.system)) } else { None },
                if c.has_code { Some(model.pool.slice_ref(c.code)) } else { None },
                if c.has_display { Some(model.pool.slice_ref(c.display)) } else { None },
            );
        }
        out.wb(m, b']');
        need_comma = true;
    }
    if cc.has_text {
        if need_comma {
            out.wb(m, b',');
        }
        out.ws(m, b"\"text\":");
        out.wjstr(m, model.pool.slice_ref(cc.text));
    }
    out.wb(m, b'}');
}

fn cc_label<'a>(model: &'a Model, cc: CodeableConcept) -> &'a [u8] {
    if cc.has_text && !cc.text.is_empty() {
        return model.pool.slice_ref(cc.text);
    }
    if cc.coding_len > 0 {
        let c = model.codings.get(cc.coding_start as usize);
        if c.has_display && !c.display.is_empty() {
            return model.pool.slice_ref(c.display);
        }
        if c.has_code && !c.code.is_empty() {
            return model.pool.slice_ref(c.code);
        }
    }
    b"Unspecified"
}

fn write_date_str<M: Mem>(m: &mut M, out: &mut Buf, pool: &Buf, d: CompactDate) {
    out.wb(m, b'"');
    if write_compact_date(m, out, pool, d).is_err() {
        out.oom = true;
    }
    out.wb(m, b'"');
}

fn write_severity_cc<M: Mem>(m: &mut M, out: &mut Buf, sev: u8) {
    let (code, disp): (&[u8], &[u8]) = match sev {
        1 => (b"255604002", b"Mild"),
        2 => (b"6736007", b"Moderate"),
        _ => (b"24484000", b"Severe"),
    };
    out.ws(m, b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"");
    out.ws(m, code);
    out.ws(m, b"\",\"display\":\"");
    out.ws(m, disp);
    out.ws(m, b"\"}]}");
}

fn write_section_header<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    title: &[u8],
    loinc_code: &[u8],
    loinc_disp: &[u8],
) {
    out.ws(m, b"{\"title\":\"");
    out.ws(m, title);
    out.ws(m, b"\",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"");
    out.ws(m, loinc_code);
    out.ws(m, b"\",\"display\":\"");
    out.ws(m, loinc_disp);
    out.ws(m, b"\"}]}");
}

fn write_empty_section<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    title: &[u8],
    loinc_code: &[u8],
    loinc_disp: &[u8],
    narrative: &[u8],
) {
    write_section_header(m, out, title, loinc_code, loinc_disp);
    out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\">");
    out.wjxml(m, narrative);
    out.ws(m, b"</div>\"},\"emptyReason\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/list-empty-reason\",\"code\":\"nilknown\",\"display\":\"Nil Known\"}]}}");
}

fn write_section_refs<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    id0: u32,
    count: usize,
    step: u32,
) {
    out.ws(m, b"</ul></div>\"},\"entry\":[");
    for i in 0..count {
        if i > 0 {
            out.wb(m, b',');
        }
        out.ws(m, b"{\"reference\":\"resource:");
        out.wu(m, (id0 + (i as u32) * step) as u64);
        out.ws(m, b"\"}");
    }
    out.ws(m, b"]}");
}

fn write_entry_head<M: Mem>(m: &mut M, out: &mut Buf, rtype: &[u8], id: u32, profile: Option<&[u8]>) {
    out.ws(m, b",{\"fullUrl\":\"resource:");
    out.wu(m, id as u64);
    out.ws(m, b"\",\"resource\":{\"resourceType\":\"");
    out.ws(m, rtype);
    out.ws(m, b"\",\"id\":\"");
    out.wu(m, id as u64);
    out.wb(m, b'"');
    if let Some(prof) = profile {
        out.ws(m, b",\"meta\":{\"profile\":[\"http://hl7.org/fhir/uv/ips/StructureDefinition/");
        out.ws(m, prof);
        out.ws(m, b"\"]}");
    }
}

fn write_org_entry<M: Mem>(m: &mut M, out: &mut Buf, pool: &Buf, id: u32, org: Organization) {
    write_entry_head(m, out, b"Organization", id, Some(b"Organization-uv-ips"));
    out.ws(m, b",\"name\":");
    out.wjstr(m, pool.slice_ref(org.name));
    if org.has_country {
        out.ws(m, b",\"address\":[{\"country\":");
        out.wjstr(m, pool.slice_ref(org.country));
        out.ws(m, b"}]");
    }
    out.ws(m, b"}}");
}

enum ObsCategory<'a> {
    Fixed(&'a [u8], &'a [u8]),
    Custom(CodeableConcept),
}

fn write_obs_entry<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    model: &Model,
    id: u32,
    obs: ResultObs,
    cat: ObsCategory<'_>,
    profile: Option<&[u8]>,
) {
    write_entry_head(m, out, b"Observation", id, profile);
    out.ws(m, b",\"status\":\"final\",\"category\":[");
    match cat {
        ObsCategory::Fixed(cat_code, cat_disp) => {
            out.ws(m, b"{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"");
            out.ws(m, cat_code);
            out.ws(m, b"\",\"display\":\"");
            out.ws(m, cat_disp);
            out.ws(m, b"\"}]}");
        }
        ObsCategory::Custom(cc) => {
            write_cc_json(m, out, model, cc);
        }
    }
    out.ws(m, b"],\"code\":");
    write_cc_json(m, out, model, obs.code);
    out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"},\"effectiveDateTime\":");
    write_date_str(m, out, &model.pool, obs.date);
    match obs.val_kind {
        1 => {
            out.ws(m, b",\"valueQuantity\":");
            let u = model.pool.slice_ref(obs.val_qty.unit);
            emit_quantity(m, out, obs.val_qty.value, u, Some(u));
        }
        2 => {
            out.ws(m, b",\"valueCodeableConcept\":");
            write_cc_json(m, out, model, obs.val_cc);
        }
        3 => {
            out.ws(m, b",\"valueString\":");
            out.wjstr(m, model.pool.slice_ref(obs.val_str));
        }
        _ => {}
    }
    if obs.interpretation == 7 {
        out.ws(m, b",\"interpretation\":[");
        write_cc_json(m, out, model, obs.interpretation_cc);
        out.wb(m, b']');
    } else if obs.interpretation > 0 {
        let (ic, idisp): (&[u8], &[u8]) = match obs.interpretation {
            1 => (b"N", b"Normal"),
            2 => (b"H", b"High"),
            3 => (b"L", b"Low"),
            4 => (b"HH", b"Critical high"),
            5 => (b"LL", b"Critical low"),
            _ => (b"A", b"Abnormal"),
        };
        out.ws(m, b",\"interpretation\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation\",\"code\":\"");
        out.ws(m, ic);
        out.ws(m, b"\",\"display\":\"");
        out.ws(m, idisp);
        out.ws(m, b"\"}]}]");
    }
    out.ws(m, b"}}");
}

fn emit_ips_bundle<M: Mem>(m: &mut M, out: &mut Buf, model: &Model) {
    // Entry 0: Composition (resource:0)
    // Entry 1: Patient (resource:1)
    // Entry 2: Author Organization (resource:2)
    // Optional Entry 3: Custodian Organization (resource:3)
    let custodian_id: u32 = if model.custodian.present { 3 } else { 2 };
    let mut cur_id: u32 = if model.custodian.present { 4 } else { 3 };

    let allergy_id0 = cur_id;
    cur_id += model.allergies.n as u32;
    let med_id0 = cur_id;
    cur_id += model.medications.n as u32;
    let prob_id0 = cur_id;
    cur_id += model.problems.n as u32;
    let imm_id0 = cur_id;
    cur_id += model.immunizations.n as u32;
    let proc_id0 = cur_id;
    cur_id += model.procedures.n as u32;
    let res_id0 = cur_id;
    cur_id += model.results.n as u32;
    let vital_id0 = cur_id;
    cur_id += model.vital_signs.n as u32;
    let dev_id0 = cur_id;
    cur_id += (model.devices.n as u32) * 2;
    let soc_id0 = cur_id;
    cur_id += model.social_history.n as u32;
    let preg_id0 = cur_id;
    cur_id += model.pregnancy.n as u32;
    let ad_id0 = cur_id;
    cur_id += model.advance_directives.n as u32;
    let alert_id0 = cur_id;

    // Bundle wrapper
    out.ws(m, b"{\"resourceType\":\"Bundle\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips\"]},\"type\":\"document\",\"timestamp\":\"");
    if write_bundle_timestamp(m, out, &model.pool, model.date).is_err() {
        out.oom = true;
    }
    out.ws(m, b"\",\"entry\":[{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Composition\",\"id\":\"0\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/uv/ips/StructureDefinition/Composition-uv-ips\"]},\"status\":\"final\",\"type\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"60591-5\",\"display\":\"Patient summary Document\"}]},\"subject\":{\"reference\":\"resource:1\"},\"date\":\"");
    if write_bundle_timestamp(m, out, &model.pool, model.date).is_err() {
        out.oom = true;
    }
    out.ws(m, b"\",\"author\":[{\"reference\":\"resource:2\"}],\"title\":\"International Patient Summary\",\"custodian\":{\"reference\":\"resource:");
    out.wu(m, custodian_id as u64);
    out.ws(m, b"\"},\"section\":[");

    // 1. Allergies & Intolerances (mandatory IPS section 48765-2)
    if model.allergies.n == 0 {
        write_empty_section(
            m,
            out,
            b"Allergies and Intolerances",
            b"48765-2",
            b"Allergies and adverse reactions Document",
            b"No known allergies",
        );
    } else {
        write_section_header(
            m,
            out,
            b"Allergies and Intolerances",
            b"48765-2",
            b"Allergies and adverse reactions Document",
        );
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.allergies.n {
            let a = model.allergies.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, a.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, allergy_id0, model.allergies.n, 1);
    }

    // 2. Medications (mandatory IPS section 10160-0)
    out.wb(m, b',');
    if model.medications.n == 0 {
        write_empty_section(
            m,
            out,
            b"Medication List",
            b"10160-0",
            b"History of Medication use Narrative",
            b"No known medications",
        );
    } else {
        write_section_header(
            m,
            out,
            b"Medication List",
            b"10160-0",
            b"History of Medication use Narrative",
        );
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.medications.n {
            let med = model.medications.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, med.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, med_id0, model.medications.n, 1);
    }

    // 3. Problems (mandatory IPS section 11450-4)
    out.wb(m, b',');
    if model.problems.n == 0 {
        write_empty_section(
            m,
            out,
            b"Problem List",
            b"11450-4",
            b"Problem list - Reported",
            b"No known problems",
        );
    } else {
        write_section_header(m, out, b"Problem List", b"11450-4", b"Problem list - Reported");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.problems.n {
            let p = model.problems.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, p.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, prob_id0, model.problems.n, 1);
    }

    // 4. Immunizations (11369-6)
    if model.immunizations.n > 0 {
        out.wb(m, b',');
        write_section_header(m, out, b"Immunizations", b"11369-6", b"History of Immunization Narrative");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.immunizations.n {
            let im = model.immunizations.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, im.vaccine));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, imm_id0, model.immunizations.n, 1);
    }

    // 5. Procedures (47519-4)
    if model.procedures.n > 0 {
        out.wb(m, b',');
        write_section_header(m, out, b"History of Procedures", b"47519-4", b"History of Procedures Document");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.procedures.n {
            let pr = model.procedures.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, pr.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, proc_id0, model.procedures.n, 1);
    }

    // 6. Diagnostic Results / Labs & Radiology (30954-2)
    if model.results.n > 0 {
        out.wb(m, b',');
        write_section_header(m, out, b"Diagnostic Results", b"30954-2", b"Relevant diagnostic tests/laboratory data Narrative");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.results.n {
            let r = model.results.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, r.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, res_id0, model.results.n, 1);
    }

    // 7. Vital Signs (8716-3)
    if model.vital_signs.n > 0 {
        out.wb(m, b',');
        write_section_header(m, out, b"Vital Signs", b"8716-3", b"Vital signs");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.vital_signs.n {
            let v = model.vital_signs.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, v.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, vital_id0, model.vital_signs.n, 1);
    }

    // 8. Medical Devices (46264-8)
    if model.devices.n > 0 {
        out.wb(m, b',');
        write_section_header(m, out, b"Medical Devices", b"46264-8", b"History of medical device use");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.devices.n {
            let d = model.devices.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, d.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, dev_id0 + 1, model.devices.n, 2);
    }

    // 9. Social History (29762-2)
    if model.social_history.n > 0 {
        out.wb(m, b',');
        write_section_header(m, out, b"Social History", b"29762-2", b"Social history Narrative");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.social_history.n {
            let s = model.social_history.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, s.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, soc_id0, model.social_history.n, 1);
    }

    // 10. Pregnancy / Obstetrics (10162-6)
    if model.pregnancy.n > 0 {
        out.wb(m, b',');
        write_section_header(m, out, b"History of Pregnancy", b"10162-6", b"History of pregnancies Narrative");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.pregnancy.n {
            let p = model.pregnancy.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, p.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, preg_id0, model.pregnancy.n, 1);
    }

    // 11. Advance Directives (42348-3)
    if model.advance_directives.n > 0 {
        out.wb(m, b',');
        write_section_header(m, out, b"Advance Directives", b"42348-3", b"Advance directives");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.advance_directives.n {
            let ad = model.advance_directives.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, ad.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, ad_id0, model.advance_directives.n, 1);
    }

    // 12. Alerts (104605-1)
    if model.alerts.n > 0 {
        out.wb(m, b',');
        write_section_header(m, out, b"Alerts", b"104605-1", b"Alert");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.alerts.n {
            let fl = model.alerts.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, fl.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, alert_id0, model.alerts.n, 1);
    }

    out.ws(m, b"]}}");

    // Entry 1: Patient (resource:1)
    out.ws(m, b",{\"fullUrl\":\"resource:1\",\"resource\":");
    let gender: &[u8] = match model.patient.gender {
        0 => b"male",
        1 => b"female",
        2 => b"other",
        _ => b"unknown",
    };
    let g_start = model.patient.given_start as usize;
    let g_end = g_start + (model.patient.given_len as usize);
    let g_slice = model.givens.as_slice().get(g_start..g_end).unwrap_or(&[]);
    emit_patient(
        m,
        out,
        &model.pool,
        1,
        Some(b"http://hl7.org/fhir/uv/ips/StructureDefinition/Patient-uv-ips"),
        if model.patient.has_identifier {
            Some(model.pool.slice_ref(model.patient.identifier))
        } else {
            None
        },
        model.pool.slice_ref(model.patient.family),
        g_slice,
        gender,
        model.patient.birth_date,
    );
    out.wb(m, b'}');

    // Entry 2: Author Organization (resource:2) and optional Entry 3: Custodian Organization (resource:3)
    write_org_entry(m, out, &model.pool, 2, model.author);
    if model.custodian.present {
        write_org_entry(m, out, &model.pool, 3, model.custodian);
    }

    // AllergyIntolerance entries
    for i in 0..model.allergies.n {
        let a = model.allergies.get(i);
        write_entry_head(m, out, b"AllergyIntolerance", allergy_id0 + i as u32, Some(b"AllergyIntolerance-uv-ips"));
        if a.clinical_status > 0 {
            let cs: &[u8] = match a.clinical_status {
                1 => b"active",
                2 => b"resolved",
                _ => b"inactive",
            };
            out.ws(m, b",\"clinicalStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical\",\"code\":\"");
            out.ws(m, cs);
            out.ws(m, b"\"}]}");
        }
        if a.category > 0 {
            let cat: &[u8] = match a.category {
                1 => b"food",
                2 => b"medication",
                3 => b"environment",
                _ => b"biologic",
            };
            out.ws(m, b",\"category\":[\"");
            out.ws(m, cat);
            out.ws(m, b"\"]");
        }
        if a.criticality > 0 {
            let crit: &[u8] = match a.criticality {
                1 => b"low",
                2 => b"high",
                _ => b"unable-to-assess",
            };
            out.ws(m, b",\"criticality\":\"");
            out.ws(m, crit);
            out.wb(m, b'"');
        }
        out.ws(m, b",\"code\":");
        write_cc_json(m, out, model, a.code);
        out.ws(m, b",\"patient\":{\"reference\":\"resource:1\"}");
        if a.onset.kind != 0 {
            out.ws(m, b",\"onsetDateTime\":");
            write_date_str(m, out, &model.pool, a.onset);
        }
        if a.has_reaction || a.severity > 0 {
            out.ws(m, b",\"reaction\":[{");
            let mut rf = false;
            if a.has_reaction {
                out.ws(m, b"\"manifestation\":[");
                write_cc_json(m, out, model, a.reaction);
                out.wb(m, b']');
                rf = true;
            }
            if a.severity > 0 {
                if rf {
                    out.wb(m, b',');
                }
                let sev: &[u8] = match a.severity {
                    1 => b"mild",
                    2 => b"moderate",
                    _ => b"severe",
                };
                out.ws(m, b"\"severity\":\"");
                out.ws(m, sev);
                out.wb(m, b'"');
            }
            out.ws(m, b"}]");
        }
        out.ws(m, b"}}");
    }

    // MedicationStatement entries
    for i in 0..model.medications.n {
        let med = model.medications.get(i);
        let id = med_id0 + i as u32;
        write_entry_head(m, out, b"MedicationStatement", id, Some(b"MedicationStatement-uv-ips"));
        if med.has_dose_form {
            out.ws(m, b",\"contained\":[{\"resourceType\":\"Medication\",\"id\":\"med\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/uv/ips/StructureDefinition/Medication-uv-ips\"]},\"code\":");
            write_cc_json(m, out, model, med.code);
            out.ws(m, b",\"form\":");
            write_cc_json(m, out, model, med.dose_form);
            out.ws(m, b"}]");
        }
        let st: &[u8] = match med.status {
            0 => b"active",
            1 => b"completed",
            2 => b"entered-in-error",
            3 => b"intended",
            4 => b"stopped",
            5 => b"on-hold",
            6 => b"unknown",
            _ => b"not-taken",
        };
        out.ws(m, b",\"status\":\"");
        out.ws(m, st);
        out.wb(m, b'"');
        if med.has_dose_form {
            out.ws(m, b",\"medicationReference\":{\"reference\":\"#med\"}");
        } else {
            out.ws(m, b",\"medicationCodeableConcept\":");
            write_cc_json(m, out, model, med.code);
        }
        out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"}");
        if med.start.kind != 0 {
            out.ws(m, b",\"effectivePeriod\":{\"start\":");
            write_date_str(m, out, &model.pool, med.start);
            out.wb(m, b'}');
        }
        if med.has_note {
            out.ws(m, b",\"note\":[{\"text\":");
            out.wjstr(m, model.pool.slice_ref(med.note));
            out.ws(m, b"}]");
        }
        if med.dose.present || med.has_route || med.has_frequency {
            out.ws(m, b",\"dosage\":[{");
            let mut df = false;
            if med.has_frequency {
                out.ws(m, b"\"text\":");
                out.wjstr(m, model.pool.slice_ref(med.frequency));
                df = true;
            }
            if med.has_route {
                if df {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"route\":");
                write_cc_json(m, out, model, med.route);
                df = true;
            }
            if med.dose.present {
                if df {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"doseAndRate\":[{\"doseQuantity\":");
                let u = model.pool.slice_ref(med.dose.unit);
                emit_quantity(m, out, med.dose.value, u, Some(u));
                out.ws(m, b"}]");
            }
            out.ws(m, b"}]");
        }
        out.ws(m, b"}}");
    }

    // Condition entries
    for i in 0..model.problems.n {
        let p = model.problems.get(i);
        write_entry_head(m, out, b"Condition", prob_id0 + i as u32, Some(b"Condition-uv-ips"));
        if p.clinical_status > 0 {
            let cs: &[u8] = match p.clinical_status {
                1 => b"active",
                2 => b"recurrence",
                3 => b"relapse",
                4 => b"inactive",
                5 => b"remission",
                _ => b"resolved",
            };
            out.ws(m, b",\"clinicalStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-clinical\",\"code\":\"");
            out.ws(m, cs);
            out.ws(m, b"\"}]}");
        }
        if p.verification_status > 0 {
            let vs: &[u8] = match p.verification_status {
                1 => b"unconfirmed",
                2 => b"provisional",
                3 => b"differential",
                4 => b"confirmed",
                5 => b"refuted",
                _ => b"entered-in-error",
            };
            out.ws(m, b",\"verificationStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-ver-status\",\"code\":\"");
            out.ws(m, vs);
            out.ws(m, b"\"}]}");
        }
        out.ws(m, b",\"category\":[{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"75326-9\",\"display\":\"Problem\"}]}]");
        if p.severity == 4 {
            out.ws(m, b",\"severity\":");
            write_cc_json(m, out, model, p.severity_cc);
        } else if p.severity > 0 {
            out.ws(m, b",\"severity\":");
            write_severity_cc(m, out, p.severity);
        }
        out.ws(m, b",\"code\":");
        write_cc_json(m, out, model, p.code);
        out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"}");
        if p.onset.kind != 0 {
            out.ws(m, b",\"onsetDateTime\":");
            write_date_str(m, out, &model.pool, p.onset);
        }
        out.ws(m, b"}}");
    }

    // Immunization entries
    for i in 0..model.immunizations.n {
        let im = model.immunizations.get(i);
        write_entry_head(m, out, b"Immunization", imm_id0 + i as u32, Some(b"Immunization-uv-ips"));
        let st: &[u8] = match im.status {
            0 => b"completed",
            1 => b"entered-in-error",
            _ => b"not-done",
        };
        out.ws(m, b",\"status\":\"");
        out.ws(m, st);
        out.ws(m, b"\",\"vaccineCode\":");
        write_cc_json(m, out, model, im.vaccine);
        out.ws(m, b",\"patient\":{\"reference\":\"resource:1\"},\"occurrenceDateTime\":");
        write_date_str(m, out, &model.pool, im.date);
        if im.has_lot {
            out.ws(m, b",\"lotNumber\":");
            out.wjstr(m, model.pool.slice_ref(im.lot_number));
        }
        out.ws(m, b"}}");
    }

    // Procedure entries
    for i in 0..model.procedures.n {
        let pr = model.procedures.get(i);
        write_entry_head(m, out, b"Procedure", proc_id0 + i as u32, Some(b"Procedure-uv-ips"));
        let st: &[u8] = match pr.status {
            0 => b"completed",
            1 => b"preparation",
            2 => b"in-progress",
            3 => b"not-done",
            4 => b"on-hold",
            5 => b"stopped",
            6 => b"entered-in-error",
            _ => b"unknown",
        };
        out.ws(m, b",\"status\":\"");
        out.ws(m, st);
        out.ws(m, b"\",\"code\":");
        write_cc_json(m, out, model, pr.code);
        out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"},\"performedDateTime\":");
        write_date_str(m, out, &model.pool, pr.date);
        out.ws(m, b"}}");
    }

    // Diagnostic Results (Laboratory, Radiology/Imaging, or Custom Category)
    for i in 0..model.results.n {
        let obs = model.results.get(i);
        let (cat, prof): (ObsCategory<'_>, &[u8]) = match obs.category {
            1 => (
                ObsCategory::Fixed(b"imaging", b"Imaging"),
                b"Observation-results-radiology-uv-ips",
            ),
            2 => (ObsCategory::Custom(obs.category_cc), b"Observation-results-uv-ips"),
            _ => (
                ObsCategory::Fixed(b"laboratory", b"Laboratory"),
                b"Observation-results-laboratory-pathology-uv-ips",
            ),
        };
        write_obs_entry(m, out, model, res_id0 + i as u32, obs, cat, Some(prof));
    }

    // Vital Signs
    for i in 0..model.vital_signs.n {
        let obs = model.vital_signs.get(i);
        write_obs_entry(
            m,
            out,
            model,
            vital_id0 + i as u32,
            obs,
            ObsCategory::Fixed(b"vital-signs", b"Vital Signs"),
            None,
        );
    }

    // Medical Devices (Device + DeviceUseStatement)
    for i in 0..model.devices.n {
        let d = model.devices.get(i);
        let did = dev_id0 + (i as u32) * 2;
        let dus_id = did + 1;
        write_entry_head(m, out, b"Device", did, Some(b"Device-uv-ips"));
        out.ws(m, b",\"type\":");
        write_cc_json(m, out, model, d.code);
        out.ws(m, b",\"patient\":{\"reference\":\"resource:1\"}}}");

        write_entry_head(m, out, b"DeviceUseStatement", dus_id, Some(b"DeviceUseStatement-uv-ips"));
        let st: &[u8] = match d.status {
            0 => b"active",
            1 => b"completed",
            2 => b"entered-in-error",
            3 => b"intended",
            4 => b"stopped",
            _ => b"on-hold",
        };
        out.ws(m, b",\"status\":\"");
        out.ws(m, st);
        out.ws(m, b"\",\"subject\":{\"reference\":\"resource:1\"}");
        if d.start.kind != 0 {
            out.ws(m, b",\"timingPeriod\":{\"start\":");
            write_date_str(m, out, &model.pool, d.start);
            out.wb(m, b'}');
        }
        out.ws(m, b",\"device\":{\"reference\":\"resource:");
        out.wu(m, did as u64);
        out.ws(m, b"\"}}}");
    }

    // Social History
    for i in 0..model.social_history.n {
        let obs = model.social_history.get(i);
        write_obs_entry(
            m,
            out,
            model,
            soc_id0 + i as u32,
            obs,
            ObsCategory::Fixed(b"social-history", b"Social History"),
            None,
        );
    }

    // Pregnancy / Obstetrics
    for i in 0..model.pregnancy.n {
        let obs = model.pregnancy.get(i);
        write_obs_entry(
            m,
            out,
            model,
            preg_id0 + i as u32,
            obs,
            ObsCategory::Fixed(b"exam", b"Exam"),
            None,
        );
    }

    // Advance Directives (Consent)
    for i in 0..model.advance_directives.n {
        let ad = model.advance_directives.get(i);
        write_entry_head(m, out, b"Consent", ad_id0 + i as u32, None);
        let st: &[u8] = match ad.status {
            0 => b"active",
            1 => b"draft",
            2 => b"proposed",
            3 => b"rejected",
            4 => b"inactive",
            _ => b"entered-in-error",
        };
        out.ws(m, b",\"status\":\"");
        out.ws(m, st);
        out.ws(m, b"\",\"scope\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/consentscope\",\"code\":\"adr\",\"display\":\"Advanced Care Directive\"}]},\"category\":[");
        write_cc_json(m, out, model, ad.code);
        out.ws(m, b"],\"patient\":{\"reference\":\"resource:1\"}");
        if ad.date.kind != 0 {
            out.ws(m, b",\"dateTime\":");
            write_date_str(m, out, &model.pool, ad.date);
        }
        if ad.has_note {
            out.ws(m, b",\"policyRule\":{\"text\":");
            out.wjstr(m, model.pool.slice_ref(ad.note));
            out.wb(m, b'}');
        }
        out.ws(m, b"}}");
    }

    // Alerts (Flag)
    for i in 0..model.alerts.n {
        let fl = model.alerts.get(i);
        write_entry_head(m, out, b"Flag", alert_id0 + i as u32, Some(b"Flag-alert-uv-ips"));
        let st: &[u8] = match fl.status {
            0 => b"active",
            1 => b"inactive",
            _ => b"entered-in-error",
        };
        out.ws(m, b",\"status\":\"");
        out.ws(m, st);
        out.ws(m, b"\",\"code\":");
        write_cc_json(m, out, model, fl.code);
        out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"}");
        if fl.start.kind != 0 {
            out.ws(m, b",\"period\":{\"start\":");
            write_date_str(m, out, &model.pool, fl.start);
            out.wb(m, b'}');
        }
        out.ws(m, b"}}");
    }

    out.ws(m, b"]}");
}

pub fn emit_output<M: Mem>(m: &mut M, model: &Model) -> R<&'static [u8]> {
    let mut out = Buf::new(m, if model.has_clinical { 8192 } else { 512 })?;

    match (model.has_clinical, model.shlink.present) {
        (true, false) => {
            emit_ips_bundle(m, &mut out, model);
        }
        (true, true) => {
            out.ws(m, b"{\"bundle\":");
            emit_ips_bundle(m, &mut out, model);
            out.ws(m, b",\"shlink\":");
            emit_shlink_json(m, &mut out, &model.pool, &model.shlink);
            out.wb(m, b'}');
        }
        (false, true) => {
            out.ws(m, b"{\"shlink\":");
            emit_shlink_json(m, &mut out, &model.pool, &model.shlink);
            out.wb(m, b'}');
        }
        (false, false) => return Err(shc2_codec_kit::malformed("empty output")),
    }

    if out.oom {
        return Err(limit("out of memory"));
    }
    Ok(out.into_slice())
}
