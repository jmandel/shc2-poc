//! Strict, zero-float, zero-panic JSON input parser for `InsuranceCard` (`shc_encode`).
//! Rejects unknown fields, duplicate object keys, invalid dates, out-of-range integers,
//! control characters, and duplicate `(benefit, network)` cost-sharing entries.

use crate::model::*;
use shc2_codec_kit::{
    malformed, parse_shlink_json, put, Buf, JsonReader, Mem, StrRef, R,
};

fn mark_seen(seen: &mut u32, bit: u32) -> R<()> {
    let mask = 1u32 << bit;
    if (*seen & mask) != 0 {
        return Err(malformed("duplicate JSON key"));
    }
    *seen |= mask;
    Ok(())
}

fn parse_text_field<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    max_len: usize,
) -> R<StrRef> {
    let sr = r.parse_str(m, pool, max_len)?;
    validate_text(pool.slice_ref(sr), max_len)?;
    Ok(sr)
}

fn parse_custom_coding<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
) -> R<CustomCoding> {
    let mut c = CustomCoding::default();
    let mut seen = 0u32;
    r.read_object(|jr, key| {
        if key == b"system" {
            mark_seen(&mut seen, 0)?;
            c.system = parse_text_field(jr, m, pool, MAX_CODING_SYSTEM_LEN)?;
        } else if key == b"code" {
            mark_seen(&mut seen, 1)?;
            c.code = parse_text_field(jr, m, pool, MAX_CODING_CODE_LEN)?;
        } else if key == b"display" {
            mark_seen(&mut seen, 2)?;
            c.display = parse_text_field(jr, m, pool, MAX_CODING_DISPLAY_LEN)?;
        } else {
            return Err(malformed("unknown field in Coding object"));
        }
        Ok(())
    })?;
    if c.is_empty() {
        return Err(malformed("Coding must specify at least one of system, code, or display"));
    }
    Ok(c)
}

fn parse_custom_cc<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
) -> R<CustomCC> {
    let mut cc = CustomCC::default();
    let mut seen = 0u32;
    r.read_object(|jr, key| {
        if key == b"coding" {
            mark_seen(&mut seen, 0)?;
            let mut n = 0usize;
            jr.read_array(|ar| {
                if n >= MAX_CC_CODINGS {
                    return Err(malformed("CodeableConcept.coding exceeds 4 entries"));
                }
                let c = parse_custom_coding(ar, m, pool)?;
                put(&mut cc.codings, n, c);
                n += 1;
                Ok(())
            })?;
            if n == 0 {
                return Err(malformed("CodeableConcept.coding must not be empty"));
            }
            cc.ncoding = n as u8;
        } else if key == b"text" {
            mark_seen(&mut seen, 1)?;
            cc.text = parse_text_field(jr, m, pool, MAX_CC_TEXT_LEN)?;
        } else {
            return Err(malformed("unknown field in CodeableConcept object"));
        }
        Ok(())
    })?;
    if cc.is_empty() {
        return Err(malformed("CodeableConcept must specify coding and/or text"));
    }
    Ok(cc)
}

