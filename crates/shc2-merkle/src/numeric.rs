//! Unified Numeric Series, Spatial Neighbor Matrix, and Calendar-Grid Predictors (`SPEC.md` §6).
//!
//! Uses symmetric `Wire` from `range.rs` so encoder and decoder share identical state transitions.

use crate::merkle::{CohortCalendarPrior, NeighborPredictor, SeriesPredictorSpec, SeriesRef};
#[cfg(feature = "encode")]
use crate::range::RangeEncoder;
use crate::range::{AdaptiveModel, BitModel, IntModel, Wire};
use serde_json::{Number, Value};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum SeriesPredMode { Const = 0, Delta1 = 1, DampedD2 = 2, Ar2Lms = 3, ModalStride = 4, McolLinear = 5, EmaQ8 = 6 }

impl SeriesPredMode {
    fn from_u32(v: u32) -> Self {
        match v {
            0 => Self::Const, 1 => Self::Delta1, 2 => Self::DampedD2, 3 => Self::Ar2Lms,
            4 => Self::ModalStride, 5 => Self::McolLinear, _ => Self::EmaQ8,
        }
    }
}

fn eval_mcol(spec: &SeriesPredictorSpec, sibs: &[&[i64]], idx: usize) -> i64 {
    let m = sibs.len() as i32;
    let mut acc = 0i64;
    for (r, w) in &spec.terms {
        // Keyed terms are resolved to positions before coding (`resolve_series_keys`); one that
        // names no earlier series contributes 0.
        let SeriesRef::Pos(r) = *r else { continue };
        let w = *w;
        let p = if r >= 0 { r } else { m + r };
        if p >= 0 && (p as usize) < sibs.len() && idx < sibs[p as usize].len() {
            acc = acc.saturating_add(sibs[p as usize][idx].saturating_mul(w as i64));
        }
    }
    let d = spec.divisor.max(1) as i64;
    match spec.rounding.as_str() {
        "floor" => acc.div_euclid(d),
        "round" => (if acc < 0 { -1 } else { 1 }) * ((acc.unsigned_abs() + d as u64 / 2) / d as u64) as i64,
        _ => acc / d,
    }
}

/// Forward (`encode=true`) or inverse (`encode=false`) residual transform for any `SeriesPredMode`.
fn transform_series(
    input: &[i64],
    mode: SeriesPredMode,
    stride: i64,
    mcol: Option<(&SeriesPredictorSpec, &[&[i64]])>,
    encode: bool,
) -> Vec<i64> {
    let n = input.len();
    let mut out = Vec::with_capacity(n);
    let (mut w0, mut w1, mut ema_q8) = (1024i64, 0i64, 0i64);
    for i in 0..n {
        let vals = if encode { input } else { &out };
        let pred = match mode {
            SeriesPredMode::Const => if i == 0 { 0 } else { vals[0] },
            SeriesPredMode::Delta1 => if i == 0 { 0 } else { vals[i - 1] },
            SeriesPredMode::DampedD2 => match i {
                0 => 0,
                1 => vals[0],
                _ => vals[i - 1] + ((vals[i - 1] - vals[i - 2]) * 3) / 4,
            },
            SeriesPredMode::Ar2Lms => match i {
                0 => 0,
                1 => vals[0],
                _ => {
                    let d1 = vals[i - 1] - vals[i - 2];
                    let d2 = if i >= 3 { vals[i - 2] - vals[i - 3] } else { d1 };
                    vals[i - 1] + ((w0 * d1 + w1 * d2) >> 10)
                }
            },
            SeriesPredMode::ModalStride => if i == 0 { 0 } else { vals[i - 1] + stride },
            SeriesPredMode::McolLinear => mcol.map_or(0, |(sp, sb)| eval_mcol(sp, sb, i)),
            SeriesPredMode::EmaQ8 => if i == 0 { 0 } else { (ema_q8 + 128) >> 8 },
        };
        let (val, err) = if encode { (input[i], input[i] - pred) } else { (pred + input[i], input[i]) };
        if mode == SeriesPredMode::Ar2Lms && i >= 2 {
            let d1 = vals[i - 1] - vals[i - 2];
            let d2 = if i >= 3 { vals[i - 2] - vals[i - 3] } else { d1 };
            let step = err.clamp(-64, 64);
            w0 = (w0 + ((step * d1.signum()) >> 2)).clamp(-2048, 2048);
            w1 = (w1 + ((step * d2.signum()) >> 2)).clamp(-2048, 2048);
        }
        if mode == SeriesPredMode::EmaQ8 {
            if i == 0 { ema_q8 = val << 8; } else { ema_q8 += ((val << 8) - ema_q8) >> 2; }
        }
        out.push(if encode { err } else { val });
    }
    out
}

#[cfg(feature = "encode")]
fn res_cost(res: &[i64]) -> u64 {
    res.iter().map(|&r| if r == 0 { 1 } else { 4 + (64 - (r.unsigned_abs() - 1).leading_zeros() as u64) }).sum()
}

#[cfg(feature = "encode")]
fn exact_series_cost(res: &[i64], len: usize) -> usize {
    if len <= 1 { return 0; }
    let min_r = res[1..].iter().copied().min().unwrap_or(0);
    let max_r = res[1..].iter().copied().max().unwrap_or(0);
    let tight_ok = max_r.saturating_sub(min_r) <= 30 && (-64..=64).contains(&min_r);
    if tight_ok {
        let span = (max_r - min_r) as usize + 1;
        if span == 1 { return 1; }
        let mut e = RangeEncoder::new();
        let mut sm = AdaptiveModel::uniform(span, 8);
        let mut w = Wire::Enc(&mut e);
        for &r in &res[1..] { w.sym(&mut sm, (r - min_r) as usize); }
        return e.finish().len();
    }
    let c_esc = {
        let mut e = RangeEncoder::new();
        let n_ctx = if len >= 64 { 3 } else { 1 };
        let mut sms = vec![AdaptiveModel::uniform(32, 8); n_ctx];
        let mut lim = IntModel::new();
        let mut w = Wire::Enc(&mut e);
        let mut prev_abs = 0u64;
        for &r in &res[1..] {
            let ctx = if n_ctx == 1 { 0 } else if prev_abs == 0 { 0 } else if prev_abs <= 3 { 1 } else { 2 };
            if (-15..=15).contains(&r) { w.sym(&mut sms[ctx], (r + 15) as usize); }
            else { w.sym(&mut sms[ctx], 31); w.int(&mut lim, r, 1); }
            prev_abs = r.unsigned_abs();
        }
        e.finish().len()
    };
    let c_im = {
        let mut e = RangeEncoder::new();
        let mut lim = IntModel::new();
        let mut w = Wire::Enc(&mut e);
        let mut pnz = 0usize;
        for &r in &res[1..] { w.int(&mut lim, r, pnz.min(3)); pnz = if r == 0 { 0 } else { (pnz + 1).min(3) }; }
        e.finish().len()
    };
    c_esc.min(c_im)
}

/// Whether a series may go through `code_int_series`: every predictor's intermediate arithmetic
/// stays inside `i64` when all values satisfy `|v| < 2^50`. Larger values are coded one by one.
pub fn series_safe(vals: &[i64]) -> bool {
    vals.iter().all(|v| v.unsigned_abs() < 1 << 50)
}

