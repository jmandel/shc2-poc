//! The codec operations: encode (model JSON -> card), decode (card -> Bundle),
//! trace (card -> where the bits go).

use crate::bundle::{self, Sink};
use crate::check;
use crate::cm::*;
use crate::concepts::Concepts;
use crate::model::*;
use crate::parse::{self, Errs};
use crate::rc::{Dec, Enc, MAX_CARD};
use crate::trace::Tracer;
use crate::util::*;
use crate::walk::{Trace, Walk, C_HEADER};


pub struct Out {
    pub status: u32,
    pub data: &'static [u8],
}

fn fail<M: Mem>(mem: &mut M, e: E, dynamic: &[u8]) -> Out {
    let text: &[u8] = if e.msg.is_empty() { dynamic } else { e.msg.as_bytes() };
    match Buf::new(mem, text.len().max(1)) {
        Ok(mut b) => {
            b.s(text);
            let n = b.n;
            let s: &'static mut [u8] = b.b;
            Out { status: e.st as u32, data: s.get(..n).unwrap_or(&[]) }
        }
        Err(_) => Out { status: e.st as u32, data: b"out of memory" },
    }
}

/// One encoding pass (modelled or plain). None: abandoned, or longer than any card.
fn pass<M: Mem>(mem: &mut M, m: &mut Model, cs: &mut Concepts, p: Params, plain: bool, abort_at: usize) -> R<(Option<&'static [u8]>, usize)> {
    let out: &'static mut [u8] = alloc(mem, MAX_CARD + 64)?;
    let mut cx = Cx::new(EncIo { e: Enc::new(out) }, NoTr, plain, p);
    cx.abort_at = abort_at;
    let mut mode = plain;
    cx.raw(32768, &mut mode)?;
    let mut w = Walk::new(cx, mem, m, cs)?;
    match w.run() {
        Ok(()) => {}
        Err(_) if w.cx.aborted => return Ok((None, usize::MAX)),
        Err(e) => return Err(e),
    }
    let len = w.cx.io.e.finish();
    if w.cx.io.e.over || len > MAX_CARD {
        return Ok((None, len));
    }
    let out: &'static mut [u8] = core::mem::take(&mut w.cx.io.e.out);
    let out: &'static [u8] = out;
    Ok((Some(out.get(..len).unwrap_or(&[])), len))
}

/// Parses, checks and normalizes a model; on failure the Out to return.
fn prepare<'a, M: Mem>(mem: &'a mut M, input: &'a [u8]) -> Result<parse::P<'a, M>, Out> {
    let mut pr = match parse::parse(mem, input) {
        Ok(x) => x,
        Err(e) => return Err(Out { status: e.st as u32, data: e.msg.as_bytes() }),
    };
    if !pr.e.any() {
        if let Err(e) = check::validate(pr.mem, &pr.card.m, &pr.card.cs, &mut pr.e, false) {
            return Err(fail(pr.mem, e, b""));
        }
    }
    if pr.e.any() {
        let msg = pr.e.finish();
        let mut tmp = [0u8; 1024];
        let n = msg.len().min(1024);
        for (d, s) in tmp.iter_mut().zip(msg.iter()) {
            *d = *s;
        }
        return Err(fail(pr.mem, malformed(""), tmp.get(..n).unwrap_or(&[])));
    }
    let rank = match pr.card.cs.ranks(pr.mem) {
        Ok(r) => r,
        Err(e) => return Err(fail(pr.mem, e, b"")),
    };
    if let Err(e) = check::normalize(pr.mem, &mut pr.card.m, &mut pr.card.cs, rank) {
        return Err(fail(pr.mem, e, b""));
    }
    Ok(pr)
}

/// Tools: JSON {"modelled":bytes,"plain":bytes,"decisions":n} for a model (no card-size limit).
pub fn sizes<M: Mem>(mem: &mut M, input: &[u8], p: Params) -> Out {
    let mut pr = match prepare(mem, input) {
        Ok(x) => x,
        Err(o) => return o,
    };
    let card = &mut pr.card;
    let mut res = [(0usize, 0u64); 2];
    for (k, plain) in [false, true].into_iter().enumerate() {
        let r = (|| -> R<(usize, u64)> {
            let out: &'static mut [u8] = alloc(pr.mem, MAX_CARD + 64)?;
            let mut cx = Cx::new(EncIo { e: Enc::new(out) }, NoTr, plain, p);
            let mut mode = plain;
            cx.raw(32768, &mut mode)?;
            let mut w = Walk::new(cx, pr.mem, &mut card.m, &mut card.cs)?;
            w.run()?;
            let d = w.cx.work;
            Ok((w.cx.io.e.finish(), d))
        })();
        match r {
            Ok(x) => put(&mut res, k, x),
            Err(e) => return fail(pr.mem, e, b""),
        }
    }
    let mut b = match Buf::new(pr.mem, 128) {
        Ok(b) => b,
        Err(e) => return fail(pr.mem, e, b""),
    };
    b.s(b"{\"modelled\":");
    b.u(res[0].0 as u64);
    b.s(b",\"plain\":");
    b.u(res[1].0 as u64);
    b.s(b",\"work\":");
    b.u(res[0].1);
    b.s(b"}");
    let n = b.n;
    let s: &'static [u8] = b.b;
    Out { status: 0, data: s.get(..n).unwrap_or(&[]) }
}

