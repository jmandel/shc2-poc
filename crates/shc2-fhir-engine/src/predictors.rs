//! Built-in generic signal/column predictors + `ColumnPredictorHook` integration + `Act6F-Rng` auto-selection.
//!
//! Built-in predictors (IDs `0..=8`):
//! - `0`: `raw`
//! - `1`: `d1` (first difference)
//! - `2`: `d2` (second difference `2*p1 - p2`)
//! - `3`: `half-d2` (`p1 + floor((p1 - p2) / 2)`)
//! - `4`: `stride-RLE` (run-length encoded constant deltas)
//! - `5`: `step-anchor` (constant-step anchor + sparse residual overrides)
//! - `6`: `median-stride-d1` (`d1 - median_stride`)
//! - `7`: `damped-d2` (`(7*p1 - 3*p2 + 2) >> 2`)
//! - `8`: `ar2-lms` (3-tap Q10 adaptive integer delta-LMS)
//!
//! Custom `ColumnPredictorHook`s occupy IDs `16..=99` (e.g. Stage 3's `EinthovenLeadHook`).
//! Entropy-coded residual streams (`Act6F-Rng`) use tag `100 + pred_id`, storing the range-coded
//! residual blob in the trailing `sSignal` stream outside Brotli/LZMA1.

use alloc::string::String;
use alloc::vec::Vec;

use crate::entropy::act6f_rng::{decode_act6f_rng, encode_act6f_rng};
use crate::entropy::brotli_wrap::brotli_compress_fast;
use crate::error::{EngineError, Result, MAX_COL_ITEMS};
use crate::hooks::ColumnPredictorHook;
use crate::io::{ByteReader, ByteWriter};

const PRED_RAW: u8 = 0;
const PRED_D1: u8 = 1;
const PRED_D2: u8 = 2;
const PRED_HALF_D2: u8 = 3;
const PRED_STRIDE_RLE: u8 = 4;
const PRED_STEP_ANCHOR: u8 = 5;
const PRED_MEDIAN_STRIDE_D1: u8 = 6;
const PRED_DAMPED_D2: u8 = 7;
const PRED_AR2_LMS: u8 = 8;

/// Coder ID stored in `sCols` for `Act6F-Rng` (matches R10 `actctx-range-fine6`).
pub const SIGNAL_CODER_ACT6F_RNG: u8 = 3;

/// Per-bundle state shared across `encode_int_series` / `decode_int_series` calls.
pub struct SeriesContext<'a> {
    pub use_act6f: bool,
    pub hooks: &'a [&'a dyn ColumnPredictorHook],
    pub s_signal: ByteWriter,
    /// Previously encoded/decoded signal series (for cross-column hooks such as `EinthovenLeadHook`).
    pub prev_series: Vec<Vec<i64>>,
}

impl<'a> SeriesContext<'a> {
    pub fn new(use_act6f: bool, hooks: &'a [&'a dyn ColumnPredictorHook]) -> Self {
        Self {
            use_act6f,
            hooks,
            s_signal: ByteWriter::with_capacity(256),
            prev_series: Vec::new(),
        }
    }
}

#[inline]
fn clamp_i64(v: i64, lo: i64, hi: i64) -> i64 {
    if v < lo {
        lo
    } else if v > hi {
        hi
    } else {
        v
    }
}

