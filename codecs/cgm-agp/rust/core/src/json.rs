//! Strict `#![no_std]`, zero-float, zero-panic streaming closed FHIR R4 card-contents
//! parser for `cgm-agp` (`{ "bundle": Shc2CgmAgpBundle, "shlink"?: ShlInput }`).
//!
//! Streams `Bundle.entry[]` in O(1) memory per reading so up to `16,384` glucose
//! Observations parse well within the 512-page (32 MiB) WASM memory budget in tens of
//! milliseconds, while enforcing every closed-profile rule in `codecs/cgm-agp/profiles/`.

use crate::model::*;
use crate::stats::compute_summary;
use crate::util::*;
use shc2_codec_kit::json::{JsonReader, MAX_JSON_DEPTH};

const MAX_BUNDLE_ENTRIES: usize = MAX_READINGS + 9; // 1 Patient + 1 Device + 7 summaries + 16384 readings
const HT_SIZE: usize = 32_768; // power of 2 > MAX_BUNDLE_ENTRIES (load factor <= 50%)
const HT_MASK: usize = HT_SIZE - 1;

const RT_PATIENT: u8 = 1;
const RT_DEVICE: u8 = 2;
const RT_OBSERVATION: u8 = 3;

const LOINC_SYS: &[u8] = b"http://loinc.org";
const UCUM_SYS: &[u8] = b"http://unitsofmeasure.org";
const OBS_CAT_SYS: &[u8] = b"http://terminology.hl7.org/CodeSystem/observation-category";
const CODEC_PROV_SYS: &[u8] = b"https://lab.smarthealth.cards/CodeSystem/codec-provenance";

#[inline]
fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

#[inline]
fn fnv1a_64_rt_id(rt_tag: u8, id: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    h ^= rt_tag as u64;
    h = h.wrapping_mul(0x0000_0100_0000_01b3);
    h ^= b'/' as u64;
    h = h.wrapping_mul(0x0000_0100_0000_01b3);
    for &b in id {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

#[inline]
fn rt_name_bytes(rt_tag: u8) -> &'static [u8] {
    match rt_tag {
        RT_PATIENT => b"Patient",
        RT_DEVICE => b"Device",
        RT_OBSERVATION => b"Observation",
        _ => b"",
    }
}

#[inline]
fn tenths_decimal(tenths: u64) -> Decimal {
    Decimal {
        neg: false,
        scale: 1,
        mantissa: tenths,
    }
    .normalize()
}

fn decimal_to_tenths_u16(d: Decimal, min: u16, max: u16, err_msg: &'static str) -> R<u16> {
    let n = d.normalize();
    if n.neg || n.scale > 1 {
        return Err(malformed(err_msg));
    }
    let tenths = if n.scale == 0 {
        n.mantissa.checked_mul(10).ok_or(malformed(err_msg))?
    } else {
        n.mantissa
    };
    if tenths < min as u64 || tenths > max as u64 {
        return Err(malformed(err_msg));
    }
    Ok(tenths as u16)
}

fn decimal_to_u16_int(d: Decimal, min: u16, max: u16, err_msg: &'static str) -> R<u16> {
    let n = d.normalize();
    if n.neg || n.scale != 0 || n.mantissa < min as u64 || n.mantissa > max as u64 {
        return Err(malformed(err_msg));
    }
    Ok(n.mantissa as u16)
}

/* -------------------------------------------------------------------------- */
/* Zero-alloc stack string decoding & value skipping                          */
/* -------------------------------------------------------------------------- */

fn hex4(jr: &mut JsonReader<'_>) -> R<u32> {
    let mut v = 0u32;
    for _ in 0..4 {
        let c = *jr.s.get(jr.p).ok_or(malformed("unterminated \\u escape"))?;
        jr.p += 1;
        let d = match c {
            b'0'..=b'9' => (c - b'0') as u32,
            b'a'..=b'f' => (c - b'a' + 10) as u32,
            b'A'..=b'F' => (c - b'A' + 10) as u32,
            _ => return Err(malformed("invalid hex in \\u escape")),
        };
        v = (v << 4) | d;
    }
    Ok(v)
}

/// Parse any RFC 8259 JSON string directly into a fixed stack buffer (zero arena allocations).
fn parse_str_stack(jr: &mut JsonReader<'_>, dst: &mut [u8]) -> R<usize> {
    jr.expect(b'"')?;
    let mut n = 0usize;
    loop {
        let c = *jr.s.get(jr.p).ok_or(malformed("unterminated JSON string"))?;
        jr.p += 1;
        if c == b'"' {
            break;
        }
        if c < 0x20 {
            return Err(malformed("unescaped control character in JSON string"));
        }
        if c == b'\\' {
            let esc = *jr.s.get(jr.p).ok_or(malformed("unterminated escape"))?;
            jr.p += 1;
            let single = match esc {
                b'"' => Some(b'"'),
                b'\\' => Some(b'\\'),
                b'/' => Some(b'/'),
                b'b' => Some(0x08),
                b'f' => Some(0x0C),
                b'n' => Some(b'\n'),
                b'r' => Some(b'\r'),
                b't' => Some(b'\t'),
                b'u' => {
                    let u1 = hex4(jr)?;
                    let cp = if (0xD800..=0xDBFF).contains(&u1) {
                        if jr.s.get(jr.p..jr.p + 2) != Some(b"\\u") {
                            return Err(malformed("unpaired high surrogate"));
                        }
                        jr.p += 2;
                        let u2 = hex4(jr)?;
                        if !(0xDC00..=0xDFFF).contains(&u2) {
                            return Err(malformed("invalid low surrogate"));
                        }
                        0x10000 + (((u1 - 0xD800) << 10) | (u2 - 0xDC00))
                    } else if (0xDC00..=0xDFFF).contains(&u1) {
                        return Err(malformed("unexpected low surrogate"));
                    } else {
                        u1
                    };
                    let ch = char::from_u32(cp).ok_or(malformed("invalid Unicode scalar"))?;
                    let mut tmp = [0u8; 4];
                    let enc = ch.encode_utf8(&mut tmp).as_bytes();
                    if n.saturating_add(enc.len()) > dst.len() {
                        return Err(malformed("JSON string exceeds maximum length"));
                    }
                    for &eb in enc {
                        put(dst, n, eb);
                        n += 1;
                    }
                    None
                }
                _ => return Err(malformed("invalid JSON escape")),
            };
            if let Some(b) = single {
                if n >= dst.len() {
                    return Err(malformed("JSON string exceeds maximum length"));
                }
                put(dst, n, b);
                n += 1;
            }
        } else {
            if n >= dst.len() {
                return Err(malformed("JSON string exceeds maximum length"));
            }
            put(dst, n, c);
            n += 1;
        }
    }
    if !is_valid_utf8(dst.get(..n).unwrap_or(&[])) {
        return Err(malformed("invalid UTF-8 in JSON string"));
    }
    Ok(n)
}

/// Parse a JSON string into the arena, validating `valid_text(s, max_len)`.
fn parse_arena_text<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
    max_len: usize,
    err_msg: &'static str,
) -> R<&'static [u8]> {
    let mut b = Buf::new(mem, max_len.min(64))?;
    let r = jr.parse_str(mem, &mut b, max_len)?;
    let slice = b.into_slice();
    if r.len as usize != slice.len() || !valid_text(slice, max_len) {
        return Err(malformed(err_msg));
    }
    Ok(slice)
}

