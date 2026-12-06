//! Canonical binary wire format encoder & decoder for ecg-strip.
//!
//! Layout:
//!   Byte 0: version (bits 0..1 = 0) + optional section flags (bits 2..5) + has_shlink (bit 6) + shlink_only (bit 7)
//!   Pool section: `shc2_codec_kit::strpool` (`PoolProfile::Deflate8k`: smallest of Raw, Static Huffman, or 8K-dict DEFLATE)
//!     containing all free-text metadata, embedded link, and custom lead CodeableConcept strings in canonical order
//!   Structured bytes: sampling metadata, optional section flags/packed dates, optional pooled shlink bits,
//!     and per-lead range-coded waveforms (or shlink bits only when `shlink_only == 1`)

use crate::dsp::{decode_lead, encode_lead, NUM_PREDICTORS};
use crate::model::*;
use crate::rc::MAX_CARD;
use crate::util::*;
use shc2_codec_kit::bits::{BitReader, BitWriter};
use shc2_codec_kit::mem::{E as KitE, St as KitSt};
use shc2_codec_kit::shlink::{decode_shlink_pooled, encode_shlink_pooled, ShlInput};
use shc2_codec_kit::strpool::{
    read_pool_section, write_pool_section, PoolProfile, StrPoolReader, StrPoolWriter,
};

const POOL_PROFILE: PoolProfile = PoolProfile::Deflate8k;
/// Upper bound on uncompressed NUL-terminated string pool for EcgStrip
/// (metadata + optional embedded shlink + up to 12 custom lead CodeableConcepts).
const MAX_POOL_RAW: usize = 4096;

fn kit_err(e: KitE) -> E {
    let st = match e.st {
        KitSt::Ok | KitSt::Malformed => St::Malformed,
        KitSt::Unsupported => St::Unsupported,
        KitSt::Limit => St::Limit,
    };
    E { st, msg: e.msg }
}

fn read_pool_str(
    pool: &mut StrPoolReader<'static>,
    max_len: usize,
    allow_empty: bool,
) -> R<&'static [u8]> {
    let s = pool.next().map_err(kit_err)?;
    if (!allow_empty && s.is_empty()) || s.len() > max_len {
        return Err(malformed("string length out of bounds"));
    }
    Ok(s)
}

fn push_cc_strings(pool: &mut StrPoolWriter, cc: &CodeableConcept) -> R<()> {
    for i in 0..cc.ncodings {
        let c = cc.codings.get(i).copied().unwrap_or(Coding::empty());
        if let Some(sys) = c.system {
            pool.push(sys).map_err(kit_err)?;
        }
        if let Some(code) = c.code {
            pool.push(code).map_err(kit_err)?;
        }
        if let Some(disp) = c.display {
            pool.push(disp).map_err(kit_err)?;
        }
    }
    if let Some(txt) = cc.text {
        pool.push(txt).map_err(kit_err)?;
    }
    Ok(())
}

fn write_cc_flags<M: Mem>(mem: &mut M, out: &mut Buf, cc: &CodeableConcept) -> R<()> {
    let hdr = (cc.ncodings as u8) | ((cc.text.is_some() as u8) << 3);
    out.byte(mem, hdr)?;
    for i in 0..cc.ncodings {
        let c = cc.codings.get(i).copied().unwrap_or(Coding::empty());
        let cf = (c.system.is_some() as u8)
            | ((c.code.is_some() as u8) << 1)
            | ((c.display.is_some() as u8) << 2);
        out.byte(mem, cf)?;
    }
    Ok(())
}

