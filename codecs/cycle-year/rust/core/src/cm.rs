//! Simple 2-level KT chains, adaptive Elias-gamma integers, and script-neutral LZ77 TextModel.
//! Bit-identical to src/cm.ts; zero floats, zero panics.

use crate::rc::{self, Dec, Enc, PROB_ONE};
use crate::util::*;

const ALPHA: u64 = 8;
const LIMIT: u32 = 255;
const PMIN: u32 = 16;

#[inline]
fn clamp_prob(p: u32) -> u32 {
    p.clamp(PMIN, PROB_ONE - PMIN)
}

pub struct Chain {
    root0: &'static mut [u16],
    root1: &'static mut [u16],
    ctx0: &'static mut [u16],
    ctx1: &'static mut [u16],
    num_ctx: usize,
    nodes: usize,
}
impl Chain {
    pub fn new<M: Mem>(m: &mut M, plain: bool, num_ctx: usize, nodes: usize) -> R<Self> {
        if plain {
            return Ok(Self { root0: &mut [], root1: &mut [], ctx0: &mut [], ctx1: &mut [], num_ctx, nodes });
        }
        let cn = num_ctx.saturating_mul(nodes);
        Ok(Self {
            root0: alloc(m, nodes)?,
            root1: alloc(m, nodes)?,
            ctx0: alloc(m, cn)?,
            ctx1: alloc(m, cn)?,
            num_ctx,
            nodes,
        })
    }
    pub fn prob(&self, ctx: usize, node: usize) -> u32 {
        let r0 = at(self.root0, node) as u64;
        let r1 = at(self.root1, node) as u64;
        let mut p = (r0 * 4 * PROB_ONE as u64 + 4 * 32768) / (4 * (r0 + r1) + 4);
        if self.num_ctx > 0 && ctx < self.num_ctx {
            let idx = ctx * self.nodes + node;
            let c0 = at(self.ctx0, idx) as u64;
            let c1 = at(self.ctx1, idx) as u64;
            p = (c0 * 4 * PROB_ONE as u64 + ALPHA * p) / (4 * (c0 + c1) + ALPHA);
        }
        clamp_prob(p as u32)
    }
    pub fn update(&mut self, ctx: usize, node: usize, bit: bool) {
        let (mut r0, mut r1) = (at(self.root0, node) as u32, at(self.root1, node) as u32);
        if bit { r1 += 1; } else { r0 += 1; }
        if r0 + r1 > LIMIT {
            r0 = (r0 + 1) >> 1;
            r1 = (r1 + 1) >> 1;
        }
        put(self.root0, node, r0 as u16);
        put(self.root1, node, r1 as u16);
        if self.num_ctx > 0 && ctx < self.num_ctx {
            let idx = ctx * self.nodes + node;
            let (mut c0, mut c1) = (at(self.ctx0, idx) as u32, at(self.ctx1, idx) as u32);
            if bit { c1 += 1; } else { c0 += 1; }
            if c0 + c1 > LIMIT {
                c0 = (c0 + 1) >> 1;
                c1 = (c1 + 1) >> 1;
            }
            put(self.ctx0, idx, c0 as u16);
            put(self.ctx1, idx, c1 as u16);
        }
    }
}

pub fn tree_nodes(k: usize) -> usize {
    let mut n = 1usize;
    while n < k { n <<= 1; }
    n * 2
}

pub struct IntModel {
    pub zs: Chain,
    pub len: Chain,
    pub man: Chain,
}
impl IntModel {
    pub fn new<M: Mem>(m: &mut M, plain: bool, num_ctx: usize, max_bits: usize) -> R<Self> {
        Ok(Self {
            zs: Chain::new(m, plain, num_ctx, 2)?,
            len: Chain::new(m, plain, num_ctx, max_bits)?,
            man: Chain::new(m, plain, num_ctx, max_bits * 4 + 4)?,
        })
    }
}

pub const CAT_NAMES: [&str; 26] = [
    "header", "patient", "source", "conditions", "coverage", "intervals", "procedures",
    "answers", "bleeding", "volume", "pain", "symptoms", "bbt", "skinTemp", "mucus",
    "ovulationTest", "progesteroneTest", "pregnancyTest", "sex", "mood", "energy",
    "sleep", "pill", "medications", "custom", "times",
];
pub const CAT_DECL: usize = 26;
pub const NCATS: usize = 27;

pub fn cat_name(idx: usize) -> &'static str {
    if idx < CAT_NAMES.len() {
        at(&CAT_NAMES, idx)
    } else {
        "declarations"
    }
}

