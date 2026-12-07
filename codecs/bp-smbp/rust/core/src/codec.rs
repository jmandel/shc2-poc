//! Canonical binary wire codec for `bp-smbp` (format version 1).
//!
//! Layout: `[0x01][strpool section (PoolProfile::Deflate8k)][MSB-first structured bit-stream]`.
//! Pure `#![no_std]`, zero floats, zero panics, 100% canonical (decoder re-encodes and checks
//! exact byte equality).

use crate::model::*;
use shc2_codec_kit::bits::{zigzag_decode, zigzag_encode, BitReader, BitWriter};
use shc2_codec_kit::mem::*;
use shc2_codec_kit::strpool::{
    read_pool_section, write_pool_section, PoolProfile, StrPoolReader, StrPoolWriter,
};

const MAGIC_V1: u8 = 0x01;
const RICE_ESCAPE_Q: u32 = 15;

const HR_NONE: u8 = 0;
const HR_ALL: u8 = 1;
const HR_MIXED: u8 = 2;
const HR_SUMMARY_ONLY: u8 = 3;

#[inline]
fn is_am_minute(time_min: u32) -> bool {
    let tod = time_min % 1440;
    tod >= 240 && tod < 720
}

#[inline]
fn uleb_bits(mut v: u64) -> usize {
    let mut bytes = 1usize;
    while v >= 0x80 {
        v >>= 7;
        bytes += 1;
    }
    bytes * 8
}

#[inline]
fn rice_bits(val: u64, k: u8) -> usize {
    let q = val >> k;
    if q < RICE_ESCAPE_Q as u64 {
        (q as usize) + 1 + (k as usize)
    } else {
        let base = (RICE_ESCAPE_Q as u64) << k;
        (RICE_ESCAPE_Q as usize) + uleb_bits(val - base)
    }
}

fn write_rice(w: &mut BitWriter, val: u64, k: u8) -> R<()> {
    let q = val >> k;
    if q < RICE_ESCAPE_Q as u64 {
        let mut i = 0u64;
        while i < q {
            w.write_bit(true)?;
            i += 1;
        }
        w.write_bit(false)?;
        if k > 0 {
            let mask = (1u64 << k) - 1;
            w.write_bits(val & mask, k)?;
        }
    } else {
        for _ in 0..RICE_ESCAPE_Q {
            w.write_bit(true)?;
        }
        let base = (RICE_ESCAPE_Q as u64) << k;
        w.write_uleb(val - base)?;
    }
    Ok(())
}

fn read_rice(r: &mut BitReader<'_>, k: u8) -> R<u64> {
    let mut q = 0u32;
    while q < RICE_ESCAPE_Q {
        if r.read_bit()? {
            q += 1;
        } else {
            let rem = if k > 0 { r.read_bits(k)? } else { 0 };
            return Ok(((q as u64) << k) | rem);
        }
    }
    let extra = r.read_uleb()?;
    let base = (RICE_ESCAPE_Q as u64) << k;
    base.checked_add(extra)
        .ok_or(malformed("rice escape overflow"))
}

fn write_dt(w: &mut BitWriter, dt: u32, k_dt: u8) -> R<()> {
    if dt == 0 {
        return Err(malformed("non-positive timestamp delta"));
    }
    if dt <= 8 {
        w.write_bit(false)?;
        w.write_bits((dt - 1) as u64, 3)
    } else if dt >= 360 && dt <= 1079 {
        w.write_bits(0b10, 2)?;
        let err = (dt as i64) - 720;
        write_rice(w, zigzag_encode(err), k_dt)
    } else if dt >= 1080 && dt <= 1800 {
        w.write_bits(0b110, 3)?;
        let err = (dt as i64) - 1440;
        write_rice(w, zigzag_encode(err), k_dt)
    } else {
        w.write_bits(0b111, 3)?;
        w.write_uleb((dt - 1) as u64)
    }
}

fn read_dt(r: &mut BitReader<'_>, k_dt: u8) -> R<u32> {
    if !r.read_bit()? {
        let low = r.read_bits(3)? as u32;
        return Ok(low + 1);
    }
    if !r.read_bit()? {
        let z = read_rice(r, k_dt)?;
        let err = zigzag_decode(z);
        let dt = 720i64.checked_add(err).ok_or(malformed("dt overflow"))?;
        if dt < 360 || dt > 1079 {
            return Err(malformed("non-canonical 12h dt branch"));
        }
        return Ok(dt as u32);
    }
    if !r.read_bit()? {
        let z = read_rice(r, k_dt)?;
        let err = zigzag_decode(z);
        let dt = 1440i64.checked_add(err).ok_or(malformed("dt overflow"))?;
        if dt < 1080 || dt > 1800 {
            return Err(malformed("non-canonical 24h dt branch"));
        }
        return Ok(dt as u32);
    }
    let v = r.read_uleb()?;
    let dt = v.checked_add(1).ok_or(malformed("dt overflow"))?;
    if dt > MAX_MINUTE_1970 as u64 {
        return Err(malformed("dt out of range"));
    }
    let dt32 = dt as u32;
    if dt32 <= 8 || (dt32 >= 360 && dt32 <= 1800) {
        return Err(malformed("non-canonical fallback dt branch"));
    }
    Ok(dt32)
}

fn best_k(costs: &[usize; 4], base: u8) -> u8 {
    let mut best = 0usize;
    let mut best_cost = at(costs, 0);
    for idx in 1..4usize {
        let c = at(costs, idx);
        if c < best_cost {
            best = idx;
            best_cost = c;
        }
    }
    base + (best as u8)
}

fn arm_differs(rec: &Record, rd: &Reading) -> bool {
    rd.arm != rec.default_arm
        || (rd.arm == ARM_CUSTOM
            && !cc_equal(&rec.text, &rec.codings, rd.arm_cc, rec.default_arm_cc))
}

fn posture_differs(rec: &Record, rd: &Reading) -> bool {
    rd.posture != rec.default_posture
        || (rd.posture == POSTURE_CUSTOM
            && !cc_equal(&rec.text, &rec.codings, rd.posture_cc, rec.default_posture_cc))
}

fn cuff_differs(rec: &Record, rd: &Reading) -> bool {
    rd.cuff_size != rec.default_cuff
        || (rd.cuff_size == CUFF_CUSTOM
            && !cc_equal(&rec.text, &rec.codings, rd.cuff_cc, rec.default_cuff_cc))
}

#[inline(never)]
fn write_cc(
    w: &mut BitWriter,
    str_pool: &mut StrPoolWriter,
    text: &Buf,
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
            let s = text.slice_ref(c.system);
            if !valid_text(s, MAX_CC_SYSTEM_LEN) {
                return Err(malformed("invalid Coding.system"));
            }
            str_pool.push(s)?;
        }
        if c.has_code {
            let s = text.slice_ref(c.code);
            if !valid_text(s, MAX_CC_CODE_LEN) {
                return Err(malformed("invalid Coding.code"));
            }
            str_pool.push(s)?;
        }
        if c.has_display {
            let s = text.slice_ref(c.display);
            if !valid_text(s, MAX_CC_DISPLAY_LEN) {
                return Err(malformed("invalid Coding.display"));
            }
            str_pool.push(s)?;
        }
    }
    if cc.has_text {
        let s = text.slice_ref(cc.text);
        if !valid_text(s, MAX_CC_TEXT_LEN) {
            return Err(malformed("invalid CodeableConcept.text"));
        }
        str_pool.push(s)?;
    }
    Ok(())
}

