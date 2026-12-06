//! Deterministic FHIR R4 Bundle JSON renderer for `insurance-card`
//! (CARIN Digital Insurance Card STU1.1 `C4DICCoverage` + SBC `InsurancePlan`).
//! Pure integer formatting, zero floats, zero panics, fixed key order.

use crate::model::*;
use shc2_codec_kit::{at, emit_shlink_json, limit, Buf, Mem, R};

const C4DIC_PATIENT_PROFILE: &[u8] =
    b"http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient";
const C4DIC_ORG_PROFILE: &[u8] =
    b"http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Organization";
const C4DIC_COV_PROFILE: &[u8] =
    b"http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Coverage";

const CS_V2_0203: &[u8] = b"http://terminology.hl7.org/CodeSystem/v2-0203";
const CS_ORG_TYPE: &[u8] = b"http://terminology.hl7.org/CodeSystem/organization-type";
const CS_C4DIC_ID_TYPE: &[u8] =
    b"http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType";
const CS_V3_ACT: &[u8] = b"http://terminology.hl7.org/CodeSystem/v3-ActCode";
const CS_SUB_REL: &[u8] = b"http://terminology.hl7.org/CodeSystem/subscriber-relationship";
const CS_COV_CLASS: &[u8] = b"http://terminology.hl7.org/CodeSystem/coverage-class";
const CS_COPAY_TYPE: &[u8] = b"http://terminology.hl7.org/CodeSystem/coverage-copay-type";
const CS_APPLICABILITY: &[u8] = b"http://terminology.hl7.org/CodeSystem/applicability";
const CS_UCUM: &[u8] = b"http://unitsofmeasure.org";
const CS_ISO_4217: &[u8] = b"urn:iso:std:iso:4217";

const CS_PLAN_TYPE: &[u8] = b"https://lab.smarthealth.cards/CodeSystem/insurance-plan-type";
const CS_BENEFIT_TYPE: &[u8] = b"https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type";
const CS_BENEFIT_CAT: &[u8] =
    b"https://lab.smarthealth.cards/CodeSystem/insurance-benefit-category";
const CS_COST_KIND: &[u8] = b"https://lab.smarthealth.cards/CodeSystem/insurance-cost-kind";

const EXT_CONTACT_ROLE: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/insurance-contact-role";
const EXT_SUBSCRIBER_NAME: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/insurance-subscriber-name";
const EXT_PBM_NAME: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/insurance-pbm-name";
const EXT_PCP: &[u8] = b"https://lab.smarthealth.cards/StructureDefinition/insurance-pcp";
const EXT_CARD_NOTE: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/insurance-card-note";
const EXT_COST_NETWORK: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/insurance-cost-network";
const EXT_COST_KIND: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/insurance-cost-kind";
const EXT_COST_NOTE: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/insurance-cost-note";

#[inline(never)]
fn emit_cents_decimal<M: Mem>(m: &mut M, b: &mut Buf, cents_total: u32) {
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
fn emit_telecom_item<M: Mem>(
    m: &mut M,
    b: &mut Buf,
    first: &mut bool,
    role: &[u8],
    system: &[u8],
    value: &[u8],
) {
    if !*first {
        b.wb(m, b',');
    }
    *first = false;
    b.ws(m, b"{\"extension\":[{\"url\":\"");
    b.ws(m, EXT_CONTACT_ROLE);
    b.ws(m, b"\",\"valueCode\":\"");
    b.ws(m, role);
    b.ws(m, b"\"}],\"system\":\"");
    b.ws(m, system);
    b.ws(m, b"\",\"value\":");
    b.wjstr(m, value);
    b.ws(m, b",\"use\":\"work\"}");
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
        KIND_COPAY_CENTS => {
            b.ws(m, b"{\"value\":");
            emit_cents_decimal(m, b, e.value);
            b.ws(m, b",\"unit\":\"USD\",\"system\":\"");
            b.ws(m, CS_ISO_4217);
            b.ws(m, b"\",\"code\":\"USD\"}");
        }
        KIND_AMOUNT_DOLLARS => {
            b.ws(m, b"{\"value\":");
            b.wu(m, e.value as u64);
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
    // Check if any entry belongs to this category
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
    // Entries are sorted by (benefit, benefit_cc, network), so identical benefits are adjacent!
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
            let (b_slug, b_disp, _, _) = benefit_meta(e.benefit);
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
            b.ws(m, b",\"value\":");
            emit_cost_value_quantity(m, b, &ce);
            b.wb(m, b'}');
            i += 1;
        }
        b.ws(m, b"]}");
    }
    b.ws(m, b"]}");
}

