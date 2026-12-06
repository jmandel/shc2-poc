//! Deterministic FHIR R4 `Bundle` (`type: "collection"`) and optional `shlink` card contents
//! emitter for `oncology-mcode` (HL7 mCODE, CodeX Radiation Therapy, HL7 Genomics Reporting).

use crate::model::*;
use crate::tables::*;
use shc2_codec_kit::{emit_shlink_json, limit, Buf, Decimal, Mem, R};

const PROVENANCE_TAG_JSON: &[u8] = br#"{"tag":[{"system":"https://lab.smarthealth.cards/CodeSystem/codec-provenance","code":"codec-derived","display":"Synthesized by deterministic WASM codec for immune checkpoint inhibitor safety"}]}"#;

fn start_entry<M: Mem>(m: &mut M, out: &mut Buf, idx: &mut u32) -> u32 {
    let cur = *idx;
    if cur > 0 {
        out.wb(m, b',');
    }
    out.ws(m, b"{\"fullUrl\":\"resource:");
    out.wu(m, cur as u64);
    out.ws(m, b"\",\"resource\":");
    *idx += 1;
    cur
}

fn end_entry<M: Mem>(m: &mut M, out: &mut Buf) {
    out.wb(m, b'}');
}

fn write_date_json<M: Mem>(m: &mut M, out: &mut Buf, d: OncDate) {
    out.wb(m, b'"');
    if write_onc_date(m, out, d).is_err() {
        out.oom = true;
    }
    out.wb(m, b'"');
}

fn write_ref_obj<M: Mem>(m: &mut M, out: &mut Buf, idx: u32) {
    out.ws(m, b"{\"reference\":\"resource:");
    out.wu(m, idx as u64);
    out.ws(m, b"\"}");
}

fn write_coding<M: Mem>(m: &mut M, out: &mut Buf, system: &[u8], code: &[u8], display: &[u8]) {
    out.ws(m, b"{\"system\":");
    out.wjstr(m, system);
    out.ws(m, b",\"code\":");
    out.wjstr(m, code);
    if !display.is_empty() {
        out.ws(m, b",\"display\":");
        out.wjstr(m, display);
    }
    out.wb(m, b'}');
}

fn write_cc_codings<M: Mem>(m: &mut M, out: &mut Buf, cc: &CodeableConcept, text: &Buf) {
    for i in 0..cc.coding_len as usize {
        if i > 0 {
            out.wb(m, b',');
        }
        if let Some(c) = cc.codings.get(i) {
            write_coding(
                m,
                out,
                c.system_bytes(text),
                text.slice_ref(c.code),
                text.slice_ref(c.display),
            );
        }
    }
}

fn write_codeable_concept<M: Mem>(m: &mut M, out: &mut Buf, cc: &CodeableConcept, text: &Buf) {
    out.wb(m, b'{');
    let mut comma = false;
    if cc.coding_len > 0 {
        out.ws(m, b"\"coding\":[");
        write_cc_codings(m, out, cc, text);
        out.wb(m, b']');
        comma = true;
    }
    if !cc.text.is_empty() {
        if comma {
            out.wb(m, b',');
        }
        out.ws(m, b"\"text\":");
        out.wjstr(m, text.slice_ref(cc.text));
    }
    out.wb(m, b'}');
}

fn write_laterality_extension<M: Mem>(m: &mut M, out: &mut Buf, pc: &PrimaryCancer, text: &Buf) {
    out.ws(m, b"\"extension\":[{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier\",\"valueCodeableConcept\":");
    if pc.laterality == LATERALITY_CC_CODE {
        write_codeable_concept(m, out, &pc.laterality_cc, text);
    } else if let Some(lat) = LATERALITIES.get((pc.laterality - 1) as usize) {
        out.ws(m, b"{\"coding\":[");
        write_coding(m, out, b"http://snomed.info/sct", lat.code, lat.display);
        out.ws(m, b"]}");
    }
    out.ws(m, b"}]");
}

fn write_gy_from_cgy<M: Mem>(m: &mut M, out: &mut Buf, cgy: u32) {
    let dec = Decimal { neg: false, scale: 2, mantissa: cgy as u64 };
    if dec.write_json(m, out).is_err() {
        out.oom = true;
    }
}

pub fn render_output<M: Mem>(
    m: &mut M,
    sum: &OncologySummary,
    text: &Buf,
) -> R<&'static [u8]> {
    let mut out = Buf::new(m, 4096)?;

    if sum.shlink.present {
        out.ws(m, b"{\"bundle\":");
    }

    render_bundle_into(m, &mut out, sum, text);

    if sum.shlink.present {
        out.ws(m, b",\"shlink\":");
        emit_shlink_json(m, &mut out, text, &sum.shlink);
        out.wb(m, b'}');
    }

    if out.oom {
        return Err(limit("out of memory while rendering FHIR Bundle"));
    }
    Ok(out.into_slice())
}

