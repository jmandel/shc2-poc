//! Typed FHIR leaf codecs: L2 binary UUID dedup, L3 Reference.display back-refs,
//! binary delta dates & columnar ISO timestamps, exact fixed-point decimals, and lossless Base64.

use alloc::string::String;
use alloc::vec::Vec;

use crate::error::{EngineError, Result, MAX_OUTPUT_BYTES};
use crate::io::{ByteReader, ByteWriter};
use crate::json::{is_valid_json_number, JsonValue};
use crate::predictors::push_u64;

// Days from 1970-01-01 to 2000-01-01
const EPOCH_2000_DAYS: i64 = 10_957;
// Seconds from 1970-01-01T00:00:00Z to 2020-01-01T00:00:00Z
const EPOCH_2020_SEC: i64 = 1_577_836_800;

// ---------------------------------------------------------------------------
// Calendar Math (Howard Hinnant's exact civil-from-days / days-from-civil)
// ---------------------------------------------------------------------------

#[inline]
pub fn days_from_civil(y: i64, m: u32, d: u32) -> Option<i64> {
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = (y - era * 400) as u64;
    let mp = if m > 2 { m - 3 } else { m + 9 } as u64;
    let doy = (153 * mp + 2) / 5 + (d as u64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + (doe as i64) - 719_468;
    // Verify round-trip (catches Feb 30, Apr 31, etc.)
    let (ry, rm, rd) = civil_from_days(days);
    if ry == y + if m <= 2 { 1 } else { 0 } && rm == m && rd == d {
        Some(days)
    } else {
        None
    }
}

#[inline]
pub fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = z.div_euclid(146_097);
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    (y + if m <= 2 { 1 } else { 0 }, m, d)
}

#[inline]
fn parse_digits(b: &[u8]) -> Option<u32> {
    if b.is_empty() || b.len() > 9 {
        return None;
    }
    let mut acc = 0u32;
    for &c in b {
        if !c.is_ascii_digit() {
            return None;
        }
        acc = acc * 10 + u32::from(c - b'0');
    }
    Some(acc)
}

#[inline]
fn push_pad2(out: &mut String, v: u32) {
    out.push((b'0' + ((v / 10) % 10) as u8) as char);
    out.push((b'0' + (v % 10) as u8) as char);
}

#[inline]
fn push_pad4(out: &mut String, v: i64) {
    if !(0..=9999).contains(&v) {
        push_u64(out, v.unsigned_abs());
        return;
    }
    let u = v as u32;
    out.push((b'0' + ((u / 1000) % 10) as u8) as char);
    out.push((b'0' + ((u / 100) % 10) as u8) as char);
    out.push((b'0' + ((u / 10) % 10) as u8) as char);
    out.push((b'0' + (u % 10) as u8) as char);
}

#[inline]
fn push_pad_n(out: &mut String, v: u64, width: usize) {
    let mut buf = [b'0'; 16];
    let w = width.min(16);
    let mut rem = v;
    for i in (0..w).rev() {
        buf[i] = b'0' + ((rem % 10) as u8);
        rem /= 10;
    }
    for &c in &buf[..w] {
        out.push(c as char);
    }
}

// ---------------------------------------------------------------------------
// Binary Delta Dates (`date`, `dateTime`, `instant`, `time`)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default)]
pub struct DateDeltaState {
    pub prev_day: i64,
    pub prev_sec: i64,
}

fn encode_tz(tz: &str) -> (u8, Option<&str>) {
    if tz.is_empty() {
        return (0, None);
    }
    if tz == "Z" {
        return (1, None);
    }
    let b = tz.as_bytes();
    if b.len() == 6 && (b[0] == b'+' || b[0] == b'-') && b[3] == b':' {
        if let (Some(hh), Some(mm)) = (parse_digits(&b[1..3]), parse_digits(&b[4..6])) {
            if mm < 60 && mm % 15 == 0 && hh <= 14 && tz != "-00:00" {
                let sign: i32 = if b[0] == b'-' { -1 } else { 1 };
                let total_q = sign * ((hh as i32) * 4 + (mm as i32) / 15);
                return ((2 + (total_q + 60)) as u8, None);
            }
        }
    }
    (200, Some(tz))
}