/// Apply built-in generic predictor `tag` to `vals`, returning `(residuals, optional_stride)`.
pub fn predict_builtin(vals: &[i64], tag: u8) -> Option<(Vec<i64>, Option<i64>)> {
    let n = vals.len();
    if n == 0 {
        return Some((Vec::new(), None));
    }
    match tag {
        PRED_RAW => Some((vals.to_vec(), None)),
        PRED_D1 => {
            let mut res = Vec::with_capacity(n);
            res.push(vals[0]);
            for i in 1..n {
                res.push(vals[i].checked_sub(vals[i - 1])?);
            }
            Some((res, None))
        }
        PRED_D2 => {
            let mut res = Vec::with_capacity(n);
            res.push(vals[0]);
            if n > 1 {
                res.push(vals[1].checked_sub(vals[0])?);
            }
            for i in 2..n {
                let p = vals[i - 1].checked_mul(2)?.checked_sub(vals[i - 2])?;
                res.push(vals[i].checked_sub(p)?);
            }
            Some((res, None))
        }
        PRED_HALF_D2 => {
            let mut res = Vec::with_capacity(n);
            res.push(vals[0]);
            if n > 1 {
                res.push(vals[1].checked_sub(vals[0])?);
            }
            for i in 2..n {
                let d = vals[i - 1].checked_sub(vals[i - 2])?;
                let p = vals[i - 1].checked_add(d.div_euclid(2))?;
                res.push(vals[i].checked_sub(p)?);
            }
            Some((res, None))
        }
        PRED_MEDIAN_STRIDE_D1 => {
            if n < 4 {
                return None;
            }
            let mut diffs = Vec::with_capacity(n - 1);
            for i in 1..n {
                diffs.push(vals[i].checked_sub(vals[i - 1])?);
            }
            let mut sorted = diffs.clone();
            sorted.sort_unstable();
            let stride = sorted[sorted.len() >> 1];
            if stride.unsigned_abs() < 4 {
                return None;
            }
            let mut res = Vec::with_capacity(n);
            res.push(vals[0]);
            for d in diffs {
                res.push(d.checked_sub(stride)?);
            }
            Some((res, Some(stride)))
        }
        PRED_DAMPED_D2 => {
            let mut res = Vec::with_capacity(n);
            res.push(vals[0]);
            let mut p1 = vals[0];
            let mut p2 = vals[0];
            for &x in &vals[1..] {
                let num = p1
                    .checked_mul(7)?
                    .checked_sub(p2.checked_mul(3)?)?
                    .checked_add(2)?;
                let pred = num >> 2;
                res.push(x.checked_sub(pred)?);
                p2 = p1;
                p1 = x;
            }
            Some((res, None))
        }
        PRED_AR2_LMS => {
            let mut res = Vec::with_capacity(n);
            res.push(vals[0]);
            let mut p1 = vals[0];
            let (mut w0, mut w1, mut w2) = (512i64, 0i64, 0i64);
            let (mut d1, mut d2, mut d3) = (0i64, 0i64, 0i64);
            for &x in &vals[1..] {
                let dot = w0
                    .checked_mul(d1)?
                    .checked_add(w1.checked_mul(d2)?)?
                    .checked_add(w2.checked_mul(d3)?)?
                    .checked_add(512)?;
                let pred = p1.checked_add(dot >> 10)?;
                let r = x.checked_sub(pred)?;
                res.push(r);
                let e = clamp_i64(r, -64, 64);
                let c0 = clamp_i64(d1, -64, 64);
                let c1 = clamp_i64(d2, -64, 64);
                let c2 = clamp_i64(d3, -64, 64);
                w0 = clamp_i64(w0 + ((e * c0) >> 6), -2048, 2048);
                w1 = clamp_i64(w1 + ((e * c1) >> 6), -2048, 2048);
                w2 = clamp_i64(w2 + ((e * c2) >> 6), -2048, 2048);
                d3 = d2;
                d2 = d1;
                d1 = x.checked_sub(p1)?;
                p1 = x;
            }
            Some((res, None))
        }
        _ => None,
    }
}

