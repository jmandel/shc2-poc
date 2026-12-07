//! Canonical bit-packed wire format for `adi-polst` with `shc2-codec-kit::strpool`.
//! Wire layout: `[header byte (ver:4 | flags:4)][strpool section (Deflate8k)][MSB-first structured bitstream]`.

use crate::model::*;
use shc2_codec_kit::{
    alloc, at, decode_shlink_pooled, encode_shlink_pooled, limit, malformed, read_pool_section,
    unsupported, write_versioned_pooled_into, Av, BitReader, BitWriter, Buf, Mem, PoolProfile,
    StrPoolReader, StrPoolWriter, StrRef, R,
};

fn pull_text<M: Mem>(
    str_pool: &mut StrPoolReader<'_>,
    m: &mut M,
    dst: &mut Buf,
    max_len: usize,
) -> R<StrRef> {
    let s = str_pool.next_with_max(max_len)?;
    validate_text(s, max_len)?;
    dst.push_str(m, s)
}

#[inline(never)]
fn write_cc(
    w: &mut BitWriter,
    str_pool: &mut StrPoolWriter,
    pool: &Buf,
    codings: &Av<Coding>,
    cc: CustomCc,
) -> R<()> {
    let n = cc.coding_len as usize;
    if n > MAX_CC_CODINGS || (n == 0 && !cc.has_text) {
        return Err(malformed("invalid CodeableConcept"));
    }
    w.write_bits(n as u64, 3)?;
    w.write_bit(cc.has_text)?;
    let start = cc.coding_start as usize;
    for i in 0..n {
        let c = codings.get(start + i);
        if !c.has_system && !c.has_code && !c.has_display {
            return Err(malformed("empty Coding"));
        }
        w.write_bit(c.has_system)?;
        w.write_bit(c.has_code)?;
        w.write_bit(c.has_display)?;
        if c.has_system {
            str_pool.push(pool.slice_ref(c.system))?;
        }
        if c.has_code {
            str_pool.push(pool.slice_ref(c.code))?;
        }
        if c.has_display {
            str_pool.push(pool.slice_ref(c.display))?;
        }
    }
    if cc.has_text {
        str_pool.push(pool.slice_ref(cc.text))?;
    }
    Ok(())
}

#[inline(never)]
fn read_cc<M: Mem>(
    r: &mut BitReader<'_>,
    str_pool: &mut StrPoolReader<'_>,
    m: &mut M,
    dst: &mut Buf,
    codings: &mut Av<Coding>,
) -> R<CustomCc> {
    let n = r.read_bits(3)? as usize;
    let has_text = r.read_bit()?;
    if n > MAX_CC_CODINGS || (n == 0 && !has_text) {
        return Err(malformed("invalid CodeableConcept"));
    }
    if codings.n > u16::MAX as usize {
        return Err(limit("too many codings in card"));
    }
    let coding_start = codings.n as u16;
    for _ in 0..n {
        let has_system = r.read_bit()?;
        let has_code = r.read_bit()?;
        let has_display = r.read_bit()?;
        if !has_system && !has_code && !has_display {
            return Err(malformed("empty Coding"));
        }
        let system = if has_system {
            pull_text(str_pool, m, dst, MAX_CC_SYSTEM_LEN)?
        } else {
            StrRef::EMPTY
        };
        let code = if has_code {
            pull_text(str_pool, m, dst, MAX_CC_CODE_LEN)?
        } else {
            StrRef::EMPTY
        };
        let display = if has_display {
            pull_text(str_pool, m, dst, MAX_CC_DISPLAY_LEN)?
        } else {
            StrRef::EMPTY
        };
        codings.push(
            m,
            Coding { has_system, system, has_code, code, has_display, display },
        )?;
    }
    let text = if has_text {
        pull_text(str_pool, m, dst, MAX_CC_TEXT_LEN)?
    } else {
        StrRef::EMPTY
    };
    Ok(CustomCc { coding_start, coding_len: n as u8, has_text, text })
}