/// Tools: the card in a forced coding mode (true = plain), possibly non-canonical.
pub fn encode_forced<M: Mem>(mem: &mut M, input: &[u8], p: Params, plain: bool) -> Out {
    let mut pr = match prepare(mem, input) {
        Ok(x) => x,
        Err(o) => return o,
    };
    let card = &mut pr.card;
    match pass(pr.mem, &mut card.m, &mut card.cs, p, plain, usize::MAX) {
        Ok((Some(b), _)) => Out { status: 0, data: b },
        Ok((None, _)) => fail(pr.mem, limit("the card would exceed 4096 bytes"), b""),
        Err(e) => fail(pr.mem, e, b""),
    }
}

/// Encodes a valid, normalized model: the shorter of the modelled and the plain
/// coding (the modelled one on a tie).
pub fn encode_model<M: Mem>(mem: &mut M, m: &mut Model, cs: &mut Concepts, p: Params) -> R<&'static [u8]> {
    let (a, la) = pass(mem, m, cs, p, false, MAX_CARD)?;
    let (b, lb) = pass(mem, m, cs, p, true, if a.is_some() { la.min(MAX_CARD) } else { MAX_CARD })?;
    match (a, b) {
        (Some(x), Some(y)) => Ok(if lb < la { y } else { x }),
        (Some(x), None) => Ok(x),
        (None, Some(y)) => Ok(y),
        (None, None) => Err(limit("the card would exceed 4096 bytes (the codec input limit)")),
    }
}

fn bundle_size<M: Mem>(mem: &mut M, m: &Model, cs: &Concepts) -> R<(usize, bundle::Cache)> {
    let mut cache = bundle::Cache::new(mem, cs)?;
    let mut s = Sink { out: &mut [], n: 0 };
    let n = bundle::render(m, cs, &mut cache, &mut s);
    Ok((n, cache))
}

pub fn encode<M: Mem>(mem: &mut M, input: &[u8], p: Params) -> Out {
    let mut pr = match prepare(mem, input) {
        Ok(x) => x,
        Err(o) => return o,
    };
    let card = &mut pr.card;
    match encode_model(pr.mem, &mut card.m, &mut card.cs, p) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(pr.mem, e, b""),
    }
}

/// Decodes a card into the model, recording every decision.
/// Work units and decisions of the last decode pass (for cost reports).
pub struct Work {
    pub work: u64,
    pub decisions: u64,
}
fn decode_model<M: Mem, T: Trace>(mem: &mut M, card: &[u8], p: Params, tr: T) -> R<(Model, Concepts, T, bool, Rec, Work)> {
    let dec = Dec::new(card)?;
    let mut cx = Cx::new(DecIo { d: dec }, tr, false, p);
    cx.rec = Rec::new(M::take_static::<u16>);
    cx.recording = true;
    if T::ON {
        cx.tr.begin(C_HEADER, -1);
    }
    let mut mode = false;
    cx.raw(32768, &mut mode)?;
    if T::ON {
        cx.tr.end(if mode { b"coding mode: plain (every decision at probability 1/2)" } else { b"coding mode: modelled" }, false);
    }
    cx.plain = mode;
    let mut m = Model::new(mem)?;
    let mut cs = Concepts::new(mem)?;
    let mut w = Walk::new(cx, mem, &mut m, &mut cs)?;
    w.run()?;
    let rec = core::mem::replace(&mut w.cx.rec, Rec::new(M::take_static::<u16>));
    let wk = Work { work: w.cx.work, decisions: w.cx.decisions };
    let tr = w.cx.tr;
    Ok((m, cs, tr, mode, rec, wk))
}

