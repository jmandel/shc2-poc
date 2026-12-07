//! Canonical bit-packed wire format for `EyeExamRecord` using `shc2-codec-kit::strpool`
//! (`PoolProfile::Deflate8k`), date-delta coding, timezone-offset prediction, per-eye 3-tier
//! integer delta prediction, deduplicated Practitioner/Organization providers, optical
//! `VisionPrescription` bit-packing with adjacent lens string deduplication, and native pooled
//! SMART Health Link (`shc2-codec-kit::shlink`).
//!
//! Top-level layout:
//! `[header: 1 byte][strpool section (Deflate8k)][MSB-first structured bitstream]`

use crate::model::*;
use shc2_codec_kit::bits::{zigzag_decode, zigzag_encode};
use shc2_codec_kit::{
    alloc, at, decode_shlink_pooled, encode_shlink_pooled, limit, malformed, put,
    read_pool_section, unsupported, write_versioned_pooled_into, Av, BitReader, BitWriter, Buf,
    Mem, PoolProfile, StrPoolReader, StrPoolWriter, StrRef, R,
};

#[derive(Clone, Copy, Default)]
struct EyePred {
    has_iop: bool,
    iop: i32,
    has_method: bool,
    method: u8,
    method_system: StrRef,
    method_code: StrRef,
    method_display: StrRef,
    method_text: StrRef,
    has_va_uncorr: bool,
    va_uncorr: i32,
    has_va_corr: bool,
    va_corr: i32,
    has_va_habitual: bool,
    va_habitual: i32,
    has_cd: bool,
    cd: u8,
    has_vf_md: bool,
    vf_md: i32,
    has_vf_psd: bool,
    vf_psd: i32,
    has_rnfl: bool,
    rnfl: i32,
}

fn prac_idx_bits(nprac: u8) -> u8 {
    match nprac {
        0 | 1 => 0,
        2 => 1,
        3 | 4 => 2,
        _ => 3,
    }
}

fn write_date_delta(w: &mut BitWriter, delta: u32) -> R<()> {
    if delta == 0 {
        w.write_bits(0, 2)
    } else if delta <= 128 {
        w.write_bits(1, 2)?;
        w.write_bits((delta - 1) as u64, 7)
    } else if delta <= 1152 {
        w.write_bits(2, 2)?;
        w.write_bits((delta - 129) as u64, 10)
    } else {
        w.write_bits(3, 2)?;
        w.write_bits(delta as u64, 17)
    }
}

fn read_date_delta(r: &mut BitReader) -> R<u32> {
    match r.read_bits(2)? {
        0 => Ok(0),
        1 => Ok(r.read_bits(7)? as u32 + 1),
        2 => Ok(r.read_bits(10)? as u32 + 129),
        _ => {
            let d = r.read_bits(17)? as u32;
            if d <= 1152 || d > MAX_DATE_DAYS {
                return Err(malformed("non-canonical or out-of-range date delta"));
            }
            Ok(d)
        }
    }
}

/// 3-tier canonical signed delta encoder:
/// - First occurrence (`!has_prev`): raw `(val - min)` in `full_bits`
/// - Subsequent: `0` (1 bit) if unchanged; `10` + 5-bit `zigzag(d)-1` if `1 <= |d| <= 16`;
///   `11` + raw `(val - min)` in `full_bits` if `|d| > 16`.
fn write_delta(
    w: &mut BitWriter,
    val: i32,
    has_prev: &mut bool,
    prev: &mut i32,
    min: i32,
    full_bits: u8,
) -> R<()> {
    if !*has_prev {
        w.write_bits((val - min) as u64, full_bits)?;
    } else {
        let d = val - *prev;
        if d == 0 {
            w.write_bit(false)?;
        } else if (-16..=16).contains(&d) {
            let z = zigzag_encode(d as i64); // 1..=32
            w.write_bits(0b10, 2)?;
            w.write_bits(z - 1, 5)?;
        } else {
            w.write_bits(0b11, 2)?;
            w.write_bits((val - min) as u64, full_bits)?;
        }
    }
    *has_prev = true;
    *prev = val;
    Ok(())
}

fn read_delta(
    r: &mut BitReader,
    has_prev: &mut bool,
    prev: &mut i32,
    min: i32,
    max: i32,
    full_bits: u8,
) -> R<i32> {
    let val = if !*has_prev {
        let raw = r.read_bits(full_bits)? as i32;
        let v = min + raw;
        if v < min || v > max {
            return Err(malformed("field out of range"));
        }
        v
    } else if !r.read_bit()? {
        *prev
    } else if !r.read_bit()? {
        let u = r.read_bits(5)?;
        let d = zigzag_decode(u + 1) as i32;
        let v = prev.saturating_add(d);
        if v < min || v > max {
            return Err(malformed("delta field out of range"));
        }
        v
    } else {
        let raw = r.read_bits(full_bits)? as i32;
        let v = min + raw;
        if v < min || v > max {
            return Err(malformed("raw delta field out of range"));
        }
        let d = v - *prev;
        if (-16..=16).contains(&d) {
            return Err(malformed("non-canonical raw encoding for small delta"));
        }
        v
    };
    *has_prev = true;
    *prev = val;
    Ok(val)
}

fn write_small_enum_pred(
    w: &mut BitWriter,
    val: u8,
    has_prev: &mut bool,
    prev: &mut u8,
    bits: u8,
) -> R<()> {
    if !*has_prev {
        w.write_bits(val as u64, bits)?;
    } else if val == *prev {
        w.write_bit(false)?;
    } else {
        w.write_bit(true)?;
        w.write_bits(val as u64, bits)?;
    }
    *has_prev = true;
    *prev = val;
    Ok(())
}

fn read_small_enum_pred(
    r: &mut BitReader,
    has_prev: &mut bool,
    prev: &mut u8,
    bits: u8,
    max_val: u8,
) -> R<u8> {
    let val = if !*has_prev {
        let v = r.read_bits(bits)? as u8;
        if v > max_val {
            return Err(malformed("enum value out of range"));
        }
        v
    } else if !r.read_bit()? {
        *prev
    } else {
        let v = r.read_bits(bits)? as u8;
        if v > max_val || v == *prev {
            return Err(malformed("invalid or non-canonical enum value"));
        }
        v
    };
    *has_prev = true;
    *prev = val;
    Ok(val)
}