/// Reconstruct original values from built-in predictor `tag` and `residuals`.
pub fn reconstruct_builtin(res: &[i64], tag: u8, stride: i64) -> Result<Vec<i64>> {
    let n = res.len();
    if n == 0 {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    out.try_reserve_exact(n)
        .map_err(|_| EngineError::Limit("out of memory in reconstruct_builtin"))?;
    match tag {
        PRED_RAW => {
            out.extend_from_slice(res);
            Ok(out)
        }
        PRED_D1 => {
            out.push(res[0]);
            for i in 1..n {
                out.push(out[i - 1].wrapping_add(res[i]));
            }
            Ok(out)
        }
        PRED_D2 => {
            out.push(res[0]);
            if n > 1 {
                out.push(out[0].wrapping_add(res[1]));
            }
            for i in 2..n {
                let p = out[i - 1].wrapping_mul(2).wrapping_sub(out[i - 2]);
                out.push(p.wrapping_add(res[i]));
            }
            Ok(out)
        }
        PRED_HALF_D2 => {
            out.push(res[0]);
            if n > 1 {
                out.push(out[0].wrapping_add(res[1]));
            }
            for i in 2..n {
                let d = out[i - 1].wrapping_sub(out[i - 2]);
                let p = out[i - 1].wrapping_add(d.div_euclid(2));
                out.push(p.wrapping_add(res[i]));
            }
            Ok(out)
        }
        PRED_MEDIAN_STRIDE_D1 => {
            out.push(res[0]);
            for i in 1..n {
                out.push(out[i - 1].wrapping_add(stride).wrapping_add(res[i]));
            }
            Ok(out)
        }
        PRED_DAMPED_D2 => {
            out.push(res[0]);
            let mut p1 = res[0];
            let mut p2 = res[0];
            for &r in &res[1..] {
                let pred = (p1.wrapping_mul(7).wrapping_sub(p2.wrapping_mul(3)).wrapping_add(2)) >> 2;
                let x = pred.wrapping_add(r);
                out.push(x);
                p2 = p1;
                p1 = x;
            }
            Ok(out)
        }
        PRED_AR2_LMS => {
            out.push(res[0]);
            let mut p1 = res[0];
            let (mut w0, mut w1, mut w2) = (512i64, 0i64, 0i64);
            let (mut d1, mut d2, mut d3) = (0i64, 0i64, 0i64);
            for &r in &res[1..] {
                let dot = w0
                    .wrapping_mul(d1)
                    .wrapping_add(w1.wrapping_mul(d2))
                    .wrapping_add(w2.wrapping_mul(d3))
                    .wrapping_add(512);
                let pred = p1.wrapping_add(dot >> 10);
                let x = pred.wrapping_add(r);
                out.push(x);
                let e = clamp_i64(r, -64, 64);
                let c0 = clamp_i64(d1, -64, 64);
                let c1 = clamp_i64(d2, -64, 64);
                let c2 = clamp_i64(d3, -64, 64);
                w0 = clamp_i64(w0 + ((e * c0) >> 6), -2048, 2048);
                w1 = clamp_i64(w1 + ((e * c1) >> 6), -2048, 2048);
                w2 = clamp_i64(w2 + ((e * c2) >> 6), -2048, 2048);
                d3 = d2;
                d2 = d1;
                d1 = x.wrapping_sub(p1);
                p1 = x;
            }
            Ok(out)
        }
        _ => Err(EngineError::Malformed("unsupported built-in predictor tag")),
    }
}

fn encode_residuals_svar(res: &[i64], stride: Option<i64>) -> Vec<u8> {
    let mut w = ByteWriter::with_capacity(res.len().saturating_mul(2).max(16));
    if let Some(st) = stride {
        w.svar(st);
    }
    for &v in res {
        w.svar(v);
    }
    w.into_vec()
}

fn encode_stride_rle(vals: &[i64]) -> Option<Vec<u8>> {
    let mut w = ByteWriter::with_capacity(64);
    if vals.is_empty() {
        return Some(w.into_vec());
    }
    w.svar(vals[0]);
    let mut i = 1usize;
    while i < vals.len() {
        let d = vals[i].checked_sub(vals[i - 1])?;
        let mut run = 1usize;
        while i + run < vals.len() {
            let next_d = vals[i + run].checked_sub(vals[i + run - 1])?;
            if next_d != d {
                break;
            }
            run += 1;
        }
        w.svar(d);
        w.uvar(run as u64);
        i += run;
    }
    Some(w.into_vec())
}

/// Step-anchor predictor (tag 5): anchor `x0`, constant `step = median_diff`,
/// then ZigZag residuals `x[i] - (x0 + i * step)` (ideal for jittered fixed-interval clocks!).
fn encode_step_anchor(vals: &[i64]) -> Option<(Vec<i64>, i64)> {
    let n = vals.len();
    if n < 4 {
        return None;
    }
    let mut diffs = Vec::with_capacity(n - 1);
    for i in 1..n {
        diffs.push(vals[i].checked_sub(vals[i - 1])?);
    }
    diffs.sort_unstable();
    let step = diffs[diffs.len() >> 1];
    if step == 0 {
        return None;
    }
    let x0 = vals[0];
    let mut res = Vec::with_capacity(n);
    res.push(x0);
    for i in 1..n {
        let expected = x0.checked_add((i as i64).checked_mul(step)?)?;
        res.push(vals[i].checked_sub(expected)?);
    }
    Some((res, step))
}

fn reconstruct_step_anchor(res: &[i64], step: i64) -> Result<Vec<i64>> {
    let n = res.len();
    if n == 0 {
        return Ok(Vec::new());
    }
    let mut out = Vec::new();
    out.try_reserve_exact(n)
        .map_err(|_| EngineError::Limit("out of memory in step_anchor"))?;
    let x0 = res[0];
    out.push(x0);
    for i in 1..n {
        let expected = x0.wrapping_add((i as i64).wrapping_mul(step));
        out.push(expected.wrapping_add(res[i]));
    }
    Ok(out)
}

/// Encode an integer series into `w` (and optionally `ctx.s_signal` if `Act6F-Rng` wins).
/// If `record_for_hooks` is true (e.g. `SampledData.data`), evaluates registered `ColumnPredictorHook`s
/// and records `vals` in `ctx.prev_series`.
pub fn encode_int_series(
    vals: &[i64],
    w: &mut ByteWriter,
    is_timestamp_or_counter: bool,
    record_for_hooks: bool,
    ctx: &mut SeriesContext<'_>,
) {
    let n = vals.len();
    if n == 0 {
        w.u8(PRED_RAW);
        return;
    }

    // 1. Evaluate custom ColumnPredictorHooks first (e.g. EinthovenLeadHook on ECG leads)
    if record_for_hooks && !ctx.hooks.is_empty() {
        let prev_refs: Vec<&[i64]> = ctx.prev_series.iter().map(|v| v.as_slice()).collect();
        for &hook in ctx.hooks {
            if prev_refs.len() >= hook.deps() && hook.id() >= 16 && hook.id() < 100 {
                if let Some((sub_tag, residuals)) = hook.encode(vals, &prev_refs) {
                    if residuals.len() == n {
                        let raw_svar = encode_residuals_svar(&residuals, None);
                        let raw_d1 = predict_builtin(vals, PRED_D1)
                            .map(|(r, _)| encode_residuals_svar(&r, None).len())
                            .unwrap_or(usize::MAX);
                        if raw_svar.len() + 2 < raw_d1 {
                            // Check if Act6F-Rng beats fast Brotli on hook residuals
                            let mut used_act6f = false;
                            if ctx.use_act6f && n >= 64 && residuals.iter().any(|&v| v != 0) {
                                let br_sz = brotli_compress_fast(&raw_svar, 4)
                                    .map(|b| b.len())
                                    .unwrap_or(raw_svar.len());
                                let blob = encode_act6f_rng(&residuals);
                                if blob.len() + 5 < br_sz {
                                    w.u8(100 + hook.id());
                                    w.u8(SIGNAL_CODER_ACT6F_RNG);
                                    w.u8(sub_tag);
                                    w.uvar(blob.len() as u64);
                                    ctx.s_signal.bytes(&blob);
                                    used_act6f = true;
                                }
                            }
                            if !used_act6f {
                                w.u8(hook.id());
                                w.u8(sub_tag);
                                w.bytes(&raw_svar);
                            }
                            ctx.prev_series.push(vals.to_vec());
                            return;
                        }
                    }
                }
            }
        }
    }

    let base_tags: &[u8] = if is_timestamp_or_counter {
        &[PRED_RAW, PRED_D1, PRED_D2, PRED_STRIDE_RLE, PRED_STEP_ANCHOR, PRED_MEDIAN_STRIDE_D1]
    } else {
        &[
            PRED_RAW,
            PRED_D1,
            PRED_D2,
            PRED_HALF_D2,
            PRED_STRIDE_RLE,
            PRED_MEDIAN_STRIDE_D1,
            PRED_DAMPED_D2,
            PRED_AR2_LMS,
        ]
    };

    struct Cand {
        tag: u8,
        payload: Vec<u8>,
        res: Option<Vec<i64>>,
        stride: Option<i64>,
        score: usize,
    }

    let mut cands: Vec<Cand> = Vec::with_capacity(base_tags.len());
    for &tag in base_tags {
        if tag == PRED_D1 && n < 2 {
            continue;
        }
        if matches!(
            tag,
            PRED_D2 | PRED_HALF_D2 | PRED_STRIDE_RLE | PRED_DAMPED_D2 | PRED_AR2_LMS
        ) && n < 3
        {
            continue;
        }
        if matches!(tag, PRED_STEP_ANCHOR | PRED_MEDIAN_STRIDE_D1) && n < 4 {
            continue;
        }
        if tag == PRED_STRIDE_RLE {
            if let Some(payload) = encode_stride_rle(vals) {
                let score = payload.len();
                cands.push(Cand {
                    tag,
                    payload,
                    res: None,
                    stride: None,
                    score,
                });
            }
            continue;
        }
        if tag == PRED_STEP_ANCHOR {
            if let Some((res, step)) = encode_step_anchor(vals) {
                let payload = encode_residuals_svar(&res, Some(step));
                let score = payload.len();
                cands.push(Cand {
                    tag,
                    payload,
                    res: Some(res),
                    stride: Some(step),
                    score,
                });
            }
            continue;
        }
        if let Some((res, stride)) = predict_builtin(vals, tag) {
            let payload = encode_residuals_svar(&res, stride);
            let score = payload.len();
            cands.push(Cand {
                tag,
                payload,
                res: Some(res),
                stride,
                score,
            });
        }
    }

    cands.sort_by_key(|c| c.score);
    let mut best_idx = 0usize;
    let mut best_br_bytes = cands[0].payload.len();

    // For longer series (`n >= 32`), score top candidates with fast Brotli so we pick the
    // true LZ77/Huffman winner (matches R10's `n >= 32` discovery!).
    if n >= 32 {
        let top_k = cands.len().min(if n >= 128 { 6 } else { 4 });
        best_br_bytes = usize::MAX;
        for (i, c) in cands.iter().take(top_k).enumerate() {
            let sz = brotli_compress_fast(&c.payload, 4)
                .map(|b| b.len())
                .unwrap_or(c.payload.len());
            if sz < best_br_bytes {
                best_br_bytes = sz;
                best_idx = i;
            }
        }
    }

    // Evaluate `Act6F-Rng` for signal columns (`n >= 32`) when enabled
    if ctx.use_act6f && n >= 32 {
        let mut best_ent: Option<(u8, Vec<u8>, i64, Option<i64>, usize)> = None;
        for c in cands.iter().take(5) {
            if c.tag == PRED_STRIDE_RLE {
                continue;
            }
            let Some(ref res) = c.res else {
                continue;
            };
            let tail = &res[1..];
            if tail.iter().all(|&v| v == 0) {
                continue;
            }
            let blob = encode_act6f_rng(tail);
            let hdr_overhead = 3
                + if c.stride.is_some() { 2 } else { 0 }
                + if blob.len() >= 128 { 2 } else { 1 };
            let total_cost = blob.len() + hdr_overhead;
            if best_ent.as_ref().is_none_or(|b| total_cost < b.4) {
                best_ent = Some((c.tag, blob, res[0], c.stride, total_cost));
            }
        }
        if let Some((tag, blob, x0, stride, total_cost)) = best_ent {
            if total_cost + 2 < best_br_bytes {
                w.u8(100 + tag);
                w.u8(SIGNAL_CODER_ACT6F_RNG);
                if let Some(st) = stride {
                    w.svar(st);
                }
                w.svar(x0);
                w.uvar(blob.len() as u64);
                ctx.s_signal.bytes(&blob);
                if record_for_hooks {
                    ctx.prev_series.push(vals.to_vec());
                }
                return;
            }
        }
    }

    let best = &cands[best_idx];
    w.u8(best.tag);
    w.bytes(&best.payload);
    if record_for_hooks {
        ctx.prev_series.push(vals.to_vec());
    }
}

/// Decode an integer series encoded by `encode_int_series`.
pub fn decode_int_series(
    r: &mut ByteReader<'_>,
    count: usize,
    r_signal: &mut ByteReader<'_>,
    record_for_hooks: bool,
    hooks: &[&dyn ColumnPredictorHook],
    prev_series: &mut Vec<Vec<i64>>,
) -> Result<Vec<i64>> {
    if count > MAX_COL_ITEMS {
        return Err(EngineError::Limit("int series count exceeds limit"));
    }
    let tag = r.u8()?;
    if count == 0 {
        return Ok(Vec::new());
    }

    let decoded = if tag >= 100 {
        let pred_tag = tag - 100;
        let coder_id = r.u8()?;
        if coder_id != SIGNAL_CODER_ACT6F_RNG {
            return Err(EngineError::Unsupported("unsupported signal entropy coder id"));
        }
        if pred_tag >= 16 {
            let sub_tag = r.u8()?;
            let blob_len = r.uvar_usize()?;
            let blob = r_signal.bytes(blob_len)?;
            let residuals = decode_act6f_rng(blob, count)?;
            let hook = hooks
                .iter()
                .find(|h| h.id() == pred_tag)
                .ok_or(EngineError::Unsupported("missing custom ColumnPredictorHook"))?;
            let prev_refs: Vec<&[i64]> = prev_series.iter().map(|v| v.as_slice()).collect();
            hook.decode(sub_tag, &residuals, &prev_refs)?
        } else {
            let stride = if matches!(pred_tag, PRED_STEP_ANCHOR | PRED_MEDIAN_STRIDE_D1) {
                r.svar()?
            } else {
                0
            };
            let x0 = r.svar()?;
            let blob_len = r.uvar_usize()?;
            let blob = r_signal.bytes(blob_len)?;
            let tail = decode_act6f_rng(blob, count - 1)?;
            let mut full = Vec::with_capacity(count);
            full.push(x0);
            full.extend_from_slice(&tail);
            if pred_tag == PRED_STEP_ANCHOR {
                reconstruct_step_anchor(&full, stride)?
            } else {
                reconstruct_builtin(&full, pred_tag, stride)?
            }
        }
    } else if tag >= 16 {
        let sub_tag = r.u8()?;
        let mut residuals = Vec::new();
        residuals
            .try_reserve_exact(count)
            .map_err(|_| EngineError::Limit("out of memory in custom predictor decode"))?;
        for _ in 0..count {
            residuals.push(r.svar()?);
        }
        let hook = hooks
            .iter()
            .find(|h| h.id() == tag)
            .ok_or(EngineError::Unsupported("missing custom ColumnPredictorHook"))?;
        let prev_refs: Vec<&[i64]> = prev_series.iter().map(|v| v.as_slice()).collect();
        hook.decode(sub_tag, &residuals, &prev_refs)?
    } else if tag == PRED_STRIDE_RLE {
        let mut out = Vec::new();
        out.try_reserve_exact(count)
            .map_err(|_| EngineError::Limit("out of memory in stride-RLE decode"))?;
        out.push(r.svar()?);
        while out.len() < count {
            let d = r.svar()?;
            let run = r.uvar_usize()?;
            if run == 0 || out.len().saturating_add(run) > count {
                return Err(EngineError::Malformed("invalid stride-RLE run length"));
            }
            for _ in 0..run {
                let prev = *out.last().unwrap();
                out.push(prev.wrapping_add(d));
            }
        }
        out
    } else if tag == PRED_STEP_ANCHOR {
        let step = r.svar()?;
        let mut res = Vec::new();
        res.try_reserve_exact(count)
            .map_err(|_| EngineError::Limit("out of memory in step-anchor decode"))?;
        for _ in 0..count {
            res.push(r.svar()?);
        }
        reconstruct_step_anchor(&res, step)?
    } else {
        let stride = if tag == PRED_MEDIAN_STRIDE_D1 {
            r.svar()?
        } else {
            0
        };
        let mut res = Vec::new();
        res.try_reserve_exact(count)
            .map_err(|_| EngineError::Limit("out of memory in predictor decode"))?;
        for _ in 0..count {
            res.push(r.svar()?);
        }
        reconstruct_builtin(&res, tag, stride)?
    };

    if record_for_hooks {
        prev_series.push(decoded.clone());
    }
    Ok(decoded)
}

// ---------------------------------------------------------------------------
// Prefix + Counter String Series (`resource:0..N`, `obs-0001..obs-0999`, hex IDs)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct PrefixCounter {
    pub prefix: String,
    pub suffix: String,
    pub pad_width: usize,
    pub base: u8, // 10 or 16
    pub upper_hex: bool,
    pub nums: Vec<i64>,
}