/// Symmetric encode/decode of a 1D integer series selecting best of 7 unified predictors (incl. Q8 EMA),
/// using tight `[lo..=hi]` `AdaptiveModel`, dry-run gated volatility-context `[-15..=15]+escape`, or local `IntModel`.
pub fn code_int_series(
    w: &mut Wire<'_, '_>,
    _im: &mut IntModel,
    vals: &mut Vec<i64>,
    len: usize,
    mcol_specs: &[SeriesPredictorSpec],
    siblings: &[&[i64]],
) {
    if len == 0 { return; }
    #[cfg(feature = "encode")]
    let (mut mode, mut stride, mut mcol_idx, mut res) = (SeriesPredMode::Delta1, 0i64, 0usize, Vec::new());
    #[cfg(not(feature = "encode"))]
    let (mut mode, mut stride, mut mcol_idx, res): (SeriesPredMode, i64, usize, Vec<i64>) = (SeriesPredMode::Delta1, 0, 0, Vec::new());
    #[cfg(feature = "encode")]
    if w.is_enc() {
        let mut counts = BTreeMap::new();
        for win in vals.windows(2) { *counts.entry(win[1] - win[0]).or_insert(0usize) += 1; }
        stride = counts.into_iter().max_by_key(|&(_, c)| c).map_or(0, |(d, _)| d);
        let mut cands: Vec<(u64, SeriesPredMode, usize, Vec<i64>)> = Vec::with_capacity(6 + mcol_specs.len());
        for cand in [SeriesPredMode::Delta1, SeriesPredMode::Const, SeriesPredMode::DampedD2, SeriesPredMode::Ar2Lms, SeriesPredMode::ModalStride, SeriesPredMode::EmaQ8] {
            let r = transform_series(vals, cand, stride, None, true);
            let c = res_cost(&r) + if cand == SeriesPredMode::ModalStride { 16 } else { 0 };
            cands.push((c, cand, 0, r));
        }
        if !siblings.is_empty() {
            for (mi, sp) in mcol_specs.iter().enumerate() {
                let r = transform_series(vals, SeriesPredMode::McolLinear, 0, Some((sp, siblings)), true);
                let c = res_cost(&r) + 8;
                cands.push((c, SeriesPredMode::McolLinear, mi, r));
            }
        }
        cands.sort_by_key(|x| x.0);
        if len >= 32 {
            let top = cands.len().min(3);
            let mut best_i = 0usize;
            let mut best_bytes = usize::MAX;
            for i in 0..top {
                let extra = if cands[i].1 == SeriesPredMode::ModalStride { 2 } else { 0 };
                let b = exact_series_cost(&cands[i].3, len) + extra;
                if b < best_bytes { best_bytes = b; best_i = i; }
            }
            let (_, m, mi, r) = cands.swap_remove(best_i);
            mode = m; mcol_idx = mi; res = r;
        } else {
            let (_, m, mi, r) = cands.swap_remove(0);
            mode = m; mcol_idx = mi; res = r;
        }
    }
    let mut local_im = IntModel::new();
    mode = SeriesPredMode::from_u32(w.uniform(mode as u32, 7));
    if mode == SeriesPredMode::ModalStride { stride = w.int(&mut local_im, stride, 0); }
    if mode == SeriesPredMode::McolLinear { mcol_idx = w.uniform(mcol_idx as u32, mcol_specs.len().max(1) as u32) as usize; }

    let mut coded_res = Vec::with_capacity(len);
    let r0 = w.int(&mut local_im, if w.is_enc() { res[0] } else { 0 }, 0);
    coded_res.push(r0);
    if len > 1 {
        let (min_r, max_r) = if w.is_enc() {
            (res[1..].iter().copied().min().unwrap_or(0), res[1..].iter().copied().max().unwrap_or(0))
        } else { (0, 0) };
        let tight_ok = w.is_enc() && max_r.saturating_sub(min_r) <= 30 && (-64..=64).contains(&min_r);
        if w.bit(tight_ok, 24000) {
            let lo = w.int(&mut local_im, min_r, 0);
            let span = w.uniform((max_r - min_r) as u32, 31) as usize + 1;
            if span == 1 {
                for _ in 1..len { coded_res.push(lo); }
            } else {
                let mut sm = AdaptiveModel::uniform(span, 8);
                for i in 1..len {
                    let sym = w.sym(&mut sm, if w.is_enc() { (res[i] - lo) as usize } else { 0 });
                    coded_res.push(lo + sym as i64);
                }
            }
        } else {
            // Exact dry-run comparison between volatility-context [-15..=15]+escape AdaptiveModel(32) vs local IntModel
            let n_ctx = if len >= 64 { 3 } else { 1 };
            #[cfg(feature = "encode")]
            let use_esc_in = if w.is_enc() {
                let mut e_esc = RangeEncoder::new();
                {
                    let mut sms = vec![AdaptiveModel::uniform(32, 8); n_ctx];
                    let mut lim = local_im.clone();
                    let mut we = Wire::Enc(&mut e_esc);
                    let mut prev_abs = 0u64;
                    for &r in &res[1..] {
                        let ctx = if n_ctx == 1 { 0 } else if prev_abs == 0 { 0 } else if prev_abs <= 3 { 1 } else { 2 };
                        if (-15..=15).contains(&r) { we.sym(&mut sms[ctx], (r + 15) as usize); }
                        else { we.sym(&mut sms[ctx], 31); we.int(&mut lim, r, 1); }
                        prev_abs = r.unsigned_abs();
                    }
                }
                let mut e_im = RangeEncoder::new();
                {
                    let mut lim = local_im.clone();
                    let mut wi = Wire::Enc(&mut e_im);
                    let mut pnz = 0usize;
                    for &r in &res[1..] { wi.int(&mut lim, r, pnz.min(3)); pnz = if r == 0 { 0 } else { (pnz + 1).min(3) }; }
                }
                e_esc.finish().len() < e_im.finish().len()
            } else { false };
            #[cfg(not(feature = "encode"))]
            let use_esc_in = false;
            if w.bit(use_esc_in, 24000) {
                let mut sms = vec![AdaptiveModel::uniform(32, 8); n_ctx];
                let mut prev_abs = 0u64;
                for i in 1..len {
                    let ctx = if n_ctx == 1 { 0 } else if prev_abs == 0 { 0 } else if prev_abs <= 3 { 1 } else { 2 };
                    let in_rng = w.is_enc() && (-15..=15).contains(&res[i]);
                    let sym = w.sym(&mut sms[ctx], if in_rng { (res[i] + 15) as usize } else { 31 });
                    let r = if sym < 31 { sym as i64 - 15 } else { w.int(&mut local_im, if w.is_enc() { res[i] } else { 0 }, 1) };
                    coded_res.push(r);
                    prev_abs = r.unsigned_abs();
                }
            } else {
                let mut prev_nz = 0usize;
                for i in 1..len {
                    let r = w.int(&mut local_im, if w.is_enc() { res[i] } else { 0 }, prev_nz.min(3));
                    coded_res.push(r);
                    prev_nz = if r == 0 { 0 } else { (prev_nz + 1).min(3) };
                }
            }
        }
    }
    let mcol = if mode == SeriesPredMode::McolLinear { mcol_specs.get(mcol_idx).map(|s| (s, siblings)) } else { None };
    *vals = transform_series(&coded_res, mode, stride, mcol, false);
}

// ---------------------------------------------------------------------------
// 2. Spatial Neighbor-Predictor Walk (KeySpace Int & Conditioned Bool Matrices)
// ---------------------------------------------------------------------------

fn prep_walk(n: usize, np: Option<&NeighborPredictor>) -> (Vec<usize>, Vec<bool>) {
    let perm = match np { Some(p) if p.order_perm.len() == n => p.order_perm.clone(), _ => (0..n).collect() };
    let mut resets = vec![false; n];
    if let Some(p) = np { for &r in &p.reset_indices { if r < n { resets[r] = true; } } }
    (perm, resets)
}