fn same_method(eye: &EyeMeasurement, pred: &EyePred, text: &Buf) -> bool {
    if eye.method != pred.method {
        return false;
    }
    if eye.method != TONO_CUSTOM {
        return true;
    }
    text.slice_ref(eye.method_system) == text.slice_ref(pred.method_system)
        && text.slice_ref(eye.method_code) == text.slice_ref(pred.method_code)
        && text.slice_ref(eye.method_display) == text.slice_ref(pred.method_display)
        && text.slice_ref(eye.method_text) == text.slice_ref(pred.method_text)
}

fn encode_method(
    w: &mut BitWriter,
    str_pool: &mut StrPoolWriter,
    text: &Buf,
    eye: &EyeMeasurement,
    pred: &mut EyePred,
) -> R<()> {
    let emit_full = if !pred.has_method {
        true
    } else if same_method(eye, pred, text) {
        w.write_bit(false)?;
        false
    } else {
        w.write_bit(true)?;
        true
    };
    if emit_full {
        w.write_bits(eye.method as u64, 3)?;
        if eye.method == TONO_CUSTOM {
            if eye.method_system.is_empty() || eye.method_code.is_empty() {
                return Err(malformed("custom tonometryMethod requires system and code"));
            }
            let has_display = !eye.method_display.is_empty();
            let has_text = !eye.method_text.is_empty();
            w.write_bit(has_display)?;
            w.write_bit(has_text)?;
            str_pool.push(text.slice_ref(eye.method_system))?;
            str_pool.push(text.slice_ref(eye.method_code))?;
            if has_display {
                str_pool.push(text.slice_ref(eye.method_display))?;
            }
            if has_text {
                str_pool.push(text.slice_ref(eye.method_text))?;
            }
        }
    }
    pred.has_method = true;
    pred.method = eye.method;
    pred.method_system = eye.method_system;
    pred.method_code = eye.method_code;
    pred.method_display = eye.method_display;
    pred.method_text = eye.method_text;
    Ok(())
}

fn decode_method<M: Mem>(
    r: &mut BitReader,
    str_pool: &mut StrPoolReader<'_>,
    m: &mut M,
    text: &mut Buf,
    eye: &mut EyeMeasurement,
    pred: &mut EyePred,
) -> R<()> {
    let read_full = if !pred.has_method {
        true
    } else if !r.read_bit()? {
        eye.method = pred.method;
        eye.method_system = pred.method_system;
        eye.method_code = pred.method_code;
        eye.method_display = pred.method_display;
        eye.method_text = pred.method_text;
        false
    } else {
        true
    };
    if read_full {
        let v = r.read_bits(3)? as u8;
        if v > TONO_MAX {
            return Err(malformed("tonometryMethod out of range"));
        }
        eye.method = v;
        if v == TONO_CUSTOM {
            let has_display = r.read_bit()?;
            let has_text = r.read_bit()?;
            eye.method_system = pull_text(str_pool, m, text, MAX_METHOD_SYSTEM_LEN)?;
            eye.method_code = pull_text(str_pool, m, text, MAX_METHOD_CODE_LEN)?;
            if has_display {
                eye.method_display = pull_text(str_pool, m, text, MAX_METHOD_DISPLAY_LEN)?;
            }
            if is_builtin_tonometry_coding(
                text.slice_ref(eye.method_system),
                text.slice_ref(eye.method_code),
            ) {
                return Err(malformed("non-canonical custom tonometryMethod coding"));
            }
            if has_text {
                eye.method_text = pull_text(str_pool, m, text, MAX_METHOD_TEXT_LEN)?;
            }
        }
        if pred.has_method && same_method(eye, pred, text) {
            return Err(malformed("non-canonical unchanged tonometryMethod"));
        }
    }
    pred.has_method = true;
    pred.method = eye.method;
    pred.method_system = eye.method_system;
    pred.method_code = eye.method_code;
    pred.method_display = eye.method_display;
    pred.method_text = eye.method_text;
    Ok(())
}

fn encode_eye(
    w: &mut BitWriter,
    str_pool: &mut StrPoolWriter,
    text: &Buf,
    eye: &EyeMeasurement,
    pred: &mut EyePred,
) -> R<()> {
    w.write_bits(eye.mask as u64, 10)?;
    if (eye.mask & EYE_HAS_IOP) != 0 {
        write_delta(
            w,
            eye.iop_tenths as i32,
            &mut pred.has_iop,
            &mut pred.iop,
            IOP_TENTHS_MIN as i32,
            10,
        )?;
    }
    if (eye.mask & EYE_HAS_METHOD) != 0 {
        encode_method(w, str_pool, text, eye, pred)?;
    }
    if (eye.mask & EYE_HAS_VA_UNCORR) != 0 {
        write_delta(
            w,
            eye.va_uncorr as i32,
            &mut pred.has_va_uncorr,
            &mut pred.va_uncorr,
            VA_LOGMAR_MIN as i32,
            9,
        )?;
    }
    if (eye.mask & EYE_HAS_VA_CORR) != 0 {
        write_delta(
            w,
            eye.va_corr as i32,
            &mut pred.has_va_corr,
            &mut pred.va_corr,
            VA_LOGMAR_MIN as i32,
            9,
        )?;
    }
    if (eye.mask & EYE_HAS_CD) != 0 {
        write_small_enum_pred(w, eye.cd_tenths - 1, &mut pred.has_cd, &mut pred.cd, 4)?;
    }
    if (eye.mask & EYE_HAS_VF_MD) != 0 {
        write_delta(
            w,
            eye.vf_md_tenths as i32,
            &mut pred.has_vf_md,
            &mut pred.vf_md,
            VF_MD_MIN as i32,
            9,
        )?;
    }
    if (eye.mask & EYE_HAS_VF_PSD) != 0 {
        write_delta(
            w,
            eye.vf_psd_tenths as i32,
            &mut pred.has_vf_psd,
            &mut pred.vf_psd,
            VF_PSD_MIN as i32,
            8,
        )?;
    }
    if (eye.mask & EYE_HAS_RNFL) != 0 {
        write_delta(
            w,
            eye.rnfl_um as i32,
            &mut pred.has_rnfl,
            &mut pred.rnfl,
            RNFL_MIN as i32,
            7,
        )?;
    }
    if (eye.mask & EYE_HAS_VA_HABITUAL) != 0 {
        write_delta(
            w,
            eye.va_habitual as i32,
            &mut pred.has_va_habitual,
            &mut pred.va_habitual,
            VA_LOGMAR_MIN as i32,
            9,
        )?;
    }
    if (eye.mask & EYE_HAS_REFRACTION) != 0 {
        if eye.ref_mask == 0 || eye.ref_mask > 0x07 {
            return Err(malformed("empty or invalid refraction component mask"));
        }
        w.write_bits(eye.ref_mask as u64, 3)?;
        if (eye.ref_mask & REF_HAS_SPHERE) != 0 {
            w.write_bits((eye.ref_sphere_q - SPHERE_Q_MIN) as u64, 8)?;
        }
        if (eye.ref_mask & REF_HAS_CYL) != 0 {
            w.write_bits((eye.ref_cyl_q - CYL_Q_MIN) as u64, 7)?;
        }
        if (eye.ref_mask & REF_HAS_AXIS) != 0 {
            w.write_bits((eye.ref_axis - AXIS_MIN) as u64, 8)?;
        }
    }
    Ok(())
}

