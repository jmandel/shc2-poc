//! Lossless integer ECG predictors (4 modes) + 6-context activity-adaptive range coder.

use crate::util::*;
use shc2_codec_kit::rc::{Dec, Enc};

pub const NUM_PREDICTORS: u8 = 4;
const NUM_CTX: usize = 6;
const NUM_SYM: usize = 16;
const ESC_SYM: usize = 15;
const FREQ_INC: u16 = 8;
const MAX_TOTAL: u32 = 2048;

const INIT_FREQ: [u16; NUM_SYM] = [16, 12, 12, 8, 8, 6, 6, 4, 4, 3, 3, 2, 2, 2, 2, 4];
const INIT_TOTAL: u32 = 94;

struct PredState {
    kind: u8,
    prev1: i32,
    prev2: i32,
    // 3-tap integer delta-LMS state (Q10 fixed point)
    w0: i32,
    w1: i32,
    w2: i32,
    d1: i32,
    d2: i32,
    d3: i32,
}

impl PredState {
    fn new(kind: u8, x0: i16) -> Self {
        let v0 = x0 as i32;
        Self {
            kind,
            prev1: v0,
            prev2: v0,
            w0: 512,
            w1: 0,
            w2: 0,
            d1: 0,
            d2: 0,
            d3: 0,
        }
    }

    #[inline]
    fn predict(&self) -> i32 {
        match self.kind {
            0 => self.prev1,
            1 => 2 * self.prev1 - self.prev2,
            2 => (7 * self.prev1 - 3 * self.prev2 + 2) >> 2,
            _ => {
                let pdx = (self.w0 * self.d1 + self.w1 * self.d2 + self.w2 * self.d3 + 512) >> 10;
                (self.prev1 + pdx).clamp(-32768, 32767)
            }
        }
    }

    #[inline]
    fn update(&mut self, actual: i32, residual: i32) {
        if self.kind == 3 {
            let e = residual.clamp(-64, 64);
            let c1 = self.d1.clamp(-64, 64);
            let c2 = self.d2.clamp(-64, 64);
            let c3 = self.d3.clamp(-64, 64);
            self.w0 = (self.w0 + ((e * c1) >> 6)).clamp(-2048, 2048);
            self.w1 = (self.w1 + ((e * c2) >> 6)).clamp(-2048, 2048);
            self.w2 = (self.w2 + ((e * c3) >> 6)).clamp(-2048, 2048);
            let dx = actual - self.prev1;
            self.d3 = self.d2;
            self.d2 = self.d1;
            self.d1 = dx;
        }
        self.prev2 = self.prev1;
        self.prev1 = actual;
    }
}

struct AdaptiveModel {
    freqs: [[u16; NUM_SYM]; NUM_CTX],
    totals: [u32; NUM_CTX],
    esc_probs: [u32; 16],
    ema_x4: u32,
}

impl AdaptiveModel {
    fn new() -> Self {
        Self {
            freqs: [INIT_FREQ; NUM_CTX],
            totals: [INIT_TOTAL; NUM_CTX],
            esc_probs: [32768; 16],
            ema_x4: 8,
        }
    }

    #[inline]
    fn ctx(&self) -> usize {
        let ema = self.ema_x4 >> 2;
        if ema == 0 {
            0
        } else if ema <= 1 {
            1
        } else if ema <= 3 {
            2
        } else if ema <= 7 {
            3
        } else if ema <= 18 {
            4
        } else {
            5
        }
    }

    #[inline]
    fn bump(&mut self, ctx: usize, sym: usize) {
        if let (Some(f), Some(tot)) = (self.freqs.get_mut(ctx), self.totals.get_mut(ctx)) {
            if let Some(s) = f.get_mut(sym) {
                *s = s.saturating_add(FREQ_INC);
            }
            *tot = tot.saturating_add(FREQ_INC as u32);
            if *tot > MAX_TOTAL {
                let mut sum = 0u32;
                for slot in f.iter_mut() {
                    *slot = (*slot + 1) >> 1;
                    sum += *slot as u32;
                }
                *tot = sum;
            }
        }
    }

    #[inline]
    fn update_ema(&mut self, residual: i32) {
        let ar = residual.unsigned_abs().min(255);
        self.ema_x4 = (self.ema_x4 * 3 + (ar << 2) + 2) >> 2;
    }

    #[inline]
    fn update_esc_prob(&mut self, idx: usize, bit: bool) {
        if let Some(p) = self.esc_probs.get_mut(idx) {
            if !bit {
                *p = *p + ((65536 - *p) >> 4);
            } else {
                *p = *p - (*p >> 4);
            }
        }
    }
}

