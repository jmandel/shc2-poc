//! Public codec API: encode, decode (with canonical re-encode check), trace, cost, sizes, encode_forced.

use crate::bundle;
use crate::cm::*;
use crate::json;
use crate::model::*;
use crate::rc::{Dec, Enc, MAX_CARD};
use crate::util::*;
use crate::walk::{PoolState, Walk};
use shc2_codec_kit::{
    read_pool_section, write_pool_section, PoolProfile, StrPoolWriter, MODE_DEFLATE, MODE_HUFF,
    MODE_RAW,
};

const POOL_PROFILE: PoolProfile = PoolProfile::Deflate32k;
const MAX_DECODE_POOL_BYTES: usize = 512 * 1024;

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

fn encode_pool_section<M: Mem>(mem: &mut M, raw_pool: &[u8]) -> R<&'static [u8]> {
    if raw_pool.is_empty() {
        let dst = alloc::<M, u8>(mem, 1)?;
        put(dst, 0, 0x00);
        return Ok(dst);
    }
    let wbuf = alloc::<M, u8>(mem, raw_pool.len())?;
    let mut writer = StrPoolWriter::new(wbuf);
    let mut start = 0usize;
    for (i, &b) in raw_pool.iter().enumerate() {
        if b == 0 {
            let s = raw_pool.get(start..i).unwrap_or(&[]);
            writer.push(s).map_err(map_kit_err)?;
            start = i + 1;
        }
    }
    let scratch_len = POOL_PROFILE.encode_scratch_bytes(raw_pool.len());
    let scratch = alloc::<M, u8>(mem, scratch_len)?;
    let cap = 11usize.saturating_add(raw_pool.len());
    let dst = alloc::<M, u8>(mem, cap)?;
    let n = write_pool_section(dst, &writer, POOL_PROFILE, scratch).map_err(map_kit_err)?;
    Ok(dst.get(..n).unwrap_or(&[]))
}

fn encode_pass<M: Mem>(
    mem: &mut M,
    m: &mut Model,
    cs: &mut Concepts,
    plain: bool,
    abort_at: usize,
    max_out: usize,
    pre_pool: Option<&'static [u8]>,
) -> R<(Option<&'static [u8]>, usize, u64, Option<&'static [u8]>)> {
    let rc_out = alloc::<M, u8>(mem, max_out + 64)?;
    let mut c = Coder::new(EncIo { e: Enc::new(rc_out) }, plain, None);
    c.abort_at = match pre_pool {
        Some(p) => abort_at.saturating_sub(p.len()),
        None => abort_at,
    };
    c.raw(32768, plain)?;
    let pool_state = match pre_pool {
        Some(_) => PoolState::Enc { buf: Buf::new(mem, 16)?, record: false },
        None => PoolState::Enc { buf: Buf::new(mem, 512)?, record: true },
    };
    let (rc_len, decs, over, rc_buf, raw_pool_buf) = {
        let mut w = Walk::new(c, mem, m, cs, pool_state)?;
        match w.run() {
            Ok(()) => {}
            Err(_) if w.c.aborted => return Ok((None, usize::MAX, w.c.decisions, pre_pool)),
            Err(e) => return Err(e),
        }
        let rc_len = w.c.io.e.finish();
        let decs = w.c.decisions;
        let over = w.c.io.e.over;
        let rc_buf: &'static mut [u8] = core::mem::take(&mut w.c.io.e.out);
        let raw_pool_buf = match w.pool {
            PoolState::Enc { buf, .. } => buf,
            PoolState::Dec(_) => Buf { b: &mut [], n: 0 },
        };
        (rc_len, decs, over, rc_buf, raw_pool_buf)
    };
    let pool_sec = match pre_pool {
        Some(p) => p,
        None => encode_pool_section(mem, raw_pool_buf.as_slice())?,
    };
    let total = pool_sec.len().saturating_add(rc_len);
    if over || total > max_out {
        return Ok((None, total, decs, Some(pool_sec)));
    }
    let full = alloc::<M, u8>(mem, total)?;
    if let Some(dst) = full.get_mut(..pool_sec.len()) {
        for (d, &s) in dst.iter_mut().zip(pool_sec.iter()) {
            *d = s;
        }
    }
    if let (Some(dst), Some(src)) = (full.get_mut(pool_sec.len()..total), rc_buf.get(..rc_len)) {
        for (d, &s) in dst.iter_mut().zip(src.iter()) {
            *d = s;
        }
    }
    Ok((Some(full), total, decs, Some(pool_sec)))
}

