//! Canonical binary range coder (16-bit probabilities), bit-identical to src/rc.ts.

use crate::util::*;

pub const PROB_ONE: u32 = 65536;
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
        Self { low: 0, range: 0xFFFF_FFFF, cache: 0, cache_size: 1, first: true, out, n: 0, nz: 0, over: false }
    }
    fn put(&mut self, b: u8) {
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
                self.put(temp.wrapping_add(carry));
                temp = 0xFF;
                self.cache_size = self.cache_size.saturating_sub(1);
                if self.cache_size == 0 {
                    break;
                }
            }
            self.cache = ((self.low >> 24) & 0xFF) as u8;
        }
        self.cache_size += 1;
        self.low = (self.low & 0x00FF_FFFF) << 8;
    }
    #[inline]
    pub fn bit(&mut self, p0: u32, bit: bool) {
        let bound = (self.range >> 16).wrapping_mul(p0);
        if !bit {
            self.range = bound;
        } else {
            self.low = self.low.wrapping_add(bound as u64);
            self.range = self.range.wrapping_sub(bound);
        }
        while self.range < TOP {
            self.range <<= 8;
            self.shift_low();
        }
    }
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
        let mut d = Self { code: 0, range: 0xFFFF_FFFF, inp, pos: 0 };
        for _ in 0..4 {
            d.code = (d.code << 8) | d.next() as u32;
        }
        if d.code == 0xFFFF_FFFF {
            return Err(malformed("malformed range-coder stream (0xFFFFFFFF prefix)"));
        }
        Ok(d)
    }
    fn next(&mut self) -> u8 {
        let b = at(self.inp, self.pos);
        self.pos += 1;
        b
    }
    #[inline]
    pub fn bit(&mut self, p0: u32) -> bool {
        let bound = (self.range >> 16).wrapping_mul(p0);
        let bit = if self.code < bound {
            self.range = bound;
            false
        } else {
            self.code = self.code.wrapping_sub(bound);
            self.range = self.range.wrapping_sub(bound);
            true
        };
        while self.range < TOP {
            self.range <<= 8;
            self.code = (self.code << 8) | self.next() as u32;
        }
        bit
    }
}

/// Integer-only 256 * -log2(p / 65536) for trace costs (no floats).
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
