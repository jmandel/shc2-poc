//! Canonical bit-packed wire format for `insurance-card` with shared `shc2-codec-kit::strpool`.
//! Wire layout: `[header byte (ver:4 | flags:4)][strpool section (Deflate8k)][MSB-first structured bitstream]`.

use crate::model::*;
use shc2_codec_kit::{
    alloc, at, decode_shlink_pooled, encode_shlink_pooled, limit, malformed, put,
    read_pool_section, unsupported, write_versioned_pooled_into, BitReader, BitWriter, Buf, Mem,
    PoolProfile, StrPoolReader, StrPoolWriter, StrRef, R,
};

pub const FORMAT_VERSION: u8 = 1;
pub const MAX_CARD_BYTES: usize = 4096;
pub const MAX_STR_POOL_BYTES: usize = 4096;

#[inline(never)]
fn push_str(pool: &mut StrPoolWriter, text_buf: &Buf, sr: StrRef, max_len: usize) -> R<()> {
    let s = text_buf.slice_ref(sr);
    validate_text(s, max_len)?;
    pool.push(s)
}

#[inline(never)]
fn pull_str<M: Mem>(
    m: &mut M,
    pool: &mut StrPoolReader<'_>,
    text_buf: &mut Buf,
    max_len: usize,
) -> R<StrRef> {
    let s = pool.next_with_max(max_len)?;
    validate_text(s, max_len)?;
    text_buf.push_str(m, s)
}

#[inline(never)]
fn encode_custom_cc(
    w: &mut BitWriter,
    pool: &mut StrPoolWriter,
    text_buf: &Buf,
    cc: &CustomCC,
) -> R<()> {
    if cc.ncoding as usize > MAX_CC_CODINGS {
        return Err(malformed("CodeableConcept coding count exceeds 4"));
    }
    let has_text = !cc.text.is_empty();
    if cc.ncoding == 0 && !has_text {
        return Err(malformed("CodeableConcept must have coding or text"));
    }
    w.write_bits(cc.ncoding as u64, 3)?;
    w.write_bit(has_text)?;
    for i in 0..cc.ncoding as usize {
        let c = at_coding(&cc.codings, i);
        let has_sys = !c.system.is_empty();
        let has_code = !c.code.is_empty();
        let has_disp = !c.display.is_empty();
        let mask = (has_sys as u8) | ((has_code as u8) << 1) | ((has_disp as u8) << 2);
        if mask == 0 {
            return Err(malformed("Coding must have system, code, or display"));
        }
        w.write_bits(mask as u64, 3)?;
        if has_sys {
            push_str(pool, text_buf, c.system, MAX_CODING_SYSTEM_LEN)?;
        }
        if has_code {
            push_str(pool, text_buf, c.code, MAX_CODING_CODE_LEN)?;
        }
        if has_disp {
            push_str(pool, text_buf, c.display, MAX_CODING_DISPLAY_LEN)?;
        }
    }
    if has_text {
        push_str(pool, text_buf, cc.text, MAX_CC_TEXT_LEN)?;
    }
    Ok(())
}

#[inline(never)]
fn decode_custom_cc<M: Mem>(
    m: &mut M,
    r: &mut BitReader<'_>,
    pool: &mut StrPoolReader<'_>,
    text_buf: &mut Buf,
) -> R<CustomCC> {
    let ncoding = r.read_bits(3)? as u8;
    if ncoding as usize > MAX_CC_CODINGS {
        return Err(malformed("CodeableConcept coding count out of range"));
    }
    let has_text = r.read_bit()?;
    if ncoding == 0 && !has_text {
        return Err(malformed("empty CodeableConcept"));
    }
    let mut cc = CustomCC { ncoding, ..CustomCC::default() };
    for i in 0..ncoding as usize {
        let mask = r.read_bits(3)? as u8;
        if mask == 0 {
            return Err(malformed("empty Coding"));
        }
        let mut c = CustomCoding::default();
        if (mask & 1) != 0 {
            c.system = pull_str(m, pool, text_buf, MAX_CODING_SYSTEM_LEN)?;
        }
        if (mask & 2) != 0 {
            c.code = pull_str(m, pool, text_buf, MAX_CODING_CODE_LEN)?;
        }
        if (mask & 4) != 0 {
            c.display = pull_str(m, pool, text_buf, MAX_CODING_DISPLAY_LEN)?;
        }
        put(&mut cc.codings, i, c);
    }
    if has_text {
        cc.text = pull_str(m, pool, text_buf, MAX_CC_TEXT_LEN)?;
    }
    Ok(cc)
}