fn read_cc(
    body: &[u8],
    pos: &mut usize,
    pool: &mut StrPoolReader<'static>,
) -> R<CodeableConcept> {
    let Some(&hdr) = body.get(*pos) else {
        return Err(malformed("truncated custom lead CodeableConcept"));
    };
    *pos += 1;
    if (hdr & 0xf0) != 0 {
        return Err(malformed("reserved custom lead CodeableConcept bits set"));
    }
    let ncodings = (hdr & 0x07) as usize;
    let has_text = (hdr & 0x08) != 0;
    if ncodings > MAX_CC_CODINGS || (ncodings == 0 && !has_text) {
        return Err(malformed("invalid custom lead CodeableConcept header"));
    }
    let mut cc = CodeableConcept::empty();
    cc.ncodings = ncodings;
    for i in 0..ncodings {
        let Some(&cf) = body.get(*pos) else {
            return Err(malformed("truncated custom lead Coding flags"));
        };
        *pos += 1;
        if cf == 0 || (cf & 0xf8) != 0 {
            return Err(malformed("invalid custom lead Coding flags"));
        }
        let mut c = Coding::empty();
        if (cf & 1) != 0 {
            c.system = Some(read_pool_str(pool, MAX_STR_MED, false)?);
        }
        if (cf & 2) != 0 {
            c.code = Some(read_pool_str(pool, MAX_STR_SHORT, false)?);
        }
        if (cf & 4) != 0 {
            c.display = Some(read_pool_str(pool, MAX_STR_MED, false)?);
        }
        if let Some(slot) = cc.codings.get_mut(i) {
            *slot = c;
        }
    }
    if has_text {
        cc.text = Some(read_pool_str(pool, MAX_STR_LONG, false)?);
    }
    Ok(cc)
}

#[inline(never)]
fn encode_shl_bits<M: Mem + shc2_codec_kit::Mem>(
    mem: &mut M,
    kit_text: &shc2_codec_kit::Buf,
    shl: &ShlInput,
    pool: &mut StrPoolWriter,
) -> R<&'static [u8]> {
    let mut bw = BitWriter::new(mem, 64).map_err(kit_err)?;
    encode_shlink_pooled(&mut bw, kit_text, shl, pool).map_err(kit_err)?;
    Ok(bw.finish())
}

#[inline(never)]
fn decode_shl_bits<M: Mem + shc2_codec_kit::Mem>(
    mem: &mut M,
    slice: &[u8],
    kit_text: &mut shc2_codec_kit::Buf,
    pool: &mut StrPoolReader<'static>,
) -> R<ShlInput> {
    let mut br = BitReader::new(slice);
    let shl = decode_shlink_pooled(&mut br, mem, kit_text, pool).map_err(kit_err)?;
    br.finish().map_err(kit_err)?;
    Ok(shl)
}

