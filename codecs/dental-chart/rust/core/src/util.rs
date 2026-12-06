//! Shared arena memory re-exports from `shc2-codec-kit` plus text & Gregorian date utilities.

pub use shc2_codec_kit::date::{civil_from_days, days_from_civil, days_in_month};
pub use shc2_codec_kit::mem::{
    alloc, at, fail, is_valid_utf8, limit, malformed, put, unsupported, Av, Buf, E, Mem, Out, Pod,
    R, St, StrRef,
};

/// Formats `tenths` as a decimal with 1 fractional digit (e.g., 24 -> "2.4", 0 -> "0.0").
pub fn write_tenths<M: Mem>(b: &mut Buf, m: &mut M, tenths: u64) {
    b.wu(m, tenths / 10);
    b.wb(m, b'.');
    b.wb(m, b'0' + (tenths % 10) as u8);
}

/// Validates that `s` is valid UTF-8 and contains no NUL or unescaped control chars (< 0x20 except \t/\n/\r) or 0x7F.
pub fn is_valid_text(s: &[u8]) -> bool {
    if !is_valid_utf8(s) {
        return false;
    }
    for &b in s {
        if (b < 0x20 && b != b'\t' && b != b'\n' && b != b'\r') || b == 0x7F {
            return false;
        }
    }
    true
}

/// Strict clinical text validation (no control chars `< 0x20` or `0x7F`).
pub fn is_valid_strict_text(s: &[u8], max_len: usize) -> bool {
    if s.is_empty() || s.len() > max_len || !is_valid_utf8(s) {
        return false;
    }
    for &b in s {
        if b < 0x20 || b == 0x7F {
            return false;
        }
    }
    true
}

// --- Proleptic Gregorian civil calendar bounds ---

pub const EPOCH1900: i64 = -25567; // days from 1970-01-01 to 1900-01-01
pub const EPOCH2000: i64 = 10957; // days from 1970-01-01 to 2000-01-01
pub const DAYS_1900_TO_2099: u32 = 73049; // 2099-12-31 - 1900-01-01
pub const DAYS_2000_TO_2099: u32 = 36524; // 2099-12-31 - 2000-01-01

pub fn parse_u32_ascii(s: &[u8]) -> Option<u32> {
    if s.is_empty() {
        return None;
    }
    let mut v = 0u32;
    for &b in s {
        if !b.is_ascii_digit() {
            return None;
        }
        v = v.checked_mul(10)?.checked_add((b - b'0') as u32)?;
    }
    Some(v)
}

pub fn parse_iso_date(s: &[u8]) -> Option<(i32, u32, u32)> {
    if s.len() != 10 || at(s, 4) != b'-' || at(s, 7) != b'-' {
        return None;
    }
    let y = parse_u32_ascii(s.get(0..4)?)? as i32;
    let m = parse_u32_ascii(s.get(5..7)?)?;
    let d = parse_u32_ascii(s.get(8..10)?)?;
    if !(1..=12).contains(&m) || d < 1 || d > days_in_month(y as u32, m) {
        return None;
    }
    Some((y, m, d))
}

pub fn parse_date_since(s: &[u8], min_y: i32, max_y: i32, epoch: i64) -> Option<u32> {
    let (y, m, d) = parse_iso_date(s)?;
    if y < min_y || y > max_y {
        return None;
    }
    Some((days_from_civil(y, m, d) - epoch) as u32)
}

pub fn fmt_date_since(days: u32, epoch: i64, out: &mut [u8; 10]) {
    let (y, m, d) = civil_from_days(days as i64 + epoch);
    let y = y as u32;
    put(out, 0, b'0' + ((y / 1000) % 10) as u8);
    put(out, 1, b'0' + ((y / 100) % 10) as u8);
    put(out, 2, b'0' + ((y / 10) % 10) as u8);
    put(out, 3, b'0' + (y % 10) as u8);
    put(out, 4, b'-');
    put(out, 5, b'0' + (m / 10) as u8);
    put(out, 6, b'0' + (m % 10) as u8);
    put(out, 7, b'-');
    put(out, 8, b'0' + (d / 10) as u8);
    put(out, 9, b'0' + (d % 10) as u8);
}