#[derive(Clone, Copy, Default)]
pub struct SymRec {
    pub cat: u8,
    pub day: i16,
    pub days: u16,
    pub what: Sref,
    pub cost: u64,
    pub merged: u8,
}
impl Pod for SymRec {}

pub struct SymTracer {
    pub syms: Av<SymRec>,
    pub strs: StrTab,
    pub stack: [(u8, i16, u64); 8],
    pub depth: usize,
    pub pend_on: bool,
    pub pend_cat: u8,
    pub pend_a: i16,
    pub pend_b: i16,
    pub pend_cost: u64,
    pub loose: [u64; NCATS],
    pub cat_bits256: [u64; NCATS],
}

impl SymTracer {
    pub fn new<M: Mem>(mem: &mut M) -> R<Self> {
        Ok(Self {
            syms: Av::with_cap(mem, 256)?,
            strs: StrTab::new(mem)?,
            stack: [(0, -1, 0); 8],
            depth: 0,
            pend_on: false,
            pend_cat: 0,
            pend_a: 0,
            pend_b: 0,
            pend_cost: 0,
            loose: [0; NCATS],
            cat_bits256: [0; NCATS],
        })
    }
    #[inline]
    pub fn charge(&mut self, cur_cat: usize, cost: u64) {
        if self.depth > 0 {
            let d = (self.depth - 1).min(7);
            self.stack[d].2 += cost;
        } else {
            let c = cur_cat.min(NCATS - 1);
            self.loose[c] += cost;
        }
    }
    #[inline]
    pub fn begin(&mut self, cat: usize, day: i16) {
        if self.depth < 8 {
            self.stack[self.depth] = (cat.min(NCATS - 1) as u8, day, 0);
            self.depth += 1;
        }
    }
    pub fn flush<M: Mem>(&mut self, mem: &mut M) -> R<()> {
        if self.pend_on {
            let span = (self.pend_b as i32 - self.pend_a as i32 + 1).max(1) as u16;
            self.syms.push(mem, SymRec {
                cat: self.pend_cat,
                day: self.pend_a,
                days: span,
                what: Sref::default(),
                cost: self.pend_cost,
                merged: 1,
            })?;
            self.pend_on = false;
        }
        Ok(())
    }
    pub fn end<M: Mem>(&mut self, mem: &mut M, desc: &[u8], merge: bool) -> R<()> {
        if self.depth == 0 {
            return Ok(());
        }
        self.depth -= 1;
        let (cat, day, cost) = self.stack[self.depth.min(7)];
        if cost == 0 {
            return Ok(());
        }
        self.cat_bits256[(cat as usize).min(NCATS - 1)] += cost;
        if merge && day >= 0 {
            if self.pend_on && self.pend_cat == cat && self.pend_b + 1 == day {
                self.pend_b = day;
                self.pend_cost += cost;
                return Ok(());
            }
            self.flush(mem)?;
            self.pend_on = true;
            self.pend_cat = cat;
            self.pend_a = day;
            self.pend_b = day;
            self.pend_cost = cost;
            return Ok(());
        }
        self.flush(mem)?;
        let sr = self.strs.add(mem, desc)?;
        self.syms.push(mem, SymRec { cat, day, days: 1, what: sr, cost, merged: 0 })?;
        Ok(())
    }
    pub fn render_json<M: Mem>(&mut self, mem: &mut M, card_len: usize, plain: bool, decisions: u64, work: u64) -> R<&'static [u8]> {
        self.flush(mem)?;
        for i in 0..NCATS {
            let l = at(&self.loose, i);
            if l > 0 {
                self.cat_bits256[i] += l;
                let mut lb = Buf::new(mem, 48)?;
                lb.s(mem, cat_name(i).as_bytes())?;
                lb.s(mem, b": framing")?;
                let sr = self.strs.add(mem, lb.as_slice())?;
                self.syms.push(mem, SymRec { cat: i as u8, day: -1, days: 1, what: sr, cost: l, merged: 0 })?;
            }
        }
        let mut b = Buf::new(mem, 16384)?;
        b.s(mem, b"{\"bytes\":")?;
        b.u(mem, card_len as u64)?;
        b.s(mem, b",\"symbols\":[")?;
        for i in 0..self.syms.n {
            if i > 0 { b.byte(mem, b',')?; }
            let s = self.syms.get(i);
            let cname = cat_name(s.cat as usize);
            b.s(mem, b"{\"cat\":\"")?;
            b.s(mem, cname.as_bytes())?;
            b.s(mem, b"\",\"day\":")?;
            b.i(mem, s.day as i64)?;
            if s.days != 1 || s.merged != 0 {
                b.s(mem, b",\"days\":")?;
                b.u(mem, s.days as u64)?;
            }
            b.s(mem, b",\"what\":")?;
            if s.merged != 0 {
                let mut wb = Buf::new(mem, 64)?;
                if s.days > 1 {
                    wb.s(mem, b"days ")?;
                    wb.i(mem, s.day as i64)?;
                    wb.s(mem, b"\xE2\x80\x93")?;
                    wb.i(mem, s.day as i64 + s.days as i64 - 1)?;
                } else {
                    wb.s(mem, b"day ")?;
                    wb.i(mem, s.day as i64)?;
                }
                wb.byte(mem, b' ')?;
                wb.s(mem, cname.as_bytes())?;
                wb.s(mem, b": not recorded")?;
                b.json_str(mem, wb.as_slice())?;
            } else {
                b.json_str(mem, self.strs.get(s.what))?;
            }
            b.s(mem, b",\"cost\":")?;
            b.u(mem, s.cost)?;
            b.byte(mem, b'}')?;
        }
        b.s(mem, b"],\"categories\":{")?;
        let mut total = 0u64;
        for i in 0..NCATS {
            if i > 0 { b.byte(mem, b',')?; }
            b.byte(mem, b'"')?;
            b.s(mem, cat_name(i).as_bytes())?;
            b.s(mem, b"\":")?;
            let v = at(&self.cat_bits256, i);
            total += v;
            b.u(mem, v)?;
        }
        let card_bits256 = (card_len as u64) * 2048;
        b.s(mem, b"},\"modelledBits256\":")?;
        b.u(mem, total)?;
        b.s(mem, b",\"cardBits256\":")?;
        b.u(mem, card_bits256)?;
        b.s(mem, b",\"terminationBits256\":")?;
        b.i(mem, card_bits256 as i64 - total as i64)?;
        b.s(mem, b",\"mode\":\"")?;
        b.s(mem, if plain { b"plain" as &[u8] } else { b"modelled" })?;
        b.s(mem, b"\",\"decisions\":")?;
        b.u(mem, decisions)?;
        b.s(mem, b",\"work\":")?;
        b.u(mem, work)?;
        b.byte(mem, b'}')?;
        let n = b.n;
        Ok(b.b.get(..n).unwrap_or(&[]))
    }
}

