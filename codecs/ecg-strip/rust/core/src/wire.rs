//! Canonical binary wire format encoder & decoder for ecg-strip.

use crate::dsp::{decode_lead, encode_lead, NUM_PREDICTORS};
use crate::model::*;
use crate::rc::MAX_CARD;
use crate::util::*;

fn write_str<M: Mem>(m: &mut M, b: &mut Buf, s: &[u8]) -> R<()> {
    b.uleb(m, s.len() as u32)?;
    b.s(m, s)
}

fn read_str<M: Mem>(m: &mut M, inp: &[u8], pos: &mut usize, max_len: usize, allow_empty: bool) -> R<&'static [u8]> {
    let len = read_uleb(inp, pos)? as usize;
    if (!allow_empty && len == 0) || len > max_len {
        return Err(malformed("string length out of bounds"));
    }
    let Some(end) = pos.checked_add(len) else {
        return Err(malformed("string length overflow"));
    };
    let Some(slice) = inp.get(*pos..end) else {
        return Err(malformed("truncated string"));
    };
    *pos = end;
    if !is_valid_utf8(slice) {
        return Err(malformed("invalid UTF-8 string"));
    }
    copy_bytes(m, slice)
}

pub fn encode_strip<M: Mem>(mem: &mut M, strip: &EcgStrip) -> R<&'static [u8]> {
    strip.validate()?;
    let mut out = Buf::new(mem, 256)?;

    // Byte 0: version (0) + optional section flags
    let mut flags = 0u8;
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
    out.byte(mem, flags)?;

    // recordedAt
    if let Some(secs) = pack_utc_instant(strip.recorded_at) {
        out.byte(mem, 1)?;
        out.s(mem, &secs.to_le_bytes())?;
    } else {
        out.byte(mem, 0)?;
        write_str(mem, &mut out, strip.recorded_at)?;
    }

    // Sampling metadata & dimensions
    out.uleb(mem, strip.sample_rate_hz - MIN_SAMPLE_RATE_HZ)?;
    out.uleb(mem, strip.uv_per_unit - MIN_UV_PER_UNIT)?;
    out.byte(mem, strip.leads_len as u8)?;
    out.uleb(mem, (strip.num_samples - 1) as u32)?;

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
        out.byte(mem, pf)?;
        if let Some(fam) = p.family {
            write_str(mem, &mut out, fam)?;
        }
        if p.given_len > 0 {
            out.byte(mem, p.given_len as u8)?;
            for i in 0..p.given_len {
                write_str(mem, &mut out, p.given.get(i).copied().unwrap_or(&[]))?;
            }
        }
        if let Some(bd) = p.birth_date {
            if let Some(code) = pack_date_ymd(bd) {
                out.byte(mem, 0)?;
                out.s(mem, &code.to_le_bytes())?;
            } else {
                out.byte(mem, bd.len() as u8)?;
                out.s(mem, bd)?;
            }
        }
    }

    // Optional Source
    if let Some(s) = &strip.source {
        write_str(mem, &mut out, s.name)?;
        if let Some(v) = s.version {
            write_str(mem, &mut out, v)?;
        } else {
            out.byte(mem, 0)?;
        }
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
        out.byte(mem, iflags)?;
        if sys_mode == 3 {
            if let Some(sys) = it.system {
                write_str(mem, &mut out, sys)?;
            }
        }
        if let Some(code) = it.code {
            write_str(mem, &mut out, code)?;
        }
        if let Some(disp) = it.display {
            write_str(mem, &mut out, disp)?;
        }
        if let Some(txt) = it.text {
            write_str(mem, &mut out, txt)?;
        }
    }

    // Optional Note
    if let Some(note) = strip.note {
        write_str(mem, &mut out, note)?;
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

pub fn decode_strip<M: Mem>(mem: &mut M, inp: &[u8]) -> R<EcgStrip> {
    if inp.is_empty() {
        return Err(malformed("empty card"));
    }
    if inp.len() > MAX_CARD {
        return Err(limit("card exceeds 4096 bytes"));
    }
    let mut pos = 0usize;
    let flags = at(inp, pos);
    pos += 1;

    let version = flags & 0x03;
    if version != 0 {
        return Err(unsupported("unsupported ecg-strip format version"));
    }
    if (flags & 0xc0) != 0 {
        return Err(malformed("reserved header flags set"));
    }
    let has_patient = (flags & (1 << 2)) != 0;
    let has_source = (flags & (1 << 3)) != 0;
    let has_interp = (flags & (1 << 4)) != 0;
    let has_note = (flags & (1 << 5)) != 0;

    // recordedAt
    let Some(&rec_tag) = inp.get(pos) else {
        return Err(malformed("truncated recordedAt"));
    };
    pos += 1;
    let recorded_at = match rec_tag {
        1 => {
            let Some(b) = inp.get(pos..pos + 4) else {
                return Err(malformed("truncated utc timestamp"));
            };
            pos += 4;
            let secs = u32::from_le_bytes([at(b, 0), at(b, 1), at(b, 2), at(b, 3)]);
            unpack_utc_instant(mem, secs)?
        }
        0 => read_str(mem, inp, &mut pos, 40, false)?,
        _ => return Err(malformed("invalid recordedAt encoding tag")),
    };

    let sample_rate_hz = read_uleb(inp, &mut pos)?
        .checked_add(MIN_SAMPLE_RATE_HZ)
        .ok_or(malformed("sampleRateHz overflow"))?;
    if sample_rate_hz > MAX_SAMPLE_RATE_HZ {
        return Err(malformed("sampleRateHz out of range"));
    }

    let uv_per_unit = read_uleb(inp, &mut pos)?
        .checked_add(MIN_UV_PER_UNIT)
        .ok_or(malformed("microvoltsPerUnit overflow"))?;
    if uv_per_unit > MAX_UV_PER_UNIT {
        return Err(malformed("microvoltsPerUnit out of range"));
    }

    let Some(&leads_len_u8) = inp.get(pos) else {
        return Err(malformed("truncated lead count"));
    };
    pos += 1;
    let leads_len = leads_len_u8 as usize;
    if leads_len == 0 || leads_len > MAX_LEADS {
        return Err(malformed("lead count out of range"));
    }

    let num_samples = (read_uleb(inp, &mut pos)? as usize)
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
        let Some(&pf) = inp.get(pos) else {
            return Err(malformed("truncated patient flags"));
        };
        pos += 1;
        if pf == 0 || (pf & !0x07) != 0 {
            return Err(malformed("invalid patient flags"));
        }
        let mut p = Patient::empty();
        if (pf & 1) != 0 {
            p.family = Some(read_str(mem, inp, &mut pos, MAX_STR_SHORT, false)?);
        }
        if (pf & 2) != 0 {
            let Some(&cnt) = inp.get(pos) else {
                return Err(malformed("truncated patient.given count"));
            };
            pos += 1;
            let c = cnt as usize;
            if c == 0 || c > MAX_GIVEN {
                return Err(malformed("patient.given count out of range"));
            }
            p.given_len = c;
            for i in 0..c {
                let g = read_str(mem, inp, &mut pos, MAX_STR_SHORT, false)?;
                if let Some(slot) = p.given.get_mut(i) {
                    *slot = g;
                }
            }
        }
        if (pf & 4) != 0 {
            let Some(&btag) = inp.get(pos) else {
                return Err(malformed("truncated birthDate"));
            };
            pos += 1;
            let bd = if btag == 0 {
                let Some(b) = inp.get(pos..pos + 2) else {
                    return Err(malformed("truncated packed birthDate"));
                };
                pos += 2;
                let code = u16::from_le_bytes([at(b, 0), at(b, 1)]);
                unpack_date_ymd(mem, code)?
            } else {
                let len = btag as usize;
                if len > 10 {
                    return Err(malformed("birthDate too long"));
                }
                let Some(sl) = inp.get(pos..pos + len) else {
                    return Err(malformed("truncated birthDate"));
                };
                pos += len;
                copy_bytes(mem, sl)?
            };
            p.birth_date = Some(bd);
        }
        Some(p)
    } else {
        None
    };

    // Optional Source
    let source = if has_source {
        let name = read_str(mem, inp, &mut pos, MAX_STR_MED, false)?;
        let ver = read_str(mem, inp, &mut pos, MAX_STR_SHORT, true)?;
        Some(Source { name, version: if ver.is_empty() { None } else { Some(ver) } })
    } else {
        None
    };

    // Optional Interpretation
    let interpretation = if has_interp {
        let Some(&iflags) = inp.get(pos) else {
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
            _ => Some(read_str(mem, inp, &mut pos, MAX_STR_MED, false)?),
        };
        if (iflags & (1 << 2)) != 0 {
            it.code = Some(read_str(mem, inp, &mut pos, MAX_STR_SHORT, false)?);
        }
        if (iflags & (1 << 3)) != 0 {
            it.display = Some(read_str(mem, inp, &mut pos, MAX_STR_MED, false)?);
        }
        if (iflags & (1 << 4)) != 0 {
            it.text = Some(read_str(mem, inp, &mut pos, MAX_STR_LONG, false)?);
        }
        Some(it)
    } else {
        None
    };

    // Optional Note
    let note = if has_note {
        Some(read_str(mem, inp, &mut pos, MAX_STR_LONG, false)?)
    } else {
        None
    };

    // Decode leads
    let mut leads = [LeadSeries::empty(); MAX_LEADS];
    for k in 0..leads_len {
        let Some(&lh) = inp.get(pos) else {
            return Err(malformed("truncated lead header"));
        };
        pos += 1;
        if (lh & 0xc0) != 0 {
            return Err(malformed("reserved lead header bits set"));
        }
        let lead_id = lh & 0x0f;
        let pred_id = (lh >> 4) & 0x03;
        if (lead_id as usize) >= NUM_LEAD_KINDS {
            return Err(malformed("unknown lead id"));
        }

        let x0_z = read_uleb(inp, &mut pos)?;
        let x0_i32 = zigzag_dec(x0_z);
        if x0_i32 < i16::MIN as i32 || x0_i32 > i16::MAX as i32 {
            return Err(malformed("initial sample out of i16 range"));
        }
        let x0 = x0_i32 as i16;

        let chunk = if k + 1 < leads_len {
            let clen = read_uleb(inp, &mut pos)? as usize;
            let Some(end) = pos.checked_add(clen) else {
                return Err(malformed("lead chunk length overflow"));
            };
            let Some(sl) = inp.get(pos..end) else {
                return Err(malformed("truncated lead chunk"));
            };
            pos = end;
            sl
        } else {
            let Some(sl) = inp.get(pos..) else {
                return Err(malformed("truncated final lead chunk"));
            };
            pos = inp.len();
            sl
        };

        let samples = decode_lead(mem, x0, num_samples, pred_id, chunk)?;
        if let Some(slot) = leads.get_mut(k) {
            *slot = LeadSeries { lead_id, samples };
        }
    }

    let strip = EcgStrip {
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
    };
    strip.validate()?;
    Ok(strip)
}
