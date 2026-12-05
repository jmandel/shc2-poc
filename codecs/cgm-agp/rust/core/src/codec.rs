//! Lossless predictive + 5-context adaptive range coder for CGM histories.
//! Wire format v1 is 100% canonical: every accepted byte string re-encodes identically.

use crate::model::*;
use crate::rc::*;
use crate::util::*;

const MAGIC_V1: u8 = 0x01;

const FLAG_SECOND_PREC: u8 = 0x01;
const FLAG_PRED_DAMPED2: u8 = 0x02;
const FLAG_HAS_PATIENT: u8 = 0x04;
const FLAG_HAS_DEVICE: u8 = 0x08;
const FLAG_ALL_NOMINAL_DT: u8 = 0x10;
const FLAG_RESERVED_MASK: u8 = 0xE0;

const PFLAG_FAMILY: u8 = 0x01;
const PFLAG_GIVEN_SHIFT: u8 = 1;
const PFLAG_GIVEN_MASK: u8 = 0x07; // 3 bits -> 0..=4
const PFLAG_BIRTHDATE: u8 = 0x10;
const PFLAG_RESERVED_MASK: u8 = 0xE0;

const DFLAG_SERIAL: u8 = 0x01;
const DFLAG_RESERVED_MASK: u8 = 0xFE;

#[inline]
fn zigzag_enc(v: i64) -> u64 {
    if v >= 0 {
        (v as u64).wrapping_mul(2)
    } else {
        ((-v) as u64).wrapping_mul(2).wrapping_sub(1)
    }
}

#[inline]
fn zigzag_dec(z: u64) -> i64 {
    if (z & 1) == 0 {
        (z >> 1) as i64
    } else {
        -(((z >> 1) + 1) as i64)
    }
}

#[inline]
fn glucose_ctx(prev_abs_delta: i32, is_gap: bool) -> usize {
    if is_gap {
        4
    } else if prev_abs_delta == 0 {
        0
    } else if prev_abs_delta == 1 {
        1
    } else if prev_abs_delta <= 3 {
        2
    } else if prev_abs_delta <= 7 {
        3
    } else {
        4
    }
}

#[inline]
fn predict_glucose(
    i: usize,
    g_prev: i32,
    g_prev2: i32,
    damped2: bool,
    is_gap: bool,
) -> i32 {
    if !damped2 || i < 2 || is_gap {
        g_prev
    } else {
        let p = g_prev + ((g_prev - g_prev2) >> 1);
        p.max(MIN_MGDL as i32).min(MAX_MGDL as i32)
    }
}

fn write_uleb<M: Mem>(mem: &mut M, b: &mut Buf, mut v: u32) -> R<()> {
    loop {
        let mut byte = (v & 0x7F) as u8;
        v >>= 7;
        if v != 0 {
            byte |= 0x80;
        }
        b.byte(mem, byte)?;
        if v == 0 {
            return Ok(());
        }
    }
}

fn write_u16_le<M: Mem>(mem: &mut M, b: &mut Buf, v: u16) -> R<()> {
    b.byte(mem, (v & 0xFF) as u8)?;
    b.byte(mem, (v >> 8) as u8)
}

fn write_u24_le<M: Mem>(mem: &mut M, b: &mut Buf, v: u32) -> R<()> {
    b.byte(mem, (v & 0xFF) as u8)?;
    b.byte(mem, ((v >> 8) & 0xFF) as u8)?;
    b.byte(mem, ((v >> 16) & 0xFF) as u8)
}

fn write_u32_le<M: Mem>(mem: &mut M, b: &mut Buf, v: u32) -> R<()> {
    b.byte(mem, (v & 0xFF) as u8)?;
    b.byte(mem, ((v >> 8) & 0xFF) as u8)?;
    b.byte(mem, ((v >> 16) & 0xFF) as u8)?;
    b.byte(mem, ((v >> 24) & 0xFF) as u8)
}