fn parse_member<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    out: &mut Member,
) -> R<()> {
    let mut seen = 0u32;
    r.read_object(|jr, key| {
        if key == b"family" {
            mark_seen(&mut seen, 0)?;
            out.family = parse_text_field(jr, m, pool, MAX_NAME_LEN)?;
        } else if key == b"given" {
            mark_seen(&mut seen, 1)?;
            let mut n = 0usize;
            jr.read_array(|ar| {
                if n >= MAX_GIVEN {
                    return Err(malformed("member.given exceeds 4 entries"));
                }
                let g = parse_text_field(ar, m, pool, MAX_NAME_LEN)?;
                put(&mut out.given, n, g);
                n += 1;
                Ok(())
            })?;
            if n == 0 {
                return Err(malformed("member.given must have at least 1 entry"));
            }
            out.ngiven = n as u8;
        } else if key == b"birthDate" {
            mark_seen(&mut seen, 2)?;
            let sr = jr.parse_str(m, pool, 16)?;
            out.birth_days = parse_iso_date(pool.slice_ref(sr))?;
        } else if key == b"gender" {
            mark_seen(&mut seen, 3)?;
            let sr = jr.parse_str(m, pool, 16)?;
            out.gender = parse_gender(pool.slice_ref(sr))?;
        } else if key == b"memberId" {
            mark_seen(&mut seen, 4)?;
            out.member_id = parse_text_field(jr, m, pool, MAX_ID_LEN)?;
        } else if key == b"subscriberId" {
            mark_seen(&mut seen, 5)?;
            out.subscriber_id = parse_text_field(jr, m, pool, MAX_ID_LEN)?;
        } else if key == b"relationship" {
            mark_seen(&mut seen, 6)?;
            if jr.peek() == Some(b'{') {
                out.relationship = REL_CUSTOM;
                out.relationship_cc = parse_custom_cc(jr, m, pool)?;
            } else {
                let sr = jr.parse_str(m, pool, 16)?;
                out.relationship = parse_relationship(pool.slice_ref(sr))?;
            }
        } else if key == b"subscriberName" {
            mark_seen(&mut seen, 7)?;
            out.subscriber_name = parse_text_field(jr, m, pool, MAX_SUBSCRIBER_NAME_LEN)?;
        } else {
            return Err(malformed("unknown field in member object"));
        }
        Ok(())
    })?;

    // Required: family(0), given(1), birthDate(2), memberId(4), subscriberId(5), relationship(6)
    const REQ: u32 = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 4) | (1 << 5) | (1 << 6);
    if (seen & REQ) != REQ {
        return Err(malformed("missing required field in member"));
    }
    Ok(())
}

fn parse_pharmacy<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    out: &mut Pharmacy,
) -> R<()> {
    let mut seen = 0u32;
    out.present = true;
    r.read_object(|jr, key| {
        if key == b"rxBin" {
            mark_seen(&mut seen, 0)?;
            let sr = jr.parse_str(m, pool, 12)?;
            out.rx_bin = parse_rx_bin(pool.slice_ref(sr))?;
        } else if key == b"rxPcn" {
            mark_seen(&mut seen, 1)?;
            out.rx_pcn = parse_text_field(jr, m, pool, MAX_RX_SHORT_LEN)?;
        } else if key == b"rxGroup" {
            mark_seen(&mut seen, 2)?;
            out.rx_group = parse_text_field(jr, m, pool, MAX_RX_SHORT_LEN)?;
        } else if key == b"rxId" {
            mark_seen(&mut seen, 3)?;
            out.rx_id = parse_text_field(jr, m, pool, MAX_ID_LEN)?;
        } else if key == b"pbmName" {
            mark_seen(&mut seen, 4)?;
            out.pbm_name = parse_text_field(jr, m, pool, MAX_PBM_NAME_LEN)?;
        } else {
            return Err(malformed("unknown field in pharmacy object"));
        }
        Ok(())
    })?;

    const REQ: u32 = (1 << 0) | (1 << 1) | (1 << 2);
    if (seen & REQ) != REQ {
        return Err(malformed("missing required field in pharmacy"));
    }
    Ok(())
}

fn parse_contacts<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
    out: &mut Contacts,
) -> R<()> {
    let mut seen = 0u32;
    r.read_object(|jr, key| {
        if key == b"memberServicesPhone" {
            mark_seen(&mut seen, 0)?;
            out.member_services_phone = parse_text_field(jr, m, pool, MAX_PHONE_LEN)?;
        } else if key == b"providerServicesPhone" {
            mark_seen(&mut seen, 1)?;
            out.provider_services_phone = parse_text_field(jr, m, pool, MAX_PHONE_LEN)?;
        } else if key == b"pharmacyHelpPhone" {
            mark_seen(&mut seen, 2)?;
            out.pharmacy_help_phone = parse_text_field(jr, m, pool, MAX_PHONE_LEN)?;
        } else if key == b"behavioralHealthPhone" {
            mark_seen(&mut seen, 3)?;
            out.behavioral_health_phone = parse_text_field(jr, m, pool, MAX_PHONE_LEN)?;
        } else if key == b"nurseLinePhone" {
            mark_seen(&mut seen, 4)?;
            out.nurse_line_phone = parse_text_field(jr, m, pool, MAX_PHONE_LEN)?;
        } else if key == b"claimsAddress" {
            mark_seen(&mut seen, 5)?;
            out.claims_address = parse_text_field(jr, m, pool, MAX_ADDRESS_LEN)?;
        } else if key == b"payerWebsite" {
            mark_seen(&mut seen, 6)?;
            out.payer_website = parse_text_field(jr, m, pool, MAX_WEBSITE_LEN)?;
        } else {
            return Err(malformed("unknown field in contacts object"));
        }
        Ok(())
    })?;

    if out.is_empty() {
        return Err(malformed("contacts object must specify at least one field"));
    }
    Ok(())
}

