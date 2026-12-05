//! Compact bit-level wire encoder and decoder for IpsSummaryModel
//! backed by `shc2-codec-kit::strpool` (`PoolProfile::Deflate32k`).
//! Strict bounds, zero floats, zero panics, canonical form enforced.
//!
//! Wire layout: `[header byte][strpool section][structured bit-stream]`
//! - Header byte: `version (4b) | has_custodian (1b) | has_patient_id (1b) | has_author_country (1b) | has_problems (1b)`
//! - `strpool` section: byte-aligned compressed sequential `\0`-terminated UTF-8 string pool
//! - Structured bit-stream: remaining 6 section presence flags + dates, concept IDs, enums, decimals

use crate::bits::*;
use crate::model::*;
use crate::util::*;
use crate::vocab::*;
use crate::vocab_data::TOTAL_CONCEPTS;
use shc2_codec_kit::strpool::{
    read_pool_section, write_versioned_pooled_into, PoolProfile, StrPoolReader, StrPoolWriter,
};

const WIRE_VERSION: u8 = 1;
const POOL_PROFILE: PoolProfile = PoolProfile::Deflate32k;
const MAX_STRPOOL_BYTES: usize = 16_384;

#[inline]
fn map_kit_err(e: shc2_codec_kit::E) -> E {
    let st = match e.st {
        shc2_codec_kit::St::Ok | shc2_codec_kit::St::Malformed => St::Malformed,
        shc2_codec_kit::St::Unsupported => St::Unsupported,
        shc2_codec_kit::St::Limit => St::Limit,
    };
    E { st, msg: e.msg }
}

#[inline]
fn pool_push(str_pool: &mut StrPoolWriter, s: &[u8]) -> R<()> {
    str_pool.push(s).map_err(map_kit_err)
}

#[inline]
fn pool_next_ref<M: Mem>(
    str_pool: &mut StrPoolReader,
    m: &mut M,
    dst: &mut Buf,
    max_len: usize,
) -> R<StrRef> {
    let s = str_pool.next_with_max(max_len).map_err(map_kit_err)?;
    dst.push_str(m, s)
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
            w.write_bits((d.month - 1) as u64, 4)
        }
        3 => {
            w.write_bits(2, 2)?;
            w.write_bits(d.year_off as u64, 8)?;
            w.write_bits((d.month - 1) as u64, 4)?;
            w.write_bits((d.day - 1) as u64, 5)
        }
        4 => {
            w.write_bits(3, 2)?;
            pool_push(str_pool, pool.slice_ref(d.raw))
        }
        _ => Err(malformed("cannot write empty date")),
    }
}

fn read_compact_date<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    pool: &mut Buf,
    str_pool: &mut StrPoolReader,
) -> R<CompactDate> {
    let tag = r.read_bits(2)?;
    match tag {
        0 => {
            let y = r.read_bits(8)? as u8;
            Ok(CompactDate { kind: 1, year_off: y, month: 0, day: 0, raw: StrRef::EMPTY })
        }
        1 => {
            let y = r.read_bits(8)? as u8;
            let mo = (r.read_bits(4)? as u8) + 1;
            if mo > 12 {
                return Err(malformed("invalid month in date"));
            }
            Ok(CompactDate { kind: 2, year_off: y, month: mo, day: 0, raw: StrRef::EMPTY })
        }
        2 => {
            let y = r.read_bits(8)? as u8;
            let mo = (r.read_bits(4)? as u8) + 1;
            let d = (r.read_bits(5)? as u8) + 1;
            if mo > 12 || d > days_in_month(1900 + y as u32, mo as u32) as u8 {
                return Err(malformed("invalid day in date"));
            }
            Ok(CompactDate { kind: 3, year_off: y, month: mo, day: d, raw: StrRef::EMPTY })
        }
        3 => {
            let raw = pool_next_ref(str_pool, m, pool, 64)?;
            let s = pool.slice_ref(raw);
            if s.len() < 4 {
                return Err(malformed("invalid raw date"));
            }
            // Validate it wouldn't have been encoded as compact kind 1..3
            let mut tmp = Buf::new(m, 64)?;
            let parsed = parse_compact_date(m, &mut tmp, s)?;
            if parsed.kind != 4 {
                return Err(malformed("non-canonical raw date"));
            }
            Ok(CompactDate { kind: 4, year_off: 0, month: 0, day: 0, raw })
        }
        _ => Err(malformed("bad date tag")),
    }
}

fn write_decimal(w: &mut BitWriter, d: Decimal) -> R<()> {
    let d = d.normalize();
    w.write_bit(d.neg)?;
    if d.scale < 3 {
        w.write_bits(d.scale as u64, 2)?;
    } else {
        w.write_bits(3, 2)?;
        w.write_bits((d.scale - 3) as u64, 3)?;
    }
    if d.mantissa < 128 {
        w.write_bits(0, 2)?;
        w.write_bits(d.mantissa, 7)
    } else if d.mantissa < 1024 {
        w.write_bits(1, 2)?;
        w.write_bits(d.mantissa, 10)
    } else if d.mantissa < 16384 {
        w.write_bits(2, 2)?;
        w.write_bits(d.mantissa, 14)
    } else {
        w.write_bits(3, 2)?;
        w.write_uleb(d.mantissa)
    }
}

