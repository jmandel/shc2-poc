//! ColFHIR-v2: Schema-Agnostic Structural / Columnar + DAG-Interned + Predictive JSON-AST Codec.
//!
//! Pure `#![no_std]` + `alloc`, `#![forbid(unsafe_code)]`, ZERO floats (`f32`/`f64`), ZERO panics.
//! Works on ANY FHIR R4/R4B/R5/R6 Bundle (or arbitrary JSON object) with zero profile assumptions.
//!
//! Key compression mechanisms:
//! 1. Bottom-up DAG hash-consing of repeated non-trivial subtrees (skipping numeric `value` objects
//!    so homogeneous numeric timeseries columns remain unbroken).
//! 2. Schema-agnostic columnar transposition by property key and array-element context, with a
//!    static 230-key FHIR dictionary, frequency-sorted object shapes, and RLE/uniform coding.
//! 3. Per-column integer predictive coding (`order` in `0..=5`):
//!    - `0`: raw
//!    - `1`: 1st-order delta (`x[i] - x[i-1]`)
//!    - `2`: 2nd-order linear (`x[i] - (2*x[i-1] - x[i-2])`)
//!    - `3`: damped linear (`x[i] - (x[i-1] + ((x[i-1] - x[i-2]) >> 1))`)
//!    - `4`: stride-2 delta (`x[i] - x[i-2]`, e.g. interleaved Systolic/Diastolic BP)
//!    - `5`: stride-3 delta (`x[i] - x[i-3]`, e.g. interleaved Systolic/Diastolic/HR panels)
//!    applied to scaled numeric columns (`NM_SCALED`, `NM_INT_WITH_EXC`), ISO-8601 epochs
//!    (`SM_ISODATE`), prefix-counter IDs (`SM_PREFIXSEQ`, incl. zero-padded counters like `obs-0001`),
//!    and space-separated numeric-series strings (`SM_NUMSERIES`, e.g. `SampledData.data`).
//! 4. Exact lossless Base64 decoding (`SM_BASE64`) for binary attachments.
//! 5. Single-stream container (`[struct_len: uvar][struct_bytes][text_len: uvar][text_bytes]`)
//!    designed to be wrapped by Brotli-11 + `fhir112k.dict`.

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;
use shc2_codec_kit::mem::{limit, malformed, R};

use crate::{MAX_JSON_DEPTH, MAX_OUTPUT_BYTES};

const COLFHIR_MAGIC: u8 = 0x43; // 'C'
const COLFHIR_VERSION: u8 = 0x04; // ColFHIR-v2 pure-integer + predictive coding

const K_NULL: u8 = 0;
const K_BOOL: u8 = 1;
const K_NUM: u8 = 2;
const K_STR: u8 = 3;
const K_OBJ: u8 = 4;
const K_ARR: u8 = 5;
const K_SUBTREE: u8 = 6;

const SM_UNIFORM: u8 = 0;
const SM_LOCALDICT: u8 = 1;
const SM_ISODATE: u8 = 2;
const SM_PREFIXSEQ: u8 = 3;
const SM_NUMSERIES: u8 = 4;
const SM_GENERAL: u8 = 5;
const SM_BASE64: u8 = 6;

const NM_UNIFORM: u8 = 0;
const NM_SCALED: u8 = 1;
const NM_INT_WITH_EXC: u8 = 2;
const NM_RAW: u8 = 3;

const MAX_COLFHIR_COLS: usize = 65_536;
const MAX_COLFHIR_SHAPES: usize = 65_536;
const MAX_COLFHIR_SUBTREES: usize = 131_072;
const MAX_COLFHIR_ITEMS: usize = 2_000_000;
const MAX_COLFHIR_ENCODE_NODES: usize = 250_000;

/// Static FHIR key dictionary (index `i` encoded as `i + 1`; `0` escapes to literal text).
pub const STATIC_FHIR_KEYS: &[&str] = &[
    "resourceType", "entry", "fullUrl", "resource", "type", "id", "meta", "profile",
    "tag", "security", "language", "text", "status", "div", "contained", "extension",
    "modifierExtension", "url", "coding", "system", "version", "code", "display",
    "userSelected", "value", "unit", "comparator", "reference", "identifier", "use",
    "assigner", "period", "start", "end", "subject", "patient", "encounter", "context",
    "category", "effectiveDateTime", "effectivePeriod", "effectiveInstant", "issued",
    "recordedDate", "authoredOn", "date", "dateTime", "timestamp", "onsetDateTime",
    "onsetPeriod", "onsetAge", "abatementDateTime", "performedDateTime", "performedPeriod",
    "occurrenceDateTime", "valueQuantity", "valueCodeableConcept", "valueString",
    "valueBoolean", "valueInteger", "valueDecimal", "valueDateTime", "valueDate",
    "valueReference", "valueRatio", "valueRange", "valueSampledData", "valueAttachment",
    "valuePeriod", "valueUri", "valueUrl", "valueCanonical", "valueCode", "valueIdentifier",
    "component", "interpretation", "note", "bodySite", "method", "specimen", "device",
    "referenceRange", "low", "high", "hasMember", "derivedFrom", "performer", "author",
    "requester", "recorder", "asserter", "participant", "actor", "agent", "who",
    "clinicalStatus", "verificationStatus", "severity", "criticality", "reaction",
    "manifestation", "substance", "intent", "priority", "medicationCodeableConcept",
    "medicationReference", "medication", "dosageInstruction", "dosage", "timing", "repeat",
    "frequency", "periodUnit", "boundsDuration", "route", "doseAndRate", "doseQuantity",
    "doseRange", "asNeededBoolean", "reasonCode", "reasonReference", "vaccineCode",
    "lotNumber", "expirationDate", "site", "protocolApplied", "doseNumberPositiveInt",
    "targetDisease", "active", "name", "family", "given", "prefix", "suffix", "telecom",
    "gender", "birthDate", "deceasedBoolean", "address", "line", "city", "district",
    "state", "postalCode", "country", "maritalStatus", "communication", "preferred",
    "contact", "relationship", "title", "section", "custodian", "attester", "mode",
    "time", "party", "result", "conclusion", "conclusionCode", "presentedForm",
    "contentType", "data", "hash", "creation", "content", "attachment", "media", "link",
    "relation", "beneficiary", "subscriber", "subscriberId", "dependent", "payor", "class",
    "costToBeneficiary", "valueMoney", "currency", "exception", "coverage", "plan",
    "benefit", "limit", "specificCost", "ownedBy", "administeredBy", "manufacturer",
    "modelNumber", "serialNumber", "distinctIdentifier", "udiCarrier", "deviceName",
    "parent", "location", "partOf", "alias", "managingOrganization", "practitioner",
    "organization", "specialty", "endpoint", "provision", "scope", "policy", "source",
    "target", "recorded", "activity", "entity", "what", "role", "focus", "for", "owner",
    "input", "output", "description", "addresses", "supportingInfo", "goal", "outcome",
    "numerator", "denominator", "origin", "factor", "lowerLimit", "upperLimit", "dimensions",
    "item", "productOrService", "diagnosis", "insurance", "total", "created", "insurer",
    "provider", "request", "disposition", "adjudication", "amount", "rank",
];

// ---------------------------------------------------------------------------
// Compact Zero-Bloat Open-Addressed Hash Interner (replaces BTreeMap bloat!)
// ---------------------------------------------------------------------------

const EMPTY_SLOT: u32 = u32::MAX;
const FNV_OFFSET: u64 = 0xcbf29ce484222325;
const FNV_PRIME: u64 = 0x100000001b3;

#[inline]
fn fnv_bytes(mut h: u64, b: &[u8]) -> u64 {
    for &x in b {
        h ^= x as u64;
        h = h.wrapping_mul(FNV_PRIME);
    }
    h
}

#[inline]
fn fnv_u64(h: u64, v: u64) -> u64 {
    fnv_bytes(h, &v.to_le_bytes())
}

struct StrTable<'a> {
    items: Vec<&'a str>,
    counts: Vec<usize>,
    hashes: Vec<u64>,
    slots: Vec<u32>,
}

impl<'a> StrTable<'a> {
    fn new() -> Self {
        Self {
            items: Vec::new(),
            counts: Vec::new(),
            hashes: Vec::new(),
            slots: vec![EMPTY_SLOT; 32],
        }
    }

    fn grow(&mut self) {
        let new_cap = (self.slots.len() * 2).max(32);
        let mask = new_cap - 1;
        let mut slots = vec![EMPTY_SLOT; new_cap];
        for (id, &h) in self.hashes.iter().enumerate() {
            let mut idx = (h as usize) & mask;
            while slots[idx] != EMPTY_SLOT {
                idx = (idx + 1) & mask;
            }
            slots[idx] = id as u32;
        }
        self.slots = slots;
    }

    fn get(&self, s: &str) -> Option<usize> {
        let h = fnv_bytes(FNV_OFFSET, s.as_bytes());
        let mask = self.slots.len() - 1;
        let mut idx = (h as usize) & mask;
        loop {
            let slot = self.slots[idx];
            if slot == EMPTY_SLOT {
                return None;
            }
            let id = slot as usize;
            if self.hashes[id] == h && self.items[id] == s {
                return Some(id);
            }
            idx = (idx + 1) & mask;
        }
    }

    fn intern(&mut self, s: &'a str) -> usize {
        if (self.items.len() + 1) * 10 >= self.slots.len() * 7 {
            self.grow();
        }
        let h = fnv_bytes(FNV_OFFSET, s.as_bytes());
        let mask = self.slots.len() - 1;
        let mut idx = (h as usize) & mask;
        loop {
            let slot = self.slots[idx];
            if slot == EMPTY_SLOT {
                let id = self.items.len();
                self.items.push(s);
                self.counts.push(1);
                self.hashes.push(h);
                self.slots[idx] = id as u32;
                return id;
            }
            let id = slot as usize;
            if self.hashes[id] == h && self.items[id] == s {
                self.counts[id] += 1;
                return id;
            }
            idx = (idx + 1) & mask;
        }
    }
}

struct IdxHashTable {
    hashes: Vec<u64>,
    slots: Vec<u32>,
}

impl IdxHashTable {
    fn new() -> Self {
        Self {
            hashes: Vec::new(),
            slots: vec![EMPTY_SLOT; 32],
        }
    }

    fn grow(&mut self) {
        let new_cap = (self.slots.len() * 2).max(32);
        let mask = new_cap - 1;
        let mut slots = vec![EMPTY_SLOT; new_cap];
        for (id, &h) in self.hashes.iter().enumerate() {
            let mut idx = (h as usize) & mask;
            while slots[idx] != EMPTY_SLOT {
                idx = (idx + 1) & mask;
            }
            slots[idx] = id as u32;
        }
        self.slots = slots;
    }

    fn intern<F: FnMut(usize) -> bool>(&mut self, h: u64, mut eq: F) -> (usize, bool) {
        if (self.hashes.len() + 1) * 10 >= self.slots.len() * 7 {
            self.grow();
        }
        let mask = self.slots.len() - 1;
        let mut idx = (h as usize) & mask;
        loop {
            let slot = self.slots[idx];
            if slot == EMPTY_SLOT {
                let id = self.hashes.len();
                self.hashes.push(h);
                self.slots[idx] = id as u32;
                return (id, true);
            }
            let id = slot as usize;
            if self.hashes[id] == h && eq(id) {
                return (id, false);
            }
            idx = (idx + 1) & mask;
        }
    }
}

// ---------------------------------------------------------------------------
// Bounded ByteWriter / ByteReader (LEB128 + ZigZag)
// ---------------------------------------------------------------------------

struct ByteWriter {
    buf: Vec<u8>,
}

impl ByteWriter {
    fn new() -> Self {
        Self { buf: Vec::new() }
    }

    fn push(&mut self, b: u8) -> R<()> {
        if self.buf.try_reserve(1).is_err() {
            return Err(limit("out of memory"));
        }
        self.buf.push(b);
        Ok(())
    }

    fn extend(&mut self, s: &[u8]) -> R<()> {
        if self.buf.try_reserve(s.len()).is_err() {
            return Err(limit("out of memory"));
        }
        self.buf.extend_from_slice(s);
        Ok(())
    }

    fn uvar(&mut self, mut v: u64) -> R<()> {
        loop {
            let b = (v & 0x7F) as u8;
            v >>= 7;
            if v == 0 {
                return self.push(b);
            }
            self.push(b | 0x80)?;
        }
    }

    fn uvar_usize(&mut self, v: usize) -> R<()> {
        self.uvar(v as u64)
    }

    fn svar(&mut self, v: i64) -> R<()> {
        let zz = ((v << 1) ^ (v >> 63)) as u64;
        self.uvar(zz)
    }

