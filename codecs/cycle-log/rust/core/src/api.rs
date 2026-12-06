//! Public codec API: encode, decode (with canonical re-encode check), trace, cost, sizes, encode_forced.

use crate::bundle;
use crate::cm::*;
use crate::json;
use crate::model::*;
use crate::rc::{Dec, Enc, MAX_CARD};
use crate::util::*;
use crate::walk::{PoolState, Walk};
use shc2_codec_kit::{
    decode_shlink_pooled, encode_shlink_pooled, read_pool_section, write_pool_section, BitReader,
    BitWriter, PoolProfile, StrPoolWriter, MODE_DEFLATE, MODE_HUFF, MODE_RAW,
};

const POOL_PROFILE: PoolProfile = PoolProfile::Deflate32k;
const MAX_DECODE_POOL_BYTES: usize = 512 * 1024;
const HDR_SHLINK_ONLY: u8 = 0xC0;
const HDR_CLINICAL_SHLINK: u8 = 0xC1;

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

fn encode_shlink_parts<M: Mem + shc2_codec_kit::Mem>(
    mem: &mut M,
    m: &Model,
) -> R<(&'static [u8], &'static [u8])> {
    let shl_pool_buf = alloc::<M, u8>(mem, 768)?;
    let mut bw = BitWriter::new(mem, 64).map_err(map_kit_err)?;
    let mut sp = StrPoolWriter::new(shl_pool_buf);
    encode_shlink_pooled(&mut bw, &m.shl_buf, &m.shlink, &mut sp).map_err(map_kit_err)?;
    let shl_bits = bw.finish();
    let shl_raw_len = sp.len();
    Ok((
        shl_bits,
        shl_pool_buf.get(..shl_raw_len).unwrap_or(&[]),
    ))
}

fn encode_shlink_only<M: Mem + shc2_codec_kit::Mem>(
    mem: &mut M,
    m: &Model,
    max_out: usize,
) -> R<(Option<&'static [u8]>, usize)> {
    let (shl_bits, shl_raw_pool) = encode_shlink_parts(mem, m)?;
    let pool_sec = encode_pool_section(mem, shl_raw_pool)?;
    let total = 1usize.saturating_add(pool_sec.len()).saturating_add(shl_bits.len());
    if total > max_out {
        return Ok((None, total));
    }
    let full = alloc::<M, u8>(mem, total)?;
    put(full, 0, HDR_SHLINK_ONLY);
    let p_end = 1 + pool_sec.len();
    if let Some(dst) = full.get_mut(1..p_end) {
        for (d, &s) in dst.iter_mut().zip(pool_sec.iter()) {
            *d = s;
        }
    }
    if let Some(dst) = full.get_mut(p_end..total) {
        for (d, &s) in dst.iter_mut().zip(shl_bits.iter()) {
            *d = s;
        }
    }
    Ok((Some(full), total))
}

fn encode_pass<M: Mem + shc2_codec_kit::Mem>(
    mem: &mut M,
    m: &mut Model,
    cs: &mut Concepts,
    plain: bool,
    abort_at: usize,
    max_out: usize,
    pre_pool: Option<&'static [u8]>,
    shl_parts: Option<(&'static [u8], &'static [u8])>,
) -> R<(Option<&'static [u8]>, usize, u64, Option<&'static [u8]>)> {
    let shl_overhead = match shl_parts {
        Some((bits, _)) => 2usize.saturating_add(bits.len()),
        None => 0,
    };
    let rc_out = alloc::<M, u8>(mem, max_out + 64)?;
    let mut c = Coder::new(EncIo { e: Enc::new(rc_out) }, plain, None);
    c.abort_at = match pre_pool {
        Some(p) => abort_at.saturating_sub(p.len()).saturating_sub(shl_overhead),
        None => abort_at.saturating_sub(shl_overhead),
    };
    c.raw(32768, plain)?;
    let pool_state = match pre_pool {
        Some(_) => PoolState::Enc { buf: Buf::new(mem, 16)?, record: false },
        None => {
            let mut b = Buf::new(mem, 512)?;
            if let Some((_, shl_raw)) = shl_parts {
                b.s(mem, shl_raw)?;
            }
            PoolState::Enc { buf: b, record: true }
        }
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
    let total = shl_overhead.saturating_add(pool_sec.len()).saturating_add(rc_len);
    if over || total > max_out {
        return Ok((None, total, decs, Some(pool_sec)));
    }
    let full = alloc::<M, u8>(mem, total)?;
    let mut off = 0usize;
    if shl_parts.is_some() {
        put(full, 0, HDR_CLINICAL_SHLINK);
        off = 1;
    }
    if let Some(dst) = full.get_mut(off..off + pool_sec.len()) {
        for (d, &s) in dst.iter_mut().zip(pool_sec.iter()) {
            *d = s;
        }
    }
    off += pool_sec.len();
    if let Some((bits, _)) = shl_parts {
        put(full, off, bits.len() as u8);
        off += 1;
        if let Some(dst) = full.get_mut(off..off + bits.len()) {
            for (d, &s) in dst.iter_mut().zip(bits.iter()) {
                *d = s;
            }
        }
        off += bits.len();
    }
    if let (Some(dst), Some(src)) = (full.get_mut(off..total), rc_buf.get(..rc_len)) {
        for (d, &s) in dst.iter_mut().zip(src.iter()) {
            *d = s;
        }
    }
    Ok((Some(full), total, decs, Some(pool_sec)))
}

fn encode_model_canonical<M: Mem + shc2_codec_kit::Mem>(
    mem: &mut M,
    m: &mut Model,
    cs: &mut Concepts,
) -> R<&'static [u8]> {
    if m.shlink.present && !m.has_clinical() {
        return match encode_shlink_only(mem, m, MAX_CARD)? {
            (Some(bytes), _) => Ok(bytes),
            (None, _) => Err(limit("card exceeds 4096 bytes")),
        };
    }
    let shl_parts = if m.shlink.present {
        Some(encode_shlink_parts(mem, m)?)
    } else {
        None
    };
    let (a, la, _, pool_sec) = encode_pass(mem, m, cs, false, MAX_CARD, MAX_CARD, None, shl_parts)?;
    let (b, lb, _, _) = encode_pass(
        mem,
        m,
        cs,
        true,
        if a.is_some() { la.min(MAX_CARD) } else { MAX_CARD },
        MAX_CARD,
        pool_sec,
        shl_parts,
    )?;
    match (a, b) {
        (Some(x), Some(y)) => Ok(if lb < la { y } else { x }),
        (Some(x), None) => Ok(x),
        (None, Some(y)) => Ok(y),
        (None, None) => Err(limit("card exceeds 4096 bytes")),
    }
}