pub fn code_spatial_int_matrix(
    w: &mut Wire<'_, '_>,
    _im: &mut IntModel,
    vals: &mut Vec<i64>,
    n: usize,
    np: Option<&NeighborPredictor>,
    present_groups: Option<(&[bool], usize)>,
) {
    if n == 0 { return; }
    if !w.is_enc() { vals.resize(n, 0); }
    let (perm, resets) = prep_walk(n, np);
    // Cells of absent rows are never coded; both sides hold 0 there.
    if let Some((pres, sites)) = present_groups { for (cell, v) in vals.iter_mut().enumerate() { if !pres.get(cell / sites.max(1)).copied().unwrap_or(true) { *v = 0; } } }
    let mut local_im = IntModel::new();

    // Fast-path: all present cells equal to a single constant (e.g. all-zero recession matrix -> ~1 byte!)
    let const_in = if w.is_enc() {
        let mut first: Option<i64> = None;
        let mut ok = true;
        for &cell in &perm {
            if let Some((pres, sites)) = present_groups {
                if !pres.get(cell / sites.max(1)).copied().unwrap_or(true) { continue; }
            }
            match first {
                None => first = Some(vals[cell]),
                Some(v0) if vals[cell] != v0 => { ok = false; break; }
                _ => {}
            }
        }
        if ok { first } else { None }
    } else { None };
    if w.bit(const_in.is_some(), 48000) {
        let v0 = w.int(&mut local_im, const_in.unwrap_or(0), 0);
        for &cell in &perm {
            if let Some((pres, sites)) = present_groups {
                if !pres.get(cell / sites.max(1)).copied().unwrap_or(true) { continue; }
            }
            vals[cell] = v0;
        }
        return;
    }

    let mut nbrs: BTreeMap<usize, Vec<(usize, i64)>> = BTreeMap::new();
    if let Some(p) = np { for &[c, nb, wt] in &p.neighbors { nbrs.entry(c).or_default().push((nb, wt as i64)); } }

    // Precompute residuals on encoder to find tight [lo..=hi] AdaptiveModel(span)
    let (mut min_r, mut max_r, mut any_r) = (i64::MAX, i64::MIN, false);
    if w.is_enc() {
        let mut seen = vec![None::<i64>; n];
        let mut prev = 0i64;
        for (step, &cell) in perm.iter().enumerate() {
            if let Some((pres, sites)) = present_groups {
                if !pres.get(cell / sites.max(1)).copied().unwrap_or(true) { continue; }
            }
            let pred = spatial_pred(step, cell, &resets, &nbrs, &seen, prev);
            let r = vals[cell] - pred;
            min_r = min_r.min(r);
            max_r = max_r.max(r);
            any_r = true;
            seen[cell] = Some(vals[cell]);
            prev = vals[cell];
        }
    }
    let tight_ok = w.is_enc() && any_r && max_r.saturating_sub(min_r) <= 30 && (-64..=64).contains(&min_r);
    let use_tight = w.bit(tight_ok, 16000);
    let (lo, mut sm) = if use_tight {
        let lo = w.int(&mut local_im, if w.is_enc() { min_r } else { 0 }, 0);
        let span = w.uniform(if w.is_enc() { (max_r - min_r) as u32 } else { 0 }, 31) as usize + 1;
        (lo, AdaptiveModel::uniform(span, 16))
    } else {
        (0, AdaptiveModel::uniform(1, 8))
    };
    let mut dec_seen = vec![None::<i64>; n];
    let mut prev = 0i64;
    for (step, &cell) in perm.iter().enumerate() {
        if let Some((pres, sites)) = present_groups {
            if !pres.get(cell / sites.max(1)).copied().unwrap_or(true) { continue; }
        }
        let pred = spatial_pred(step, cell, &resets, &nbrs, &dec_seen, prev);
        let res = if use_tight {
            let sym = w.sym(&mut sm, if w.is_enc() { (vals[cell] - pred - lo) as usize } else { 0 });
            lo + sym as i64
        } else {
            w.int(&mut local_im, if w.is_enc() { vals[cell] - pred } else { 0 }, usize::from(!(step == 0 || resets[step])))
        };
        let v = pred + res;
        vals[cell] = v;
        dec_seen[cell] = Some(v);
        prev = v;
    }
}

fn spatial_pred(step: usize, cell: usize, resets: &[bool], nbrs: &BTreeMap<usize, Vec<(usize, i64)>>, seen: &[Option<i64>], prev: i64) -> i64 {
    if step == 0 || resets[step] { return 0; }
    if let Some(ns) = nbrs.get(&cell) {
        let (mut s, mut ws) = (0i64, 0i64);
        for &(nb, wt) in ns { if let Some(v) = seen.get(nb).and_then(|x| *x) { s += v * wt; ws += wt; } }
        if ws > 0 { return (s + ws / 2) / ws; }
    }
    prev
}

pub fn code_spatial_bool_matrix(
    w: &mut Wire<'_, '_>,
    vals: &mut Vec<bool>,
    n: usize,
    np: Option<&NeighborPredictor>,
    paired_int: Option<(&[i64], i64)>,
    present_groups: Option<(&[bool], usize)>,
) {
    if n == 0 { return; }
    if !w.is_enc() { vals.resize(n, false); }
    let (perm, resets) = prep_walk(n, np);
    // Cells of absent rows are never coded; both sides hold `false` there.
    if let Some((pres, sites)) = present_groups { for (cell, v) in vals.iter_mut().enumerate() { if !pres.get(cell / sites.max(1)).copied().unwrap_or(true) { *v = false; } } }
    let all_false_in = w.is_enc() && perm.iter().all(|&cell| {
        if let Some((pres, sites)) = present_groups {
            if !pres.get(cell / sites.max(1)).copied().unwrap_or(true) { return true; }
        }
        !vals[cell]
    });
    if w.bit(all_false_in, 32768) { return; }
    let mut models = [BitModel::default(); 4];
    if let Some(p) = np {
        for (k, &[c0, c1]) in &p.kt_init {
            if let Ok(i) = k.parse::<usize>() { if i < 4 { models[i] = BitModel::from_counts(c0, c1); } }
        }
    }
    let mut prev = false;
    for (step, &cell) in perm.iter().enumerate() {
        if step == 0 || resets[step] { prev = false; }
        if let Some((pres, sites)) = present_groups {
            if !pres.get(cell / sites.max(1)).copied().unwrap_or(true) { continue; }
        }
        let cond = paired_int.is_some_and(|(arr, thr)| arr.get(cell).copied().unwrap_or(0) >= thr);
        let b = w.bm(&mut models[((cond as usize) << 1) | (prev as usize)], vals[cell]);
        vals[cell] = b;
        prev = b;
    }
}

// ---------------------------------------------------------------------------
// 3. Exact JSON numbers, ISO dates, Calendar-Grid Sparse-Date Bitmap + Bayes Daily Set Matrix
// ---------------------------------------------------------------------------

/// The JSON text of a number exactly as it appeared in the input (`serde_json` is built with
/// `arbitrary_precision`, so a `Number` carries its source lexeme: `5.50`, `1e2`, `-0`).
pub fn num_text(v: &Value) -> Option<String> {
    v.as_number().map(Number::to_string)
}

/// `Some(i)` iff the value is a JSON number whose text is exactly the decimal form of `i`
/// (no fraction, exponent or `-0`).
pub fn exact_i64(v: &Value) -> Option<i64> {
    let t = num_text(v)?;
    let i: i64 = t.parse().ok()?;
    (i.to_string() == t).then_some(i)
}

/// Decimal lexeme `-?(0|[1-9][0-9]*)(\.[0-9]+)?` as `(mantissa, scale)` with
/// `text == fmt_dec_text(mantissa, scale)`; `None` for exponent forms, `-0`, `-0.0`,
/// more than 18 fraction digits or a mantissa outside `i64`.
pub fn parse_dec(v: &Value) -> Option<(i64, u8)> {
    let t = num_text(v)?;
    let (int_part, frac) = match t.split_once('.') { Some((a, b)) => (a, b), None => (t.as_str(), "") };
    if frac.len() > 18 || !frac.bytes().all(|c| c.is_ascii_digit()) || (t.contains('.') && frac.is_empty()) { return None; }
    let digits = int_part.strip_prefix('-').unwrap_or(int_part);
    if digits.is_empty() || !digits.bytes().all(|c| c.is_ascii_digit()) { return None; }
    let mant: i64 = format!("{int_part}{frac}").parse().ok()?;
    let scale = frac.len() as u8;
    (fmt_dec_text(mant, scale) == t).then_some((mant, scale))
}

