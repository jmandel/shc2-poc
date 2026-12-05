//! Canonical binary range coder (16-bit probabilities) + adaptive 4-bit binary tree.
//! Zero floats, zero panics.

use crate::util::*;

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
        let mut d = Self {
            code: 0,
            range: 0xFFFF_FFFF,
            inp,
            pos: 0,
        };
        for _ in 0..4 {
            d.code = (d.code << 8) | (d.next() as u32);
        }
        if d.code == 0xFFFF_FFFF {
            return Err(malformed("malformed range-coder stream"));
        }
        Ok(d)
    }

    fn next(&mut self) -> u8 {
        let b = at(self.inp, self.pos);
        self.pos = self.pos.saturating_add(1);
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
            self.code = (self.code << 8) | (self.next() as u32);
        }
        bit
    }
}

/// Count-based adaptive 4-bit binary tree (symbols 0..=15, where 15 = escape).
#[derive(Clone, Copy)]
pub struct BitTree16 {
    c0: [u16; 16],
    c1: [u16; 16],
}

impl BitTree16 {
    pub const fn new() -> Self {
        Self {
            c0: [1; 16],
            c1: [1; 16],
        }
    }

    #[inline]
    fn prob(&self, node: usize) -> u32 {
        let a = at(&self.c0, node) as u32;
        let b = at(&self.c1, node) as u32;
        let tot = a + b;
        if tot == 0 {
            32_768
        } else {
            ((a << 16) / tot).max(1).min(PROB_ONE - 1)
        }
    }

    #[inline]
    fn update(&mut self, node: usize, bit: bool) {
        let mut a = at(&self.c0, node);
        let mut b = at(&self.c1, node);
        if bit {
            b = b.saturating_add(1);
        } else {
            a = a.saturating_add(1);
        }
        if (a as u32) + (b as u32) >= 1024 {
            a = (a.saturating_add(1)) >> 1;
            b = (b.saturating_add(1)) >> 1;
        }
        put(&mut self.c0, node, a);
        put(&mut self.c1, node, b);
    }

    pub fn encode_sym(&mut self, enc: &mut Enc, sym: u8) {
        let mut node = 1usize;
        for shift in (0..4u8).rev() {
            let bit = ((sym >> shift) & 1) != 0;
            let p0 = self.prob(node);
            enc.bit(p0, bit);
            self.update(node, bit);
            node = (node << 1) | (bit as usize);
        }
    }

    pub fn decode_sym(&mut self, dec: &mut Dec) -> u8 {
        let mut node = 1usize;
        for _ in 0..4 {
            let p0 = self.prob(node);
            let bit = dec.bit(p0);
            self.update(node, bit);
            node = (node << 1) | (bit as usize);
        }
        (node - 16) as u8
    }
}

/// Encode a non-negative integer `z` using adaptive BitTree16 (0..=14) + Exp-Golomb escape (15).
pub fn encode_zigzag(tree: &mut BitTree16, enc: &mut Enc, z: u64) {
    if z < 15 {
        tree.encode_sym(enc, z as u8);
    } else {
        tree.encode_sym(enc, 15);
        let v = (z - 15).saturating_add(1);
        let len = bitlen_u64(v).saturating_sub(1);
        for _ in 0..len {
            enc.bit(32_768, false);
        }
        enc.bit(32_768, true);
        for s in (0..len).rev() {
            enc.bit(32_768, ((v >> s) & 1) != 0);
        }
    }
}

/// Decode a non-negative integer `z` using adaptive BitTree16 + bounded Exp-Golomb escape.
pub fn decode_zigzag(tree: &mut BitTree16, dec: &mut Dec, max_len: u32) -> R<u64> {
    let sym = tree.decode_sym(dec);
    if sym < 15 {
        return Ok(sym as u64);
    }
    let mut len = 0u32;
    while !dec.bit(32_768) {
        len += 1;
        if len > max_len {
            return Err(malformed("escape code exceeds maximum length"));
        }
    }
    let mut v = 1u64;
    for _ in 0..len {
        v = (v << 1) | (dec.bit(32_768) as u64);
    }
    Ok(15 + (v - 1))
}