fn decode_tz(code: u8, r_text: &mut ByteReader<'_>) -> Result<String> {
    if code == 0 {
        return Ok(String::new());
    }
    if code == 1 {
        return Ok(String::from("Z"));
    }
    if code == 200 {
        return r_text.qstr();
    }
    if code < 2 || code > 122 {
        return Err(EngineError::Malformed("invalid timezone code"));
    }
    let total_q = (code as i32) - 2 - 60;
    let abs_q = total_q.unsigned_abs();
    let mut s = String::with_capacity(6);
    s.push(if total_q < 0 { '-' } else { '+' });
    push_pad2(&mut s, abs_q / 4);
    s.push(':');
    push_pad2(&mut s, (abs_q % 4) * 15);
    Ok(s)
}

pub fn encode_date(
    s: &str,
    w_dates: &mut ByteWriter,
    w_text: &mut ByteWriter,
    state: &mut DateDeltaState,
) {
    let b = s.as_bytes();
    // YYYY
    if b.len() == 4 {
        if let Some(y) = parse_digits(b) {
            w_dates.u8(1);
            w_dates.svar((y as i64) - 2000);
            return;
        }
    }
    // YYYY-MM
    if b.len() == 7 && b[4] == b'-' {
        if let (Some(y), Some(mo)) = (parse_digits(&b[0..4]), parse_digits(&b[5..7])) {
            if (1..=12).contains(&mo) {
                w_dates.u8(2);
                w_dates.svar(((y as i64) - 2000) * 12 + ((mo - 1) as i64));
                return;
            }
        }
    }
    // YYYY-MM-DD
    if b.len() == 10 && b[4] == b'-' && b[7] == b'-' {
        if let (Some(y), Some(mo), Some(d)) = (
            parse_digits(&b[0..4]),
            parse_digits(&b[5..7]),
            parse_digits(&b[8..10]),
        ) {
            if let Some(days) = days_from_civil(y as i64, mo, d) {
                let rel = days - EPOCH_2000_DAYS;
                w_dates.u8(3);
                w_dates.svar(rel - state.prev_day);
                state.prev_day = rel;
                return;
            }
        }
    }
    // YYYY-MM-DDTHH:MM:SS(.frac)?(Z|[+-]HH:MM)?
    if b.len() >= 19
        && b[4] == b'-'
        && b[7] == b'-'
        && b[10] == b'T'
        && b[13] == b':'
        && b[16] == b':'
    {
        if let (Some(y), Some(mo), Some(d), Some(hh), Some(mi), Some(ss)) = (
            parse_digits(&b[0..4]),
            parse_digits(&b[5..7]),
            parse_digits(&b[8..10]),
            parse_digits(&b[11..13]),
            parse_digits(&b[14..16]),
            parse_digits(&b[17..19]),
        ) {
            if hh <= 23 && mi <= 59 && ss <= 59 {
                if let Some(days) = days_from_civil(y as i64, mo, d) {
                    let mut p = 19usize;
                    let mut frac: Option<&[u8]> = None;
                    if p < b.len() && b[p] == b'.' {
                        p += 1;
                        let fs = p;
                        while p < b.len() && b[p].is_ascii_digit() {
                            p += 1;
                        }
                        if p > fs && p - fs <= 9 {
                            frac = Some(&b[fs..p]);
                        } else {
                            // Fall through to literal
                            w_dates.u8(0);
                            w_text.qstr(s);
                            return;
                        }
                    }
                    let tz = &s[p..];
                    let tz_valid = tz.is_empty()
                        || tz == "Z"
                        || (tz.len() == 6
                            && (tz.as_bytes()[0] == b'+' || tz.as_bytes()[0] == b'-')
                            && tz.as_bytes()[3] == b':'
                            && parse_digits(&tz.as_bytes()[1..3]).is_some()
                            && parse_digits(&tz.as_bytes()[4..6]).is_some());
                    if tz_valid {
                        let sec = days * 86_400
                            + (hh as i64) * 3600
                            + (mi as i64) * 60
                            + (ss as i64)
                            - EPOCH_2020_SEC;
                        let delta = sec - state.prev_sec;
                        state.prev_sec = sec;
                        let (tz_code, custom_tz) = encode_tz(tz);
                        if let Some(f) = frac {
                            if let Some(fv) = parse_digits(f) {
                                w_dates.u8(5);
                                w_dates.u8(tz_code);
                                w_dates.u8(f.len() as u8);
                                w_dates.svar(delta);
                                w_dates.uvar(fv as u64);
                                if let Some(ctz) = custom_tz {
                                    w_text.qstr(ctz);
                                }
                                return;
                            }
                        } else {
                            w_dates.u8(4);
                            w_dates.u8(tz_code);
                            w_dates.svar(delta);
                            if let Some(ctz) = custom_tz {
                                w_text.qstr(ctz);
                            }
                            return;
                        }
                    }
                }
            }
        }
    }
    // HH:MM:SS(.frac)?
    if b.len() >= 8 && b[2] == b':' && b[5] == b':' {
        if let (Some(hh), Some(mi), Some(ss)) = (
            parse_digits(&b[0..2]),
            parse_digits(&b[3..5]),
            parse_digits(&b[6..8]),
        ) {
            if hh <= 23 && mi <= 59 && ss <= 59 {
                let sod = (hh as u64) * 3600 + (mi as u64) * 60 + (ss as u64);
                if b.len() == 8 {
                    w_dates.u8(6);
                    w_dates.uvar(sod);
                    return;
                } else if b[8] == b'.' && b.len() > 9 && b.len() <= 18 {
                    if let Some(fv) = parse_digits(&b[9..]) {
                        w_dates.u8(7);
                        w_dates.u8((b.len() - 9) as u8);
                        w_dates.uvar(sod);
                        w_dates.uvar(fv as u64);
                        return;
                    }
                }
            }
        }
    }
    w_dates.u8(0);
    w_text.qstr(s);
}

