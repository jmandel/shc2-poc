//! Canonical binary range coder re-exports from `shc2-codec-kit` + adaptive 4-bit binary tree.
//! Zero floats, zero panics.

use crate::util::*;

pub use shc2_codec_kit::rc::{Dec, Enc, MAX_CARD, PROB_ONE};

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