/// Full decode: the card must be the canonical encoding of a valid model.
fn decode_checked<M: Mem, T: Trace>(mem: &mut M, card: &[u8], p: Params, tr: T) -> R<(Model, Concepts, T, bool, Option<Errs>)> {
    decode_checked_w(mem, card, p, tr).map(|x| (x.0, x.1, x.2, x.3, x.4))
}
fn decode_checked_w<M: Mem, T: Trace>(mem: &mut M, card: &[u8], p: Params, tr: T) -> R<(Model, Concepts, T, bool, Option<Errs>, Work)> {
    let (mut m, mut cs, tr, mode, rec, wk) = decode_model(mem, card, p, tr)?;
    let mut e = Errs::new(mem)?;
    check::validate(mem, &m, &cs, &mut e, true)?;
    if e.any() {
        return Ok((m, cs, tr, mode, Some(e), wk));
    }
    let rank = cs.ranks(mem)?;
    check::sort_sets(mem, &mut m, &cs, rank)?;
    check::normalize(mem, &mut m, &mut cs, rank)?;
    // Re-encode the decoded model in the card's mode (FORMAT.md 2.5): the walk derives
    // every coded quantity from the model as the encoder does and codes it with the
    // probabilities the decoder recorded. If any decision differs, the arithmetic code
    // lands in a disjoint interval and the bytes cannot equal the card's.
    let out: &'static mut [u8] = alloc(mem, MAX_CARD + 64)?;
    let mut cx = Cx::new(EncIo { e: Enc::new(out) }, NoTr, mode, p);
    cx.rec = rec;
    cx.replaying = true;
    if !mode {
        cx.plain_enc = Some(Enc::new(&mut []));
    }
    let mut mb = mode;
    cx.raw(32768, &mut mb)?;
    let mut w = Walk::new(cx, mem, &mut m, &mut cs)?;
    match w.run() {
        Ok(()) => {}
        Err(e) if e.st == St::Limit => return Err(e),
        Err(_) => return Err(NON_CANONICAL),
    }
    if !w.cx.rec.all_read() {
        return Err(NON_CANONICAL);
    }
    let len = w.cx.io.e.finish();
    let again = w.cx.io.e.out.get(..len).unwrap_or(&[]);
    if w.cx.io.e.over || again != card {
        return Err(NON_CANONICAL);
    }
    // The other mode must not be shorter (the modelled mode wins ties).
    if !mode {
        let plain_len = w.cx.plain_enc.as_mut().map(|pe| pe.finish()).unwrap_or(usize::MAX);
        if plain_len < card.len() {
            return Err(NON_CANONICAL);
        }
    } else {
        let (a, la) = pass(mem, &mut m, &mut cs, p, false, card.len())?;
        if a.is_some() && la <= card.len() {
            return Err(NON_CANONICAL);
        }
    }
    Ok((m, cs, tr, mode, None, wk))
}

/// Tools: what decoding a card (or the card of a model) costs, as JSON:
/// {"card","work","decisions","facts","bundleBytes","memoryBytes","estInstructions"}.
/// estInstructions is a conservative estimate from the measured costs (FORMAT.md 5.3).
pub fn cost<M: Mem>(mem: &mut M, input: &[u8], is_model: bool, p: Params) -> Out {
    let card: &[u8] = if is_model {
        let o = encode(mem, input, p);
        if o.status != 0 {
            return o;
        }
        o.data
    } else {
        input
    };
    let (m, cs, wk) = match decode_checked_w(mem, card, p, NoTr) {
        Ok((m, cs, _, _, None, wk)) => (m, cs, wk),
        Ok(_) => return fail(mem, malformed("the card decodes to an invalid model"), b""),
        Err(e) => return fail(mem, e, b""),
    };
    let (size, _) = match bundle_size(mem, &m, &cs) {
        Ok(x) => x,
        Err(e) => return fail(mem, e, b""),
    };
    let facts = m.count_facts() as u64;
    let used = mem.used() as u64 + size as u64;
    let est = EST_PER_WORK * wk.work + EST_PER_BUNDLE_BYTE * size as u64 + EST_PER_FACT * facts + EST_FIXED;
    let mut b = match Buf::new(mem, 256) {
        Ok(b) => b,
        Err(e) => return fail(mem, e, b""),
    };
    b.s(b"{\"card\":");
    b.u(card.len() as u64);
    b.s(b",\"work\":");
    b.u(wk.work);
    b.s(b",\"decisions\":");
    b.u(wk.decisions);
    b.s(b",\"facts\":");
    b.u(facts);
    b.s(b",\"bundleBytes\":");
    b.u(size as u64);
    b.s(b",\"memoryBytes\":");
    b.u(used);
    b.s(b",\"estInstructions\":");
    b.u(est);
    b.s(b"}");
    let n = b.n;
    let s: &'static [u8] = b.b;
    Out { status: 0, data: s.get(..n).unwrap_or(&[]) }
}
/// Cost model for `cost`: an upper envelope of every measurement in FORMAT.md 5.3
/// (opt-level 3 build), so the estimate errs high.
pub const EST_PER_WORK: u64 = 1_400;
pub const EST_PER_BUNDLE_BYTE: u64 = 4;
/// Per fact: ordering and checking each day's entries, and rendering them (FORMAT.md 5.4).
pub const EST_PER_FACT: u64 = 6000;
pub const EST_FIXED: u64 = 5_000_000;