fn read_decimal(r: &mut BitReader) -> R<Decimal> {
    let neg = r.read_bit()?;
    let sc_tag = r.read_bits(2)? as u8;
    let scale = if sc_tag < 3 {
        sc_tag
    } else {
        let ext = r.read_bits(3)? as u8;
        let sc = 3 + ext;
        if sc > 10 {
            return Err(malformed("decimal scale out of range"));
        }
        sc
    };
    let tier = r.read_bits(2)?;
    let mantissa = match tier {
        0 => r.read_bits(7)?,
        1 => {
            let v = r.read_bits(10)?;
            if v < 128 {
                return Err(malformed("non-canonical decimal tier"));
            }
            v
        }
        2 => {
            let v = r.read_bits(14)?;
            if v < 1024 {
                return Err(malformed("non-canonical decimal tier"));
            }
            v
        }
        3 => {
            let v = r.read_uleb()?;
            if v < 16384 {
                return Err(malformed("non-canonical decimal tier"));
            }
            v
        }
        _ => return Err(malformed("bad decimal tier")),
    };
    let d = Decimal { neg, scale, mantissa };
    if d.normalize() != d {
        return Err(malformed("non-canonical decimal"));
    }
    Ok(d)
}

fn write_quantity(
    w: &mut BitWriter,
    pool: &Buf,
    q: Quantity,
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    write_decimal(w, q.value)?;
    let unit = pool.slice_ref(q.unit);
    if let Some(uid) = lookup_ucum_unit(unit) {
        w.write_bits(uid as u64, 5)
    } else {
        w.write_bits(31, 5)?;
        pool_push(str_pool, unit)
    }
}

fn read_quantity<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    pool: &mut Buf,
    str_pool: &mut StrPoolReader,
) -> R<Quantity> {
    let value = read_decimal(r)?;
    let uid = r.read_bits(5)? as u8;
    let unit = if uid < 31 {
        let u = UCUM_UNITS.get(uid as usize).copied().ok_or(malformed("invalid unit id"))?;
        pool.push_str(m, u)?
    } else {
        let u = pool_next_ref(str_pool, m, pool, 64)?;
        if lookup_ucum_unit(pool.slice_ref(u)).is_some() {
            return Err(malformed("non-canonical raw unit"));
        }
        u
    };
    Ok(Quantity { present: true, value, unit })
}

#[inline(never)]
fn write_cc(
    w: &mut BitWriter,
    model: &Model,
    cc: CodeableConcept,
    domain: Domain,
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    if cc.coding_len == 1 {
        let c = model.codings.get(cc.coding_start as usize);
        if c.has_system && c.has_code {
            let sys = model.pool.slice_ref(c.system);
            let code = model.pool.slice_ref(c.code);
            if let Some(gid) = lookup_concept(sys, code) {
                let is_canon_disp = !c.has_display
                    || display_equals_canonical(gid, model.pool.slice_ref(c.display));
                if is_canon_disp && !cc.has_text {
                    if let Some(local) = domain.gid_to_local(gid) {
                        // Tag 0: Primary subset hit!
                        w.write_bit(false)?;
                        return w.write_bits(local as u64, domain.bits());
                    }
                }
                // Tag 10: Global embedded table hit (with optional custom display / text)
                w.write_bits(0b10, 2)?;
                w.write_bits(gid as u64, 14)?;
                w.write_bit(!is_canon_disp)?;
                if !is_canon_disp {
                    pool_push(str_pool, model.pool.slice_ref(c.display))?;
                }
                w.write_bit(cc.has_text)?;
                if cc.has_text {
                    pool_push(str_pool, model.pool.slice_ref(cc.text))?;
                }
                return Ok(());
            }
        }
    }

    if cc.coding_len == 0 && cc.has_text {
        // Tag 110: Text-only CodeableConcept
        w.write_bits(0b110, 3)?;
        return pool_push(str_pool, model.pool.slice_ref(cc.text));
    }

    // Tag 111: General escape CodeableConcept (1..=8 codings + optional text)
    if cc.coding_len == 0 || cc.coding_len as usize > MAX_CODINGS {
        return Err(malformed("invalid coding count"));
    }
    w.write_bits(0b111, 3)?;
    w.write_bits((cc.coding_len - 1) as u64, 3)?;
    for i in 0..(cc.coding_len as usize) {
        let c = model.codings.get(cc.coding_start as usize + i);
        w.write_bit(c.has_system)?;
        if c.has_system {
            let sys = model.pool.slice_ref(c.system);
            if let Some(sid) = lookup_system_uri(sys) {
                w.write_bits(sid as u64, 4)?;
            } else {
                w.write_bits(15, 4)?;
                pool_push(str_pool, sys)?;
            }
        }
        w.write_bit(c.has_code)?;
        if c.has_code {
            pool_push(str_pool, model.pool.slice_ref(c.code))?;
        }
        w.write_bit(c.has_display)?;
        if c.has_display {
            pool_push(str_pool, model.pool.slice_ref(c.display))?;
        }
    }
    w.write_bit(cc.has_text)?;
    if cc.has_text {
        pool_push(str_pool, model.pool.slice_ref(cc.text))?;
    }
    Ok(())
}

