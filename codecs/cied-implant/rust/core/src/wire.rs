//! Canonical bit-packed wire format for `cied-implant` using `shc2-codec-kit::strpool` (`Deflate8k`).
//! Wire layout: `[header byte][strpool section][MSB-first structured bitstream]`.

use crate::model::*;
use shc2_codec_kit::{
    alloc, at, decode_shlink_pooled, encode_shlink_pooled, limit, malformed, put,
    read_pool_section, unsupported, write_versioned_pooled_into, Av, BitReader, BitWriter, Buf,
    Mem, PoolProfile, StrPoolReader, StrPoolWriter, StrRef, MAX_CARD_BYTES, R,
};

pub const FORMAT_VERSION: u8 = 1;
pub const MAX_STR_POOL_BYTES: usize = 4096;
pub const POOL_PROFILE: PoolProfile = PoolProfile::Deflate8k;

fn push_text(pool: &mut StrPoolWriter, s: &[u8], max_len: usize) -> R<()> {
    validate_text(s, max_len)?;
    pool.push(s)
}

fn pull_text<M: Mem>(
    pool: &mut StrPoolReader<'_>,
    m: &mut M,
    buf: &mut Buf,
    max_len: usize,
) -> R<StrRef> {
    let s = pool.next_with_max(max_len)?;
    validate_text(s, max_len)?;
    buf.push_str(m, s)
}

fn valid_enum_or_custom(v: u8, max_builtin: u8, custom_code: u8) -> bool {
    v <= max_builtin || v == custom_code
}

#[inline(never)]
fn write_cc(
    w: &mut BitWriter,
    str_pool: &mut StrPoolWriter,
    buf: &Buf,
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
            push_text(str_pool, buf.slice_ref(c.system), MAX_CC_SYSTEM_LEN)?;
        }
        if c.has_code {
            push_text(str_pool, buf.slice_ref(c.code), MAX_CC_CODE_LEN)?;
        }
        if c.has_display {
            push_text(str_pool, buf.slice_ref(c.display), MAX_CC_DISPLAY_LEN)?;
        }
    }
    if cc.has_text {
        push_text(str_pool, buf.slice_ref(cc.text), MAX_CC_TEXT_LEN)?;
    }
    Ok(())
}

#[inline(never)]
fn read_cc<M: Mem>(
    r: &mut BitReader<'_>,
    str_pool: &mut StrPoolReader<'_>,
    m: &mut M,
    buf: &mut Buf,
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
            pull_text(str_pool, m, buf, MAX_CC_SYSTEM_LEN)?
        } else {
            StrRef::EMPTY
        };
        let code = if has_code {
            pull_text(str_pool, m, buf, MAX_CC_CODE_LEN)?
        } else {
            StrRef::EMPTY
        };
        let display = if has_display {
            pull_text(str_pool, m, buf, MAX_CC_DISPLAY_LEN)?
        } else {
            StrRef::EMPTY
        };
        codings.push(
            m,
            Coding { has_system, system, has_code, code, has_display, display },
        )?;
    }
    let text = if has_text {
        pull_text(str_pool, m, buf, MAX_CC_TEXT_LEN)?
    } else {
        StrRef::EMPTY
    };
    Ok(CustomCc { coding_start, coding_len: n as u8, has_text, text })
}

#[inline(never)]
fn write_device_extra(
    w: &mut BitWriter,
    str_pool: &mut StrPoolWriter,
    buf: &Buf,
    ex: &DeviceUsCoreExtra,
) -> R<()> {
    if !ex.has_udi && ex.has_udi_hr {
        return Err(malformed("udiCarrier.carrierHRF requires deviceIdentifier"));
    }
    w.write_bit(ex.has_udi)?;
    if ex.has_udi {
        w.write_bit(ex.has_udi_hr)?;
    }
    w.write_bit(ex.has_distinct_id)?;
    w.write_bit(ex.has_mfr_date)?;
    w.write_bit(ex.has_exp_date)?;
    w.write_bit(ex.has_lot_number)?;
    if ex.has_mfr_date {
        if ex.mfr_date_days > MAX_DATE_DAYS {
            return Err(malformed("device manufactureDate out of range"));
        }
        w.write_bits(ex.mfr_date_days as u64, 17)?;
    }
    if ex.has_exp_date {
        if ex.exp_date_days > MAX_DATE_DAYS {
            return Err(malformed("device expirationDate out of range"));
        }
        w.write_bits(ex.exp_date_days as u64, 17)?;
    }
    if ex.has_udi {
        push_text(str_pool, buf.slice_ref(ex.udi_di), MAX_UDI_DI_LEN)?;
        if ex.has_udi_hr {
            push_text(str_pool, buf.slice_ref(ex.udi_hr), MAX_UDI_HR_LEN)?;
        }
    }
    if ex.has_distinct_id {
        push_text(str_pool, buf.slice_ref(ex.distinct_id), MAX_DISTINCT_ID_LEN)?;
    }
    if ex.has_lot_number {
        push_text(str_pool, buf.slice_ref(ex.lot_number), MAX_LOT_LEN)?;
    }
    Ok(())
}

