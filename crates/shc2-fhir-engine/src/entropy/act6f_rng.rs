//! 6-Bucket Activity-Context Adaptive Carry-Range Coder (`Act6F-Rng`, Track R10).
//!
//! Pure integer math, zero floating point, 0-byte table header, `#![forbid(unsafe_code)]`.
//! Uses 6 log-spaced quarter-unit EMA activity buckets (`fine6`: `<=1, <=3, <=7, <=15, <=39, >=40`)
//! over a 16-symbol ZigZag alphabet (15 direct symbols + adaptive Exp-Golomb-1 escape).

use alloc::vec::Vec;

use crate::error::{EngineError, Result, MAX_COL_ITEMS};
use crate::io::{zigzag_decode, zigzag_encode};

const NUM_CTX: usize = 6;
const ALPHA: usize = 16;
const ESC_SYM: usize = ALPHA - 1;
const ADAPT_STEP: i32 = 8;
const RESCALE_LIMIT: i32 = 2048;

const INIT_FREQS: [i32; ALPHA] = [16, 12, 12, 8, 8, 6, 6, 4, 4, 3, 3, 2, 2, 2, 2, 4];
const INIT_TOTAL: i32 = 94;

#[inline]
fn bucket_fine6(ema_x4: u32) -> usize {
    if ema_x4 <= 1 {
        0
    } else if ema_x4 <= 3 {
        1
    } else if ema_x4 <= 7 {
        2
    } else if ema_x4 <= 15 {
        3
    } else if ema_x4 <= 39 {
        4
    } else {
        5
    }
}

#[inline]
fn update_ema_x4(ema_x4: u32, abs_r: u64) -> u32 {
    let clamped = abs_r.min(255) as u32;
    (ema_x4 * 3 + (clamped << 2) + 2) >> 2
}

struct RangeEncoder {
    low: u64,
    range: u32,
    cache: u8,
    cache_size: usize,
    out: Vec<u8>,
}

impl RangeEncoder {
    fn new(cap: usize) -> Self {
        let mut out = Vec::new();
        let _ = out.try_reserve(cap);
        Self {
            low: 0,
            range: 0xFFFF_FFFF,
            cache: 0,
            cache_size: 1,
            out,
        }
    }

    #[inline]
    fn shift(&mut self) {
        let low_hi = (self.low >> 32) as u8;
        let low_lo = self.low as u32;
        if low_hi != 0 || low_lo < 0xFF00_0000 {
            self.out.push(self.cache.wrapping_add(low_hi));
            for _ in 1..self.cache_size {
                self.out.push(0xFFu8.wrapping_add(low_hi));
            }
            self.cache = (low_lo >> 24) as u8;
            self.cache_size = 0;
        }
        self.cache_size += 1;
        self.low = u64::from(low_lo & 0x00FF_FFFF) << 8;
    }

    #[inline]
    fn encode_freq(&mut self, cum: u32, freq: u32, total: u32) {
        let r = self.range / total;
        self.low += u64::from(cum) * u64::from(r);
        self.range = r * freq;
        while self.range < 0x0100_0000 {
            self.range <<= 8;
            self.shift();
        }
    }

    #[inline]
    fn encode_bit(&mut self, bit: u32, p0: u32) {
        let bound = (self.range >> 16) * p0;
        if bit == 0 {
            self.range = bound;
        } else {
            self.low += u64::from(bound);
            self.range -= bound;
        }
        while self.range < 0x0100_0000 {
            self.range <<= 8;
            self.shift();
        }
    }

    fn finish(mut self) -> Vec<u8> {
        for _ in 0..5 {
            self.shift();
        }
        // Skip leading dummy byte (index 0) and trim trailing 0x00 bytes (decoder zero-pads)
        let mut end = self.out.len();
        while end > 1 && self.out[end - 1] == 0 {
            end -= 1;
        }
        if end <= 1 {
            Vec::new()
        } else {
            self.out[1..end].to_vec()
        }
    }
}

struct RangeDecoder<'a> {
    data: &'a [u8],
    pos: usize,
    code: u32,
    range: u32,
}

impl<'a> RangeDecoder<'a> {
    fn new(data: &'a [u8]) -> Self {
        let mut dec = Self {
            data,
            pos: 0,
            code: 0,
            range: 0xFFFF_FFFF,
        };
        for _ in 0..4 {
            dec.code = (dec.code << 8) | u32::from(dec.next_byte());
        }
        dec
    }

    #[inline]
    fn next_byte(&mut self) -> u8 {
        if self.pos < self.data.len() {
            let b = self.data[self.pos];
            self.pos += 1;
            b
        } else {
            0
        }
    }

    #[inline]
    fn decode_sym(&mut self, freqs: &[i32; ALPHA], total: i32) -> usize {
        let tot = total as u32;
        let r = self.range / tot;
        let target = (self.code / r).min(tot - 1);
        let mut cum = 0u32;
        let mut sym = 0usize;
        while sym < ALPHA - 1 && cum + (freqs[sym] as u32) <= target {
            cum += freqs[sym] as u32;
            sym += 1;
        }
        self.code = self.code.wrapping_sub(cum * r);
        self.range = r * (freqs[sym] as u32);
        while self.range < 0x0100_0000 {
            self.range <<= 8;
            self.code = (self.code << 8) | u32::from(self.next_byte());
        }
        sym
    }

