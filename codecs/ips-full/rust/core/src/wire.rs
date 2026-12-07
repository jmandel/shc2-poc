//! Compact bit-level wire encoder/decoder for `ips-full` backed by the 732k-concept `TPK1` pack
//! and `shc2-codec-kit::strpool` (`PoolProfile::Deflate32k`).
//!
//! Wire layout: `[header byte][strpool section][structured bit-stream]`
//! - Header byte: `version (4b) | has_clinical (1b) | has_shlink (1b) | reserved (2b)`
//! - `strpool` section: byte-aligned compressed sequential `\0`-terminated UTF-8 string pool
//! - Structured bit-stream: compact terminology ordinals, enums, dates, decimals, raw 32B SHLink key

use crate::json::validate_obs;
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
const MAX_STRPOOL_BYTES: usize = 32_768;
const DEFAULT_AD_POLICY_TEXT: &[u8] = b"Advance directive on file";

const CONSENT_ACTION_SYS: &[u8] = b"http://terminology.hl7.org/CodeSystem/consentaction";
const CONSENT_ACTIONS: &[(&[u8], &[u8])] = &[
    (b"collect", b"Collect"),
    (b"access", b"Access"),
    (b"use", b"Use"),
    (b"disclose", b"Disclose"),
    (b"correct", b"Access and Correct"),
];

const CONSENT_CAT_SYS: &[u8] = b"http://terminology.hl7.org/CodeSystem/consentcategorycodes";
const CONSENT_CATS: &[(&[u8], &[u8])] = &[
    (b"acd", b"Advance Directive"),
    (b"dnr", b"Do Not Resuscitate"),
    (b"emrgonly", b"Emergency Only"),
    (b"hcd", b"Health Care Directive"),
    (b"npp", b"Notice of Privacy Practices"),
    (b"polst", b"POLST"),
    (b"adr", b"Advance Care Directive"),
    (b"rsdid", b"De-identified Information Access"),
    (b"rsreid", b"Re-identifiable Information Access"),
    (b"research", b"Research Information Access"),
    (b"idscl", b"Information Disclosure"),
    (b"infa", b"Information Access"),
    (b"infd", b"Information Redisclosure"),
];

const ACT_REASON_SYS: &[u8] = b"http://terminology.hl7.org/CodeSystem/v3-ActReason";
const ACT_REASON_PURPOSES: &[(&[u8], &[u8])] = &[
    (b"TREAT", b"treatment"),
    (b"COC", b"coordination of care"),
    (b"ETREAT", b"Emergency Treatment"),
    (b"BTG", b"break the glass"),
    (b"ERTREAT", b"emergency room treatment"),
    (b"POPHLTH", b"population health"),
    (b"CAREMGT", b"care management"),
    (b"DONAT", b"donation"),
    (b"GOV", b"government"),
    (b"HACCRED", b"health accreditation"),
    (b"HCOMPL", b"health compliance"),
    (b"HDECD", b"decedent"),
    (b"HDIRECT", b"directory"),
    (b"HDM", b"healthcare delivery management"),
    (b"PATADMIN", b"patient administration"),
    (b"PATSFTY", b"patient safety"),
    (b"HMARKT", b"healthcare marketing"),
    (b"MLTRAINING", b"machine learning training"),
    (b"HOPERAT", b"healthcare operations"),
    (b"TREATDS", b"decision support assisted treatment decision"),
    (b"HTEST", b"test health data"),
    (b"PATRQT", b"patient requested"),
    (b"TRAIN", b"training"),
    (b"HRESCH", b"healthcare research"),
    (b"PUBHLTH", b"public health"),
    (b"HPAYMT", b"healthcare payment"),
    (b"CLINTRCH", b"clinical trial research"),
    (b"CLINTRCHNPC", b"clinical trial research without patient care"),
    (b"CLINTRCHPC", b"clinical trial research with patient care"),
    (b"CLINTRL", b"clinical trial"),
    (b"COVERAGE", b"coverage under policy or program"),
    (b"DISASTER", b"disaster"),
    (b"ENADMIN", b"entity administration"),
    (b"FAMRQT", b"family requested"),
    (b"FRAUD", b"fraud"),
    (b"HLEGAL", b"legal"),
    (b"HPRGRP", b"health program reporting"),
    (b"HQUALIMP", b"health quality improvement"),
    (b"HSYSADMIN", b"health system administration"),
    (b"LABELING", b"labeling"),
    (b"METAMGT", b"metadata management"),
    (b"PATRPT", b"patient reported"),
    (b"RECORDMGT", b"records management"),
    (b"REMITADV", b"remittance advice"),
    (b"SYSDEV", b"system development"),
    (b"THREAT", b"threat"),
    (b"WRKCOMP", b"workers compensation"),
];

const ACT_CODE_SYS: &[u8] = b"http://terminology.hl7.org/CodeSystem/v3-ActCode";
const CONSENT_POLICY_RULES: &[(&[u8], &[u8])] = &[
    (b"GDPRCD", b"GDPR Consent Directive"),
    (b"OPTIN", b"opt-in"),
    (b"OPTOUT", b"opt-out"),
    (b"OPTINR", b"opt-in with restrictions"),
    (b"OPTOUTR", b"opt-out with exceptions"),
    (b"HIPAAAUTH", b"HIPAA Authorization"),
    (b"HIPAANOPP", b"HIPAA Notice of Privacy Practices"),
    (b"HIPAAPSY", b"HIPAA Psychotherapy Notes"),
    (b"HIPAAROA", b"HIPAA Right of Access"),
    (b"HIPAASelfPay", b"HIPAA Self-Pay Restriction"),
    (b"INFA", b"information access"),
    (b"INFAO", b"access only"),
    (b"INFASO", b"access and save only"),
    (b"IRDSCL", b"information redisclosure"),
    (b"RESEARCH", b"research information access"),
    (b"RSDID", b"de-identified information access"),
];

fn lookup_static_coding(
    pool: &Buf,
    c: Coding,
    expected_sys: &[u8],
    table: &[(&[u8], &[u8])],
) -> Option<usize> {
    if !c.has_system || !c.has_code || pool.slice_ref(c.system) != expected_sys {
        return None;
    }
    let code = pool.slice_ref(c.code);
    for (idx, &(tc, td)) in table.iter().enumerate() {
        if code == tc {
            if !c.has_display || pool.slice_ref(c.display) == td {
                return Some(idx);
            }
            return None;
        }
    }
    None
}

fn lookup_static_cc(
    model: &Model,
    cc: CodeableConcept,
    expected_sys: &[u8],
    table: &[(&[u8], &[u8])],
) -> Option<usize> {
    if cc.has_text || cc.coding_len != 1 {
        return None;
    }
    let c = model.codings.get(cc.coding_start as usize);
    lookup_static_coding(&model.pool, c, expected_sys, table)
}

fn push_static_coding<M: Mem>(
    m: &mut M,
    pool: &mut Buf,
    sys: &[u8],
    code: &[u8],
    disp: &[u8],
) -> R<Coding> {
    Ok(Coding {
        has_system: true,
        system: pool.push_str(m, sys)?,
        has_code: true,
        code: pool.push_str(m, code)?,
        has_display: true,
        display: pool.push_str(m, disp)?,
    })
}

fn coding_canonical_eq(
    tp: &TermPack,
    pool: &Buf,
    a: Coding,
    b: Coding,
    scratch: &mut [u8],
) -> bool {
    let la = try_lookup_coding(tp, pool, a, scratch);
    let lb = try_lookup_coding(tp, pool, b, scratch);
    match (la, lb) {
        (Some((ta, oa, ca)), Some((tb, ob, cb))) => {
            if ta != tb || oa != ob || ca != cb {
                return false;
            }
            if ca {
                pool.slice_ref(a.display) == pool.slice_ref(b.display)
            } else {
                true
            }
        }
        (None, None) => {
            a.has_system == b.has_system
                && a.has_code == b.has_code
                && a.has_display == b.has_display
                && (!a.has_system || pool.slice_ref(a.system) == pool.slice_ref(b.system))
                && (!a.has_code || pool.slice_ref(a.code) == pool.slice_ref(b.code))
                && (!a.has_display || pool.slice_ref(a.display) == pool.slice_ref(b.display))
        }
        _ => false,
    }
}

