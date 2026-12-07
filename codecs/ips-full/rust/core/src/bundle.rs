//! Deterministic HL7 FHIR R4 IPS 2.0.1 & SHC2 Closed Profile Document Bundle / `shlink` JSON emitter.
//!
//! Canonical card contents output shapes (`{ "bundle"?: Shc2IpsBundle, "shlink"?: ShlInput }`):
//! - Clinical only       -> `{"bundle":{...}}`
//! - Clinical + SHLink   -> `{"bundle":{...},"shlink":{...}}`
//! - SHLink only         -> `{"shlink":{...}}`

use crate::model::*;
use crate::sha256::format_uuid_v5;
use shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl;
use shc2_codec_kit::json::emit_coding;
use shc2_codec_kit::{
    limit, write_bundle_timestamp, write_compact_date, Buf, CompactDate, Mem, StrRef, R,
};

const SHC2_PROFILE_PREFIX: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/";
const DAR_UNKNOWN_EXT: &[u8] = b"[{\"url\":\"http://hl7.org/fhir/StructureDefinition/data-absent-reason\",\"valueCode\":\"unknown\"}]";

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

fn write_quantity_json<M: Mem>(m: &mut M, out: &mut Buf, pool: &Buf, q: Quantity) {
    let u = pool.slice_ref(q.unit);
    out.ws(m, b"{\"value\":");
    if q.value.write_json(m, out).is_err() {
        out.oom = true;
    }
    if q.comparator > 0 {
        let op: &[u8] = match q.comparator {
            1 => b"<",
            2 => b"<=",
            3 => b">=",
            _ => b">",
        };
        out.ws(m, b",\"comparator\":\"");
        out.ws(m, op);
        out.wb(m, b'"');
    }
    out.ws(m, b",\"unit\":");
    out.wjstr(m, u);
    out.ws(m, b",\"system\":\"http://unitsofmeasure.org\",\"code\":");
    out.wjstr(m, u);
    out.wb(m, b'}');
}

fn write_period_json<M: Mem>(m: &mut M, out: &mut Buf, pool: &Buf, p: Period) {
    out.wb(m, b'{');
    let mut need_comma = false;
    if p.start.kind != 0 {
        out.ws(m, b"\"start\":");
        write_date_str(m, out, pool, p.start);
        need_comma = true;
    }
    if p.end.kind != 0 {
        if need_comma {
            out.wb(m, b',');
        }
        out.ws(m, b"\"end\":");
        write_date_str(m, out, pool, p.end);
    }
    out.wb(m, b'}');
}

fn write_opt_note_json<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    pool: &Buf,
    has_note: bool,
    note: StrRef,
) {
    if has_note {
        out.ws(m, b",\"note\":[{\"text\":");
        out.wjstr(m, pool.slice_ref(note));
        out.ws(m, b"}]");
    }
}

fn write_dosage_json<M: Mem>(m: &mut M, out: &mut Buf, model: &Model, d: Dosage) {
    out.ws(m, b"[{");
    let mut need_comma = false;
    if d.has_text {
        out.ws(m, b"\"text\":");
        out.wjstr(m, model.pool.slice_ref(d.text));
        need_comma = true;
    }
    if d.as_needed > 0 {
        if need_comma {
            out.wb(m, b',');
        }
        if d.as_needed == 2 {
            out.ws(m, b"\"asNeededBoolean\":true");
        } else {
            out.ws(m, b"\"asNeededBoolean\":false");
        }
        need_comma = true;
    }
    if d.has_route {
        if need_comma {
            out.wb(m, b',');
        }
        out.ws(m, b"\"route\":");
        write_cc_json(m, out, model, d.route);
        need_comma = true;
    }
    if d.dose_quantity.present {
        if need_comma {
            out.wb(m, b',');
        }
        out.ws(m, b"\"doseAndRate\":[{\"doseQuantity\":");
        write_quantity_json(m, out, &model.pool, d.dose_quantity);
        out.ws(m, b"}]");
    }
    out.ws(m, b"}]");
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
        2 => (b"6736007", b"Moderate severity"),
        _ => (b"24484000", b"Severe"),
    };
    out.ws(m, b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"");
    out.ws(m, code);
    out.ws(m, b"\",\"display\":\"");
    out.ws(m, disp);
    out.ws(m, b"\"}]}");
}