fn push_hydrated_gid<M: Mem>(
    m: &mut M,
    model: &mut Model,
    gid: u16,
    custom_disp: Option<StrRef>,
    text: Option<StrRef>,
) -> R<CodeableConcept> {
    let sid = gid_system(gid).ok_or(malformed("concept id out of range"))?;
    let sys_bytes = system_uri_bytes(sid).ok_or(malformed("invalid system id"))?;
    let sys_ref = model.pool.push_str(m, sys_bytes)?;

    let code_off = model.pool.n as u32;
    write_gid_code(m, &mut model.pool, gid)?;
    let code_ref = StrRef { off: code_off, len: (model.pool.n as u32) - code_off };

    let disp_ref = match custom_disp {
        Some(d) => d,
        None => {
            let d_off = model.pool.n as u32;
            write_gid_display(m, &mut model.pool, gid)?;
            StrRef { off: d_off, len: (model.pool.n as u32) - d_off }
        }
    };

    let start = model.codings.n as u32;
    model.codings.push(
        m,
        Coding {
            has_system: true,
            system: sys_ref,
            has_code: true,
            code: code_ref,
            has_display: true,
            display: disp_ref,
        },
    )?;
    Ok(CodeableConcept {
        coding_start: start,
        coding_len: 1,
        has_text: text.is_some(),
        text: text.unwrap_or(StrRef::EMPTY),
    })
}

#[inline(never)]
fn read_cc<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    model: &mut Model,
    domain: Domain,
    str_pool: &mut StrPoolReader,
) -> R<CodeableConcept> {
    let t0 = r.read_bit()?;
    if !t0 {
        // Tag 0: Primary subset hit
        let local = r.read_bits(domain.bits())? as u16;
        let gid = domain.local_to_gid(local).ok_or(malformed("subset index out of range"))?;
        return push_hydrated_gid(m, model, gid, None, None);
    }
    let t1 = r.read_bit()?;
    if !t1 {
        // Tag 10: Global embedded table hit
        let gid = r.read_bits(14)? as u16;
        if gid as usize >= TOTAL_CONCEPTS {
            return Err(malformed("global concept id out of range"));
        }
        let has_custom = r.read_bit()?;
        let custom_disp = if has_custom {
            Some(pool_next_ref(str_pool, m, &mut model.pool, MAX_STR_LEN)?)
        } else {
            None
        };
        let has_text = r.read_bit()?;
        let text = if has_text {
            Some(pool_next_ref(str_pool, m, &mut model.pool, MAX_STR_LEN)?)
        } else {
            None
        };
        return push_hydrated_gid(m, model, gid, custom_disp, text);
    }
    let t2 = r.read_bit()?;
    if !t2 {
        // Tag 110: Text-only CodeableConcept
        let text = pool_next_ref(str_pool, m, &mut model.pool, MAX_STR_LEN)?;
        return Ok(CodeableConcept {
            coding_start: model.codings.n as u32,
            coding_len: 0,
            has_text: true,
            text,
        });
    }
    // Tag 111: General escape CodeableConcept
    let cnt = (r.read_bits(3)? as usize) + 1;
    let start = model.codings.n as u32;
    for _ in 0..cnt {
        let mut c = Coding::default();
        c.has_system = r.read_bit()?;
        if c.has_system {
            let sid = r.read_bits(4)? as u8;
            if sid < 15 {
                let u = system_uri_bytes(sid).ok_or(malformed("invalid system uri id"))?;
                c.system = model.pool.push_str(m, u)?;
            } else {
                c.system = pool_next_ref(str_pool, m, &mut model.pool, MAX_STR_LEN)?;
            }
        }
        c.has_code = r.read_bit()?;
        if c.has_code {
            c.code = pool_next_ref(str_pool, m, &mut model.pool, MAX_STR_LEN)?;
        }
        c.has_display = r.read_bit()?;
        if c.has_display {
            c.display = pool_next_ref(str_pool, m, &mut model.pool, MAX_STR_LEN)?;
        }
        if !c.has_system && !c.has_code && !c.has_display {
            return Err(malformed("empty escape Coding"));
        }
        model.codings.push(m, c)?;
    }
    let has_text = r.read_bit()?;
    let text = if has_text {
        pool_next_ref(str_pool, m, &mut model.pool, MAX_STR_LEN)?
    } else {
        StrRef::EMPTY
    };
    Ok(CodeableConcept {
        coding_start: start,
        coding_len: cnt as u16,
        has_text,
        text,
    })
}

