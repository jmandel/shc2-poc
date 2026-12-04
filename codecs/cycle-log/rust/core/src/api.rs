//! Public codec API: encode, decode (with canonical re-encode check), trace, cost, sizes, encode_forced.

use crate::bundle;
use crate::cm::*;
use crate::json;
use crate::model::*;
use crate::rc::{Dec, Enc, MAX_CARD};
use crate::util::*;
use crate::walk::Walk;

pub struct Out {
    pub status: u32,
    pub data: &'static [u8],
}

fn fail<M: Mem>(mem: &mut M, e: E) -> Out {
    let msg = e.msg.as_bytes();
    match Buf::new(mem, msg.len().max(1)) {
        Ok(mut b) => {
            let _ = b.s(mem, msg);
            let n = b.n;
            Out { status: e.st as u32, data: b.b.get(..n).unwrap_or(&[]) }
        }
        Err(_) => Out { status: e.st as u32, data: b"out of memory" },
    }
}

fn encode_pass<M: Mem>(
    mem: &mut M,
    m: &mut Model,
    cs: &mut Concepts,
    plain: bool,
    abort_at: usize,
    max_out: usize,
) -> R<(Option<&'static [u8]>, usize, u64)> {
    let out = alloc::<M, u8>(mem, max_out + 64)?;
    let mut c = Coder::new(EncIo { e: Enc::new(out) }, plain, None);
    c.abort_at = abort_at;
    c.raw(32768, plain)?;
    let mut w = Walk::new(c, mem, m, cs)?;
    match w.run() {
        Ok(()) => {}
        Err(_) if w.c.aborted => return Ok((None, usize::MAX, w.c.decisions)),
        Err(e) => return Err(e),
    }
    let len = w.c.io.e.finish();
    let decs = w.c.decisions;
    if w.c.io.e.over || len > max_out {
        return Ok((None, len, decs));
    }
    let buf: &'static mut [u8] = core::mem::take(&mut w.c.io.e.out);
    Ok((Some(buf.get(..len).unwrap_or(&[])), len, decs))
}

fn encode_model_canonical<M: Mem>(mem: &mut M, m: &mut Model, cs: &mut Concepts) -> R<&'static [u8]> {
    let (a, la, _) = encode_pass(mem, m, cs, false, MAX_CARD, MAX_CARD)?;
    let (b, lb, _) = encode_pass(mem, m, cs, true, if a.is_some() { la.min(MAX_CARD) } else { MAX_CARD }, MAX_CARD)?;
    match (a, b) {
        (Some(x), Some(y)) => Ok(if lb < la { y } else { x }),
        (Some(x), None) => Ok(x),
        (None, Some(y)) => Ok(y),
        (None, None) => Err(limit("card exceeds 4096 bytes")),
    }
}

pub fn encode<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let (mut m, mut cs) = match json::parse_model(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    match encode_model_canonical(mem, &mut m, &mut cs) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(mem, e),
    }
}