#[inline(never)]
fn read_cc<M: Mem>(
    mem: &mut M,
    r: &mut BitReader<'_>,
    str_pool: &mut StrPoolReader<'_>,
    text: &mut Buf,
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
            pull_text(mem, str_pool, text, MAX_CC_SYSTEM_LEN, "invalid Coding.system")?
        } else {
            StrRef::EMPTY
        };
        let code = if has_code {
            pull_text(mem, str_pool, text, MAX_CC_CODE_LEN, "invalid Coding.code")?
        } else {
            StrRef::EMPTY
        };
        let display = if has_display {
            pull_text(mem, str_pool, text, MAX_CC_DISPLAY_LEN, "invalid Coding.display")?
        } else {
            StrRef::EMPTY
        };
        codings.push(
            mem,
            Coding {
                has_system,
                system,
                has_code,
                code,
                has_display,
                display,
            },
        )?;
    }
    let cc_text = if has_text {
        pull_text(mem, str_pool, text, MAX_CC_TEXT_LEN, "invalid CodeableConcept.text")?
    } else {
        StrRef::EMPTY
    };
    Ok(CustomCc {
        coding_start,
        coding_len: n as u8,
        has_text,
        text: cc_text,
    })
}

pub fn encode_record<M: Mem>(mem: &mut M, rec: &Record) -> R<&'static [u8]> {
    let is_summary_only = rec.summary_only.is_some();
    let n = rec.readings.n;
    if is_summary_only {
        if n != 0 {
            return Err(malformed("summary-only bp-smbp record must not carry readings"));
        }
    } else if n == 0 || n > MAX_READINGS {
        return Err(malformed("readings count out of range"));
    }

    let mut hr_count = 0usize;
    let mut arm_count = 0usize;
    let mut posture_count = 0usize;
    let mut cuff_count = 0usize;
    let mut irreg_count = 0usize;
    let mut note_count = 0usize;

    for i in 0..n {
        let rd = rec.readings.get(i);
        if rd.heart_rate != 0 {
            hr_count += 1;
        }
        if arm_differs(rec, &rd) {
            arm_count += 1;
        }
        if posture_differs(rec, &rd) {
            posture_count += 1;
        }
        if cuff_differs(rec, &rd) {
            cuff_count += 1;
        }
        if rd.irregular_pulse != 0 {
            irreg_count += 1;
        }
        if !rd.note.is_empty() {
            note_count += 1;
        }
    }

    let hr_mode = if is_summary_only {
        HR_SUMMARY_ONLY
    } else if hr_count == 0 {
        HR_NONE
    } else if hr_count == n {
        HR_ALL
    } else {
        HR_MIXED
    };

    // Pre-pass to select strictly optimal Rice k parameters (ties keep lowest k) when n >= 2.
    let mut dt_costs = [0usize; 4]; // k in 3..=6
    let mut sys_costs = [0usize; 4]; // k in 1..=4
    let mut dia_costs = [0usize; 4]; // k in 0..=3
    let mut hr_costs = [0usize; 4]; // k in 1..=4
    let mut hr_deltas_present = false;

    if n >= 2 {
        let r0 = rec.readings.get(0);
        let mut prev_t = r0.time_min;
        let mut prev_sys = r0.systolic as i32;
        let mut prev_dia = r0.diastolic as i32;
        let r0_am = is_am_minute(r0.time_min);
        let mut last_am = if r0_am { Some((prev_sys, prev_dia)) } else { None };
        let mut last_pm = if !r0_am { Some((prev_sys, prev_dia)) } else { None };
        let mut last_hr = if r0.heart_rate != 0 { Some(r0.heart_rate as i32) } else { None };
        let mut last_am_hr = if r0_am { last_hr } else { None };
        let mut last_pm_hr = if !r0_am { last_hr } else { None };

        for i in 1..n {
            let rd = rec.readings.get(i);
            let dt = rd.time_min.wrapping_sub(prev_t);
            if dt >= 360 && dt <= 1079 {
                let z = zigzag_encode((dt as i64) - 720);
                for j in 0..4usize {
                    let cur = at(&dt_costs, j);
                    put(&mut dt_costs, j, cur + rice_bits(z, 3 + j as u8));
                }
            } else if dt >= 1080 && dt <= 1800 {
                let z = zigzag_encode((dt as i64) - 1440);
                for j in 0..4usize {
                    let cur = at(&dt_costs, j);
                    put(&mut dt_costs, j, cur + rice_bits(z, 3 + j as u8));
                }
            }

            let is_am = is_am_minute(rd.time_min);
            let (base_sys, base_dia) = if is_am {
                last_am.unwrap_or((prev_sys, prev_dia))
            } else {
                last_pm.unwrap_or((prev_sys, prev_dia))
            };
            let sys = rd.systolic as i32;
            let dia = rd.diastolic as i32;
            let ds = sys - base_sys;
            let zs = zigzag_encode(ds as i64);
            for j in 0..4usize {
                let cur = at(&sys_costs, j);
                put(&mut sys_costs, j, cur + rice_bits(zs, 1 + j as u8));
            }
            let pred_dia = (base_dia + (ds >> 1)).max(MIN_DIA as i32).min(sys - 1);
            let zd = zigzag_encode((dia - pred_dia) as i64);
            for j in 0..4usize {
                let cur = at(&dia_costs, j);
                put(&mut dia_costs, j, cur + rice_bits(zd, j as u8));
            }

            if rd.heart_rate != 0 {
                let hr = rd.heart_rate as i32;
                if let Some(prev_hr) = last_hr {
                    hr_deltas_present = true;
                    let base_hr = if is_am {
                        last_am_hr.unwrap_or(prev_hr)
                    } else {
                        last_pm_hr.unwrap_or(prev_hr)
                    };
                    let zh = zigzag_encode((hr - base_hr) as i64);
                    for j in 0..4usize {
                        let cur = at(&hr_costs, j);
                        put(&mut hr_costs, j, cur + rice_bits(zh, 1 + j as u8));
                    }
                }
                last_hr = Some(hr);
                if is_am { last_am_hr = Some(hr); } else { last_pm_hr = Some(hr); }
            }

            prev_t = rd.time_min;
            prev_sys = sys;
            prev_dia = dia;
            if is_am { last_am = Some((sys, dia)); } else { last_pm = Some((sys, dia)); }
        }
    }

    let k_dt = best_k(&dt_costs, 3);
    let k_sys = best_k(&sys_costs, 1);
    let k_dia = best_k(&dia_costs, 0);
    let k_hr = if hr_deltas_present { best_k(&hr_costs, 1) } else { 1 };

    let pool_raw = alloc::<M, u8>(mem, MAX_STR_POOL_BYTES)?;
    let mut str_pool = StrPoolWriter::new(pool_raw);
    let mut w = BitWriter::new(mem, MAX_CARD)?;

    // 1. Top-level header flags (21 bits)
    w.write_bit(rec.has_identifier)?;
    w.write_bit(rec.has_timestamp)?;
    w.write_bit(rec.has_patient)?;
    w.write_bit(rec.has_device)?;
    w.write_bit(rec.has_target)?;
    w.write_bit(rec.shlink.present)?;
    w.write_bits(rec.default_arm as u64, 2)?;
    w.write_bits(rec.default_posture as u64, 3)?;
    w.write_bits(rec.default_cuff as u64, 3)?;
    w.write_bits(hr_mode as u64, 2)?;
    w.write_bit(arm_count > 0)?;
    w.write_bit(posture_count > 0)?;
    w.write_bit(cuff_count > 0)?;
    w.write_bit(irreg_count > 0)?;
    w.write_bit(note_count > 0)?;

    // 2. UTC offset (11 bits) + optional default CodeableConcept escapes
    let off_enc = (rec.utc_offset_min - UTC_OFFSET_MIN) as u64;
    w.write_bits(off_enc, 11)?;
    if rec.default_arm == ARM_CUSTOM {
        write_cc(&mut w, &mut str_pool, &rec.text, &rec.codings, rec.default_arm_cc)?;
    }
    if rec.default_posture == POSTURE_CUSTOM {
        write_cc(&mut w, &mut str_pool, &rec.text, &rec.codings, rec.default_posture_cc)?;
    }
    if rec.default_cuff == CUFF_CUSTOM {
        write_cc(&mut w, &mut str_pool, &rec.text, &rec.codings, rec.default_cuff_cc)?;
    }

    // 2b. Optional Bundle identifier & timestamp
    if rec.has_identifier {
        let has_sys = !rec.ident_system.is_empty();
        w.write_bit(has_sys)?;
        if has_sys {
            str_pool.push(rec.text.slice_ref(rec.ident_system))?;
        }
        str_pool.push(rec.text.slice_ref(rec.ident_value))?;
    }
    if rec.has_timestamp {
        str_pool.push(rec.text.slice_ref(rec.timestamp))?;
    }

    // 3. Optional Patient
    if rec.has_patient {
        let has_fam = !rec.pat_family.is_empty();
        let has_bd = rec.pat_birth_day != BIRTH_DATE_NONE;
        w.write_bit(has_fam)?;
        w.write_bits(rec.pat_ngiven as u64, 3)?;
        w.write_bit(has_bd)?;
        w.write_bits(rec.pat_gender as u64, 3)?;
        w.write_bit(rec.has_pat_identifier)?;
        if has_fam {
            str_pool.push(rec.text.slice_ref(rec.pat_family))?;
        }
        for k in 0..rec.pat_ngiven {
            str_pool.push(rec.text.slice_ref(at(&rec.pat_given, k)))?;
        }
        if has_bd {
            w.write_bits(rec.pat_birth_day as u64, 17)?;
        }
        if rec.has_pat_identifier {
            let has_sys = !rec.pat_ident_system.is_empty();
            w.write_bit(has_sys)?;
            if has_sys {
                str_pool.push(rec.text.slice_ref(rec.pat_ident_system))?;
            }
            str_pool.push(rec.text.slice_ref(rec.pat_ident_value))?;
        }
    }

    // 4. Optional Device
    if rec.has_device {
        let has_mfr = !rec.dev_manufacturer.is_empty();
        let has_mdl = !rec.dev_model.is_empty();
        let has_ser = !rec.dev_serial.is_empty();
        let has_udi = !rec.dev_udi.is_empty();
        w.write_bit(has_mfr)?;
        w.write_bit(has_mdl)?;
        w.write_bit(has_ser)?;
        w.write_bit(has_udi)?;
        str_pool.push(rec.text.slice_ref(rec.dev_name))?;
        if has_mfr {
            str_pool.push(rec.text.slice_ref(rec.dev_manufacturer))?;
        }
        if has_mdl {
            str_pool.push(rec.text.slice_ref(rec.dev_model))?;
        }
        if has_ser {
            str_pool.push(rec.text.slice_ref(rec.dev_serial))?;
        }
        if has_udi {
            str_pool.push(rec.text.slice_ref(rec.dev_udi))?;
        }
    }

    // 5. Optional Target BP
    if rec.has_target {
        w.write_bits((rec.target_sys - MIN_TARGET_SYS) as u64, 7)?;
        w.write_bits((rec.target_dia - MIN_TARGET_DIA) as u64, 7)?;
    }

    // 6. Optional Embedded SHLink (raw 32-byte key outside string pool)
    if rec.shlink.present {
        let url = rec.text.slice_ref(rec.shlink.url);
        let is_https = url.len() > 8 && url.get(..8) == Some(b"https://");
        let url_rest = if is_https { url.get(8..).unwrap_or(&[]) } else { url };
        w.write_bit(is_https)?;
        w.write_bit(rec.shlink.has_exp)?;
        w.write_bit(rec.shlink.has_flag)?;
        w.write_bit(rec.shlink.has_label)?;
        str_pool.push(url_rest)?;
        w.write_raw_bytes(&rec.shlink.key)?;
        if rec.shlink.has_exp {
            w.write_uleb(rec.shlink.exp)?;
        }
        if rec.shlink.has_flag {
            let fl = rec.text.slice_ref(rec.shlink.flag);
            match fl {
                b"L" => w.write_bits(0, 2)?,
                b"P" => w.write_bits(1, 2)?,
                b"LP" => w.write_bits(2, 2)?,
                _ => {
                    w.write_bits(3, 2)?;
                    str_pool.push(fl)?;
                }
            }
        }
        if rec.shlink.has_label {
            str_pool.push(rec.text.slice_ref(rec.shlink.label))?;
        }
    }

    // 7. Either summary-only AverageSMBP payload OR Readings count & Rice parameters
    if let Some(es) = rec.summary_only {
        if es.start_min > MAX_MINUTE_1970
            || es.end_min > MAX_MINUTE_1970
            || es.end_min < es.start_min
            || es.num_measurements == 0
            || es.avg_sys < MIN_SYS
            || es.avg_sys > MAX_SYS
            || es.avg_dia < MIN_DIA
            || es.avg_dia > MAX_DIA
            || es.avg_dia >= es.avg_sys
            || (es.avg_hr != 0 && (es.avg_hr < MIN_HR || es.avg_hr > MAX_HR))
        {
            return Err(malformed("summary-only AverageSMBP values out of bounds"));
        }
        w.write_bits(es.start_min as u64, 27)?;
        w.write_uleb((es.end_min - es.start_min) as u64)?;
        w.write_uleb((es.num_measurements - 1) as u64)?;
        w.write_bits((es.avg_sys - MIN_SYS) as u64, 8)?;
        w.write_bits((es.avg_dia - MIN_DIA) as u64, 8)?;
        let has_hr = es.avg_hr != 0;
        w.write_bit(has_hr)?;
        if has_hr {
            w.write_bits((es.avg_hr - MIN_HR) as u64, 8)?;
        }
    } else {
    w.write_bits((n - 1) as u64, 9)?;
    if n >= 2 {
        w.write_bits((k_dt - 3) as u64, 2)?;
        w.write_bits((k_sys - 1) as u64, 2)?;
        w.write_bits(k_dia as u64, 2)?;
        if hr_mode != HR_NONE {
            w.write_bits((k_hr - 1) as u64, 2)?;
        }
    }

    // First reading (i = 0)
    let r0 = rec.readings.get(0);
    w.write_bits(r0.time_min as u64, 27)?;
    w.write_bits((r0.systolic - MIN_SYS) as u64, 8)?;
    w.write_bits((r0.diastolic - MIN_DIA) as u64, 8)?;

    let mut last_hr: Option<i32> = None;
    let mut last_am_hr: Option<i32> = None;
    let mut last_pm_hr: Option<i32> = None;

    let r0_is_am = is_am_minute(r0.time_min);
    if hr_mode == HR_ALL {
        w.write_bits((r0.heart_rate - MIN_HR) as u64, 8)?;
        last_hr = Some(r0.heart_rate as i32);
        if r0_is_am { last_am_hr = last_hr; } else { last_pm_hr = last_hr; }
    } else if hr_mode == HR_MIXED {
        let has = r0.heart_rate != 0;
        w.write_bit(has)?;
        if has {
            w.write_bits((r0.heart_rate - MIN_HR) as u64, 8)?;
            last_hr = Some(r0.heart_rate as i32);
            if r0_is_am { last_am_hr = last_hr; } else { last_pm_hr = last_hr; }
        }
    }

    let mut prev_t = r0.time_min;
    let mut prev_sys = r0.systolic as i32;
    let mut prev_dia = r0.diastolic as i32;
    let mut last_am: Option<(i32, i32)> = if r0_is_am { Some((prev_sys, prev_dia)) } else { None };
    let mut last_pm: Option<(i32, i32)> = if !r0_is_am { Some((prev_sys, prev_dia)) } else { None };

    for i in 1..n {
        let rd = rec.readings.get(i);
        let dt = rd.time_min.wrapping_sub(prev_t);
        write_dt(&mut w, dt, k_dt)?;

        let is_am = is_am_minute(rd.time_min);
        let (base_sys, base_dia) = if is_am {
            last_am.unwrap_or((prev_sys, prev_dia))
        } else {
            last_pm.unwrap_or((prev_sys, prev_dia))
        };

        let sys = rd.systolic as i32;
        let dia = rd.diastolic as i32;
        let ds = sys - base_sys;
        write_rice(&mut w, zigzag_encode(ds as i64), k_sys)?;

        let pred_dia = (base_dia + (ds >> 1)).max(MIN_DIA as i32).min(sys - 1);
        let dd = dia - pred_dia;
        write_rice(&mut w, zigzag_encode(dd as i64), k_dia)?;

        if hr_mode != HR_NONE {
            let has = if hr_mode == HR_ALL {
                true
            } else {
                let b = rd.heart_rate != 0;
                w.write_bit(b)?;
                b
            };
            if has {
                let hr = rd.heart_rate as i32;
                if let Some(prev_hr) = last_hr {
                    let base_hr = if is_am {
                        last_am_hr.unwrap_or(prev_hr)
                    } else {
                        last_pm_hr.unwrap_or(prev_hr)
                    };
                    let dh = hr - base_hr;
                    write_rice(&mut w, zigzag_encode(dh as i64), k_hr)?;
                } else {
                    w.write_bits((rd.heart_rate - MIN_HR) as u64, 8)?;
                }
                last_hr = Some(hr);
                if is_am { last_am_hr = Some(hr); } else { last_pm_hr = Some(hr); }
            }
        }

        prev_t = rd.time_min;
        prev_sys = sys;
        prev_dia = dia;
        if is_am { last_am = Some((sys, dia)); } else { last_pm = Some((sys, dia)); }
    }

    // 8. Sparse delta-indexed per-reading override / flag sections
    if arm_count > 0 {
        w.write_uleb((arm_count - 1) as u64)?;
        let mut prev_idx: Option<usize> = None;
        for i in 0..n {
            let rd = rec.readings.get(i);
            if arm_differs(rec, &rd) {
                let delta = match prev_idx {
                    None => i as u64,
                    Some(p) => (i - p - 1) as u64,
                };
                write_rice(&mut w, delta, 3)?;
                let wire_arm: u64 = match rd.arm {
                    ARM_LEFT => 0,
                    ARM_RIGHT => 1,
                    ARM_CUSTOM => 3,
                    _ => return Err(malformed("invalid reading arm override")),
                };
                w.write_bits(wire_arm, 2)?;
                if rd.arm == ARM_CUSTOM {
                    write_cc(&mut w, &mut str_pool, &rec.text, &rec.codings, rd.arm_cc)?;
                }
                prev_idx = Some(i);
            }
        }
    }

    if posture_count > 0 {
        w.write_uleb((posture_count - 1) as u64)?;
        let mut prev_idx: Option<usize> = None;
        for i in 0..n {
            let rd = rec.readings.get(i);
            if posture_differs(rec, &rd) {
                let delta = match prev_idx {
                    None => i as u64,
                    Some(p) => (i - p - 1) as u64,
                };
                write_rice(&mut w, delta, 3)?;
                let wire_pos: u64 = match rd.posture {
                    POSTURE_SITTING => 0,
                    POSTURE_STANDING => 1,
                    POSTURE_SUPINE => 2,
                    POSTURE_CUSTOM => 3,
                    _ => return Err(malformed("invalid reading posture override")),
                };
                w.write_bits(wire_pos, 2)?;
                if rd.posture == POSTURE_CUSTOM {
                    write_cc(&mut w, &mut str_pool, &rec.text, &rec.codings, rd.posture_cc)?;
                }
                prev_idx = Some(i);
            }
        }
    }

    if cuff_count > 0 {
        w.write_uleb((cuff_count - 1) as u64)?;
        let mut prev_idx: Option<usize> = None;
        for i in 0..n {
            let rd = rec.readings.get(i);
            if cuff_differs(rec, &rd) {
                let delta = match prev_idx {
                    None => i as u64,
                    Some(p) => (i - p - 1) as u64,
                };
                write_rice(&mut w, delta, 3)?;
                let wire_cuff: u64 = if rd.cuff_size == CUFF_CUSTOM {
                    7
                } else if rd.cuff_size >= CUFF_PEDIATRIC && rd.cuff_size <= CUFF_XL {
                    (rd.cuff_size - 1) as u64
                } else {
                    return Err(malformed("invalid reading cuffSize override"));
                };
                w.write_bits(wire_cuff, 3)?;
                if rd.cuff_size == CUFF_CUSTOM {
                    write_cc(&mut w, &mut str_pool, &rec.text, &rec.codings, rd.cuff_cc)?;
                }
                prev_idx = Some(i);
            }
        }
    }

    if irreg_count > 0 {
        w.write_uleb((irreg_count - 1) as u64)?;
        let mut prev_idx: Option<usize> = None;
        for i in 0..n {
            let rd = rec.readings.get(i);
            if rd.irregular_pulse != 0 {
                let delta = match prev_idx {
                    None => i as u64,
                    Some(p) => (i - p - 1) as u64,
                };
                write_rice(&mut w, delta, 3)?;
                prev_idx = Some(i);
            }
        }
    }

    if note_count > 0 {
        w.write_uleb((note_count - 1) as u64)?;
        let mut prev_idx: Option<usize> = None;
        for i in 0..n {
            let rd = rec.readings.get(i);
            if !rd.note.is_empty() {
                let delta = match prev_idx {
                    None => i as u64,
                    Some(p) => (i - p - 1) as u64,
                };
                write_rice(&mut w, delta, 3)?;
                str_pool.push(rec.text.slice_ref(rd.note))?;
                prev_idx = Some(i);
            }
        }
    }
    } // end readings mode

    let structured = w.finish();

    let scratch_len = PoolProfile::Deflate8k.encode_scratch_bytes(MAX_STR_POOL_BYTES);
    let scratch = alloc::<M, u8>(mem, scratch_len)?;
    let pool_cap = 11usize.saturating_add(str_pool.len());
    let pool_buf = alloc::<M, u8>(mem, pool_cap)?;
    let pool_len = write_pool_section(pool_buf, &str_pool, PoolProfile::Deflate8k, scratch)?;

    let total = 1usize
        .saturating_add(pool_len)
        .saturating_add(structured.len());
    if total > MAX_CARD {
        return Err(limit("encoded card exceeds 4096 bytes"));
    }

    let mut out = Buf::new(mem, total)?;
    out.byte(mem, MAGIC_V1)?;
    out.s(mem, pool_buf.get(..pool_len).unwrap_or(&[]))?;
    out.s(mem, structured)?;
    Ok(out.into_slice())
}