#[inline(never)]
pub fn encode_strip<M: Mem + shc2_codec_kit::Mem>(
    mem: &mut M,
    strip: &EcgStrip,
    kit_text: &shc2_codec_kit::Buf,
) -> R<&'static [u8]> {
    strip.validate(kit_text)?;
    let pool_raw = alloc::<M, u8>(mem, MAX_POOL_RAW)?;
    let mut pool = StrPoolWriter::new(pool_raw);
    let mut meta = Buf::new(mem, 64)?;
    let mut flags = 0u8;

    if !strip.has_clinical {
        // { shlink }-only card: Byte 0 = 0xC0 (has_shlink | shlink_only)
        flags = 0xc0;
        let shl_bytes = encode_shl_bits(mem, kit_text, &strip.shlink, &mut pool)?;
        meta.s(mem, shl_bytes)?;
    } else {
        // Byte 0: version (0) + optional section flags
        if strip.patient.is_some() {
            flags |= 1 << 2;
        }
        if strip.source.is_some() {
            flags |= 1 << 3;
        }
        if strip.interpretation.is_some() {
            flags |= 1 << 4;
        }
        if strip.note.is_some() {
            flags |= 1 << 5;
        }
        if strip.shlink.present {
            flags |= 1 << 6;
        }

        // recordedAt
        if let Some(secs) = pack_utc_instant(strip.recorded_at) {
            meta.byte(mem, 1)?;
            meta.s(mem, &secs.to_le_bytes())?;
        } else {
            meta.byte(mem, 0)?;
            pool.push(strip.recorded_at).map_err(kit_err)?;
        }

        // Sampling metadata & dimensions
        meta.uleb(mem, strip.sample_rate_hz - MIN_SAMPLE_RATE_HZ)?;
        meta.uleb(mem, strip.uv_per_unit - MIN_UV_PER_UNIT)?;
        let leads_byte = (strip.leads_len as u8) | if strip.derive_limb_leads { 0x80 } else { 0 };
        meta.byte(mem, leads_byte)?;
        meta.uleb(mem, (strip.num_samples - 1) as u32)?;

        // Optional Patient
        if let Some(p) = &strip.patient {
            let mut pf = 0u8;
            if p.family.is_some() {
                pf |= 1;
            }
            if p.given_len > 0 {
                pf |= 2;
            }
            if p.birth_date.is_some() {
                pf |= 4;
            }
            meta.byte(mem, pf)?;
            if let Some(fam) = p.family {
                pool.push(fam).map_err(kit_err)?;
            }
            if p.given_len > 0 {
                meta.byte(mem, p.given_len as u8)?;
                for i in 0..p.given_len {
                    pool.push(p.given.get(i).copied().unwrap_or(&[]))
                        .map_err(kit_err)?;
                }
            }
            if let Some(bd) = p.birth_date {
                if let Some(code) = pack_date_ymd(bd) {
                    meta.byte(mem, 0)?;
                    meta.s(mem, &code.to_le_bytes())?;
                } else {
                    meta.byte(mem, 1)?;
                    pool.push(bd).map_err(kit_err)?;
                }
            }
        }

        // Optional Source
        if let Some(s) = &strip.source {
            pool.push(s.name).map_err(kit_err)?;
            pool.push(s.version.unwrap_or(&[])).map_err(kit_err)?;
        }

        // Optional Interpretation
        if let Some(it) = &strip.interpretation {
            let sys_mode: u8 = match it.system {
                None => 0,
                Some(s) if s == SYS_SNOMED => 1,
                Some(s) if s == SYS_LOINC => 2,
                Some(_) => 3,
            };
            let mut iflags = sys_mode;
            if it.code.is_some() {
                iflags |= 1 << 2;
            }
            if it.display.is_some() {
                iflags |= 1 << 3;
            }
            if it.text.is_some() {
                iflags |= 1 << 4;
            }
            meta.byte(mem, iflags)?;
            if sys_mode == 3 {
                if let Some(sys) = it.system {
                    pool.push(sys).map_err(kit_err)?;
                }
            }
            if let Some(code) = it.code {
                pool.push(code).map_err(kit_err)?;
            }
            if let Some(disp) = it.display {
                pool.push(disp).map_err(kit_err)?;
            }
            if let Some(txt) = it.text {
                pool.push(txt).map_err(kit_err)?;
            }
        }

        // Optional Note
        if let Some(note) = strip.note {
            pool.push(note).map_err(kit_err)?;
        }

        // Optional embedded SMART Health Link (pooled strings + length-prefixed bitstream in meta)
        if strip.shlink.present {
            let shl_bytes = encode_shl_bits(mem, kit_text, &strip.shlink, &mut pool)?;
            meta.uleb(mem, shl_bytes.len() as u32)?;
            meta.s(mem, shl_bytes)?;
        }

        // Custom lead CodeableConcept strings (pushed after metadata + shlink, pulled during lead decode)
        for k in 0..strip.leads_len {
            if let Some(ls) = strip.leads.get(k) {
                if ls.lead_id == LEAD_CUSTOM {
                    if let Some(cc) = &ls.custom_code {
                        push_cc_strings(&mut pool, cc)?;
                    }
                }
            }
        }
    }

    // Assemble [version+flags byte][strpool section][structured metadata]
    let pool_sec_cap = 11usize.saturating_add(pool.len());
    let pool_sec_buf = alloc::<M, u8>(mem, pool_sec_cap)?;
    let scratch = alloc::<M, u8>(mem, POOL_PROFILE.encode_scratch_bytes(MAX_POOL_RAW))?;
    let pool_sec_len = write_pool_section(pool_sec_buf, &pool, POOL_PROFILE, scratch).map_err(kit_err)?;

    let mut out = Buf::new(mem, 1usize.saturating_add(pool_sec_len).saturating_add(meta.n).saturating_add(256))?;
    out.byte(mem, flags)?;
    out.s(mem, pool_sec_buf.get(..pool_sec_len).unwrap_or(&[]))?;
    out.s(mem, meta.as_slice())?;
    if out.n > MAX_CARD {
        return Err(limit("card exceeds 4096 bytes"));
    }
    if !strip.has_clinical {
        return Ok(out.into_slice());
    }

    // Per-lead best-predictor encoding
    for k in 0..strip.leads_len {
        let Some(ls) = strip.leads.get(k) else {
            return Err(malformed("lead index error"));
        };
        let budget = MAX_CARD.saturating_sub(out.n);
        if budget == 0 {
            return Err(limit("card exceeds 4096 bytes"));
        }

        let mut best_pred = 0u8;
        let mut best_slice: Option<&'static [u8]> = None;
        let mut best_len = usize::MAX;

        for p in 0..NUM_PREDICTORS {
            let cap = best_len.min(budget + 1);
            let scratch = alloc::<M, u8>(mem, cap.max(16))?;
            let (res, len) = encode_lead(ls.samples, p, scratch);
            if let Some(sl) = res {
                if len < best_len {
                    best_len = len;
                    best_pred = p;
                    best_slice = Some(sl);
                }
            }
        }

        let Some(chunk) = best_slice else {
            return Err(limit("card exceeds 4096 bytes"));
        };

        out.byte(mem, (ls.lead_id & 0x0f) | ((best_pred & 0x03) << 4))?;
        if ls.lead_id == LEAD_CUSTOM {
            if let Some(cc) = &ls.custom_code {
                write_cc_flags(mem, &mut out, cc)?;
            }
        }
        let x0 = at(ls.samples, 0) as i32;
        out.uleb(mem, zigzag_enc(x0))?;
        if k + 1 < strip.leads_len {
            out.uleb(mem, chunk.len() as u32)?;
        }
        out.s(mem, chunk)?;
        if out.n > MAX_CARD {
            return Err(limit("card exceeds 4096 bytes"));
        }
    }

    Ok(out.into_slice())
}