pub trait Io {
    const ENC: bool;
    fn code(&mut self, p0: u32, bit: &mut bool);
    fn progress(&self) -> usize { 0 }
}
pub struct EncIo {
    pub e: Enc,
}
impl Io for EncIo {
    const ENC: bool = true;
    #[inline]
    fn code(&mut self, p0: u32, bit: &mut bool) { self.e.bit(p0, *bit); }
    fn progress(&self) -> usize { self.e.nz }
}
pub struct DecIo<'a> {
    pub d: Dec<'a>,
}
impl<'a> Io for DecIo<'a> {
    const ENC: bool = false;
    #[inline]
    fn code(&mut self, p0: u32, bit: &mut bool) { *bit = self.d.bit(p0); }
}

pub struct Coder<I: Io> {
    pub io: I,
    pub plain: bool,
    pub decisions: u64,
    pub work: u64,
    pub abort_at: usize,
    pub aborted: bool,
    pub cat: usize,
    pub tracer: Option<SymTracer>,
}

impl<I: Io> Coder<I> {
    pub fn new(io: I, plain: bool, tracer: Option<SymTracer>) -> Self {
        Self {
            io,
            plain,
            decisions: 0,
            work: 0,
            abort_at: usize::MAX,
            aborted: false,
            cat: 0,
            tracer,
        }
    }
    #[inline]
    pub fn tr_begin(&mut self, cat: usize, day: i16) {
        if let Some(t) = self.tracer.as_mut() {
            t.begin(cat, day);
        }
    }
    #[inline]
    pub fn tr_end<M: Mem>(&mut self, mem: &mut M, desc: &[u8], merge: bool) -> R<()> {
        if let Some(t) = self.tracer.as_mut() {
            t.end(mem, desc, merge)?;
        }
        Ok(())
    }
    #[inline]
    pub fn raw(&mut self, p0: u32, val: bool) -> R<bool> {
        let p = p0.clamp(1, PROB_ONE - 1);
        self.decisions += 1;
        self.work += 1;
        if I::ENC && (self.decisions & 255) == 0 && self.io.progress() > self.abort_at {
            self.aborted = true;
            return Err(limit("pass abandoned"));
        }
        let mut b = val;
        self.io.code(p, &mut b);
        if let Some(t) = self.tracer.as_mut() {
            let pa = if b { PROB_ONE - p } else { p };
            let c = rc::cost256(pa) as u64;
            t.charge(self.cat, c);
        }
        Ok(b)
    }
    #[inline]
    pub fn flag(&mut self, val: bool) -> R<bool> {
        self.raw(32768, val)
    }
    #[inline]
    pub fn bit(&mut self, ch: &mut Chain, ctx: usize, val: bool, node: usize) -> R<bool> {
        if self.plain {
            return self.raw(32768, val);
        }
        let p = ch.prob(ctx, node);
        let b = self.raw(p, val)?;
        ch.update(ctx, node, b);
        Ok(b)
    }
    pub fn uni(&mut self, n: u64, val: u64) -> R<u64> {
        if n <= 1 {
            return Ok(0);
        }
        let w = bitlen(n - 1);
        let mut base = 0u64;
        for b in (0..w).rev() {
            let half = 1u64 << b;
            let c0 = n.min(base + half).saturating_sub(base);
            let c1 = n.min(base + 2 * half).saturating_sub(base + half);
            if c1 == 0 {
                continue;
            }
            let p0 = (c0 * PROB_ONE as u64).checked_div(c0 + c1).unwrap_or(32768) as u32;
            let want = if I::ENC { ((val >> b) & 1) == 1 } else { false };
            if self.raw(p0, want)? {
                base += half;
            }
        }
        Ok(base)
    }
    pub fn sym(&mut self, ch: &mut Chain, ctx: usize, k: usize, val: usize) -> R<usize> {
        if k <= 1 {
            return Ok(0);
        }
        let (mut lo, mut hi, mut node) = (0usize, k, 1usize);
        while hi - lo > 1 {
            let mid = lo + ((hi - lo) >> 1);
            let b = self.bit(ch, ctx, val >= mid, node)?;
            if b { lo = mid; } else { hi = mid; }
            node = node * 2 + b as usize;
        }
        Ok(lo)
    }
    pub fn uint(&mut self, im: &mut IntModel, ctx: usize, max_bits: u32, val: u64) -> R<u64> {
        let n = if I::ENC { val.wrapping_add(1) } else { 0 };
        let nb = if I::ENC { bitlen(n).max(1) } else { 0 };
        let mut len = 1u32;
        while len < max_bits {
            let more = self.bit(&mut im.len, ctx, nb > len, (len - 1) as usize)?;
            if !more { break; }
            len += 1;
        }
        let mut out = 1u64;
        let mut prefix = 1usize;
        for pos in 0..(len - 1) {
            let shift = len - 2 - pos;
            let want = if I::ENC { ((n >> shift) & 1) == 1 } else { false };
            let b = if pos < 2 {
                let b = self.bit(&mut im.man, ctx, want, (len as usize - 1) * 4 + prefix)?;
                prefix = (prefix << 1) | b as usize;
                b
            } else {
                self.raw(32768, want)?
            };
            out = (out << 1) | b as u64;
        }
        Ok(out.wrapping_sub(1))
    }
    pub fn sint(&mut self, im: &mut IntModel, ctx: usize, max_bits: u32, val: i64) -> R<i64> {
        let nz = self.bit(&mut im.zs, ctx, val != 0, 0)?;
        if !nz { return Ok(0); }
        let neg = self.bit(&mut im.zs, ctx, val < 0, 1)?;
        let mag = self.uint(im, ctx, max_bits, val.unsigned_abs().saturating_sub(1))?.saturating_add(1);
        let a = mag.min(i64::MAX as u64) as i64;
        Ok(if neg { -a } else { a })
    }
}