pub fn try_parse_prefix_counter(vals: &[&str]) -> Option<PrefixCounter> {
    let n = vals.len();
    if n < 2 {
        return None;
    }
    // Find longest common prefix (byte-aligned on ASCII)
    let first = vals[0].as_bytes();
    let mut pfx_len = first.len();
    for s in &vals[1..] {
        let b = s.as_bytes();
        let lim = pfx_len.min(b.len());
        let mut k = 0;
        while k < lim && first[k] == b[k] {
            k += 1;
        }
        pfx_len = k;
    }
    // Back up prefix over trailing digits so full numeric token is captured
    while pfx_len > 0 && first[pfx_len - 1].is_ascii_digit() {
        pfx_len -= 1;
    }
    if !vals[0].is_char_boundary(pfx_len) {
        return None;
    }

    // Find longest common suffix after prefix
    let mut sfx_len = first.len() - pfx_len;
    for s in &vals[1..] {
        let b = s.as_bytes();
        let rem = b.len().saturating_sub(pfx_len);
        let lim = sfx_len.min(rem);
        let mut k = 0;
        while k < lim && first[first.len() - 1 - k] == b[b.len() - 1 - k] {
            k += 1;
        }
        sfx_len = k;
    }
    while sfx_len > 0 && first[first.len() - sfx_len].is_ascii_digit() {
        sfx_len -= 1;
    }
    if !vals[0].is_char_boundary(first.len() - sfx_len) {
        return None;
    }

    let prefix = &vals[0][..pfx_len];
    let suffix = &vals[0][first.len() - sfx_len..];

    // Try base 10 first
    if let Some(pc) = try_parse_radix(vals, prefix, suffix, 10, false) {
        return Some(pc);
    }
    // Try base 16 (lowercase / uppercase)
    if let Some(pc) = try_parse_radix(vals, prefix, suffix, 16, false) {
        return Some(pc);
    }
    try_parse_radix(vals, prefix, suffix, 16, true)
}

