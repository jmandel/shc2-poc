//! Shared arena memory & Gregorian calendar re-exports from `shc2-codec-kit`,
//! plus CGM-specific integer math and ISO 8601 / FHIR R4 date/time helpers.

pub use shc2_codec_kit::date::{civil_from_days, days_from_civil, days_in_month, is_leap_year};
pub use shc2_codec_kit::fhir_bundle::is_valid_fhir_id;
pub use shc2_codec_kit::mem::{
    alloc, at, fail, is_valid_utf8, limit, malformed, put, unsupported, Av, Buf, Decimal, Mem, Out,
    Pod, St, StrRef, E, R,
};

#[inline(always)]
pub fn bitlen_u64(v: u64) -> u32 {
    if v == 0 {
        0
    } else {
        64 - v.leading_zeros()
    }
}

/// Exact integer floor(sqrt(n)) for any u128 using shift-and-subtract (zero divisions).
pub fn isqrt_u128(n: u128) -> u64 {
    let mut x = n;
    let mut res: u128 = 0;
    let mut bit: u128 = 1u128 << 126;
    while bit > x {
        bit >>= 2;
    }
    while bit != 0 {
        let t = res + bit;
        if x >= t {
            x -= t;
            res = (res >> 1) + bit;
        } else {
            res >>= 1;
        }
        bit >>= 2;
    }
    res as u64
}

/// Formats a fixed-point tenths integer (e.g. 1049 -> "104.9", 0 -> "0.0").
pub fn write_tenths<M: Mem>(b: &mut Buf, m: &mut M, v: u64) -> R<()> {
    b.u(m, v / 10)?;
    b.byte(m, b'.')?;
    b.byte(m, b'0' + (v % 10) as u8)
}

// --- ISO 8601 / FHIR R4 date/time helpers ---

pub const DAYS_1900_TO_1970: i64 = 25_567;
pub const MAX_DAYS_FROM_1900: u32 = 73_048; // 2099-12-31
pub const MAX_MINUTE_1970: u32 = 68_374_079; // 2099-12-31T23:59
pub const MAX_SECOND_1970: u32 = 4_102_444_799; // 2099-12-31T23:59:59

fn dig(b: u8) -> Option<u32> {
    if b.is_ascii_digit() {
        Some((b - b'0') as u32)
    } else {
        None
    }
}

fn dec2(s: &[u8], i: usize) -> Option<u32> {
    let a = dig(*s.get(i)?)?;
    let b = dig(*s.get(i + 1)?)?;
    Some(a * 10 + b)
}

fn dec4(s: &[u8], i: usize) -> Option<u32> {
    let a = dec2(s, i)?;
    let b = dec2(s, i + 2)?;
    Some(a * 100 + b)
}

/// Parse ±HH:MM into signed minutes (-720..=+840). Rejects -00:00.
pub fn parse_utc_offset(s: &[u8]) -> Option<i16> {
    if s.len() != 6 || at(s, 3) != b':' {
        return None;
    }
    let sign = match at(s, 0) {
        b'+' => 1i16,
        b'-' => -1i16,
        _ => return None,
    };
    let hh = dec2(s, 1)? as i16;
    let mm = dec2(s, 4)? as i16;
    if mm >= 60 {
        return None;
    }
    let total = sign * (hh * 60 + mm);
    if total == 0 && sign < 0 {
        return None;
    }
    if total < -720 || total > 840 {
        return None;
    }
    Some(total)
}

pub fn fmt_utc_offset(off_min: i16, out: &mut [u8; 6]) {
    let (sign, abs) = if off_min < 0 {
        (b'-', (-off_min) as u16)
    } else {
        (b'+', off_min as u16)
    };
    let hh = abs / 60;
    let mm = abs % 60;
    put(out, 0, sign);
    put(out, 1, b'0' + (hh / 10) as u8);
    put(out, 2, b'0' + (hh % 10) as u8);
    put(out, 3, b':');
    put(out, 4, b'0' + (mm / 10) as u8);
    put(out, 5, b'0' + (mm % 10) as u8);
}

/// Parse YYYY-MM-DD (1900..=2099) into days since 1900-01-01.
pub fn parse_birth_date(s: &[u8]) -> Option<u32> {
    if s.len() != 10 || at(s, 4) != b'-' || at(s, 7) != b'-' {
        return None;
    }
    let y = dec4(s, 0)?;
    let m = dec2(s, 5)?;
    let d = dec2(s, 8)?;
    if y < 1900 || y > 2099 || m < 1 || m > 12 || d < 1 || d > days_in_month(y, m) {
        return None;
    }
    let days70 = days_from_civil(y as i32, m, d);
    Some((days70 + DAYS_1900_TO_1970) as u32)
}

