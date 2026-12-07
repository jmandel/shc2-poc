//! Deterministic HL7 FHIR R4 Document Bundle (SHC2 ADI/POLST Closed Profiles derived from
//! HL7 PACIO ADI 2.0.0-ballot, US Core 8.0.0, & National POLST) JSON emitter.
//!
//! Canonical CODEC-ABI v0.2 card contents output shapes:
//! - Without `shlink` -> `{"bundle":{...}}`
//! - With `shlink`    -> `{"bundle":{...},"shlink":{...}}`

use crate::model::*;
use crate::sha256::format_uuid_v5;
use shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl;
use shc2_codec_kit::{limit, Av, Buf, Mem, R};

const SHC2_PROFILE_PREFIX: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/";
const PREF_OBS_CATEGORY_JSON: &[u8] = b",\"category\":[{\"coding\":[{\"system\":\"http://hl7.org/fhir/us/pacio-adi/CodeSystem/ADIPreferenceCategoryCS\",\"code\":\"care-experience-preference\",\"display\":\"Care experience preference\"},{\"system\":\"http://loinc.org\",\"code\":\"81337-8\",\"display\":\"Patient Goals, preferences, and priorities upon death\"}]}]";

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

fn cc_summary<'a>(pool: &'a Buf, codings: &Av<Coding>, cc: CustomCc) -> &'a [u8] {
    if cc.has_text {
        return pool.slice_ref(cc.text);
    }
    if cc.coding_len > 0 {
        let c = codings.get(cc.coding_start as usize);
        if c.has_display {
            return pool.slice_ref(c.display);
        }
        if c.has_code {
            return pool.slice_ref(c.code);
        }
        if c.has_system {
            return pool.slice_ref(c.system);
        }
    }
    b"Custom"
}

#[inline(never)]
fn write_custom_cc<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    pool: &Buf,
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
                out.wjstr(m, pool.slice_ref(c.system));
                cf = true;
            }
            if c.has_code {
                if cf {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"code\":");
                out.wjstr(m, pool.slice_ref(c.code));
                cf = true;
            }
            if c.has_display {
                if cf {
                    out.wb(m, b',');
                }
                out.ws(m, b"\"display\":");
                out.wjstr(m, pool.slice_ref(c.display));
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
        out.wjstr(m, pool.slice_ref(cc.text));
    }
    out.wb(m, b'}');
}

fn write_precondition_ext<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    pool: &Buf,
    codings: &Av<Coding>,
    cc: CustomCc,
) {
    out.ws(m, b",\"extension\":[{\"url\":\"");
    out.ws(m, PACIO_ENCLOSED_PRECONDITION_EXT.as_bytes());
    out.ws(m, b"\",\"valueCodeableConcept\":");
    write_custom_cc(m, out, pool, codings, cc);
    out.ws(m, b"}]");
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

fn write_section_refs<M: Mem>(m: &mut M, out: &mut Buf, ids: &[u32]) {
    out.ws(m, b"</ul></div>\"},\"entry\":[");
    for (i, &id) in ids.iter().enumerate() {
        if i > 0 {
            out.wb(m, b',');
        }
        out.ws(m, b"{\"reference\":\"resource:");
        out.wu(m, id as u64);
        out.ws(m, b"\"}");
    }
    out.ws(m, b"]}");
}

fn write_date_quoted<M: Mem>(m: &mut M, out: &mut Buf, days: u32) {
    out.wb(m, b'"');
    write_iso_date(m, out, days);
    out.wb(m, b'"');
}

fn write_instant_quoted<M: Mem>(m: &mut M, out: &mut Buf, days: u32) {
    out.wb(m, b'"');
    write_iso_date(m, out, days);
    out.ws(m, b"T00:00:00Z\"");
}

fn rel_coding(rel: u8) -> (&'static [u8], &'static [u8], &'static [u8]) {
    const V3_ROLE: &[u8] = b"http://terminology.hl7.org/CodeSystem/v3-RoleCode";
    const V3_NULL: &[u8] = b"http://terminology.hl7.org/CodeSystem/v3-NullFlavor";
    match rel {
        REL_SPOUSE => (V3_ROLE, b"SPS", b"spouse"),
        REL_CHILD => (V3_ROLE, b"CHILD", b"child"),
        REL_PARENT => (V3_ROLE, b"PRN", b"parent"),
        REL_SIBLING => (V3_ROLE, b"SIB", b"sibling"),
        REL_DOMESTIC_PARTNER => (V3_ROLE, b"DOMPART", b"domestic partner"),
        REL_FRIEND => (V3_ROLE, b"FRND", b"unrelated friend"),
        REL_ATTORNEY => (V3_ROLE, b"POWATT", b"power of attorney"),
        REL_GUARDIAN => (V3_ROLE, b"GUARD", b"guardian"),
        _ => (V3_NULL, b"OTH", b"other"),
    }
}

fn scope_label(scope: u8) -> &'static [u8] {
    match scope {
        SCOPE_FULL => b"Full healthcare authority",
        SCOPE_EOL => b"End-of-life decisions only",
        _ => b"Full healthcare including mental health",
    }
}

fn cpr_label(cpr: u8) -> (&'static [u8], &'static [u8], &'static [u8]) {
    match cpr {
        CPR_ATTEMPT => (
            b"304252001",
            b"For resuscitation",
            b"Attempt Resuscitation / CPR (Full Code)",
        ),
        _ => (
            b"304253006",
            b"Not for resuscitation",
            b"Do Not Attempt Resuscitation (DNR)",
        ),
    }
}

fn interv_info(
    v: u8,
) -> (
    &'static [u8],
    &'static [u8],
    Option<(&'static [u8], &'static [u8])>,
    &'static [u8],
) {
    match v {
        INTERV_FULL => (
            b"LA33473-2",
            b"Full treatments",
            Some((b"304252001", b"For resuscitation")),
            b"Full treatment",
        ),
        INTERV_SELECTIVE => (
            b"LA33474-0",
            b"Selective treatments",
            None,
            b"Selective treatment",
        ),
        _ => (
            b"LA33475-7",
            b"Comfort-focused treatments",
            Some((b"133918004", b"Comfort measures")),
            b"Comfort-focused treatment",
        ),
    }
}

fn intubation_detail(v: u8) -> (&'static [u8], &'static [u8], bool) {
    match v {
        INTUB_ALLOWED => (b"allowed", b"Intubation: Allowed", false),
        INTUB_TRIAL => (b"trial-only", b"Intubation: Trial only", false),
        _ => (b"do-not-intubate", b"Intubation: Do not intubate", true),
    }
}

fn nutrition_detail(v: u8) -> (&'static [u8], &'static [u8], bool) {
    match v {
        NUTR_LONG_TERM => (b"long-term", b"Artificial nutrition: Long-term", false),
        NUTR_TRIAL => (b"trial-only", b"Artificial nutrition: Trial only", false),
        _ => (b"none", b"Artificial nutrition: None", true),
    }
}

fn iv_detail(v: u8) -> (&'static [u8], &'static [u8], bool) {
    match v {
        IV_ALLOWED => (b"allowed", b"IV fluids: Allowed", false),
        IV_COMFORT => (b"comfort-only", b"IV fluids: Comfort only", false),
        _ => (b"none", b"IV fluids: None", true),
    }
}

fn abx_detail(v: u8) -> (&'static [u8], &'static [u8], bool) {
    match v {
        ABX_FULL => (b"full", b"Antibiotics: Full", false),
        ABX_COMFORT => (b"comfort-only", b"Antibiotics: Comfort only", false),
        _ => (b"none", b"Antibiotics: None", true),
    }
}

