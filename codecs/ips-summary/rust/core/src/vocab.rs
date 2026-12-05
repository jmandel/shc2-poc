//! Embedded HL7 IPS Terminology Engine (8,207 verified SNOMED CT + EDQM + LOINC + IPS concepts).
//! - O(log N) binary search lookup by (system, code) -> global id (gid)
//! - O(BLOCK_SIZE) decompression of code and display (blocked front-coding + recursive BPE)
//! - Compact domain-subset index mapping for ultra-short 6..13 bit wire indices
//! - Zero floats, zero panics, #![no_std], #![forbid(unsafe_code)].

use crate::util::*;
use crate::vocab_data::*;

pub const SYS_SNOMED: u8 = 0;
pub const SYS_EDQM: u8 = 1;
pub const SYS_LOINC: u8 = 2;
pub const SYS_ABSENT: u8 = 3;

pub static SYSTEM_URIS: &[&[u8]] = &[
    b"http://snomed.info/sct",                                      // 0
    b"http://standardterms.edqm.eu",                                // 1
    b"http://loinc.org",                                            // 2
    b"http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips", // 3
    b"http://www.nlm.nih.gov/research/umls/rxnorm",                 // 4
    b"http://www.whocc.no/atc",                                     // 5
    b"http://hl7.org/fhir/sid/icd-10",                              // 6
    b"http://hl7.org/fhir/sid/icd-10-cm",                           // 7
    b"http://hl7.org/fhir/sid/cvx",                                 // 8
    b"http://hl7.org/fhir/sid/ndc",                                 // 9
    b"http://unitsofmeasure.org",                                   // 10
];

pub fn lookup_system_uri(uri: &[u8]) -> Option<u8> {
    for (i, &u) in SYSTEM_URIS.iter().enumerate() {
        if u == uri {
            return Some(i as u8);
        }
    }
    None
}

pub fn system_uri_bytes(id: u8) -> Option<&'static [u8]> {
    SYSTEM_URIS.get(id as usize).copied()
}

pub static UCUM_UNITS: &[&[u8]] = &[
    b"mg",               // 0
    b"ug",               // 1
    b"g",                // 2
    b"mL",               // 3
    b"U",                // 4
    b"%",                // 5
    b"mg/dL",            // 6
    b"mmol/L",           // 7
    b"g/dL",             // 8
    b"mEq/L",            // 9
    b"mm[Hg]",           // 10
    b"kg",               // 11
    b"cm",               // 12
    b"/min",             // 13
    b"Cel",              // 14
    b"mL/min/{1.73_m2}", // 15
    b"10*3/uL",          // 16
    b"10*6/uL",          // 17
    b"U/L",              // 18
    b"mIU/L",            // 19
    b"{INR}",            // 20
    b"L/min",            // 21
    b"kg/m2",            // 22
    b"ug/dL",            // 23
    b"ng/mL",            // 24
    b"pg/mL",            // 25
    b"fL",               // 26
    b"pg",               // 27
    b"umol/L",           // 28
    b"g/L",              // 29
    b"{actuation}",      // 30
]; // 31 = escape raw string

pub fn lookup_ucum_unit(u: &[u8]) -> Option<u8> {
    for (i, &x) in UCUM_UNITS.iter().enumerate() {
        if x == u {
            return Some(i as u8);
        }
    }
    None
}

pub static FREQUENCIES: &[&[u8]] = &[
    b"once daily",              // 0
    b"twice daily",             // 1
    b"three times daily",       // 2
    b"four times daily",        // 3
    b"at bedtime",              // 4
    b"every morning",           // 5
    b"as needed",               // 6
    b"once weekly",             // 7
    b"every 12 hours",          // 8
    b"every 8 hours",           // 9
    b"every 6 hours",           // 10
    b"every 4 hours as needed", // 11
    b"twice daily as needed",   // 12
    b"with meals",              // 13
    b"once monthly",            // 14
]; // 15 = escape raw string

pub fn lookup_frequency(f: &[u8]) -> Option<u8> {
    for (i, &x) in FREQUENCIES.iter().enumerate() {
        if x == f {
            return Some(i as u8);
        }
    }
    None
}

