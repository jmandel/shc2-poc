//! Lossless predictive + 5-context adaptive range coder for CGM histories,
//! with shared `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`) string pool.
//! Wire format: `[MAGIC (1B)][strpool section][structured header + range-coded body]`.
//! 100% canonical: every accepted byte string re-encodes identically.

use crate::model::*;
use crate::rc::*;
use crate::util::*;
use shc2_codec_kit::{
    base64url_decode_32, base64url_encode_32, read_pool_section, write_pool_section, PoolProfile,
    StrPoolReader, StrPoolWriter,
};

const MAGIC_FORMAT: u8 = 0x01;
const MAX_STR_POOL_BYTES: usize = 2048;

const FLAG_SECOND_PREC: u8 = 0x01;
const FLAG_PRED_DAMPED2: u8 = 0x02;
const FLAG_HAS_PATIENT: u8 = 0x04;
const FLAG_HAS_DEVICE: u8 = 0x08;
const FLAG_ALL_NOMINAL_DT: u8 = 0x10;
const FLAG_HAS_SHLINK: u8 = 0x20;
const FLAG_HAS_BUNDLE_META: u8 = 0x40;
const FLAG_SUMMARY_ONLY: u8 = 0x80;

const BMFLAG_ID: u8 = 0x01;
const BMFLAG_ID_SYS: u8 = 0x02;
const BMFLAG_TIMESTAMP: u8 = 0x04;
const BMFLAG_RESERVED_MASK: u8 = 0xF8;

const SHL_FLAG_EXP: u8 = 0x01;
const SHL_FLAG_FLAG: u8 = 0x02;
const SHL_FLAG_LABEL: u8 = 0x04;
const SHL_FLAG_RAW_KEY32: u8 = 0x08;
const SHL_FLAG_HTTPS: u8 = 0x10;
const SHL_FLAG_KIND_SHIFT: u8 = 5;
const SHL_FLAG_KIND_MASK: u8 = 0x60;
const SHL_FLAG_RESERVED: u8 = 0x80;

const PFLAG_FAMILY: u16 = 0x0001;
const PFLAG_GIVEN_SHIFT: u16 = 1;
const PFLAG_GIVEN_MASK: u16 = 0x0007; // 3 bits -> 0..=4
const PFLAG_BIRTHDATE: u16 = 0x0010;
const PFLAG_GENDER_SHIFT: u16 = 5;
const PFLAG_GENDER_MASK: u16 = 0x0007; // 3 bits -> 0..=4
const PFLAG_ID: u16 = 0x0100;
const PFLAG_ID_SYS: u16 = 0x0200;
const PFLAG_RESERVED_MASK: u16 = 0xFC00;

const DFLAG_SERIAL: u8 = 0x01;
const DFLAG_ID_SYS: u8 = 0x02;
const DFLAG_MANUFACTURER: u8 = 0x04;
const DFLAG_MODEL: u8 = 0x08;
const DFLAG_UDI_DI: u8 = 0x10;
const DFLAG_UDI_HRF: u8 = 0x20;
const DFLAG_RESERVED_MASK: u8 = 0xC0;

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