fn xfer_detail(v: u8) -> (&'static [u8], &'static [u8], bool) {
    match v {
        XFER_IF_NEEDED => (b"transfer-if-needed", b"Hospital transfer: Transfer if needed", false),
        XFER_COMFORT => (b"comfort-only-transfer", b"Hospital transfer: Comfort-only transfer", false),
        _ => (b"do-not-transfer", b"Hospital transfer: Do not transfer", true),
    }
}

fn intent_str(is_directive: bool) -> &'static [u8] {
    if is_directive { b"directive" } else { b"order" }
}

#[allow(clippy::too_many_arguments)]
fn emit_order_sr<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    id: u32,
    is_directive: bool,
    extra_loinc: Option<(&[u8], &[u8])>,
    snomed_code: &[u8],
    snomed_disp: &[u8],
    code_text: &[u8],
    detail_code: Option<&[u8]>,
    do_not_perform: bool,
    effective_days: u32,
    practitioner_id: Option<u32>,
) {
    write_entry_head(m, out, b"ServiceRequest", id, b"shc2-adi-polst-order");
    out.ws(m, b",\"status\":\"active\",\"intent\":\"");
    out.ws(m, intent_str(is_directive));
    out.ws(m, b"\",\"category\":[{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"93037-0\",\"display\":\"Portable Medical Order Form\"}");
    if let Some((lc, ld)) = extra_loinc {
        out.ws(m, b",{\"system\":\"http://loinc.org\",\"code\":\"");
        out.ws(m, lc);
        out.ws(m, b"\",\"display\":\"");
        out.ws(m, ld);
        out.ws(m, b"\"}");
    }
    out.ws(m, b"]}],\"code\":{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"");
    out.ws(m, snomed_code);
    out.ws(m, b"\",\"display\":\"");
    out.ws(m, snomed_disp);
    out.ws(m, b"\"}],\"text\":");
    out.wjstr(m, code_text);
    out.wb(m, b'}');
    if let Some(det) = detail_code {
        out.ws(m, b",\"orderDetail\":[{\"text\":");
        out.wjstr(m, det);
        out.ws(m, b"}]");
    }
    if do_not_perform {
        out.ws(m, b",\"doNotPerform\":true");
    } else {
        out.ws(m, b",\"doNotPerform\":false");
    }
    out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"},\"authoredOn\":");
    write_date_quoted(m, out, effective_days);
    if let Some(pid) = practitioner_id {
        out.ws(m, b",\"requester\":{\"reference\":\"resource:");
        out.wu(m, pid as u64);
        out.ws(m, b"\"}");
    }
    out.ws(m, b"}}");
}

