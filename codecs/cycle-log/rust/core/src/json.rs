//! Strict `#![no_std]`, zero-float, zero-panic streaming closed FHIR R4 card-contents
//! parser for `cycle-log` (`{ "bundle"?: Shc2CycleLogBundle, "shlink"?: ShlInput }`).
//!
//! Streams `Bundle.entry[]` in O(1) scratch memory per entry so even 10,000-day /
//! 20,000-fact FHIR Bundles parse cleanly within the WASM memory budget in milliseconds,
//! while enforcing every closed-profile rule in `codecs/cycle-log/profiles/`.

use crate::model::*;
use crate::util::*;
use crate::vocab::*;
use shc2_codec_kit::json::{JsonReader, MAX_JSON_DEPTH};

const MAX_BUNDLE_ENTRIES: usize = MAX_FACTS + 2; // 1 Patient + 1 Device + up to 20,000 facts
const HT_SIZE: usize = 65_536; // power of 2 > MAX_BUNDLE_ENTRIES (load factor <= 31%)
const HT_MASK: usize = HT_SIZE - 1;

const RT_PATIENT: u8 = 1;
const RT_DEVICE: u8 = 2;
const RT_CONDITION: u8 = 3;
const RT_PROCEDURE: u8 = 4;
const RT_MEDICATION: u8 = 5;
const RT_OBSERVATION: u8 = 6;

const SHC2_BUNDLE_PROFILE: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle";
const LEGACY_STYLE_BUNDLE_PROFILE: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/cycle-log-bundle";
const SHC2_PROFILE_PREFIX: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-";
const SHORT_PROFILE_PREFIX: &[u8] =
    b"https://lab.smarthealth.cards/StructureDefinition/cycle-log-";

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
fn is_valid_fhir_id(s: &[u8]) -> bool {
    if s.is_empty() || s.len() > 64 {
        return false;
    }
    s.iter()
        .all(|&b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
}

#[inline]
fn is_valid_full_url(s: &[u8]) -> bool {
    if s.is_empty() || s.len() > 512 {
        return false;
    }
    s.iter().all(|&b| (0x21..=0x7E).contains(&b))
}

#[inline]
fn is_valid_profile_url(s: &[u8], is_bundle: bool) -> bool {
    if s.is_empty() || s.len() > 256 || !s.iter().all(|&b| (0x21..=0x7E).contains(&b)) {
        return false;
    }
    if is_bundle {
        s == SHC2_BUNDLE_PROFILE || s == LEGACY_STYLE_BUNDLE_PROFILE
    } else {
        (s.starts_with(SHC2_PROFILE_PREFIX) && s.len() > SHC2_PROFILE_PREFIX.len())
            || (s.starts_with(SHORT_PROFILE_PREFIX) && s.len() > SHORT_PROFILE_PREFIX.len())
    }
}

/// Strict FHIR R4 time-of-day: `HH:MM:SSZ` or `HH:MM:SS±HH:MM` (seconds required, quarter-hour offset, never `-00:00`).
fn parse_fhir_tod_strict(s: &[u8]) -> Option<u32> {
    if s.len() != 9 && s.len() != 14 {
        return None;
    }
    parse_tod(s)
}

/// Strict FHIR R4 instant (`YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)` in `2000-01-01..2099-12-31`).
fn parse_fhir_instant_strict(s: &[u8]) -> Option<(u32, u32)> {
    if (s.len() != 20 && s.len() != 25) || at(s, 10) != b'T' {
        return None;
    }
    let day = parse_cal_date(s.get(0..10)?)?;
    let tm = parse_fhir_tod_strict(s.get(11..)?)?;
    Some((day, tm))
}

/// Strict FHIR R4 dateTime on the daily timeline (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)` in `2000-01-01..2099-12-31`).
fn parse_cal_datetime_strict(s: &[u8]) -> Option<(u16, u32)> {
    if s.len() == 10 {
        return Some((parse_cal_date(s)? as u16, TNONE));
    }
    if (s.len() == 20 || s.len() == 25) && at(s, 10) == b'T' {
        let day = parse_cal_date(s.get(0..10)?)? as u16;
        let tm = parse_fhir_tod_strict(s.get(11..)?)?;
        return Some((day, tm));
    }
    None
}

/// Strict FHIR R4 dateTime for Procedure (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or `YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)` in `1900..=2150`).
fn parse_proc_datetime_strict(s: &[u8]) -> Option<(u32, u32)> {
    if s.len() <= 10 {
        return Some((parse_pdate(s)?, TNONE));
    }
    if (s.len() == 20 || s.len() == 25) && at(s, 10) == b'T' {
        let pd = parse_pdate(s.get(0..10)?)?;
        let tm = parse_fhir_tod_strict(s.get(11..)?)?;
        return Some((pd, tm));
    }
    None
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

/// Skip any JSON value strictly (used only when peeking `resourceType` or `fullUrl`).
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

/// Pure-integer decimal parser: `-?(0|[1-9][0-9]*)(\.[0-9]{1,max_dec})?`.
/// Rejects `-0`, `-0.0...`, leading zeros, scientific notation, trailing dot, or > `max_dec` fraction digits.
/// Returns `(canonical_mantissa, canonical_scale, has_dot)`.
fn parse_decimal_strict(jr: &mut JsonReader<'_>, max_dec: u8) -> R<(i64, u8, bool)> {
    jr.skip_ws();
    let neg = if jr.s.get(jr.p) == Some(&b'-') {
        jr.p += 1;
        true
    } else {
        false
    };
    let int_start = jr.p;
    if jr.s.get(jr.p) == Some(&b'0') {
        jr.p += 1;
        if jr.s.get(jr.p).map(|b| b.is_ascii_digit()).unwrap_or(false) {
            return Err(malformed("leading zero in number"));
        }
    } else {
        while jr.s.get(jr.p).map(|b| b.is_ascii_digit()).unwrap_or(false) {
            jr.p += 1;
        }
    }
    let int_end = jr.p;
    if int_end == int_start {
        return Err(malformed("expected number"));
    }
    let mut has_dot = false;
    let (frac_start, frac_end) = if jr.s.get(jr.p) == Some(&b'.') {
        has_dot = true;
        jr.p += 1;
        let fs = jr.p;
        while jr.s.get(jr.p).map(|b| b.is_ascii_digit()).unwrap_or(false) {
            jr.p += 1;
        }
        let fe = jr.p;
        if fe == fs {
            return Err(malformed("trailing decimal point"));
        }
        if fe - fs > max_dec as usize {
            return Err(malformed("too many decimal places"));
        }
        (fs, fe)
    } else {
        (int_end, int_end)
    };
    if matches!(jr.s.get(jr.p), Some(b'e' | b'E' | b'.')) {
        return Err(malformed("scientific notation is not allowed"));
    }
    let mut trim_end = frac_end;
    while trim_end > frac_start && at(jr.s, trim_end - 1) == b'0' {
        trim_end -= 1;
    }
    let scale = (trim_end - frac_start) as u8;
    let mut mag = 0u64;
    for &b in jr.s.get(int_start..int_end).unwrap_or(&[]) {
        mag = mag
            .checked_mul(10)
            .and_then(|x| x.checked_add((b - b'0') as u64))
            .ok_or(malformed("number overflow"))?;
    }
    for &b in jr.s.get(frac_start..trim_end).unwrap_or(&[]) {
        mag = mag
            .checked_mul(10)
            .and_then(|x| x.checked_add((b - b'0') as u64))
            .ok_or(malformed("number overflow"))?;
    }
    if neg && mag == 0 {
        return Err(malformed("-0 is not allowed"));
    }
    if mag > i64::MAX as u64 {
        return Err(malformed("number overflow"));
    }
    let v = if neg { -(mag as i64) } else { mag as i64 };
    Ok((v, scale, has_dot))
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
                b"Condition" => Ok(RT_CONDITION),
                b"Procedure" => Ok(RT_PROCEDURE),
                b"MedicationStatement" => Ok(RT_MEDICATION),
                b"Observation" => Ok(RT_OBSERVATION),
                _ => Err(malformed("unsupported resourceType in Shc2CycleLogBundle")),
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

/// Peek `fullUrl` inside a `Bundle.entry[i]` object without advancing `jr`.
fn peek_entry_full_url(jr: &JsonReader<'_>, dst: &mut [u8; 512]) -> R<usize> {
    let mut scan = JsonReader::new(jr.s);
    scan.p = jr.p;
    scan.expect(b'{')?;
    if scan.peek() == Some(b'}') {
        return Err(malformed("empty Bundle.entry object"));
    }
    let mut kbuf = [0u8; 64];
    loop {
        let klen = parse_str_stack(&mut scan, &mut kbuf)?;
        scan.expect(b':')?;
        if kbuf.get(..klen) == Some(b"fullUrl") {
            let vlen = parse_str_stack(&mut scan, dst)?;
            if !is_valid_full_url(dst.get(..vlen).unwrap_or(&[])) {
                return Err(malformed("invalid Bundle.entry.fullUrl"));
            }
            return Ok(vlen);
        }
        skip_json_value(&mut scan, 1)?;
        match scan.peek() {
            Some(b',') => scan.p += 1,
            Some(b'}') => return Err(malformed("Bundle.entry missing fullUrl")),
            _ => return Err(malformed("expected ',' or '}' in Bundle.entry")),
        }
    }
}

/* -------------------------------------------------------------------------- */
/* Streaming Bundle context, reference resolution, and escape label tracker   */
/* -------------------------------------------------------------------------- */

#[derive(Clone, Copy, Default)]
struct SeenStr(u32, Sref);
impl Pod for SeenStr {}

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
struct BleedSeen {
    day: u16,
    tm: u32,
    val: u8, // 0 = false, 1 = true
}
impl Pod for BleedSeen {}

#[derive(Clone, Copy, Default)]
struct FlowSeen {
    day: u16,
    tm: u32,
    flow: u8, // 0 = flow-none, 1 = spotting, 2 = light, 3 = moderate, 4 = heavy
}
impl Pod for FlowSeen {}

struct BundleCtx {
    facts: usize,
    seen_disp: Av<SeenStr>,
    seen_text: Av<SeenStr>,
    n_text_only: usize,

    url_pool: Buf,
    entries: Av<EntryMeta>,
    url_ht: &'static mut [u32],
    id_ht: &'static mut [u32],

    patient_entry: Option<usize>,
    device_entry: Option<usize>,

    ref_pool: Buf,
    pat_refs: [StrRef; 16],
    n_pat_refs: usize,
    dev_refs: [StrRef; 16],
    n_dev_refs: usize,

    obs_with_dev: usize,
    obs_without_dev: usize,

    bleed_seen: Av<BleedSeen>,
    flow_seen: Av<FlowSeen>,
}

impl BundleCtx {
    fn new<M: Mem>(mem: &mut M) -> R<Self> {
        Ok(Self {
            facts: 0,
            seen_disp: Av::with_cap(mem, 64)?,
            seen_text: Av::with_cap(mem, 64)?,
            n_text_only: 0,
            url_pool: Buf::new(mem, 4096)?,
            entries: Av::with_cap(mem, 128)?,
            url_ht: alloc::<M, u32>(mem, HT_SIZE)?,
            id_ht: alloc::<M, u32>(mem, HT_SIZE)?,
            patient_entry: None,
            device_entry: None,
            ref_pool: Buf::new(mem, 512)?,
            pat_refs: [StrRef::EMPTY; 16],
            n_pat_refs: 0,
            dev_refs: [StrRef::EMPTY; 16],
            n_dev_refs: 0,
            obs_with_dev: 0,
            obs_without_dev: 0,
            bleed_seen: Av::with_cap(mem, 64)?,
            flow_seen: Av::with_cap(mem, 64)?,
        })
    }

    fn total_labels(&self) -> usize {
        self.seen_disp.n + self.seen_text.n + self.n_text_only
    }

    fn add_facts(&mut self, n: usize) -> R<()> {
        self.facts = self.facts.saturating_add(n);
        if self.facts > MAX_FACTS {
            return Err(malformed("exceeds 20000 facts"));
        }
        Ok(())
    }

    /// Normalize a reference relative to the referring entry's `fullUrl`:
    /// - If `ref_str` is `Type/id` and `from_url` is RESTful `https?://.../Type/id`, expand to `base + ref_str`.
    /// - Otherwise keep `ref_str` as-is (resolved against exact `fullUrl` or `(rt_tag, id)`).
    fn record_ref<M: Mem>(
        &mut self,
        mem: &mut M,
        from_url: &[u8],
        ref_str: &[u8],
        is_device: bool,
    ) -> R<()> {
        let mut resolved = [0u8; 512];
        let rbytes: &[u8] = if let Some(base) = restful_base_if_relative(from_url, ref_str) {
            let tot = base.len().saturating_add(ref_str.len());
            if tot > resolved.len() {
                return Err(malformed("resolved reference exceeds maximum length"));
            }
            for (i, &b) in base.iter().enumerate() {
                put(&mut resolved, i, b);
            }
            for (i, &b) in ref_str.iter().enumerate() {
                put(&mut resolved, base.len() + i, b);
            }
            resolved.get(..tot).unwrap_or(&[])
        } else {
            ref_str
        };

        if is_device {
            for i in 0..self.n_dev_refs {
                if self.ref_pool.slice_ref(at(&self.dev_refs, i)) == rbytes {
                    return Ok(());
                }
            }
            if self.n_dev_refs >= 16 {
                return Err(malformed("too many distinct Observation.device references"));
            }
            let sr = self.ref_pool.push_str(mem, rbytes)?;
            put(&mut self.dev_refs, self.n_dev_refs, sr);
            self.n_dev_refs += 1;
        } else {
            for i in 0..self.n_pat_refs {
                if self.ref_pool.slice_ref(at(&self.pat_refs, i)) == rbytes {
                    return Ok(());
                }
            }
            if self.n_pat_refs >= 16 {
                return Err(malformed("too many distinct Patient references"));
            }
            let sr = self.ref_pool.push_str(mem, rbytes)?;
            put(&mut self.pat_refs, self.n_pat_refs, sr);
            self.n_pat_refs += 1;
        }
        Ok(())
    }

    fn register_entry<M: Mem>(
        &mut self,
        mem: &mut M,
        full_url: &[u8],
        rt_tag: u8,
        id: Option<&[u8]>,
    ) -> R<usize> {
        if self.entries.n >= MAX_BUNDLE_ENTRIES {
            return Err(limit("Bundle.entry exceeds maximum entry count"));
        }
        let uhash = fnv1a_64(full_url);
        let mut slot = (uhash as usize) & HT_MASK;
        loop {
            let cur = at(self.url_ht, slot);
            if cur == 0 {
                break;
            }
            let em = self.entries.get((cur - 1) as usize);
            if em.full_url_hash == uhash && self.url_pool.slice_ref(em.full_url) == full_url {
                return Err(malformed("duplicate Bundle.entry.fullUrl"));
            }
            slot = (slot + 1) & HT_MASK;
        }

        let mut has_id = false;
        let mut id_ref = StrRef::EMPTY;
        let mut rt_id_hash = 0u64;
        let mut id_slot = 0usize;
        if let Some(id_bytes) = id {
            has_id = true;
            rt_id_hash = fnv1a_64_rt_id(rt_tag, id_bytes);
            let mut s = (rt_id_hash as usize) & HT_MASK;
            loop {
                let cur = at(self.id_ht, s);
                if cur == 0 {
                    id_slot = s;
                    break;
                }
                let em = self.entries.get((cur - 1) as usize);
                if em.has_id
                    && em.rt_tag == rt_tag
                    && em.rt_id_hash == rt_id_hash
                    && self.url_pool.slice_ref(em.id) == id_bytes
                {
                    return Err(malformed("duplicate ResourceType/id in Bundle"));
                }
                s = (s + 1) & HT_MASK;
            }
            id_ref = self.url_pool.push_str(mem, id_bytes)?;
        }

        let url_ref = self.url_pool.push_str(mem, full_url)?;
        let idx = self.entries.n;
        self.entries.push(
            mem,
            EntryMeta {
                full_url: url_ref,
                full_url_hash: uhash,
                rt_tag,
                has_id,
                id: id_ref,
                rt_id_hash,
            },
        )?;
        put(self.url_ht, slot, (idx + 1) as u32);
        if has_id {
            put(self.id_ht, id_slot, (idx + 1) as u32);
        }
        Ok(idx)
    }

    fn resolve_ref(&self, rbytes: &[u8]) -> Option<usize> {
        // 1. Exact fullUrl match
        let uhash = fnv1a_64(rbytes);
        let mut slot = (uhash as usize) & HT_MASK;
        loop {
            let cur = at(self.url_ht, slot);
            if cur == 0 {
                break;
            }
            let idx = (cur - 1) as usize;
            let em = self.entries.get(idx);
            if em.full_url_hash == uhash && self.url_pool.slice_ref(em.full_url) == rbytes {
                return Some(idx);
            }
            slot = (slot + 1) & HT_MASK;
        }
        // 2. Relative ResourceType/id match
        let slash = rbytes.iter().position(|&b| b == b'/')?;
        let rt_bytes = rbytes.get(..slash)?;
        let id_bytes = rbytes.get(slash + 1..)?;
        if !is_valid_fhir_id(id_bytes) {
            return None;
        }
        let rt_tag = match rt_bytes {
            b"Patient" => RT_PATIENT,
            b"Device" => RT_DEVICE,
            _ => return None,
        };
        let h = fnv1a_64_rt_id(rt_tag, id_bytes);
        let mut s = (h as usize) & HT_MASK;
        loop {
            let cur = at(self.id_ht, s);
            if cur == 0 {
                return None;
            }
            let idx = (cur - 1) as usize;
            let em = self.entries.get(idx);
            if em.has_id
                && em.rt_tag == rt_tag
                && em.rt_id_hash == h
                && self.url_pool.slice_ref(em.id) == id_bytes
            {
                return Some(idx);
            }
            s = (s + 1) & HT_MASK;
        }
    }
}

/// If `ref_str` is `Type/id` and `from_url` is RESTful `https?://.../Type/id`, returns `Some(base)` ending in `/`.
fn restful_base_if_relative<'a>(from_url: &'a [u8], ref_str: &[u8]) -> Option<&'a [u8]> {
    let slash = ref_str.iter().position(|&b| b == b'/')?;
    let rtype = ref_str.get(..slash)?;
    let rid = ref_str.get(slash + 1..)?;
    if rtype.is_empty()
        || !at(rtype, 0).is_ascii_uppercase()
        || !rtype.iter().all(|&b| b.is_ascii_alphabetic())
        || !is_valid_fhir_id(rid)
    {
        return None;
    }
    if !(from_url.starts_with(b"http://") || from_url.starts_with(b"https://")) {
        return None;
    }
    let last_slash = from_url.iter().rposition(|&b| b == b'/')?;
    let tail_id = from_url.get(last_slash + 1..)?;
    if !is_valid_fhir_id(tail_id) {
        return None;
    }
    let before = from_url.get(..last_slash)?;
    let prev_slash = before.iter().rposition(|&b| b == b'/')?;
    let tail_rt = before.get(prev_slash + 1..)?;
    if tail_rt.is_empty()
        || !at(tail_rt, 0).is_ascii_uppercase()
        || !tail_rt.iter().all(|&b| b.is_ascii_alphabetic())
    {
        return None;
    }
    from_url.get(..=prev_slash)
}

/* -------------------------------------------------------------------------- */
/* Closed FHIR datatype parsers                                               */
/* -------------------------------------------------------------------------- */

fn parse_resource_meta(jr: &mut JsonReader<'_>) -> R<()> {
    let mut seen_profile = false;
    let mut sbuf = [0u8; 256];
    read_obj_keys(jr, |r, key| match key {
        b"profile" => {
            if seen_profile {
                return Err(malformed("duplicate meta.profile"));
            }
            seen_profile = true;
            let mut count = 0usize;
            r.read_array(|ra| {
                if count >= 2 {
                    return Err(malformed("meta.profile supports at most 2 entries"));
                }
                let n = parse_str_stack(ra, &mut sbuf)?;
                if !is_valid_profile_url(sbuf.get(..n).unwrap_or(&[]), false) {
                    return Err(malformed("unrecognized profile URL in resource meta.profile"));
                }
                count += 1;
                Ok(())
            })?;
            if count == 0 {
                return Err(malformed("meta.profile must not be empty"));
            }
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in resource meta")),
    })?;
    if !seen_profile {
        return Err(malformed("resource meta must contain profile"));
    }
    Ok(())
}

fn parse_bundle_meta(jr: &mut JsonReader<'_>) -> R<bool> {
    let mut seen_profile = false;
    let mut seen_tag = false;
    let mut subsetted = false;
    let mut sbuf = [0u8; 256];

    read_obj_keys(jr, |r, key| match key {
        b"profile" => {
            if seen_profile {
                return Err(malformed("duplicate Bundle.meta.profile"));
            }
            seen_profile = true;
            let mut count = 0usize;
            r.read_array(|ra| {
                if count >= 2 {
                    return Err(malformed("Bundle.meta.profile supports at most 2 entries"));
                }
                let n = parse_str_stack(ra, &mut sbuf)?;
                if !is_valid_profile_url(sbuf.get(..n).unwrap_or(&[]), true) {
                    return Err(malformed("unrecognized profile URL in Bundle.meta.profile"));
                }
                count += 1;
                Ok(())
            })?;
            if count == 0 {
                return Err(malformed("Bundle.meta.profile must not be empty"));
            }
            Ok(())
        }
        b"tag" => {
            if seen_tag {
                return Err(malformed("duplicate Bundle.meta.tag"));
            }
            seen_tag = true;
            let mut count = 0usize;
            r.read_array(|ra| {
                if count >= 1 {
                    return Err(malformed("Bundle.meta.tag supports at most 1 SUBSETTED tag"));
                }
                let mut seen_sys = false;
                let mut seen_code = false;
                let mut seen_disp = false;
                let mut sys_b = [0u8; 128];
                let mut code_b = [0u8; 64];
                let mut disp_b = [0u8; 64];
                let mut sl = 0usize;
                let mut cl = 0usize;
                let mut dl = 0usize;
                read_obj_keys(ra, |rb, k| match k {
                    b"system" => {
                        if seen_sys {
                            return Err(malformed("duplicate tag.system"));
                        }
                        seen_sys = true;
                        sl = parse_str_stack(rb, &mut sys_b)?;
                        Ok(())
                    }
                    b"code" => {
                        if seen_code {
                            return Err(malformed("duplicate tag.code"));
                        }
                        seen_code = true;
                        cl = parse_str_stack(rb, &mut code_b)?;
                        Ok(())
                    }
                    b"display" => {
                        if seen_disp {
                            return Err(malformed("duplicate tag.display"));
                        }
                        seen_disp = true;
                        dl = parse_str_stack(rb, &mut disp_b)?;
                        Ok(())
                    }
                    _ => Err(malformed("unknown field in Bundle.meta.tag")),
                })?;
                if !seen_sys
                    || !seen_code
                    || sys_b.get(..sl) != Some(SYS_OBS_VAL.as_bytes())
                    || code_b.get(..cl) != Some(b"SUBSETTED")
                {
                    return Err(malformed("Bundle.meta.tag other than SUBSETTED"));
                }
                if seen_disp && disp_b.get(..dl) != Some(b"subsetted") {
                    return Err(malformed("SUBSETTED tag display must be \"subsetted\""));
                }
                subsetted = true;
                count += 1;
                Ok(())
            })?;
            if count == 0 {
                return Err(malformed("Bundle.meta.tag must not be empty"));
            }
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in Bundle.meta")),
    })?;

    if !seen_profile && !seen_tag {
        return Err(malformed("Bundle.meta must not be empty"));
    }
    Ok(subsetted)
}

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
            if !is_valid_full_url(dst.get(..rlen).unwrap_or(&[])) {
                return Err(malformed("invalid Reference.reference"));
            }
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in Reference")),
    })?;
    if !seen_ref {
        return Err(malformed("Reference.reference is required"));
    }
    Ok(rlen)
}

