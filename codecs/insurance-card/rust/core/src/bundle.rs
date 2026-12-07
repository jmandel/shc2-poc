//! Deterministic closed FHIR R4 Bundle JSON renderer for `insurance-card`
//! (CARIN Digital Insurance Card STU1.1 `hl7.fhir.us.insurance-card#1.1.0` + SBC `InsurancePlan`).
//! Pure integer formatting, zero floats, zero panics, fixed key order, always wrapped in
//! canonical `{ "bundle": <Bundle>[, "shlink": <ShLink>] }`.

use crate::model::*;
use shc2_codec_kit::fhir_bundle::emit_card_contents_with_shl;
use shc2_codec_kit::{at, limit, Buf, Mem, R};

pub const SHC2_BUNDLE_PROFILE: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle";
pub const SHC2_PATIENT_PROFILE: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-patient";
pub const SHC2_ORG_PROFILE: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-organization";
pub const SHC2_COV_PROFILE: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-coverage";
pub const SHC2_SUBSCRIBER_PROFILE: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-subscriber";
pub const SHC2_PCP_PROFILE: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-pcp";
pub const SHC2_PLAN_PROFILE: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-plan";

pub const C4DIC_PATIENT_PROFILE: &[u8] =
    b"http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient";
pub const C4DIC_ORG_PROFILE: &[u8] =
    b"http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Organization";
pub const C4DIC_COV_PROFILE: &[u8] =
    b"http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Coverage";

pub const EXT_C4DIC_ADDL_CARD_INFO: &[u8] =
    b"http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-AdditionalCardInformation-extension";
pub const EXT_C4DIC_COST_STRING: &[u8] =
    b"http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BeneficiaryCostString-extension";

pub const CS_V2_0203: &[u8] = b"http://terminology.hl7.org/CodeSystem/v2-0203";
pub const CS_ORG_TYPE: &[u8] = b"http://terminology.hl7.org/CodeSystem/organization-type";
pub const CS_C4DIC_ID_TYPE: &[u8] =
    b"http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType";
pub const CS_C4DIC_CONTACT_TYPE: &[u8] =
    b"http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedContactTypeCS";
pub const CS_C4DIC_COPAY_TYPE: &[u8] =
    b"http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCopayTypeCS";
pub const CS_USDF_DRUG_TIER: &[u8] =
    b"http://hl7.org/fhir/us/davinci-drug-formulary/CodeSystem/usdf-DrugTierCS-TEMPORARY-TRIAL-USE";
pub const CS_CONTACT_ENTITY: &[u8] = b"http://terminology.hl7.org/CodeSystem/contactentity-type";
pub const CS_V3_ACT: &[u8] = b"http://terminology.hl7.org/CodeSystem/v3-ActCode";
pub const CS_SUB_REL: &[u8] = b"http://terminology.hl7.org/CodeSystem/subscriber-relationship";
pub const CS_COV_CLASS: &[u8] = b"http://terminology.hl7.org/CodeSystem/coverage-class";
pub const CS_COPAY_TYPE: &[u8] = b"http://terminology.hl7.org/CodeSystem/coverage-copay-type";
pub const CS_APPLICABILITY: &[u8] = b"http://terminology.hl7.org/CodeSystem/applicability";
pub const CS_UCUM: &[u8] = b"http://unitsofmeasure.org";
pub const CS_ISO_4217: &[u8] = b"urn:iso:std:iso:4217";

pub const CS_PLAN_TYPE: &[u8] =
    b"https://lab.smarthealth.cards/CodeSystem/shc2-insurance-plan-type";
pub const CS_BENEFIT_TYPE: &[u8] =
    b"https://lab.smarthealth.cards/CodeSystem/shc2-insurance-benefit-type";
pub const CS_BENEFIT_CAT: &[u8] =
    b"https://lab.smarthealth.cards/CodeSystem/shc2-insurance-benefit-category";
pub const CS_COST_KIND: &[u8] =
    b"https://lab.smarthealth.cards/CodeSystem/shc2-insurance-cost-kind";
pub const CS_CONTACT_PURPOSE: &[u8] =
    b"https://lab.smarthealth.cards/CodeSystem/shc2-insurance-contact-purpose";

#[inline(never)]
pub fn emit_cents_decimal<M: Mem>(m: &mut M, b: &mut Buf, cents_total: u32) {
    let dollars = cents_total / 100;
    let rem = cents_total % 100;
    b.wu(m, dollars as u64);
    if rem != 0 {
        b.wb(m, b'.');
        if rem % 10 == 0 {
            b.wb(m, b'0' + (rem / 10) as u8);
        } else {
            b.wb(m, b'0' + (rem / 10) as u8);
            b.wb(m, b'0' + (rem % 10) as u8);
        }
    }
}

#[inline(never)]
fn emit_dollar_text<M: Mem>(m: &mut M, b: &mut Buf, cents_total: u32) {
    b.wb(m, b'$');
    let dollars = cents_total / 100;
    let rem = cents_total % 100;
    b.wu(m, dollars as u64);
    if rem != 0 {
        b.wb(m, b'.');
        b.wb(m, b'0' + (rem / 10) as u8);
        b.wb(m, b'0' + (rem % 10) as u8);
    }
}