fn cc_canonical_eq(
    tp: &TermPack,
    model: &Model,
    a: CodeableConcept,
    b: CodeableConcept,
    scratch: &mut [u8],
) -> bool {
    if a.coding_len != b.coding_len || a.has_text != b.has_text {
        return false;
    }
    if a.has_text && model.pool.slice_ref(a.text) != model.pool.slice_ref(b.text) {
        return false;
    }
    for k in 0..(a.coding_len as usize) {
        let ca = model.codings.get(a.coding_start as usize + k);
        let cb = model.codings.get(b.coding_start as usize + k);
        if !coding_canonical_eq(tp, &model.pool, ca, cb, scratch) {
            return false;
        }
    }
    true
}

fn write_interp(
    w: &mut BitWriter,
    tp: &TermPack,
    model: &Model,
    interp: u8,
    interp_cc: CodeableConcept,
    scratch: &mut [u8],
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    let eff = if interp == 7 {
        try_fold_interpretation(model, interp_cc).unwrap_or(7)
    } else {
        interp
    };
    match eff {
        0 => w.write_bits(0b00, 2),
        1 => w.write_bits(0b01, 2),
        2 => w.write_bits(0b100, 3),
        3 => w.write_bits(0b101, 3),
        4 => w.write_bits(0b1100, 4),
        5 => w.write_bits(0b1101, 4),
        6 => w.write_bits(0b1110, 4),
        _ => {
            w.write_bits(0b1111, 4)?;
            write_cc(w, tp, model, interp_cc, scratch, str_pool)
        }
    }
}

fn read_interp<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    tp: &TermPack,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
    scratch: &mut [u8],
    str_pool: &mut StrPoolReader,
) -> R<(u8, CodeableConcept)> {
    if !r.read_bit()? {
        let tag = if r.read_bit()? { 1 } else { 0 };
        return Ok((tag, CodeableConcept::default()));
    }
    if !r.read_bit()? {
        let tag = if r.read_bit()? { 3 } else { 2 };
        return Ok((tag, CodeableConcept::default()));
    }
    match r.read_bits(2)? {
        0 => Ok((4, CodeableConcept::default())),
        1 => Ok((5, CodeableConcept::default())),
        2 => Ok((6, CodeableConcept::default())),
        _ => {
            let cc = read_cc(r, m, tp, pool, codings, scratch, str_pool)?;
            Ok((7, cc))
        }
    }
}

fn compact_date_eq(pool: &Buf, a: CompactDate, b: CompactDate) -> bool {
    if a.kind != b.kind {
        return false;
    }
    match a.kind {
        0 => true,
        1 => a.year_off == b.year_off,
        2 => a.year_off == b.year_off && a.month == b.month,
        3 => a.year_off == b.year_off && a.month == b.month && a.day == b.day,
        _ => pool.slice_ref(a.raw) == pool.slice_ref(b.raw),
    }
}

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

fn write_single_coding(
    w: &mut BitWriter,
    tp: &TermPack,
    pool: &Buf,
    c: Coding,
    scratch: &mut [u8],
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    if let Some((tid, ord, custom_disp)) = try_lookup_coding(tp, pool, c, scratch) {
        w.write_bit(false)?; // in-pack coding
        w.write_bits(tid as u64, 4)?;
        let nb = bits_for_count(tp.concept_count(tid));
        w.write_bits(ord as u64, nb)?;
        w.write_bit(custom_disp)?;
        if custom_disp {
            str_pool.push(pool.slice_ref(c.display))?;
        }
    } else {
        w.write_bit(true)?; // external inline coding
        w.write_bit(c.has_system)?;
        w.write_bit(c.has_code)?;
        w.write_bit(c.has_display)?;
        if c.has_system {
            str_pool.push(pool.slice_ref(c.system))?;
        }
        if c.has_code {
            str_pool.push(pool.slice_ref(c.code))?;
        }
        if c.has_display {
            str_pool.push(pool.slice_ref(c.display))?;
        }
    }
    Ok(())
}

fn read_single_coding<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    tp: &TermPack,
    pool: &mut Buf,
    scratch: &mut [u8],
    str_pool: &mut StrPoolReader,
) -> R<Coding> {
    if !r.read_bit()? {
        read_pack_coding(r, m, tp, pool, scratch, str_pool, true)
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
        Ok(Coding {
            has_system: has_sys,
            system,
            has_code,
            code,
            has_display: has_disp,
            display,
        })
    }
}

fn write_opt_note(
    w: &mut BitWriter,
    pool: &Buf,
    has_note: bool,
    note: StrRef,
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    w.write_bit(has_note)?;
    if has_note {
        str_pool.push(pool.slice_ref(note))?;
    }
    Ok(())
}

fn read_opt_note<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    pool: &mut Buf,
    str_pool: &mut StrPoolReader,
) -> R<(bool, StrRef)> {
    if r.read_bit()? {
        let s = str_pool.next_ref(m, pool, MAX_NOTE_LEN)?;
        if s.is_empty() {
            return Err(malformed("empty note.text"));
        }
        Ok((true, s))
    } else {
        Ok((false, StrRef::EMPTY))
    }
}

fn write_cc(
    w: &mut BitWriter,
    tp: &TermPack,
    model: &Model,
    cc: CodeableConcept,
    scratch: &mut [u8],
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    // Fast path (tag 0): single coding in TermPack, no text, official/omitted display -> 1.1-3.0 bytes!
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
        write_single_coding(w, tp, &model.pool, c, scratch, str_pool)?;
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
        let c = read_single_coding(r, m, tp, pool, scratch, str_pool)?;
        codings.push(m, c)?;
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
    if d.scale == 0 {
        w.write_bit(false)?;
    } else {
        w.write_bit(true)?;
        w.write_bits((d.scale - 1) as u64, 4)?;
    }
    w.write_uleb(d.mantissa)
}

fn read_decimal(r: &mut BitReader) -> R<Decimal> {
    let neg = r.read_bit()?;
    let scale = if r.read_bit()? {
        let s = (r.read_bits(4)? as u8) + 1;
        if s > 12 {
            return Err(malformed("decimal scale out of range"));
        }
        s
    } else {
        0
    };
    let mantissa = r.read_uleb()?;
    if mantissa == 0 && (neg || scale != 0) {
        return Err(malformed("non-canonical zero decimal"));
    }
    if scale > 0 && mantissa % 10 == 0 {
        return Err(malformed("non-canonical decimal trailing zero"));
    }
    Ok(Decimal { neg, scale, mantissa })
}

#[allow(clippy::too_many_arguments)]
fn write_quantity_with_prev(
    w: &mut BitWriter,
    tp: &TermPack,
    pool: &Buf,
    q: Quantity,
    prev_unit: Option<StrRef>,
    scratch: &mut [u8],
    str_pool: &mut StrPoolWriter,
    with_comparator: bool,
) -> R<()> {
    write_decimal(w, q.value)?;
    let u = pool.slice_ref(q.unit);
    let same_unit = if let Some(pu) = prev_unit {
        if u == pool.slice_ref(pu) {
            w.write_bit(true)?;
            true
        } else {
            w.write_bit(false)?;
            false
        }
    } else {
        false
    };
    if !same_unit {
        let mut packed = false;
        if let Ok(us) = core::str::from_utf8(u) {
            if let Some(ord) = tp.lookup_ordinal(TABLE_UCUM, us, scratch) {
                w.write_bit(false)?;
                let nb = bits_for_count(tp.concept_count(TABLE_UCUM));
                w.write_bits(ord as u64, nb)?;
                packed = true;
            }
        }
        if !packed {
            w.write_bit(true)?;
            str_pool.push(u)?;
        }
    }
    if with_comparator {
        if q.comparator > 0 {
            w.write_bit(true)?;
            w.write_bits((q.comparator - 1) as u64, 2)?;
        } else {
            w.write_bit(false)?;
        }
    }
    Ok(())
}