pub fn encode_forced<M: Mem>(mem: &mut M, input: &[u8], plain: bool) -> Out {
    let (mut m, mut cs) = match json::parse_model(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    match encode_pass(mem, &mut m, &mut cs, plain, MAX_CARD, MAX_CARD) {
        Ok((Some(bytes), _, _)) => Out { status: 0, data: bytes },
        Ok((None, _, _)) => fail(mem, limit("card exceeds 4096 bytes")),
        Err(e) => fail(mem, e),
    }
}

pub fn sizes<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let (mut m, mut cs) = match json::parse_model(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    let big = 65536usize;
    let (_, la, decs) = match encode_pass(mem, &mut m, &mut cs, false, big, big) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    let (_, lb, _) = match encode_pass(mem, &mut m, &mut cs, true, big, big) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    let mut b = match Buf::new(mem, 128) {
        Ok(b) => b,
        Err(e) => return fail(mem, e),
    };
    let r = (|| -> R<()> {
        b.s(mem, b"{\"modelled\":")?;
        b.u(mem, la as u64)?;
        b.s(mem, b",\"plain\":")?;
        b.u(mem, lb as u64)?;
        b.s(mem, b",\"decisions\":")?;
        b.u(mem, decs)?;
        b.byte(mem, b'}')?;
        Ok(())
    })();
    if let Err(e) = r { return fail(mem, e); }
    let n = b.n;
    Out { status: 0, data: b.b.get(..n).unwrap_or(&[]) }
}

fn decode_checked<M: Mem>(mem: &mut M, card: &[u8], trace_on: bool) -> R<(Model, Concepts, u64, u64, bool, Option<SymTracer>)> {
    if card.len() > MAX_CARD {
        return Err(limit("card exceeds 4096 bytes"));
    }
    let dec = Dec::new(card)?;
    let tracer = if trace_on { Some(SymTracer::new(mem)?) } else { None };
    let mut c = Coder::new(DecIo { d: dec }, false, tracer);
    c.tr_begin(0, -1);
    let mode = c.raw(32768, false)?;
    c.tr_end(mem, if mode { b"coding mode: plain" } else { b"coding mode: modelled" }, false)?;
    c.plain = mode;
    let mut m = Model::new();
    let mut cs = Concepts::new(mem)?;
    let (work, decisions, tracer_out) = {
        let mut w = Walk::new(c, mem, &mut m, &mut cs)?;
        w.run()?;
        (w.c.work, w.c.decisions, w.c.tracer)
    };
    m.normalize(mem, &mut cs)?;
    if m.has_dated {
        match m.dated_min_max() {
            Some((0, max_d)) if (max_d as usize) + 1 == m.days as usize => {}
            _ => return Err(malformed("non-canonical dated span (missing fact on first or last day)")),
        }
    }
    let again = encode_model_canonical(mem, &mut m, &mut cs)?;
    if again != card {
        return Err(malformed("non-canonical card (re-encoding decoded model gives different bytes)"));
    }
    Ok((m, cs, work, decisions, mode, tracer_out))
}

pub fn decode<M: Mem>(mem: &mut M, card: &[u8]) -> Out {
    let (m, cs, _, _, _, _) = match decode_checked(mem, card, false) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    match bundle::render_bundle(mem, &m, &cs) {
        Ok(json) => Out { status: 0, data: json },
        Err(e) => fail(mem, e),
    }
}

pub fn trace<M: Mem>(mem: &mut M, card: &[u8]) -> Out {
    let (_, _, work, decisions, mode, tracer_opt) = match decode_checked(mem, card, true) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    let Some(mut tr) = tracer_opt else {
        return fail(mem, malformed("tracer missing"));
    };
    match tr.render_json(mem, card.len(), mode, decisions, work) {
        Ok(json) => Out { status: 0, data: json },
        Err(e) => fail(mem, e),
    }
}

pub fn cost<M: Mem>(mem: &mut M, input: &[u8], is_model: bool) -> Out {
    let card: &[u8] = if is_model {
        let o = encode(mem, input);
        if o.status != 0 { return o; }
        o.data
    } else {
        input
    };
    let (m, cs, work, decisions, _, _) = match decode_checked(mem, card, false) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    let bdl = match bundle::render_bundle(mem, &m, &cs) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    let facts = m.count_facts() as u64;
    let used = mem.used() as u64;
    let est = 5_000_000u64
        .saturating_add(work.saturating_mul(9_500))
        .saturating_add((bdl.len() as u64).saturating_mul(8))
        .saturating_add(facts.saturating_mul(12_000));
    let mut b = match Buf::new(mem, 256) {
        Ok(b) => b,
        Err(e) => return fail(mem, e),
    };
    let r = (|| -> R<()> {
        b.s(mem, b"{\"card\":")?;
        b.u(mem, card.len() as u64)?;
        b.s(mem, b",\"work\":")?;
        b.u(mem, work)?;
        b.s(mem, b",\"decisions\":")?;
        b.u(mem, decisions)?;
        b.s(mem, b",\"facts\":")?;
        b.u(mem, facts)?;
        b.s(mem, b",\"bundleBytes\":")?;
        b.u(mem, bdl.len() as u64)?;
        b.s(mem, b",\"memoryBytes\":")?;
        b.u(mem, used)?;
        b.s(mem, b",\"estInstructions\":")?;
        b.u(mem, est)?;
        b.byte(mem, b'}')?;
        Ok(())
    })();
    if let Err(e) = r { return fail(mem, e); }
    let n = b.n;
    Out { status: 0, data: b.b.get(..n).unwrap_or(&[]) }
}