fn try_parse_radix(
    vals: &[&str],
    prefix: &str,
    suffix: &str,
    base: u8,
    upper_hex: bool,
) -> Option<PrefixCounter> {
    let pfx_len = prefix.len();
    let sfx_len = suffix.len();
    let mut nums = Vec::with_capacity(vals.len());
    let mut pad_width = 0usize;
    let mut any_leading_zero = false;
    let mut all_same_len = true;
    let first_mid_len = vals[0].len().checked_sub(pfx_len + sfx_len)?;
    if first_mid_len == 0 || first_mid_len > 15 {
        return None;
    }

    for &s in vals {
        let mid_end = s.len().checked_sub(sfx_len)?;
        if mid_end < pfx_len {
            return None;
        }
        let mid = &s[pfx_len..mid_end];
        if mid.is_empty() || mid.len() > 15 {
            return None;
        }
        if mid.len() != first_mid_len {
            all_same_len = false;
        }
        if mid.len() > 1 && mid.starts_with('0') {
            any_leading_zero = true;
        }
        let mut acc = 0i64;
        for &c in mid.as_bytes() {
            let d = match base {
                10 => {
                    if c.is_ascii_digit() {
                        (c - b'0') as i64
                    } else {
                        return None;
                    }
                }
                16 => {
                    if c.is_ascii_digit() {
                        (c - b'0') as i64
                    } else if !upper_hex && (b'a'..=b'f').contains(&c) {
                        (c - b'a' + 10) as i64
                    } else if upper_hex && (b'A'..=b'F').contains(&c) {
                        (c - b'A' + 10) as i64
                    } else {
                        return None;
                    }
                }
                _ => return None,
            };
            acc = acc.checked_mul(i64::from(base))?.checked_add(d)?;
        }
        nums.push(acc);
    }

    if any_leading_zero {
        if !all_same_len {
            return None;
        }
        pad_width = first_mid_len;
    }

    let pc = PrefixCounter {
        prefix: String::from(prefix),
        suffix: String::from(suffix),
        pad_width,
        base,
        upper_hex,
        nums,
    };
    // Strict round-trip verification before committing
    let recon = format_prefix_counter(&pc.prefix, &pc.suffix, pc.pad_width, pc.base, pc.upper_hex, &pc.nums);
    if recon.len() == vals.len() && recon.iter().zip(vals.iter()).all(|(a, b)| a == b) {
        Some(pc)
    } else {
        None
    }
}