/// Returns true iff `Coverage.costToBeneficiary.valueMoney` emits `{ "value": ..., "currency": "USD" }`
/// instead of `C4DIC-BeneficiaryCostString-extension`.
pub fn cost_uses_direct_money(e: &CostSharingEntry) -> bool {
    matches!(e.kind, KIND_COPAY | KIND_AMOUNT) && e.note.is_empty()
}

/// Formats the canonical `C4DIC-BeneficiaryCostString-extension.valueString` for entries that
/// use coinsurance, deductible-then-coinsurance, no-charge, or carry a qualifier note.
#[inline(never)]
pub fn format_c4dic_cost_string<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    text_buf: &Buf,
    e: &CostSharingEntry,
) {
    if e.kind == KIND_TEXT {
        out.ws(m, text_buf.slice_ref(e.note));
        return;
    }
    match e.kind {
        KIND_COPAY => {
            emit_dollar_text(m, out, e.value);
            out.ws(m, b" copay");
        }
        KIND_AMOUNT => {
            emit_dollar_text(m, out, e.value);
        }
        KIND_NO_CHARGE => {
            out.ws(m, b"$0 (No charge)");
        }
        KIND_COINSURANCE => {
            out.wu(m, e.value as u64);
            out.ws(m, b"% coinsurance");
        }
        _ => {
            out.wu(m, e.value as u64);
            out.ws(m, b"% after deductible");
        }
    }
    if !e.note.is_empty() {
        out.ws(m, b"; ");
        out.ws(m, text_buf.slice_ref(e.note));
    }
}

/// Returns `(system, code, optional_display)` for the official C4DIC / THO primary coding of a built-in benefit.
pub fn c4dic_primary_benefit_coding(
    benefit: u8,
    network: u8,
) -> Option<(&'static [u8], &'static [u8], &'static [u8])> {
    match benefit {
        0 => Some((CS_COPAY_TYPE, b"gpvisit", b"GP Office Visit")),
        1 => Some((CS_COPAY_TYPE, b"spvisit", b"Specialist Office Visit")),
        2 => Some((CS_COPAY_TYPE, b"urgentcare", b"Urgent Care")),
        3 => Some((CS_COPAY_TYPE, b"emergency", b"Emergency")),
        4 => Some((CS_COPAY_TYPE, b"inpthosp", b"Inpatient Hospital")),
        5 => Some((CS_USDF_DRUG_TIER, b"generic", b"Generic")),
        6 => Some((CS_USDF_DRUG_TIER, b"preferred-brand", b"Preferred Brand")),
        7 => Some((CS_USDF_DRUG_TIER, b"specialty", b"Specialty")),
        10 => match network {
            NET_IN => Some((CS_C4DIC_COPAY_TYPE, b"IndInDed", b"Individual In Network Deductible")),
            // C4DIC 1.1.0 CodeSystem defines display with typo "Invidual"; omit display on this coding.
            NET_OUT => Some((CS_C4DIC_COPAY_TYPE, b"IndOutDed", b"")),
            _ => Some((CS_COPAY_TYPE, b"deductible", b"Deductible")),
        },
        11 => match network {
            NET_IN => Some((CS_C4DIC_COPAY_TYPE, b"FamInDed", b"Family In Network Deductible")),
            NET_OUT => Some((CS_C4DIC_COPAY_TYPE, b"FamOutDed", b"Family Out of Network Deductible")),
            _ => Some((CS_COPAY_TYPE, b"deductible", b"Deductible")),
        },
        12 => match network {
            NET_IN => Some((
                CS_C4DIC_COPAY_TYPE,
                b"IndInMax",
                b"Individual In Network Out of Pocket Maximum",
            )),
            NET_OUT => Some((
                CS_C4DIC_COPAY_TYPE,
                b"IndOutMax",
                b"Individual Out of Network Out of Pocket Maximum",
            )),
            _ => Some((CS_COPAY_TYPE, b"maxoutofpocket", b"Maximum out of pocket")),
        },
        13 => match network {
            NET_IN => Some((
                CS_C4DIC_COPAY_TYPE,
                b"FamInMax",
                b"Family In Network Out of Pocket Maximum",
            )),
            NET_OUT => Some((
                CS_C4DIC_COPAY_TYPE,
                b"FamOutMax",
                b"Family Out of Network Out of Pocket Maximum",
            )),
            _ => Some((CS_COPAY_TYPE, b"maxoutofpocket", b"Maximum out of pocket")),
        },
        _ => None,
    }
}

#[inline(never)]
fn emit_custom_cc<M: Mem>(m: &mut M, b: &mut Buf, text_buf: &Buf, cc: &CustomCC) {
    b.wb(m, b'{');
    let mut comma = false;
    if cc.ncoding > 0 {
        b.ws(m, b"\"coding\":[");
        for i in 0..cc.ncoding as usize {
            if i > 0 {
                b.wb(m, b',');
            }
            let c = at_coding(&cc.codings, i);
            b.wb(m, b'{');
            let mut cf = false;
            if !c.system.is_empty() {
                b.ws(m, b"\"system\":");
                b.wjstr(m, text_buf.slice_ref(c.system));
                cf = true;
            }
            if !c.code.is_empty() {
                if cf {
                    b.wb(m, b',');
                }
                b.ws(m, b"\"code\":");
                b.wjstr(m, text_buf.slice_ref(c.code));
                cf = true;
            }
            if !c.display.is_empty() {
                if cf {
                    b.wb(m, b',');
                }
                b.ws(m, b"\"display\":");
                b.wjstr(m, text_buf.slice_ref(c.display));
            }
            b.wb(m, b'}');
        }
        b.wb(m, b']');
        comma = true;
    }
    if !cc.text.is_empty() {
        if comma {
            b.wb(m, b',');
        }
        b.ws(m, b"\"text\":");
        b.wjstr(m, text_buf.slice_ref(cc.text));
    }
    b.wb(m, b'}');
}