fn write_quantity(
    w: &mut BitWriter,
    tp: &TermPack,
    pool: &Buf,
    q: Quantity,
    scratch: &mut [u8],
    str_pool: &mut StrPoolWriter,
    with_comparator: bool,
) -> R<()> {
    write_quantity_with_prev(w, tp, pool, q, None, scratch, str_pool, with_comparator)
}

#[allow(clippy::too_many_arguments)]
fn read_quantity_with_prev<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    tp: &TermPack,
    pool: &mut Buf,
    prev_unit: Option<StrRef>,
    scratch: &mut [u8],
    str_pool: &mut StrPoolReader,
    with_comparator: bool,
) -> R<Quantity> {
    let value = read_decimal(r)?;
    let unit = if let Some(pu) = prev_unit {
        if r.read_bit()? {
            pu
        } else if !r.read_bit()? {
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
        }
    } else if !r.read_bit()? {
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
    let comparator = if with_comparator && r.read_bit()? {
        (r.read_bits(2)? as u8) + 1
    } else {
        0
    };
    Ok(Quantity { present: true, value, unit, comparator })
}

fn read_quantity<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    tp: &TermPack,
    pool: &mut Buf,
    scratch: &mut [u8],
    str_pool: &mut StrPoolReader,
    with_comparator: bool,
) -> R<Quantity> {
    read_quantity_with_prev(r, m, tp, pool, None, scratch, str_pool, with_comparator)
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

fn write_period(w: &mut BitWriter, pool: &Buf, p: Period, str_pool: &mut StrPoolWriter) -> R<()> {
    write_opt_date(w, pool, p.start, str_pool)?;
    write_opt_date(w, pool, p.end, str_pool)
}

fn read_period<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    pool: &mut Buf,
    str_pool: &mut StrPoolReader,
) -> R<Period> {
    let start = read_opt_date(r, m, pool, str_pool)?;
    let end = read_opt_date(r, m, pool, str_pool)?;
    let p = Period { start, end };
    if !p.is_present() {
        return Err(malformed("empty Period"));
    }
    Ok(p)
}

fn write_timing_choice(
    w: &mut BitWriter,
    pool: &Buf,
    t: TimingChoice,
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    w.write_bits(t.kind as u64, 2)?;
    match t.kind {
        1 => write_compact_date(w, pool, t.dt, str_pool),
        2 => write_period(w, pool, t.period, str_pool),
        _ => Ok(()),
    }
}

fn read_timing_choice<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    pool: &mut Buf,
    str_pool: &mut StrPoolReader,
) -> R<TimingChoice> {
    match r.read_bits(2)? {
        0 => Ok(TimingChoice::default()),
        1 => Ok(TimingChoice {
            kind: 1,
            dt: read_compact_date(r, m, pool, str_pool)?,
            period: Period::default(),
        }),
        2 => Ok(TimingChoice {
            kind: 2,
            dt: CompactDate::default(),
            period: read_period(r, m, pool, str_pool)?,
        }),
        _ => Err(malformed("invalid timing choice")),
    }
}

fn write_dosage(
    w: &mut BitWriter,
    tp: &TermPack,
    model: &Model,
    d: Dosage,
    scratch: &mut [u8],
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    w.write_bit(d.present)?;
    if !d.present {
        return Ok(());
    }
    w.write_bit(d.has_text)?;
    if d.has_text {
        str_pool.push(model.pool.slice_ref(d.text))?;
    }
    w.write_bit(d.has_route)?;
    if d.has_route {
        write_cc(w, tp, model, d.route, scratch, str_pool)?;
    }
    if d.as_needed == 0 {
        w.write_bit(false)?;
    } else {
        w.write_bit(true)?;
        w.write_bit(d.as_needed == 2)?;
    }
    w.write_bit(d.dose_quantity.present)?;
    if d.dose_quantity.present {
        write_quantity(w, tp, &model.pool, d.dose_quantity, scratch, str_pool, false)?;
    }
    Ok(())
}

fn read_dosage<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    tp: &TermPack,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
    scratch: &mut [u8],
    str_pool: &mut StrPoolReader,
) -> R<Dosage> {
    if !r.read_bit()? {
        return Ok(Dosage::default());
    }
    let has_text = r.read_bit()?;
    let text = if has_text {
        let s = str_pool.next_ref(m, pool, MAX_STR_LEN)?;
        if s.is_empty() {
            return Err(malformed("empty dosage.text"));
        }
        s
    } else {
        StrRef::EMPTY
    };
    let has_route = r.read_bit()?;
    let route = if has_route {
        read_cc(r, m, tp, pool, codings, scratch, str_pool)?
    } else {
        CodeableConcept::default()
    };
    let as_needed = if r.read_bit()? {
        if r.read_bit()? {
            2
        } else {
            1
        }
    } else {
        0
    };
    let dose_quantity = if r.read_bit()? {
        read_quantity(r, m, tp, pool, scratch, str_pool, false)?
    } else {
        Quantity::default()
    };
    if !has_text && !has_route && as_needed == 0 && !dose_quantity.present {
        return Err(malformed("empty Dosage"));
    }
    Ok(Dosage { present: true, has_text, text, has_route, route, as_needed, dose_quantity })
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
            return Err(malformed("empty organization.address.country"));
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
        b"6736007" => (2, b"Moderate severity"),
        b"24484000" => (3, b"Severe"),
        _ => return None,
    };
    if !c.has_display || model.pool.slice_ref(c.display) == official {
        Some(tag)
    } else {
        None
    }
}

