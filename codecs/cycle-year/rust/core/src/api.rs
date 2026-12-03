//! The codec operations: encode (model JSON -> card), decode (card -> Bundle),
//! trace (card -> where the bits go).

use crate::bundle::{self, Sink, MAX_BUNDLE};
use crate::check;
use crate::cm::*;
use crate::concepts::Concepts;
use crate::model::*;
use crate::parse::{self, Errs};
use crate::rc::{Dec, Enc, MAX_CARD};
use crate::trace::Tracer;
use crate::util::*;
use crate::walk::{Trace, Walk, C_HEADER};

/// Largest model JSON the encoder reads (FORMAT.md 5).
pub const MAX_MODEL_JSON: usize = 6 * 1024 * 1024;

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
    if input.len() > MAX_MODEL_JSON {
        return Err(fail(mem, limit("the model JSON is larger than 6 MiB; its Bundle would exceed the 4 MiB output limit"), b""));
    }
    let mut pr = match parse::parse(mem, input) {
        Ok(x) => x,
        Err(e) => return Err(Out { status: e.st as u32, data: e.msg.as_bytes() }),
    };
    if !pr.e.any() {
        check::validate(&pr.card.m, &pr.card.cs, &mut pr.e, false);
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
    check::normalize(&mut pr.card.m, &mut pr.card.cs, rank);
    let size = match bundle_size(pr.mem, &pr.card.m, &pr.card.cs) {
        Ok((n, _)) => n,
        Err(e) => return Err(fail(pr.mem, e, b"")),
    };
    if size > MAX_BUNDLE {
        return Err(fail(pr.mem, limit("the Bundle would exceed the 4 MiB codec output limit"), b""));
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
            let d = w.cx.decisions;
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
    b.s(b",\"decisions\":");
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
    let (a, la) = pass(mem, m, cs, p, false, usize::MAX)?;
    let (b, lb) = pass(mem, m, cs, p, true, if a.is_some() { la } else { usize::MAX })?;
    match (a, b) {
        (Some(x), Some(y)) => Ok(if lb < la { y } else { x }),
        (Some(x), None) => Ok(x),
        (None, Some(y)) => Ok(y),
        (None, None) => Err(limit("the card would exceed 4096 bytes (the codec input limit)")),
    }
}

fn bundle_size<M: Mem>(mem: &mut M, m: &Model, cs: &Concepts) -> R<(usize, bundle::Cache)> {
    let cache = bundle::Cache::new(mem, cs)?;
    let mut s = Sink { out: &mut [], n: 0 };
    let n = bundle::render(m, cs, &cache, &mut s);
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
fn decode_model<M: Mem, T: Trace>(mem: &mut M, card: &[u8], p: Params, tr: T) -> R<(Model, Concepts, T, bool, &'static [u32])> {
    let dec = Dec::new(card)?;
    let mut cx = Cx::new(DecIo { d: dec }, tr, false, p);
    cx.rec = alloc(mem, MAX_DECISIONS as usize + 1)?;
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
    let n = (w.cx.decisions as usize).min(w.cx.rec.len());
    let rec: &'static mut [u32] = core::mem::take(&mut w.cx.rec);
    let rec: &'static [u32] = rec;
    let tr = w.cx.tr;
    Ok((m, cs, tr, mode, rec.get(..n).unwrap_or(&[])))
}

/// Full decode: the card must be the canonical encoding of a valid model.
fn decode_checked<M: Mem, T: Trace>(mem: &mut M, card: &[u8], p: Params, tr: T) -> R<(Model, Concepts, T, bool, Option<Errs>)> {
    let (mut m, mut cs, tr, mode, rec) = decode_model(mem, card, p, tr)?;
    let mut e = Errs::new(mem)?;
    check::validate(&m, &cs, &mut e, true);
    if e.any() {
        return Ok((m, cs, tr, mode, Some(e)));
    }
    let rank = cs.ranks(mem)?;
    check::sort_sets(&mut m, &cs, rank);
    check::normalize(&mut m, &mut cs, rank);
    // Re-encode the decoded model in the card's mode (FORMAT.md 2.5): the walk derives
    // every coded quantity from the model as the encoder does; each decision must
    // equal the recorded one, whose probability is then the encoder's own.
    let out: &'static mut [u8] = alloc(mem, MAX_CARD + 64)?;
    let mut cx = Cx::new(EncIo { e: Enc::new(out) }, NoTr, mode, p);
    cx.replay = rec;
    cx.replaying = true;
    let mut mb = mode;
    cx.raw(32768, &mut mb)?;
    let mut w = Walk::new(cx, mem, &mut m, &mut cs)?;
    match w.run() {
        Ok(()) => {}
        Err(e) if e.st == St::Limit => return Err(e),
        Err(_) => return Err(NON_CANONICAL),
    }
    if w.cx.pos != rec.len() {
        return Err(NON_CANONICAL);
    }
    let len = w.cx.io.e.finish();
    let again = w.cx.io.e.out.get(..len).unwrap_or(&[]);
    if w.cx.io.e.over || again != card {
        return Err(NON_CANONICAL);
    }
    // The other mode must not be shorter (the modelled mode wins ties).
    if !mode {
        if crate::rc::replay_len(rec, true) < card.len() {
            return Err(NON_CANONICAL);
        }
    } else {
        let (a, la) = pass(mem, &mut m, &mut cs, p, false, card.len())?;
        if a.is_some() && la <= card.len() {
            return Err(NON_CANONICAL);
        }
    }
    Ok((m, cs, tr, mode, None))
}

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
    let (size, cache) = match bundle_size(mem, &m, &cs) {
        Ok(x) => x,
        Err(e) => return fail(mem, e, b""),
    };
    if size > MAX_BUNDLE {
        return fail(mem, limit("the Bundle would exceed the 4 MiB codec output limit"), b"");
    }
    let out: &'static mut [u8] = match alloc(mem, size) {
        Ok(o) => o,
        Err(e) => return fail(mem, e, b""),
    };
    let mut s = Sink { out, n: 0 };
    let n = bundle::render(&m, &cs, &cache, &mut s);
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
                return fail(mem, limit("the trace is longer than 4 MiB"), b"");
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
