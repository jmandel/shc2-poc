//! Compact bit-level wire encoder/decoder for `ips-full` backed by the 732k-concept `TPK1` pack
//! and `shc2-codec-kit::strpool` (`PoolProfile::Deflate32k`).
//!
//! Wire layout: `[header byte][strpool section][structured bit-stream]`
//! - Header byte: `version (4b) | has_clinical (1b) | has_shlink (1b) | reserved (2b)`
//! - `strpool` section: byte-aligned compressed sequential `\0`-terminated UTF-8 string pool
//! - Structured bit-stream: compact terminology ordinals, enums, dates, decimals, raw 32B SHLink key

use crate::model::*;
use shc2_codec_kit::{
    alloc, at, days_in_month, decode_shlink_pooled, encode_shlink_pooled, limit, malformed,
    parse_compact_date, read_pool_section, unsupported, write_versioned_pooled_payload, Av,
    BitReader, BitWriter, Buf, CompactDate, Decimal, Mem, PoolProfile, ShlInput, StrPoolReader,
    StrPoolWriter, StrRef, MAX_CARD_BYTES, R,
};
use shc2_termpack::{
    system_uri, table_id_for_system, TermPack, RECOMMENDED_SCRATCH_BYTES, TABLE_UCUM,
};

const WIRE_VERSION: u8 = 1;
const POOL_PROFILE: PoolProfile = PoolProfile::Deflate32k;
const MAX_STRPOOL_BYTES: usize = 16_384;

#[inline]
fn bits_for_count(n: u32) -> u8 {
    if n <= 1 {
        0
    } else {
        (32 - (n - 1).leading_zeros()) as u8
    }
}

fn try_lookup_coding(
    tp: &TermPack,
    pool: &Buf,
    c: Coding,
    scratch: &mut [u8],
) -> Option<(u8, u32, bool)> {
    if !c.has_system || !c.has_code {
        return None;
    }
    let sys = pool.slice_ref(c.system);
    let tid = table_id_for_system(sys)?;
    let code_bytes = pool.slice_ref(c.code);
    let code_str = core::str::from_utf8(code_bytes).ok()?;
    let (ord, official_disp) = tp.lookup_code(tid, code_str, scratch)?;
    let custom_disp = if c.has_display {
        pool.slice_ref(c.display) != official_disp.as_bytes()
    } else {
        false
    };
    Some((tid, ord, custom_disp))
}

fn write_cc(
    w: &mut BitWriter,
    tp: &TermPack,
    model: &Model,
    cc: CodeableConcept,
    scratch: &mut [u8],
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    // Fast path (tag 0): single coding in TermPack, no text, official/omitted display -> 1.1–3.0 bytes!
    if cc.coding_len == 1 && !cc.has_text {
        let c = model.codings.get(cc.coding_start as usize);
        if let Some((tid, ord, custom_disp)) = try_lookup_coding(tp, &model.pool, c, scratch) {
            if !custom_disp {
                w.write_bit(false)?;
                w.write_bits(tid as u64, 4)?;
                let nb = bits_for_count(tp.concept_count(tid));
                w.write_bits(ord as u64, nb)?;
                return Ok(());
            }
        }
    }

    // General path (tag 1): multi-coding, custom display, text, or out-of-pack coding(s)
    w.write_bit(true)?;
    w.write_bits(cc.coding_len as u64, 4)?;
    for i in 0..(cc.coding_len as usize) {
        let c = model.codings.get(cc.coding_start as usize + i);
        if let Some((tid, ord, custom_disp)) = try_lookup_coding(tp, &model.pool, c, scratch) {
            w.write_bit(false)?; // in-pack coding
            w.write_bits(tid as u64, 4)?;
            let nb = bits_for_count(tp.concept_count(tid));
            w.write_bits(ord as u64, nb)?;
            w.write_bit(custom_disp)?;
            if custom_disp {
                str_pool.push(model.pool.slice_ref(c.display))?;
            }
        } else {
            w.write_bit(true)?; // external inline coding
            w.write_bit(c.has_system)?;
            w.write_bit(c.has_code)?;
            w.write_bit(c.has_display)?;
            if c.has_system {
                str_pool.push(model.pool.slice_ref(c.system))?;
            }
            if c.has_code {
                str_pool.push(model.pool.slice_ref(c.code))?;
            }
            if c.has_display {
                str_pool.push(model.pool.slice_ref(c.display))?;
            }
        }
    }
    w.write_bit(cc.has_text)?;
    if cc.has_text {
        str_pool.push(model.pool.slice_ref(cc.text))?;
    }
    Ok(())
}

fn read_pack_coding<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    tp: &TermPack,
    pool: &mut Buf,
    scratch: &mut [u8],
    str_pool: &mut StrPoolReader,
    allow_custom_disp: bool,
) -> R<Coding> {
    let tid = r.read_bits(4)? as u8;
    let sys_uri = system_uri(tid).ok_or(malformed("invalid terminology table id"))?;
    let count = tp.concept_count(tid);
    if count == 0 {
        return Err(malformed("empty terminology table"));
    }
    let nb = bits_for_count(count);
    let ord = r.read_bits(nb)? as u32;
    let (code_str, official_disp) = tp
        .lookup_by_ordinal(tid, ord, scratch)
        .ok_or(malformed("terminology ordinal out of range"))?;

    let sys_ref = pool.push_str(m, sys_uri.as_bytes())?;
    let code_ref = pool.push_str(m, code_str.as_bytes())?;
    let disp_ref = if allow_custom_disp && r.read_bit()? {
        let s = str_pool.next_ref(m, pool, MAX_STR_LEN)?;
        if s.is_empty() {
            return Err(malformed("empty custom display"));
        }
        s
    } else {
        pool.push_str(m, official_disp.as_bytes())?
    };

    Ok(Coding {
        has_system: true,
        system: sys_ref,
        has_code: true,
        code: code_ref,
        has_display: true,
        display: disp_ref,
    })
}