fn parse_cost_entry<M: Mem>(
    r: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
) -> R<CostSharingEntry> {
    let mut e = CostSharingEntry::default();
    let mut seen = 0u32;
    let mut raw_val = 0u64;
    r.read_object(|jr, key| {
        if key == b"benefit" {
            mark_seen(&mut seen, 0)?;
            if jr.peek() == Some(b'{') {
                e.benefit = BENEFIT_CUSTOM;
                e.benefit_cc = parse_custom_cc(jr, m, pool)?;
            } else {
                let sr = jr.parse_str(m, pool, 32)?;
                e.benefit = parse_benefit(pool.slice_ref(sr))?;
            }
        } else if key == b"network" {
            mark_seen(&mut seen, 1)?;
            let sr = jr.parse_str(m, pool, 24)?;
            e.network = parse_network(pool.slice_ref(sr))?;
        } else if key == b"kind" {
            mark_seen(&mut seen, 2)?;
            let sr = jr.parse_str(m, pool, 32)?;
            e.kind = parse_cost_kind(pool.slice_ref(sr))?;
        } else if key == b"value" {
            mark_seen(&mut seen, 3)?;
            raw_val = jr.parse_u64()?;
        } else if key == b"note" {
            mark_seen(&mut seen, 4)?;
            e.note = parse_text_field(jr, m, pool, MAX_COST_NOTE_LEN)?;
        } else {
            return Err(malformed("unknown field in costSharing entry"));
        }
        Ok(())
    })?;

    const REQ: u32 = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3);
    if (seen & REQ) != REQ {
        return Err(malformed("missing required field in costSharing entry"));
    }
    e.value = validate_cost_value(e.kind, raw_val)?;
    Ok(e)
}