/// Text of the decimal `mant / 10^scale` with exactly `scale` fraction digits.
pub fn fmt_dec_text(mant: i64, scale: u8) -> String {
    let mut digits = mant.unsigned_abs().to_string();
    let sign = if mant < 0 { "-" } else { "" };
    if scale == 0 { return format!("{sign}{digits}"); }
    let sc = scale as usize;
    if digits.len() <= sc { digits = format!("{}{digits}", "0".repeat(sc + 1 - digits.len())); }
    let cut = digits.len() - sc;
    format!("{sign}{}.{}", &digits[..cut], &digits[cut..])
}

/// The JSON number whose text is `fmt_dec_text(mant, scale)`.
pub fn fmt_dec(mant: i64, scale: u8) -> Value {
    num_from_text(&fmt_dec_text(mant, scale))
}

pub fn num_from_text(t: &str) -> Value {
    t.parse::<Number>().map(Value::Number).unwrap_or(Value::Null)
}

/// Time-zone offset as one `i16`: `TZ_NONE` (no offset), `TZ_Z` (`Z`), `TZ_NEG0` (`-00:00`),
/// otherwise signed minutes east of UTC (`0` is `+00:00`).
/// Longest fractional-second part coded numerically; longer values are coded as text.
pub const MAX_FRAC_DIGITS: usize = 1000;
pub const TZ_NONE: i16 = i16::MIN;
pub const TZ_Z: i16 = i16::MIN + 1;
pub const TZ_NEG0: i16 = i16::MIN + 2;

/// An ISO 8601 / FHIR `date`, `dateTime` or `instant` value split into exactly reconstructible
/// parts: precision (`date_prec` 0 = year, 1 = year-month, 2 = full date; then `has_time`,
/// `has_sec`), the day ordinal (first day of the year / month for partial dates), minute of day,
/// seconds `0..=60`, the fractional-second digits (any length) and the offset.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedIsoDate {
    pub day_ord: i32,
    pub date_prec: u8,
    pub has_time: bool,
    pub minute_of_day: u16,
    pub has_sec: bool,
    pub sec: u8,
    pub frac: String,
    pub tz: i16,
}

impl Default for ParsedIsoDate {
    fn default() -> Self {
        Self { day_ord: 0, date_prec: 2, has_time: false, minute_of_day: 0, has_sec: false, sec: 0, frac: String::new(), tz: TZ_NONE }
    }
}

/// Parses `YYYY`, `YYYY-MM`, `YYYY-MM-DD` and `YYYY-MM-DDThh:mm[:ss[.f+]][Z|±hh:mm]`; succeeds
/// only when `format_iso_date` reproduces the input exactly. Works on bytes, so any non-ASCII
/// input is simply rejected.
pub fn parse_iso_date(s: &str) -> Option<ParsedIsoDate> {
    let b = s.as_bytes();
    let dig = |i: usize, n: usize| -> Option<u32> {
        let sl = b.get(i..i + n)?;
        let mut v = 0u32;
        for &c in sl {
            if !c.is_ascii_digit() { return None; }
            v = v * 10 + u32::from(c - b'0');
        }
        Some(v)
    };
    let y = dig(0, 4)? as i32;
    let mut p = ParsedIsoDate::default();
    if b.len() == 4 {
        p.date_prec = 0;
        p.day_ord = days_from_civil(y, 1, 1);
    } else {
        if b[4] != b'-' { return None; }
        let m = dig(5, 2)?;
        if !(1..=12).contains(&m) { return None; }
        if b.len() == 7 {
            p.date_prec = 1;
            p.day_ord = days_from_civil(y, m, 1);
        } else {
            if b.get(7) != Some(&b'-') { return None; }
            let d = dig(8, 2)?;
            if !(1..=31).contains(&d) { return None; }
            p.day_ord = days_from_civil(y, m, d);
            if b.len() > 10 {
                if b[10] != b'T' || b.get(13) != Some(&b':') { return None; }
                let (hh, mm) = (dig(11, 2)?, dig(14, 2)?);
                if hh >= 24 || mm >= 60 { return None; }
                p.has_time = true;
                p.minute_of_day = (hh * 60 + mm) as u16;
                let mut pos = 16;
                if b.get(pos) == Some(&b':') {
                    let sec = dig(pos + 1, 2)?;
                    if sec > 60 { return None; }
                    p.has_sec = true;
                    p.sec = sec as u8;
                    pos += 3;
                    if b.get(pos) == Some(&b'.') {
                        let st = pos + 1;
                        pos = st;
                        while pos < b.len() && b[pos].is_ascii_digit() { pos += 1; }
                        if pos == st || pos - st > MAX_FRAC_DIGITS { return None; }
                        p.frac = s[st..pos].to_owned();
                    }
                }
                p.tz = match &b[pos..] {
                    [] => TZ_NONE,
                    [b'Z'] => TZ_Z,
                    [sg @ (b'+' | b'-'), _, _, b':', _, _] => {
                        let (oh, om) = (dig(pos + 1, 2)?, dig(pos + 4, 2)?);
                        if oh >= 24 || om >= 60 { return None; }
                        let off = (oh * 60 + om) as i16;
                        if *sg == b'-' { if off == 0 { TZ_NEG0 } else { -off } } else { off }
                    }
                    _ => return None,
                };
            }
        }
    }
    (format_iso_date(&p) == s).then_some(p)
}

pub fn format_tz(tz: i16) -> String {
    match tz {
        TZ_NONE => String::new(),
        TZ_Z => "Z".into(),
        TZ_NEG0 => "-00:00".into(),
        off => format!("{}{:02}:{:02}", if off < 0 { '-' } else { '+' }, off.unsigned_abs() / 60, off.unsigned_abs() % 60),
    }
}

pub fn format_iso_date(p: &ParsedIsoDate) -> String {
    let (y, m, d) = civil_from_days(p.day_ord);
    match p.date_prec {
        0 => return format!("{y:04}"),
        1 => return format!("{y:04}-{m:02}"),
        _ => {}
    }
    if !p.has_time { return format!("{y:04}-{m:02}-{d:02}"); }
    let (hh, mm) = (p.minute_of_day / 60, p.minute_of_day % 60);
    let tz = format_tz(p.tz);
    if !p.has_sec { return format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}{tz}"); }
    let frac = if p.frac.is_empty() { String::new() } else { format!(".{}", p.frac) };
    format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{:02}{frac}{tz}", p.sec)
}

pub fn days_from_civil(y: i32, m: u32, d: u32) -> i32 {
    let y = y - i32::from(m <= 2);
    let era = y.div_euclid(400);
    let yoe = (y - era * 400) as u32;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    era * 146097 + (yoe * 365 + yoe / 4 - yoe / 100 + doy) as i32 - 719468
}

pub fn civil_from_days(z: i32) -> (i32, u32, u32) {
    let z = z + 719468;
    let era = z.div_euclid(146097);
    let doe = (z - era * 146097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe as i32 + era * 400 + i32::from(m <= 2), m, doy - (153 * mp + 2) / 5 + 1)
}

fn wrap_delta_1440(m: i32, r: i32) -> i32 {
    let mut d = (m - r).rem_euclid(1440);
    if d > 720 { d -= 1440; }
    d
}