fn read_cc<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    tp: &TermPack,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
    scratch: &mut [u8],
    str_pool: &mut StrPoolReader,
) -> R<CodeableConcept> {
    let start = codings.n as u32;
    if !r.read_bit()? {
        let c = read_pack_coding(r, m, tp, pool, scratch, str_pool, false)?;
        codings.push(m, c)?;
        return Ok(CodeableConcept {
            coding_start: start,
            coding_len: 1,
            has_text: false,
            text: StrRef::EMPTY,
        });
    }

    let n = r.read_bits(4)? as usize;
    if n > MAX_CODINGS_PER_CC {
        return Err(limit("too many codings in CodeableConcept"));
    }
    for _ in 0..n {
        if !r.read_bit()? {
            let c = read_pack_coding(r, m, tp, pool, scratch, str_pool, true)?;
            codings.push(m, c)?;
        } else {
            let has_sys = r.read_bit()?;
            let has_code = r.read_bit()?;
            let has_disp = r.read_bit()?;
            if !has_sys && !has_code && !has_disp {
                return Err(malformed("empty inline Coding"));
            }
            let system = if has_sys {
                let s = str_pool.next_ref(m, pool, MAX_STR_LEN)?;
                if s.is_empty() {
                    return Err(malformed("empty coding.system"));
                }
                s
            } else {
                StrRef::EMPTY
            };
            let code = if has_code {
                let s = str_pool.next_ref(m, pool, MAX_STR_LEN)?;
                if s.is_empty() {
                    return Err(malformed("empty coding.code"));
                }
                s
            } else {
                StrRef::EMPTY
            };
            let display = if has_disp {
                let s = str_pool.next_ref(m, pool, MAX_STR_LEN)?;
                if s.is_empty() {
                    return Err(malformed("empty coding.display"));
                }
                s
            } else {
                StrRef::EMPTY
            };
            codings.push(
                m,
                Coding {
                    has_system: has_sys,
                    system,
                    has_code,
                    code,
                    has_display: has_disp,
                    display,
                },
            )?;
        }
    }
    let has_text = r.read_bit()?;
    let text = if has_text {
        let s = str_pool.next_ref(m, pool, MAX_STR_LEN)?;
        if s.is_empty() {
            return Err(malformed("empty CodeableConcept.text"));
        }
        s
    } else {
        StrRef::EMPTY
    };
    if n == 0 && !has_text {
        return Err(malformed("empty CodeableConcept"));
    }
    Ok(CodeableConcept { coding_start: start, coding_len: n as u16, has_text, text })
}

fn write_decimal(w: &mut BitWriter, d: Decimal) -> R<()> {
    let d = d.normalize();
    w.write_bit(d.neg)?;
    w.write_bits(d.scale as u64, 4)?;
    w.write_uleb(d.mantissa)
}

fn read_decimal(r: &mut BitReader) -> R<Decimal> {
    let neg = r.read_bit()?;
    let scale = r.read_bits(4)? as u8;
    if scale > 12 {
        return Err(malformed("decimal scale out of range"));
    }
    let mantissa = r.read_uleb()?;
    if mantissa == 0 && (neg || scale != 0) {
        return Err(malformed("non-canonical zero decimal"));
    }
    if scale > 0 && mantissa % 10 == 0 {
        return Err(malformed("non-canonical decimal trailing zero"));
    }
    Ok(Decimal { neg, scale, mantissa })
}

fn write_quantity(
    w: &mut BitWriter,
    tp: &TermPack,
    pool: &Buf,
    q: Quantity,
    scratch: &mut [u8],
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    write_decimal(w, q.value)?;
    let u = pool.slice_ref(q.unit);
    if let Ok(us) = core::str::from_utf8(u) {
        if let Some(ord) = tp.lookup_ordinal(TABLE_UCUM, us, scratch) {
            w.write_bit(false)?;
            let nb = bits_for_count(tp.concept_count(TABLE_UCUM));
            return w.write_bits(ord as u64, nb);
        }
    }
    w.write_bit(true)?;
    str_pool.push(u)
}

fn read_quantity<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    tp: &TermPack,
    pool: &mut Buf,
    scratch: &mut [u8],
    str_pool: &mut StrPoolReader,
) -> R<Quantity> {
    let value = read_decimal(r)?;
    let unit = if !r.read_bit()? {
        let nb = bits_for_count(tp.concept_count(TABLE_UCUM));
        let ord = r.read_bits(nb)? as u32;
        let (cs, _) = tp
            .lookup_by_ordinal(TABLE_UCUM, ord, scratch)
            .ok_or(malformed("UCUM ordinal out of range"))?;
        pool.push_str(m, cs.as_bytes())?
    } else {
        let s = str_pool.next_ref(m, pool, 64)?;
        if s.is_empty() {
            return Err(malformed("empty quantity.unit"));
        }
        s
    };
    Ok(Quantity { present: true, value, unit })
}