#[allow(clippy::too_many_arguments)]
fn write_obs(
    w: &mut BitWriter,
    tp: &TermPack,
    model: &Model,
    obs: ResultObs,
    prev_date: Option<CompactDate>,
    prev_unit: Option<StrRef>,
    scratch: &mut [u8],
    str_pool: &mut StrPoolWriter,
    section: ObsSection,
) -> R<()> {
    write_cc(w, tp, model, obs.code, scratch, str_pool)?;
    if let Some(pd) = prev_date {
        if compact_date_eq(&model.pool, obs.effective_date_time, pd) {
            w.write_bit(true)?;
        } else {
            w.write_bit(false)?;
            write_compact_date(w, &model.pool, obs.effective_date_time, str_pool)?;
        }
    } else {
        write_compact_date(w, &model.pool, obs.effective_date_time, str_pool)?;
    }
    if section == ObsSection::Result {
        if obs.status == 0 {
            w.write_bit(false)?;
        } else {
            w.write_bit(true)?;
            w.write_bits((obs.status - 1) as u64, 2)?;
        }
    }
    if obs.val_kind == 1 {
        w.write_bit(false)?;
        write_quantity_with_prev(w, tp, &model.pool, obs.val_qty, prev_unit, scratch, str_pool, true)?;
    } else {
        w.write_bit(true)?;
        let vk_tag: u64 = match obs.val_kind {
            0 => 0,
            2 => 1,
            3 => 2,
            _ => 3,
        };
        w.write_bits(vk_tag, 2)?;
        match obs.val_kind {
            2 => write_cc(w, tp, model, obs.val_cc, scratch, str_pool)?,
            3 => str_pool.push(model.pool.slice_ref(obs.val_str))?,
            4 => write_compact_date(w, &model.pool, obs.val_date, str_pool)?,
            _ => {}
        }
    }
    write_interp(w, tp, model, obs.interpretation, obs.interpretation_cc, scratch, str_pool)?;
    if section == ObsSection::Result {
        w.write_bit(obs.category == 1)?;
        w.write_bit(obs.ref_range.present)?;
        if obs.ref_range.present {
            w.write_bit(obs.ref_range.low.present)?;
            w.write_bit(obs.ref_range.high.present)?;
            w.write_bit(obs.ref_range.has_text)?;
            if obs.ref_range.low.present {
                write_quantity(w, tp, &model.pool, obs.ref_range.low, scratch, str_pool, false)?;
            }
            if obs.ref_range.high.present {
                write_quantity(w, tp, &model.pool, obs.ref_range.high, scratch, str_pool, false)?;
            }
            if obs.ref_range.has_text {
                str_pool.push(model.pool.slice_ref(obs.ref_range.text))?;
            }
        }
    }
    if section == ObsSection::Result || section == ObsSection::VitalSign {
        w.write_bit(obs.comp_len > 0)?;
        if obs.comp_len > 0 {
            w.write_bits((obs.comp_len - 1) as u64, 3)?;
            for i in 0..(obs.comp_len as usize) {
                let comp = model.components.get(obs.comp_start as usize + i);
                write_cc(w, tp, model, comp.code, scratch, str_pool)?;
                w.write_bits((comp.val_kind.saturating_sub(1)) as u64, 2)?;
                match comp.val_kind {
                    1 => write_quantity(w, tp, &model.pool, comp.val_qty, scratch, str_pool, true)?,
                    2 => write_cc(w, tp, model, comp.val_cc, scratch, str_pool)?,
                    _ => str_pool.push(model.pool.slice_ref(comp.val_str))?,
                }
                write_interp(
                    w,
                    tp,
                    model,
                    comp.interpretation,
                    comp.interpretation_cc,
                    scratch,
                    str_pool,
                )?;
            }
        }
    }
    write_opt_note(w, &model.pool, obs.has_note, obs.note, str_pool)?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn read_obs<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    tp: &TermPack,
    pool: &mut Buf,
    codings: &mut Av<Coding>,
    components: &mut Av<ObsComponent>,
    prev_date: Option<CompactDate>,
    prev_unit: Option<StrRef>,
    scratch: &mut [u8],
    str_pool: &mut StrPoolReader,
    section: ObsSection,
) -> R<ResultObs> {
    let code = read_cc(r, m, tp, pool, codings, scratch, str_pool)?;
    let effective_date_time = if let Some(pd) = prev_date {
        if r.read_bit()? {
            pd
        } else {
            read_compact_date(r, m, pool, str_pool)?
        }
    } else {
        read_compact_date(r, m, pool, str_pool)?
    };
    let status = if section == ObsSection::Result {
        if !r.read_bit()? {
            0
        } else {
            let s = (r.read_bits(2)? as u8) + 1;
            if s > 3 {
                return Err(malformed("invalid ResultObservation.status"));
            }
            s
        }
    } else {
        0
    };
    let mut val_qty = Quantity::default();
    let mut val_cc = CodeableConcept::default();
    let mut val_str = StrRef::EMPTY;
    let mut val_date = CompactDate::default();
    let val_kind = if !r.read_bit()? {
        val_qty = read_quantity_with_prev(r, m, tp, pool, prev_unit, scratch, str_pool, true)?;
        1
    } else {
        match r.read_bits(2)? {
            0 => 0,
            1 => {
                val_cc = read_cc(r, m, tp, pool, codings, scratch, str_pool)?;
                2
            }
            2 => {
                val_str = str_pool.next_ref(m, pool, MAX_STR_LEN)?;
                if val_str.is_empty() {
                    return Err(malformed("empty valueString"));
                }
                3
            }
            _ => {
                val_date = read_compact_date(r, m, pool, str_pool)?;
                4
            }
        }
    };
    let (interpretation, interpretation_cc) =
        read_interp(r, m, tp, pool, codings, scratch, str_pool)?;
    let mut category = 0u8;
    let mut ref_range = ObsRefRange::default();
    if section == ObsSection::Result {
        if r.read_bit()? {
            category = 1;
        }
        if r.read_bit()? {
            ref_range.present = true;
            let has_low = r.read_bit()?;
            let has_high = r.read_bit()?;
            let has_text = r.read_bit()?;
            if !has_low && !has_high && !has_text {
                return Err(malformed("empty ObservationReferenceRange"));
            }
            if has_low {
                ref_range.low = read_quantity(r, m, tp, pool, scratch, str_pool, false)?;
            }
            if has_high {
                ref_range.high = read_quantity(r, m, tp, pool, scratch, str_pool, false)?;
            }
            if has_text {
                let s = str_pool.next_ref(m, pool, MAX_REF_RANGE_TEXT_LEN)?;
                if s.is_empty() {
                    return Err(malformed("empty referenceRange.text"));
                }
                ref_range.has_text = true;
                ref_range.text = s;
            }
        }
    }
    let comp_start = components.n as u32;
    let mut comp_len = 0u8;
    if (section == ObsSection::Result || section == ObsSection::VitalSign) && r.read_bit()? {
        let n = (r.read_bits(3)? as usize) + 1;
        for _ in 0..n {
            let c_code = read_cc(r, m, tp, pool, codings, scratch, str_pool)?;
            let c_vk = (r.read_bits(2)? as u8) + 1;
            if c_vk > 3 {
                return Err(malformed("invalid component val_kind"));
            }
            let mut c_qty = Quantity::default();
            let mut c_cc = CodeableConcept::default();
            let mut c_str = StrRef::EMPTY;
            match c_vk {
                1 => c_qty = read_quantity(r, m, tp, pool, scratch, str_pool, true)?,
                2 => c_cc = read_cc(r, m, tp, pool, codings, scratch, str_pool)?,
                _ => {
                    c_str = str_pool.next_ref(m, pool, MAX_STR_LEN)?;
                    if c_str.is_empty() {
                        return Err(malformed("empty component.valueString"));
                    }
                }
            }
            let (c_interp, c_interp_cc) =
                read_interp(r, m, tp, pool, codings, scratch, str_pool)?;
            components.push(
                m,
                ObsComponent {
                    code: c_code,
                    val_kind: c_vk,
                    val_qty: c_qty,
                    val_cc: c_cc,
                    val_str: c_str,
                    interpretation: c_interp,
                    interpretation_cc: c_interp_cc,
                },
            )?;
        }
        comp_len = n as u8;
    }
    let (has_note, note) = read_opt_note(r, m, pool, str_pool)?;
    let obs = ResultObs {
        code,
        effective_date_time,
        status,
        val_kind,
        val_qty,
        val_cc,
        val_str,
        val_date,
        interpretation,
        interpretation_cc,
        category,
        ref_range,
        comp_start,
        comp_len,
        has_note,
        note,
    };
    validate_obs(pool, codings, components, obs, section)?;
    Ok(obs)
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
            str_pool.push(model.pool.slice_ref(model.patient.identifier_value))?;
            w.write_bit(model.patient.has_identifier_system)?;
            if model.patient.has_identifier_system {
                str_pool.push(model.pool.slice_ref(model.patient.identifier_system))?;
            }
        }

        // Author, optional Custodian, Document Date, optional Bundle.identifier & Bundle.timestamp
        write_org(&mut w, &model.pool, model.author, &mut str_pool)?;
        w.write_bit(model.custodian.present)?;
        if model.custodian.present {
            write_org(&mut w, &model.pool, model.custodian, &mut str_pool)?;
        }
        write_compact_date(&mut w, &model.pool, model.date, &mut str_pool)?;
        w.write_bit(model.has_bundle_identifier)?;
        if model.has_bundle_identifier {
            w.write_bit(model.has_bundle_identifier_system)?;
            if model.has_bundle_identifier_system {
                str_pool.push(model.pool.slice_ref(model.bundle_identifier_system))?;
            }
            str_pool.push(model.pool.slice_ref(model.bundle_identifier_value))?;
        }
        write_opt_date(&mut w, &model.pool, model.timestamp, &mut str_pool)?;
        w.write_bit(model.subsetted)?;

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

        // Problems (mandatory section: 2-bit emptyReason when empty)
        if model.problems.n == 0 {
            w.write_bits(model.empty_reason_problems as u64, 2)?;
        } else {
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
                write_opt_date(&mut w, &model.pool, p.onset_date_time, &mut str_pool)?;
                write_opt_date(&mut w, &model.pool, p.abatement_date_time, &mut str_pool)?;
                write_opt_date(&mut w, &model.pool, p.recorded_date, &mut str_pool)?;
                write_opt_note(&mut w, &model.pool, p.has_note, p.note, &mut str_pool)?;
            }
        }

        // Allergies (mandatory section: 2-bit emptyReason when empty)
        if model.allergies.n == 0 {
            w.write_bits(model.empty_reason_allergies as u64, 2)?;
        } else {
            w.write_small_len(model.allergies.n)?;
            for i in 0..model.allergies.n {
                let a = model.allergies.get(i);
                write_cc(&mut w, tp, model, a.code, scratch, &mut str_pool)?;
                w.write_bits(a.clinical_status as u64, 2)?;
                w.write_bits(a.verification_status as u64, 2)?;
                w.write_bits(a.allergy_type as u64, 2)?;
                w.write_bits(a.category as u64, 3)?;
                w.write_bits(a.criticality as u64, 2)?;
                w.write_bit(a.has_reaction)?;
                if a.has_reaction {
                    write_cc(&mut w, tp, model, a.manifestation, scratch, &mut str_pool)?;
                    w.write_bits(a.reaction_severity as u64, 2)?;
                }
                write_opt_date(&mut w, &model.pool, a.onset_date_time, &mut str_pool)?;
                write_opt_note(&mut w, &model.pool, a.has_note, a.note, &mut str_pool)?;
            }
        }

        // Medications (mandatory section: 2-bit emptyReason when empty)
        if model.medications.n == 0 {
            w.write_bits(model.empty_reason_medications as u64, 2)?;
        } else {
            w.write_small_len(model.medications.n)?;
            for i in 0..model.medications.n {
                let med = model.medications.get(i);
                w.write_bit(med.is_request)?;
                if med.is_request {
                    w.write_bits(med.intent as u64, 2)?;
                }
                w.write_bit(med.is_med_resource)?;
                if i > 0 {
                    let mut back_ref: Option<usize> = None;
                    for j in 0..i {
                        if cc_canonical_eq(
                            tp,
                            model,
                            med.medication,
                            model.medications.get(j).medication,
                            scratch,
                        ) {
                            back_ref = Some(j);
                            break;
                        }
                    }
                    if let Some(j) = back_ref {
                        w.write_bit(true)?;
                        w.write_bits(j as u64, bits_for_count(i as u32))?;
                    } else {
                        w.write_bit(false)?;
                        write_cc(&mut w, tp, model, med.medication, scratch, &mut str_pool)?;
                    }
                } else {
                    write_cc(&mut w, tp, model, med.medication, scratch, &mut str_pool)?;
                }
                w.write_bits(med.status as u64, 3)?;
                if med.is_med_resource {
                    w.write_bit(med.has_form)?;
                    if med.has_form {
                        write_cc(&mut w, tp, model, med.form, scratch, &mut str_pool)?;
                    }
                }
                if med.is_request {
                    write_opt_date(&mut w, &model.pool, med.authored_on, &mut str_pool)?;
                } else {
                    write_timing_choice(&mut w, &model.pool, med.effective, &mut str_pool)?;
                }
                write_dosage(&mut w, tp, model, med.dosage, scratch, &mut str_pool)?;
                write_opt_note(&mut w, &model.pool, med.has_note, med.note, &mut str_pool)?;
            }
        }

        if model.immunizations.n > 0 {
            w.write_small_len(model.immunizations.n)?;
            for i in 0..model.immunizations.n {
                let im = model.immunizations.get(i);
                if i > 0 {
                    let mut back_ref: Option<usize> = None;
                    for j in 0..i {
                        if cc_canonical_eq(
                            tp,
                            model,
                            im.vaccine_code,
                            model.immunizations.get(j).vaccine_code,
                            scratch,
                        ) {
                            back_ref = Some(j);
                            break;
                        }
                    }
                    if let Some(j) = back_ref {
                        w.write_bit(true)?;
                        w.write_bits(j as u64, bits_for_count(i as u32))?;
                    } else {
                        w.write_bit(false)?;
                        write_cc(&mut w, tp, model, im.vaccine_code, scratch, &mut str_pool)?;
                    }
                } else {
                    write_cc(&mut w, tp, model, im.vaccine_code, scratch, &mut str_pool)?;
                }
                write_compact_date(&mut w, &model.pool, im.occurrence_date_time, &mut str_pool)?;
                w.write_bit(im.status == 1)?;
                w.write_bit(im.has_lot)?;
                if im.has_lot {
                    str_pool.push(model.pool.slice_ref(im.lot_number))?;
                }
                write_opt_note(&mut w, &model.pool, im.has_note, im.note, &mut str_pool)?;
            }
        }
        if model.procedures.n > 0 {
            w.write_small_len(model.procedures.n)?;
            for i in 0..model.procedures.n {
                let pr = model.procedures.get(i);
                write_cc(&mut w, tp, model, pr.code, scratch, &mut str_pool)?;
                write_opt_date(&mut w, &model.pool, pr.performed_date_time, &mut str_pool)?;
                w.write_bits(pr.status as u64, 3)?;
                write_opt_note(&mut w, &model.pool, pr.has_note, pr.note, &mut str_pool)?;
            }
        }
        if model.results.n > 0 {
            w.write_small_len(model.results.n)?;
            let mut prev_dt: Option<CompactDate> = None;
            let mut prev_unit: Option<StrRef> = None;
            for i in 0..model.results.n {
                let obs = model.results.get(i);
                write_obs(
                    &mut w,
                    tp,
                    model,
                    obs,
                    prev_dt,
                    prev_unit,
                    scratch,
                    &mut str_pool,
                    ObsSection::Result,
                )?;
                prev_dt = Some(obs.effective_date_time);
                if obs.val_kind == 1 {
                    prev_unit = Some(obs.val_qty.unit);
                }
            }
        }
        if model.vital_signs.n > 0 {
            w.write_small_len(model.vital_signs.n)?;
            let mut prev_dt: Option<CompactDate> = None;
            for i in 0..model.vital_signs.n {
                let obs = model.vital_signs.get(i);
                write_obs(
                    &mut w,
                    tp,
                    model,
                    obs,
                    prev_dt,
                    None,
                    scratch,
                    &mut str_pool,
                    ObsSection::VitalSign,
                )?;
                prev_dt = Some(obs.effective_date_time);
            }
        }
        if model.devices.n > 0 {
            w.write_small_len(model.devices.n)?;
            for i in 0..model.devices.n {
                let d = model.devices.get(i);
                write_cc(&mut w, tp, model, d.device_type, scratch, &mut str_pool)?;
                w.write_bits(d.status as u64, 3)?;
                write_timing_choice(&mut w, &model.pool, d.timing, &mut str_pool)?;
                write_opt_note(&mut w, &model.pool, d.has_note, d.note, &mut str_pool)?;
            }
        }
        if model.social_history.n > 0 {
            w.write_small_len(model.social_history.n)?;
            let mut prev_dt: Option<CompactDate> = None;
            for i in 0..model.social_history.n {
                let obs = model.social_history.get(i);
                write_obs(
                    &mut w,
                    tp,
                    model,
                    obs,
                    prev_dt,
                    None,
                    scratch,
                    &mut str_pool,
                    ObsSection::SocialHistory,
                )?;
                prev_dt = Some(obs.effective_date_time);
            }
        }
        if model.pregnancy.n > 0 {
            w.write_small_len(model.pregnancy.n)?;
            let mut prev_dt: Option<CompactDate> = None;
            for i in 0..model.pregnancy.n {
                let obs = model.pregnancy.get(i);
                write_obs(
                    &mut w,
                    tp,
                    model,
                    obs,
                    prev_dt,
                    None,
                    scratch,
                    &mut str_pool,
                    ObsSection::Pregnancy,
                )?;
                prev_dt = Some(obs.effective_date_time);
            }
        }
        if model.advance_directives.n > 0 {
            w.write_small_len(model.advance_directives.n)?;
            let mut prev_ad_dt: Option<CompactDate> = None;
            for i in 0..model.advance_directives.n {
                let ad = model.advance_directives.get(i);
                if let Some(cat_idx) = lookup_static_cc(model, ad.category, CONSENT_CAT_SYS, CONSENT_CATS) {
                    w.write_bit(false)?;
                    w.write_bits(cat_idx as u64, 4)?;
                } else {
                    w.write_bit(true)?;
                    write_cc(&mut w, tp, model, ad.category, scratch, &mut str_pool)?;
                }
                w.write_bits(ad.status as u64, 3)?;
                if let Some(pd) = prev_ad_dt {
                    if compact_date_eq(&model.pool, ad.date_time, pd) {
                        w.write_bit(true)?;
                    } else {
                        w.write_bit(false)?;
                        write_opt_date(&mut w, &model.pool, ad.date_time, &mut str_pool)?;
                    }
                } else {
                    write_opt_date(&mut w, &model.pool, ad.date_time, &mut str_pool)?;
                }
                prev_ad_dt = Some(ad.date_time);
                w.write_bit(ad.has_policy_uri)?;
                if ad.has_policy_uri {
                    str_pool.push(model.pool.slice_ref(ad.policy_uri))?;
                }
                w.write_bit(ad.has_policy_rule)?;
                if ad.has_policy_rule {
                    if let Some(pr_idx) =
                        lookup_static_cc(model, ad.policy_rule, ACT_CODE_SYS, CONSENT_POLICY_RULES)
                    {
                        w.write_bit(false)?;
                        w.write_bits(pr_idx as u64, 4)?;
                    } else {
                        w.write_bit(true)?;
                        write_cc(&mut w, tp, model, ad.policy_rule, scratch, &mut str_pool)?;
                    }
                }
                w.write_bit(ad.has_provision)?;
                if ad.has_provision {
                    w.write_bit(ad.has_provision_type)?;
                    if ad.has_provision_type {
                        w.write_bit(ad.provision_type == 1)?;
                    }
                    w.write_bits(ad.provision_action_len as u64, 4)?;
                    for j in 0..(ad.provision_action_len as usize) {
                        let act = model
                            .provision_actions
                            .get(ad.provision_action_start as usize + j);
                        if let Some(act_idx) =
                            lookup_static_cc(model, act, CONSENT_ACTION_SYS, CONSENT_ACTIONS)
                        {
                            w.write_bit(false)?;
                            w.write_bits(act_idx as u64, 3)?;
                        } else {
                            w.write_bit(true)?;
                            write_cc(&mut w, tp, model, act, scratch, &mut str_pool)?;
                        }
                    }
                    w.write_bits(ad.provision_purpose_len as u64, 5)?;
                    for j in 0..(ad.provision_purpose_len as usize) {
                        let purp = model
                            .provision_purposes
                            .get(ad.provision_purpose_start as usize + j);
                        if let Some(p_idx) =
                            lookup_static_coding(&model.pool, purp, ACT_REASON_SYS, ACT_REASON_PURPOSES)
                        {
                            w.write_bit(false)?;
                            w.write_bits(p_idx as u64, 6)?;
                        } else {
                            w.write_bit(true)?;
                            write_single_coding(&mut w, tp, &model.pool, purp, scratch, &mut str_pool)?;
                        }
                    }
                    w.write_bits(ad.provision_code_len as u64, 4)?;
                    for j in 0..(ad.provision_code_len as usize) {
                        let code_cc = model
                            .provision_codes
                            .get(ad.provision_code_start as usize + j);
                        write_cc(&mut w, tp, model, code_cc, scratch, &mut str_pool)?;
                    }
                }
            }
        }
        if model.alerts.n > 0 {
            w.write_small_len(model.alerts.n)?;
            for i in 0..model.alerts.n {
                let al = model.alerts.get(i);
                write_cc(&mut w, tp, model, al.code, scratch, &mut str_pool)?;
                let has_p = al.period.is_present();
                w.write_bit(has_p)?;
                if has_p {
                    write_period(&mut w, &model.pool, al.period, &mut str_pool)?;
                }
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
    let mut components = Av::empty();
    let mut provision_actions = Av::empty();
    let mut provision_purposes = Av::empty();
    let mut provision_codes = Av::empty();
    let mut problems = Av::empty();
    let mut allergies = Av::empty();
    let mut medications: Av<Medication> = Av::empty();
    let mut immunizations: Av<Immunization> = Av::empty();
    let mut procedures = Av::empty();
    let mut results = Av::empty();
    let mut vital_signs = Av::empty();
    let mut devices = Av::empty();
    let mut social_history = Av::empty();
    let mut pregnancy = Av::empty();
    let mut advance_directives = Av::empty();
    let mut alerts = Av::empty();

    let mut r = BitReader::new(structured);

    let mut subsetted = false;
    let mut has_bundle_identifier = false;
    let mut has_bundle_identifier_system = false;
    let mut bundle_identifier_system = StrRef::EMPTY;
    let mut bundle_identifier_value = StrRef::EMPTY;
    let mut timestamp = CompactDate::default();
    let mut patient = Patient::default();
    let mut author = Organization::default();
    let mut custodian = Organization::default();
    let mut date = CompactDate::default();
    let mut empty_reason_problems = 0u8;
    let mut empty_reason_allergies = 0u8;
    let mut empty_reason_medications = 0u8;

    if has_clinical {
        let family = str_pool.next_ref(m, &mut pool, MAX_STR_LEN)?;
        if family.is_empty() {
            return Err(malformed("empty patient.name.family"));
        }
        let given_len = (r.read_bits(3)? as usize) + 1;
        let given_start = givens.n as u32;
        for _ in 0..given_len {
            let g = str_pool.next_ref(m, &mut pool, MAX_STR_LEN)?;
            if g.is_empty() {
                return Err(malformed("empty patient.name.given"));
            }
            givens.push(m, g)?;
        }
        let birth_date = read_compact_date(&mut r, m, &mut pool, &mut str_pool)?;
        let gender = r.read_bits(2)? as u8;
        let has_identifier = r.read_bit()?;
        let (identifier_value, has_identifier_system, identifier_system) = if has_identifier {
            let id = str_pool.next_ref(m, &mut pool, MAX_STR_LEN)?;
            if id.is_empty() {
                return Err(malformed("empty patient.identifier.value"));
            }
            let has_sys = r.read_bit()?;
            let sys = if has_sys {
                let s = str_pool.next_ref(m, &mut pool, MAX_STR_LEN)?;
                if s.is_empty() {
                    return Err(malformed("empty patient.identifier.system"));
                }
                s
            } else {
                StrRef::EMPTY
            };
            (id, has_sys, sys)
        } else {
            (StrRef::EMPTY, false, StrRef::EMPTY)
        };
        patient = Patient {
            family,
            given_start,
            given_len: given_len as u8,
            birth_date,
            gender,
            has_identifier,
            identifier_value,
            has_identifier_system,
            identifier_system,
        };

        author = read_org(&mut r, m, &mut pool, &mut str_pool)?;
        if r.read_bit()? {
            custodian = read_org(&mut r, m, &mut pool, &mut str_pool)?;
        }
        date = read_compact_date(&mut r, m, &mut pool, &mut str_pool)?;
        has_bundle_identifier = r.read_bit()?;
        if has_bundle_identifier {
            has_bundle_identifier_system = r.read_bit()?;
            if has_bundle_identifier_system {
                let s = str_pool.next_ref(m, &mut pool, MAX_STR_LEN)?;
                if s.is_empty() {
                    return Err(malformed("empty bundle.identifier.system"));
                }
                bundle_identifier_system = s;
            }
            let v = str_pool.next_ref(m, &mut pool, MAX_STR_LEN)?;
            if v.is_empty() {
                return Err(malformed("empty bundle.identifier.value"));
            }
            bundle_identifier_value = v;
        }
        timestamp = read_opt_date(&mut r, m, &mut pool, &mut str_pool)?;
        subsetted = r.read_bit()?;

        let mut flags = [false; 12];
        for f in flags.iter_mut() {
            *f = r.read_bit()?;
        }

        if !flags[0] {
            empty_reason_problems = r.read_bits(2)? as u8;
        } else {
            let n = r.read_small_len(MAX_PROBLEMS)?;
            if n == 0 {
                return Err(malformed("empty problems section with flag set"));
            }
            for _ in 0..n {
                let code = read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                let clinical_status = r.read_bits(3)? as u8;
                if clinical_status > 6 {
                    return Err(malformed("invalid Condition.clinicalStatus"));
                }
                let verification_status = r.read_bits(3)? as u8;
                if verification_status > 5 {
                    return Err(malformed("invalid Condition.verificationStatus"));
                }
                let severity = r.read_bits(3)? as u8;
                if severity > 4 {
                    return Err(malformed("invalid Condition.severity"));
                }
                let severity_cc = if severity == 4 {
                    read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?
                } else {
                    CodeableConcept::default()
                };
                let onset_date_time = read_opt_date(&mut r, m, &mut pool, &mut str_pool)?;
                let abatement_date_time = read_opt_date(&mut r, m, &mut pool, &mut str_pool)?;
                let recorded_date = read_opt_date(&mut r, m, &mut pool, &mut str_pool)?;
                let (has_note, note) = read_opt_note(&mut r, m, &mut pool, &mut str_pool)?;
                if abatement_date_time.kind != 0 && !matches!(clinical_status, 4 | 5 | 6) {
                    return Err(malformed("Condition.abatementDateTime violates con-4"));
                }
                problems.push(
                    m,
                    Problem {
                        code,
                        clinical_status,
                        verification_status,
                        severity,
                        severity_cc,
                        onset_date_time,
                        abatement_date_time,
                        recorded_date,
                        has_note,
                        note,
                    },
                )?;
            }
        }

        if !flags[1] {
            empty_reason_allergies = r.read_bits(2)? as u8;
        } else {
            let n = r.read_small_len(MAX_ALLERGIES)?;
            if n == 0 {
                return Err(malformed("empty allergies section with flag set"));
            }
            for _ in 0..n {
                let code = read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                let clinical_status = r.read_bits(2)? as u8;
                if clinical_status > 2 {
                    return Err(malformed("invalid AllergyIntolerance.clinicalStatus"));
                }
                let verification_status = r.read_bits(2)? as u8;
                let allergy_type = r.read_bits(2)? as u8;
                if allergy_type > 2 {
                    return Err(malformed("invalid AllergyIntolerance.type"));
                }
                let category = r.read_bits(3)? as u8;
                if category > 4 {
                    return Err(malformed("invalid AllergyIntolerance.category"));
                }
                let criticality = r.read_bits(2)? as u8;
                let has_reaction = r.read_bit()?;
                let (manifestation, reaction_severity) = if has_reaction {
                    let rx = read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                    let sev = r.read_bits(2)? as u8;
                    (rx, sev)
                } else {
                    (CodeableConcept::default(), 0)
                };
                let onset_date_time = read_opt_date(&mut r, m, &mut pool, &mut str_pool)?;
                let (has_note, note) = read_opt_note(&mut r, m, &mut pool, &mut str_pool)?;
                allergies.push(
                    m,
                    Allergy {
                        code,
                        clinical_status,
                        verification_status,
                        allergy_type,
                        category,
                        criticality,
                        has_reaction,
                        manifestation,
                        reaction_severity,
                        onset_date_time,
                        has_note,
                        note,
                    },
                )?;
            }
        }

        if !flags[2] {
            empty_reason_medications = r.read_bits(2)? as u8;
        } else {
            let n = r.read_small_len(MAX_MEDS)?;
            if n == 0 {
                return Err(malformed("empty medications section with flag set"));
            }
            for i in 0..n {
                let is_request = r.read_bit()?;
                let intent = if is_request {
                    let x = r.read_bits(2)? as u8;
                    if x > 2 {
                        return Err(malformed("invalid MedicationRequest.intent"));
                    }
                    x
                } else {
                    0
                };
                let is_med_resource = r.read_bit()?;
                let medication = if i > 0 && r.read_bit()? {
                    let j = r.read_bits(bits_for_count(i as u32))? as usize;
                    if j >= i {
                        return Err(malformed("invalid medication back-reference"));
                    }
                    medications.get(j).medication
                } else {
                    read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?
                };
                let status = r.read_bits(3)? as u8;
                if status > 6 || (is_request && matches!(status, 2 | 6)) {
                    return Err(malformed("invalid medication status"));
                }
                let (has_form, form) = if is_med_resource && r.read_bit()? {
                    (true, read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?)
                } else {
                    (false, CodeableConcept::default())
                };
                let (effective, authored_on) = if is_request {
                    (TimingChoice::default(), read_opt_date(&mut r, m, &mut pool, &mut str_pool)?)
                } else {
                    (read_timing_choice(&mut r, m, &mut pool, &mut str_pool)?, CompactDate::default())
                };
                let dosage =
                    read_dosage(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                let (has_note, note) = read_opt_note(&mut r, m, &mut pool, &mut str_pool)?;
                medications.push(
                    m,
                    Medication {
                        is_request,
                        intent,
                        is_med_resource,
                        medication,
                        status,
                        has_form,
                        form,
                        effective,
                        authored_on,
                        dosage,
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
            for i in 0..n {
                let vaccine_code = if i > 0 && r.read_bit()? {
                    let j = r.read_bits(bits_for_count(i as u32))? as usize;
                    if j >= i {
                        return Err(malformed("invalid immunization back-reference"));
                    }
                    immunizations.get(j).vaccine_code
                } else {
                    read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?
                };
                let occurrence_date_time = read_compact_date(&mut r, m, &mut pool, &mut str_pool)?;
                let status = if r.read_bit()? { 1 } else { 0 };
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
                let (has_note, note) = read_opt_note(&mut r, m, &mut pool, &mut str_pool)?;
                immunizations.push(
                    m,
                    Immunization {
                        vaccine_code,
                        occurrence_date_time,
                        status,
                        has_lot,
                        lot_number,
                        has_note,
                        note,
                    },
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
                let performed_date_time = read_opt_date(&mut r, m, &mut pool, &mut str_pool)?;
                let status = r.read_bits(3)? as u8;
                if status > 6 {
                    return Err(malformed("invalid Procedure.status"));
                }
                let (has_note, note) = read_opt_note(&mut r, m, &mut pool, &mut str_pool)?;
                procedures.push(m, Procedure { code, performed_date_time, status, has_note, note })?;
            }
        }
        if flags[5] {
            let n = r.read_small_len(MAX_RESULTS)?;
            if n == 0 {
                return Err(malformed("empty results section with flag set"));
            }
            let mut prev_dt: Option<CompactDate> = None;
            let mut prev_unit: Option<StrRef> = None;
            for _ in 0..n {
                let obs = read_obs(
                    &mut r,
                    m,
                    tp,
                    &mut pool,
                    &mut codings,
                    &mut components,
                    prev_dt,
                    prev_unit,
                    scratch,
                    &mut str_pool,
                    ObsSection::Result,
                )?;
                prev_dt = Some(obs.effective_date_time);
                if obs.val_kind == 1 {
                    prev_unit = Some(obs.val_qty.unit);
                }
                results.push(m, obs)?;
            }
        }
        if flags[6] {
            let n = r.read_small_len(MAX_VITALS)?;
            if n == 0 {
                return Err(malformed("empty vitalSigns section with flag set"));
            }
            let mut prev_dt: Option<CompactDate> = None;
            for _ in 0..n {
                let obs = read_obs(
                    &mut r,
                    m,
                    tp,
                    &mut pool,
                    &mut codings,
                    &mut components,
                    prev_dt,
                    None,
                    scratch,
                    &mut str_pool,
                    ObsSection::VitalSign,
                )?;
                prev_dt = Some(obs.effective_date_time);
                vital_signs.push(m, obs)?;
            }
        }
        if flags[7] {
            let n = r.read_small_len(MAX_DEVICES)?;
            if n == 0 {
                return Err(malformed("empty devices section with flag set"));
            }
            for _ in 0..n {
                let device_type =
                    read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                let status = r.read_bits(3)? as u8;
                if status > 4 {
                    return Err(malformed("invalid MedicalDevice.status"));
                }
                let timing = read_timing_choice(&mut r, m, &mut pool, &mut str_pool)?;
                let (has_note, note) = read_opt_note(&mut r, m, &mut pool, &mut str_pool)?;
                devices.push(m, MedicalDevice { device_type, status, timing, has_note, note })?;
            }
        }
        if flags[8] {
            let n = r.read_small_len(MAX_SOCIAL)?;
            if n == 0 {
                return Err(malformed("empty socialHistory section with flag set"));
            }
            let mut prev_dt: Option<CompactDate> = None;
            for _ in 0..n {
                let obs = read_obs(
                    &mut r,
                    m,
                    tp,
                    &mut pool,
                    &mut codings,
                    &mut components,
                    prev_dt,
                    None,
                    scratch,
                    &mut str_pool,
                    ObsSection::SocialHistory,
                )?;
                prev_dt = Some(obs.effective_date_time);
                social_history.push(m, obs)?;
            }
        }
        if flags[9] {
            let n = r.read_small_len(MAX_PREGNANCY)?;
            if n == 0 {
                return Err(malformed("empty pregnancy section with flag set"));
            }
            let mut prev_dt: Option<CompactDate> = None;
            for _ in 0..n {
                let obs = read_obs(
                    &mut r,
                    m,
                    tp,
                    &mut pool,
                    &mut codings,
                    &mut components,
                    prev_dt,
                    None,
                    scratch,
                    &mut str_pool,
                    ObsSection::Pregnancy,
                )?;
                prev_dt = Some(obs.effective_date_time);
                pregnancy.push(m, obs)?;
            }
        }
        if flags[10] {
            let n = r.read_small_len(MAX_ADVANCE_DIRECTIVES)?;
            if n == 0 {
                return Err(malformed("empty advanceDirectives section with flag set"));
            }
            let mut prev_ad_dt: Option<CompactDate> = None;
            for _ in 0..n {
                let category = if !r.read_bit()? {
                    let idx = r.read_bits(4)? as usize;
                    let &(code, disp) = CONSENT_CATS
                        .get(idx)
                        .ok_or(malformed("invalid Consent.category fast-path code"))?;
                    let start = codings.n as u32;
                    let c = push_static_coding(m, &mut pool, CONSENT_CAT_SYS, code, disp)?;
                    codings.push(m, c)?;
                    CodeableConcept {
                        coding_start: start,
                        coding_len: 1,
                        has_text: false,
                        text: StrRef::EMPTY,
                    }
                } else {
                    read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?
                };
                let status = r.read_bits(3)? as u8;
                if status > 4 {
                    return Err(malformed("invalid AdvanceDirective.status"));
                }
                let date_time = if let Some(pd) = prev_ad_dt {
                    if r.read_bit()? {
                        pd
                    } else {
                        read_opt_date(&mut r, m, &mut pool, &mut str_pool)?
                    }
                } else {
                    read_opt_date(&mut r, m, &mut pool, &mut str_pool)?
                };
                prev_ad_dt = Some(date_time);
                let has_policy_uri = r.read_bit()?;
                let policy_uri = if has_policy_uri {
                    let s = str_pool.next_ref(m, &mut pool, MAX_STR_LEN)?;
                    if s.is_empty() {
                        return Err(malformed("empty Consent.policy.uri"));
                    }
                    s
                } else {
                    StrRef::EMPTY
                };
                let has_policy_rule = r.read_bit()?;
                let policy_rule = if has_policy_rule {
                    if !r.read_bit()? {
                        let idx = r.read_bits(4)? as usize;
                        let &(code, disp) = CONSENT_POLICY_RULES
                            .get(idx)
                            .ok_or(malformed("invalid Consent.policyRule fast-path code"))?;
                        let start = codings.n as u32;
                        let c = push_static_coding(m, &mut pool, ACT_CODE_SYS, code, disp)?;
                        codings.push(m, c)?;
                        CodeableConcept {
                            coding_start: start,
                            coding_len: 1,
                            has_text: false,
                            text: StrRef::EMPTY,
                        }
                    } else {
                        let pr = read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                        if !has_policy_uri
                            && pr.coding_len == 0
                            && pr.has_text
                            && pool.slice_ref(pr.text) == DEFAULT_AD_POLICY_TEXT
                        {
                            return Err(malformed("non-canonical default Consent.policyRule"));
                        }
                        pr
                    }
                } else {
                    CodeableConcept::default()
                };
                let has_provision = r.read_bit()?;
                let mut has_provision_type = false;
                let mut provision_type = 0u8;
                let provision_action_start = provision_actions.n as u32;
                let mut provision_action_len = 0u8;
                let provision_purpose_start = provision_purposes.n as u32;
                let mut provision_purpose_len = 0u8;
                let provision_code_start = provision_codes.n as u32;
                let mut provision_code_len = 0u8;
                if has_provision {
                    has_provision_type = r.read_bit()?;
                    if has_provision_type {
                        provision_type = if r.read_bit()? { 1 } else { 0 };
                    }
                    let alen = r.read_bits(4)? as usize;
                    if alen > MAX_PROVISION_ACTIONS {
                        return Err(limit("too many Consent.provision.action entries"));
                    }
                    for _ in 0..alen {
                        let act = if !r.read_bit()? {
                            let idx = r.read_bits(3)? as usize;
                            let &(code, disp) = CONSENT_ACTIONS
                                .get(idx)
                                .ok_or(malformed("invalid Consent.provision.action fast-path code"))?;
                            let start = codings.n as u32;
                            let c = push_static_coding(m, &mut pool, CONSENT_ACTION_SYS, code, disp)?;
                            codings.push(m, c)?;
                            CodeableConcept {
                                coding_start: start,
                                coding_len: 1,
                                has_text: false,
                                text: StrRef::EMPTY,
                            }
                        } else {
                            read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?
                        };
                        provision_actions.push(m, act)?;
                    }
                    provision_action_len = alen as u8;

                    let plen = r.read_bits(5)? as usize;
                    if plen > MAX_PROVISION_PURPOSES {
                        return Err(limit("too many Consent.provision.purpose entries"));
                    }
                    for _ in 0..plen {
                        let purp = if !r.read_bit()? {
                            let idx = r.read_bits(6)? as usize;
                            let &(code, disp) = ACT_REASON_PURPOSES
                                .get(idx)
                                .ok_or(malformed("invalid Consent.provision.purpose fast-path code"))?;
                            push_static_coding(m, &mut pool, ACT_REASON_SYS, code, disp)?
                        } else {
                            read_single_coding(&mut r, m, tp, &mut pool, scratch, &mut str_pool)?
                        };
                        provision_purposes.push(m, purp)?;
                    }
                    provision_purpose_len = plen as u8;

                    let clen = r.read_bits(4)? as usize;
                    if clen > MAX_PROVISION_CODES {
                        return Err(limit("too many Consent.provision.code entries"));
                    }
                    for _ in 0..clen {
                        let code_cc =
                            read_cc(&mut r, m, tp, &mut pool, &mut codings, scratch, &mut str_pool)?;
                        provision_codes.push(m, code_cc)?;
                    }
                    provision_code_len = clen as u8;

                    if !has_provision_type && alen == 0 && plen == 0 && clen == 0 {
                        return Err(malformed("empty Consent.provision"));
                    }
                }
                advance_directives.push(
                    m,
                    AdvanceDirective {
                        category,
                        status,
                        date_time,
                        has_policy_uri,
                        policy_uri,
                        has_policy_rule,
                        policy_rule,
                        has_provision,
                        has_provision_type,
                        provision_type,
                        provision_action_start,
                        provision_action_len,
                        provision_purpose_start,
                        provision_purpose_len,
                        provision_code_start,
                        provision_code_len,
                    },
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
                let period = if r.read_bit()? {
                    read_period(&mut r, m, &mut pool, &mut str_pool)?
                } else {
                    Period::default()
                };
                alerts.push(m, Alert { code, period })?;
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
        components,
        provision_actions,
        provision_purposes,
        provision_codes,
        has_clinical,
        subsetted,
        has_bundle_identifier,
        has_bundle_identifier_system,
        bundle_identifier_system,
        bundle_identifier_value,
        timestamp,
        patient,
        author,
        custodian,
        date,
        empty_reason_allergies,
        empty_reason_medications,
        empty_reason_problems,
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
