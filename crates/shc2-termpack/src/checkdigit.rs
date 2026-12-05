//! Deterministic Verhoeff D5 (SNOMED CT) and Mod-10 Luhn (LOINC) check-digit math
//! plus SNOMED namespace/partition key compression and pure-integer formatting.

#![forbid(unsafe_code)]

const VERHOEFF_D: [[u8; 10]; 10] = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
    [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
    [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
    [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
    [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
    [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
    [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
    [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];

const VERHOEFF_P: [[u8; 10]; 8] = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
    [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
    [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
    [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
    [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
    [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];

const VERHOEFF_INV: [u8; 10] = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];

#[inline(always)]
fn get_u8(s: &[u8], i: usize) -> u8 {
    match s.get(i) {
        Some(&v) => v,
        None => 0,
    }
}

#[inline(always)]
fn set_u8(s: &mut [u8], i: usize, v: u8) {
    if let Some(p) = s.get_mut(i) {
        *p = v;
    }
}

/// Compute the Verhoeff D5 check digit for a SNOMED CT SCTID body (`sctid / 10`).
pub fn verhoeff_check_u64(mut body: u64) -> u8 {
    let mut c = 0usize;
    let mut pos = 1usize;
    loop {
        let digit = (body % 10) as usize;
        let p_row = match VERHOEFF_P.get(pos & 7) {
            Some(r) => r,
            None => return 0,
        };
        let pv = get_u8(p_row, digit) as usize;
        let d_row = match VERHOEFF_D.get(c) {
            Some(r) => r,
            None => return 0,
        };
        c = get_u8(d_row, pv) as usize;
        body /= 10;
        pos += 1;
        if body == 0 {
            break;
        }
    }
    get_u8(&VERHOEFF_INV, c)
}

/// Compute the Mod-10 Luhn check digit for a LOINC numeric body (`NNNNN`).
pub fn loinc_luhn_u64(mut body: u64) -> u8 {
    let mut sum = 0u32;
    let mut idx = 0u32;
    loop {
        let d = (body % 10) as u32;
        if (idx & 1) == 0 {
            let dbl = d * 2;
            sum += if dbl > 9 { dbl - 9 } else { dbl };
        } else {
            sum += d;
        }
        body /= 10;
        idx += 1;
        if body == 0 {
            break;
        }
    }
    ((10 - (sum % 10)) % 10) as u8
}

/// Parse an unsigned decimal integer (strict, no leading zeros unless `"0"`).
pub fn parse_numeric_key(code: &[u8]) -> Option<u64> {
    if code.is_empty() || code.len() > 19 {
        return None;
    }
    if code.len() > 1 && get_u8(code, 0) == b'0' {
        return None;
    }
    let mut v = 0u64;
    for &c in code {
        if !c.is_ascii_digit() {
            return None;
        }
        v = v.checked_mul(10)?.checked_add((c - b'0') as u64)?;
    }
    Some(v)
}

/// Write an unsigned decimal `u64` into `dst`, returning the number of ASCII bytes written.
pub fn format_u64_into(mut v: u64, dst: &mut [u8]) -> usize {
    let mut tmp = [0u8; 24];
    let mut k = 0usize;
    loop {
        set_u8(&mut tmp, k, b'0' + (v % 10) as u8);
        k += 1;
        v /= 10;
        if v == 0 {
            break;
        }
    }
    let mut out = 0usize;
    while k > 0 && out < dst.len() {
        k -= 1;
        set_u8(dst, out, get_u8(&tmp, k));
        out += 1;
    }
    out
}

/// Convert a SNOMED CT SCTID string into its canonical namespace/partition + Verhoeff stripped `u64` key.
///
/// Key layout (`(tag << 62) | item`):
/// - `tag = 0`: International `00` partition (`body = item * 100`)
/// - `tag = 1`: Namespace `1000119` partition `10` (`body = item * 1_000_000_000 + 100_011_910`)
/// - `tag = 2`: US Extension `1000124` partition `10` (`body = item * 1_000_000_000 + 100_012_410`)
/// - `tag = 3`: Any other namespace/partition (`body = item`)
pub fn parse_snomed_key(code: &[u8]) -> Option<u64> {
    if code.len() < 6 || code.len() > 18 {
        return None;
    }
    let sctid = parse_numeric_key(code)?;
    let body = sctid / 10;
    let cd = (sctid % 10) as u8;
    if verhoeff_check_u64(body) != cd {
        return None;
    }
    if body >= (1u64 << 62) {
        return None;
    }
    let key = if body % 100 == 0 {
        body / 100
    } else if body >= 1_000_000_000 && body % 1_000_000_000 == 100_011_910 {
        (1u64 << 62) | (body / 1_000_000_000)
    } else if body >= 1_000_000_000 && body % 1_000_000_000 == 100_012_410 {
        (2u64 << 62) | (body / 1_000_000_000)
    } else {
        (3u64 << 62) | body
    };
    Some(key)
}

/// Reconstruct the exact SNOMED CT SCTID ASCII string (with Verhoeff D5 check digit) from a canonical key.
pub fn format_snomed_code(key: u64, dst: &mut [u8]) -> usize {
    let tag = key >> 62;
    let item = key & ((1u64 << 62) - 1);
    let body = match tag {
        0 => item.saturating_mul(100),
        1 => item.saturating_mul(1_000_000_000).saturating_add(100_011_910),
        2 => item.saturating_mul(1_000_000_000).saturating_add(100_012_410),
        _ => item,
    };
    let cd = verhoeff_check_u64(body);
    let sctid = body.saturating_mul(10).saturating_add(cd as u64);
    format_u64_into(sctid, dst)
}

/// Parse a numeric LOINC code (`NNNNN-C`), verifying its Mod-10 Luhn check digit, and return `NNNNN`.
pub fn parse_loinc_key(code: &[u8]) -> Option<u64> {
    if code.len() < 3 || code.len() > 16 {
        return None;
    }
    let dash = code.len() - 2;
    if get_u8(code, dash) != b'-' {
        return None;
    }
    let cd_ch = get_u8(code, code.len() - 1);
    if !cd_ch.is_ascii_digit() {
        return None;
    }
    let body = parse_numeric_key(code.get(..dash)?)?;
    if loinc_luhn_u64(body) != (cd_ch - b'0') {
        return None;
    }
    Some(body)
}

/// Reconstruct a LOINC code string `"{body}-{luhn}"` into `dst`, returning bytes written.
pub fn format_loinc_code(body: u64, dst: &mut [u8]) -> usize {
    let n = format_u64_into(body, dst);
    let cd = loinc_luhn_u64(body);
    set_u8(dst, n, b'-');
    set_u8(dst, n + 1, b'0' + cd);
    n + 2
}