fn write_uleb64<M: Mem>(mem: &mut M, b: &mut Buf, mut v: u64) -> R<()> {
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

/// Write the structured header into `b` while pushing all free-text strings into `str_pool`.
fn write_structured_header<M: Mem>(
    mem: &mut M,
    b: &mut Buf,
    str_pool: &mut StrPoolWriter,
    rec: &Record,
    damped2: bool,
    all_nominal: bool,
) -> R<()> {
    let has_bundle_meta = rec.has_bundle_meta();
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
    if rec.shlink.is_some() {
        flags |= FLAG_HAS_SHLINK;
    }
    if has_bundle_meta {
        flags |= FLAG_HAS_BUNDLE_META;
    }
    if rec.summary_only.is_some() {
        flags |= FLAG_SUMMARY_ONLY;
    }
    b.byte(mem, flags)?;
    let off_enc = (rec.utc_offset_min + 720) as u16;
    if let Some(es) = rec.summary_only {
        write_u16_le(mem, b, off_enc)?;
        write_u32_le(mem, b, es.start_tick)?;
        write_u32_le(mem, b, es.end_tick)?;
        write_u16_le(mem, b, es.mean_tenths)?;
        write_u16_le(mem, b, es.very_low_tenths)?;
        write_u16_le(mem, b, es.low_tenths)?;
        write_u16_le(mem, b, es.target_tenths)?;
        write_u16_le(mem, b, es.high_tenths)?;
        write_u16_le(mem, b, es.very_high_tenths)?;
        write_u16_le(mem, b, es.gmi_tenths)?;
        write_u16_le(mem, b, es.cv_tenths)?;
        write_u16_le(mem, b, es.days_of_wear)?;
        write_u16_le(mem, b, es.active_tenths)?;
    } else {
        b.byte(mem, rec.nominal_interval_min)?;
        write_u16_le(mem, b, off_enc)?;
        write_uleb(mem, b, rec.values.n as u32)?;
        write_u32_le(mem, b, rec.times.get(0))?;
        write_u16_le(mem, b, rec.values.get(0))?;
    }

    if has_bundle_meta {
        let mut bm = 0u8;
        if !rec.bundle_id_val.is_empty() {
            bm |= BMFLAG_ID;
            if !rec.bundle_id_sys.is_empty() {
                bm |= BMFLAG_ID_SYS;
                str_pool.push(rec.bundle_id_sys)?;
            }
            str_pool.push(rec.bundle_id_val)?;
        }
        if !rec.bundle_timestamp.is_empty() {
            bm |= BMFLAG_TIMESTAMP;
            str_pool.push(rec.bundle_timestamp)?;
        }
        b.byte(mem, bm)?;
    }

    if rec.has_patient {
        let mut pf: u16 = ((rec.pat_ngiven as u16) & PFLAG_GIVEN_MASK) << PFLAG_GIVEN_SHIFT;
        if !rec.pat_family.is_empty() {
            pf |= PFLAG_FAMILY;
        }
        if rec.pat_birth_day != BIRTH_DATE_NONE {
            pf |= PFLAG_BIRTHDATE;
        }
        pf |= ((rec.pat_gender as u16) & PFLAG_GENDER_MASK) << PFLAG_GENDER_SHIFT;
        if !rec.pat_id_val.is_empty() {
            pf |= PFLAG_ID;
            if !rec.pat_id_sys.is_empty() {
                pf |= PFLAG_ID_SYS;
                str_pool.push(rec.pat_id_sys)?;
            }
            str_pool.push(rec.pat_id_val)?;
        }
        if !rec.pat_family.is_empty() {
            str_pool.push(rec.pat_family)?;
        }
        for k in 0..rec.pat_ngiven {
            let g = at(&rec.pat_given, k);
            str_pool.push(g)?;
        }
        write_u16_le(mem, b, pf)?;
        if rec.pat_birth_day != BIRTH_DATE_NONE {
            write_u24_le(mem, b, rec.pat_birth_day)?;
        }
    }

    if rec.has_device {
        let mut df = 0u8;
        if !rec.dev_serial.is_empty() {
            df |= DFLAG_SERIAL;
        }
        if !rec.dev_id_sys.is_empty() {
            df |= DFLAG_ID_SYS;
            str_pool.push(rec.dev_id_sys)?;
        }
        str_pool.push(rec.dev_id_val)?;
        if !rec.dev_udi_di.is_empty() {
            df |= DFLAG_UDI_DI;
            str_pool.push(rec.dev_udi_di)?;
        }
        if !rec.dev_udi_hrf.is_empty() {
            df |= DFLAG_UDI_HRF;
            str_pool.push(rec.dev_udi_hrf)?;
        }
        if !rec.dev_manufacturer.is_empty() {
            df |= DFLAG_MANUFACTURER;
            str_pool.push(rec.dev_manufacturer)?;
        }
        if !rec.dev_serial.is_empty() {
            str_pool.push(rec.dev_serial)?;
        }
        if !rec.dev_model.is_empty() {
            df |= DFLAG_MODEL;
            str_pool.push(rec.dev_model)?;
        }
        str_pool.push(rec.dev_name)?;
        b.byte(mem, df)?;
    }

    if let Some(shl) = rec.shlink {
        write_shlink(mem, b, str_pool, &shl)?;
    }

    Ok(())
}

fn write_shlink<M: Mem>(
    mem: &mut M,
    b: &mut Buf,
    str_pool: &mut StrPoolWriter,
    shl: &ShLink,
) -> R<()> {
    if !valid_text(shl.url, MAX_SHL_URL) || !valid_text(shl.key, MAX_SHL_KEY) {
        return Err(malformed("invalid shlink url or key"));
    }
    let is_https = shl.url.len() > 8 && shl.url.get(..8) == Some(b"https://");
    let url_rest = if is_https {
        shl.url.get(8..).unwrap_or(b"")
    } else {
        shl.url
    };
    let raw_key = base64url_decode_32(shl.key).ok();

    let mut sflags = 0u8;
    if let Some(exp) = shl.exp {
        if exp > MAX_SAFE_INT {
            return Err(malformed("shlink.exp out of range"));
        }
        sflags |= SHL_FLAG_EXP;
    }
    let mut custom_flag: Option<&[u8]> = None;
    if let Some(fl) = shl.flag {
        if !valid_text(fl, MAX_SHL_FLAG) {
            return Err(malformed("invalid shlink.flag"));
        }
        sflags |= SHL_FLAG_FLAG;
        let kind: u8 = match fl {
            b"L" => 0,
            b"P" => 1,
            b"LP" => 2,
            _ => {
                custom_flag = Some(fl);
                3
            }
        };
        sflags |= kind << SHL_FLAG_KIND_SHIFT;
    }
    if let Some(lbl) = shl.label {
        if !valid_text(lbl, MAX_SHL_LABEL) {
            return Err(malformed("invalid shlink.label"));
        }
        sflags |= SHL_FLAG_LABEL;
    }
    if raw_key.is_some() {
        sflags |= SHL_FLAG_RAW_KEY32;
    }
    if is_https {
        sflags |= SHL_FLAG_HTTPS;
    }

    b.byte(mem, sflags)?;
    str_pool.push(url_rest)?;

    // Random 32-byte key (or fallback key) ALWAYS stays outside the string pool.
    if let Some(rk) = raw_key {
        b.s(mem, &rk)?;
    } else {
        b.byte(mem, shl.key.len() as u8)?;
        b.s(mem, shl.key)?;
    }
    if let Some(exp) = shl.exp {
        write_uleb64(mem, b, exp)?;
    }
    if let Some(fl) = custom_flag {
        str_pool.push(fl)?;
    }
    if let Some(lbl) = shl.label {
        str_pool.push(lbl)?;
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
    if rec.summary_only.is_some() {
        if rec.values.n != 0 {
            return Err(malformed("summary-only record must not carry readings"));
        }
        let pool_raw = alloc::<M, u8>(mem, MAX_STR_POOL_BYTES)?;
        let mut str_pool = StrPoolWriter::new(pool_raw);
        let mut struct_hdr = Buf::new(mem, 128)?;
        write_structured_header(mem, &mut struct_hdr, &mut str_pool, rec, false, false)?;

        let scratch_len = PoolProfile::Deflate8k.encode_scratch_bytes(MAX_STR_POOL_BYTES);
        let scratch = alloc::<M, u8>(mem, scratch_len)?;
        let pool_sec_cap = 11usize.saturating_add(str_pool.len());
        let pool_sec_buf = alloc::<M, u8>(mem, pool_sec_cap)?;
        let pool_sec_len = write_pool_section(
            pool_sec_buf,
            &str_pool,
            PoolProfile::Deflate8k,
            scratch,
        )?;
        let pool_sec = pool_sec_buf.get(..pool_sec_len).unwrap_or(&[]);

        let total = 1usize
            .saturating_add(pool_sec_len)
            .saturating_add(struct_hdr.n);
        if total > MAX_CARD {
            return Err(limit("encoded card exceeds 4096 bytes"));
        }
        let mut out = Buf::new(mem, total)?;
        out.byte(mem, MAGIC_FORMAT)?;
        out.s(mem, pool_sec)?;
        out.s(mem, struct_hdr.as_slice())?;
        return Ok(out.into_slice());
    }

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

    // Build structured header + string pool ONCE (damped2 only flips bit 1 of structured byte 0).
    let pool_raw = alloc::<M, u8>(mem, MAX_STR_POOL_BYTES)?;
    let mut str_pool = StrPoolWriter::new(pool_raw);
    let mut struct_hdr = Buf::new(mem, 128)?;
    write_structured_header(mem, &mut struct_hdr, &mut str_pool, rec, false, all_nominal)?;

    let scratch_len = PoolProfile::Deflate8k.encode_scratch_bytes(MAX_STR_POOL_BYTES);
    let scratch = alloc::<M, u8>(mem, scratch_len)?;
    let pool_sec_cap = 11usize.saturating_add(str_pool.len());
    let pool_sec_buf = alloc::<M, u8>(mem, pool_sec_cap)?;
    let pool_sec_len = write_pool_section(
        pool_sec_buf,
        &str_pool,
        PoolProfile::Deflate8k,
        scratch,
    )?;
    let pool_sec = pool_sec_buf.get(..pool_sec_len).unwrap_or(&[]);

    let hdr_len = 1usize
        .saturating_add(pool_sec_len)
        .saturating_add(struct_hdr.n);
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

    if chosen_damped2 {
        let cur = at(struct_hdr.b, 0);
        put(struct_hdr.b, 0, cur | FLAG_PRED_DAMPED2);
    }

    let total = hdr_len.saturating_add(chosen_body.len());
    if total > MAX_CARD {
        return Err(limit("encoded card exceeds 4096 bytes"));
    }
    let mut out = Buf::new(mem, total)?;
    out.byte(mem, MAGIC_FORMAT)?;
    out.s(mem, pool_sec)?;
    out.s(mem, struct_hdr.as_slice())?;
    out.s(mem, chosen_body)?;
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
    fn uleb64(&mut self) -> R<u64> {
        let mut val = 0u64;
        let mut shift = 0u32;
        let mut nbytes = 0u32;
        loop {
            let byte = self.u8()?;
            nbytes += 1;
            if nbytes > 8 {
                return Err(malformed("varint exceeds safe integer range"));
            }
            val |= ((byte & 0x7F) as u64) << shift;
            if (byte & 0x80) == 0 {
                if nbytes > 1 && byte == 0 {
                    return Err(malformed("non-canonical varint"));
                }
                if val > MAX_SAFE_INT {
                    return Err(malformed("varint exceeds JS safe integer"));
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

fn read_pool_text<M: Mem>(
    mem: &mut M,
    str_pool: &mut StrPoolReader<'_>,
    max_len: usize,
    err_msg: &'static str,
) -> R<&'static [u8]> {
    let s = str_pool.next()?;
    if !valid_text(s, max_len) {
        return Err(malformed(err_msg));
    }
    copy_to_arena(mem, s)
}

fn read_shlink<M: Mem>(
    mem: &mut M,
    r: &mut Reader<'_>,
    str_pool: &mut StrPoolReader<'_>,
) -> R<ShLink> {
    let sflags = r.u8()?;
    if (sflags & SHL_FLAG_RESERVED) != 0 {
        return Err(malformed("reserved shlink flags set"));
    }
    if (sflags & SHL_FLAG_FLAG) == 0 && (sflags & SHL_FLAG_KIND_MASK) != 0 {
        return Err(malformed("non-canonical shlink flag kind bits set"));
    }
    let is_https = (sflags & SHL_FLAG_HTTPS) != 0;
    let max_rest = if is_https { MAX_SHL_URL - 8 } else { MAX_SHL_URL };
    let url_rest = str_pool.next()?;
    if !valid_text(url_rest, max_rest) {
        return Err(malformed("invalid shlink url"));
    }
    let url = if is_https {
        let mut ub = Buf::new(mem, url_rest.len() + 8)?;
        ub.s(mem, b"https://")?;
        ub.s(mem, url_rest)?;
        ub.into_slice()
    } else {
        if url_rest.len() > 8 && url_rest.get(..8) == Some(b"https://") {
            return Err(malformed("non-canonical https shlink url"));
        }
        copy_to_arena(mem, url_rest)?
    };

    let key = if (sflags & SHL_FLAG_RAW_KEY32) != 0 {
        let kslice = r.slice(32)?;
        let mut raw = [0u8; 32];
        for k in 0..32 {
            put(&mut raw, k, at(kslice, k));
        }
        let b64 = base64url_encode_32(&raw);
        copy_to_arena(mem, &b64)?
    } else {
        let klen = r.u8()? as usize;
        let ks = r.slice(klen)?;
        if !valid_text(ks, MAX_SHL_KEY) {
            return Err(malformed("invalid shlink key"));
        }
        if base64url_decode_32(ks).is_ok() {
            return Err(malformed("non-canonical shlink key"));
        }
        copy_to_arena(mem, ks)?
    };

    let exp = if (sflags & SHL_FLAG_EXP) != 0 {
        Some(r.uleb64()?)
    } else {
        None
    };
    let flag = if (sflags & SHL_FLAG_FLAG) != 0 {
        match (sflags & SHL_FLAG_KIND_MASK) >> SHL_FLAG_KIND_SHIFT {
            0 => Some(b"L" as &'static [u8]),
            1 => Some(b"P" as &'static [u8]),
            2 => Some(b"LP" as &'static [u8]),
            _ => {
                let fl = read_pool_text(mem, str_pool, MAX_SHL_FLAG, "invalid shlink flag")?;
                if fl == b"L" || fl == b"P" || fl == b"LP" {
                    return Err(malformed("non-canonical custom shlink flag"));
                }
                Some(fl)
            }
        }
    } else {
        None
    };
    let label = if (sflags & SHL_FLAG_LABEL) != 0 {
        Some(read_pool_text(mem, str_pool, MAX_SHL_LABEL, "invalid shlink label")?)
    } else {
        None
    };

    Ok(ShLink {
        url,
        key,
        exp,
        flag,
        label,
    })
}

pub fn decode_record<M: Mem>(mem: &mut M, inp: &'static [u8]) -> R<Record> {
    if inp.is_empty() {
        return Err(malformed("empty input"));
    }
    if inp.len() > MAX_CARD {
        return Err(limit("input exceeds 4096 bytes"));
    }

    let ver = at(inp, 0);
    if ver == 0 || ver >= 0x80 {
        return Err(malformed("invalid magic/version byte"));
    }
    if ver != MAGIC_FORMAT {
        return Err(unsupported("unsupported cgm-agp format version"));
    }

    let pool_out = alloc::<M, u8>(mem, MAX_STR_POOL_BYTES)?;
    let scratch = alloc::<M, u8>(mem, PoolProfile::Deflate8k.decode_scratch_bytes())?;
    let (mut str_pool, rest) = read_pool_section(
        inp.get(1..).unwrap_or(&[]),
        PoolProfile::Deflate8k,
        pool_out,
        scratch,
    )?;

    let mut r = Reader::new(rest);
    let flags = r.u8()?;
    let second_prec = (flags & FLAG_SECOND_PREC) != 0;
    let damped2 = (flags & FLAG_PRED_DAMPED2) != 0;
    let has_patient = (flags & FLAG_HAS_PATIENT) != 0;
    let has_device = (flags & FLAG_HAS_DEVICE) != 0;
    let all_nominal = (flags & FLAG_ALL_NOMINAL_DT) != 0;
    let has_shlink = (flags & FLAG_HAS_SHLINK) != 0;
    let has_bundle_meta = (flags & FLAG_HAS_BUNDLE_META) != 0;
    let summary_only = (flags & FLAG_SUMMARY_ONLY) != 0;

    let max_t = if second_prec {
        MAX_SECOND_1970
    } else {
        MAX_MINUTE_1970
    };

    let mut rec = Record::empty();
    rec.has_patient = has_patient;
    rec.has_device = has_device;
    rec.second_prec = second_prec;

    let mut count = 0usize;
    let mut t0 = 0u32;
    let mut g0 = 0u16;

    if summary_only {
        if damped2 || all_nominal {
            return Err(malformed("predictor/nominal flags invalid in summary-only mode"));
        }
        let off_enc = r.u16_le()?;
        if off_enc > 1560 {
            return Err(malformed("utcOffset out of range"));
        }
        rec.utc_offset_min = (off_enc as i16) - 720;

        let start_tick = r.u32_le()?;
        let end_tick = r.u32_le()?;
        if start_tick > max_t || end_tick > max_t || end_tick < start_tick {
            return Err(malformed("summary effectivePeriod out of range"));
        }
        if second_prec && (start_tick % 60 == 0) && (end_tick % 60 == 0) {
            return Err(malformed("non-canonical second precision when summary endpoints have :00 seconds"));
        }
        let mean_tenths = r.u16_le()?;
        let very_low_tenths = r.u16_le()?;
        let low_tenths = r.u16_le()?;
        let target_tenths = r.u16_le()?;
        let high_tenths = r.u16_le()?;
        let very_high_tenths = r.u16_le()?;
        let gmi_tenths = r.u16_le()?;
        let cv_tenths = r.u16_le()?;
        let days_of_wear = r.u16_le()?;
        let active_tenths = r.u16_le()?;

        if mean_tenths < MIN_MEAN_TENTHS
            || mean_tenths > MAX_MEAN_TENTHS
            || very_low_tenths > MAX_PCT_TENTHS
            || low_tenths > MAX_PCT_TENTHS
            || target_tenths > MAX_PCT_TENTHS
            || high_tenths > MAX_PCT_TENTHS
            || very_high_tenths > MAX_PCT_TENTHS
            || gmi_tenths > MAX_PCT_TENTHS
            || cv_tenths > MAX_CV_TENTHS
            || days_of_wear > MAX_DAYS_OF_WEAR
            || active_tenths > MAX_PCT_TENTHS
        {
            return Err(malformed("summary-only metric value out of bounds"));
        }
        rec.summary_only = Some(ExplicitSummary {
            start_tick,
            end_tick,
            mean_tenths,
            very_low_tenths,
            low_tenths,
            target_tenths,
            high_tenths,
            very_high_tenths,
            gmi_tenths,
            cv_tenths,
            days_of_wear,
            active_tenths,
        });
    } else {
        let nominal_interval_min = r.u8()?;
        if nominal_interval_min < MIN_INTERVAL_MIN || nominal_interval_min > MAX_INTERVAL_MIN {
            return Err(malformed("nominalIntervalMin out of range"));
        }

        let off_enc = r.u16_le()?;
        if off_enc > 1560 {
            return Err(malformed("utcOffset out of range"));
        }
        rec.utc_offset_min = (off_enc as i16) - 720;
        rec.nominal_interval_min = nominal_interval_min;

        count = r.uleb()? as usize;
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

        t0 = r.u32_le()?;
        if t0 > max_t {
            return Err(malformed("initial timestamp out of range"));
        }
        g0 = r.u16_le()?;
        if g0 < MIN_MGDL || g0 > MAX_MGDL {
            return Err(malformed("initial glucose value out of range"));
        }
    }

    if has_bundle_meta {
        let bm = r.u8()?;
        if (bm & BMFLAG_RESERVED_MASK) != 0 {
            return Err(malformed("reserved bundle metadata flags set"));
        }
        let has_id = (bm & BMFLAG_ID) != 0;
        let has_id_sys = (bm & BMFLAG_ID_SYS) != 0;
        let has_ts = (bm & BMFLAG_TIMESTAMP) != 0;
        if (!has_id && !has_ts) || (has_id_sys && !has_id) {
            return Err(malformed("invalid bundle metadata flags"));
        }
        if has_id {
            if has_id_sys {
                rec.bundle_id_sys =
                    read_pool_text(mem, &mut str_pool, MAX_ID_LEN, "invalid identifier.system")?;
            }
            rec.bundle_id_val =
                read_pool_text(mem, &mut str_pool, MAX_ID_LEN, "invalid identifier.value")?;
        }
        if has_ts {
            let ts = read_pool_text(mem, &mut str_pool, MAX_TIMESTAMP_LEN, "invalid timestamp")?;
            if !is_valid_fhir_instant(ts) {
                return Err(malformed("invalid decoded FHIR instant"));
            }
            rec.bundle_timestamp = ts;
        }
    }

    if has_patient {
        let pf = r.u16_le()?;
        if (pf & PFLAG_RESERVED_MASK) != 0 {
            return Err(malformed("reserved patient flags set"));
        }
        let has_fam = (pf & PFLAG_FAMILY) != 0;
        let ngiven = ((pf >> PFLAG_GIVEN_SHIFT) & PFLAG_GIVEN_MASK) as usize;
        let has_bd = (pf & PFLAG_BIRTHDATE) != 0;
        let gender = ((pf >> PFLAG_GENDER_SHIFT) & PFLAG_GENDER_MASK) as u8;
        let has_id = (pf & PFLAG_ID) != 0;
        let has_id_sys = (pf & PFLAG_ID_SYS) != 0;
        if ngiven > MAX_GIVEN
            || gender > GENDER_UNKNOWN
            || (has_id_sys && !has_id)
            || (!has_fam && ngiven == 0 && !has_bd && gender == GENDER_NONE && !has_id)
        {
            return Err(malformed("invalid patient flags"));
        }
        rec.pat_gender = gender;
        if has_id {
            if has_id_sys {
                rec.pat_id_sys = read_pool_text(
                    mem,
                    &mut str_pool,
                    MAX_ID_LEN,
                    "invalid patient.identifier.system",
                )?;
            }
            rec.pat_id_val = read_pool_text(
                mem,
                &mut str_pool,
                MAX_ID_LEN,
                "invalid patient.identifier.value",
            )?;
        }
        if has_fam {
            rec.pat_family =
                read_pool_text(mem, &mut str_pool, MAX_NAME_LEN, "invalid patient.name.family")?;
        }
        rec.pat_ngiven = ngiven;
        for k in 0..ngiven {
            let g =
                read_pool_text(mem, &mut str_pool, MAX_NAME_LEN, "invalid patient.name.given")?;
            put(&mut rec.pat_given, k, g);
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
        if (df & DFLAG_ID_SYS) != 0 {
            rec.dev_id_sys = read_pool_text(
                mem,
                &mut str_pool,
                MAX_ID_LEN,
                "invalid device.identifier.system",
            )?;
        }
        rec.dev_id_val = read_pool_text(
            mem,
            &mut str_pool,
            MAX_ID_LEN,
            "invalid device.identifier.value",
        )?;
        if (df & DFLAG_UDI_DI) != 0 {
            rec.dev_udi_di = read_pool_text(
                mem,
                &mut str_pool,
                MAX_UDI_LEN,
                "invalid device.udiCarrier.deviceIdentifier",
            )?;
        }
        if (df & DFLAG_UDI_HRF) != 0 {
            rec.dev_udi_hrf = read_pool_text(
                mem,
                &mut str_pool,
                MAX_UDI_LEN,
                "invalid device.udiCarrier.carrierHRF",
            )?;
        }
        if (df & DFLAG_MANUFACTURER) != 0 {
            rec.dev_manufacturer = read_pool_text(
                mem,
                &mut str_pool,
                MAX_DEVICE_META_LEN,
                "invalid device.manufacturer",
            )?;
        }
        if (df & DFLAG_SERIAL) != 0 {
            rec.dev_serial = read_pool_text(
                mem,
                &mut str_pool,
                MAX_DEVICE_META_LEN,
                "invalid device.serialNumber",
            )?;
        }
        if (df & DFLAG_MODEL) != 0 {
            rec.dev_model = read_pool_text(
                mem,
                &mut str_pool,
                MAX_DEVICE_META_LEN,
                "invalid device.modelNumber",
            )?;
        }
        rec.dev_name = read_pool_text(
            mem,
            &mut str_pool,
            MAX_DEVICE_NAME_LEN,
            "invalid device.deviceName.name",
        )?;
    }

    if has_shlink {
        rec.shlink = Some(read_shlink(mem, &mut r, &mut str_pool)?);
    }

    str_pool.finish()?;

    if summary_only {
        if !r.rest().is_empty() {
            return Err(malformed("trailing bytes after summary-only payload"));
        }
        let reenc = encode_record(mem, &rec)?;
        if reenc != inp {
            return Err(malformed("non-canonical encoding"));
        }
        return Ok(rec);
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
    } else {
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
    }

    // Enforce canonical second_prec and inferred nominal_interval_min so
    // `shc_encode(shc_decode(wire)) === wire` holds bit-for-bit on every accepted payload.
    if rec.second_prec {
        let mut has_nonzero_sec = false;
        for i in 0..rec.times.n {
            if rec.times.get(i) % 60 != 0 {
                has_nonzero_sec = true;
                break;
            }
        }
        if !has_nonzero_sec {
            return Err(malformed("non-canonical second precision when all readings have :00 seconds"));
        }
    }
    if rec.nominal_interval_min != infer_nominal_interval_min(&rec.times, rec.second_prec) {
        return Err(malformed("non-canonical nominalIntervalMin"));
    }

    // Strict CODEC-ABI canonicality check: re-encoding must yield identical bytes.
    let reenc = encode_record(mem, &rec)?;
    if reenc != inp {
        return Err(malformed("non-canonical encoding"));
    }

    Ok(rec)
}