fn apply_disp(cs: &mut Concepts, cid: u32, sr: Sref) {
    if sr.len > 0 && cs.label_bytes(cid).is_empty() {
        let mut c = cs.list.get(cid as usize);
        c.label = sr;
        cs.list.set(cid as usize, c);
    }
}

fn apply_text(cs: &mut Concepts, cid: u32, sr: Sref) {
    if sr.len > 0 && cs.text_bytes(cid).is_empty() {
        let mut c = cs.list.get(cid as usize);
        c.text = sr;
        cs.list.set(cid as usize, c);
    }
}

/// Parse closed FHIR R4 `CodeableConcept` (`["coding", "text"]`) and intern into `Concepts`.
fn parse_cc<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
    cs: &mut Concepts,
    ctx: &mut BundleCtx,
    _as_obs_code: bool,
) -> R<u32> {
    let mut seen_coding = false;
    let mut seen_text = false;
    let mut seen_sys = false;
    let mut seen_code = false;
    let mut seen_disp = false;

    let mut sys_b = [0u8; 256];
    let mut code_b = [0u8; 512];
    let mut disp_b = [0u8; 512];
    let mut text_b = [0u8; 512];
    let mut sl = 0usize;
    let mut cl = 0usize;
    let mut dl = 0usize;
    let mut tl = 0usize;

    read_obj_keys(jr, |r, key| match key {
        b"coding" => {
            if seen_coding {
                return Err(malformed("duplicate CodeableConcept.coding"));
            }
            seen_coding = true;
            let mut count = 0usize;
            r.read_array(|ra| {
                if count >= 1 {
                    return Err(malformed("CodeableConcept.coding supports at most 1 item"));
                }
                read_obj_keys(ra, |rb, ck| match ck {
                    b"system" => {
                        if seen_sys {
                            return Err(malformed("duplicate Coding.system"));
                        }
                        seen_sys = true;
                        sl = parse_str_stack(rb, &mut sys_b)?;
                        Ok(())
                    }
                    b"code" => {
                        if seen_code {
                            return Err(malformed("duplicate Coding.code"));
                        }
                        seen_code = true;
                        cl = parse_str_stack(rb, &mut code_b)?;
                        Ok(())
                    }
                    b"display" => {
                        if seen_disp {
                            return Err(malformed("duplicate Coding.display"));
                        }
                        seen_disp = true;
                        dl = parse_str_stack(rb, &mut disp_b)?;
                        Ok(())
                    }
                    _ => Err(malformed("unknown or disallowed field in Coding")),
                })?;
                count += 1;
                Ok(())
            })?;
            if count != 1 {
                return Err(malformed("CodeableConcept.coding must contain exactly 1 item"));
            }
            Ok(())
        }
        b"text" => {
            if seen_text {
                return Err(malformed("duplicate CodeableConcept.text"));
            }
            seen_text = true;
            tl = parse_str_stack(r, &mut text_b)?;
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in CodeableConcept")),
    })?;

    if !seen_coding && !seen_text {
        return Err(malformed("CodeableConcept must carry coding and/or text"));
    }
    if seen_text && !is_valid_text(text_b.get(..tl).unwrap_or(&[]), 128) {
        return Err(malformed("invalid CodeableConcept.text"));
    }

    if !seen_coding {
        let tb = text_b.get(..tl).unwrap_or(&[]);
        let prev_n = cs.list.n;
        let cid = cs.intern_text_only(mem, tb)?;
        if cs.list.n > prev_n {
            if ctx.total_labels() >= MAX_LABELS {
                return Err(malformed("exceeds 512 distinct escape labels"));
            }
            ctx.n_text_only += 1;
        }
        return Ok(cid);
    }

    if !(seen_sys && seen_code) {
        return Err(malformed("Coding requires system and code"));
    }
    let sb = sys_b.get(..sl).unwrap_or(&[]);
    let cb = code_b.get(..cl).unwrap_or(&[]);
    if !is_valid_uri(sb) {
        return Err(malformed("invalid Coding.system"));
    }
    if sb == SYS_SCT.as_bytes() {
        if !is_valid_sctid(cb) {
            return Err(malformed("invalid SNOMED CT code"));
        }
    } else if !is_valid_fhir_code(cb) {
        return Err(malformed("invalid Coding.code"));
    }
    if seen_disp && !is_valid_text(disp_b.get(..dl).unwrap_or(&[]), 128) {
        return Err(malformed("invalid Coding.display"));
    }

    let cid = cs.intern(mem, sb, cb)?;

    if let Some(official) = builtin_display(sb, cb) {
        if seen_text {
            return Err(malformed("built-in concept must not carry text"));
        }
        if seen_disp && disp_b.get(..dl) != Some(official.as_bytes()) {
            return Err(malformed("built-in concept carries wrong display"));
        }
        return Ok(cid);
    }

    if cs.is_builtin_display(cid) {
        if seen_disp {
            return Err(malformed("built-in concept must not carry display"));
        }
        if seen_text {
            return Err(malformed("built-in concept must not carry text"));
        }
        return Ok(cid);
    }

    if seen_disp {
        let db = disp_b.get(..dl).unwrap_or(&[]);
        let mut found_sr: Option<Sref> = None;
        for i in 0..ctx.seen_disp.n {
            let SeenStr(id, sr) = ctx.seen_disp.get(i);
            if id == cid {
                if cs.st.get(sr) != db {
                    return Err(malformed("conflicting Coding.display"));
                }
                found_sr = Some(sr);
                break;
            }
        }
        let sr = match found_sr {
            Some(s) => s,
            None => {
                if ctx.total_labels() >= MAX_LABELS {
                    return Err(malformed("exceeds 512 distinct escape labels"));
                }
                let s = cs.st.add(mem, db)?;
                ctx.seen_disp.push(mem, SeenStr(cid, s))?;
                s
            }
        };
        apply_disp(cs, cid, sr);
    }

    if seen_text {
        let tb = text_b.get(..tl).unwrap_or(&[]);
        let mut found_sr: Option<Sref> = None;
        for i in 0..ctx.seen_text.n {
            let SeenStr(id, sr) = ctx.seen_text.get(i);
            if id == cid {
                if cs.st.get(sr) != tb {
                    return Err(malformed("conflicting CodeableConcept.text"));
                }
                found_sr = Some(sr);
                break;
            }
        }
        let sr = match found_sr {
            Some(s) => s,
            None => {
                if ctx.total_labels() >= MAX_LABELS {
                    return Err(malformed("exceeds 512 distinct escape labels"));
                }
                let s = cs.st.add(mem, tb)?;
                ctx.seen_text.push(mem, SeenStr(cid, s))?;
                s
            }
        };
        apply_text(cs, cid, sr);
    }

    Ok(cid)
}

#[derive(Clone, Copy)]
struct ParsedQty {
    val: i64,
    scale: u8,
    has_dot: bool,
    unit: [u8; 64],
    unit_len: usize,
}
impl Default for ParsedQty {
    fn default() -> Self {
        Self {
            val: 0,
            scale: 0,
            has_dot: false,
            unit: [0u8; 64],
            unit_len: 0,
        }
    }
}

/// Parse closed UCUM `Quantity` (`["value", "unit", "system", "code"]`, `system == UCUM`, `unit == code`).
fn parse_ucum_quantity(jr: &mut JsonReader<'_>) -> R<ParsedQty> {
    let mut q = ParsedQty::default();
    let mut seen_val = false;
    let mut seen_unit = false;
    let mut seen_sys = false;
    let mut seen_code = false;
    let mut sys_b = [0u8; 64];
    let mut code_b = [0u8; 64];
    let mut code_len = 0usize;

    read_obj_keys(jr, |r, key| match key {
        b"value" => {
            if seen_val {
                return Err(malformed("duplicate Quantity.value"));
            }
            seen_val = true;
            let (v, sc, hd) = parse_decimal_strict(r, 6)?;
            q.val = v;
            q.scale = sc;
            q.has_dot = hd;
            Ok(())
        }
        b"unit" => {
            if seen_unit {
                return Err(malformed("duplicate Quantity.unit"));
            }
            seen_unit = true;
            q.unit_len = parse_str_stack(r, &mut q.unit)?;
            if !is_valid_unit(q.unit.get(..q.unit_len).unwrap_or(&[])) {
                return Err(malformed("invalid Quantity.unit"));
            }
            Ok(())
        }
        b"system" => {
            if seen_sys {
                return Err(malformed("duplicate Quantity.system"));
            }
            seen_sys = true;
            let sl = parse_str_stack(r, &mut sys_b)?;
            if sys_b.get(..sl) != Some(SYS_UCUM.as_bytes()) {
                return Err(malformed("Quantity.system must be http://unitsofmeasure.org"));
            }
            Ok(())
        }
        b"code" => {
            if seen_code {
                return Err(malformed("duplicate Quantity.code"));
            }
            seen_code = true;
            code_len = parse_str_stack(r, &mut code_b)?;
            if !is_valid_unit(code_b.get(..code_len).unwrap_or(&[])) {
                return Err(malformed("invalid Quantity.code"));
            }
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in Quantity")),
    })?;

    if !(seen_val && seen_unit && seen_sys && seen_code) {
        return Err(malformed("Quantity requires value, unit, system, and code"));
    }
    if q.unit.get(..q.unit_len) != code_b.get(..code_len) {
        return Err(malformed("Quantity.unit must match Quantity.code"));
    }
    Ok(q)
}

/* -------------------------------------------------------------------------- */
/* Per-resource streaming parsers                                             */
/* -------------------------------------------------------------------------- */

fn parse_patient<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
    cs: &mut Concepts,
    ctx: &mut BundleCtx,
    m: &mut Model,
    full_url: &[u8],
) -> R<()> {
    if ctx.patient_entry.is_some() {
        return Err(malformed("Bundle must contain at most one Patient"));
    }
    let mut seen_rt = false;
    let mut seen_id = false;
    let mut seen_meta = false;
    let mut seen_name = false;
    let mut seen_bd = false;

    let mut id_b = [0u8; 64];
    let mut id_len = 0usize;
    let mut txt_b = [0u8; 256];

    read_obj_keys(jr, |r, key| match key {
        b"resourceType" => {
            if seen_rt {
                return Err(malformed("duplicate Patient.resourceType"));
            }
            seen_rt = true;
            let n = parse_str_stack(r, &mut txt_b)?;
            if txt_b.get(..n) != Some(b"Patient") {
                return Err(malformed("expected Patient"));
            }
            Ok(())
        }
        b"id" => {
            if seen_id {
                return Err(malformed("duplicate Patient.id"));
            }
            seen_id = true;
            id_len = parse_str_stack(r, &mut id_b)?;
            if !is_valid_fhir_id(id_b.get(..id_len).unwrap_or(&[])) {
                return Err(malformed("invalid Patient.id"));
            }
            Ok(())
        }
        b"meta" => {
            if seen_meta {
                return Err(malformed("duplicate Patient.meta"));
            }
            seen_meta = true;
            parse_resource_meta(r)
        }
        b"name" => {
            if seen_name {
                return Err(malformed("duplicate Patient.name"));
            }
            seen_name = true;
            let mut count = 0usize;
            r.read_array(|ra| {
                if count >= 1 {
                    return Err(malformed("Patient.name supports at most 1 HumanName"));
                }
                let mut seen_fam = false;
                let mut seen_giv = false;
                read_obj_keys(ra, |rb, nk| match nk {
                    b"family" => {
                        if seen_fam {
                            return Err(malformed("duplicate HumanName.family"));
                        }
                        seen_fam = true;
                        let fl = parse_str_stack(rb, &mut txt_b)?;
                        let fb = txt_b.get(..fl).unwrap_or(&[]);
                        if !is_valid_text(fb, 64) {
                            return Err(malformed("invalid Patient.name.family"));
                        }
                        m.pat_family = cs.st.add(mem, fb)?;
                        Ok(())
                    }
                    b"given" => {
                        if seen_giv {
                            return Err(malformed("duplicate HumanName.given"));
                        }
                        seen_giv = true;
                        let mut gc = 0usize;
                        rb.read_array(|rg| {
                            if gc >= 3 {
                                return Err(malformed("Patient.name.given supports at most 3 items"));
                            }
                            let gl = parse_str_stack(rg, &mut txt_b)?;
                            let gb = txt_b.get(..gl).unwrap_or(&[]);
                            if !is_valid_text(gb, 64) {
                                return Err(malformed("invalid Patient.name.given"));
                            }
                            let sr = cs.st.add(mem, gb)?;
                            put(&mut m.pat_given, gc, sr);
                            gc += 1;
                            Ok(())
                        })?;
                        if gc == 0 {
                            return Err(malformed("Patient.name.given must not be empty"));
                        }
                        m.pat_ngiven = gc;
                        Ok(())
                    }
                    _ => Err(malformed("unknown or disallowed field in Patient.name")),
                })?;
                if !seen_fam && !seen_giv {
                    return Err(malformed("Patient.name requires family and/or given"));
                }
                count += 1;
                Ok(())
            })?;
            if count != 1 {
                return Err(malformed("Patient.name must contain 1 HumanName"));
            }
            Ok(())
        }
        b"birthDate" => {
            if seen_bd {
                return Err(malformed("duplicate Patient.birthDate"));
            }
            seen_bd = true;
            let bl = parse_str_stack(r, &mut txt_b)?;
            m.pat_bd = parse_pdate(txt_b.get(..bl).unwrap_or(&[]))
                .ok_or(malformed("invalid Patient.birthDate"))?;
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in Patient")),
    })?;

    if !seen_rt {
        return Err(malformed("Patient missing resourceType"));
    }
    if seen_name || seen_bd {
        m.pat_on = true;
    } else if !seen_id {
        return Err(malformed("identity-free Patient must carry id"));
    }

    let id_opt = if seen_id {
        Some(id_b.get(..id_len).unwrap_or(&[]))
    } else {
        None
    };
    let idx = ctx.register_entry(mem, full_url, RT_PATIENT, id_opt)?;
    ctx.patient_entry = Some(idx);
    Ok(())
}

fn parse_device<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
    cs: &mut Concepts,
    ctx: &mut BundleCtx,
    m: &mut Model,
    full_url: &[u8],
) -> R<()> {
    if ctx.device_entry.is_some() {
        return Err(malformed("Bundle must contain at most one Device"));
    }
    let mut seen_rt = false;
    let mut seen_id = false;
    let mut seen_meta = false;
    let mut seen_dn = false;
    let mut seen_ver = false;

    let mut id_b = [0u8; 64];
    let mut id_len = 0usize;
    let mut txt_b = [0u8; 256];

    read_obj_keys(jr, |r, key| match key {
        b"resourceType" => {
            if seen_rt {
                return Err(malformed("duplicate Device.resourceType"));
            }
            seen_rt = true;
            let n = parse_str_stack(r, &mut txt_b)?;
            if txt_b.get(..n) != Some(b"Device") {
                return Err(malformed("expected Device"));
            }
            Ok(())
        }
        b"id" => {
            if seen_id {
                return Err(malformed("duplicate Device.id"));
            }
            seen_id = true;
            id_len = parse_str_stack(r, &mut id_b)?;
            if !is_valid_fhir_id(id_b.get(..id_len).unwrap_or(&[])) {
                return Err(malformed("invalid Device.id"));
            }
            Ok(())
        }
        b"meta" => {
            if seen_meta {
                return Err(malformed("duplicate Device.meta"));
            }
            seen_meta = true;
            parse_resource_meta(r)
        }
        b"deviceName" => {
            if seen_dn {
                return Err(malformed("duplicate Device.deviceName"));
            }
            seen_dn = true;
            let mut count = 0usize;
            r.read_array(|ra| {
                if count >= 1 {
                    return Err(malformed("Device.deviceName supports exactly 1 item"));
                }
                let mut got_name = false;
                let mut got_type = false;
                read_obj_keys(ra, |rb, dk| match dk {
                    b"name" => {
                        if got_name {
                            return Err(malformed("duplicate deviceName.name"));
                        }
                        got_name = true;
                        let nl = parse_str_stack(rb, &mut txt_b)?;
                        let nb = txt_b.get(..nl).unwrap_or(&[]);
                        if !is_valid_text(nb, 64) {
                            return Err(malformed("invalid Device.deviceName.name"));
                        }
                        m.src_name = cs.st.add(mem, nb)?;
                        Ok(())
                    }
                    b"type" => {
                        if got_type {
                            return Err(malformed("duplicate deviceName.type"));
                        }
                        got_type = true;
                        let tl = parse_str_stack(rb, &mut txt_b)?;
                        if txt_b.get(..tl) != Some(b"user-friendly-name") {
                            return Err(malformed("Device.deviceName.type must be user-friendly-name"));
                        }
                        Ok(())
                    }
                    _ => Err(malformed("unknown field in Device.deviceName")),
                })?;
                if !(got_name && got_type) {
                    return Err(malformed("Device.deviceName requires name and type"));
                }
                count += 1;
                Ok(())
            })?;
            if count != 1 {
                return Err(malformed("Device.deviceName must contain 1 item"));
            }
            Ok(())
        }
        b"version" => {
            if seen_ver {
                return Err(malformed("duplicate Device.version"));
            }
            seen_ver = true;
            let mut count = 0usize;
            r.read_array(|ra| {
                if count >= 1 {
                    return Err(malformed("Device.version supports at most 1 item"));
                }
                let mut got_val = false;
                read_obj_keys(ra, |rb, vk| match vk {
                    b"value" => {
                        if got_val {
                            return Err(malformed("duplicate Device.version.value"));
                        }
                        got_val = true;
                        let vl = parse_str_stack(rb, &mut txt_b)?;
                        let vb = txt_b.get(..vl).unwrap_or(&[]);
                        if !is_valid_text(vb, 32) {
                            return Err(malformed("invalid Device.version.value"));
                        }
                        m.src_ver = cs.st.add(mem, vb)?;
                        Ok(())
                    }
                    _ => Err(malformed("unknown field in Device.version")),
                })?;
                if !got_val {
                    return Err(malformed("Device.version.value is required"));
                }
                count += 1;
                Ok(())
            })?;
            if count != 1 {
                return Err(malformed("Device.version must contain 1 item"));
            }
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in Device")),
    })?;

    if !(seen_rt && seen_dn) {
        return Err(malformed("Device requires resourceType and deviceName"));
    }
    m.src_on = true;
    let id_opt = if seen_id {
        Some(id_b.get(..id_len).unwrap_or(&[]))
    } else {
        None
    };
    let idx = ctx.register_entry(mem, full_url, RT_DEVICE, id_opt)?;
    ctx.device_entry = Some(idx);
    Ok(())
}

fn parse_condition<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
    cs: &mut Concepts,
    ctx: &mut BundleCtx,
    m: &mut Model,
    full_url: &[u8],
) -> R<()> {
    ctx.add_facts(1)?;
    let mut co = Cond::default();
    let mut seen_rt = false;
    let mut seen_id = false;
    let mut seen_meta = false;
    let mut seen_cs = false;
    let mut seen_code = false;
    let mut seen_subj = false;
    let mut seen_onset = false;
    let mut seen_asserter = false;

    let mut id_b = [0u8; 64];
    let mut id_len = 0usize;
    let mut rbuf = [0u8; 512];
    let mut sbuf = [0u8; 128];

    read_obj_keys(jr, |r, key| match key {
        b"resourceType" => {
            if seen_rt {
                return Err(malformed("duplicate Condition.resourceType"));
            }
            seen_rt = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            if sbuf.get(..n) != Some(b"Condition") {
                return Err(malformed("expected Condition"));
            }
            Ok(())
        }
        b"id" => {
            if seen_id {
                return Err(malformed("duplicate Condition.id"));
            }
            seen_id = true;
            id_len = parse_str_stack(r, &mut id_b)?;
            if !is_valid_fhir_id(id_b.get(..id_len).unwrap_or(&[])) {
                return Err(malformed("invalid Condition.id"));
            }
            Ok(())
        }
        b"meta" => {
            if seen_meta {
                return Err(malformed("duplicate Condition.meta"));
            }
            seen_meta = true;
            parse_resource_meta(r)
        }
        b"clinicalStatus" => {
            if seen_cs {
                return Err(malformed("duplicate Condition.clinicalStatus"));
            }
            seen_cs = true;
            let mut got_coding = false;
            read_obj_keys(r, |rb, k| match k {
                b"coding" => {
                    if got_coding {
                        return Err(malformed("duplicate clinicalStatus.coding"));
                    }
                    got_coding = true;
                    let mut count = 0usize;
                    rb.read_array(|ra| {
                        if count >= 1 {
                            return Err(malformed("clinicalStatus.coding supports 1 item"));
                        }
                        let mut gsys = false;
                        let mut gcode = false;
                        let mut gdisp = false;
                        let mut cb = [0u8; 64];
                        let mut cl = 0usize;
                        let mut db = [0u8; 64];
                        let mut dl = 0usize;
                        read_obj_keys(ra, |rc, ck| match ck {
                            b"system" => {
                                if gsys {
                                    return Err(malformed("duplicate clinicalStatus.system"));
                                }
                                gsys = true;
                                let sl = parse_str_stack(rc, &mut sbuf)?;
                                if sbuf.get(..sl) != Some(SYS_COND_CLIN.as_bytes()) {
                                    return Err(malformed("unsupported Condition.clinicalStatus system"));
                                }
                                Ok(())
                            }
                            b"code" => {
                                if gcode {
                                    return Err(malformed("duplicate clinicalStatus.code"));
                                }
                                gcode = true;
                                cl = parse_str_stack(rc, &mut cb)?;
                                Ok(())
                            }
                            b"display" => {
                                if gdisp {
                                    return Err(malformed("duplicate clinicalStatus.display"));
                                }
                                gdisp = true;
                                dl = parse_str_stack(rc, &mut db)?;
                                Ok(())
                            }
                            _ => Err(malformed("disallowed field in Condition.clinicalStatus.coding")),
                        })?;
                        if !(gsys && gcode) {
                            return Err(malformed("clinicalStatus.coding requires system and code"));
                        }
                        let idx = find_str(&COND_STATUS_NAMES, cb.get(..cl).unwrap_or(&[]))
                            .ok_or(malformed("unsupported Condition.clinicalStatus code"))?;
                        if gdisp && db.get(..dl) != Some(at(&COND_STATUS_DISPLAYS, idx).as_bytes()) {
                            return Err(malformed("Condition.clinicalStatus carries wrong display"));
                        }
                        co.status = (idx + 1) as u8;
                        count += 1;
                        Ok(())
                    })?;
                    if count != 1 {
                        return Err(malformed("clinicalStatus.coding must contain 1 item"));
                    }
                    Ok(())
                }
                _ => Err(malformed("unknown field in Condition.clinicalStatus")),
            })?;
            if !got_coding {
                return Err(malformed("Condition.clinicalStatus.coding is required"));
            }
            Ok(())
        }
        b"code" => {
            if seen_code {
                return Err(malformed("duplicate Condition.code"));
            }
            seen_code = true;
            co.code = parse_cc(mem, r, cs, ctx, false)?;
            Ok(())
        }
        b"subject" => {
            if seen_subj {
                return Err(malformed("duplicate Condition.subject"));
            }
            seen_subj = true;
            let rl = parse_reference_stack(r, &mut rbuf)?;
            ctx.record_ref(mem, full_url, rbuf.get(..rl).unwrap_or(&[]), false)
        }
        b"onsetDateTime" => {
            if seen_onset {
                return Err(malformed("duplicate Condition.onsetDateTime"));
            }
            seen_onset = true;
            let ol = parse_str_stack(r, &mut sbuf)?;
            co.onset = parse_pdate(sbuf.get(..ol).unwrap_or(&[]))
                .ok_or(malformed("invalid Condition.onsetDateTime"))?;
            Ok(())
        }
        b"asserter" => {
            if seen_asserter {
                return Err(malformed("duplicate Condition.asserter"));
            }
            seen_asserter = true;
            let rl = parse_reference_stack(r, &mut rbuf)?;
            ctx.record_ref(mem, full_url, rbuf.get(..rl).unwrap_or(&[]), false)
        }
        _ => Err(malformed("unknown or disallowed field in Condition")),
    })?;

    if !(seen_rt && seen_code && seen_subj && seen_asserter) {
        return Err(malformed("Condition missing required fields"));
    }
    m.conds.push(mem, co)?;
    let id_opt = if seen_id {
        Some(id_b.get(..id_len).unwrap_or(&[]))
    } else {
        None
    };
    let _ = ctx.register_entry(mem, full_url, RT_CONDITION, id_opt)?;
    Ok(())
}

fn parse_procedure<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
    cs: &mut Concepts,
    ctx: &mut BundleCtx,
    m: &mut Model,
    full_url: &[u8],
) -> R<()> {
    if m.procs.n >= MAX_PROCS {
        return Err(malformed("too many procedures"));
    }
    ctx.add_facts(1)?;
    let mut pr = Proc {
        kind: -1,
        code: 0,
        date: PDATE_NONE,
        tm: TNONE,
    };
    let mut seen_rt = false;
    let mut seen_id = false;
    let mut seen_meta = false;
    let mut seen_status = false;
    let mut seen_code = false;
    let mut seen_subj = false;
    let mut seen_perf = false;

    let mut id_b = [0u8; 64];
    let mut id_len = 0usize;
    let mut rbuf = [0u8; 512];
    let mut sbuf = [0u8; 64];

    read_obj_keys(jr, |r, key| match key {
        b"resourceType" => {
            if seen_rt {
                return Err(malformed("duplicate Procedure.resourceType"));
            }
            seen_rt = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            if sbuf.get(..n) != Some(b"Procedure") {
                return Err(malformed("expected Procedure"));
            }
            Ok(())
        }
        b"id" => {
            if seen_id {
                return Err(malformed("duplicate Procedure.id"));
            }
            seen_id = true;
            id_len = parse_str_stack(r, &mut id_b)?;
            if !is_valid_fhir_id(id_b.get(..id_len).unwrap_or(&[])) {
                return Err(malformed("invalid Procedure.id"));
            }
            Ok(())
        }
        b"meta" => {
            if seen_meta {
                return Err(malformed("duplicate Procedure.meta"));
            }
            seen_meta = true;
            parse_resource_meta(r)
        }
        b"status" => {
            if seen_status {
                return Err(malformed("duplicate Procedure.status"));
            }
            seen_status = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            if sbuf.get(..n) != Some(b"completed") {
                return Err(malformed("Procedure.status must be completed"));
            }
            Ok(())
        }
        b"code" => {
            if seen_code {
                return Err(malformed("duplicate Procedure.code"));
            }
            seen_code = true;
            let cid = parse_cc(mem, r, cs, ctx, false)?;
            pr.code = cid;
            pr.kind = -1;
            if cs.list.get(cid as usize).is_sct {
                let cb = cs.code_bytes(cid);
                for (ki, &pc) in PROCEDURE_CODES.iter().enumerate() {
                    if cb == pc.as_bytes() {
                        pr.kind = ki as i8;
                        break;
                    }
                }
            }
            Ok(())
        }
        b"subject" => {
            if seen_subj {
                return Err(malformed("duplicate Procedure.subject"));
            }
            seen_subj = true;
            let rl = parse_reference_stack(r, &mut rbuf)?;
            ctx.record_ref(mem, full_url, rbuf.get(..rl).unwrap_or(&[]), false)
        }
        b"performedDateTime" => {
            if seen_perf {
                return Err(malformed("duplicate Procedure.performedDateTime"));
            }
            seen_perf = true;
            let pl = parse_str_stack(r, &mut sbuf)?;
            let (pd, tm) = parse_proc_datetime_strict(sbuf.get(..pl).unwrap_or(&[]))
                .ok_or(malformed("invalid Procedure.performedDateTime"))?;
            pr.date = pd;
            pr.tm = tm;
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in Procedure")),
    })?;

    if !(seen_rt && seen_status && seen_code && seen_subj && seen_perf) {
        return Err(malformed("Procedure missing required fields"));
    }
    m.procs.push(mem, pr)?;
    let id_opt = if seen_id {
        Some(id_b.get(..id_len).unwrap_or(&[]))
    } else {
        None
    };
    let _ = ctx.register_entry(mem, full_url, RT_PROCEDURE, id_opt)?;
    Ok(())
}

fn parse_medication<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
    cs: &mut Concepts,
    ctx: &mut BundleCtx,
    m: &mut Model,
    full_url: &[u8],
) -> R<()> {
    ctx.add_facts(1)?;
    let mut it = MedItem {
        day: 0,
        concept: 0,
        missed: 0,
        tm: TNONE,
        has_dose: 0,
        dose_val: 0,
        dose_scale: 0,
        dose_unit: Sref::default(),
    };
    let mut seen_rt = false;
    let mut seen_id = false;
    let mut seen_meta = false;
    let mut seen_status = false;
    let mut seen_med = false;
    let mut seen_subj = false;
    let mut seen_eff = false;
    let mut seen_dosage = false;

    let mut id_b = [0u8; 64];
    let mut id_len = 0usize;
    let mut rbuf = [0u8; 512];
    let mut sbuf = [0u8; 64];

    read_obj_keys(jr, |r, key| match key {
        b"resourceType" => {
            if seen_rt {
                return Err(malformed("duplicate MedicationStatement.resourceType"));
            }
            seen_rt = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            if sbuf.get(..n) != Some(b"MedicationStatement") {
                return Err(malformed("expected MedicationStatement"));
            }
            Ok(())
        }
        b"id" => {
            if seen_id {
                return Err(malformed("duplicate MedicationStatement.id"));
            }
            seen_id = true;
            id_len = parse_str_stack(r, &mut id_b)?;
            if !is_valid_fhir_id(id_b.get(..id_len).unwrap_or(&[])) {
                return Err(malformed("invalid MedicationStatement.id"));
            }
            Ok(())
        }
        b"meta" => {
            if seen_meta {
                return Err(malformed("duplicate MedicationStatement.meta"));
            }
            seen_meta = true;
            parse_resource_meta(r)
        }
        b"status" => {
            if seen_status {
                return Err(malformed("duplicate MedicationStatement.status"));
            }
            seen_status = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            it.missed = match sbuf.get(..n).unwrap_or(&[]) {
                b"completed" => 0,
                b"not-taken" => 1,
                _ => return Err(malformed("MedicationStatement.status must be completed or not-taken")),
            };
            Ok(())
        }
        b"medicationCodeableConcept" => {
            if seen_med {
                return Err(malformed("duplicate medicationCodeableConcept"));
            }
            seen_med = true;
            it.concept = parse_cc(mem, r, cs, ctx, false)?;
            Ok(())
        }
        b"subject" => {
            if seen_subj {
                return Err(malformed("duplicate MedicationStatement.subject"));
            }
            seen_subj = true;
            let rl = parse_reference_stack(r, &mut rbuf)?;
            ctx.record_ref(mem, full_url, rbuf.get(..rl).unwrap_or(&[]), false)
        }
        b"effectiveDateTime" => {
            if seen_eff {
                return Err(malformed("duplicate MedicationStatement.effectiveDateTime"));
            }
            seen_eff = true;
            let el = parse_str_stack(r, &mut sbuf)?;
            let (day, tm) = parse_cal_datetime_strict(sbuf.get(..el).unwrap_or(&[]))
                .ok_or(malformed("invalid MedicationStatement.effectiveDateTime"))?;
            it.day = day;
            it.tm = tm;
            Ok(())
        }
        b"dosage" => {
            if seen_dosage {
                return Err(malformed("duplicate MedicationStatement.dosage"));
            }
            seen_dosage = true;
            let mut dcount = 0usize;
            r.read_array(|ra| {
                if dcount >= 1 {
                    return Err(malformed("MedicationStatement.dosage supports 1 item"));
                }
                let mut got_dar = false;
                read_obj_keys(ra, |rb, dk| match dk {
                    b"doseAndRate" => {
                        if got_dar {
                            return Err(malformed("duplicate dosage.doseAndRate"));
                        }
                        got_dar = true;
                        let mut rcount = 0usize;
                        rb.read_array(|rc| {
                            if rcount >= 1 {
                                return Err(malformed("dosage.doseAndRate supports 1 item"));
                            }
                            let mut got_dq = false;
                            read_obj_keys(rc, |rd, rk| match rk {
                                b"doseQuantity" => {
                                    if got_dq {
                                        return Err(malformed("duplicate doseAndRate.doseQuantity"));
                                    }
                                    got_dq = true;
                                    let q = parse_ucum_quantity(rd)?;
                                    if q.val <= 0 || q.val > qty_max_for_scale(q.scale) {
                                        return Err(malformed("invalid medication doseQuantity"));
                                    }
                                    it.has_dose = 1;
                                    it.dose_val = q.val;
                                    it.dose_scale = q.scale;
                                    it.dose_unit =
                                        cs.st.add(mem, q.unit.get(..q.unit_len).unwrap_or(&[]))?;
                                    Ok(())
                                }
                                _ => Err(malformed("unknown field in doseAndRate")),
                            })?;
                            if !got_dq {
                                return Err(malformed("doseAndRate.doseQuantity is required"));
                            }
                            rcount += 1;
                            Ok(())
                        })?;
                        if rcount != 1 {
                            return Err(malformed("dosage.doseAndRate must contain 1 item"));
                        }
                        Ok(())
                    }
                    _ => Err(malformed("unknown field in MedicationStatement.dosage")),
                })?;
                if !got_dar {
                    return Err(malformed("MedicationStatement.dosage.doseAndRate is required"));
                }
                dcount += 1;
                Ok(())
            })?;
            if dcount != 1 {
                return Err(malformed("MedicationStatement.dosage must contain 1 item"));
            }
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in MedicationStatement")),
    })?;

    if !(seen_rt && seen_status && seen_med && seen_subj && seen_eff) {
        return Err(malformed("MedicationStatement missing required fields"));
    }
    m.meds.push(mem, it)?;
    let id_opt = if seen_id {
        Some(id_b.get(..id_len).unwrap_or(&[]))
    } else {
        None
    };
    let _ = ctx.register_entry(mem, full_url, RT_MEDICATION, id_opt)?;
    Ok(())
}

#[derive(Clone, Copy, Default)]
struct ParsedComp {
    code: u32,
    val_kind: u8, // 1=bool, 2=cc, 3=qty
    val_bool: bool,
    val_cc: u32,
    val_qty: ParsedQty,
}

fn parse_vital_signs_category(jr: &mut JsonReader<'_>) -> R<()> {
    let mut count = 0usize;
    let mut sbuf = [0u8; 128];
    jr.read_array(|ra| {
        if count >= 1 {
            return Err(malformed("Observation.category supports at most 1 item"));
        }
        let mut got_coding = false;
        read_obj_keys(ra, |rb, k| match k {
            b"coding" => {
                if got_coding {
                    return Err(malformed("duplicate category.coding"));
                }
                got_coding = true;
                let mut ccount = 0usize;
                rb.read_array(|rc| {
                    if ccount >= 1 {
                        return Err(malformed("category.coding supports 1 item"));
                    }
                    let mut gsys = false;
                    let mut gcode = false;
                    let mut gdisp = false;
                    read_obj_keys(rc, |rd, ck| match ck {
                        b"system" => {
                            if gsys {
                                return Err(malformed("duplicate category.coding.system"));
                            }
                            gsys = true;
                            let n = parse_str_stack(rd, &mut sbuf)?;
                            if sbuf.get(..n) != Some(SYS_OBS_CAT.as_bytes()) {
                                return Err(malformed("unsupported Observation.category system"));
                            }
                            Ok(())
                        }
                        b"code" => {
                            if gcode {
                                return Err(malformed("duplicate category.coding.code"));
                            }
                            gcode = true;
                            let n = parse_str_stack(rd, &mut sbuf)?;
                            if sbuf.get(..n) != Some(b"vital-signs") {
                                return Err(malformed("only vital-signs Observation.category is allowed"));
                            }
                            Ok(())
                        }
                        b"display" => {
                            if gdisp {
                                return Err(malformed("duplicate category.coding.display"));
                            }
                            gdisp = true;
                            let n = parse_str_stack(rd, &mut sbuf)?;
                            if sbuf.get(..n) != Some(b"Vital Signs") {
                                return Err(malformed("vital-signs display must be \"Vital Signs\""));
                            }
                            Ok(())
                        }
                        _ => Err(malformed("unknown field in Observation.category.coding")),
                    })?;
                    if !(gsys && gcode) {
                        return Err(malformed("Observation.category.coding requires system and code"));
                    }
                    ccount += 1;
                    Ok(())
                })?;
                if ccount != 1 {
                    return Err(malformed("category.coding must contain 1 item"));
                }
                Ok(())
            }
            _ => Err(malformed("unknown field in Observation.category")),
        })?;
        if !got_coding {
            return Err(malformed("Observation.category.coding is required"));
        }
        count += 1;
        Ok(())
    })?;
    if count != 1 {
        return Err(malformed("Observation.category must contain 1 item"));
    }
    Ok(())
}

fn parse_observation<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
    cs: &mut Concepts,
    ctx: &mut BundleCtx,
    m: &mut Model,
    full_url: &[u8],
) -> R<()> {
    let mut seen_rt = false;
    let mut seen_id = false;
    let mut seen_meta = false;
    let mut seen_status = false;
    let mut seen_cat = false;
    let mut seen_code = false;
    let mut seen_subj = false;
    let mut seen_dev = false;
    let mut eff_kind: u8 = 0; // 1=dateTime, 2=period
    let mut val_kind: u8 = 0; // 1=bool, 2=cc, 3=qty
    let mut seen_comp = false;

    let mut id_b = [0u8; 64];
    let mut id_len = 0usize;
    let mut rbuf = [0u8; 512];
    let mut sbuf = [0u8; 64];

    let mut code_cid: u32 = 0;
    let mut eff_day: u16 = 0;
    let mut eff_tm: u32 = TNONE;
    let mut per_start: u16 = 0;
    let mut per_end: u16 = 0;
    let mut val_bool = false;
    let mut val_cc: u32 = 0;
    let mut val_qty = ParsedQty::default();
    let mut comps = [ParsedComp::default(); MAX_COMP];
    let mut ncomp = 0usize;

    read_obj_keys(jr, |r, key| match key {
        b"resourceType" => {
            if seen_rt {
                return Err(malformed("duplicate Observation.resourceType"));
            }
            seen_rt = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            if sbuf.get(..n) != Some(b"Observation") {
                return Err(malformed("expected Observation"));
            }
            Ok(())
        }
        b"id" => {
            if seen_id {
                return Err(malformed("duplicate Observation.id"));
            }
            seen_id = true;
            id_len = parse_str_stack(r, &mut id_b)?;
            if !is_valid_fhir_id(id_b.get(..id_len).unwrap_or(&[])) {
                return Err(malformed("invalid Observation.id"));
            }
            Ok(())
        }
        b"meta" => {
            if seen_meta {
                return Err(malformed("duplicate Observation.meta"));
            }
            seen_meta = true;
            parse_resource_meta(r)
        }
        b"status" => {
            if seen_status {
                return Err(malformed("duplicate Observation.status"));
            }
            seen_status = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            if sbuf.get(..n) != Some(b"final") {
                return Err(malformed("Observation.status must be final"));
            }
            Ok(())
        }
        b"category" => {
            if seen_cat {
                return Err(malformed("duplicate Observation.category"));
            }
            seen_cat = true;
            parse_vital_signs_category(r)
        }
        b"code" => {
            if seen_code {
                return Err(malformed("duplicate Observation.code"));
            }
            seen_code = true;
            code_cid = parse_cc(mem, r, cs, ctx, true)?;
            Ok(())
        }
        b"subject" => {
            if seen_subj {
                return Err(malformed("duplicate Observation.subject"));
            }
            seen_subj = true;
            let rl = parse_reference_stack(r, &mut rbuf)?;
            ctx.record_ref(mem, full_url, rbuf.get(..rl).unwrap_or(&[]), false)
        }
        b"device" => {
            if seen_dev {
                return Err(malformed("duplicate Observation.device"));
            }
            seen_dev = true;
            let rl = parse_reference_stack(r, &mut rbuf)?;
            ctx.record_ref(mem, full_url, rbuf.get(..rl).unwrap_or(&[]), true)
        }
        b"effectiveDateTime" => {
            if eff_kind != 0 {
                return Err(malformed("duplicate or conflicting Observation.effective[x]"));
            }
            eff_kind = 1;
            let el = parse_str_stack(r, &mut sbuf)?;
            let (d, t) = parse_cal_datetime_strict(sbuf.get(..el).unwrap_or(&[]))
                .ok_or(malformed("invalid Observation.effectiveDateTime"))?;
            eff_day = d;
            eff_tm = t;
            Ok(())
        }
        b"effectivePeriod" => {
            if eff_kind != 0 {
                return Err(malformed("duplicate or conflicting Observation.effective[x]"));
            }
            eff_kind = 2;
            let mut gs = false;
            let mut ge = false;
            read_obj_keys(r, |rb, pk| match pk {
                b"start" => {
                    if gs {
                        return Err(malformed("duplicate effectivePeriod.start"));
                    }
                    gs = true;
                    let n = parse_str_stack(rb, &mut sbuf)?;
                    per_start = parse_cal_date(sbuf.get(..n).unwrap_or(&[]))
                        .ok_or(malformed("invalid effectivePeriod.start"))? as u16;
                    Ok(())
                }
                b"end" => {
                    if ge {
                        return Err(malformed("duplicate effectivePeriod.end"));
                    }
                    ge = true;
                    let n = parse_str_stack(rb, &mut sbuf)?;
                    per_end = parse_cal_date(sbuf.get(..n).unwrap_or(&[]))
                        .ok_or(malformed("invalid effectivePeriod.end"))? as u16;
                    Ok(())
                }
                _ => Err(malformed("unknown field in effectivePeriod")),
            })?;
            if !(gs && ge) || per_end < per_start {
                return Err(malformed("invalid effectivePeriod bounds"));
            }
            Ok(())
        }
        b"valueBoolean" => {
            if val_kind != 0 {
                return Err(malformed("multiple value[x] fields on Observation"));
            }
            val_kind = 1;
            val_bool = r.parse_bool()?;
            Ok(())
        }
        b"valueCodeableConcept" => {
            if val_kind != 0 {
                return Err(malformed("multiple value[x] fields on Observation"));
            }
            val_kind = 2;
            val_cc = parse_cc(mem, r, cs, ctx, false)?;
            Ok(())
        }
        b"valueQuantity" => {
            if val_kind != 0 {
                return Err(malformed("multiple value[x] fields on Observation"));
            }
            val_kind = 3;
            val_qty = parse_ucum_quantity(r)?;
            Ok(())
        }
        b"component" => {
            if seen_comp {
                return Err(malformed("duplicate Observation.component"));
            }
            seen_comp = true;
            r.read_array(|ra| {
                if ncomp >= MAX_COMP {
                    return Err(malformed("too many Observation.component items"));
                }
                let mut pc = ParsedComp::default();
                let mut gc = false;
                read_obj_keys(ra, |rb, ck| match ck {
                    b"code" => {
                        if gc {
                            return Err(malformed("duplicate component.code"));
                        }
                        gc = true;
                        pc.code = parse_cc(mem, rb, cs, ctx, false)?;
                        Ok(())
                    }
                    b"valueBoolean" => {
                        if pc.val_kind != 0 {
                            return Err(malformed("multiple value[x] in component"));
                        }
                        pc.val_kind = 1;
                        pc.val_bool = rb.parse_bool()?;
                        Ok(())
                    }
                    b"valueCodeableConcept" => {
                        if pc.val_kind != 0 {
                            return Err(malformed("multiple value[x] in component"));
                        }
                        pc.val_kind = 2;
                        pc.val_cc = parse_cc(mem, rb, cs, ctx, false)?;
                        Ok(())
                    }
                    b"valueQuantity" => {
                        if pc.val_kind != 0 {
                            return Err(malformed("multiple value[x] in component"));
                        }
                        pc.val_kind = 3;
                        pc.val_qty = parse_ucum_quantity(rb)?;
                        Ok(())
                    }
                    _ => Err(malformed("unknown or disallowed field in Observation.component")),
                })?;
                if !gc || pc.val_kind == 0 {
                    return Err(malformed("Observation.component requires code and value[x]"));
                }
                put(&mut comps, ncomp, pc);
                ncomp += 1;
                Ok(())
            })?;
            if ncomp == 0 {
                return Err(malformed("Observation.component must not be empty"));
            }
            Ok(())
        }
        _ => Err(malformed("unknown or disallowed field in Observation")),
    })?;

    if !(seen_rt && seen_status && seen_code && seen_subj && eff_kind != 0) {
        return Err(malformed("Observation missing required fields"));
    }
    if seen_dev {
        ctx.obs_with_dev += 1;
    } else {
        ctx.obs_without_dev += 1;
    }

    let id_opt = if seen_id {
        Some(id_b.get(..id_len).unwrap_or(&[]))
    } else {
        None
    };
    let _ = ctx.register_entry(mem, full_url, RT_OBSERVATION, id_opt)?;

    // Dispatch Observation into Model
    let is_text = cs.is_text_only(code_cid);
    let sys_b = cs.sys_bytes(code_cid);
    let c_b = cs.code_bytes(code_cid);

    // 1. Interval Observation (effectivePeriod)
    if eff_kind == 2 {
        if seen_cat || seen_comp || val_kind != 2 {
            return Err(malformed("interval Observation requires valueCodeableConcept without category or component"));
        }
        if m.ivs.n >= MAX_INTERVALS {
            return Err(malformed("too many intervals"));
        }
        ctx.add_facts(1)?;
        let mut kind = -1i8;
        if !is_text && sys_b == SYS_LOINC.as_bytes() && cs.sys_bytes(val_cc) == SYS_LOINC.as_bytes() {
            let vcb = cs.code_bytes(val_cc);
            for (ki, &(ic, ivv)) in INTERVAL_PAIRS.iter().enumerate() {
                if c_b == ic.as_bytes() && vcb == ivv.as_bytes() {
                    kind = ki as i8;
                    break;
                }
            }
        }
        if kind < 0 && !is_text && is_interval_reserved_code(sys_b, c_b) {
            return Err(malformed("interval Observation uses reserved or vital-sign code"));
        }
        m.ivs.push(
            mem,
            Iv {
                kind,
                code: code_cid,
                val: val_cc,
                start: per_start,
                end: per_end,
            },
        )?;
        return Ok(());
    }

    // 2. Screening Question (effectiveDateTime + LOINC question code)
    if !is_text && sys_b == SYS_LOINC.as_bytes() {
        if let Some(qidx) = QUESTION_LOINC.iter().position(|&q| q.as_bytes() == c_b) {
            if seen_cat || seen_comp {
                return Err(malformed("question Observation cannot carry category or component"));
            }
            ctx.add_facts(1)?;
            let mut an = Ans {
                q: qidx as u8,
                day: eff_day,
                is_esc: false,
                val: 0,
                tm: eff_tm,
            };
            if let Some((lo, hi, unit)) = q_range(qidx) {
                if val_kind != 3
                    || val_qty.has_dot
                    || val_qty.scale != 0
                    || val_qty.unit.get(..val_qty.unit_len) != Some(unit.as_bytes())
                    || val_qty.val < lo
                    || val_qty.val > hi
                {
                    return Err(malformed("invalid numeric screening question answer"));
                }
                an.val = val_qty.val;
            } else {
                if val_kind != 2 {
                    return Err(malformed("coded screening question requires valueCodeableConcept"));
                }
                let ans_list = q_answers(qidx);
                if !cs.is_text_only(val_cc) && cs.sys_bytes(val_cc) == SYS_LOINC.as_bytes() {
                    if let Some(ai) = ans_list
                        .iter()
                        .position(|&(_, lc)| lc.as_bytes() == cs.code_bytes(val_cc))
                    {
                        an.val = ai as i64;
                    } else {
                        an.is_esc = true;
                        an.val = val_cc as i64;
                    }
                } else {
                    an.is_esc = true;
                    an.val = val_cc as i64;
                }
            }
            m.ans.push(mem, an)?;
            return Ok(());
        }
    }

    // 3. Built-in Observation code (`OBS_CODES`)
    let mut builtin_idx: Option<usize> = None;
    if !is_text {
        for (i, &(os, oc, _)) in OBS_CODES.iter().enumerate() {
            if sys_b == os.as_bytes() && c_b == oc.as_bytes() {
                builtin_idx = Some(i);
                break;
            }
        }
    }

    if let Some(bidx) = builtin_idx {
        if seen_cat {
            return Err(malformed("built-in Observation must not carry category"));
        }
        let is_temp = bidx == 4 || bidx == 15 || bidx == 16;
        if seen_comp && !is_temp {
            return Err(malformed("component allowed only on temperature exclusions and custom readings"));
        }
        match bidx {
            0 => {
                // menstrual-bleeding
                if val_kind != 1 {
                    return Err(malformed("menstrual-bleeding requires valueBoolean"));
                }
                ctx.add_facts(1)?;
                ctx.bleed_seen.push(
                    mem,
                    BleedSeen {
                        day: eff_day,
                        tm: eff_tm,
                        val: if val_bool { 1 } else { 0 },
                    },
                )?;
            }
            1 => {
                // menstrual-flow
                if val_kind != 2 {
                    return Err(malformed("menstrual-flow requires valueCodeableConcept"));
                }
                ctx.add_facts(1)?;
                let mut matched_flow: Option<u8> = None;
                if !cs.is_text_only(val_cc) && cs.sys_bytes(val_cc) == CS_V2.as_bytes() {
                    let vcb = cs.code_bytes(val_cc);
                    for (fi, &fc) in FLOW_CODES.iter().enumerate() {
                        if vcb == fc.as_bytes() {
                            matched_flow = Some(fi as u8);
                            break;
                        }
                    }
                }
                if let Some(fl) = matched_flow {
                    ctx.flow_seen.push(
                        mem,
                        FlowSeen {
                            day: eff_day,
                            tm: eff_tm,
                            flow: fl,
                        },
                    )?;
                } else {
                    m.bleeding.push(
                        mem,
                        ScalarItem {
                            day: eff_day,
                            val: -(val_cc as i64) - 1,
                            tm: eff_tm,
                        },
                    )?;
                }
            }
            2 => {
                // pain
                if val_kind != 3
                    || val_qty.has_dot
                    || val_qty.scale != 0
                    || val_qty.unit.get(..val_qty.unit_len) != Some(b"{score}")
                    || !(0..=10).contains(&val_qty.val)
                {
                    return Err(malformed("invalid pain Observation valueQuantity"));
                }
                ctx.add_facts(1)?;
                m.pain.push(
                    mem,
                    ScalarItem {
                        day: eff_day,
                        val: val_qty.val,
                        tm: eff_tm,
                    },
                )?;
            }
            3 => {
                // symptom
                if val_kind != 2 {
                    return Err(malformed("symptom requires valueCodeableConcept"));
                }
                ctx.add_facts(1)?;
                m.symptoms.push(
                    mem,
                    SetItem {
                        day: eff_day,
                        concept: val_cc,
                        tm: eff_tm,
                    },
                )?;
            }
            4 | 15 | 16 => {
                // bbt (4), skin-temperature-deviation (15), nightly-skin-temperature (16)
                if val_kind != 3 || val_qty.scale > 2 {
                    return Err(malformed("temperature requires valueQuantity with at most 2 decimals"));
                }
                let degf = match val_qty.unit.get(..val_qty.unit_len).unwrap_or(&[]) {
                    b"Cel" => false,
                    b"[degF]" => true,
                    _ => return Err(malformed("temperature unit must be Cel or [degF]")),
                };
                let kind_id = if bidx == 4 { 0 } else if bidx == 16 { 2 } else { 1 };
                let (lo, hi) = temp_bounds(kind_id, degf);
                let h = val_qty
                    .val
                    .checked_mul(pow10(2 - val_qty.scale))
                    .ok_or(malformed("temperature overflow"))?;
                if h < lo || h > hi {
                    return Err(malformed("temperature out of range"));
                }
                let mut excluded = 0u8;
                let mut reason = -1i32;
                if seen_comp {
                    if ncomp > 2 {
                        return Err(malformed("temperature exclusion supports at most 2 components"));
                    }
                    let mut saw_excl = false;
                    let mut saw_reason = false;
                    for ci in 0..ncomp {
                        let cp = at(&comps, ci);
                        let csb = cs.sys_bytes(cp.code);
                        let ccb = cs.code_bytes(cp.code);
                        if !cs.is_text_only(cp.code)
                            && csb == CS_V2.as_bytes()
                            && ccb == b"reading-excluded"
                        {
                            if saw_excl || cp.val_kind != 1 || !cp.val_bool {
                                return Err(malformed("invalid reading-excluded component"));
                            }
                            saw_excl = true;
                            excluded = 1;
                        } else if !cs.is_text_only(cp.code)
                            && csb == CS_V2.as_bytes()
                            && ccb == b"reading-exclusion-reason"
                        {
                            if saw_reason || cp.val_kind != 2 {
                                return Err(malformed("invalid reading-exclusion-reason component"));
                            }
                            saw_reason = true;
                            let mut found = -1i32;
                            if !cs.is_text_only(cp.val_cc) {
                                let rsb = cs.sys_bytes(cp.val_cc);
                                let rcb = cs.code_bytes(cp.val_cc);
                                for (ri, &(es, ec)) in EXCLUDE_REASON_CODES.iter().enumerate() {
                                    if rsb == es.as_bytes() && rcb == ec.as_bytes() {
                                        found = ri as i32;
                                        break;
                                    }
                                }
                            }
                            reason = if found >= 0 {
                                found
                            } else {
                                8 + cp.val_cc as i32
                            };
                        } else {
                            return Err(malformed("unexpected temperature Observation.component"));
                        }
                    }
                    if !saw_excl {
                        return Err(malformed("temperature exclusion component requires reading-excluded=true"));
                    }
                }
                ctx.add_facts(1)?;
                let item = TempItem {
                    day: eff_day,
                    val: h,
                    tm: eff_tm,
                    excluded,
                    reason,
                };
                if bidx == 4 {
                    if m.bbt_on && m.bbt_degf != degf {
                        return Err(malformed("BBT readings disagree on unit"));
                    }
                    m.bbt_on = true;
                    m.bbt_degf = degf;
                    m.bbt.push(mem, item)?;
                } else {
                    let is_abs = bidx == 16;
                    if m.skin_on && (m.skin_degf != degf || m.skin_abs != is_abs) {
                        return Err(malformed("skin temperature readings disagree on kind or unit"));
                    }
                    m.skin_on = true;
                    m.skin_degf = degf;
                    m.skin_abs = is_abs;
                    m.skin.push(mem, item)?;
                }
            }
            5..=11 => {
                let sidx = bidx - 5;
                if val_kind != 2 {
                    return Err(malformed("coded built-in Observation requires valueCodeableConcept"));
                }
                ctx.add_facts(1)?;
                let k = level_count(sidx);
                let mut val_out = -(val_cc as i64) - 1;
                if !cs.is_text_only(val_cc) {
                    let vsb = cs.sys_bytes(val_cc);
                    let vcb = cs.code_bytes(val_cc);
                    for li in 0..k {
                        let (ls, lc) = level_pair(sidx, li);
                        if vsb == ls.as_bytes() && vcb == lc.as_bytes() {
                            val_out = li as i64;
                            break;
                        }
                    }
                }
                m.coded[sidx].push(
                    mem,
                    ScalarItem {
                        day: eff_day,
                        val: val_out,
                        tm: eff_tm,
                    },
                )?;
            }
            12 => {
                // sleep
                if val_kind != 3
                    || val_qty.has_dot
                    || val_qty.scale != 0
                    || val_qty.unit.get(..val_qty.unit_len) != Some(b"min")
                    || !(0..=1440).contains(&val_qty.val)
                {
                    return Err(malformed("invalid sleep Observation valueQuantity"));
                }
                ctx.add_facts(1)?;
                m.sleep.push(
                    mem,
                    ScalarItem {
                        day: eff_day,
                        val: val_qty.val,
                        tm: eff_tm,
                    },
                )?;
            }
            13 => {
                // contraceptive-pill-taken
                if val_kind != 1 {
                    return Err(malformed("contraceptive-pill-taken requires valueBoolean"));
                }
                ctx.add_facts(1)?;
                m.pill.push(
                    mem,
                    ScalarItem {
                        day: eff_day,
                        val: if val_bool { 0 } else { 1 },
                        tm: eff_tm,
                    },
                )?;
            }
            14 => {
                // menstrual-fluid-volume
                if val_kind != 3
                    || val_qty.has_dot
                    || val_qty.scale != 0
                    || val_qty.unit.get(..val_qty.unit_len) != Some(b"mL")
                    || !(0..=500).contains(&val_qty.val)
                {
                    return Err(malformed("invalid menstrual-fluid-volume Observation valueQuantity"));
                }
                ctx.add_facts(1)?;
                m.volume.push(
                    mem,
                    ScalarItem {
                        day: eff_day,
                        val: val_qty.val,
                        tm: eff_tm,
                    },
                )?;
            }
            _ => {
                // 17, 18, 19: interval codes cannot appear with effectiveDateTime
                return Err(malformed("interval Observation code requires effectivePeriod"));
            }
        }
        return Ok(());
    }

    // 4. Custom Observation series (boolean / coded / quantity / components)
    let is_vital = !is_text && is_r4_vital_sign(sys_b, c_b);
    if seen_cat != is_vital {
        return Err(malformed("category vital-signs must appear on and only on R4 vital-sign custom Observations"));
    }

    // Locate or allocate CustomSer for `code_cid`
    let mut ser_idx = usize::MAX;
    for ci in 0..m.ncustom.min(MAX_CUSTOM) {
        if m.cust(ci).code == code_cid {
            ser_idx = ci;
            break;
        }
    }

    if seen_comp {
        if val_kind != 0 {
            return Err(malformed("custom reading cannot carry both value[x] and component"));
        }
        if ser_idx == usize::MAX {
            if m.ncustom >= MAX_CUSTOM {
                return Err(malformed("too many custom series"));
            }
            ser_idx = m.ncustom;
            let mut s = CustomSer::empty();
            s.code = code_cid;
            s.shape = 3;
            *m.cust_mut(ser_idx) = s;
            m.ncustom += 1;
        }
        let ser = m.cust_mut(ser_idx);
        if ser.shape != 3 {
            return Err(malformed("custom series mixes component readings with scalar values"));
        }

        let mut row = [QNONE; MAX_COMP];
        let mut seen_col = [false; MAX_COMP];
        for ci in 0..ncomp {
            ctx.add_facts(1)?;
            let cp = at(&comps, ci);
            let cshape = cp.val_kind - 1; // 0=bool, 1=coded, 2=quantity
            let mut col = usize::MAX;
            for k in 0..ser.ncomp.min(MAX_COMP) {
                if at(&ser.comps, k).code == cp.code {
                    col = k;
                    break;
                }
            }
            if col == usize::MAX {
                if ser.ncomp >= MAX_COMP {
                    return Err(malformed("too many distinct components in custom series"));
                }
                col = ser.ncomp;
                let mut cd = CompDef {
                    code: cp.code,
                    shape: cshape,
                    unit: Sref::default(),
                    scale: 0,
                };
                if cshape == 2 {
                    cd.unit = cs
                        .st
                        .add(mem, cp.val_qty.unit.get(..cp.val_qty.unit_len).unwrap_or(&[]))?;
                    cd.scale = 6;
                }
                put(&mut ser.comps, col, cd);
                ser.ncomp += 1;
            } else {
                let cd = at(&ser.comps, col);
                if cd.shape != cshape {
                    return Err(malformed("custom component mixes value types"));
                }
                if cshape == 2
                    && cs.st.get(cd.unit) != cp.val_qty.unit.get(..cp.val_qty.unit_len).unwrap_or(&[])
                {
                    return Err(malformed("custom component mixes units"));
                }
            }
            if at(&seen_col, col) {
                return Err(malformed("duplicate component code in Observation"));
            }
            put(&mut seen_col, col, true);
            let encoded_v = match cshape {
                0 => if cp.val_bool { 1 } else { 0 },
                1 => cp.val_cc as i64,
                _ => {
                    let lim = qty_max_for_scale(cp.val_qty.scale);
                    if cp.val_qty.val.unsigned_abs() > lim as u64 {
                        return Err(malformed("component quantity out of bounds"));
                    }
                    cp.val_qty
                        .val
                        .checked_mul(pow10(6 - cp.val_qty.scale))
                        .ok_or(malformed("component quantity overflow"))?
                }
            };
            put(&mut row, col, encoded_v);
        }

        let off = ser.comp_vals.n as u32;
        for k in 0..MAX_COMP {
            ser.comp_vals.push(mem, at(&row, k))?;
        }
        ser.readings.push(
            mem,
            CompReading {
                day: eff_day,
                tm: eff_tm,
                vals_off: off,
            },
        )?;
        return Ok(());
    }

    if val_kind == 0 {
        return Err(malformed("custom Observation requires value[x] or component"));
    }
    ctx.add_facts(1)?;
    let shape = val_kind - 1; // 0=bool, 1=coded, 2=quantity
    if ser_idx == usize::MAX {
        if m.ncustom >= MAX_CUSTOM {
            return Err(malformed("too many custom series"));
        }
        ser_idx = m.ncustom;
        let mut s = CustomSer::empty();
        s.code = code_cid;
        s.shape = shape;
        if shape == 2 {
            s.unit = cs
                .st
                .add(mem, val_qty.unit.get(..val_qty.unit_len).unwrap_or(&[]))?;
            s.scale = 6;
        }
        *m.cust_mut(ser_idx) = s;
        m.ncustom += 1;
    }

    let ser = m.cust_mut(ser_idx);
    if ser.shape != shape {
        return Err(malformed("custom series mixes value types"));
    }
    match shape {
        0 => {
            ser.scalar.push(
                mem,
                ScalarItem {
                    day: eff_day,
                    val: if val_bool { 1 } else { 0 },
                    tm: eff_tm,
                },
            )?;
        }
        1 => {
            ser.set.push(
                mem,
                SetItem {
                    day: eff_day,
                    concept: val_cc,
                    tm: eff_tm,
                },
            )?;
        }
        _ => {
            if cs.st.get(ser.unit) != val_qty.unit.get(..val_qty.unit_len).unwrap_or(&[]) {
                return Err(malformed("custom quantity series mixes units"));
            }
            let lim = qty_max_for_scale(val_qty.scale);
            if val_qty.val.unsigned_abs() > lim as u64 {
                return Err(malformed("custom quantity out of bounds"));
            }
            let scaled = val_qty
                .val
                .checked_mul(pow10(6 - val_qty.scale))
                .ok_or(malformed("custom quantity overflow"))?;
            ser.scalar.push(
                mem,
                ScalarItem {
                    day: eff_day,
                    val: scaled,
                    tm: eff_tm,
                },
            )?;
        }
    }
    Ok(())
}