/// Shared date/time coder state: cross-cohort day references, the sticky offset and its MTF
/// cache, and the adaptive models for precision and fractional seconds. Used by every date coder
/// (single values, calendar grids, timestamp series).
#[derive(Clone, Debug)]
pub struct CalSharedState {
    pub base_day: Option<i32>,
    pub active_by_key: BTreeMap<String, (i32, Vec<bool>)>,
    /// Ordered list of previously decoded cohort `(d_min, active)` bitmaps for generic disjoint-day skipping.
    pub active_history: Vec<(i32, Vec<bool>)>,
    /// Already-decoded minute-of-day per `day_ord` for cross-cohort time-of-day prediction.
    pub day_refs: BTreeMap<i32, Vec<i32>>,
    /// A bounded sorted union of earlier columns' distinct whole-second instants.
    instants: Vec<i64>,
    pub last_day: i32,
    pub last_tz: i16,
    pub seen_tz: Vec<i16>,
    pub tz_m: BitModel,
    pub tz_seen_m: BitModel,
    pub tz_kind_m: AdaptiveModel,
    pub tz_q15_m: BitModel,
    pub prec_m: AdaptiveModel,
    pub frac_len_m: AdaptiveModel,
    pub frac_zero_m: BitModel,
    pub frac_im: IntModel,
}

impl Default for CalSharedState { fn default() -> Self { Self::new() } }

impl CalSharedState {
    pub fn new() -> Self {
        Self {
            base_day: None,
            active_by_key: BTreeMap::new(),
            active_history: Vec::new(),
            day_refs: BTreeMap::new(),
            instants: Vec::new(),
            last_day: 19723,
            last_tz: TZ_NONE,
            seen_tz: Vec::new(),
            tz_m: BitModel::from_p0(4000, 32),
            tz_seen_m: BitModel::from_p0(16000, 32),
            tz_kind_m: AdaptiveModel::from_weights(&[4, 8, 1, 4], 8),
            tz_q15_m: BitModel::from_p0(60000, 32),
            prec_m: AdaptiveModel::from_weights(&[1, 1, 30], 8),
            frac_len_m: AdaptiveModel::from_weights(&[2, 2, 8, 2, 2, 4, 1, 1, 2, 1, 1, 1, 1, 1, 1, 1], 8),
            frac_zero_m: BitModel::from_p0(32768, 32),
            frac_im: IntModel::new(),
        }
    }
}

/// Offset: sticky "same as the last offset" bit, else a hit in the 16-entry MTF cache of offsets,
/// else the kind (none / `Z` / `-00:00` / offset) and the offset in minutes.
pub fn code_tz(w: &mut Wire<'_, '_>, tz: &mut i16, cal: &mut CalSharedState) {
    if w.bm(&mut cal.tz_m, *tz == cal.last_tz) {
        *tz = cal.last_tz;
        return;
    }
    let spos = cal.seen_tz.iter().position(|z| z == tz);
    // The front is always the offset excluded by the same-as-last miss.
    if cal.seen_tz.len() > 1 && w.bm(&mut cal.tz_seen_m, spos.is_some()) {
        let idx = 1 + w.uniform(spos.unwrap_or(1).saturating_sub(1) as u32, (cal.seen_tz.len() - 1) as u32) as usize;
        let z = cal.seen_tz.remove(idx);
        cal.seen_tz.insert(0, z);
        *tz = z;
    } else {
        let kind_in = match *tz { TZ_NONE => 0, TZ_Z => 1, TZ_NEG0 => 2, _ => 3 };
        *tz = match w.sym(&mut cal.tz_kind_m, kind_in) {
            0 => TZ_NONE,
            1 => TZ_Z,
            2 => TZ_NEG0,
            _ => {
                let off = if kind_in == 3 { i32::from(*tz) } else { 0 };
                if w.bm(&mut cal.tz_q15_m, off.rem_euclid(15) != 0) {
                    (w.uniform((off + 1439).clamp(0, 2878) as u32, 2879) as i32 - 1439) as i16
                } else {
                    (w.uniform((off / 15 + 96).clamp(0, 192) as u32, 193) as i32 - 96) as i16 * 15
                }
            }
        };
        if cal.seen_tz.len() >= 16 { cal.seen_tz.pop(); }
        cal.seen_tz.insert(0, *tz);
    }
    cal.last_tz = *tz;
}

/// Fractional-second digits (called only when present): digit count, an all-zero bit, then the
/// digits as base-10^9 chunks coded uniformly.
pub fn code_frac(w: &mut Wire<'_, '_>, frac: &mut String, cal: &mut CalSharedState) {
    let n_in = frac.len().max(1);
    let mut n = w.sym(&mut cal.frac_len_m, (n_in - 1).min(15)) + 1;
    if n == 16 { n = (16 + w.u64(&mut cal.frac_im, n_in.saturating_sub(16) as u64, 0) as usize).min(MAX_FRAC_DIGITS); }
    if w.bm(&mut cal.frac_zero_m, frac.bytes().all(|c| c == b'0')) {
        *frac = "0".repeat(n);
        return;
    }
    let src = std::mem::take(frac);
    let mut out = String::with_capacity(n);
    let mut st = 0usize;
    while st < n {
        let k = (n - st).min(9);
        let v_in: u32 = src.get(st..st + k).and_then(|x| x.parse().ok()).unwrap_or(0);
        let v = w.uniform(v_in, 10u32.pow(k as u32));
        out.push_str(&format!("{v:0k$}"));
        st += k;
    }
    *frac = out;
}

/// One date/time value of any precision. Days are delta-coded against `cal.last_day` (years and
/// months against its year / month for partial dates).
pub fn code_date(w: &mut Wire<'_, '_>, p: &mut ParsedIsoDate, cal: &mut CalSharedState, im: &mut IntModel) {
    p.date_prec = w.sym(&mut cal.prec_m, p.date_prec as usize) as u8;
    let (ly, lm, _) = civil_from_days(cal.last_day);
    match p.date_prec {
        0 => {
            let (y_in, _, _) = civil_from_days(p.day_ord);
            let y = ly + w.int(im, i64::from(y_in - ly), 2) as i32;
            p.day_ord = days_from_civil(y, 1, 1);
        }
        1 => {
            let (y_in, m_in, _) = civil_from_days(p.day_ord);
            let base = ly * 12 + lm as i32 - 1;
            let mi = base + w.int(im, i64::from(y_in * 12 + m_in as i32 - 1 - base), 2) as i32;
            p.day_ord = days_from_civil(mi.div_euclid(12), mi.rem_euclid(12) as u32 + 1, 1);
        }
        _ => {
            p.day_ord = cal.last_day + w.int(im, i64::from(p.day_ord - cal.last_day), 2) as i32;
        }
    }
    cal.last_day = p.day_ord;
    p.has_time = p.date_prec == 2 && w.bit(p.has_time, 32768);
    if !p.has_time {
        *p = ParsedIsoDate { day_ord: p.day_ord, date_prec: p.date_prec, ..Default::default() };
        return;
    }
    p.minute_of_day = w.uniform(u32::from(p.minute_of_day), 1440) as u16;
    p.has_sec = w.bit(p.has_sec, 32768);
    if p.has_sec {
        p.sec = if w.bit(p.sec == 0, 8000) { 0 } else { w.uniform(u32::from(p.sec), 61) as u8 };
        if w.bit(!p.frac.is_empty(), 60000) { code_frac(w, &mut p.frac, cal); } else { p.frac.clear(); }
    } else {
        p.sec = 0;
        p.frac.clear();
    }
    code_tz(w, &mut p.tz, cal);
}