fn write_header<M: Mem>(
    mem: &mut M,
    b: &mut Buf,
    rec: &Record,
    damped2: bool,
    all_nominal: bool,
) -> R<()> {
    let mut flags = 0u8;
    if rec.second_prec {
        flags |= FLAG_SECOND_PREC;
    }
    if damped2 {
        flags |= FLAG_PRED_DAMPED2;
    }
    if rec.has_patient {
        flags |= FLAG_HAS_PATIENT;
    }
    if rec.has_device {
        flags |= FLAG_HAS_DEVICE;
    }
    if all_nominal {
        flags |= FLAG_ALL_NOMINAL_DT;
    }
    b.byte(mem, MAGIC_V1)?;
    b.byte(mem, flags)?;
    b.byte(mem, rec.nominal_interval_min)?;
    let off_enc = (rec.utc_offset_min + 720) as u16;
    write_u16_le(mem, b, off_enc)?;
    write_uleb(mem, b, rec.values.n as u32)?;
    write_u32_le(mem, b, rec.times.get(0))?;
    write_u16_le(mem, b, rec.values.get(0))?;

    if rec.has_patient {
        let mut pf = ((rec.pat_ngiven as u8) & PFLAG_GIVEN_MASK) << PFLAG_GIVEN_SHIFT;
        if !rec.pat_family.is_empty() {
            pf |= PFLAG_FAMILY;
        }
        if rec.pat_birth_day != BIRTH_DATE_NONE {
            pf |= PFLAG_BIRTHDATE;
        }
        b.byte(mem, pf)?;
        if !rec.pat_family.is_empty() {
            b.byte(mem, rec.pat_family.len() as u8)?;
            b.s(mem, rec.pat_family)?;
        }
        for k in 0..rec.pat_ngiven {
            let g = at(&rec.pat_given, k);
            b.byte(mem, g.len() as u8)?;
            b.s(mem, g)?;
        }
        if rec.pat_birth_day != BIRTH_DATE_NONE {
            write_u24_le(mem, b, rec.pat_birth_day)?;
        }
    }

    if rec.has_device {
        let df = if !rec.dev_serial.is_empty() {
            DFLAG_SERIAL
        } else {
            0
        };
        b.byte(mem, df)?;
        b.byte(mem, rec.dev_name.len() as u8)?;
        b.s(mem, rec.dev_name)?;
        if !rec.dev_serial.is_empty() {
            b.byte(mem, rec.dev_serial.len() as u8)?;
            b.s(mem, rec.dev_serial)?;
        }
    }

    Ok(())
}

/// Encodes the range-coded body for readings 1..n into a scratch buffer.
/// Returns `(bytes, overflowed)`.
fn encode_body<M: Mem>(
    mem: &mut M,
    rec: &Record,
    damped2: bool,
    all_nominal: bool,
    max_body: usize,
) -> R<(&'static [u8], bool)> {
    let n = rec.values.n;
    if n <= 1 {
        return Ok((&[], false));
    }
    let scratch = alloc::<M, u8>(mem, max_body.max(16))?;
    let mut enc = Enc::new(scratch);
    let nominal = rec.nominal_step() as i64;
    let gap_thresh = nominal * 2;

    let mut t_trees = [BitTree16::new(); 2];
    let mut g_trees = [BitTree16::new(); 5];

    let mut prev_t = rec.times.get(0) as i64;
    let mut prev_g = rec.values.get(0) as i32;
    let mut prev2_g = prev_g;
    let mut prev_abs_delta = 0i32;
    let mut prev_non_nom = false;

    for i in 1..n {
        let t = rec.times.get(i) as i64;
        let dt = t - prev_t;
        if !all_nominal {
            let err = dt - nominal;
            let tz = zigzag_enc(err);
            let tctx = if prev_non_nom { 1 } else { 0 };
            if let Some(tree) = t_trees.get_mut(tctx) {
                encode_zigzag(tree, &mut enc, tz);
            }
            prev_non_nom = err != 0;
        }

        let is_gap = dt > gap_thresh;
        let g = rec.values.get(i) as i32;
        let pred = predict_glucose(i, prev_g, prev2_g, damped2, is_gap);
        let r = (g - pred) as i64;
        let gz = zigzag_enc(r);
        let gctx = glucose_ctx(prev_abs_delta, is_gap);
        if let Some(tree) = g_trees.get_mut(gctx) {
            encode_zigzag(tree, &mut enc, gz);
        }

        prev_abs_delta = (g - prev_g).abs();
        prev2_g = prev_g;
        prev_g = g;
        prev_t = t;
    }

    let nz = enc.finish();
    if enc.over || nz > max_body {
        Ok((&[], true))
    } else {
        Ok((enc.out.get(..nz).unwrap_or(&[]), false))
    }
}