pub fn decode<M: Mem>(mem: &mut M, card: &[u8], p: Params) -> Out {
    decode_t(mem, card, p, NoTr)
}
/// Decode with the tracing walker (the tools module uses only this one, so that it
/// carries a single decoding walker).
pub fn decode_traced<M: Mem>(mem: &mut M, card: &[u8], p: Params) -> Out {
    match Tracer::new(mem) {
        Ok(t) => decode_t(mem, card, p, t),
        Err(e) => fail(mem, e, b""),
    }
}
fn decode_t<M: Mem, T: Trace>(mem: &mut M, card: &[u8], p: Params, tr: T) -> Out {
    if card.len() > MAX_CARD {
        return fail(mem, limit("the card is longer than 4096 bytes"), b"");
    }
    let (m, cs) = match decode_checked(mem, card, p, tr) {
        Ok((m, cs, _, _, None)) => (m, cs),
        Ok((_, _, _, _, Some(mut e))) => {
            let mut tmp = [0u8; 1024];
            let msg = e.finish();
            let n = msg.len().min(1024);
            for (d, s) in tmp.iter_mut().zip(msg.iter()) {
                *d = *s;
            }
            return fail(mem, malformed(""), tmp.get(..n).unwrap_or(&[]));
        }
        Err(e) => return fail(mem, e, b""),
    };
    let (size, mut cache) = match bundle_size(mem, &m, &cs) {
        Ok(x) => x,
        Err(e) => return fail(mem, e, b""),
    };
    let out: &'static mut [u8] = match alloc(mem, size) {
        Ok(o) => o,
        Err(e) => return fail(mem, e, b""),
    };
    let mut s = Sink { out, n: 0 };
    let n = bundle::render(&m, &cs, &mut cache, &mut s);
    let out: &'static mut [u8] = core::mem::take(&mut s.out);
    let out: &'static [u8] = out;
    Out { status: 0, data: out.get(..n).unwrap_or(&[]) }
}

/// Where the bits of a card go: JSON with per-category totals and per-symbol costs.
pub fn trace<M: Mem>(mem: &mut M, card: &[u8], p: Params) -> Out {
    if card.len() > MAX_CARD {
        return fail(mem, limit("the card is longer than 4096 bytes"), b"");
    }
    let tr = match Tracer::new(mem) {
        Ok(t) => t,
        Err(e) => return fail(mem, e, b""),
    };
    match decode_checked(mem, card, p, tr) {
        Ok((_, _, mut tr, mode, None)) => {
            let bits = card.len() as u64 * 8 * 256;
            let mut head = match Buf::new(mem, 64) {
                Ok(b) => b,
                Err(e) => return fail(mem, e, b""),
            };
            head.s(b"{\"bytes\":");
            head.u(card.len() as u64);
            head.s(b",");
            let body = tr.finish(bits, mode);
            if body.is_empty() {
                return fail(mem, limit("out of memory (trace)"), b"");
            }
            let total = head.n + body.len();
            let out: &'static mut [u8] = match alloc(mem, total) {
                Ok(o) => o,
                Err(e) => return fail(mem, e, b""),
            };
            for (d, s) in out.iter_mut().zip(head.as_slice().iter().chain(body.iter())) {
                *d = *s;
            }
            Out { status: 0, data: out }
        }
        Ok((_, _, _, _, Some(mut e))) => {
            let mut tmp = [0u8; 1024];
            let msg = e.finish();
            let n = msg.len().min(1024);
            for (d, s) in tmp.iter_mut().zip(msg.iter()) {
                *d = *s;
            }
            fail(mem, malformed(""), tmp.get(..n).unwrap_or(&[]))
        }
        Err(e) => fail(mem, e, b""),
    }
}
