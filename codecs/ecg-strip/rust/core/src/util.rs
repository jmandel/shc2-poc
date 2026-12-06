//! Codec-specific helpers (ULEB128, zigzag, decimal milli-formatter, compact date/UTC packing)
//! layered on top of `shc2_codec_kit::{mem, date}`.

pub use shc2_codec_kit::date::{civil_from_days, days_from_civil, days_in_month, is_leap_year};
pub use shc2_codec_kit::mem::{
    alloc, at, fail, is_valid_utf8, limit, malformed, put, unsupported, Buf, Mem, Out, Pod, St, E,
    R,
};

/// `Pod`-compatible signed 16-bit ECG sample wrapper (all-zero bytes == `Sample(0)`).
#[derive(Clone, Copy, Default, PartialEq, Eq)]
#[repr(transparent)]
pub struct Sample(pub i16);
impl Pod for Sample {}

/// Appends ULEB128 unsigned integer to `b`.
pub fn write_uleb<M: Mem>(b: &mut Buf, m: &mut M, mut v: u32) -> R<()> {
    loop {
        let mut byte = (v & 0x7f) as u8;
        v >>= 7;
        if v != 0 {
            byte |= 0x80;
        }
        b.byte(m, byte)?;
        if v == 0 {
            break;
        }
    }
    Ok(())
}

/// Formats `scaled_x1000 / 1000` as minimal exact decimal (e.g. 4000 -> "4", 2778 -> "2.778", 5 -> "0.005").
pub fn write_dec_milli<M: Mem>(b: &mut Buf, m: &mut M, scaled_x1000: u64) -> R<()> {
    let whole = scaled_x1000 / 1000;
    let frac = (scaled_x1000 % 1000) as u32;
    b.u(m, whole)?;
    if frac == 0 {
        return Ok(());
    }
    b.byte(m, b'.')?;
    let d0 = (frac / 100) as u8;
    let d1 = ((frac / 10) % 10) as u8;
    let d2 = (frac % 10) as u8;
    b.byte(m, b'0' + d0)?;
    if d1 != 0 || d2 != 0 {
        b.byte(m, b'0' + d1)?;
        if d2 != 0 {
            b.byte(m, b'0' + d2)?;
        }
    }
    Ok(())
}

/// Reads canonical ULEB128 (max 5 bytes / u32) from `inp` at `*pos`.
pub fn read_uleb(inp: &[u8], pos: &mut usize) -> R<u32> {
    let mut val = 0u32;
    let mut shift = 0u32;
    for i in 0..5 {
        let Some(&b) = inp.get(*pos) else {
            return Err(malformed("truncated varint"));
        };
        *pos += 1;
        if i == 4 && (b & 0xf0) != 0 {
            return Err(malformed("varint overflow"));
        }
        val |= ((b & 0x7f) as u32) << shift;
        if (b & 0x80) == 0 {
            if i > 0 && b == 0 {
                return Err(malformed("non-canonical varint"));
            }
            return Ok(val);
        }
        shift += 7;
    }
    Err(malformed("varint too long"))
}

#[inline(always)]
pub fn zigzag_enc(v: i32) -> u32 {
    ((v << 1) ^ (v >> 31)) as u32
}

#[inline(always)]
pub fn zigzag_dec(z: u32) -> i32 {
    ((z >> 1) as i32) ^ -((z & 1) as i32)
}

fn parse_digits(s: &[u8], start: usize, len: usize) -> Option<u32> {
    let mut v = 0u32;
    for i in 0..len {
        let c = *s.get(start + i)?;
        if !c.is_ascii_digit() {
            return None;
        }
        v = v * 10 + (c - b'0') as u32;
    }
    Some(v)
}

/// Days since 1970-01-01 for 1900-01-01 (-25567).
const EPOCH_1900_DAYS: i64 = -25_567;

/// Parses exact `YYYY-MM-DD` where date is in `1900-01-01..=2079-06-06` into a 16-bit day offset.
pub fn pack_date_ymd(s: &[u8]) -> Option<u16> {
    if s.len() != 10 || at(s, 4) != b'-' || at(s, 7) != b'-' {
        return None;
    }
    let y = parse_digits(s, 0, 4)?;
    let m = parse_digits(s, 5, 2)?;
    let d = parse_digits(s, 8, 2)?;
    if !(1900..=2079).contains(&y) || !(1..=12).contains(&m) || d < 1 || d > days_in_month(y, m) {
        return None;
    }
    let off = days_from_civil(y as i32, m, d) - EPOCH_1900_DAYS;
    if off < 0 || off > u16::MAX as i64 {
        return None;
    }
    Some(off as u16)
}

pub fn unpack_date_ymd<M: Mem>(mem: &mut M, code: u16) -> R<&'static [u8]> {
    let (y_i32, m, d) = civil_from_days(EPOCH_1900_DAYS + code as i64);
    if !(1900..=2079).contains(&y_i32) || !(1..=12).contains(&m) || d < 1 || d > 31 {
        return Err(malformed("invalid packed birthDate"));
    }
    let y = y_i32 as u32;
    let out = alloc::<M, u8>(mem, 10)?;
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
    Ok(out)
}

