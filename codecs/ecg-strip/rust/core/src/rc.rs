//! Canonical 32-bit multi-symbol & binary range coder (zero floats, zero panics).

use crate::util::*;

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

    #[inline]
    pub fn sym(&mut self, cum: u32, freq: u32, total: u32) {
        let Some(step) = self.range.checked_div(total) else {
            return;
        };
        self.low = self.low.wrapping_add((step as u64).wrapping_mul(cum as u64));
        self.range = step.wrapping_mul(freq);
        self.renorm();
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
        self.renorm();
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
        self.renorm();
        bit
    }
}