#[inline(never)]
fn emit_plan_type_cc<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    text_buf: &Buf,
    plan_type: u8,
    plan_type_cc: &CustomCC,
) {
    if plan_type == PLAN_TYPE_CUSTOM {
        emit_custom_cc(m, b, text_buf, plan_type_cc);
        return;
    }
    let (slug, disp, act_code, act_disp) = plan_type_meta(plan_type);
    b.ws(m, b"{\"coding\":[{\"system\":\"");
    b.ws(m, CS_V3_ACT);
    b.ws(m, b"\",\"code\":\"");
    b.ws(m, act_code);
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, act_disp);
    b.ws(m, b"\"},{\"system\":\"");
    b.ws(m, CS_PLAN_TYPE);
    b.ws(m, b"\",\"code\":\"");
    b.ws(m, slug);
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, disp);
    b.ws(m, b"\"}],\"text\":\"");
    b.ws(m, disp);
    b.ws(m, b"\"}");
}

#[inline(never)]
fn emit_benefit_type_cc<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    text_buf: &Buf,
    e: &CostSharingEntry,
    include_network_in_text: bool,
) {
    if e.benefit == BENEFIT_CUSTOM {
        emit_custom_cc(m, b, text_buf, &e.benefit_cc);
        return;
    }
    let (b_slug, b_disp) = benefit_meta(e.benefit);
    b.ws(m, b"{\"coding\":[");
    if let Some((sys, code, disp)) = c4dic_primary_benefit_coding(e.benefit, e.network) {
        b.ws(m, b"{\"system\":\"");
        b.ws(m, sys);
        b.ws(m, b"\",\"code\":\"");
        b.ws(m, code);
        if !disp.is_empty() {
            b.ws(m, b"\",\"display\":\"");
            b.ws(m, disp);
        }
        b.ws(m, b"\"},");
    }
    b.ws(m, b"{\"system\":\"");
    b.ws(m, CS_BENEFIT_TYPE);
    b.ws(m, b"\",\"code\":\"");
    b.ws(m, b_slug);
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, b_disp);
    b.ws(m, b"\"}],\"text\":\"");
    b.ws(m, b_disp);
    if include_network_in_text {
        let (_, n_disp) = network_code_display(e.network);
        b.ws(m, b" (");
        b.ws(m, n_disp);
        b.wb(m, b')');
    }
    b.ws(m, b"\"}");
}

#[inline(never)]
fn emit_org_contact_phone<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    first: &mut bool,
    purpose_sys: &[u8],
    purpose_code: &[u8],
    purpose_disp: &[u8],
    phone: &[u8],
) {
    if !*first {
        b.wb(m, b',');
    }
    *first = false;
    b.ws(m, b"{\"purpose\":{\"coding\":[{\"system\":\"");
    b.ws(m, purpose_sys);
    b.ws(m, b"\",\"code\":\"");
    b.ws(m, purpose_code);
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, purpose_disp);
    b.ws(m, b"\"}]},\"telecom\":[{\"system\":\"phone\",\"value\":");
    b.wjstr(m, phone);
    b.ws(m, b",\"use\":\"work\"}]}");
}

#[inline(never)]
fn emit_cov_class<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    first: &mut bool,
    code: &[u8],
    display: &[u8],
    value: &[u8],
    name: Option<&[u8]>,
) {
    if !*first {
        b.wb(m, b',');
    }
    *first = false;
    b.ws(m, b"{\"type\":{\"coding\":[{\"system\":\"");
    b.ws(m, CS_COV_CLASS);
    b.ws(m, b"\",\"code\":\"");
    b.ws(m, code);
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, display);
    b.ws(m, b"\"}]},\"value\":");
    b.wjstr(m, value);
    if let Some(nm) = name {
        b.ws(m, b",\"name\":");
        b.wjstr(m, nm);
    }
    b.wb(m, b'}');
}

#[inline(never)]
fn emit_cost_value_quantity<M: Mem>(m: &mut M, b: &mut Buf, e: &CostSharingEntry) {
    match e.kind {
        KIND_COPAY | KIND_AMOUNT => {
            b.ws(m, b"{\"value\":");
            emit_cents_decimal(m, b, e.value);
            b.ws(m, b",\"unit\":\"USD\",\"system\":\"");
            b.ws(m, CS_ISO_4217);
            b.ws(m, b"\",\"code\":\"USD\"}");
        }
        KIND_NO_CHARGE => {
            b.ws(m, b"{\"value\":0,\"unit\":\"USD\",\"system\":\"");
            b.ws(m, CS_ISO_4217);
            b.ws(m, b"\",\"code\":\"USD\"}");
        }
        _ => {
            b.ws(m, b"{\"value\":");
            b.wu(m, e.value as u64);
            b.ws(m, b",\"unit\":\"%\",\"system\":\"");
            b.ws(m, CS_UCUM);
            b.ws(m, b"\",\"code\":\"%\"}");
        }
    }
}