/// Clinical domains for ultra-short primary subset wire indices.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Domain {
    Problems,   // SNOMED sys 0 directly (13 bits)
    Procedures, // SUB_PROCS (10 bits)
    Vaccines,   // SUB_VACCINES (8 bits)
    Devices,    // SUB_DEVICES (7 bits)
    Meds,       // SUB_MEDS (9 bits)
    Allergens,  // SUB_ALLERGENS (8 bits)
    Reactions,  // SUB_REACTIONS (6 bits)
    ResultCode, // LOINC sys 2 directly (8 bits)
    ResultVal,  // SUB_RESULTVALS (6 bits)
    Route,      // SUB_ROUTES (7 bits)
    DoseForm,   // SUB_DOSEFORMS (10 bits)
}

impl Domain {
    pub fn bits(self) -> u8 {
        match self {
            Domain::Problems => 13,   // 7301 <= 8192
            Domain::Procedures => 10, // 690 <= 1024
            Domain::Vaccines => 8,    // 243 <= 256
            Domain::Devices => 7,     // 72 <= 128
            Domain::Meds => 9,        // 406 <= 512
            Domain::Allergens => 8,   // 243 <= 256
            Domain::Reactions => 6,   // 55 <= 64
            Domain::ResultCode => 8,  // 181 <= 256
            Domain::ResultVal => 6,   // 56 <= 64
            Domain::Route => 7,       // 85 <= 128
            Domain::DoseForm => 10,   // 625 <= 1024
        }
    }

    pub fn gid_to_local(self, gid: u16) -> Option<u16> {
        let g = gid as usize;
        match self {
            Domain::Problems => {
                let off = at(&SYS_OFFSETS, 0);
                let cnt = at(&SYS_COUNTS, 0);
                if g >= off && g < off + cnt {
                    Some((g - off) as u16)
                } else {
                    None
                }
            }
            Domain::ResultCode => {
                let off = at(&SYS_OFFSETS, 2);
                let cnt = at(&SYS_COUNTS, 2);
                if g >= off && g < off + cnt {
                    Some((g - off) as u16)
                } else {
                    None
                }
            }
            _ => {
                let sub = self.subset_slice();
                bsearch_u16(sub, gid)
            }
        }
    }

    pub fn local_to_gid(self, local: u16) -> Option<u16> {
        let l = local as usize;
        match self {
            Domain::Problems => {
                if l < at(&SYS_COUNTS, 0) {
                    Some((at(&SYS_OFFSETS, 0) + l) as u16)
                } else {
                    None
                }
            }
            Domain::ResultCode => {
                if l < at(&SYS_COUNTS, 2) {
                    Some((at(&SYS_OFFSETS, 2) + l) as u16)
                } else {
                    None
                }
            }
            _ => self.subset_slice().get(l).copied(),
        }
    }

    fn subset_slice(self) -> &'static [u16] {
        match self {
            Domain::Procedures => SUB_PROCS,
            Domain::Vaccines => SUB_VACCINES,
            Domain::Devices => SUB_DEVICES,
            Domain::Meds => SUB_MEDS,
            Domain::Allergens => SUB_ALLERGENS,
            Domain::Reactions => SUB_REACTIONS,
            Domain::ResultVal => SUB_RESULTVALS,
            Domain::Route => SUB_ROUTES,
            Domain::DoseForm => SUB_DOSEFORMS,
            Domain::Problems | Domain::ResultCode => &[],
        }
    }
}