#[allow(clippy::too_many_arguments)]
fn emit_custom_detail_order_sr<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    model: &AdiPolstModel,
    id: u32,
    is_directive: bool,
    extra_loinc: Option<(&[u8], &[u8])>,
    snomed_code: &[u8],
    snomed_disp: &[u8],
    label_prefix: &[u8],
    cc: CustomCc,
    practitioner_id: Option<u32>,
) {
    write_entry_head(m, out, b"ServiceRequest", id, b"shc2-adi-polst-order");
    out.ws(m, b",\"status\":\"active\",\"intent\":\"");
    out.ws(m, intent_str(is_directive));
    out.ws(m, b"\",\"category\":[{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"93037-0\",\"display\":\"Portable Medical Order Form\"}");
    if let Some((lc, ld)) = extra_loinc {
        out.ws(m, b",{\"system\":\"http://loinc.org\",\"code\":\"");
        out.ws(m, lc);
        out.ws(m, b"\",\"display\":\"");
        out.ws(m, ld);
        out.ws(m, b"\"}");
    }
    out.ws(m, b"]}],\"code\":{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"");
    out.ws(m, snomed_code);
    out.ws(m, b"\",\"display\":\"");
    out.ws(m, snomed_disp);
    out.ws(m, b"\"}],\"text\":\"");
    out.ws(m, label_prefix);
    write_jstr_inner(m, out, cc_summary(&model.pool, &model.codings, cc));
    out.ws(m, b"\"},\"orderDetail\":[");
    write_custom_cc(m, out, &model.pool, &model.codings, cc);
    out.ws(m, b"],\"subject\":{\"reference\":\"resource:1\"},\"authoredOn\":");
    write_date_quoted(m, out, model.effective_days);
    if let Some(pid) = practitioner_id {
        out.ws(m, b",\"requester\":{\"reference\":\"resource:");
        out.wu(m, pid as u64);
        out.ws(m, b"\"}");
    }
    out.ws(m, b"}}");
}

fn emit_bundle<M: Mem>(m: &mut M, out: &mut Buf, model: &AdiPolstModel, payload_digest: &[u8; 32]) -> R<()> {
    let mut next_id: u32 = 2;

    let proxy_id0 = next_id;
    let nproxies = model.nproxies as usize;
    next_id += nproxies as u32;

    let consent_id = next_id;
    next_id += 1;

    let mut order_ids = [0u32; 7];
    let mut n_orders = 0usize;
    if model.orders.present {
        let mut push_oid = |id: u32| {
            if let Some(slot) = order_ids.get_mut(n_orders) {
                *slot = id;
            }
            n_orders += 1;
        };
        if model.orders.has_cpr {
            push_oid(next_id);
            next_id += 1;
        }
        if model.orders.has_medical_interventions {
            push_oid(next_id);
            next_id += 1;
        }
        if model.orders.intubation != INTUB_NONE {
            push_oid(next_id);
            next_id += 1;
        }
        if model.orders.artificial_nutrition != NUTR_UNSET {
            push_oid(next_id);
            next_id += 1;
        }
        if model.orders.iv_fluids != IV_UNSET {
            push_oid(next_id);
            next_id += 1;
        }
        if model.orders.antibiotics != ABX_UNSET {
            push_oid(next_id);
            next_id += 1;
        }
        if model.orders.hospital_transfer != XFER_UNSET {
            push_oid(next_id);
            next_id += 1;
        }
    }

    let mut pref_ids = [0u32; 5];
    let mut n_prefs = 0usize;
    if model.preferences.present {
        let mut push_pid = |id: u32| {
            if let Some(slot) = pref_ids.get_mut(n_prefs) {
                *slot = id;
            }
            n_prefs += 1;
        };
        if model.preferences.organ_donation != ORGAN_UNSPECIFIED {
            push_pid(next_id);
            next_id += 1;
        }
        if model.preferences.autopsy != AUTOPSY_UNSPECIFIED {
            push_pid(next_id);
            next_id += 1;
        }
        if model.preferences.preferred_place != PLACE_NO_PREF {
            push_pid(next_id);
            next_id += 1;
        }
        if model.preferences.has_religious_note {
            push_pid(next_id);
            next_id += 1;
        }
        if model.preferences.has_what_matters {
            push_pid(next_id);
            next_id += 1;
        }
    }

    let practitioner_id: Option<u32> = if model.attestation.present && model.attestation.has_clinician_identity() {
        let id = next_id;
        next_id += 1;
        Some(id)
    } else {
        None
    };

    let provenance_id: Option<u32> = if model.attestation.present {
        let id = next_id;
        Some(id)
    } else {
        None
    };

    // Bundle wrapper (with closed profile, bdl-9 identifier, and bdl-10 timestamp)
    out.ws(m, b"{\"resourceType\":\"Bundle\",\"meta\":{\"profile\":[\"");
    out.ws(m, SHC2_PROFILE_PREFIX);
    out.ws(m, b"shc2-adi-polst-bundle\"]},\"identifier\":{");
    if model.has_bundle_identifier {
        out.ws(m, b"\"system\":");
        out.wjstr(m, model.pool.slice_ref(model.bundle_identifier_system));
        out.ws(m, b",\"value\":");
        out.wjstr(m, model.pool.slice_ref(model.bundle_identifier_value));
    } else {
        let uuid = format_uuid_v5(payload_digest);
        out.ws(m, b"\"system\":\"urn:ietf:rfc:3986\",\"value\":\"urn:uuid:");
        out.ws(m, &uuid);
        out.wb(m, b'"');
    }
    out.ws(m, b"},\"type\":\"document\",\"timestamp\":");
    if model.has_bundle_timestamp {
        out.wjstr(m, model.pool.slice_ref(model.bundle_timestamp));
    } else {
        write_instant_quoted(m, out, model.effective_days);
    }

    // Entry 0: Composition (resource:0)
    out.ws(m, b",\"entry\":[{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Composition\",\"id\":\"0\",\"meta\":{\"profile\":[\"");
    out.ws(m, SHC2_PROFILE_PREFIX);
    out.ws(m, b"shc2-adi-polst-composition\"]}");
    if let Some(rev_code) = revoke_status_str(model.revoke_status) {
        out.ws(m, b",\"extension\":[{\"url\":\"");
        out.ws(m, PACIO_REVOKE_STATUS_EXT.as_bytes());
        out.ws(m, b"\",\"valueCode\":\"");
        out.ws(m, rev_code);
        out.ws(m, b"\"}]");
    }
    out.ws(m, b",\"status\":\"final\",\"type\":");
    match model.document_type {
        DOC_POLST => {
            out.ws(m, b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"100821-8\",\"display\":\"National POLST form: portable medical order panel\"}]}");
        }
        DOC_ADVANCE_DIRECTIVE => {
            out.ws(m, b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"42348-3\",\"display\":\"Advance Healthcare Directives\"}]}");
        }
        DOC_COMBINED => {
            out.ws(m, b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"100821-8\",\"display\":\"National POLST form: portable medical order panel\"},{\"system\":\"http://loinc.org\",\"code\":\"42348-3\",\"display\":\"Advance Healthcare Directives\"}],\"text\":\"Advance Directive and Portable Medical Orders (POLST)\"}");
        }
        _ => {
            write_custom_cc(m, out, &model.pool, &model.codings, model.document_type_cc);
        }
    }
    out.ws(m, b",\"category\":[{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"42348-3\",\"display\":\"Advance Healthcare Directives\"}]}],\"subject\":{\"reference\":\"resource:1\"},\"date\":");
    write_instant_quoted(m, out, model.effective_days);
    out.ws(m, b",\"author\":[{\"reference\":\"resource:");
    if let Some(pid) = practitioner_id {
        out.wu(m, pid as u64);
    } else {
        out.wb(m, b'1');
    }
    out.ws(m, b"\"}],\"title\":");
    match model.document_type {
        DOC_POLST => out.ws(m, b"\"Portable Medical Orders (POLST)\""),
        DOC_ADVANCE_DIRECTIVE => out.ws(m, b"\"Advance Healthcare Directive\""),
        DOC_COMBINED => out.ws(m, b"\"Advance Healthcare Directive and Portable Medical Orders (POLST)\""),
        _ => out.wjstr(m, cc_summary(&model.pool, &model.codings, model.document_type_cc)),
    }

    // Optional Composition.attester
    let has_pat_att = model.attestation.present && model.attestation.has_patient_signed;
    let has_clin_att = model.attestation.present && model.attestation.has_clinician_signed && practitioner_id.is_some();
    if has_pat_att || has_clin_att {
        out.ws(m, b",\"attester\":[");
        let mut att_comma = false;
        if has_pat_att {
            out.ws(m, b"{\"mode\":\"personal\",\"time\":");
            write_instant_quoted(m, out, model.attestation.patient_signed_days);
            out.ws(m, b",\"party\":{\"reference\":\"resource:1\"}}");
            att_comma = true;
        }
        if has_clin_att {
            if let Some(pid) = practitioner_id {
                if att_comma {
                    out.wb(m, b',');
                }
                out.ws(m, b"{\"mode\":\"professional\",\"time\":");
                write_instant_quoted(m, out, model.attestation.clinician_signed_days);
                out.ws(m, b",\"party\":{\"reference\":\"resource:");
                out.wu(m, pid as u64);
                out.ws(m, b"\"}}");
            }
        }
        out.wb(m, b']');
    }

    // Composition.section[]
    out.ws(m, b",\"section\":[");
    let mut sec_comma = false;

    // Section 1: Portable Medical Orders (LOINC 93037-0)
    if model.orders.present {
        write_section_header(
            m,
            out,
            b"Portable Medical Orders",
            b"93037-0",
            b"Portable Medical Order Form",
        );
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        if model.orders.has_cpr {
            out.ws(m, b"<li>CPR: ");
            if model.orders.cpr == CPR_CUSTOM {
                if model.orders.cpr_dnp == DNP_TRUE {
                    out.ws(m, b"Do Not Perform: ");
                }
                out.wjxml(m, cc_summary(&model.pool, &model.codings, model.orders.cpr_cc));
            } else {
                let (_, _, cpr_txt) = cpr_label(model.orders.cpr);
                out.wjxml(m, cpr_txt);
            }
            out.ws(m, b"</li>");
        }
        if model.orders.has_medical_interventions {
            out.ws(m, b"<li>Medical interventions: ");
            if model.orders.medical_interventions == INTERV_CUSTOM {
                out.wjxml(
                    m,
                    cc_summary(&model.pool, &model.codings, model.orders.medical_interventions_cc),
                );
            } else {
                let (_, _, _, int_txt) = interv_info(model.orders.medical_interventions);
                out.wjxml(m, int_txt);
            }
            out.ws(m, b"</li>");
        }
        if model.orders.intubation != INTUB_NONE {
            out.ws(m, b"<li>");
            if model.orders.intubation == INTUB_CUSTOM {
                out.ws(m, b"Intubation: ");
                out.wjxml(m, cc_summary(&model.pool, &model.codings, model.orders.intubation_cc));
            } else {
                let (_, lbl, _) = intubation_detail(model.orders.intubation);
                out.wjxml(m, lbl);
            }
            out.ws(m, b"</li>");
        }
        if model.orders.artificial_nutrition != NUTR_UNSET {
            out.ws(m, b"<li>");
            if model.orders.artificial_nutrition == NUTR_CUSTOM {
                out.ws(m, b"Artificial nutrition: ");
                out.wjxml(
                    m,
                    cc_summary(&model.pool, &model.codings, model.orders.artificial_nutrition_cc),
                );
            } else {
                let (_, lbl, _) = nutrition_detail(model.orders.artificial_nutrition);
                out.wjxml(m, lbl);
            }
            out.ws(m, b"</li>");
        }
        if model.orders.iv_fluids != IV_UNSET {
            out.ws(m, b"<li>");
            if model.orders.iv_fluids == IV_CUSTOM {
                out.ws(m, b"IV fluids: ");
                out.wjxml(m, cc_summary(&model.pool, &model.codings, model.orders.iv_fluids_cc));
            } else {
                let (_, lbl, _) = iv_detail(model.orders.iv_fluids);
                out.wjxml(m, lbl);
            }
            out.ws(m, b"</li>");
        }
        if model.orders.antibiotics != ABX_UNSET {
            out.ws(m, b"<li>");
            if model.orders.antibiotics == ABX_CUSTOM {
                out.ws(m, b"Antibiotics: ");
                out.wjxml(m, cc_summary(&model.pool, &model.codings, model.orders.antibiotics_cc));
            } else {
                let (_, lbl, _) = abx_detail(model.orders.antibiotics);
                out.wjxml(m, lbl);
            }
            out.ws(m, b"</li>");
        }
        if model.orders.hospital_transfer != XFER_UNSET {
            out.ws(m, b"<li>");
            if model.orders.hospital_transfer == XFER_CUSTOM {
                out.ws(m, b"Hospital transfer: ");
                out.wjxml(
                    m,
                    cc_summary(&model.pool, &model.codings, model.orders.hospital_transfer_cc),
                );
            } else {
                let (_, lbl, _) = xfer_detail(model.orders.hospital_transfer);
                out.wjxml(m, lbl);
            }
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, order_ids.get(..n_orders).unwrap_or(&[]));
        sec_comma = true;
    }

    // Section 2: Healthcare Agents (LOINC 81335-2)
    if nproxies > 0 {
        if sec_comma {
            out.wb(m, b',');
        }
        write_section_header(m, out, b"Healthcare Agents", b"81335-2", b"Patient Healthcare agent");
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        let mut pids = [0u32; MAX_PROXIES];
        for i in 0..nproxies {
            if let Some(pr) = model.proxies.get(i) {
                out.ws(m, b"<li>Priority ");
                out.wu(m, (i + 1) as u64);
                out.ws(m, b": ");
                out.wjxml(m, model.pool.slice_ref(pr.name));
                out.ws(m, b" (");
                if pr.relationship == REL_CUSTOM {
                    out.wjxml(m, cc_summary(&model.pool, &model.codings, pr.relationship_cc));
                } else {
                    let (_, _, rel_disp) = rel_coding(pr.relationship);
                    out.wjxml(m, rel_disp);
                }
                out.ws(m, b", ");
                if pr.has_phone {
                    out.wjxml(m, model.pool.slice_ref(pr.phone));
                } else {
                    out.wjxml(m, model.pool.slice_ref(pr.email));
                }
                out.ws(m, b")</li>");
            }
            if let Some(slot) = pids.get_mut(i) {
                *slot = proxy_id0 + i as u32;
            }
        }
        write_section_refs(m, out, pids.get(..nproxies).unwrap_or(&[]));
        sec_comma = true;
    }

    // Section 3: Care Experience Preferences and Goals (LOINC 81337-8)
    if model.preferences.present {
        if sec_comma {
            out.wb(m, b',');
        }
        write_section_header(
            m,
            out,
            b"Care Experience Preferences and Goals",
            b"81337-8",
            b"Patient Goals, preferences, and priorities upon death",
        );
        out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul>");
        if model.preferences.organ_donation != ORGAN_UNSPECIFIED {
            out.ws(m, b"<li>Organ donation: ");
            match model.preferences.organ_donation {
                ORGAN_YES_ANY => out.ws(m, b"Yes (any)"),
                ORGAN_YES_SPECIFIED => out.ws(m, b"Yes (specified)"),
                ORGAN_NO => out.ws(m, b"No"),
                _ => out.wjxml(
                    m,
                    cc_summary(&model.pool, &model.codings, model.preferences.organ_donation_cc),
                ),
            }
            out.ws(m, b"</li>");
        }
        if model.preferences.autopsy != AUTOPSY_UNSPECIFIED {
            out.ws(m, b"<li>Autopsy: ");
            match model.preferences.autopsy {
                AUTOPSY_ALLOWED => out.ws(m, b"Allowed"),
                AUTOPSY_NOT_WANTED => out.ws(m, b"Not wanted"),
                _ => out.wjxml(
                    m,
                    cc_summary(&model.pool, &model.codings, model.preferences.autopsy_cc),
                ),
            }
            out.ws(m, b"</li>");
        }
        if model.preferences.preferred_place != PLACE_NO_PREF {
            out.ws(m, b"<li>Preferred place of care: ");
            match model.preferences.preferred_place {
                PLACE_HOME => out.ws(m, b"Home"),
                PLACE_HOSPICE => out.ws(m, b"Hospice"),
                PLACE_HOSPITAL => out.ws(m, b"Hospital"),
                _ => out.wjxml(
                    m,
                    cc_summary(&model.pool, &model.codings, model.preferences.preferred_place_cc),
                ),
            }
            out.ws(m, b"</li>");
        }
        if model.preferences.has_religious_note {
            out.ws(m, b"<li>Religious/cultural note: ");
            out.wjxml(m, model.pool.slice_ref(model.preferences.religious_note));
            out.ws(m, b"</li>");
        }
        if model.preferences.has_what_matters {
            out.ws(m, b"<li>What matters most: ");
            out.wjxml(m, model.pool.slice_ref(model.preferences.what_matters));
            out.ws(m, b"</li>");
        }
        write_section_refs(m, out, pref_ids.get(..n_prefs).unwrap_or(&[]));
        sec_comma = true;
    }

    // Section 4: Advance Directive Consent and Authority (LOINC 42348-3, always present)
    if sec_comma {
        out.wb(m, b',');
    }
    write_section_header(
        m,
        out,
        b"Advance Directive Consent and Authority",
        b"42348-3",
        b"Advance Healthcare Directives",
    );
    out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\"><ul><li>Effective ");
    write_iso_date(m, out, model.effective_days);
    if model.has_review_date {
        out.ws(m, b"; review ");
        write_iso_date(m, out, model.review_days);
    }
    if model.has_jurisdiction {
        out.ws(m, b" (");
        out.wjxml(m, model.pool.slice_ref(model.jurisdiction));
        out.wb(m, b')');
    }
    out.ws(m, b"</li>");
    if let Some(prov_id) = provenance_id {
        let auth_refs = [consent_id, prov_id];
        write_section_refs(m, out, &auth_refs);
    } else {
        let auth_refs = [consent_id];
        write_section_refs(m, out, &auth_refs);
    }

    out.ws(m, b"]}}");

    // Entry 1: Patient (resource:1 — US Core 8.0.0 Patient)
    write_entry_head(m, out, b"Patient", 1, b"shc2-adi-polst-patient");
    out.ws(m, b",\"identifier\":[{");
    if model.patient.has_identifier {
        out.ws(m, b"\"system\":");
        out.wjstr(m, model.pool.slice_ref(model.patient.identifier_system));
        out.ws(m, b",\"value\":");
        out.wjstr(m, model.pool.slice_ref(model.patient.identifier_value));
    } else {
        let pat_uuid = patient_default_uuid(m, &model.pool, &model.patient)?;
        out.ws(m, b"\"system\":\"urn:ietf:rfc:3986\",\"value\":\"urn:uuid:");
        out.ws(m, &pat_uuid);
        out.wb(m, b'"');
    }
    out.ws(m, b"}],\"name\":[{\"family\":");
    out.wjstr(m, model.pool.slice_ref(model.patient.family));
    out.ws(m, b",\"given\":[");
    for i in 0..model.patient.ngiven as usize {
        if i > 0 {
            out.wb(m, b',');
        }
        if let Some(&g) = model.patient.given.get(i) {
            out.wjstr(m, model.pool.slice_ref(g));
        }
    }
    out.ws(m, b"]}]");
    if model.patient.gender != GENDER_NONE {
        out.ws(m, b",\"gender\":\"");
        match model.patient.gender {
            GENDER_MALE => out.ws(m, b"male"),
            GENDER_FEMALE => out.ws(m, b"female"),
            GENDER_OTHER => out.ws(m, b"other"),
            _ => out.ws(m, b"unknown"),
        }
        out.wb(m, b'"');
    }
    out.ws(m, b",\"birthDate\":");
    write_date_quoted(m, out, model.patient.birth_days);
    if model.patient.has_address {
        out.ws(m, b",\"address\":[{\"text\":");
        out.wjstr(m, model.pool.slice_ref(model.patient.address_city_state));
        out.ws(m, b"}]");
    }
    out.ws(m, b"}}");

    // RelatedPerson entries (proxies — PACIO ADI-HealthcareAgentParticipant, Rule A optional phone)
    for i in 0..nproxies {
        if let Some(pr) = model.proxies.get(i) {
            let pid = proxy_id0 + i as u32;
            write_entry_head(m, out, b"RelatedPerson", pid, b"shc2-adi-polst-proxy");
            out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\">Priority ");
            out.wu(m, (i + 1) as u64);
            out.ws(m, b": ");
            out.wjxml(m, model.pool.slice_ref(pr.name));
            out.ws(m, b"</div>\"},\"active\":true,\"patient\":{\"reference\":\"resource:1\"},\"relationship\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v3-RoleCode\",\"code\":\"HPOWATT\",\"display\":\"healthcare power of attorney\"}],\"text\":\"Priority ");
            out.wu(m, (i + 1) as u64);
            out.ws(m, b": ");
            if pr.scope == SCOPE_CUSTOM {
                write_jstr_inner(m, out, cc_summary(&model.pool, &model.codings, pr.scope_cc));
            } else {
                out.ws(m, scope_label(pr.scope));
            }
            out.ws(m, b"\"},");
            if pr.relationship == REL_CUSTOM {
                write_custom_cc(m, out, &model.pool, &model.codings, pr.relationship_cc);
            } else {
                out.ws(m, b"{\"coding\":[{\"system\":\"");
                let (rsys, rcode, rdisp) = rel_coding(pr.relationship);
                out.ws(m, rsys);
                out.ws(m, b"\",\"code\":\"");
                out.ws(m, rcode);
                out.ws(m, b"\",\"display\":\"");
                out.ws(m, rdisp);
                out.ws(m, b"\"}]}");
            }
            out.ws(m, b"],\"name\":[{\"text\":");
            out.wjstr(m, model.pool.slice_ref(pr.name));
            out.ws(m, b"}],\"telecom\":[");
            let mut t_comma = false;
            if pr.has_phone {
                out.ws(m, b"{\"system\":\"phone\",\"value\":");
                out.wjstr(m, model.pool.slice_ref(pr.phone));
                out.ws(m, b",\"use\":\"mobile\",\"rank\":1}");
                t_comma = true;
            }
            if pr.has_alt_phone {
                if t_comma {
                    out.wb(m, b',');
                }
                out.ws(m, b"{\"system\":\"phone\",\"value\":");
                out.wjstr(m, model.pool.slice_ref(pr.alt_phone));
                out.ws(m, b",\"use\":\"home\",\"rank\":2}");
                t_comma = true;
            }
            if pr.has_email {
                if t_comma {
                    out.wb(m, b',');
                }
                out.ws(m, b"{\"system\":\"email\",\"value\":");
                out.wjstr(m, model.pool.slice_ref(pr.email));
                out.wb(m, b'}');
            }
            out.ws(m, b"]}}");
        }
    }

    // Consent entry (always emits policyRule to satisfy FHIR R4 ppc-1)
    write_entry_head(m, out, b"Consent", consent_id, b"shc2-adi-polst-consent");
    out.ws(m, b",\"status\":\"active\",\"scope\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/consentscope\",\"code\":\"adr\",\"display\":\"Advanced Care Directive\"}]},\"category\":[{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"42348-3\",\"display\":\"Advance Healthcare Directives\"}");
    if model.document_type == DOC_POLST || model.document_type == DOC_COMBINED {
        out.ws(m, b",{\"system\":\"http://loinc.org\",\"code\":\"100821-8\",\"display\":\"National POLST form: portable medical order panel\"}");
    }
    out.ws(m, b"]}");
    if model.document_type == DOC_CUSTOM {
        out.wb(m, b',');
        write_custom_cc(m, out, &model.pool, &model.codings, model.document_type_cc);
    }
    out.ws(m, b"],\"patient\":{\"reference\":\"resource:1\"},\"dateTime\":");
    write_date_quoted(m, out, model.effective_days);
    if model.attestation.present && model.attestation.has_patient_signed {
        out.ws(m, b",\"performer\":[{\"reference\":\"resource:1\"}]");
    }
    out.ws(m, b",\"policyRule\":{\"text\":");
    if model.has_jurisdiction {
        out.wjstr(m, model.pool.slice_ref(model.jurisdiction));
    } else {
        out.wjstr(m, UNSPECIFIED_JURISDICTION.as_bytes());
    }
    out.ws(m, b"},\"provision\":{\"type\":\"permit\",\"period\":{\"start\":");
    write_date_quoted(m, out, model.effective_days);
    if model.has_review_date {
        out.ws(m, b",\"end\":");
        write_date_quoted(m, out, model.review_days);
    }
    out.wb(m, b'}');
    if nproxies > 0 {
        out.ws(m, b",\"actor\":[");
        for i in 0..nproxies {
            if i > 0 {
                out.wb(m, b',');
            }
            if let Some(pr) = model.proxies.get(i) {
                out.ws(m, b"{\"role\":");
                if pr.scope == SCOPE_CUSTOM {
                    write_custom_cc(m, out, &model.pool, &model.codings, pr.scope_cc);
                } else {
                    out.ws(m, b"{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v3-RoleCode\",\"code\":\"HPOWATT\",\"display\":\"healthcare power of attorney\"}],\"text\":");
                    out.wjstr(m, scope_label(pr.scope));
                    out.wb(m, b'}');
                }
                out.ws(m, b",\"reference\":{\"reference\":\"resource:");
                out.wu(m, (proxy_id0 + i as u32) as u64);
                out.ws(m, b"\"}}");
            }
        }
        out.wb(m, b']');
    }
    out.ws(m, b"}}}");

    // Portable Medical Orders (ServiceRequest entries, 1..=7 independent slots)
    if model.orders.present {
        let mut oi = 0usize;
        // 1. CPR Order (optional)
        if model.orders.has_cpr {
            let cpr_id = *order_ids.get(oi).unwrap_or(&0);
            oi += 1;
            if model.orders.cpr == CPR_CUSTOM {
                write_entry_head(m, out, b"ServiceRequest", cpr_id, b"shc2-adi-polst-order");
                out.ws(m, b",\"status\":\"active\",\"intent\":\"");
                out.ws(m, intent_str(model.orders.cpr_directive));
                out.ws(m, b"\",\"category\":[{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"93037-0\",\"display\":\"Portable Medical Order Form\"},{\"system\":\"http://loinc.org\",\"code\":\"100822-6\",\"display\":\"Cardiopulmonary resuscitation orders\"}]}]");
                if model.orders.cpr_dnp == DNP_TRUE {
                    out.ws(m, b",\"doNotPerform\":true");
                } else if model.orders.cpr_dnp == DNP_FALSE {
                    out.ws(m, b",\"doNotPerform\":false");
                }
                out.ws(m, b",\"code\":");
                write_custom_cc(m, out, &model.pool, &model.codings, model.orders.cpr_cc);
                out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"},\"authoredOn\":");
                write_date_quoted(m, out, model.effective_days);
                if let Some(pid) = practitioner_id {
                    out.ws(m, b",\"requester\":{\"reference\":\"resource:");
                    out.wu(m, pid as u64);
                    out.ws(m, b"\"}");
                }
                out.ws(m, b"}}");
            } else {
                let (sc, sd, st) = cpr_label(model.orders.cpr);
                emit_order_sr(
                    m,
                    out,
                    cpr_id,
                    model.orders.cpr_directive,
                    Some((b"100822-6", b"Cardiopulmonary resuscitation orders")),
                    sc,
                    sd,
                    st,
                    None,
                    model.orders.cpr == CPR_DNR,
                    model.effective_days,
                    practitioner_id,
                );
            }
        }

        // 2. Medical Interventions Order (optional)
        if model.orders.has_medical_interventions {
            let int_id = *order_ids.get(oi).unwrap_or(&0);
            oi += 1;
            write_entry_head(m, out, b"ServiceRequest", int_id, b"shc2-adi-polst-order");
            out.ws(m, b",\"status\":\"active\",\"intent\":\"");
            out.ws(m, intent_str(model.orders.interv_directive));
            out.ws(m, b"\",\"category\":[{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"93037-0\",\"display\":\"Portable Medical Order Form\"},{\"system\":\"http://loinc.org\",\"code\":\"100823-4\",\"display\":\"Initial portable medical treatment orders\"}]}],\"code\":");
            if model.orders.medical_interventions == INTERV_CUSTOM {
                write_custom_cc(
                    m,
                    out,
                    &model.pool,
                    &model.codings,
                    model.orders.medical_interventions_cc,
                );
            } else {
                let (lc, ld, sct_opt, itxt) = interv_info(model.orders.medical_interventions);
                out.ws(m, b"{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"");
                out.ws(m, lc);
                out.ws(m, b"\",\"display\":\"");
                out.ws(m, ld);
                out.wb(m, b'"');
                if let Some((sct_c, sct_d)) = sct_opt {
                    out.ws(m, b"},{\"system\":\"http://snomed.info/sct\",\"code\":\"");
                    out.ws(m, sct_c);
                    out.ws(m, b"\",\"display\":\"");
                    out.ws(m, sct_d);
                    out.wb(m, b'"');
                }
                out.ws(m, b"}],\"text\":");
                out.wjstr(m, itxt);
                out.wb(m, b'}');
            }
            out.ws(m, b",\"subject\":{\"reference\":\"resource:1\"},\"authoredOn\":");
            write_date_quoted(m, out, model.effective_days);
            if let Some(pid) = practitioner_id {
                out.ws(m, b",\"requester\":{\"reference\":\"resource:");
                out.wu(m, pid as u64);
                out.ws(m, b"\"}");
            }
            if model.orders.has_additional_text {
                out.ws(m, b",\"note\":[{\"text\":");
                out.wjstr(m, model.pool.slice_ref(model.orders.additional_text));
                out.ws(m, b"}]");
            }
            out.ws(m, b"}}");
        }

        // 3. Intubation (optional)
        if model.orders.intubation != INTUB_NONE {
            let id = *order_ids.get(oi).unwrap_or(&0);
            oi += 1;
            if model.orders.intubation == INTUB_CUSTOM {
                emit_custom_detail_order_sr(
                    m,
                    out,
                    model,
                    id,
                    model.orders.intub_directive,
                    None,
                    b"112798008",
                    b"Insertion of endotracheal tube",
                    b"Intubation: ",
                    model.orders.intubation_cc,
                    practitioner_id,
                );
            } else {
                let (det, txt, dnp) = intubation_detail(model.orders.intubation);
                emit_order_sr(
                    m,
                    out,
                    id,
                    model.orders.intub_directive,
                    None,
                    b"112798008",
                    b"Insertion of endotracheal tube",
                    txt,
                    Some(det),
                    dnp,
                    model.effective_days,
                    practitioner_id,
                );
            }
        }

        // 4. Artificial nutrition (optional)
        if model.orders.artificial_nutrition != NUTR_UNSET {
            let id = *order_ids.get(oi).unwrap_or(&0);
            oi += 1;
            if model.orders.artificial_nutrition == NUTR_CUSTOM {
                emit_custom_detail_order_sr(
                    m,
                    out,
                    model,
                    id,
                    model.orders.nutr_directive,
                    Some((b"100825-9", b"Medically assisted nutrition orders")),
                    b"229912004",
                    b"Enteral feeding",
                    b"Artificial nutrition: ",
                    model.orders.artificial_nutrition_cc,
                    practitioner_id,
                );
            } else {
                let (det, txt, dnp) = nutrition_detail(model.orders.artificial_nutrition);
                emit_order_sr(
                    m,
                    out,
                    id,
                    model.orders.nutr_directive,
                    Some((b"100825-9", b"Medically assisted nutrition orders")),
                    b"229912004",
                    b"Enteral feeding",
                    txt,
                    Some(det),
                    dnp,
                    model.effective_days,
                    practitioner_id,
                );
            }
        }

        // 5. IV fluids (optional)
        if model.orders.iv_fluids != IV_UNSET {
            let id = *order_ids.get(oi).unwrap_or(&0);
            oi += 1;
            if model.orders.iv_fluids == IV_CUSTOM {
                emit_custom_detail_order_sr(
                    m,
                    out,
                    model,
                    id,
                    model.orders.iv_directive,
                    None,
                    b"281800008",
                    b"Intravenous fluid replacement",
                    b"IV fluids: ",
                    model.orders.iv_fluids_cc,
                    practitioner_id,
                );
            } else {
                let (det, txt, dnp) = iv_detail(model.orders.iv_fluids);
                emit_order_sr(
                    m,
                    out,
                    id,
                    model.orders.iv_directive,
                    None,
                    b"281800008",
                    b"Intravenous fluid replacement",
                    txt,
                    Some(det),
                    dnp,
                    model.effective_days,
                    practitioner_id,
                );
            }
        }

        // 6. Antibiotics (optional)
        if model.orders.antibiotics != ABX_UNSET {
            let id = *order_ids.get(oi).unwrap_or(&0);
            oi += 1;
            if model.orders.antibiotics == ABX_CUSTOM {
                emit_custom_detail_order_sr(
                    m,
                    out,
                    model,
                    id,
                    model.orders.abx_directive,
                    None,
                    b"281789004",
                    b"Antibiotic therapy",
                    b"Antibiotics: ",
                    model.orders.antibiotics_cc,
                    practitioner_id,
                );
            } else {
                let (det, txt, dnp) = abx_detail(model.orders.antibiotics);
                emit_order_sr(
                    m,
                    out,
                    id,
                    model.orders.abx_directive,
                    None,
                    b"281789004",
                    b"Antibiotic therapy",
                    txt,
                    Some(det),
                    dnp,
                    model.effective_days,
                    practitioner_id,
                );
            }
        }

        // 7. Hospital transfer (optional)
        if model.orders.hospital_transfer != XFER_UNSET {
            let id = *order_ids.get(oi).unwrap_or(&0);
            if model.orders.hospital_transfer == XFER_CUSTOM {
                emit_custom_detail_order_sr(
                    m,
                    out,
                    model,
                    id,
                    model.orders.xfer_directive,
                    None,
                    b"19712007",
                    b"Patient transfer, to another health care facility",
                    b"Hospital transfer: ",
                    model.orders.hospital_transfer_cc,
                    practitioner_id,
                );
            } else {
                let (det, txt, dnp) = xfer_detail(model.orders.hospital_transfer);
                emit_order_sr(
                    m,
                    out,
                    id,
                    model.orders.xfer_directive,
                    None,
                    b"19712007",
                    b"Patient transfer, to another health care facility",
                    txt,
                    Some(det),
                    dnp,
                    model.effective_days,
                    practitioner_id,
                );
            }
        }
    }

    // Care Experience & Personal Goals (PACIO ADI-CareExperiencePreference & ADI-PersonalGoal)
    if model.preferences.present {
        let mut pi = 0usize;
        if model.preferences.organ_donation != ORGAN_UNSPECIFIED {
            let id = *pref_ids.get(pi).unwrap_or(&0);
            pi += 1;
            write_entry_head(m, out, b"Observation", id, b"shc2-adi-polst-preference-observation");
            out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\">Organ donation preference</div>\"}");
            if model.preferences.has_organ_precond {
                write_precondition_ext(m, out, &model.pool, &model.codings, model.preferences.organ_precond_cc);
            }
            out.ws(m, b",\"status\":\"final\"");
            out.ws(m, PREF_OBS_CATEGORY_JSON);
            out.ws(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"75781-5\",\"display\":\"Thoughts on organ and tissue donations Narrative - Reported\"}]},\"subject\":{\"reference\":\"resource:1\"},\"effectiveDateTime\":");
            write_date_quoted(m, out, model.effective_days);
            out.ws(m, b",\"valueCodeableConcept\":");
            match model.preferences.organ_donation {
                ORGAN_YES_ANY => {
                    out.ws(m, b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"105461009\",\"display\":\"Organ donor\"}],\"text\":\"Yes - any needed organs or tissues\"}");
                }
                ORGAN_YES_SPECIFIED => {
                    out.ws(m, b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"105461009\",\"display\":\"Organ donor\"}],\"text\":\"Yes - specified organs or tissues only\"}");
                }
                ORGAN_NO => {
                    out.ws(m, b"{\"coding\":[{\"system\":\"http://snomed.info/sct\",\"code\":\"161034004\",\"display\":\"Not willing to be a donor\"}],\"text\":\"No organ or tissue donation\"}");
                }
                _ => {
                    write_custom_cc(
                        m,
                        out,
                        &model.pool,
                        &model.codings,
                        model.preferences.organ_donation_cc,
                    );
                }
            }
            out.ws(m, b"}}");
        }

        if model.preferences.autopsy != AUTOPSY_UNSPECIFIED {
            let id = *pref_ids.get(pi).unwrap_or(&0);
            pi += 1;
            write_entry_head(m, out, b"Observation", id, b"shc2-adi-polst-preference-observation");
            out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\">Autopsy preference</div>\"}");
            if model.preferences.has_autopsy_precond {
                write_precondition_ext(m, out, &model.pool, &model.codings, model.preferences.autopsy_precond_cc);
            }
            out.ws(m, b",\"status\":\"final\"");
            out.ws(m, PREF_OBS_CATEGORY_JSON);
            out.ws(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"75782-3\",\"display\":\"Thoughts regarding autopsy Narrative - Reported\"}]},\"subject\":{\"reference\":\"resource:1\"},\"effectiveDateTime\":");
            write_date_quoted(m, out, model.effective_days);
            if model.preferences.autopsy == AUTOPSY_CUSTOM {
                out.ws(m, b",\"valueCodeableConcept\":");
                write_custom_cc(m, out, &model.pool, &model.codings, model.preferences.autopsy_cc);
                out.ws(m, b"}}");
            } else {
                out.ws(m, b",\"valueString\":\"");
                if model.preferences.autopsy == AUTOPSY_ALLOWED {
                    out.ws(m, b"Allowed");
                } else {
                    out.ws(m, b"Not wanted");
                }
                out.ws(m, b"\"}}");
            }
        }

        if model.preferences.preferred_place != PLACE_NO_PREF {
            let id = *pref_ids.get(pi).unwrap_or(&0);
            pi += 1;
            write_entry_head(m, out, b"Observation", id, b"shc2-adi-polst-preference-observation");
            out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\">Preferred place of care</div>\"}");
            if model.preferences.has_place_precond {
                write_precondition_ext(m, out, &model.pool, &model.codings, model.preferences.place_precond_cc);
            }
            out.ws(m, b",\"status\":\"final\"");
            out.ws(m, PREF_OBS_CATEGORY_JSON);
            out.ws(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"75780-7\",\"display\":\"Preferred location to spend final days if possible to choose Narrative - Reported\"}]},\"subject\":{\"reference\":\"resource:1\"},\"effectiveDateTime\":");
            write_date_quoted(m, out, model.effective_days);
            if model.preferences.preferred_place == PLACE_CUSTOM {
                out.ws(m, b",\"valueCodeableConcept\":");
                write_custom_cc(
                    m,
                    out,
                    &model.pool,
                    &model.codings,
                    model.preferences.preferred_place_cc,
                );
                out.ws(m, b"}}");
            } else {
                out.ws(m, b",\"valueString\":\"");
                match model.preferences.preferred_place {
                    PLACE_HOME => out.ws(m, b"Home"),
                    PLACE_HOSPICE => out.ws(m, b"Hospice"),
                    _ => out.ws(m, b"Hospital"),
                }
                out.ws(m, b"\"}}");
            }
        }

        if model.preferences.has_religious_note {
            let id = *pref_ids.get(pi).unwrap_or(&0);
            pi += 1;
            write_entry_head(m, out, b"Observation", id, b"shc2-adi-polst-preference-observation");
            out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\">Religious or cultural beliefs</div>\"}");
            if model.preferences.has_religious_precond {
                write_precondition_ext(
                    m,
                    out,
                    &model.pool,
                    &model.codings,
                    model.preferences.religious_precond_cc,
                );
            }
            out.ws(m, b",\"status\":\"final\"");
            out.ws(m, PREF_OBS_CATEGORY_JSON);
            out.ws(m, b",\"code\":{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"81364-2\",\"display\":\"Religious or cultural beliefs Narrative - Reported\"}],\"text\":\"Religious or cultural preferences\"},\"subject\":{\"reference\":\"resource:1\"},\"effectiveDateTime\":");
            write_date_quoted(m, out, model.effective_days);
            out.ws(m, b",\"valueString\":");
            out.wjstr(m, model.pool.slice_ref(model.preferences.religious_note));
            out.ws(m, b"}}");
        }

        if model.preferences.has_what_matters {
            let id = *pref_ids.get(pi).unwrap_or(&0);
            write_entry_head(m, out, b"Goal", id, b"shc2-adi-polst-goal");
            out.ws(m, b",\"text\":{\"status\":\"generated\",\"div\":\"<div xmlns=\\\"http://www.w3.org/1999/xhtml\\\">");
            out.wjxml(m, model.pool.slice_ref(model.preferences.what_matters));
            out.ws(m, b"</div>\"},\"lifecycleStatus\":\"");
            out.ws(m, goal_lifecycle_str(model.preferences.goal_lifecycle_status));
            out.ws(m, b"\",\"category\":[{\"coding\":[{\"system\":\"http://loinc.org\",\"code\":\"87528-6\",\"display\":\"Personal health goal\"}]}],\"description\":{");
            if model.preferences.has_goal_precond {
                out.ws(m, b"\"extension\":[{\"url\":\"");
                out.ws(m, PACIO_ENCLOSED_PRECONDITION_EXT.as_bytes());
                out.ws(m, b"\",\"valueCodeableConcept\":");
                write_custom_cc(m, out, &model.pool, &model.codings, model.preferences.goal_precond_cc);
                out.ws(m, b"}],");
            }
            out.ws(m, b"\"text\":");
            out.wjstr(m, model.pool.slice_ref(model.preferences.what_matters));
            out.ws(m, b"},\"subject\":{\"reference\":\"resource:1\"},\"expressedBy\":{\"reference\":\"resource:1\"}}}");
        }
    }

    // Optional Practitioner entry
    if let Some(pid) = practitioner_id {
        let a = &model.attestation;
        write_entry_head(m, out, b"Practitioner", pid, b"shc2-adi-polst-practitioner");
        if a.has_clinician_npi {
            out.ws(m, b",\"identifier\":[{\"system\":\"http://hl7.org/fhir/sid/us-npi\",\"value\":\"");
            write_npi(m, out, a.clinician_npi);
            out.ws(m, b"\"}]");
        }
        if a.has_clinician_name {
            out.ws(m, b",\"name\":[{\"text\":");
            out.wjstr(m, model.pool.slice_ref(a.clinician_name));
            out.ws(m, b"}]");
        }
        if a.has_clinician_phone {
            out.ws(m, b",\"telecom\":[{\"system\":\"phone\",\"value\":");
            out.wjstr(m, model.pool.slice_ref(a.clinician_phone));
            out.ws(m, b"}]");
        }
        if a.clinician_role != ROLE_NONE {
            out.ws(m, b",\"qualification\":[{\"code\":");
            if a.clinician_role == ROLE_CUSTOM {
                write_custom_cc(m, out, &model.pool, &model.codings, a.clinician_role_cc);
            } else {
                let (rc, rd, rt): (&[u8], &[u8], &[u8]) = match a.clinician_role {
                    ROLE_MD_DO => (b"MD", b"Doctor of Medicine", b"MD/DO"),
                    ROLE_NP => (b"NP", b"Nurse Practitioner", b"NP"),
                    _ => (b"PA", b"Physician Assistant", b"PA"),
                };
                out.ws(m, b"{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v2-0360\",\"code\":\"");
                out.ws(m, rc);
                out.ws(m, b"\",\"display\":\"");
                out.ws(m, rd);
                out.ws(m, b"\"}],\"text\":\"");
                out.ws(m, rt);
                out.ws(m, b"\"}");
            }
            out.ws(m, b"}]");
        }
        out.ws(m, b"}}");
    }

    // Optional Provenance entry
    if let Some(prov_id) = provenance_id {
        let a = &model.attestation;
        write_entry_head(m, out, b"Provenance", prov_id, b"shc2-adi-polst-provenance");
        let rec_days = if a.has_clinician_signed {
            a.clinician_signed_days
        } else if a.has_patient_signed {
            a.patient_signed_days
        } else {
            model.effective_days
        };
        out.ws(m, b",\"target\":[{\"reference\":\"resource:0\"}],\"recorded\":");
        write_instant_quoted(m, out, rec_days);
        if a.notarized {
            out.ws(m, b",\"activity\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v3-DocumentCompletion\",\"code\":\"LA\",\"display\":\"legally authenticated\"}],\"text\":\"Notarized advance directive attestation\"}");
        } else {
            out.ws(m, b",\"activity\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/v3-DataOperation\",\"code\":\"CREATE\",\"display\":\"create\"}],\"text\":\"Advance directive / POLST attestation\"}");
        }
        out.ws(m, b",\"agent\":[");
        let mut ag_comma = false;
        let include_patient_agent = a.has_patient_signed || (practitioner_id.is_none() && a.nwitnesses == 0);
        if include_patient_agent {
            out.ws(m, b"{\"type\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/provenance-participant-type\",\"code\":\"author\",\"display\":\"Author\"}]},\"who\":{\"reference\":\"resource:1\"}}");
            ag_comma = true;
        }
        if let Some(pid) = practitioner_id {
            if ag_comma {
                out.wb(m, b',');
            }
            out.ws(m, b"{\"type\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/provenance-participant-type\",\"code\":\"verifier\",\"display\":\"Verifier\"}]},\"who\":{\"reference\":\"resource:");
            out.wu(m, pid as u64);
            out.ws(m, b"\"}}");
            ag_comma = true;
        }
        for i in 0..a.nwitnesses as usize {
            if let Some(&wit) = a.witnesses.get(i) {
                if ag_comma {
                    out.wb(m, b',');
                }
                out.ws(m, b"{\"type\":{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/provenance-participant-type\",\"code\":\"attester\",\"display\":\"Attester\"}]},\"who\":{\"display\":");
                out.wjstr(m, model.pool.slice_ref(wit));
                out.ws(m, b"}}");
                ag_comma = true;
            }
        }
        out.wb(m, b']');

        if a.has_patient_signed || a.has_clinician_signed {
            out.ws(m, b",\"signature\":[");
            let mut sig_comma = false;
            if a.has_patient_signed {
                out.ws(m, b"{\"type\":[{\"system\":\"urn:iso-astm:E1762-95:2013\",\"code\":\"1.2.840.10065.1.12.1.1\",\"display\":\"Author's Signature\"}],\"when\":");
                write_instant_quoted(m, out, a.patient_signed_days);
                out.ws(m, b",\"who\":{\"reference\":\"resource:1\"}}");
                sig_comma = true;
            }
            if a.has_clinician_signed {
                if sig_comma {
                    out.wb(m, b',');
                }
                out.ws(m, b"{\"type\":[{\"system\":\"urn:iso-astm:E1762-95:2013\",\"code\":\"1.2.840.10065.1.12.1.5\",\"display\":\"Verification Signature\"}],\"when\":");
                write_instant_quoted(m, out, a.clinician_signed_days);
                if let Some(pid) = practitioner_id {
                    out.ws(m, b",\"who\":{\"reference\":\"resource:");
                    out.wu(m, pid as u64);
                    out.ws(m, b"\"}}");
                } else {
                    out.ws(m, b",\"who\":{\"display\":\"Signing Clinician\"}}");
                }
            }
            out.wb(m, b']');
        }
        out.ws(m, b"}}");
    }

    out.ws(m, b"]}");
    Ok(())
}

pub fn emit_output<M: Mem>(
    m: &mut M,
    model: &AdiPolstModel,
    payload_digest: &[u8; 32],
) -> R<&'static [u8]> {
    let mut bundle_buf = Buf::new(m, 4096)?;
    emit_bundle(m, &mut bundle_buf, model, payload_digest)?;
    if bundle_buf.oom {
        return Err(limit("out of memory"));
    }
    let bundle_bytes = bundle_buf.into_slice();

    let mut out = Buf::new(m, bundle_bytes.len().saturating_add(512))?;
    let shl_opt = if model.shlink.present {
        Some(&model.shlink)
    } else {
        None
    };
    emit_card_contents_with_shl(m, &mut out, Some(bundle_bytes), &model.pool, shl_opt)?;
    if out.oom {
        return Err(limit("out of memory"));
    }
    Ok(out.into_slice())
}