fn benefit_in_specific_cat(benefit: u8, cat_kind: u8) -> bool {
    match cat_kind {
        0 => benefit <= 4 || benefit == 8 || benefit == 9, // medical
        1 => (5..=7).contains(&benefit),                   // pharmacy
        _ => benefit == BENEFIT_CUSTOM,                    // other (custom CodeableConcept)
    }
}

#[inline(never)]
fn emit_specific_cost_category<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    text_buf: &Buf,
    card: &InsuranceCard,
    cat_kind: u8,
    first_cat: &mut bool,
) {
    let mut has_any = false;
    for i in 0..card.ncost as usize {
        let e = at_cost(&card.cost_sharing, i);
        if benefit_in_specific_cat(e.benefit, cat_kind) {
            has_any = true;
            break;
        }
    }
    if !has_any {
        return;
    }

    if !*first_cat {
        b.wb(m, b',');
    }
    *first_cat = false;

    let (cat_code, cat_disp) = match cat_kind {
        0 => (b"medical" as &[u8], b"Medical" as &[u8]),
        1 => (b"pharmacy" as &[u8], b"Pharmacy" as &[u8]),
        _ => (b"other" as &[u8], b"Other" as &[u8]),
    };
    b.ws(m, b"{\"category\":{\"coding\":[{\"system\":\"");
    b.ws(m, CS_BENEFIT_CAT);
    b.ws(m, b"\",\"code\":\"");
    b.ws(m, cat_code);
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, cat_disp);
    b.ws(m, b"\"}],\"text\":\"");
    b.ws(m, cat_disp);
    b.ws(m, b"\"},\"benefit\":[");

    let mut first_ben = true;
    let mut i = 0usize;
    while i < card.ncost as usize {
        let e = at_cost(&card.cost_sharing, i);
        if !benefit_in_specific_cat(e.benefit, cat_kind) {
            i += 1;
            continue;
        }
        if !first_ben {
            b.wb(m, b',');
        }
        first_ben = false;
        b.ws(m, b"{\"type\":");
        if e.benefit == BENEFIT_CUSTOM {
            emit_custom_cc(m, b, text_buf, &e.benefit_cc);
        } else {
            let (b_slug, b_disp) = benefit_meta(e.benefit);
            b.ws(m, b"{\"coding\":[{\"system\":\"");
            b.ws(m, CS_BENEFIT_TYPE);
            b.ws(m, b"\",\"code\":\"");
            b.ws(m, b_slug);
            b.ws(m, b"\",\"display\":\"");
            b.ws(m, b_disp);
            b.ws(m, b"\"}]}");
        }
        b.ws(m, b",\"cost\":[");

        let mut first_cost = true;
        while i < card.ncost as usize {
            let ce = at_cost(&card.cost_sharing, i);
            if !same_cost_benefit(text_buf, &e, &ce) {
                break;
            }
            if !first_cost {
                b.wb(m, b',');
            }
            first_cost = false;
            let (k_code, k_disp) = cost_kind_code_display(ce.kind);
            let (n_code, n_disp) = network_code_display(ce.network);
            b.ws(m, b"{\"type\":{\"coding\":[{\"system\":\"");
            b.ws(m, CS_COST_KIND);
            b.ws(m, b"\",\"code\":\"");
            b.ws(m, k_code);
            b.ws(m, b"\",\"display\":\"");
            b.ws(m, k_disp);
            b.ws(m, b"\"}]},\"applicability\":{\"coding\":[{\"system\":\"");
            b.ws(m, CS_APPLICABILITY);
            b.ws(m, b"\",\"code\":\"");
            b.ws(m, n_code);
            b.ws(m, b"\",\"display\":\"");
            b.ws(m, n_disp);
            b.ws(m, b"\"}]}");
            if !ce.note.is_empty() {
                b.ws(m, b",\"qualifiers\":[{\"text\":");
                b.wjstr(m, text_buf.slice_ref(ce.note));
                b.ws(m, b"}]");
            }
            if ce.kind != KIND_TEXT {
                b.ws(m, b",\"value\":");
                emit_cost_value_quantity(m, b, &ce);
            }
            b.wb(m, b'}');
            i += 1;
        }
        b.ws(m, b"]}");
    }
    b.ws(m, b"]}");
}