fn write_compact_date(
    w: &mut BitWriter,
    pool: &Buf,
    d: CompactDate,
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    match d.kind {
        1 => {
            w.write_bits(0, 2)?;
            w.write_bits(d.year_off as u64, 8)
        }
        2 => {
            w.write_bits(1, 2)?;
            w.write_bits(d.year_off as u64, 8)?;
            w.write_bits((d.month.saturating_sub(1)) as u64, 4)
        }
        3 => {
            w.write_bits(2, 2)?;
            w.write_bits(d.year_off as u64, 8)?;
            w.write_bits((d.month.saturating_sub(1)) as u64, 4)?;
            w.write_bits((d.day.saturating_sub(1)) as u64, 5)
        }
        4 => {
            w.write_bits(3, 2)?;
            str_pool.push(pool.slice_ref(d.raw))
        }
        _ => Err(malformed("missing required date")),
    }
}

fn read_compact_date<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    pool: &mut Buf,
    str_pool: &mut StrPoolReader,
) -> R<CompactDate> {
    match r.read_bits(2)? {
        0 => {
            let y = r.read_bits(8)? as u8;
            Ok(CompactDate { kind: 1, year_off: y, month: 0, day: 0, raw: StrRef::EMPTY })
        }
        1 => {
            let y = r.read_bits(8)? as u8;
            let mo = r.read_bits(4)? as u8 + 1;
            if mo > 12 {
                return Err(malformed("invalid date month"));
            }
            Ok(CompactDate { kind: 2, year_off: y, month: mo, day: 0, raw: StrRef::EMPTY })
        }
        2 => {
            let y = r.read_bits(8)? as u8;
            let mo = r.read_bits(4)? as u8 + 1;
            let d = r.read_bits(5)? as u8 + 1;
            if mo > 12 || d > days_in_month(1900 + y as u32, mo as u32) as u8 {
                return Err(malformed("invalid calendar date"));
            }
            Ok(CompactDate { kind: 3, year_off: y, month: mo, day: d, raw: StrRef::EMPTY })
        }
        _ => {
            let raw = str_pool.next_ref(m, pool, 64)?;
            let mut tmp = Buf::new(m, 64)?;
            let parsed = parse_compact_date(m, &mut tmp, pool.slice_ref(raw))?;
            if parsed.kind != 4 {
                return Err(malformed("non-canonical raw date"));
            }
            Ok(CompactDate { kind: 4, year_off: 0, month: 0, day: 0, raw })
        }
    }
}

fn write_opt_date(
    w: &mut BitWriter,
    pool: &Buf,
    d: CompactDate,
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    if d.kind == 0 {
        w.write_bit(false)
    } else {
        w.write_bit(true)?;
        write_compact_date(w, pool, d, str_pool)
    }
}

fn read_opt_date<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    pool: &mut Buf,
    str_pool: &mut StrPoolReader,
) -> R<CompactDate> {
    if !r.read_bit()? {
        Ok(CompactDate::default())
    } else {
        read_compact_date(r, m, pool, str_pool)
    }
}

fn write_org(
    w: &mut BitWriter,
    pool: &Buf,
    o: Organization,
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    str_pool.push(pool.slice_ref(o.name))?;
    w.write_bit(o.has_country)?;
    if o.has_country {
        str_pool.push(pool.slice_ref(o.country))?;
    }
    Ok(())
}

fn read_org<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    pool: &mut Buf,
    str_pool: &mut StrPoolReader,
) -> R<Organization> {
    let name = str_pool.next_ref(m, pool, MAX_STR_LEN)?;
    if name.is_empty() {
        return Err(malformed("empty organization.name"));
    }
    let has_country = r.read_bit()?;
    let country = if has_country {
        let c = str_pool.next_ref(m, pool, 64)?;
        if c.is_empty() {
            return Err(malformed("empty organization.country"));
        }
        c
    } else {
        StrRef::EMPTY
    };
    Ok(Organization { present: true, name, has_country, country })
}

fn try_fold_interpretation(model: &Model, cc: CodeableConcept) -> Option<u8> {
    if cc.has_text || cc.coding_len != 1 {
        return None;
    }
    let c = model.codings.get(cc.coding_start as usize);
    if !c.has_system || !c.has_code {
        return None;
    }
    if model.pool.slice_ref(c.system)
        != b"http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation"
    {
        return None;
    }
    let (tag, official): (u8, &[u8]) = match model.pool.slice_ref(c.code) {
        b"N" => (1, b"Normal"),
        b"H" => (2, b"High"),
        b"L" => (3, b"Low"),
        b"HH" => (4, b"Critical high"),
        b"LL" => (5, b"Critical low"),
        b"A" => (6, b"Abnormal"),
        _ => return None,
    };
    if !c.has_display || model.pool.slice_ref(c.display) == official {
        Some(tag)
    } else {
        None
    }
}

fn try_fold_result_category(model: &Model, cc: CodeableConcept) -> Option<u8> {
    if cc.has_text || cc.coding_len != 1 {
        return None;
    }
    let c = model.codings.get(cc.coding_start as usize);
    if !c.has_system || !c.has_code {
        return None;
    }
    if model.pool.slice_ref(c.system)
        != b"http://terminology.hl7.org/CodeSystem/observation-category"
    {
        return None;
    }
    let (tag, official): (u8, &[u8]) = match model.pool.slice_ref(c.code) {
        b"laboratory" => (0, b"Laboratory"),
        b"imaging" => (1, b"Imaging"),
        _ => return None,
    };
    if !c.has_display || model.pool.slice_ref(c.display) == official {
        Some(tag)
    } else {
        None
    }
}