/// Iterate over a JSON object allowing RFC 8259 escapes in keys.
fn read_obj_keys<F>(jr: &mut JsonReader<'_>, mut cb: F) -> R<()>
where
    F: FnMut(&mut JsonReader<'_>, &[u8]) -> R<()>,
{
    jr.expect(b'{')?;
    if jr.peek() == Some(b'}') {
        jr.p += 1;
        return Ok(());
    }
    let mut kbuf = [0u8; 64];
    loop {
        let klen = parse_str_stack(jr, &mut kbuf)?;
        jr.expect(b':')?;
        cb(jr, kbuf.get(..klen).unwrap_or(&[]))?;
        match jr.peek() {
            Some(b',') => jr.p += 1,
            Some(b'}') => {
                jr.p += 1;
                return Ok(());
            }
            _ => return Err(malformed("expected ',' or '}' in JSON object")),
        }
    }
}

/// Skip a JSON string while validating syntax and escapes (zero allocations).
fn skip_json_string(jr: &mut JsonReader<'_>) -> R<()> {
    jr.expect(b'"')?;
    loop {
        let c = *jr.s.get(jr.p).ok_or(malformed("unterminated JSON string"))?;
        jr.p += 1;
        if c == b'"' {
            return Ok(());
        }
        if c < 0x20 {
            return Err(malformed("unescaped control character in JSON string"));
        }
        if c == b'\\' {
            let esc = *jr.s.get(jr.p).ok_or(malformed("unterminated escape"))?;
            jr.p += 1;
            match esc {
                b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => {}
                b'u' => {
                    let u1 = hex4(jr)?;
                    if (0xD800..=0xDBFF).contains(&u1) {
                        if jr.s.get(jr.p..jr.p + 2) != Some(b"\\u") {
                            return Err(malformed("unpaired high surrogate"));
                        }
                        jr.p += 2;
                        let u2 = hex4(jr)?;
                        if !(0xDC00..=0xDFFF).contains(&u2) {
                            return Err(malformed("invalid low surrogate"));
                        }
                    } else if (0xDC00..=0xDFFF).contains(&u1) {
                        return Err(malformed("unexpected low surrogate"));
                    }
                }
                _ => return Err(malformed("invalid JSON escape")),
            }
        }
    }
}

/// Skip any JSON value strictly (used only when `resourceType` is not the first key).
fn skip_json_value(jr: &mut JsonReader<'_>, depth: usize) -> R<()> {
    if depth >= MAX_JSON_DEPTH {
        return Err(limit("JSON nesting depth exceeds limit"));
    }
    match jr.peek() {
        Some(b'"') => skip_json_string(jr),
        Some(b'n') => {
            if !jr.eat_null()? {
                return Err(malformed("expected null"));
            }
            Ok(())
        }
        Some(b't') | Some(b'f') => {
            let _ = jr.parse_bool()?;
            Ok(())
        }
        Some(b'-') | Some(b'0'..=b'9') => {
            let _ = jr.parse_decimal()?;
            Ok(())
        }
        Some(b'[') => {
            jr.p += 1;
            if jr.peek() == Some(b']') {
                jr.p += 1;
                return Ok(());
            }
            loop {
                skip_json_value(jr, depth + 1)?;
                match jr.peek() {
                    Some(b',') => jr.p += 1,
                    Some(b']') => {
                        jr.p += 1;
                        return Ok(());
                    }
                    _ => return Err(malformed("expected ',' or ']' in JSON array")),
                }
            }
        }
        Some(b'{') => {
            jr.p += 1;
            if jr.peek() == Some(b'}') {
                jr.p += 1;
                return Ok(());
            }
            loop {
                skip_json_string(jr)?;
                jr.expect(b':')?;
                skip_json_value(jr, depth + 1)?;
                match jr.peek() {
                    Some(b',') => jr.p += 1,
                    Some(b'}') => {
                        jr.p += 1;
                        return Ok(());
                    }
                    _ => return Err(malformed("expected ',' or '}' in JSON object")),
                }
            }
        }
        _ => Err(malformed("unexpected JSON token")),
    }
}

/// Peek `resourceType` at depth 1 of a FHIR resource object without advancing `jr`.
fn peek_resource_type(jr: &JsonReader<'_>) -> R<u8> {
    let mut scan = JsonReader::new(jr.s);
    scan.p = jr.p;
    scan.expect(b'{')?;
    if scan.peek() == Some(b'}') {
        return Err(malformed("empty FHIR resource object"));
    }
    let mut kbuf = [0u8; 64];
    let mut vbuf = [0u8; 32];
    loop {
        let klen = parse_str_stack(&mut scan, &mut kbuf)?;
        scan.expect(b':')?;
        if kbuf.get(..klen) == Some(b"resourceType") {
            let vlen = parse_str_stack(&mut scan, &mut vbuf)?;
            return match vbuf.get(..vlen).unwrap_or(&[]) {
                b"Patient" => Ok(RT_PATIENT),
                b"Device" => Ok(RT_DEVICE),
                b"Observation" => Ok(RT_OBSERVATION),
                _ => Err(malformed("unsupported resourceType in Shc2CgmAgpBundle")),
            };
        }
        skip_json_value(&mut scan, 1)?;
        match scan.peek() {
            Some(b',') => scan.p += 1,
            Some(b'}') => return Err(malformed("FHIR resource missing resourceType")),
            _ => return Err(malformed("expected ',' or '}' in FHIR resource")),
        }
    }
}

/* -------------------------------------------------------------------------- */
/* Closed FHIR datatype parsers                                               */
/* -------------------------------------------------------------------------- */

/// Parse closed `Meta` object.
/// - `allow_derived_tag == false`: ONLY `profile` (`1..*` valid text URLs <= 256 B).
/// - `allow_derived_tag == true`: `profile` (`0..1` non-empty array) and/or `tag` (`0..1` array of
///   length 1 containing `codec-provenance#codec-derived`).
/// Returns `has_derived_tag`.
fn parse_meta(jr: &mut JsonReader<'_>, allow_derived_tag: bool) -> R<bool> {
    let mut seen_profile = false;
    let mut seen_tag = false;
    let mut has_derived_tag = false;
    let mut sbuf = [0u8; 256];

    read_obj_keys(jr, |r, key| match key {
        b"profile" => {
            if seen_profile {
                return Err(malformed("duplicate meta.profile"));
            }
            seen_profile = true;
            let mut count = 0usize;
            r.read_array(|ra| {
                let n = parse_str_stack(ra, &mut sbuf)?;
                if !valid_text(sbuf.get(..n).unwrap_or(&[]), 256) {
                    return Err(malformed("invalid meta.profile URL"));
                }
                count += 1;
                Ok(())
            })?;
            if count == 0 {
                return Err(malformed("meta.profile must not be empty"));
            }
            Ok(())
        }
        b"tag" if allow_derived_tag => {
            if seen_tag {
                return Err(malformed("duplicate meta.tag"));
            }
            seen_tag = true;
            let mut count = 0usize;
            r.read_array(|ra| {
                if count >= 1 {
                    return Err(malformed("meta.tag supports at most 1 codec-derived tag"));
                }
                let mut sys_buf = [0u8; 128];
                let mut code_buf = [0u8; 64];
                let (sys_len, code_len) = parse_coding_stack(ra, &mut sys_buf, &mut code_buf)?;
                if sys_buf.get(..sys_len) != Some(CODEC_PROV_SYS)
                    || code_buf.get(..code_len) != Some(b"codec-derived")
                {
                    return Err(malformed(
                        "only codec-provenance#codec-derived tag is allowed in meta.tag",
                    ));
                }
                count += 1;
                Ok(())
            })?;
            if count == 0 {
                return Err(malformed("meta.tag must not be empty"));
            }
            has_derived_tag = true;
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in meta")),
    })?;

    if !seen_profile && !seen_tag {
        return Err(malformed("meta must not be empty"));
    }
    Ok(has_derived_tag)
}

/// Parse closed `Shc2CgmIdentifier` (`["system", "value"]`, `value` required).
fn parse_identifier<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
) -> R<(&'static [u8], &'static [u8])> {
    let mut sys: &'static [u8] = &[];
    let mut val: &'static [u8] = &[];
    let mut seen_sys = false;
    let mut seen_val = false;

    read_obj_keys(jr, |r, key| match key {
        b"system" => {
            if seen_sys {
                return Err(malformed("duplicate Identifier.system"));
            }
            seen_sys = true;
            sys = parse_arena_text(mem, r, MAX_ID_LEN, "invalid Identifier.system")?;
            Ok(())
        }
        b"value" => {
            if seen_val {
                return Err(malformed("duplicate Identifier.value"));
            }
            seen_val = true;
            val = parse_arena_text(mem, r, MAX_ID_LEN, "invalid Identifier.value")?;
            Ok(())
        }
        _ => Err(malformed("unknown field in Identifier")),
    })?;

    if !seen_val {
        return Err(malformed("Identifier.value is required"));
    }
    Ok((sys, val))
}

fn parse_single_identifier_array<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
) -> R<(&'static [u8], &'static [u8])> {
    let mut count = 0usize;
    let mut pair: (&'static [u8], &'static [u8]) = (&[], &[]);
    jr.read_array(|ra| {
        if count >= 1 {
            return Err(malformed("identifier array supports at most 1 item"));
        }
        pair = parse_identifier(mem, ra)?;
        count += 1;
        Ok(())
    })?;
    if count != 1 {
        return Err(malformed("identifier array must contain exactly 1 item"));
    }
    Ok(pair)
}

/// Parse closed `Shc2CgmCoding` (`["system", "code", "display"]`, `system` and `code` required).
fn parse_coding_stack(
    jr: &mut JsonReader<'_>,
    sys_buf: &mut [u8],
    code_buf: &mut [u8],
) -> R<(usize, usize)> {
    let mut seen_sys = false;
    let mut seen_code = false;
    let mut seen_disp = false;
    let mut sys_len = 0usize;
    let mut code_len = 0usize;
    let mut disp_buf = [0u8; 256];

    read_obj_keys(jr, |r, key| match key {
        b"system" => {
            if seen_sys {
                return Err(malformed("duplicate Coding.system"));
            }
            seen_sys = true;
            sys_len = parse_str_stack(r, sys_buf)?;
            if !valid_text(sys_buf.get(..sys_len).unwrap_or(&[]), sys_buf.len()) {
                return Err(malformed("invalid Coding.system"));
            }
            Ok(())
        }
        b"code" => {
            if seen_code {
                return Err(malformed("duplicate Coding.code"));
            }
            seen_code = true;
            code_len = parse_str_stack(r, code_buf)?;
            if !valid_text(code_buf.get(..code_len).unwrap_or(&[]), code_buf.len()) {
                return Err(malformed("invalid Coding.code"));
            }
            Ok(())
        }
        b"display" => {
            if seen_disp {
                return Err(malformed("duplicate Coding.display"));
            }
            seen_disp = true;
            let dlen = parse_str_stack(r, &mut disp_buf)?;
            if !valid_text(disp_buf.get(..dlen).unwrap_or(&[]), disp_buf.len()) {
                return Err(malformed("invalid Coding.display"));
            }
            Ok(())
        }
        _ => Err(malformed("unknown field in Coding")),
    })?;

    if !seen_sys || !seen_code {
        return Err(malformed("Coding requires system and code"));
    }
    Ok((sys_len, code_len))
}

/// Parse closed `Shc2CgmCodeableConcept` (`["coding"]` only, `coding` length 1).
fn parse_codeable_concept_stack(
    jr: &mut JsonReader<'_>,
    sys_buf: &mut [u8],
    code_buf: &mut [u8],
) -> R<(usize, usize)> {
    let mut seen_coding = false;
    let mut res = (0usize, 0usize);

    read_obj_keys(jr, |r, key| match key {
        b"coding" => {
            if seen_coding {
                return Err(malformed("duplicate CodeableConcept.coding"));
            }
            seen_coding = true;
            let mut count = 0usize;
            r.read_array(|ra| {
                if count >= 1 {
                    return Err(malformed("CodeableConcept.coding supports exactly 1 item"));
                }
                res = parse_coding_stack(ra, sys_buf, code_buf)?;
                count += 1;
                Ok(())
            })?;
            if count != 1 {
                return Err(malformed("CodeableConcept.coding must contain exactly 1 item"));
            }
            Ok(())
        }
        _ => Err(malformed("unknown field in closed CodeableConcept")),
    })?;

    if !seen_coding {
        return Err(malformed("CodeableConcept.coding is required"));
    }
    Ok(res)
}

/// Parse closed `Reference` (`["reference"]` only) into a stack buffer.
fn parse_reference_stack(jr: &mut JsonReader<'_>, dst: &mut [u8; 512]) -> R<usize> {
    let mut seen_ref = false;
    let mut rlen = 0usize;

    read_obj_keys(jr, |r, key| match key {
        b"reference" => {
            if seen_ref {
                return Err(malformed("duplicate Reference.reference"));
            }
            seen_ref = true;
            rlen = parse_str_stack(r, dst)?;
            if !valid_text(dst.get(..rlen).unwrap_or(&[]), 512) {
                return Err(malformed("invalid Reference.reference"));
            }
            Ok(())
        }
        _ => Err(malformed("unknown field in Reference")),
    })?;

    if !seen_ref {
        return Err(malformed("Reference.reference is required"));
    }
    Ok(rlen)
}

#[derive(Clone, Copy, Default)]
struct ParsedQty {
    dec: Decimal,
    raw_is_int: bool,
    unit: [u8; 16],
    unit_len: usize,
    code: [u8; 16],
    code_len: usize,
}

/// Parse closed `Shc2CgmQuantity` (`["value", "unit", "system", "code"]`, UCUM system).
fn parse_ucum_quantity(jr: &mut JsonReader<'_>) -> R<ParsedQty> {
    let mut q = ParsedQty::default();
    let mut seen_val = false;
    let mut seen_unit = false;
    let mut seen_sys = false;
    let mut seen_code = false;
    let mut sys_buf = [0u8; 64];

    read_obj_keys(jr, |r, key| match key {
        b"value" => {
            if seen_val {
                return Err(malformed("duplicate Quantity.value"));
            }
            seen_val = true;
            r.skip_ws();
            let p0 = r.p;
            let dec = r.parse_decimal()?;
            let p1 = r.p;
            let raw = r.s.get(p0..p1).unwrap_or(&[]);
            let mut is_int = !raw.is_empty();
            for &b in raw {
                if !b.is_ascii_digit() {
                    is_int = false;
                    break;
                }
            }
            q.dec = dec;
            q.raw_is_int = is_int;
            Ok(())
        }
        b"unit" => {
            if seen_unit {
                return Err(malformed("duplicate Quantity.unit"));
            }
            seen_unit = true;
            q.unit_len = parse_str_stack(r, &mut q.unit)?;
            if !valid_text(q.unit.get(..q.unit_len).unwrap_or(&[]), 16) {
                return Err(malformed("invalid Quantity.unit"));
            }
            Ok(())
        }
        b"system" => {
            if seen_sys {
                return Err(malformed("duplicate Quantity.system"));
            }
            seen_sys = true;
            let slen = parse_str_stack(r, &mut sys_buf)?;
            if sys_buf.get(..slen) != Some(UCUM_SYS) {
                return Err(malformed("Quantity.system must be http://unitsofmeasure.org"));
            }
            Ok(())
        }
        b"code" => {
            if seen_code {
                return Err(malformed("duplicate Quantity.code"));
            }
            seen_code = true;
            q.code_len = parse_str_stack(r, &mut q.code)?;
            if !valid_text(q.code.get(..q.code_len).unwrap_or(&[]), 16) {
                return Err(malformed("invalid Quantity.code"));
            }
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in Quantity")),
    })?;

    if !seen_val || !seen_unit || !seen_sys || !seen_code {
        return Err(malformed("Quantity requires value, unit, system, and code"));
    }
    Ok(q)
}

#[derive(Clone, Copy, Default)]
struct ParsedPeriod {
    start_secs: u32,
    start_off: i16,
    end_secs: u32,
    end_off: i16,
}

/// Parse closed `Shc2CgmPeriod` (`["start", "end"]`, both required strict FHIR dateTimes).
fn parse_period(jr: &mut JsonReader<'_>) -> R<ParsedPeriod> {
    let mut p = ParsedPeriod::default();
    let mut seen_start = false;
    let mut seen_end = false;
    let mut tbuf = [0u8; 32];

    read_obj_keys(jr, |r, key| match key {
        b"start" => {
            if seen_start {
                return Err(malformed("duplicate Period.start"));
            }
            seen_start = true;
            let n = parse_str_stack(r, &mut tbuf)?;
            let (secs, _ss, off) = parse_fhir_datetime_secs(tbuf.get(..n).unwrap_or(&[]))
                .ok_or(malformed("invalid effectivePeriod.start"))?;
            p.start_secs = secs;
            p.start_off = off;
            Ok(())
        }
        b"end" => {
            if seen_end {
                return Err(malformed("duplicate Period.end"));
            }
            seen_end = true;
            let n = parse_str_stack(r, &mut tbuf)?;
            let (secs, _ss, off) = parse_fhir_datetime_secs(tbuf.get(..n).unwrap_or(&[]))
                .ok_or(malformed("invalid effectivePeriod.end"))?;
            p.end_secs = secs;
            p.end_off = off;
            Ok(())
        }
        _ => Err(malformed("unknown field in Period")),
    })?;

    if !seen_start || !seen_end {
        return Err(malformed("Period requires start and end"));
    }
    Ok(p)
}

/* -------------------------------------------------------------------------- */
/* Resource parsers & streaming Bundle context                                */
/* -------------------------------------------------------------------------- */

#[derive(Clone, Copy, Default)]
struct EntryMeta {
    full_url: StrRef,
    full_url_hash: u64,
    rt_tag: u8,
    has_id: bool,
    id: StrRef,
    rt_id_hash: u64,
}
impl Pod for EntryMeta {}

#[derive(Clone, Copy, Default)]
struct SummaryRecord {
    present: bool,
    has_derived_tag: bool,
    entry_idx: usize,
    period: ParsedPeriod,
    val: Decimal,
    tir_vals: [Decimal; 5], // [veryLow, low, target, high, veryHigh]
}

struct BundleCtx {
    url_pool: Buf,
    entries: Av<EntryMeta>,
    url_ht: &'static mut [u32],
    id_ht: &'static mut [u32],

    patient_entry: Option<usize>,
    device_entry: Option<usize>,
    summaries: [SummaryRecord; 7],
    panel_member_refs: [StrRef; 6],

    ref_pool: Buf,
    subj_refs: [StrRef; 4],
    n_subj_refs: usize,
    dev_refs: [StrRef; 4],
    n_dev_refs: usize,

    has_first_reading: bool,
    has_nonzero_sec: bool,
    prev_secs: u32,
}

impl BundleCtx {
    fn new<M: Mem>(mem: &mut M) -> R<Self> {
        Ok(Self {
            url_pool: Buf::new(mem, 1024)?,
            entries: Av::with_cap(mem, 64)?,
            url_ht: alloc::<M, u32>(mem, HT_SIZE)?,
            id_ht: alloc::<M, u32>(mem, HT_SIZE)?,
            patient_entry: None,
            device_entry: None,
            summaries: [SummaryRecord::default(); 7],
            panel_member_refs: [StrRef::EMPTY; 6],
            ref_pool: Buf::new(mem, 256)?,
            subj_refs: [StrRef::EMPTY; 4],
            n_subj_refs: 0,
            dev_refs: [StrRef::EMPTY; 4],
            n_dev_refs: 0,
            has_first_reading: false,
            has_nonzero_sec: false,
            prev_secs: 0,
        })
    }

    fn record_subj_ref<M: Mem>(&mut self, mem: &mut M, rbytes: &[u8]) -> R<()> {
        for i in 0..self.n_subj_refs {
            if self.ref_pool.slice_ref(at(&self.subj_refs, i)) == rbytes {
                return Ok(());
            }
        }
        if self.n_subj_refs >= 4 {
            return Err(malformed("too many distinct Observation.subject references"));
        }
        let sr = self.ref_pool.push_str(mem, rbytes)?;
        put(&mut self.subj_refs, self.n_subj_refs, sr);
        self.n_subj_refs += 1;
        Ok(())
    }

    fn record_dev_ref<M: Mem>(&mut self, mem: &mut M, rbytes: &[u8]) -> R<()> {
        for i in 0..self.n_dev_refs {
            if self.ref_pool.slice_ref(at(&self.dev_refs, i)) == rbytes {
                return Ok(());
            }
        }
        if self.n_dev_refs >= 4 {
            return Err(malformed("too many distinct Observation.device references"));
        }
        let sr = self.ref_pool.push_str(mem, rbytes)?;
        put(&mut self.dev_refs, self.n_dev_refs, sr);
        self.n_dev_refs += 1;
        Ok(())
    }

    fn register_entry<M: Mem>(&mut self, mem: &mut M, meta: EntryMeta) -> R<usize> {
        let idx = self.entries.n;
        if idx >= MAX_BUNDLE_ENTRIES {
            return Err(limit("Bundle.entry exceeds maximum entry count"));
        }
        let fu_bytes = self.url_pool.slice_ref(meta.full_url);
        let mut slot = (meta.full_url_hash as usize) & HT_MASK;
        loop {
            let cur = at(self.url_ht, slot);
            if cur == 0 {
                put(self.url_ht, slot, (idx as u32) + 1);
                break;
            }
            let prev = self.entries.get((cur - 1) as usize);
            if prev.full_url_hash == meta.full_url_hash
                && self.url_pool.slice_ref(prev.full_url) == fu_bytes
            {
                return Err(malformed("duplicate Bundle.entry.fullUrl"));
            }
            slot = (slot + 1) & HT_MASK;
        }

        if meta.has_id {
            let id_bytes = self.url_pool.slice_ref(meta.id);
            let mut islot = (meta.rt_id_hash as usize) & HT_MASK;
            loop {
                let cur = at(self.id_ht, islot);
                if cur == 0 {
                    put(self.id_ht, islot, (idx as u32) + 1);
                    break;
                }
                let prev = self.entries.get((cur - 1) as usize);
                if prev.has_id
                    && prev.rt_id_hash == meta.rt_id_hash
                    && prev.rt_tag == meta.rt_tag
                    && self.url_pool.slice_ref(prev.id) == id_bytes
                {
                    return Err(malformed("duplicate ResourceType/id in Bundle"));
                }
                islot = (islot + 1) & HT_MASK;
            }
        }

        self.entries.push(mem, meta)?;
        Ok(idx)
    }

    fn ref_matches_entry(&self, ref_bytes: &[u8], entry_idx: usize) -> bool {
        let e = self.entries.get(entry_idx);
        let fu = self.url_pool.slice_ref(e.full_url);
        if ref_bytes == fu {
            return true;
        }
        if ref_bytes.contains(&b':') {
            return false;
        }
        let rt = rt_name_bytes(e.rt_tag);
        if ref_bytes.len() <= rt.len() + 1 {
            return false;
        }
        if ref_bytes.get(..rt.len()) != Some(rt) || at(ref_bytes, rt.len()) != b'/' {
            return false;
        }
        let ref_id = ref_bytes.get(rt.len() + 1..).unwrap_or(&[]);
        if ref_id.is_empty() || ref_id.contains(&b'/') {
            return false;
        }
        if e.has_id && self.url_pool.slice_ref(e.id) == ref_id {
            return true;
        }
        // Fallback: fullUrl ending in "/<ResourceType>/<id>"
        if fu.len() > ref_bytes.len() {
            let prefix_len = fu.len() - ref_bytes.len();
            if at(fu, prefix_len - 1) == b'/' && fu.get(prefix_len..) == Some(ref_bytes) {
                return true;
            }
        }
        false
    }
}

fn parse_human_name<M: Mem>(mem: &mut M, jr: &mut JsonReader<'_>, rec: &mut Record) -> R<()> {
    let mut seen_fam = false;
    let mut seen_giv = false;

    read_obj_keys(jr, |r, key| match key {
        b"family" => {
            if seen_fam {
                return Err(malformed("duplicate HumanName.family"));
            }
            seen_fam = true;
            rec.pat_family = parse_arena_text(mem, r, MAX_NAME_LEN, "invalid HumanName.family")?;
            Ok(())
        }
        b"given" => {
            if seen_giv {
                return Err(malformed("duplicate HumanName.given"));
            }
            seen_giv = true;
            let mut cnt = 0usize;
            r.read_array(|ra| {
                if cnt >= MAX_GIVEN {
                    return Err(malformed("HumanName.given exceeds 4 entries"));
                }
                let g = parse_arena_text(mem, ra, MAX_NAME_LEN, "invalid HumanName.given entry")?;
                put(&mut rec.pat_given, cnt, g);
                cnt += 1;
                Ok(())
            })?;
            if cnt == 0 {
                return Err(malformed("HumanName.given must not be empty"));
            }
            rec.pat_ngiven = cnt;
            Ok(())
        }
        _ => Err(malformed("unknown field in HumanName")),
    })?;

    if !seen_fam && !seen_giv {
        return Err(malformed("HumanName requires family or given"));
    }
    Ok(())
}

fn parse_patient_resource<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
    ctx: &mut BundleCtx,
    rec: &mut Record,
) -> R<(bool, StrRef)> {
    if ctx.patient_entry.is_some() {
        return Err(malformed("Shc2CgmAgpBundle allows exactly 1 Patient entry"));
    }
    let mut seen_rt = false;
    let mut seen_id = false;
    let mut seen_meta = false;
    let mut seen_ident = false;
    let mut seen_name = false;
    let mut seen_gender = false;
    let mut seen_bd = false;
    let mut res_id = StrRef::EMPTY;
    let mut sbuf = [0u8; 64];

    read_obj_keys(jr, |r, key| match key {
        b"resourceType" => {
            if seen_rt {
                return Err(malformed("duplicate Patient.resourceType"));
            }
            seen_rt = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            if sbuf.get(..n) != Some(b"Patient") {
                return Err(malformed("expected Patient resourceType"));
            }
            Ok(())
        }
        b"id" => {
            if seen_id {
                return Err(malformed("duplicate Patient.id"));
            }
            seen_id = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            let id_s = core::str::from_utf8(sbuf.get(..n).unwrap_or(&[]))
                .map_err(|_| malformed("invalid Patient.id"))?;
            if !is_valid_fhir_id(id_s) {
                return Err(malformed("invalid FHIR Patient.id"));
            }
            res_id = ctx.url_pool.push_str(mem, id_s.as_bytes())?;
            Ok(())
        }
        b"meta" => {
            if seen_meta {
                return Err(malformed("duplicate Patient.meta"));
            }
            seen_meta = true;
            let _ = parse_meta(r, false)?;
            Ok(())
        }
        b"identifier" => {
            if seen_ident {
                return Err(malformed("duplicate Patient.identifier"));
            }
            seen_ident = true;
            let (sys, val) = parse_single_identifier_array(mem, r)?;
            rec.pat_id_sys = sys;
            rec.pat_id_val = val;
            Ok(())
        }
        b"name" => {
            if seen_name {
                return Err(malformed("duplicate Patient.name"));
            }
            seen_name = true;
            let mut cnt = 0usize;
            r.read_array(|ra| {
                if cnt >= 1 {
                    return Err(malformed("Patient.name supports at most 1 item"));
                }
                parse_human_name(mem, ra, rec)?;
                cnt += 1;
                Ok(())
            })?;
            if cnt != 1 {
                return Err(malformed("Patient.name must contain exactly 1 item"));
            }
            Ok(())
        }
        b"gender" => {
            if seen_gender {
                return Err(malformed("duplicate Patient.gender"));
            }
            seen_gender = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            rec.pat_gender = match sbuf.get(..n).unwrap_or(&[]) {
                b"male" => GENDER_MALE,
                b"female" => GENDER_FEMALE,
                b"other" => GENDER_OTHER,
                b"unknown" => GENDER_UNKNOWN,
                _ => return Err(malformed("invalid Patient.gender")),
            };
            Ok(())
        }
        b"birthDate" => {
            if seen_bd {
                return Err(malformed("duplicate Patient.birthDate"));
            }
            seen_bd = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            let bd = parse_birth_date(sbuf.get(..n).unwrap_or(&[]))
                .ok_or(malformed("invalid Patient.birthDate"))?;
            rec.pat_birth_day = bd;
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in closed Patient")),
    })?;

    rec.has_patient = seen_ident || seen_name || seen_gender || seen_bd;
    Ok((seen_id, res_id))
}

fn parse_udi_carrier<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
) -> R<(&'static [u8], &'static [u8])> {
    let mut di: &'static [u8] = &[];
    let mut hrf: &'static [u8] = &[];
    let mut seen_di = false;
    let mut seen_hrf = false;

    read_obj_keys(jr, |r, key| match key {
        b"deviceIdentifier" => {
            if seen_di {
                return Err(malformed("duplicate UdiCarrier.deviceIdentifier"));
            }
            seen_di = true;
            di = parse_arena_text(mem, r, MAX_UDI_LEN, "invalid UdiCarrier.deviceIdentifier")?;
            Ok(())
        }
        b"carrierHRF" => {
            if seen_hrf {
                return Err(malformed("duplicate UdiCarrier.carrierHRF"));
            }
            seen_hrf = true;
            hrf = parse_arena_text(mem, r, MAX_UDI_LEN, "invalid UdiCarrier.carrierHRF")?;
            Ok(())
        }
        _ => Err(malformed("unknown field in UdiCarrier")),
    })?;

    if !seen_di && !seen_hrf {
        return Err(malformed("UdiCarrier requires deviceIdentifier or carrierHRF"));
    }
    Ok((di, hrf))
}

fn parse_device_name<M: Mem>(mem: &mut M, jr: &mut JsonReader<'_>) -> R<&'static [u8]> {
    let mut name: Option<&'static [u8]> = None;
    let mut seen_type = false;
    let mut tbuf = [0u8; 32];

    read_obj_keys(jr, |r, key| match key {
        b"name" => {
            if name.is_some() {
                return Err(malformed("duplicate Device.deviceName.name"));
            }
            name = Some(parse_arena_text(
                mem,
                r,
                MAX_DEVICE_NAME_LEN,
                "invalid Device.deviceName.name",
            )?);
            Ok(())
        }
        b"type" => {
            if seen_type {
                return Err(malformed("duplicate Device.deviceName.type"));
            }
            seen_type = true;
            let n = parse_str_stack(r, &mut tbuf)?;
            if tbuf.get(..n) != Some(b"user-friendly-name") {
                return Err(malformed(
                    "Device.deviceName.type must be \"user-friendly-name\"",
                ));
            }
            Ok(())
        }
        _ => Err(malformed("unknown field in Device.deviceName")),
    })?;

    if !seen_type {
        return Err(malformed("Device.deviceName.type is required"));
    }
    name.ok_or(malformed("Device.deviceName.name is required"))
}

fn parse_device_resource<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
    ctx: &mut BundleCtx,
    rec: &mut Record,
) -> R<(bool, StrRef)> {
    if ctx.device_entry.is_some() {
        return Err(malformed("Shc2CgmAgpBundle allows at most 1 Device entry"));
    }
    let mut seen_rt = false;
    let mut seen_id = false;
    let mut seen_meta = false;
    let mut seen_ident = false;
    let mut seen_udi = false;
    let mut seen_mfr = false;
    let mut seen_serial = false;
    let mut seen_model = false;
    let mut seen_name = false;
    let mut res_id = StrRef::EMPTY;
    let mut sbuf = [0u8; 64];

    read_obj_keys(jr, |r, key| match key {
        b"resourceType" => {
            if seen_rt {
                return Err(malformed("duplicate Device.resourceType"));
            }
            seen_rt = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            if sbuf.get(..n) != Some(b"Device") {
                return Err(malformed("expected Device resourceType"));
            }
            Ok(())
        }
        b"id" => {
            if seen_id {
                return Err(malformed("duplicate Device.id"));
            }
            seen_id = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            let id_s = core::str::from_utf8(sbuf.get(..n).unwrap_or(&[]))
                .map_err(|_| malformed("invalid Device.id"))?;
            if !is_valid_fhir_id(id_s) {
                return Err(malformed("invalid FHIR Device.id"));
            }
            res_id = ctx.url_pool.push_str(mem, id_s.as_bytes())?;
            Ok(())
        }
        b"meta" => {
            if seen_meta {
                return Err(malformed("duplicate Device.meta"));
            }
            seen_meta = true;
            let _ = parse_meta(r, false)?;
            Ok(())
        }
        b"identifier" => {
            if seen_ident {
                return Err(malformed("duplicate Device.identifier"));
            }
            seen_ident = true;
            let (sys, val) = parse_single_identifier_array(mem, r)?;
            rec.dev_id_sys = sys;
            rec.dev_id_val = val;
            Ok(())
        }
        b"udiCarrier" => {
            if seen_udi {
                return Err(malformed("duplicate Device.udiCarrier"));
            }
            seen_udi = true;
            let mut cnt = 0usize;
            r.read_array(|ra| {
                if cnt >= 1 {
                    return Err(malformed("Device.udiCarrier supports at most 1 item"));
                }
                let (di, hrf) = parse_udi_carrier(mem, ra)?;
                rec.dev_udi_di = di;
                rec.dev_udi_hrf = hrf;
                cnt += 1;
                Ok(())
            })?;
            if cnt != 1 {
                return Err(malformed("Device.udiCarrier must contain exactly 1 item"));
            }
            Ok(())
        }
        b"manufacturer" => {
            if seen_mfr {
                return Err(malformed("duplicate Device.manufacturer"));
            }
            seen_mfr = true;
            rec.dev_manufacturer =
                parse_arena_text(mem, r, MAX_DEVICE_META_LEN, "invalid Device.manufacturer")?;
            Ok(())
        }
        b"serialNumber" => {
            if seen_serial {
                return Err(malformed("duplicate Device.serialNumber"));
            }
            seen_serial = true;
            rec.dev_serial =
                parse_arena_text(mem, r, MAX_DEVICE_META_LEN, "invalid Device.serialNumber")?;
            Ok(())
        }
        b"modelNumber" => {
            if seen_model {
                return Err(malformed("duplicate Device.modelNumber"));
            }
            seen_model = true;
            rec.dev_model =
                parse_arena_text(mem, r, MAX_DEVICE_META_LEN, "invalid Device.modelNumber")?;
            Ok(())
        }
        b"deviceName" => {
            if seen_name {
                return Err(malformed("duplicate Device.deviceName"));
            }
            seen_name = true;
            let mut cnt = 0usize;
            r.read_array(|ra| {
                if cnt >= 1 {
                    return Err(malformed("Device.deviceName supports at most 1 item"));
                }
                rec.dev_name = parse_device_name(mem, ra)?;
                cnt += 1;
                Ok(())
            })?;
            if cnt != 1 {
                return Err(malformed("Device.deviceName must contain exactly 1 item"));
            }
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in closed Device")),
    })?;

    if !seen_ident || !seen_name {
        return Err(malformed("Device requires identifier and deviceName"));
    }
    rec.has_device = true;
    Ok((seen_id, res_id))
}

#[derive(Clone, Copy)]
enum ObsOutcome {
    Reading,
    Summary(usize), // index 0..=6
}

fn parse_observation_resource<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
    ctx: &mut BundleCtx,
    rec: &mut Record,
) -> R<(bool, StrRef, ObsOutcome)> {
    let mut seen_rt = false;
    let mut seen_id = false;
    let mut seen_meta = false;
    let mut has_derived_tag = false;
    let mut seen_status = false;
    let mut seen_cat = false;
    let mut seen_code = false;
    let mut seen_subj = false;
    let mut seen_dev = false;
    let mut seen_eff_dt = false;
    let mut seen_eff_per = false;
    let mut seen_val_qty = false;
    let mut seen_has_member = false;
    let mut seen_comp = false;

    let mut res_id = StrRef::EMPTY;
    let mut code_sys = [0u8; 64];
    let mut code_buf = [0u8; 32];
    let mut code_sys_len = 0usize;
    let mut code_len = 0usize;

    let mut eff_secs = 0u32;
    let mut eff_ss = 0u8;
    let mut eff_off = 0i16;
    let mut eff_period = ParsedPeriod::default();
    let mut qty = ParsedQty::default();

    let mut member_refs = [StrRef::EMPTY; 6];
    let mut member_cnt = 0usize;

    let mut tir_vals = [Decimal::default(); 5];
    let mut tir_mask = 0u8;
    let mut comp_cnt = 0usize;

    let mut sbuf = [0u8; 64];
    let mut ref_buf = [0u8; 512];

    read_obj_keys(jr, |r, key| match key {
        b"resourceType" => {
            if seen_rt {
                return Err(malformed("duplicate Observation.resourceType"));
            }
            seen_rt = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            if sbuf.get(..n) != Some(b"Observation") {
                return Err(malformed("expected Observation resourceType"));
            }
            Ok(())
        }
        b"id" => {
            if seen_id {
                return Err(malformed("duplicate Observation.id"));
            }
            seen_id = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            let id_s = core::str::from_utf8(sbuf.get(..n).unwrap_or(&[]))
                .map_err(|_| malformed("invalid Observation.id"))?;
            if !is_valid_fhir_id(id_s) {
                return Err(malformed("invalid FHIR Observation.id"));
            }
            res_id = ctx.url_pool.push_str(mem, id_s.as_bytes())?;
            Ok(())
        }
        b"meta" => {
            if seen_meta {
                return Err(malformed("duplicate Observation.meta"));
            }
            seen_meta = true;
            has_derived_tag = parse_meta(r, true)?;
            Ok(())
        }
        b"status" => {
            if seen_status {
                return Err(malformed("duplicate Observation.status"));
            }
            seen_status = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            if sbuf.get(..n) != Some(b"final") {
                return Err(malformed("Observation.status must be \"final\""));
            }
            Ok(())
        }
        b"category" => {
            if seen_cat {
                return Err(malformed("duplicate Observation.category"));
            }
            seen_cat = true;
            let mut cnt = 0usize;
            let mut csys = [0u8; 96];
            let mut ccode = [0u8; 32];
            r.read_array(|ra| {
                if cnt >= 1 {
                    return Err(malformed("Observation.category must contain exactly 1 item"));
                }
                let (sl, cl) = parse_codeable_concept_stack(ra, &mut csys, &mut ccode)?;
                if csys.get(..sl) != Some(OBS_CAT_SYS) || ccode.get(..cl) != Some(b"laboratory") {
                    return Err(malformed(
                        "Observation.category must be observation-category#laboratory",
                    ));
                }
                cnt += 1;
                Ok(())
            })?;
            if cnt != 1 {
                return Err(malformed("Observation.category must contain exactly 1 item"));
            }
            Ok(())
        }
        b"code" => {
            if seen_code {
                return Err(malformed("duplicate Observation.code"));
            }
            seen_code = true;
            let (sl, cl) = parse_codeable_concept_stack(r, &mut code_sys, &mut code_buf)?;
            code_sys_len = sl;
            code_len = cl;
            Ok(())
        }
        b"subject" => {
            if seen_subj {
                return Err(malformed("duplicate Observation.subject"));
            }
            seen_subj = true;
            let rlen = parse_reference_stack(r, &mut ref_buf)?;
            ctx.record_subj_ref(mem, ref_buf.get(..rlen).unwrap_or(&[]))?;
            Ok(())
        }
        b"device" => {
            if seen_dev {
                return Err(malformed("duplicate Observation.device"));
            }
            seen_dev = true;
            let rlen = parse_reference_stack(r, &mut ref_buf)?;
            ctx.record_dev_ref(mem, ref_buf.get(..rlen).unwrap_or(&[]))?;
            Ok(())
        }
        b"effectiveDateTime" => {
            if seen_eff_dt || seen_eff_per {
                return Err(malformed("duplicate Observation.effective[x]"));
            }
            seen_eff_dt = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            let (secs, ss, off) = parse_fhir_datetime_secs(sbuf.get(..n).unwrap_or(&[]))
                .ok_or(malformed("invalid Observation.effectiveDateTime"))?;
            eff_secs = secs;
            eff_ss = ss;
            eff_off = off;
            Ok(())
        }
        b"effectivePeriod" => {
            if seen_eff_dt || seen_eff_per {
                return Err(malformed("duplicate Observation.effective[x]"));
            }
            seen_eff_per = true;
            eff_period = parse_period(r)?;
            Ok(())
        }
        b"valueQuantity" => {
            if seen_val_qty {
                return Err(malformed("duplicate Observation.valueQuantity"));
            }
            seen_val_qty = true;
            qty = parse_ucum_quantity(r)?;
            Ok(())
        }
        b"hasMember" => {
            if seen_has_member {
                return Err(malformed("duplicate Observation.hasMember"));
            }
            seen_has_member = true;
            r.read_array(|ra| {
                if member_cnt >= 6 {
                    return Err(malformed("cgm-summary.hasMember must have exactly 6 items"));
                }
                let rlen = parse_reference_stack(ra, &mut ref_buf)?;
                let sr = ctx.ref_pool.push_str(mem, ref_buf.get(..rlen).unwrap_or(&[]))?;
                put(&mut member_refs, member_cnt, sr);
                member_cnt += 1;
                Ok(())
            })?;
            Ok(())
        }
        b"component" => {
            if seen_comp {
                return Err(malformed("duplicate Observation.component"));
            }
            seen_comp = true;
            r.read_array(|ra| {
                if comp_cnt >= 5 {
                    return Err(malformed(
                        "times-in-ranges.component must contain exactly 5 items",
                    ));
                }
                let mut c_seen_code = false;
                let mut c_seen_val = false;
                let mut c_sys = [0u8; 64];
                let mut c_code = [0u8; 32];
                let mut c_sys_len = 0usize;
                let mut c_code_len = 0usize;
                let mut c_qty = ParsedQty::default();
                read_obj_keys(ra, |rc, ckey| match ckey {
                    b"code" => {
                        if c_seen_code {
                            return Err(malformed("duplicate component.code"));
                        }
                        c_seen_code = true;
                        let (sl, cl) =
                            parse_codeable_concept_stack(rc, &mut c_sys, &mut c_code)?;
                        c_sys_len = sl;
                        c_code_len = cl;
                        Ok(())
                    }
                    b"valueQuantity" => {
                        if c_seen_val {
                            return Err(malformed("duplicate component.valueQuantity"));
                        }
                        c_seen_val = true;
                        c_qty = parse_ucum_quantity(rc)?;
                        Ok(())
                    }
                    _ => Err(malformed("unknown field in Observation.component")),
                })?;
                if !c_seen_code || !c_seen_val {
                    return Err(malformed("Observation.component requires code and valueQuantity"));
                }
                if c_sys.get(..c_sys_len) != Some(LOINC_SYS) {
                    return Err(malformed("TIR component.code must use LOINC"));
                }
                if c_qty.code.get(..c_qty.code_len) != Some(b"%")
                    || c_qty.unit.get(..c_qty.unit_len) != Some(b"%")
                {
                    return Err(malformed("TIR component.valueQuantity must use UCUM %"));
                }
                let idx = match c_code.get(..c_code_len).unwrap_or(&[]) {
                    b"104642-4" => 0usize,
                    b"104641-6" => 1usize,
                    b"97510-2" => 2usize,
                    b"104640-8" => 3usize,
                    b"104639-0" => 4usize,
                    _ => return Err(malformed("unknown TIR component LOINC code")),
                };
                let bit = 1u8 << idx;
                if (tir_mask & bit) != 0 {
                    return Err(malformed("duplicate TIR component code"));
                }
                tir_mask |= bit;
                put(&mut tir_vals, idx, c_qty.dec);
                comp_cnt += 1;
                Ok(())
            })?;
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in closed Observation")),
    })?;

    if !seen_status || !seen_cat || !seen_code || !seen_subj {
        return Err(malformed(
            "Observation requires status, category, code, and subject",
        ));
    }
    if code_sys.get(..code_sys_len) != Some(LOINC_SYS) {
        return Err(malformed("Observation.code must use http://loinc.org"));
    }

    let code = code_buf.get(..code_len).unwrap_or(&[]);
    let unit = qty.unit.get(..qty.unit_len).unwrap_or(&[]);
    let ucode = qty.code.get(..qty.code_len).unwrap_or(&[]);

    if code == b"99504-3" {
        // Raw interstitial glucose reading (`Shc2CgmAgpSensorReading`)
        if has_derived_tag || !seen_eff_dt || seen_eff_per || !seen_val_qty || seen_has_member || seen_comp {
            return Err(malformed("invalid structure for CGM sensor reading Observation"));
        }
        if ucode != b"mg/dL" || (unit != b"mg/dl" && unit != b"mg/dL") {
            return Err(malformed("CGM reading valueQuantity must use UCUM mg/dL"));
        }
        if !qty.raw_is_int
            || qty.dec.neg
            || qty.dec.scale != 0
            || qty.dec.mantissa < MIN_MGDL as u64
            || qty.dec.mantissa > MAX_MGDL as u64
        {
            return Err(malformed(
                "CGM reading valueQuantity.value must be an integer in 20..600 mg/dL",
            ));
        }
        if rec.values.n >= MAX_READINGS {
            return Err(limit("readings count exceeds 16384"));
        }
        if !ctx.has_first_reading {
            ctx.has_first_reading = true;
            rec.utc_offset_min = eff_off;
            ctx.prev_secs = eff_secs;
        } else {
            if eff_off != rec.utc_offset_min {
                return Err(malformed("mixed UTC offsets across CGM readings"));
            }
            if eff_secs <= ctx.prev_secs {
                return Err(malformed("CGM reading timestamps must be strictly increasing"));
            }
            ctx.prev_secs = eff_secs;
        }
        if eff_ss != 0 {
            ctx.has_nonzero_sec = true;
        }
        rec.times.push(mem, eff_secs)?;
        rec.values.push(mem, qty.dec.mantissa as u16)?;
        return Ok((seen_id, res_id, ObsOutcome::Reading));
    }

    // Derived AGP summary Observations (7 profiles)
    if seen_dev || seen_eff_dt || !seen_eff_per {
        return Err(malformed(
            "CGM summary Observation requires effectivePeriod and forbids device/effectiveDateTime",
        ));
    }

    let slot: usize = match code {
        b"107931-8" => {
            if seen_val_qty || seen_comp || !seen_has_member || member_cnt != 6 {
                return Err(malformed(
                    "cgm-summary panel requires exactly 6 hasMember references",
                ));
            }
            ctx.panel_member_refs = member_refs;
            0
        }
        b"97507-8" => {
            if !seen_val_qty || seen_has_member || seen_comp {
                return Err(malformed("mean-glucose requires valueQuantity"));
            }
            if ucode != b"mg/dL" || (unit != b"mg/dl" && unit != b"mg/dL") {
                return Err(malformed("mean-glucose valueQuantity must use UCUM mg/dL"));
            }
            1
        }
        b"106793-3" => {
            if seen_val_qty || seen_has_member || !seen_comp || comp_cnt != 5 || tir_mask != 0b1_1111
            {
                return Err(malformed(
                    "times-in-ranges requires all 5 standard TIR components",
                ));
            }
            2
        }
        b"97506-0" => {
            if !seen_val_qty || seen_has_member || seen_comp || ucode != b"%" || unit != b"%" {
                return Err(malformed("gmi requires UCUM % valueQuantity"));
            }
            3
        }
        b"104638-2" => {
            if !seen_val_qty || seen_has_member || seen_comp || ucode != b"%" || unit != b"%" {
                return Err(malformed("cv requires UCUM % valueQuantity"));
            }
            4
        }
        b"104636-6" => {
            if !seen_val_qty
                || seen_has_member
                || seen_comp
                || ucode != b"d"
                || (unit != b"d" && unit != b"day" && unit != b"days")
            {
                return Err(malformed("days-of-wear requires UCUM d valueQuantity"));
            }
            5
        }
        b"104637-4" => {
            if !seen_val_qty || seen_has_member || seen_comp || ucode != b"%" || unit != b"%" {
                return Err(malformed(
                    "sensor-active-percentage requires UCUM % valueQuantity",
                ));
            }
            6
        }
        _ => return Err(malformed("unsupported Observation.code in Shc2CgmAgpBundle")),
    };

    if at(&ctx.summaries, slot).present {
        return Err(malformed("duplicate CGM summary Observation in Bundle"));
    }
    put(
        &mut ctx.summaries,
        slot,
        SummaryRecord {
            present: true,
            has_derived_tag,
            entry_idx: 0, // filled by caller after register_entry
            period: eff_period,
            val: qty.dec,
            tir_vals,
        },
    );
    Ok((seen_id, res_id, ObsOutcome::Summary(slot)))
}

fn parse_shlink<M: Mem>(mem: &mut M, jr: &mut JsonReader<'_>) -> R<ShLink> {
    let mut url: Option<&'static [u8]> = None;
    let mut key: Option<&'static [u8]> = None;
    let mut exp: Option<u64> = None;
    let mut flag: Option<&'static [u8]> = None;
    let mut label: Option<&'static [u8]> = None;
    let mut seen_exp = false;
    let mut seen_flag = false;
    let mut seen_label = false;
    let mut seen_v = false;

    read_obj_keys(jr, |r, k| match k {
        b"url" => {
            if url.is_some() {
                return Err(malformed("duplicate shlink.url"));
            }
            url = Some(parse_arena_text(mem, r, MAX_SHL_URL, "invalid shlink.url")?);
            Ok(())
        }
        b"key" => {
            if key.is_some() {
                return Err(malformed("duplicate shlink.key"));
            }
            key = Some(parse_arena_text(mem, r, MAX_SHL_KEY, "invalid shlink.key")?);
            Ok(())
        }
        b"exp" => {
            if seen_exp {
                return Err(malformed("duplicate shlink.exp"));
            }
            seen_exp = true;
            let v = r.parse_u64()?;
            if v > MAX_SAFE_INT {
                return Err(malformed("shlink.exp exceeds MAX_SAFE_INTEGER"));
            }
            exp = Some(v);
            Ok(())
        }
        b"flag" => {
            if seen_flag {
                return Err(malformed("duplicate shlink.flag"));
            }
            seen_flag = true;
            flag = Some(parse_arena_text(
                mem,
                r,
                MAX_SHL_FLAG,
                "invalid shlink.flag",
            )?);
            Ok(())
        }
        b"label" => {
            if seen_label {
                return Err(malformed("duplicate shlink.label"));
            }
            seen_label = true;
            label = Some(parse_arena_text(
                mem,
                r,
                MAX_SHL_LABEL,
                "invalid shlink.label",
            )?);
            Ok(())
        }
        b"v" => {
            if seen_v {
                return Err(malformed("duplicate shlink.v"));
            }
            seen_v = true;
            let v = r.parse_u64()?;
            if v != 1 {
                return Err(malformed("shlink.v must be 1"));
            }
            Ok(())
        }
        _ => Err(malformed("unknown field in shlink")),
    })?;

    Ok(ShLink {
        url: url.ok_or(malformed("shlink.url is required"))?,
        key: key.ok_or(malformed("shlink.key is required"))?,
        exp,
        flag,
        label,
    })
}

fn parse_bundle<M: Mem>(mem: &mut M, jr: &mut JsonReader<'_>, rec: &mut Record) -> R<()> {
    let mut ctx = BundleCtx::new(mem)?;
    let mut seen_rt = false;
    let mut seen_id = false;
    let mut seen_meta = false;
    let mut seen_ident = false;
    let mut seen_type = false;
    let mut seen_ts = false;
    let mut seen_entry = false;
    let mut sbuf = [0u8; 64];

    read_obj_keys(jr, |r, key| match key {
        b"resourceType" => {
            if seen_rt {
                return Err(malformed("duplicate Bundle.resourceType"));
            }
            seen_rt = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            if sbuf.get(..n) != Some(b"Bundle") {
                return Err(malformed("bundle.resourceType must be \"Bundle\""));
            }
            Ok(())
        }
        b"id" => {
            if seen_id {
                return Err(malformed("duplicate Bundle.id"));
            }
            seen_id = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            let id_s = core::str::from_utf8(sbuf.get(..n).unwrap_or(&[]))
                .map_err(|_| malformed("invalid Bundle.id"))?;
            if !is_valid_fhir_id(id_s) {
                return Err(malformed("invalid FHIR Bundle.id"));
            }
            Ok(())
        }
        b"meta" => {
            if seen_meta {
                return Err(malformed("duplicate Bundle.meta"));
            }
            seen_meta = true;
            let _ = parse_meta(r, false)?;
            Ok(())
        }
        b"identifier" => {
            if seen_ident {
                return Err(malformed("duplicate Bundle.identifier"));
            }
            seen_ident = true;
            let (sys, val) = parse_identifier(mem, r)?;
            rec.bundle_id_sys = sys;
            rec.bundle_id_val = val;
            Ok(())
        }
        b"type" => {
            if seen_type {
                return Err(malformed("duplicate Bundle.type"));
            }
            seen_type = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            if sbuf.get(..n) != Some(b"collection") {
                return Err(malformed("Bundle.type must be \"collection\""));
            }
            Ok(())
        }
        b"timestamp" => {
            if seen_ts {
                return Err(malformed("duplicate Bundle.timestamp"));
            }
            seen_ts = true;
            let ts = parse_arena_text(mem, r, MAX_TIMESTAMP_LEN, "invalid Bundle.timestamp")?;
            if !is_valid_fhir_instant(ts) {
                return Err(malformed("Bundle.timestamp must be a valid FHIR instant"));
            }
            rec.bundle_timestamp = ts;
            Ok(())
        }
        b"entry" => {
            if seen_entry {
                return Err(malformed("duplicate Bundle.entry"));
            }
            seen_entry = true;
            let mut fu_buf = [0u8; 512];
            r.read_array(|ra| {
                let mut e_seen_fu = false;
                let mut e_seen_res = false;
                let mut full_url = StrRef::EMPTY;
                let mut full_url_hash = 0u64;
                let mut rt_tag = 0u8;
                let mut has_id = false;
                let mut res_id = StrRef::EMPTY;
                let mut summary_slot: Option<usize> = None;

                read_obj_keys(ra, |re, ekey| match ekey {
                    b"fullUrl" => {
                        if e_seen_fu {
                            return Err(malformed("duplicate Bundle.entry.fullUrl"));
                        }
                        e_seen_fu = true;
                        let n = parse_str_stack(re, &mut fu_buf)?;
                        let fu = fu_buf.get(..n).unwrap_or(&[]);
                        if !valid_text(fu, 512) {
                            return Err(malformed("invalid Bundle.entry.fullUrl"));
                        }
                        full_url_hash = fnv1a_64(fu);
                        full_url = ctx.url_pool.push_str(mem, fu)?;
                        Ok(())
                    }
                    b"resource" => {
                        if e_seen_res {
                            return Err(malformed("duplicate Bundle.entry.resource"));
                        }
                        e_seen_res = true;
                        rt_tag = peek_resource_type(re)?;
                        match rt_tag {
                            RT_PATIENT => {
                                let (hi, rid) = parse_patient_resource(mem, re, &mut ctx, rec)?;
                                has_id = hi;
                                res_id = rid;
                            }
                            RT_DEVICE => {
                                let (hi, rid) = parse_device_resource(mem, re, &mut ctx, rec)?;
                                has_id = hi;
                                res_id = rid;
                            }
                            RT_OBSERVATION => {
                                let (hi, rid, outc) =
                                    parse_observation_resource(mem, re, &mut ctx, rec)?;
                                has_id = hi;
                                res_id = rid;
                                if let ObsOutcome::Summary(slot) = outc {
                                    summary_slot = Some(slot);
                                }
                            }
                            _ => return Err(malformed("unsupported resourceType")),
                        }
                        Ok(())
                    }
                    _ => Err(malformed("unknown field in Bundle.entry")),
                })?;

                if !e_seen_fu || !e_seen_res {
                    return Err(malformed("Bundle.entry requires fullUrl and resource"));
                }

                let rt_id_hash = if has_id {
                    fnv1a_64_rt_id(rt_tag, ctx.url_pool.slice_ref(res_id))
                } else {
                    0
                };
                let idx = ctx.register_entry(
                    mem,
                    EntryMeta {
                        full_url,
                        full_url_hash,
                        rt_tag,
                        has_id,
                        id: res_id,
                        rt_id_hash,
                    },
                )?;
                match rt_tag {
                    RT_PATIENT => ctx.patient_entry = Some(idx),
                    RT_DEVICE => ctx.device_entry = Some(idx),
                    RT_OBSERVATION => {
                        if let Some(slot) = summary_slot {
                            let mut srec = at(&ctx.summaries, slot);
                            srec.entry_idx = idx;
                            put(&mut ctx.summaries, slot, srec);
                        }
                    }
                    _ => {}
                }
                Ok(())
            })?;
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in closed Bundle")),
    })?;

    if !seen_rt || !seen_type || !seen_entry {
        return Err(malformed("Bundle requires resourceType, type, and entry"));
    }

    let pat_idx = ctx
        .patient_entry
        .ok_or(malformed("Shc2CgmAgpBundle requires exactly 1 Patient entry"))?;

    // Verify every Observation.subject reference resolves to the single Patient entry.
    for i in 0..ctx.n_subj_refs {
        let rb = ctx.ref_pool.slice_ref(at(&ctx.subj_refs, i));
        if !ctx.ref_matches_entry(rb, pat_idx) {
            return Err(malformed(
                "dangling or mismatched Observation.subject reference",
            ));
        }
    }

    // Verify every Observation.device reference resolves to the single Device entry.
    if ctx.n_dev_refs > 0 {
        let dev_idx = ctx.device_entry.ok_or(malformed(
            "Observation.device references missing Device entry",
        ))?;
        for i in 0..ctx.n_dev_refs {
            let rb = ctx.ref_pool.slice_ref(at(&ctx.dev_refs, i));
            if !ctx.ref_matches_entry(rb, dev_idx) {
                return Err(malformed(
                    "dangling or mismatched Observation.device reference",
                ));
            }
        }
    }

    let n = rec.values.n;
    if n == 0 {
        // Summary-only wire mode: require all 7 ATTD summary Observations with consistent period and valid panel hasMember.
        for slot in 0..7usize {
            let srec = at(&ctx.summaries, slot);
            if !srec.present {
                return Err(malformed(
                    "Shc2CgmAgpBundle requires either >= 1 glucose reading or all 7 CGM summary Observations",
                ));
            }
            if srec.has_derived_tag {
                return Err(malformed(
                    "summary-only CGM Observations must not carry codec-derived provenance tag",
                ));
            }
        }

        let p0 = at(&ctx.summaries, 0).period;
        if p0.start_off != p0.end_off || p0.end_secs < p0.start_secs {
            return Err(malformed(
                "summary-only CGM effectivePeriod requires matching UTC offsets and end >= start",
            ));
        }
        for slot in 1..7usize {
            let sp = at(&ctx.summaries, slot).period;
            if sp.start_secs != p0.start_secs
                || sp.end_secs != p0.end_secs
                || sp.start_off != p0.start_off
                || sp.end_off != p0.end_off
            {
                return Err(malformed(
                    "all 7 summary-only CGM Observations must share the same effectivePeriod",
                ));
            }
        }

        // Verify cgm-summary panel hasMember resolves to all 6 distinct member Observations.
        let mut seen_members = 0u8;
        for m in 0..6usize {
            let rb = ctx.ref_pool.slice_ref(at(&ctx.panel_member_refs, m));
            let mut matched = false;
            for target_slot in 1..=6usize {
                let target = at(&ctx.summaries, target_slot);
                if target.present && ctx.ref_matches_entry(rb, target.entry_idx) {
                    let bit = 1u8 << (target_slot - 1);
                    if (seen_members & bit) != 0 {
                        return Err(malformed(
                            "duplicate member reference in cgm-summary.hasMember",
                        ));
                    }
                    seen_members |= bit;
                    matched = true;
                    break;
                }
            }
            if !matched {
                return Err(malformed(
                    "dangling or invalid reference in cgm-summary.hasMember",
                ));
            }
        }
        if seen_members != 0b11_1111 {
            return Err(malformed(
                "cgm-summary.hasMember must reference all 6 summary Observations",
            ));
        }

        let mean_tenths = decimal_to_tenths_u16(
            at(&ctx.summaries, 1).val,
            MIN_MEAN_TENTHS,
            MAX_MEAN_TENTHS,
            "summary-only mean glucose must be 20.0..=600.0 mg/dL (max 1 decimal)",
        )?;
        let tir = at(&ctx.summaries, 2).tir_vals;
        let very_low_tenths = decimal_to_tenths_u16(
            at(&tir, 0),
            0,
            MAX_PCT_TENTHS,
            "summary-only TIR very-low must be 0.0..=100.0% (max 1 decimal)",
        )?;
        let low_tenths = decimal_to_tenths_u16(
            at(&tir, 1),
            0,
            MAX_PCT_TENTHS,
            "summary-only TIR low must be 0.0..=100.0% (max 1 decimal)",
        )?;
        let target_tenths = decimal_to_tenths_u16(
            at(&tir, 2),
            0,
            MAX_PCT_TENTHS,
            "summary-only TIR target must be 0.0..=100.0% (max 1 decimal)",
        )?;
        let high_tenths = decimal_to_tenths_u16(
            at(&tir, 3),
            0,
            MAX_PCT_TENTHS,
            "summary-only TIR high must be 0.0..=100.0% (max 1 decimal)",
        )?;
        let very_high_tenths = decimal_to_tenths_u16(
            at(&tir, 4),
            0,
            MAX_PCT_TENTHS,
            "summary-only TIR very-high must be 0.0..=100.0% (max 1 decimal)",
        )?;
        let gmi_tenths = decimal_to_tenths_u16(
            at(&ctx.summaries, 3).val,
            0,
            MAX_PCT_TENTHS,
            "summary-only GMI must be 0.0..=100.0% (max 1 decimal)",
        )?;
        let cv_tenths = decimal_to_tenths_u16(
            at(&ctx.summaries, 4).val,
            0,
            MAX_CV_TENTHS,
            "summary-only CV must be 0.0..=200.0% (max 1 decimal)",
        )?;
        let days_of_wear = decimal_to_u16_int(
            at(&ctx.summaries, 5).val,
            0,
            MAX_DAYS_OF_WEAR,
            "summary-only days-of-wear must be an integer 0..=3660",
        )?;
        let active_tenths = decimal_to_tenths_u16(
            at(&ctx.summaries, 6).val,
            0,
            MAX_PCT_TENTHS,
            "summary-only sensor-active-percentage must be 0.0..=100.0% (max 1 decimal)",
        )?;

        let second_prec = (p0.start_secs % 60 != 0) || (p0.end_secs % 60 != 0);
        rec.utc_offset_min = p0.start_off;
        rec.second_prec = second_prec;
        rec.summary_only = Some(ExplicitSummary {
            start_tick: if second_prec { p0.start_secs } else { p0.start_secs / 60 },
            end_tick: if second_prec { p0.end_secs } else { p0.end_secs / 60 },
            mean_tenths,
            very_low_tenths,
            low_tenths,
            target_tenths,
            high_tenths,
            very_high_tenths,
            gmi_tenths,
            cv_tenths,
            days_of_wear,
            active_tenths,
        });
        return Ok(());
    }

    // Finalize precision (minute if all readings have :00 seconds, else second) and nominalIntervalMin.
    let first_secs = rec.times.get(0);
    let last_secs = rec.times.get(n - 1);
    rec.second_prec = ctx.has_nonzero_sec;
    if !rec.second_prec {
        if let Some(ts_slice) = rec.times.b.get_mut(..n) {
            for t in ts_slice.iter_mut() {
                *t /= 60;
            }
        }
    }
    rec.nominal_interval_min = infer_nominal_interval_min(&rec.times, rec.second_prec);

    // Deterministically compute AGP summary metrics and validate any supplied summary Observations.
    let want = compute_summary(rec);
    let want_off = rec.utc_offset_min;

    for slot in 0..7usize {
        let srec = at(&ctx.summaries, slot);
        if !srec.present {
            continue;
        }
        if srec.period.start_secs != first_secs
            || srec.period.end_secs != last_secs
            || srec.period.start_off != want_off
            || srec.period.end_off != want_off
        {
            return Err(malformed(
                "CGM summary effectivePeriod does not match readings span",
            ));
        }
        match slot {
            0 => {
                // cgm-summary panel: verify all 6 hasMember references resolve to the 6 distinct member summaries.
                let mut seen_members = 0u8;
                for m in 0..6usize {
                    let rb = ctx.ref_pool.slice_ref(at(&ctx.panel_member_refs, m));
                    let mut matched = false;
                    for target_slot in 1..=6usize {
                        let target = at(&ctx.summaries, target_slot);
                        if target.present && ctx.ref_matches_entry(rb, target.entry_idx) {
                            let bit = 1u8 << (target_slot - 1);
                            if (seen_members & bit) != 0 {
                                return Err(malformed(
                                    "duplicate member reference in cgm-summary.hasMember",
                                ));
                            }
                            seen_members |= bit;
                            matched = true;
                            break;
                        }
                    }
                    if !matched {
                        return Err(malformed(
                            "dangling or invalid reference in cgm-summary.hasMember",
                        ));
                    }
                }
                if seen_members != 0b11_1111 {
                    return Err(malformed(
                        "cgm-summary.hasMember must reference all 6 summary Observations",
                    ));
                }
            }
            1 => {
                if srec.val.normalize() != tenths_decimal(want.mean_tenths) {
                    return Err(malformed(
                        "mean-glucose summary does not match deterministic calculation from readings",
                    ));
                }
            }
            2 => {
                let want_tir = [
                    want.very_low_tenths,
                    want.low_tenths,
                    want.target_tenths,
                    want.high_tenths,
                    want.very_high_tenths,
                ];
                for k in 0..5usize {
                    if at(&srec.tir_vals, k).normalize() != tenths_decimal(at(&want_tir, k)) {
                        return Err(malformed(
                            "times-in-ranges summary does not match deterministic calculation from readings",
                        ));
                    }
                }
            }
            3 => {
                if srec.val.normalize() != tenths_decimal(want.gmi_tenths) {
                    return Err(malformed(
                        "gmi summary does not match deterministic calculation from readings",
                    ));
                }
            }
            4 => {
                if srec.val.normalize() != tenths_decimal(want.cv_tenths) {
                    return Err(malformed(
                        "cv summary does not match deterministic calculation from readings",
                    ));
                }
            }
            5 => {
                let want_days = Decimal {
                    neg: false,
                    scale: 0,
                    mantissa: want.days_of_wear as u64,
                };
                if srec.val.normalize() != want_days {
                    return Err(malformed(
                        "days-of-wear summary does not match deterministic calculation from readings",
                    ));
                }
            }
            6 => {
                if srec.val.normalize() != tenths_decimal(want.active_tenths) {
                    return Err(malformed(
                        "sensor-active-percentage summary does not match deterministic calculation from readings",
                    ));
                }
            }
            _ => {}
        }
    }

    Ok(())
}

/// Parse the canonical Full FHIR Lockdown card-contents envelope:
/// `{ "bundle": <Shc2CgmAgpBundle>, "shlink"?: <ShlInput> }`.
pub fn parse_record<M: Mem>(mem: &mut M, inp: &[u8]) -> R<Record> {
    if !is_valid_utf8(inp) {
        return Err(malformed("input is not valid UTF-8"));
    }
    let mut jr = JsonReader::new(inp);
    let mut rec = Record::empty();
    let mut seen_bundle = false;
    let mut seen_shlink = false;

    read_obj_keys(&mut jr, |r, key| match key {
        b"bundle" => {
            if seen_bundle {
                return Err(malformed("duplicate bundle field"));
            }
            seen_bundle = true;
            parse_bundle(mem, r, &mut rec)
        }
        b"shlink" => {
            if seen_shlink {
                return Err(malformed("duplicate shlink field"));
            }
            seen_shlink = true;
            rec.shlink = Some(parse_shlink(mem, r)?);
            Ok(())
        }
        b"resourceType" => Err(malformed(
            "expected card contents envelope {\"bundle\": ...}, not bare FHIR resource",
        )),
        _ => Err(malformed("unknown field in card contents envelope")),
    })?;

    jr.ensure_eof()?;

    if !seen_bundle {
        return Err(malformed("card contents requires \"bundle\""));
    }
    Ok(rec)
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
    use crate::bundle::render_bundle;
    use crate::codec::{decode_record, encode_record};
    use std::boxed::Box;
    use std::vec;

    struct TestMem {
        used: usize,
    }
    impl TestMem {
        fn new() -> Self {
            Self { used: 0 }
        }
    }
    impl Mem for TestMem {
        fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
            let bytes = n.checked_mul(core::mem::size_of::<T>())?;
            self.used += bytes;
            Some(Box::leak(vec![T::default(); n].into_boxed_slice()))
        }
        fn used(&self) -> usize {
            self.used
        }
    }

    const MINIMAL_CARD: &str = r#"{
      "bundle": {
        "resourceType": "Bundle",
        "meta": { "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle"] },
        "type": "collection",
        "entry": [
          {
            "fullUrl": "urn:uuid:pat-1",
            "resource": {
              "resourceType": "Patient",
              "id": "p0",
              "name": [{ "family": "Chen", "given": ["Maya"] }]
            }
          },
          {
            "fullUrl": "urn:uuid:g-0",
            "resource": {
              "resourceType": "Observation",
              "status": "final",
              "category": [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/observation-category", "code": "laboratory"}]}],
              "code": {"coding": [{"system": "http://loinc.org", "code": "99504-3"}]},
              "subject": {"reference": "Patient/p0"},
              "effectiveDateTime": "2026-05-01T08:00:00-05:00",
              "valueQuantity": {"value": 100, "unit": "mg/dl", "system": "http://unitsofmeasure.org", "code": "mg/dL"}
            }
          },
          {
            "fullUrl": "urn:uuid:g-1",
            "resource": {
              "resourceType": "Observation",
              "status": "final",
              "category": [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/observation-category", "code": "laboratory"}]}],
              "code": {"coding": [{"system": "http://loinc.org", "code": "99504-3"}]},
              "subject": {"reference": "urn:uuid:pat-1"},
              "effectiveDateTime": "2026-05-01T08:05:00-05:00",
              "valueQuantity": {"value": 110, "unit": "mg/dl", "system": "http://unitsofmeasure.org", "code": "mg/dL"}
            }
          }
        ]
      }
    }"#;

    #[test]
    fn roundtrip_and_idempotence_with_derived_summaries() {
        let mut m1 = TestMem::new();
        let rec1 = parse_record(&mut m1, MINIMAL_CARD.as_bytes()).expect("parse minimal");
        assert!(!rec1.second_prec);
        assert_eq!(rec1.nominal_interval_min, 5);
        assert_eq!(rec1.utc_offset_min, -300);
        assert_eq!(rec1.values.n, 2);

        let wire1 = encode_record(&mut m1, &rec1).expect("encode 1").to_vec();
        let dec_rec = decode_record(&mut m1, Box::leak(wire1.clone().into_boxed_slice()))
            .expect("decode 1");
        let json1 = render_bundle(&mut m1, &dec_rec).expect("render 1");
        let s1 = core::str::from_utf8(json1).unwrap();
        assert!(s1.starts_with(r#"{"bundle":{"resourceType":"Bundle""#));

        // Feed shc_decode output (with all 7 codec-derived AGP summaries) directly back into shc_encode!
        let mut m2 = TestMem::new();
        let rec2 = parse_record(&mut m2, json1).expect("parse decoded bundle");
        let wire2 = encode_record(&mut m2, &rec2).expect("encode 2").to_vec();
        assert_eq!(wire1, wire2, "shc_encode(shc_decode(wire)) must be bit-identical");
    }

    #[test]
    fn rejects_tampered_derived_summary() {
        let mut m = TestMem::new();
        let rec = parse_record(&mut m, MINIMAL_CARD.as_bytes()).unwrap();
        let wire = encode_record(&mut m, &rec).unwrap().to_vec();
        let dec = decode_record(&mut m, Box::leak(wire.into_boxed_slice())).unwrap();
        let json = core::str::from_utf8(render_bundle(&mut m, &dec).unwrap()).unwrap();
        // Tamper mean glucose 105.0 -> 199.0
        let tampered = json.replace("\"value\":105.0,\"unit\":\"mg/dl\"", "\"value\":199.0,\"unit\":\"mg/dl\"");
        assert_ne!(tampered, json);
        let err = parse_record(&mut m, tampered.as_bytes()).err().expect("must reject tampered mean");
        assert_eq!(err.st, St::Malformed);
    }

    #[test]
    fn rejects_bare_bundle_and_empty_envelope() {
        let mut m = TestMem::new();
        assert!(parse_record(&mut m, b"{}").is_err());
        assert!(parse_record(&mut m, b"{\"resourceType\":\"Bundle\",\"type\":\"collection\",\"entry\":[]}").is_err());
        assert!(parse_record(&mut m, b"{\"shlink\":{\"url\":\"https://a.example\",\"key\":\"k\"}}").is_err());
    }
}