fn utf8_class(prev: Option<u8>) -> usize {
    match prev {
        None => 0,
        Some(b'a'..=b'z') => 1,
        Some(b'A'..=b'Z') => 2,
        Some(b'0'..=b'9') => 3,
        Some(b'-' | b'_' | b'.' | b'/' | b':') => 4,
        Some(b' ') => 5,
        Some(0..=0x7F) => 6,
        Some(0xC0..=0xFF) => 7,
        Some(_) => 8,
    }
}

const LZ_MAX_WIN: usize = 4096;
const LZ_MAX_LEN: usize = 255;

pub struct TextModel {
    end_ch: Chain,
    match_ch: Chain,
    byte_ch: Chain,
    len_im: IntModel,
    dist_im: IntModel,
    history: Av<u8>,
}

impl TextModel {
    pub fn new<M: Mem>(m: &mut M, plain: bool) -> R<Self> {
        Ok(Self {
            end_ch: Chain::new(m, plain, 36, 1)?,
            match_ch: Chain::new(m, plain, 2, 1)?,
            byte_ch: Chain::new(m, plain, 257, 512)?,
            len_im: IntModel::new(m, plain, 1, 9)?,
            dist_im: IntModel::new(m, plain, 1, 13)?,
            history: Av::with_cap(m, 512)?,
        })
    }
    fn find_best_match(&self, src: &[u8], pos: usize) -> (usize, usize) {
        let h_len = self.history.n;
        let rem = LZ_MAX_LEN.min(src.len().saturating_sub(pos));
        if rem < 3 || h_len < 3 { return (0, 0); }
        let max_dist = h_len.min(LZ_MAX_WIN);
        let hs = self.history.as_slice();
        let b0 = at(src, pos);
        let b1 = at(src, pos + 1);
        let b2 = at(src, pos + 2);
        let mut best_len = 0usize;
        let mut best_dist = 0usize;
        for dist in 1..=max_dist {
            let start = h_len - dist;
            if at(hs, start) != b0 { continue; }
            let h1 = if start + 1 < h_len { at(hs, start + 1) } else { at(src, pos + (start + 1 - h_len)) };
            if h1 != b1 { continue; }
            let h2 = if start + 2 < h_len { at(hs, start + 2) } else { at(src, pos + (start + 2 - h_len)) };
            if h2 != b2 { continue; }
            let mut len = 3usize;
            while len < rem {
                let hb = if start + len < h_len { at(hs, start + len) } else { at(src, pos + (start + len - h_len)) };
                if hb != at(src, pos + len) { break; }
                len += 1;
            }
            if len > best_len {
                best_len = len;
                best_dist = dist;
                if best_len == rem { break; }
            }
        }
        if best_len >= 4 || (best_len == 3 && best_dist <= 128) {
            (best_dist, best_len)
        } else {
            (0, 0)
        }
    }
    pub fn code<M: Mem, I: Io>(
        &mut self,
        m: &mut M,
        c: &mut Coder<I>,
        src: &[u8],
        out: &mut Buf,
        max_bytes: usize,
        use_history: bool,
    ) -> R<()> {
        out.n = 0;
        let mut prev_was_match = false;
        while out.n < max_bytes {
            let prev_b = if out.n == 0 { None } else { Some(at(out.as_slice(), out.n - 1)) };
            let cl = utf8_class(prev_b);
            let lb = if out.n == 0 { 0 } else if out.n <= 4 { 1 } else if out.n <= 16 { 2 } else { 3 };
            let is_end = c.bit(&mut self.end_ch, cl * 4 + lb, I::ENC && out.n >= src.len(), 0)?;
            if is_end { break; }
            let can_match = use_history && self.history.n >= 3;
            let (mdist, mlen) = if can_match && I::ENC { self.find_best_match(src, out.n) } else { (0, 0) };
            let is_match = if can_match { c.bit(&mut self.match_ch, prev_was_match as usize, mlen > 0, 0)? } else { false };
            if is_match {
                let len = c.uint(&mut self.len_im, 0, 9, mlen.saturating_sub(3) as u64)? as usize + 3;
                let max_dist = self.history.n.min(LZ_MAX_WIN);
                let dist = c.uint(&mut self.dist_im, 0, 13, mdist.saturating_sub(1) as u64)? as usize + 1;
                if dist < 1 || dist > max_dist || out.n + len > max_bytes {
                    return Err(malformed("malformed text back-reference"));
                }
                c.work += len as u64;
                for _ in 0..len {
                    let b = self.history.get(self.history.n - dist);
                    out.byte(m, b)?;
                    self.history.push(m, b)?;
                }
                prev_was_match = true;
            } else {
                let ctx = match prev_b { Some(x) => x as usize, None => 256 };
                let b = c.sym(&mut self.byte_ch, ctx, 256, if I::ENC { at(src, out.n) as usize } else { 0 })? as u8;
                out.byte(m, b)?;
                if use_history { self.history.push(m, b)?; }
                prev_was_match = false;
            }
        }
        if use_history && out.n > 0 {
            self.history.push(m, 0)?;
        }
        if !I::ENC && core::str::from_utf8(out.as_slice()).is_err() {
            return Err(malformed("invalid UTF-8 text"));
        }
        Ok(())
    }
}
