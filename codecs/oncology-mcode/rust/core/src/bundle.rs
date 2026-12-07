//! Deterministic FHIR R4 `Bundle` (`type: "collection"`) and canonical card-contents envelope
//! (`{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}`) emitter for `oncology-mcode`,
//! conforming to `hl7.fhir.us.mcode#4.0.0` and our closed `Shc2OncologyMcode*` derivative profiles.

use crate::model::*;
use crate::tables::*;
use shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl;
use shc2_codec_kit::{limit, Buf, Decimal, Mem, R};

const P_BUNDLE: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle";
const P_PATIENT: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-patient";
const P_PRACTITIONER: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-practitioner";
const P_ORGANIZATION: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-organization";
const P_PRIMARY: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-primary-cancer-condition";
const P_SECONDARY: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-secondary-cancer-condition";
const P_TNM_GROUP: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-stage-group";
const P_TNM_T: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-primary-tumor";
const P_TNM_N: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-regional-nodes";
const P_TNM_M: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-distant-metastases";
const P_CANCER_STAGE: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-cancer-stage";
const P_DISEASE_STATUS: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-cancer-disease-status";
const P_ECOG: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-ecog-performance-status";
const P_KPS: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-karnofsky-performance-status";
const P_TUMOR_MARKER: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tumor-marker-test";
const P_GENOMIC_VARIANT: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-genomic-variant";
const P_MED_STMT: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-medication-statement";
const P_FLAG: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-immunotherapy-flag";
const P_RT_VOL: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-radiotherapy-volume";
const P_RT_COURSE: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-radiotherapy-course-summary";
const P_SURGERY: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-surgical-procedure";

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

fn write_meta_profile<M: Mem>(m: &mut M, out: &mut Buf, profile: &[u8]) {
    out.ws(m, b"\"meta\":{\"profile\":[");
    out.wjstr(m, profile);
    out.ws(m, b"]}");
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

fn write_laterality_extension<M: Mem>(m: &mut M, out: &mut Buf, laterality: u8) {
    if let Some(lat) = LATERALITIES.get((laterality - 1) as usize) {
        out.ws(m, b"\"extension\":[{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier\",\"valueCodeableConcept\":{\"coding\":[");
        write_coding(m, out, b"http://snomed.info/sct", lat.code, lat.display);
        out.ws(m, b"]}}]");
    }
}

fn write_tnm_method<M: Mem>(m: &mut M, out: &mut Buf, st: &Staging, text: &Buf) {
    out.ws(m, b",\"method\":");
    if st.has_custom_method {
        write_codeable_concept(m, out, &st.method_cc, text);
    } else {
        out.ws(m, b"{\"coding\":[");
        write_coding(
            m,
            out,
            b"http://snomed.info/sct",
            DEFAULT_TNM_METHOD_CODE,
            DEFAULT_TNM_METHOD_DISPLAY,
        );
        out.ws(m, b"]}");
    }
}

fn write_gy_from_cgy<M: Mem>(m: &mut M, out: &mut Buf, cgy: u32) {
    let dec = Decimal { neg: false, scale: 2, mantissa: cgy as u64 };
    if dec.write_json(m, out).is_err() {
        out.oom = true;
    }
}

fn write_onc_quantity<M: Mem>(m: &mut M, out: &mut Buf, q: &OncQuantity, text: &Buf) {
    out.ws(m, b"{\"value\":");
    if q.value.write_json(m, out).is_err() {
        out.oom = true;
    }
    let comp_bytes: Option<&[u8]> = match q.comparator {
        QTY_COMP_LT => Some(b"<"),
        QTY_COMP_LE => Some(b"<="),
        QTY_COMP_GE => Some(b">="),
        QTY_COMP_GT => Some(b">"),
        _ => None,
    };
    if let Some(c) = comp_bytes {
        out.ws(m, b",\"comparator\":");
        out.wjstr(m, c);
    }
    if !q.unit.is_empty() {
        out.ws(m, b",\"unit\":");
        out.wjstr(m, text.slice_ref(q.unit));
    }
    if q.system_kind == QTY_SYS_UCUM {
        out.ws(m, b",\"system\":\"http://unitsofmeasure.org\"");
    } else if q.system_kind == QTY_SYS_CUSTOM {
        out.ws(m, b",\"system\":");
        out.wjstr(m, text.slice_ref(q.system));
    }
    if !q.code.is_empty() {
        out.ws(m, b",\"code\":");
        out.wjstr(m, text.slice_ref(q.code));
    }
    out.wb(m, b'}');
}

pub fn render_output<M: Mem>(
    m: &mut M,
    sum: &OncologySummary,
    text: &Buf,
) -> R<&'static [u8]> {
    let mut bundle_buf = Buf::new(m, 4096)?;
    render_bundle_into(m, &mut bundle_buf, sum, text);
    if bundle_buf.oom {
        return Err(limit("out of memory while rendering FHIR Bundle"));
    }
    let bundle_bytes = bundle_buf.into_slice();

    let cap = bundle_bytes.len().saturating_add(512);
    let mut out = Buf::new(m, cap)?;
    emit_card_contents_with_shl(
        m,
        &mut out,
        Some(bundle_bytes),
        text,
        if sum.shlink.present { Some(&sum.shlink) } else { None },
    )?;
    if out.oom {
        return Err(limit("out of memory while rendering card contents"));
    }
    Ok(out.into_slice())
}