/* -------------------------------------------------------------------------- */
/* Bundle streaming entry point & bleeding/flow pairing                       */
/* -------------------------------------------------------------------------- */

fn pair_bleeding_and_flow<M: Mem>(
    mem: &mut M,
    ctx: &mut BundleCtx,
    m: &mut Model,
) -> R<()> {
    sort_by(mem, ctx.bleed_seen.as_mut_slice(), |a, b| {
        a.day.cmp(&b.day).then_with(|| cmp_tod(a.tm, b.tm)).then(a.val.cmp(&b.val))
    })?;
    sort_by(mem, ctx.flow_seen.as_mut_slice(), |a, b| {
        a.day.cmp(&b.day).then_with(|| cmp_tod(a.tm, b.tm)).then(a.flow.cmp(&b.flow))
    })?;

    let mut bi = 0usize;
    let mut fi = 0usize;
    let bn = ctx.bleed_seen.n;
    let fn_ = ctx.flow_seen.n;

    while bi < bn || fi < fn_ {
        let (day, tm) = match (bi < bn, fi < fn_) {
            (true, true) => {
                let b = ctx.bleed_seen.get(bi);
                let f = ctx.flow_seen.get(fi);
                match b.day.cmp(&f.day).then_with(|| cmp_tod(b.tm, f.tm)) {
                    core::cmp::Ordering::Greater => (f.day, f.tm),
                    _ => (b.day, b.tm),
                }
            }
            (true, false) => {
                let b = ctx.bleed_seen.get(bi);
                (b.day, b.tm)
            }
            (false, true) => {
                let f = ctx.flow_seen.get(fi);
                (f.day, f.tm)
            }
            (false, false) => break,
        };

        let mut f_cnt = 0usize;
        let mut t_cnt = 0usize;
        while bi < bn {
            let b = ctx.bleed_seen.get(bi);
            if b.day != day || b.tm != tm {
                break;
            }
            if b.val != 0 {
                t_cnt += 1;
            } else {
                f_cnt += 1;
            }
            bi += 1;
        }

        let mut none_cnt = 0usize;
        let mut level_counts = [0usize; 4]; // spotting(1)->0, light(2)->1, moderate(3)->2, heavy(4)->3
        let mut total_levels = 0usize;
        while fi < fn_ {
            let f = ctx.flow_seen.get(fi);
            if f.day != day || f.tm != tm {
                break;
            }
            if f.flow == 0 {
                none_cnt += 1;
            } else {
                let li = (f.flow - 1).min(3) as usize;
                let cur = at(&level_counts, li);
                put(&mut level_counts, li, cur + 1);
                total_levels += 1;
            }
            fi += 1;
        }

        if none_cnt > f_cnt {
            return Err(malformed("flow-none Observation requires matching menstrual-bleeding=false"));
        }
        if total_levels > t_cnt {
            return Err(malformed("menstrual-flow Observation requires matching menstrual-bleeding=true"));
        }

        for _ in 0..none_cnt {
            m.bleeding.push(mem, ScalarItem { day, val: 1, tm })?;
        }
        for _ in 0..(f_cnt - none_cnt) {
            m.bleeding.push(mem, ScalarItem { day, val: 0, tm })?;
        }
        for li in 0..4 {
            let st_val = (li + 3) as i64; // 3=spotting, 4=light, 5=moderate, 6=heavy
            for _ in 0..at(&level_counts, li) {
                m.bleeding.push(mem, ScalarItem { day, val: st_val, tm })?;
            }
        }
        for _ in 0..(t_cnt - total_levels) {
            m.bleeding.push(mem, ScalarItem { day, val: 2, tm })?;
        }
    }
    Ok(())
}