fn write_enum_cc(
    w: &mut BitWriter,
    str_pool: &mut StrPoolWriter,
    pool: &Buf,
    codings: &Av<Coding>,
    bits: u8,
    code: u8,
    custom_code: u8,
    cc: CustomCc,
) -> R<()> {
    w.write_bits(code as u64, bits)?;
    if code == custom_code {
        write_cc(w, str_pool, pool, codings, cc)?;
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn read_enum_cc<M: Mem>(
    r: &mut BitReader<'_>,
    str_pool: &mut StrPoolReader<'_>,
    m: &mut M,
    dst: &mut Buf,
    codings: &mut Av<Coding>,
    bits: u8,
    max_builtin: u8,
    custom_code: u8,
    err_msg: &'static str,
) -> R<(u8, CustomCc)> {
    let v = r.read_bits(bits)? as u8;
    if v == custom_code {
        let cc = read_cc(r, str_pool, m, dst, codings)?;
        Ok((v, cc))
    } else if v <= max_builtin {
        Ok((v, CustomCc::default()))
    } else {
        Err(malformed(err_msg))
    }
}

pub fn encode_wire<M: Mem>(m: &mut M, model: &AdiPolstModel) -> R<&'static [u8]> {
    let header: u8 = (FORMAT_VERSION << 4)
        | ((model.orders.present as u8) << 3)
        | ((model.preferences.present as u8) << 2)
        | ((model.attestation.present as u8) << 1)
        | (model.shlink.present as u8);

    let pool_raw = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let mut str_pool = StrPoolWriter::new(pool_raw);
    let mut w = BitWriter::new(m, 512)?;

    // 1. Document & Bundle metadata
    w.write_bit(model.has_bundle_identifier)?;
    if model.has_bundle_identifier {
        str_pool.push(model.pool.slice_ref(model.bundle_identifier_system))?;
        str_pool.push(model.pool.slice_ref(model.bundle_identifier_value))?;
    }
    w.write_bit(model.has_bundle_timestamp)?;
    if model.has_bundle_timestamp {
        str_pool.push(model.pool.slice_ref(model.bundle_timestamp))?;
    }
    w.write_bits(model.revoke_status as u64, 2)?;

    write_enum_cc(
        &mut w,
        &mut str_pool,
        &model.pool,
        &model.codings,
        2,
        model.document_type,
        DOC_CUSTOM,
        model.document_type_cc,
    )?;
    w.write_bits(model.effective_days as u64, 17)?;
    w.write_bit(model.has_review_date)?;
    if model.has_review_date {
        w.write_bits(model.review_days as u64, 17)?;
    }
    w.write_bit(model.has_jurisdiction)?;
    if model.has_jurisdiction {
        str_pool.push(model.pool.slice_ref(model.jurisdiction))?;
    }

    // 2. Patient (US Core 8.0.0 Patient: optional explicit identifier; deterministic UUID v5 when absent)
    let p = &model.patient;
    if p.ngiven < 1 || p.ngiven as usize > MAX_GIVEN {
        return Err(malformed("invalid patient.given count"));
    }
    w.write_bit(p.has_identifier)?;
    if p.has_identifier {
        str_pool.push(model.pool.slice_ref(p.identifier_system))?;
        str_pool.push(model.pool.slice_ref(p.identifier_value))?;
    }
    w.write_bits((p.ngiven - 1) as u64, 2)?;
    w.write_bits(p.gender as u64, 3)?;
    w.write_bit(p.has_address)?;
    w.write_bits(p.birth_days as u64, 17)?;
    str_pool.push(model.pool.slice_ref(p.family))?;
    for i in 0..p.ngiven as usize {
        if let Some(&g) = p.given.get(i) {
            str_pool.push(model.pool.slice_ref(g))?;
        }
    }
    if p.has_address {
        str_pool.push(model.pool.slice_ref(p.address_city_state))?;
    }

    // 3. Portable Medical Orders (1..=7 independent slots, each with order|directive intent)
    if model.orders.present {
        let o = &model.orders;
        if o.is_empty_slots() {
            return Err(malformed("empty orders block is non-canonical"));
        }
        w.write_bit(o.has_cpr)?;
        if o.has_cpr {
            w.write_bit(o.cpr_directive)?;
            write_enum_cc(
                &mut w,
                &mut str_pool,
                &model.pool,
                &model.codings,
                2,
                o.cpr,
                CPR_CUSTOM,
                o.cpr_cc,
            )?;
            if o.cpr == CPR_CUSTOM {
                w.write_bits(o.cpr_dnp as u64, 2)?;
            }
        }
        w.write_bit(o.has_medical_interventions)?;
        if o.has_medical_interventions {
            w.write_bit(o.interv_directive)?;
            write_enum_cc(
                &mut w,
                &mut str_pool,
                &model.pool,
                &model.codings,
                2,
                o.medical_interventions,
                INTERV_CUSTOM,
                o.medical_interventions_cc,
            )?;
            w.write_bit(o.has_additional_text)?;
            if o.has_additional_text {
                str_pool.push(model.pool.slice_ref(o.additional_text))?;
            }
        }
        write_enum_cc(
            &mut w,
            &mut str_pool,
            &model.pool,
            &model.codings,
            3,
            o.intubation,
            INTUB_CUSTOM,
            o.intubation_cc,
        )?;
        if o.intubation != INTUB_NONE {
            w.write_bit(o.intub_directive)?;
        }
        write_enum_cc(
            &mut w,
            &mut str_pool,
            &model.pool,
            &model.codings,
            3,
            o.artificial_nutrition,
            NUTR_CUSTOM,
            o.artificial_nutrition_cc,
        )?;
        if o.artificial_nutrition != NUTR_UNSET {
            w.write_bit(o.nutr_directive)?;
        }
        write_enum_cc(
            &mut w,
            &mut str_pool,
            &model.pool,
            &model.codings,
            3,
            o.iv_fluids,
            IV_CUSTOM,
            o.iv_fluids_cc,
        )?;
        if o.iv_fluids != IV_UNSET {
            w.write_bit(o.iv_directive)?;
        }
        write_enum_cc(
            &mut w,
            &mut str_pool,
            &model.pool,
            &model.codings,
            3,
            o.antibiotics,
            ABX_CUSTOM,
            o.antibiotics_cc,
        )?;
        if o.antibiotics != ABX_UNSET {
            w.write_bit(o.abx_directive)?;
        }
        write_enum_cc(
            &mut w,
            &mut str_pool,
            &model.pool,
            &model.codings,
            3,
            o.hospital_transfer,
            XFER_CUSTOM,
            o.hospital_transfer_cc,
        )?;
        if o.hospital_transfer != XFER_UNSET {
            w.write_bit(o.xfer_directive)?;
        }
    }

    // 4. Healthcare Agents / Proxies (Rule A: phone optional when email present)
    if model.nproxies as usize > MAX_PROXIES {
        return Err(limit("proxies exceeds 4 entries"));
    }
    w.write_bits(model.nproxies as u64, 3)?;
    for i in 0..model.nproxies as usize {
        if let Some(pr) = model.proxies.get(i) {
            if !pr.has_phone && !pr.has_email {
                return Err(malformed("proxy requires at least one phone or email"));
            }
            if pr.has_alt_phone && !pr.has_phone {
                return Err(malformed("alt_phone requires primary phone"));
            }
            write_enum_cc(
                &mut w,
                &mut str_pool,
                &model.pool,
                &model.codings,
                4,
                pr.relationship,
                REL_CUSTOM,
                pr.relationship_cc,
            )?;
            write_enum_cc(
                &mut w,
                &mut str_pool,
                &model.pool,
                &model.codings,
                2,
                pr.scope,
                SCOPE_CUSTOM,
                pr.scope_cc,
            )?;
            w.write_bit(pr.has_phone)?;
            if pr.has_phone {
                w.write_bit(pr.has_alt_phone)?;
            }
            w.write_bit(pr.has_email)?;
            str_pool.push(model.pool.slice_ref(pr.name))?;
            if pr.has_phone {
                str_pool.push(model.pool.slice_ref(pr.phone))?;
                if pr.has_alt_phone {
                    str_pool.push(model.pool.slice_ref(pr.alt_phone))?;
                }
            }
            if pr.has_email {
                str_pool.push(model.pool.slice_ref(pr.email))?;
            }
        }
    }

    // 5. Care Experience & Personal Goals (with optional PACIO adi-enclosedPrecondition-extension & Rule B Goal.lifecycleStatus)
    if model.preferences.present {
        let pref = &model.preferences;
        write_enum_cc(
            &mut w,
            &mut str_pool,
            &model.pool,
            &model.codings,
            3,
            pref.organ_donation,
            ORGAN_CUSTOM,
            pref.organ_donation_cc,
        )?;
        if pref.organ_donation != ORGAN_UNSPECIFIED {
            w.write_bit(pref.has_organ_precond)?;
            if pref.has_organ_precond {
                write_cc(&mut w, &mut str_pool, &model.pool, &model.codings, pref.organ_precond_cc)?;
            }
        }
        write_enum_cc(
            &mut w,
            &mut str_pool,
            &model.pool,
            &model.codings,
            2,
            pref.autopsy,
            AUTOPSY_CUSTOM,
            pref.autopsy_cc,
        )?;
        if pref.autopsy != AUTOPSY_UNSPECIFIED {
            w.write_bit(pref.has_autopsy_precond)?;
            if pref.has_autopsy_precond {
                write_cc(&mut w, &mut str_pool, &model.pool, &model.codings, pref.autopsy_precond_cc)?;
            }
        }
        write_enum_cc(
            &mut w,
            &mut str_pool,
            &model.pool,
            &model.codings,
            3,
            pref.preferred_place,
            PLACE_CUSTOM,
            pref.preferred_place_cc,
        )?;
        if pref.preferred_place != PLACE_NO_PREF {
            w.write_bit(pref.has_place_precond)?;
            if pref.has_place_precond {
                write_cc(&mut w, &mut str_pool, &model.pool, &model.codings, pref.place_precond_cc)?;
            }
        }
        w.write_bit(pref.has_religious_note)?;
        w.write_bit(pref.has_what_matters)?;
        if pref.has_religious_note {
            str_pool.push(model.pool.slice_ref(pref.religious_note))?;
            w.write_bit(pref.has_religious_precond)?;
            if pref.has_religious_precond {
                write_cc(&mut w, &mut str_pool, &model.pool, &model.codings, pref.religious_precond_cc)?;
            }
        }
        if pref.has_what_matters {
            w.write_bits(pref.goal_lifecycle_status as u64, 3)?;
            str_pool.push(model.pool.slice_ref(pref.what_matters))?;
            w.write_bit(pref.has_goal_precond)?;
            if pref.has_goal_precond {
                write_cc(&mut w, &mut str_pool, &model.pool, &model.codings, pref.goal_precond_cc)?;
            }
        }
    }

    // 6. Attestation / Signers
    if model.attestation.present {
        let a = &model.attestation;
        w.write_bit(a.has_patient_signed)?;
        w.write_bit(a.has_clinician_name)?;
        w.write_bits(a.clinician_role as u64, 3)?;
        w.write_bit(a.has_clinician_npi)?;
        w.write_bit(a.has_clinician_phone)?;
        w.write_bit(a.has_clinician_signed)?;
        w.write_bits(a.nwitnesses as u64, 2)?;
        w.write_bit(a.notarized)?;

        if a.clinician_role == ROLE_CUSTOM {
            write_cc(&mut w, &mut str_pool, &model.pool, &model.codings, a.clinician_role_cc)?;
        }
        if a.has_patient_signed {
            w.write_bits(a.patient_signed_days as u64, 17)?;
        }
        if a.has_clinician_npi {
            w.write_bits(a.clinician_npi, 34)?;
        }
        if a.has_clinician_signed {
            w.write_bits(a.clinician_signed_days as u64, 17)?;
        }
        if a.has_clinician_name {
            str_pool.push(model.pool.slice_ref(a.clinician_name))?;
        }
        if a.has_clinician_phone {
            str_pool.push(model.pool.slice_ref(a.clinician_phone))?;
        }
        for i in 0..a.nwitnesses as usize {
            if let Some(&wit) = a.witnesses.get(i) {
                str_pool.push(model.pool.slice_ref(wit))?;
            }
        }
    }

    // 7. Embedded SMART Health Link
    if model.shlink.present {
        encode_shlink_pooled(&mut w, &model.pool, &model.shlink, &mut str_pool)?;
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
        return Err(limit("encoded card exceeds 4096 bytes"));
    }
    Ok(dst.get(..total).unwrap_or(&[]))
}

pub fn decode_wire<M: Mem>(m: &mut M, input: &[u8]) -> R<AdiPolstModel> {
    if input.is_empty() {
        return Err(malformed("empty payload"));
    }
    if input.len() > MAX_CARD_BYTES {
        return Err(limit("payload exceeds 4096 bytes"));
    }

    let header = at(input, 0);
    let version = header >> 4;
    if version == 0 {
        return Err(malformed("invalid wire version 0"));
    }
    if version != FORMAT_VERSION {
        return Err(unsupported("unsupported wire version"));
    }
    let has_orders = (header & 0x08) != 0;
    let has_preferences = (header & 0x04) != 0;
    let has_attestation = (header & 0x02) != 0;
    let has_shlink = (header & 0x01) != 0;

    let pool_out = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let scratch = alloc::<M, u8>(m, PoolProfile::Deflate8k.decode_scratch_bytes())?;
    let (mut str_pool, rest) = read_pool_section(
        input.get(1..).unwrap_or(&[]),
        PoolProfile::Deflate8k,
        pool_out,
        scratch,
    )?;

    let mut model = AdiPolstModel::new(m)?;
    let mut r = BitReader::new(rest);

    // 1. Document & Bundle metadata
    model.has_bundle_identifier = r.read_bit()?;
    if model.has_bundle_identifier {
        model.bundle_identifier_system =
            pull_text(&mut str_pool, m, &mut model.pool, MAX_BUNDLE_IDENT_LEN)?;
        model.bundle_identifier_value =
            pull_text(&mut str_pool, m, &mut model.pool, MAX_BUNDLE_IDENT_LEN)?;
    }
    model.has_bundle_timestamp = r.read_bit()?;
    if model.has_bundle_timestamp {
        model.bundle_timestamp = pull_text(&mut str_pool, m, &mut model.pool, MAX_BUNDLE_TS_LEN)?;
        let _ = parse_fhir_instant_days(model.pool.slice_ref(model.bundle_timestamp))?;
    }
    model.revoke_status = r.read_bits(2)? as u8;

    let (doc_type, doc_type_cc) = read_enum_cc(
        &mut r,
        &mut str_pool,
        m,
        &mut model.pool,
        &mut model.codings,
        2,
        DOC_COMBINED,
        DOC_CUSTOM,
        "invalid documentType code",
    )?;
    model.document_type = doc_type;
    model.document_type_cc = doc_type_cc;

    let eff = r.read_bits(17)? as u32;
    if eff > MAX_DATE_DAYS {
        return Err(malformed("effectiveDate out of range"));
    }
    model.effective_days = eff;

    if model.has_bundle_timestamp
        && is_default_day_instant(model.pool.slice_ref(model.bundle_timestamp), eff)
    {
        return Err(malformed("explicit Bundle.timestamp matching default is non-canonical"));
    }

    model.has_review_date = r.read_bit()?;
    if model.has_review_date {
        let rev = r.read_bits(17)? as u32;
        if rev > MAX_DATE_DAYS || rev < eff {
            return Err(malformed("invalid reviewDate"));
        }
        model.review_days = rev;
    }

    model.has_jurisdiction = r.read_bit()?;
    if model.has_jurisdiction {
        model.jurisdiction = pull_text(&mut str_pool, m, &mut model.pool, MAX_JURISDICTION_LEN)?;
    }

    // 2. Patient
    model.patient.has_identifier = r.read_bit()?;
    if model.patient.has_identifier {
        model.patient.identifier_system =
            pull_text(&mut str_pool, m, &mut model.pool, MAX_BUNDLE_IDENT_LEN)?;
        model.patient.identifier_value =
            pull_text(&mut str_pool, m, &mut model.pool, MAX_BUNDLE_IDENT_LEN)?;
    }
    let ngiven = (r.read_bits(2)? as u8) + 1;
    let gender = r.read_bits(3)? as u8;
    if gender > GENDER_UNKNOWN {
        return Err(malformed("invalid patient.gender code"));
    }
    let has_address = r.read_bit()?;
    let birth_days = r.read_bits(17)? as u32;
    if birth_days > MAX_DATE_DAYS {
        return Err(malformed("patient.birthDate out of range"));
    }
    model.patient.ngiven = ngiven;
    model.patient.gender = gender;
    model.patient.has_address = has_address;
    model.patient.birth_days = birth_days;
    model.patient.family = pull_text(&mut str_pool, m, &mut model.pool, MAX_NAME_PART_LEN)?;
    for i in 0..ngiven as usize {
        let g = pull_text(&mut str_pool, m, &mut model.pool, MAX_NAME_PART_LEN)?;
        if let Some(slot) = model.patient.given.get_mut(i) {
            *slot = g;
        }
    }
    if has_address {
        model.patient.address_city_state = pull_text(&mut str_pool, m, &mut model.pool, MAX_ADDR_LEN)?;
    }
    // Canonical check: explicit Patient.identifier must not duplicate deterministic UUID v5
    if model.patient.has_identifier
        && model.pool.slice_ref(model.patient.identifier_system) == b"urn:ietf:rfc:3986"
    {
        let val = model.pool.slice_ref(model.patient.identifier_value);
        if val.len() == 45 && val.starts_with(b"urn:uuid:") {
            let def_uuid = patient_default_uuid(m, &model.pool, &model.patient)?;
            if val.get(9..45) == Some(def_uuid.as_slice()) {
                return Err(malformed("explicit Patient.identifier matching default UUID v5 is non-canonical"));
            }
        }
    }

    // 3. Portable Medical Orders
    if has_orders {
        model.orders.present = true;
        model.orders.has_cpr = r.read_bit()?;
        if model.orders.has_cpr {
            model.orders.cpr_directive = r.read_bit()?;
            let (cpr, cpr_cc) = read_enum_cc(
                &mut r,
                &mut str_pool,
                m,
                &mut model.pool,
                &mut model.codings,
                2,
                CPR_DNR,
                CPR_CUSTOM,
                "invalid cpr code",
            )?;
            model.orders.cpr = cpr;
            model.orders.cpr_cc = cpr_cc;
            if cpr == CPR_CUSTOM {
                let dnp = r.read_bits(2)? as u8;
                if dnp > DNP_TRUE {
                    return Err(malformed("invalid custom CPR doNotPerform code"));
                }
                model.orders.cpr_dnp = dnp;
            }
        }

        model.orders.has_medical_interventions = r.read_bit()?;
        if model.orders.has_medical_interventions {
            model.orders.interv_directive = r.read_bit()?;
            let (interv, interv_cc) = read_enum_cc(
                &mut r,
                &mut str_pool,
                m,
                &mut model.pool,
                &mut model.codings,
                2,
                INTERV_COMFORT,
                INTERV_CUSTOM,
                "invalid medicalInterventions code",
            )?;
            model.orders.medical_interventions = interv;
            model.orders.medical_interventions_cc = interv_cc;
            model.orders.has_additional_text = r.read_bit()?;
            if model.orders.has_additional_text {
                model.orders.additional_text =
                    pull_text(&mut str_pool, m, &mut model.pool, MAX_ORDER_TEXT_LEN)?;
            }
        }

        let (intub, intub_cc) = read_enum_cc(
            &mut r,
            &mut str_pool,
            m,
            &mut model.pool,
            &mut model.codings,
            3,
            INTUB_DNI,
            INTUB_CUSTOM,
            "invalid intubation code",
        )?;
        model.orders.intubation = intub;
        model.orders.intubation_cc = intub_cc;
        if intub != INTUB_NONE {
            model.orders.intub_directive = r.read_bit()?;
        }

        let (nutr, nutr_cc) = read_enum_cc(
            &mut r,
            &mut str_pool,
            m,
            &mut model.pool,
            &mut model.codings,
            3,
            NUTR_NONE,
            NUTR_CUSTOM,
            "invalid artificialNutrition code",
        )?;
        model.orders.artificial_nutrition = nutr;
        model.orders.artificial_nutrition_cc = nutr_cc;
        if nutr != NUTR_UNSET {
            model.orders.nutr_directive = r.read_bit()?;
        }

        let (iv, iv_cc) = read_enum_cc(
            &mut r,
            &mut str_pool,
            m,
            &mut model.pool,
            &mut model.codings,
            3,
            IV_NONE,
            IV_CUSTOM,
            "invalid ivFluids code",
        )?;
        model.orders.iv_fluids = iv;
        model.orders.iv_fluids_cc = iv_cc;
        if iv != IV_UNSET {
            model.orders.iv_directive = r.read_bit()?;
        }

        let (abx, abx_cc) = read_enum_cc(
            &mut r,
            &mut str_pool,
            m,
            &mut model.pool,
            &mut model.codings,
            3,
            ABX_NONE,
            ABX_CUSTOM,
            "invalid antibiotics code",
        )?;
        model.orders.antibiotics = abx;
        model.orders.antibiotics_cc = abx_cc;
        if abx != ABX_UNSET {
            model.orders.abx_directive = r.read_bit()?;
        }

        let (xfer, xfer_cc) = read_enum_cc(
            &mut r,
            &mut str_pool,
            m,
            &mut model.pool,
            &mut model.codings,
            3,
            XFER_DO_NOT,
            XFER_CUSTOM,
            "invalid hospitalTransfer code",
        )?;
        model.orders.hospital_transfer = xfer;
        model.orders.hospital_transfer_cc = xfer_cc;
        if xfer != XFER_UNSET {
            model.orders.xfer_directive = r.read_bit()?;
        }

        if model.orders.is_empty_slots() {
            return Err(malformed("empty orders block is non-canonical"));
        }
    }

    // 4. Healthcare Agents / Proxies
    let nproxies = r.read_bits(3)? as u8;
    if nproxies as usize > MAX_PROXIES {
        return Err(malformed("invalid proxy count"));
    }
    if !has_orders && nproxies == 0 && !has_preferences {
        return Err(malformed("document must contain orders, proxies, or preferences"));
    }
    model.nproxies = nproxies;
    for i in 0..nproxies as usize {
        let (rel, rel_cc) = read_enum_cc(
            &mut r,
            &mut str_pool,
            m,
            &mut model.pool,
            &mut model.codings,
            4,
            REL_OTHER,
            REL_CUSTOM,
            "invalid proxy relationship code",
        )?;
        let (scope, scope_cc) = read_enum_cc(
            &mut r,
            &mut str_pool,
            m,
            &mut model.pool,
            &mut model.codings,
            2,
            SCOPE_MENTAL_HEALTH,
            SCOPE_CUSTOM,
            "invalid proxy scope code",
        )?;
        let has_phone = r.read_bit()?;
        let has_alt_phone = if has_phone { r.read_bit()? } else { false };
        let has_email = r.read_bit()?;
        if !has_phone && !has_email {
            return Err(malformed("proxy requires at least one phone or email"));
        }
        let name = pull_text(&mut str_pool, m, &mut model.pool, MAX_FULL_NAME_LEN)?;
        let phone = if has_phone {
            pull_text(&mut str_pool, m, &mut model.pool, MAX_PHONE_LEN)?
        } else {
            StrRef::EMPTY
        };
        let alt_phone = if has_alt_phone {
            pull_text(&mut str_pool, m, &mut model.pool, MAX_PHONE_LEN)?
        } else {
            StrRef::EMPTY
        };
        let email = if has_email {
            pull_text(&mut str_pool, m, &mut model.pool, MAX_EMAIL_LEN)?
        } else {
            StrRef::EMPTY
        };
        if let Some(slot) = model.proxies.get_mut(i) {
            *slot = HealthcareProxy {
                name,
                relationship: rel,
                relationship_cc: rel_cc,
                has_phone,
                phone,
                has_alt_phone,
                alt_phone,
                has_email,
                email,
                scope,
                scope_cc,
            };
        }
    }

    // 5. Care Experience & Personal Goals
    if has_preferences {
        model.preferences.present = true;
        let (organ, organ_cc) = read_enum_cc(
            &mut r,
            &mut str_pool,
            m,
            &mut model.pool,
            &mut model.codings,
            3,
            ORGAN_NO,
            ORGAN_CUSTOM,
            "invalid organDonation code",
        )?;
        model.preferences.organ_donation = organ;
        model.preferences.organ_donation_cc = organ_cc;
        if organ != ORGAN_UNSPECIFIED {
            model.preferences.has_organ_precond = r.read_bit()?;
            if model.preferences.has_organ_precond {
                model.preferences.organ_precond_cc =
                    read_cc(&mut r, &mut str_pool, m, &mut model.pool, &mut model.codings)?;
            }
        }

        let (autopsy, autopsy_cc) = read_enum_cc(
            &mut r,
            &mut str_pool,
            m,
            &mut model.pool,
            &mut model.codings,
            2,
            AUTOPSY_NOT_WANTED,
            AUTOPSY_CUSTOM,
            "invalid autopsy preference code",
        )?;
        model.preferences.autopsy = autopsy;
        model.preferences.autopsy_cc = autopsy_cc;
        if autopsy != AUTOPSY_UNSPECIFIED {
            model.preferences.has_autopsy_precond = r.read_bit()?;
            if model.preferences.has_autopsy_precond {
                model.preferences.autopsy_precond_cc =
                    read_cc(&mut r, &mut str_pool, m, &mut model.pool, &mut model.codings)?;
            }
        }

        let (place, place_cc) = read_enum_cc(
            &mut r,
            &mut str_pool,
            m,
            &mut model.pool,
            &mut model.codings,
            3,
            PLACE_HOSPITAL,
            PLACE_CUSTOM,
            "invalid preferredPlaceOfCare code",
        )?;
        model.preferences.preferred_place = place;
        model.preferences.preferred_place_cc = place_cc;
        if place != PLACE_NO_PREF {
            model.preferences.has_place_precond = r.read_bit()?;
            if model.preferences.has_place_precond {
                model.preferences.place_precond_cc =
                    read_cc(&mut r, &mut str_pool, m, &mut model.pool, &mut model.codings)?;
            }
        }

        model.preferences.has_religious_note = r.read_bit()?;
        model.preferences.has_what_matters = r.read_bit()?;
        if model.preferences.is_empty_values() {
            return Err(malformed("empty preferences block is non-canonical"));
        }
        if model.preferences.has_religious_note {
            model.preferences.religious_note =
                pull_text(&mut str_pool, m, &mut model.pool, MAX_RELIGIOUS_NOTE_LEN)?;
            model.preferences.has_religious_precond = r.read_bit()?;
            if model.preferences.has_religious_precond {
                model.preferences.religious_precond_cc =
                    read_cc(&mut r, &mut str_pool, m, &mut model.pool, &mut model.codings)?;
            }
        }
        if model.preferences.has_what_matters {
            model.preferences.goal_lifecycle_status = r.read_bits(3)? as u8;
            model.preferences.what_matters =
                pull_text(&mut str_pool, m, &mut model.pool, MAX_WHAT_MATTERS_LEN)?;
            model.preferences.has_goal_precond = r.read_bit()?;
            if model.preferences.has_goal_precond {
                model.preferences.goal_precond_cc =
                    read_cc(&mut r, &mut str_pool, m, &mut model.pool, &mut model.codings)?;
            }
        }
    }

    // 6. Attestation / Signers
    if has_attestation {
        model.attestation.present = true;
        model.attestation.has_patient_signed = r.read_bit()?;
        model.attestation.has_clinician_name = r.read_bit()?;
        let role = r.read_bits(3)? as u8;
        if role > ROLE_PA && role != ROLE_CUSTOM {
            return Err(malformed("invalid clinicianRole code"));
        }
        model.attestation.clinician_role = role;
        model.attestation.has_clinician_npi = r.read_bit()?;
        model.attestation.has_clinician_phone = r.read_bit()?;
        model.attestation.has_clinician_signed = r.read_bit()?;
        let nwit = r.read_bits(2)? as u8;
        if nwit as usize > MAX_WITNESSES {
            return Err(malformed("invalid witness count"));
        }
        model.attestation.nwitnesses = nwit;
        model.attestation.notarized = r.read_bit()?;
        if model.attestation.is_empty_values() {
            return Err(malformed("empty attestation block is non-canonical"));
        }

        if role == ROLE_CUSTOM {
            model.attestation.clinician_role_cc =
                read_cc(&mut r, &mut str_pool, m, &mut model.pool, &mut model.codings)?;
        }
        if model.attestation.has_patient_signed {
            let d = r.read_bits(17)? as u32;
            if d > MAX_DATE_DAYS {
                return Err(malformed("patientSignedDate out of range"));
            }
            model.attestation.patient_signed_days = d;
        }
        if model.attestation.has_clinician_npi {
            let npi = r.read_bits(34)?;
            if npi > MAX_NPI {
                return Err(malformed("clinicianNpi out of range"));
            }
            model.attestation.clinician_npi = npi;
        }
        if model.attestation.has_clinician_signed {
            let d = r.read_bits(17)? as u32;
            if d > MAX_DATE_DAYS {
                return Err(malformed("clinicianSignedDate out of range"));
            }
            model.attestation.clinician_signed_days = d;
        }
        if model.attestation.has_clinician_name {
            model.attestation.clinician_name =
                pull_text(&mut str_pool, m, &mut model.pool, MAX_FULL_NAME_LEN)?;
        }
        if model.attestation.has_clinician_phone {
            model.attestation.clinician_phone =
                pull_text(&mut str_pool, m, &mut model.pool, MAX_PHONE_LEN)?;
        }
        for i in 0..nwit as usize {
            let wref = pull_text(&mut str_pool, m, &mut model.pool, MAX_FULL_NAME_LEN)?;
            if let Some(slot) = model.attestation.witnesses.get_mut(i) {
                *slot = wref;
            }
        }
    }

    // 7. Embedded SMART Health Link
    if has_shlink {
        let shl = decode_shlink_pooled(&mut r, m, &mut model.pool, &mut str_pool)?;
        validate_text(model.pool.slice_ref(shl.url), shc2_codec_kit::shlink::MAX_SHL_URL_LEN)?;
        if shl.has_flag {
            validate_text(model.pool.slice_ref(shl.flag), shc2_codec_kit::shlink::MAX_SHL_FLAG_LEN)?;
        }
        if shl.has_label {
            validate_text(
                model.pool.slice_ref(shl.label),
                shc2_codec_kit::shlink::MAX_SHL_LABEL_LEN,
            )?;
        }
        model.shlink = shl;
    }

    r.finish()?;
    str_pool.finish()?;
    Ok(model)
}