fn decode_eye<M: Mem>(
    r: &mut BitReader,
    str_pool: &mut StrPoolReader<'_>,
    m: &mut M,
    text: &mut Buf,
    pred: &mut EyePred,
) -> R<EyeMeasurement> {
    let mask = r.read_bits(10)? as u16;
    if mask == 0 {
        return Err(malformed("empty eye measurement mask"));
    }
    if (mask & EYE_HAS_METHOD) != 0 && (mask & EYE_HAS_IOP) == 0 {
        return Err(malformed("tonometryMethod bit set without IOP"));
    }
    let mut eye = EyeMeasurement { mask, ..EyeMeasurement::default() };
    if (mask & EYE_HAS_IOP) != 0 {
        eye.iop_tenths = read_delta(
            r,
            &mut pred.has_iop,
            &mut pred.iop,
            IOP_TENTHS_MIN as i32,
            IOP_TENTHS_MAX as i32,
            10,
        )? as u16;
    }
    if (mask & EYE_HAS_METHOD) != 0 {
        decode_method(r, str_pool, m, text, &mut eye, pred)?;
    }
    if (mask & EYE_HAS_VA_UNCORR) != 0 {
        eye.va_uncorr = read_delta(
            r,
            &mut pred.has_va_uncorr,
            &mut pred.va_uncorr,
            VA_LOGMAR_MIN as i32,
            VA_LOGMAR_MAX as i32,
            9,
        )? as i16;
    }
    if (mask & EYE_HAS_VA_CORR) != 0 {
        eye.va_corr = read_delta(
            r,
            &mut pred.has_va_corr,
            &mut pred.va_corr,
            VA_LOGMAR_MIN as i32,
            VA_LOGMAR_MAX as i32,
            9,
        )? as i16;
    }
    if (mask & EYE_HAS_CD) != 0 {
        let v = read_small_enum_pred(r, &mut pred.has_cd, &mut pred.cd, 4, CD_TENTHS_MAX - 1)?;
        eye.cd_tenths = v + 1;
    }
    if (mask & EYE_HAS_VF_MD) != 0 {
        eye.vf_md_tenths = read_delta(
            r,
            &mut pred.has_vf_md,
            &mut pred.vf_md,
            VF_MD_MIN as i32,
            VF_MD_MAX as i32,
            9,
        )? as i16;
    }
    if (mask & EYE_HAS_VF_PSD) != 0 {
        eye.vf_psd_tenths = read_delta(
            r,
            &mut pred.has_vf_psd,
            &mut pred.vf_psd,
            VF_PSD_MIN as i32,
            VF_PSD_MAX as i32,
            8,
        )? as u16;
    }
    if (mask & EYE_HAS_RNFL) != 0 {
        eye.rnfl_um = read_delta(
            r,
            &mut pred.has_rnfl,
            &mut pred.rnfl,
            RNFL_MIN as i32,
            RNFL_MAX as i32,
            7,
        )? as u16;
    }
    if (mask & EYE_HAS_VA_HABITUAL) != 0 {
        eye.va_habitual = read_delta(
            r,
            &mut pred.has_va_habitual,
            &mut pred.va_habitual,
            VA_LOGMAR_MIN as i32,
            VA_LOGMAR_MAX as i32,
            9,
        )? as i16;
    }
    if (mask & EYE_HAS_REFRACTION) != 0 {
        let rm = r.read_bits(3)? as u8;
        if rm == 0 {
            return Err(malformed("empty refraction component mask"));
        }
        eye.ref_mask = rm;
        if (rm & REF_HAS_SPHERE) != 0 {
            let v = r.read_bits(8)? as i16;
            if v > SPHERE_Q_MAX - SPHERE_Q_MIN {
                return Err(malformed("refraction sphere out of range"));
            }
            eye.ref_sphere_q = SPHERE_Q_MIN + v;
        }
        if (rm & REF_HAS_CYL) != 0 {
            let v = r.read_bits(7)? as i16;
            if v > CYL_Q_MAX - CYL_Q_MIN {
                return Err(malformed("refraction cylinder out of range"));
            }
            eye.ref_cyl_q = CYL_Q_MIN + v;
        }
        if (rm & REF_HAS_AXIS) != 0 {
            let v = r.read_bits(8)? as u8;
            if v > AXIS_MAX - AXIS_MIN {
                return Err(malformed("refraction axis out of range"));
            }
            eye.ref_axis = AXIS_MIN + v;
        }
    }
    Ok(eye)
}

fn pull_text<M: Mem>(
    pool: &mut StrPoolReader<'_>,
    m: &mut M,
    text: &mut Buf,
    max_len: usize,
) -> R<StrRef> {
    let s = pool.next_with_max(max_len)?;
    validate_text(s, max_len)?;
    text.push_str(m, s)
}

fn encode_codeable_concept(
    w: &mut BitWriter,
    str_pool: &mut StrPoolWriter,
    text: &Buf,
    cc: &CodeableConcept,
) -> R<()> {
    let has_text = !cc.text.is_empty();
    if (cc.ncodings as usize) > MAX_CC_CODINGS || (cc.ncodings == 0 && !has_text) {
        return Err(malformed("invalid CodeableConcept"));
    }
    w.write_bits(cc.ncodings as u64, 3)?;
    w.write_bit(has_text)?;
    for i in 0..cc.ncodings as usize {
        let c = at(&cc.codings, i);
        let hs = !c.system.is_empty();
        let hc = !c.code.is_empty();
        let hd = !c.display.is_empty();
        if !hs && !hc && !hd {
            return Err(malformed("empty Coding"));
        }
        w.write_bit(hs)?;
        w.write_bit(hc)?;
        w.write_bit(hd)?;
        if hs {
            str_pool.push(text.slice_ref(c.system))?;
        }
        if hc {
            str_pool.push(text.slice_ref(c.code))?;
        }
        if hd {
            str_pool.push(text.slice_ref(c.display))?;
        }
    }
    if has_text {
        str_pool.push(text.slice_ref(cc.text))?;
    }
    Ok(())
}