fn parse_bundle<M: Mem>(
    mem: &mut M,
    jr: &mut JsonReader<'_>,
    cs: &mut Concepts,
    ctx: &mut BundleCtx,
    m: &mut Model,
) -> R<()> {
    let mut seen_rt = false;
    let mut seen_id = false;
    let mut seen_meta = false;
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
                return Err(malformed("bundle.resourceType must be Bundle"));
            }
            Ok(())
        }
        b"id" => {
            if seen_id {
                return Err(malformed("duplicate Bundle.id"));
            }
            seen_id = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            if !is_valid_fhir_id(sbuf.get(..n).unwrap_or(&[])) {
                return Err(malformed("invalid Bundle.id"));
            }
            Ok(())
        }
        b"meta" => {
            if seen_meta {
                return Err(malformed("duplicate Bundle.meta"));
            }
            seen_meta = true;
            m.reduced = parse_bundle_meta(r)?;
            Ok(())
        }
        b"type" => {
            if seen_type {
                return Err(malformed("duplicate Bundle.type"));
            }
            seen_type = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            if sbuf.get(..n) != Some(b"collection") {
                return Err(malformed("Bundle.type must be collection"));
            }
            Ok(())
        }
        b"timestamp" => {
            if seen_ts {
                return Err(malformed("duplicate Bundle.timestamp"));
            }
            seen_ts = true;
            let n = parse_str_stack(r, &mut sbuf)?;
            let (day, tm) = parse_fhir_instant_strict(sbuf.get(..n).unwrap_or(&[]))
                .ok_or(malformed("invalid Bundle.timestamp"))?;
            m.has_exp = true;
            m.exp_day = day;
            m.exp_tm = tm;
            Ok(())
        }
        b"entry" => {
            if seen_entry {
                return Err(malformed("duplicate Bundle.entry"));
            }
            seen_entry = true;
            r.read_array(|ra| {
                let mut url_b = [0u8; 512];
                let url_len = peek_entry_full_url(ra, &mut url_b)?;
                let full_url = url_b.get(..url_len).unwrap_or(&[]);

                let mut seen_fu = false;
                let mut seen_res = false;
                let mut tmp_url = [0u8; 512];

                read_obj_keys(ra, |rb, ek| match ek {
                    b"fullUrl" => {
                        if seen_fu {
                            return Err(malformed("duplicate Bundle.entry.fullUrl"));
                        }
                        seen_fu = true;
                        let n = parse_str_stack(rb, &mut tmp_url)?;
                        if !is_valid_full_url(tmp_url.get(..n).unwrap_or(&[])) {
                            return Err(malformed("invalid Bundle.entry.fullUrl"));
                        }
                        Ok(())
                    }
                    b"resource" => {
                        if seen_res {
                            return Err(malformed("duplicate Bundle.entry.resource"));
                        }
                        seen_res = true;
                        let rt = peek_resource_type(rb)?;
                        match rt {
                            RT_PATIENT => parse_patient(mem, rb, cs, ctx, m, full_url),
                            RT_DEVICE => parse_device(mem, rb, cs, ctx, m, full_url),
                            RT_CONDITION => parse_condition(mem, rb, cs, ctx, m, full_url),
                            RT_PROCEDURE => parse_procedure(mem, rb, cs, ctx, m, full_url),
                            RT_MEDICATION => parse_medication(mem, rb, cs, ctx, m, full_url),
                            RT_OBSERVATION => parse_observation(mem, rb, cs, ctx, m, full_url),
                            _ => Err(malformed("unsupported resourceType")),
                        }
                    }
                    _ => Err(malformed("unknown or disallowed field in Bundle.entry")),
                })?;

                if !(seen_fu && seen_res) {
                    return Err(malformed("Bundle.entry requires fullUrl and resource"));
                }
                Ok(())
            })
        }
        _ => Err(malformed("unknown or disallowed field in Bundle")),
    })?;

    if !(seen_rt && seen_type && seen_entry) {
        return Err(malformed("Bundle requires resourceType, type, and entry"));
    }

    // Validate cardinality & all cross-entry references
    let pat_idx = ctx
        .patient_entry
        .ok_or(malformed("Bundle must contain exactly one Patient"))?;
    for i in 0..ctx.n_pat_refs {
        let rbytes = ctx.ref_pool.slice_ref(at(&ctx.pat_refs, i));
        match ctx.resolve_ref(rbytes) {
            Some(target) if target == pat_idx => {}
            _ => return Err(malformed("subject/asserter reference does not resolve to the Patient")),
        }
    }

    if let Some(dev_idx) = ctx.device_entry {
        if ctx.obs_without_dev > 0 {
            return Err(malformed("Observation.device must reference the Device when Bundle has a Device"));
        }
        for i in 0..ctx.n_dev_refs {
            let rbytes = ctx.ref_pool.slice_ref(at(&ctx.dev_refs, i));
            match ctx.resolve_ref(rbytes) {
                Some(target) if target == dev_idx => {}
                _ => return Err(malformed("Observation.device reference does not resolve to the Device")),
            }
        }
    } else if ctx.obs_with_dev > 0 {
        return Err(malformed("Observation.device present without a Device entry in Bundle"));
    }

    pair_bleeding_and_flow(mem, ctx, m)?;
    Ok(())
}