pub fn parse_model_json<M: Mem>(
    m: &mut M,
    input: &[u8],
    pool: &mut Buf,
    card: &mut InsuranceCard,
) -> R<()> {
    *card = InsuranceCard::empty();
    let mut jr = JsonReader::new(input);
    let mut seen = 0u32;

    jr.read_object(|r, key| {
        if key == b"member" {
            mark_seen(&mut seen, 0)?;
            parse_member(r, m, pool, &mut card.member)?;
        } else if key == b"payerName" {
            mark_seen(&mut seen, 1)?;
            card.payer_name = parse_text_field(r, m, pool, MAX_PAYER_NAME_LEN)?;
        } else if key == b"payerId" {
            mark_seen(&mut seen, 2)?;
            card.payer_id = parse_text_field(r, m, pool, MAX_PAYER_ID_LEN)?;
        } else if key == b"planName" {
            mark_seen(&mut seen, 3)?;
            card.plan_name = parse_text_field(r, m, pool, MAX_PLAN_NAME_LEN)?;
        } else if key == b"planType" {
            mark_seen(&mut seen, 4)?;
            if r.peek() == Some(b'{') {
                card.plan_type = PLAN_TYPE_CUSTOM;
                card.plan_type_cc = parse_custom_cc(r, m, pool)?;
            } else {
                let sr = r.parse_str(m, pool, 32)?;
                card.plan_type = parse_plan_type(pool.slice_ref(sr))?;
            }
        } else if key == b"groupNumber" {
            mark_seen(&mut seen, 5)?;
            card.group_number = parse_text_field(r, m, pool, MAX_GROUP_NUM_LEN)?;
        } else if key == b"groupName" {
            mark_seen(&mut seen, 6)?;
            card.group_name = parse_text_field(r, m, pool, MAX_GROUP_NAME_LEN)?;
        } else if key == b"effectiveStart" {
            mark_seen(&mut seen, 7)?;
            let sr = r.parse_str(m, pool, 16)?;
            card.effective_start_days = parse_iso_date(pool.slice_ref(sr))?;
        } else if key == b"effectiveEnd" {
            mark_seen(&mut seen, 8)?;
            let sr = r.parse_str(m, pool, 16)?;
            card.effective_end_days = parse_iso_date(pool.slice_ref(sr))?;
            card.has_effective_end = true;
        } else if key == b"status" {
            mark_seen(&mut seen, 9)?;
            let sr = r.parse_str(m, pool, 24)?;
            card.status = parse_status(pool.slice_ref(sr))?;
        } else if key == b"pharmacy" {
            mark_seen(&mut seen, 10)?;
            parse_pharmacy(r, m, pool, &mut card.pharmacy)?;
        } else if key == b"contacts" {
            mark_seen(&mut seen, 11)?;
            parse_contacts(r, m, pool, &mut card.contacts)?;
        } else if key == b"costSharing" {
            mark_seen(&mut seen, 12)?;
            let mut n = 0usize;
            r.read_array(|ar| {
                if n >= MAX_COST_SHARING {
                    return Err(malformed("costSharing exceeds 16 entries"));
                }
                let e = parse_cost_entry(ar, m, pool)?;
                put(&mut card.cost_sharing, n, e);
                n += 1;
                Ok(())
            })?;
            card.ncost = n as u8;
        } else if key == b"pcpName" {
            mark_seen(&mut seen, 13)?;
            card.pcp_name = parse_text_field(r, m, pool, MAX_PCP_NAME_LEN)?;
        } else if key == b"pcpPhone" {
            mark_seen(&mut seen, 14)?;
            card.pcp_phone = parse_text_field(r, m, pool, MAX_PHONE_LEN)?;
        } else if key == b"cardNote" {
            mark_seen(&mut seen, 15)?;
            card.card_note = parse_text_field(r, m, pool, MAX_CARD_NOTE_LEN)?;
        } else if key == b"shlink" {
            mark_seen(&mut seen, 16)?;
            let shl = parse_shlink_json(r, m, pool)?;
            validate_text(pool.slice_ref(shl.url), shc2_codec_kit::shlink::MAX_SHL_URL_LEN)?;
            if shl.has_flag {
                validate_text(pool.slice_ref(shl.flag), shc2_codec_kit::shlink::MAX_SHL_FLAG_LEN)?;
            }
            if shl.has_label {
                validate_text(
                    pool.slice_ref(shl.label),
                    shc2_codec_kit::shlink::MAX_SHL_LABEL_LEN,
                )?;
            }
            card.shlink = shl;
        } else {
            return Err(malformed("unknown top-level field"));
        }
        Ok(())
    })?;
    jr.ensure_eof()?;

    // Required: member(0), payerName(1), planName(3), planType(4), groupNumber(5), effectiveStart(7), status(9)
    const REQ: u32 = (1 << 0) | (1 << 1) | (1 << 3) | (1 << 4) | (1 << 5) | (1 << 7) | (1 << 9);
    if (seen & REQ) != REQ {
        return Err(malformed("missing required top-level field"));
    }

    if card.has_effective_end && card.effective_end_days < card.effective_start_days {
        return Err(malformed("effectiveEnd must be >= effectiveStart"));
    }

    // Canonical insertion sort on cost_sharing by (benefit, network), rejecting duplicates.
    let n = card.ncost as usize;
    let mut i = 1usize;
    while i < n {
        let cur = at_cost(&card.cost_sharing, i);
        let mut j = i;
        while j > 0 {
            let prev = at_cost(&card.cost_sharing, j - 1);
            match cmp_cost_entry(pool, &prev, &cur) {
                core::cmp::Ordering::Equal => {
                    return Err(malformed("duplicate (benefit, network) in costSharing"));
                }
                core::cmp::Ordering::Greater => {
                    put(&mut card.cost_sharing, j, prev);
                    j -= 1;
                }
                core::cmp::Ordering::Less => {
                    break;
                }
            }
        }
        put(&mut card.cost_sharing, j, cur);
        i += 1;
    }

    Ok(())
}