fn code_cal_days_bitmap(
    w: &mut Wire<'_, '_>,
    im: &mut IntModel,
    dates: &mut Vec<ParsedIsoDate>,
    len: usize,
    prior: Option<&CohortCalendarPrior>,
    cond_cohort: Option<&(i32, Vec<bool>)>,
    history: &[(i32, Vec<bool>)],
    base_hint: Option<i32>,
) -> (i32, Vec<bool>) {
    let d_min_in = dates.iter().map(|x| x.day_ord).min().unwrap_or(0);
    let span_in = dates.iter().map(|x| x.day_ord).max().unwrap_or(d_min_in) - d_min_in + 1;
    let base = base_hint.unwrap_or(0);
    let d_min = base + w.int(im, (d_min_in - base) as i64, 0) as i32;
    // Grid spans are limited by `max_span_days`; a larger decoded span only comes from a corrupt card.
    let span = (w.u64(im, (span_in.max(1) - 1) as u64, 0) as usize).min(1 << 20) + 1;

    let mut counts = vec![0u32; span];
    if w.is_enc() { for p in dates.iter() { counts[(p.day_ord - d_min) as usize] += 1; } }

    // Generic disjoint-cohort skip: if a previously decoded cohort is strictly disjoint with this one
    // (and overlaps at least 8 days in this span), skip coding all days where that cohort was active!
    let disj_in: Option<usize> = if w.is_enc() && !history.is_empty() {
        history.iter().enumerate().filter_map(|(hi, (hd0, ha))| {
            let mut skipped = 0usize;
            for d in 0..span {
                let off = d_min + d as i32 - *hd0;
                if off >= 0 && ha.get(off as usize).copied().unwrap_or(false) {
                    if counts[d] > 0 { return None; }
                    skipped += 1;
                }
            }
            if skipped >= 8 { Some((skipped, hi)) } else { None }
        }).max_by_key(|&(sk, _)| sk).map(|(_, hi)| hi)
    } else { None };
    let disj_cohort: Option<&(i32, Vec<bool>)> = if !history.is_empty() && w.bit(disj_in.is_some(), 56000) {
        let hi = w.uniform(disj_in.unwrap_or(0) as u32, history.len() as u32) as usize;
        history.get(hi)
    } else { None };

    let mut kt = [BitModel::default(); 8];
    let (lag, win) = prior.map_or((0, 0), |p| (p.periodic_lag as usize, p.periodic_window as usize));
    if let Some(p) = prior {
        for (k, &[c0, c1]) in &p.kt_init {
            if k.len() == 2 {
                let idx = (usize::from(k.as_bytes()[0] == b'1') << 1) | usize::from(k.as_bytes()[1] == b'1');
                kt[idx] = BitModel::from_counts(c0, c1);
                kt[idx + 4] = if cond_cohort.is_some() { BitModel::from_counts(2, 2) } else { kt[idx] };
            }
        }
    }
    let mut active = vec![false; span];
    for d in 0..span {
        if let Some((hd0, ha)) = disj_cohort {
            let off = d_min + d as i32 - *hd0;
            if off >= 0 && ha.get(off as usize).copied().unwrap_or(false) {
                active[d] = false;
                continue;
            }
        }
        let prev = d > 0 && active[d - 1];
        let lag_hit = lag > 0 && d >= lag && (d.saturating_sub(lag + win)..=(d + win).saturating_sub(lag).min(d - 1)).any(|k| active[k]);
        let cond_hit = cond_cohort.is_some_and(|(cd0, cd)| {
            let off = d_min + d as i32 - *cd0;
            off >= 0 && cd.get(off as usize).copied().unwrap_or(false)
        });
        let ctx = (usize::from(cond_hit) << 2) | (usize::from(lag_hit) << 1) | usize::from(prev);
        active[d] = w.bm(&mut kt[ctx], counts[d] > 0);
    }

    let extras_in: Vec<u32> = counts.iter().filter(|&&c| c > 0).map(|&c| c - 1).collect();
    let n_act = active.iter().filter(|&&b| b).count();
    let all_same = w.bit(extras_in.first().is_some_and(|&f| extras_in.iter().all(|&x| x == f)), 32768);
    let mut extras = Vec::with_capacity(n_act);
    if all_same {
        let v = w.u64(im, extras_in.first().copied().unwrap_or(0) as u64, 1) as u32;
        extras.resize(n_act, v);
    } else {
        let max_ex_in = extras_in.iter().copied().max().unwrap_or(0);
        if w.bit(max_ex_in <= 15, 16000) {
            let mx = w.uniform(max_ex_in.min(15), 16) as usize;
            let mut em = AdaptiveModel::uniform(mx + 1, 8);
            for i in 0..n_act { extras.push(w.sym(&mut em, extras_in.get(i).copied().unwrap_or(0) as usize) as u32); }
        } else {
            for i in 0..n_act { extras.push(w.u64(im, extras_in.get(i).copied().unwrap_or(0) as u64, 1) as u32); }
        }
    }
    // Both sides rebuild the day ordinals from what was coded (the input is non-decreasing, so
    // this is the input's own order); the time fields are coded afterwards.
    let mut rebuilt: Vec<ParsedIsoDate> = Vec::with_capacity(dates.len().max(n_act));
    let mut src = std::mem::take(dates).into_iter();
    let mut ei = 0;
    for (d, &act) in active.iter().enumerate() {
        if act {
            // The column has `len` values; a corrupt card cannot make the day counts exceed it.
            for _ in 0..(1 + extras[ei] as usize).min(len.saturating_sub(rebuilt.len())) {
                let mut p = src.next().unwrap_or_default();
                p.day_ord = d_min + d as i32;
                p.date_prec = 2;
                rebuilt.push(p);
            }
            ei += 1;
        }
    }
    rebuilt.resize(len, ParsedIsoDate { day_ord: d_min, ..Default::default() });
    *dates = rebuilt;
    (d_min, active)
}

fn code_cal_days_deltas(w: &mut Wire<'_, '_>, im: &mut IntModel, dates: &mut Vec<ParsedIsoDate>, len: usize, base_hint: Option<i32>) -> (i32, Vec<bool>) {
    dates.resize(len, ParsedIsoDate::default());
    let base = base_hint.unwrap_or(0);
    let mut cur = base + w.int(im, (dates[0].day_ord - base) as i64, 0) as i32;
    dates[0].day_ord = cur;
    let d_min = cur;
    let mut dim = IntModel::new();
    for i in 1..len {
        let d = w.u64(&mut dim, (dates[i].day_ord - cur).max(0) as u64, 1) as i32;
        cur += d;
        dates[i].day_ord = cur;
    }
    let span = (i64::from(cur) - i64::from(d_min) + 1).clamp(1, 1 << 40) as usize;
    let mut active = vec![false; span.min(10001)];
    if span <= 10001 {
        for p in dates.iter() { if let Some(a) = usize::try_from(i64::from(p.day_ord) - i64::from(d_min)).ok().and_then(|i| active.get_mut(i)) { *a = true; } }
    }
    (d_min, active)
}