fn decode_codeable_concept<M: Mem>(
    r: &mut BitReader,
    str_pool: &mut StrPoolReader<'_>,
    m: &mut M,
    text: &mut Buf,
) -> R<CodeableConcept> {
    let ncodings = r.read_bits(3)? as u8;
    let has_text = r.read_bit()?;
    if (ncodings as usize) > MAX_CC_CODINGS || (ncodings == 0 && !has_text) {
        return Err(malformed("invalid CodeableConcept header"));
    }
    let mut cc = CodeableConcept { ncodings, ..CodeableConcept::default() };
    for i in 0..ncodings as usize {
        let hs = r.read_bit()?;
        let hc = r.read_bit()?;
        let hd = r.read_bit()?;
        if !hs && !hc && !hd {
            return Err(malformed("empty Coding"));
        }
        let mut c = Coding::default();
        if hs {
            c.system = pull_text(str_pool, m, text, MAX_CC_SYSTEM_LEN)?;
        }
        if hc {
            c.code = pull_text(str_pool, m, text, MAX_CC_CODE_LEN)?;
        }
        if hd {
            c.display = pull_text(str_pool, m, text, MAX_CC_DISPLAY_LEN)?;
        }
        put(&mut cc.codings, i, c);
    }
    if has_text {
        cc.text = pull_text(str_pool, m, text, MAX_CC_TEXT_LEN)?;
    }
    Ok(cc)
}

fn push_dedup_str(
    w: &mut BitWriter,
    str_pool: &mut StrPoolWriter,
    text: &Buf,
    cur: StrRef,
    prev: StrRef,
) -> R<()> {
    if !prev.is_empty() {
        if text.slice_ref(cur) == text.slice_ref(prev) {
            w.write_bit(true)?;
        } else {
            w.write_bit(false)?;
            str_pool.push(text.slice_ref(cur))?;
        }
    } else {
        str_pool.push(text.slice_ref(cur))?;
    }
    Ok(())
}

fn pull_dedup_str<M: Mem>(
    r: &mut BitReader,
    str_pool: &mut StrPoolReader<'_>,
    m: &mut M,
    text: &mut Buf,
    prev: StrRef,
    max_len: usize,
) -> R<StrRef> {
    if !prev.is_empty() {
        if r.read_bit()? {
            return Ok(prev);
        }
        let s = pull_text(str_pool, m, text, max_len)?;
        if text.slice_ref(s) == text.slice_ref(prev) {
            return Err(malformed("non-canonical duplicate adjacent lens string"));
        }
        Ok(s)
    } else {
        pull_text(str_pool, m, text, max_len)
    }
}

fn encode_prescription(
    w: &mut BitWriter,
    str_pool: &mut StrPoolWriter,
    text: &Buf,
    rx: &EyePrescription,
    npractitioners: u8,
) -> R<()> {
    let has_pd = rx.has_any_pd();
    let has_prescriber = rx.prescriber_idx != PRESCRIBER_NONE;
    if has_prescriber && rx.prescriber_idx >= npractitioners {
        return Err(malformed("prescription prescriber index out of range"));
    }
    if npractitioners > 0 {
        w.write_bit(has_prescriber)?;
        if has_prescriber {
            let idx_bits = prac_idx_bits(npractitioners);
            if idx_bits > 0 {
                w.write_bits(rx.prescriber_idx as u64, idx_bits)?;
            }
        }
    }
    w.write_bit(rx.has_expires)?;
    w.write_bit(has_pd)?;
    w.write_bits(rx.date_written_days as u64, 17)?;

    if rx.has_expires {
        w.write_bits(rx.expires_offset as u64, 12)?;
    }

    if has_pd {
        w.write_bit(rx.has_pd)?;
        w.write_bit(rx.has_pd_right)?;
        w.write_bit(rx.has_pd_left)?;
        if rx.has_pd {
            w.write_bits((rx.pd_h - PD_BINOC_H_MIN) as u64, 7)?;
        }
        if rx.has_pd_right {
            w.write_bits((rx.pd_right_h - PD_MONO_H_MIN) as u64, 6)?;
        }
        if rx.has_pd_left {
            w.write_bits((rx.pd_left_h - PD_MONO_H_MIN) as u64, 6)?;
        }
    }

    if rx.nspecs < 1 || rx.nspecs as usize > MAX_LENS_SPECS {
        return Err(malformed("lensSpecifications count out of range"));
    }
    w.write_bits((rx.nspecs - 1) as u64, 2)?;

    for j in 0..rx.nspecs as usize {
        let s = at(&rx.specs, j);
        let prev = if j > 0 { Some(at(&rx.specs, j - 1)) } else { None };

        w.write_bits(s.product as u64, 2)?;
        w.write_bits(s.eye as u64, 1)?;
        w.write_bit(s.has_sphere)?;
        w.write_bit(s.has_cylinder)?;
        w.write_bit(s.has_axis)?;
        w.write_bit(s.has_add)?;
        w.write_bits(s.nprism as u64, 2)?;
        w.write_bit(s.has_power)?;
        w.write_bit(s.has_back_curve)?;
        w.write_bit(s.has_diameter)?;
        w.write_bit(s.has_duration)?;
        w.write_bit(!s.color.is_empty())?;
        w.write_bit(!s.brand.is_empty())?;
        w.write_bit(!s.note.is_empty())?;

        if s.product == PROD_CUSTOM {
            encode_codeable_concept(w, str_pool, text, &s.product_cc)?;
        }

        if s.has_sphere {
            w.write_bits((s.sphere_q - SPHERE_Q_MIN) as u64, 8)?;
        }
        if s.has_cylinder {
            w.write_bits((s.cylinder_q - CYL_Q_MIN) as u64, 7)?;
        }
        if s.has_axis {
            w.write_bits((s.axis - AXIS_MIN) as u64, 8)?;
        }
        if s.has_add {
            w.write_bits((s.add_q - ADD_Q_MIN) as u64, 5)?;
        }
        for k in 0..s.nprism as usize {
            let pr = at(&s.prism, k);
            w.write_bits((pr.amount_q - PRISM_Q_MIN) as u64, 7)?;
            w.write_bits(pr.base as u64, 2)?;
        }
        if s.has_power {
            w.write_bits((s.power_q - POWER_Q_MIN) as u64, 8)?;
        }
        if s.has_back_curve {
            w.write_bits((s.back_curve_c - BACK_CURVE_C_MIN) as u64, 9)?;
        }
        if s.has_diameter {
            w.write_bits((s.diameter_t - DIAMETER_T_MIN) as u64, 7)?;
        }
        if s.has_duration {
            w.write_bits((s.duration.value - DURATION_MIN) as u64, 9)?;
            w.write_bits(s.duration.unit as u64, 2)?;
        }
        if !s.color.is_empty() {
            let prev_c = prev.map(|p| p.color).unwrap_or_default();
            push_dedup_str(w, str_pool, text, s.color, prev_c)?;
        }
        if !s.brand.is_empty() {
            let prev_b = prev.map(|p| p.brand).unwrap_or_default();
            push_dedup_str(w, str_pool, text, s.brand, prev_b)?;
        }
        if !s.note.is_empty() {
            let prev_n = prev.map(|p| p.note).unwrap_or_default();
            push_dedup_str(w, str_pool, text, s.note, prev_n)?;
        }
    }
    Ok(())
}