pub fn decode_date(
    r_dates: &mut ByteReader<'_>,
    r_text: &mut ByteReader<'_>,
    state: &mut DateDeltaState,
) -> Result<String> {
    let tag = r_dates.u8()?;
    match tag {
        0 => r_text.qstr(),
        1 => {
            let y = 2000i64.wrapping_add(r_dates.svar()?);
            let mut s = String::with_capacity(4);
            push_pad4(&mut s, y);
            Ok(s)
        }
        2 => {
            let m_total = r_dates.svar()?;
            let y = 2000 + m_total.div_euclid(12);
            let mo = (m_total.rem_euclid(12) + 1) as u32;
            let mut s = String::with_capacity(7);
            push_pad4(&mut s, y);
            s.push('-');
            push_pad2(&mut s, mo);
            Ok(s)
        }
        3 => {
            let d = r_dates.svar()?;
            let rel = state.prev_day.wrapping_add(d);
            state.prev_day = rel;
            let (y, mo, day) = civil_from_days(rel.wrapping_add(EPOCH_2000_DAYS));
            let mut s = String::with_capacity(10);
            push_pad4(&mut s, y);
            s.push('-');
            push_pad2(&mut s, mo);
            s.push('-');
            push_pad2(&mut s, day);
            Ok(s)
        }
        4 => {
            let tz_code = r_dates.u8()?;
            let delta = r_dates.svar()?;
            let sec = state.prev_sec.wrapping_add(delta);
            state.prev_sec = sec;
            let tz = decode_tz(tz_code, r_text)?;
            let unix = sec.wrapping_add(EPOCH_2020_SEC);
            let days = unix.div_euclid(86_400);
            let rem = unix.rem_euclid(86_400) as u32;
            let (y, mo, day) = civil_from_days(days);
            let mut s = String::with_capacity(19 + tz.len());
            push_pad4(&mut s, y);
            s.push('-');
            push_pad2(&mut s, mo);
            s.push('-');
            push_pad2(&mut s, day);
            s.push('T');
            push_pad2(&mut s, rem / 3600);
            s.push(':');
            push_pad2(&mut s, (rem % 3600) / 60);
            s.push(':');
            push_pad2(&mut s, rem % 60);
            s.push_str(&tz);
            Ok(s)
        }
        5 => {
            let tz_code = r_dates.u8()?;
            let frac_len = r_dates.u8()? as usize;
            if frac_len == 0 || frac_len > 9 {
                return Err(EngineError::Malformed("invalid date frac_len"));
            }
            let delta = r_dates.svar()?;
            let frac_val = r_dates.uvar()?;
            let sec = state.prev_sec.wrapping_add(delta);
            state.prev_sec = sec;
            let tz = decode_tz(tz_code, r_text)?;
            let unix = sec.wrapping_add(EPOCH_2020_SEC);
            let days = unix.div_euclid(86_400);
            let rem = unix.rem_euclid(86_400) as u32;
            let (y, mo, day) = civil_from_days(days);
            let mut s = String::with_capacity(20 + frac_len + tz.len());
            push_pad4(&mut s, y);
            s.push('-');
            push_pad2(&mut s, mo);
            s.push('-');
            push_pad2(&mut s, day);
            s.push('T');
            push_pad2(&mut s, rem / 3600);
            s.push(':');
            push_pad2(&mut s, (rem % 3600) / 60);
            s.push(':');
            push_pad2(&mut s, rem % 60);
            s.push('.');
            push_pad_n(&mut s, frac_val, frac_len);
            s.push_str(&tz);
            Ok(s)
        }
        6 => {
            let sod = r_dates.uvar()?;
            if sod >= 86_400 {
                return Err(EngineError::Malformed("time second-of-day out of range"));
            }
            let r = sod as u32;
            let mut s = String::with_capacity(8);
            push_pad2(&mut s, r / 3600);
            s.push(':');
            push_pad2(&mut s, (r % 3600) / 60);
            s.push(':');
            push_pad2(&mut s, r % 60);
            Ok(s)
        }
        7 => {
            let frac_len = r_dates.u8()? as usize;
            if frac_len == 0 || frac_len > 9 {
                return Err(EngineError::Malformed("invalid time frac_len"));
            }
            let sod = r_dates.uvar()?;
            if sod >= 86_400 {
                return Err(EngineError::Malformed("time second-of-day out of range"));
            }
            let frac_val = r_dates.uvar()?;
            let r = sod as u32;
            let mut s = String::with_capacity(9 + frac_len);
            push_pad2(&mut s, r / 3600);
            s.push(':');
            push_pad2(&mut s, (r % 3600) / 60);
            s.push(':');
            push_pad2(&mut s, r % 60);
            s.push('.');
            push_pad_n(&mut s, frac_val, frac_len);
            Ok(s)
        }
        _ => Err(EngineError::Malformed("invalid date tag")),
    }
}