/// Encodes `samples[1..]` for a single lead using `predictor_id` (0..3) into `out_buf`.
/// Returns `Ok(Some(slice))` if it fits in `out_buf`, or `Ok(None)` if it overflows `out_buf`.
pub fn encode_lead<'a>(
    samples: &[Sample],
    predictor_id: u8,
    out_buf: &'static mut [u8],
) -> (Option<&'static [u8]>, usize) {
    if samples.len() <= 1 {
        return (Some(&[]), 0);
    }
    let x0 = at(samples, 0).0;
    let mut pred = PredState::new(predictor_id, x0);
    let mut mdl = AdaptiveModel::new();
    let mut enc = Enc::new(out_buf);

    for i in 1..samples.len() {
        let actual = at(samples, i).0 as i32;
        let p = pred.predict();
        let r = actual - p;
        let z = zigzag_enc(r);
        let ctx = mdl.ctx();
        let sym = if z < ESC_SYM as u32 { z as usize } else { ESC_SYM };

        let mut cum = 0u32;
        let mut freq = 1u32;
        let total = at(&mdl.totals, ctx);
        if let Some(f) = mdl.freqs.get(ctx) {
            let mut j = 0usize;
            while j < sym {
                cum += at(f, j) as u32;
                j += 1;
            }
            freq = at(f, sym) as u32;
        }
        enc.sym(cum, freq, total);
        mdl.bump(ctx, sym);

        if sym == ESC_SYM {
            // Exp-Golomb order 1 on rem = z - 15: v = rem + 2 >= 2, bits = floor(log2(v)) >= 1
            let v = (z - ESC_SYM as u32).saturating_add(2);
            let bits = 31 - v.leading_zeros();
            let unary = bits.saturating_sub(1);
            let mut u = 0u32;
            while u < unary {
                let idx = (u as usize).min(15);
                enc.bit(at(&mdl.esc_probs, idx), true);
                mdl.update_esc_prob(idx, true);
                u += 1;
            }
            let idx = (unary as usize).min(15);
            enc.bit(at(&mdl.esc_probs, idx), false);
            mdl.update_esc_prob(idx, false);
            let mut b = bits;
            while b > 0 {
                b -= 1;
                enc.bit(32768, ((v >> b) & 1) != 0);
            }
        }

        pred.update(actual, r);
        mdl.update_ema(r);
        if enc.over {
            return (None, usize::MAX);
        }
    }

    let len = enc.finish();
    if enc.over {
        return (None, usize::MAX);
    }
    let slice: &'static mut [u8] = core::mem::take(&mut enc.out);
    (Some(slice.get(..len).unwrap_or(&[])), len)
}

/// Decodes `num_samples` samples for one lead given `x0`, `predictor_id`, and the range-coded chunk.
pub fn decode_lead<M: Mem>(
    mem: &mut M,
    x0: i16,
    num_samples: usize,
    predictor_id: u8,
    chunk: &[u8],
) -> R<&'static [Sample]> {
    let out = alloc::<M, Sample>(mem, num_samples)?;
    put(out, 0, Sample(x0));
    if num_samples <= 1 {
        if !chunk.is_empty() {
            return Err(malformed("unexpected bytes for single-sample lead"));
        }
        return Ok(out);
    }

    let mut pred = PredState::new(predictor_id, x0);
    let mut mdl = AdaptiveModel::new();
    let mut dec = Dec::new(chunk)?;

    for i in 1..num_samples {
        let ctx = mdl.ctx();
        let total = at(&mdl.totals, ctx);
        let (step, target) = dec.sym_target(total)?;

        let mut sym = 0usize;
        let mut cum = 0u32;
        let mut freq = 1u32;
        if let Some(f) = mdl.freqs.get(ctx) {
            let mut j = 0usize;
            while j < NUM_SYM {
                let fj = at(f, j) as u32;
                if target < cum + fj {
                    sym = j;
                    freq = fj;
                    break;
                }
                cum += fj;
                j += 1;
            }
            if j == NUM_SYM {
                return Err(malformed("symbol lookup failed"));
            }
        }
        dec.sym_consume(step, cum, freq)?;
        mdl.bump(ctx, sym);

        let z = if sym < ESC_SYM {
            sym as u32
        } else {
            let mut unary = 0u32;
            loop {
                if unary > 16 {
                    return Err(malformed("escape code overflow"));
                }
                let idx = (unary as usize).min(15);
                let bit = dec.bit(at(&mdl.esc_probs, idx));
                mdl.update_esc_prob(idx, bit);
                if !bit {
                    break;
                }
                unary += 1;
            }
            let bits = unary + 1; // 1..=17
            let mut v = 1u32 << bits;
            let mut b = bits;
            while b > 0 {
                b -= 1;
                if dec.bit(32768) {
                    v |= 1u32 << b;
                }
            }
            if v < 2 {
                return Err(malformed("invalid escape value"));
            }
            let rem = v - 2;
            let Some(zz) = (ESC_SYM as u32).checked_add(rem) else {
                return Err(malformed("residual overflow"));
            };
            if zz > 131_072 {
                return Err(malformed("residual out of range"));
            }
            zz
        };

        let r = zigzag_dec(z);
        let p = pred.predict();
        let actual = p.saturating_add(r);
        if actual < i16::MIN as i32 || actual > i16::MAX as i32 {
            return Err(malformed("decoded sample out of i16 range"));
        }
        put(out, i, Sample(actual as i16));
        pred.update(actual, r);
        mdl.update_ema(r);
    }

    Ok(out)
}