#[inline(never)]
fn read_device_extra<M: Mem>(
    r: &mut BitReader<'_>,
    str_pool: &mut StrPoolReader<'_>,
    m: &mut M,
    buf: &mut Buf,
) -> R<DeviceUsCoreExtra> {
    let has_udi = r.read_bit()?;
    let has_udi_hr = if has_udi { r.read_bit()? } else { false };
    let has_distinct_id = r.read_bit()?;
    let has_mfr_date = r.read_bit()?;
    let has_exp_date = r.read_bit()?;
    let has_lot_number = r.read_bit()?;

    let mfr_date_days = if has_mfr_date {
        let d = r.read_bits(17)? as u32;
        if d > MAX_DATE_DAYS {
            return Err(malformed("device manufactureDate out of range"));
        }
        d
    } else {
        0
    };
    let exp_date_days = if has_exp_date {
        let d = r.read_bits(17)? as u32;
        if d > MAX_DATE_DAYS {
            return Err(malformed("device expirationDate out of range"));
        }
        d
    } else {
        0
    };
    let (udi_di, udi_hr) = if has_udi {
        let di = pull_text(str_pool, m, buf, MAX_UDI_DI_LEN)?;
        let hr = if has_udi_hr {
            pull_text(str_pool, m, buf, MAX_UDI_HR_LEN)?
        } else {
            StrRef::EMPTY
        };
        (di, hr)
    } else {
        (StrRef::EMPTY, StrRef::EMPTY)
    };
    let distinct_id = if has_distinct_id {
        pull_text(str_pool, m, buf, MAX_DISTINCT_ID_LEN)?
    } else {
        StrRef::EMPTY
    };
    let lot_number = if has_lot_number {
        pull_text(str_pool, m, buf, MAX_LOT_LEN)?
    } else {
        StrRef::EMPTY
    };

    Ok(DeviceUsCoreExtra {
        has_udi,
        udi_di,
        has_udi_hr,
        udi_hr,
        has_distinct_id,
        distinct_id,
        has_mfr_date,
        mfr_date_days,
        has_exp_date,
        exp_date_days,
        has_lot_number,
        lot_number,
    })
}