// ---------------------------------------------------------------------------
// Columnar ISO-8601 Timestamp Parsing (`try_parse_iso` / `format_iso`)
// ---------------------------------------------------------------------------

/// Format descriptor string + integer epoch (days for `D`, seconds for `S:...`, ms for `M:...`).
pub fn try_parse_iso(s: &str) -> Option<(String, i64)> {
    let b = s.as_bytes();
    if b.len() == 10 && b[4] == b'-' && b[7] == b'-' {
        let y = parse_digits(&b[0..4])? as i64;
        let mo = parse_digits(&b[5..7])?;
        let d = parse_digits(&b[8..10])?;
        let days = days_from_civil(y, mo, d)?;
        return Some((String::from("D"), days));
    }
    if b.len() >= 19
        && b[4] == b'-'
        && b[7] == b'-'
        && b[10] == b'T'
        && b[13] == b':'
        && b[16] == b':'
    {
        let y = parse_digits(&b[0..4])? as i64;
        let mo = parse_digits(&b[5..7])?;
        let d = parse_digits(&b[8..10])?;
        let hh = parse_digits(&b[11..13])?;
        let mi = parse_digits(&b[14..16])?;
        let ss = parse_digits(&b[17..19])?;
        if hh > 23 || mi > 59 || ss > 59 {
            return None;
        }
        let days = days_from_civil(y, mo, d)?;
        let sec = days * 86_400 + (hh as i64) * 3600 + (mi as i64) * 60 + (ss as i64);
        let rest = &s[19..];
        if rest.is_empty() || rest == "Z" || (rest.len() == 6 && (rest.starts_with('+') || rest.starts_with('-'))) {
            let mut fmt = String::with_capacity(2 + rest.len());
            fmt.push_str("S:");
            fmt.push_str(rest);
            if format_iso(&fmt, sec).as_deref() == Ok(s) {
                return Some((fmt, sec));
            }
        } else if let Some(after_dot) = rest.strip_prefix('.') {
            if after_dot.len() >= 3 && after_dot.as_bytes()[..3].iter().all(|c| c.is_ascii_digit()) {
                let ms = parse_digits(&after_dot.as_bytes()[..3])? as i64;
                let tz = &after_dot[3..];
                let epoch_ms = sec.checked_mul(1000)?.checked_add(ms)?;
                let mut fmt = String::with_capacity(2 + tz.len());
                fmt.push_str("M:");
                fmt.push_str(tz);
                if format_iso(&fmt, epoch_ms).as_deref() == Ok(s) {
                    return Some((fmt, epoch_ms));
                }
            }
        }
    }
    None
}