/// Calendar-grid coder with dry-run bit-cost gate (bitmap vs day-deltas), cross-cohort `day_refs[d]`,
/// slot circular-EMA time-of-day, and sticky cross-cohort offset. All values have full-date precision.
pub fn code_calendar_grid(
    w: &mut Wire<'_, '_>,
    im: &mut IntModel,
    dates: &mut Vec<ParsedIsoDate>,
    len: usize,
    prior: Option<&CohortCalendarPrior>,
    cond_cohort: Option<&(i32, Vec<bool>)>,
    cal: &mut CalSharedState,
) -> (i32, Vec<bool>) {
    // Dry-run exact bit-cost gate between KT bitmap vs day-delta coding
    #[cfg(feature = "encode")]
    let use_bitmap_in = if w.is_enc() {
        let mut e_bmp = RangeEncoder::new();
        let mut im_b = im.clone();
        let mut d_b = dates.clone();
        code_cal_days_bitmap(&mut Wire::Enc(&mut e_bmp), &mut im_b, &mut d_b, len, prior, cond_cohort, &cal.active_history, cal.base_day);
        let c_bmp = e_bmp.finish().len();

        let mut e_del = RangeEncoder::new();
        let mut im_d = im.clone();
        let mut d_d = dates.clone();
        code_cal_days_deltas(&mut Wire::Enc(&mut e_del), &mut im_d, &mut d_d, len, cal.base_day);
        let c_del = e_del.finish().len();
        c_bmp <= c_del
    } else { false };
    #[cfg(not(feature = "encode"))]
    let use_bitmap_in = false;

    let (d_min, active) = if w.bit(use_bitmap_in, 16000) {
        code_cal_days_bitmap(w, im, dates, len, prior, cond_cohort, &cal.active_history, cal.base_day)
    } else {
        code_cal_days_deltas(w, im, dates, len, cal.base_day)
    };
    if !active.is_empty() && cal.active_history.len() < 32 {
        cal.active_history.push((d_min, active.clone()));
    }

    let any_time = w.bit(dates.iter().any(|p| p.has_time), 32768);
    if !any_time {
        for p in dates.iter_mut() { *p = ParsedIsoDate { day_ord: p.day_ord, ..Default::default() }; }
        return (d_min, active);
    }
    let all_time = w.bit(dates.iter().all(|p| p.has_time), 32768);
    let any_sec = w.bit(dates.iter().any(|p| p.has_sec), 32768);
    let all_sec_zero = if any_sec {
        w.bit(dates.iter().filter(|p| p.has_time).all(|p| p.has_sec && p.sec == 0), 8000)
    } else { false };
    let all_has_sec = if any_sec && !all_sec_zero {
        w.bit(dates.iter().filter(|p| p.has_time).all(|p| p.has_sec), 8000)
    } else { all_sec_zero };
    let any_frac = any_sec && w.bit(dates.iter().any(|p| !p.frac.is_empty()), 32768);
    let mut slot_ema: BTreeMap<usize, i32> = BTreeMap::new();
    let mut tod_im = IntModel::new();
    let mut ref_hit_m = BitModel::from_p0(24000, 32);
    let mut near_ref_m = BitModel::from_p0(48000, 32);
    let mut sec_zero_m = BitModel::from_p0(8000, 32);
    let (mut cur_day, mut slot_idx) = (i32::MIN, 0usize);
    for p in dates.iter_mut() {
        if p.day_ord != cur_day { cur_day = p.day_ord; slot_idx = 0; } else { slot_idx += 1; }
        p.has_time = if all_time { true } else { w.bit(p.has_time, 32768) };
        if !p.has_time {
            *p = ParsedIsoDate { day_ord: p.day_ord, ..Default::default() };
            continue;
        }

        // Cross-cohort `day_refs[d]` exact-minute hit OR near-ref residual prediction
        let mut coded_via_ref = false;
        let mut near_pred: Option<i32> = None;
        if let Some(refs) = cal.day_refs.get(&p.day_ord) {
            if !refs.is_empty() {
                let exact_pos = if w.is_enc() { refs.iter().position(|&m| m == p.minute_of_day as i32) } else { None };
                if w.bm(&mut ref_hit_m, exact_pos.is_some()) {
                    let idx = w.uniform(exact_pos.unwrap_or(0) as u32, refs.len() as u32) as usize;
                    p.minute_of_day = refs[idx] as u16;
                    coded_via_ref = true;
                } else {
                    let slot_pred = slot_ema.get(&slot_idx).copied().unwrap_or(480);
                    let best_ref = if w.is_enc() {
                        refs.iter().enumerate()
                            .min_by_key(|&(_, &rm)| wrap_delta_1440(p.minute_of_day as i32, rm).abs())
                            .filter(|&(_, &rm)| {
                                let dr = wrap_delta_1440(p.minute_of_day as i32, rm).abs();
                                let ds = wrap_delta_1440(p.minute_of_day as i32, slot_pred).abs();
                                dr <= 30 && dr * 2 < ds
                            }).map(|(i, _)| i)
                    } else { None };
                    if w.bm(&mut near_ref_m, best_ref.is_some()) {
                        let idx = w.uniform(best_ref.unwrap_or(0) as u32, refs.len() as u32) as usize;
                        near_pred = Some(refs[idx]);
                    }
                }
            }
        }
        if !coded_via_ref {
            let pred_m = near_pred.unwrap_or_else(|| slot_ema.get(&slot_idx).copied().unwrap_or(480));
            let delta = w.int(&mut tod_im, wrap_delta_1440(p.minute_of_day as i32, pred_m) as i64, slot_idx.min(3)) as i32;
            p.minute_of_day = (pred_m + delta).rem_euclid(1440) as u16;
            if near_pred.is_none() {
                if !slot_ema.contains_key(&slot_idx) {
                    slot_ema.insert(slot_idx, p.minute_of_day as i32);
                } else if delta.abs() <= 180 {
                    slot_ema.insert(slot_idx, (pred_m + delta / 4).rem_euclid(1440));
                }
            }
            let refs = cal.day_refs.entry(p.day_ord).or_default();
            if !refs.contains(&(p.minute_of_day as i32)) && refs.len() < 8 { refs.push(p.minute_of_day as i32); }
        }
        if !any_sec {
            p.has_sec = false;
            p.sec = 0;
        } else if all_sec_zero {
            p.has_sec = true;
            p.sec = 0;
        } else {
            p.has_sec = if all_has_sec { true } else { w.bit(p.has_sec, 32768) };
            p.sec = if !p.has_sec { 0 } else if w.bm(&mut sec_zero_m, p.sec == 0) { 0 } else { w.uniform(p.sec as u32, 61) as u8 };
        }
        code_tz(w, &mut p.tz, cal);
    }
    if any_frac { code_fractions(w, dates, cal); }
    (d_min, active)
}

/// Shared precision and repeated fractions are properties of the
/// column, independent of the cadence of its whole-second instants.
fn code_fractions(w: &mut Wire<'_, '_>, dates: &mut [ParsedIsoDate], cal: &mut CalSharedState) {
    let Some(first) = dates.iter().find(|p| p.has_sec) else { return; };
    let n = first.frac.len();
    let same_width = (1..=9).contains(&n) && dates.iter().all(|d| !d.has_sec || d.frac.len() == n);
    if w.bit(same_width, 16000) {
        let n = 1 + w.uniform(n.saturating_sub(1) as u32, 9);
        let repeated = w.bit(dates.iter().all(|d| !d.has_sec || d.frac == first.frac), 32768);
        let mut digits = 0;
        for (i, p) in dates.iter_mut().filter(|p| p.has_sec).enumerate() {
            if !repeated || i == 0 {
                digits = w.uniform(p.frac.parse().unwrap_or(0), 10u32.pow(n));
            }
            p.frac = format!("{digits:0width$}", width = n as usize);
        }
    } else {
        let mut present = BitModel::default();
        for p in dates.iter_mut().filter(|p| p.has_sec) {
            if w.bm(&mut present, !p.frac.is_empty()) { code_frac(w, &mut p.frac, cal); }
            else { p.frac.clear(); }
        }
    }
}

/// Use ranks on an earlier time axis when the entire column lies on it.
/// One rank per row preserves ties and sparse or repeated observations.
/// Units in the shared axis are always seconds, regardless of precision.
fn code_instants(
    w: &mut Wire<'_, '_>, im: &mut IntModel, counts: &mut Vec<i64>, len: usize, seconds: i64,
    axis: &mut Vec<i64>,
) {
    const MAX_AXIS: usize = 4096;
    if !axis.is_empty() {
        let ranks: Option<Vec<i64>> = counts.iter().map(|v| axis.binary_search(&(v * seconds)).ok().map(|i| i as i64)).collect();
        if w.bit(ranks.is_some(), 56000) {
            let mut ranks = ranks.unwrap_or_default();
            if len == axis.len() && w.bit(ranks.iter().enumerate().all(|(i, &r)| i as i64 == r), 32768) {
                *counts = axis.iter().map(|t| t / seconds).collect();
            } else {
                code_int_series(w, im, &mut ranks, len, &[], &[]);
                *counts = ranks.iter().map(|&r| axis.get(r as usize).copied().unwrap_or(0) / seconds).collect();
            }
            return;
        }
    }
    code_int_series(w, im, counts, len, &[], &[]);
    if axis.len() < MAX_AXIS {
        let mut merged: std::collections::BTreeSet<i64> = axis.iter().copied().collect();
        for &v in counts.iter() {
            merged.insert(v.wrapping_mul(seconds));
            if merged.len() == MAX_AXIS { break; }
        }
        *axis = merged.into_iter().collect();
    }
}