fn try_fold_problem_severity(model: &Model, cc: CodeableConcept) -> Option<u8> {
    if cc.has_text || cc.coding_len != 1 {
        return None;
    }
    let c = model.codings.get(cc.coding_start as usize);
    if !c.has_system || !c.has_code {
        return None;
    }
    if model.pool.slice_ref(c.system) != b"http://snomed.info/sct" {
        return None;
    }
    let (tag, official): (u8, &[u8]) = match model.pool.slice_ref(c.code) {
        b"255604002" => (1, b"Mild"),
        b"6736007" => (2, b"Moderate"),
        b"24484000" => (3, b"Severe"),
        _ => return None,
    };
    if !c.has_display || model.pool.slice_ref(c.display) == official {
        Some(tag)
    } else {
        None
    }
}

fn write_obs(
    w: &mut BitWriter,
    tp: &TermPack,
    model: &Model,
    obs: ResultObs,
    scratch: &mut [u8],
    str_pool: &mut StrPoolWriter,
    with_category: bool,
) -> R<()> {
    write_cc(w, tp, model, obs.code, scratch, str_pool)?;
    write_compact_date(w, &model.pool, obs.date, str_pool)?;
    w.write_bits(obs.val_kind as u64, 2)?;
    match obs.val_kind {
        1 => write_quantity(w, tp, &model.pool, obs.val_qty, scratch, str_pool)?,
        2 => write_cc(w, tp, model, obs.val_cc, scratch, str_pool)?,
        3 => str_pool.push(model.pool.slice_ref(obs.val_str))?,
        _ => {}
    }
    let effective_interp = if obs.interpretation == 7 {
        try_fold_interpretation(model, obs.interpretation_cc).unwrap_or(7)
    } else {
        obs.interpretation
    };
    w.write_bits(effective_interp as u64, 3)?;
    if effective_interp == 7 {
        write_cc(w, tp, model, obs.interpretation_cc, scratch, str_pool)?;
    }
    if with_category {
        let effective_cat = if obs.category == 2 {
            try_fold_result_category(model, obs.category_cc).unwrap_or(2)
        } else {
            obs.category
        };
        w.write_bits(effective_cat as u64, 2)?;
        if effective_cat == 2 {
            write_cc(w, tp, model, obs.category_cc, scratch, str_pool)?;
        }
    }
    Ok(())
}

fn read_obs<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    tp: &TermPack,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
    scratch: &mut [u8],
    str_pool: &mut StrPoolReader,
    with_category: bool,
) -> R<ResultObs> {
    let code = read_cc(r, m, tp, pool, codings, scratch, str_pool)?;
    let date = read_compact_date(r, m, pool, str_pool)?;
    let val_kind = r.read_bits(2)? as u8;
    let mut val_qty = Quantity::default();
    let mut val_cc = CodeableConcept::default();
    let mut val_str = StrRef::EMPTY;
    match val_kind {
        1 => val_qty = read_quantity(r, m, tp, pool, scratch, str_pool)?,
        2 => val_cc = read_cc(r, m, tp, pool, codings, scratch, str_pool)?,
        3 => {
            val_str = str_pool.next_ref(m, pool, MAX_STR_LEN)?;
            if val_str.is_empty() {
                return Err(malformed("empty valueString"));
            }
        }
        _ => {}
    }
    let interpretation = r.read_bits(3)? as u8;
    let interpretation_cc = if interpretation == 7 {
        read_cc(r, m, tp, pool, codings, scratch, str_pool)?
    } else {
        CodeableConcept::default()
    };
    let (category, category_cc) = if with_category {
        let cat = r.read_bits(2)? as u8;
        if cat > 2 {
            return Err(malformed("invalid observation category"));
        }
        let cat_cc = if cat == 2 {
            read_cc(r, m, tp, pool, codings, scratch, str_pool)?
        } else {
            CodeableConcept::default()
        };
        (cat, cat_cc)
    } else {
        (0, CodeableConcept::default())
    };
    Ok(ResultObs {
        code,
        date,
        val_kind,
        val_qty,
        val_cc,
        val_str,
        interpretation,
        interpretation_cc,
        category,
        category_cc,
    })
}