fn render_bundle_into<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    sum: &OncologySummary,
    text: &Buf,
) {
    out.ws(m, b"{\"resourceType\":\"Bundle\",");
    write_meta_profile(m, out, P_BUNDLE);
    out.ws(m, b",\"type\":\"collection\",\"entry\":[");

    let mut idx = 0u32;

    // Precompute deterministic entry indices for Practitioner & Organization
    let prac_idx = if sum.practitioner.present { Some(1u32) } else { None };
    let org_idx = if sum.organization.present {
        Some(1u32 + u32::from(sum.practitioner.present))
    } else {
        None
    };

    // -----------------------------------------------------------------------
    // 1. resource:0 — Patient (Shc2OncologyMcodePatient -> mcode-cancer-patient)
    // -----------------------------------------------------------------------
    let _pat_idx = start_entry(m, out, &mut idx);
    out.ws(m, b"{\"resourceType\":\"Patient\",\"id\":\"0\",");
    write_meta_profile(m, out, P_PATIENT);
    out.ws(m, b",\"identifier\":[{\"system\":");
    out.wjstr(m, text.slice_ref(sum.patient.id_system));
    out.ws(m, b",\"value\":");
    out.wjstr(m, text.slice_ref(sum.patient.id_value));
    out.ws(m, b"}],\"name\":[{\"family\":");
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
    out.ws(m, b"]}],\"gender\":");
    let g_bytes = GENDERS.get(sum.patient.gender as usize).copied().unwrap_or(b"unknown");
    out.wjstr(m, g_bytes);
    out.ws(m, b",\"birthDate\":");
    write_date_json(m, out, sum.patient.birth_date);
    if let Some(oid) = org_idx {
        out.ws(m, b",\"managingOrganization\":");
        write_ref_obj(m, out, oid);
    }
    out.wb(m, b'}');
    end_entry(m, out);

    // -----------------------------------------------------------------------
    // 2. Optional Practitioner (Oncologist)
    // -----------------------------------------------------------------------
    if sum.practitioner.present {
        let pid = start_entry(m, out, &mut idx);
        out.ws(m, b"{\"resourceType\":\"Practitioner\",\"id\":\"");
        out.wu(m, pid as u64);
        out.ws(m, b"\",");
        write_meta_profile(m, out, P_PRACTITIONER);
        out.ws(m, b",\"name\":[{\"text\":");
        out.wjstr(m, text.slice_ref(sum.practitioner.name));
        out.ws(m, b"}]");
        if !sum.practitioner.phone.is_empty() {
            out.ws(m, b",\"telecom\":[{\"system\":\"phone\",\"value\":");
            out.wjstr(m, text.slice_ref(sum.practitioner.phone));
            out.ws(m, b"}]");
        }
        out.wb(m, b'}');
        end_entry(m, out);
    }

    // -----------------------------------------------------------------------
    // 3. Optional Organization (Cancer Center)
    // -----------------------------------------------------------------------
    if sum.organization.present {
        let oid = start_entry(m, out, &mut idx);
        out.ws(m, b"{\"resourceType\":\"Organization\",\"id\":\"");
        out.wu(m, oid as u64);
        out.ws(m, b"\",");
        write_meta_profile(m, out, P_ORGANIZATION);
        out.ws(m, b",\"name\":");
        out.wjstr(m, text.slice_ref(sum.organization.name));
        if !sum.organization.phone.is_empty() {
            out.ws(m, b",\"telecom\":[{\"system\":\"phone\",\"value\":");
            out.wjstr(m, text.slice_ref(sum.organization.phone));
            out.ws(m, b"}]");
        }
        out.wb(m, b'}');
        end_entry(m, out);
    }

    let flag_author_ref = prac_idx.or(org_idx);

    // -----------------------------------------------------------------------
    // 4. Primary Cancer Condition (mcode-primary-cancer-condition)
    // -----------------------------------------------------------------------
    let pc = &sum.primary_cancer;
    let site_spec = CANCER_SITES
        .get(pc.site as usize)
        .unwrap_or(&CANCER_SITES[SITE_OTHER_IDX as usize]);
    let primary_idx = start_entry(m, out, &mut idx);
    let stage_obs_idx = primary_idx + 1; // guaranteed when pc.staging.present

    out.ws(m, b"{\"resourceType\":\"Condition\",\"id\":\"");
    out.wu(m, primary_idx as u64);
    out.ws(m, b"\",");
    write_meta_profile(m, out, P_PRIMARY);

    if pc.has_histology_morph {
        out.ws(m, b",\"extension\":[{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-histology-morphology-behavior\",\"valueCodeableConcept\":");
        write_codeable_concept(m, out, &pc.histology_morph_cc, text);
        out.ws(m, b"}]");
    }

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

    // code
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
            write_coding(m, out, b"http://hl7.org/fhir/sid/icd-10-cm", icd10_code, b"");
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
            write_laterality_extension(m, out, pc.laterality);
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
                write_laterality_extension(m, out, pc.laterality);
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
            let lat_label: &[u8] = if pc.laterality > 0 {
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

    // Condition.recorder ONLY allows Practitioner | PractitionerRole | Patient | RelatedPerson (NOT Organization!)
    if let Some(rec) = prac_idx {
        out.ws(m, b",\"recorder\":");
        write_ref_obj(m, out, rec);
    }

    if pc.staging.present {
        let st = &pc.staging;
        if st.staging_kind == STAGING_KIND_NON_TNM {
            out.ws(m, b",\"stage\":[{\"summary\":");
            write_codeable_concept(m, out, &st.stage_group_cc, text);
            out.ws(m, b",\"assessment\":[");
            write_ref_obj(m, out, stage_obs_idx);
            out.ws(m, b"]}]");
        } else {
            let has_tnm = st.has_t || st.has_n || st.has_m;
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
                    write_tnm_suffix_text(m, out, st, text);
                    out.wb(m, b'"');
                }
                out.ws(m, b"},\"assessment\":[");
                write_ref_obj(m, out, stage_obs_idx);
                out.ws(m, b"]}]");
            } else if let Some(sg) = STAGE_GROUPS.get(st.stage_group as usize) {
                out.ws(m, b",\"stage\":[{\"summary\":{\"coding\":[");
                write_coding(m, out, b"http://snomed.info/sct", sg.code, sg.display);
                out.ws(m, b"],\"text\":\"Stage ");
                write_json_escaped_inner(m, out, sg.slug);
                write_tnm_suffix_text(m, out, st, text);
                out.ws(m, b"\"},\"assessment\":[");
                write_ref_obj(m, out, stage_obs_idx);
                out.ws(m, b"]}]");
            }
        }
    }

    out.wb(m, b'}');
    end_entry(m, out);

    // -----------------------------------------------------------------------
    // 5. Staging Observation (TNM Stage Group + hasMember[] T/N/M, OR non-TNM mcode-cancer-stage)
    // -----------------------------------------------------------------------
    if pc.staging.present && pc.staging.staging_kind == STAGING_KIND_NON_TNM {
        let st = &pc.staging;
        let sid = start_entry(m, out, &mut idx);
        out.ws(m, b"{\"resourceType\":\"Observation\",\"id\":\"");
        out.wu(m, sid as u64);
        out.ws(m, b"\",");
        write_meta_profile(m, out, P_CANCER_STAGE);
        out.ws(m, b",\"status\":\"final\",\"category\":[{\"coding\":[");
        write_coding(
            m,
            out,
            b"http://terminology.hl7.org/CodeSystem/observation-category",
            b"exam",
            b"Exam",
        );
        out.ws(m, b"]}],\"code\":");
        write_codeable_concept(m, out, &st.stage_code_cc, text);
        out.ws(m, b",\"subject\":{\"reference\":\"resource:0\"},\"focus\":[");
        write_ref_obj(m, out, primary_idx);
        out.wb(m, b']');
        if st.staging_date.is_present() {
            out.ws(m, b",\"effectiveDateTime\":");
            write_date_json(m, out, st.staging_date);
        }
        out.ws(m, b",\"valueCodeableConcept\":");
        write_codeable_concept(m, out, &st.stage_group_cc, text);
        if st.has_custom_method {
            out.ws(m, b",\"method\":");
            write_codeable_concept(m, out, &st.method_cc, text);
        }
        out.wb(m, b'}');
        end_entry(m, out);
    } else if pc.staging.present {
        let st = &pc.staging;
        let sid = start_entry(m, out, &mut idx);
        let is_path = st.staging_kind != 0;
        let (stage_sct, stage_disp, t_sct, t_disp, n_sct, n_disp, m_sct, m_disp) = if is_path {
            (
                &b"399588009"[..],
                &b"Pathologic TNM stage grouping"[..],
                &b"384625004"[..],
                &b"pT category"[..],
                &b"371494008"[..],
                &b"pN category"[..],
                &b"371497001"[..],
                &b"pM category"[..],
            )
        } else {
            (
                &b"399537006"[..],
                &b"Clinical TNM stage grouping"[..],
                &b"399504009"[..],
                &b"cT category"[..],
                &b"399534004"[..],
                &b"cN category"[..],
                &b"399387003"[..],
                &b"cM category"[..],
            )
        };

        // Precompute exact entry indices for T, N, M member Observations emitted immediately after sid
        let mut next_member = sid + 1;
        let t_idx = if st.has_t {
            let x = next_member;
            next_member += 1;
            Some(x)
        } else {
            None
        };
        let n_idx = if st.has_n {
            let x = next_member;
            next_member += 1;
            Some(x)
        } else {
            None
        };
        let m_idx = if st.has_m {
            let x = next_member;
            Some(x)
        } else {
            None
        };

        out.ws(m, b"{\"resourceType\":\"Observation\",\"id\":\"");
        out.wu(m, sid as u64);
        out.ws(m, b"\",");
        write_meta_profile(m, out, P_TNM_GROUP);
        out.ws(m, b",\"status\":\"final\",\"category\":[{\"coding\":[");
        write_coding(
            m,
            out,
            b"http://terminology.hl7.org/CodeSystem/observation-category",
            b"exam",
            b"Exam",
        );
        out.ws(m, b"]}],\"code\":{\"coding\":[");
        write_coding(m, out, b"http://snomed.info/sct", stage_sct, stage_disp);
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

        write_tnm_method(m, out, st, text);

        if t_idx.is_some() || n_idx.is_some() || m_idx.is_some() {
            out.ws(m, b",\"hasMember\":[");
            let mut first = true;
            if let Some(ti) = t_idx {
                first = false;
                write_ref_obj(m, out, ti);
            }
            if let Some(ni) = n_idx {
                if !first {
                    out.wb(m, b',');
                }
                first = false;
                write_ref_obj(m, out, ni);
            }
            if let Some(mi) = m_idx {
                if !first {
                    out.wb(m, b',');
                }
                write_ref_obj(m, out, mi);
            }
            out.wb(m, b']');
        }

        out.wb(m, b'}');
        end_entry(m, out);

        // Emit individual T / N / M category Observations (mcode-tnm-*-category)
        if st.has_t {
            write_tnm_category_obs(
                m,
                out,
                &mut idx,
                P_TNM_T,
                t_sct,
                t_disp,
                primary_idx,
                st,
                &st.t_cc,
                text,
            );
        }
        if st.has_n {
            write_tnm_category_obs(
                m,
                out,
                &mut idx,
                P_TNM_N,
                n_sct,
                n_disp,
                primary_idx,
                st,
                &st.n_cc,
                text,
            );
        }
        if st.has_m {
            write_tnm_category_obs(
                m,
                out,
                &mut idx,
                P_TNM_M,
                m_sct,
                m_disp,
                primary_idx,
                st,
                &st.m_cc,
                text,
            );
        }
    }

    // -----------------------------------------------------------------------
    // 6. Secondary / Metastatic Cancer Conditions
    // -----------------------------------------------------------------------
    for i in 0..pc.metastatic_len as usize {
        if let Some(ms) = pc.metastatic.get(i) {
            let mid = start_entry(m, out, &mut idx);
            out.ws(m, b"{\"resourceType\":\"Condition\",\"id\":\"");
            out.wu(m, mid as u64);
            out.ws(m, b"\",");
            write_meta_profile(m, out, P_SECONDARY);
            out.ws(m, b",\"extension\":[{\"url\":\"http://hl7.org/fhir/StructureDefinition/condition-related\",\"valueReference\":");
            write_ref_obj(m, out, primary_idx);
            out.ws(m, b"}],\"clinicalStatus\":{\"coding\":[");
            let sec_cs = CLINICAL_STATUSES
                .get(ms.clinical_status as usize)
                .unwrap_or(&CLINICAL_STATUSES[0]);
            write_coding(
                m,
                out,
                b"http://terminology.hl7.org/CodeSystem/condition-clinical",
                sec_cs.code,
                sec_cs.display,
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
                b"Metastatic malignant neoplasm",
            );
            let site_text = if ms.code < METASTATIC_CUSTOM_CODE {
                if let Some(spec) = METASTATIC_SITES.get(ms.code as usize) {
                    out.wb(m, b',');
                    write_coding(
                        m,
                        out,
                        b"http://hl7.org/fhir/sid/icd-10-cm",
                        spec.icd10,
                        b"",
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
    // 6b. Cancer Disease Status Observation (mcode-cancer-disease-status)
    // -----------------------------------------------------------------------
    if sum.disease_status.present {
        let ds = &sum.disease_status;
        let did = start_entry(m, out, &mut idx);
        out.ws(m, b"{\"resourceType\":\"Observation\",\"id\":\"");
        out.wu(m, did as u64);
        out.ws(m, b"\",");
        write_meta_profile(m, out, P_DISEASE_STATUS);
        if ds.evidence_types_len > 0 {
            out.ws(m, b",\"extension\":[");
            for i in 0..ds.evidence_types_len as usize {
                if i > 0 {
                    out.wb(m, b',');
                }
                if let Some(ev) = ds.evidence_types.get(i) {
                    out.ws(m, b"{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-disease-status-evidence-type\",\"valueCodeableConcept\":");
                    write_codeable_concept(m, out, ev, text);
                    out.wb(m, b'}');
                }
            }
            out.wb(m, b']');
        }
        out.ws(m, b",\"status\":\"final\",\"code\":{\"coding\":[");
        write_coding(m, out, b"http://loinc.org", b"97509-4", b"Cancer Disease Progression");
        out.ws(m, b"]},\"subject\":{\"reference\":\"resource:0\"},\"focus\":[");
        write_ref_obj(m, out, primary_idx);
        out.wb(m, b']');
        if ds.date.is_present() {
            out.ws(m, b",\"effectiveDateTime\":");
            write_date_json(m, out, ds.date);
        }
        if ds.status == DISEASE_STATUS_CC_CODE {
            out.ws(m, b",\"valueCodeableConcept\":");
            write_codeable_concept(m, out, &ds.status_cc, text);
        } else if let Some(spec) = DISEASE_STATUSES.get(ds.status as usize) {
            out.ws(m, b",\"valueCodeableConcept\":{\"coding\":[");
            write_coding(m, out, b"http://snomed.info/sct", spec.code, spec.display);
            out.ws(m, b"]}");
        }
        out.wb(m, b'}');
        end_entry(m, out);
    }

    // -----------------------------------------------------------------------
    // 7. Performance Status Observations (ECOG & Karnofsky)
    // -----------------------------------------------------------------------
    if sum.has_ecog {
        let eid = start_entry(m, out, &mut idx);
        out.ws(m, b"{\"resourceType\":\"Observation\",\"id\":\"");
        out.wu(m, eid as u64);
        out.ws(m, b"\",");
        write_meta_profile(m, out, P_ECOG);
        out.ws(m, b",\"status\":\"final\",\"category\":[{\"coding\":[");
        write_coding(
            m,
            out,
            b"http://terminology.hl7.org/CodeSystem/observation-category",
            b"exam",
            b"Exam",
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
        out.ws(m, b"\",");
        write_meta_profile(m, out, P_KPS);
        out.ws(m, b",\"status\":\"final\",\"category\":[{\"coding\":[");
        write_coding(
            m,
            out,
            b"http://terminology.hl7.org/CodeSystem/observation-category",
            b"exam",
            b"Exam",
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
        if sum.karnofsky_date.is_present() {
            out.ws(m, b",\"effectiveDateTime\":");
            write_date_json(m, out, sum.karnofsky_date);
        }
        out.ws(m, b",\"valueInteger\":");
        out.wu(m, sum.karnofsky as u64);
        out.wb(m, b'}');
        end_entry(m, out);
    }

    // -----------------------------------------------------------------------
    // 8. Biomarkers: TumorMarkerTest & GenomicVariant Observations
    // -----------------------------------------------------------------------
    for i in 0..sum.biomarkers_len as usize {
        if let Some(b) = sum.biomarkers.get(i) {
            let bid = start_entry(m, out, &mut idx);
            out.ws(m, b"{\"resourceType\":\"Observation\",\"id\":\"");
            out.wu(m, bid as u64);
            out.ws(m, b"\",");
            write_meta_profile(m, out, if b.is_variant { P_GENOMIC_VARIANT } else { P_TUMOR_MARKER });
            out.ws(m, b",\"status\":\"final\",\"category\":[{\"coding\":[");
            write_coding(
                m,
                out,
                b"http://terminology.hl7.org/CodeSystem/observation-category",
                b"laboratory",
                b"Laboratory",
            );
            out.ws(m, b"]}],\"code\":");

            if b.is_variant {
                out.ws(m, b"{\"coding\":[");
                write_coding(
                    m,
                    out,
                    b"http://loinc.org",
                    b"69548-6",
                    b"Genetic variant assessment",
                );
                let gene_label = if b.marker_code < BIOMARKER_CUSTOM_CODE {
                    BIOMARKERS
                        .get(b.marker_code as usize)
                        .map(|s| s.name)
                        .unwrap_or(b"")
                } else {
                    b.custom_cc.label(text)
                };
                if !gene_label.is_empty() {
                    out.ws(m, b"],\"text\":");
                    out.wjstr(m, gene_label);
                    out.wb(m, b'}');
                } else {
                    out.ws(m, b"]}");
                }
            } else if b.marker_code < BIOMARKER_CUSTOM_CODE {
                if let Some(spec) = BIOMARKERS.get(b.marker_code as usize) {
                    out.ws(m, b"{\"coding\":[");
                    write_coding(m, out, b"http://loinc.org", spec.loinc_code, spec.loinc_display);
                    out.ws(m, b"],\"text\":");
                    out.wjstr(m, spec.name);
                    out.wb(m, b'}');
                }
            } else {
                write_codeable_concept(m, out, &b.custom_cc, text);
            }

            out.ws(m, b",\"subject\":{\"reference\":\"resource:0\"},\"focus\":[");
            write_ref_obj(m, out, primary_idx);
            out.wb(m, b']');

            if b.test_date.is_present() {
                out.ws(m, b",\"effectiveDateTime\":");
                write_date_json(m, out, b.test_date);
            }

            if b.is_variant {
                if let Some(st) = VARIANT_STATUSES.get(b.status as usize) {
                    out.ws(m, b",\"valueCodeableConcept\":{\"coding\":[");
                    write_coding(m, out, b"http://loinc.org", st.code, st.display);
                    out.wb(m, b']');
                    if !b.status_text.is_empty() {
                        out.ws(m, b",\"text\":");
                        out.wjstr(m, text.slice_ref(b.status_text));
                    }
                    out.wb(m, b'}');
                }
            } else if b.status == BIOMARKER_STATUS_QTY_CODE {
                out.ws(m, b",\"valueQuantity\":");
                write_onc_quantity(m, out, &b.val_qty, text);
            } else if b.status == BIOMARKER_STATUS_CC_CODE {
                out.ws(m, b",\"valueCodeableConcept\":");
                write_codeable_concept(m, out, &b.status_cc, text);
            } else if let Some(st) = TUMOR_MARKER_STATUSES.get(b.status as usize) {
                out.ws(m, b",\"valueCodeableConcept\":{\"coding\":[");
                write_coding(m, out, st.system, st.code, st.display);
                out.ws(m, b"],\"text\":");
                out.wjstr(m, st.slug);
                out.wb(m, b'}');
            }

            if !b.is_variant && b.has_interpretation {
                out.ws(m, b",\"interpretation\":[");
                write_codeable_concept(m, out, &b.interpretation_cc, text);
                out.wb(m, b']');
            }

            if !b.note.is_empty() {
                out.ws(m, b",\"note\":[{\"text\":");
                out.wjstr(m, text.slice_ref(b.note));
                out.ws(m, b"}]");
            }

            if b.is_variant {
                out.ws(m, b",\"component\":[{\"code\":{\"coding\":[");
                write_coding(m, out, b"http://loinc.org", b"48018-6", b"Gene studied [ID]");
                out.ws(m, b"]},\"valueCodeableConcept\":");
                if b.marker_code < BIOMARKER_CUSTOM_CODE {
                    if let Some(spec) = BIOMARKERS.get(b.marker_code as usize) {
                        out.ws(m, b"{\"coding\":[");
                        write_coding(
                            m,
                            out,
                            b"http://www.genenames.org",
                            spec.hgnc_id,
                            spec.hgnc_symbol,
                        );
                        out.ws(m, b"],\"text\":");
                        out.wjstr(m, spec.name);
                        out.wb(m, b'}');
                    }
                } else {
                    write_codeable_concept(m, out, &b.custom_cc, text);
                }
                out.ws(m, b"}]");
            }

            out.wb(m, b'}');
            end_entry(m, out);
        }
    }

    // -----------------------------------------------------------------------
    // 9. Systemic Therapy Regimens (MedicationStatement) + Emergency irAE Flag
    // -----------------------------------------------------------------------
    for i in 0..sum.regimens_len as usize {
        if let Some(reg) = sum.regimens.get(i) {
            let rid = start_entry(m, out, &mut idx);
            let reg_label = if reg.has_med_cc {
                reg.med_cc.label(text)
            } else {
                text.slice_ref(reg.name)
            };
            out.ws(m, b"{\"resourceType\":\"MedicationStatement\",\"id\":\"");
            out.wu(m, rid as u64);
            out.ws(m, b"\",");
            write_meta_profile(m, out, P_MED_STMT);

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

            out.ws(m, b",\"medicationCodeableConcept\":");
            if reg.has_med_cc {
                write_codeable_concept(m, out, &reg.med_cc, text);
            } else {
                out.ws(m, b"{\"text\":");
                out.wjstr(m, reg_label);
                out.wb(m, b'}');
            }
            out.ws(m, b",\"subject\":{\"reference\":\"resource:0\"},\"effectivePeriod\":{\"start\":");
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
                out.ws(m, b"\",\"meta\":{\"profile\":[");
                out.wjstr(m, P_FLAG);
                out.ws(m, b"],\"tag\":[{\"system\":\"https://lab.smarthealth.cards/CodeSystem/codec-provenance\",\"code\":\"codec-derived\",\"display\":\"Synthesized by deterministic WASM codec for immune checkpoint inhibitor safety\"}]},\"status\":\"active\",\"category\":[{\"coding\":[");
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
                write_json_escaped_inner(m, out, reg_label);
                out.ws(m, b" - Evaluate for immune-related adverse events (colitis, pneumonitis, myocarditis, hepatitis, endocrinopathy); consult oncology urgently.\"},\"subject\":{\"reference\":\"resource:0\"},\"period\":{\"start\":");
                write_date_json(m, out, reg.start_date);
                if reg.end_date.is_present() {
                    out.ws(m, b",\"end\":");
                    write_date_json(m, out, reg.end_date);
                }
                out.wb(m, b'}');
                if let Some(auth) = flag_author_ref {
                    out.ws(m, b",\"author\":");
                    write_ref_obj(m, out, auth);
                }
                out.wb(m, b'}');
                end_entry(m, out);
            }
        }
    }

    // -----------------------------------------------------------------------
    // 10. Radiotherapy Volumes (BodyStructure) & Course Summaries (Procedure)
    // -----------------------------------------------------------------------
    for i in 0..sum.radiation_len as usize {
        if let Some(rad) = sum.radiation.get(i) {
            let target = text.slice_ref(rad.target_site);

            // 10a. BodyStructure (mcode-radiotherapy-volume)
            let vol_idx = start_entry(m, out, &mut idx);
            out.ws(m, b"{\"resourceType\":\"BodyStructure\",\"id\":\"");
            out.wu(m, vol_idx as u64);
            out.ws(m, b"\",");
            write_meta_profile(m, out, P_RT_VOL);
            out.ws(m, b",\"description\":");
            out.wjstr(m, target);
            out.ws(m, b",\"patient\":{\"reference\":\"resource:0\"}}");
            end_entry(m, out);

            // 10b. Procedure (mcode-radiotherapy-course-summary)
            let rid = start_entry(m, out, &mut idx);
            let is_mod_cc = rad.modality == RADIATION_MODALITY_CC_CODE;
            let mod_spec = RADIATION_MODALITIES
                .get(rad.modality as usize)
                .unwrap_or(&RADIATION_MODALITIES[0]);
            let mod_display = if is_mod_cc {
                if rad.has_technique_cc {
                    rad.technique_cc.label(text)
                } else {
                    rad.modality_cc.label(text)
                }
            } else {
                mod_spec.label
            };
            let mod_slug = if is_mod_cc {
                mod_display
            } else {
                mod_spec.slug
            };

            out.ws(m, b"{\"resourceType\":\"Procedure\",\"id\":\"");
            out.wu(m, rid as u64);
            out.ws(m, b"\",");
            write_meta_profile(m, out, P_RT_COURSE);
            out.ws(m, b",\"extension\":[{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions\",\"valueUnsignedInt\":");
            out.wu(m, rad.fractions as u64);
            out.ws(m, b"},{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume\",\"extension\":[{\"url\":\"volume\",\"valueReference\":");
            write_ref_obj(m, out, vol_idx);
            out.ws(m, b"},{\"url\":\"totalDoseDelivered\",\"valueQuantity\":{\"value\":");
            out.wu(m, rad.total_dose_cgy as u64);
            out.ws(m, b",\"unit\":\"cGy\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"cGy\"}},{\"url\":\"fractionsDelivered\",\"valueUnsignedInt\":");
            out.wu(m, rad.fractions as u64);
            out.ws(m, b"}]},{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique\",\"extension\":[{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality\",\"valueCodeableConcept\":");
            if is_mod_cc {
                write_codeable_concept(m, out, &rad.modality_cc, text);
                if rad.has_technique_cc {
                    out.ws(m, b"},{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-technique\",\"valueCodeableConcept\":");
                    write_codeable_concept(m, out, &rad.technique_cc, text);
                }
            } else {
                out.ws(m, b"{\"coding\":[");
                write_coding(m, out, mod_spec.mod_system, mod_spec.mod_code, mod_spec.mod_display);
                out.ws(m, b"]}},{\"url\":\"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-technique\",\"valueCodeableConcept\":{\"coding\":[");
                write_coding(
                    m,
                    out,
                    mod_spec.tech_system,
                    mod_spec.tech_code,
                    mod_spec.tech_display,
                );
                out.wb(m, b']');
                if !mod_spec.tech_text.is_empty() {
                    out.ws(m, b",\"text\":");
                    out.wjstr(m, mod_spec.tech_text);
                }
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
                b"1217123003",
                b"Radiotherapy course of treatment",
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
    // 11. Cancer Surgeries (mcode-cancer-related-surgical-procedure)
    // -----------------------------------------------------------------------
    for i in 0..sum.surgeries_len as usize {
        if let Some(surg) = sum.surgeries.get(i) {
            let sid = start_entry(m, out, &mut idx);
            out.ws(m, b"{\"resourceType\":\"Procedure\",\"id\":\"");
            out.wu(m, sid as u64);
            out.ws(m, b"\",");
            write_meta_profile(m, out, P_SURGERY);
            out.ws(m, b",\"status\":\"completed\",\"category\":{\"coding\":[");
            write_coding(
                m,
                out,
                b"http://snomed.info/sct",
                b"387713003",
                b"Surgical procedure",
            );
            out.ws(m, b"]},\"code\":");
            if surg.has_proc_cc {
                write_codeable_concept(m, out, &surg.proc_cc, text);
            } else {
                out.ws(m, b"{\"text\":");
                out.wjstr(m, text.slice_ref(surg.procedure));
                out.wb(m, b'}');
            }
            out.ws(m, b",\"subject\":{\"reference\":\"resource:0\"},\"performedDateTime\":");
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

fn write_tnm_suffix_text<M: Mem>(m: &mut M, out: &mut Buf, st: &Staging, text: &Buf) {
    if !st.has_t && !st.has_n && !st.has_m {
        return;
    }
    out.ws(m, b" (");
    let mut sp = false;
    if st.has_t {
        write_json_escaped_inner(m, out, st.t_cc.label(text));
        sp = true;
    }
    if st.has_n {
        if sp {
            out.wb(m, b' ');
        }
        write_json_escaped_inner(m, out, st.n_cc.label(text));
        sp = true;
    }
    if st.has_m {
        if sp {
            out.wb(m, b' ');
        }
        write_json_escaped_inner(m, out, st.m_cc.label(text));
    }
    out.wb(m, b')');
}

#[allow(clippy::too_many_arguments)]
fn write_tnm_category_obs<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    idx: &mut u32,
    profile: &[u8],
    sct_code: &[u8],
    sct_disp: &[u8],
    primary_idx: u32,
    st: &Staging,
    val_cc: &CodeableConcept,
    text: &Buf,
) {
    let cid = start_entry(m, out, idx);
    out.ws(m, b"{\"resourceType\":\"Observation\",\"id\":\"");
    out.wu(m, cid as u64);
    out.ws(m, b"\",");
    write_meta_profile(m, out, profile);
    out.ws(m, b",\"status\":\"final\",\"category\":[{\"coding\":[");
    write_coding(
        m,
        out,
        b"http://terminology.hl7.org/CodeSystem/observation-category",
        b"exam",
        b"Exam",
    );
    out.ws(m, b"]}],\"code\":{\"coding\":[");
    write_coding(m, out, b"http://snomed.info/sct", sct_code, sct_disp);
    out.ws(m, b"]},\"subject\":{\"reference\":\"resource:0\"},\"focus\":[");
    write_ref_obj(m, out, primary_idx);
    out.wb(m, b']');
    if st.staging_date.is_present() {
        out.ws(m, b",\"effectiveDateTime\":");
        write_date_json(m, out, st.staging_date);
    }
    out.ws(m, b",\"valueCodeableConcept\":");
    write_codeable_concept(m, out, val_cc, text);
    write_tnm_method(m, out, st, text);
    out.wb(m, b'}');
    end_entry(m, out);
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