pub fn format_iso(fmt: &str, epoch: i64) -> Result<String> {
    if fmt == "D" {
        let (y, mo, day) = civil_from_days(epoch);
        let mut s = String::with_capacity(10);
        push_pad4(&mut s, y);
        s.push('-');
        push_pad2(&mut s, mo);
        s.push('-');
        push_pad2(&mut s, day);
        return Ok(s);
    }
    if let Some(tz) = fmt.strip_prefix("S:") {
        let days = epoch.div_euclid(86_400);
        let rem = epoch.rem_euclid(86_400) as u32;
        let (y, mo, day) = civil_from_days(days);
        let mut s = String::with_capacity(19 + tz.len());
        push_pad4(&mut s, y);
        s.push('-');
        push_pad2(&mut s, mo);
        s.push('-');
        push_pad2(&mut s, day);
        s.push('T');
        push_pad2(&mut s, rem / 3600);
        s.push(':');
        push_pad2(&mut s, (rem % 3600) / 60);
        s.push(':');
        push_pad2(&mut s, rem % 60);
        s.push_str(tz);
        return Ok(s);
    }
    if let Some(tz) = fmt.strip_prefix("M:") {
        let sec = epoch.div_euclid(1000);
        let ms = epoch.rem_euclid(1000) as u64;
        let days = sec.div_euclid(86_400);
        let rem = sec.rem_euclid(86_400) as u32;
        let (y, mo, day) = civil_from_days(days);
        let mut s = String::with_capacity(23 + tz.len());
        push_pad4(&mut s, y);
        s.push('-');
        push_pad2(&mut s, mo);
        s.push('-');
        push_pad2(&mut s, day);
        s.push('T');
        push_pad2(&mut s, rem / 3600);
        s.push(':');
        push_pad2(&mut s, (rem % 3600) / 60);
        s.push(':');
        push_pad2(&mut s, rem % 60);
        s.push('.');
        push_pad_n(&mut s, ms, 3);
        s.push_str(tz);
        return Ok(s);
    }
    Err(EngineError::Malformed("invalid columnar ISO format descriptor"))
}

// ---------------------------------------------------------------------------
// Exact Lossless Fixed-Point Decimal Codec (Preserves Exact JSON Text!)
// ---------------------------------------------------------------------------

pub fn parse_exact_decimal(s: &str) -> Option<(u8, i64)> {
    if s == "-0" || s.contains('e') || s.contains('E') {
        return None;
    }
    let neg = s.starts_with('-');
    let body = if neg { &s[1..] } else { s };
    let (int_p, frac_p) = match body.find('.') {
        Some(dp) => (&body[..dp], &body[dp + 1..]),
        None => (body, ""),
    };
    if int_p.is_empty() || frac_p.len() > 15 {
        return None;
    }
    if int_p.len() > 1 && int_p.starts_with('0') {
        return None;
    }
    let mut acc = 0i64;
    for &c in int_p.as_bytes() {
        if !c.is_ascii_digit() {
            return None;
        }
        acc = acc.checked_mul(10)?.checked_add((c - b'0') as i64)?;
    }
    for &c in frac_p.as_bytes() {
        if !c.is_ascii_digit() {
            return None;
        }
        acc = acc.checked_mul(10)?.checked_add((c - b'0') as i64)?;
    }
    if neg {
        acc = acc.checked_neg()?;
        if acc == 0 {
            return None; // e.g. "-0.00" -> use literal fallback
        }
    }
    let scale = frac_p.len() as u8;
    // Verify exact round-trip string match!
    if format_exact_decimal(scale, acc) == s {
        Some((scale, acc))
    } else {
        None
    }
}