#[inline(never)]
pub fn render_card_contents<M: Mem>(
    m: &mut M,
    text_buf: &Buf,
    card: &InsuranceCard,
) -> R<&'static [u8]> {
    let mut b = Buf::new(m, 4096)?;

    let mut birth_db = [0u8; 10];
    format_iso_date(card.member.birth_days, &mut birth_db)?;
    let mut start_db = [0u8; 10];
    format_iso_date(card.effective_start_days, &mut start_db)?;
    let mut end_db = [0u8; 10];
    if card.has_effective_end {
        format_iso_date(card.effective_end_days, &mut end_db)?;
    }
    let mut def_lu = [0u8; 20];
    format_default_last_updated(card.effective_start_days, &mut def_lu)?;
    let last_updated: &[u8] = if card.has_custom_last_updated {
        text_buf.slice_ref(card.last_updated)
    } else {
        &def_lu
    };
    let member_id_system: &[u8] = if card.has_member_id_system {
        text_buf.slice_ref(card.member_id_system)
    } else {
        DEFAULT_MEMBER_ID_SYSTEM.as_bytes()
    };

    // Deterministic sequential resource:N indices:
    // 0 = Patient, 1 = Organization, 2 = Coverage,
    // optional RelatedPerson (subscriber), optional Practitioner (PCP), optional InsurancePlan.
    let mut next_idx: u8 = 3;
    let subscriber_idx: Option<u8> = if card.has_subscriber_resource() {
        let idx = next_idx;
        next_idx += 1;
        Some(idx)
    } else {
        None
    };
    let pcp_idx: Option<u8> = if card.has_pcp_resource() {
        let idx = next_idx;
        next_idx += 1;
        Some(idx)
    } else {
        None
    };
    let plan_idx: Option<u8> = if card.emits_insurance_plan() {
        let idx = next_idx;
        Some(idx)
    } else {
        None
    };

    b.ws(m, b"{\"resourceType\":\"Bundle\",\"meta\":{\"profile\":[\"");
    b.ws(m, SHC2_BUNDLE_PROFILE);
    b.ws(m, b"\"]}");
    if card.has_bundle_identifier {
        b.ws(m, b",\"identifier\":{");
        if !card.bundle_ident_system.is_empty() {
            b.ws(m, b"\"system\":");
            b.wjstr(m, text_buf.slice_ref(card.bundle_ident_system));
            b.wb(m, b',');
        }
        b.ws(m, b"\"value\":");
        b.wjstr(m, text_buf.slice_ref(card.bundle_ident_value));
        b.wb(m, b'}');
    }
    b.ws(m, b",\"type\":\"collection\"");
    if card.has_bundle_timestamp {
        b.ws(m, b",\"timestamp\":");
        b.wjstr(m, text_buf.slice_ref(card.bundle_timestamp));
    }
    b.ws(m, b",\"entry\":[");

    // -------------------------------------------------------------------------
    // resource:0 — Patient (Shc2InsuranceCardPatient + C4DIC-Patient)
    // -------------------------------------------------------------------------
    b.ws(
        m,
        b"{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Patient\",\"id\":\"0\",\"meta\":{\"lastUpdated\":",
    );
    b.wjstr(m, last_updated);
    b.ws(m, b",\"profile\":[\"");
    b.ws(m, SHC2_PATIENT_PROFILE);
    b.ws(m, b"\",\"");
    b.ws(m, C4DIC_PATIENT_PROFILE);
    b.ws(m, b"\"]},\"identifier\":[{\"type\":{\"coding\":[{\"system\":\"");
    b.ws(m, CS_V2_0203);
    b.ws(m, b"\",\"code\":\"MB\",\"display\":\"Member Number\"}]},\"system\":");
    b.wjstr(m, member_id_system);
    b.ws(m, b",\"value\":");
    b.wjstr(m, text_buf.slice_ref(card.member.member_id));
    b.ws(m, b"}],\"name\":[{\"family\":");
    b.wjstr(m, text_buf.slice_ref(card.member.family));
    b.ws(m, b",\"given\":[");
    for i in 0..card.member.ngiven as usize {
        if i > 0 {
            b.wb(m, b',');
        }
        b.wjstr(m, text_buf.slice_ref(at(&card.member.given, i)));
    }
    b.ws(m, b"]}]");
    if card.member.gender != GENDER_NONE {
        b.ws(m, b",\"gender\":\"");
        b.ws(m, gender_str(card.member.gender));
        b.wb(m, b'"');
    }
    b.ws(m, b",\"birthDate\":\"");
    b.ws(m, &birth_db);
    b.wb(m, b'"');
    if let Some(pi) = pcp_idx {
        b.ws(m, b",\"generalPractitioner\":[{\"reference\":\"resource:");
        b.wu(m, pi as u64);
        b.ws(m, b"\"}]");
    }
    b.ws(m, b"}}");

    // -------------------------------------------------------------------------
    // resource:1 — Organization (Shc2InsuranceCardOrganization + C4DIC-Organization)
    // -------------------------------------------------------------------------
    b.ws(
        m,
        b",{\"fullUrl\":\"resource:1\",\"resource\":{\"resourceType\":\"Organization\",\"id\":\"1\",\"meta\":{\"lastUpdated\":",
    );
    b.wjstr(m, last_updated);
    b.ws(m, b",\"profile\":[\"");
    b.ws(m, SHC2_ORG_PROFILE);
    b.ws(m, b"\",\"");
    b.ws(m, C4DIC_ORG_PROFILE);
    b.ws(m, b"\"]}");
    if !card.payer_id.is_empty() {
        b.ws(m, b",\"identifier\":[{\"type\":{\"coding\":[{\"system\":\"");
        b.ws(m, CS_C4DIC_ID_TYPE);
        b.ws(m, b"\",\"code\":\"payerid\",\"display\":\"Payer ID\"}]},\"value\":");
        b.wjstr(m, text_buf.slice_ref(card.payer_id));
        b.ws(m, b"}]");
    }
    b.ws(m, b",\"active\":true,\"type\":[{\"coding\":[{\"system\":\"");
    b.ws(m, CS_ORG_TYPE);
    b.ws(m, b"\",\"code\":\"pay\",\"display\":\"Payer\"}]}],\"name\":");
    b.wjstr(m, text_buf.slice_ref(card.payer_name));

    let c = &card.contacts;
    if !c.is_empty() {
        b.ws(m, b",\"contact\":[");
        let mut first = true;
        if !c.member_services_phone.is_empty() || !c.payer_website.is_empty() {
            first = false;
            b.ws(m, b"{\"purpose\":{\"coding\":[{\"system\":\"");
            b.ws(m, CS_CONTACT_ENTITY);
            b.ws(m, b"\",\"code\":\"PATINF\",\"display\":\"Patient\"}]},\"telecom\":[");
            let mut tf = true;
            if !c.member_services_phone.is_empty() {
                tf = false;
                b.ws(m, b"{\"system\":\"phone\",\"value\":");
                b.wjstr(m, text_buf.slice_ref(c.member_services_phone));
                b.ws(m, b",\"use\":\"work\"}");
            }
            if !c.payer_website.is_empty() {
                if !tf {
                    b.wb(m, b',');
                }
                b.ws(m, b"{\"system\":\"url\",\"value\":");
                b.wjstr(m, text_buf.slice_ref(c.payer_website));
                b.ws(m, b",\"use\":\"work\"}");
            }
            b.ws(m, b"]}");
        }
        if !c.provider_services_phone.is_empty() {
            emit_org_contact_phone(
                m,
                &mut b,
                &mut first,
                CS_C4DIC_CONTACT_TYPE,
                b"provider",
                b"Provider Service",
                text_buf.slice_ref(c.provider_services_phone),
            );
        }
        if !c.pharmacy_help_phone.is_empty() {
            emit_org_contact_phone(
                m,
                &mut b,
                &mut first,
                CS_C4DIC_CONTACT_TYPE,
                b"pharma",
                b"Pharmacists",
                text_buf.slice_ref(c.pharmacy_help_phone),
            );
        }
        if !c.behavioral_health_phone.is_empty() {
            emit_org_contact_phone(
                m,
                &mut b,
                &mut first,
                CS_CONTACT_PURPOSE,
                b"behavioral-health",
                b"Behavioral Health",
                text_buf.slice_ref(c.behavioral_health_phone),
            );
        }
        if !c.nurse_line_phone.is_empty() {
            emit_org_contact_phone(
                m,
                &mut b,
                &mut first,
                CS_C4DIC_CONTACT_TYPE,
                b"virtual",
                b"Virtual Care Services",
                text_buf.slice_ref(c.nurse_line_phone),
            );
        }
        if !c.claims_address.is_empty() {
            if !first {
                b.wb(m, b',');
            }
            b.ws(m, b"{\"purpose\":{\"coding\":[{\"system\":\"");
            b.ws(m, CS_CONTACT_ENTITY);
            b.ws(
                m,
                b"\",\"code\":\"PAYOR\",\"display\":\"Payor\"}]},\"address\":{\"use\":\"billing\",\"type\":\"postal\",\"text\":",
            );
            b.wjstr(m, text_buf.slice_ref(c.claims_address));
            b.ws(m, b"}}");
        }
        b.wb(m, b']');
    }
    b.ws(m, b"}}");

    // -------------------------------------------------------------------------
    // resource:2 — Coverage (Shc2InsuranceCardCoverage + C4DIC-Coverage)
    // -------------------------------------------------------------------------
    b.ws(
        m,
        b",{\"fullUrl\":\"resource:2\",\"resource\":{\"resourceType\":\"Coverage\",\"id\":\"2\",\"meta\":{\"lastUpdated\":",
    );
    b.wjstr(m, last_updated);
    b.ws(m, b",\"profile\":[\"");
    b.ws(m, SHC2_COV_PROFILE);
    b.ws(m, b"\",\"");
    b.ws(m, C4DIC_COV_PROFILE);
    b.ws(m, b"\"]}");

    if !card.card_note.is_empty() {
        b.ws(m, b",\"extension\":[{\"url\":\"");
        b.ws(m, EXT_C4DIC_ADDL_CARD_INFO);
        b.ws(m, b"\",\"valueAnnotation\":{\"text\":");
        b.wjstr(m, text_buf.slice_ref(card.card_note));
        b.ws(m, b"}}]");
    }

    b.ws(m, b",\"identifier\":[{\"type\":{\"coding\":[{\"system\":\"");
    b.ws(m, CS_V2_0203);
    b.ws(m, b"\",\"code\":\"MB\",\"display\":\"Member Number\"}]},\"system\":");
    b.wjstr(m, member_id_system);
    b.ws(m, b",\"value\":");
    b.wjstr(m, text_buf.slice_ref(card.member.member_id));
    b.ws(m, b",\"assigner\":{\"reference\":\"resource:1\"}}]");

    b.ws(m, b",\"status\":\"");
    b.ws(m, status_str(card.status));
    b.ws(m, b"\",\"type\":");
    emit_plan_type_cc(m, &mut b, text_buf, card.plan_type, &card.plan_type_cc);
    b.ws(m, b",\"subscriber\":{\"reference\":\"resource:");
    b.wu(m, subscriber_idx.unwrap_or(0) as u64);
    b.ws(m, b"\"},\"subscriberId\":");
    b.wjstr(m, text_buf.slice_ref(card.member.subscriber_id));
    b.ws(m, b",\"beneficiary\":{\"reference\":\"resource:0\"},\"relationship\":{\"coding\":[{\"system\":\"");
    b.ws(m, CS_SUB_REL);
    let (rel_c, rel_d) = relationship_code_display(card.member.relationship);
    b.ws(m, b"\",\"code\":\"");
    b.ws(m, rel_c);
    b.ws(m, b"\",\"display\":\"");
    b.ws(m, rel_d);
    b.ws(m, b"\"}]}");
    b.ws(m, b",\"period\":{\"start\":\"");
    b.ws(m, &start_db);
    b.wb(m, b'"');
    if card.has_effective_end {
        b.ws(m, b",\"end\":\"");
        b.ws(m, &end_db);
        b.wb(m, b'"');
    }
    b.ws(m, b"},\"payor\":[{\"reference\":\"resource:1\"}],\"class\":[");

    let mut first_cls = true;
    emit_cov_class(
        m,
        &mut b,
        &mut first_cls,
        b"group",
        b"Group",
        text_buf.slice_ref(card.group_number),
        if card.group_name.is_empty() {
            None
        } else {
            Some(text_buf.slice_ref(card.group_name))
        },
    );
    emit_cov_class(
        m,
        &mut b,
        &mut first_cls,
        b"plan",
        b"Plan",
        text_buf.slice_ref(card.plan_name),
        None,
    );
    if card.pharmacy.present {
        let mut bin_buf = [0u8; 6];
        format_rx_bin(card.pharmacy.rx_bin, &mut bin_buf)?;
        emit_cov_class(
            m,
            &mut b,
            &mut first_cls,
            b"rxbin",
            b"RX BIN",
            &bin_buf,
            if card.pharmacy.pbm_name.is_empty() {
                None
            } else {
                Some(text_buf.slice_ref(card.pharmacy.pbm_name))
            },
        );
        emit_cov_class(
            m,
            &mut b,
            &mut first_cls,
            b"rxpcn",
            b"RX PCN",
            text_buf.slice_ref(card.pharmacy.rx_pcn),
            None,
        );
        if !card.pharmacy.rx_group.is_empty() {
            emit_cov_class(
                m,
                &mut b,
                &mut first_cls,
                b"rxgroup",
                b"RX Group",
                text_buf.slice_ref(card.pharmacy.rx_group),
                None,
            );
        }
        if !card.pharmacy.rx_id.is_empty() {
            emit_cov_class(
                m,
                &mut b,
                &mut first_cls,
                b"rxid",
                b"RX Id",
                text_buf.slice_ref(card.pharmacy.rx_id),
                None,
            );
        }
    }
    b.wb(m, b']');

    if card.ncost > 0 {
        b.ws(m, b",\"costToBeneficiary\":[");
        for i in 0..card.ncost as usize {
            if i > 0 {
                b.wb(m, b',');
            }
            let e = at_cost(&card.cost_sharing, i);
            b.ws(m, b"{\"type\":");
            emit_benefit_type_cc(m, &mut b, text_buf, &e, is_plan_limit_benefit(e.benefit));
            if cost_uses_direct_money(&e) {
                b.ws(m, b",\"valueMoney\":{\"value\":");
                emit_cents_decimal(m, &mut b, e.value);
                b.ws(m, b",\"currency\":\"USD\"}");
            } else {
                let mut tmp = Buf::new(m, 160)?;
                format_c4dic_cost_string(m, &mut tmp, text_buf, &e);
                if tmp.oom {
                    return Err(limit("out of memory"));
                }
                b.ws(m, b",\"valueMoney\":{\"extension\":[{\"url\":\"");
                b.ws(m, EXT_C4DIC_COST_STRING);
                b.ws(m, b"\",\"valueString\":");
                b.wjstr(m, tmp.as_slice());
                b.ws(m, b"}]}");
            }
            b.wb(m, b'}');
        }
        b.wb(m, b']');
    }
    b.ws(m, b"}}");

    // -------------------------------------------------------------------------
    // Optional RelatedPerson (non-self Policy Subscriber)
    // -------------------------------------------------------------------------
    if let Some(si) = subscriber_idx {
        b.ws(m, b",{\"fullUrl\":\"resource:");
        b.wu(m, si as u64);
        b.ws(m, b"\",\"resource\":{\"resourceType\":\"RelatedPerson\",\"id\":\"");
        b.wu(m, si as u64);
        b.ws(m, b"\",\"meta\":{\"profile\":[\"");
        b.ws(m, SHC2_SUBSCRIBER_PROFILE);
        b.ws(m, b"\"]},\"patient\":{\"reference\":\"resource:0\"},\"name\":[{\"text\":");
        b.wjstr(m, text_buf.slice_ref(card.member.subscriber_name));
        b.ws(m, b"}]}}");
    }

    // -------------------------------------------------------------------------
    // Optional Practitioner (Primary Care Provider / PCP)
    // -------------------------------------------------------------------------
    if let Some(pi) = pcp_idx {
        b.ws(m, b",{\"fullUrl\":\"resource:");
        b.wu(m, pi as u64);
        b.ws(m, b"\",\"resource\":{\"resourceType\":\"Practitioner\",\"id\":\"");
        b.wu(m, pi as u64);
        b.ws(m, b"\",\"meta\":{\"profile\":[\"");
        b.ws(m, SHC2_PCP_PROFILE);
        b.ws(m, b"\"]}");
        if !card.pcp_name.is_empty() {
            b.ws(m, b",\"name\":[{\"text\":");
            b.wjstr(m, text_buf.slice_ref(card.pcp_name));
            b.ws(m, b"}]");
        }
        if !card.pcp_phone.is_empty() {
            b.ws(m, b",\"telecom\":[{\"system\":\"phone\",\"value\":");
            b.wjstr(m, text_buf.slice_ref(card.pcp_phone));
            b.ws(m, b",\"use\":\"work\"}]");
        }
        b.ws(m, b"}}");
    }

    // -------------------------------------------------------------------------
    // Optional InsurancePlan (SBC Benefit Cost-Sharing Summary)
    // -------------------------------------------------------------------------
    if let Some(pli) = plan_idx {
        b.ws(m, b",{\"fullUrl\":\"resource:");
        b.wu(m, pli as u64);
        b.ws(m, b"\",\"resource\":{\"resourceType\":\"InsurancePlan\",\"id\":\"");
        b.wu(m, pli as u64);
        b.ws(m, b"\",\"meta\":{\"profile\":[\"");
        b.ws(m, SHC2_PLAN_PROFILE);
        b.ws(m, b"\"]},\"status\":\"");
        b.ws(m, insurance_plan_status_str(card.status));
        b.ws(m, b"\",\"type\":[");
        emit_plan_type_cc(m, &mut b, text_buf, card.plan_type, &card.plan_type_cc);
        b.ws(m, b"],\"name\":");
        b.wjstr(m, text_buf.slice_ref(card.plan_name));
        b.ws(m, b",\"period\":{\"start\":\"");
        b.ws(m, &start_db);
        b.wb(m, b'"');
        if card.has_effective_end {
            b.ws(m, b",\"end\":\"");
            b.ws(m, &end_db);
            b.wb(m, b'"');
        }
        b.ws(m, b"},\"ownedBy\":{\"reference\":\"resource:1\"},\"plan\":[{\"identifier\":[{\"value\":");
        b.wjstr(m, text_buf.slice_ref(card.group_number));
        b.ws(m, b"}],\"type\":");
        emit_plan_type_cc(m, &mut b, text_buf, card.plan_type, &card.plan_type_cc);

        // generalCost: deductible-ind(10), deductible-fam(11), oop-max-ind(12), oop-max-fam(13)
        let mut has_general = false;
        for i in 0..card.ncost as usize {
            if is_plan_limit_benefit(at_cost(&card.cost_sharing, i).benefit) {
                has_general = true;
                break;
            }
        }
        if has_general {
            b.ws(m, b",\"generalCost\":[");
            let mut first_g = true;
            for i in 0..card.ncost as usize {
                let e = at_cost(&card.cost_sharing, i);
                if !is_plan_limit_benefit(e.benefit) {
                    continue;
                }
                if !first_g {
                    b.wb(m, b',');
                }
                first_g = false;
                let (_, n_disp) = network_code_display(e.network);
                b.ws(m, b"{\"type\":");
                emit_benefit_type_cc(m, &mut b, text_buf, &e, true);
                b.ws(m, b",\"cost\":{\"value\":");
                if e.kind == KIND_NO_CHARGE {
                    b.wb(m, b'0');
                } else {
                    emit_cents_decimal(m, &mut b, e.value);
                }
                b.ws(m, b",\"currency\":\"USD\"},\"comment\":");
                if e.note.is_empty() {
                    b.wjstr(m, n_disp);
                } else {
                    let mut tmp = Buf::new(m, 160)?;
                    tmp.ws(m, n_disp);
                    tmp.ws(m, b"; ");
                    tmp.ws(m, text_buf.slice_ref(e.note));
                    if tmp.oom {
                        return Err(limit("out of memory"));
                    }
                    b.wjstr(m, tmp.as_slice());
                }
                b.wb(m, b'}');
            }
            b.wb(m, b']');
        }

        // specificCost: medical (0..=4, 8, 9), pharmacy (5..=7), other (custom 15)
        let mut has_specific = false;
        for i in 0..card.ncost as usize {
            let ben = at_cost(&card.cost_sharing, i).benefit;
            if !is_plan_limit_benefit(ben) {
                has_specific = true;
                break;
            }
        }
        if has_specific {
            b.ws(m, b",\"specificCost\":[");
            let mut first_cat = true;
            emit_specific_cost_category(m, &mut b, text_buf, card, 0, &mut first_cat);
            emit_specific_cost_category(m, &mut b, text_buf, card, 1, &mut first_cat);
            emit_specific_cost_category(m, &mut b, text_buf, card, 2, &mut first_cat);
            b.wb(m, b']');
        }

        b.ws(m, b"}]}}");
    }

    b.ws(m, b"]}");

    if b.oom {
        return Err(limit("out of memory rendering FHIR bundle"));
    }

    let bundle_bytes = b.as_slice();
    let mut env = Buf::new(m, bundle_bytes.len().saturating_add(512))?;
    emit_card_contents_with_shl(
        m,
        &mut env,
        Some(bundle_bytes),
        text_buf,
        if card.shlink.present { Some(&card.shlink) } else { None },
    )?;
    if env.oom {
        return Err(limit("out of memory wrapping card contents"));
    }
    Ok(env.into_slice())
}
