//! Canonical 16-bit binary range coder and adaptive integer probability models (zero floats, zero panics).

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
    pub fn new_with_version(out: &'static mut [u8], version: u8) -> Self {
        put(out, 0, version);
        Self {
            low: 0,
            range: 0xFFFF_FFFF,
            cache: 0,
            cache_size: 1,
            first: true,
            out,
            n: 1,
            nz: 1,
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
        self.cache_size += 1;
        self.low = (self.low & 0x00FF_FFFF) << 8;
    }

    #[inline(never)]
    pub fn bit(&mut self, p0: u32, bit: bool) {
        let p0 = p0.clamp(1, PROB_ONE - 1);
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

    fn next(&mut self) -> u8 {
        let b = at(self.inp, self.pos);
        self.pos += 1;
        b
    }

    #[inline(never)]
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
        while self.range < TOP {
            self.range <<= 8;
            self.code = (self.code << 8) | self.next() as u32;
        }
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

/// Single-bit adaptive probability model storing `p0` in `1..=65535`.
#[derive(Clone, Copy)]
pub struct BitModel {
    pub p0: u16,
}

impl BitModel {
    pub const fn new(p0: u16) -> Self {
        Self { p0 }
    }

    #[inline]
    pub fn update(&mut self, bit: bool, shift: u32) {
        let p = self.p0 as u32;
        let next = if !bit {
            p + ((PROB_ONE - p) >> shift)
        } else {
            p - (p >> shift)
        };
        self.p0 = next.clamp(64, PROB_ONE - 64) as u16;
    }

    #[inline(never)]
    pub fn enc(&mut self, e: &mut Enc, bit: bool, shift: u32) {
        e.bit(self.p0 as u32, bit);
        self.update(bit, shift);
    }

    #[inline(never)]
    pub fn dec(&mut self, d: &mut Dec<'_>, shift: u32) -> bool {
        let b = d.bit(self.p0 as u32);
        self.update(b, shift);
        b
    }
}

/// Adaptive multi-symbol frequency helpers operating on `&mut [u16]` (avoids const-generic code bloat).
fn freq_sum(freq: &[u16], lo: usize, hi: usize) -> u32 {
    let mut s = 0u32;
    let mut i = lo;
    while i < hi {
        s += at(freq, i) as u32;
        i += 1;
    }
    s
}

fn freq_update(freq: &mut [u16], sym: usize, step: u16) {
    if sym < freq.len() {
        let cur = at(freq, sym).saturating_add(step);
        put(freq, sym, cur);
        let tot = freq_sum(freq, 0, freq.len());
        if tot >= 16384 {
            for f in freq.iter_mut() {
                *f = ((*f as u32 + 1) >> 1).max(1) as u16;
            }
        }
    }
}

#[inline(never)]
pub fn freq_enc_range(e: &mut Enc, freq: &mut [u16], sym: usize, mut lo: usize, mut hi: usize, step: u16) {
    let orig_sym = sym;
    if hi > freq.len() {
        hi = freq.len();
    }
    if lo >= hi {
        return;
    }
    let mut range_sum = freq_sum(freq, lo, hi);
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        let left_sum = freq_sum(freq, lo, mid);
        let p0 = (((left_sum as u64) * PROB_ONE as u64) / range_sum.max(1) as u64) as u32;
        if sym < mid {
            e.bit(p0, false);
            hi = mid;
            range_sum = left_sum;
        } else {
            e.bit(p0, true);
            lo = mid;
            range_sum = range_sum.saturating_sub(left_sum);
        }
    }
    freq_update(freq, orig_sym, step);
}

#[inline(never)]
pub fn freq_dec_range(d: &mut Dec<'_>, freq: &mut [u16], mut lo: usize, mut hi: usize, step: u16) -> usize {
    if hi > freq.len() {
        hi = freq.len();
    }
    if lo >= hi {
        return lo;
    }
    let mut range_sum = freq_sum(freq, lo, hi);
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        let left_sum = freq_sum(freq, lo, mid);
        let p0 = (((left_sum as u64) * PROB_ONE as u64) / range_sum.max(1) as u64) as u32;
        if !d.bit(p0) {
            hi = mid;
            range_sum = left_sum;
        } else {
            lo = mid;
            range_sum = range_sum.saturating_sub(left_sum);
        }
    }
    freq_update(freq, lo, step);
    lo
}