pub fn format_prefix_counter(
    prefix: &str,
    suffix: &str,
    pad_width: usize,
    base: u8,
    upper_hex: bool,
    nums: &[i64],
) -> Vec<String> {
    let mut out = Vec::with_capacity(nums.len());
    let digits: &[u8; 16] = if upper_hex {
        b"0123456789ABCDEF"
    } else {
        b"0123456789abcdef"
    };
    let mut tmp = [0u8; 32];
    for &n in nums {
        let mut s = String::with_capacity(prefix.len() + suffix.len() + pad_width.max(8));
        s.push_str(prefix);
        let mut v = n.unsigned_abs();
        let mut k = 0usize;
        if v == 0 {
            tmp[k] = b'0';
            k += 1;
        } else {
            let b = u64::from(base);
            while v > 0 {
                tmp[k] = digits[(v % b) as usize];
                v /= b;
                k += 1;
            }
        }
        while k < pad_width {
            s.push('0');
            k += 1;
        }
        // Print digits in reverse (ignoring padding already pushed)
        let mut actual_k = 0usize;
        let mut v2 = n.unsigned_abs();
        if v2 == 0 {
            actual_k = 1;
        } else {
            let b = u64::from(base);
            while v2 > 0 {
                v2 /= b;
                actual_k += 1;
            }
        }
        for i in (0..actual_k).rev() {
            s.push(tmp[i] as char);
        }
        s.push_str(suffix);
        out.push(s);
    }
    out
}