pub fn format_exact_decimal(scale: u8, mantissa: i64) -> String {
    let mut out = String::with_capacity(20);
    if mantissa < 0 {
        out.push('-');
    }
    let abs = mantissa.unsigned_abs();
    if scale == 0 {
        push_u64(&mut out, abs);
        return out;
    }
    let factor = 10u64.pow(u32::from(scale));
    let int_part = abs / factor;
    let frac_part = abs % factor;
    push_u64(&mut out, int_part);
    out.push('.');
    push_pad_n(&mut out, frac_part, scale as usize);
    out
}

pub fn encode_decimal(num_str: &str, w_nums: &mut ByteWriter, w_text: &mut ByteWriter) {
    if let Some((scale, mantissa)) = parse_exact_decimal(num_str) {
        w_nums.u8(scale);
        w_nums.svar(mantissa);
    } else {
        w_nums.u8(255);
        w_text.qstr(num_str);
    }
}

pub fn decode_decimal(r_nums: &mut ByteReader<'_>, r_text: &mut ByteReader<'_>) -> Result<String> {
    let scale = r_nums.u8()?;
    if scale == 255 {
        let s = r_text.qstr()?;
        if !is_valid_json_number(&s) {
            return Err(EngineError::Malformed("invalid decimal literal in stream"));
        }
        return Ok(s);
    }
    if scale > 15 {
        return Err(EngineError::Malformed("decimal scale > 15"));
    }
    let mantissa = r_nums.svar()?;
    Ok(format_exact_decimal(scale, mantissa))
}

// ---------------------------------------------------------------------------
// L2: Unified 16-Byte Binary UUID Parser / Formatter
// ---------------------------------------------------------------------------

#[inline]
fn hex_nibble(b: u8, upper: bool) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' if !upper => Some(b - b'a' + 10),
        b'A'..=b'F' if upper => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Parse exact 36-char lowercase or uppercase UUID (`8-4-4-4-12`), returning `(bytes, is_upper)`.
pub fn parse_uuid_core(s: &str) -> Option<([u8; 16], bool)> {
    let b = s.as_bytes();
    if b.len() != 36 || b[8] != b'-' || b[13] != b'-' || b[18] != b'-' || b[23] != b'-' {
        return None;
    }
    for upper in [false, true] {
        let mut out = [0u8; 16];
        let mut oi = 0usize;
        let mut ok = true;
        let mut i = 0usize;
        while i < 36 {
            if matches!(i, 8 | 13 | 18 | 23) {
                i += 1;
                continue;
            }
            let Some(hi) = hex_nibble(b[i], upper) else {
                ok = false;
                break;
            };
            let Some(lo) = hex_nibble(b[i + 1], upper) else {
                ok = false;
                break;
            };
            out[oi] = (hi << 4) | lo;
            oi += 1;
            i += 2;
        }
        if ok {
            return Some((out, upper));
        }
    }
    None
}

/// Parse bare UUID or `urn:uuid:<uuid>`, returning `(bytes, is_upper, has_urn)`.
pub fn parse_uuid(s: &str) -> Option<([u8; 16], bool, bool)> {
    if let Some(rest) = s.strip_prefix("urn:uuid:") {
        let (bytes, upper) = parse_uuid_core(rest)?;
        Some((bytes, upper, true))
    } else {
        let (bytes, upper) = parse_uuid_core(s)?;
        Some((bytes, upper, false))
    }
}

/// Find a lowercase embedded 36-char UUID inside a string (`prefix + uuid + suffix`).
pub fn find_embedded_uuid(s: &str) -> Option<(&str, [u8; 16], bool, &str)> {
    let b = s.as_bytes();
    if b.len() < 36 {
        return None;
    }
    // Scan for '-' at offset i+8
    for i in 0..=(b.len() - 36) {
        if b[i + 8] == b'-' && b[i + 13] == b'-' && b[i + 18] == b'-' && b[i + 23] == b'-' {
            if s.is_char_boundary(i) && s.is_char_boundary(i + 36) {
                if let Some((bytes, upper)) = parse_uuid_core(&s[i..i + 36]) {
                    return Some((&s[..i], bytes, upper, &s[i + 36..]));
                }
            }
        }
    }
    None
}

