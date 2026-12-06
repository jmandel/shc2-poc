//! Canonical 32-bit carry-propagating binary & multi-symbol range coder (`16`-bit probabilities).
//!
//! Zero floats, zero panics, `#![forbid(unsafe_code)]`, `#![no_std]`.
//! Shared by `cycle-log`, `cgm-agp`, `dental-chart`, and `ecg-strip` with bit-identical wire output.

use crate::mem::{at, malformed, R};

pub const PROB_ONE: u32 = 65_536;
const TOP: u32 = 1 << 24;
pub const MAX_CARD: usize = 4096;

pub struct Enc {
    low: u64,
    range: u32,
    cache: u8,
    cache_size: u64,
    first: bool,
    pub out: &'static mut [u8],
    pub n: usize,
    pub nz: usize,
    pub over: bool,
}

impl Enc {
    pub fn new(out: &'static mut [u8]) -> Self {
        Self {
            low: 0,
            range: 0xFFFF_FFFF,
            cache: 0,
            cache_size: 1,
            first: true,
            out,
            n: 0,
            nz: 0,
            over: false,
        }
    }

    fn put_byte(&mut self, b: u8) {
        if self.first {
            self.first = false;
            return;
        }
        if let Some(slot) = self.out.get_mut(self.n) {
            *slot = b;
        } else {
            self.over = true;
        }
        self.n += 1;
        if b != 0 {
            self.nz = self.n;
        }
    }

    fn shift_low(&mut self) {
        if (self.low as u32) < 0xFF00_0000 || (self.low >> 32) != 0 {
            let carry = (self.low >> 32) as u8;
            let mut temp = self.cache;
            loop {
                self.put_byte(temp.wrapping_add(carry));
                temp = 0xFF;
                self.cache_size = self.cache_size.saturating_sub(1);
                if self.cache_size == 0 {
                    break;
                }
            }
            self.cache = ((self.low >> 24) & 0xFF) as u8;
        }
        self.cache_size = self.cache_size.saturating_add(1);
        self.low = (self.low & 0x00FF_FFFF) << 8;
    }

    #[inline]
    fn renorm(&mut self) {
        for _ in 0..4 {
            if self.range >= TOP {
                break;
            }
            self.range <<= 8;
            self.shift_low();
        }
    }

    /// Encodes a multi-symbol frequency interval `[cum, cum + freq)` out of `total`.
    #[inline]
    pub fn sym(&mut self, cum: u32, freq: u32, total: u32) {
        let Some(step) = self.range.checked_div(total) else {
            return;
        };
        self.low = self.low.wrapping_add((step as u64).wrapping_mul(cum as u64));
        self.range = step.wrapping_mul(freq);
        self.renorm();
    }

    /// Encodes a single binary decision where `p0` is `P(bit == false) * 65536` (`1..=65535`).
    #[inline]
    pub fn bit(&mut self, p0: u32, bit: bool) {
        let p0 = p0.clamp(1, PROB_ONE - 1);
        let bound = (self.range >> 16).wrapping_mul(p0);
        if !bit {
            self.range = bound;
        } else {
            self.low = self.low.wrapping_add(bound as u64);
            self.range = self.range.wrapping_sub(bound);
        }
        self.renorm();
    }

    /// Encodes a uniform integer `val` in `0..count` (`count >= 1`).
    pub fn uniform(&mut self, mut val: u32, count: u32) {
        if count <= 1 {
            return;
        }
        let mut lo = 0u32;
        let mut hi = count;
        if val >= count {
            val = count - 1;
        }
        while hi - lo > 1 {
            let mid = lo + (hi - lo) / 2;
            let p0 = (((mid - lo) as u64 * PROB_ONE as u64) / ((hi - lo).max(1) as u64)) as u32;
            if val < mid {
                self.bit(p0, false);
                hi = mid;
            } else {
                self.bit(p0, true);
                lo = mid;
            }
        }
    }

    /// Flushes the canonical shortest representation and returns the non-zero byte length (`nz`).
    pub fn finish(&mut self) -> usize {
        let hi = self.low.wrapping_add(self.range as u64);
        for j in (1..=4u32).rev() {
            let m = (1u64 << (8 * j)) - 1;
            let x = self.low.wrapping_add(m) & !m;
            if x < hi {
                self.low = x;
                break;
            }
        }
        for _ in 0..5 {
            self.shift_low();
        }
        self.nz
    }
}

pub struct Dec<'a> {
    code: u32,
    range: u32,
    inp: &'a [u8],
    pos: usize,
}

