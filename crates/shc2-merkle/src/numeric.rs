//! Unified Numeric Series, Spatial Neighbor Matrix, and Calendar-Grid Predictors (`SPEC.md` §6).
//!
//! Uses symmetric `Wire` from `range.rs` so encoder and decoder share identical state transitions.

use crate::merkle::{CohortCalendarPrior, NeighborPredictor, SeriesPredictorSpec};
#[cfg(feature = "encode")]
use crate::range::RangeEncoder;
use crate::range::{AdaptiveModel, BitModel, IntModel, Wire};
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
    for &(r, w) in &spec.terms {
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
    if !w.is_enc() {
        let mcol = if mode == SeriesPredMode::McolLinear { mcol_specs.get(mcol_idx).map(|s| (s, siblings)) } else { None };
        *vals = transform_series(&coded_res, mode, stride, mcol, false);
    }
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
        if !w.is_enc() {
            for &cell in &perm {
                if let Some((pres, sites)) = present_groups {
                    if !pres.get(cell / sites.max(1)).copied().unwrap_or(true) { continue; }
                }
                vals[cell] = v0;
            }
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
        if !w.is_enc() { vals[cell] = v; }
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
        let b = w.bm(&mut models[((cond as usize) << 1) | (prev as usize)], if w.is_enc() { vals[cell] } else { false });
        if !w.is_enc() { vals[cell] = b; }
        prev = b;
    }
}

// ---------------------------------------------------------------------------
// 3. ISO Dates + Calendar-Grid Sparse-Date Bitmap + Bayes Daily Set Matrix
// ---------------------------------------------------------------------------

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ParsedIsoDate {
    pub day_ord: i32,
    pub has_time: bool,
    pub minute_of_day: u16,
    pub has_sec: bool,
    pub sec: u8,
    pub frac: String,
    pub tz: String,
}

pub fn parse_iso_date(s: &str) -> Option<ParsedIsoDate> {
    let b = s.as_bytes();
    if b.len() < 10 || b[4] != b'-' || b[7] != b'-' { return None; }
    let (y, m, d): (i32, u32, u32) = (s[0..4].parse().ok()?, s[5..7].parse().ok()?, s[8..10].parse().ok()?);
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) { return None; }
    let mut p = ParsedIsoDate { day_ord: days_from_civil(y, m, d), ..Default::default() };
    if b.len() > 10 {
        if b[10] != b'T' || b.len() < 16 || b[13] != b':' { return None; }
        let (hh, mm): (u16, u16) = (s[11..13].parse().ok()?, s[14..16].parse().ok()?);
        if hh >= 24 || mm >= 60 { return None; }
        p.has_time = true;
        p.minute_of_day = hh * 60 + mm;
        let mut pos = 16;
        if pos + 3 <= b.len() && b[pos] == b':' {
            p.sec = s[pos + 1..pos + 3].parse().ok()?;
            if p.sec >= 60 { return None; }
            p.has_sec = true;
            pos += 3;
            if pos < b.len() && b[pos] == b'.' {
                let st = pos;
                pos += 1;
                while pos < b.len() && b[pos].is_ascii_digit() { pos += 1; }
                p.frac = s[st..pos].to_owned();
            }
        }
        p.tz = s[pos..].to_owned();
    }
    if format_iso_date(&p) == s { Some(p) } else { None }
}

