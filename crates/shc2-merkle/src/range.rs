//! Unified 32-bit carryless range coder (`RangeEncoder` / `RangeDecoder`), symmetric `Wire`,
//! `BitModel`, `HierKt`, `AdaptiveModel`, and `IntModel` (`SPEC.md` §5).

use crate::{Error, Result};
use std::collections::BTreeMap;

const TOP: u32 = 1 << 24;
const BOT: u32 = 1 << 16;

#[cfg(feature = "encode")]
#[derive(Clone, Debug)]
pub struct RangeEncoder { low: u32, range: u32, out: Vec<u8>, pub(crate) ledger: Option<Box<crate::cost::Ledger>> }

#[cfg(feature = "encode")]
impl Default for RangeEncoder { fn default() -> Self { Self::new() } }

#[cfg(feature = "encode")]
impl RangeEncoder {
    pub fn new() -> Self { Self { low: 0, range: u32::MAX, out: Vec::with_capacity(512), ledger: None } }

    #[inline]
    fn renorm(&mut self) {
        while (self.low ^ self.low.wrapping_add(self.range)) < TOP
            || (self.range < BOT && { self.range = self.low.wrapping_neg() & (BOT - 1); true })
        {
            self.out.push((self.low >> 24) as u8);
            self.range <<= 8;
            self.low <<= 8;
        }
    }

    #[inline]
    pub fn enc_bit(&mut self, bit: bool, p0: u16) {
        if let Some(l) = &mut self.ledger {
            let p = f64::from(p0.max(1)) / 65536.0;
            l.charge(if bit { 1.0 - p } else { p });
        }
        let mid = ((self.range as u64 * (p0 as u32).clamp(1, 65535) as u64) >> 16) as u32;
        if !bit { self.range = mid; } else { self.low = self.low.wrapping_add(mid); self.range = self.range.wrapping_sub(mid); }
        self.renorm();
    }

    #[inline]
    pub fn enc_freq(&mut self, cum: u32, freq: u32, total: u32) {
        if let Some(l) = &mut self.ledger { l.charge(f64::from(freq) / f64::from(total)); }
        let step = self.range / total;
        self.low = self.low.wrapping_add(step * cum);
        self.range = step * freq;
        self.renorm();
    }

    pub fn enc_uniform(&mut self, val: u32, limit: u32) {
        if limit <= 1 { return; }
        if limit <= 65535 { self.enc_freq(val, 1, limit); return; }
        let hi_lim = ((limit - 1) >> 16) + 1;
        let hi = val >> 16;
        self.enc_uniform(hi, hi_lim);
        let lo_lim = if hi + 1 == hi_lim { let r = limit & 0xFFFF; if r == 0 { 65536 } else { r } } else { 65536 };
        if lo_lim == 65536 {
            self.enc_freq((val >> 8) & 0xFF, 1, 256);
            self.enc_freq(val & 0xFF, 1, 256);
        } else {
            self.enc_freq(val & 0xFFFF, 1, lo_lim);
        }
    }

    #[inline]
    pub fn byte_len(&self) -> usize { self.out.len() }

    pub fn finish(mut self) -> Vec<u8> {
        for _ in 0..4 { self.out.push((self.low >> 24) as u8); self.low <<= 8; }
        self.out
    }
}

#[derive(Clone, Debug)]
pub struct RangeDecoder<'a> { buf: &'a [u8], pos: usize, low: u32, range: u32, code: u32, overrun: bool }

impl<'a> RangeDecoder<'a> {
    pub fn new(buf: &'a [u8]) -> Result<Self> {
        if buf.len() < 4 { return Err(Error::Format("range stream < 4 bytes".into())); }
        Ok(Self { buf, pos: 4, low: 0, range: u32::MAX, code: u32::from_be_bytes(buf[..4].try_into().unwrap()), overrun: false })
    }

    #[inline]
    fn renorm(&mut self) {
        while (self.low ^ self.low.wrapping_add(self.range)) < TOP
            || (self.range < BOT && { self.range = self.low.wrapping_neg() & (BOT - 1); true })
        {
            let b = if self.pos < self.buf.len() { let x = self.buf[self.pos]; self.pos += 1; x } else { self.overrun = true; 0 };
            self.code = (self.code << 8) | b as u32;
            self.range <<= 8;
            self.low <<= 8;
        }
    }