    #[inline]
    fn decode_bit(&mut self, p0: u32) -> u32 {
        let bound = (self.range >> 16) * p0;
        let bit = if self.code < bound {
            self.range = bound;
            0
        } else {
            self.code -= bound;
            self.range -= bound;
            1
        };
        while self.range < 0x0100_0000 {
            self.range <<= 8;
            self.code = (self.code << 8) | u32::from(self.next_byte());
        }
        bit
    }
}

fn encode_escape(enc: &mut RangeEncoder, esc_p: &mut [u32; 16], excess: u64) {
    // Exp-Golomb order-1: v = excess + 2 >= 2 (up to 64 bits safe via u128)
    let v = u128::from(excess) + 2;
    let bits = (127 - v.leading_zeros()) as usize; // >= 1
    let unary = bits - 1;
    for u in 0..unary {
        let idx = u.min(15);
        enc.encode_bit(1, esc_p[idx]);
        esc_p[idx] -= esc_p[idx] >> 4;
    }
    let idx = unary.min(15);
    enc.encode_bit(0, esc_p[idx]);
    esc_p[idx] += (65536 - esc_p[idx]) >> 4;
    for b in (0..bits).rev() {
        enc.encode_bit(((v >> b) & 1) as u32, 32768);
    }
}

fn decode_escape(dec: &mut RangeDecoder<'_>, esc_p: &mut [u32; 16]) -> Result<u64> {
    let mut unary = 0usize;
    loop {
        let idx = unary.min(15);
        let bit = dec.decode_bit(esc_p[idx]);
        if bit == 1 {
            esc_p[idx] -= esc_p[idx] >> 4;
            unary += 1;
            if unary > 63 {
                return Err(EngineError::Malformed("Act6F-Rng escape unary overflow"));
            }
        } else {
            esc_p[idx] += (65536 - esc_p[idx]) >> 4;
            break;
        }
    }
    let bits = unary + 1;
    let mut v: u128 = 1u128 << bits;
    for b in (0..bits).rev() {
        if dec.decode_bit(32768) == 1 {
            v |= 1u128 << b;
        }
    }
    u64::try_from(v - 2).map_err(|_| EngineError::Malformed("Act6F-Rng escape value overflow"))
}

/// Encode signed integer residuals with `Act6F-Rng` (6-bucket quarter-EMA Carry-Range).
pub fn encode_act6f_rng(residuals: &[i64]) -> Vec<u8> {
    let mut ctxs = [INIT_FREQS; NUM_CTX];
    let mut tots = [INIT_TOTAL; NUM_CTX];
    let mut esc_p = [32768u32; 16];
    let mut enc = RangeEncoder::new(residuals.len().max(16));
    let mut ema_x4 = 8u32;

    for &r in residuals {
        let ci = bucket_fine6(ema_x4);
        let z = zigzag_encode(r);
        let sym = if z < ESC_SYM as u64 { z as usize } else { ESC_SYM };
        let freqs = &mut ctxs[ci];
        let mut tot = tots[ci];
        let mut cum = 0u32;
        for &f in &freqs[..sym] {
            cum += f as u32;
        }
        enc.encode_freq(cum, freqs[sym] as u32, tot as u32);

        freqs[sym] += ADAPT_STEP;
        tot += ADAPT_STEP;
        if tot > RESCALE_LIMIT {
            let mut nt = 0i32;
            for f in freqs.iter_mut() {
                *f = (*f + 1) >> 1;
                nt += *f;
            }
            tot = nt;
        }
        tots[ci] = tot;

        if z >= ESC_SYM as u64 {
            encode_escape(&mut enc, &mut esc_p, z - ESC_SYM as u64);
        }
        ema_x4 = update_ema_x4(ema_x4, r.unsigned_abs());
    }
    enc.finish()
}

/// Decode `count` signed integer residuals encoded by `encode_act6f_rng`.
pub fn decode_act6f_rng(data: &[u8], count: usize) -> Result<Vec<i64>> {
    if count > MAX_COL_ITEMS {
        return Err(EngineError::Limit("Act6F-Rng count exceeds limit"));
    }
    let mut ctxs = [INIT_FREQS; NUM_CTX];
    let mut tots = [INIT_TOTAL; NUM_CTX];
    let mut esc_p = [32768u32; 16];
    let mut dec = RangeDecoder::new(data);
    let mut out = Vec::new();
    out.try_reserve_exact(count)
        .map_err(|_| EngineError::Limit("out of memory in decode_act6f_rng"))?;
    let mut ema_x4 = 8u32;

    for _ in 0..count {
        let ci = bucket_fine6(ema_x4);
        let freqs = &mut ctxs[ci];
        let mut tot = tots[ci];
        let sym = dec.decode_sym(freqs, tot);

        freqs[sym] += ADAPT_STEP;
        tot += ADAPT_STEP;
        if tot > RESCALE_LIMIT {
            let mut nt = 0i32;
            for f in freqs.iter_mut() {
                *f = (*f + 1) >> 1;
                nt += *f;
            }
            tot = nt;
        }
        tots[ci] = tot;

        let z = if sym == ESC_SYM {
            (ESC_SYM as u64)
                .checked_add(decode_escape(&mut dec, &mut esc_p)?)
                .ok_or(EngineError::Malformed("Act6F-Rng zigzag overflow"))?
        } else {
            sym as u64
        };
        let r = zigzag_decode(z);
        out.push(r);
        ema_x4 = update_ema_x4(ema_x4, r.unsigned_abs());
    }
    Ok(out)
}