pub fn encode_model<M: Mem>(m: &mut M, tp: &TermPack, model: &Model) -> R<&'static [u8]> {
    let scratch = alloc::<M, u8>(m, RECOMMENDED_SCRATCH_BYTES)?;
    let pool_buf = alloc::<M, u8>(m, MAX_STRPOOL_BYTES)?;
    let pool_scratch = alloc::<M, u8>(m, POOL_PROFILE.encode_scratch_bytes(MAX_STRPOOL_BYTES))?;
    let mut str_pool = StrPoolWriter::new(pool_buf);
    let mut w = BitWriter::new(m, MAX_CARD_BYTES)?;

    // Header byte: version (4b) | has_clinical (1b) | has_shlink (1b) | reserved (2b)
    let hdr = (WIRE_VERSION << 4)
        | if model.has_clinical { 0x08 } else { 0 }
        | if model.shlink.present { 0x04 } else { 0 };

    if model.has_clinical {
        // Patient
        str_pool.push(model.pool.slice_ref(model.patient.family))?;
        w.write_bits((model.patient.given_len.saturating_sub(1)) as u64, 3)?;
        for i in 0..(model.patient.given_len as usize) {
            let g = model.givens.get(model.patient.given_start as usize + i);
            str_pool.push(model.pool.slice_ref(g))?;
        }
        write_compact_date(&mut w, &model.pool, model.patient.birth_date, &mut str_pool)?;
        w.write_bits(model.patient.gender as u64, 2)?;
        w.write_bit(model.patient.has_identifier)?;
        if model.patient.has_identifier {
            str_pool.push(model.pool.slice_ref(model.patient.identifier))?;
        }

        // Author, optional Custodian, Document Date
        write_org(&mut w, &model.pool, model.author, &mut str_pool)?;
        w.write_bit(model.custodian.present)?;
        if model.custodian.present {
            write_org(&mut w, &model.pool, model.custodian, &mut str_pool)?;
        }
        write_compact_date(&mut w, &model.pool, model.date, &mut str_pool)?;

        // 12-bit section presence mask
        let flags: [bool; 12] = [
            model.problems.n > 0,
            model.allergies.n > 0,
            model.medications.n > 0,
            model.immunizations.n > 0,
            model.procedures.n > 0,
            model.results.n > 0,
            model.vital_signs.n > 0,
            model.devices.n > 0,
            model.social_history.n > 0,
            model.pregnancy.n > 0,
            model.advance_directives.n > 0,
            model.alerts.n > 0,
        ];
        for &f in flags.iter() {
            w.write_bit(f)?;
        }

        if model.problems.n > 0 {
            w.write_small_len(model.problems.n)?;
            for i in 0..model.problems.n {
                let p = model.problems.get(i);
                write_cc(&mut w, tp, model, p.code, scratch, &mut str_pool)?;
                w.write_bits(p.clinical_status as u64, 3)?;
                w.write_bits(p.verification_status as u64, 3)?;
                let effective_sev = if p.severity == 4 {
                    try_fold_problem_severity(model, p.severity_cc).unwrap_or(4)
                } else {
                    p.severity
                };
                w.write_bits(effective_sev as u64, 3)?;
                if effective_sev == 4 {
                    write_cc(&mut w, tp, model, p.severity_cc, scratch, &mut str_pool)?;
                }
                write_opt_date(&mut w, &model.pool, p.onset, &mut str_pool)?;
            }
        }
        if model.allergies.n > 0 {
            w.write_small_len(model.allergies.n)?;
            for i in 0..model.allergies.n {
                let a = model.allergies.get(i);
                write_cc(&mut w, tp, model, a.code, scratch, &mut str_pool)?;
                w.write_bits(a.clinical_status as u64, 2)?;
                w.write_bits(a.category as u64, 3)?;
                w.write_bits(a.criticality as u64, 2)?;
                w.write_bit(a.has_reaction)?;
                if a.has_reaction {
                    write_cc(&mut w, tp, model, a.reaction, scratch, &mut str_pool)?;
                }
                w.write_bits(a.severity as u64, 2)?;
                write_opt_date(&mut w, &model.pool, a.onset, &mut str_pool)?;
            }
        }
        if model.medications.n > 0 {
            w.write_small_len(model.medications.n)?;
            for i in 0..model.medications.n {
                let med = model.medications.get(i);
                write_cc(&mut w, tp, model, med.code, scratch, &mut str_pool)?;
                w.write_bits(med.status as u64, 3)?;
                w.write_bit(med.dose.present)?;
                if med.dose.present {
                    write_quantity(&mut w, tp, &model.pool, med.dose, scratch, &mut str_pool)?;
                }
                w.write_bit(med.has_route)?;
                if med.has_route {
                    write_cc(&mut w, tp, model, med.route, scratch, &mut str_pool)?;
                }
                w.write_bit(med.has_dose_form)?;
                if med.has_dose_form {
                    write_cc(&mut w, tp, model, med.dose_form, scratch, &mut str_pool)?;
                }
                w.write_bit(med.has_frequency)?;
                if med.has_frequency {
                    str_pool.push(model.pool.slice_ref(med.frequency))?;
                }
                write_opt_date(&mut w, &model.pool, med.start, &mut str_pool)?;
                w.write_bit(med.has_note)?;
                if med.has_note {
                    str_pool.push(model.pool.slice_ref(med.note))?;
                }
            }
        }
        if model.immunizations.n > 0 {
            w.write_small_len(model.immunizations.n)?;
            for i in 0..model.immunizations.n {
                let im = model.immunizations.get(i);
                write_cc(&mut w, tp, model, im.vaccine, scratch, &mut str_pool)?;
                write_compact_date(&mut w, &model.pool, im.date, &mut str_pool)?;
                w.write_bits(im.status as u64, 2)?;
                w.write_bit(im.has_lot)?;
                if im.has_lot {
                    str_pool.push(model.pool.slice_ref(im.lot_number))?;
                }
            }
        }
        if model.procedures.n > 0 {
            w.write_small_len(model.procedures.n)?;
            for i in 0..model.procedures.n {
                let pr = model.procedures.get(i);
                write_cc(&mut w, tp, model, pr.code, scratch, &mut str_pool)?;
                write_compact_date(&mut w, &model.pool, pr.date, &mut str_pool)?;
                w.write_bits(pr.status as u64, 3)?;
            }
        }
        if model.results.n > 0 {
            w.write_small_len(model.results.n)?;
            for i in 0..model.results.n {
                write_obs(&mut w, tp, model, model.results.get(i), scratch, &mut str_pool, true)?;
            }
        }
        if model.vital_signs.n > 0 {
            w.write_small_len(model.vital_signs.n)?;
            for i in 0..model.vital_signs.n {
                write_obs(
                    &mut w,
                    tp,
                    model,
                    model.vital_signs.get(i),
                    scratch,
                    &mut str_pool,
                    false,
                )?;
            }
        }
        if model.devices.n > 0 {
            w.write_small_len(model.devices.n)?;
            for i in 0..model.devices.n {
                let d = model.devices.get(i);
                write_cc(&mut w, tp, model, d.code, scratch, &mut str_pool)?;
                w.write_bits(d.status as u64, 3)?;
                write_opt_date(&mut w, &model.pool, d.start, &mut str_pool)?;
            }
        }
        if model.social_history.n > 0 {
            w.write_small_len(model.social_history.n)?;
            for i in 0..model.social_history.n {
                write_obs(
                    &mut w,
                    tp,
                    model,
                    model.social_history.get(i),
                    scratch,
                    &mut str_pool,
                    false,
                )?;
            }
        }
        if model.pregnancy.n > 0 {
            w.write_small_len(model.pregnancy.n)?;
            for i in 0..model.pregnancy.n {
                write_obs(
                    &mut w,
                    tp,
                    model,
                    model.pregnancy.get(i),
                    scratch,
                    &mut str_pool,
                    false,
                )?;
            }
        }
        if model.advance_directives.n > 0 {
            w.write_small_len(model.advance_directives.n)?;
            for i in 0..model.advance_directives.n {
                let ad = model.advance_directives.get(i);
                write_cc(&mut w, tp, model, ad.code, scratch, &mut str_pool)?;
                w.write_bits(ad.status as u64, 3)?;
                write_opt_date(&mut w, &model.pool, ad.date, &mut str_pool)?;
                w.write_bit(ad.has_note)?;
                if ad.has_note {
                    str_pool.push(model.pool.slice_ref(ad.note))?;
                }
            }
        }
        if model.alerts.n > 0 {
            w.write_small_len(model.alerts.n)?;
            for i in 0..model.alerts.n {
                let al = model.alerts.get(i);
                write_cc(&mut w, tp, model, al.code, scratch, &mut str_pool)?;
                w.write_bits(al.status as u64, 2)?;
                write_opt_date(&mut w, &model.pool, al.start, &mut str_pool)?;
            }
        }
    }

    if model.shlink.present {
        encode_shlink_pooled(&mut w, &model.pool, &model.shlink, &mut str_pool)?;
    }

    let structured = w.finish();
    let out =
        write_versioned_pooled_payload(m, hdr, &str_pool, structured, POOL_PROFILE, pool_scratch)?;
    if out.len() > MAX_CARD_BYTES {
        return Err(limit("encoded card exceeds 4096 bytes"));
    }
    Ok(out)
}