pub fn fmt_birth_date(days_from_1900: u32, out: &mut [u8; 10]) {
    let (y, m, d) = civil_from_days((days_from_1900 as i64) - DAYS_1900_TO_1970);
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

/// Validate a FHIR R4 `instant`: `YYYY-MM-DDTHH:MM:SS(.d+)?(Z|[+-]HH:MM)` (<= 64 bytes).
pub fn is_valid_fhir_instant(s: &[u8]) -> bool {
    if s.len() < 20 || s.len() > 64 {
        return false;
    }
    if at(s, 4) != b'-'
        || at(s, 7) != b'-'
        || at(s, 10) != b'T'
        || at(s, 13) != b':'
        || at(s, 16) != b':'
    {
        return false;
    }
    let (y, m, d, hh, mi, ss) = match (
        dec4(s, 0),
        dec2(s, 5),
        dec2(s, 8),
        dec2(s, 11),
        dec2(s, 14),
        dec2(s, 17),
    ) {
        (Some(y), Some(m), Some(d), Some(hh), Some(mi), Some(ss)) => (y, m, d, hh, mi, ss),
        _ => return false,
    };
    if y < 1900 || y > 2099 || m < 1 || m > 12 || d < 1 || d > days_in_month(y, m) {
        return false;
    }
    if hh > 23 || mi > 59 || ss > 59 {
        return false;
    }
    let mut i = 19usize;
    if s.get(i) == Some(&b'.') {
        i += 1;
        let mut frac = 0usize;
        while let Some(&b) = s.get(i) {
            if b.is_ascii_digit() {
                frac += 1;
                i += 1;
            } else {
                break;
            }
        }
        if frac == 0 {
            return false;
        }
    }
    match s.get(i..) {
        Some(b"Z") => true,
        Some(off) if off.len() == 6 && at(off, 3) == b':' => {
            let sign = at(off, 0);
            if sign != b'+' && sign != b'-' {
                return false;
            }
            let (oh, om) = match (dec2(off, 1), dec2(off, 4)) {
                (Some(oh), Some(om)) => (oh, om),
                _ => return false,
            };
            if om >= 60 {
                return false;
            }
            let total = oh * 60 + om;
            total <= 840
        }
        _ => false,
    }
}

/// Normalize an optional `Bundle.timestamp` input (`YYYY-MM-DD` -> `YYYY-MM-DDT00:00:00Z`,
/// or an already valid FHIR R4 `instant`) into an arena-allocated canonical `instant`.
pub fn normalize_fhir_timestamp<M: Mem>(mem: &mut M, s: &[u8]) -> R<&'static [u8]> {
    if s.len() == 10 && parse_birth_date(s).is_some() {
        let mut b = Buf::new(mem, 20)?;
        b.s(mem, s)?;
        b.s(mem, b"T00:00:00Z")?;
        return Ok(b.into_slice());
    }
    if !is_valid_fhir_instant(s) {
        return Err(malformed("invalid timestamp (expected FHIR instant or YYYY-MM-DD)"));
    }
    let dst = alloc::<M, u8>(mem, s.len())?;
    for (d, &byte) in dst.iter_mut().zip(s.iter()) {
        *d = byte;
    }
    Ok(dst)
}

/// Parse local ISO timestamp into local ticks since 1970-01-01.
/// - `second_prec == true`: requires `YYYY-MM-DDTHH:MM:SS±HH:MM` (25 bytes).
/// - `second_prec == false`: accepts `YYYY-MM-DDTHH:MM±HH:MM` (22 bytes) or
///   `YYYY-MM-DDTHH:MM:00±HH:MM` (25 bytes with exact `:00` seconds).
pub fn parse_local_ts(s: &[u8], second_prec: bool, expected_offset: i16) -> Option<u32> {
    let has_seconds = match (second_prec, s.len()) {
        (true, 25) => true,
        (false, 22) => false,
        (false, 25) => true,
        _ => return None,
    };
    if at(s, 4) != b'-' || at(s, 7) != b'-' || at(s, 10) != b'T' || at(s, 13) != b':' {
        return None;
    }
    let y = dec4(s, 0)?;
    let m = dec2(s, 5)?;
    let d = dec2(s, 8)?;
    let hh = dec2(s, 11)?;
    let mi = dec2(s, 14)?;
    if y < 1970 || y > 2099 || m < 1 || m > 12 || d < 1 || d > days_in_month(y, m) {
        return None;
    }
    if hh > 23 || mi > 59 {
        return None;
    }
    let (ss, off_slice) = if has_seconds {
        if at(s, 16) != b':' {
            return None;
        }
        let ss = dec2(s, 17)?;
        if ss > 59 {
            return None;
        }
        if !second_prec && ss != 0 {
            return None;
        }
        (ss, s.get(19..25)?)
    } else {
        (0, s.get(16..22)?)
    };
    let off = parse_utc_offset(off_slice)?;
    if off != expected_offset {
        return None;
    }
    let days = days_from_civil(y as i32, m, d) as u64;
    if second_prec {
        let secs = days * 86_400 + (hh as u64) * 3600 + (mi as u64) * 60 + (ss as u64);
        if secs > MAX_SECOND_1970 as u64 {
            return None;
        }
        Some(secs as u32)
    } else {
        let mins = days * 1440 + (hh as u64) * 60 + (mi as u64);
        if mins > MAX_MINUTE_1970 as u64 {
            return None;
        }
        Some(mins as u32)
    }
}