pub fn format_iso_date(p: &ParsedIsoDate) -> String {
    let (y, m, d) = civil_from_days(p.day_ord);
    if !p.has_time { return format!("{y:04}-{m:02}-{d:02}"); }
    let (hh, mm) = (p.minute_of_day / 60, p.minute_of_day % 60);
    if p.has_sec { format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{:02}{}{}", p.sec, p.frac, p.tz) }
    else { format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}{}", p.tz) }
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

/// Shared cross-cohort calendar state (day-level time-of-day refs + sticky DST TZ + MTF TZ cache).
#[derive(Clone, Debug, Default)]
pub struct CalSharedState {
    pub base_day: Option<i32>,
    pub active_by_key: BTreeMap<String, (i32, Vec<bool>)>,
    /// Ordered list of previously decoded cohort `(d_min, active)` bitmaps for generic disjoint-day skipping.
    pub active_history: Vec<(i32, Vec<bool>)>,
    /// Already-decoded minute-of-day per `day_ord` for cross-cohort time-of-day prediction.
    pub day_refs: BTreeMap<i32, Vec<i32>>,
    pub last_tz: String,
    pub seen_tz: Vec<String>,
    pub tz_m: BitModel,
    pub tz_seen_m: BitModel,
}

impl CalSharedState {
    pub fn new() -> Self {
        Self {
            tz_m: BitModel::from_p0(4000, 32),
            tz_seen_m: BitModel::from_p0(16000, 32),
            ..Default::default()
        }
    }
}

fn code_cal_days_bitmap(
    w: &mut Wire<'_, '_>,
    im: &mut IntModel,
    dates: &mut Vec<ParsedIsoDate>,
    prior: Option<&CohortCalendarPrior>,
    cond_cohort: Option<&(i32, Vec<bool>)>,
    history: &[(i32, Vec<bool>)],
    base_hint: Option<i32>,
) -> (i32, Vec<bool>) {
    let d_min_in = dates.iter().map(|x| x.day_ord).min().unwrap_or(0);
    let span_in = dates.iter().map(|x| x.day_ord).max().unwrap_or(d_min_in) - d_min_in + 1;
    let base = base_hint.unwrap_or(0);
    let d_min = base + w.int(im, (d_min_in - base) as i64, 0) as i32;
    let span = w.u64(im, (span_in.max(1) - 1) as u64, 0) as usize + 1;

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
    if !w.is_enc() {
        dates.clear();
        let mut ei = 0;
        for (d, &act) in active.iter().enumerate() {
            if act {
                for _ in 0..(1 + extras[ei]) { dates.push(ParsedIsoDate { day_ord: d_min + d as i32, ..Default::default() }); }
                ei += 1;
            }
        }
    }
    (d_min, active)
}

fn code_cal_days_deltas(w: &mut Wire<'_, '_>, im: &mut IntModel, dates: &mut Vec<ParsedIsoDate>, len: usize, base_hint: Option<i32>) -> (i32, Vec<bool>) {
    if !w.is_enc() { dates.resize(len, ParsedIsoDate::default()); }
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
    let span = (cur - d_min + 1).max(1) as usize;
    let mut active = vec![false; span.min(10001)];
    if span <= 10001 {
        for p in dates.iter() { active[(p.day_ord - d_min) as usize] = true; }
    }
    (d_min, active)
}

/// Calendar-grid coder with dry-run bit-cost gate (bitmap vs day-deltas), cross-cohort `day_refs[d]`,
/// slot circular-EMA time-of-day, and sticky cross-cohort DST timezone.
pub fn code_calendar_grid(
    w: &mut Wire<'_, '_>,
    im: &mut IntModel,
    dates: &mut Vec<ParsedIsoDate>,
    len: usize,
    prior: Option<&CohortCalendarPrior>,
    cond_cohort: Option<&(i32, Vec<bool>)>,
    cal: &mut CalSharedState,
    mut code_str: impl FnMut(&mut Wire<'_, '_>, &mut String),
) -> (i32, Vec<bool>) {
    // Dry-run exact bit-cost gate between KT bitmap vs day-delta coding
    #[cfg(feature = "encode")]
    let use_bitmap_in = if w.is_enc() {
        let mut e_bmp = RangeEncoder::new();
        let mut im_b = im.clone();
        let mut d_b = dates.clone();
        code_cal_days_bitmap(&mut Wire::Enc(&mut e_bmp), &mut im_b, &mut d_b, prior, cond_cohort, &cal.active_history, cal.base_day);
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
        code_cal_days_bitmap(w, im, dates, prior, cond_cohort, &cal.active_history, cal.base_day)
    } else {
        code_cal_days_deltas(w, im, dates, len, cal.base_day)
    };
    if !active.is_empty() && cal.active_history.len() < 32 {
        cal.active_history.push((d_min, active.clone()));
    }

    let any_time = w.bit(dates.iter().any(|p| p.has_time), 32768);
    if any_time {
        let all_time = w.bit(dates.iter().all(|p| p.has_time), 32768);
        let any_sec = w.bit(dates.iter().any(|p| p.has_sec), 32768);
        let all_sec_zero = if any_sec {
            w.bit(dates.iter().filter(|p| p.has_time).all(|p| p.has_sec && p.sec == 0), 8000)
        } else { false };
        let all_has_sec = if any_sec && !all_sec_zero {
            w.bit(dates.iter().filter(|p| p.has_time).all(|p| p.has_sec), 8000)
        } else { all_sec_zero };
        let any_frac = w.bit(dates.iter().any(|p| !p.frac.is_empty()), 32768);
        let mut slot_ema: BTreeMap<usize, i32> = BTreeMap::new();
        let mut tod_im = IntModel::new();
        let mut ref_hit_m = BitModel::from_p0(24000, 32);
        let mut near_ref_m = BitModel::from_p0(48000, 32);
        let mut sec_zero_m = BitModel::from_p0(8000, 32);
        let (mut cur_day, mut slot_idx) = (i32::MIN, 0usize);
        for p in dates.iter_mut() {
            if p.day_ord != cur_day { cur_day = p.day_ord; slot_idx = 0; } else { slot_idx += 1; }
            p.has_time = if all_time { true } else { w.bit(p.has_time, 32768) };
            if !p.has_time { continue; }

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
            if any_sec {
                if all_sec_zero {
                    p.has_sec = true;
                    p.sec = 0;
                } else {
                    p.has_sec = if all_has_sec { true } else { w.bit(p.has_sec, 32768) };
                    if p.has_sec {
                        p.sec = if w.bm(&mut sec_zero_m, p.sec == 0) { 0 } else { w.uniform(p.sec as u32, 60) as u8 };
                    }
                }
            }
            if any_frac && w.bit(!p.frac.is_empty(), 32768) { code_str(w, &mut p.frac); }
            code_tz(w, &mut p.tz, cal, &mut code_str);
        }
    }
    (d_min, active)
}

fn code_tz(
    w: &mut Wire<'_, '_>,
    tz: &mut String,
    cal: &mut CalSharedState,
    code_str: &mut impl FnMut(&mut Wire<'_, '_>, &mut String),
) {
    if w.bm(&mut cal.tz_m, *tz == cal.last_tz) {
        *tz = cal.last_tz.clone();
    } else {
        let spos = if w.is_enc() { cal.seen_tz.iter().position(|z| z == tz) } else { None };
        if !cal.seen_tz.is_empty() && w.bm(&mut cal.tz_seen_m, spos.is_some()) {
            let idx = w.uniform(spos.unwrap_or(0) as u32, cal.seen_tz.len() as u32) as usize;
            let z = cal.seen_tz.remove(idx);
            cal.seen_tz.insert(0, z.clone());
            *tz = z;
        } else {
            code_str(w, tz);
            if cal.seen_tz.len() >= 16 { cal.seen_tz.pop(); }
            cal.seen_tz.insert(0, tz.clone());
        }
        cal.last_tz = tz.clone();
    }
}

/// Constant-stride / regular timestamp series coder (`SPEC.md` §6): packs uniform-precision
/// `ParsedIsoDate` timestamps (without fractional seconds) into minute or second epoch counts,
/// codes via `code_int_series` (`ModalStride` / `Delta1` / `DampedD2`), and folds constant TZ.
pub fn code_timestamp_series(
    w: &mut Wire<'_, '_>,
    im: &mut IntModel,
    dates: &mut Vec<ParsedIsoDate>,
    len: usize,
    cal: &mut CalSharedState,
    mut code_str: impl FnMut(&mut Wire<'_, '_>, &mut String),
) -> (i32, Vec<bool>) {
    let has_sec = w.bit(w.is_enc() && dates.first().is_some_and(|p| p.has_sec), 16000);
    let all_sec_zero = if has_sec {
        w.bit(w.is_enc() && dates.iter().all(|p| p.sec == 0), 8000)
    } else { false };
    let use_min = !has_sec || all_sec_zero;
    let mut ts_vals: Vec<i64> = if w.is_enc() {
        dates.iter().map(|p| {
            if use_min {
                p.day_ord as i64 * 1440 + p.minute_of_day as i64
            } else {
                p.day_ord as i64 * 86400 + p.minute_of_day as i64 * 60 + p.sec as i64
            }
        }).collect()
    } else { Vec::new() };
    code_int_series(w, im, &mut ts_vals, len, &[], &[]);
    let all_same_tz = w.bit(w.is_enc() && dates.first().is_some_and(|f| dates.iter().all(|p| p.tz == f.tz)), 8000);
    if !w.is_enc() {
        dates.clear();
        dates.reserve(len);
        for &ts in &ts_vals {
            let (day_ord, minute_of_day, sec) = if use_min {
                (ts.div_euclid(1440) as i32, ts.rem_euclid(1440) as u16, 0u8)
            } else {
                let rem = ts.rem_euclid(86400) as u32;
                (ts.div_euclid(86400) as i32, (rem / 60) as u16, (rem % 60) as u8)
            };
            dates.push(ParsedIsoDate { day_ord, has_time: true, minute_of_day, has_sec, sec, frac: String::new(), tz: String::new() });
        }
    }
    if all_same_tz {
        let mut tz0 = if w.is_enc() { dates.first().map(|p| p.tz.clone()).unwrap_or_default() } else { String::new() };
        code_tz(w, &mut tz0, cal, &mut code_str);
        if !w.is_enc() { for p in dates.iter_mut() { p.tz = tz0.clone(); } }
    } else {
        for p in dates.iter_mut() { code_tz(w, &mut p.tz, cal, &mut code_str); }
    }
    let d_min = dates.iter().map(|p| p.day_ord).min().unwrap_or(0);
    let d_max = dates.iter().map(|p| p.day_ord).max().unwrap_or(d_min);
    let span = (d_max - d_min + 1).max(1) as usize;
    let mut active = if span <= 10001 { vec![false; span] } else { Vec::new() };
    if span <= 10001 {
        for p in dates.iter() { active[(p.day_ord - d_min) as usize] = true; }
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
            if !w.is_enc() { for s in &mut row[i..] { *s = true; } }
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