pub fn format_uuid(bytes: &[u8; 16], upper: bool, has_urn: bool) -> String {
    let hex: &[u8; 16] = if upper {
        b"0123456789ABCDEF"
    } else {
        b"0123456789abcdef"
    };
    let mut s = String::with_capacity(if has_urn { 45 } else { 36 });
    if has_urn {
        s.push_str("urn:uuid:");
    }
    for (i, &byte) in bytes.iter().enumerate() {
        if matches!(i, 4 | 6 | 8 | 10) {
            s.push('-');
        }
        s.push(hex[(byte >> 4) as usize] as char);
        s.push(hex[(byte & 0x0f) as usize] as char);
    }
    s
}

/// Parse `"resource:<n>"` strictly (canonical non-negative integer, no leading zeros except `"0"`).
pub fn parse_resource_ref(s: &str) -> Option<u64> {
    let rest = s.strip_prefix("resource:")?;
    if rest.is_empty() {
        return None;
    }
    if rest.len() > 1 && rest.starts_with('0') {
        return None;
    }
    if !rest.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    rest.parse::<u64>().ok()
}

// ---------------------------------------------------------------------------
// L3: Target Display Candidates for `Reference.display` Back-Ref
// ---------------------------------------------------------------------------

pub fn get_target_display_candidates(res: &JsonValue) -> [Option<String>; 11] {
    let mut cands: [Option<String>; 11] = Default::default();
    if res.as_object().is_none() {
        return cands;
    }
    cands[0] = res.get("name").and_then(|v| v.as_str()).map(String::from);
    cands[1] = res.get("title").and_then(|v| v.as_str()).map(String::from);

    let hn = res
        .get("name")
        .and_then(|v| v.as_array())
        .and_then(|a| a.first())
        .filter(|v| v.as_object().is_some());

    if let Some(hn) = hn {
        cands[2] = hn.get("text").and_then(|v| v.as_str()).map(String::from);
        let join_strs = |key: &str| -> String {
            let mut out = String::new();
            if let Some(arr) = hn.get(key).and_then(|v| v.as_array()) {
                for item in arr {
                    if let Some(st) = item.as_str() {
                        if !out.is_empty() {
                            out.push(' ');
                        }
                        out.push_str(st);
                    }
                }
            }
            out
        };
        let given = join_strs("given");
        let fam = hn.get("family").and_then(|v| v.as_str()).unwrap_or("");
        let pref = join_strs("prefix");
        let suff = join_strs("suffix");

        if !given.is_empty() && !fam.is_empty() {
            let mut s = String::with_capacity(given.len() + 1 + fam.len());
            s.push_str(&given);
            s.push(' ');
            s.push_str(fam);
            cands[3] = Some(s);

            if !pref.is_empty() {
                let mut s = String::with_capacity(pref.len() + given.len() + fam.len() + 2);
                s.push_str(&pref);
                s.push(' ');
                s.push_str(&given);
                s.push(' ');
                s.push_str(fam);
                cands[4] = Some(s);
            }
            if !suff.is_empty() {
                let mut s = String::with_capacity(given.len() + fam.len() + suff.len() + 2);
                s.push_str(&given);
                s.push(' ');
                s.push_str(fam);
                s.push(' ');
                s.push_str(&suff);
                cands[5] = Some(s);

                let mut s2 = String::with_capacity(given.len() + fam.len() + suff.len() + 3);
                s2.push_str(&given);
                s2.push(' ');
                s2.push_str(fam);
                s2.push_str(", ");
                s2.push_str(&suff);
                cands[8] = Some(s2);
            }
            if !pref.is_empty() && !suff.is_empty() {
                let mut s1 = String::with_capacity(pref.len() + given.len() + fam.len() + suff.len() + 4);
                s1.push_str(&pref);
                s1.push(' ');
                s1.push_str(&given);
                s1.push(' ');
                s1.push_str(fam);
                s1.push_str(", ");
                s1.push_str(&suff);
                cands[6] = Some(s1);

                let mut s2 = String::with_capacity(pref.len() + given.len() + fam.len() + suff.len() + 3);
                s2.push_str(&pref);
                s2.push(' ');
                s2.push_str(&given);
                s2.push(' ');
                s2.push_str(fam);
                s2.push(' ');
                s2.push_str(&suff);
                cands[7] = Some(s2);
            }
        }
    }

    if let Some(code) = res.get("code") {
        cands[9] = code.get("text").and_then(|v| v.as_str()).map(String::from);
        cands[10] = code
            .get("coding")
            .and_then(|v| v.as_array())
            .and_then(|a| a.first())
            .and_then(|c| c.get("display"))
            .and_then(|v| v.as_str())
            .map(String::from);
    }

    cands
}