    /// Whether decoding needed bytes past the end of the stream. The encoder's flush writes
    /// exactly the bytes the decoder reads, so a complete stream never overruns: an overrun means
    /// the stream was truncated.
    pub fn overran(&self) -> bool { self.overrun }

    /// The encoder writes the final low register as the last four bytes.
    pub fn finish(&self) -> Result<()> {
        if self.overran() { return Err(Error::Format("truncated card: the range-coded stream ended early".into())); }
        if self.pos != self.buf.len() || self.code != self.low {
            return Err(Error::Format("noncanonical range stream termination".into()));
        }
        Ok(())
    }

    #[inline]
    pub fn dec_bit(&mut self, p0: u16) -> bool {
        let mid = ((self.range as u64 * (p0 as u32).clamp(1, 65535) as u64) >> 16) as u32;
        let bit = self.code.wrapping_sub(self.low) >= mid;
        if !bit { self.range = mid; } else { self.low = self.low.wrapping_add(mid); self.range = self.range.wrapping_sub(mid); }
        self.renorm();
        bit
    }

    #[inline]
    pub fn dec_freq_target(&self, total: u32) -> (u32, u32) {
        let step = self.range / total;
        ((self.code.wrapping_sub(self.low) / step).min(total - 1), step)
    }

    #[inline]
    pub fn dec_freq_consume(&mut self, cum: u32, freq: u32, step: u32) {
        self.low = self.low.wrapping_add(step * cum);
        self.range = step * freq;
        self.renorm();
    }

    pub fn dec_uniform(&mut self, limit: u32) -> u32 {
        if limit <= 1 { return 0; }
        if limit <= 65535 {
            let (v, s) = self.dec_freq_target(limit);
            self.dec_freq_consume(v, 1, s);
            return v;
        }
        let hi_lim = ((limit - 1) >> 16) + 1;
        let hi = self.dec_uniform(hi_lim);
        let lo_lim = if hi + 1 == hi_lim { let r = limit & 0xFFFF; if r == 0 { 65536 } else { r } } else { 65536 };
        let lo = if lo_lim == 65536 { (self.dec_uniform(256) << 8) | self.dec_uniform(256) } else { self.dec_uniform(lo_lim) };
        (hi << 16) | lo
    }
}

/// Symmetric range coder handle eliminating encode/decode duplication & desync bugs.
/// In decoder-only builds (`not(feature = "encode")`), `is_enc()` is compile-time `false`,
/// allowing LLVM to dead-code-eliminate all encoder search / dry-run branches automatically.
pub enum Wire<'a, 'b> {
    #[cfg(feature = "encode")]
    Enc(&'a mut RangeEncoder),
    Dec(&'a mut RangeDecoder<'b>),
}

impl<'a, 'b> Wire<'a, 'b> {
    /// Encoding telemetry only. A decoder and local trial coders have no ledger.
    #[inline]
    pub(crate) fn trace<T>(&mut self, path: &str, kind: &'static str, f: impl FnOnce(&mut Self) -> T) -> T {
        #[cfg(feature = "encode")]
        if let Wire::Enc(e) = self {
            if let Some(l) = &mut e.ledger {
                let old = l.enter(path, kind);
                let value = f(self);
                if let Wire::Enc(e) = self { e.ledger.as_mut().unwrap().leave(old); }
                return value;
            }
        }
        let _ = (path, kind);
        f(self)
    }

    /// A truncated stream can otherwise keep predicting from zero padding.
    #[inline]
    pub(crate) fn check_input(&self) -> Result<()> {
        if matches!(self, Wire::Dec(d) if d.overran()) {
            return Err(Error::Format("truncated range stream".into()));
        }
        Ok(())
    }

