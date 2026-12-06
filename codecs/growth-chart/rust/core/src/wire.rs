//! Canonical bit-packed + delta/zigzag wire format for `growth-chart`
//! using `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`) and `shc2-codec-kit::shlink`.
//!
//! Wire layout:
//!   `[version: 1 byte (0x01)][strpool section (Deflate8k)][structured bit-stream]`

use crate::model::*;
use shc2_codec_kit::{
    alloc, at, decode_shlink_pooled, encode_shlink_pooled, limit, malformed, put,
    read_pool_section, unsupported, write_versioned_pooled_into, BitReader, BitWriter, Buf, Mem,
    PoolProfile, ShlInput, StrPoolReader, StrPoolWriter, StrRef, R,
};

fn read_validated_str<M: Mem>(
    pool: &mut StrPoolReader<'_>,
    m: &mut M,
    text: &mut Buf,
    max_len: usize,
) -> R<StrRef> {
    let s = pool.next_with_max(max_len)?;
    validate_text(s, max_len)?;
    text.push_str(m, s)
}

#[inline(never)]
pub fn encode_wire<M: Mem>(m: &mut M, text: &Buf, gc: &GrowthChart) -> R<&'static [u8]> {
    if gc.nvisits == 0 || gc.nvisits > MAX_VISITS {
        return Err(malformed("invalid visit count"));
    }

    let pool_raw = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let mut str_pool = StrPoolWriter::new(pool_raw);
    let mut w = BitWriter::new(m, MAX_CARD_BYTES)?;

    let p = &gc.patient;
    let has_family = !p.family.is_empty();
    let has_prov_name = !gc.provider.name.is_empty();
    let has_prov_clinic = !gc.provider.clinic_name.is_empty();

    let mut any_hc = false;
    let mut any_bone_age = false;
    let mut any_note = false;
    let mut any_pos_override = false;
    for i in 0..gc.nvisits {
        if let Some(v) = gc.visits.get(i) {
            if v.has_hc {
                any_hc = true;
            }
            if v.has_bone_age {
                any_bone_age = true;
            }
            if v.has_any_note() {
                any_note = true;
            }
            if v.is_pos_override() {
                any_pos_override = true;
            }
        }
    }

    if p.sex > SEX_UNKNOWN {
        return Err(malformed("invalid patient.sex"));
    }

    // Header flags (15 bits)
    w.write_bits(p.sex as u64, 2)?;
    w.write_bit(has_family)?;
    w.write_bits(p.ngiven as u64, 3)?;
    w.write_bit(p.has_ga_weeks)?;
    w.write_bit(p.has_mph)?;
    w.write_bit(has_prov_name)?;
    w.write_bit(has_prov_clinic)?;
    w.write_bit(gc.shlink.present)?;
    w.write_bit(any_hc)?;
    w.write_bit(any_bone_age)?;
    w.write_bit(any_note)?;
    w.write_bit(any_pos_override)?;

    // Patient birthDate (17 bits, days since 1900-01-01)
    w.write_bits(p.birth_days as u64, 17)?;

    // Optional gestational age at birth
    if p.has_ga_weeks {
        w.write_bits((p.ga_weeks - MIN_GA_WEEKS) as u64, 5)?;
        w.write_bit(p.has_ga_days)?;
        if p.has_ga_days {
            w.write_bits(p.ga_days as u64, 3)?;
        }
    }

    // Optional mid-parental target height
    if p.has_mph {
        w.write_bits((p.mph_mm - MIN_MPH_MM) as u64, 10)?;
    }

    // Header strings pushed in exact canonical order:
    // 1. Patient.name[0].family, 2. Patient.name[0].given[..],
    // 3. Practitioner.name[0].text, 4. Organization.name
    if has_family {
        str_pool.push(text.slice_ref(p.family))?;
    }
    for i in 0..p.ngiven as usize {
        str_pool.push(text.slice_ref(at(&p.given, i)))?;
    }
    if has_prov_name {
        str_pool.push(text.slice_ref(gc.provider.name))?;
    }
    if has_prov_clinic {
        str_pool.push(text.slice_ref(gc.provider.clinic_name))?;
    }

    // 5. Optional embedded SMART Health Link (url body, custom flag, label pooled; 32-byte key raw)
    if gc.shlink.present {
        encode_shlink_pooled(&mut w, text, &gc.shlink, &mut str_pool)?;
    }

    // Visits count (7 bits: nvisits - 1 in 0..=127)
    w.write_bits((gc.nvisits - 1) as u64, 7)?;

    // Longitudinal delta state
    let mut prev_age: u16 = 0;
    let mut prev_height: Option<u16> = None;
    let mut prev_weight: Option<u16> = None;
    let mut prev_hc: Option<u16> = None;
    let mut prev_bone_age: Option<u8> = None;

    for i in 0..gc.nvisits {
        let Some(v) = gc.visits.get(i) else {
            return Err(malformed("visit index out of bounds"));
        };

        // Age in days: visit 0 writes age_days (ULEB128), visit i>0 writes (age_days - prev_age - 1) (ULEB128)
        if i == 0 {
            w.write_uleb(v.age_days as u64)?;
        } else {
            let delta = v
                .age_days
                .checked_sub(prev_age)
                .and_then(|d| d.checked_sub(1))
                .ok_or(malformed("visits not strictly chronological"))?;
            w.write_uleb(delta as u64)?;
        }
        prev_age = v.age_days;

        // Per-visit presence flags
        w.write_bit(v.has_height)?;
        w.write_bit(v.has_weight)?;
        if any_hc {
            w.write_bit(v.has_hc)?;
        }
        if any_bone_age {
            w.write_bit(v.has_bone_age)?;
        }

        // Measurements (each optionally followed by its per-observation note flag & pooled text)
        if v.has_height {
            if any_pos_override {
                w.write_bit(v.is_pos_override())?;
            }
            match prev_height {
                None => w.write_bits((v.height_mm - MIN_HEIGHT_MM) as u64, 12)?,
                Some(ph) => w.write_zigzag(v.height_mm as i64 - ph as i64)?,
            }
            prev_height = Some(v.height_mm);
            if any_note {
                let has_n = !v.height_note.is_empty();
                w.write_bit(has_n)?;
                if has_n {
                    str_pool.push(text.slice_ref(v.height_note))?;
                }
            }
        }

        if v.has_weight {
            match prev_weight {
                None => w.write_bits((v.weight_dag - MIN_WEIGHT_DAG) as u64, 15)?,
                Some(pw) => w.write_zigzag(v.weight_dag as i64 - pw as i64)?,
            }
            prev_weight = Some(v.weight_dag);
            if any_note {
                let has_n = !v.weight_note.is_empty();
                w.write_bit(has_n)?;
                if has_n {
                    str_pool.push(text.slice_ref(v.weight_note))?;
                }
            }
        }

        if v.has_hc {
            match prev_hc {
                None => w.write_bits((v.hc_mm - MIN_HC_MM) as u64, 9)?,
                Some(phc) => w.write_zigzag(v.hc_mm as i64 - phc as i64)?,
            }
            prev_hc = Some(v.hc_mm);
            if any_note {
                let has_n = !v.hc_note.is_empty();
                w.write_bit(has_n)?;
                if has_n {
                    str_pool.push(text.slice_ref(v.hc_note))?;
                }
            }
        }

        if v.has_bone_age {
            match prev_bone_age {
                None => w.write_bits(v.bone_age_months as u64, 8)?,
                Some(pba) => w.write_zigzag(v.bone_age_months as i64 - pba as i64)?,
            }
            prev_bone_age = Some(v.bone_age_months);
            if any_note {
                let has_n = !v.bone_age_note.is_empty();
                w.write_bit(has_n)?;
                if has_n {
                    str_pool.push(text.slice_ref(v.bone_age_note))?;
                }
            }
        }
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
        FORMAT_VERSION,
        &str_pool,
        structured,
        PoolProfile::Deflate8k,
        scratch,
    )?;

    if total > MAX_CARD_BYTES {
        return Err(limit("encoded card exceeds 4096-byte limit"));
    }
    Ok(dst.get(..total).unwrap_or(&[]))
}