fn render_bundle_into<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    sum: &OncologySummary,
    text: &Buf,
) {
    out.ws(m, b"{\"resourceType\":\"Bundle\",\"type\":\"collection\",\"entry\":[");

    let mut idx = 0u32;

    // -----------------------------------------------------------------------
    // 1. resource:0 — Patient (mCODE Cancer Patient)
    // -----------------------------------------------------------------------
    let _pat_idx = start_entry(m, out, &mut idx);
    out.ws(m, b"{\"resourceType\":\"Patient\",\"id\":\"0\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-patient\"]},\"name\":[{\"family\":");
    out.wjstr(m, text.slice_ref(sum.patient.family));
    out.ws(m, b",\"given\":[");
    for i in 0..sum.patient.given_len as usize {
        if i > 0 {
            out.wb(m, b',');
        }
        if let Some(&g) = sum.patient.given.get(i) {
            out.wjstr(m, text.slice_ref(g));
        }
    }
    out.ws(m, b"]}]");
    if sum.patient.has_gender {
        if let Some(&g) = GENDERS.get(sum.patient.gender as usize) {
            out.ws(m, b",\"gender\":");
            out.wjstr(m, g);
        }
    }
    out.ws(m, b",\"birthDate\":");
    write_date_json(m, out, sum.patient.birth_date);
    out.wb(m, b'}');
    end_entry(m, out);

    // -----------------------------------------------------------------------
    // 2. Optional Practitioner and/or Organization (Oncologist / Cancer Center)
    // -----------------------------------------------------------------------
    let mut recorder_ref: Option<u32> = None;
    if sum.oncologist.present {
        let has_name = !sum.oncologist.name.is_empty();
        let has_center = !sum.oncologist.center_name.is_empty();
        let has_phone = !sum.oncologist.phone.is_empty();

        if has_name {
            let pid = start_entry(m, out, &mut idx);
            recorder_ref = Some(pid);
            out.ws(m, b"{\"resourceType\":\"Practitioner\",\"id\":\"");
            out.wu(m, pid as u64);
            out.ws(m, b"\",\"name\":[{\"text\":");
            out.wjstr(m, text.slice_ref(sum.oncologist.name));
            out.ws(m, b"}]");
            if has_phone && !has_center {
                out.ws(m, b",\"telecom\":[{\"system\":\"phone\",\"value\":");
                out.wjstr(m, text.slice_ref(sum.oncologist.phone));
                out.ws(m, b"}]");
            }
            out.wb(m, b'}');
            end_entry(m, out);
        }

        if has_center || (has_phone && !has_name) {
            let oid = start_entry(m, out, &mut idx);
            if recorder_ref.is_none() {
                recorder_ref = Some(oid);
            }
            out.ws(m, b"{\"resourceType\":\"Organization\",\"id\":\"");
            out.wu(m, oid as u64);
            out.wb(m, b'"');
            if has_center {
                out.ws(m, b",\"name\":");
                out.wjstr(m, text.slice_ref(sum.oncologist.center_name));
            }
            if has_phone {
                out.ws(m, b",\"telecom\":[{\"system\":\"phone\",\"value\":");
                out.wjstr(m, text.slice_ref(sum.oncologist.phone));
                out.ws(m, b"}]");
            }
            out.wb(m, b'}');
            end_entry(m, out);
        }
    }

    // -----------------------------------------------------------------------
    // 3. Primary Cancer Condition (mCODE Primary Cancer Condition)
    // -----------------------------------------------------------------------
    let pc = &sum.primary_cancer;
    let site_spec = CANCER_SITES
        .get(pc.site as usize)
        .unwrap_or(&CANCER_SITES[SITE_OTHER_IDX as usize]);
    let primary_idx = start_entry(m, out, &mut idx);
    let stage_obs_idx = primary_idx + 1; // guaranteed when pc.staging.present

    out.ws(m, b"{\"resourceType\":\"Condition\",\"id\":\"");
    out.wu(m, primary_idx as u64);
    out.ws(m, b"\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-primary-cancer-condition\"]}");

    if let Some(cs) = CLINICAL_STATUSES.get(pc.clinical_status as usize) {
        out.ws(m, b",\"clinicalStatus\":{\"coding\":[");
        write_coding(
            m,
            out,
            b"http://terminology.hl7.org/CodeSystem/condition-clinical",
            cs.code,
            cs.display,
        );
        out.ws(m, b"]}");
    }
    out.ws(m, b",\"verificationStatus\":{\"coding\":[");
    write_coding(
        m,
        out,
        b"http://terminology.hl7.org/CodeSystem/condition-ver-status",
        b"confirmed",
        b"Confirmed",
    );
    out.ws(m, b"]},\"category\":[{\"coding\":[");
    write_coding(
        m,
        out,
        b"http://terminology.hl7.org/CodeSystem/condition-category",
        b"problem-list-item",
        b"Problem List Item",
    );
    out.ws(m, b"]}]");

    // code: built-in site defaults or CodeableConcept escape (+ optional snomed/icd10/histology)
    if pc.site == SITE_CC_CODE {
        let has_codings = pc.site_cc.coding_len > 0 || !pc.snomed.is_empty() || !pc.icd10.is_empty();
        let text_slice = if !pc.histology.is_empty() {
            text.slice_ref(pc.histology)
        } else if !pc.site_cc.text.is_empty() {
            text.slice_ref(pc.site_cc.text)
        } else {
            b""
        };
        out.ws(m, b",\"code\":{");
        let mut need_comma = false;
        if has_codings {
            out.ws(m, b"\"coding\":[");
            let mut c_comma = false;
            if pc.site_cc.coding_len > 0 {
                write_cc_codings(m, out, &pc.site_cc, text);
                c_comma = true;
            }
            if !pc.snomed.is_empty() {
                if c_comma {
                    out.wb(m, b',');
                }
                write_coding(m, out, b"http://snomed.info/sct", text.slice_ref(pc.snomed), b"");
                c_comma = true;
            }
            if !pc.icd10.is_empty() {
                if c_comma {
                    out.wb(m, b',');
                }
                write_coding(
                    m,
                    out,
                    b"http://hl7.org/fhir/sid/icd-10-cm",
                    text.slice_ref(pc.icd10),
                    b"",
                );
            }
            out.wb(m, b']');
            need_comma = true;
        }
        if !text_slice.is_empty() {
            if need_comma {
                out.wb(m, b',');
            }
            out.ws(m, b"\"text\":");
            out.wjstr(m, text_slice);
        }
        out.wb(m, b'}');
    } else {
        let snomed_code = if !pc.snomed.is_empty() {
            text.slice_ref(pc.snomed)
        } else {
            site_spec.snomed
        };
        let icd10_code = if !pc.icd10.is_empty() {
            text.slice_ref(pc.icd10)
        } else {
            site_spec.icd10
        };
        let cond_text = if !pc.histology.is_empty() {
            text.slice_ref(pc.histology)
        } else {
            site_spec.display
        };
        out.ws(m, b",\"code\":{\"coding\":[");
        write_coding(m, out, b"http://snomed.info/sct", snomed_code, site_spec.display);
        if !icd10_code.is_empty() {
            out.wb(m, b',');
            write_coding(m, out, b"http://hl7.org/fhir/sid/icd-10-cm", icd10_code, cond_text);
        }
        out.ws(m, b"],\"text\":");
        out.wjstr(m, cond_text);
        out.wb(m, b'}');
    }

    // bodySite (+ mCODE laterality qualifier extension)
    if pc.has_body_site {
        out.ws(m, b",\"bodySite\":[{");
        let mut need_comma = false;
        if pc.laterality > 0 {
            write_laterality_extension(m, out, pc, text);
            need_comma = true;
        }
        if pc.body_site_cc.coding_len > 0 {
            if need_comma {
                out.wb(m, b',');
            }
            out.ws(m, b"\"coding\":[");
            write_cc_codings(m, out, &pc.body_site_cc, text);
            out.wb(m, b']');
            need_comma = true;
        }
        if !pc.body_site_cc.text.is_empty() {
            if need_comma {
                out.wb(m, b',');
            }
            out.ws(m, b"\"text\":");
            out.wjstr(m, text.slice_ref(pc.body_site_cc.text));
        }
        out.ws(m, b"}]");
    } else {
        let has_default_body = pc.site != SITE_CC_CODE && !site_spec.body_snomed.is_empty();
        let has_body = has_default_body || pc.laterality > 0;
        if has_body {
            out.ws(m, b",\"bodySite\":[{");
            let mut need_comma = false;
            if pc.laterality > 0 {
                write_laterality_extension(m, out, pc, text);
                need_comma = true;
            }
            if has_default_body {
                if need_comma {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"coding\":[");
                write_coding(
                    m,
                    out,
                    b"http://snomed.info/sct",
                    site_spec.body_snomed,
                    site_spec.body_display,
                );
                out.wb(m, b']');
                need_comma = true;
            }
            if need_comma {
                out.wb(m, b',');
            }
            let lat_label: &[u8] = if pc.laterality == LATERALITY_CC_CODE {
                pc.laterality_cc.label(text)
            } else if pc.laterality > 0 {
                LATERALITIES
                    .get((pc.laterality - 1) as usize)
                    .map(|l| l.display)
                    .unwrap_or(b"")
            } else {
                b""
            };
            out.ws(m, b"\"text\":");
            if !lat_label.is_empty() && has_default_body && !site_spec.body_display.is_empty() {
                out.wb(m, b'"');
                write_json_escaped_inner(m, out, lat_label);
                out.wb(m, b' ');
                write_json_escaped_inner(m, out, site_spec.body_display);
                out.wb(m, b'"');
            } else if has_default_body && !site_spec.body_display.is_empty() {
                out.wjstr(m, site_spec.body_display);
            } else {
                out.wjstr(m, lat_label);
            }
            out.ws(m, b"}]");
        }
    }

    out.ws(m, b",\"subject\":{\"reference\":\"resource:0\"},\"onsetDateTime\":");
    write_date_json(m, out, pc.diagnosis_date);

    if let Some(rec) = recorder_ref {
        out.ws(m, b",\"recorder\":");
        write_ref_obj(m, out, rec);
    }

    if pc.staging.present {
        let st = &pc.staging;
        let has_tnm = !st.t_category.is_empty()
            || !st.n_category.is_empty()
            || !st.m_category.is_empty();
        if st.stage_group == STAGE_GROUP_CC_CODE {
            out.ws(m, b",\"stage\":[{\"summary\":{");
            let mut need_comma = false;
            if st.stage_group_cc.coding_len > 0 {
                out.ws(m, b"\"coding\":[");
                write_cc_codings(m, out, &st.stage_group_cc, text);
                out.wb(m, b']');
                need_comma = true;
            }
            if has_tnm || !st.stage_group_cc.text.is_empty() {
                if need_comma {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"text\":\"");
                write_json_escaped_inner(m, out, st.stage_group_cc.label(text));
                if has_tnm {
                    out.ws(m, b" (");
                    let mut sp = false;
                    if !st.t_category.is_empty() {
                        write_json_escaped_inner(m, out, text.slice_ref(st.t_category));
                        sp = true;
                    }
                    if !st.n_category.is_empty() {
                        if sp {
                            out.wb(m, b' ');
                        }
                        write_json_escaped_inner(m, out, text.slice_ref(st.n_category));
                        sp = true;
                    }
                    if !st.m_category.is_empty() {
                        if sp {
                            out.wb(m, b' ');
                        }
                        write_json_escaped_inner(m, out, text.slice_ref(st.m_category));
                    }
                    out.wb(m, b')');
                }
                out.wb(m, b'"');
            }
            out.ws(m, b"},\"assessment\":[");
            write_ref_obj(m, out, stage_obs_idx);
            out.ws(m, b"]}]");
        } else if let Some(sg) = STAGE_GROUPS.get(st.stage_group as usize) {
            out.ws(m, b",\"stage\":[{\"summary\":{\"coding\":[");
            write_coding(m, out, b"http://snomed.info/sct", sg.code, sg.display);
            out.ws(m, b"],\"text\":");
            // Build concise summary string e.g. "Stage IIIB (T2 N2 M0)"
            out.wb(m, b'"');
            out.ws(m, sg.display);
            if has_tnm {
                out.ws(m, b" (");
                let mut sp = false;
                if !st.t_category.is_empty() {
                    write_json_escaped_inner(m, out, text.slice_ref(st.t_category));
                    sp = true;
                }
                if !st.n_category.is_empty() {
                    if sp {
                        out.wb(m, b' ');
                    }
                    write_json_escaped_inner(m, out, text.slice_ref(st.n_category));
                    sp = true;
                }
                if !st.m_category.is_empty() {
                    if sp {
                        out.wb(m, b' ');
                    }
                    write_json_escaped_inner(m, out, text.slice_ref(st.m_category));
                }
                out.wb(m, b')');
            }
            out.ws(m, b"\"},\"assessment\":[");
            write_ref_obj(m, out, stage_obs_idx);
            out.ws(m, b"]}]");
        }
    }

    out.wb(m, b'}');
    end_entry(m, out);

    // -----------------------------------------------------------------------
    // 4. TNM Clinical / Pathologic Stage Group Observation
    // -----------------------------------------------------------------------
    if pc.staging.present {
        let st = &pc.staging;
        let sid = start_entry(m, out, &mut idx);
        let is_path = st.staging_kind != 0;
        let (stage_loinc, stage_disp, t_loinc, t_disp, n_loinc, n_disp, m_loinc, m_disp) =
            if is_path {
                (
                    &b"21902-2"[..],
                    &b"Stage group.pathology Cancer"[..],
                    &b"21899-0"[..],
                    &b"Primary tumor.pathology [Class] Cancer"[..],
                    &b"21900-6"[..],
                    &b"Regional lymph nodes.pathology [Class] Cancer"[..],
                    &b"21901-4"[..],
                    &b"Distant metastases.pathology [Class] Cancer"[..],
                )
            } else {
                (
                    &b"21908-9"[..],
                    &b"Stage group.clinical Cancer"[..],
                    &b"21905-5"[..],
                    &b"Primary tumor.clinical [Class] Cancer"[..],
                    &b"21906-3"[..],
                    &b"Regional lymph nodes.clinical [Class] Cancer"[..],
                    &b"21907-1"[..],
                    &b"Distant metastases.clinical [Class] Cancer"[..],
                )
            };

        out.ws(m, b"{\"resourceType\":\"Observation\",\"id\":\"");
        out.wu(m, sid as u64);
        out.ws(m, b"\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tnm-stage-group\"]},\"status\":\"final\",\"category\":[{\"coding\":[");
        write_coding(
            m,
            out,
            b"http://terminology.hl7.org/CodeSystem/observation-category",
            b"exam",
            b"Exam",
        );
        out.ws(m, b"]}],\"code\":{\"coding\":[");
        write_coding(m, out, b"http://loinc.org", stage_loinc, stage_disp);
        out.ws(m, b"]},\"subject\":{\"reference\":\"resource:0\"},\"focus\":[");
        write_ref_obj(m, out, primary_idx);
        out.wb(m, b']');

        if st.staging_date.is_present() {
            out.ws(m, b",\"effectiveDateTime\":");
            write_date_json(m, out, st.staging_date);
        }

        if st.stage_group == STAGE_GROUP_CC_CODE {
            out.ws(m, b",\"valueCodeableConcept\":");
            write_codeable_concept(m, out, &st.stage_group_cc, text);
        } else if let Some(sg) = STAGE_GROUPS.get(st.stage_group as usize) {
            out.ws(m, b",\"valueCodeableConcept\":{\"coding\":[");
            write_coding(m, out, b"http://snomed.info/sct", sg.code, sg.display);
            out.ws(m, b"],\"text\":");
            out.wjstr(m, sg.slug);
            out.wb(m, b'}');
        }

        let has_comp = !st.t_category.is_empty()
            || !st.n_category.is_empty()
            || !st.m_category.is_empty();
        if has_comp {
            out.ws(m, b",\"component\":[");
            let mut first = true;
            if !st.t_category.is_empty() {
                first = false;
                write_tnm_component(m, out, t_loinc, t_disp, text.slice_ref(st.t_category));
            }
            if !st.n_category.is_empty() {
                if !first {
                    out.wb(m, b',');
                }
                first = false;
                write_tnm_component(m, out, n_loinc, n_disp, text.slice_ref(st.n_category));
            }
            if !st.m_category.is_empty() {
                if !first {
                    out.wb(m, b',');
                }
                write_tnm_component(m, out, m_loinc, m_disp, text.slice_ref(st.m_category));
            }
            out.wb(m, b']');
        }

        out.wb(m, b'}');
        end_entry(m, out);
    }

    // -----------------------------------------------------------------------
    // 5. Secondary / Metastatic Cancer Conditions
    // -----------------------------------------------------------------------
    for i in 0..pc.metastatic_len as usize {
        if let Some(ms) = pc.metastatic.get(i) {
            let mid = start_entry(m, out, &mut idx);
            out.ws(m, b"{\"resourceType\":\"Condition\",\"id\":\"");
            out.wu(m, mid as u64);
            out.ws(m, b"\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-secondary-cancer-condition\"]},\"extension\":[{\"url\":\"http://hl7.org/fhir/StructureDefinition/condition-related\",\"valueReference\":");
            write_ref_obj(m, out, primary_idx);
            out.ws(m, b"}],\"clinicalStatus\":{\"coding\":[");
            write_coding(
                m,
                out,
                b"http://terminology.hl7.org/CodeSystem/condition-clinical",
                b"active",
                b"Active",
            );
            out.ws(m, b"]},\"verificationStatus\":{\"coding\":[");
            write_coding(
                m,
                out,
                b"http://terminology.hl7.org/CodeSystem/condition-ver-status",
                b"confirmed",
                b"Confirmed",
            );
            out.ws(m, b"]},\"category\":[{\"coding\":[");
            write_coding(
                m,
                out,
                b"http://terminology.hl7.org/CodeSystem/condition-category",
                b"problem-list-item",
                b"Problem List Item",
            );
            out.ws(m, b"]}],\"code\":{\"coding\":[");
            write_coding(
                m,
                out,
                b"http://snomed.info/sct",
                b"128462008",
                b"Secondary malignant neoplastic disease",
            );
            let site_text = if ms.code < METASTATIC_CUSTOM_CODE {
                if let Some(spec) = METASTATIC_SITES.get(ms.code as usize) {
                    out.wb(m, b',');
                    write_coding(
                        m,
                        out,
                        b"http://hl7.org/fhir/sid/icd-10-cm",
                        spec.icd10,
                        spec.body_display,
                    );
                    spec.slug
                } else {
                    b""
                }
            } else {
                text.slice_ref(ms.custom)
            };
            out.ws(m, b"],\"text\":\"Metastatic neoplasm of ");
            write_json_escaped_inner(m, out, site_text);
            out.ws(m, b"\"},\"bodySite\":[{");
            if ms.code < METASTATIC_CUSTOM_CODE {
                if let Some(spec) = METASTATIC_SITES.get(ms.code as usize) {
                    out.ws(m, b"\"coding\":[");
                    write_coding(
                        m,
                        out,
                        b"http://snomed.info/sct",
                        spec.body_snomed,
                        spec.body_display,
                    );
                    out.ws(m, b"],");
                }
            }
            out.ws(m, b"\"text\":");
            out.wjstr(m, site_text);
            out.ws(m, b"}],\"subject\":{\"reference\":\"resource:0\"}}");
            end_entry(m, out);
        }
    }

    // -----------------------------------------------------------------------
    // 6. Performance Status Observations (ECOG & Karnofsky)
    // -----------------------------------------------------------------------
    if sum.has_ecog {
        let eid = start_entry(m, out, &mut idx);
        out.ws(m, b"{\"resourceType\":\"Observation\",\"id\":\"");
        out.wu(m, eid as u64);
        out.ws(m, b"\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-ecog-performance-status\"]},\"status\":\"final\",\"category\":[{\"coding\":[");
        write_coding(
            m,
            out,
            b"http://terminology.hl7.org/CodeSystem/observation-category",
            b"survey",
            b"Survey",
        );
        out.ws(m, b"]}],\"code\":{\"coding\":[");
        write_coding(m, out, b"http://loinc.org", b"89247-1", b"ECOG Performance Status score");
        out.ws(m, b"]},\"subject\":{\"reference\":\"resource:0\"}");
        if sum.ecog_date.is_present() {
            out.ws(m, b",\"effectiveDateTime\":");
            write_date_json(m, out, sum.ecog_date);
        }
        out.ws(m, b",\"valueInteger\":");
        out.wu(m, sum.ecog as u64);
        if let Some(spec) = ECOG_GRADES.get(sum.ecog as usize) {
            out.ws(m, b",\"interpretation\":[{\"coding\":[");
            write_coding(m, out, b"http://loinc.org", spec.loinc_answer, spec.display);
            out.ws(m, b"]}]");
        }
        out.wb(m, b'}');
        end_entry(m, out);
    }

    if sum.has_karnofsky {
        let kid = start_entry(m, out, &mut idx);
        out.ws(m, b"{\"resourceType\":\"Observation\",\"id\":\"");
        out.wu(m, kid as u64);
        out.ws(m, b"\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-karnofsky-performance-status\"]},\"status\":\"final\",\"category\":[{\"coding\":[");
        write_coding(
            m,
            out,
            b"http://terminology.hl7.org/CodeSystem/observation-category",
            b"survey",
            b"Survey",
        );
        out.ws(m, b"]}],\"code\":{\"coding\":[");
        write_coding(
            m,
            out,
            b"http://loinc.org",
            b"89243-0",
            b"Karnofsky Performance Status score",
        );
        out.ws(m, b"]},\"subject\":{\"reference\":\"resource:0\"}");
        if sum.ecog_date.is_present() {
            out.ws(m, b",\"effectiveDateTime\":");
            write_date_json(m, out, sum.ecog_date);
        }
        out.ws(m, b",\"valueInteger\":");
        out.wu(m, sum.karnofsky as u64);
        out.wb(m, b'}');
        end_entry(m, out);
    }

    // -----------------------------------------------------------------------
    // 7. Tumor Marker / Somatic Variant Observations
    // -----------------------------------------------------------------------
    for i in 0..sum.biomarkers_len as usize {
        if let Some(b) = sum.biomarkers.get(i) {
            let bid = start_entry(m, out, &mut idx);
            let (marker_name, hgnc_id, hgnc_sym, loinc_code, loinc_disp) =
                if b.marker_code < BIOMARKER_CUSTOM_CODE {
                    if let Some(spec) = BIOMARKERS.get(b.marker_code as usize) {
                        (
                            spec.name,
                            spec.hgnc_id,
                            spec.hgnc_symbol,
                            spec.loinc_code,
                            spec.loinc_display,
                        )
                    } else {
                        (&b""[..], &b""[..], &b""[..], &b"69548-6"[..], &b"Genetic variant assessment"[..])
                    }
                } else {
                    (
                        text.slice_ref(b.custom_marker),
                        &b""[..],
                        &b""[..],
                        &b"69548-6"[..],
                        &b"Genetic variant assessment"[..],
                    )
                };

            out.ws(m, b"{\"resourceType\":\"Observation\",\"id\":\"");
            out.wu(m, bid as u64);
            out.ws(m, b"\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tumor-marker-test\"]},\"status\":\"final\",\"category\":[{\"coding\":[");
            write_coding(
                m,
                out,
                b"http://terminology.hl7.org/CodeSystem/observation-category",
                b"laboratory",
                b"Laboratory",
            );
            out.ws(m, b"]},{\"coding\":[");
            write_coding(
                m,
                out,
                b"http://terminology.hl7.org/CodeSystem/v2-0074",
                b"GE",
                b"Genetics",
            );
            out.ws(m, b"]}],\"code\":{\"coding\":[");
            write_coding(m, out, b"http://loinc.org", loinc_code, loinc_disp);
            out.ws(m, b"],\"text\":");
            out.wjstr(m, marker_name);
            out.ws(m, b"},\"subject\":{\"reference\":\"resource:0\"},\"focus\":[");
            write_ref_obj(m, out, primary_idx);
            out.wb(m, b']');

            if b.test_date.is_present() {
                out.ws(m, b",\"effectiveDateTime\":");
                write_date_json(m, out, b.test_date);
            }

            if b.status == BIOMARKER_STATUS_CC_CODE {
                out.ws(m, b",\"valueCodeableConcept\":");
                write_codeable_concept(m, out, &b.status_cc, text);
            } else if let Some(st) = BIOMARKER_STATUSES.get(b.status as usize) {
                out.ws(m, b",\"valueCodeableConcept\":{\"coding\":[");
                write_coding(m, out, st.system, st.code, st.display);
                out.ws(m, b"],\"text\":");
                out.wjstr(m, st.slug);
                out.wb(m, b'}');
            }

            let has_hgnc = !hgnc_id.is_empty();
            let has_var = !b.variant_or_value.is_empty();
            if has_hgnc || has_var {
                out.ws(m, b",\"component\":[");
                let mut first = true;
                if has_hgnc {
                    first = false;
                    out.ws(m, b"{\"code\":{\"coding\":[");
                    write_coding(m, out, b"http://loinc.org", b"48018-6", b"Gene studied [ID]");
                    out.ws(m, b"]},\"valueCodeableConcept\":{\"coding\":[");
                    write_coding(
                        m,
                        out,
                        b"http://www.genenames.org/geneId",
                        hgnc_id,
                        hgnc_sym,
                    );
                    out.ws(m, b"],\"text\":");
                    out.wjstr(m, marker_name);
                    out.ws(m, b"}}");
                }
                if has_var {
                    if !first {
                        out.wb(m, b',');
                    }
                    out.ws(m, b"{\"code\":{\"coding\":[");
                    write_coding(
                        m,
                        out,
                        b"http://loinc.org",
                        b"48005-3",
                        b"Amino acid change (pHGVS) / Biomarker detail",
                    );
                    out.ws(m, b"]},\"valueString\":");
                    out.wjstr(m, text.slice_ref(b.variant_or_value));
                    out.wb(m, b'}');
                }
                out.wb(m, b']');
            }

            out.wb(m, b'}');
            end_entry(m, out);
        }
    }

    // -----------------------------------------------------------------------
    // 8. Systemic Therapy Regimens (MedicationStatement) + Emergency irAE Flag
    // -----------------------------------------------------------------------
    for i in 0..sum.regimens_len as usize {
        if let Some(reg) = sum.regimens.get(i) {
            let rid = start_entry(m, out, &mut idx);
            let reg_name = text.slice_ref(reg.name);
            out.ws(m, b"{\"resourceType\":\"MedicationStatement\",\"id\":\"");
            out.wu(m, rid as u64);
            out.ws(m, b"\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-related-medication-statement\"]}");

            if reg.intent == THERAPY_INTENT_CC_CODE {
                out.ws(m, b",\"extension\":[{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent\",\"valueCodeableConcept\":");
                write_codeable_concept(m, out, &reg.intent_cc, text);
                out.ws(m, b"}]");
            } else if let Some(intent) = THERAPY_INTENTS.get(reg.intent as usize) {
                out.ws(m, b",\"extension\":[{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent\",\"valueCodeableConcept\":{\"coding\":[");
                write_coding(m, out, b"http://snomed.info/sct", intent.code, intent.display);
                out.ws(m, b"],\"text\":");
                out.wjstr(m, intent.slug);
                out.ws(m, b"}}]");
            }

            let fhir_status = THERAPY_STATUSES
                .get(reg.status as usize)
                .copied()
                .unwrap_or(b"unknown");
            out.ws(m, b",\"status\":");
            out.wjstr(m, fhir_status);

            if reg.has_status_reason {
                if reg.status_reason == STATUS_REASON_CC_CODE {
                    out.ws(m, b",\"statusReason\":[");
                    write_codeable_concept(m, out, &reg.status_reason_cc, text);
                    out.wb(m, b']');
                } else if let Some(sr) = THERAPY_STOP_REASONS.get(reg.status_reason as usize) {
                    out.ws(m, b",\"statusReason\":[{\"coding\":[");
                    write_coding(m, out, b"http://snomed.info/sct", sr.code, sr.display);
                    out.ws(m, b"],\"text\":");
                    out.wjstr(m, sr.slug);
                    out.ws(m, b"}]");
                }
            }

            out.ws(m, b",\"medicationCodeableConcept\":{\"text\":");
            out.wjstr(m, reg_name);
            out.ws(m, b"},\"subject\":{\"reference\":\"resource:0\"},\"effectivePeriod\":{\"start\":");
            write_date_json(m, out, reg.start_date);
            if reg.end_date.is_present() {
                out.ws(m, b",\"end\":");
                write_date_json(m, out, reg.end_date);
            }
            out.ws(m, b"},\"reasonReference\":[");
            write_ref_obj(m, out, primary_idx);
            out.wb(m, b']');

            let has_cycles = reg.has_cycles_completed || reg.has_cycles_planned;
            let has_card = !reg.cardiotoxic_note.is_empty();
            if has_cycles || has_card {
                out.ws(m, b",\"note\":[");
                let mut first = true;
                if has_cycles {
                    first = false;
                    out.ws(m, b"{\"text\":\"");
                    if reg.has_cycles_completed && reg.has_cycles_planned {
                        out.ws(m, b"Cycles: ");
                        out.wu(m, reg.cycles_completed as u64);
                        out.wb(m, b'/');
                        out.wu(m, reg.cycles_planned as u64);
                    } else if reg.has_cycles_completed {
                        out.ws(m, b"Cycles completed: ");
                        out.wu(m, reg.cycles_completed as u64);
                    } else {
                        out.ws(m, b"Cycles planned: ");
                        out.wu(m, reg.cycles_planned as u64);
                    }
                    out.ws(m, b"\"}");
                }
                if has_card {
                    if !first {
                        out.wb(m, b',');
                    }
                    out.ws(m, b"{\"text\":\"Cardiotoxic cumulative dose: ");
                    write_json_escaped_inner(m, out, text.slice_ref(reg.cardiotoxic_note));
                    out.ws(m, b"\"}");
                }
                out.wb(m, b']');
            }

            out.wb(m, b'}');
            end_entry(m, out);

            // Synthesize emergency irAE Flag if immunotherapyAlert is true
            if reg.immunotherapy_alert {
                let fid = start_entry(m, out, &mut idx);
                out.ws(m, b"{\"resourceType\":\"Flag\",\"id\":\"");
                out.wu(m, fid as u64);
                out.ws(m, b"\",\"meta\":");
                out.ws(m, PROVENANCE_TAG_JSON);
                out.ws(m, b",\"status\":\"active\",\"category\":[{\"coding\":[");
                write_coding(
                    m,
                    out,
                    b"http://terminology.hl7.org/CodeSystem/flag-category",
                    b"drug",
                    b"Drug",
                );
                out.ws(m, b"]}],\"code\":{\"coding\":[");
                write_coding(
                    m,
                    out,
                    b"http://snomed.info/sct",
                    b"76334006",
                    b"Immunological therapy",
                );
                out.ws(m, b"],\"text\":\"IMMUNOTHERAPY ALERT (irAE risk): ");
                write_json_escaped_inner(m, out, reg_name);
                out.ws(m, b" - Evaluate for immune-related adverse events (colitis, pneumonitis, myocarditis, hepatitis, endocrinopathy); consult oncology urgently.\"},\"subject\":{\"reference\":\"resource:0\"},\"period\":{\"start\":");
                write_date_json(m, out, reg.start_date);
                if reg.end_date.is_present() {
                    out.ws(m, b",\"end\":");
                    write_date_json(m, out, reg.end_date);
                }
                out.wb(m, b'}');
                if let Some(rec) = recorder_ref {
                    out.ws(m, b",\"author\":");
                    write_ref_obj(m, out, rec);
                }
                out.wb(m, b'}');
                end_entry(m, out);
            }
        }
    }

    // -----------------------------------------------------------------------
    // 9. Radiation Courses (CodeX RT Procedure)
    // -----------------------------------------------------------------------
    for i in 0..sum.radiation_len as usize {
        if let Some(rad) = sum.radiation.get(i) {
            let rid = start_entry(m, out, &mut idx);
            let target = text.slice_ref(rad.target_site);
            let is_mod_cc = rad.modality == RADIATION_MODALITY_CC_CODE;
            let mod_spec = RADIATION_MODALITIES
                .get(rad.modality as usize)
                .unwrap_or(&RADIATION_MODALITIES[0]);
            let mod_display = if is_mod_cc {
                rad.modality_cc.label(text)
            } else {
                mod_spec.display
            };
            let mod_slug = if is_mod_cc {
                rad.modality_cc.label(text)
            } else {
                mod_spec.slug
            };

            out.ws(m, b"{\"resourceType\":\"Procedure\",\"id\":\"");
            out.wu(m, rid as u64);
            out.ws(m, b"\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-course-summary\"]},\"extension\":[{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions\",\"valueUnsignedInt\":");
            out.wu(m, rad.fractions as u64);
            out.ws(m, b"},{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume\",\"extension\":[{\"url\":\"totalDoseDelivered\",\"valueQuantity\":{\"value\":");
            out.wu(m, rad.total_dose_cgy as u64);
            out.ws(m, b",\"unit\":\"cGy\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"cGy\"}}]},{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique\",\"extension\":[{\"url\":\"mcode-radiotherapy-modality\",\"valueCodeableConcept\":");
            if is_mod_cc {
                write_codeable_concept(m, out, &rad.modality_cc, text);
            } else {
                out.ws(m, b"{\"coding\":[");
                write_coding(m, out, b"http://snomed.info/sct", mod_spec.code, mod_spec.display);
                out.ws(m, b"],\"text\":");
                out.wjstr(m, mod_spec.slug);
                out.wb(m, b'}');
            }
            out.ws(m, b"}]}],\"status\":");
            if rad.end_date.is_present() {
                out.ws(m, b"\"completed\"");
            } else {
                out.ws(m, b"\"in-progress\"");
            }
            out.ws(m, b",\"category\":{\"coding\":[");
            write_coding(
                m,
                out,
                b"http://snomed.info/sct",
                b"108290001",
                b"Radiation oncology AND/OR radiotherapy",
            );
            out.ws(m, b"]},\"code\":{\"coding\":[");
            write_coding(
                m,
                out,
                b"http://snomed.info/sct",
                b"1287742003",
                b"Radiotherapy course of treatment (regime/therapy)",
            );
            out.ws(m, b"],\"text\":\"");
            write_json_escaped_inner(m, out, mod_display);
            out.ws(m, b" to ");
            write_json_escaped_inner(m, out, target);
            out.ws(m, b"\"},\"subject\":{\"reference\":\"resource:0\"},\"performedPeriod\":{\"start\":");
            write_date_json(m, out, rad.start_date);
            if rad.end_date.is_present() {
                out.ws(m, b",\"end\":");
                write_date_json(m, out, rad.end_date);
            }
            out.ws(m, b"},\"reasonReference\":[");
            write_ref_obj(m, out, primary_idx);
            out.ws(m, b"],\"bodySite\":[{\"text\":");
            out.wjstr(m, target);
            out.ws(m, b"}],\"note\":[{\"text\":\"Total dose: ");
            write_gy_from_cgy(m, out, rad.total_dose_cgy);
            out.ws(m, b" Gy (");
            out.wu(m, rad.total_dose_cgy as u64);
            out.ws(m, b" cGy) in ");
            out.wu(m, rad.fractions as u64);
            out.ws(m, b" fractions (");
            write_json_escaped_inner(m, out, mod_slug);
            out.ws(m, b").\"}]}");
            end_entry(m, out);
        }
    }

    // -----------------------------------------------------------------------
    // 10. Cancer Surgeries (mCODE Cancer-Related Surgical Procedure)
    // -----------------------------------------------------------------------
    for i in 0..sum.surgeries_len as usize {
        if let Some(surg) = sum.surgeries.get(i) {
            let sid = start_entry(m, out, &mut idx);
            out.ws(m, b"{\"resourceType\":\"Procedure\",\"id\":\"");
            out.wu(m, sid as u64);
            out.ws(m, b"\",\"meta\":{\"profile\":[\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-related-surgical-procedure\"]},\"status\":\"completed\",\"category\":{\"coding\":[");
            write_coding(
                m,
                out,
                b"http://snomed.info/sct",
                b"387713003",
                b"Surgical procedure",
            );
            out.ws(m, b"]},\"code\":{\"text\":");
            out.wjstr(m, text.slice_ref(surg.procedure));
            out.ws(m, b"},\"subject\":{\"reference\":\"resource:0\"},\"performedDateTime\":");
            write_date_json(m, out, surg.date);
            out.ws(m, b",\"reasonReference\":[");
            write_ref_obj(m, out, primary_idx);
            out.wb(m, b']');
            if surg.margins == SURGERY_MARGINS_CC_CODE {
                out.ws(m, b",\"outcome\":");
                write_codeable_concept(m, out, &surg.margins_cc, text);
            } else if surg.margins > 0 {
                if let Some(mg) = SURGERY_MARGINS.get((surg.margins - 1) as usize) {
                    out.ws(m, b",\"outcome\":{\"coding\":[");
                    write_coding(m, out, b"http://snomed.info/sct", mg.code, mg.display);
                    out.ws(m, b"],\"text\":");
                    out.wjstr(m, mg.slug);
                    out.wb(m, b'}');
                }
            }
            out.wb(m, b'}');
            end_entry(m, out);
        }
    }

    out.ws(m, b"]}");
}

fn write_tnm_component<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    loinc_code: &[u8],
    loinc_disp: &[u8],
    cat_val: &[u8],
) {
    out.ws(m, b"{\"code\":{\"coding\":[");
    write_coding(m, out, b"http://loinc.org", loinc_code, loinc_disp);
    out.ws(m, b"]},\"valueCodeableConcept\":{\"text\":");
    out.wjstr(m, cat_val);
    out.ws(m, b"}}");
}

fn write_json_escaped_inner<M: Mem>(m: &mut M, out: &mut Buf, xs: &[u8]) {
    for &c in xs {
        match c {
            b'"' => out.ws(m, b"\\\""),
            b'\\' => out.ws(m, b"\\\\"),
            0x08 => out.ws(m, b"\\b"),
            0x0c => out.ws(m, b"\\f"),
            b'\n' => out.ws(m, b"\\n"),
            b'\r' => out.ws(m, b"\\r"),
            b'\t' => out.ws(m, b"\\t"),
            _ => out.wb(m, c),
        }
    }
}