#[inline(never)]
pub fn decode_strip<M: Mem + shc2_codec_kit::Mem>(
    mem: &mut M,
    inp: &[u8],
    kit_text: &mut shc2_codec_kit::Buf,
) -> R<EcgStrip> {
    if inp.is_empty() {
        return Err(malformed("empty card"));
    }
    if inp.len() > MAX_CARD {
        return Err(limit("card exceeds 4096 bytes"));
    }
    let flags = at(inp, 0);

    let version = flags & 0x03;
    if version != 0 {
        return Err(unsupported("unsupported ecg-strip format version"));
    }
    let has_patient = (flags & (1 << 2)) != 0;
    let has_source = (flags & (1 << 3)) != 0;
    let has_interp = (flags & (1 << 4)) != 0;
    let has_note = (flags & (1 << 5)) != 0;
    let has_shlink = (flags & (1 << 6)) != 0;
    let shlink_only = (flags & (1 << 7)) != 0;

    if shlink_only && (!has_shlink || (flags & 0x3c) != 0) {
        return Err(malformed("invalid shlink_only header flags"));
    }

    let pool_out = alloc::<M, u8>(mem, MAX_POOL_RAW)?;
    let scratch = alloc::<M, u8>(mem, POOL_PROFILE.decode_scratch_bytes())?;
    let (mut pool, body) = read_pool_section(
        inp.get(1..).unwrap_or(&[]),
        POOL_PROFILE,
        pool_out,
        scratch,
    )
    .map_err(kit_err)?;

    if shlink_only {
        let shl = decode_shl_bits(mem, body, kit_text, &mut pool)?;
        pool.finish().map_err(kit_err)?;
        let strip = EcgStrip::shlink_only(shl);
        strip.validate(kit_text)?;
        return Ok(strip);
    }

    let mut pos = 0usize;

    // recordedAt
    let Some(&rec_tag) = body.get(pos) else {
        return Err(malformed("truncated recordedAt"));
    };
    pos += 1;
    let recorded_at = match rec_tag {
        1 => {
            let Some(b) = body.get(pos..pos + 4) else {
                return Err(malformed("truncated utc timestamp"));
            };
            pos += 4;
            let secs = u32::from_le_bytes([at(b, 0), at(b, 1), at(b, 2), at(b, 3)]);
            unpack_utc_instant(mem, secs)?
        }
        0 => read_pool_str(&mut pool, 40, false)?,
        _ => return Err(malformed("invalid recordedAt encoding tag")),
    };

    let sample_rate_hz = read_uleb(body, &mut pos)?
        .checked_add(MIN_SAMPLE_RATE_HZ)
        .ok_or(malformed("sampleRateHz overflow"))?;
    if sample_rate_hz > MAX_SAMPLE_RATE_HZ {
        return Err(malformed("sampleRateHz out of range"));
    }

    let uv_per_unit = read_uleb(body, &mut pos)?
        .checked_add(MIN_UV_PER_UNIT)
        .ok_or(malformed("microvoltsPerUnit overflow"))?;
    if uv_per_unit > MAX_UV_PER_UNIT {
        return Err(malformed("microvoltsPerUnit out of range"));
    }

    let Some(&leads_byte) = body.get(pos) else {
        return Err(malformed("truncated lead count"));
    };
    pos += 1;
    if (leads_byte & 0x70) != 0 {
        return Err(malformed("reserved lead count flags set"));
    }
    let derive_limb_leads = (leads_byte & 0x80) != 0;
    let leads_len = (leads_byte & 0x0f) as usize;
    if leads_len == 0 || leads_len > MAX_LEADS {
        return Err(malformed("lead count out of range"));
    }
    if derive_limb_leads && leads_len != 2 {
        return Err(malformed("deriveLimbLeads requires exactly 2 wire leads"));
    }

    let num_samples = (read_uleb(body, &mut pos)? as usize)
        .checked_add(1)
        .ok_or(malformed("sample count overflow"))?;
    if num_samples == 0 || num_samples > MAX_SAMPLES_PER_LEAD {
        return Err(malformed("sample count out of range"));
    }
    if leads_len.saturating_mul(num_samples) > MAX_TOTAL_SAMPLES {
        return Err(limit("total samples exceed 24000"));
    }

    // Optional Patient
    let patient = if has_patient {
        let Some(&pf) = body.get(pos) else {
            return Err(malformed("truncated patient flags"));
        };
        pos += 1;
        if pf == 0 || (pf & !0x07) != 0 {
            return Err(malformed("invalid patient flags"));
        }
        let mut p = Patient::empty();
        if (pf & 1) != 0 {
            p.family = Some(read_pool_str(&mut pool, MAX_STR_SHORT, false)?);
        }
        if (pf & 2) != 0 {
            let Some(&cnt) = body.get(pos) else {
                return Err(malformed("truncated patient.given count"));
            };
            pos += 1;
            let c = cnt as usize;
            if c == 0 || c > MAX_GIVEN {
                return Err(malformed("patient.given count out of range"));
            }
            p.given_len = c;
            for i in 0..c {
                let g = read_pool_str(&mut pool, MAX_STR_SHORT, false)?;
                if let Some(slot) = p.given.get_mut(i) {
                    *slot = g;
                }
            }
        }
        if (pf & 4) != 0 {
            let Some(&btag) = body.get(pos) else {
                return Err(malformed("truncated birthDate"));
            };
            pos += 1;
            let bd = match btag {
                0 => {
                    let Some(b) = body.get(pos..pos + 2) else {
                        return Err(malformed("truncated packed birthDate"));
                    };
                    pos += 2;
                    let code = u16::from_le_bytes([at(b, 0), at(b, 1)]);
                    unpack_date_ymd(mem, code)?
                }
                1 => read_pool_str(&mut pool, 10, false)?,
                _ => return Err(malformed("invalid birthDate encoding tag")),
            };
            p.birth_date = Some(bd);
        }
        Some(p)
    } else {
        None
    };

    // Optional Source
    let source = if has_source {
        let name = read_pool_str(&mut pool, MAX_STR_MED, false)?;
        let ver = read_pool_str(&mut pool, MAX_STR_SHORT, true)?;
        Some(Source { name, version: if ver.is_empty() { None } else { Some(ver) } })
    } else {
        None
    };

    // Optional Interpretation
    let interpretation = if has_interp {
        let Some(&iflags) = body.get(pos) else {
            return Err(malformed("truncated interpretation flags"));
        };
        pos += 1;
        if (iflags & !0x1f) != 0 {
            return Err(malformed("reserved interpretation flags set"));
        }
        let mut it = Interpretation::empty();
        it.system = match iflags & 0x03 {
            0 => None,
            1 => Some(SYS_SNOMED),
            2 => Some(SYS_LOINC),
            _ => Some(read_pool_str(&mut pool, MAX_STR_MED, false)?),
        };
        if (iflags & (1 << 2)) != 0 {
            it.code = Some(read_pool_str(&mut pool, MAX_STR_SHORT, false)?);
        }
        if (iflags & (1 << 3)) != 0 {
            it.display = Some(read_pool_str(&mut pool, MAX_STR_MED, false)?);
        }
        if (iflags & (1 << 4)) != 0 {
            it.text = Some(read_pool_str(&mut pool, MAX_STR_LONG, false)?);
        }
        Some(it)
    } else {
        None
    };

    // Optional Note
    let note = if has_note {
        Some(read_pool_str(&mut pool, MAX_STR_LONG, false)?)
    } else {
        None
    };

    // Optional embedded SMART Health Link
    let shlink = if has_shlink {
        let shl_len = read_uleb(body, &mut pos)? as usize;
        let Some(end) = pos.checked_add(shl_len) else {
            return Err(malformed("shlink length overflow"));
        };
        let Some(shl_slice) = body.get(pos..end) else {
            return Err(malformed("truncated shlink payload"));
        };
        pos = end;
        decode_shl_bits(mem, shl_slice, kit_text, &mut pool)?
    } else {
        ShlInput::default()
    };

    // Decode leads
    let mut leads = [LeadSeries::empty(); MAX_LEADS];
    for k in 0..leads_len {
        let Some(&lh) = body.get(pos) else {
            return Err(malformed("truncated lead header"));
        };
        pos += 1;
        if (lh & 0xc0) != 0 {
            return Err(malformed("reserved lead header bits set"));
        }
        let lead_id = lh & 0x0f;
        let pred_id = (lh >> 4) & 0x03;
        let custom_code = if lead_id == LEAD_CUSTOM {
            Some(read_cc(body, &mut pos, &mut pool)?)
        } else if (lead_id as usize) < NUM_LEAD_KINDS {
            None
        } else {
            return Err(malformed("unknown lead id"));
        };

        let x0_z = read_uleb(body, &mut pos)?;
        let x0_i32 = zigzag_dec(x0_z);
        if x0_i32 < i16::MIN as i32 || x0_i32 > i16::MAX as i32 {
            return Err(malformed("initial sample out of i16 range"));
        }
        let x0 = x0_i32 as i16;

        let chunk = if k + 1 < leads_len {
            let clen = read_uleb(body, &mut pos)? as usize;
            let Some(end) = pos.checked_add(clen) else {
                return Err(malformed("lead chunk length overflow"));
            };
            let Some(sl) = body.get(pos..end) else {
                return Err(malformed("truncated lead chunk"));
            };
            pos = end;
            sl
        } else {
            let Some(sl) = body.get(pos..) else {
                return Err(malformed("truncated final lead chunk"));
            };
            pos = body.len();
            sl
        };

        let samples = decode_lead(mem, x0, num_samples, pred_id, chunk)?;
        if let Some(slot) = leads.get_mut(k) {
            *slot = LeadSeries { lead_id, custom_code, samples };
        }
    }

    // Reject any unconsumed trailing strings in the pool
    pool.finish().map_err(kit_err)?;

    let strip = EcgStrip {
        has_clinical: true,
        derive_limb_leads,
        patient,
        source,
        recorded_at,
        sample_rate_hz,
        uv_per_unit,
        interpretation,
        note,
        leads,
        leads_len,
        num_samples,
        shlink,
    };
    strip.validate(kit_text)?;
    Ok(strip)
}