    fn len_bytes(&mut self, b: &[u8]) -> R<()> {
        self.uvar_usize(b.len())?;
        self.extend(b)
    }
}

struct ByteReader<'a> {
    buf: &'a [u8],
    pos: usize,
}

impl<'a> ByteReader<'a> {
    fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    fn u8(&mut self) -> R<u8> {
        let Some(&b) = self.buf.get(self.pos) else {
            return Err(malformed("unexpected EOF in colfhir stream"));
        };
        self.pos += 1;
        Ok(b)
    }

    fn uvar(&mut self) -> R<u64> {
        let mut val: u64 = 0;
        let mut shift: u32 = 0;
        for _ in 0..10 {
            let b = self.u8()?;
            if shift == 63 && (b & 0xFE) != 0 {
                return Err(malformed("uvar overflow"));
            }
            val |= ((b & 0x7F) as u64) << shift;
            if (b & 0x80) == 0 {
                return Ok(val);
            }
            shift += 7;
        }
        Err(malformed("overlong uvar"))
    }

    fn uvar_usize(&mut self) -> R<usize> {
        let v = self.uvar()?;
        usize::try_from(v).map_err(|_| limit("length exceeds usize"))
    }

    fn svar(&mut self) -> R<i64> {
        let zz = self.uvar()?;
        Ok(((zz >> 1) as i64) ^ (-((zz & 1) as i64)))
    }

    fn bytes(&mut self, n: usize) -> R<&'a [u8]> {
        let end = self
            .pos
            .checked_add(n)
            .ok_or_else(|| limit("colfhir slice length overflow"))?;
        let Some(slice) = self.buf.get(self.pos..end) else {
            return Err(malformed("unexpected EOF in colfhir bytes"));
        };
        self.pos = end;
        Ok(slice)
    }
}

// ---------------------------------------------------------------------------
// Per-Column Integer Predictive Series Coding
//   0 = raw
//   1 = 1st-order delta: x[i] - x[i-1]
//   2 = 2nd-order linear: x[i] - (2*x[i-1] - x[i-2])
//   3 = damped linear: x[i] - (x[i-1] + ((x[i-1] - x[i-2]) >> 1))
//   4 = stride-2 delta: x[i] - x[i-2]
//   5 = stride-3 delta: x[i] - x[i-3]
// ---------------------------------------------------------------------------

#[inline]
fn predict_next(order: u8, i: usize, p1: i64, p2: i64, p3: i64) -> i128 {
    match order {
        0 => 0,
        1 => {
            if i == 0 {
                0
            } else {
                p1 as i128
            }
        }
        2 => {
            if i == 0 {
                0
            } else if i == 1 {
                p1 as i128
            } else {
                2i128 * (p1 as i128) - (p2 as i128)
            }
        }
        3 => {
            if i == 0 {
                0
            } else if i == 1 {
                p1 as i128
            } else {
                let diff = (p1 as i128) - (p2 as i128);
                (p1 as i128) + (diff >> 1)
            }
        }
        4 => {
            if i < 2 {
                0
            } else {
                p2 as i128
            }
        }
        5 => {
            if i < 3 {
                0
            } else {
                p3 as i128
            }
        }
        _ => 0,
    }
}

#[inline]
fn shannon_bit_cost(r: i64) -> u64 {
    if r == 0 {
        1
    } else {
        (64 - r.unsigned_abs().leading_zeros()) as u64 + 2
    }
}

fn encode_int_series(out: &mut ByteWriter, vals: &[i64]) -> R<()> {
    let max_order: u8 = if vals.len() >= 4 {
        5
    } else if vals.len() >= 3 {
        4
    } else if vals.len() >= 2 {
        1
    } else {
        0
    };

    let mut best_order: u8 = 0;
    let mut best_cost: u64 = u64::MAX;

    for order in 0..=max_order {
        let mut p1: i64 = 0;
        let mut p2: i64 = 0;
        let mut p3: i64 = 0;
        let mut cost: u64 = 0;
        let mut ok = true;
        for (i, &v) in vals.iter().enumerate() {
            let hat = predict_next(order, i, p1, p2, p3);
            let r128 = (v as i128) - hat;
            let Ok(r) = i64::try_from(r128) else {
                ok = false;
                break;
            };
            cost = cost.saturating_add(shannon_bit_cost(r));
            p3 = p2;
            p2 = p1;
            p1 = v;
        }
        if ok && cost < best_cost {
            best_cost = cost;
            best_order = order;
        }
    }

    out.push(best_order)?;
    let mut p1: i64 = 0;
    let mut p2: i64 = 0;
    let mut p3: i64 = 0;
    for (i, &v) in vals.iter().enumerate() {
        let hat = predict_next(best_order, i, p1, p2, p3);
        let r = ((v as i128) - hat) as i64;
        out.svar(r)?;
        p3 = p2;
        p2 = p1;
        p1 = v;
    }
    Ok(())
}