/// Top-level Full FHIR Lockdown card-contents parser (`{ "bundle"?: Shc2CycleLogBundle, "shlink"?: ShlInput }`).
pub fn parse_model<M: Mem>(mem: &mut M, input: &[u8]) -> R<(Model, Concepts)> {
    if !is_valid_utf8(input) {
        return Err(malformed("input is not valid UTF-8"));
    }
    let mut jr = JsonReader::new(input);
    let mut cs = Concepts::new(mem)?;
    let mut m = Model::new();
    let mut ctx = BundleCtx::new(mem)?;

    let mut seen_bundle = false;
    let mut seen_shlink = false;

    read_obj_keys(&mut jr, |r, key| match key {
        b"bundle" => {
            if seen_bundle {
                return Err(malformed("duplicate top-level bundle"));
            }
            seen_bundle = true;
            parse_bundle(mem, r, &mut cs, &mut ctx, &mut m)
        }
        b"shlink" => {
            if seen_shlink {
                return Err(malformed("duplicate top-level shlink"));
            }
            seen_shlink = true;
            let shl = shc2_codec_kit::parse_shlink_json(r, mem, &mut m.shl_buf)?;
            let u = m.shl_buf.slice_ref(shl.url);
            if u == b"https://" || u.contains(&0) {
                return Err(malformed("invalid shlink.url"));
            }
            if shl.has_flag && m.shl_buf.slice_ref(shl.flag).contains(&0) {
                return Err(malformed("invalid shlink.flag"));
            }
            if shl.has_label && m.shl_buf.slice_ref(shl.label).contains(&0) {
                return Err(malformed("invalid shlink.label"));
            }
            m.shlink = shl;
            Ok(())
        }
        b"resourceType" => Err(malformed(
            "expected card contents envelope {bundle?, shlink?}, not bare FHIR resource",
        )),
        _ => Err(malformed(
            "unknown top-level key (expected card contents envelope {bundle?, shlink?})",
        )),
    })?;
    jr.ensure_eof()?;

    if !seen_bundle && !seen_shlink {
        return Err(malformed("card input must contain bundle and/or shlink"));
    }

    if seen_bundle {
        // Compute internal dated span from all daily series, intervals, and answers
        if let Some((min_d, max_d)) = m.dated_min_max() {
            let span = (max_d as usize) - (min_d as usize) + 1;
            if span > MAX_DAYS {
                return Err(malformed("dated facts span exceeds 10000 days"));
            }
            m.has_dated = true;
            m.start = min_d as u32;
            m.days = span as u16;
            m.shift_dated_days(min_d);
        } else {
            m.has_dated = false;
            m.start = 0;
            m.days = 0;
        }

        m.normalize(mem, &mut cs)?;

        if seen_shlink && !m.has_clinical() {
            return Err(malformed(
                "cannot pair shlink with empty clinical bundle; omit bundle for link-only card",
            ));
        }
    }

    Ok((m, cs))
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
    use crate::api::{decode, encode};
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
            self.used = self
                .used
                .saturating_add(n.saturating_mul(core::mem::size_of::<T>()));
            Some(Box::leak(vec![T::default(); n].into_boxed_slice()))
        }
        fn used(&self) -> usize {
            self.used
        }
    }

    const MINIMAL_ENVELOPE: &[u8] = br#"{"bundle":{"resourceType":"Bundle","meta":{"profile":["https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle"]},"type":"collection","entry":[{"fullUrl":"urn:uuid:11111111-1111-4111-8111-111111111111","resource":{"resourceType":"Patient","id":"pat-1","name":[{"family":"Rivera","given":["Maya"]}],"birthDate":"1994-06-15"}},{"fullUrl":"urn:uuid:22222222-2222-4222-8222-222222222222","resource":{"resourceType":"Observation","status":"final","code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/cycle-log","code":"menstrual-bleeding","display":"Menstrual bleeding"}]},"subject":{"reference":"urn:uuid:11111111-1111-4111-8111-111111111111"},"effectiveDateTime":"2026-01-16","valueBoolean":true}},{"fullUrl":"urn:uuid:33333333-3333-4333-8333-333333333333","resource":{"resourceType":"Observation","status":"final","code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/cycle-log","code":"menstrual-flow","display":"Patient-reported menstrual flow category"}]},"subject":{"reference":"urn:uuid:11111111-1111-4111-8111-111111111111"},"effectiveDateTime":"2026-01-16","valueCodeableConcept":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/cycle-log","code":"flow-moderate"}]}}}]}}"#;

    #[test]
    fn roundtrip_and_idempotence() {
        let mut m1 = TestMem::new();
        let enc1 = encode(&mut m1, MINIMAL_ENVELOPE);
        assert_eq!(enc1.status, 0, "encode failed");

        let mut m2 = TestMem::new();
        let dec1 = decode(&mut m2, enc1.data);
        assert_eq!(dec1.status, 0, "decode failed");
        assert!(dec1.data.starts_with(b"{\"bundle\":{\"resourceType\":\"Bundle\""));

        let mut m3 = TestMem::new();
        let enc2 = encode(&mut m3, dec1.data);
        assert_eq!(enc2.status, 0, "re-encode failed");
        assert_eq!(enc1.data, enc2.data, "wire bytes not bit-identical");
    }

    #[test]
    fn shlink_only_and_hybrid_roundtrip() {
        let link_only = br#"{"shlink":{"url":"https://shl.example.org/m/abc123","key":"dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA","flag":"LP","label":"Chart"}}"#;
        let mut m1 = TestMem::new();
        let e1 = encode(&mut m1, link_only);
        assert_eq!(e1.status, 0);
        let mut m2 = TestMem::new();
        let d1 = decode(&mut m2, e1.data);
        assert_eq!(d1.status, 0);
        assert!(d1.data.starts_with(b"{\"shlink\":{"));
        let mut m3 = TestMem::new();
        let e2 = encode(&mut m3, d1.data);
        assert_eq!(e2.status, 0);
        assert_eq!(e1.data, e2.data);

        // Empty anonymous bundle + shlink must be rejected
        let empty_hybrid = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}}]},"shlink":{"url":"https://shl.example.org/m/abc123","key":"dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA"}}"#;
        let mut m4 = TestMem::new();
        assert_ne!(encode(&mut m4, empty_hybrid).status, 0);
    }

    #[test]
    fn rejects_non_conforming_inputs() {
        let bad_cases: &[&[u8]] = &[
            // empty envelope
            br#"{}"#,
            // bare Bundle
            br#"{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}}]}"#,
            // old draft model
            br#"{"bleeding":[{"date":"2026-01-16","value":"moderate"}]}"#,
            // duplicate key
            br#"{"bundle":{"resourceType":"Bundle","type":"collection","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}}]}}"#,
            // 2 patients
            br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Patient","id":"1"}}]}}"#,
            // Patient.telecom disallowed
            br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0","telecom":[{"system":"phone","value":"555-0100"}]}}]}}"#,
            // entered-in-error Observation
            br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","status":"entered-in-error","code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/cycle-log","code":"menstrual-bleeding","display":"Menstrual bleeding"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-01-16","valueBoolean":true}}]}}"#,
            // contained resource
            br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0","contained":[{"resourceType":"Organization","id":"o1"}]}}]}}"#,
            // primitive extension _birthDate
            br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0","birthDate":"1994-06-15","_birthDate":{"id":"x"}}}]}}"#,
            // dangling reference
            br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","status":"final","code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/cycle-log","code":"menstrual-bleeding","display":"Menstrual bleeding"}]},"subject":{"reference":"resource:99"},"effectiveDateTime":"2026-01-16","valueBoolean":true}}]}}"#,
            // unknown extension
            br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0","extension":[{"url":"http://example.org/ext","valueString":"x"}]}}]}}"#,
            // bogus display on built-in flow concept
            br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Observation","status":"final","code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/cycle-log","code":"menstrual-bleeding","display":"Menstrual bleeding"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-01-16","valueBoolean":true}},{"fullUrl":"resource:2","resource":{"resourceType":"Observation","status":"final","code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/cycle-log","code":"menstrual-flow","display":"Patient-reported menstrual flow category"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-01-16","valueCodeableConcept":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/cycle-log","code":"flow-moderate","display":"Bogus Flow"}]}}}]}}"#,
            // bogus display on Condition.clinicalStatus
            br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Condition","clinicalStatus":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/condition-clinical","code":"active","display":"Bogus Status"}]},"code":{"coding":[{"system":"http://snomed.info/sct","code":"237055002"}]},"subject":{"reference":"resource:0"},"asserter":{"reference":"resource:0"}}}]}}"#,
        ];
        for (i, case) in bad_cases.iter().enumerate() {
            let mut m = TestMem::new();
            let res = encode(&mut m, case);
            assert_ne!(res.status, 0, "bad case {} unexpectedly accepted", i);
        }
    }

    #[test]
    fn all_builtins_have_valid_official_displays_and_fold_canonically() {
        let mut mem = TestMem::new();
        let cs = Concepts::new(&mut mem).unwrap();
        for cid in 0..cs.n_builtins {
            let sys = cs.sys_bytes(cid as u32);
            let code = cs.code_bytes(cid as u32);
            let disp = builtin_display(sys, code).unwrap_or_else(|| {
                panic!(
                    "missing builtin_display for {}|{}",
                    core::str::from_utf8(sys).unwrap(),
                    core::str::from_utf8(code).unwrap()
                )
            });
            assert!(
                is_valid_text(disp.as_bytes(), 128),
                "invalid builtin_display '{}' ({} chars)",
                disp,
                disp.chars().count()
            );
        }
        assert_eq!(
            builtin_display(SYS_OBS_CAT.as_bytes(), b"vital-signs"),
            Some("Vital Signs")
        );
        for &c in &COND_STATUS_NAMES {
            let d = cond_status_display(c.as_bytes()).unwrap();
            assert!(is_valid_text(d.as_bytes(), 128));
        }

        // Omitted display on built-ins + clinicalStatus produces identical wire bytes as official display
        let omitted = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},{"fullUrl":"resource:1","resource":{"resourceType":"Condition","clinicalStatus":{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/condition-clinical","code":"active"}]},"code":{"coding":[{"system":"http://snomed.info/sct","code":"237055002"}]},"subject":{"reference":"resource:0"},"asserter":{"reference":"resource:0"}}},{"fullUrl":"resource:2","resource":{"resourceType":"Observation","status":"final","code":{"coding":[{"system":"https://lab.smarthealth.cards/CodeSystem/cycle-log","code":"menstrual-bleeding"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"2026-01-16","valueBoolean":true}}]}}"#;
        let mut m1 = TestMem::new();
        let e1 = encode(&mut m1, omitted);
        assert_eq!(e1.status, 0, "omitted display encode failed");
        let mut m2 = TestMem::new();
        let d1 = decode(&mut m2, e1.data);
        assert_eq!(d1.status, 0, "decode failed");
        let decoded_str = core::str::from_utf8(d1.data).unwrap();
        assert!(decoded_str.contains("\"display\":\"Active\""));
        assert!(decoded_str.contains("\"display\":\"Polycystic ovary syndrome\""));
        assert!(decoded_str.contains("\"display\":\"Menstrual bleeding\""));
        let mut m3 = TestMem::new();
        let e2 = encode(&mut m3, d1.data);
        assert_eq!(e2.status, 0, "re-encode with official displays failed");
        assert_eq!(e1.data, e2.data, "canonical folding wire bytes must match");
    }
}