pub fn encode<M: Mem + shc2_codec_kit::Mem>(mem: &mut M, input: &[u8]) -> Out {
    let (mut m, mut cs) = match json::parse_model(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    match encode_model_canonical(mem, &mut m, &mut cs) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(mem, e),
    }
}

pub fn encode_forced<M: Mem + shc2_codec_kit::Mem>(mem: &mut M, input: &[u8], plain: bool) -> Out {
    let (mut m, mut cs) = match json::parse_model(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    if m.shlink.present && !m.has_clinical() {
        return match encode_shlink_only(mem, &m, MAX_CARD) {
            Ok((Some(bytes), _)) => Out { status: 0, data: bytes },
            Ok((None, _)) => fail(mem, limit("card exceeds 4096 bytes")),
            Err(e) => fail(mem, e),
        };
    }
    let shl_parts = if m.shlink.present {
        match encode_shlink_parts(mem, &m) {
            Ok(p) => Some(p),
            Err(e) => return fail(mem, e),
        }
    } else {
        None
    };
    match encode_pass(mem, &mut m, &mut cs, plain, MAX_CARD, MAX_CARD, None, shl_parts) {
        Ok((Some(bytes), _, _, _)) => Out { status: 0, data: bytes },
        Ok((None, _, _, _)) => fail(mem, limit("card exceeds 4096 bytes")),
        Err(e) => fail(mem, e),
    }
}

pub fn sizes<M: Mem + shc2_codec_kit::Mem>(mem: &mut M, input: &[u8]) -> Out {
    let (mut m, mut cs) = match json::parse_model(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    let big = 65536usize;
    let (la, lb, decs) = if m.shlink.present && !m.has_clinical() {
        let (_, l) = match encode_shlink_only(mem, &m, big) {
            Ok(x) => x,
            Err(e) => return fail(mem, e),
        };
        (l, l, 0u64)
    } else {
        let shl_parts = if m.shlink.present {
            match encode_shlink_parts(mem, &m) {
                Ok(p) => Some(p),
                Err(e) => return fail(mem, e),
            }
        } else {
            None
        };
        let (_, la, decs, pool_sec) = match encode_pass(mem, &mut m, &mut cs, false, big, big, None, shl_parts) {
            Ok(x) => x,
            Err(e) => return fail(mem, e),
        };
        let (_, lb, _, _) = match encode_pass(mem, &mut m, &mut cs, true, big, big, pool_sec, shl_parts) {
            Ok(x) => x,
            Err(e) => return fail(mem, e),
        };
        (la, lb, decs)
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

fn pool_section_params(pool_slice: &[u8]) -> R<(&'static str, usize, bool)> {
    let &hdr = pool_slice.first().ok_or(malformed("empty pool section"))?;
    if hdr == 0x00 {
        return Ok(("none", 0usize, false));
    }
    match hdr >> 6 {
        MODE_RAW => Ok(("raw", pool_slice.len(), false)),
        MODE_HUFF => Ok(("huffman", pool_slice.len().saturating_mul(8).max(64), false)),
        MODE_DEFLATE => Ok(("deflate", MAX_DECODE_POOL_BYTES, true)),
        _ => Err(unsupported("unsupported string pool mode")),
    }
}

fn decode_checked<M: Mem + shc2_codec_kit::Mem>(
    mem: &mut M,
    card: &[u8],
    trace_on: bool,
) -> R<(Model, Concepts, u64, u64, bool, Option<SymTracer>)> {
    if card.len() > MAX_CARD {
        return Err(limit("card exceeds 4096 bytes"));
    }
    let &hdr = card.first().ok_or(malformed("empty card"))?;
    let (shl_only, has_shl, pool_slice) = if hdr == HDR_SHLINK_ONLY {
        (true, true, card.get(1..).unwrap_or(&[]))
    } else if hdr == HDR_CLINICAL_SHLINK {
        (false, true, card.get(1..).unwrap_or(&[]))
    } else if (hdr >> 6) == 3 {
        return Err(unsupported("unsupported card header"));
    } else {
        (false, false, card)
    };

    let (pool_mode_str, pool_out_cap, need_dict_scratch) = pool_section_params(pool_slice)?;
    let pool_out: &'static mut [u8] = if pool_out_cap > 0 { alloc::<M, u8>(mem, pool_out_cap)? } else { &mut [] };
    let scratch: &'static mut [u8] = if need_dict_scratch {
        alloc::<M, u8>(mem, POOL_PROFILE.decode_scratch_bytes())?
    } else {
        &mut []
    };

    let mut m = Model::new();
    let mut cs = Concepts::new(mem)?;

    if shl_only {
        let (mut pool_reader, bit_bytes) =
            read_pool_section(pool_slice, POOL_PROFILE, pool_out, scratch).map_err(map_kit_err)?;
        let pool_bytes = pool_slice.len().saturating_sub(bit_bytes.len());
        let pool_raw_len = pool_reader.remaining();
        let mut br = BitReader::new(bit_bytes);
        let shl = decode_shlink_pooled(&mut br, mem, &mut m.shl_buf, &mut pool_reader)
            .map_err(map_kit_err)?;
        br.finish().map_err(map_kit_err)?;
        pool_reader.finish().map_err(map_kit_err)?;
        m.shlink = shl;
        let again = encode_model_canonical(mem, &mut m, &mut cs)?;
        if again != card {
            return Err(malformed("non-canonical card (re-encoding decoded model gives different bytes)"));
        }
        let work = (pool_raw_len as u64).saturating_add(bit_bytes.len() as u64);
        let mut tracer_out = if trace_on { Some(SymTracer::new(mem)?) } else { None };
        if let Some(tr) = tracer_out.as_mut() {
            tr.set_strpool(mem, pool_bytes, pool_mode_str, pool_out.get(..pool_raw_len).unwrap_or(&[]))?;
        }
        return Ok((m, cs, work, 0, false, tracer_out));
    }

    let (pool_bytes, pool_raw_len, mut work, decisions, mode, mut tracer_out) = {
        let (mut pool_reader, rest) =
            read_pool_section(pool_slice, POOL_PROFILE, pool_out, scratch).map_err(map_kit_err)?;
        let pool_bytes = pool_slice.len().saturating_sub(rest.len());
        let pool_raw_len = pool_reader.remaining();
        let rc_bytes = if has_shl {
            let &shl_len_b = rest.first().ok_or(malformed("truncated shlink length"))?;
            let shl_len = shl_len_b as usize;
            if shl_len < 33 || shl_len > 64 || 1 + shl_len > rest.len() {
                return Err(malformed("invalid shlink section length"));
            }
            let shl_bytes = rest.get(1..1 + shl_len).unwrap_or(&[]);
            let mut br = BitReader::new(shl_bytes);
            let shl = decode_shlink_pooled(&mut br, mem, &mut m.shl_buf, &mut pool_reader)
                .map_err(map_kit_err)?;
            br.finish().map_err(map_kit_err)?;
            m.shlink = shl;
            rest.get(1 + shl_len..).unwrap_or(&[])
        } else {
            rest
        };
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
    if has_shl && !m.has_clinical() {
        return Err(malformed("non-canonical clinical+shlink header with empty clinical model"));
    }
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

pub fn decode<M: Mem + shc2_codec_kit::Mem>(mem: &mut M, card: &[u8]) -> Out {
    let (m, cs, _, _, _, _) = match decode_checked(mem, card, false) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    match bundle::render_card_contents(mem, &m, &cs) {
        Ok(json) => Out { status: 0, data: json },
        Err(e) => fail(mem, e),
    }
}

pub fn trace<M: Mem + shc2_codec_kit::Mem>(mem: &mut M, card: &[u8]) -> Out {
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

pub fn cost<M: Mem + shc2_codec_kit::Mem>(mem: &mut M, input: &[u8], is_model: bool) -> Out {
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
    let bdl = match bundle::render_card_contents(mem, &m, &cs) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    let facts = m.count_facts() as u64;
    let used = Mem::used(mem) as u64;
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
