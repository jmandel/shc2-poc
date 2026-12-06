//! Canonical 16-bit binary range coder re-exports from `shc2-codec-kit`
//! plus adaptive integer probability models (zero floats, zero panics).

use crate::util::*;

pub use shc2_codec_kit::rc::{Dec, Enc, MAX_CARD, PROB_ONE};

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