pub fn encode_record<M: Mem>(mem: &mut M, rec: &Record) -> R<&'static [u8]> {
    let n = rec.values.n;
    if n == 0 || n > MAX_READINGS {
        return Err(malformed("readings count out of range"));
    }

    // Determine whether all step deltas equal nominal_step (only for n >= 2).
    let nominal = rec.nominal_step();
    let mut all_nominal = n >= 2;
    if all_nominal {
        let mut prev_t = rec.times.get(0);
        for i in 1..n {
            let t = rec.times.get(i);
            if t.wrapping_sub(prev_t) != nominal {
                all_nominal = false;
                break;
            }
            prev_t = t;
        }
    }

    // Measure header length first (same regardless of predictor bit).
    let mut hdr_probe = Buf::new(mem, 128)?;
    write_header(mem, &mut hdr_probe, rec, false, all_nominal)?;
    let hdr_len = hdr_probe.n;
    if hdr_len > MAX_CARD {
        return Err(limit("encoded card exceeds 4096 bytes"));
    }
    let max_body = MAX_CARD - hdr_len;

    // Try 1st-order predictor (0) and, when n >= 3, damped 2nd-order predictor (1).
    let (body0, over0) = encode_body(mem, rec, false, all_nominal, max_body)?;
    let (chosen_damped2, chosen_body) = if n >= 3 {
        let (body1, over1) = encode_body(mem, rec, true, all_nominal, max_body)?;
        match (over0, over1) {
            (true, true) => return Err(limit("encoded card exceeds 4096 bytes")),
            (true, false) => (true, body1),
            (false, true) => (false, body0),
            (false, false) => {
                if body1.len() < body0.len() {
                    (true, body1)
                } else {
                    (false, body0)
                }
            }
        }
    } else {
        if over0 {
            return Err(limit("encoded card exceeds 4096 bytes"));
        }
        (false, body0)
    };

    let mut out = Buf::new(mem, hdr_len + chosen_body.len())?;
    write_header(mem, &mut out, rec, chosen_damped2, all_nominal)?;
    out.s(mem, chosen_body)?;
    if out.n > MAX_CARD {
        return Err(limit("encoded card exceeds 4096 bytes"));
    }
    Ok(out.into_slice())
}

// --- Reader for binary decoding ---

struct Reader<'a> {
    b: &'a [u8],
    i: usize,
}

impl<'a> Reader<'a> {
    fn new(b: &'a [u8]) -> Self {
        Self { b, i: 0 }
    }
    fn u8(&mut self) -> R<u8> {
        let v = *self.b.get(self.i).ok_or(malformed("truncated header"))?;
        self.i += 1;
        Ok(v)
    }
    fn u16_le(&mut self) -> R<u16> {
        let a = self.u8()? as u16;
        let b = self.u8()? as u16;
        Ok(a | (b << 8))
    }
    fn u24_le(&mut self) -> R<u32> {
        let a = self.u8()? as u32;
        let b = self.u8()? as u32;
        let c = self.u8()? as u32;
        Ok(a | (b << 8) | (c << 16))
    }
    fn u32_le(&mut self) -> R<u32> {
        let a = self.u8()? as u32;
        let b = self.u8()? as u32;
        let c = self.u8()? as u32;
        let d = self.u8()? as u32;
        Ok(a | (b << 8) | (c << 16) | (d << 24))
    }
    fn uleb(&mut self) -> R<u32> {
        let mut val = 0u32;
        let mut shift = 0u32;
        let mut nbytes = 0u32;
        loop {
            let byte = self.u8()?;
            nbytes += 1;
            if nbytes > 5 {
                return Err(malformed("varint too long"));
            }
            if shift == 28 && (byte & 0xF0) != 0 {
                return Err(malformed("varint overflow"));
            }
            val |= ((byte & 0x7F) as u32) << shift;
            if (byte & 0x80) == 0 {
                if nbytes > 1 && byte == 0 {
                    return Err(malformed("non-canonical varint"));
                }
                return Ok(val);
            }
            shift += 7;
        }
    }
    fn slice(&mut self, len: usize) -> R<&'a [u8]> {
        let end = self.i.checked_add(len).ok_or(malformed("length overflow"))?;
        let s = self.b.get(self.i..end).ok_or(malformed("truncated string"))?;
        self.i = end;
        Ok(s)
    }
    fn rest(&self) -> &'a [u8] {
        self.b.get(self.i..).unwrap_or(&[])
    }
}

