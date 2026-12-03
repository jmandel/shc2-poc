//! Adaptive binary context models (FORMAT.md section 3).
//!
//! Every modelled decision has a chain of contexts from coarse (level 0, the
//! decision's own root) to fine. Each context keeps two counts n0, n1. The
//! probability is computed down the chain: the root is the Krichevsky–Trofimov
//! estimate (n0 + 1/2) / (n + 1); every finer level uses its parent's
//! probability q as a prior of weight `alpha`:
//!
//!     p0 = (n0 + alpha * q) / (n0 + n1 + alpha)
//!
//! so an unseen context behaves like its parent and a well-seen one like its own
//! counts. All levels are updated after the decision; counts are halved when
//! their sum exceeds `limit`. Integer arithmetic only.

use crate::rc::{self, Dec, Enc};
use crate::util::*;

/// The structural constants of the model, all in one place (FORMAT.md 3.5).
#[derive(Clone, Copy, Debug)]
pub struct Params {
    /// prior weight of the parent's probability at levels >= 1, in quarter counts
    pub alpha: u32,
    /// counts are halved when n0 + n1 exceeds this
    pub limit: u32,
    /// probabilities are clamped to [pmin, 65536 - pmin]
    pub pmin: u32,
    /// bleed-free days that separate two bleeding episodes
    pub gap: u32,
    /// cycle-length predictor: 0 last length, 1 mean of last 3, 2 median of last 3
    pub pred: u32,
    /// numeric level trackers move by 1/2^ema of the error
    pub ema: u32,
    /// predictor-selection error memory: decays by 1/2^decay per value
    pub decay: u32,
    /// cycle-phase features: 0 full, 1 coarse (menses / luteal / other), 2 none
    pub phases: u32,
    /// set items coded by presence flags (the rest by index)
    pub scan: u32,
}
impl Params {
    pub const DEFAULT: Params = Params { alpha: 8, limit: 255, pmin: 16, gap: 7, pred: 2, ema: 3, decay: 4, phases: 0, scan: 24 };
}

/// The coding direction.
pub trait Io {
    const ENC: bool;
    /// Bytes of output that are certain so far (encoder), for abandoning a losing pass.
    fn progress(&self) -> usize {
        0
    }
    /// Codes one binary decision with P(0) = p0 (1..=65535).
    fn code(&mut self, p0: u32, bit: &mut bool);
}
pub struct EncIo {
    pub e: Enc,
}
impl Io for EncIo {
    const ENC: bool = true;
    fn progress(&self) -> usize {
        self.e.nz
    }
    #[inline]
    fn code(&mut self, p0: u32, bit: &mut bool) {
        self.e.bit(p0, *bit)
    }
}
pub struct DecIo<'a> {
    pub d: Dec<'a>,
}
impl<'a> Io for DecIo<'a> {
    const ENC: bool = false;
    #[inline]
    fn code(&mut self, p0: u32, bit: &mut bool) {
        *bit = self.d.bit(p0)
    }
}

/// Trace hooks (enabled only in the tools module).
pub trait Tr {
    const ON: bool;
    fn cost(&mut self, c: u32);
}
pub struct NoTr;
impl Tr for NoTr {
    const ON: bool = false;
    fn cost(&mut self, _c: u32) {}
}