impl<'a> Dec<'a> {
    pub fn new(inp: &'a [u8]) -> R<Self> {
        let mut d = Self {
            code: 0,
            range: 0xFFFF_FFFF,
            inp,
            pos: 0,
        };
        for _ in 0..4 {
            d.code = (d.code << 8) | d.next() as u32;
        }
        if d.code == 0xFFFF_FFFF {
            return Err(malformed("malformed range-coder stream"));
        }
        Ok(d)
    }

    #[inline]
    fn next(&mut self) -> u8 {
        let b = at(self.inp, self.pos);
        self.pos = self.pos.saturating_add(1);
        b
    }

    #[inline]
    fn renorm(&mut self) {
        for _ in 0..4 {
            if self.range >= TOP {
                break;
            }
            self.range <<= 8;
            self.code = (self.code << 8) | self.next() as u32;
        }
    }

    /// Returns `(step, target)` for decoding a multi-symbol frequency table with sum `total`.
    #[inline]
    pub fn sym_target(&self, total: u32) -> R<(u32, u32)> {
        let Some(step) = self.range.checked_div(total) else {
            return Err(malformed("range coder total zero"));
        };
        let Some(target) = self.code.checked_div(step) else {
            return Err(malformed("range coder step zero"));
        };
        if target >= total {
            return Err(malformed("range coder symbol out of bounds"));
        }
        Ok((step, target))
    }

    /// Consumes a multi-symbol interval `[cum, cum + freq)` using `step` from [`Self::sym_target`].
    #[inline]
    pub fn sym_consume(&mut self, step: u32, cum: u32, freq: u32) -> R<()> {
        let off = step.wrapping_mul(cum);
        if self.code < off || freq == 0 {
            return Err(malformed("range coder underflow"));
        }
        self.code = self.code.wrapping_sub(off);
        self.range = step.wrapping_mul(freq);
        if self.range == 0 {
            return Err(malformed("range coder zero range"));
        }
        self.renorm();
        Ok(())
    }

    /// Decodes a single binary decision where `p0` is `P(bit == false) * 65536` (`1..=65535`).
    #[inline]
    pub fn bit(&mut self, p0: u32) -> bool {
        let p0 = p0.clamp(1, PROB_ONE - 1);
        let bound = (self.range >> 16).wrapping_mul(p0);
        let bit = if self.code < bound {
            self.range = bound;
            false
        } else {
            self.code = self.code.wrapping_sub(bound);
            self.range = self.range.wrapping_sub(bound);
            true
        };
        self.renorm();
        bit
    }

    /// Decodes a uniform integer in `0..count` (`count >= 1`).
    pub fn uniform(&mut self, count: u32) -> u32 {
        if count <= 1 {
            return 0;
        }
        let mut lo = 0u32;
        let mut hi = count;
        while hi - lo > 1 {
            let mid = lo + (hi - lo) / 2;
            let p0 = (((mid - lo) as u64 * PROB_ONE as u64) / ((hi - lo).max(1) as u64)) as u32;
            if !self.bit(p0) {
                hi = mid;
            } else {
                lo = mid;
            }
        }
        lo
    }
}

/// Integer-only `256 * -log2(p / 65536)` for trace cost accounting (no floats).
pub fn cost256(p: u32) -> u32 {
    let p = p.clamp(1, PROB_ONE - 1);
    let ip = 31 - p.leading_zeros();
    let mut m = (p as u64) << (16 - ip.min(16));
    let mut frac = 0u32;
    for _ in 0..8 {
        m = (m * m) >> 16;
        frac <<= 1;
        if m >= 1 << 17 {
            m >>= 1;
            frac |= 1;
        }
    }
    16 * 256 - (ip * 256 + frac)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_bits_uniform_and_sym() {
        let buf: &'static mut [u8] = std::boxed::Box::leak(std::vec![0u8; 256].into_boxed_slice());
        let mut enc = Enc::new(buf);
        let bits = [false, true, true, false, false, true, false, true];
        for (i, &b) in bits.iter().enumerate() {
            enc.bit(10_000 + (i as u32) * 5_000, b);
        }
        enc.uniform(7, 13);
        enc.sym(3, 5, 16);
        let n = enc.finish();
        assert!(!enc.over);
        assert!(n > 0);

        let mut dec = Dec::new(&enc.out[..n]).unwrap();
        for (i, &b) in bits.iter().enumerate() {
            assert_eq!(dec.bit(10_000 + (i as u32) * 5_000), b);
        }
        assert_eq!(dec.uniform(13), 7);
        let (step, target) = dec.sym_target(16).unwrap();
        assert!((3..8).contains(&target));
        dec.sym_consume(step, 3, 5).unwrap();
    }
}