fn decode_prescription<M: Mem>(
    r: &mut BitReader,
    str_pool: &mut StrPoolReader<'_>,
    m: &mut M,
    text: &mut Buf,
    npractitioners: u8,
) -> R<EyePrescription> {
    let mut rx = EyePrescription::default();
    if npractitioners > 0 {
        let has_prescriber = r.read_bit()?;
        if has_prescriber {
            let idx_bits = prac_idx_bits(npractitioners);
            let idx = if idx_bits > 0 {
                r.read_bits(idx_bits)? as u8
            } else {
                0
            };
            if idx >= npractitioners {
                return Err(malformed("prescription prescriber index out of range"));
            }
            rx.prescriber_idx = idx;
        }
    }
    let has_expires = r.read_bit()?;
    let has_pd = r.read_bit()?;

    let dw = r.read_bits(17)? as u32;
    if dw > MAX_DATE_DAYS {
        return Err(malformed("prescription dateWritten out of range"));
    }
    rx.date_written_days = dw;

    if has_expires {
        let off = r.read_bits(12)? as u16;
        if off == 0 || dw.saturating_add(off as u32) > MAX_DATE_DAYS {
            return Err(malformed("prescription expires out of range"));
        }
        rx.has_expires = true;
        rx.expires_offset = off;
    }

    if has_pd {
        let has_binoc = r.read_bit()?;
        let has_right = r.read_bit()?;
        let has_left = r.read_bit()?;
        if !has_binoc && !has_right && !has_left {
            return Err(malformed("empty pd with has_pd set"));
        }
        if has_binoc {
            let v = r.read_bits(7)? as u8;
            if v > PD_BINOC_H_MAX - PD_BINOC_H_MIN {
                return Err(malformed("pdMm out of range"));
            }
            rx.has_pd = true;
            rx.pd_h = PD_BINOC_H_MIN + v;
        }
        if has_right {
            let v = r.read_bits(6)? as u8;
            if v > PD_MONO_H_MAX - PD_MONO_H_MIN {
                return Err(malformed("pdRightMm out of range"));
            }
            rx.has_pd_right = true;
            rx.pd_right_h = PD_MONO_H_MIN + v;
        }
        if has_left {
            let v = r.read_bits(6)? as u8;
            if v > PD_MONO_H_MAX - PD_MONO_H_MIN {
                return Err(malformed("pdLeftMm out of range"));
            }
            rx.has_pd_left = true;
            rx.pd_left_h = PD_MONO_H_MIN + v;
        }
    }

    let nspecs = (r.read_bits(2)? as u8) + 1;
    rx.nspecs = nspecs;

    for j in 0..nspecs as usize {
        let prev = if j > 0 { Some(at(&rx.specs, j - 1)) } else { None };
        let mut s = LensSpec::default();
        let prod = r.read_bits(2)? as u8;
        if prod != PROD_LENS && prod != PROD_CONTACT && prod != PROD_CUSTOM {
            return Err(malformed("lensSpecification.product out of range"));
        }
        s.product = prod;
        s.eye = r.read_bits(1)? as u8;
        s.has_sphere = r.read_bit()?;
        s.has_cylinder = r.read_bit()?;
        s.has_axis = r.read_bit()?;
        s.has_add = r.read_bit()?;
        let nprism = r.read_bits(2)? as u8;
        if nprism as usize > MAX_PRISM {
            return Err(malformed("prism count out of range"));
        }
        s.nprism = nprism;
        s.has_power = r.read_bit()?;
        s.has_back_curve = r.read_bit()?;
        s.has_diameter = r.read_bit()?;
        s.has_duration = r.read_bit()?;
        let has_color = r.read_bit()?;
        let has_brand = r.read_bit()?;
        let has_note = r.read_bit()?;

        if s.product == PROD_CUSTOM {
            let cc = decode_codeable_concept(r, str_pool, m, text)?;
            if is_canonical_builtin_product_cc(&cc, text) {
                return Err(malformed("non-canonical custom lensSpecification.product"));
            }
            s.product_cc = cc;
        }

        if s.has_sphere {
            let v = r.read_bits(8)? as i16;
            if v > SPHERE_Q_MAX - SPHERE_Q_MIN {
                return Err(malformed("sphere out of range"));
            }
            s.sphere_q = SPHERE_Q_MIN + v;
        }
        if s.has_cylinder {
            let v = r.read_bits(7)? as i16;
            if v > CYL_Q_MAX - CYL_Q_MIN {
                return Err(malformed("cylinder out of range"));
            }
            s.cylinder_q = CYL_Q_MIN + v;
        }
        if s.has_axis {
            let v = r.read_bits(8)? as u8;
            if v > AXIS_MAX - AXIS_MIN {
                return Err(malformed("axis out of range"));
            }
            s.axis = AXIS_MIN + v;
        }
        if s.has_add {
            let v = r.read_bits(5)? as u8;
            if v > ADD_Q_MAX - ADD_Q_MIN {
                return Err(malformed("add out of range"));
            }
            s.add_q = ADD_Q_MIN + v;
        }
        for k in 0..nprism as usize {
            let amt = r.read_bits(7)? as u8;
            if amt > PRISM_Q_MAX - PRISM_Q_MIN {
                return Err(malformed("prism amount out of range"));
            }
            let base = r.read_bits(2)? as u8;
            put(&mut s.prism, k, Prism { amount_q: PRISM_Q_MIN + amt, base });
        }
        if s.has_power {
            let v = r.read_bits(8)? as i16;
            if v > POWER_Q_MAX - POWER_Q_MIN {
                return Err(malformed("power out of range"));
            }
            s.power_q = POWER_Q_MIN + v;
        }
        if s.has_back_curve {
            let v = r.read_bits(9)? as u16;
            if v > BACK_CURVE_C_MAX - BACK_CURVE_C_MIN {
                return Err(malformed("backCurve out of range"));
            }
            s.back_curve_c = BACK_CURVE_C_MIN + v;
        }
        if s.has_diameter {
            let v = r.read_bits(7)? as u8;
            if v > DIAMETER_T_MAX - DIAMETER_T_MIN {
                return Err(malformed("diameter out of range"));
            }
            s.diameter_t = DIAMETER_T_MIN + v;
        }
        if s.has_duration {
            let v = r.read_bits(9)? as u16;
            if v > DURATION_MAX - DURATION_MIN {
                return Err(malformed("duration value out of range"));
            }
            let u = r.read_bits(2)? as u8;
            s.duration = LensDuration { value: DURATION_MIN + v, unit: u };
        }
        if has_color {
            let prev_c = prev.map(|p| p.color).unwrap_or_default();
            s.color = pull_dedup_str(r, str_pool, m, text, prev_c, MAX_LENS_COLOR_LEN)?;
        }
        if has_brand {
            let prev_b = prev.map(|p| p.brand).unwrap_or_default();
            s.brand = pull_dedup_str(r, str_pool, m, text, prev_b, MAX_LENS_BRAND_LEN)?;
        }
        if has_note {
            let prev_n = prev.map(|p| p.note).unwrap_or_default();
            s.note = pull_dedup_str(r, str_pool, m, text, prev_n, MAX_LENS_NOTE_LEN)?;
        }
        put(&mut rx.specs, j, s);
    }

    Ok(rx)
}