fn bsearch_u16(slice: &[u16], target: u16) -> Option<u16> {
    let mut lo = 0usize;
    let mut hi = slice.len();
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        let v = at(slice, mid);
        if v == target {
            return Some(mid as u16);
        } else if v < target {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    None
}

fn read_uleb_slice(data: &[u8], pos: &mut usize) -> u64 {
    let mut v = 0u64;
    let mut shift = 0u32;
    for _ in 0..10 {
        let b = at(data, *pos);
        *pos += 1;
        v |= ((b & 0x7f) as u64) << shift;
        if (b & 0x80) == 0 {
            break;
        }
        shift += 7;
    }
    v
}

fn parse_u64_digits(s: &[u8]) -> Option<u64> {
    if s.is_empty() || s.len() > 20 {
        return None;
    }
    let mut v = 0u64;
    for &c in s {
        if c < b'0' || c > b'9' {
            return None;
        }
        v = v.checked_mul(10)?.checked_add((c - b'0') as u64)?;
    }
    Some(v)
}

/// O(log N) binary search lookup by (system_uri, code_bytes) -> global concept id `gid`.
pub fn lookup_concept(sys_uri: &[u8], code: &[u8]) -> Option<u16> {
    let sid = lookup_system_uri(sys_uri)?;
    if sid >= 4 {
        return None;
    }
    match sid {
        0 => {
            let target = parse_u64_digits(code)?;
            let cnt = at(&SYS_COUNTS, 0);
            if cnt == 0 || SNOMED_BLOCK_FIRST.is_empty() {
                return None;
            }
            // Binary search block first-codes
            let mut lo = 0usize;
            let mut hi = SNOMED_BLOCK_FIRST.len();
            while lo < hi {
                let mid = lo + (hi - lo) / 2;
                if at(SNOMED_BLOCK_FIRST, mid) <= target {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            if lo == 0 {
                return None;
            }
            let blk = lo - 1;
            let base_idx = blk * BLOCK_SIZE;
            let end_idx = (base_idx + BLOCK_SIZE).min(cnt);
            let mut cur = at(SNOMED_BLOCK_FIRST, blk);
            if cur == target {
                return Some((at(&SYS_OFFSETS, 0) + base_idx) as u16);
            }
            let mut p = at(SNOMED_BLOCK_OFF, blk) as usize;
            for idx in (base_idx + 1)..end_idx {
                cur = cur.wrapping_add(read_uleb_slice(SNOMED_DELTA_DATA, &mut p));
                if cur == target {
                    return Some((at(&SYS_OFFSETS, 0) + idx) as u16);
                }
                if cur > target {
                    break;
                }
            }
            None
        }
        1 => {
            let target = parse_u64_digits(code)?;
            let cnt = at(&SYS_COUNTS, 1);
            if cnt == 0 || EDQM_BLOCK_FIRST.is_empty() {
                return None;
            }
            let mut lo = 0usize;
            let mut hi = EDQM_BLOCK_FIRST.len();
            while lo < hi {
                let mid = lo + (hi - lo) / 2;
                if (at(EDQM_BLOCK_FIRST, mid) as u64) <= target {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            if lo == 0 {
                return None;
            }
            let blk = lo - 1;
            let base_idx = blk * BLOCK_SIZE;
            let end_idx = (base_idx + BLOCK_SIZE).min(cnt);
            let mut cur = at(EDQM_BLOCK_FIRST, blk) as u64;
            if cur == target {
                return Some((at(&SYS_OFFSETS, 1) + base_idx) as u16);
            }
            let mut p = at(EDQM_BLOCK_OFF, blk) as usize;
            for idx in (base_idx + 1)..end_idx {
                cur = cur.wrapping_add(read_uleb_slice(EDQM_DELTA_DATA, &mut p));
                if cur == target {
                    return Some((at(&SYS_OFFSETS, 1) + idx) as u16);
                }
                if cur > target {
                    break;
                }
            }
            None
        }
        2 => {
            let cnt = at(&SYS_COUNTS, 2);
            let mut lo = 0usize;
            let mut hi = cnt;
            while lo < hi {
                let mid = lo + (hi - lo) / 2;
                let a = at(LOINC_CODE_OFF, mid) as usize;
                let b = at(LOINC_CODE_OFF, mid + 1) as usize;
                let s = LOINC_CODE_DATA.get(a..b).unwrap_or(&[]);
                match s.cmp(code) {
                    core::cmp::Ordering::Equal => return Some((at(&SYS_OFFSETS, 2) + mid) as u16),
                    core::cmp::Ordering::Less => lo = mid + 1,
                    core::cmp::Ordering::Greater => hi = mid,
                }
            }
            None
        }
        3 => {
            let cnt = at(&SYS_COUNTS, 3);
            let mut lo = 0usize;
            let mut hi = cnt;
            while lo < hi {
                let mid = lo + (hi - lo) / 2;
                let a = at(ABSENT_CODE_OFF, mid) as usize;
                let b = at(ABSENT_CODE_OFF, mid + 1) as usize;
                let s = ABSENT_CODE_DATA.get(a..b).unwrap_or(&[]);
                match s.cmp(code) {
                    core::cmp::Ordering::Equal => return Some((at(&SYS_OFFSETS, 3) + mid) as u16),
                    core::cmp::Ordering::Less => lo = mid + 1,
                    core::cmp::Ordering::Greater => hi = mid,
                }
            }
            None
        }
        _ => None,
    }
}

/// Returns the system id (0..3) for a valid global concept id `gid`.
pub fn gid_system(gid: u16) -> Option<u8> {
    let g = gid as usize;
    if g >= TOTAL_CONCEPTS {
        return None;
    }
    for sid in 0..4usize {
        let off = at(&SYS_OFFSETS, sid);
        let cnt = at(&SYS_COUNTS, sid);
        if g >= off && g < off + cnt {
            return Some(sid as u8);
        }
    }
    None
}

/// Write the canonical code string for `gid` into `out`.
pub fn write_gid_code<M: Mem>(m: &mut M, out: &mut Buf, gid: u16) -> R<()> {
    let g = gid as usize;
    let sid = gid_system(gid).ok_or(malformed("concept id out of range"))?;
    let local = g - at(&SYS_OFFSETS, sid as usize);
    match sid {
        0 => {
            let blk = local / BLOCK_SIZE;
            let rem = local % BLOCK_SIZE;
            let mut cur = at(SNOMED_BLOCK_FIRST, blk);
            let mut p = at(SNOMED_BLOCK_OFF, blk) as usize;
            for _ in 0..rem {
                cur = cur.wrapping_add(read_uleb_slice(SNOMED_DELTA_DATA, &mut p));
            }
            out.u(m, cur)
        }
        1 => {
            let blk = local / BLOCK_SIZE;
            let rem = local % BLOCK_SIZE;
            let mut cur = at(EDQM_BLOCK_FIRST, blk) as u64;
            let mut p = at(EDQM_BLOCK_OFF, blk) as usize;
            for _ in 0..rem {
                cur = cur.wrapping_add(read_uleb_slice(EDQM_DELTA_DATA, &mut p));
            }
            out.u(m, cur)
        }
        2 => {
            let a = at(LOINC_CODE_OFF, local) as usize;
            let b = at(LOINC_CODE_OFF, local + 1) as usize;
            out.s(m, LOINC_CODE_DATA.get(a..b).unwrap_or(&[]))
        }
        3 => {
            let a = at(ABSENT_CODE_OFF, local) as usize;
            let b = at(ABSENT_CODE_OFF, local + 1) as usize;
            out.s(m, ABSENT_CODE_DATA.get(a..b).unwrap_or(&[]))
        }
        _ => Err(malformed("invalid system")),
    }
}

fn sym_to_rule(b: u8) -> Option<usize> {
    if b >= 0x80 && b < 0xff {
        Some((b - 0x80) as usize)
    } else if b >= 0x01 && b < 0x20 {
        Some(127 + (b - 1) as usize)
    } else {
        None
    }
}

/// Expand recursive BPE-encoded bytes into `dst` (bounded iterative stack, zero recursion, zero panics).
fn expand_bpe_into(src: &[u8], dst: &mut [u8], dst_len: &mut usize) {
    let num_rules = BPE_LEFT.len();
    let mut stack = [0u8; 256];
    let mut i = 0usize;
    while i < src.len() {
        let b = at(src, i);
        i += 1;
        if b == 0xff {
            if i < src.len() {
                let lit = at(src, i);
                i += 1;
                if *dst_len < dst.len() {
                    put(dst, *dst_len, lit);
                    *dst_len += 1;
                }
            }
        } else if sym_to_rule(b).is_none() {
            if *dst_len < dst.len() {
                put(dst, *dst_len, b);
                *dst_len += 1;
            }
        } else {
            // Iterative expansion of BPE symbol `b`
            let mut sp = 0usize;
            put(&mut stack, sp, b);
            sp += 1;
            while sp > 0 {
                sp -= 1;
                let sym = at(&stack, sp);
                match sym_to_rule(sym) {
                    None => {
                        if *dst_len < dst.len() {
                            put(dst, *dst_len, sym);
                            *dst_len += 1;
                        }
                    }
                    Some(rule) => {
                        if rule < num_rules && sp + 2 <= stack.len() {
                            // Push right first so left pops first
                            put(&mut stack, sp, at(BPE_RIGHT, rule));
                            sp += 1;
                            put(&mut stack, sp, at(BPE_LEFT, rule));
                            sp += 1;
                        }
                    }
                }
            }
        }
    }
}

/// Decompress the canonical display string for `gid` into `out` (front-coded block + BPE).
pub fn write_gid_display<M: Mem>(m: &mut M, out: &mut Buf, gid: u16) -> R<()> {
    let g = gid as usize;
    if g >= TOTAL_CONCEPTS {
        return Err(malformed("concept id out of range"));
    }
    let pos = at(GID_TO_DISP_POS, g) as usize;
    let blk = pos / BLOCK_SIZE;
    let rem = pos % BLOCK_SIZE;
    let mut p = at(DISP_BLOCK_OFF, blk) as usize;

    let mut cur = [0u8; 512];
    let mut cur_len = 0usize;

    for step in 0..=rem {
        let pfx = if step == 0 {
            0usize
        } else {
            let v = at(DISP_DATA, p) as usize;
            p += 1;
            v.min(cur_len)
        };
        let suf_len = read_uleb_slice(DISP_DATA, &mut p) as usize;
        let suf = DISP_DATA.get(p..p.saturating_add(suf_len)).unwrap_or(&[]);
        p = p.saturating_add(suf_len);
        cur_len = pfx;
        expand_bpe_into(suf, &mut cur, &mut cur_len);
    }

    out.s(m, cur.get(..cur_len).unwrap_or(&[]))
}

/// Compare `candidate` against the canonical display for `gid` without allocating.
pub fn display_equals_canonical(gid: u16, candidate: &[u8]) -> bool {
    let g = gid as usize;
    if g >= TOTAL_CONCEPTS {
        return false;
    }
    let pos = at(GID_TO_DISP_POS, g) as usize;
    let blk = pos / BLOCK_SIZE;
    let rem = pos % BLOCK_SIZE;
    let mut p = at(DISP_BLOCK_OFF, blk) as usize;

    let mut cur = [0u8; 512];
    let mut cur_len = 0usize;

    for step in 0..=rem {
        let pfx = if step == 0 {
            0usize
        } else {
            let v = at(DISP_DATA, p) as usize;
            p += 1;
            v.min(cur_len)
        };
        let suf_len = read_uleb_slice(DISP_DATA, &mut p) as usize;
        let suf = DISP_DATA.get(p..p.saturating_add(suf_len)).unwrap_or(&[]);
        p = p.saturating_add(suf_len);
        cur_len = pfx;
        expand_bpe_into(suf, &mut cur, &mut cur_len);
    }

    cur.get(..cur_len).unwrap_or(&[]) == candidate
}

/// True if a LOINC code represents a vital sign observation.
pub fn is_vital_sign_loinc(code: &[u8]) -> bool {
    matches!(
        code,
        b"85354-9"
            | b"8480-6"
            | b"8462-4"
            | b"8867-4"
            | b"9279-1"
            | b"2708-6"
            | b"59408-5"
            | b"8310-5"
            | b"8331-1"
            | b"8302-2"
            | b"29463-7"
            | b"39156-5"
            | b"9843-4"
            | b"59576-9"
            | b"77606-2"
            | b"8287-5"
    )
}