fn copy_to_arena<M: Mem>(mem: &mut M, s: &[u8]) -> R<&'static [u8]> {
    let dst = alloc::<M, u8>(mem, s.len())?;
    for (d, &b) in dst.iter_mut().zip(s.iter()) {
        *d = b;
    }
    Ok(dst)
}

pub fn decode_record<M: Mem>(mem: &mut M, inp: &'static [u8]) -> R<Record> {
    if inp.is_empty() {
        return Err(malformed("empty input"));
    }
    if inp.len() > MAX_CARD {
        return Err(limit("input exceeds 4096 bytes"));
    }

    let mut r = Reader::new(inp);
    let ver = r.u8()?;
    if ver == 0 || ver >= 0x80 {
        return Err(malformed("invalid magic/version byte"));
    }
    if ver != MAGIC_V1 {
        return Err(unsupported("unsupported cgm-agp format version"));
    }

    let flags = r.u8()?;
    if (flags & FLAG_RESERVED_MASK) != 0 {
        return Err(malformed("reserved header flags set"));
    }
    let second_prec = (flags & FLAG_SECOND_PREC) != 0;
    let damped2 = (flags & FLAG_PRED_DAMPED2) != 0;
    let has_patient = (flags & FLAG_HAS_PATIENT) != 0;
    let has_device = (flags & FLAG_HAS_DEVICE) != 0;
    let all_nominal = (flags & FLAG_ALL_NOMINAL_DT) != 0;

    let nominal_interval_min = r.u8()?;
    if nominal_interval_min < MIN_INTERVAL_MIN || nominal_interval_min > MAX_INTERVAL_MIN {
        return Err(malformed("nominalIntervalMin out of range"));
    }

    let off_enc = r.u16_le()?;
    if off_enc > 1560 {
        return Err(malformed("utcOffset out of range"));
    }
    let utc_offset_min = (off_enc as i16) - 720;

    let count = r.uleb()? as usize;
    if count == 0 {
        return Err(malformed("readings count must be >= 1"));
    }
    if count > MAX_READINGS {
        return Err(limit("readings count exceeds 16384"));
    }
    if count <= 1 && all_nominal {
        return Err(malformed("all_nominal flag invalid for count <= 1"));
    }
    if count <= 2 && damped2 {
        return Err(malformed("damped2 predictor invalid for count <= 2"));
    }

    let t0 = r.u32_le()?;
    let max_t = if second_prec {
        MAX_SECOND_1970
    } else {
        MAX_MINUTE_1970
    };
    if t0 > max_t {
        return Err(malformed("initial timestamp out of range"));
    }
    let g0 = r.u16_le()?;
    if g0 < MIN_MGDL || g0 > MAX_MGDL {
        return Err(malformed("initial glucose value out of range"));
    }

    let mut rec = Record::empty();
    rec.has_patient = has_patient;
    rec.has_device = has_device;
    rec.utc_offset_min = utc_offset_min;
    rec.second_prec = second_prec;
    rec.nominal_interval_min = nominal_interval_min;

    if has_patient {
        let pf = r.u8()?;
        if (pf & PFLAG_RESERVED_MASK) != 0 {
            return Err(malformed("reserved patient flags set"));
        }
        let has_fam = (pf & PFLAG_FAMILY) != 0;
        let ngiven = ((pf >> PFLAG_GIVEN_SHIFT) & PFLAG_GIVEN_MASK) as usize;
        let has_bd = (pf & PFLAG_BIRTHDATE) != 0;
        if ngiven > MAX_GIVEN || (!has_fam && ngiven == 0 && !has_bd) {
            return Err(malformed("invalid patient flags"));
        }
        if has_fam {
            let ln = r.u8()? as usize;
            let s = r.slice(ln)?;
            if !valid_text(s, MAX_NAME_LEN) {
                return Err(malformed("invalid patient.family"));
            }
            rec.pat_family = copy_to_arena(mem, s)?;
        }
        rec.pat_ngiven = ngiven;
        for k in 0..ngiven {
            let ln = r.u8()? as usize;
            let s = r.slice(ln)?;
            if !valid_text(s, MAX_NAME_LEN) {
                return Err(malformed("invalid patient.given"));
            }
            put(&mut rec.pat_given, k, copy_to_arena(mem, s)?);
        }
        if has_bd {
            let bd = r.u24_le()?;
            if bd > MAX_DAYS_FROM_1900 {
                return Err(malformed("patient.birthDate out of range"));
            }
            rec.pat_birth_day = bd;
        }
    }

    if has_device {
        let df = r.u8()?;
        if (df & DFLAG_RESERVED_MASK) != 0 {
            return Err(malformed("reserved device flags set"));
        }
        let has_serial = (df & DFLAG_SERIAL) != 0;
        let nlen = r.u8()? as usize;
        let ns = r.slice(nlen)?;
        if !valid_text(ns, MAX_DEVICE_NAME_LEN) {
            return Err(malformed("invalid device.name"));
        }
        rec.dev_name = copy_to_arena(mem, ns)?;
        if has_serial {
            let slen = r.u8()? as usize;
            let ss = r.slice(slen)?;
            if !valid_text(ss, MAX_SERIAL_LEN) {
                return Err(malformed("invalid device.serialNumber"));
            }
            rec.dev_serial = copy_to_arena(mem, ss)?;
        }
    }

    rec.times = Av::with_cap(mem, count)?;
    rec.values = Av::with_cap(mem, count)?;
    rec.times.push(mem, t0)?;
    rec.values.push(mem, g0)?;

    let body = r.rest();
    if count == 1 {
        if !body.is_empty() {
            return Err(malformed("trailing bytes after single-reading header"));
        }
        return Ok(rec);
    }

    let mut dec = Dec::new(body)?;
    let nominal = rec.nominal_step() as i64;
    let gap_thresh = nominal * 2;
    let mut t_trees = [BitTree16::new(); 2];
    let mut g_trees = [BitTree16::new(); 5];

    let mut prev_t = t0 as i64;
    let mut prev_g = g0 as i32;
    let mut prev2_g = prev_g;
    let mut prev_abs_delta = 0i32;
    let mut prev_non_nom = false;

    for i in 1..count {
        let dt = if all_nominal {
            nominal
        } else {
            let tctx = if prev_non_nom { 1 } else { 0 };
            let tz = match t_trees.get_mut(tctx) {
                Some(tree) => decode_zigzag(tree, &mut dec, 33)?,
                None => return Err(malformed("invalid timestamp context")),
            };
            let err = zigzag_dec(tz);
            prev_non_nom = err != 0;
            nominal.saturating_add(err)
        };
        if dt <= 0 {
            return Err(malformed("decoded timestamp delta must be positive"));
        }
        let next_t = prev_t.saturating_add(dt);
        if next_t > max_t as i64 {
            return Err(malformed("decoded timestamp out of range"));
        }

        let is_gap = dt > gap_thresh;
        let pred = predict_glucose(i, prev_g, prev2_g, damped2, is_gap);
        let gctx = glucose_ctx(prev_abs_delta, is_gap);
        let gz = match g_trees.get_mut(gctx) {
            Some(tree) => decode_zigzag(tree, &mut dec, 10)?,
            None => return Err(malformed("invalid glucose context")),
        };
        let resid = zigzag_dec(gz);
        let next_g = (pred as i64).saturating_add(resid);
        if next_g < MIN_MGDL as i64 || next_g > MAX_MGDL as i64 {
            return Err(malformed("decoded glucose value out of range 20..600"));
        }

        let g_i32 = next_g as i32;
        rec.times.push(mem, next_t as u32)?;
        rec.values.push(mem, g_i32 as u16)?;

        prev_abs_delta = (g_i32 - prev_g).abs();
        prev2_g = prev_g;
        prev_g = g_i32;
        prev_t = next_t;
    }

    // Strict CODEC-ABI v0.1 canonicality check: re-encoding must yield identical bytes.
    let reenc = encode_record(mem, &rec)?;
    if reenc != inp {
        return Err(malformed("non-canonical encoding"));
    }

    Ok(rec)
}