#[inline(never)]
pub fn encode_wire<M: Mem>(m: &mut M, rec: &EyeExamRecord, text: &Buf) -> R<&'static [u8]> {
    let nvisits = rec.visits.n;
    let nprescriptions = rec.prescriptions.n;
    if (nvisits == 0 && nprescriptions == 0)
        || nvisits > MAX_VISITS
        || nprescriptions > MAX_PRESCRIPTIONS
    {
        return Err(malformed("visit/prescription count out of range"));
    }

    let has_patient = !rec.patient.is_empty();
    let has_providers = rec.has_providers();
    let has_baseline = !rec.baseline.is_empty();
    let has_shlink = rec.shlink.present;

    let header: u8 = (FORMAT_VERSION << 4)
        | ((has_patient as u8) << 3)
        | ((has_providers as u8) << 2)
        | ((has_baseline as u8) << 1)
        | (has_shlink as u8);

    let pool_raw = alloc::<M, u8>(m, MAX_STR_POOL_BYTES)?;
    let mut str_pool = StrPoolWriter::new(pool_raw);
    let mut w = BitWriter::new(m, MAX_CARD_BYTES)?;

    // 1. Patient
    if has_patient {
        let p = &rec.patient;
        w.write_bit(!p.family.is_empty())?;
        w.write_bits(p.ngiven as u64, 3)?;
        w.write_bit(p.has_birth_date)?;
        w.write_bits(p.gender as u64, 3)?;
        if !p.family.is_empty() {
            str_pool.push(text.slice_ref(p.family))?;
        }
        for i in 0..p.ngiven as usize {
            str_pool.push(text.slice_ref(at(&p.given, i)))?;
        }
        if p.has_birth_date {
            w.write_bits(p.birth_days as u64, 17)?;
        }
    }

    // 2. Providers (Practitioner table + optional Organization)
    if has_providers {
        if rec.npractitioners as usize > MAX_PRACTITIONERS {
            return Err(malformed("practitioner count out of range"));
        }
        w.write_bits(rec.npractitioners as u64, 3)?;
        w.write_bit(rec.organization.present)?;
        for i in 0..rec.npractitioners as usize {
            let p = at(&rec.practitioners, i);
            let has_name = !p.name.is_empty();
            let has_phone = !p.phone.is_empty();
            w.write_bit(has_name)?;
            w.write_bit(p.has_npi)?;
            w.write_bit(has_phone)?;
            if has_name {
                str_pool.push(text.slice_ref(p.name))?;
            }
            if p.has_npi {
                w.write_bits(p.npi, 34)?;
            }
            if has_phone {
                str_pool.push(text.slice_ref(p.phone))?;
            }
        }
        if rec.organization.present {
            str_pool.push(text.slice_ref(rec.organization.name))?;
            let has_phone = !rec.organization.phone.is_empty();
            w.write_bit(has_phone)?;
            if has_phone {
                str_pool.push(text.slice_ref(rec.organization.phone))?;
            }
        }
    }

    // 3. Baseline / Targets
    if has_baseline {
        let b = &rec.baseline;
        w.write_bit(b.has_target_od)?;
        w.write_bit(b.has_target_os)?;
        w.write_bit(b.has_pachy_od)?;
        w.write_bit(b.has_pachy_os)?;
        w.write_bit(b.has_dx)?;
        w.write_bit(!b.drop_regimen.is_empty())?;
        if b.has_target_od {
            w.write_bits((b.target_od - TARGET_IOP_MIN) as u64, 6)?;
        }
        if b.has_target_os {
            w.write_bits((b.target_os - TARGET_IOP_MIN) as u64, 6)?;
        }
        if b.has_pachy_od {
            w.write_bits((b.pachy_od - PACHY_MIN) as u64, 9)?;
        }
        if b.has_pachy_os {
            w.write_bits((b.pachy_os - PACHY_MIN) as u64, 9)?;
        }
        if b.has_dx {
            w.write_bits(b.dx as u64, 3)?;
            if b.dx != DX_NONE && b.dx != DX_SUSPECT {
                w.write_bit(b.dx_unconfirmed)?;
            }
            if b.dx == DX_CUSTOM {
                encode_codeable_concept(&mut w, &mut str_pool, text, &b.dx_cc)?;
            }
        }
        if !b.drop_regimen.is_empty() {
            str_pool.push(text.slice_ref(b.drop_regimen))?;
        }
    }

    // 4. Visits presence + Exam performer binding
    w.write_bit(nvisits > 0)?;
    let has_exams = rec.has_exams();
    if has_exams && has_providers {
        if rec.npractitioners > 0 && rec.organization.present {
            w.write_bits(rec.exam_perf as u64, 2)?;
        } else if rec.npractitioners > 0 {
            w.write_bit(rec.exam_perf == EXAM_PERF_PRAC0)?;
        } else {
            w.write_bit(rec.exam_perf == EXAM_PERF_ORG)?;
        }
    }

    if nvisits > 0 {
        w.write_bits((nvisits - 1) as u64, 6)?;

        let mut pred_od = EyePred::default();
        let mut pred_os = EyePred::default();
        let mut prev_date = 0u32;
        let mut has_prev_tz = false;
        let mut prev_tz: u8 = 0;

        for i in 0..nvisits {
            let v = rec.visits.get(i);
            if i == 0 {
                w.write_bits(v.date_days as u64, 17)?;
            } else {
                write_date_delta(&mut w, v.date_days - prev_date)?;
            }
            prev_date = v.date_days;

            w.write_bit(v.has_time)?;
            w.write_bit(v.has_od)?;
            w.write_bit(v.has_os)?;
            w.write_bit(!v.note.is_empty())?;

            if v.has_time {
                w.write_bits(v.time_min as u64, 11)?;
                let tz_u = (v.tz_q15 - TZ_Q15_MIN) as u8;
                write_small_enum_pred(&mut w, tz_u, &mut has_prev_tz, &mut prev_tz, 7)?;
            }
            if v.has_od {
                encode_eye(&mut w, &mut str_pool, text, &v.od, &mut pred_od)?;
            }
            if v.has_os {
                encode_eye(&mut w, &mut str_pool, text, &v.os, &mut pred_os)?;
            }
            if !v.note.is_empty() {
                str_pool.push(text.slice_ref(v.note))?;
            }
        }
    }

    // 5. Prescriptions (0..=4)
    w.write_bit(nprescriptions > 0)?;
    if nprescriptions > 0 {
        w.write_bits((nprescriptions - 1) as u64, 2)?;
        for i in 0..nprescriptions {
            let rx = rec.prescriptions.get(i);
            encode_prescription(&mut w, &mut str_pool, text, &rx, rec.npractitioners)?;
        }
    }

    // 6. Optional embedded SMART Health Link (shlink)
    if has_shlink {
        encode_shlink_pooled(&mut w, text, &rec.shlink, &mut str_pool)?;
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

#[inline(never)]
pub fn decode_wire<M: Mem>(m: &mut M, input: &[u8], text: &mut Buf) -> R<EyeExamRecord> {
    if input.is_empty() {
        return Err(malformed("empty input"));
    }
    if input.len() > MAX_CARD_BYTES {
        return Err(limit("input exceeds 4096 bytes"));
    }

    let header = at(input, 0);
    let version = header >> 4;
    if version == 0 {
        return Err(malformed("invalid format version 0"));
    }
    if version != FORMAT_VERSION {
        return Err(unsupported("unsupported format version"));
    }

    let has_patient = (header & 0x08) != 0;
    let has_providers = (header & 0x04) != 0;
    let has_baseline = (header & 0x02) != 0;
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
    let mut rec = EyeExamRecord::empty();

    // 1. Patient
    if has_patient {
        let has_family = r.read_bit()?;
        let ngiven = r.read_bits(3)? as u8;
        let has_bd = r.read_bit()?;
        let gender = r.read_bits(3)? as u8;
        if ngiven as usize > MAX_GIVEN || gender > GENDER_UNKNOWN {
            return Err(malformed("invalid patient header"));
        }
        if !has_family && ngiven == 0 && !has_bd && gender == 0 {
            return Err(malformed("empty patient with has_patient set"));
        }
        if has_family {
            rec.patient.family = pull_text(&mut str_pool, m, text, MAX_NAME_PART_LEN)?;
        }
        rec.patient.ngiven = ngiven;
        for i in 0..ngiven as usize {
            let g = pull_text(&mut str_pool, m, text, MAX_NAME_PART_LEN)?;
            put(&mut rec.patient.given, i, g);
        }
        if has_bd {
            let bd = r.read_bits(17)? as u32;
            if bd > MAX_DATE_DAYS {
                return Err(malformed("patient birthDate out of range"));
            }
            rec.patient.has_birth_date = true;
            rec.patient.birth_days = bd;
        }
        rec.patient.gender = gender;
    }

    // 2. Providers
    if has_providers {
        let nprac = r.read_bits(3)? as u8;
        let has_org = r.read_bit()?;
        if nprac as usize > MAX_PRACTITIONERS || (nprac == 0 && !has_org) {
            return Err(malformed("invalid providers header"));
        }
        rec.npractitioners = nprac;
        for i in 0..nprac as usize {
            let has_name = r.read_bit()?;
            let has_npi = r.read_bit()?;
            let has_phone = r.read_bit()?;
            if !has_name && !has_npi && !has_phone {
                return Err(malformed("empty practitioner entry"));
            }
            let mut p = Practitioner::default();
            if has_name {
                p.name = pull_text(&mut str_pool, m, text, MAX_CLINICIAN_NAME_LEN)?;
            }
            if has_npi {
                let npi = r.read_bits(34)?;
                if npi > MAX_NPI {
                    return Err(malformed("npi out of range"));
                }
                p.has_npi = true;
                p.npi = npi;
            }
            if has_phone {
                p.phone = pull_text(&mut str_pool, m, text, MAX_PHONE_LEN)?;
            }
            put(&mut rec.practitioners, i, p);
        }
        if has_org {
            rec.organization.present = true;
            rec.organization.name = pull_text(&mut str_pool, m, text, MAX_CLINIC_NAME_LEN)?;
            let has_phone = r.read_bit()?;
            if has_phone {
                rec.organization.phone = pull_text(&mut str_pool, m, text, MAX_PHONE_LEN)?;
            }
        }
    }

    // 3. Baseline / Targets
    if has_baseline {
        let has_tod = r.read_bit()?;
        let has_tos = r.read_bit()?;
        let has_pod = r.read_bit()?;
        let has_pos = r.read_bit()?;
        let has_dx = r.read_bit()?;
        let has_reg = r.read_bit()?;
        if !has_tod && !has_tos && !has_pod && !has_pos && !has_dx && !has_reg {
            return Err(malformed("empty baseline with has_baseline set"));
        }
        if has_tod {
            let v = r.read_bits(6)? as u8;
            if v > TARGET_IOP_MAX - TARGET_IOP_MIN {
                return Err(malformed("targetIopOdMmHg out of range"));
            }
            rec.baseline.has_target_od = true;
            rec.baseline.target_od = TARGET_IOP_MIN + v;
        }
        if has_tos {
            let v = r.read_bits(6)? as u8;
            if v > TARGET_IOP_MAX - TARGET_IOP_MIN {
                return Err(malformed("targetIopOsMmHg out of range"));
            }
            rec.baseline.has_target_os = true;
            rec.baseline.target_os = TARGET_IOP_MIN + v;
        }
        if has_pod {
            let v = r.read_bits(9)? as u16;
            if v > PACHY_MAX - PACHY_MIN {
                return Err(malformed("pachymetryOdUm out of range"));
            }
            rec.baseline.has_pachy_od = true;
            rec.baseline.pachy_od = PACHY_MIN + v;
        }
        if has_pos {
            let v = r.read_bits(9)? as u16;
            if v > PACHY_MAX - PACHY_MIN {
                return Err(malformed("pachymetryOsUm out of range"));
            }
            rec.baseline.has_pachy_os = true;
            rec.baseline.pachy_os = PACHY_MIN + v;
        }
        if has_dx {
            let v = r.read_bits(3)? as u8;
            if v > DX_MAX {
                return Err(malformed("glaucomaDiagnosis out of range"));
            }
            rec.baseline.has_dx = true;
            rec.baseline.dx = v;
            if v != DX_NONE && v != DX_SUSPECT {
                rec.baseline.dx_unconfirmed = r.read_bit()?;
            }
            if v == DX_CUSTOM {
                let cc = decode_codeable_concept(&mut r, &mut str_pool, m, text)?;
                if is_canonical_builtin_confirmed_dx_cc(&cc, text) {
                    return Err(malformed("non-canonical custom glaucomaDiagnosis"));
                }
                rec.baseline.dx_cc = cc;
            }
        }
        if has_reg {
            rec.baseline.drop_regimen = pull_text(&mut str_pool, m, text, MAX_DROP_REGIMEN_LEN)?;
        }
    }

    // 4. Visits presence + Exam performer binding
    let has_visits = r.read_bit()?;
    let has_exams = has_visits || rec.baseline.has_pachy_od || rec.baseline.has_pachy_os;
    if has_exams && has_providers {
        if rec.npractitioners > 0 && rec.organization.present {
            let ep = r.read_bits(2)? as u8;
            if ep > EXAM_PERF_ORG {
                return Err(malformed("invalid exam performer code"));
            }
            rec.exam_perf = ep;
        } else if rec.npractitioners > 0 {
            rec.exam_perf = if r.read_bit()? { EXAM_PERF_PRAC0 } else { EXAM_PERF_NONE };
        } else {
            rec.exam_perf = if r.read_bit()? { EXAM_PERF_ORG } else { EXAM_PERF_NONE };
        }
    }

    if has_visits {
        let nvisits = (r.read_bits(6)? as usize) + 1;
        rec.visits = Av::with_cap(m, nvisits)?;

        let mut pred_od = EyePred::default();
        let mut pred_os = EyePred::default();
        let mut cur_date = 0u32;
        let mut has_prev_tz = false;
        let mut prev_tz: u8 = 0;
        let mut prev_visit = Visit::default();

        for i in 0..nvisits {
            if i == 0 {
                let d0 = r.read_bits(17)? as u32;
                if d0 > MAX_DATE_DAYS {
                    return Err(malformed("visit date out of range"));
                }
                cur_date = d0;
            } else {
                let delta = read_date_delta(&mut r)?;
                cur_date = cur_date.saturating_add(delta);
                if cur_date > MAX_DATE_DAYS {
                    return Err(malformed("visit date exceeds 2155-12-31"));
                }
            }

            let has_time = r.read_bit()?;
            let has_od = r.read_bit()?;
            let has_os = r.read_bit()?;
            let has_note = r.read_bit()?;
            if !has_od && !has_os {
                return Err(malformed("visit has neither od nor os"));
            }

            let mut v = Visit {
                date_days: cur_date,
                has_time,
                has_od,
                has_os,
                ..Visit::default()
            };

            if has_time {
                let tm = r.read_bits(11)? as u16;
                if tm >= 1440 {
                    return Err(malformed("visit time out of range"));
                }
                v.time_min = tm;
                let tz_u =
                    read_small_enum_pred(&mut r, &mut has_prev_tz, &mut prev_tz, 7, TZ_Q15_RANGE)?;
                v.tz_q15 = TZ_Q15_MIN + tz_u as i8;
            }
            if i > 0 && !v.strictly_after(&prev_visit) {
                return Err(malformed("visits not strictly chronologically ordered"));
            }

            if has_od {
                v.od = decode_eye(&mut r, &mut str_pool, m, text, &mut pred_od)?;
            }
            if has_os {
                v.os = decode_eye(&mut r, &mut str_pool, m, text, &mut pred_os)?;
            }
            if has_note {
                v.note = pull_text(&mut str_pool, m, text, MAX_VISIT_NOTE_LEN)?;
            }

            prev_visit = v;
            rec.visits.push(m, v)?;
        }
    }

    // 5. Prescriptions (0..=4)
    let has_prescriptions = r.read_bit()?;
    if !has_visits && !has_prescriptions {
        return Err(malformed("record must contain at least one visit or prescription"));
    }
    if has_prescriptions {
        let nprescriptions = (r.read_bits(2)? as usize) + 1;
        rec.prescriptions = Av::with_cap(m, nprescriptions)?;
        for _ in 0..nprescriptions {
            let rx = decode_prescription(&mut r, &mut str_pool, m, text, rec.npractitioners)?;
            rec.prescriptions.push(m, rx)?;
        }
    }

    // Canonical practitioner table check: every practitioner must be referenced, and in strict first-use order.
    let mut next_unseen: u8 = if rec.exam_perf == EXAM_PERF_PRAC0 { 1 } else { 0 };
    for i in 0..rec.prescriptions.n {
        let rx = rec.prescriptions.get(i);
        if rx.prescriber_idx != PRESCRIBER_NONE {
            if rx.prescriber_idx > next_unseen {
                return Err(malformed("non-canonical practitioner ordering"));
            }
            if rx.prescriber_idx == next_unseen {
                next_unseen += 1;
            }
        }
    }
    if next_unseen != rec.npractitioners {
        return Err(malformed("unreferenced practitioner in wire table"));
    }

    // 6. Optional shlink
    if has_shlink {
        let shl = decode_shlink_pooled(&mut r, m, text, &mut str_pool)?;
        validate_text(text.slice_ref(shl.url), shc2_codec_kit::shlink::MAX_SHL_URL_LEN)?;
        if shl.has_flag {
            validate_text(text.slice_ref(shl.flag), shc2_codec_kit::shlink::MAX_SHL_FLAG_LEN)?;
        }
        if shl.has_label {
            validate_text(
                text.slice_ref(shl.label),
                shc2_codec_kit::shlink::MAX_SHL_LABEL_LEN,
            )?;
        }
        rec.shlink = shl;
    }

    r.finish()?;
    str_pool.finish()?;

    // Strict canonicality check: guarantees optimal strpool mode, https:// elision,
    // canonical shlink flags, and exact deterministic encoding.
    let reenc = encode_wire(m, &rec, text)?;
    if reenc != input {
        return Err(malformed("non-canonical wire encoding"));
    }

    Ok(rec)
}