    #[inline(always)]
    pub fn is_enc(&self) -> bool {
        #[cfg(feature = "encode")]
        { matches!(self, Wire::Enc(_)) }
        #[cfg(not(feature = "encode"))]
        { false }
    }
    #[inline] pub fn bit(&mut self, val: bool, p0: u16) -> bool {
        match self {
            #[cfg(feature = "encode")]
            Wire::Enc(e) => { e.enc_bit(val, p0); val }
            Wire::Dec(d) => { let _ = val; d.dec_bit(p0) }
        }
    }
    #[inline] pub fn uniform(&mut self, val: u32, lim: u32) -> u32 {
        match self {
            #[cfg(feature = "encode")]
            Wire::Enc(e) => { e.enc_uniform(val, lim); val }
            Wire::Dec(d) => { let _ = val; d.dec_uniform(lim) }
        }
    }
    #[inline] pub fn bm(&mut self, m: &mut BitModel, val: bool) -> bool {
        let b = self.bit(val, m.p0());
        m.update(b);
        b
    }
    #[inline] pub fn kt(&mut self, kt: &mut HierKt, ctx: u64, val: bool) -> bool {
        let b = self.bit(val, kt.blended_p0(ctx));
        kt.update(ctx, b);
        b
    }
    #[inline] pub fn sym(&mut self, am: &mut AdaptiveModel, val: usize) -> usize {
        match self {
            #[cfg(feature = "encode")]
            Wire::Enc(e) => { am.enc(e, val); val }
            Wire::Dec(d) => { let _ = val; am.dec(d) }
        }
    }
    #[inline] pub fn int(&mut self, im: &mut IntModel, val: i64, ctx: usize) -> i64 {
        match self {
            #[cfg(feature = "encode")]
            Wire::Enc(e) => { im.enc(e, val, ctx); val }
            Wire::Dec(d) => { let _ = val; im.dec(d, ctx) }
        }
    }
    #[inline] pub fn u64(&mut self, im: &mut IntModel, val: u64, ctx: usize) -> u64 {
        self.int(im, val as i64, ctx).max(0) as u64
    }
}

#[derive(Clone, Copy, Debug)]
pub struct BitModel { pub c0: u16, pub c1: u16 }

impl Default for BitModel { fn default() -> Self { Self { c0: 1, c1: 1 } } }

impl BitModel {
    pub fn from_counts(c0: u16, c1: u16) -> Self { Self { c0: c0.max(1), c1: c1.max(1) } }
    pub fn from_p0(p0: u16, strength: u16) -> Self {
        let s = strength.clamp(4, 512) as u32;
        let c0 = (((p0 as u32) * s + 32768) >> 16).clamp(1, s - 1) as u16;
        Self { c0, c1: (s as u16 - c0).max(1) }
    }
    #[inline] pub fn p0(&self) -> u16 { (((self.c0 as u32) << 16) / (self.c0 as u32 + self.c1 as u32)).clamp(1, 65535) as u16 }
    #[inline] pub fn update(&mut self, bit: bool) {
        if !bit { self.c0 = self.c0.saturating_add(2); } else { self.c1 = self.c1.saturating_add(2); }
        if self.c0 as u32 + self.c1 as u32 >= 4096 {
            self.c0 = self.c0.div_ceil(2).max(1);
            self.c1 = self.c1.div_ceil(2).max(1);
        }
    }
    #[cfg(feature = "encode")]
    #[inline] pub fn enc(&mut self, enc: &mut RangeEncoder, bit: bool) { enc.enc_bit(bit, self.p0()); self.update(bit); }
    #[inline] pub fn dec(&mut self, dec: &mut RangeDecoder<'_>) -> bool { let b = dec.dec_bit(self.p0()); self.update(b); b }
}

#[derive(Clone, Debug, Default)]
pub struct HierKt { pub global: BitModel, pub locals: BTreeMap<u64, BitModel> }

impl HierKt {
    pub fn new(global_seed: Option<BitModel>) -> Self { Self { global: global_seed.unwrap_or_default(), locals: BTreeMap::new() } }
    pub fn seed_local(&mut self, ctx: u64, model: BitModel) { self.locals.insert(ctx, model); }
    #[inline] pub fn blended_p0(&self, ctx: u64) -> u16 {
        let l = self.locals.get(&ctx).copied().unwrap_or(BitModel { c0: 0, c1: 0 });
        let (c0, c1) = (l.c0 as u32 * 3 + self.global.c0 as u32, l.c1 as u32 * 3 + self.global.c1 as u32);
        ((c0 << 16) / (c0 + c1).max(2)).clamp(1, 65535) as u16
    }
    #[inline] pub fn update(&mut self, ctx: u64, bit: bool) {
        self.global.update(bit);
        self.locals.entry(ctx).or_default().update(bit);
    }
    #[cfg(feature = "encode")]
    #[inline] pub fn enc(&mut self, enc: &mut RangeEncoder, ctx: u64, bit: bool) { enc.enc_bit(bit, self.blended_p0(ctx)); self.update(ctx, bit); }
    #[inline] pub fn dec(&mut self, dec: &mut RangeDecoder<'_>, ctx: u64) -> bool { let b = dec.dec_bit(self.blended_p0(ctx)); self.update(ctx, b); b }
}