pub fn decode_model<M: Mem>(m: &mut M, tp: &TermPack, input: &[u8]) -> R<Model> {
    if input.is_empty() {
        return Err(malformed("empty input"));
    }
    if input.len() > MAX_CARD_BYTES {
        return Err(limit("input exceeds 4096 bytes"));
    }

    let hdr = at(input, 0);
    let version = hdr >> 4;
    if version != WIRE_VERSION {
        return Err(unsupported("unsupported ips-full wire version"));
    }
    let has_clinical = (hdr & 0x08) != 0;
    let has_shlink = (hdr & 0x04) != 0;
    let reserved = hdr & 0x03;
    if reserved != 0 {
        return Err(unsupported("reserved header bits set"));
    }
    if !has_clinical && !has_shlink {
        return Err(malformed("payload has neither clinical IPS nor shlink"));
    }

    let scratch = alloc::<M, u8>(m, RECOMMENDED_SCRATCH_BYTES)?;
    let pool_out = alloc::<M, u8>(m, MAX_STRPOOL_BYTES)?;
    let pool_scratch = alloc::<M, u8>(m, POOL_PROFILE.decode_scratch_bytes())?;
    let (mut str_pool, structured) =
        read_pool_section(input.get(1..).unwrap_or(&[]), POOL_PROFILE, pool_out, pool_scratch)?;

    let mut pool = Buf::new(m, 4096)?;
    let mut codings = Av::with_cap(m, 32)?;
    let mut givens = Av::with_cap(m, 8)?;
    let mut problems = Av::empty();
    let mut allergies = Av::empty();
    let mut medications = Av::empty();
    let mut immunizations = Av::empty();
    let mut procedures = Av::empty();
    let mut results = Av::empty();
    let mut vital_signs = Av::empty();
    let mut devices = Av::empty();
    let mut social_history = Av::empty();
    let mut pregnancy = Av::empty();
    let mut advance_directives = Av::empty();
    let mut alerts = Av::empty();

    let mut r = BitReader::new(structured);

    let mut patient = Patient::default();
    let mut author = Organization::default();
    let mut custodian = Organization::default();
    let mut date = CompactDate::default();

    if has_clinical {
        let family = str_pool.next_ref(m, &mut pool, MAX_STR_LEN)?;
        if family.is_empty() {
            return Err(malformed("empty patient.family"));
        }
        let given_len = (r.read_bits(3)? as usize) + 1;
        let given_start = givens.n as u32;
        for _ in 0..given_len {
            let g = str_pool.next_ref(m, &mut pool, MAX_STR_LEN)?;
            if g.is_empty() {
                return Err(malformed("empty patient.given"));
            }
            givens.push(m, g)?;
        }
        let birth_date = read_compact_date(&mut r, m, &mut pool, &mut str_pool)?;
        let gender = r.read_bits(2)? as u8;
        let has_identifier = r.read_bit()?;
        let identifier = if has_identifier {
            let id = str_pool.next_ref(m, &mut pool, MAX_STR_LEN)?;
            if id.is_empty() {
                return Err(malformed("empty patient.identifier"));
            }
            id
        } else {
            StrRef::EMPTY
        };
        patient = Patient {
            family,
            given_start,
            given_len: given_len as u8,
            birth_date,
            gender,
            has_identifier,
            identifier,
        };

        author = read_org(&mut r, m, &mut pool, &mut str_pool)?;
        if r.read_bit()? {
            custodian = read_org(&mut r, m, &mut pool, &mut str_pool)?;
        }
        date = read_compact_date(&mut r, m, &mut pool, &mut str_pool)?;

        let mut flags = [false; 12];
        for f in flags.iter_mut() {
            *f = r.read_bit()?;
        }

        if flags[0] {
            let n = r.read_small_len(MAX_PROBLEMS)?;
            if n == 0 {
                return Err(malformed("empty problems section with flag set"));
            }
            for _ in 0..n {
                let code = read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                let clinical_status = r.read_bits(3)? as u8;
                if clinical_status > 6 {
                    return Err(malformed("invalid problem.clinicalStatus"));
                }
                let verification_status = r.read_bits(3)? as u8;
                if verification_status > 6 {
                    return Err(malformed("invalid problem.verificationStatus"));
                }
                let severity = r.read_bits(3)? as u8;
                if severity > 4 {
                    return Err(malformed("invalid problem.severity"));
                }
                let severity_cc = if severity == 4 {
                    read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?
                } else {
                    CodeableConcept::default()
                };
                let onset = read_opt_date(&mut r, m, &mut pool, &mut str_pool)?;
                problems.push(
                    m,
                    Problem {
                        code,
                        clinical_status,
                        verification_status,
                        severity,
                        severity_cc,
                        onset,
                    },
                )?;
            }
        }
        if flags[1] {
            let n = r.read_small_len(MAX_ALLERGIES)?;
            if n == 0 {
                return Err(malformed("empty allergies section with flag set"));
            }
            for _ in 0..n {
                let code = read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                let clinical_status = r.read_bits(2)? as u8;
                let category = r.read_bits(3)? as u8;
                if category > 4 {
                    return Err(malformed("invalid allergy.category"));
                }
                let criticality = r.read_bits(2)? as u8;
                let has_reaction = r.read_bit()?;
                let reaction = if has_reaction {
                    read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?
                } else {
                    CodeableConcept::default()
                };
                let severity = r.read_bits(2)? as u8;
                let onset = read_opt_date(&mut r, m, &mut pool, &mut str_pool)?;
                allergies.push(
                    m,
                    Allergy {
                        code,
                        clinical_status,
                        category,
                        criticality,
                        has_reaction,
                        reaction,
                        severity,
                        onset,
                    },
                )?;
            }
        }
        if flags[2] {
            let n = r.read_small_len(MAX_MEDS)?;
            if n == 0 {
                return Err(malformed("empty medications section with flag set"));
            }
            for _ in 0..n {
                let code = read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                let status = r.read_bits(3)? as u8;
                let dose = if r.read_bit()? {
                    read_quantity(&mut r, m, tp, &mut pool, scratch, &mut str_pool)?
                } else {
                    Quantity::default()
                };
                let has_route = r.read_bit()?;
                let route = if has_route {
                    read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?
                } else {
                    CodeableConcept::default()
                };
                let has_dose_form = r.read_bit()?;
                let dose_form = if has_dose_form {
                    read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?
                } else {
                    CodeableConcept::default()
                };
                let has_frequency = r.read_bit()?;
                let frequency = if has_frequency {
                    let s = str_pool.next_ref(m, &mut pool, MAX_STR_LEN)?;
                    if s.is_empty() {
                        return Err(malformed("empty medication.frequency"));
                    }
                    s
                } else {
                    StrRef::EMPTY
                };
                let start = read_opt_date(&mut r, m, &mut pool, &mut str_pool)?;
                let has_note = r.read_bit()?;
                let note = if has_note {
                    let s = str_pool.next_ref(m, &mut pool, MAX_STR_LEN)?;
                    if s.is_empty() {
                        return Err(malformed("empty medication.note"));
                    }
                    s
                } else {
                    StrRef::EMPTY
                };
                medications.push(
                    m,
                    Medication {
                        code,
                        status,
                        dose,
                        has_route,
                        route,
                        has_dose_form,
                        dose_form,
                        has_frequency,
                        frequency,
                        start,
                        has_note,
                        note,
                    },
                )?;
            }
        }
        if flags[3] {
            let n = r.read_small_len(MAX_IMMS)?;
            if n == 0 {
                return Err(malformed("empty immunizations section with flag set"));
            }
            for _ in 0..n {
                let vaccine =
                    read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                let d = read_compact_date(&mut r, m, &mut pool, &mut str_pool)?;
                let status = r.read_bits(2)? as u8;
                if status > 2 {
                    return Err(malformed("invalid immunization.status"));
                }
                let has_lot = r.read_bit()?;
                let lot_number = if has_lot {
                    let s = str_pool.next_ref(m, &mut pool, 64)?;
                    if s.is_empty() {
                        return Err(malformed("empty immunization.lotNumber"));
                    }
                    s
                } else {
                    StrRef::EMPTY
                };
                immunizations.push(
                    m,
                    Immunization { vaccine, date: d, status, has_lot, lot_number },
                )?;
            }
        }
        if flags[4] {
            let n = r.read_small_len(MAX_PROCS)?;
            if n == 0 {
                return Err(malformed("empty procedures section with flag set"));
            }
            for _ in 0..n {
                let code = read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                let d = read_compact_date(&mut r, m, &mut pool, &mut str_pool)?;
                let status = r.read_bits(3)? as u8;
                procedures.push(m, Procedure { code, date: d, status })?;
            }
        }
        if flags[5] {
            let n = r.read_small_len(MAX_RESULTS)?;
            if n == 0 {
                return Err(malformed("empty results section with flag set"));
            }
            for _ in 0..n {
                let obs =
                    read_obs(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool, true)?;
                results.push(m, obs)?;
            }
        }
        if flags[6] {
            let n = r.read_small_len(MAX_VITALS)?;
            if n == 0 {
                return Err(malformed("empty vitalSigns section with flag set"));
            }
            for _ in 0..n {
                let obs = read_obs(
                    &mut r,
                    m,
                    tp,
                    &mut pool,
                    &mut codings,
                    scratch,
                    &mut str_pool,
                    false,
                )?;
                vital_signs.push(m, obs)?;
            }
        }
        if flags[7] {
            let n = r.read_small_len(MAX_DEVICES)?;
            if n == 0 {
                return Err(malformed("empty devices section with flag set"));
            }
            for _ in 0..n {
                let code = read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                let status = r.read_bits(3)? as u8;
                if status > 5 {
                    return Err(malformed("invalid device.status"));
                }
                let start = read_opt_date(&mut r, m, &mut pool, &mut str_pool)?;
                devices.push(m, MedicalDevice { code, status, start })?;
            }
        }
        if flags[8] {
            let n = r.read_small_len(MAX_SOCIAL)?;
            if n == 0 {
                return Err(malformed("empty socialHistory section with flag set"));
            }
            for _ in 0..n {
                let obs = read_obs(
                    &mut r,
                    m,
                    tp,
                    &mut pool,
                    &mut codings,
                    scratch,
                    &mut str_pool,
                    false,
                )?;
                social_history.push(m, obs)?;
            }
        }
        if flags[9] {
            let n = r.read_small_len(MAX_PREGNANCY)?;
            if n == 0 {
                return Err(malformed("empty pregnancy section with flag set"));
            }
            for _ in 0..n {
                let obs = read_obs(
                    &mut r,
                    m,
                    tp,
                    &mut pool,
                    &mut codings,
                    scratch,
                    &mut str_pool,
                    false,
                )?;
                pregnancy.push(m, obs)?;
            }
        }
        if flags[10] {
            let n = r.read_small_len(MAX_ADVANCE_DIRECTIVES)?;
            if n == 0 {
                return Err(malformed("empty advanceDirectives section with flag set"));
            }
            for _ in 0..n {
                let code = read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                let status = r.read_bits(3)? as u8;
                if status > 5 {
                    return Err(malformed("invalid advanceDirective.status"));
                }
                let d = read_opt_date(&mut r, m, &mut pool, &mut str_pool)?;
                let has_note = r.read_bit()?;
                let note = if has_note {
                    let s = str_pool.next_ref(m, &mut pool, MAX_STR_LEN)?;
                    if s.is_empty() {
                        return Err(malformed("empty advanceDirective.note"));
                    }
                    s
                } else {
                    StrRef::EMPTY
                };
                advance_directives.push(
                    m,
                    AdvanceDirective { code, status, date: d, has_note, note },
                )?;
            }
        }
        if flags[11] {
            let n = r.read_small_len(MAX_ALERTS)?;
            if n == 0 {
                return Err(malformed("empty alerts section with flag set"));
            }
            for _ in 0..n {
                let code = read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                let status = r.read_bits(2)? as u8;
                if status > 2 {
                    return Err(malformed("invalid alert.status"));
                }
                let start = read_opt_date(&mut r, m, &mut pool, &mut str_pool)?;
                alerts.push(m, Alert { code, status, start })?;
            }
        }
    }

    let shlink = if has_shlink {
        decode_shlink_pooled(&mut r, m, &mut pool, &mut str_pool)?
    } else {
        ShlInput::default()
    };

    str_pool.finish()?;
    r.finish()?;

    Ok(Model {
        pool,
        codings,
        givens,
        has_clinical,
        patient,
        author,
        custodian,
        date,
        problems,
        allergies,
        medications,
        immunizations,
        procedures,
        results,
        vital_signs,
        devices,
        social_history,
        pregnancy,
        advance_directives,
        alerts,
        shlink,
    })
}