/// Thin wrapper around a fixed `[u16; N]` array delegating to non-generic `freq_enc_range`/`freq_dec_range`.
#[derive(Clone, Copy)]
pub struct FreqModel<const N: usize> {
    pub freq: [u16; N],
}

impl<const N: usize> FreqModel<N> {
    pub const fn from_init(init: [u16; N]) -> Self {
        Self { freq: init }
    }

    #[inline(always)]
    pub fn enc_range(&mut self, e: &mut Enc, sym: usize, lo: usize, hi: usize, step: u16) {
        freq_enc_range(e, &mut self.freq, sym, lo, hi, step);
    }

    #[inline(always)]
    pub fn dec_range(&mut self, d: &mut Dec<'_>, lo: usize, hi: usize, step: u16) -> usize {
        freq_dec_range(d, &mut self.freq, lo, hi, step)
    }

    #[inline(always)]
    pub fn enc(&mut self, e: &mut Enc, sym: usize, step: u16) {
        freq_enc_range(e, &mut self.freq, sym, 0, N, step);
    }

    #[inline(always)]
    pub fn dec(&mut self, d: &mut Dec<'_>, step: u16) -> usize {
        freq_dec_range(d, &mut self.freq, 0, N, step)
    }
}

/// 256-symbol adaptive binary tree model for UTF-8 strings (initialized with English/ASCII clinical text prior).
pub struct ByteTree {
    /// Segment tree: leaves at indices 256..512, internal nodes at 1..256.
    tree: [u16; 512],
}

impl ByteTree {
    pub fn new() -> Self {
        let mut t = Self { tree: [0u16; 512] };
        for b in 0usize..256 {
            let w: u16 = match b as u8 {
                b'a'..=b'z' | b' ' => 20,
                b'A'..=b'Z' | b'0'..=b'9' => 10,
                b'.' | b',' | b'-' | b';' | b':' | b'/' | b'#' | b'(' | b')' => 8,
                32..=126 => 3,
                _ => 1,
            };
            put(&mut t.tree, 256 + b, w);
        }
        t.rebuild();
        t
    }

    fn rebuild(&mut self) {
        for i in (1..256).rev() {
            let sum = at(&self.tree, 2 * i).saturating_add(at(&self.tree, 2 * i + 1));
            put(&mut self.tree, i, sum);
        }
    }

    fn update(&mut self, b: u8) {
        let mut node = 256 + b as usize;
        while node > 0 {
            let v = at(&self.tree, node).saturating_add(6);
            put(&mut self.tree, node, v);
            node >>= 1;
        }
        if at(&self.tree, 1) >= 16384 {
            for i in 256..512 {
                let v = ((at(&self.tree, i) as u32 + 1) >> 1).max(1) as u16;
                put(&mut self.tree, i, v);
            }
            self.rebuild();
        }
    }

    pub fn enc_byte(&mut self, e: &mut Enc, b: u8) {
        let mut node = 1usize;
        for shift in (0..8).rev() {
            let left = at(&self.tree, 2 * node) as u64;
            let tot = (at(&self.tree, node) as u64).max(1);
            let p0 = ((left * PROB_ONE as u64) / tot) as u32;
            let bit = ((b >> shift) & 1) != 0;
            e.bit(p0, bit);
            node = 2 * node + if bit { 1 } else { 0 };
        }
        self.update(b);
    }

    pub fn dec_byte(&mut self, d: &mut Dec<'_>) -> u8 {
        let mut node = 1usize;
        let mut b = 0u8;
        for _ in 0..8 {
            let left = at(&self.tree, 2 * node) as u64;
            let tot = (at(&self.tree, node) as u64).max(1);
            let p0 = ((left * PROB_ONE as u64) / tot) as u32;
            let bit = d.bit(p0);
            b = (b << 1) | if bit { 1 } else { 0 };
            node = 2 * node + if bit { 1 } else { 0 };
        }
        self.update(b);
        b
    }
}