#[inline(never)]
pub fn encode_wire<M: Mem>(m: &mut M, model: &CiedModel) -> R<&'static [u8]> {
    let header: u8 = (FORMAT_VERSION << 4)
        | ((model.settings.present as u8) << 3)
        | ((model.interrogation.present as u8) << 2)
        | ((model.shlink.present as u8) << 1);

    let pool_raw = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let mut str_pool = StrPoolWriter::new(pool_raw);
    let mut w = BitWriter::new(m, 512)?;

    // 0. Optional Bundle Metadata (identifier, timestamp)
    w.write_bit(model.has_bundle_ident)?;
    if model.has_bundle_ident {
        w.write_bit(model.has_bundle_ident_system)?;
        if model.has_bundle_ident_system {
            push_text(&mut str_pool, model.text.slice_ref(model.bundle_ident_system), MAX_IDENT_LEN)?;
        }
        push_text(&mut str_pool, model.text.slice_ref(model.bundle_ident_value), MAX_IDENT_LEN)?;
    }
    w.write_bit(model.has_bundle_timestamp)?;
    if model.has_bundle_timestamp {
        let ts = model.text.slice_ref(model.bundle_timestamp);
        validate_fhir_instant(ts)?;
        push_text(&mut str_pool, ts, MAX_TIMESTAMP_LEN)?;
    }

    // 1. Patient (US Core 7.0.0 Patient: identifier, name, birthDate, optional gender)
    let p = &model.patient;
    if p.ngiven < 1 || p.ngiven as usize > MAX_GIVEN {
        return Err(malformed("invalid patient.given count"));
    }
    if p.birth_days > MAX_DATE_DAYS || (p.has_gender && p.gender > 3) {
        return Err(malformed("invalid patient demographics"));
    }
    w.write_bits((p.ngiven - 1) as u64, 2)?;
    w.write_bits(p.birth_days as u64, 17)?;
    w.write_bit(p.has_gender)?;
    if p.has_gender {
        w.write_bits(p.gender as u64, 2)?;
    }
    push_text(&mut str_pool, model.text.slice_ref(p.ident_system), MAX_IDENT_LEN)?;
    push_text(&mut str_pool, model.text.slice_ref(p.ident_value), MAX_IDENT_LEN)?;
    push_text(&mut str_pool, model.text.slice_ref(p.family), MAX_NAME_LEN)?;
    for i in 0..p.ngiven as usize {
        push_text(&mut str_pool, model.text.slice_ref(at(&p.given, i)), MAX_NAME_LEN)?;
    }

    // 2. Pulse Generator
    let g = &model.generator;
    if !valid_enum_or_custom(g.device_type, DEVICE_TYPE_MAX_BUILTIN, DEVICE_TYPE_CUSTOM)
        || g.mfr_code > MFR_CUSTOM
        || (g.has_implant_date && g.implant_days > MAX_DATE_DAYS)
        || (g.has_implant_site
            && !valid_enum_or_custom(g.implant_site, IMPLANT_SITE_MAX_BUILTIN, IMPLANT_SITE_CUSTOM))
    {
        return Err(malformed("invalid generator fields"));
    }
    w.write_bits(g.device_type as u64, 3)?;
    w.write_bits(g.mfr_code as u64, 3)?;
    w.write_bit(g.has_implant_date)?;
    if g.has_implant_date {
        w.write_bits(g.implant_days as u64, 17)?;
    }
    w.write_bit(g.has_implant_site)?;
    if g.has_implant_site {
        w.write_bits(g.implant_site as u64, 3)?;
    }
    w.write_bit(g.has_center)?;
    w.write_bit(g.ep.present)?;
    if g.ep.present {
        w.write_bit(g.ep.has_phone)?;
    }
    if g.device_type == DEVICE_TYPE_CUSTOM {
        write_cc(&mut w, &mut str_pool, &model.text, &model.codings, g.device_type_cc)?;
    }
    if g.has_implant_site && g.implant_site == IMPLANT_SITE_CUSTOM {
        write_cc(&mut w, &mut str_pool, &model.text, &model.codings, g.implant_site_cc)?;
    }
    if g.mfr_code == MFR_CUSTOM {
        let s = model.text.slice_ref(g.mfr_custom);
        if lookup_manufacturer(s).is_some() {
            return Err(malformed("non-canonical custom manufacturer"));
        }
        push_text(&mut str_pool, s, MAX_MFR_LEN)?;
    }
    push_text(&mut str_pool, model.text.slice_ref(g.model), MAX_MODEL_LEN)?;
    push_text(&mut str_pool, model.text.slice_ref(g.serial_number), MAX_SERIAL_LEN)?;
    write_device_extra(&mut w, &mut str_pool, &model.text, &g.extra)?;
    if g.has_center {
        push_text(&mut str_pool, model.text.slice_ref(g.implanting_center), MAX_CENTER_LEN)?;
    }
    if g.ep.present {
        push_text(&mut str_pool, model.text.slice_ref(g.ep.name), MAX_NAME_LEN)?;
        if g.ep.has_phone {
            push_text(&mut str_pool, model.text.slice_ref(g.ep.phone), MAX_PHONE_LEN)?;
        }
    }

    // 3. MRI Safety
    let ms = &model.mri_safety;
    if !valid_enum_or_custom(ms.status, MRI_MR_SAFE, MRI_CUSTOM)
        || ms.whole_body_allowed > 2
        || ms.mri_mode_required > 2
        || ms.abandoned_leads_present > 2
    {
        return Err(malformed("invalid mriSafety enum"));
    }
    w.write_bits(ms.status as u64, 3)?;
    w.write_bit(ms.has_max_field)?;
    w.write_bits(ms.whole_body_allowed as u64, 2)?;
    w.write_bit(ms.has_max_sar)?;
    w.write_bits(ms.mri_mode_required as u64, 2)?;
    w.write_bits(ms.abandoned_leads_present as u64, 2)?;
    w.write_bit(ms.has_note)?;
    if ms.status == MRI_CUSTOM {
        write_cc(&mut w, &mut str_pool, &model.text, &model.codings, ms.status_cc)?;
    }
    if ms.has_max_field {
        if ms.max_field_tenths < 1 || ms.max_field_tenths > 70 {
            return Err(malformed("max static magnetic field out of range"));
        }
        w.write_bits((ms.max_field_tenths - 1) as u64, 7)?;
    }
    if ms.has_max_sar {
        if ms.max_sar_tenths < 1 || ms.max_sar_tenths > 100 {
            return Err(malformed("max whole-body SAR out of range"));
        }
        w.write_bits((ms.max_sar_tenths - 1) as u64, 7)?;
    }
    if ms.has_note {
        push_text(&mut str_pool, model.text.slice_ref(ms.conditions_note), MAX_NOTE_LEN)?;
    }

    // 4. Leads
    if model.nleads as usize > MAX_LEADS {
        return Err(malformed("lead count out of range"));
    }
    w.write_bits(model.nleads as u64, 3)?;
    for i in 0..model.nleads as usize {
        let Some(l) = model.leads.get(i) else {
            return Err(malformed("lead index out of range"));
        };
        if (l.has_chamber && !valid_enum_or_custom(l.chamber, CHAMBER_MAX_BUILTIN, CHAMBER_CUSTOM))
            || !valid_enum_or_custom(l.function, LEAD_FUNC_MAX_BUILTIN, LEAD_FUNC_CUSTOM)
            || !valid_enum_or_custom(l.status, LEAD_STATUS_UNKNOWN, LEAD_STATUS_CUSTOM)
            || l.mfr_code > MFR_CUSTOM
            || !valid_enum_or_custom(l.polarity, POLARITY_QUADRIPOLAR, POLARITY_CUSTOM)
            || (l.has_implant_date && l.implant_days > MAX_DATE_DAYS)
        {
            return Err(malformed("invalid lead fields"));
        }
        w.write_bit(l.has_chamber)?;
        if l.has_chamber {
            w.write_bits(l.chamber as u64, 3)?;
        }
        w.write_bits(l.function as u64, 2)?;
        w.write_bits(l.status as u64, 3)?;
        w.write_bits(l.mfr_code as u64, 3)?;
        w.write_bits(l.polarity as u64, 3)?;
        w.write_bit(l.has_implant_date)?;
        if l.has_implant_date {
            if g.has_implant_date {
                let same_dt = l.implant_days == g.implant_days;
                w.write_bit(same_dt)?;
                if !same_dt {
                    w.write_bits(l.implant_days as u64, 17)?;
                }
            } else {
                w.write_bits(l.implant_days as u64, 17)?;
            }
        }
        if l.has_chamber && l.chamber == CHAMBER_CUSTOM {
            write_cc(&mut w, &mut str_pool, &model.text, &model.codings, l.chamber_cc)?;
        }
        if l.function == LEAD_FUNC_CUSTOM {
            write_cc(&mut w, &mut str_pool, &model.text, &model.codings, l.function_cc)?;
        }
        if l.status == LEAD_STATUS_CUSTOM {
            write_cc(&mut w, &mut str_pool, &model.text, &model.codings, l.status_cc)?;
        }
        if l.polarity == POLARITY_CUSTOM {
            write_cc(&mut w, &mut str_pool, &model.text, &model.codings, l.polarity_cc)?;
        }
        if l.mfr_code == MFR_CUSTOM {
            let s = model.text.slice_ref(l.mfr_custom);
            if lookup_manufacturer(s).is_some() {
                return Err(malformed("non-canonical custom lead manufacturer"));
            }
            push_text(&mut str_pool, s, MAX_MFR_LEN)?;
        }
        push_text(&mut str_pool, model.text.slice_ref(l.model), MAX_MODEL_LEN)?;
        push_text(&mut str_pool, model.text.slice_ref(l.serial_number), MAX_SERIAL_LEN)?;
        write_device_extra(&mut w, &mut str_pool, &model.text, &l.extra)?;
    }

    // 5. Programmed Settings
    if model.settings.present {
        let s = &model.settings;
        if !valid_enum_or_custom(s.pacing_mode, PACING_MODE_MAX_BUILTIN, PACING_MODE_CUSTOM)
            || s.lower_rate_bpm < 30
            || s.lower_rate_bpm > 150
            || !valid_enum_or_custom(s.magnet_response, MAGNET_OFF, MAGNET_CUSTOM)
            || s.pacemaker_dependent > 2
        {
            return Err(malformed("invalid settings fields"));
        }
        w.write_bits(s.pacing_mode as u64, 4)?;
        w.write_bits((s.lower_rate_bpm - 30) as u64, 7)?;
        w.write_bit(s.has_upper_track)?;
        w.write_bit(s.has_upper_sensor)?;
        w.write_bit(s.has_vt_zone)?;
        w.write_bit(s.has_vf_zone)?;
        w.write_bits(s.magnet_response as u64, 3)?;
        w.write_bits(s.pacemaker_dependent as u64, 2)?;
        if s.pacing_mode == PACING_MODE_CUSTOM {
            write_cc(&mut w, &mut str_pool, &model.text, &model.codings, s.pacing_mode_cc)?;
        }
        if s.magnet_response == MAGNET_CUSTOM {
            write_cc(&mut w, &mut str_pool, &model.text, &model.codings, s.magnet_response_cc)?;
        }
        if s.has_upper_track {
            if s.upper_track_bpm < 80 || s.upper_track_bpm > 220 {
                return Err(malformed("upper tracking rate out of range"));
            }
            w.write_bits((s.upper_track_bpm - 80) as u64, 8)?;
        }
        if s.has_upper_sensor {
            if s.upper_sensor_bpm < 80 || s.upper_sensor_bpm > 220 {
                return Err(malformed("upper sensor rate out of range"));
            }
            w.write_bits((s.upper_sensor_bpm - 80) as u64, 8)?;
        }
        if s.has_vt_zone {
            if s.vt_zone_bpm < 100 || s.vt_zone_bpm > 260 {
                return Err(malformed("VT zone rate out of range"));
            }
            w.write_bits((s.vt_zone_bpm - 100) as u64, 8)?;
        }
        if s.has_vf_zone {
            if s.vf_zone_bpm < 150 || s.vf_zone_bpm > 300 {
                return Err(malformed("VF zone rate out of range"));
            }
            w.write_bits((s.vf_zone_bpm - 150) as u64, 8)?;
        }
    }

    // 6. Latest Interrogation
    if model.interrogation.present {
        let ig = &model.interrogation;
        if ig.date_days > MAX_DATE_DAYS
            || !valid_enum_or_custom(ig.battery_status, BATTERY_MAX_BUILTIN, BATTERY_CUSTOM)
            || ig.nmeas as usize > MAX_LEAD_MEASUREMENTS
        {
            return Err(malformed("invalid interrogation fields"));
        }
        w.write_bits(ig.date_days as u64, 17)?;
        w.write_bits(ig.battery_status as u64, 2)?;
        w.write_bit(ig.has_battery_pct)?;
        w.write_bit(ig.has_battery_yr)?;
        w.write_bit(ig.has_atrial_burden)?;
        w.write_bit(ig.has_shock_count)?;
        w.write_bits(ig.nmeas as u64, 3)?;
        if ig.battery_status == BATTERY_CUSTOM {
            write_cc(&mut w, &mut str_pool, &model.text, &model.codings, ig.battery_status_cc)?;
        }
        if ig.has_battery_pct {
            if ig.battery_pct > 100 {
                return Err(malformed("battery percentage out of range"));
            }
            w.write_bits(ig.battery_pct as u64, 7)?;
        }
        if ig.has_battery_yr {
            if ig.battery_yr_tenths > 250 {
                return Err(malformed("battery longevity out of range"));
            }
            w.write_bits(ig.battery_yr_tenths as u64, 8)?;
        }
        if ig.has_atrial_burden {
            if ig.atrial_burden_pct > 100 {
                return Err(malformed("atrial burden out of range"));
            }
            w.write_bits(ig.atrial_burden_pct as u64, 7)?;
        }
        if ig.has_shock_count {
            w.write_bits(ig.shock_count_12m as u64, 8)?;
        }
        for i in 0..ig.nmeas as usize {
            let Some(lm) = ig.measurements.get(i) else {
                return Err(malformed("lead measurement index out of range"));
            };
            if !valid_enum_or_custom(lm.chamber, CHAMBER_MAX_BUILTIN, CHAMBER_CUSTOM)
                || (!lm.has_impedance && !lm.has_threshold && !lm.has_sensing)
            {
                return Err(malformed("invalid lead measurement"));
            }
            w.write_bits(lm.chamber as u64, 3)?;
            w.write_bit(lm.has_impedance)?;
            w.write_bit(lm.has_threshold)?;
            w.write_bit(lm.has_sensing)?;
            if lm.chamber == CHAMBER_CUSTOM {
                write_cc(&mut w, &mut str_pool, &model.text, &model.codings, lm.chamber_cc)?;
            }
            if lm.has_impedance {
                if lm.impedance_ohms < 100 || lm.impedance_ohms > 3000 {
                    return Err(malformed("lead impedance out of range"));
                }
                w.write_bits((lm.impedance_ohms - 100) as u64, 12)?;
            }
            if lm.has_threshold {
                if lm.threshold_tenths_v < 1 || lm.threshold_tenths_v > 100 {
                    return Err(malformed("lead pacing threshold out of range"));
                }
                w.write_bits((lm.threshold_tenths_v - 1) as u64, 7)?;
            }
            if lm.has_sensing {
                if lm.sensing_tenths_mv < 1 || lm.sensing_tenths_mv > 350 {
                    return Err(malformed("lead sensing amplitude out of range"));
                }
                w.write_bits((lm.sensing_tenths_mv - 1) as u64, 9)?;
            }
        }
    }

    // 7. Embedded SMART Health Link
    if model.shlink.present {
        encode_shlink_pooled(&mut w, &model.text, &model.shlink, &mut str_pool)?;
    }

    let structured = w.finish();
    let scratch_len = POOL_PROFILE.encode_scratch_bytes(MAX_STR_POOL_BYTES);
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
        POOL_PROFILE,
        scratch,
    )?;

    if total > MAX_CARD_BYTES {
        return Err(limit("encoded card exceeds 4096 byte limit"));
    }
    Ok(dst.get(..total).unwrap_or(&[]))
}