/// Parses exact `YYYY-MM-DDThh:mm:ssZ` (1970..=2105) into Unix seconds (`u32`).
pub fn pack_utc_instant(s: &[u8]) -> Option<u32> {
    if s.len() != 20
        || at(s, 4) != b'-'
        || at(s, 7) != b'-'
        || at(s, 10) != b'T'
        || at(s, 13) != b':'
        || at(s, 16) != b':'
        || at(s, 19) != b'Z'
    {
        return None;
    }
    let y = parse_digits(s, 0, 4)?;
    let mo = parse_digits(s, 5, 2)?;
    let d = parse_digits(s, 8, 2)?;
    let h = parse_digits(s, 11, 2)?;
    let mi = parse_digits(s, 14, 2)?;
    let se = parse_digits(s, 17, 2)?;
    if !(1970..=2105).contains(&y)
        || !(1..=12).contains(&mo)
        || d < 1
        || d > days_in_month(y, mo)
        || h > 23
        || mi > 59
        || se > 59
    {
        return None;
    }
    let days = days_from_civil(y as i32, mo, d);
    let secs = days * 86400 + h as i64 * 3600 + mi as i64 * 60 + se as i64;
    if secs < 0 || secs > u32::MAX as i64 {
        return None;
    }
    Some(secs as u32)
}

pub fn unpack_utc_instant<M: Mem>(mem: &mut M, secs: u32) -> R<&'static [u8]> {
    let days = (secs / 86400) as i64;
    let rem = secs % 86400;
    let h = rem / 3600;
    let mi = (rem % 3600) / 60;
    let se = rem % 60;
    let (y, mo, d) = civil_from_days(days);
    if !(1970..=2105).contains(&y) {
        return Err(malformed("utc timestamp out of range"));
    }
    let y = y as u32;
    let out = alloc::<M, u8>(mem, 20)?;
    put(out, 0, b'0' + ((y / 1000) % 10) as u8);
    put(out, 1, b'0' + ((y / 100) % 10) as u8);
    put(out, 2, b'0' + ((y / 10) % 10) as u8);
    put(out, 3, b'0' + (y % 10) as u8);
    put(out, 4, b'-');
    put(out, 5, b'0' + (mo / 10) as u8);
    put(out, 6, b'0' + (mo % 10) as u8);
    put(out, 7, b'-');
    put(out, 8, b'0' + (d / 10) as u8);
    put(out, 9, b'0' + (d % 10) as u8);
    put(out, 10, b'T');
    put(out, 11, b'0' + (h / 10) as u8);
    put(out, 12, b'0' + (h % 10) as u8);
    put(out, 13, b':');
    put(out, 14, b'0' + (mi / 10) as u8);
    put(out, 15, b'0' + (mi % 10) as u8);
    put(out, 16, b':');
    put(out, 17, b'0' + (se / 10) as u8);
    put(out, 18, b'0' + (se % 10) as u8);
    put(out, 19, b'Z');
    Ok(out)
}

/// Validates FHIR date string: YYYY, YYYY-MM, or YYYY-MM-DD.
pub fn is_valid_fhir_date(s: &[u8]) -> bool {
    match s.len() {
        4 => parse_digits(s, 0, 4).is_some(),
        7 => {
            at(s, 4) == b'-'
                && parse_digits(s, 0, 4).is_some()
                && matches!(parse_digits(s, 5, 2), Some(1..=12))
        }
        10 => {
            if at(s, 4) != b'-' || at(s, 7) != b'-' {
                return false;
            }
            let (Some(y), Some(m), Some(d)) =
                (parse_digits(s, 0, 4), parse_digits(s, 5, 2), parse_digits(s, 8, 2))
            else {
                return false;
            };
            (1..=12).contains(&m) && d >= 1 && d <= days_in_month(y, m)
        }
        _ => false,
    }
}

/// Validates basic FHIR dateTime ASCII syntax (YYYY[-MM[-DD[Thh:mm:ss[.fff](Z|(+|-)hh:mm)]]]).
pub fn is_valid_fhir_datetime(s: &[u8]) -> bool {
    if s.is_empty() || s.len() > 40 {
        return false;
    }
    if is_valid_fhir_date(s) {
        return true;
    }
    if s.len() < 20 || !is_valid_fhir_date(s.get(..10).unwrap_or(&[])) || at(s, 10) != b'T' {
        return false;
    }
    if at(s, 13) != b':' || at(s, 16) != b':' {
        return false;
    }
    let (Some(h), Some(mi), Some(se)) =
        (parse_digits(s, 11, 2), parse_digits(s, 14, 2), parse_digits(s, 17, 2))
    else {
        return false;
    };
    if h > 23 || mi > 59 || se > 60 {
        return false;
    }
    let mut p = 19usize;
    if at(s, p) == b'.' {
        p += 1;
        let start = p;
        while p < s.len() && at(s, p).is_ascii_digit() {
            p += 1;
        }
        if p == start {
            return false;
        }
    }
    if p == s.len() - 1 && at(s, p) == b'Z' {
        return true;
    }
    if p + 6 == s.len() && (at(s, p) == b'+' || at(s, p) == b'-') && at(s, p + 3) == b':' {
        let (Some(oh), Some(om)) = (parse_digits(s, p + 1, 2), parse_digits(s, p + 4, 2)) else {
            return false;
        };
        return oh <= 23 && om <= 59;
    }
    false
}