// ---------------------------------------------------------------------------
// Strict Lossless Standard Base64 Encode/Decode (for `base64Binary`)
// ---------------------------------------------------------------------------

const B64_ENC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

#[inline]
fn b64_dec_val(c: u8) -> Option<u8> {
    match c {
        b'A'..=b'Z' => Some(c - b'A'),
        b'a'..=b'z' => Some(c - b'a' + 26),
        b'0'..=b'9' => Some(c - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

/// Strictly decode canonical standard base64 (exact round-trip guaranteed, rejects whitespace/non-canonical padding).
pub fn decode_strict_base64(s: &str) -> Option<Vec<u8>> {
    let b = s.as_bytes();
    if b.is_empty() || b.len() % 4 != 0 {
        return None;
    }
    let pad = if b.ends_with(b"==") {
        2
    } else if b.ends_with(b"=") {
        1
    } else {
        0
    };
    let out_len = (b.len() / 4) * 3 - pad;
    let mut out = Vec::new();
    out.try_reserve_exact(out_len).ok()?;

    let chunks = b.len() / 4;
    for ci in 0..chunks {
        let base = ci * 4;
        let is_last = ci + 1 == chunks;
        let a = b64_dec_val(b[base])?;
        let b1 = b64_dec_val(b[base + 1])?;
        if is_last && pad == 2 {
            if b[base + 2] != b'=' || b[base + 3] != b'=' || (b1 & 0x0f) != 0 {
                return None;
            }
            out.push((a << 2) | (b1 >> 4));
        } else if is_last && pad == 1 {
            let c = b64_dec_val(b[base + 2])?;
            if b[base + 3] != b'=' || (c & 0x03) != 0 {
                return None;
            }
            out.push((a << 2) | (b1 >> 4));
            out.push((b1 << 4) | (c >> 2));
        } else {
            let c = b64_dec_val(b[base + 2])?;
            let d = b64_dec_val(b[base + 3])?;
            out.push((a << 2) | (b1 >> 4));
            out.push((b1 << 4) | (c >> 2));
            out.push((c << 6) | d);
        }
    }
    Some(out)
}

pub fn encode_base64(raw: &[u8]) -> Result<String> {
    let out_len = raw
        .len()
        .div_ceil(3)
        .checked_mul(4)
        .ok_or(EngineError::Limit("base64 length overflow"))?;
    if out_len > MAX_OUTPUT_BYTES {
        return Err(EngineError::Limit("base64 string exceeds 16 MiB limit"));
    }
    let mut out = Vec::new();
    out.try_reserve_exact(out_len)
        .map_err(|_| EngineError::Limit("out of memory encoding base64"))?;
    let mut i = 0usize;
    while i + 3 <= raw.len() {
        let n = (u32::from(raw[i]) << 16) | (u32::from(raw[i + 1]) << 8) | u32::from(raw[i + 2]);
        out.push(B64_ENC[((n >> 18) & 63) as usize]);
        out.push(B64_ENC[((n >> 12) & 63) as usize]);
        out.push(B64_ENC[((n >> 6) & 63) as usize]);
        out.push(B64_ENC[(n & 63) as usize]);
        i += 3;
    }
    let rem = raw.len() - i;
    if rem == 1 {
        let n = u32::from(raw[i]) << 16;
        out.push(B64_ENC[((n >> 18) & 63) as usize]);
        out.push(B64_ENC[((n >> 12) & 63) as usize]);
        out.push(b'=');
        out.push(b'=');
    } else if rem == 2 {
        let n = (u32::from(raw[i]) << 16) | (u32::from(raw[i + 1]) << 8);
        out.push(B64_ENC[((n >> 18) & 63) as usize]);
        out.push(B64_ENC[((n >> 12) & 63) as usize]);
        out.push(B64_ENC[((n >> 6) & 63) as usize]);
        out.push(b'=');
    }
    String::from_utf8(out).map_err(|_| EngineError::Malformed("base64 UTF-8 error"))
}
