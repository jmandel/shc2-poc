//! Canonical bit-packed wire format v1 for `adi-polst` with `shc2-codec-kit::strpool`.
//! Wire layout: `[header byte (ver:4 | flags:4)][strpool section (Deflate8k)][MSB-first structured bitstream]`.

use crate::model::*;
use shc2_codec_kit::{
    alloc, at, decode_shlink_pooled, encode_shlink_pooled, limit, malformed, read_pool_section,
    unsupported, write_versioned_pooled_into, BitReader, BitWriter, Buf, Mem, PoolProfile,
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

pub fn encode_wire<M: Mem>(m: &mut M, model: &AdiPolstModel) -> R<&'static [u8]> {
    let header: u8 = (FORMAT_VERSION << 4)
        | ((model.orders.present as u8) << 3)
        | ((model.preferences.present as u8) << 2)
        | ((model.attestation.present as u8) << 1)
        | (model.shlink.present as u8);

    let pool_raw = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let mut str_pool = StrPoolWriter::new(pool_raw);
    let mut w = BitWriter::new(m, 512)?;

    // 1. Document metadata
    w.write_bits(model.document_type as u64, 2)?;
    w.write_bits(model.effective_days as u64, 17)?;
    w.write_bit(model.has_review_date)?;
    if model.has_review_date {
        w.write_bits(model.review_days as u64, 17)?;
    }
    w.write_bit(model.has_jurisdiction)?;
    if model.has_jurisdiction {
        str_pool.push(model.pool.slice_ref(model.jurisdiction))?;
    }

    // 2. Patient
    let p = &model.patient;
    if p.ngiven < 1 || p.ngiven as usize > MAX_GIVEN {
        return Err(malformed("invalid patient.given count"));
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

    // 3. Portable Medical Orders
    if model.orders.present {
        let o = &model.orders;
        w.write_bits(o.cpr as u64, 1)?;
        w.write_bits(o.medical_interventions as u64, 2)?;
        w.write_bits(o.intubation as u64, 2)?;
        w.write_bits(o.artificial_nutrition as u64, 2)?;
        w.write_bits(o.iv_fluids as u64, 2)?;
        w.write_bits(o.antibiotics as u64, 2)?;
        w.write_bits(o.hospital_transfer as u64, 2)?;
        w.write_bit(o.has_additional_text)?;
        if o.has_additional_text {
            str_pool.push(model.pool.slice_ref(o.additional_text))?;
        }
    }

    // 4. Healthcare Agents / Proxies
    if model.nproxies as usize > MAX_PROXIES {
        return Err(limit("proxies exceeds 4 entries"));
    }
    w.write_bits(model.nproxies as u64, 3)?;
    for i in 0..model.nproxies as usize {
        if let Some(pr) = model.proxies.get(i) {
            w.write_bits(pr.relationship as u64, 4)?;
            w.write_bits(pr.scope as u64, 2)?;
            w.write_bit(pr.has_alt_phone)?;
            w.write_bit(pr.has_email)?;
            str_pool.push(model.pool.slice_ref(pr.name))?;
            str_pool.push(model.pool.slice_ref(pr.phone))?;
            if pr.has_alt_phone {
                str_pool.push(model.pool.slice_ref(pr.alt_phone))?;
            }
            if pr.has_email {
                str_pool.push(model.pool.slice_ref(pr.email))?;
            }
        }
    }

    // 5. Care Experience & Personal Goals
    if model.preferences.present {
        let pref = &model.preferences;
        w.write_bits(pref.organ_donation as u64, 2)?;
        w.write_bits(pref.autopsy as u64, 2)?;
        w.write_bits(pref.preferred_place as u64, 2)?;
        w.write_bit(pref.has_religious_note)?;
        w.write_bit(pref.has_what_matters)?;
        if pref.has_religious_note {
            str_pool.push(model.pool.slice_ref(pref.religious_note))?;
        }
        if pref.has_what_matters {
            str_pool.push(model.pool.slice_ref(pref.what_matters))?;
        }
    }

    // 6. Attestation / Signers
    if model.attestation.present {
        let a = &model.attestation;
        w.write_bit(a.has_patient_signed)?;
        w.write_bit(a.has_clinician_name)?;
        w.write_bits(a.clinician_role as u64, 2)?;
        w.write_bit(a.has_clinician_npi)?;
        w.write_bit(a.has_clinician_phone)?;
        w.write_bit(a.has_clinician_signed)?;
        w.write_bits(a.nwitnesses as u64, 2)?;
        w.write_bit(a.notarized)?;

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

    // 1. Document metadata
    let doc_type = r.read_bits(2)? as u8;
    if doc_type > DOC_COMBINED {
        return Err(malformed("invalid documentType code"));
    }
    model.document_type = doc_type;

    let eff = r.read_bits(17)? as u32;
    if eff > MAX_DATE_DAYS {
        return Err(malformed("effectiveDate out of range"));
    }
    model.effective_days = eff;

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

    // 3. Portable Medical Orders
    if has_orders {
        model.orders.present = true;
        model.orders.cpr = r.read_bits(1)? as u8;
        let interv = r.read_bits(2)? as u8;
        if interv > INTERV_COMFORT {
            return Err(malformed("invalid medicalInterventions code"));
        }
        model.orders.medical_interventions = interv;
        model.orders.intubation = r.read_bits(2)? as u8;
        model.orders.artificial_nutrition = r.read_bits(2)? as u8;
        model.orders.iv_fluids = r.read_bits(2)? as u8;
        model.orders.antibiotics = r.read_bits(2)? as u8;
        model.orders.hospital_transfer = r.read_bits(2)? as u8;
        model.orders.has_additional_text = r.read_bit()?;
        if model.orders.has_additional_text {
            model.orders.additional_text =
                pull_text(&mut str_pool, m, &mut model.pool, MAX_ORDER_TEXT_LEN)?;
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
        let rel = r.read_bits(4)? as u8;
        if rel > REL_OTHER {
            return Err(malformed("invalid proxy relationship code"));
        }
        let scope = r.read_bits(2)? as u8;
        if scope > SCOPE_MENTAL_HEALTH {
            return Err(malformed("invalid proxy scope code"));
        }
        let has_alt_phone = r.read_bit()?;
        let has_email = r.read_bit()?;
        let name = pull_text(&mut str_pool, m, &mut model.pool, MAX_FULL_NAME_LEN)?;
        let phone = pull_text(&mut str_pool, m, &mut model.pool, MAX_PHONE_LEN)?;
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
                phone,
                has_alt_phone,
                alt_phone,
                has_email,
                email,
                scope,
            };
        }
    }

    // 5. Care Experience & Personal Goals
    if has_preferences {
        model.preferences.present = true;
        model.preferences.organ_donation = r.read_bits(2)? as u8;
        let autopsy = r.read_bits(2)? as u8;
        if autopsy > AUTOPSY_NOT_WANTED {
            return Err(malformed("invalid autopsy preference code"));
        }
        model.preferences.autopsy = autopsy;
        model.preferences.preferred_place = r.read_bits(2)? as u8;
        model.preferences.has_religious_note = r.read_bit()?;
        model.preferences.has_what_matters = r.read_bit()?;
        if model.preferences.is_empty_values() {
            return Err(malformed("empty preferences block is non-canonical"));
        }
        if model.preferences.has_religious_note {
            model.preferences.religious_note =
                pull_text(&mut str_pool, m, &mut model.pool, MAX_RELIGIOUS_NOTE_LEN)?;
        }
        if model.preferences.has_what_matters {
            model.preferences.what_matters =
                pull_text(&mut str_pool, m, &mut model.pool, MAX_WHAT_MATTERS_LEN)?;
        }
    }

    // 6. Attestation / Signers
    if has_attestation {
        let a = &mut model.attestation;
        a.present = true;
        a.has_patient_signed = r.read_bit()?;
        a.has_clinician_name = r.read_bit()?;
        a.clinician_role = r.read_bits(2)? as u8;
        a.has_clinician_npi = r.read_bit()?;
        a.has_clinician_phone = r.read_bit()?;
        a.has_clinician_signed = r.read_bit()?;
        let nwit = r.read_bits(2)? as u8;
        if nwit as usize > MAX_WITNESSES {
            return Err(malformed("invalid witness count"));
        }
        a.nwitnesses = nwit;
        a.notarized = r.read_bit()?;
        if a.is_empty_values() {
            return Err(malformed("empty attestation block is non-canonical"));
        }

        if a.has_patient_signed {
            let d = r.read_bits(17)? as u32;
            if d > MAX_DATE_DAYS {
                return Err(malformed("patientSignedDate out of range"));
            }
            a.patient_signed_days = d;
        }
        if a.has_clinician_npi {
            let npi = r.read_bits(34)?;
            if npi > MAX_NPI {
                return Err(malformed("clinicianNpi out of range"));
            }
            a.clinician_npi = npi;
        }
        if a.has_clinician_signed {
            let d = r.read_bits(17)? as u32;
            if d > MAX_DATE_DAYS {
                return Err(malformed("clinicianSignedDate out of range"));
            }
            a.clinician_signed_days = d;
        }
        if a.has_clinician_name {
            a.clinician_name = pull_text(&mut str_pool, m, &mut model.pool, MAX_FULL_NAME_LEN)?;
        }
        if a.has_clinician_phone {
            a.clinician_phone = pull_text(&mut str_pool, m, &mut model.pool, MAX_PHONE_LEN)?;
        }
        for i in 0..nwit as usize {
            let wname = pull_text(&mut str_pool, m, &mut model.pool, MAX_FULL_NAME_LEN)?;
            if let Some(slot) = a.witnesses.get_mut(i) {
                *slot = wname;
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
            validate_text(model.pool.slice_ref(shl.label), shc2_codec_kit::shlink::MAX_SHL_LABEL_LEN)?;
        }
        model.shlink = shl;
    }

    r.finish()?;
    str_pool.finish()?;

    Ok(model)
}