/// Parse a strict FHIR R4 `dateTime` with explicit seconds and UTC offset:
/// `YYYY-MM-DDTHH:MM:SSZ` (20 bytes) or `YYYY-MM-DDTHH:MM:SS±HH:MM` (25 bytes).
/// Returns `(local_seconds_since_1970, second_0_59, utc_offset_min)`.
pub fn parse_fhir_datetime_secs(s: &[u8]) -> Option<(u32, u8, i16)> {
    let off = match s.len() {
        20 => {
            if at(s, 19) != b'Z' {
                return None;
            }
            0i16
        }
        25 => parse_utc_offset(s.get(19..25)?)?,
        _ => return None,
    };
    if at(s, 4) != b'-'
        || at(s, 7) != b'-'
        || at(s, 10) != b'T'
        || at(s, 13) != b':'
        || at(s, 16) != b':'
    {
        return None;
    }
    let y = dec4(s, 0)?;
    let m = dec2(s, 5)?;
    let d = dec2(s, 8)?;
    let hh = dec2(s, 11)?;
    let mi = dec2(s, 14)?;
    let ss = dec2(s, 17)?;
    if y < 1970 || y > 2099 || m < 1 || m > 12 || d < 1 || d > days_in_month(y, m) {
        return None;
    }
    if hh > 23 || mi > 59 || ss > 59 {
        return None;
    }
    let days = days_from_civil(y as i32, m, d) as u64;
    let secs = days * 86_400 + (hh as u64) * 3600 + (mi as u64) * 60 + (ss as u64);
    if secs > MAX_SECOND_1970 as u64 {
        return None;
    }
    Some((secs as u32, ss as u8, off))
}

/// Deterministically infer `nominal_interval_min` (`1..=60`) as the mode of consecutive
/// reading intervals in minutes (ignoring gap deltas `> 60` min unless all deltas exceed 60 min;
/// ties break to the smaller minute value; single-reading traces default to `5`).
pub fn infer_nominal_interval_min(times: &Av<u32>, second_prec: bool) -> u8 {
    if times.n < 2 {
        return 5;
    }
    let mut counts = [0u32; 61];
    for i in 1..times.n {
        let dt = times.get(i).saturating_sub(times.get(i - 1));
        let mins = if second_prec {
            dt.saturating_add(30) / 60
        } else {
            dt
        };
        if mins == 0 {
            let c = at(&counts, 1).saturating_add(1);
            put(&mut counts, 1, c);
        } else if mins <= 60 {
            let idx = mins as usize;
            let c = at(&counts, idx).saturating_add(1);
            put(&mut counts, idx, c);
        }
    }
    let mut best_m = 0u8;
    let mut best_c = 0u32;
    for m in 1..=60usize {
        let c = at(&counts, m);
        if c > best_c {
            best_c = c;
            best_m = m as u8;
        }
    }
    if best_c == 0 {
        60
    } else {
        best_m
    }
}

/// Format local ticks since 1970-01-01 into valid FHIR R4 `dateTime` (`YYYY-MM-DDTHH:MM:SS±HH:MM`, 25 bytes).
/// In minute precision (`!second_prec`), seconds are always emitted explicitly as `:00`.
pub fn fmt_local_ts(tick: u32, second_prec: bool, off_min: i16, out: &mut [u8; 25]) -> usize {
    let (days, hh, mi, ss) = if second_prec {
        let days = (tick / 86_400) as i64;
        let rem = tick % 86_400;
        (days, rem / 3600, (rem % 3600) / 60, rem % 60)
    } else {
        let days = (tick / 1440) as i64;
        let rem = tick % 1440;
        (days, rem / 60, rem % 60, 0)
    };
    let (y, m, d) = civil_from_days(days);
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
    put(out, 10, b'T');
    put(out, 11, b'0' + (hh / 10) as u8);
    put(out, 12, b'0' + (hh % 10) as u8);
    put(out, 13, b':');
    put(out, 14, b'0' + (mi / 10) as u8);
    put(out, 15, b'0' + (mi % 10) as u8);
    put(out, 16, b':');
    put(out, 17, b'0' + (ss / 10) as u8);
    put(out, 18, b'0' + (ss % 10) as u8);
    let mut off_buf = [0u8; 6];
    fmt_utc_offset(off_min, &mut off_buf);
    for k in 0..6 {
        put(out, 19 + k, at(&off_buf, k));
    }
    25
}

/// Validate a human-readable UTF-8 string (1..=max_len bytes, valid UTF-8, no ASCII control chars).
pub fn valid_text(s: &[u8], max_len: usize) -> bool {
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

pub const MAX_SAFE_INT: u64 = (1u64 << 53) - 1;