#[inline(never)]
pub fn decode_wire<M: Mem>(m: &mut M, text: &mut Buf, input: &[u8]) -> R<GrowthChart> {
    if input.is_empty() {
        return Err(malformed("empty card input"));
    }
    if input.len() > MAX_CARD_BYTES {
        return Err(limit("card input exceeds 4096-byte limit"));
    }

    let ver = at(input, 0);
    if ver == 0 || ver >= 0x80 {
        return Err(malformed("invalid wire version byte"));
    }
    if ver != FORMAT_VERSION {
        return Err(unsupported("unsupported wire version"));
    }

    let pool_out = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let scratch = alloc::<M, u8>(m, PoolProfile::Deflate8k.decode_scratch_bytes())?;
    let (mut str_pool, rest) = read_pool_section(
        input.get(1..).unwrap_or(&[]),
        PoolProfile::Deflate8k,
        pool_out,
        scratch,
    )?;

    let mut r = BitReader::new(rest);

    // Header flags (15 bits)
    let sex = r.read_bits(2)? as u8;
    let has_family = r.read_bit()?;
    let ngiven = r.read_bits(3)? as u8;
    if ngiven as usize > MAX_GIVEN_NAMES {
        return Err(malformed("patient.given count out of range"));
    }
    let has_ga_weeks = r.read_bit()?;
    let has_mph = r.read_bit()?;
    let has_prov_name = r.read_bit()?;
    let has_prov_clinic = r.read_bit()?;
    let has_shlink = r.read_bit()?;
    let any_hc = r.read_bit()?;
    let any_bone_age = r.read_bit()?;
    let any_note = r.read_bit()?;
    let any_pos_override = r.read_bit()?;

    let birth_days = r.read_bits(17)? as u32;
    if birth_days > MAX_BIRTH_DAYS_1900 {
        return Err(malformed("birthDate out of valid range"));
    }

    let mut patient = Patient {
        sex,
        birth_days,
        ngiven,
        ..Patient::default()
    };

    if has_ga_weeks {
        let ga_off = r.read_bits(5)? as u8;
        if ga_off > MAX_GA_WEEKS - MIN_GA_WEEKS {
            return Err(malformed("gestational age weeks out of range"));
        }
        patient.has_ga_weeks = true;
        patient.ga_weeks = MIN_GA_WEEKS + ga_off;
        let has_ga_days = r.read_bit()?;
        if has_ga_days {
            let ga_d = r.read_bits(3)? as u8;
            if ga_d > MAX_GA_DAYS {
                return Err(malformed("gestational age days out of range"));
            }
            patient.has_ga_days = true;
            patient.ga_days = ga_d;
        }
    }

    if has_mph {
        let mph_off = r.read_bits(10)? as u16;
        if mph_off > MAX_MPH_MM - MIN_MPH_MM {
            return Err(malformed("mid-parental height out of range"));
        }
        patient.has_mph = true;
        patient.mph_mm = MIN_MPH_MM + mph_off;
    }

    if has_family {
        patient.family = read_validated_str(&mut str_pool, m, text, MAX_NAME_LEN)?;
    }
    for i in 0..ngiven as usize {
        let g = read_validated_str(&mut str_pool, m, text, MAX_NAME_LEN)?;
        put(&mut patient.given, i, g);
    }

    let mut provider = Provider::default();
    if has_prov_name {
        provider.name = read_validated_str(&mut str_pool, m, text, MAX_PROVIDER_LEN)?;
    }
    if has_prov_clinic {
        provider.clinic_name = read_validated_str(&mut str_pool, m, text, MAX_PROVIDER_LEN)?;
    }

    let shlink = if has_shlink {
        let shl = decode_shlink_pooled(&mut r, m, text, &mut str_pool)?;
        validate_text(text.slice_ref(shl.url), 512)?;
        if shl.has_exp && shl.exp > MAX_SAFE_INT {
            return Err(malformed("shlink.exp exceeds safe integer range"));
        }
        if shl.has_flag {
            validate_text(text.slice_ref(shl.flag), 16)?;
        }
        if shl.has_label {
            validate_text(text.slice_ref(shl.label), 128)?;
        }
        shl
    } else {
        ShlInput::default()
    };

    let nvisits = (r.read_bits(7)? as usize) + 1;
    let visits = alloc::<M, Visit>(m, nvisits)?;

    let mut prev_age: u16 = 0;
    let mut prev_height: Option<u16> = None;
    let mut prev_weight: Option<u16> = None;
    let mut prev_hc: Option<u16> = None;
    let mut prev_bone_age: Option<u8> = None;

    let mut saw_hc = false;
    let mut saw_bone_age = false;
    let mut saw_note = false;
    let mut saw_pos_override = false;

    for i in 0..nvisits {
        let age_u64 = if i == 0 {
            r.read_uleb()?
        } else {
            let delta = r.read_uleb()?;
            (prev_age as u64).saturating_add(1).saturating_add(delta)
        };
        if age_u64 > MAX_AGE_DAYS as u64 {
            return Err(malformed("visit age exceeds 7670 days"));
        }
        let age_days = age_u64 as u16;
        prev_age = age_days;

        let has_height = r.read_bit()?;
        let has_weight = r.read_bit()?;
        let has_hc = if any_hc { r.read_bit()? } else { false };
        let has_bone_age = if any_bone_age { r.read_bit()? } else { false };

        if !has_height && !has_weight && !has_hc && !has_bone_age {
            return Err(malformed("visit has no anthropometric measurements"));
        }

        let mut v = Visit {
            age_days,
            has_height,
            has_weight,
            has_hc,
            has_bone_age,
            ..Visit::default()
        };

        if has_height {
            let def_pos = Visit::default_height_pos(age_days);
            let pos_ovr = if any_pos_override { r.read_bit()? } else { false };
            if pos_ovr {
                saw_pos_override = true;
                v.height_pos = if def_pos == POS_RECUMBENT {
                    POS_STANDING
                } else {
                    POS_RECUMBENT
                };
            } else {
                v.height_pos = def_pos;
            }
            let h_val: i64 = match prev_height {
                None => {
                    let off = r.read_bits(12)? as i64;
                    MIN_HEIGHT_MM as i64 + off
                }
                Some(ph) => (ph as i64).saturating_add(r.read_zigzag()?),
            };
            if h_val < MIN_HEIGHT_MM as i64 || h_val > MAX_HEIGHT_MM as i64 {
                return Err(malformed("decoded height out of range"));
            }
            v.height_mm = h_val as u16;
            prev_height = Some(v.height_mm);
            if any_note && r.read_bit()? {
                saw_note = true;
                v.height_note = read_validated_str(&mut str_pool, m, text, MAX_NOTE_LEN)?;
            }
        }

        if has_weight {
            let w_val: i64 = match prev_weight {
                None => {
                    let off = r.read_bits(15)? as i64;
                    MIN_WEIGHT_DAG as i64 + off
                }
                Some(pw) => (pw as i64).saturating_add(r.read_zigzag()?),
            };
            if w_val < MIN_WEIGHT_DAG as i64 || w_val > MAX_WEIGHT_DAG as i64 {
                return Err(malformed("decoded weight out of range"));
            }
            v.weight_dag = w_val as u16;
            prev_weight = Some(v.weight_dag);
            if any_note && r.read_bit()? {
                saw_note = true;
                v.weight_note = read_validated_str(&mut str_pool, m, text, MAX_NOTE_LEN)?;
            }
        }

        if has_hc {
            saw_hc = true;
            let hc_val: i64 = match prev_hc {
                None => {
                    let off = r.read_bits(9)? as i64;
                    MIN_HC_MM as i64 + off
                }
                Some(phc) => (phc as i64).saturating_add(r.read_zigzag()?),
            };
            if hc_val < MIN_HC_MM as i64 || hc_val > MAX_HC_MM as i64 {
                return Err(malformed("decoded head circumference out of range"));
            }
            v.hc_mm = hc_val as u16;
            prev_hc = Some(v.hc_mm);
            if any_note && r.read_bit()? {
                saw_note = true;
                v.hc_note = read_validated_str(&mut str_pool, m, text, MAX_NOTE_LEN)?;
            }
        }

        if has_bone_age {
            saw_bone_age = true;
            let ba_val: i64 = match prev_bone_age {
                None => r.read_bits(8)? as i64,
                Some(pba) => (pba as i64).saturating_add(r.read_zigzag()?),
            };
            if ba_val < 0 || ba_val > MAX_BONE_AGE_MONTHS as i64 {
                return Err(malformed("decoded bone age out of range"));
            }
            v.bone_age_months = ba_val as u8;
            prev_bone_age = Some(v.bone_age_months);
            if any_note && r.read_bit()? {
                saw_note = true;
                v.bone_age_note = read_validated_str(&mut str_pool, m, text, MAX_NOTE_LEN)?;
            }
        }

        put(visits, i, v);
    }

    r.finish()?;
    str_pool.finish()?;

    // Reject non-canonical chart-level presence flags
    if (any_hc && !saw_hc)
        || (any_bone_age && !saw_bone_age)
        || (any_note && !saw_note)
        || (any_pos_override && !saw_pos_override)
    {
        return Err(malformed("non-canonical chart-level presence flag"));
    }

    let gc = GrowthChart {
        patient,
        provider,
        visits,
        nvisits,
        shlink,
    };

    // Strict full round-trip canonicality check: guarantees optimal strpool mode, canonical shlink flags,
    // canonical varints, and zero non-canonical encodings.
    let reenc = encode_wire(m, text, &gc)?;
    if reenc != input {
        return Err(malformed("non-canonical wire encoding"));
    }

    Ok(gc)
}
