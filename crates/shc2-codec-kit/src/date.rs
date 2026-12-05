//! Pure-integer Gregorian civil calendar math and compact FHIR partial date / timestamp helpers.

use crate::bits::{BitReader, BitWriter};
use crate::mem::*;

pub const fn is_leap_year(y: i32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

pub const fn days_in_month(y: u32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(y as i32) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Howard Hinnant's integer algorithm: days since Unix epoch (1970-01-01).
pub const fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let y = (y as i64) - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = m as u64;
    let d = d as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

/// Inverse of `days_from_civil`: `(year, month 1..=12, day 1..=31)`.
pub const fn civil_from_days(z: i64) -> (i32, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let y = y + if m <= 2 { 1 } else { 0 };
    (y as i32, m, d)
}

/// Compact representation of a FHIR date/dateTime (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or raw string).
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub struct CompactDate {
    /// 0 = empty/none, 1 = YYYY, 2 = YYYY-MM, 3 = YYYY-MM-DD, 4 = raw StrRef (e.g. timestamp)
    pub kind: u8,
    pub year_off: u8, // year - 1900 (0..=255 -> 1900..=2155)
    pub month: u8,    // 1..=12
    pub day: u8,      // 1..=31
    pub raw: StrRef,
}
impl Pod for CompactDate {}

fn parse_u32_fixed(s: &[u8]) -> Option<u32> {
    let mut v = 0u32;
    for &c in s {
        if c < b'0' || c > b'9' {
            return None;
        }
        v = v.checked_mul(10)?.checked_add((c - b'0') as u32)?;
    }
    Some(v)
}

pub fn parse_compact_date<M: Mem>(m: &mut M, pool: &mut Buf, s: &[u8]) -> R<CompactDate> {
    if s.is_empty() {
        return Err(malformed("empty date"));
    }
    if s.len() == 4 {
        if let Some(y) = parse_u32_fixed(s) {
            if (1900..=2155).contains(&y) {
                return Ok(CompactDate {
                    kind: 1,
                    year_off: (y - 1900) as u8,
                    month: 0,
                    day: 0,
                    raw: StrRef::EMPTY,
                });
            }
        }
    } else if s.len() == 7 && at(s, 4) == b'-' {
        if let (Some(y), Some(mo)) = (
            s.get(0..4).and_then(parse_u32_fixed),
            s.get(5..7).and_then(parse_u32_fixed),
        ) {
            if (1900..=2155).contains(&y) && (1..=12).contains(&mo) {
                return Ok(CompactDate {
                    kind: 2,
                    year_off: (y - 1900) as u8,
                    month: mo as u8,
                    day: 0,
                    raw: StrRef::EMPTY,
                });
            }
        }
    } else if s.len() == 10 && at(s, 4) == b'-' && at(s, 7) == b'-' {
        if let (Some(y), Some(mo), Some(d)) = (
            s.get(0..4).and_then(parse_u32_fixed),
            s.get(5..7).and_then(parse_u32_fixed),
            s.get(8..10).and_then(parse_u32_fixed),
        ) {
            if (1900..=2155).contains(&y)
                && (1..=12).contains(&mo)
                && d >= 1
                && d <= days_in_month(y, mo)
            {
                return Ok(CompactDate {
                    kind: 3,
                    year_off: (y - 1900) as u8,
                    month: mo as u8,
                    day: d as u8,
                    raw: StrRef::EMPTY,
                });
            }
        }
    }
    if s.len() < 4 || s.get(0..4).and_then(parse_u32_fixed).is_none() || s.len() > 64 {
        return Err(malformed("invalid FHIR date"));
    }
    let raw = pool.push_str(m, s)?;
    Ok(CompactDate { kind: 4, year_off: 0, month: 0, day: 0, raw })
}

pub fn write_compact_date<M: Mem>(m: &mut M, out: &mut Buf, pool: &Buf, d: CompactDate) -> R<()> {
    match d.kind {
        1 => out.u_pad4(m, 1900 + d.year_off as u32),
        2 => {
            out.u_pad4(m, 1900 + d.year_off as u32)?;
            out.byte(m, b'-')?;
            out.u_pad2(m, d.month as u32)
        }
        3 => {
            out.u_pad4(m, 1900 + d.year_off as u32)?;
            out.byte(m, b'-')?;
            out.u_pad2(m, d.month as u32)?;
            out.byte(m, b'-')?;
            out.u_pad2(m, d.day as u32)
        }
        4 => out.s(m, pool.slice_ref(d.raw)),
        _ => Err(malformed("empty date")),
    }
}

pub fn write_bundle_timestamp<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    pool: &Buf,
    d: CompactDate,
) -> R<()> {
    match d.kind {
        1 => {
            out.u_pad4(m, 1900 + d.year_off as u32)?;
            out.s(m, b"-01-01T00:00:00Z")
        }
        2 => {
            out.u_pad4(m, 1900 + d.year_off as u32)?;
            out.byte(m, b'-')?;
            out.u_pad2(m, d.month as u32)?;
            out.s(m, b"-01T00:00:00Z")
        }
        3 => {
            out.u_pad4(m, 1900 + d.year_off as u32)?;
            out.byte(m, b'-')?;
            out.u_pad2(m, d.month as u32)?;
            out.byte(m, b'-')?;
            out.u_pad2(m, d.day as u32)?;
            out.s(m, b"T00:00:00Z")
        }
        4 => {
            let s = pool.slice_ref(d.raw);
            out.s(m, s)?;
            if !s.contains(&b'T') {
                out.s(m, b"T00:00:00Z")?;
            }
            Ok(())
        }
        _ => out.s(m, b"2000-01-01T00:00:00Z"),
    }
}

pub fn eq_date(pool: &Buf, a: CompactDate, b: CompactDate) -> bool {
    if a.kind != b.kind {
        return false;
    }
    match a.kind {
        0 => true,
        1 => a.year_off == b.year_off,
        2 => a.year_off == b.year_off && a.month == b.month,
        3 => a.year_off == b.year_off && a.month == b.month && a.day == b.day,
        4 => pool.slice_ref(a.raw) == pool.slice_ref(b.raw),
        _ => false,
    }
}

/// Bit-pack a `CompactDate` (2-bit kind + minimal date fields).
pub fn encode_compact_date(w: &mut BitWriter, pool: &Buf, d: CompactDate) -> R<()> {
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
            w.write_bytes(pool.slice_ref(d.raw))
        }
        _ => Err(malformed("missing required date")),
    }
}

/// Unpack a `CompactDate` from a `BitReader` with strict calendar validation.
pub fn decode_compact_date<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    pool: &mut Buf,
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
            let raw = r.read_str(m, pool, 64)?;
            let s = pool.slice_ref(raw);
            if s.len() < 4 || s.get(0..4).and_then(parse_u32_fixed).is_none() {
                return Err(malformed("invalid raw date"));
            }
            Ok(CompactDate { kind: 4, year_off: 0, month: 0, day: 0, raw })
        }
    }
}