#[inline(never)]
pub fn encode_wire<M: Mem>(m: &mut M, text_buf: &Buf, card: &InsuranceCard) -> R<&'static [u8]> {
    let has_pharmacy = card.pharmacy.present;
    let has_contacts = !card.contacts.is_empty();
    let has_cost_sharing = card.ncost > 0;
    let has_shlink = card.shlink.present;

    let header: u8 = (FORMAT_VERSION << 4)
        | ((has_pharmacy as u8) << 3)
        | ((has_contacts as u8) << 2)
        | ((has_cost_sharing as u8) << 1)
        | (has_shlink as u8);

    let pool_raw = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let mut str_pool = StrPoolWriter::new(pool_raw);
    let mut w = BitWriter::new(m, 512)?;

    // 0. Optional Bundle / C4DIC envelope metadata (4 bits)
    w.write_bit(card.has_bundle_identifier)?;
    w.write_bit(card.has_bundle_timestamp)?;
    w.write_bit(card.has_custom_last_updated)?;
    w.write_bit(card.has_member_id_system)?;
    if card.has_bundle_identifier {
        let has_sys = !card.bundle_ident_system.is_empty();
        w.write_bit(has_sys)?;
        if has_sys {
            push_str(&mut str_pool, text_buf, card.bundle_ident_system, MAX_IDENT_SYSTEM_LEN)?;
        }
        push_str(&mut str_pool, text_buf, card.bundle_ident_value, MAX_IDENT_VALUE_LEN)?;
    }
    if card.has_bundle_timestamp {
        let ts = text_buf.slice_ref(card.bundle_timestamp);
        if !is_valid_fhir_instant(ts) {
            return Err(malformed("invalid Bundle.timestamp instant"));
        }
        push_str(&mut str_pool, text_buf, card.bundle_timestamp, MAX_INSTANT_LEN)?;
    }
    if card.has_custom_last_updated {
        let lu = text_buf.slice_ref(card.last_updated);
        if !is_valid_fhir_instant(lu) {
            return Err(malformed("invalid meta.lastUpdated instant"));
        }
        let mut def_lu = [0u8; 20];
        format_default_last_updated(card.effective_start_days, &mut def_lu)?;
        if lu == &def_lu[..] {
            return Err(malformed("non-canonical explicit default meta.lastUpdated"));
        }
        push_str(&mut str_pool, text_buf, card.last_updated, MAX_INSTANT_LEN)?;
    }
    if card.has_member_id_system {
        let sys = text_buf.slice_ref(card.member_id_system);
        if sys == DEFAULT_MEMBER_ID_SYSTEM.as_bytes() {
            return Err(malformed("non-canonical explicit default memberId system"));
        }
        push_str(&mut str_pool, text_buf, card.member_id_system, MAX_IDENT_SYSTEM_LEN)?;
    }

    // 1. Member block
    let mem = &card.member;
    if mem.ngiven < 1 || mem.ngiven as usize > MAX_GIVEN {
        return Err(malformed("Patient.name.given count out of range"));
    }
    if mem.gender > GENDER_UNKNOWN {
        return Err(malformed("invalid Patient.gender"));
    }
    if mem.relationship >= REL_BUILTIN_COUNT {
        return Err(malformed("invalid Coverage.relationship"));
    }
    if mem.birth_days > MAX_DATE_DAYS {
        return Err(malformed("Patient.birthDate out of range"));
    }
    let mem_id_bytes = text_buf.slice_ref(mem.member_id);
    let sub_id_bytes = text_buf.slice_ref(mem.subscriber_id);
    let sub_same = mem_id_bytes == sub_id_bytes;
    let has_sub_name = !mem.subscriber_name.is_empty();

    w.write_bits((mem.ngiven - 1) as u64, 2)?;
    w.write_bits(mem.gender as u64, 3)?;
    w.write_bits(mem.relationship as u64, 3)?;
    w.write_bit(sub_same)?;
    w.write_bit(has_sub_name)?;
    w.write_bits(mem.birth_days as u64, 17)?;

    push_str(&mut str_pool, text_buf, mem.family, MAX_NAME_LEN)?;
    for i in 0..mem.ngiven as usize {
        push_str(&mut str_pool, text_buf, at(&mem.given, i), MAX_NAME_LEN)?;
    }
    push_str(&mut str_pool, text_buf, mem.member_id, MAX_ID_LEN)?;
    if !sub_same {
        push_str(&mut str_pool, text_buf, mem.subscriber_id, MAX_ID_LEN)?;
    }
    if has_sub_name {
        push_str(&mut str_pool, text_buf, mem.subscriber_name, MAX_SUBSCRIBER_NAME_LEN)?;
    }

    // 2. Payer & Plan block
    if card.plan_type >= PLAN_TYPE_COUNT && card.plan_type != PLAN_TYPE_CUSTOM {
        return Err(malformed("invalid Coverage.type"));
    }
    if card.status > STATUS_DRAFT {
        return Err(malformed("invalid Coverage.status"));
    }
    if card.effective_start_days > MAX_DATE_DAYS {
        return Err(malformed("Coverage.period.start out of range"));
    }
    if card.has_effective_end
        && (card.effective_end_days > MAX_DATE_DAYS
            || card.effective_end_days < card.effective_start_days)
    {
        return Err(malformed("Coverage.period.end out of range"));
    }
    let has_payer_id = !card.payer_id.is_empty();
    let has_group_name = !card.group_name.is_empty();
    let has_pcp_name = !card.pcp_name.is_empty();
    let has_pcp_phone = !card.pcp_phone.is_empty();
    let has_card_note = !card.card_note.is_empty();

    w.write_bits(card.plan_type as u64, 4)?;
    w.write_bits(card.status as u64, 2)?;
    w.write_bit(has_payer_id)?;
    w.write_bit(has_group_name)?;
    w.write_bit(card.has_effective_end)?;
    w.write_bit(has_pcp_name)?;
    w.write_bit(has_pcp_phone)?;
    w.write_bit(has_card_note)?;
    w.write_bits(card.effective_start_days as u64, 17)?;
    if card.has_effective_end {
        w.write_bits(card.effective_end_days as u64, 17)?;
    }

    push_str(&mut str_pool, text_buf, card.payer_name, MAX_PAYER_NAME_LEN)?;
    if has_payer_id {
        push_str(&mut str_pool, text_buf, card.payer_id, MAX_PAYER_ID_LEN)?;
    }
    push_str(&mut str_pool, text_buf, card.plan_name, MAX_PLAN_NAME_LEN)?;
    push_str(&mut str_pool, text_buf, card.group_number, MAX_GROUP_NUM_LEN)?;
    if has_group_name {
        push_str(&mut str_pool, text_buf, card.group_name, MAX_GROUP_NAME_LEN)?;
    }
    if has_pcp_name {
        push_str(&mut str_pool, text_buf, card.pcp_name, MAX_PCP_NAME_LEN)?;
    }
    if has_pcp_phone {
        push_str(&mut str_pool, text_buf, card.pcp_phone, MAX_PHONE_LEN)?;
    }
    if has_card_note {
        push_str(&mut str_pool, text_buf, card.card_note, MAX_CARD_NOTE_LEN)?;
    }
    if card.plan_type == PLAN_TYPE_CUSTOM {
        encode_custom_cc(&mut w, &mut str_pool, text_buf, &card.plan_type_cc)?;
    }

    // 3. Optional Pharmacy Routing block
    if has_pharmacy {
        let ph = &card.pharmacy;
        if ph.rx_bin > MAX_RX_BIN {
            return Err(malformed("rxBin out of range"));
        }
        let has_rx_id = !ph.rx_id.is_empty();
        let has_pbm = !ph.pbm_name.is_empty();
        w.write_bits(ph.rx_bin as u64, 20)?;
        w.write_bit(has_rx_id)?;
        w.write_bit(has_pbm)?;
        push_str(&mut str_pool, text_buf, ph.rx_pcn, MAX_RX_SHORT_LEN)?;
        if !ph.rx_group.is_empty() {
            push_str(&mut str_pool, text_buf, ph.rx_group, MAX_RX_SHORT_LEN)?;
        } else {
            str_pool.push(b"")?;
        }
        if has_rx_id {
            push_str(&mut str_pool, text_buf, ph.rx_id, MAX_ID_LEN)?;
        }
        if has_pbm {
            push_str(&mut str_pool, text_buf, ph.pbm_name, MAX_PBM_NAME_LEN)?;
        }
    }

    // 4. Optional Contacts block
    if has_contacts {
        let c = &card.contacts;
        let cmask = c.mask();
        w.write_bits(cmask as u64, 7)?;
        if (cmask & (1 << 0)) != 0 {
            push_str(&mut str_pool, text_buf, c.member_services_phone, MAX_PHONE_LEN)?;
        }
        if (cmask & (1 << 1)) != 0 {
            push_str(&mut str_pool, text_buf, c.provider_services_phone, MAX_PHONE_LEN)?;
        }
        if (cmask & (1 << 2)) != 0 {
            push_str(&mut str_pool, text_buf, c.pharmacy_help_phone, MAX_PHONE_LEN)?;
        }
        if (cmask & (1 << 3)) != 0 {
            push_str(&mut str_pool, text_buf, c.behavioral_health_phone, MAX_PHONE_LEN)?;
        }
        if (cmask & (1 << 4)) != 0 {
            push_str(&mut str_pool, text_buf, c.nurse_line_phone, MAX_PHONE_LEN)?;
        }
        if (cmask & (1 << 5)) != 0 {
            push_str(&mut str_pool, text_buf, c.claims_address, MAX_ADDRESS_LEN)?;
        }
        if (cmask & (1 << 6)) != 0 {
            push_str(&mut str_pool, text_buf, c.payer_website, MAX_WEBSITE_LEN)?;
        }
    }

    // 5. Optional Cost-Sharing Summary block (strictly ascending (benefit, network))
    if has_cost_sharing {
        if card.ncost as usize > MAX_COST_SHARING {
            return Err(malformed("costSharing count out of range"));
        }
        w.write_bits((card.ncost - 1) as u64, 4)?;
        for i in 0..card.ncost as usize {
            let e = at_cost(&card.cost_sharing, i);
            if (e.benefit >= BENEFIT_COUNT && e.benefit != BENEFIT_CUSTOM)
                || e.network > NET_OTHER
                || e.kind >= COST_KIND_COUNT
            {
                return Err(malformed("invalid costSharing enum"));
            }
            if i > 0 {
                let prev = at_cost(&card.cost_sharing, i - 1);
                if cmp_cost_entry(text_buf, &prev, &e) != core::cmp::Ordering::Less {
                    return Err(malformed("non-canonical costSharing ordering"));
                }
            }
            validate_cost_entry(e.benefit, e.kind, e.value)?;
            let has_note = !e.note.is_empty();
            if e.kind == KIND_TEXT && !has_note {
                return Err(malformed("text costSharing entry requires non-empty text"));
            }

            w.write_bits(e.benefit as u64, 4)?;
            w.write_bits(e.network as u64, 2)?;
            w.write_bits(e.kind as u64, 3)?;
            w.write_bit(has_note)?;
            match e.kind {
                KIND_NO_CHARGE | KIND_TEXT => {}
                KIND_COINSURANCE | KIND_DED_THEN_COINS => {
                    w.write_bits(e.value as u64, 7)?;
                }
                KIND_COPAY | KIND_AMOUNT => {
                    let dollars = e.value / 100;
                    let cents = e.value % 100;
                    w.write_bit(cents != 0)?;
                    w.write_uleb(dollars as u64)?;
                    if cents != 0 {
                        w.write_bits(cents as u64, 7)?;
                    }
                }
                _ => return Err(malformed("invalid costSharing kind")),
            }
            if has_note {
                push_str(&mut str_pool, text_buf, e.note, MAX_COST_NOTE_LEN)?;
            }
            if e.benefit == BENEFIT_CUSTOM {
                encode_custom_cc(&mut w, &mut str_pool, text_buf, &e.benefit_cc)?;
            }
        }
    }

    // 6. Optional Embedded SMART Health Link
    if has_shlink {
        encode_shlink_pooled(&mut w, text_buf, &card.shlink, &mut str_pool)?;
    }

    let structured = w.finish();
    let scratch_len = PoolProfile::Deflate8k.encode_scratch_bytes(MAX_STR_POOL_BYTES);
    let scratch = alloc::<M, u8>(m, scratch_len)?;
    let cap = 1usize
        .saturating_add(11)
        .saturating_add(str_pool.len())
        .saturating_add(structured.len());
    let dst = alloc::<M, u8>(m, cap)?;
    let total = write_versioned_pooled_into(
        dst,
        header,
        &str_pool,
        structured,
        PoolProfile::Deflate8k,
        scratch,
    )?;

    if total > MAX_CARD_BYTES {
        return Err(limit("encoded insurance-card payload exceeds 4096 bytes"));
    }
    Ok(dst.get(..total).unwrap_or(&[]))
}