fn decode_int_series(r: &mut ByteReader<'_>, count: usize) -> R<Vec<i64>> {
    let order = r.u8()?;
    if order > 5 {
        return Err(malformed("invalid int series predictor tag"));
    }
    let mut out = Vec::new();
    if out.try_reserve_exact(count).is_err() {
        return Err(limit("out of memory"));
    }
    let mut p1: i64 = 0;
    let mut p2: i64 = 0;
    let mut p3: i64 = 0;
    for i in 0..count {
        let res = r.svar()?;
        let hat = predict_next(order, i, p1, p2, p3);
        let v128 = hat + (res as i128);
        let Ok(v) = i64::try_from(v128) else {
            return Err(malformed("int series reconstruction overflow"));
        };
        out.push(v);
        p3 = p2;
        p2 = p1;
        p1 = v;
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Compact RLE / Uniform / Raw sequence coding for small unsigned integers
// ---------------------------------------------------------------------------

fn encode_uvar_seq(out: &mut ByteWriter, vals: &[usize]) -> R<()> {
    if vals.len() >= 2 {
        let first = vals[0];
        if vals.iter().all(|&v| v == first) {
            out.push(1)?;
            return out.uvar_usize(first);
        }
    }

    let mut raw = ByteWriter::new();
    raw.push(0)?;
    for &v in vals {
        raw.uvar_usize(v)?;
    }

    if vals.len() >= 4 {
        let mut rle = ByteWriter::new();
        rle.push(2)?;
        let mut i = 0;
        while i < vals.len() {
            let v = vals[i];
            let mut run = 1usize;
            while i + run < vals.len() && vals[i + run] == v {
                run += 1;
            }
            rle.uvar_usize(v)?;
            rle.uvar_usize(run)?;
            i += run;
        }
        if rle.buf.len() < raw.buf.len() {
            return out.extend(&rle.buf);
        }
    }
    out.extend(&raw.buf)
}

fn decode_uvar_seq(r: &mut ByteReader<'_>, count: usize, max_val_excl: Option<usize>) -> R<Vec<usize>> {
    let mode = r.u8()?;
    let mut out = Vec::new();
    if out.try_reserve_exact(count).is_err() {
        return Err(limit("out of memory"));
    }
    match mode {
        1 => {
            if count == 0 {
                return Err(malformed("uniform uvar seq with zero count"));
            }
            let v = r.uvar_usize()?;
            if let Some(m) = max_val_excl {
                if v >= m {
                    return Err(malformed("uvar seq value out of bounds"));
                }
            }
            out.resize(count, v);
            Ok(out)
        }
        0 => {
            for _ in 0..count {
                let v = r.uvar_usize()?;
                if let Some(m) = max_val_excl {
                    if v >= m {
                        return Err(malformed("uvar seq value out of bounds"));
                    }
                }
                out.push(v);
            }
            Ok(out)
        }
        2 => {
            while out.len() < count {
                let v = r.uvar_usize()?;
                if let Some(m) = max_val_excl {
                    if v >= m {
                        return Err(malformed("uvar seq value out of bounds"));
                    }
                }
                let run = r.uvar_usize()?;
                if run == 0 || run > count - out.len() {
                    return Err(malformed("invalid RLE run length"));
                }
                for _ in 0..run {
                    out.push(v);
                }
            }
            Ok(out)
        }
        _ => Err(malformed("invalid uvar seq mode")),
    }
}

// ---------------------------------------------------------------------------
// Pure-Integer Calendar Math (Howard Hinnant) + Exact ISO-8601 Codec
// ---------------------------------------------------------------------------

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400) as u64;
    let m64 = m as u64;
    let d64 = d as u64;
    let doy = (153 * (if m64 > 2 { m64 - 3 } else { m64 + 9 }) + 2) / 5 + d64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

fn civil_from_days(z: i64) -> Option<(i64, u32, u32)> {
    let z = z.checked_add(719_468)?;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    if !(0..=9999).contains(&y) {
        return None;
    }
    Some((y, m as u32, d as u32))
}

fn parse_digits_u32(b: &[u8]) -> Option<u32> {
    let mut v: u32 = 0;
    for &c in b {
        if !c.is_ascii_digit() {
            return None;
        }
        v = v.checked_mul(10)?.checked_add((c - b'0') as u32)?;
    }
    Some(v)
}

fn push_padded_u32(out: &mut String, val: u32, width: usize) {
    let mut tmp = [b'0'; 10];
    let mut v = val;
    for i in (0..width).rev() {
        tmp[i] = b'0' + (v % 10) as u8;
        v /= 10;
    }
    for &c in &tmp[..width] {
        out.push(c as char);
    }
}

fn is_valid_tz_suffix(tz: &str) -> bool {
    let b = tz.as_bytes();
    if b.is_empty() || b == b"Z" {
        return true;
    }
    if b.len() == 6
        && (b[0] == b'+' || b[0] == b'-')
        && b[1].is_ascii_digit()
        && b[2].is_ascii_digit()
        && b[3] == b':'
        && b[4].is_ascii_digit()
        && b[5].is_ascii_digit()
    {
        let hh = (b[1] - b'0') * 10 + (b[2] - b'0');
        let mm = (b[4] - b'0') * 10 + (b[5] - b'0');
        return hh <= 23 && mm <= 59;
    }
    false
}

fn format_iso(tmpl: &str, epoch: i64) -> Option<String> {
    if tmpl == "D" {
        let (y, mo, d) = civil_from_days(epoch)?;
        let mut s = String::with_capacity(10);
        push_padded_u32(&mut s, y as u32, 4);
        s.push('-');
        push_padded_u32(&mut s, mo, 2);
        s.push('-');
        push_padded_u32(&mut s, d, 2);
        return Some(s);
    }
    if tmpl == "YM" {
        let y = epoch.div_euclid(12);
        let mo = epoch.rem_euclid(12) + 1;
        if !(0..=9999).contains(&y) {
            return None;
        }
        let mut s = String::with_capacity(7);
        push_padded_u32(&mut s, y as u32, 4);
        s.push('-');
        push_padded_u32(&mut s, mo as u32, 2);
        return Some(s);
    }
    let (kind, tz) = tmpl.split_once('|')?;
    if !is_valid_tz_suffix(tz) {
        return None;
    }
    match kind {
        "M" => {
            let days = epoch.div_euclid(1440);
            let rem = epoch.rem_euclid(1440) as u32;
            let (y, mo, d) = civil_from_days(days)?;
            let mut s = String::with_capacity(16 + tz.len());
            push_padded_u32(&mut s, y as u32, 4);
            s.push('-');
            push_padded_u32(&mut s, mo, 2);
            s.push('-');
            push_padded_u32(&mut s, d, 2);
            s.push('T');
            push_padded_u32(&mut s, rem / 60, 2);
            s.push(':');
            push_padded_u32(&mut s, rem % 60, 2);
            s.push_str(tz);
            Some(s)
        }
        "S" => {
            let days = epoch.div_euclid(86_400);
            let rem = epoch.rem_euclid(86_400) as u32;
            let (y, mo, d) = civil_from_days(days)?;
            let mut s = String::with_capacity(19 + tz.len());
            push_padded_u32(&mut s, y as u32, 4);
            s.push('-');
            push_padded_u32(&mut s, mo, 2);
            s.push('-');
            push_padded_u32(&mut s, d, 2);
            s.push('T');
            push_padded_u32(&mut s, rem / 3600, 2);
            s.push(':');
            push_padded_u32(&mut s, (rem % 3600) / 60, 2);
            s.push(':');
            push_padded_u32(&mut s, rem % 60, 2);
            s.push_str(tz);
            Some(s)
        }
        "F1" | "F2" | "F3" => {
            let flen = (kind.as_bytes()[1] - b'0') as usize;
            let secs = epoch.div_euclid(1000);
            let ms = epoch.rem_euclid(1000) as u32;
            let days = secs.div_euclid(86_400);
            let rem = secs.rem_euclid(86_400) as u32;
            let (y, mo, d) = civil_from_days(days)?;
            let mut s = String::with_capacity(23 + tz.len());
            push_padded_u32(&mut s, y as u32, 4);
            s.push('-');
            push_padded_u32(&mut s, mo, 2);
            s.push('-');
            push_padded_u32(&mut s, d, 2);
            s.push('T');
            push_padded_u32(&mut s, rem / 3600, 2);
            s.push(':');
            push_padded_u32(&mut s, (rem % 3600) / 60, 2);
            s.push(':');
            push_padded_u32(&mut s, rem % 60, 2);
            s.push('.');
            let mut ms_str = String::with_capacity(3);
            push_padded_u32(&mut ms_str, ms, 3);
            s.push_str(&ms_str[..flen]);
            s.push_str(tz);
            Some(s)
        }
        _ => None,
    }
}

fn try_parse_iso(s: &str) -> Option<(String, i64)> {
    let b = s.as_bytes();
    if b.len() == 10 && b[4] == b'-' && b[7] == b'-' {
        let y = parse_digits_u32(&b[0..4])? as i64;
        let mo = parse_digits_u32(&b[5..7])?;
        let d = parse_digits_u32(&b[8..10])?;
        if !(1800..=2200).contains(&y) || !(1..=12).contains(&mo) || !(1..=31).contains(&d) {
            return None;
        }
        let days = days_from_civil(y, mo, d);
        if format_iso("D", days)?.as_str() == s {
            return Some((String::from("D"), days));
        }
        return None;
    }
    if b.len() == 7 && b[4] == b'-' {
        let y = parse_digits_u32(&b[0..4])? as i64;
        let mo = parse_digits_u32(&b[5..7])?;
        if !(1800..=2200).contains(&y) || !(1..=12).contains(&mo) {
            return None;
        }
        let ym = y * 12 + (mo as i64 - 1);
        if format_iso("YM", ym)?.as_str() == s {
            return Some((String::from("YM"), ym));
        }
        return None;
    }
    if b.len() >= 16 && b[4] == b'-' && b[7] == b'-' && b[10] == b'T' && b[13] == b':' {
        let y = parse_digits_u32(&b[0..4])? as i64;
        let mo = parse_digits_u32(&b[5..7])?;
        let d = parse_digits_u32(&b[8..10])?;
        let hh = parse_digits_u32(&b[11..13])?;
        let mm = parse_digits_u32(&b[14..16])?;
        if !(1800..=2200).contains(&y)
            || !(1..=12).contains(&mo)
            || !(1..=31).contains(&d)
            || hh > 23
            || mm > 59
        {
            return None;
        }
        let days = days_from_civil(y, mo, d);
        let mut p = 16;
        let mut has_sec = false;
        let mut ss = 0u32;
        if b.get(p) == Some(&b':') {
            if p + 3 > b.len() {
                return None;
            }
            ss = parse_digits_u32(&b[p + 1..p + 3])?;
            if ss > 59 {
                return None;
            }
            has_sec = true;
            p += 3;
        }
        let mut frac_len = 0usize;
        let mut ms = 0u32;
        if has_sec && b.get(p) == Some(&b'.') {
            p += 1;
            let fstart = p;
            while p < b.len() && b[p].is_ascii_digit() {
                p += 1;
            }
            frac_len = p - fstart;
            if !(1..=3).contains(&frac_len) {
                return None;
            }
            let raw_f = parse_digits_u32(&b[fstart..p])?;
            ms = match frac_len {
                1 => raw_f * 100,
                2 => raw_f * 10,
                _ => raw_f,
            };
        }
        let tz = &s[p..];
        if !is_valid_tz_suffix(tz) {
            return None;
        }
        let (tmpl, epoch) = if frac_len > 0 {
            let mut t = String::with_capacity(3 + tz.len());
            t.push('F');
            t.push((b'0' + frac_len as u8) as char);
            t.push('|');
            t.push_str(tz);
            let secs = days * 86_400 + (hh as i64) * 3600 + (mm as i64) * 60 + (ss as i64);
            (t, secs * 1000 + ms as i64)
        } else if has_sec {
            let mut t = String::with_capacity(2 + tz.len());
            t.push_str("S|");
            t.push_str(tz);
            let secs = days * 86_400 + (hh as i64) * 3600 + (mm as i64) * 60 + (ss as i64);
            (t, secs)
        } else {
            let mut t = String::with_capacity(2 + tz.len());
            t.push_str("M|");
            t.push_str(tz);
            let mins = days * 1440 + (hh as i64) * 60 + (mm as i64);
            (t, mins)
        };
        if format_iso(&tmpl, epoch)?.as_str() == s {
            return Some((tmpl, epoch));
        }
    }
    None
}

// ---------------------------------------------------------------------------
// Pure-Integer Exact Decimal Scaling & Space-Separated Numeric Series
// ---------------------------------------------------------------------------

const POW10: [i64; 7] = [1, 10, 100, 1_000, 10_000, 100_000, 1_000_000];

fn parse_exact_decimal(s: &str, max_scale: u8) -> Option<(i64, u8)> {
    let b = s.as_bytes();
    if b.is_empty() {
        return None;
    }
    let mut p = 0;
    let neg = if b[0] == b'-' {
        p = 1;
        true
    } else {
        false
    };
    if p >= b.len() {
        return None;
    }
    if b[p] == b'0' && b.get(p + 1).is_some_and(|c| c.is_ascii_digit()) {
        return None;
    }
    let mut int_val: i64 = 0;
    let mut saw_int = false;
    while p < b.len() && b[p].is_ascii_digit() {
        saw_int = true;
        int_val = int_val.checked_mul(10)?.checked_add((b[p] - b'0') as i64)?;
        p += 1;
    }
    if !saw_int {
        return None;
    }
    let mut frac_val: i64 = 0;
    let mut scale: u8 = 0;
    if p < b.len() {
        if b[p] != b'.' {
            return None;
        }
        p += 1;
        let fstart = p;
        while p < b.len() && b[p].is_ascii_digit() {
            scale = scale.checked_add(1)?;
            if scale > max_scale {
                return None;
            }
            frac_val = frac_val.checked_mul(10)?.checked_add((b[p] - b'0') as i64)?;
            p += 1;
        }
        if p == fstart || p != b.len() {
            return None;
        }
    }
    let combined = int_val
        .checked_mul(POW10[scale as usize])?
        .checked_add(frac_val)?;
    if neg && combined == 0 {
        return None;
    }
    let val = if neg { combined.checked_neg()? } else { combined };
    if val.unsigned_abs() > 1_000_000_000_000_000 {
        return None;
    }
    Some((val, scale))
}

fn format_scaled_decimal(val: i64, scale: u8) -> String {
    if scale == 0 {
        let mut s = String::new();
        push_i64(&mut s, val);
        return s;
    }
    let neg = val < 0;
    let abs = val.unsigned_abs();
    let div = POW10[scale as usize] as u64;
    let whole = abs / div;
    let mut frac = abs % div;
    let mut s = String::with_capacity(24);
    if neg {
        s.push('-');
    }
    push_u64(&mut s, whole);
    if frac != 0 {
        s.push('.');
        let mut digits = [b'0'; 6];
        let mut len = scale as usize;
        for i in (0..len).rev() {
            digits[i] = b'0' + (frac % 10) as u8;
            frac /= 10;
        }
        while len > 0 && digits[len - 1] == b'0' {
            len -= 1;
        }
        for &c in &digits[..len] {
            s.push(c as char);
        }
    }
    s
}

fn push_u64(out: &mut String, mut v: u64) {
    if v == 0 {
        out.push('0');
        return;
    }
    let mut tmp = [0u8; 20];
    let mut n = 0;
    while v > 0 {
        tmp[n] = b'0' + (v % 10) as u8;
        v /= 10;
        n += 1;
    }
    while n > 0 {
        n -= 1;
        out.push(tmp[n] as char);
    }
}

fn push_i64(out: &mut String, v: i64) {
    if v < 0 {
        out.push('-');
    }
    push_u64(out, v.unsigned_abs());
}

fn push_u64_padded(out: &mut String, mut v: u64, width: usize) {
    let mut tmp = [b'0'; 20];
    let mut n = 0;
    if v == 0 {
        tmp[0] = b'0';
        n = 1;
    } else {
        while v > 0 {
            tmp[n] = b'0' + (v % 10) as u8;
            v /= 10;
            n += 1;
        }
    }
    for _ in n..width {
        out.push('0');
    }
    while n > 0 {
        n -= 1;
        out.push(tmp[n] as char);
    }
}

fn try_encode_num_series_str(s: &str) -> Option<Vec<u8>> {
    if s.len() < 24 {
        return None;
    }
    let mut parsed: Vec<(i64, u8)> = Vec::new();
    let mut max_scale: u8 = 0;
    for tok in s.split(' ') {
        let (v, sc) = parse_exact_decimal(tok, 4)?;
        if sc > max_scale {
            max_scale = sc;
        }
        parsed.push((v, sc));
    }
    if parsed.len() < 8 {
        return None;
    }
    let mut scaled: Vec<i64> = Vec::with_capacity(parsed.len());
    for (v, sc) in parsed {
        let mul = POW10[(max_scale - sc) as usize];
        let sv = v.checked_mul(mul)?;
        if sv.unsigned_abs() > 1_000_000_000_000_000 {
            return None;
        }
        scaled.push(sv);
    }
    let mut recon = String::with_capacity(s.len());
    for (i, &sv) in scaled.iter().enumerate() {
        if i > 0 {
            recon.push(' ');
        }
        recon.push_str(&format_scaled_decimal(sv, max_scale));
    }
    if recon != s {
        return None;
    }
    let mut w = ByteWriter::new();
    w.push(max_scale).ok()?;
    w.uvar_usize(scaled.len()).ok()?;
    encode_int_series(&mut w, &scaled).ok()?;
    if w.buf.len() < s.len() {
        Some(w.buf)
    } else {
        None
    }
}

fn decode_num_series_str(r: &mut ByteReader<'_>, budget: &mut usize) -> R<String> {
    let scale = r.u8()?;
    if scale > 4 {
        return Err(malformed("invalid num series decimal scale"));
    }
    let count = r.uvar_usize()?;
    if count == 0 || count > *budget {
        return Err(limit("num series element count exceeds limit"));
    }
    *budget -= count;
    let vals = decode_int_series(r, count)?;
    let mut out = String::new();
    if out.try_reserve(count.saturating_mul(3)).is_err() {
        return Err(limit("out of memory"));
    }
    for (i, &v) in vals.iter().enumerate() {
        if i > 0 {
            out.push(' ');
        }
        let part = format_scaled_decimal(v, scale);
        if out.len().saturating_add(part.len()) > MAX_OUTPUT_BYTES {
            return Err(limit("decoded num series exceeds output limit"));
        }
        out.push_str(&part);
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Exact Lossless Standard Base64 Codec
// ---------------------------------------------------------------------------

const B64_ALPHA: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

#[inline]
fn b64_val(c: u8) -> Option<u8> {
    match c {
        b'A'..=b'Z' => Some(c - b'A'),
        b'a'..=b'z' => Some(c - b'a' + 26),
        b'0'..=b'9' => Some(c - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn b64_encode(raw: &[u8]) -> R<String> {
    let out_len = raw
        .len()
        .div_ceil(3)
        .checked_mul(4)
        .ok_or(limit("base64 overflow"))?;
    let mut out = String::new();
    if out.try_reserve_exact(out_len).is_err() {
        return Err(limit("out of memory"));
    }
    let mut i = 0;
    while i < raw.len() {
        let b0 = raw[i] as u32;
        let b1 = if i + 1 < raw.len() { raw[i + 1] as u32 } else { 0 };
        let b2 = if i + 2 < raw.len() { raw[i + 2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_ALPHA[((triple >> 18) & 0x3F) as usize] as char);
        out.push(B64_ALPHA[((triple >> 12) & 0x3F) as usize] as char);
        if i + 1 < raw.len() {
            out.push(B64_ALPHA[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < raw.len() {
            out.push(B64_ALPHA[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    Ok(out)
}

fn try_decode_exact_base64(s: &str) -> Option<Vec<u8>> {
    let b = s.as_bytes();
    if b.len() < 64 || (b.len() & 3) != 0 {
        return None;
    }
    let pad = if b[b.len() - 1] == b'=' {
        if b[b.len() - 2] == b'=' {
            2
        } else {
            1
        }
    } else {
        0
    };
    let out_len = (b.len() / 4) * 3 - pad;
    let mut out = Vec::with_capacity(out_len);
    let mut i = 0;
    while i < b.len() {
        let c0 = b64_val(b[i])?;
        let c1 = b64_val(b[i + 1])?;
        let is_last = i + 4 == b.len();
        if is_last && pad == 2 {
            if b[i + 2] != b'=' || b[i + 3] != b'=' || (c1 & 0x0F) != 0 {
                return None;
            }
            out.push((c0 << 2) | (c1 >> 4));
        } else if is_last && pad == 1 {
            let c2 = b64_val(b[i + 2])?;
            if b[i + 3] != b'=' || (c2 & 0x03) != 0 {
                return None;
            }
            out.push((c0 << 2) | (c1 >> 4));
            out.push((c1 << 4) | (c2 >> 2));
        } else {
            let c2 = b64_val(b[i + 2])?;
            let c3 = b64_val(b[i + 3])?;
            out.push((c0 << 2) | (c1 >> 4));
            out.push((c1 << 4) | (c2 >> 2));
            out.push((c2 << 6) | c3);
        }
        i += 4;
    }
    Some(out)
}

// ---------------------------------------------------------------------------
// Minimal Pure-Rust JSON AST Parser (Exact Numbers, Strict UTF-8 Strings)
// ---------------------------------------------------------------------------

enum JVal {
    Null,
    Bool(bool),
    Num(String),
    Str(String),
    Arr(Vec<usize>),
    Obj(Vec<(String, usize)>),
}

struct JsonParser<'a> {
    s: &'a [u8],
    p: usize,
    nodes: Vec<JVal>,
}

impl<'a> JsonParser<'a> {
    fn new(s: &'a [u8]) -> Self {
        Self {
            s,
            p: 0,
            nodes: Vec::new(),
        }
    }

    fn peek(&self) -> Option<u8> {
        self.s.get(self.p).copied()
    }

    fn skip_ws(&mut self) {
        while let Some(b) = self.peek() {
            if matches!(b, b' ' | b'\t' | b'\r' | b'\n') {
                self.p += 1;
            } else {
                break;
            }
        }
    }

    fn parse_hex4(&mut self) -> Option<u16> {
        let mut v: u16 = 0;
        for _ in 0..4 {
            let b = self.peek()?;
            self.p += 1;
            let d = match b {
                b'0'..=b'9' => (b - b'0') as u16,
                b'a'..=b'f' => (b - b'a' + 10) as u16,
                b'A'..=b'F' => (b - b'A' + 10) as u16,
                _ => return None,
            };
            v = (v << 4) | d;
        }
        Some(v)
    }

    fn parse_string(&mut self) -> Option<String> {
        if self.peek() != Some(b'"') {
            return None;
        }
        self.p += 1;
        let start = self.p;
        while let Some(b) = self.peek() {
            if b == b'"' {
                let raw = core::str::from_utf8(self.s.get(start..self.p)?).ok()?;
                self.p += 1;
                return Some(String::from(raw));
            }
            if b == b'\\' {
                break;
            }
            self.p += 1;
        }
        let mut out = String::from(core::str::from_utf8(self.s.get(start..self.p)?).ok()?);
        while let Some(b) = self.peek() {
            self.p += 1;
            if b == b'"' {
                return Some(out);
            }
            if b == b'\\' {
                let esc = self.peek()?;
                self.p += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\x08'),
                    b'f' => out.push('\x0C'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        let u1 = self.parse_hex4()?;
                        if (0xD800..=0xDBFF).contains(&u1) {
                            if self.s.get(self.p..self.p + 2) != Some(b"\\u") {
                                return None;
                            }
                            self.p += 2;
                            let u2 = self.parse_hex4()?;
                            if !(0xDC00..=0xDFFF).contains(&u2) {
                                return None;
                            }
                            let cp = 0x10000 + (((u1 as u32 - 0xD800) << 10) | (u2 as u32 - 0xDC00));
                            out.push(char::from_u32(cp)?);
                        } else if (0xDC00..=0xDFFF).contains(&u1) {
                            return None;
                        } else {
                            out.push(char::from_u32(u1 as u32)?);
                        }
                    }
                    _ => return None,
                }
            } else if b < 0x80 {
                out.push(b as char);
            } else {
                let seq_start = self.p - 1;
                let width = if (b & 0xE0) == 0xC0 {
                    2
                } else if (b & 0xF0) == 0xE0 {
                    3
                } else if (b & 0xF8) == 0xF0 {
                    4
                } else {
                    return None;
                };
                let seq_end = seq_start + width;
                let ch_str = core::str::from_utf8(self.s.get(seq_start..seq_end)?).ok()?;
                out.push_str(ch_str);
                self.p = seq_end;
            }
        }
        None
    }

    fn push_node(&mut self, v: JVal) -> Option<usize> {
        if self.nodes.len() >= MAX_COLFHIR_ENCODE_NODES {
            return None;
        }
        if self.nodes.try_reserve(1).is_err() {
            return None;
        }
        let id = self.nodes.len();
        self.nodes.push(v);
        Some(id)
    }

    fn parse_val(&mut self, depth: usize) -> Option<usize> {
        if depth > MAX_JSON_DEPTH {
            return None;
        }
        self.skip_ws();
        match self.peek()? {
            b'"' => {
                let s = self.parse_string()?;
                self.push_node(JVal::Str(s))
            }
            b'{' => {
                self.p += 1;
                self.skip_ws();
                let mut fields: Vec<(String, usize)> = Vec::new();
                if self.peek() == Some(b'}') {
                    self.p += 1;
                    return self.push_node(JVal::Obj(fields));
                }
                loop {
                    self.skip_ws();
                    let k = self.parse_string()?;
                    self.skip_ws();
                    if self.peek() != Some(b':') {
                        return None;
                    }
                    self.p += 1;
                    let v = self.parse_val(depth + 1)?;
                    fields.push((k, v));
                    self.skip_ws();
                    match self.peek()? {
                        b',' => self.p += 1,
                        b'}' => {
                            self.p += 1;
                            return self.push_node(JVal::Obj(fields));
                        }
                        _ => return None,
                    }
                }
            }
            b'[' => {
                self.p += 1;
                self.skip_ws();
                let mut elems: Vec<usize> = Vec::new();
                if self.peek() == Some(b']') {
                    self.p += 1;
                    return self.push_node(JVal::Arr(elems));
                }
                loop {
                    let v = self.parse_val(depth + 1)?;
                    elems.push(v);
                    self.skip_ws();
                    match self.peek()? {
                        b',' => self.p += 1,
                        b']' => {
                            self.p += 1;
                            return self.push_node(JVal::Arr(elems));
                        }
                        _ => return None,
                    }
                }
            }
            b't' => {
                if self.s.get(self.p..self.p + 4) == Some(b"true") {
                    self.p += 4;
                    self.push_node(JVal::Bool(true))
                } else {
                    None
                }
            }
            b'f' => {
                if self.s.get(self.p..self.p + 5) == Some(b"false") {
                    self.p += 5;
                    self.push_node(JVal::Bool(false))
                } else {
                    None
                }
            }
            b'n' => {
                if self.s.get(self.p..self.p + 4) == Some(b"null") {
                    self.p += 4;
                    self.push_node(JVal::Null)
                } else {
                    None
                }
            }
            b'-' | b'0'..=b'9' => {
                let start = self.p;
                while let Some(b) = self.peek() {
                    if matches!(b, b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E') {
                        self.p += 1;
                    } else {
                        break;
                    }
                }
                let raw = core::str::from_utf8(self.s.get(start..self.p)?).ok()?;
                self.push_node(JVal::Num(String::from(raw)))
            }
            _ => None,
        }
    }
}

// ---------------------------------------------------------------------------
// JSON String & Number Validation / Canonical Emission
// ---------------------------------------------------------------------------

fn emit_json_str(out: &mut Vec<u8>, s: &str) -> R<()> {
    if out.len().saturating_add(s.len()).saturating_add(2) > MAX_OUTPUT_BYTES {
        return Err(limit("decoded bundle exceeds 16 MiB limit"));
    }
    if out.try_reserve(s.len().saturating_add(2)).is_err() {
        return Err(limit("out of memory"));
    }
    out.push(b'"');
    for &b in s.as_bytes() {
        match b {
            b'"' => out.extend_from_slice(b"\\\""),
            b'\\' => out.extend_from_slice(b"\\\\"),
            0x08 => out.extend_from_slice(b"\\b"),
            0x0C => out.extend_from_slice(b"\\f"),
            b'\n' => out.extend_from_slice(b"\\n"),
            b'\r' => out.extend_from_slice(b"\\r"),
            b'\t' => out.extend_from_slice(b"\\t"),
            0x00..=0x1F => {
                const HEX: &[u8; 16] = b"0123456789abcdef";
                out.extend_from_slice(&[
                    b'\\',
                    b'u',
                    b'0',
                    b'0',
                    HEX[(b >> 4) as usize],
                    HEX[(b & 0x0F) as usize],
                ]);
            }
            _ => out.push(b),
        }
    }
    out.push(b'"');
    if out.len() > MAX_OUTPUT_BYTES {
        return Err(limit("decoded bundle exceeds 16 MiB limit"));
    }
    Ok(())
}

fn is_valid_json_number(s: &str) -> bool {
    let b = s.as_bytes();
    let mut p = 0;
    if b.get(p) == Some(&b'-') {
        p += 1;
    }
    match b.get(p) {
        Some(b'0') => p += 1,
        Some(b'1'..=b'9') => {
            p += 1;
            while matches!(b.get(p), Some(b'0'..=b'9')) {
                p += 1;
            }
        }
        _ => return false,
    }
    if b.get(p) == Some(&b'.') {
        p += 1;
        if !matches!(b.get(p), Some(b'0'..=b'9')) {
            return false;
        }
        while matches!(b.get(p), Some(b'0'..=b'9')) {
            p += 1;
        }
    }
    if matches!(b.get(p), Some(b'e' | b'E')) {
        p += 1;
        if matches!(b.get(p), Some(b'+' | b'-')) {
            p += 1;
        }
        if !matches!(b.get(p), Some(b'0'..=b'9')) {
            return false;
        }
        while matches!(b.get(p), Some(b'0'..=b'9')) {
            p += 1;
        }
    }
    p == b.len()
}

// ---------------------------------------------------------------------------
// Encoder: JSON bytes -> ColFHIR-v2 single-stream container
// ---------------------------------------------------------------------------

struct DagPlan {
    subtrees: Vec<usize>,
    node_to_sub: Vec<Option<usize>>,
}

fn nodes_structurally_equal(nodes: &[JVal], node_ast: &[usize], a: usize, b: usize) -> bool {
    match (&nodes[a], &nodes[b]) {
        (JVal::Null, JVal::Null) => true,
        (JVal::Bool(x), JVal::Bool(y)) => x == y,
        (JVal::Num(x), JVal::Num(y)) => x == y,
        (JVal::Str(x), JVal::Str(y)) => x == y,
        (JVal::Arr(xs), JVal::Arr(ys)) => {
            xs.len() == ys.len() && xs.iter().zip(ys.iter()).all(|(&x, &y)| node_ast[x] == node_ast[y])
        }
        (JVal::Obj(xs), JVal::Obj(ys)) => {
            xs.len() == ys.len()
                && xs
                    .iter()
                    .zip(ys.iter())
                    .all(|((kx, vx), (ky, vy))| kx == ky && node_ast[*vx] == node_ast[*vy])
        }
        _ => false,
    }
}

fn build_dag_plan(nodes: &[JVal], root: usize) -> DagPlan {
    let n = nodes.len();
    let mut table = IdxHashTable::new();
    let mut node_ast: Vec<usize> = vec![0; n];
    let mut ast_freq: Vec<usize> = Vec::new();
    let mut ast_rep: Vec<usize> = Vec::new();
    let mut ast_elig: Vec<bool> = Vec::new();

    for id in 0..n {
        let is_root = id == root;
        let (h, elig) = match &nodes[id] {
            JVal::Null => (fnv_u64(FNV_OFFSET, 0), false),
            JVal::Bool(b) => (fnv_u64(FNV_OFFSET, if *b { 1 } else { 2 }), false),
            JVal::Num(s) => (fnv_bytes(fnv_u64(FNV_OFFSET, 3), s.as_bytes()), false),
            JVal::Str(s) => (fnv_bytes(fnv_u64(FNV_OFFSET, 4), s.as_bytes()), false),
            JVal::Arr(elems) => {
                let mut h = fnv_u64(FNV_OFFSET, 5);
                h = fnv_u64(h, elems.len() as u64);
                for &c in elems {
                    h = fnv_u64(h, node_ast[c] as u64);
                }
                (h, !is_root && !elems.is_empty())
            }
            JVal::Obj(fields) => {
                let mut h = fnv_u64(FNV_OFFSET, 6);
                h = fnv_u64(h, fields.len() as u64);
                let mut has_num_value = false;
                for (k, c) in fields {
                    if k == "value" && matches!(nodes[*c], JVal::Num(_)) {
                        has_num_value = true;
                    }
                    h = fnv_bytes(h, k.as_bytes());
                    h = fnv_u64(h, node_ast[*c] as u64);
                }
                (h, !is_root && !fields.is_empty() && !has_num_value)
            }
        };

        let (aid, is_new) = table.intern(h, |existing_aid| {
            nodes_structurally_equal(nodes, &node_ast, ast_rep[existing_aid], id)
        });
        if is_new {
            ast_freq.push(0);
            ast_rep.push(id);
            ast_elig.push(elig);
        }
        node_ast[id] = aid;
        ast_freq[aid] += 1;
    }

    let mut effective_hits: Vec<usize> = vec![0; ast_freq.len()];
    let mut stack: Vec<(usize, bool)> = vec![(root, true)];
    while let Some((id, is_root)) = stack.pop() {
        let aid = node_ast[id];
        if !is_root && ast_elig[aid] && ast_freq[aid] >= 2 {
            let prev = effective_hits[aid];
            effective_hits[aid] = prev + 1;
            if prev > 0 {
                continue;
            }
        }
        match &nodes[id] {
            JVal::Arr(elems) => {
                for &c in elems.iter().rev() {
                    stack.push((c, false));
                }
            }
            JVal::Obj(fields) => {
                for &(_, c) in fields.iter().rev() {
                    stack.push((c, false));
                }
            }
            _ => {}
        }
    }

    let mut ast_to_sub: Vec<Option<usize>> = vec![None; ast_freq.len()];
    let mut subtrees: Vec<usize> = Vec::new();
    for aid in 0..ast_freq.len() {
        if effective_hits[aid] >= 2 {
            let sid = subtrees.len();
            ast_to_sub[aid] = Some(sid);
            subtrees.push(ast_rep[aid]);
        }
    }

    let mut node_to_sub: Vec<Option<usize>> = vec![None; n];
    for id in 0..n {
        node_to_sub[id] = ast_to_sub[node_ast[id]];
    }

    DagPlan {
        subtrees,
        node_to_sub,
    }
}

#[derive(Default)]
struct EncCol {
    kinds: Vec<u8>,
    bools: Vec<bool>,
    nums: Vec<String>,
    strs: Vec<String>,
    shapes: Vec<usize>,
    arr_lens: Vec<usize>,
    sub_ids: Vec<usize>,
}

enum StrColMode {
    Uniform,
    LocalDict,
    IsoDate(Vec<(String, i64)>),
    PrefixSeq(String, u8, Vec<i64>),
    NumSeries(Vec<Vec<u8>>),
    Base64(Vec<Vec<u8>>),
    General,
}

/// Attempts to encode a validated minified FHIR Bundle JSON into a ColFHIR-v2 single-stream
/// container. Returns `Ok(None)` if the input exceeds encoder node cap or contains non-UTF-8
/// lone-surrogate escapes (caller falls back to Flat JSON + Brotli cleanly).
pub fn try_encode_colfhir(raw_json: &[u8]) -> R<Option<Vec<u8>>> {
    let mut parser = JsonParser::new(raw_json);
    let Some(root) = parser.parse_val(0) else {
        return Ok(None);
    };
    parser.skip_ws();
    if parser.p != raw_json.len() {
        return Ok(None);
    }
    let nodes = &parser.nodes;
    let dag = build_dag_plan(nodes, root);

    // Pass 1: Collect key frequencies across subtree definitions + root (stopping at DAG refs)
    let mut key_tab = StrTable::new();
    let mut stack: Vec<(usize, Option<usize>)> = Vec::new();
    for (s, &nid) in dag.subtrees.iter().enumerate() {
        stack.push((nid, Some(s)));
    }
    stack.push((root, None));
    while let Some((nid, skip_self)) = stack.pop() {
        if let Some(sid) = dag.node_to_sub[nid] {
            if skip_self != Some(sid) {
                continue;
            }
        }
        match &nodes[nid] {
            JVal::Arr(elems) => {
                for &c in elems {
                    stack.push((c, None));
                }
            }
            JVal::Obj(fields) => {
                for (k, c) in fields {
                    key_tab.intern(k.as_str());
                    stack.push((*c, None));
                }
            }
            _ => {}
        }
    }

    let mut key_order: Vec<usize> = (0..key_tab.items.len()).collect();
    key_order.sort_by(|&a, &b| {
        key_tab.counts[b]
            .cmp(&key_tab.counts[a])
            .then_with(|| key_tab.items[a].cmp(key_tab.items[b]))
    });
    let mut keys: Vec<&str> = Vec::with_capacity(key_order.len());
    let mut key_id_tab = StrTable::new();
    for &orig in &key_order {
        let k = key_tab.items[orig];
        keys.push(k);
        key_id_tab.intern(k);
    }
    let k_count = keys.len();

    let mut static_key_tab = StrTable::new();
    for &k in STATIC_FHIR_KEYS {
        static_key_tab.intern(k);
    }

    // Pass 2: Columnar traversal
    let mut cols: Vec<EncCol> = Vec::new();
    if cols.try_reserve(1 + k_count).is_err() {
        return Err(limit("out of memory"));
    }
    for _ in 0..=k_count {
        cols.push(EncCol::default());
    }
    let mut arr_child_of: Vec<usize> = vec![usize::MAX; 1 + k_count];
    let mut arr_parents: Vec<usize> = Vec::new();
    let mut shape_tab = IdxHashTable::new();
    let mut raw_shapes: Vec<Vec<usize>> = Vec::new();
    let mut raw_shape_freq: Vec<usize> = Vec::new();

    let mut visit_stack: Vec<(usize, usize, Option<usize>)> = Vec::new();
    visit_stack.push((root, 0, None));
    for (s, &nid) in dag.subtrees.iter().enumerate().rev() {
        visit_stack.push((nid, 0, Some(s)));
    }

    while let Some((nid, ctx, skip_self)) = visit_stack.pop() {
        if let Some(sid) = dag.node_to_sub[nid] {
            if skip_self != Some(sid) {
                cols[ctx].kinds.push(K_SUBTREE);
                cols[ctx].sub_ids.push(sid);
                continue;
            }
        }
        match &nodes[nid] {
            JVal::Null => cols[ctx].kinds.push(K_NULL),
            JVal::Bool(b) => {
                cols[ctx].kinds.push(K_BOOL);
                cols[ctx].bools.push(*b);
            }
            JVal::Num(s) => {
                cols[ctx].kinds.push(K_NUM);
                cols[ctx].nums.push(s.clone());
            }
            JVal::Str(s) => {
                cols[ctx].kinds.push(K_STR);
                cols[ctx].strs.push(s.clone());
            }
            JVal::Arr(elems) => {
                cols[ctx].kinds.push(K_ARR);
                cols[ctx].arr_lens.push(elems.len());
                let ec = if arr_child_of[ctx] != usize::MAX {
                    arr_child_of[ctx]
                } else {
                    let ec = k_count + 1 + arr_parents.len();
                    arr_parents.push(ctx);
                    arr_child_of[ctx] = ec;
                    arr_child_of.push(usize::MAX);
                    cols.push(EncCol::default());
                    ec
                };
                for &c in elems.iter().rev() {
                    visit_stack.push((c, ec, None));
                }
            }
            JVal::Obj(fields) => {
                cols[ctx].kinds.push(K_OBJ);
                let mut kids = Vec::with_capacity(fields.len());
                let mut h = fnv_u64(FNV_OFFSET, fields.len() as u64);
                for (k, _) in fields {
                    let kid = key_id_tab.get(k.as_str()).unwrap_or(0);
                    kids.push(kid);
                    h = fnv_u64(h, kid as u64);
                }
                let (sid, is_new) = shape_tab.intern(h, |id| raw_shapes[id] == kids);
                if is_new {
                    raw_shapes.push(kids.clone());
                    raw_shape_freq.push(0);
                }
                raw_shape_freq[sid] += 1;
                cols[ctx].shapes.push(sid);
                for (idx, &(_, c)) in fields.iter().enumerate().rev() {
                    visit_stack.push((c, 1 + kids[idx], None));
                }
            }
        }
    }

    // Re-index shapes by descending frequency
    let mut shape_order: Vec<usize> = (0..raw_shapes.len()).collect();
    shape_order.sort_by(|&a, &b| {
        raw_shape_freq[b]
            .cmp(&raw_shape_freq[a])
            .then_with(|| a.cmp(&b))
    });
    let mut old_to_new = vec![0usize; raw_shapes.len()];
    let mut shapes: Vec<Vec<usize>> = Vec::with_capacity(raw_shapes.len());
    for (new_id, &old_id) in shape_order.iter().enumerate() {
        old_to_new[old_id] = new_id;
        shapes.push(raw_shapes[old_id].clone());
    }
    for col in &mut cols {
        for sid in &mut col.shapes {
            *sid = old_to_new[*sid];
        }
    }

    // Classify string columns
    let mut col_str_modes: Vec<StrColMode> = Vec::with_capacity(cols.len());
    for col in &cols {
        let strs = &col.strs;
        if strs.is_empty() {
            col_str_modes.push(StrColMode::General);
            continue;
        }
        if strs.len() >= 2 && strs.iter().all(|s| s == &strs[0]) {
            col_str_modes.push(StrColMode::Uniform);
            continue;
        }
        if strs.len() >= 3 {
            if let Some((pref, pad_w, nums)) = try_prefix_seq(strs) {
                col_str_modes.push(StrColMode::PrefixSeq(pref, pad_w, nums));
                continue;
            }
        }
        if strs.len() >= 2 {
            let mut parsed = Vec::with_capacity(strs.len());
            let mut ok = true;
            for s in strs {
                if let Some(p) = try_parse_iso(s) {
                    parsed.push(p);
                } else {
                    ok = false;
                    break;
                }
            }
            if ok {
                col_str_modes.push(StrColMode::IsoDate(parsed));
                continue;
            }
        }
        {
            let mut bufs = Vec::with_capacity(strs.len());
            let mut ok = true;
            for s in strs {
                if let Some(enc) = try_encode_num_series_str(s) {
                    bufs.push(enc);
                } else {
                    ok = false;
                    break;
                }
            }
            if ok {
                col_str_modes.push(StrColMode::NumSeries(bufs));
                continue;
            }
        }
        {
            let mut bufs = Vec::with_capacity(strs.len());
            let mut ok = true;
            for s in strs {
                if let Some(dec) = try_decode_exact_base64(s) {
                    bufs.push(dec);
                } else {
                    ok = false;
                    break;
                }
            }
            if ok {
                col_str_modes.push(StrColMode::Base64(bufs));
                continue;
            }
        }
        if strs.len() >= 3 {
            let mut uniq = StrTable::new();
            for s in strs {
                uniq.intern(s.as_str());
            }
            let cap = 255usize.min((strs.len() * 6) / 10);
            if uniq.items.len() <= cap {
                col_str_modes.push(StrColMode::LocalDict);
                continue;
            }
        }
        col_str_modes.push(StrColMode::General);
    }

    // Global string pool (all strings appearing >= 2 times across eligible columns)
    let mut str_freq = StrTable::new();
    for (c, col) in cols.iter().enumerate() {
        if col.strs.is_empty() {
            continue;
        }
        match &col_str_modes[c] {
            StrColMode::Uniform => {
                str_freq.intern(col.strs[0].as_str());
            }
            StrColMode::LocalDict => {
                let mut seen = StrTable::new();
                for s in &col.strs {
                    let prev_len = seen.items.len();
                    seen.intern(s.as_str());
                    if seen.items.len() > prev_len {
                        str_freq.intern(s.as_str());
                    }
                }
            }
            StrColMode::General => {
                for s in &col.strs {
                    str_freq.intern(s.as_str());
                }
            }
            _ => {}
        }
    }
    let mut global_strs: Vec<&str> = str_freq
        .items
        .iter()
        .enumerate()
        .filter(|&(i, s)| str_freq.counts[i] >= 2 && s.len() >= 2)
        .map(|(_, &s)| s)
        .collect();
    global_strs.sort_unstable();
    let mut global_tab = StrTable::new();
    for &s in &global_strs {
        global_tab.intern(s);
    }

    // Serialize struct stream + text stream
    let mut w = ByteWriter::new();
    let mut text = ByteWriter::new();

    let emit_text = |w: &mut ByteWriter, text: &mut ByteWriter, s: &str| -> R<()> {
        w.uvar_usize(s.len())?;
        text.extend(s.as_bytes())
    };

    w.push(COLFHIR_MAGIC)?;
    w.push(COLFHIR_VERSION)?;
    w.uvar_usize(dag.subtrees.len())?;

    // 1. Key table
    w.uvar_usize(keys.len())?;
    for &k in &keys {
        if let Some(sid) = static_key_tab.get(k) {
            w.uvar_usize(sid + 1)?;
        } else {
            w.uvar_usize(0)?;
            emit_text(&mut w, &mut text, k)?;
        }
    }

    // 2. Array-element context parents
    w.uvar_usize(arr_parents.len())?;
    for &p in &arr_parents {
        w.uvar_usize(p)?;
    }

    // 3. Shape table
    w.uvar_usize(shapes.len())?;
    for sh in &shapes {
        w.uvar_usize(sh.len())?;
        for &kid in sh {
            w.uvar_usize(kid)?;
        }
    }

    // 4. Global string table
    w.uvar_usize(global_strs.len())?;
    for &s in &global_strs {
        emit_text(&mut w, &mut text, s)?;
    }

    // 5. Columns
    for (c, col) in cols.iter().enumerate() {
        let n = col.kinds.len();
        if n == 0 {
            w.push(0)?;
            continue;
        }
        let mut mask: u8 = 0;
        for &k in &col.kinds {
            mask |= 1 << k;
        }
        w.push(mask)?;
        w.uvar_usize(n)?;

        let mut distinct: Vec<u8> = Vec::new();
        let mut kmap = [0usize; 7];
        for k in 0..7u8 {
            if (mask & (1 << k)) != 0 {
                kmap[k as usize] = distinct.len();
                distinct.push(k);
            }
        }
        if distinct.len() > 1 {
            let mapped: Vec<usize> = col.kinds.iter().map(|&k| kmap[k as usize]).collect();
            encode_uvar_seq(&mut w, &mapped)?;
        }

        if !col.bools.is_empty() {
            let mut packed = vec![0u8; col.bools.len().div_ceil(8)];
            for (i, &b) in col.bools.iter().enumerate() {
                if b {
                    packed[i >> 3] |= 1 << (i & 7);
                }
            }
            w.extend(&packed)?;
        }

        if !col.nums.is_empty() {
            encode_num_col(&mut w, &mut text, &col.nums)?;
        }

        if !col.strs.is_empty() {
            let write_ref_or_lit =
                |w: &mut ByteWriter, text: &mut ByteWriter, s: &str| -> R<()> {
                    if let Some(gid) = global_tab.get(s) {
                        w.uvar_usize(gid + 1)
                    } else {
                        w.uvar_usize(0)?;
                        emit_text(w, text, s)
                    }
                };

            match &col_str_modes[c] {
                StrColMode::Uniform => {
                    w.push(SM_UNIFORM)?;
                    write_ref_or_lit(&mut w, &mut text, &col.strs[0])?;
                }
                StrColMode::PrefixSeq(pref, pad_w, nums) => {
                    w.push(SM_PREFIXSEQ)?;
                    emit_text(&mut w, &mut text, pref)?;
                    w.push(*pad_w)?;
                    encode_int_series(&mut w, nums)?;
                }
                StrColMode::IsoDate(parsed) => {
                    w.push(SM_ISODATE)?;
                    let mut tmpl_tab = StrTable::new();
                    let mut tmpl_ids: Vec<usize> = Vec::with_capacity(parsed.len());
                    let mut epochs: Vec<i64> = Vec::with_capacity(parsed.len());
                    for (t, ep) in parsed {
                        let tid = tmpl_tab.intern(t.as_str());
                        tmpl_ids.push(tid);
                        epochs.push(*ep);
                    }
                    w.uvar_usize(tmpl_tab.items.len())?;
                    for &t in &tmpl_tab.items {
                        emit_text(&mut w, &mut text, t)?;
                    }
                    if tmpl_tab.items.len() > 1 {
                        encode_uvar_seq(&mut w, &tmpl_ids)?;
                    }
                    encode_int_series(&mut w, &epochs)?;
                }
                StrColMode::NumSeries(bufs) => {
                    w.push(SM_NUMSERIES)?;
                    for b in bufs {
                        w.extend(b)?;
                    }
                }
                StrColMode::Base64(bufs) => {
                    w.push(SM_BASE64)?;
                    for b in bufs {
                        w.len_bytes(b)?;
                    }
                }
                StrColMode::LocalDict => {
                    w.push(SM_LOCALDICT)?;
                    let mut ltab = StrTable::new();
                    for s in &col.strs {
                        ltab.intern(s.as_str());
                    }
                    let mut dorder: Vec<usize> = (0..ltab.items.len()).collect();
                    dorder.sort_by(|&a, &b| {
                        ltab.counts[b]
                            .cmp(&ltab.counts[a])
                            .then_with(|| ltab.items[a].cmp(ltab.items[b]))
                    });
                    let mut dmap = StrTable::new();
                    w.uvar_usize(dorder.len())?;
                    for &orig in &dorder {
                        let s = ltab.items[orig];
                        dmap.intern(s);
                        write_ref_or_lit(&mut w, &mut text, s)?;
                    }
                    let idxs: Vec<usize> = col
                        .strs
                        .iter()
                        .map(|s| dmap.get(s.as_str()).unwrap_or(0))
                        .collect();
                    encode_uvar_seq(&mut w, &idxs)?;
                }
                StrColMode::General => {
                    w.push(SM_GENERAL)?;
                    let gcount = col
                        .strs
                        .iter()
                        .filter(|s| global_tab.get(s.as_str()).is_some())
                        .count();
                    if gcount == 0 {
                        w.push(0)?;
                        for s in &col.strs {
                            emit_text(&mut w, &mut text, s)?;
                        }
                    } else if gcount == col.strs.len() {
                        w.push(1)?;
                        let gids: Vec<usize> = col
                            .strs
                            .iter()
                            .map(|s| global_tab.get(s.as_str()).unwrap_or(0))
                            .collect();
                        encode_uvar_seq(&mut w, &gids)?;
                    } else {
                        w.push(2)?;
                        let mut bm = vec![0u8; col.strs.len().div_ceil(8)];
                        for (i, s) in col.strs.iter().enumerate() {
                            if global_tab.get(s.as_str()).is_some() {
                                bm[i >> 3] |= 1 << (i & 7);
                            }
                        }
                        w.extend(&bm)?;
                        for s in &col.strs {
                            if let Some(gid) = global_tab.get(s.as_str()) {
                                w.uvar_usize(gid)?;
                            }
                        }
                        for s in &col.strs {
                            if global_tab.get(s.as_str()).is_none() {
                                emit_text(&mut w, &mut text, s)?;
                            }
                        }
                    }
                }
            }
        }

        if !col.shapes.is_empty() {
            encode_uvar_seq(&mut w, &col.shapes)?;
        }
        if !col.arr_lens.is_empty() {
            encode_uvar_seq(&mut w, &col.arr_lens)?;
        }
        if !col.sub_ids.is_empty() {
            encode_uvar_seq(&mut w, &col.sub_ids)?;
        }
    }

    let mut container = ByteWriter::new();
    container.len_bytes(&w.buf)?;
    container.len_bytes(&text.buf)?;
    Ok(Some(container.buf))
}

/// Detects `<prefix><digits>` columns, supporting both unpadded integers (`pad_w = 0`, e.g.
/// `resource:0`, `resource:1`, `resource:10`) AND fixed-width zero-padded counters
/// (`pad_w = 1..=13`, e.g. `obs-0001`, `obs-0002`, `obs-0010`).
fn try_prefix_seq(strs: &[String]) -> Option<(String, u8, Vec<i64>)> {
    let first = strs[0].as_bytes();
    let mut split = first.len();
    while split > 0 && first[split - 1].is_ascii_digit() {
        split -= 1;
    }
    if split == first.len() {
        return None;
    }
    let pref = &strs[0][..split];
    let first_tail_len = first.len() - split;
    if first_tail_len > 13 {
        return None;
    }
    let mut nums = Vec::with_capacity(strs.len());
    let mut saw_leading_zero = false;
    let mut all_same_len = true;
    for s in strs {
        if !s.starts_with(pref) {
            return None;
        }
        let tb = s[pref.len()..].as_bytes();
        if tb.is_empty() || tb.len() > 13 {
            return None;
        }
        if tb.len() != first_tail_len {
            all_same_len = false;
        }
        if tb.len() > 1 && tb[0] == b'0' {
            saw_leading_zero = true;
        }
        let mut v: i64 = 0;
        for &c in tb {
            if !c.is_ascii_digit() {
                return None;
            }
            v = v * 10 + (c - b'0') as i64;
        }
        nums.push(v);
    }
    let pad_w: u8 = if saw_leading_zero {
        if !all_same_len {
            return None;
        }
        first_tail_len as u8
    } else {
        0
    };
    Some((String::from(pref), pad_w, nums))
}

fn encode_num_col(w: &mut ByteWriter, text: &mut ByteWriter, nums: &[String]) -> R<()> {
    if nums.len() >= 2 && nums.iter().all(|s| s == &nums[0]) {
        w.push(NM_UNIFORM)?;
        w.uvar_usize(nums[0].len())?;
        return text.extend(nums[0].as_bytes());
    }

    let mut scaled_cand: Option<(u8, Vec<i64>)> = None;
    {
        let mut parsed: Vec<(i64, u8)> = Vec::with_capacity(nums.len());
        let mut max_sc: u8 = 0;
        let mut ok = true;
        for s in nums {
            if let Some((v, sc)) = parse_exact_decimal(s, 6) {
                if sc > max_sc {
                    max_sc = sc;
                }
                parsed.push((v, sc));
            } else {
                ok = false;
                break;
            }
        }
        if ok {
            let mut vals = Vec::with_capacity(nums.len());
            for (i, (v, sc)) in parsed.into_iter().enumerate() {
                let mul = POW10[(max_sc - sc) as usize];
                let Some(sv) = v.checked_mul(mul) else {
                    ok = false;
                    break;
                };
                if sv.unsigned_abs() > 1_000_000_000_000_000
                    || format_scaled_decimal(sv, max_sc) != nums[i]
                {
                    ok = false;
                    break;
                }
                vals.push(sv);
            }
            if ok {
                scaled_cand = Some((max_sc, vals));
            }
        }
    }

    let mut int_count = 0usize;
    let mut parsed_ints: Vec<Option<i64>> = Vec::with_capacity(nums.len());
    for s in nums {
        if let Some((v, 0)) = parse_exact_decimal(s, 0) {
            if format_scaled_decimal(v, 0) == *s {
                int_count += 1;
                parsed_ints.push(Some(v));
                continue;
            }
        }
        parsed_ints.push(None);
    }
    let exc_count = nums.len() - int_count;
    let allow_exc = exc_count > 0 && exc_count <= 16usize.max((nums.len() * 15) / 100);

    let mut best_buf: Option<(Vec<u8>, Vec<u8>)> = None;
    if let Some((scale, vals)) = scaled_cand {
        let mut bw = ByteWriter::new();
        bw.push(NM_SCALED)?;
        bw.push(scale)?;
        encode_int_series(&mut bw, &vals)?;
        best_buf = Some((bw.buf, Vec::new()));
    }
    if allow_exc {
        let mut base_ints = Vec::with_capacity(nums.len());
        let mut exc_idxs = Vec::with_capacity(exc_count);
        let mut exc_strs: Vec<&str> = Vec::with_capacity(exc_count);
        let mut last_int: i64 = 0;
        for (i, pi) in parsed_ints.into_iter().enumerate() {
            if let Some(v) = pi {
                base_ints.push(v);
                last_int = v;
            } else {
                base_ints.push(last_int);
                exc_idxs.push(i as i64);
                exc_strs.push(nums[i].as_str());
            }
        }
        let mut bw = ByteWriter::new();
        let mut bt = ByteWriter::new();
        bw.push(NM_INT_WITH_EXC)?;
        encode_int_series(&mut bw, &base_ints)?;
        bw.uvar_usize(exc_idxs.len())?;
        encode_int_series(&mut bw, &exc_idxs)?;
        for s in exc_strs {
            bw.uvar_usize(s.len())?;
            bt.extend(s.as_bytes())?;
        }
        let cand_len = bw.buf.len() + bt.buf.len();
        let take = match &best_buf {
            None => true,
            Some((b0, t0)) => cand_len < b0.len() + t0.len(),
        };
        if take {
            best_buf = Some((bw.buf, bt.buf));
        }
    }

    if let Some((bw, bt)) = best_buf {
        w.extend(&bw)?;
        text.extend(&bt)
    } else {
        w.push(NM_RAW)?;
        for s in nums {
            w.uvar_usize(s.len())?;
            text.extend(s.as_bytes())?;
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Decoder: ColFHIR-v2 single-stream container -> Validated JSON bytes
// ---------------------------------------------------------------------------

struct DecCol {
    kinds: Vec<u8>,
    bools: Vec<bool>,
    nums: Vec<String>,
    strs: Vec<String>,
    shapes: Vec<usize>,
    arr_lens: Vec<usize>,
    sub_ids: Vec<usize>,
    k_pos: usize,
    b_pos: usize,
    n_pos: usize,
    s_pos: usize,
    sh_pos: usize,
    a_pos: usize,
    sub_pos: usize,
}

impl DecCol {
    fn empty() -> Self {
        Self {
            kinds: Vec::new(),
            bools: Vec::new(),
            nums: Vec::new(),
            strs: Vec::new(),
            shapes: Vec::new(),
            arr_lens: Vec::new(),
            sub_ids: Vec::new(),
            k_pos: 0,
            b_pos: 0,
            n_pos: 0,
            s_pos: 0,
            sh_pos: 0,
            a_pos: 0,
            sub_pos: 0,
        }
    }
}

pub fn decode_colfhir_to_json(container: &[u8]) -> R<Vec<u8>> {
    let mut cr = ByteReader::new(container);
    let s_len = cr.uvar_usize()?;
    let struct_bytes = cr.bytes(s_len)?;
    let t_len = cr.uvar_usize()?;
    let text_bytes = cr.bytes(t_len)?;
    if cr.pos != container.len() {
        return Err(malformed("trailing bytes in colfhir container"));
    }

    let mut r = ByteReader::new(struct_bytes);
    let mut t_pos: usize = 0;

    let read_text = |r: &mut ByteReader<'_>, t_pos: &mut usize| -> R<String> {
        let len = r.uvar_usize()?;
        let end = t_pos
            .checked_add(len)
            .ok_or_else(|| limit("text stream length overflow"))?;
        let Some(slice) = text_bytes.get(*t_pos..end) else {
            return Err(malformed("unexpected EOF in colfhir text stream"));
        };
        let s = core::str::from_utf8(slice)
            .map_err(|_| malformed("invalid UTF-8 in colfhir text stream"))?;
        *t_pos = end;
        let mut out = String::new();
        if out.try_reserve_exact(s.len()).is_err() {
            return Err(limit("out of memory"));
        }
        out.push_str(s);
        Ok(out)
    };

    let magic = r.u8()?;
    let ver = r.u8()?;
    if magic != COLFHIR_MAGIC || ver != COLFHIR_VERSION {
        return Err(malformed("invalid colfhir header"));
    }
    let num_subtrees = r.uvar_usize()?;
    if num_subtrees > MAX_COLFHIR_SUBTREES {
        return Err(limit("colfhir subtree count exceeds limit"));
    }

    // 1. Key table
    let k_count = r.uvar_usize()?;
    if k_count > MAX_COLFHIR_COLS {
        return Err(limit("colfhir key count exceeds limit"));
    }
    let mut keys: Vec<String> = Vec::new();
    if keys.try_reserve_exact(k_count).is_err() {
        return Err(limit("out of memory"));
    }
    for _ in 0..k_count {
        let sid = r.uvar_usize()?;
        if sid == 0 {
            keys.push(read_text(&mut r, &mut t_pos)?);
        } else {
            let Some(&sk) = STATIC_FHIR_KEYS.get(sid - 1) else {
                return Err(malformed("invalid static FHIR key id"));
            };
            keys.push(String::from(sk));
        }
    }

    // 2. Array-element context mapping (direct O(1) Vec lookup, zero BTreeMap bloat!)
    let m_count = r.uvar_usize()?;
    let num_cols = 1usize
        .checked_add(k_count)
        .and_then(|n| n.checked_add(m_count))
        .ok_or_else(|| limit("colfhir column count overflow"))?;
    if num_cols > MAX_COLFHIR_COLS {
        return Err(limit("colfhir column count exceeds limit"));
    }
    let mut arr_child_of: Vec<usize> = Vec::new();
    if arr_child_of.try_reserve_exact(num_cols).is_err() {
        return Err(limit("out of memory"));
    }
    arr_child_of.resize(num_cols, usize::MAX);
    for i in 0..m_count {
        let parent = r.uvar_usize()?;
        if parent >= num_cols {
            return Err(malformed("array parent context out of bounds"));
        }
        if arr_child_of[parent] != usize::MAX {
            return Err(malformed("duplicate array parent context"));
        }
        arr_child_of[parent] = k_count + 1 + i;
    }

    // 3. Shape table
    let num_shapes = r.uvar_usize()?;
    if num_shapes > MAX_COLFHIR_SHAPES {
        return Err(limit("colfhir shape count exceeds limit"));
    }
    let mut shapes: Vec<Vec<usize>> = Vec::new();
    if shapes.try_reserve_exact(num_shapes).is_err() {
        return Err(limit("out of memory"));
    }
    let mut item_budget: usize = MAX_COLFHIR_ITEMS;
    for _ in 0..num_shapes {
        let len = r.uvar_usize()?;
        if len > k_count || len > item_budget {
            return Err(limit("colfhir shape length exceeds limit"));
        }
        item_budget -= len;
        let mut sh = Vec::new();
        if sh.try_reserve_exact(len).is_err() {
            return Err(limit("out of memory"));
        }
        for _ in 0..len {
            let kid = r.uvar_usize()?;
            if kid >= k_count {
                return Err(malformed("shape key id out of bounds"));
            }
            sh.push(kid);
        }
        shapes.push(sh);
    }

    // 4. Global string table
    let num_global = r.uvar_usize()?;
    if num_global > item_budget {
        return Err(limit("colfhir global string table exceeds limit"));
    }
    item_budget -= num_global;
    let mut global_strs: Vec<String> = Vec::new();
    if global_strs.try_reserve_exact(num_global).is_err() {
        return Err(limit("out of memory"));
    }
    for _ in 0..num_global {
        global_strs.push(read_text(&mut r, &mut t_pos)?);
    }

    // 5. Columns
    let mut cols: Vec<DecCol> = Vec::new();
    if cols.try_reserve_exact(num_cols).is_err() {
        return Err(limit("out of memory"));
    }
    for _ in 0..num_cols {
        let mut col = DecCol::empty();
        let mask = r.u8()?;
        if (mask & 0x80) != 0 {
            return Err(malformed("invalid column kind mask"));
        }
        if mask == 0 {
            cols.push(col);
            continue;
        }
        let n = r.uvar_usize()?;
        if n == 0 || n > item_budget {
            return Err(limit("colfhir column length exceeds limit"));
        }
        item_budget -= n;

        let mut distinct: Vec<u8> = Vec::new();
        for k in 0..7u8 {
            if (mask & (1 << k)) != 0 {
                distinct.push(k);
            }
        }
        let mut counts = [0usize; 7];
        if distinct.len() == 1 {
            let k0 = distinct[0];
            if col.kinds.try_reserve_exact(n).is_err() {
                return Err(limit("out of memory"));
            }
            col.kinds.resize(n, k0);
            counts[k0 as usize] = n;
        } else {
            let mapped = decode_uvar_seq(&mut r, n, Some(distinct.len()))?;
            if col.kinds.try_reserve_exact(n).is_err() {
                return Err(limit("out of memory"));
            }
            for m in mapped {
                let k = distinct[m];
                col.kinds.push(k);
                counts[k as usize] += 1;
            }
        }

        let n_bool = counts[K_BOOL as usize];
        if n_bool > 0 {
            let packed = r.bytes(n_bool.div_ceil(8))?;
            if col.bools.try_reserve_exact(n_bool).is_err() {
                return Err(limit("out of memory"));
            }
            for i in 0..n_bool {
                col.bools.push(((packed[i >> 3] >> (i & 7)) & 1) == 1);
            }
        }

        let n_num = counts[K_NUM as usize];
        if n_num > 0 {
            let nmode = r.u8()?;
            if col.nums.try_reserve_exact(n_num).is_err() {
                return Err(limit("out of memory"));
            }
            match nmode {
                NM_UNIFORM => {
                    let s = read_text(&mut r, &mut t_pos)?;
                    if !is_valid_json_number(&s) {
                        return Err(malformed("invalid JSON number in uniform col"));
                    }
                    for _ in 0..n_num {
                        col.nums.push(s.clone());
                    }
                }
                NM_SCALED => {
                    let scale = r.u8()?;
                    if scale > 6 {
                        return Err(malformed("invalid decimal scale"));
                    }
                    let ints = decode_int_series(&mut r, n_num)?;
                    for v in ints {
                        col.nums.push(format_scaled_decimal(v, scale));
                    }
                }
                NM_INT_WITH_EXC => {
                    let ints = decode_int_series(&mut r, n_num)?;
                    for v in ints {
                        col.nums.push(format_scaled_decimal(v, 0));
                    }
                    let exc_count = r.uvar_usize()?;
                    if exc_count > n_num {
                        return Err(malformed("exception count exceeds number column size"));
                    }
                    let exc_idxs = decode_int_series(&mut r, exc_count)?;
                    for idx_i64 in exc_idxs {
                        let Ok(idx) = usize::try_from(idx_i64) else {
                            return Err(malformed("negative exception index"));
                        };
                        if idx >= n_num {
                            return Err(malformed("exception index out of bounds"));
                        }
                        let s = read_text(&mut r, &mut t_pos)?;
                        if !is_valid_json_number(&s) {
                            return Err(malformed("invalid JSON number in exception"));
                        }
                        col.nums[idx] = s;
                    }
                }
                NM_RAW => {
                    for _ in 0..n_num {
                        let s = read_text(&mut r, &mut t_pos)?;
                        if !is_valid_json_number(&s) {
                            return Err(malformed("invalid JSON number in raw col"));
                        }
                        col.nums.push(s);
                    }
                }
                _ => return Err(malformed("unknown number column mode")),
            }
        }

        let n_str = counts[K_STR as usize];
        if n_str > 0 {
            let smode = r.u8()?;
            if col.strs.try_reserve_exact(n_str).is_err() {
                return Err(limit("out of memory"));
            }
            let read_ref_or_lit = |r: &mut ByteReader<'_>, t_pos: &mut usize| -> R<String> {
                let rf = r.uvar_usize()?;
                if rf == 0 {
                    read_text(r, t_pos)
                } else {
                    let Some(s) = global_strs.get(rf - 1) else {
                        return Err(malformed("global string ref out of bounds"));
                    };
                    Ok(s.clone())
                }
            };

            match smode {
                SM_UNIFORM => {
                    let s = read_ref_or_lit(&mut r, &mut t_pos)?;
                    for _ in 0..n_str {
                        col.strs.push(s.clone());
                    }
                }
                SM_PREFIXSEQ => {
                    let pref = read_text(&mut r, &mut t_pos)?;
                    let pad_w = r.u8()?;
                    if pad_w > 13 {
                        return Err(malformed("invalid prefix sequence pad width"));
                    }
                    let nums = decode_int_series(&mut r, n_str)?;
                    for v in nums {
                        let mut s = String::new();
                        if s.try_reserve(pref.len() + 20).is_err() {
                            return Err(limit("out of memory"));
                        }
                        s.push_str(&pref);
                        if pad_w > 0 {
                            if v < 0 {
                                return Err(malformed("negative value in padded prefix sequence"));
                            }
                            push_u64_padded(&mut s, v as u64, pad_w as usize);
                        } else {
                            push_i64(&mut s, v);
                        }
                        col.strs.push(s);
                    }
                }
                SM_ISODATE => {
                    let t_count = r.uvar_usize()?;
                    if t_count == 0 || t_count > n_str {
                        return Err(malformed("invalid ISO template count"));
                    }
                    let mut tmpls = Vec::new();
                    if tmpls.try_reserve_exact(t_count).is_err() {
                        return Err(limit("out of memory"));
                    }
                    for _ in 0..t_count {
                        tmpls.push(read_text(&mut r, &mut t_pos)?);
                    }
                    let tids = if t_count == 1 {
                        vec![0usize; n_str]
                    } else {
                        decode_uvar_seq(&mut r, n_str, Some(t_count))?
                    };
                    let epochs = decode_int_series(&mut r, n_str)?;
                    for i in 0..n_str {
                        let Some(formatted) = format_iso(&tmpls[tids[i]], epochs[i]) else {
                            return Err(malformed("invalid ISO date template or epoch"));
                        };
                        col.strs.push(formatted);
                    }
                }
                SM_NUMSERIES => {
                    for _ in 0..n_str {
                        col.strs.push(decode_num_series_str(&mut r, &mut item_budget)?);
                    }
                }
                SM_BASE64 => {
                    for _ in 0..n_str {
                        let blen = r.uvar_usize()?;
                        let raw = r.bytes(blen)?;
                        col.strs.push(b64_encode(raw)?);
                    }
                }
                SM_LOCALDICT => {
                    let d_len = r.uvar_usize()?;
                    if d_len == 0 || d_len > n_str {
                        return Err(malformed("invalid local dict length"));
                    }
                    let mut dict = Vec::new();
                    if dict.try_reserve_exact(d_len).is_err() {
                        return Err(limit("out of memory"));
                    }
                    for _ in 0..d_len {
                        dict.push(read_ref_or_lit(&mut r, &mut t_pos)?);
                    }
                    let idxs = decode_uvar_seq(&mut r, n_str, Some(d_len))?;
                    for idx in idxs {
                        col.strs.push(dict[idx].clone());
                    }
                }
                SM_GENERAL => {
                    let sub = r.u8()?;
                    match sub {
                        0 => {
                            for _ in 0..n_str {
                                col.strs.push(read_text(&mut r, &mut t_pos)?);
                            }
                        }
                        1 => {
                            let gids = decode_uvar_seq(&mut r, n_str, Some(num_global))?;
                            for gid in gids {
                                col.strs.push(global_strs[gid].clone());
                            }
                        }
                        2 => {
                            let bm = r.bytes(n_str.div_ceil(8))?;
                            col.strs.resize(n_str, String::new());
                            for i in 0..n_str {
                                if ((bm[i >> 3] >> (i & 7)) & 1) == 1 {
                                    let gid = r.uvar_usize()?;
                                    let Some(s) = global_strs.get(gid) else {
                                        return Err(malformed("global string id out of bounds"));
                                    };
                                    col.strs[i] = s.clone();
                                }
                            }
                            for i in 0..n_str {
                                if ((bm[i >> 3] >> (i & 7)) & 1) == 0 {
                                    col.strs[i] = read_text(&mut r, &mut t_pos)?;
                                }
                            }
                        }
                        _ => return Err(malformed("invalid general string submode")),
                    }
                }
                _ => return Err(malformed("unknown string column mode")),
            }
        }

        if counts[K_OBJ as usize] > 0 {
            col.shapes = decode_uvar_seq(&mut r, counts[K_OBJ as usize], Some(num_shapes))?;
        }
        if counts[K_ARR as usize] > 0 {
            col.arr_lens = decode_uvar_seq(&mut r, counts[K_ARR as usize], None)?;
        }
        if counts[K_SUBTREE as usize] > 0 {
            col.sub_ids = decode_uvar_seq(&mut r, counts[K_SUBTREE as usize], Some(num_subtrees))?;
        }
        cols.push(col);
    }

    if r.pos != struct_bytes.len() {
        return Err(malformed("trailing bytes in colfhir struct stream"));
    }
    if t_pos != text_bytes.len() {
        return Err(malformed("trailing bytes in colfhir text stream"));
    }

    let mut subtree_json: Vec<Vec<u8>> = Vec::new();
    let mut subtree_depth: Vec<usize> = Vec::new();
    if subtree_json.try_reserve_exact(num_subtrees).is_err()
        || subtree_depth.try_reserve_exact(num_subtrees).is_err()
    {
        return Err(limit("out of memory"));
    }
    let mut total_sub_bytes: usize = 0;

    for s in 0..num_subtrees {
        let mut buf = Vec::new();
        let max_d = emit_value(
            0,
            0,
            s,
            &mut cols,
            &keys,
            &shapes,
            &arr_child_of,
            &subtree_json,
            &subtree_depth,
            &mut buf,
        )?;
        total_sub_bytes = total_sub_bytes.saturating_add(buf.len());
        if total_sub_bytes > MAX_OUTPUT_BYTES {
            return Err(limit("colfhir subtree pool exceeds 16 MiB limit"));
        }
        subtree_json.push(buf);
        subtree_depth.push(max_d);
    }

    let mut root_json = Vec::new();
    emit_value(
        0,
        0,
        num_subtrees,
        &mut cols,
        &keys,
        &shapes,
        &arr_child_of,
        &subtree_json,
        &subtree_depth,
        &mut root_json,
    )?;

    for col in &cols {
        if col.k_pos != col.kinds.len()
            || col.b_pos != col.bools.len()
            || col.n_pos != col.nums.len()
            || col.s_pos != col.strs.len()
            || col.sh_pos != col.shapes.len()
            || col.a_pos != col.arr_lens.len()
            || col.sub_pos != col.sub_ids.len()
        {
            return Err(malformed("unconsumed colfhir column entries"));
        }
    }

    Ok(root_json)
}

#[allow(clippy::too_many_arguments)]
fn emit_value(
    ctx: usize,
    depth: usize,
    ready_subtrees: usize,
    cols: &mut [DecCol],
    keys: &[String],
    shapes: &[Vec<usize>],
    arr_child_of: &[usize],
    subtree_json: &[Vec<u8>],
    subtree_depth: &[usize],
    out: &mut Vec<u8>,
) -> R<usize> {
    if depth > MAX_JSON_DEPTH {
        return Err(limit("JSON nesting depth exceeds limit"));
    }
    let Some(col) = cols.get_mut(ctx) else {
        return Err(malformed("column context out of bounds"));
    };
    let Some(&kind) = col.kinds.get(col.k_pos) else {
        return Err(malformed("unexpected end of column kinds"));
    };
    col.k_pos += 1;

    match kind {
        K_NULL => {
            push_bytes_bounded(out, b"null")?;
            Ok(0)
        }
        K_BOOL => {
            let Some(&b) = col.bools.get(col.b_pos) else {
                return Err(malformed("unexpected end of bool column"));
            };
            col.b_pos += 1;
            push_bytes_bounded(out, if b { b"true" } else { b"false" })?;
            Ok(0)
        }
        K_NUM => {
            let Some(num) = col.nums.get(col.n_pos) else {
                return Err(malformed("unexpected end of num column"));
            };
            col.n_pos += 1;
            push_bytes_bounded(out, num.as_bytes())?;
            Ok(0)
        }
        K_STR => {
            let Some(s) = col.strs.get(col.s_pos) else {
                return Err(malformed("unexpected end of str column"));
            };
            col.s_pos += 1;
            emit_json_str(out, s)?;
            Ok(0)
        }
        K_SUBTREE => {
            let Some(&sid) = col.sub_ids.get(col.sub_pos) else {
                return Err(malformed("unexpected end of subtree column"));
            };
            col.sub_pos += 1;
            if sid >= ready_subtrees {
                return Err(malformed("forward or out-of-bounds subtree reference"));
            }
            let sub_d = subtree_depth[sid];
            if depth.saturating_add(sub_d) > MAX_JSON_DEPTH {
                return Err(limit("JSON nesting depth exceeds limit"));
            }
            push_bytes_bounded(out, &subtree_json[sid])?;
            Ok(sub_d)
        }
        K_ARR => {
            if depth + 1 > MAX_JSON_DEPTH {
                return Err(limit("JSON nesting depth exceeds limit"));
            }
            let Some(&len) = col.arr_lens.get(col.a_pos) else {
                return Err(malformed("unexpected end of arr_lens column"));
            };
            col.a_pos += 1;
            let ec = *arr_child_of.get(ctx).unwrap_or(&usize::MAX);
            if ec == usize::MAX {
                return Err(malformed("missing array element context"));
            }
            push_bytes_bounded(out, b"[")?;
            let mut max_child_d = 0usize;
            for i in 0..len {
                if i > 0 {
                    push_bytes_bounded(out, b",")?;
                }
                let cd = emit_value(
                    ec,
                    depth + 1,
                    ready_subtrees,
                    cols,
                    keys,
                    shapes,
                    arr_child_of,
                    subtree_json,
                    subtree_depth,
                    out,
                )?;
                if cd > max_child_d {
                    max_child_d = cd;
                }
            }
            push_bytes_bounded(out, b"]")?;
            Ok(1 + max_child_d)
        }
        K_OBJ => {
            if depth + 1 > MAX_JSON_DEPTH {
                return Err(limit("JSON nesting depth exceeds limit"));
            }
            let Some(&sid) = col.shapes.get(col.sh_pos) else {
                return Err(malformed("unexpected end of shapes column"));
            };
            col.sh_pos += 1;
            let Some(kids) = shapes.get(sid) else {
                return Err(malformed("shape id out of bounds"));
            };
            push_bytes_bounded(out, b"{")?;
            let mut max_child_d = 0usize;
            for (i, &kid) in kids.iter().enumerate() {
                if i > 0 {
                    push_bytes_bounded(out, b",")?;
                }
                emit_json_str(out, &keys[kid])?;
                push_bytes_bounded(out, b":")?;
                let cd = emit_value(
                    1 + kid,
                    depth + 1,
                    ready_subtrees,
                    cols,
                    keys,
                    shapes,
                    arr_child_of,
                    subtree_json,
                    subtree_depth,
                    out,
                )?;
                if cd > max_child_d {
                    max_child_d = cd;
                }
            }
            push_bytes_bounded(out, b"}")?;
            Ok(1 + max_child_d)
        }
        _ => Err(malformed("unknown colfhir value kind")),
    }
}

#[inline]
fn push_bytes_bounded(out: &mut Vec<u8>, s: &[u8]) -> R<()> {
    let Some(new_len) = out.len().checked_add(s.len()) else {
        return Err(limit("decoded bundle size overflow"));
    };
    if new_len > MAX_OUTPUT_BYTES {
        return Err(limit("decoded bundle exceeds 16 MiB limit"));
    }
    if out.try_reserve(s.len()).is_err() {
        return Err(limit("out of memory"));
    }
    out.extend_from_slice(s);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calendar_round_trip() {
        for s in [
            "2026-03-18",
            "1965-11-18",
            "2000-02-29",
            "2024-12-31",
            "2026-04",
            "2026-03-18T16:45Z",
            "2026-03-18T16:45:00Z",
            "2026-03-18T16:45:00.5-05:00",
            "2026-03-18T16:45:00.12+02:00",
            "2026-03-18T16:45:00.123Z",
        ] {
            let (tmpl, ep) = try_parse_iso(s).expect(s);
            assert_eq!(format_iso(&tmpl, ep).as_deref(), Some(s));
        }
    }

    #[test]
    fn predictor_orders_round_trip() {
        let cases: &[&[i64]] = &[
            &[100, 102, 104, 106, 108, 110],
            &[100, 101, 103, 102, 104, 103, 105, 104],
            &[124, 77, 68, 123, 77, 68, 122, 77, 66, 125, 78, 70], // stride-3 BP+HR!
            &[124, 78, 122, 76, 126, 80, 124, 77],                 // stride-2 Sys/Dia!
            &[1000, -500, 2000, -1000, 3000],
            &[42],
        ];
        for &vals in cases {
            let mut w = ByteWriter::new();
            encode_int_series(&mut w, vals).unwrap();
            let mut r = ByteReader::new(&w.buf);
            let dec = decode_int_series(&mut r, vals.len()).unwrap();
            assert_eq!(dec, vals);
            assert_eq!(r.pos, w.buf.len());
        }
    }

    #[test]
    fn colfhir_round_trip_with_timeseries_padded_ids_and_sampled_data() {
        let json = br#"{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"obs-0001","resource":{"resourceType":"Patient","name":[{"family":"Okafor","given":["Chidi"]}]}},{"fullUrl":"obs-0002","resource":{"resourceType":"Observation","status":"final","effectiveDateTime":"2026-01-01T00:00:00Z","valueQuantity":{"value":110,"unit":"mg/dL"}}},{"fullUrl":"obs-0003","resource":{"resourceType":"Observation","status":"final","effectiveDateTime":"2026-01-01T00:05:00Z","valueQuantity":{"value":112,"unit":"mg/dL"}}},{"fullUrl":"obs-0004","resource":{"resourceType":"Observation","status":"final","effectiveDateTime":"2026-01-01T00:10:00Z","valueQuantity":{"value":115.5,"unit":"mg/dL"}}},{"fullUrl":"obs-0005","resource":{"resourceType":"Observation","status":"final","valueSampledData":{"origin":{"value":0},"period":4,"dimensions":1,"data":"0 5 12 20 18 10 2 -4 -8 -3 1 6 14 22"}}}]}"#;
        let enc = try_encode_colfhir(json).unwrap().unwrap();
        let dec = decode_colfhir_to_json(&enc).unwrap();
        assert_eq!(dec, json);
    }
}