// ---------------------------------------------------------------------------
// Space-Separated Numeric Series (`SampledData.data`)
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
pub struct ParsedNumSeries {
    pub scaled: Vec<i64>,
    pub decimals: u8,
    pub fixed_decimals: bool,
}

pub fn try_parse_num_series(s: &str) -> Option<ParsedNumSeries> {
    let parts: Vec<&str> = s.split(' ').collect();
    if parts.len() < 4 {
        return None;
    }
    let mut max_dec = 0usize;
    let mut all_same_dec = true;
    let mut first_dec: Option<usize> = None;

    for &tok in &parts {
        if tok.is_empty() || tok == "-0" {
            return None;
        }
        let b = tok.as_bytes();
        let start = if b[0] == b'-' { 1 } else { 0 };
        if start >= b.len() {
            return None;
        }
        let mut dot_pos: Option<usize> = None;
        for (i, &c) in b.iter().enumerate().skip(start) {
            if c == b'.' {
                if dot_pos.is_some() {
                    return None;
                }
                dot_pos = Some(i);
            } else if !c.is_ascii_digit() {
                return None;
            }
        }
        let int_end = dot_pos.unwrap_or(b.len());
        if int_end == start {
            return None;
        }
        // Reject leading zeros like "00" or "01"
        if int_end - start > 1 && b[start] == b'0' {
            return None;
        }
        let dec = if let Some(dp) = dot_pos {
            let d = b.len() - dp - 1;
            if d == 0 {
                return None;
            }
            d
        } else {
            0
        };
        if dec > 6 {
            return None;
        }
        if let Some(fd) = first_dec {
            if fd != dec {
                all_same_dec = false;
            }
        } else {
            first_dec = Some(dec);
        }
        if dec > max_dec {
            max_dec = dec;
        }
    }

    let fixed_decimals = max_dec > 0 && all_same_dec;
    let mut scaled = Vec::with_capacity(parts.len());
    for &tok in &parts {
        let neg = tok.starts_with('-');
        let body = if neg { &tok[1..] } else { tok };
        let (int_p, frac_p) = match body.find('.') {
            Some(dp) => (&body[..dp], &body[dp + 1..]),
            None => (body, ""),
        };
        let mut acc = 0i64;
        for &c in int_p.as_bytes() {
            acc = acc.checked_mul(10)?.checked_add((c - b'0') as i64)?;
        }
        for &c in frac_p.as_bytes() {
            acc = acc.checked_mul(10)?.checked_add((c - b'0') as i64)?;
        }
        for _ in frac_p.len()..max_dec {
            acc = acc.checked_mul(10)?;
        }
        if neg {
            acc = acc.checked_neg()?;
        }
        scaled.push(acc);
    }

    let recon = format_num_series(&scaled, max_dec as u8, fixed_decimals);
    if recon == s {
        Some(ParsedNumSeries {
            scaled,
            decimals: max_dec as u8,
            fixed_decimals,
        })
    } else {
        None
    }
}