#[derive(Clone, Debug)]
pub struct AdaptiveModel { freqs: Vec<u16>, total: u32, step: u16 }

impl AdaptiveModel {
    #[cfg(feature = "encode")]
    pub(crate) fn bits(&self, sym: usize) -> f64 {
        (self.total as f64 / self.freqs[sym] as f64).log2()
    }

    pub fn uniform(size: usize, step: u16) -> Self {
        let n = size.max(1);
        Self { freqs: vec![1; n], total: n as u32, step }
    }
    pub fn from_weights(weights: &[u16], step: u16) -> Self {
        // A positive count per symbol cannot be rescaled below the alphabet size.
        if weights.len() > 32768 { return Self::uniform(weights.len(), 0); }
        let freqs: Vec<u16> = if weights.is_empty() { vec![1] } else { weights.iter().map(|&w| w.max(1)).collect() };
        let total: u32 = freqs.iter().map(|&f| f as u32).sum();
        let mut m = Self { freqs, total, step };
        while m.total > 32768 { m.rescale(); }
        m
    }
    fn rescale(&mut self) {
        self.total = 0;
        for f in &mut self.freqs { *f = (*f).div_ceil(2).max(1); self.total += *f as u32; }
    }
    fn bump(&mut self, sym: usize) {
        if self.step > 0 {
            self.freqs[sym] = self.freqs[sym].saturating_add(self.step);
            self.total += self.step as u32;
            if self.total >= 65000 { self.rescale(); }
        }
    }
    #[cfg(feature = "encode")]
    pub fn enc(&mut self, enc: &mut RangeEncoder, sym: usize) {
        if self.freqs.len() <= 1 { return; }
        if self.freqs.len() > 32768 { return enc.enc_uniform(sym as u32, self.freqs.len() as u32); }
        let cum: u32 = self.freqs[..sym].iter().map(|&f| f as u32).sum();
        enc.enc_freq(cum, self.freqs[sym] as u32, self.total);
        self.bump(sym);
    }
    pub fn dec(&mut self, dec: &mut RangeDecoder<'_>) -> usize {
        if self.freqs.len() <= 1 { return 0; }
        if self.freqs.len() > 32768 { return dec.dec_uniform(self.freqs.len() as u32) as usize; }
        let (target, step) = dec.dec_freq_target(self.total);
        let (mut cum, mut sym) = (0u32, self.freqs.len() - 1);
        for (i, &f) in self.freqs.iter().enumerate() {
            if target < cum + f as u32 { sym = i; break; }
            cum += f as u32;
        }
        dec.dec_freq_consume(cum, self.freqs[sym] as u32, step);
        self.bump(sym);
        sym
    }
}

#[derive(Clone, Debug)]
pub struct IntModel { nz: [BitModel; 4], sign: [BitModel; 4], bitlen: AdaptiveModel, m1: [BitModel; 64], m2: [BitModel; 128] }

impl Default for IntModel { fn default() -> Self { Self::new() } }