#[inline(never)]
pub fn decode_wire<M: Mem>(m: &mut M, input: &[u8]) -> R<CiedModel> {
    if input.is_empty() {
        return Err(malformed("empty payload"));
    }
    if input.len() > MAX_CARD_BYTES {
        return Err(limit("payload exceeds 4096 byte limit"));
    }

    let header = at(input, 0);
    let version = header >> 4;
    if version == 0 {
        return Err(malformed("wire version 0 is invalid"));
    }
    if version != FORMAT_VERSION {
        return Err(unsupported("unsupported wire version"));
    }
    if (header & 0x01) != 0 {
        return Err(unsupported("reserved header flag is set"));
    }
    let has_settings = (header & 0x08) != 0;
    let has_interrogation = (header & 0x04) != 0;
    let has_shlink = (header & 0x02) != 0;

    let pool_out = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let scratch = alloc::<M, u8>(m, POOL_PROFILE.decode_scratch_bytes())?;
    let (mut str_pool, rest) = read_pool_section(
        input.get(1..).unwrap_or(&[]),
        POOL_PROFILE,
        pool_out,
        scratch,
    )?;

    let mut r = BitReader::new(rest);
    let mut model = CiedModel::new(m)?;

    // 0. Optional Bundle Metadata
    let has_bundle_ident = r.read_bit()?;
    if has_bundle_ident {
        model.has_bundle_ident = true;
        let has_sys = r.read_bit()?;
        if has_sys {
            model.has_bundle_ident_system = true;
            model.bundle_ident_system = pull_text(&mut str_pool, m, &mut model.text, MAX_IDENT_LEN)?;
        }
        model.bundle_ident_value = pull_text(&mut str_pool, m, &mut model.text, MAX_IDENT_LEN)?;
    }
    let has_bundle_timestamp = r.read_bit()?;
    if has_bundle_timestamp {
        model.has_bundle_timestamp = true;
        let ts = pull_text(&mut str_pool, m, &mut model.text, MAX_TIMESTAMP_LEN)?;
        validate_fhir_instant(model.text.slice_ref(ts))?;
        model.bundle_timestamp = ts;
    }

    // 1. Patient
    let ngiven = (r.read_bits(2)? as u8) + 1;
    let birth_days = r.read_bits(17)? as u32;
    let has_gender = r.read_bit()?;
    let gender = if has_gender { r.read_bits(2)? as u8 } else { 0 };
    if birth_days > MAX_DATE_DAYS || (has_gender && gender > 3) {
        return Err(malformed("invalid patient fields"));
    }
    model.patient.ident_system = pull_text(&mut str_pool, m, &mut model.text, MAX_IDENT_LEN)?;
    model.patient.ident_value = pull_text(&mut str_pool, m, &mut model.text, MAX_IDENT_LEN)?;
    model.patient.family = pull_text(&mut str_pool, m, &mut model.text, MAX_NAME_LEN)?;
    model.patient.ngiven = ngiven;
    for i in 0..ngiven as usize {
        let g = pull_text(&mut str_pool, m, &mut model.text, MAX_NAME_LEN)?;
        put(&mut model.patient.given, i, g);
    }
    model.patient.birth_days = birth_days;
    model.patient.has_gender = has_gender;
    model.patient.gender = gender;

    // 2. Pulse Generator
    let device_type = r.read_bits(3)? as u8;
    let mfr_code = r.read_bits(3)? as u8;
    let gen_has_implant_date = r.read_bit()?;
    let implant_days = if gen_has_implant_date { r.read_bits(17)? as u32 } else { 0 };
    let gen_has_implant_site = r.read_bit()?;
    let implant_site = if gen_has_implant_site { r.read_bits(3)? as u8 } else { 0 };
    let has_center = r.read_bit()?;
    let has_ep = r.read_bit()?;
    let has_ep_phone = if has_ep { r.read_bit()? } else { false };

    if !valid_enum_or_custom(device_type, DEVICE_TYPE_MAX_BUILTIN, DEVICE_TYPE_CUSTOM)
        || mfr_code > MFR_CUSTOM
        || (gen_has_implant_date && implant_days > MAX_DATE_DAYS)
        || (gen_has_implant_site
            && !valid_enum_or_custom(implant_site, IMPLANT_SITE_MAX_BUILTIN, IMPLANT_SITE_CUSTOM))
    {
        return Err(malformed("invalid generator fields"));
    }
    model.generator.device_type = device_type;
    if device_type == DEVICE_TYPE_CUSTOM {
        model.generator.device_type_cc =
            read_cc(&mut r, &mut str_pool, m, &mut model.text, &mut model.codings)?;
    }
    model.generator.has_implant_site = gen_has_implant_site;
    model.generator.implant_site = implant_site;
    if gen_has_implant_site && implant_site == IMPLANT_SITE_CUSTOM {
        model.generator.implant_site_cc =
            read_cc(&mut r, &mut str_pool, m, &mut model.text, &mut model.codings)?;
    }
    model.generator.mfr_code = mfr_code;
    if mfr_code == MFR_CUSTOM {
        let custom = pull_text(&mut str_pool, m, &mut model.text, MAX_MFR_LEN)?;
        if lookup_manufacturer(model.text.slice_ref(custom)).is_some() {
            return Err(malformed("non-canonical custom manufacturer"));
        }
        model.generator.mfr_custom = custom;
    }
    model.generator.model = pull_text(&mut str_pool, m, &mut model.text, MAX_MODEL_LEN)?;
    model.generator.serial_number = pull_text(&mut str_pool, m, &mut model.text, MAX_SERIAL_LEN)?;
    model.generator.extra = read_device_extra(&mut r, &mut str_pool, m, &mut model.text)?;
    model.generator.has_implant_date = gen_has_implant_date;
    model.generator.implant_days = implant_days;
    if has_center {
        model.generator.has_center = true;
        model.generator.implanting_center = pull_text(&mut str_pool, m, &mut model.text, MAX_CENTER_LEN)?;
    }
    if has_ep {
        model.generator.ep.present = true;
        model.generator.ep.name = pull_text(&mut str_pool, m, &mut model.text, MAX_NAME_LEN)?;
        if has_ep_phone {
            model.generator.ep.has_phone = true;
            model.generator.ep.phone = pull_text(&mut str_pool, m, &mut model.text, MAX_PHONE_LEN)?;
        }
    }

    // 3. MRI Safety
    let mri_status = r.read_bits(3)? as u8;
    let has_max_field = r.read_bit()?;
    let whole_body = r.read_bits(2)? as u8;
    let has_max_sar = r.read_bit()?;
    let mri_mode_req = r.read_bits(2)? as u8;
    let abandoned_leads = r.read_bits(2)? as u8;
    let has_note = r.read_bit()?;
    if !valid_enum_or_custom(mri_status, MRI_MR_SAFE, MRI_CUSTOM)
        || whole_body > 2
        || mri_mode_req > 2
        || abandoned_leads > 2
    {
        return Err(malformed("invalid mriSafety enum"));
    }
    model.mri_safety.status = mri_status;
    model.mri_safety.whole_body_allowed = whole_body;
    model.mri_safety.mri_mode_required = mri_mode_req;
    model.mri_safety.abandoned_leads_present = abandoned_leads;
    if mri_status == MRI_CUSTOM {
        model.mri_safety.status_cc =
            read_cc(&mut r, &mut str_pool, m, &mut model.text, &mut model.codings)?;
    }
    if has_max_field {
        let v = r.read_bits(7)? as u8;
        if v > 69 {
            return Err(malformed("max static magnetic field out of range"));
        }
        model.mri_safety.has_max_field = true;
        model.mri_safety.max_field_tenths = v + 1;
    }
    if has_max_sar {
        let v = r.read_bits(7)? as u8;
        if v > 99 {
            return Err(malformed("max whole-body SAR out of range"));
        }
        model.mri_safety.has_max_sar = true;
        model.mri_safety.max_sar_tenths = v + 1;
    }
    if has_note {
        model.mri_safety.has_note = true;
        model.mri_safety.conditions_note = pull_text(&mut str_pool, m, &mut model.text, MAX_NOTE_LEN)?;
    }

    // 4. Leads
    let nleads = r.read_bits(3)? as u8;
    if nleads as usize > MAX_LEADS {
        return Err(malformed("lead count out of range"));
    }
    model.nleads = nleads;
    for i in 0..nleads as usize {
        let has_chamber = r.read_bit()?;
        let chamber = if has_chamber { r.read_bits(3)? as u8 } else { 0 };
        let function = r.read_bits(2)? as u8;
        let status = r.read_bits(3)? as u8;
        let lmfr_code = r.read_bits(3)? as u8;
        let polarity = r.read_bits(3)? as u8;
        let lead_has_implant_date = r.read_bit()?;
        if (has_chamber && !valid_enum_or_custom(chamber, CHAMBER_MAX_BUILTIN, CHAMBER_CUSTOM))
            || !valid_enum_or_custom(function, LEAD_FUNC_MAX_BUILTIN, LEAD_FUNC_CUSTOM)
            || !valid_enum_or_custom(status, LEAD_STATUS_UNKNOWN, LEAD_STATUS_CUSTOM)
            || lmfr_code > MFR_CUSTOM
            || !valid_enum_or_custom(polarity, POLARITY_QUADRIPOLAR, POLARITY_CUSTOM)
        {
            return Err(malformed("invalid lead fields"));
        }
        let limplant_days = if lead_has_implant_date {
            if gen_has_implant_date {
                let same_dt = r.read_bit()?;
                if same_dt {
                    implant_days
                } else {
                    let d = r.read_bits(17)? as u32;
                    if d > MAX_DATE_DAYS || d == implant_days {
                        return Err(malformed("invalid or non-canonical lead implant date"));
                    }
                    d
                }
            } else {
                let d = r.read_bits(17)? as u32;
                if d > MAX_DATE_DAYS {
                    return Err(malformed("invalid lead implant date"));
                }
                d
            }
        } else {
            0
        };
        let chamber_cc = if has_chamber && chamber == CHAMBER_CUSTOM {
            read_cc(&mut r, &mut str_pool, m, &mut model.text, &mut model.codings)?
        } else {
            CustomCc::default()
        };
        let function_cc = if function == LEAD_FUNC_CUSTOM {
            read_cc(&mut r, &mut str_pool, m, &mut model.text, &mut model.codings)?
        } else {
            CustomCc::default()
        };
        let status_cc = if status == LEAD_STATUS_CUSTOM {
            read_cc(&mut r, &mut str_pool, m, &mut model.text, &mut model.codings)?
        } else {
            CustomCc::default()
        };
        let polarity_cc = if polarity == POLARITY_CUSTOM {
            read_cc(&mut r, &mut str_pool, m, &mut model.text, &mut model.codings)?
        } else {
            CustomCc::default()
        };
        let lmfr_custom = if lmfr_code == MFR_CUSTOM {
            let custom = pull_text(&mut str_pool, m, &mut model.text, MAX_MFR_LEN)?;
            if lookup_manufacturer(model.text.slice_ref(custom)).is_some() {
                return Err(malformed("non-canonical custom lead manufacturer"));
            }
            custom
        } else {
            StrRef::EMPTY
        };
        let lmodel = pull_text(&mut str_pool, m, &mut model.text, MAX_MODEL_LEN)?;
        let lserial = pull_text(&mut str_pool, m, &mut model.text, MAX_SERIAL_LEN)?;
        let lextra = read_device_extra(&mut r, &mut str_pool, m, &mut model.text)?;
        put(
            &mut model.leads,
            i,
            CiedLead {
                has_chamber,
                chamber,
                chamber_cc,
                function,
                function_cc,
                status,
                status_cc,
                mfr_code: lmfr_code,
                mfr_custom: lmfr_custom,
                model: lmodel,
                serial_number: lserial,
                extra: lextra,
                has_implant_date: lead_has_implant_date,
                implant_days: limplant_days,
                polarity,
                polarity_cc,
            },
        );
    }

    // 5. Programmed Settings
    if has_settings {
        let pacing_mode = r.read_bits(4)? as u8;
        let lower_off = r.read_bits(7)? as u8;
        let has_upper_track = r.read_bit()?;
        let has_upper_sensor = r.read_bit()?;
        let has_vt_zone = r.read_bit()?;
        let has_vf_zone = r.read_bit()?;
        let magnet_response = r.read_bits(3)? as u8;
        let pacemaker_dependent = r.read_bits(2)? as u8;
        if !valid_enum_or_custom(pacing_mode, PACING_MODE_MAX_BUILTIN, PACING_MODE_CUSTOM)
            || lower_off > 120
            || !valid_enum_or_custom(magnet_response, MAGNET_OFF, MAGNET_CUSTOM)
            || pacemaker_dependent > 2
        {
            return Err(malformed("invalid settings fields"));
        }
        model.settings.present = true;
        model.settings.pacing_mode = pacing_mode;
        model.settings.lower_rate_bpm = lower_off + 30;
        model.settings.magnet_response = magnet_response;
        model.settings.pacemaker_dependent = pacemaker_dependent;
        if pacing_mode == PACING_MODE_CUSTOM {
            model.settings.pacing_mode_cc =
                read_cc(&mut r, &mut str_pool, m, &mut model.text, &mut model.codings)?;
        }
        if magnet_response == MAGNET_CUSTOM {
            model.settings.magnet_response_cc =
                read_cc(&mut r, &mut str_pool, m, &mut model.text, &mut model.codings)?;
        }
        if has_upper_track {
            let v = r.read_bits(8)? as u8;
            if v > 140 {
                return Err(malformed("upper tracking rate out of range"));
            }
            model.settings.has_upper_track = true;
            model.settings.upper_track_bpm = v + 80;
        }
        if has_upper_sensor {
            let v = r.read_bits(8)? as u8;
            if v > 140 {
                return Err(malformed("upper sensor rate out of range"));
            }
            model.settings.has_upper_sensor = true;
            model.settings.upper_sensor_bpm = v + 80;
        }
        if has_vt_zone {
            let v = r.read_bits(8)? as u16;
            if v > 160 {
                return Err(malformed("VT zone rate out of range"));
            }
            model.settings.has_vt_zone = true;
            model.settings.vt_zone_bpm = v + 100;
        }
        if has_vf_zone {
            let v = r.read_bits(8)? as u16;
            if v > 150 {
                return Err(malformed("VF zone rate out of range"));
            }
            model.settings.has_vf_zone = true;
            model.settings.vf_zone_bpm = v + 150;
        }
    }

    // 6. Latest Interrogation
    if has_interrogation {
        let date_days = r.read_bits(17)? as u32;
        let battery_status = r.read_bits(2)? as u8;
        let has_battery_pct = r.read_bit()?;
        let has_battery_yr = r.read_bit()?;
        let has_atrial_burden = r.read_bit()?;
        let has_shock_count = r.read_bit()?;
        let nmeas = r.read_bits(3)? as u8;
        if date_days > MAX_DATE_DAYS
            || !valid_enum_or_custom(battery_status, BATTERY_MAX_BUILTIN, BATTERY_CUSTOM)
            || nmeas as usize > MAX_LEAD_MEASUREMENTS
        {
            return Err(malformed("invalid interrogation fields"));
        }
        model.interrogation.present = true;
        model.interrogation.date_days = date_days;
        model.interrogation.battery_status = battery_status;
        model.interrogation.nmeas = nmeas;
        if battery_status == BATTERY_CUSTOM {
            model.interrogation.battery_status_cc =
                read_cc(&mut r, &mut str_pool, m, &mut model.text, &mut model.codings)?;
        }
        if has_battery_pct {
            let v = r.read_bits(7)? as u8;
            if v > 100 {
                return Err(malformed("battery percentage out of range"));
            }
            model.interrogation.has_battery_pct = true;
            model.interrogation.battery_pct = v;
        }
        if has_battery_yr {
            let v = r.read_bits(8)? as u8;
            if v > 250 {
                return Err(malformed("battery longevity out of range"));
            }
            model.interrogation.has_battery_yr = true;
            model.interrogation.battery_yr_tenths = v;
        }
        if has_atrial_burden {
            let v = r.read_bits(7)? as u8;
            if v > 100 {
                return Err(malformed("atrial burden out of range"));
            }
            model.interrogation.has_atrial_burden = true;
            model.interrogation.atrial_burden_pct = v;
        }
        if has_shock_count {
            model.interrogation.has_shock_count = true;
            model.interrogation.shock_count_12m = r.read_bits(8)? as u8;
        }
        for i in 0..nmeas as usize {
            let chamber = r.read_bits(3)? as u8;
            let has_imp = r.read_bit()?;
            let has_thr = r.read_bit()?;
            let has_sns = r.read_bit()?;
            if !valid_enum_or_custom(chamber, CHAMBER_MAX_BUILTIN, CHAMBER_CUSTOM)
                || (!has_imp && !has_thr && !has_sns)
            {
                return Err(malformed("invalid lead measurement"));
            }
            let chamber_cc = if chamber == CHAMBER_CUSTOM {
                read_cc(&mut r, &mut str_pool, m, &mut model.text, &mut model.codings)?
            } else {
                CustomCc::default()
            };
            // Reject duplicate chambers across measurements
            for prev in 0..i {
                let p = at(&model.interrogation.measurements, prev);
                if chambers_equal(&model.text, &model.codings, p.chamber, p.chamber_cc, chamber, chamber_cc) {
                    return Err(malformed("duplicate chamber in leadMeasurements"));
                }
            }
            let impedance_ohms = if has_imp {
                let v = r.read_bits(12)? as u16;
                if v > 2900 {
                    return Err(malformed("lead impedance out of range"));
                }
                v + 100
            } else {
                0
            };
            let threshold_tenths_v = if has_thr {
                let v = r.read_bits(7)? as u8;
                if v > 99 {
                    return Err(malformed("lead pacing threshold out of range"));
                }
                v + 1
            } else {
                0
            };
            let sensing_tenths_mv = if has_sns {
                let v = r.read_bits(9)? as u16;
                if v > 349 {
                    return Err(malformed("lead sensing amplitude out of range"));
                }
                v + 1
            } else {
                0
            };
            put(
                &mut model.interrogation.measurements,
                i,
                LeadMeasurement {
                    chamber,
                    chamber_cc,
                    has_impedance: has_imp,
                    impedance_ohms,
                    has_threshold: has_thr,
                    threshold_tenths_v,
                    has_sensing: has_sns,
                    sensing_tenths_mv,
                },
            );
        }
    }

    // 7. Embedded SMART Health Link
    if has_shlink {
        model.shlink = decode_shlink_pooled(&mut r, m, &mut model.text, &mut str_pool)?;
    }

    r.finish()?;
    str_pool.finish()?;

    // Enforce strict canonicality via deterministic re-encode comparison
    let canonical = encode_wire(m, &model)?;
    if canonical != input {
        return Err(malformed("non-canonical wire encoding"));
    }

    Ok(model)
}