fn write_opt_date(
    w: &mut BitWriter,
    pool: &Buf,
    d: CompactDate,
    prev: Option<CompactDate>,
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    let has = d.kind != 0;
    w.write_bit(has)?;
    if has {
        if let Some(pd) = prev {
            let same = eq_date(pool, d, pd);
            w.write_bit(same)?;
            if !same {
                write_compact_date(w, pool, d, str_pool)?;
            }
        } else {
            write_compact_date(w, pool, d, str_pool)?;
        }
    }
    Ok(())
}

fn read_opt_date<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    pool: &mut Buf,
    prev: Option<CompactDate>,
    str_pool: &mut StrPoolReader,
) -> R<CompactDate> {
    let has = r.read_bit()?;
    if !has {
        return Ok(CompactDate::default());
    }
    if let Some(pd) = prev {
        if r.read_bit()? {
            return Ok(pd);
        }
    }
    read_compact_date(r, m, pool, str_pool)
}

fn write_req_date(
    w: &mut BitWriter,
    pool: &Buf,
    d: CompactDate,
    prev: Option<CompactDate>,
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    if let Some(pd) = prev {
        let same = eq_date(pool, d, pd);
        w.write_bit(same)?;
        if !same {
            write_compact_date(w, pool, d, str_pool)?;
        }
    } else {
        write_compact_date(w, pool, d, str_pool)?;
    }
    Ok(())
}

fn read_req_date<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    pool: &mut Buf,
    prev: Option<CompactDate>,
    str_pool: &mut StrPoolReader,
) -> R<CompactDate> {
    if let Some(pd) = prev {
        if r.read_bit()? {
            return Ok(pd);
        }
    }
    read_compact_date(r, m, pool, str_pool)
}

fn eq_cc(model: &Model, a: CodeableConcept, b: CodeableConcept) -> bool {
    if a.coding_len != b.coding_len || a.has_text != b.has_text {
        return false;
    }
    if a.has_text && model.pool.slice_ref(a.text) != model.pool.slice_ref(b.text) {
        return false;
    }
    for i in 0..(a.coding_len as usize) {
        let ca = model.codings.get(a.coding_start as usize + i);
        let cb = model.codings.get(b.coding_start as usize + i);
        if ca.has_system != cb.has_system
            || ca.has_code != cb.has_code
            || ca.has_display != cb.has_display
        {
            return false;
        }
        if ca.has_system && model.pool.slice_ref(ca.system) != model.pool.slice_ref(cb.system) {
            return false;
        }
        if ca.has_code && model.pool.slice_ref(ca.code) != model.pool.slice_ref(cb.code) {
            return false;
        }
        if ca.has_display && model.pool.slice_ref(ca.display) != model.pool.slice_ref(cb.display) {
            return false;
        }
    }
    true
}