/// The decision record of a decode: each decision's probability, in chunks that
/// double in size, allocated as the decode proceeds (FORMAT.md 2.5).
pub struct Rec {
    ch: [&'static mut [u16]; 32],
    nch: usize,
    /// write cursor (chunk, offset) and count
    wc: usize,
    wo: usize,
    pub n: usize,
    /// read cursor
    rc: usize,
    ro: usize,
    reads: usize,
    pub grow: fn(usize) -> Option<&'static mut [u16]>,
}
fn no_grow(_: usize) -> Option<&'static mut [u16]> {
    None
}
impl Rec {
    pub fn new(grow: fn(usize) -> Option<&'static mut [u16]>) -> Rec {
        Rec { ch: core::array::from_fn(|_| <&mut [u16]>::default()), nch: 0, wc: 0, wo: 0, n: 0, rc: 0, ro: 0, reads: 0, grow }
    }
    pub fn push(&mut self, v: u16) -> R<()> {
        loop {
            if let Some(slot) = self.ch.get_mut(self.wc).and_then(|c| c.get_mut(self.wo)) {
                *slot = v;
                self.wo += 1;
                self.n += 1;
                return Ok(());
            }
            if self.wc < self.nch {
                self.wc += 1;
                self.wo = 0;
                continue;
            }
            if self.nch >= 32 {
                return Err(limit("out of memory (decision record)"));
            }
            let size = 4096usize << self.nch.min(20);
            let c = (self.grow)(size).ok_or(limit("out of memory"))?;
            put(&mut self.ch, self.nch, c);
            self.nch += 1;
            if self.nch > 1 {
                self.wc = self.nch - 1;
                self.wo = 0;
            }
        }
    }
    /// The next recorded probability (sequential reads), None past the end.
    pub fn next(&mut self) -> Option<u16> {
        if self.reads >= self.n {
            return None;
        }
        loop {
            match self.ch.get(self.rc).and_then(|c| c.get(self.ro)) {
                Some(v) => {
                    self.ro += 1;
                    self.reads += 1;
                    return Some(*v);
                }
                None => {
                    if self.rc + 1 >= self.nch {
                        return None;
                    }
                    self.rc += 1;
                    self.ro = 0;
                }
            }
        }
    }
    pub fn all_read(&self) -> bool {
        self.reads == self.n
    }
}

/// The coding context: direction, mode, parameters, budget and trace.
pub struct Cx<I: Io, T: Tr> {
    pub io: I,
    pub tr: T,
    pub plain: bool,
    pub p: Params,
    pub decisions: u64,
    pub work: u64,
    /// abandon the pass once more than this many output bytes are certain
    pub abort_at: usize,
    pub aborted: bool,
    /// decoding: every decision as p0 | bit << 16 | exact << 17 (exact = from `uni`)
    pub rec: Rec,
    pub recording: bool,
    /// re-encoding check: probabilities are taken from `rec`
    pub replaying: bool,
    /// during the check of a modelled card: the same decisions in plain mode
    pub plain_enc: Option<Enc>,
}
impl<I: Io, T: Tr> Cx<I, T> {
    /// Counts `n` units of work that are not decisions (copied text bytes).
    pub fn charge(&mut self, n: u64) -> R<()> {
        self.work += n;
        Ok(())
    }
    pub fn new(io: I, tr: T, plain: bool, p: Params) -> Self {
        let mut p = p;
        p.alpha = p.alpha.clamp(1, 64);
        p.limit = p.limit.clamp(2, 8191);
        p.pmin = p.pmin.clamp(1, 32767);
        Cx { io, tr, plain, p, decisions: 0, work: 0, abort_at: usize::MAX, aborted: false, rec: Rec::new(no_grow), recording: false, replaying: false, plain_enc: None }
    }
}

pub const NON_CANONICAL: E = malformed("not the canonical encoding of its content (re-encoding the decoded model gives different bytes)");

#[inline(always)]
fn kt(s: u32, q: u32, a: u32) -> u32 {
    let n0 = (s & 0xFFFF) as u64;
    let n1 = (s >> 16) as u64;
    let num = n0 * 4 * 65536 + a as u64 * q as u64;
    let den = 4 * (n0 + n1) + a as u64;
    match num.checked_div(den) {
        Some(v) => v as u32,
        None => q,
    }
}
#[inline(always)]
fn upd(s: u32, bit: bool, limit: u32) -> u32 {
    let (mut n0, mut n1) = (s & 0xFFFF, s >> 16);
    if bit {
        n1 += 1;
    } else {
        n0 += 1;
    }
    if n0 + n1 > limit {
        n0 = (n0 + 1) >> 1;
        n1 = (n1 + 1) >> 1;
    }
    (n1.min(0xFFFF) << 16) | n0.min(0xFFFF)
}

