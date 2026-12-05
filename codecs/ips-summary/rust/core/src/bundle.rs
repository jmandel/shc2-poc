//! Deterministic HL7 FHIR R4 International Patient Summary (IPS) Document Bundle emitter.
//! Emits minified UTF-8 JSON with fixed key order, official HL7 IPS profiles, LOINC sections,
//! generated narrative XHTML, and SNOMED CT / LOINC / EDQM displays hydrated from the embedded table.

use crate::model::*;
use crate::util::*;
use crate::vocab::is_vital_sign_loinc;

#[inline(never)]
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
            out.wb(m, b'{');
            let mut f = false;
            if c.has_system {
                out.ws(m, b"\"system\":");
                out.wjstr(m, model.pool.slice_ref(c.system));
                f = true;
            }
            if c.has_code {
                if f {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"code\":");
                out.wjstr(m, model.pool.slice_ref(c.code));
                f = true;
            }
            if c.has_display {
                if f {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"display\":");
                out.wjstr(m, model.pool.slice_ref(c.display));
            }
            out.wb(m, b'}');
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

fn write_qty_json<M: Mem>(m: &mut M, out: &mut Buf, pool: &Buf, q: Quantity) {
    let unit = pool.slice_ref(q.unit);
    out.ws(m, b"{\"value\":");
    if q.value.write_json(m, out).is_err() {
        out.oom = true;
    }
    out.ws(m, b",\"unit\":");
    out.wjstr(m, unit);
    out.ws(m, b",\"system\":\"http://unitsofmeasure.org\",\"code\":");
    out.wjstr(m, unit);
    out.wb(m, b'}');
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

fn write_date_str<M: Mem>(m: &mut M, out: &mut Buf, pool: &Buf, d: CompactDate) {
    out.wb(m, b'"');
    if write_compact_date(m, out, pool, d).is_err() {
        out.oom = true;
    }
    out.wb(m, b'"');
}

fn write_entry_head<M: Mem>(m: &mut M, out: &mut Buf, rtype: &[u8], id: u32, profile: &[u8]) {
    out.ws(m, b",{\"fullUrl\":\"resource:");
    out.wu(m, id as u64);
    out.ws(m, b"\",\"resource\":{\"resourceType\":\"");
    out.ws(m, rtype);
    out.ws(m, b"\",\"id\":\"");
    out.wu(m, id as u64);
    out.ws(m, b"\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/uv/ips/StructureDefinition/");
    out.ws(m, profile);
    out.ws(m, b"\"]}");
}

fn write_section_refs<M: Mem>(m: &mut M, out: &mut Buf, id0: u32, count: usize, step: u32) {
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

pub fn emit_bundle<M: Mem>(m: &mut M, model: &Model) -> R<&'static [u8]> {
    let mut out = Buf::new(m, 8192)?;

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
    let dev_id0 = cur_id;

    // Bundle wrapper
    out.ws(
        m,
        b"{\"resourceType\":\"Bundle\",\"id\":\"ips-summary\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips\"]},\"identifier\":{\"system\":\"urn:ietf:rfc:3986\",\"value\":\"urn:shc2:ips-summary\"},\"type\":\"document\",\"timestamp\":\"",
    );
    if write_bundle_timestamp(m, &mut out, &model.pool, model.date).is_err() {
        out.oom = true;
    }
    out.ws(m, b"\",\"entry\":[");

    // --- Entry 0: Composition (resource:0) ---
    out.ws(
        m,
        b"{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Composition\",\"id\":\"0\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/uv/ips/StructureDefinition/Composition-uv-ips\"]},\"status\":\"final\",\"type\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"60591-5\",\"display\":\"Patient summary Document\"}]},\"subject\":{\"reference\":\"resource:1\"},\"date\":",
    );
    write_date_str(m, &mut out, &model.pool, model.date);
    out.ws(
        m,
        b",\"author\":[{\"reference\":\"resource:2\"}],\"title\":\"International Patient Summary\",\"custodian\":{\"reference\":\"resource:",
    );
    out.wu(m, custodian_id as u64);
    out.ws(m, b"\"},\"section\":[");

    // Section 1: Allergies and Intolerances (48765-2)
    if model.allergies.n == 0 {
        write_empty_section(
            m,
            &mut out,
            b"Allergies and Intolerances",
            b"48765-2",
            b"Allergies and adverse reactions Document",
            b"No known allergies",
        );
    } else {
        write_section_header(
            m,
            &mut out,
            b"Allergies and Intolerances",
            b"48765-2",
            b"Allergies and adverse reactions Document",
        );
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.allergies.n {
            let x = model.allergies.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, x.code));
            if x.has_reaction {
                out.ws(m, b" (");
                out.wjxml(m, cc_label(model, x.reaction));
                out.wb(m, b')');
            }
            out.ws(m, b"</li>");
        }
        write_section_refs(m, &mut out, allergy_id0, model.allergies.n, 1);
    }

    // Section 2: Medication Summary (10160-0)
    out.wb(m, b',');
    if model.medications.n == 0 {
        write_empty_section(
            m,
            &mut out,
            b"Medication Summary",
            b"10160-0",
            b"History of Medication use Narrative",
            b"No known medications",
        );
    } else {
        write_section_header(
            m,
            &mut out,
            b"Medication Summary",
            b"10160-0",
            b"History of Medication use Narrative",
        );
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.medications.n {
            let x = model.medications.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, x.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, &mut out, med_id0, model.medications.n, 1);
    }

    // Section 3: Problem List (11450-4)
    out.wb(m, b',');
    if model.problems.n == 0 {
        write_empty_section(
            m,
            &mut out,
            b"Problem List",
            b"11450-4",
            b"Problem list - Reported",
            b"No known problems",
        );
    } else {
        write_section_header(
            m,
            &mut out,
            b"Problem List",
            b"11450-4",
            b"Problem list - Reported",
        );
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.problems.n {
            let x = model.problems.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, x.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, &mut out, prob_id0, model.problems.n, 1);
    }

    // Section 4: Immunizations (11369-6)
    if model.immunizations.n > 0 {
        out.wb(m, b',');
        write_section_header(m, &mut out, b"Immunizations", b"11369-6", b"History of Immunization note");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.immunizations.n {
            let x = model.immunizations.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, x.vaccine));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, &mut out, imm_id0, model.immunizations.n, 1);
    }

    // Section 5: History of Procedures (47519-4)
    if model.procedures.n > 0 {
        out.wb(m, b',');
        write_section_header(m, &mut out, b"History of Procedures", b"47519-4", b"History of Procedures Document");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.procedures.n {
            let x = model.procedures.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, x.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, &mut out, proc_id0, model.procedures.n, 1);
    }

    // Section 6: Results (30954-2)
    if model.results.n > 0 {
        out.wb(m, b',');
        write_section_header(m, &mut out, b"Results", b"30954-2", b"Relevant diagnostic tests/laboratory data note");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.results.n {
            let x = model.results.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, x.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, &mut out, res_id0, model.results.n, 1);
    }

    // Section 7: Medical Devices (46264-8)
    if model.devices.n > 0 {
        out.wb(m, b',');
        write_section_header(m, &mut out, b"Medical Devices", b"46264-8", b"History of medical device use");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        for i in 0..model.devices.n {
            let x = model.devices.get(i);
            out.ws(m, b"<li>");
            out.wjxml(m, cc_label(model, x.code));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, &mut out, dev_id0 + 1, model.devices.n, 2);
    }

    out.ws(m, b"]}}");

    // --- Entry 1: Patient (resource:1) ---
    write_entry_head(m, &mut out, b"Patient", 1, b"Patient-uv-ips");
    if model.patient.has_identifier {
        out.ws(m, b",\"identifier\":[{\"value\":");
        out.wjstr(m, model.pool.slice_ref(model.patient.identifier));
        out.ws(m, b"}]");
    }
    out.ws(m, b",\"active\":true,\"name\":[{\"family\":");
    out.wjstr(m, model.pool.slice_ref(model.patient.family));
    out.ws(m, b",\"given\":[");
    for i in 0..(model.patient.given_len as usize) {
        if i > 0 {
            out.wb(m, b',');
        }
        let g = model.givens.get(model.patient.given_start as usize + i);
        out.wjstr(m, model.pool.slice_ref(g));
    }
    out.ws(m, b"]}],\"gender\":\"");
    let gender_s: &[u8] = match model.patient.gender {
        0 => b"male",
        1 => b"female",
        2 => b"other",
        _ => b"unknown",
    };
    out.ws(m, gender_s);
    out.ws(m, b"\",\"birthDate\":");
    write_date_str(m, &mut out, &model.pool, model.patient.birth_date);
    out.ws(m, b"}}");

    // --- Entry 2: Author Organization (resource:2) ---
    out.ws(m, b",{\"fullUrl\":\"resource:2\",\"resource\":{\"resourceType\":\"Organization\",\"id\":\"2\",\"name\":");
    out.wjstr(m, model.pool.slice_ref(model.author.name));
    if model.author.has_country {
        out.ws(m, b",\"address\":[{\"country\":");
        out.wjstr(m, model.pool.slice_ref(model.author.country));
        out.ws(m, b"}]");
    }
    out.ws(m, b"}}");

    // --- Optional Entry 3: Custodian Organization (resource:3) ---
    if model.custodian.present {
        out.ws(m, b",{\"fullUrl\":\"resource:3\",\"resource\":{\"resourceType\":\"Organization\",\"id\":\"3\",\"name\":");
        out.wjstr(m, model.pool.slice_ref(model.custodian.name));
        if model.custodian.has_country {
            out.ws(m, b",\"address\":[{\"country\":");
            out.wjstr(m, model.pool.slice_ref(model.custodian.country));
            out.ws(m, b"}]");
        }
        out.ws(m, b"}}");
    }

    // --- Allergies -> AllergyIntolerance ---
    for i in 0..model.allergies.n {
        let x = model.allergies.get(i);
        write_entry_head(m, &mut out, b"AllergyIntolerance", allergy_id0 + i as u32, b"AllergyIntolerance-uv-ips");
        if x.clinical_status != 0 {
            let cs: &[u8] = match x.clinical_status {
                1 => b"active",
                2 => b"resolved",
                _ => b"inactive",
            };
            out.ws(m, b",\"clinicalStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical\",\"code\":\"");
            out.ws(m, cs);
            out.ws(m, b"\"}]}");
        }
        out.ws(m, b",\"type\":\"allergy\"");
        if x.category != 0 {
            let cat: &[u8] = match x.category {
                1 => b"food",
                2 => b"medication",
                3 => b"environment",
                _ => b"biologic",
            };
            out.ws(m, b",\"category\":[\"");
            out.ws(m, cat);
            out.ws(m, b"\"]");
        }
        if x.criticality != 0 {
            let crit: &[u8] = match x.criticality {
                1 => b"low",
                2 => b"high",
                _ => b"unable-to-assess",
            };
            out.ws(m, b",\"criticality\":\"");
            out.ws(m, crit);
            out.wb(m, b'"');
        }
        out.ws(m, b",\"code\":");
        write_cc_json(m, &mut out, model, x.code);
        out.ws(m, b",\"patient\":{\"reference\":\"resource:1\"}");
        if x.onset.kind != 0 {
            out.ws(m, b",\"onsetDateTime\":");
            write_date_str(m, &mut out, &model.pool, x.onset);
        }
        if x.has_reaction || x.severity != 0 {
            out.ws(m, b",\"reaction\":[{");
            let mut rf = false;
            if x.has_reaction {
                out.ws(m, b"\"manifestation\":[");
                write_cc_json(m, &mut out, model, x.reaction);
                out.wb(m, b']');
                rf = true;
            }
            if x.severity != 0 {
                if rf {
                    out.wb(m, b',');
                }
                let sev: &[u8] = match x.severity {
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

    // --- Medications -> MedicationStatement ---
    for i in 0..model.medications.n {
        let x = model.medications.get(i);
        write_entry_head(m, &mut out, b"MedicationStatement", med_id0 + i as u32, b"MedicationStatement-uv-ips");
        if x.has_dose_form {
            out.ws(m, b",\"contained\":[{\"resourceType\":\"Medication\",\"id\":\"med\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/uv/ips/StructureDefinition/Medication-uv-ips\"]},\"code\":");
            write_cc_json(m, &mut out, model, x.code);
            out.ws(m, b",\"form\":");
            write_cc_json(m, &mut out, model, x.dose_form);
            out.ws(m, b"}]");
        }
        let st: &[u8] = match x.status {
            2 => b"completed",
            3 => b"stopped",
            4 => b"intended",
            _ => b"active",
        };
        out.ws(m, b",\"status\":\"");
        out.ws(m, st);
        out.wb(m, b'"');
        if x.has_dose_form {
            out.ws(m, b",\"medicationReference\":{\"reference\":\"#med\"}");
        } else {
            out.ws(m, b",\"medicationCodeableConcept\":");
            write_cc_json(m, &mut out, model, x.code);
        }
        out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"}");
        if x.start.kind != 0 {
            out.ws(m, b",\"effectivePeriod\":{\"start\":");
            write_date_str(m, &mut out, &model.pool, x.start);
            out.wb(m, b'}');
        }
        if x.has_note {
            out.ws(m, b",\"note\":[{\"text\":");
            out.wjstr(m, model.pool.slice_ref(x.note));
            out.ws(m, b"}]");
        }
        if x.dose.present || x.has_route || x.has_frequency {
            out.ws(m, b",\"dosage\":[{");
            let mut df = false;
            if x.has_frequency {
                out.ws(m, b"\"text\":");
                out.wjstr(m, model.pool.slice_ref(x.frequency));
                df = true;
            }
            if x.has_route {
                if df {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"route\":");
                write_cc_json(m, &mut out, model, x.route);
                df = true;
            }
            if x.dose.present {
                if df {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"doseAndRate\":[{\"doseQuantity\":");
                write_qty_json(m, &mut out, &model.pool, x.dose);
                out.ws(m, b"}]");
            }
            out.ws(m, b"}]");
        }
        out.ws(m, b"}}");
    }

    // --- Problems -> Condition ---
    for i in 0..model.problems.n {
        let x = model.problems.get(i);
        write_entry_head(m, &mut out, b"Condition", prob_id0 + i as u32, b"Condition-uv-ips");
        if x.clinical_status != 0 {
            let cs: &[u8] = match x.clinical_status {
                1 => b"active",
                2 => b"resolved",
                3 => b"inactive",
                _ => b"remission",
            };
            out.ws(m, b",\"clinicalStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-clinical\",\"code\":\"");
            out.ws(m, cs);
            out.ws(m, b"\"}]}");
        }
        if x.verification_status != 0 {
            let vs: &[u8] = match x.verification_status {
                1 => b"confirmed",
                2 => b"provisional",
                _ => b"refuted",
            };
            out.ws(m, b",\"verificationStatus\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-ver-status\",\"code\":\"");
            out.ws(m, vs);
            out.ws(m, b"\"}]}");
        }
        out.ws(m, b",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/condition-category\",\"code\":\"problem-list-item\",\"display\":\"Problem List Item\"}]}]");
        if x.severity != 0 {
            out.ws(m, b",\"severity\":");
            write_severity_cc(m, &mut out, x.severity);
        }
        out.ws(m, b",\"code\":");
        write_cc_json(m, &mut out, model, x.code);
        out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"}");
        if x.onset.kind != 0 {
            out.ws(m, b",\"onsetDateTime\":");
            write_date_str(m, &mut out, &model.pool, x.onset);
        }
        out.ws(m, b"}}");
    }

    // --- Immunizations -> Immunization ---
    for i in 0..model.immunizations.n {
        let x = model.immunizations.get(i);
        write_entry_head(m, &mut out, b"Immunization", imm_id0 + i as u32, b"Immunization-uv-ips");
        out.ws(m, b",\"status\":\"");
        out.ws(m, if x.status == 2 { b"not-done" } else { b"completed" });
        out.ws(m, b"\",\"vaccineCode\":");
        write_cc_json(m, &mut out, model, x.vaccine);
        out.ws(m, b",\"patient\":{\"reference\":\"resource:1\"},\"occurrenceDateTime\":");
        write_date_str(m, &mut out, &model.pool, x.date);
        if x.has_lot {
            out.ws(m, b",\"lotNumber\":");
            out.wjstr(m, model.pool.slice_ref(x.lot_number));
        }
        out.ws(m, b"}}");
    }

    // --- Procedures -> Procedure ---
    for i in 0..model.procedures.n {
        let x = model.procedures.get(i);
        write_entry_head(m, &mut out, b"Procedure", proc_id0 + i as u32, b"Procedure-uv-ips");
        out.ws(m, b",\"status\":\"");
        out.ws(m, if x.status == 2 { b"in-progress" } else { b"completed" });
        out.ws(m, b"\",\"code\":");
        write_cc_json(m, &mut out, model, x.code);
        out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"},\"performedDateTime\":");
        write_date_str(m, &mut out, &model.pool, x.date);
        out.ws(m, b"}}");
    }

    // --- Results -> Observation ---
    for i in 0..model.results.n {
        let x = model.results.get(i);
        let is_vital = if x.code.coding_len > 0 {
            let c = model.codings.get(x.code.coding_start as usize);
            c.has_system
                && c.has_code
                && model.pool.slice_ref(c.system) == b"http://loinc.org"
                && is_vital_sign_loinc(model.pool.slice_ref(c.code))
        } else {
            false
        };
        write_entry_head(m, &mut out, b"Observation", res_id0 + i as u32, b"Observation-results-uv-ips");
        out.ws(m, b",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"");
        if is_vital {
            out.ws(m, b"vital-signs\",\"display\":\"Vital Signs");
        } else {
            out.ws(m, b"laboratory\",\"display\":\"Laboratory");
        }
        out.ws(m, b"\"}]}],\"code\":");
        write_cc_json(m, &mut out, model, x.code);
        out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"},\"effectiveDateTime\":");
        write_date_str(m, &mut out, &model.pool, x.date);
        match x.val_kind {
            1 => {
                out.ws(m, b",\"valueQuantity\":");
                write_qty_json(m, &mut out, &model.pool, x.val_qty);
            }
            2 => {
                out.ws(m, b",\"valueCodeableConcept\":");
                write_cc_json(m, &mut out, model, x.val_cc);
            }
            3 => {
                out.ws(m, b",\"valueString\":");
                out.wjstr(m, model.pool.slice_ref(x.val_str));
            }
            _ => {}
        }
        if x.interpretation != 0 {
            let (ic, idisp): (&[u8], &[u8]) = match x.interpretation {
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

    // --- Devices -> Device + DeviceUseStatement ---
    for i in 0..model.devices.n {
        let x = model.devices.get(i);
        let dev_id = dev_id0 + 2 * (i as u32);
        let use_id = dev_id + 1;

        write_entry_head(m, &mut out, b"Device", dev_id, b"Device-uv-ips");
        out.ws(m, b",\"type\":");
        write_cc_json(m, &mut out, model, x.code);
        out.ws(m, b",\"patient\":{\"reference\":\"resource:1\"}}}");

        write_entry_head(m, &mut out, b"DeviceUseStatement", use_id, b"DeviceUseStatement-uv-ips");
        out.ws(m, b",\"status\":\"");
        out.ws(m, if x.status == 2 { b"completed" } else { b"active" });
        out.ws(m, b"\",\"subject\":{\"reference\":\"resource:1\"}");
        if x.start.kind != 0 {
            out.ws(m, b",\"timingPeriod\":{\"start\":");
            write_date_str(m, &mut out, &model.pool, x.start);
            out.wb(m, b'}');
        }
        out.ws(m, b",\"device\":{\"reference\":\"resource:");
        out.wu(m, dev_id as u64);
        out.ws(m, b"\"}}}");
    }

    out.ws(m, b"]}");
    if out.oom {
        return Err(limit("out of memory"));
    }
    let n = out.n;
    Ok(out.b.get(..n).unwrap_or(&[]))
}