impl IntModel {
    pub fn new() -> Self {
        Self { nz: [BitModel::default(); 4], sign: [BitModel::default(); 4], bitlen: AdaptiveModel::uniform(65, 8), m1: [BitModel::default(); 64], m2: [BitModel::default(); 128] }
    }
    #[cfg(feature = "encode")]
    pub fn enc(&mut self, enc: &mut RangeEncoder, val: i64, ctx: usize) {
        let c = ctx & 3;
        if val == 0 { self.nz[c].enc(enc, false); return; }
        self.nz[c].enc(enc, true);
        self.sign[c].enc(enc, val < 0);
        let mag = val.unsigned_abs() - 1;
        let bl = (64 - mag.leading_zeros()) as usize;
        self.bitlen.enc(enc, bl);
        if bl >= 2 {
            let b1 = ((mag >> (bl - 2)) & 1) != 0;
            self.m1[bl.min(63)].enc(enc, b1);
            if bl >= 3 {
                let b2 = ((mag >> (bl - 3)) & 1) != 0;
                self.m2[(bl.min(63) << 1) | b1 as usize].enc(enc, b2);
                for shift in (0..bl - 3).rev() { enc.enc_bit(((mag >> shift) & 1) != 0, 32768); }
            }
        }
    }
    pub fn dec(&mut self, dec: &mut RangeDecoder<'_>, ctx: usize) -> i64 {
        let c = ctx & 3;
        if !self.nz[c].dec(dec) { return 0; }
        let neg = self.sign[c].dec(dec);
        let bl = self.bitlen.dec(dec);
        let mag: u64 = match bl {
            0 => 0,
            1 => 1,
            _ => {
                let mut m = 1u64 << (bl - 1);
                let b1 = self.m1[bl.min(63)].dec(dec);
                if b1 { m |= 1u64 << (bl - 2); }
                if bl >= 3 {
                    if self.m2[(bl.min(63) << 1) | b1 as usize].dec(dec) { m |= 1u64 << (bl - 3); }
                    for shift in (0..bl - 3).rev() { if dec.dec_bit(32768) { m |= 1u64 << shift; } }
                }
                m
            }
        };
        let v = mag.wrapping_add(1) as i64;
        if neg { v.wrapping_neg() } else { v }
    }
}

pub fn ctx_hash(s: &str) -> u64 {
    let mut h = 0xcbf29ce484222325u64;
    for &b in s.as_bytes() { h = (h ^ b as u64).wrapping_mul(0x100000001b3); }
    h
}

#[cfg(all(test, feature = "encode"))]
mod tests {
    use super::*;
    #[test]
    fn large_weights_and_alphabets_round_trip() {
        for weights in [vec![u16::MAX, 1, 700], vec![1; 65537]] {
            let mut model = AdaptiveModel::from_weights(&weights, 8);
            let mut decoder_model = model.clone();
            let mut enc = RangeEncoder::new();
            for i in [0, weights.len() - 1, 1] { model.enc(&mut enc, i); }
            let bytes = enc.finish();
            let mut dec = RangeDecoder::new(&bytes).unwrap();
            for i in [0, weights.len() - 1, 1] { assert_eq!(decoder_model.dec(&mut dec), i); }
        }
    }

    #[test]
    fn roundtrip_all_models() {
        let mut enc = RangeEncoder::new();
        let (mut kt, mut am, mut im) = (HierKt::new(Some(BitModel::from_p0(50000, 32))), AdaptiveModel::from_weights(&[100, 20, 5, 1, 1], 8), IntModel::new());
        let bits = [false, false, true, false, true, true, false, false, false, true];
        let syms = [0, 0, 1, 0, 4, 2, 0, 3, 1, 0];
        let ints = [0i64, 1, -1, 2, -2, 17, -128, 65535, -1_000_000, 123_456_789];
        let unifs = [(0u32, 1u32), (3, 7), (255, 256), (40000, 65535), (123456, 350000)];
        for (i, &b) in bits.iter().enumerate() { kt.enc(&mut enc, (i % 3) as u64, b); }
        for &s in &syms { am.enc(&mut enc, s); }
        for (i, &v) in ints.iter().enumerate() { im.enc(&mut enc, v, i); }
        for &(v, lim) in &unifs { enc.enc_uniform(v, lim); }
        let bytes = enc.finish();
        let mut dec = RangeDecoder::new(&bytes).unwrap();
        let (mut kt2, mut am2, mut im2) = (HierKt::new(Some(BitModel::from_p0(50000, 32))), AdaptiveModel::from_weights(&[100, 20, 5, 1, 1], 8), IntModel::new());
        for (i, &b) in bits.iter().enumerate() { assert_eq!(kt2.dec(&mut dec, (i % 3) as u64), b); }
        for &s in &syms { assert_eq!(am2.dec(&mut dec), s); }
        for (i, &v) in ints.iter().enumerate() { assert_eq!(im2.dec(&mut dec, i), v); }
        for &(v, lim) in &unifs { assert_eq!(dec.dec_uniform(lim), v); }
    }
}

#[test]
fn require_exact_range_flush() {
    assert!(RangeDecoder::new(&[0; 4]).unwrap().finish().is_ok());
    assert!(RangeDecoder::new(&[0; 5]).unwrap().finish().is_err());
    assert!(RangeDecoder::new(&[0, 0, 0, 1]).unwrap().finish().is_err());
}