pub fn format_num_series(scaled: &[i64], decimals: u8, fixed_decimals: bool) -> String {
    let mut out = String::with_capacity(scaled.len().saturating_mul(4));
    for (i, &v) in scaled.iter().enumerate() {
        if i > 0 {
            out.push(' ');
        }
        push_scaled_decimal(&mut out, v, decimals, fixed_decimals);
    }
    out
}

pub fn push_scaled_decimal(out: &mut String, v: i64, decimals: u8, fixed_decimals: bool) {
    if v < 0 {
        out.push('-');
    }
    let abs = v.unsigned_abs();
    if decimals == 0 {
        push_u64(out, abs);
        return;
    }
    let factor = 10u64.pow(u32::from(decimals));
    let int_part = abs / factor;
    let frac_part = abs % factor;
    push_u64(out, int_part);
    if !fixed_decimals && frac_part == 0 {
        return;
    }
    out.push('.');
    let mut buf = [b'0'; 16];
    let mut rem = frac_part;
    let dec = decimals as usize;
    for i in (0..dec).rev() {
        buf[i] = b'0' + ((rem % 10) as u8);
        rem /= 10;
    }
    let mut end = dec;
    if !fixed_decimals {
        while end > 1 && buf[end - 1] == b'0' {
            end -= 1;
        }
    }
    for &c in &buf[..end] {
        out.push(c as char);
    }
}

pub fn push_u64(out: &mut String, mut v: u64) {
    if v == 0 {
        out.push('0');
        return;
    }
    let mut buf = [0u8; 20];
    let mut k = 0usize;
    while v > 0 {
        buf[k] = b'0' + ((v % 10) as u8);
        v /= 10;
        k += 1;
    }
    for i in (0..k).rev() {
        out.push(buf[i] as char);
    }
}