fn encode_model_canonical<M: Mem>(mem: &mut M, m: &mut Model, cs: &mut Concepts) -> R<&'static [u8]> {
    let (a, la, _, pool_sec) = encode_pass(mem, m, cs, false, MAX_CARD, MAX_CARD, None)?;
    let (b, lb, _, _) = encode_pass(
        mem,
        m,
        cs,
        true,
        if a.is_some() { la.min(MAX_CARD) } else { MAX_CARD },
        MAX_CARD,
        pool_sec,
    )?;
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
    match encode_pass(mem, &mut m, &mut cs, plain, MAX_CARD, MAX_CARD, None) {
        Ok((Some(bytes), _, _, _)) => Out { status: 0, data: bytes },
        Ok((None, _, _, _)) => fail(mem, limit("card exceeds 4096 bytes")),
        Err(e) => fail(mem, e),
    }
}

pub fn sizes<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let (mut m, mut cs) = match json::parse_model(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    let big = 65536usize;
    let (_, la, decs, pool_sec) = match encode_pass(mem, &mut m, &mut cs, false, big, big, None) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    let (_, lb, _, _) = match encode_pass(mem, &mut m, &mut cs, true, big, big, pool_sec) {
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
    let &hdr = card.first().ok_or(malformed("empty card"))?;
    let (pool_mode_str, pool_out_cap, need_dict_scratch) = if hdr == 0x00 {
        ("none", 0usize, false)
    } else {
        match hdr >> 6 {
            MODE_RAW => ("raw", card.len(), false),
            MODE_HUFF => ("huffman", card.len().saturating_mul(8).max(64), false),
            MODE_DEFLATE => ("deflate", MAX_DECODE_POOL_BYTES, true),
            _ => return Err(unsupported("unsupported string pool mode")),
        }
    };
    let pool_out: &'static mut [u8] = if pool_out_cap > 0 { alloc::<M, u8>(mem, pool_out_cap)? } else { &mut [] };
    let scratch: &'static mut [u8] = if need_dict_scratch {
        alloc::<M, u8>(mem, POOL_PROFILE.decode_scratch_bytes())?
    } else {
        &mut []
    };

    let mut m = Model::new();
    let mut cs = Concepts::new(mem)?;
    let (pool_bytes, pool_raw_len, mut work, decisions, mode, mut tracer_out) = {
        let (pool_reader, rc_bytes) = read_pool_section(card, POOL_PROFILE, pool_out, scratch).map_err(map_kit_err)?;
        let pool_bytes = card.len().saturating_sub(rc_bytes.len());
        let pool_raw_len = pool_reader.remaining();
        let dec = Dec::new(rc_bytes)?;
        let tracer = if trace_on { Some(SymTracer::new(mem)?) } else { None };
        let mut c = Coder::new(DecIo { d: dec }, false, tracer);
        c.tr_begin(0, -1);
        let mode = c.raw(32768, false)?;
        c.tr_end(mem, if mode { b"coding mode: plain" } else { b"coding mode: modelled" }, false)?;
        c.plain = mode;
        let mut w = Walk::new(c, mem, &mut m, &mut cs, PoolState::Dec(pool_reader))?;
        w.run()?;
        w.pool.finish()?;
        (pool_bytes, pool_raw_len, w.c.work, w.c.decisions, mode, w.c.tracer)
    };
    if pool_raw_len > 0 {
        work = work.saturating_add(pool_raw_len as u64).saturating_add(2048);
    }
    if let Some(tr) = tracer_out.as_mut() {
        tr.set_strpool(mem, pool_bytes, pool_mode_str, pool_out.get(..pool_raw_len).unwrap_or(&[]))?;
    }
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