fn write_interpretation_json<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    model: &Model,
    interp: u8,
    interp_cc: CodeableConcept,
) {
    if interp == 7 {
        out.ws(m, b",\"interpretation\":[");
        write_cc_json(m, out, model, interp_cc);
        out.wb(m, b']');
    } else if interp > 0 {
        let (ic, idisp): (&[u8], &[u8]) = match interp {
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
    reason: u8,
    kind_plural: &[u8],
) {
    let (code, disp, prefix): (&[u8], &[u8], &[u8]) = match reason {
        1 => (b"unavailable", b"Unavailable", b"Information unavailable: "),
        2 => (b"notasked", b"Not Asked", b"Not asked: "),
        3 => (b"closed", b"Closed", b"List closed: "),
        _ => (b"nilknown", b"Nil Known", b"No known "),
    };
    write_section_header(m, out, title, loinc_code, loinc_disp);
    out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\">");
    out.wjxml(m, prefix);
    out.wjxml(m, kind_plural);
    out.ws(m, b"</div>\"},\"emptyReason\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/list-empty-reason\",\"code\":\"");
    out.ws(m, code);
    out.ws(m, b"\",\"display\":\"");
    out.ws(m, disp);
    out.ws(m, b"\"}]}}");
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

fn write_entry_head<M: Mem>(m: &mut M, out: &mut Buf, rtype: &[u8], id: u32, profile_id: &[u8]) {
    out.ws(m, b",{\"fullUrl\":\"resource:");
    out.wu(m, id as u64);
    out.ws(m, b"\",\"resource\":{\"resourceType\":\"");
    out.ws(m, rtype);
    out.ws(m, b"\",\"id\":\"");
    out.wu(m, id as u64);
    out.ws(m, b"\",\"meta\":{\"profile\":[\"");
    out.ws(m, SHC2_PROFILE_PREFIX);
    out.ws(m, profile_id);
    out.ws(m, b"\"]}");
}

fn write_patient_entry<M: Mem>(m: &mut M, out: &mut Buf, model: &Model) {
    write_entry_head(m, out, b"Patient", 1, b"shc2-ips-patient");
    if model.patient.has_identifier {
        out.ws(m, b",\"identifier\":[{");
        if model.patient.has_identifier_system {
            out.ws(m, b"\"system\":");
            out.wjstr(m, model.pool.slice_ref(model.patient.identifier_system));
            out.wb(m, b',');
        }
        out.ws(m, b"\"value\":");
        out.wjstr(m, model.pool.slice_ref(model.patient.identifier_value));
        out.ws(m, b"}]");
    }
    out.ws(m, b",\"name\":[{\"family\":");
    out.wjstr(m, model.pool.slice_ref(model.patient.family));
    out.ws(m, b",\"given\":[");
    let g_start = model.patient.given_start as usize;
    let g_len = model.patient.given_len as usize;
    for i in 0..g_len {
        if i > 0 {
            out.wb(m, b',');
        }
        let g = model.givens.get(g_start + i);
        out.wjstr(m, model.pool.slice_ref(g));
    }
    let gender: &[u8] = match model.patient.gender {
        0 => b"male",
        1 => b"female",
        2 => b"other",
        _ => b"unknown",
    };
    out.ws(m, b"]}],\"gender\":\"");
    out.ws(m, gender);
    out.ws(m, b"\",\"birthDate\":");
    write_date_str(m, out, &model.pool, model.patient.birth_date);
    out.ws(m, b"}}");
}

fn write_org_entry<M: Mem>(m: &mut M, out: &mut Buf, pool: &Buf, id: u32, org: Organization) {
    write_entry_head(m, out, b"Organization", id, b"shc2-ips-organization");
    out.ws(m, b",\"name\":");
    out.wjstr(m, pool.slice_ref(org.name));
    if org.has_country {
        out.ws(m, b",\"address\":[{\"country\":");
        out.wjstr(m, pool.slice_ref(org.country));
        out.ws(m, b"}]");
    }
    out.ws(m, b"}}");
}

#[allow(clippy::too_many_arguments)]
fn write_obs_entry<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    model: &Model,
    id: u32,
    obs: ResultObs,
    cat_code: &[u8],
    cat_disp: &[u8],
    profile_id: &[u8],
    emit_unknown_performer: bool,
    has_member_id: Option<u32>,
) {
    write_entry_head(m, out, b"Observation", id, profile_id);
    let st: &[u8] = match obs.status {
        1 => b"preliminary",
        2 => b"amended",
        3 => b"corrected",
        _ => b"final",
    };
    out.ws(m, b",\"status\":\"");
    out.ws(m, st);
    out.ws(m, b"\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"");
    out.ws(m, cat_code);
    out.ws(m, b"\",\"display\":\"");
    out.ws(m, cat_disp);
    out.ws(m, b"\"}]}],\"code\":");
    write_cc_json(m, out, model, obs.code);
    out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"},\"effectiveDateTime\":");
    write_date_str(m, out, &model.pool, obs.effective_date_time);
    if emit_unknown_performer {
        out.ws(m, b",\"performer\":[{\"extension\":");
        out.ws(m, DAR_UNKNOWN_EXT);
        out.ws(m, b"}]");
    }
    match obs.val_kind {
        1 => {
            out.ws(m, b",\"valueQuantity\":");
            write_quantity_json(m, out, &model.pool, obs.val_qty);
        }
        2 => {
            out.ws(m, b",\"valueCodeableConcept\":");
            write_cc_json(m, out, model, obs.val_cc);
        }
        3 => {
            out.ws(m, b",\"valueString\":");
            out.wjstr(m, model.pool.slice_ref(obs.val_str));
        }
        4 => {
            out.ws(m, b",\"valueDateTime\":");
            write_date_str(m, out, &model.pool, obs.val_date);
        }
        _ => {}
    }
    write_interpretation_json(m, out, model, obs.interpretation, obs.interpretation_cc);
    write_opt_note_json(m, out, &model.pool, obs.has_note, obs.note);
    if obs.ref_range.present {
        out.ws(m, b",\"referenceRange\":[{");
        let mut need_comma = false;
        if obs.ref_range.low.present {
            out.ws(m, b"\"low\":");
            write_quantity_json(m, out, &model.pool, obs.ref_range.low);
            need_comma = true;
        }
        if obs.ref_range.high.present {
            if need_comma {
                out.wb(m, b',');
            }
            out.ws(m, b"\"high\":");
            write_quantity_json(m, out, &model.pool, obs.ref_range.high);
            need_comma = true;
        }
        if obs.ref_range.has_text {
            if need_comma {
                out.wb(m, b',');
            }
            out.ws(m, b"\"text\":");
            out.wjstr(m, model.pool.slice_ref(obs.ref_range.text));
        }
        out.ws(m, b"}]");
    }
    if let Some(member_id) = has_member_id {
        out.ws(m, b",\"hasMember\":[{\"reference\":\"resource:");
        out.wu(m, member_id as u64);
        out.ws(m, b"\"}]");
    }
    if obs.comp_len > 0 {
        out.ws(m, b",\"component\":[");
        for i in 0..(obs.comp_len as usize) {
            if i > 0 {
                out.wb(m, b',');
            }
            let comp = model.components.get(obs.comp_start as usize + i);
            out.ws(m, b"{\"code\":");
            write_cc_json(m, out, model, comp.code);
            match comp.val_kind {
                1 => {
                    out.ws(m, b",\"valueQuantity\":");
                    write_quantity_json(m, out, &model.pool, comp.val_qty);
                }
                2 => {
                    out.ws(m, b",\"valueCodeableConcept\":");
                    write_cc_json(m, out, model, comp.val_cc);
                }
                _ => {
                    out.ws(m, b",\"valueString\":");
                    out.wjstr(m, model.pool.slice_ref(comp.val_str));
                }
            }
            write_interpretation_json(m, out, model, comp.interpretation, comp.interpretation_cc);
            out.wb(m, b'}');
        }
        out.wb(m, b']');
    }
    out.ws(m, b"}}");
}

#[inline]
fn med_needs_resource(med: Medication) -> bool {
    med.is_med_resource
}

fn emit_ips_bundle<M: Mem>(m: &mut M, out: &mut Buf, model: &Model, payload_digest: &[u8; 32]) {
    // Entry 0: Composition (resource:0)
    // Entry 1: Patient (resource:1)
    // Entry 2: Author Organization (resource:2)
    // Optional Entry 3: Custodian Organization (resource:3)
    let custodian_id: u32 = if model.custodian.present { 3 } else { 2 };
    let mut cur_id: u32 = if model.custodian.present { 4 } else { 3 };

    let allergy_id0 = cur_id;
    cur_id += model.allergies.n as u32;

    let med_id0 = cur_id;
    for i in 0..model.medications.n {
        let med = model.medications.get(i);
        cur_id += if med_needs_resource(med) { 2 } else { 1 };
    }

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
    out.ws(m, b"{\"resourceType\":\"Bundle\",\"meta\":{\"profile\":[\"");
    out.ws(m, SHC2_PROFILE_PREFIX);
    out.ws(m, b"shc2-ips-bundle\"]");
    if model.subsetted {
        out.ws(m, b",\"tag\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v3-ObservationValue\",\"code\":\"SUBSETTED\",\"display\":\"subsetted\"}]");
    }
    out.ws(m, b"},\"identifier\":{");
    if model.has_bundle_identifier {
        if model.has_bundle_identifier_system {
            out.ws(m, b"\"system\":");
            out.wjstr(m, model.pool.slice_ref(model.bundle_identifier_system));
            out.wb(m, b',');
        }
        out.ws(m, b"\"value\":");
        out.wjstr(m, model.pool.slice_ref(model.bundle_identifier_value));
    } else {
        let uuid = format_uuid_v5(payload_digest);
        out.ws(m, b"\"system\":\"urn:ietf:rfc:3986\",\"value\":\"urn:uuid:");
        out.ws(m, &uuid);
        out.wb(m, b'"');
    }
    out.ws(m, b"},\"type\":\"document\",\"timestamp\":\"");
    let ts_date = if model.timestamp.kind != 0 { model.timestamp } else { model.date };
    if write_bundle_timestamp(m, out, &model.pool, ts_date).is_err() {
        out.oom = true;
    }
    out.ws(m, b"\",\"entry\":[{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Composition\",\"id\":\"0\",\"meta\":{\"profile\":[\"");
    out.ws(m, SHC2_PROFILE_PREFIX);
    out.ws(m, b"shc2-ips-composition\"]},\"status\":\"final\",\"type\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"60591-5\",\"display\":\"Patient summary Document\"}]},\"subject\":{\"reference\":\"resource:1\"},\"date\":\"");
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
            model.empty_reason_allergies,
            b"allergies",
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
            model.empty_reason_medications,
            b"medications",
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
            out.wjxml(m, cc_label(model, med.medication));
            out.ws(m, b"</li>");
        }
        out.ws(m, b"</ul></div>\"},\"entry\":[");
        let mut mid = med_id0;
        for i in 0..model.medications.n {
            if i > 0 {
                out.wb(m, b',');
            }
            let med = model.medications.get(i);
            out.ws(m, b"{\"reference\":\"resource:");
            out.wu(m, mid as u64);
            out.ws(m, b"\"}");
            mid += if med_needs_resource(med) { 2 } else { 1 };
        }
        out.ws(m, b"]}");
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
            model.empty_reason_problems,
            b"problems",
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
        write_section_header(m, out, b"Immunizations", b"11369-6", b"History of Immunization note");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.immunizations.n {
            let im = model.immunizations.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, im.vaccine_code));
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
        write_section_header(
            m,
            out,
            b"Diagnostic Results",
            b"30954-2",
            b"Relevant diagnostic tests/laboratory data note",
        );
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
        write_section_header(m, out, b"Vital Signs", b"8716-3", b"Vital signs note");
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
            out.wjxml(m, cc_label(model, d.device_type));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, dev_id0 + 1, model.devices.n, 2);
    }

    // 9. Social History (29762-2)
    if model.social_history.n > 0 {
        out.wb(m, b',');
        write_section_header(m, out, b"Social History", b"29762-2", b"Social history note");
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
    let mut has_preg_status = false;
    for i in 0..model.pregnancy.n {
        let p = model.pregnancy.get(i);
        if classify_pregnancy(&model.pool, &model.codings, p.code) == Some(PregnancyKind::Status) {
            has_preg_status = true;
            break;
        }
    }
    if model.pregnancy.n > 0 {
        out.wb(m, b',');
        write_section_header(
            m,
            out,
            b"History of Pregnancy",
            b"10162-6",
            b"History of pregnancies Narrative",
        );
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.pregnancy.n {
            let p = model.pregnancy.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, p.code));
            out.ws(m, b"</li>");
        }
        out.ws(m, b"</ul></div>\"},\"entry\":[");
        let mut emitted = 0usize;
        for i in 0..model.pregnancy.n {
            let p = model.pregnancy.get(i);
            let kind = classify_pregnancy(&model.pool, &model.codings, p.code);
            // EDD observations are linked from PregnancyStatus.hasMember rather than section.entry when a Status is present.
            if has_preg_status && kind == Some(PregnancyKind::Edd) {
                continue;
            }
            if emitted > 0 {
                out.wb(m, b',');
            }
            out.ws(m, b"{\"reference\":\"resource:");
            out.wu(m, (preg_id0 + i as u32) as u64);
            out.ws(m, b"\"}");
            emitted += 1;
        }
        out.ws(m, b"]}");
    }

    // 11. Advance Directives (42348-3)
    if model.advance_directives.n > 0 {
        out.wb(m, b',');
        write_section_header(m, out, b"Advance Directives", b"42348-3", b"Advance Healthcare Directives");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.advance_directives.n {
            let ad = model.advance_directives.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, ad.category));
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
    write_patient_entry(m, out, model);

    // Entry 2: Author Organization (resource:2) and optional Entry 3: Custodian Organization (resource:3)
    write_org_entry(m, out, &model.pool, 2, model.author);
    if model.custodian.present {
        write_org_entry(m, out, &model.pool, 3, model.custodian);
    }

    // AllergyIntolerance entries
    for i in 0..model.allergies.n {
        let a = model.allergies.get(i);
        write_entry_head(m, out, b"AllergyIntolerance", allergy_id0 + i as u32, b"shc2-ips-allergy-intolerance");
        let (cs_code, cs_disp): (&[u8], &[u8]) = match a.clinical_status {
            1 => (b"resolved", b"Resolved"),
            2 => (b"inactive", b"Inactive"),
            _ => (b"active", b"Active"),
        };
        out.ws(m, b",\"clinicalStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical\",\"code\":\"");
        out.ws(m, cs_code);
        out.ws(m, b"\",\"display\":\"");
        out.ws(m, cs_disp);
        out.ws(m, b"\"}]}");
        if a.verification_status > 0 {
            let (vs_code, vs_disp): (&[u8], &[u8]) = match a.verification_status {
                1 => (b"unconfirmed", b"Unconfirmed"),
                2 => (b"confirmed", b"Confirmed"),
                _ => (b"refuted", b"Refuted"),
            };
            out.ws(m, b",\"verificationStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/allergyintolerance-verification\",\"code\":\"");
            out.ws(m, vs_code);
            out.ws(m, b"\",\"display\":\"");
            out.ws(m, vs_disp);
            out.ws(m, b"\"}]}");
        }
        if a.allergy_type > 0 {
            let ty: &[u8] = if a.allergy_type == 1 { b"allergy" } else { b"intolerance" };
            out.ws(m, b",\"type\":\"");
            out.ws(m, ty);
            out.wb(m, b'"');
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
        if a.onset_date_time.kind != 0 {
            out.ws(m, b",\"onsetDateTime\":");
            write_date_str(m, out, &model.pool, a.onset_date_time);
        }
        write_opt_note_json(m, out, &model.pool, a.has_note, a.note);
        if a.has_reaction {
            out.ws(m, b",\"reaction\":[{\"manifestation\":[");
            write_cc_json(m, out, model, a.manifestation);
            out.wb(m, b']');
            if a.reaction_severity > 0 {
                let sev: &[u8] = match a.reaction_severity {
                    1 => b"mild",
                    2 => b"moderate",
                    _ => b"severe",
                };
                out.ws(m, b",\"severity\":\"");
                out.ws(m, sev);
                out.wb(m, b'"');
            }
            out.ws(m, b"}]");
        }
        out.ws(m, b"}}");
    }

    // MedicationStatement / MedicationRequest + top-level Medication entries (contained 0..0!)
    let mut med_cur_id = med_id0;
    for i in 0..model.medications.n {
        let med = model.medications.get(i);
        let id = med_cur_id;
        let needs_res = med_needs_resource(med);
        let med_res_id = id + 1;
        med_cur_id += if needs_res { 2 } else { 1 };

        let st: &[u8] = match med.status {
            0 => b"active",
            1 => b"completed",
            2 => b"intended",
            3 => b"stopped",
            4 => b"on-hold",
            5 => b"unknown",
            _ => b"not-taken",
        };

        if med.is_request {
            write_entry_head(m, out, b"MedicationRequest", id, b"shc2-ips-medication-request");
            out.ws(m, b",\"status\":\"");
            out.ws(m, st);
            out.ws(m, b"\",\"intent\":\"");
            let intent_s: &[u8] = match med.intent {
                1 => b"plan",
                2 => b"instance-order",
                _ => b"order",
            };
            out.ws(m, intent_s);
            out.wb(m, b'"');
            if needs_res {
                out.ws(m, b",\"medicationReference\":{\"reference\":\"resource:");
                out.wu(m, med_res_id as u64);
                out.ws(m, b"\"}");
            } else {
                out.ws(m, b",\"medicationCodeableConcept\":");
                write_cc_json(m, out, model, med.medication);
            }
            out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"}");
            if med.authored_on.kind != 0 {
                out.ws(m, b",\"authoredOn\":");
                write_date_str(m, out, &model.pool, med.authored_on);
            }
            write_opt_note_json(m, out, &model.pool, med.has_note, med.note);
            if med.dosage.present {
                out.ws(m, b",\"dosageInstruction\":");
                write_dosage_json(m, out, model, med.dosage);
            }
            out.ws(m, b"}}");
        } else {
            write_entry_head(m, out, b"MedicationStatement", id, b"shc2-ips-medication-statement");
            out.ws(m, b",\"status\":\"");
            out.ws(m, st);
            out.wb(m, b'"');
            if needs_res {
                out.ws(m, b",\"medicationReference\":{\"reference\":\"resource:");
                out.wu(m, med_res_id as u64);
                out.ws(m, b"\"}");
            } else {
                out.ws(m, b",\"medicationCodeableConcept\":");
                write_cc_json(m, out, model, med.medication);
            }
            out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"}");
            match med.effective.kind {
                1 => {
                    out.ws(m, b",\"effectiveDateTime\":");
                    write_date_str(m, out, &model.pool, med.effective.dt);
                }
                2 => {
                    out.ws(m, b",\"effectivePeriod\":");
                    write_period_json(m, out, &model.pool, med.effective.period);
                }
                _ => {
                    out.ws(m, b",\"_effectiveDateTime\":{\"extension\":");
                    out.ws(m, DAR_UNKNOWN_EXT);
                    out.wb(m, b'}');
                }
            }
            if med.has_note {
                out.ws(m, b",\"note\":[{\"text\":");
                out.wjstr(m, model.pool.slice_ref(med.note));
                out.ws(m, b"}]");
            }
            if med.dosage.present {
                out.ws(m, b",\"dosage\":");
                write_dosage_json(m, out, model, med.dosage);
            }
            out.ws(m, b"}}");
        }

        if needs_res {
            write_entry_head(m, out, b"Medication", med_res_id, b"shc2-ips-medication");
            out.ws(m, b",\"code\":");
            write_cc_json(m, out, model, med.medication);
            if med.has_form {
                out.ws(m, b",\"form\":");
                write_cc_json(m, out, model, med.form);
            }
            out.ws(m, b"}}");
        }
    }

    // Condition entries
    for i in 0..model.problems.n {
        let p = model.problems.get(i);
        write_entry_head(m, out, b"Condition", prob_id0 + i as u32, b"shc2-ips-condition");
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
                _ => b"refuted",
            };
            out.ws(m, b",\"verificationStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-ver-status\",\"code\":\"");
            out.ws(m, vs);
            out.ws(m, b"\"}]}");
        }
        out.ws(m, b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-category\",\"code\":\"problem-list-item\",\"display\":\"Problem List Item\"}]}]");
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
        if p.onset_date_time.kind != 0 {
            out.ws(m, b",\"onsetDateTime\":");
            write_date_str(m, out, &model.pool, p.onset_date_time);
        }
        if p.abatement_date_time.kind != 0 {
            out.ws(m, b",\"abatementDateTime\":");
            write_date_str(m, out, &model.pool, p.abatement_date_time);
        }
        if p.recorded_date.kind != 0 {
            out.ws(m, b",\"recordedDate\":");
            write_date_str(m, out, &model.pool, p.recorded_date);
        }
        write_opt_note_json(m, out, &model.pool, p.has_note, p.note);
        out.ws(m, b"}}");
    }

    // Immunization entries
    for i in 0..model.immunizations.n {
        let im = model.immunizations.get(i);
        write_entry_head(m, out, b"Immunization", imm_id0 + i as u32, b"shc2-ips-immunization");
        let st: &[u8] = if im.status == 1 { b"not-done" } else { b"completed" };
        out.ws(m, b",\"status\":\"");
        out.ws(m, st);
        out.ws(m, b"\",\"vaccineCode\":");
        write_cc_json(m, out, model, im.vaccine_code);
        out.ws(m, b",\"patient\":{\"reference\":\"resource:1\"},\"occurrenceDateTime\":");
        write_date_str(m, out, &model.pool, im.occurrence_date_time);
        if im.has_lot {
            out.ws(m, b",\"lotNumber\":");
            out.wjstr(m, model.pool.slice_ref(im.lot_number));
        }
        write_opt_note_json(m, out, &model.pool, im.has_note, im.note);
        out.ws(m, b"}}");
    }

    // Procedure entries
    for i in 0..model.procedures.n {
        let pr = model.procedures.get(i);
        write_entry_head(m, out, b"Procedure", proc_id0 + i as u32, b"shc2-ips-procedure");
        let st: &[u8] = match pr.status {
            0 => b"completed",
            1 => b"preparation",
            2 => b"in-progress",
            3 => b"not-done",
            4 => b"on-hold",
            5 => b"stopped",
            _ => b"unknown",
        };
        out.ws(m, b",\"status\":\"");
        out.ws(m, st);
        out.ws(m, b"\",\"code\":");
        write_cc_json(m, out, model, pr.code);
        out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"}");
        if pr.performed_date_time.kind != 0 {
            out.ws(m, b",\"performedDateTime\":");
            write_date_str(m, out, &model.pool, pr.performed_date_time);
        } else {
            out.ws(m, b",\"_performedDateTime\":{\"extension\":");
            out.ws(m, DAR_UNKNOWN_EXT);
            out.wb(m, b'}');
        }
        write_opt_note_json(m, out, &model.pool, pr.has_note, pr.note);
        out.ws(m, b"}}");
    }

    // Diagnostic Results (Laboratory/Pathology & Radiology/Imaging)
    for i in 0..model.results.n {
        let obs = model.results.get(i);
        let (cat_code, cat_disp, prof): (&[u8], &[u8], &[u8]) = if obs.category == 1 {
            (b"imaging", b"Imaging", b"shc2-ips-observation-radiology")
        } else {
            (b"laboratory", b"Laboratory", b"shc2-ips-observation-lab")
        };
        write_obs_entry(
            m,
            out,
            model,
            res_id0 + i as u32,
            obs,
            cat_code,
            cat_disp,
            prof,
            true,
            None,
        );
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
            b"vital-signs",
            b"Vital Signs",
            b"shc2-ips-observation-vital-sign",
            false,
            None,
        );
    }

    // Medical Devices (Device + DeviceUseStatement)
    for i in 0..model.devices.n {
        let d = model.devices.get(i);
        let did = dev_id0 + (i as u32) * 2;
        let dus_id = did + 1;
        write_entry_head(m, out, b"Device", did, b"shc2-ips-device");
        out.ws(m, b",\"type\":");
        write_cc_json(m, out, model, d.device_type);
        out.ws(m, b",\"patient\":{\"reference\":\"resource:1\"}}}");

        write_entry_head(m, out, b"DeviceUseStatement", dus_id, b"shc2-ips-device-use-statement");
        let st: &[u8] = match d.status {
            0 => b"active",
            1 => b"completed",
            2 => b"intended",
            3 => b"stopped",
            _ => b"on-hold",
        };
        out.ws(m, b",\"status\":\"");
        out.ws(m, st);
        out.ws(m, b"\",\"subject\":{\"reference\":\"resource:1\"}");
        match d.timing.kind {
            1 => {
                out.ws(m, b",\"timingDateTime\":");
                write_date_str(m, out, &model.pool, d.timing.dt);
            }
            2 => {
                out.ws(m, b",\"timingPeriod\":");
                write_period_json(m, out, &model.pool, d.timing.period);
            }
            _ => {
                out.ws(m, b",\"_timingDateTime\":{\"extension\":");
                out.ws(m, DAR_UNKNOWN_EXT);
                out.wb(m, b'}');
            }
        }
        out.ws(m, b",\"device\":{\"reference\":\"resource:");
        out.wu(m, did as u64);
        out.ws(m, b"\"}");
        write_opt_note_json(m, out, &model.pool, d.has_note, d.note);
        out.ws(m, b"}}");
    }

    // Social History (Tobacco Use & Alcohol Use)
    for i in 0..model.social_history.n {
        let obs = model.social_history.get(i);
        let prof: &[u8] = match classify_social(&model.pool, &model.codings, obs.code) {
            Some(SocialKind::AlcoholUse) => b"shc2-ips-observation-alcohol-use",
            _ => b"shc2-ips-observation-tobacco-use",
        };
        write_obs_entry(
            m,
            out,
            model,
            soc_id0 + i as u32,
            obs,
            b"social-history",
            b"Social History",
            prof,
            false,
            None,
        );
    }

    // Pregnancy / Obstetrics (Status, EDD, Outcome)
    let mut status_ord = 0usize;
    for i in 0..model.pregnancy.n {
        let obs = model.pregnancy.get(i);
        let kind = classify_pregnancy(&model.pool, &model.codings, obs.code);
        let (prof, has_member_id): (&[u8], Option<u32>) = match kind {
            Some(PregnancyKind::Edd) => (b"shc2-ips-observation-pregnancy-edd", None),
            Some(PregnancyKind::Outcome) => (b"shc2-ips-observation-pregnancy-outcome", None),
            _ => {
                // Pair the k-th PregnancyStatus with the k-th PregnancyEdd (if any).
                let target_k = status_ord;
                status_ord += 1;
                let mut edd_ord = 0usize;
                let mut linked_edd: Option<u32> = None;
                for j in 0..model.pregnancy.n {
                    let cand = model.pregnancy.get(j);
                    if classify_pregnancy(&model.pool, &model.codings, cand.code)
                        == Some(PregnancyKind::Edd)
                    {
                        if edd_ord == target_k {
                            linked_edd = Some(preg_id0 + j as u32);
                            break;
                        }
                        edd_ord += 1;
                    }
                }
                (b"shc2-ips-observation-pregnancy-status", linked_edd)
            }
        };
        write_obs_entry(
            m,
            out,
            model,
            preg_id0 + i as u32,
            obs,
            b"exam",
            b"Exam",
            prof,
            false,
            has_member_id,
        );
    }

    // Advance Directives (Consent)
    for i in 0..model.advance_directives.n {
        let ad = model.advance_directives.get(i);
        write_entry_head(m, out, b"Consent", ad_id0 + i as u32, b"shc2-ips-consent");
        let st: &[u8] = match ad.status {
            0 => b"active",
            1 => b"draft",
            2 => b"proposed",
            3 => b"rejected",
            _ => b"inactive",
        };
        out.ws(m, b",\"status\":\"");
        out.ws(m, st);
        out.ws(m, b"\",\"scope\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/consentscope\",\"code\":\"adr\",\"display\":\"Advanced Care Directive\"}]},\"category\":[");
        write_cc_json(m, out, model, ad.category);
        out.ws(m, b"],\"patient\":{\"reference\":\"resource:1\"}");
        if ad.date_time.kind != 0 {
            out.ws(m, b",\"dateTime\":");
            write_date_str(m, out, &model.pool, ad.date_time);
        }
        if ad.has_policy_uri {
            out.ws(m, b",\"policy\":[{\"uri\":");
            out.wjstr(m, model.pool.slice_ref(ad.policy_uri));
            out.ws(m, b"}]");
        }
        if ad.has_policy_rule {
            out.ws(m, b",\"policyRule\":");
            write_cc_json(m, out, model, ad.policy_rule);
        } else if !ad.has_policy_uri {
            out.ws(m, b",\"policyRule\":{\"text\":\"Advance directive on file\"}");
        }
        if ad.has_provision {
            out.ws(m, b",\"provision\":{");
            let mut first_prov = true;
            if ad.has_provision_type {
                out.ws(m, b"\"type\":\"");
                out.ws(m, if ad.provision_type == 1 { b"deny" } else { b"permit" });
                out.wb(m, b'"');
                first_prov = false;
            }
            if ad.provision_action_len > 0 {
                if !first_prov {
                    out.wb(m, b',');
                }
                first_prov = false;
                out.ws(m, b"\"action\":[");
                for j in 0..(ad.provision_action_len as usize) {
                    if j > 0 {
                        out.wb(m, b',');
                    }
                    let act = model
                        .provision_actions
                        .get(ad.provision_action_start as usize + j);
                    write_cc_json(m, out, model, act);
                }
                out.wb(m, b']');
            }
            if ad.provision_purpose_len > 0 {
                if !first_prov {
                    out.wb(m, b',');
                }
                first_prov = false;
                out.ws(m, b"\"purpose\":[");
                for j in 0..(ad.provision_purpose_len as usize) {
                    if j > 0 {
                        out.wb(m, b',');
                    }
                    let c = model
                        .provision_purposes
                        .get(ad.provision_purpose_start as usize + j);
                    emit_coding(
                        m,
                        out,
                        if c.has_system { Some(model.pool.slice_ref(c.system)) } else { None },
                        if c.has_code { Some(model.pool.slice_ref(c.code)) } else { None },
                        if c.has_display { Some(model.pool.slice_ref(c.display)) } else { None },
                    );
                }
                out.wb(m, b']');
            }
            if ad.provision_code_len > 0 {
                if !first_prov {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"code\":[");
                for j in 0..(ad.provision_code_len as usize) {
                    if j > 0 {
                        out.wb(m, b',');
                    }
                    let code_cc = model
                        .provision_codes
                        .get(ad.provision_code_start as usize + j);
                    write_cc_json(m, out, model, code_cc);
                }
                out.wb(m, b']');
            }
            out.wb(m, b'}');
        }
        out.ws(m, b"}}");
    }

    // Alerts (Flag, fixed status = "active")
    for i in 0..model.alerts.n {
        let fl = model.alerts.get(i);
        write_entry_head(m, out, b"Flag", alert_id0 + i as u32, b"shc2-ips-flag");
        out.ws(m, b",\"status\":\"active\",\"code\":");
        write_cc_json(m, out, model, fl.code);
        out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"}");
        if fl.period.is_present() {
            out.ws(m, b",\"period\":");
            write_period_json(m, out, &model.pool, fl.period);
        }
        out.ws(m, b"}}");
    }

    out.ws(m, b"]}");
}

pub fn emit_output<M: Mem>(m: &mut M, model: &Model, payload_digest: &[u8; 32]) -> R<&'static [u8]> {
    let bundle_bytes = if model.has_clinical {
        let mut bbuf = Buf::new(m, 8192)?;
        emit_ips_bundle(m, &mut bbuf, model, payload_digest);
        if bbuf.oom {
            return Err(limit("out of memory"));
        }
        Some(bbuf.into_slice())
    } else {
        None
    };

    let shl_opt = if model.shlink.present { Some(&model.shlink) } else { None };
    let cap = 32usize.saturating_add(bundle_bytes.map_or(0, |b| b.len())).saturating_add(512);
    let mut out = Buf::new(m, cap)?;
    emit_card_contents_with_shl(m, &mut out, bundle_bytes, &model.pool, shl_opt)?;
    if out.oom {
        return Err(limit("out of memory"));
    }
    Ok(out.into_slice())
}