fn pull_text<M: Mem>(
    mem: &mut M,
    pool: &mut StrPoolReader<'_>,
    text: &mut Buf,
    max_len: usize,
    err_msg: &'static str,
) -> R<StrRef> {
    let s = pool.next_with_max(max_len)?;
    if !valid_text(s, max_len) {
        return Err(malformed(err_msg));
    }
    text.push_str(mem, s)
}

fn read_sparse_index(r: &mut BitReader<'_>, prev: Option<usize>, n: usize) -> R<usize> {
    let delta = read_rice(r, 3)?;
    let next_u64 = match prev {
        None => delta,
        Some(p) => (p as u64)
            .checked_add(1)
            .and_then(|x| x.checked_add(delta))
            .ok_or(malformed("sparse index overflow"))?,
    };
    if next_u64 >= n as u64 {
        return Err(malformed("sparse index out of range"));
    }
    Ok(next_u64 as usize)
}

pub fn decode_record<M: Mem>(mem: &mut M, inp: &[u8]) -> R<Record> {
    if inp.is_empty() {
        return Err(malformed("empty input"));
    }
    if inp.len() > MAX_CARD {
        return Err(limit("input exceeds 4096 bytes"));
    }

    let ver = at(inp, 0);
    if ver == 0 || ver >= 0x80 {
        return Err(malformed("invalid format version byte"));
    }
    if ver != MAGIC_V1 {
        return Err(unsupported("unsupported bp-smbp format version"));
    }

    let pool_out = alloc::<M, u8>(mem, MAX_STR_POOL_BYTES)?;
    let scratch = alloc::<M, u8>(mem, PoolProfile::Deflate8k.decode_scratch_bytes())?;
    let (mut str_pool, rest) = read_pool_section(
        inp.get(1..).unwrap_or(&[]),
        PoolProfile::Deflate8k,
        pool_out,
        scratch,
    )?;

    let mut r = BitReader::new(rest);
    let mut rec = Record::new(mem)?;

    // 1. Top-level flags (21 bits)
    let has_identifier = r.read_bit()?;
    let has_timestamp = r.read_bit()?;
    let has_patient = r.read_bit()?;
    let has_device = r.read_bit()?;
    let has_target = r.read_bit()?;
    let has_shlink = r.read_bit()?;
    let default_arm = r.read_bits(2)? as u8;
    let default_posture = r.read_bits(3)? as u8;
    if default_posture > POSTURE_SUPINE && default_posture != POSTURE_CUSTOM {
        return Err(malformed("invalid defaultPosture code"));
    }
    let default_cuff = r.read_bits(3)? as u8;
    if default_cuff > CUFF_XL && default_cuff != CUFF_CUSTOM {
        return Err(malformed("invalid defaultCuffSize code"));
    }
    let hr_mode = r.read_bits(2)? as u8;
    let is_summary_only = hr_mode == HR_SUMMARY_ONLY;
    let any_arm = r.read_bit()?;
    let any_posture = r.read_bit()?;
    let any_cuff = r.read_bit()?;
    let any_irreg = r.read_bit()?;
    let any_notes = r.read_bit()?;
    if is_summary_only
        && (default_arm != ARM_NONE
            || default_posture != POSTURE_NONE
            || default_cuff != CUFF_NONE
            || any_arm
            || any_posture
            || any_cuff
            || any_irreg
            || any_notes)
    {
        return Err(malformed("reading defaults/overrides must be clear in summary-only mode"));
    }

    rec.has_identifier = has_identifier;
    rec.has_timestamp = has_timestamp;
    rec.has_patient = has_patient;
    rec.has_device = has_device;
    rec.has_target = has_target;
    rec.default_arm = default_arm;
    rec.default_posture = default_posture;
    rec.default_cuff = default_cuff;

    // 2. UTC offset (11 bits) + optional default CodeableConcept escapes
    let off_enc = r.read_bits(11)? as i16;
    if off_enc > (UTC_OFFSET_MAX - UTC_OFFSET_MIN) {
        return Err(malformed("utcOffset out of range"));
    }
    rec.utc_offset_min = off_enc + UTC_OFFSET_MIN;
    if default_arm == ARM_CUSTOM {
        rec.default_arm_cc = read_cc(mem, &mut r, &mut str_pool, &mut rec.text, &mut rec.codings)?;
    }
    if default_posture == POSTURE_CUSTOM {
        rec.default_posture_cc =
            read_cc(mem, &mut r, &mut str_pool, &mut rec.text, &mut rec.codings)?;
    }
    if default_cuff == CUFF_CUSTOM {
        rec.default_cuff_cc = read_cc(mem, &mut r, &mut str_pool, &mut rec.text, &mut rec.codings)?;
    }

    // 2b. Optional Bundle identifier & timestamp
    if has_identifier {
        let has_sys = r.read_bit()?;
        if has_sys {
            rec.ident_system = pull_text(
                mem,
                &mut str_pool,
                &mut rec.text,
                MAX_IDENT_LEN,
                "invalid identifier.system",
            )?;
        }
        rec.ident_value = pull_text(
            mem,
            &mut str_pool,
            &mut rec.text,
            MAX_IDENT_LEN,
            "invalid identifier.value",
        )?;
    }
    if has_timestamp {
        let ts = pull_text(
            mem,
            &mut str_pool,
            &mut rec.text,
            MAX_INSTANT_LEN,
            "invalid timestamp",
        )?;
        if !valid_instant(rec.text.slice_ref(ts)) {
            return Err(malformed("invalid FHIR instant timestamp"));
        }
        rec.timestamp = ts;
    }

    // 3. Optional Patient
    if has_patient {
        let has_fam = r.read_bit()?;
        let ngiven = r.read_bits(3)? as usize;
        let has_bd = r.read_bit()?;
        let gender = r.read_bits(3)? as u8;
        let has_pat_id = r.read_bit()?;
        if ngiven > MAX_GIVEN || gender > GENDER_UNKNOWN {
            return Err(malformed("invalid patient header fields"));
        }
        if !has_fam && ngiven == 0 && !has_bd && gender == GENDER_NONE && !has_pat_id {
            return Err(malformed("empty patient header"));
        }
        if has_fam {
            rec.pat_family = pull_text(mem, &mut str_pool, &mut rec.text, MAX_NAME_LEN, "invalid patient.name.family")?;
        }
        rec.pat_ngiven = ngiven;
        for k in 0..ngiven {
            let g = pull_text(mem, &mut str_pool, &mut rec.text, MAX_NAME_LEN, "invalid patient.name.given")?;
            put(&mut rec.pat_given, k, g);
        }
        if has_bd {
            let bd = r.read_bits(17)? as u32;
            if bd > MAX_DAYS_FROM_1900 {
                return Err(malformed("patient.birthDate out of range"));
            }
            rec.pat_birth_day = bd;
        }
        rec.pat_gender = gender;
        rec.has_pat_identifier = has_pat_id;
        if has_pat_id {
            let has_sys = r.read_bit()?;
            if has_sys {
                rec.pat_ident_system = pull_text(
                    mem,
                    &mut str_pool,
                    &mut rec.text,
                    MAX_IDENT_LEN,
                    "invalid patient.identifier.system",
                )?;
            }
            rec.pat_ident_value = pull_text(
                mem,
                &mut str_pool,
                &mut rec.text,
                MAX_IDENT_LEN,
                "invalid patient.identifier.value",
            )?;
        }
    }

    // 4. Optional Device
    if has_device {
        let has_mfr = r.read_bit()?;
        let has_mdl = r.read_bit()?;
        let has_ser = r.read_bit()?;
        let has_udi = r.read_bit()?;
        rec.dev_name = pull_text(mem, &mut str_pool, &mut rec.text, MAX_DEVICE_NAME_LEN, "invalid device.name")?;
        if has_mfr {
            rec.dev_manufacturer = pull_text(mem, &mut str_pool, &mut rec.text, MAX_DEVICE_FIELD_LEN, "invalid device.manufacturer")?;
        }
        if has_mdl {
            rec.dev_model = pull_text(mem, &mut str_pool, &mut rec.text, MAX_DEVICE_FIELD_LEN, "invalid device.modelNumber")?;
        }
        if has_ser {
            rec.dev_serial = pull_text(mem, &mut str_pool, &mut rec.text, MAX_DEVICE_FIELD_LEN, "invalid device.serialNumber")?;
        }
        if has_udi {
            rec.dev_udi = pull_text(mem, &mut str_pool, &mut rec.text, MAX_UDI_LEN, "invalid device.udiCarrier")?;
        }
    }

    // 5. Optional Target BP
    if has_target {
        let sys = (r.read_bits(7)? as u16) + MIN_TARGET_SYS;
        let dia = (r.read_bits(7)? as u16) + MIN_TARGET_DIA;
        if sys > MAX_TARGET_SYS || dia > MAX_TARGET_DIA || dia >= sys {
            return Err(malformed("targetBp out of range"));
        }
        rec.target_sys = sys;
        rec.target_dia = dia;
    }

    // 6. Optional Embedded SHLink
    if has_shlink {
        rec.shlink.present = true;
        let is_https = r.read_bit()?;
        let has_exp = r.read_bit()?;
        let has_flag = r.read_bit()?;
        let has_label = r.read_bit()?;
        let max_rest = if is_https { MAX_SHL_URL_LEN - 8 } else { MAX_SHL_URL_LEN };
        let url_rest = str_pool.next_with_max(max_rest)?;
        if !valid_text(url_rest, max_rest) {
            return Err(malformed("invalid shlink.url"));
        }
        rec.shlink.url = if is_https {
            let off = rec.text.n as u32;
            rec.text.s(mem, b"https://")?;
            rec.text.s(mem, url_rest)?;
            StrRef { off, len: (8 + url_rest.len()) as u32 }
        } else {
            if url_rest.len() > 8 && url_rest.get(..8) == Some(b"https://") {
                return Err(malformed("non-canonical https shlink.url"));
            }
            rec.text.push_str(mem, url_rest)?
        };
        r.read_exact_bytes(&mut rec.shlink.key)?;
        rec.shlink.has_exp = has_exp;
        if has_exp {
            let exp = r.read_uleb()?;
            if exp > MAX_SAFE_INT {
                return Err(malformed("shlink.exp exceeds safe integer range"));
            }
            rec.shlink.exp = exp;
        }
        rec.shlink.has_flag = has_flag;
        if has_flag {
            match r.read_bits(2)? {
                0 => rec.shlink.flag = rec.text.push_str(mem, b"L")?,
                1 => rec.shlink.flag = rec.text.push_str(mem, b"P")?,
                2 => rec.shlink.flag = rec.text.push_str(mem, b"LP")?,
                _ => {
                    let fl = pull_text(mem, &mut str_pool, &mut rec.text, MAX_SHL_FLAG_LEN, "invalid shlink.flag")?;
                    let fs = rec.text.slice_ref(fl);
                    if fs == b"L" || fs == b"P" || fs == b"LP" {
                        return Err(malformed("non-canonical custom shlink.flag"));
                    }
                    rec.shlink.flag = fl;
                }
            }
        }
        rec.shlink.has_label = has_label;
        if has_label {
            rec.shlink.label = pull_text(mem, &mut str_pool, &mut rec.text, MAX_SHL_LABEL_LEN, "invalid shlink.label")?;
        }
    }

    // 7. Either summary-only AverageSMBP payload OR Readings count & Rice parameters
    if is_summary_only {
        let start_min = r.read_bits(27)? as u32;
        if start_min > MAX_MINUTE_1970 {
            return Err(malformed("summary-only start timestamp out of range"));
        }
        let span = r.read_uleb()?;
        let end_u64 = (start_min as u64)
            .checked_add(span)
            .ok_or(malformed("summary-only end timestamp overflow"))?;
        if end_u64 > MAX_MINUTE_1970 as u64 {
            return Err(malformed("summary-only end timestamp out of range"));
        }
        let end_min = end_u64 as u32;
        let nm_m1 = r.read_uleb()?;
        if nm_m1 >= MAX_SUMMARY_MEASUREMENTS as u64 {
            return Err(malformed("summary-only NumberOfMeasurements out of range"));
        }
        let num_measurements = (nm_m1 as u16) + 1;
        let avg_sys = (r.read_bits(8)? as u16) + MIN_SYS;
        let avg_dia = (r.read_bits(8)? as u16) + MIN_DIA;
        if avg_sys > MAX_SYS || avg_dia > MAX_DIA || avg_dia >= avg_sys {
            return Err(malformed("summary-only average BP out of range"));
        }
        let has_hr = r.read_bit()?;
        let avg_hr = if has_hr {
            let h = (r.read_bits(8)? as u16) + MIN_HR;
            if h > MAX_HR {
                return Err(malformed("summary-only average heart rate out of range"));
            }
            h
        } else {
            0
        };
        rec.summary_only = Some(ExplicitBpSummary {
            start_min,
            end_min,
            num_measurements,
            avg_sys,
            avg_dia,
            avg_hr,
        });
        r.finish()?;
        str_pool.finish()?;
        let reencoded = encode_record(mem, &rec)?;
        if reencoded != inp {
            return Err(malformed("non-canonical bp-smbp wire encoding"));
        }
        return Ok(rec);
    }

    let n = (r.read_bits(9)? as usize) + 1;
    let (k_dt, k_sys, k_dia, k_hr) = if n >= 2 {
        let kd = (r.read_bits(2)? as u8) + 3;
        let ks = (r.read_bits(2)? as u8) + 1;
        let kdi = r.read_bits(2)? as u8;
        let kh = if hr_mode != HR_NONE { (r.read_bits(2)? as u8) + 1 } else { 1 };
        (kd, ks, kdi, kh)
    } else {
        (3, 1, 0, 1)
    };

    rec.readings = Av::with_cap(mem, n)?;

    let t0 = r.read_bits(27)? as u32;
    if t0 > MAX_MINUTE_1970 {
        return Err(malformed("initial timestamp out of range"));
    }
    let sys0 = (r.read_bits(8)? as u16) + MIN_SYS;
    let dia0 = (r.read_bits(8)? as u16) + MIN_DIA;
    if sys0 > MAX_SYS || dia0 > MAX_DIA || dia0 >= sys0 {
        return Err(malformed("initial BP values out of range"));
    }

    let mut last_hr: Option<i32> = None;
    let mut last_am_hr: Option<i32> = None;
    let mut last_pm_hr: Option<i32> = None;
    let mut hr_count = 0usize;

    let r0_is_am = is_am_minute(t0);
    let hr0 = if hr_mode == HR_ALL {
        let h = (r.read_bits(8)? as u16) + MIN_HR;
        if h > MAX_HR {
            return Err(malformed("heartRateBpm out of range"));
        }
        hr_count += 1;
        last_hr = Some(h as i32);
        if r0_is_am { last_am_hr = last_hr; } else { last_pm_hr = last_hr; }
        h
    } else if hr_mode == HR_MIXED {
        if r.read_bit()? {
            let h = (r.read_bits(8)? as u16) + MIN_HR;
            if h > MAX_HR {
                return Err(malformed("heartRateBpm out of range"));
            }
            hr_count += 1;
            last_hr = Some(h as i32);
            if r0_is_am { last_am_hr = last_hr; } else { last_pm_hr = last_hr; }
            h
        } else {
            0
        }
    } else {
        0
    };

    rec.readings.push(
        mem,
        Reading {
            time_min: t0,
            systolic: sys0,
            diastolic: dia0,
            heart_rate: hr0,
            arm: default_arm,
            arm_cc: rec.default_arm_cc,
            posture: default_posture,
            posture_cc: rec.default_posture_cc,
            cuff_size: default_cuff,
            cuff_cc: rec.default_cuff_cc,
            irregular_pulse: 0,
            note: StrRef::EMPTY,
        },
    )?;

    let mut prev_t = t0;
    let mut prev_sys = sys0 as i32;
    let mut prev_dia = dia0 as i32;
    let mut last_am: Option<(i32, i32)> = if r0_is_am { Some((prev_sys, prev_dia)) } else { None };
    let mut last_pm: Option<(i32, i32)> = if !r0_is_am { Some((prev_sys, prev_dia)) } else { None };

    for _ in 1..n {
        let dt = read_dt(&mut r, k_dt)?;
        let t = prev_t.checked_add(dt).ok_or(malformed("timestamp overflow"))?;
        if t > MAX_MINUTE_1970 {
            return Err(malformed("timestamp out of range"));
        }

        let is_am = is_am_minute(t);
        let (base_sys, base_dia) = if is_am {
            last_am.unwrap_or((prev_sys, prev_dia))
        } else {
            last_pm.unwrap_or((prev_sys, prev_dia))
        };

        let ds = zigzag_decode(read_rice(&mut r, k_sys)?);
        let sys_i64 = (base_sys as i64).checked_add(ds).ok_or(malformed("systolic overflow"))?;
        if sys_i64 < MIN_SYS as i64 || sys_i64 > MAX_SYS as i64 {
            return Err(malformed("systolicMmHg out of range"));
        }
        let sys = sys_i64 as i32;

        let pred_dia = (base_dia + ((sys - base_sys) >> 1))
            .max(MIN_DIA as i32)
            .min(sys - 1);
        let dd = zigzag_decode(read_rice(&mut r, k_dia)?);
        let dia_i64 = (pred_dia as i64).checked_add(dd).ok_or(malformed("diastolic overflow"))?;
        if dia_i64 < MIN_DIA as i64 || dia_i64 > MAX_DIA as i64 || dia_i64 >= sys as i64 {
            return Err(malformed("diastolicMmHg out of range"));
        }
        let dia = dia_i64 as i32;

        let hr = if hr_mode != HR_NONE {
            let has = if hr_mode == HR_ALL { true } else { r.read_bit()? };
            if has {
                let h_val = if let Some(prev_hr) = last_hr {
                    let base_hr = if is_am {
                        last_am_hr.unwrap_or(prev_hr)
                    } else {
                        last_pm_hr.unwrap_or(prev_hr)
                    };
                    let dh = zigzag_decode(read_rice(&mut r, k_hr)?);
                    let hi = (base_hr as i64).checked_add(dh).ok_or(malformed("heart rate overflow"))?;
                    if hi < MIN_HR as i64 || hi > MAX_HR as i64 {
                        return Err(malformed("heartRateBpm out of range"));
                    }
                    hi as u16
                } else {
                    let h = (r.read_bits(8)? as u16) + MIN_HR;
                    if h > MAX_HR {
                        return Err(malformed("heartRateBpm out of range"));
                    }
                    h
                };
                hr_count += 1;
                last_hr = Some(h_val as i32);
                if is_am { last_am_hr = Some(h_val as i32); } else { last_pm_hr = Some(h_val as i32); }
                h_val
            } else {
                0
            }
        } else {
            0
        };

        rec.readings.push(
            mem,
            Reading {
                time_min: t,
                systolic: sys as u16,
                diastolic: dia as u16,
                heart_rate: hr,
                arm: default_arm,
                arm_cc: rec.default_arm_cc,
                posture: default_posture,
                posture_cc: rec.default_posture_cc,
                cuff_size: default_cuff,
                cuff_cc: rec.default_cuff_cc,
                irregular_pulse: 0,
                note: StrRef::EMPTY,
            },
        )?;

        prev_t = t;
        prev_sys = sys;
        prev_dia = dia;
        if is_am { last_am = Some((sys, dia)); } else { last_pm = Some((sys, dia)); }
    }

    // 8. Sparse delta-indexed override / flag sections
    if any_arm {
        let cnt = r.read_uleb()?
            .checked_add(1)
            .ok_or(malformed("arm override count overflow"))?;
        if cnt > n as u64 {
            return Err(malformed("arm override count exceeds readings"));
        }
        let mut prev_idx: Option<usize> = None;
        for _ in 0..(cnt as usize) {
            let idx = read_sparse_index(&mut r, prev_idx, n)?;
            let code = r.read_bits(2)? as u8;
            let (arm, arm_cc) = match code {
                0 => (ARM_LEFT, CustomCc::default()),
                1 => (ARM_RIGHT, CustomCc::default()),
                3 => (
                    ARM_CUSTOM,
                    read_cc(mem, &mut r, &mut str_pool, &mut rec.text, &mut rec.codings)?,
                ),
                _ => return Err(malformed("invalid reading arm code")),
            };
            let mut rd = rec.readings.get(idx);
            rd.arm = arm;
            rd.arm_cc = arm_cc;
            if !arm_differs(&rec, &rd) {
                return Err(malformed("non-canonical redundant arm override"));
            }
            put(rec.readings.b, idx, rd);
            prev_idx = Some(idx);
        }
    }

    if any_posture {
        let cnt = r.read_uleb()?
            .checked_add(1)
            .ok_or(malformed("posture override count overflow"))?;
        if cnt > n as u64 {
            return Err(malformed("posture override count exceeds readings"));
        }
        let mut prev_idx: Option<usize> = None;
        for _ in 0..(cnt as usize) {
            let idx = read_sparse_index(&mut r, prev_idx, n)?;
            let code = r.read_bits(2)? as u8;
            let (p, p_cc) = match code {
                0 => (POSTURE_SITTING, CustomCc::default()),
                1 => (POSTURE_STANDING, CustomCc::default()),
                2 => (POSTURE_SUPINE, CustomCc::default()),
                _ => (
                    POSTURE_CUSTOM,
                    read_cc(mem, &mut r, &mut str_pool, &mut rec.text, &mut rec.codings)?,
                ),
            };
            let mut rd = rec.readings.get(idx);
            rd.posture = p;
            rd.posture_cc = p_cc;
            if !posture_differs(&rec, &rd) {
                return Err(malformed("non-canonical redundant posture override"));
            }
            put(rec.readings.b, idx, rd);
            prev_idx = Some(idx);
        }
    }

    if any_cuff {
        let cnt = r.read_uleb()?
            .checked_add(1)
            .ok_or(malformed("cuff override count overflow"))?;
        if cnt > n as u64 {
            return Err(malformed("cuff override count exceeds readings"));
        }
        let mut prev_idx: Option<usize> = None;
        for _ in 0..(cnt as usize) {
            let idx = read_sparse_index(&mut r, prev_idx, n)?;
            let code = r.read_bits(3)? as u8;
            let (c, c_cc) = if code <= 4 {
                (code + 1, CustomCc::default())
            } else if code == 7 {
                (
                    CUFF_CUSTOM,
                    read_cc(mem, &mut r, &mut str_pool, &mut rec.text, &mut rec.codings)?,
                )
            } else {
                return Err(malformed("invalid reading cuffSize code"));
            };
            let mut rd = rec.readings.get(idx);
            rd.cuff_size = c;
            rd.cuff_cc = c_cc;
            if !cuff_differs(&rec, &rd) {
                return Err(malformed("non-canonical redundant cuffSize override"));
            }
            put(rec.readings.b, idx, rd);
            prev_idx = Some(idx);
        }
    }

    if any_irreg {
        let cnt = r.read_uleb()?
            .checked_add(1)
            .ok_or(malformed("irregular pulse count overflow"))?;
        if cnt > n as u64 {
            return Err(malformed("irregular pulse count exceeds readings"));
        }
        let mut prev_idx: Option<usize> = None;
        for _ in 0..(cnt as usize) {
            let idx = read_sparse_index(&mut r, prev_idx, n)?;
            let mut rd = rec.readings.get(idx);
            rd.irregular_pulse = 1;
            put(rec.readings.b, idx, rd);
            prev_idx = Some(idx);
        }
    }

    if any_notes {
        let cnt = r.read_uleb()?
            .checked_add(1)
            .ok_or(malformed("notes count overflow"))?;
        if cnt > n as u64 {
            return Err(malformed("notes count exceeds readings"));
        }
        let mut prev_idx: Option<usize> = None;
        for _ in 0..(cnt as usize) {
            let idx = read_sparse_index(&mut r, prev_idx, n)?;
            let note = pull_text(mem, &mut str_pool, &mut rec.text, MAX_NOTE_LEN, "invalid reading note")?;
            let mut rd = rec.readings.get(idx);
            rd.note = note;
            put(rec.readings.b, idx, rd);
            prev_idx = Some(idx);
        }
    }

    // Strict trailing-bits & trailing-strings checks
    r.finish()?;
    str_pool.finish()?;

    // Verify hr_mode matches decoded HR presence before full re-encode check
    let expected_hr_mode = if hr_count == 0 {
        HR_NONE
    } else if hr_count == n {
        HR_ALL
    } else {
        HR_MIXED
    };
    if hr_mode != expected_hr_mode {
        return Err(malformed("non-canonical hr_mode flag"));
    }

    // Verify canonical mode-inferred defaults so shc_encode(shc_decode(wire)) === wire bit-for-bit.
    if !has_canonical_defaults(&rec) {
        return Err(malformed("non-canonical defaultArm/defaultPosture/defaultCuffSize"));
    }

    // Strict canonicality check: re-encode and require exact byte-for-byte equality.
    let reencoded = encode_record(mem, &rec)?;
    if reencoded != inp {
        return Err(malformed("non-canonical bp-smbp wire encoding"));
    }

    Ok(rec)
}