pub fn encode_model<M: Mem>(m: &mut M, model: &Model) -> R<&'static [u8]> {
    let pool_buf = alloc::<M, u8>(m, MAX_STRPOOL_BYTES)?;
    let pool_scratch = alloc::<M, u8>(m, POOL_PROFILE.encode_scratch_bytes(MAX_STRPOOL_BYTES))?;
    let mut str_pool = StrPoolWriter::new(pool_buf);
    let mut w = BitWriter::new(m, MAX_CARD_BYTES)?;

    // Header byte: 4-bit version + first 4 presence flags
    let hdr = (WIRE_VERSION << 4)
        | if model.custodian.present { 0x08 } else { 0 }
        | if model.patient.has_identifier { 0x04 } else { 0 }
        | if model.author.has_country { 0x02 } else { 0 }
        | if model.problems.n > 0 { 0x01 } else { 0 };

    // Remaining 6 section presence flags in structured bit-stream
    w.write_bit(model.allergies.n > 0)?;
    w.write_bit(model.medications.n > 0)?;
    w.write_bit(model.immunizations.n > 0)?;
    w.write_bit(model.procedures.n > 0)?;
    w.write_bit(model.results.n > 0)?;
    w.write_bit(model.devices.n > 0)?;

    // Composition date
    write_compact_date(&mut w, &model.pool, model.date, &mut str_pool)?;

    // Patient
    pool_push(&mut str_pool, model.pool.slice_ref(model.patient.family))?;
    w.write_bits(model.patient.given_len as u64, 4)?;
    for i in 0..(model.patient.given_len as usize) {
        let g = model.givens.get(model.patient.given_start as usize + i);
        pool_push(&mut str_pool, model.pool.slice_ref(g))?;
    }
    write_compact_date(&mut w, &model.pool, model.patient.birth_date, &mut str_pool)?;
    w.write_bits(model.patient.gender as u64, 2)?;
    if model.patient.has_identifier {
        pool_push(&mut str_pool, model.pool.slice_ref(model.patient.identifier))?;
    }

    // Author & optional Custodian
    pool_push(&mut str_pool, model.pool.slice_ref(model.author.name))?;
    if model.author.has_country {
        pool_push(&mut str_pool, model.pool.slice_ref(model.author.country))?;
    }
    if model.custodian.present {
        pool_push(&mut str_pool, model.pool.slice_ref(model.custodian.name))?;
        w.write_bit(model.custodian.has_country)?;
        if model.custodian.has_country {
            pool_push(&mut str_pool, model.pool.slice_ref(model.custodian.country))?;
        }
    }

    // Problems
    if model.problems.n > 0 {
        w.write_bits((model.problems.n - 1) as u64, 6)?;
        let mut prev_d: Option<CompactDate> = None;
        for i in 0..model.problems.n {
            let x = model.problems.get(i);
            write_cc(&mut w, model, x.code, Domain::Problems, &mut str_pool)?;
            let fast = x.clinical_status == 1 && x.verification_status == 1 && x.severity == 0;
            w.write_bit(fast)?;
            if !fast {
                w.write_bits(x.clinical_status as u64, 3)?;
                w.write_bits(x.verification_status as u64, 2)?;
                w.write_bits(x.severity as u64, 2)?;
            }
            write_opt_date(&mut w, &model.pool, x.onset, prev_d, &mut str_pool)?;
            if x.onset.kind != 0 {
                prev_d = Some(x.onset);
            }
        }
    }

    // Allergies
    if model.allergies.n > 0 {
        w.write_bits((model.allergies.n - 1) as u64, 6)?;
        let mut prev_d: Option<CompactDate> = None;
        for i in 0..model.allergies.n {
            let x = model.allergies.get(i);
            write_cc(&mut w, model, x.code, Domain::Allergens, &mut str_pool)?;
            w.write_bit(x.clinical_status == 1)?;
            if x.clinical_status != 1 {
                w.write_bits(x.clinical_status as u64, 2)?;
            }
            w.write_bits(x.category as u64, 3)?;
            w.write_bits(x.criticality as u64, 2)?;
            w.write_bit(x.has_reaction)?;
            if x.has_reaction {
                write_cc(&mut w, model, x.reaction, Domain::Reactions, &mut str_pool)?;
            }
            w.write_bits(x.severity as u64, 2)?;
            write_opt_date(&mut w, &model.pool, x.onset, prev_d, &mut str_pool)?;
            if x.onset.kind != 0 {
                prev_d = Some(x.onset);
            }
        }
    }

    // Medications
    if model.medications.n > 0 {
        w.write_bits((model.medications.n - 1) as u64, 6)?;
        let mut prev_d: Option<CompactDate> = None;
        let mut prev_route: Option<CodeableConcept> = None;
        let mut prev_form: Option<CodeableConcept> = None;
        for i in 0..model.medications.n {
            let x = model.medications.get(i);
            write_cc(&mut w, model, x.code, Domain::Meds, &mut str_pool)?;
            w.write_bit(x.status == 1)?;
            if x.status != 1 {
                w.write_bits(x.status as u64, 3)?;
            }
            w.write_bit(x.dose.present)?;
            if x.dose.present {
                write_quantity(&mut w, &model.pool, x.dose, &mut str_pool)?;
            }
            w.write_bit(x.has_route)?;
            if x.has_route {
                if let Some(pr) = prev_route {
                    let same = eq_cc(model, x.route, pr);
                    w.write_bit(same)?;
                    if !same {
                        write_cc(&mut w, model, x.route, Domain::Route, &mut str_pool)?;
                    }
                } else {
                    write_cc(&mut w, model, x.route, Domain::Route, &mut str_pool)?;
                }
                prev_route = Some(x.route);
            }
            w.write_bit(x.has_dose_form)?;
            if x.has_dose_form {
                if let Some(pf) = prev_form {
                    let same = eq_cc(model, x.dose_form, pf);
                    w.write_bit(same)?;
                    if !same {
                        write_cc(&mut w, model, x.dose_form, Domain::DoseForm, &mut str_pool)?;
                    }
                } else {
                    write_cc(&mut w, model, x.dose_form, Domain::DoseForm, &mut str_pool)?;
                }
                prev_form = Some(x.dose_form);
            }
            w.write_bit(x.has_frequency)?;
            if x.has_frequency {
                let f = model.pool.slice_ref(x.frequency);
                if let Some(fid) = lookup_frequency(f) {
                    w.write_bits(fid as u64, 4)?;
                } else {
                    w.write_bits(15, 4)?;
                    pool_push(&mut str_pool, f)?;
                }
            }
            write_opt_date(&mut w, &model.pool, x.start, prev_d, &mut str_pool)?;
            if x.start.kind != 0 {
                prev_d = Some(x.start);
            }
            w.write_bit(x.has_note)?;
            if x.has_note {
                pool_push(&mut str_pool, model.pool.slice_ref(x.note))?;
            }
        }
    }

    // Immunizations
    if model.immunizations.n > 0 {
        w.write_bits((model.immunizations.n - 1) as u64, 6)?;
        let mut prev_d: Option<CompactDate> = None;
        for i in 0..model.immunizations.n {
            let x = model.immunizations.get(i);
            write_cc(&mut w, model, x.vaccine, Domain::Vaccines, &mut str_pool)?;
            write_req_date(&mut w, &model.pool, x.date, prev_d, &mut str_pool)?;
            prev_d = Some(x.date);
            w.write_bit(x.status == 1)?;
            if x.status != 1 {
                w.write_bits(x.status as u64, 2)?;
            }
            w.write_bit(x.has_lot)?;
            if x.has_lot {
                pool_push(&mut str_pool, model.pool.slice_ref(x.lot_number))?;
            }
        }
    }

    // Procedures
    if model.procedures.n > 0 {
        w.write_bits((model.procedures.n - 1) as u64, 6)?;
        let mut prev_d: Option<CompactDate> = None;
        for i in 0..model.procedures.n {
            let x = model.procedures.get(i);
            write_cc(&mut w, model, x.code, Domain::Procedures, &mut str_pool)?;
            write_req_date(&mut w, &model.pool, x.date, prev_d, &mut str_pool)?;
            prev_d = Some(x.date);
            w.write_bit(x.status == 1)?;
            if x.status != 1 {
                w.write_bits(x.status as u64, 2)?;
            }
        }
    }

    // Results
    if model.results.n > 0 {
        w.write_bits((model.results.n - 1) as u64, 7)?;
        let mut prev_d: Option<CompactDate> = None;
        for i in 0..model.results.n {
            let x = model.results.get(i);
            write_cc(&mut w, model, x.code, Domain::ResultCode, &mut str_pool)?;
            write_req_date(&mut w, &model.pool, x.date, prev_d, &mut str_pool)?;
            prev_d = Some(x.date);
            w.write_bits(x.val_kind as u64, 2)?;
            match x.val_kind {
                1 => write_quantity(&mut w, &model.pool, x.val_qty, &mut str_pool)?,
                2 => write_cc(&mut w, model, x.val_cc, Domain::ResultVal, &mut str_pool)?,
                3 => pool_push(&mut str_pool, model.pool.slice_ref(x.val_str))?,
                _ => {}
            }
            w.write_bits(x.interpretation as u64, 3)?;
        }
    }

    // Devices
    if model.devices.n > 0 {
        w.write_bits((model.devices.n - 1) as u64, 5)?;
        let mut prev_d: Option<CompactDate> = None;
        for i in 0..model.devices.n {
            let x = model.devices.get(i);
            write_cc(&mut w, model, x.code, Domain::Devices, &mut str_pool)?;
            w.write_bits(x.status as u64, 2)?;
            write_opt_date(&mut w, &model.pool, x.start, prev_d, &mut str_pool)?;
            if x.start.kind != 0 {
                prev_d = Some(x.start);
            }
        }
    }

    let structured = w.finish();
    let cap = 1usize
        .saturating_add(11)
        .saturating_add(str_pool.len())
        .saturating_add(structured.len());
    let dst = alloc::<M, u8>(m, cap)?;
    let n = write_versioned_pooled_into(
        dst,
        hdr,
        &str_pool,
        structured,
        POOL_PROFILE,
        pool_scratch,
    )
    .map_err(map_kit_err)?;
    let out = dst.get(..n).unwrap_or(&[]);
    if out.len() > MAX_CARD_BYTES {
        return Err(limit("encoded card exceeds 4096 bytes"));
    }
    Ok(out)
}