#[inline(never)]
pub fn render_bundle<M: Mem>(m: &mut M, text_buf: &Buf, card: &InsuranceCard) -> R<&'static [u8]> {
    let mut b = Buf::new(m, 4096)?;

    let mut birth_db = [0u8; 10];
    format_iso_date(card.member.birth_days, &mut birth_db)?;
    let mut start_db = [0u8; 10];
    format_iso_date(card.effective_start_days, &mut start_db)?;
    let mut end_db = [0u8; 10];
    if card.has_effective_end {
        format_iso_date(card.effective_end_days, &mut end_db)?;
    }

    if card.shlink.present {
        b.ws(m, b"{\"bundle\":");
    }

    b.ws(m, b"{\"resourceType\":\"Bundle\",\"type\":\"collection\",\"entry\":[");

    // -------------------------------------------------------------------------
    // resource:0 — Patient (C4DIC-Patient)
    // -------------------------------------------------------------------------
    b.ws(m, b"{\"fullUrl\":\"resource:0\",\"resource\":{\"resourceType\":\"Patient\",\"id\":\"0\",\"meta\":{\"profile\":[\"");
    b.ws(m, C4DIC_PATIENT_PROFILE);
    b.ws(m, b"\"]},\"identifier\":[{\"type\":{\"coding\":[{\"system\":\"");
    b.ws(m, CS_V2_0203);
    b.ws(m, b"\",\"code\":\"MB\",\"display\":\"Member Number\"}]},\"value\":");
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
    b.ws(m, b"\"}}");

    // -------------------------------------------------------------------------
    // resource:1 — Organization (Payer, C4DIC-Organization)
    // -------------------------------------------------------------------------
    b.ws(m, b",{\"fullUrl\":\"resource:1\",\"resource\":{\"resourceType\":\"Organization\",\"id\":\"1\",\"meta\":{\"profile\":[\"");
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
    let has_telecom = !c.member_services_phone.is_empty()
        || !c.provider_services_phone.is_empty()
        || !c.pharmacy_help_phone.is_empty()
        || !c.behavioral_health_phone.is_empty()
        || !c.nurse_line_phone.is_empty()
        || !c.payer_website.is_empty();
    if has_telecom {
        b.ws(m, b",\"telecom\":[");
        let mut first = true;
        if !c.member_services_phone.is_empty() {
            emit_telecom_item(
                m,
                &mut b,
                &mut first,
                b"member-services",
                b"phone",
                text_buf.slice_ref(c.member_services_phone),
            );
        }
        if !c.provider_services_phone.is_empty() {
            emit_telecom_item(
                m,
                &mut b,
                &mut first,
                b"provider-services",
                b"phone",
                text_buf.slice_ref(c.provider_services_phone),
            );
        }
        if !c.pharmacy_help_phone.is_empty() {
            emit_telecom_item(
                m,
                &mut b,
                &mut first,
                b"pharmacy-help",
                b"phone",
                text_buf.slice_ref(c.pharmacy_help_phone),
            );
        }
        if !c.behavioral_health_phone.is_empty() {
            emit_telecom_item(
                m,
                &mut b,
                &mut first,
                b"behavioral-health",
                b"phone",
                text_buf.slice_ref(c.behavioral_health_phone),
            );
        }
        if !c.nurse_line_phone.is_empty() {
            emit_telecom_item(
                m,
                &mut b,
                &mut first,
                b"nurse-line",
                b"phone",
                text_buf.slice_ref(c.nurse_line_phone),
            );
        }
        if !c.payer_website.is_empty() {
            emit_telecom_item(
                m,
                &mut b,
                &mut first,
                b"payer-website",
                b"url",
                text_buf.slice_ref(c.payer_website),
            );
        }
        b.wb(m, b']');
    }
    if !c.claims_address.is_empty() {
        b.ws(m, b",\"address\":[{\"use\":\"billing\",\"text\":");
        b.wjstr(m, text_buf.slice_ref(c.claims_address));
        b.ws(m, b"}]");
    }
    b.ws(m, b"}}");

    // -------------------------------------------------------------------------
    // resource:2 — Coverage (C4DIC-Coverage)
    // -------------------------------------------------------------------------
    b.ws(m, b",{\"fullUrl\":\"resource:2\",\"resource\":{\"resourceType\":\"Coverage\",\"id\":\"2\",\"meta\":{\"profile\":[\"");
    b.ws(m, C4DIC_COV_PROFILE);
    b.ws(m, b"\"]}");

    let has_sub_name = !card.member.subscriber_name.is_empty();
    let has_pbm = card.pharmacy.present && !card.pharmacy.pbm_name.is_empty();
    let has_pcp = !card.pcp_name.is_empty() || !card.pcp_phone.is_empty();
    let has_card_note = !card.card_note.is_empty();
    if has_sub_name || has_pbm || has_pcp || has_card_note {
        b.ws(m, b",\"extension\":[");
        let mut first = true;
        if has_sub_name {
            b.ws(m, b"{\"url\":\"");
            b.ws(m, EXT_SUBSCRIBER_NAME);
            b.ws(m, b"\",\"valueString\":");
            b.wjstr(m, text_buf.slice_ref(card.member.subscriber_name));
            b.wb(m, b'}');
            first = false;
        }
        if has_pbm {
            if !first {
                b.wb(m, b',');
            }
            b.ws(m, b"{\"url\":\"");
            b.ws(m, EXT_PBM_NAME);
            b.ws(m, b"\",\"valueString\":");
            b.wjstr(m, text_buf.slice_ref(card.pharmacy.pbm_name));
            b.wb(m, b'}');
            first = false;
        }
        if has_pcp {
            if !first {
                b.wb(m, b',');
            }
            b.ws(m, b"{\"url\":\"");
            b.ws(m, EXT_PCP);
            b.ws(m, b"\",\"extension\":[");
            let mut pf = true;
            if !card.pcp_name.is_empty() {
                b.ws(m, b"{\"url\":\"name\",\"valueString\":");
                b.wjstr(m, text_buf.slice_ref(card.pcp_name));
                b.wb(m, b'}');
                pf = false;
            }
            if !card.pcp_phone.is_empty() {
                if !pf {
                    b.wb(m, b',');
                }
                b.ws(m, b"{\"url\":\"phone\",\"valueString\":");
                b.wjstr(m, text_buf.slice_ref(card.pcp_phone));
                b.wb(m, b'}');
            }
            b.ws(m, b"]}");
            first = false;
        }
        if has_card_note {
            if !first {
                b.wb(m, b',');
            }
            b.ws(m, b"{\"url\":\"");
            b.ws(m, EXT_CARD_NOTE);
            b.ws(m, b"\",\"valueString\":");
            b.wjstr(m, text_buf.slice_ref(card.card_note));
            b.wb(m, b'}');
        }
        b.wb(m, b']');
    }

    b.ws(m, b",\"status\":\"");
    b.ws(m, status_str(card.status));
    b.ws(m, b"\",\"type\":");
    emit_plan_type_cc(m, &mut b, text_buf, card.plan_type, &card.plan_type_cc);
    b.ws(m, b",\"subscriberId\":");
    b.wjstr(m, text_buf.slice_ref(card.member.subscriber_id));
    b.ws(m, b",\"beneficiary\":{\"reference\":\"resource:0\"},\"relationship\":");
    if card.member.relationship == REL_CUSTOM {
        emit_custom_cc(m, &mut b, text_buf, &card.member.relationship_cc);
    } else {
        b.ws(m, b"{\"coding\":[{\"system\":\"");
        b.ws(m, CS_SUB_REL);
        let (rel_c, rel_d) = relationship_code_display(card.member.relationship);
        b.ws(m, b"\",\"code\":\"");
        b.ws(m, rel_c);
        b.ws(m, b"\",\"display\":\"");
        b.ws(m, rel_d);
        b.ws(m, b"\"}]}");
    }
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
        emit_cov_class(m, &mut b, &mut first_cls, b"rxbin", b"RX BIN", &bin_buf, None);
        emit_cov_class(
            m,
            &mut b,
            &mut first_cls,
            b"rxpcn",
            b"RX PCN",
            text_buf.slice_ref(card.pharmacy.rx_pcn),
            None,
        );
        emit_cov_class(
            m,
            &mut b,
            &mut first_cls,
            b"rxgroup",
            b"RX Group",
            text_buf.slice_ref(card.pharmacy.rx_group),
            None,
        );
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
            let (n_code, _) = network_code_display(e.network);
            let (k_code, _) = cost_kind_code_display(e.kind);

            b.ws(m, b"{\"extension\":[{\"url\":\"");
            b.ws(m, EXT_COST_NETWORK);
            b.ws(m, b"\",\"valueCode\":\"");
            b.ws(m, n_code);
            b.ws(m, b"\"},{\"url\":\"");
            b.ws(m, EXT_COST_KIND);
            b.ws(m, b"\",\"valueCode\":\"");
            b.ws(m, k_code);
            b.ws(m, b"\"}");
            if !e.note.is_empty() {
                b.ws(m, b",{\"url\":\"");
                b.ws(m, EXT_COST_NOTE);
                b.ws(m, b"\",\"valueString\":");
                b.wjstr(m, text_buf.slice_ref(e.note));
                b.wb(m, b'}');
            }
            b.ws(m, b"],\"type\":");
            if e.benefit == BENEFIT_CUSTOM {
                emit_custom_cc(m, &mut b, text_buf, &e.benefit_cc);
            } else {
                let (b_slug, b_disp, std_code, std_disp) = benefit_meta(e.benefit);
                b.ws(m, b"{\"coding\":[");
                if !std_code.is_empty() {
                    b.ws(m, b"{\"system\":\"");
                    b.ws(m, CS_COPAY_TYPE);
                    b.ws(m, b"\",\"code\":\"");
                    b.ws(m, std_code);
                    b.ws(m, b"\",\"display\":\"");
                    b.ws(m, std_disp);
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
                b.ws(m, b"\"}");
            }

            match e.kind {
                KIND_COPAY_CENTS => {
                    b.ws(m, b",\"valueMoney\":{\"value\":");
                    emit_cents_decimal(m, &mut b, e.value);
                    b.ws(m, b",\"currency\":\"USD\"}");
                }
                KIND_AMOUNT_DOLLARS => {
                    b.ws(m, b",\"valueMoney\":{\"value\":");
                    b.wu(m, e.value as u64);
                    b.ws(m, b",\"currency\":\"USD\"}");
                }
                KIND_NO_CHARGE => {
                    b.ws(m, b",\"valueMoney\":{\"value\":0,\"currency\":\"USD\"}");
                }
                _ => {
                    b.ws(m, b",\"valueQuantity\":{\"value\":");
                    b.wu(m, e.value as u64);
                    b.ws(m, b",\"unit\":\"%\",\"system\":\"");
                    b.ws(m, CS_UCUM);
                    b.ws(m, b"\",\"code\":\"%\"}");
                }
            }
            b.wb(m, b'}');
        }
        b.wb(m, b']');
    }
    b.ws(m, b"}}");

    // -------------------------------------------------------------------------
    // resource:3 — Optional InsurancePlan (SBC Benefit Cost-Sharing Summary)
    // -------------------------------------------------------------------------
    if card.emits_insurance_plan() {
        b.ws(m, b",{\"fullUrl\":\"resource:3\",\"resource\":{\"resourceType\":\"InsurancePlan\",\"id\":\"3\",\"status\":\"");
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
            let ben = at_cost(&card.cost_sharing, i).benefit;
            if ben >= 10 && ben < BENEFIT_CUSTOM {
                has_general = true;
                break;
            }
        }
        if has_general {
            b.ws(m, b",\"generalCost\":[");
            let mut first_g = true;
            for i in 0..card.ncost as usize {
                let e = at_cost(&card.cost_sharing, i);
                if e.benefit < 10 || e.benefit >= BENEFIT_CUSTOM {
                    continue;
                }
                if !first_g {
                    b.wb(m, b',');
                }
                first_g = false;
                let (b_slug, b_disp, _, _) = benefit_meta(e.benefit);
                let (_, n_disp) = network_code_display(e.network);
                b.ws(m, b"{\"type\":{\"coding\":[{\"system\":\"");
                b.ws(m, CS_BENEFIT_TYPE);
                b.ws(m, b"\",\"code\":\"");
                b.ws(m, b_slug);
                b.ws(m, b"\",\"display\":\"");
                b.ws(m, b_disp);
                b.ws(m, b"\"}],\"text\":\"");
                b.ws(m, b_disp);
                b.ws(m, b" (");
                b.ws(m, n_disp);
                b.ws(m, b")\"}");
                if e.kind == KIND_AMOUNT_DOLLARS || e.kind == KIND_COPAY_CENTS || e.kind == KIND_NO_CHARGE {
                    b.ws(m, b",\"cost\":{\"value\":");
                    match e.kind {
                        KIND_COPAY_CENTS => emit_cents_decimal(m, &mut b, e.value),
                        KIND_AMOUNT_DOLLARS => b.wu(m, e.value as u64),
                        _ => b.wb(m, b'0'),
                    }
                    b.ws(m, b",\"currency\":\"USD\"}");
                }
                b.ws(m, b",\"comment\":");
                if e.note.is_empty() {
                    b.wjstr(m, n_disp);
                } else {
                    // Build "<n_disp>; <note>"
                    let mut tmp = Buf::new(m, 128)?;
                    tmp.s(m, n_disp)?;
                    tmp.s(m, b"; ")?;
                    tmp.s(m, text_buf.slice_ref(e.note))?;
                    b.wjstr(m, tmp.as_slice());
                }
                b.wb(m, b'}');
            }
            b.wb(m, b']');
        }

        // specificCost: medical (0..=4, 8, 9), pharmacy (5..=7), and other (custom CodeableConcept)
        let mut has_specific = false;
        for i in 0..card.ncost as usize {
            let ben = at_cost(&card.cost_sharing, i).benefit;
            if ben < 10 || ben == BENEFIT_CUSTOM {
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

    if card.shlink.present {
        b.ws(m, b",\"shlink\":");
        emit_shlink_json(m, &mut b, text_buf, &card.shlink);
        b.wb(m, b'}');
    }

    if b.oom {
        return Err(limit("out of memory rendering FHIR Bundle"));
    }
    Ok(b.into_slice())
}