/// Constant-stride / regular timestamp series coder (`SPEC.md` §6): offsets first (one, or one per
/// value), then the instants as minute or second epoch counts through `code_int_series`
/// or ranks on a shared axis — always counted in UTC, so a series
/// written in mixed offsets stays regular — then fractional seconds as a side stream.
pub fn code_timestamp_series(
    w: &mut Wire<'_, '_>,
    im: &mut IntModel,
    dates: &mut Vec<ParsedIsoDate>,
    len: usize,
    cal: &mut CalSharedState,
) -> (i32, Vec<bool>) {
    let has_sec = w.bit(dates.first().is_some_and(|p| p.has_sec), 16000);
    let all_sec_zero = if has_sec {
        w.bit(dates.iter().all(|p| p.sec == 0 && p.frac.is_empty()), 8000)
    } else { false };
    let use_min = !has_sec || all_sec_zero;
    let unit: i64 = if use_min { 1 } else { 60 };

    // Offsets side stream.
    let mut tzs: Vec<i16> = dates.iter().map(|p| p.tz).collect();
    tzs.resize(len, TZ_NONE);
    let all_same_tz = w.bit(tzs.first().is_some_and(|f| tzs.iter().all(|t| t == f)), 8000);
    if all_same_tz {
        let mut tz0 = tzs.first().copied().unwrap_or(TZ_NONE);
        code_tz(w, &mut tz0, cal);
        tzs.fill(tz0);
    } else {
        for t in tzs.iter_mut() { code_tz(w, t, cal); }
    }
    let off = |t: i16| -> i64 { if matches!(t, TZ_NONE | TZ_Z | TZ_NEG0) { 0 } else { i64::from(t) } };
    // Restore local time using the encoded offset, including its original spelling.
    let shift = |i: usize| off(tzs[i]) * unit;

    let mut ts_vals: Vec<i64> = dates.iter().enumerate().map(|(i, p)| {
        let local = if use_min {
            p.day_ord as i64 * 1440 + p.minute_of_day as i64
        } else {
            p.day_ord as i64 * 86400 + p.minute_of_day as i64 * 60 + p.sec as i64
        };
        local - shift(i)
    }).collect();
    code_instants(w, im, &mut ts_vals, len, 60 / unit, &mut cal.instants);
    let mut src = std::mem::take(dates).into_iter();
    for (i, &utc) in ts_vals.iter().enumerate() {
        let ts = utc.wrapping_add(shift(i));
        let (day_ord, minute_of_day, sec) = if use_min {
            (ts.div_euclid(1440) as i32, ts.rem_euclid(1440) as u16, 0u8)
        } else {
            let rem = ts.rem_euclid(86400) as u32;
            (ts.div_euclid(86400) as i32, (rem / 60) as u16, (rem % 60) as u8)
        };
        let p_in = src.next().unwrap_or_default();
        dates.push(ParsedIsoDate { day_ord, date_prec: 2, has_time: true, minute_of_day, has_sec, sec, frac: p_in.frac, tz: tzs[i] });
    }

    // Fractional seconds side stream.
    if has_sec && !all_sec_zero && w.bit(dates.iter().any(|p| !p.frac.is_empty()), 32768) {
        code_fractions(w, dates, cal);
    } else {
        for p in dates.iter_mut() { p.frac.clear(); }
    }
    let d_min = dates.iter().map(|p| p.day_ord).min().unwrap_or(0);
    let d_max = dates.iter().map(|p| p.day_ord).max().unwrap_or(d_min);
    let span = (i64::from(d_max) - i64::from(d_min) + 1).clamp(1, 1 << 40) as usize;
    let mut active = if span <= 10001 { vec![false; span] } else { Vec::new() };
    if span <= 10001 {
        for p in dates.iter() { if let Some(a) = usize::try_from(i64::from(p.day_ord) - i64::from(d_min)).ok().and_then(|i| active.get_mut(i)) { *a = true; } }
    }
    (d_min, active)
}

/// Bayes-conditioned Daily Set Matrix coder (`SPEC.md` §6) with explicit cardinality.
pub fn code_daily_set_row(w: &mut Wire<'_, '_>, row: &mut Vec<bool>, n: usize, slot_models: &mut [BitModel]) {
    if !w.is_enc() { *row = vec![false; n]; }
    let need_in = row.iter().filter(|&&b| b).count();
    let need = w.uniform(need_in as u32, (n + 1) as u32) as usize;
    code_daily_set_row_fixed_k(w, row, n, need, slot_models);
}

/// Bayes-conditioned Daily Set Matrix coder when cardinality `need` is already known from calendar day counts.
pub fn code_daily_set_row_fixed_k(w: &mut Wire<'_, '_>, row: &mut Vec<bool>, n: usize, need: usize, slot_models: &mut [BitModel]) {
    if !w.is_enc() { *row = vec![false; n]; }
    let mut rem_need = need;
    for i in 0..n {
        let rem_slots = n - i;
        if rem_need == 0 { break; }
        if rem_need == rem_slots {
            for s in &mut row[i..] { *s = true; }
            break;
        }
        let w_i = (65536u64 - slot_models[i].p0() as u64).clamp(1, 65535);
        let num = (rem_need as u64) * w_i;
        let den = num + ((rem_slots - rem_need) as u64) * (65536 - w_i);
        let p1 = ((num * 65536) / den.max(1)).clamp(1, 65535);
        let bit = w.bit(row[i], (65536 - p1).clamp(1, 65535) as u16);
        slot_models[i].update(bit);
        row[i] = bit;
        if bit { rem_need -= 1; }
    }
}

#[cfg(all(test, feature = "encode"))]
mod tests {
    use super::*;
    use crate::range::RangeDecoder;

    #[test]
    fn sparse_and_repeated_instants_retain_local_offset_and_fraction_spelling() {
        let columns = [
            ["2026-01-01T00:00Z", "2026-01-01T01:00Z", "2026-01-01T02:00Z", "2026-01-01T03:00Z"],
            ["2026-01-01T00:00:00.000-00:00", "2026-01-01T02:00:00.000+01:00",
             "2026-01-01T02:00:00.000+00:00", "2025-12-31T22:00:00.000-05:00"],
            ["2026-01-01T00:00:00.002Z", "2026-01-01T02:00:00.010Z",
             "2026-01-01T02:00:00.250Z", "2026-01-01T03:00:00.067Z"],
            ["2026-01-01T00:00:00", "2026-01-01T02:00:00.25-00:00",
             "2026-01-01T02:00:00.2500000000Z", "2026-01-01T03:00:00.067+00:00"],
        ].map(|c| c.map(|v| parse_iso_date(v).unwrap()).to_vec());
        let mut enc = RangeEncoder::new();
        let mut cal = CalSharedState::new();
        let mut im = IntModel::new();
        for c in &columns {
            code_timestamp_series(&mut Wire::Enc(&mut enc), &mut im, &mut c.clone(), c.len(), &mut cal);
            assert_eq!(cal.instants.len(), 4);
        }
        let stream = enc.finish();
        let mut dec = RangeDecoder::new(&stream).unwrap();
        let mut cal = CalSharedState::new();
        for c in &columns {
            let mut out = vec![];
            code_timestamp_series(&mut Wire::Dec(&mut dec), &mut im, &mut out, c.len(), &mut cal);
            assert_eq!(out, *c);
            assert_eq!(cal.instants.len(), 4);
        }
        assert!(!dec.overran());
    }
}