pub fn decode_model<M: Mem>(m: &mut M, input: &[u8]) -> R<Model> {
    if input.is_empty() {
        return Err(malformed("empty card"));
    }
    if input.len() > MAX_CARD_BYTES {
        return Err(limit("card exceeds 4096 bytes"));
    }

    let hdr = at(input, 0);
    let ver = hdr >> 4;
    if ver != WIRE_VERSION {
        return Err(unsupported("unsupported ips-summary format version"));
    }
    let has_custodian = (hdr & 0x08) != 0;
    let has_patient_id = (hdr & 0x04) != 0;
    let has_author_country = (hdr & 0x02) != 0;
    let has_problems = (hdr & 0x01) != 0;

    let pool_out = alloc::<M, u8>(m, MAX_STRPOOL_BYTES)?;
    let pool_scratch = alloc::<M, u8>(m, POOL_PROFILE.decode_scratch_bytes())?;
    let (mut str_pool, structured) = read_pool_section(
        input.get(1..).unwrap_or(&[]),
        POOL_PROFILE,
        pool_out,
        pool_scratch,
    )
    .map_err(map_kit_err)?;

    let mut r = BitReader::new(structured);
    let mut model = Model::new(m)?;

    let has_allergies = r.read_bit()?;
    let has_medications = r.read_bit()?;
    let has_immunizations = r.read_bit()?;
    let has_procedures = r.read_bit()?;
    let has_results = r.read_bit()?;
    let has_devices = r.read_bit()?;

    model.date = read_compact_date(&mut r, m, &mut model.pool, &mut str_pool)?;

    // Patient
    model.patient.family = pool_next_ref(&mut str_pool, m, &mut model.pool, MAX_STR_LEN)?;
    let glen = r.read_bits(4)? as usize;
    if glen > MAX_GIVEN {
        return Err(malformed("too many given names"));
    }
    model.patient.given_start = model.givens.n as u32;
    model.patient.given_len = glen as u16;
    for _ in 0..glen {
        let g = pool_next_ref(&mut str_pool, m, &mut model.pool, MAX_STR_LEN)?;
        model.givens.push(m, g)?;
    }
    model.patient.birth_date = read_compact_date(&mut r, m, &mut model.pool, &mut str_pool)?;
    model.patient.gender = r.read_bits(2)? as u8;
    model.patient.has_identifier = has_patient_id;
    if has_patient_id {
        model.patient.identifier = pool_next_ref(&mut str_pool, m, &mut model.pool, MAX_STR_LEN)?;
    }

    // Author
    model.author.present = true;
    model.author.name = pool_next_ref(&mut str_pool, m, &mut model.pool, MAX_STR_LEN)?;
    if model.author.name.is_empty() {
        return Err(malformed("empty author name"));
    }
    model.author.has_country = has_author_country;
    if has_author_country {
        model.author.country = pool_next_ref(&mut str_pool, m, &mut model.pool, 64)?;
    }

    // Custodian
    if has_custodian {
        model.custodian.present = true;
        model.custodian.name = pool_next_ref(&mut str_pool, m, &mut model.pool, MAX_STR_LEN)?;
        if model.custodian.name.is_empty() {
            return Err(malformed("empty custodian name"));
        }
        model.custodian.has_country = r.read_bit()?;
        if model.custodian.has_country {
            model.custodian.country = pool_next_ref(&mut str_pool, m, &mut model.pool, 64)?;
        }
    }

    // Problems
    if has_problems {
        let cnt = (r.read_bits(6)? as usize) + 1;
        let mut prev_d: Option<CompactDate> = None;
        for _ in 0..cnt {
            let mut x = Problem::default();
            x.code = read_cc(&mut r, m, &mut model, Domain::Problems, &mut str_pool)?;
            if r.read_bit()? {
                x.clinical_status = 1;
                x.verification_status = 1;
                x.severity = 0;
            } else {
                x.clinical_status = r.read_bits(3)? as u8;
                if x.clinical_status > 4 {
                    return Err(malformed("invalid problem clinicalStatus"));
                }
                x.verification_status = r.read_bits(2)? as u8;
                x.severity = r.read_bits(2)? as u8;
            }
            x.onset = read_opt_date(&mut r, m, &mut model.pool, prev_d, &mut str_pool)?;
            if x.onset.kind != 0 {
                prev_d = Some(x.onset);
            }
            model.problems.push(m, x)?;
        }
    }

    // Allergies
    if has_allergies {
        let cnt = (r.read_bits(6)? as usize) + 1;
        let mut prev_d: Option<CompactDate> = None;
        for _ in 0..cnt {
            let mut x = Allergy::default();
            x.code = read_cc(&mut r, m, &mut model, Domain::Allergens, &mut str_pool)?;
            x.clinical_status = if r.read_bit()? { 1 } else { r.read_bits(2)? as u8 };
            x.category = r.read_bits(3)? as u8;
            if x.category > 4 {
                return Err(malformed("invalid allergy category"));
            }
            x.criticality = r.read_bits(2)? as u8;
            x.has_reaction = r.read_bit()?;
            if x.has_reaction {
                x.reaction = read_cc(&mut r, m, &mut model, Domain::Reactions, &mut str_pool)?;
            }
            x.severity = r.read_bits(2)? as u8;
            x.onset = read_opt_date(&mut r, m, &mut model.pool, prev_d, &mut str_pool)?;
            if x.onset.kind != 0 {
                prev_d = Some(x.onset);
            }
            model.allergies.push(m, x)?;
        }
    }

    // Medications
    if has_medications {
        let cnt = (r.read_bits(6)? as usize) + 1;
        let mut prev_d: Option<CompactDate> = None;
        let mut prev_route: Option<CodeableConcept> = None;
        let mut prev_form: Option<CodeableConcept> = None;
        for _ in 0..cnt {
            let mut x = Medication::default();
            x.code = read_cc(&mut r, m, &mut model, Domain::Meds, &mut str_pool)?;
            x.status = if r.read_bit()? {
                1
            } else {
                let st = r.read_bits(3)? as u8;
                if st > 4 {
                    return Err(malformed("invalid medication status"));
                }
                st
            };
            if r.read_bit()? {
                x.dose = read_quantity(&mut r, m, &mut model.pool, &mut str_pool)?;
            }
            x.has_route = r.read_bit()?;
            if x.has_route {
                if let Some(pr) = prev_route {
                    if r.read_bit()? {
                        x.route = pr;
                    } else {
                        x.route = read_cc(&mut r, m, &mut model, Domain::Route, &mut str_pool)?;
                    }
                } else {
                    x.route = read_cc(&mut r, m, &mut model, Domain::Route, &mut str_pool)?;
                }
                prev_route = Some(x.route);
            }
            x.has_dose_form = r.read_bit()?;
            if x.has_dose_form {
                if let Some(pf) = prev_form {
                    if r.read_bit()? {
                        x.dose_form = pf;
                    } else {
                        x.dose_form =
                            read_cc(&mut r, m, &mut model, Domain::DoseForm, &mut str_pool)?;
                    }
                } else {
                    x.dose_form = read_cc(&mut r, m, &mut model, Domain::DoseForm, &mut str_pool)?;
                }
                prev_form = Some(x.dose_form);
            }
            x.has_frequency = r.read_bit()?;
            if x.has_frequency {
                let fid = r.read_bits(4)? as u8;
                if fid < 15 {
                    let f = FREQUENCIES
                        .get(fid as usize)
                        .copied()
                        .ok_or(malformed("invalid freq id"))?;
                    x.frequency = model.pool.push_str(m, f)?;
                } else {
                    x.frequency = pool_next_ref(&mut str_pool, m, &mut model.pool, MAX_STR_LEN)?;
                }
            }
            x.start = read_opt_date(&mut r, m, &mut model.pool, prev_d, &mut str_pool)?;
            if x.start.kind != 0 {
                prev_d = Some(x.start);
            }
            x.has_note = r.read_bit()?;
            if x.has_note {
                x.note = pool_next_ref(&mut str_pool, m, &mut model.pool, MAX_STR_LEN)?;
            }
            model.medications.push(m, x)?;
        }
    }

    // Immunizations
    if has_immunizations {
        let cnt = (r.read_bits(6)? as usize) + 1;
        let mut prev_d: Option<CompactDate> = None;
        for _ in 0..cnt {
            let mut x = Immunization::default();
            x.vaccine = read_cc(&mut r, m, &mut model, Domain::Vaccines, &mut str_pool)?;
            x.date = read_req_date(&mut r, m, &mut model.pool, prev_d, &mut str_pool)?;
            prev_d = Some(x.date);
            x.status = if r.read_bit()? {
                1
            } else {
                let st = r.read_bits(2)? as u8;
                if st > 2 {
                    return Err(malformed("invalid immunization status"));
                }
                st
            };
            x.has_lot = r.read_bit()?;
            if x.has_lot {
                x.lot_number = pool_next_ref(&mut str_pool, m, &mut model.pool, 128)?;
            }
            model.immunizations.push(m, x)?;
        }
    }

    // Procedures
    if has_procedures {
        let cnt = (r.read_bits(6)? as usize) + 1;
        let mut prev_d: Option<CompactDate> = None;
        for _ in 0..cnt {
            let mut x = Procedure::default();
            x.code = read_cc(&mut r, m, &mut model, Domain::Procedures, &mut str_pool)?;
            x.date = read_req_date(&mut r, m, &mut model.pool, prev_d, &mut str_pool)?;
            prev_d = Some(x.date);
            x.status = if r.read_bit()? {
                1
            } else {
                let st = r.read_bits(2)? as u8;
                if st > 2 {
                    return Err(malformed("invalid procedure status"));
                }
                st
            };
            model.procedures.push(m, x)?;
        }
    }

    // Results
    if has_results {
        let cnt = (r.read_bits(7)? as usize) + 1;
        let mut prev_d: Option<CompactDate> = None;
        for _ in 0..cnt {
            let mut x = LabResult::default();
            x.code = read_cc(&mut r, m, &mut model, Domain::ResultCode, &mut str_pool)?;
            x.date = read_req_date(&mut r, m, &mut model.pool, prev_d, &mut str_pool)?;
            prev_d = Some(x.date);
            x.val_kind = r.read_bits(2)? as u8;
            match x.val_kind {
                0 => {}
                1 => x.val_qty = read_quantity(&mut r, m, &mut model.pool, &mut str_pool)?,
                2 => x.val_cc = read_cc(&mut r, m, &mut model, Domain::ResultVal, &mut str_pool)?,
                3 => x.val_str = pool_next_ref(&mut str_pool, m, &mut model.pool, MAX_STR_LEN)?,
                _ => return Err(malformed("invalid result value kind")),
            }
            x.interpretation = r.read_bits(3)? as u8;
            if x.interpretation > 6 {
                return Err(malformed("invalid result interpretation"));
            }
            model.results.push(m, x)?;
        }
    }

    // Devices
    if has_devices {
        let cnt = (r.read_bits(5)? as usize) + 1;
        let mut prev_d: Option<CompactDate> = None;
        for _ in 0..cnt {
            let mut x = MedicalDevice::default();
            x.code = read_cc(&mut r, m, &mut model, Domain::Devices, &mut str_pool)?;
            x.status = r.read_bits(2)? as u8;
            if x.status > 2 {
                return Err(malformed("invalid device status"));
            }
            x.start = read_opt_date(&mut r, m, &mut model.pool, prev_d, &mut str_pool)?;
            if x.start.kind != 0 {
                prev_d = Some(x.start);
            }
            model.devices.push(m, x)?;
        }
    }

    str_pool.finish().map_err(map_kit_err)?;
    r.finish()?;
    Ok(model)
}