#[inline(never)]
pub fn decode_wire<M: Mem>(
    m: &mut M,
    input: &[u8],
    text_buf: &mut Buf,
    card: &mut InsuranceCard,
) -> R<()> {
    *card = InsuranceCard::empty();
    if input.is_empty() {
        return Err(malformed("empty input"));
    }
    if input.len() > MAX_CARD_BYTES {
        return Err(limit("input exceeds 4096 bytes"));
    }

    let header = at(input, 0);
    let version = header >> 4;
    if version == 0 {
        return Err(malformed("wire version 0 is invalid"));
    }
    if version != FORMAT_VERSION {
        return Err(unsupported("unsupported insurance-card wire version"));
    }

    let has_pharmacy = (header & 0x08) != 0;
    let has_contacts = (header & 0x04) != 0;
    let has_cost_sharing = (header & 0x02) != 0;
    let has_shlink = (header & 0x01) != 0;

    let pool_out = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let scratch = alloc::<M, u8>(m, PoolProfile::Deflate8k.decode_scratch_bytes())?;
    let (mut str_pool, rest) = read_pool_section(
        input.get(1..).unwrap_or(&[]),
        PoolProfile::Deflate8k,
        pool_out,
        scratch,
    )?;

    let mut r = BitReader::new(rest);

    // 0. Optional Bundle / C4DIC envelope metadata
    let has_bundle_identifier = r.read_bit()?;
    let has_bundle_timestamp = r.read_bit()?;
    let has_custom_last_updated = r.read_bit()?;
    let has_member_id_system = r.read_bit()?;
    card.has_bundle_identifier = has_bundle_identifier;
    card.has_bundle_timestamp = has_bundle_timestamp;
    card.has_custom_last_updated = has_custom_last_updated;
    card.has_member_id_system = has_member_id_system;
    if has_bundle_identifier {
        let has_sys = r.read_bit()?;
        if has_sys {
            card.bundle_ident_system = pull_str(m, &mut str_pool, text_buf, MAX_IDENT_SYSTEM_LEN)?;
        }
        card.bundle_ident_value = pull_str(m, &mut str_pool, text_buf, MAX_IDENT_VALUE_LEN)?;
    }
    if has_bundle_timestamp {
        card.bundle_timestamp = pull_str(m, &mut str_pool, text_buf, MAX_INSTANT_LEN)?;
        if !is_valid_fhir_instant(text_buf.slice_ref(card.bundle_timestamp)) {
            return Err(malformed("invalid Bundle.timestamp instant"));
        }
    }
    if has_custom_last_updated {
        card.last_updated = pull_str(m, &mut str_pool, text_buf, MAX_INSTANT_LEN)?;
        if !is_valid_fhir_instant(text_buf.slice_ref(card.last_updated)) {
            return Err(malformed("invalid meta.lastUpdated instant"));
        }
    }
    if has_member_id_system {
        card.member_id_system = pull_str(m, &mut str_pool, text_buf, MAX_IDENT_SYSTEM_LEN)?;
        if text_buf.slice_ref(card.member_id_system) == DEFAULT_MEMBER_ID_SYSTEM.as_bytes() {
            return Err(malformed("non-canonical explicit default memberId system"));
        }
    }

    // 1. Member block
    let ngiven = (r.read_bits(2)? as u8) + 1;
    let gender = r.read_bits(3)? as u8;
    if gender > GENDER_UNKNOWN {
        return Err(malformed("invalid gender enum"));
    }
    let relationship = r.read_bits(3)? as u8;
    if relationship >= REL_BUILTIN_COUNT {
        return Err(malformed("invalid relationship enum"));
    }
    let sub_same = r.read_bit()?;
    let has_sub_name = r.read_bit()?;
    let birth_days = r.read_bits(17)? as u32;
    if birth_days > MAX_DATE_DAYS {
        return Err(malformed("birthDate out of range"));
    }

    card.member.ngiven = ngiven;
    card.member.gender = gender;
    card.member.relationship = relationship;
    card.member.birth_days = birth_days;
    card.member.family = pull_str(m, &mut str_pool, text_buf, MAX_NAME_LEN)?;
    for i in 0..ngiven as usize {
        let g = pull_str(m, &mut str_pool, text_buf, MAX_NAME_LEN)?;
        put(&mut card.member.given, i, g);
    }
    card.member.member_id = pull_str(m, &mut str_pool, text_buf, MAX_ID_LEN)?;
    if sub_same {
        card.member.subscriber_id = card.member.member_id;
    } else {
        card.member.subscriber_id = pull_str(m, &mut str_pool, text_buf, MAX_ID_LEN)?;
        if text_buf.slice_ref(card.member.subscriber_id) == text_buf.slice_ref(card.member.member_id)
        {
            return Err(malformed("non-canonical duplicate subscriberId"));
        }
    }
    if has_sub_name {
        card.member.subscriber_name =
            pull_str(m, &mut str_pool, text_buf, MAX_SUBSCRIBER_NAME_LEN)?;
    }

    // 2. Payer & Plan block
    let plan_type = r.read_bits(4)? as u8;
    if plan_type >= PLAN_TYPE_COUNT && plan_type != PLAN_TYPE_CUSTOM {
        return Err(malformed("invalid planType enum"));
    }
    let status = r.read_bits(2)? as u8;
    if status > STATUS_DRAFT {
        return Err(malformed("invalid Coverage.status enum"));
    }
    let has_payer_id = r.read_bit()?;
    let has_group_name = r.read_bit()?;
    let has_effective_end = r.read_bit()?;
    let has_pcp_name = r.read_bit()?;
    let has_pcp_phone = r.read_bit()?;
    let has_card_note = r.read_bit()?;

    let eff_start = r.read_bits(17)? as u32;
    if eff_start > MAX_DATE_DAYS {
        return Err(malformed("effectiveStart out of range"));
    }
    let mut eff_end = 0u32;
    if has_effective_end {
        eff_end = r.read_bits(17)? as u32;
        if eff_end > MAX_DATE_DAYS || eff_end < eff_start {
            return Err(malformed("effectiveEnd out of range"));
        }
    }
    if has_custom_last_updated {
        let mut def_lu = [0u8; 20];
        format_default_last_updated(eff_start, &mut def_lu)?;
        if text_buf.slice_ref(card.last_updated) == &def_lu[..] {
            return Err(malformed("non-canonical explicit default meta.lastUpdated"));
        }
    }

    card.plan_type = plan_type;
    card.status = status;
    card.effective_start_days = eff_start;
    card.has_effective_end = has_effective_end;
    card.effective_end_days = eff_end;

    card.payer_name = pull_str(m, &mut str_pool, text_buf, MAX_PAYER_NAME_LEN)?;
    if has_payer_id {
        card.payer_id = pull_str(m, &mut str_pool, text_buf, MAX_PAYER_ID_LEN)?;
    }
    card.plan_name = pull_str(m, &mut str_pool, text_buf, MAX_PLAN_NAME_LEN)?;
    card.group_number = pull_str(m, &mut str_pool, text_buf, MAX_GROUP_NUM_LEN)?;
    if has_group_name {
        card.group_name = pull_str(m, &mut str_pool, text_buf, MAX_GROUP_NAME_LEN)?;
    }
    if has_pcp_name {
        card.pcp_name = pull_str(m, &mut str_pool, text_buf, MAX_PCP_NAME_LEN)?;
    }
    if has_pcp_phone {
        card.pcp_phone = pull_str(m, &mut str_pool, text_buf, MAX_PHONE_LEN)?;
    }
    if has_card_note {
        card.card_note = pull_str(m, &mut str_pool, text_buf, MAX_CARD_NOTE_LEN)?;
    }
    if plan_type == PLAN_TYPE_CUSTOM {
        card.plan_type_cc = decode_custom_cc(m, &mut r, &mut str_pool, text_buf)?;
    }

    // 3. Optional Pharmacy Routing block
    if has_pharmacy {
        let rx_bin = r.read_bits(20)? as u32;
        if rx_bin > MAX_RX_BIN {
            return Err(malformed("rxBin out of range"));
        }
        let has_rx_id = r.read_bit()?;
        let has_pbm = r.read_bit()?;
        card.pharmacy.present = true;
        card.pharmacy.rx_bin = rx_bin;
        card.pharmacy.rx_pcn = pull_str(m, &mut str_pool, text_buf, MAX_RX_SHORT_LEN)?;
        let rx_grp_s = str_pool.next_with_max(MAX_RX_SHORT_LEN)?;
        if !rx_grp_s.is_empty() {
            validate_text(rx_grp_s, MAX_RX_SHORT_LEN)?;
            card.pharmacy.rx_group = text_buf.push_str(m, rx_grp_s)?;
        }
        if has_rx_id {
            card.pharmacy.rx_id = pull_str(m, &mut str_pool, text_buf, MAX_ID_LEN)?;
        }
        if has_pbm {
            card.pharmacy.pbm_name = pull_str(m, &mut str_pool, text_buf, MAX_PBM_NAME_LEN)?;
        }
    }

    // 4. Optional Contacts block
    if has_contacts {
        let cmask = r.read_bits(7)? as u8;
        if cmask == 0 {
            return Err(malformed("empty contacts mask"));
        }
        if (cmask & (1 << 0)) != 0 {
            card.contacts.member_services_phone =
                pull_str(m, &mut str_pool, text_buf, MAX_PHONE_LEN)?;
        }
        if (cmask & (1 << 1)) != 0 {
            card.contacts.provider_services_phone =
                pull_str(m, &mut str_pool, text_buf, MAX_PHONE_LEN)?;
        }
        if (cmask & (1 << 2)) != 0 {
            card.contacts.pharmacy_help_phone =
                pull_str(m, &mut str_pool, text_buf, MAX_PHONE_LEN)?;
        }
        if (cmask & (1 << 3)) != 0 {
            card.contacts.behavioral_health_phone =
                pull_str(m, &mut str_pool, text_buf, MAX_PHONE_LEN)?;
        }
        if (cmask & (1 << 4)) != 0 {
            card.contacts.nurse_line_phone = pull_str(m, &mut str_pool, text_buf, MAX_PHONE_LEN)?;
        }
        if (cmask & (1 << 5)) != 0 {
            card.contacts.claims_address = pull_str(m, &mut str_pool, text_buf, MAX_ADDRESS_LEN)?;
        }
        if (cmask & (1 << 6)) != 0 {
            card.contacts.payer_website = pull_str(m, &mut str_pool, text_buf, MAX_WEBSITE_LEN)?;
        }
    }

    // 5. Optional Cost-Sharing Summary block
    if has_cost_sharing {
        let ncost = (r.read_bits(4)? as u8) + 1;
        card.ncost = ncost;
        for i in 0..ncost as usize {
            let benefit = r.read_bits(4)? as u8;
            if benefit >= BENEFIT_COUNT && benefit != BENEFIT_CUSTOM {
                return Err(malformed("invalid benefit enum"));
            }
            let network = r.read_bits(2)? as u8;
            if network > NET_OTHER {
                return Err(malformed("invalid network enum"));
            }
            let kind = r.read_bits(3)? as u8;
            if kind >= COST_KIND_COUNT {
                return Err(malformed("invalid cost kind enum"));
            }
            let has_note = r.read_bit()?;
            if kind == KIND_TEXT && !has_note {
                return Err(malformed("text costSharing entry requires text"));
            }
            let value: u32 = match kind {
                KIND_NO_CHARGE | KIND_TEXT => 0,
                KIND_COINSURANCE | KIND_DED_THEN_COINS => r.read_bits(7)? as u32,
                KIND_COPAY | KIND_AMOUNT => {
                    let has_cents = r.read_bit()?;
                    let dollars = r.read_uleb()?;
                    let cents = if has_cents {
                        let c = r.read_bits(7)? as u32;
                        if c == 0 || c >= 100 {
                            return Err(malformed("invalid cents component"));
                        }
                        c
                    } else {
                        0
                    };
                    dollars
                        .checked_mul(100)
                        .and_then(|d| d.checked_add(cents as u64))
                        .and_then(|t| u32::try_from(t).ok())
                        .ok_or(malformed("USD amount overflow"))?
                }
                _ => return Err(malformed("invalid cost kind")),
            };
            validate_cost_entry(benefit, kind, value)?;
            let note = if has_note {
                pull_str(m, &mut str_pool, text_buf, MAX_COST_NOTE_LEN)?
            } else {
                StrRef::EMPTY
            };
            let benefit_cc = if benefit == BENEFIT_CUSTOM {
                decode_custom_cc(m, &mut r, &mut str_pool, text_buf)?
            } else {
                CustomCC::default()
            };
            let entry = CostSharingEntry { benefit, benefit_cc, network, kind, value, note };
            if i > 0 {
                let prev = at_cost(&card.cost_sharing, i - 1);
                if cmp_cost_entry(text_buf, &prev, &entry) != core::cmp::Ordering::Less {
                    return Err(malformed("non-canonical costSharing order or duplicate"));
                }
            }
            put(&mut card.cost_sharing, i, entry);
        }
    }

    // 6. Optional Embedded SMART Health Link
    if has_shlink {
        let shl = decode_shlink_pooled(&mut r, m, text_buf, &mut str_pool)?;
        validate_text(text_buf.slice_ref(shl.url), shc2_codec_kit::shlink::MAX_SHL_URL_LEN)?;
        if shl.has_flag {
            validate_text(text_buf.slice_ref(shl.flag), shc2_codec_kit::shlink::MAX_SHL_FLAG_LEN)?;
        }
        if shl.has_label {
            validate_text(
                text_buf.slice_ref(shl.label),
                shc2_codec_kit::shlink::MAX_SHL_LABEL_LEN,
            )?;
        }
        card.shlink = shl;
    }

    r.finish()?;
    str_pool.finish()?;

    // Strict canonicality check: guarantees optimal pool mode & exact deterministic encoding.
    let reenc = encode_wire(m, text_buf, card)?;
    if reenc != input {
        return Err(malformed("non-canonical insurance-card wire payload"));
    }

    Ok(())
}