/// A chained context model: `levels` tables, each `ctxs[l] * nodes` counters.
pub struct Cm {
    t: [&'static mut [u32]; 5],
    nodes: u32,
    lv: usize,
}
impl Cm {
    /// `ctxs`: number of contexts per level (level 0 is the root and has 1).
    pub fn new<M: Mem>(m: &mut M, plain: bool, nodes: u32, ctxs: &[u32]) -> R<Cm> {
        let mut t: [&'static mut [u32]; 5] = core::array::from_fn(|_| <&mut [u32]>::default());
        let lv = ctxs.len().min(5);
        if !plain {
            for (l, &n) in ctxs.iter().take(5).enumerate() {
                let size = (n as usize).saturating_mul(nodes as usize);
                put(&mut t, l, alloc::<M, u32>(m, size)?);
            }
        }
        Ok(Cm { t, nodes, lv })
    }
}

impl<I: Io, T: Tr> Cx<I, T> {
    /// A decision with explicit probability (no model).
    #[inline]
    pub fn raw(&mut self, p0: u32, bit: &mut bool) -> R<()> {
        self.raw_x(p0, bit, false)
    }
    /// A decision whose probability is exact (uniform values): kept as is in plain mode.
    #[inline]
    pub fn raw_x(&mut self, p0: u32, bit: &mut bool, exact: bool) -> R<()> {
        let mut p0 = p0;
        if self.replaying {
            // the probability the decoder used; a decision beyond the record is not the card's
            p0 = match self.rec.next() {
                Some(v) => v as u32,
                None => return Err(NON_CANONICAL),
            };
            if let Some(pe) = self.plain_enc.as_mut() {
                let pp = if exact { p0 } else { 32768 };
                // the first decision is the mode flag: plain = 1
                pe.bit(pp.clamp(1, rc::ONE - 1), if self.decisions == 0 { true } else { *bit });
            }
        }
        self.decisions += 1;
        self.work += 1;
        if self.decisions & 255 == 0 && self.io.progress() > self.abort_at {
            self.aborted = true;
            return Err(limit("pass abandoned"));
        }
        let p0 = p0.clamp(1, rc::ONE - 1);
        self.io.code(p0, bit);
        if self.recording {
            self.rec.push(p0 as u16)?;
        }
        if T::ON {
            self.tr.cost(rc::cost256(if *bit { rc::ONE - p0 } else { p0 }));
        }
        Ok(())
    }
    /// A modelled decision: `ctx[l]` is the context index at level l (ctx[0] ignored).
    pub fn bit(&mut self, cm: &mut Cm, ctx: &[u32], node: u32, bit: &mut bool) -> R<()> {
        if self.plain || self.replaying {
            return self.raw(32768, bit);
        }
        let mut p = 32768u32;
        let lv = cm.lv;
        for l in 0..lv {
            let c = if l == 0 { 0 } else { at(ctx, l) };
            let idx = c as usize * cm.nodes as usize + node as usize;
            let s = cm.t.get(l).map(|t| at(t, idx)).unwrap_or(0);
            p = kt(s, p, if l == 0 { 4 } else { self.p.alpha });
        }
        let pm = self.p.pmin.clamp(1, 32767);
        let p = p.clamp(pm, rc::ONE - pm);
        self.raw(p, bit)?;
        let limit = self.p.limit.clamp(2, 60000);
        for l in 0..lv {
            let c = if l == 0 { 0 } else { at(ctx, l) };
            let idx = c as usize * cm.nodes as usize + node as usize;
            if let Some(t) = cm.t.get_mut(l) {
                if let Some(s) = t.get_mut(idx) {
                    *s = upd(*s, *bit, limit);
                }
            }
        }
        Ok(())
    }
    /// `bit` with a fixed prior for the root level (P(0) in 1/65536), worth one observation.
    pub fn bit_prior(&mut self, cm: &mut Cm, ctx: &[u32], node: u32, prior: u32, bit: &mut bool) -> R<()> {
        if self.plain || self.replaying {
            return self.raw(32768, bit);
        }
        let mut p = prior.clamp(1, rc::ONE - 1);
        let lv = cm.lv;
        for l in 0..lv {
            let c = if l == 0 { 0 } else { at(ctx, l) };
            let idx = c as usize * cm.nodes as usize + node as usize;
            let s = cm.t.get(l).map(|t| at(t, idx)).unwrap_or(0);
            p = kt(s, p, if l == 0 { PRIOR_WEIGHT } else { self.p.alpha });
        }
        let pm = self.p.pmin.clamp(1, 32767);
        let p = p.clamp(pm, rc::ONE - pm);
        self.raw(p, bit)?;
        let limit = self.p.limit.clamp(2, 60000);
        for l in 0..lv {
            let c = if l == 0 { 0 } else { at(ctx, l) };
            let idx = c as usize * cm.nodes as usize + node as usize;
            if let Some(t) = cm.t.get_mut(l) {
                if let Some(s) = t.get_mut(idx) {
                    *s = upd(*s, *bit, limit);
                }
            }
        }
        Ok(())
    }
    /// A byte through the 256-leaf tree, with the fixed text prior `BYTE_PRIOR` at the root level.
    pub fn byte_sym(&mut self, cm: &mut Cm, ctx: &[u32], s: &mut u32) -> R<()> {
        let (mut lo, mut hi, mut node) = (0u32, 256u32, 1u32);
        let target = *s;
        while hi - lo > 1 {
            let mid = lo + (hi - lo) / 2;
            let mut b = target >= mid;
            let prior = at(&BYTE_PRIOR, node as usize) as u32;
            self.bit_prior(cm, ctx, node, prior, &mut b)?;
            if b {
                lo = mid;
            } else {
                hi = mid;
            }
            node = node * 2 + b as u32;
        }
        if !I::ENC {
            *s = lo;
        }
        Ok(())
    }
    /// A symbol 0..k-1 as a path in a balanced binary tree (nodes 1..2^ceil(log2 k)).
    pub fn sym(&mut self, cm: &mut Cm, ctx: &[u32], k: u32, s: &mut u32) -> R<()> {
        let (mut lo, mut hi, mut node) = (0u32, k.max(1), 1u32);
        let target = *s;
        while hi - lo > 1 {
            let mid = lo + (hi - lo) / 2;
            let mut b = target >= mid;
            self.bit(cm, ctx, node, &mut b)?;
            if b {
                lo = mid;
            } else {
                hi = mid;
            }
            node = node * 2 + b as u32;
        }
        if !I::ENC {
            *s = lo;
        }
        Ok(())
    }
    /// A uniformly distributed integer in [0, n): each bit's probability is the
    /// exact share of the remaining values (FORMAT.md 2.3).
    pub fn uni(&mut self, n: u64, v: &mut u64) -> R<()> {
        if n <= 1 {
            if !I::ENC {
                *v = 0;
            }
            return Ok(());
        }
        let w = bitlen(n - 1);
        let mut base = 0u64;
        let target = *v;
        for b in (0..w).rev() {
            let half = 1u64 << b;
            let c0 = n.min(base + half).saturating_sub(base);
            let c1 = n.min(base + 2 * half).saturating_sub(base + half);
            let mut bit = (target >> b) & 1 == 1;
            if c1 == 0 {
                bit = false;
            } else {
                let p0 = (c0 * 65536).checked_div(c0 + c1).unwrap_or(32768) as u32;
                self.raw_x(p0, &mut bit, true)?;
            }
            if bit {
                base += half;
            }
        }
        if !I::ENC {
            *v = base;
        }
        Ok(())
    }
    /// A raw bit at probability 1/2.
    pub fn flag(&mut self, b: &mut bool) -> R<()> {
        self.raw(32768, b)
    }
}

/// Relative frequencies of bytes in text (codes, URIs, labels, names): English
/// letter frequencies for lowercase, and fixed weights for the other classes
/// (FORMAT.md 6). Structural, not fitted to any sample.
const fn byte_weight(c: usize) -> u32 {
    const LOWER: [u32; 26] = [820, 150, 280, 430, 1270, 220, 200, 610, 700, 15, 80, 400, 240, 670, 750, 190, 10, 600, 630, 910, 280, 100, 240, 15, 200, 7];
    match c {
        0x20 => 1500,
        0x2D => 600,
        0x2E | 0x2F => 300,
        0x3A | 0x5F => 150,
        0x28 | 0x29 => 100,
        0x30..=0x39 => 300,
        0x41..=0x5A => 120,
        0x61..=0x7A => LOWER[c - 0x61],
        0x21..=0x7E => 60,
        0x80..=0xFF => 8,
        _ => 1,
    }
}
/// P(bit 0) in 1/65536 at each node of the 256-leaf byte tree (node 1 is the root;
/// node n at depth d covers leaves from (n - 2^d) * 2^(8-d), the lower half is bit 0).
const fn byte_prior() -> [u16; 256] {
    let mut t = [32768u16; 256];
    let mut n = 1usize;
    while n < 256 {
        let mut d = 0usize;
        while (1usize << (d + 1)) <= n {
            d += 1;
        }
        let width = 256usize >> d;
        let lo = (n - (1usize << d)) * width;
        let (mut left, mut all) = (0u64, 0u64);
        let mut i = 0usize;
        while i < width {
            let w = byte_weight(lo + i) as u64;
            all += w;
            if i < width / 2 {
                left += w;
            }
            i += 1;
        }
        let p = left * 65536 / all;
        t[n] = if p < 64 { 64 } else if p > 65472 { 65472 } else { p as u16 };
        n += 1;
    }
    t
}
pub static BYTE_PRIOR: [u16; 256] = byte_prior();
/// Weight of the fixed text prior at the root, in quarter counts.
pub const PRIOR_WEIGHT: u32 = 64;

/// Adaptive Elias-gamma integers: unary bit length (one context per position)
/// then the bits below the leading 1, the first two modelled, the rest at 1/2.
pub struct IntCm {
    cm: Cm,
}
const INT_NODES: u32 = 64 + 64 * 4;
impl IntCm {
    pub fn new<M: Mem>(m: &mut M, plain: bool, ctxs: &[u32]) -> R<IntCm> {
        Ok(IntCm { cm: Cm::new(m, plain, INT_NODES, ctxs)? })
    }
}
impl<I: Io, T: Tr> Cx<I, T> {
    /// v >= 0 with at most `maxbits` bits in v + 1 (1..=64).
    pub fn uint(&mut self, im: &mut IntCm, ctx: &[u32], maxbits: u32, v: &mut u64) -> R<()> {
        let maxbits = maxbits.clamp(1, 64);
        let n = v.wrapping_add(1);
        let nb = if I::ENC { bitlen(n).max(1) } else { 0 };
        // unary length: bit 1 = "longer"
        let mut len = 1u32;
        while len < maxbits {
            let mut more = I::ENC && nb > len;
            self.bit(&mut im.cm, ctx, len - 1, &mut more)?;
            if !more {
                break;
            }
            len += 1;
        }
        // mantissa
        let mut out: u64 = 1;
        let mut k = len - 1;
        let mut prefix = 1u32;
        let mut pos = 0u32;
        while k > 0 {
            k -= 1;
            let mut b = (n >> k) & 1 == 1;
            if pos < 2 {
                let node = 64 + (len - 1) * 4 + prefix;
                self.bit(&mut im.cm, ctx, node, &mut b)?;
                prefix = (prefix << 1) | b as u32;
            } else {
                self.raw(32768, &mut b)?;
            }
            pos += 1;
            out = (out << 1) | b as u64;
        }
        if !I::ENC {
            *v = out.wrapping_sub(1);
        }
        Ok(())
    }
    /// A signed integer: zero flag, sign, then |v| - 1 as `uint`.
    pub fn sint(&mut self, zs: &mut Cm, im: &mut IntCm, ctx: &[u32], maxbits: u32, v: &mut i64) -> R<()> {
        let mut nz = *v != 0;
        self.bit(zs, ctx, 0, &mut nz)?;
        if !nz {
            if !I::ENC {
                *v = 0;
            }
            return Ok(());
        }
        let mut neg = *v < 0;
        self.bit(zs, ctx, 1, &mut neg)?;
        let mut mag = v.unsigned_abs().wrapping_sub(1);
        self.uint(im, ctx, maxbits, &mut mag)?;
        if !I::ENC {
            let a = mag.saturating_add(1).min(i64::MAX as u64) as i64;
            *v = if neg { -a } else { a };
        }
        Ok(())
    }
}

/* ------------------------------------------------------------------ */
/* Bayesian mixture of context chains (FORMAT.md 3.3)                  */
/* ------------------------------------------------------------------ */

/// 256 * -log2(p / 65536) for p = 16 * i + 8, i in 0..4096 (code lengths for mixture weights).
const fn build_cost() -> [u16; 4096] {
    let mut t = [0u16; 4096];
    let mut i = 0;
    while i < 4096 {
        let p = (i as u32) * 16 + 8;
        let ip = 31 - p.leading_zeros();
        let mut m: u64 = (p as u64) << (16 - ip);
        let mut frac: u32 = 0;
        let mut k = 0;
        while k < 8 {
            m = (m * m) >> 16;
            frac <<= 1;
            if m >= 1 << 17 {
                m >>= 1;
                frac |= 1;
            }
            k += 1;
        }
        t[i] = (16 * 256 - (ip * 256 + frac)) as u16;
        i += 1;
    }
    t
}
pub static COST: [u16; 4096] = build_cost();
/// round(65536 * 2^(-k/256)), k in 0..256.
pub static POW2: [u32; 256] = [
    65536, 65359, 65182, 65006, 64830, 64655, 64480, 64306, 64132, 63958, 63785, 63613, 63441, 63269, 63098, 62928,
    62757, 62588, 62419, 62250, 62081, 61914, 61746, 61579, 61413, 61247, 61081, 60916, 60751, 60587, 60423, 60260,
    60097, 59934, 59772, 59611, 59449, 59289, 59128, 58968, 58809, 58650, 58491, 58333, 58176, 58018, 57861, 57705,
    57549, 57393, 57238, 57083, 56929, 56775, 56622, 56468, 56316, 56163, 56012, 55860, 55709, 55558, 55408, 55258,
    55109, 54960, 54811, 54663, 54515, 54368, 54221, 54074, 53928, 53782, 53637, 53492, 53347, 53203, 53059, 52916,
    52773, 52630, 52488, 52346, 52204, 52063, 51922, 51782, 51642, 51502, 51363, 51224, 51085, 50947, 50810, 50672,
    50535, 50399, 50262, 50126, 49991, 49856, 49721, 49586, 49452, 49319, 49185, 49052, 48920, 48787, 48655, 48524,
    48393, 48262, 48131, 48001, 47871, 47742, 47613, 47484, 47356, 47228, 47100, 46973, 46846, 46719, 46593, 46467,
    46341, 46216, 46091, 45966, 45842, 45718, 45594, 45471, 45348, 45225, 45103, 44981, 44859, 44738, 44617, 44497,
    44376, 44256, 44137, 44017, 43898, 43780, 43661, 43543, 43425, 43308, 43191, 43074, 42958, 42841, 42726, 42610,
    42495, 42380, 42265, 42151, 42037, 41923, 41810, 41697, 41584, 41472, 41360, 41248, 41136, 41025, 40914, 40804,
    40693, 40583, 40473, 40364, 40255, 40146, 40037, 39929, 39821, 39714, 39606, 39499, 39392, 39286, 39180, 39074,
    38968, 38863, 38757, 38653, 38548, 38444, 38340, 38236, 38133, 38030, 37927, 37824, 37722, 37620, 37518, 37417,
    37316, 37215, 37114, 37014, 36914, 36814, 36715, 36615, 36516, 36417, 36319, 36221, 36123, 36025, 35928, 35831,
    35734, 35637, 35541, 35445, 35349, 35253, 35158, 35063, 34968, 34874, 34779, 34685, 34591, 34498, 34405, 34312,
    34219, 34126, 34034, 33942, 33850, 33759, 33667, 33576, 33486, 33395, 33305, 33215, 33125, 33035, 32946, 32857,
];

/// A mixture (FORMAT.md 3.3): NL context levels forming a tree (each level's
/// prior is its parent's probability; the root's is the KT estimate), and up to
/// 4 of them chosen as candidates whose predictions are mixed with weights
/// 2^-(code length so far). The sequence costs at most the best candidate's code
/// length plus log2(candidates) bits. The shape is a compile-time constant of each
/// use (`PAR`: parent of level j in byte j, 0xFF = root; `CAND`: candidate levels
/// in bytes 0..K), so the per-decision work is straight-line code.
pub const ROOT: u8 = 0xFF;
/// Straight-line repetition of `$body` for `$j` = 0..8 (constant-folded per use).
macro_rules! unroll8 {
    ($j:ident, $body:block) => {{
        { const $j: usize = 0; $body }
        { const $j: usize = 1; $body }
        { const $j: usize = 2; $body }
        { const $j: usize = 3; $body }
        { const $j: usize = 4; $body }
        { const $j: usize = 5; $body }
        { const $j: usize = 6; $body }
        { const $j: usize = 7; $body }
    }};
}
macro_rules! unroll4 {
    ($j:ident, $body:block) => {{
        { const $j: usize = 0; $body }
        { const $j: usize = 1; $body }
        { const $j: usize = 2; $body }
        { const $j: usize = 3; $body }
    }};
}
pub struct Mix<const NL: usize> {
    t: &'static mut [u32],
    off: [u32; NL],
    nctx: [u32; NL],
    nodes: u32,
    l: [u32; 4],
}
impl<const NL: usize> Mix<NL> {
    /// `nctx[j]`: number of contexts of level j.
    pub fn new<M: Mem>(m: &mut M, plain: bool, nodes: u32, nctx: [u32; NL]) -> R<Self> {
        let mut off = [0u32; NL];
        let mut total = 0u32;
        for j in 0..NL {
            off[j] = total;
            total = total.saturating_add(nctx[j].saturating_mul(nodes));
        }
        let t: &'static mut [u32] = if plain { &mut [] } else { alloc(m, total as usize)? };
        Ok(Mix { t, off, nctx, nodes, l: [0; 4] })
    }
}
#[inline(always)]
const fn par_of(par: u64, j: usize) -> usize {
    ((par >> (8 * j)) & 0xFF) as usize
}
#[inline(always)]
fn kt32(s: u32, q: u32, a: u32) -> u32 {
    // n0 <= 16383 (limit is clamped), so the numerator fits in 32 bits
    let n0 = s & 0xFFFF;
    let n1 = s >> 16;
    let num = (n0 << 18) + a * q;
    let den = 4 * (n0 + n1) + a;
    match num.checked_div(den) {
        Some(v) => v,
        None => q,
    }
}

impl<I: Io, T: Tr> Cx<I, T> {
    /// A decision predicted by a mixture; `ctx[j]` is the context index at level j.
    #[inline(always)]
    pub fn mbit<const NL: usize, const PAR: u64, const CAND: u32, const K: usize>(
        &mut self,
        mx: &mut Mix<NL>,
        ctx: &[u32; NL],
        node: u32,
        bit: &mut bool,
    ) -> R<()> {
        if self.plain || self.replaying {
            return self.raw(32768, bit);
        }
        let mut idx = [usize::MAX; NL];
        let mut ps = [32768u32; NL];
        let alpha = self.p.alpha;
        unroll8!(J, {
            if J < NL {
                if ctx[J] < mx.nctx[J] {
                    idx[J] = (mx.off[J] + ctx[J] * mx.nodes + node) as usize;
                }
                let s = match mx.t.get(idx[J]) {
                    Some(v) => *v,
                    None => 0,
                };
                let par = par_of(PAR, J);
                ps[J] = if par < NL { kt32(s, ps[par], alpha) } else { kt32(s, 32768, 4) };
            }
        });
        let pm = self.p.pmin;
        let lmin = if K > 1 { mx.l[0].min(mx.l[1]).min(if K > 2 { mx.l[2] } else { u32::MAX }).min(if K > 3 { mx.l[3] } else { u32::MAX }) } else { mx.l[0] };
        let (mut num, mut den) = (0u64, 0u64);
        let mut pc = [32768u32; 4];
        unroll4!(I4, {
            let i = I4;
            if i < K {
            let c = ((CAND >> (8 * i)) & 0xFF) as usize;
            let p = if c < NL { ps[c] } else { 32768 };
            let p = p.max(pm).min(rc::ONE - pm);
            pc[i] = p;
            let d = mx.l[i] - lmin;
            let w = if d >= 24 * 256 { 0 } else { (POW2[(d & 255) as usize] >> (d >> 8)) as u64 };
            num += w * p as u64;
            den += w;
            }
        });
        let p = num.checked_div(den).unwrap_or(32768) as u32;
        self.raw(p.max(pm).min(rc::ONE - pm), bit)?;
        let b = *bit;
        let mut nmin = u32::MAX;
        unroll4!(I4, {
            if I4 < K {
                let pb = if b { rc::ONE - pc[I4] } else { pc[I4] };
                mx.l[I4] += COST[((pb >> 4) as usize) & 4095] as u32;
                nmin = nmin.min(mx.l[I4]);
            }
        });
        for i in 0..K.min(4) {
            mx.l[i] -= nmin;
        }
        let limit = self.p.limit;
        unroll8!(J, {
            if J < NL {
                if let Some(s) = mx.t.get_mut(idx[J]) {
                    *s = upd(*s, b, limit);
                }
            }
        });
        Ok(())
    }
    /// A symbol 0..k-1 through a balanced tree of mixed decisions.
    #[inline(always)]
    pub fn msym<const NL: usize, const PAR: u64, const CAND: u32, const K: usize>(
        &mut self,
        mx: &mut Mix<NL>,
        ctx: &[u32; NL],
        k: u32,
        s: &mut u32,
    ) -> R<()> {
        let (mut lo, mut hi, mut node) = (0u32, k.max(1), 1u32);
        let target = *s;
        while hi - lo > 1 {
            let mid = lo + (hi - lo) / 2;
            let mut b = target >= mid;
            self.mbit::<NL, PAR, CAND, K>(mx, ctx, node, &mut b)?;
            if b {
                lo = mid;
            } else {
                hi = mid;
            }
            node = node * 2 + b as u32;
        }
        if !I::ENC {
            *s = lo;
        }
        Ok(())
    }
}
