//! Codec-specific helpers (strict text validation, 1900-epoch calendar packing, 53-bit ULEB64)
//! layered on top of `shc2_codec_kit::{mem, date}`.

pub use shc2_codec_kit::date::{civil_from_days, days_from_civil, days_in_month, is_leap_year};
pub use shc2_codec_kit::mem::{
    alloc, at, fail, is_valid_utf8, limit, malformed, put, unsupported, Buf, Mem, Out, Pod, St, E,
    R,
};

/// Strict UTF-8 validator with ASCII control-char rejection.
pub fn validate_text(bytes: &[u8], max_len: usize) -> R<()> {
    if bytes.is_empty() || bytes.len() > max_len {
        return Err(malformed("text length out of range"));
    }
    if !is_valid_utf8(bytes) {
        return Err(malformed("invalid UTF-8"));
    }
    for &b in bytes {
        if b < 0x20 || b == 0x7f {
            return Err(malformed("control character in text"));
        }
    }
    Ok(())
}

/// Copies a byte slice into the arena and returns a `&'static [u8]`.
pub fn intern_bytes<M: Mem>(m: &mut M, src: &[u8]) -> R<&'static [u8]> {
    let dst = alloc::<M, u8>(m, src.len())?;
    for (d, b) in dst.iter_mut().zip(src.iter()) {
        *d = *b;
    }
    Ok(dst)
}

/// Days since 1970-01-01 for 1900-01-01 (-25567).
const EPOCH_1900_DAYS: i64 = -25_567;

fn parse_dec(s: &[u8]) -> R<u32> {
    if s.is_empty() {
        return Err(malformed("expected digits"));
    }
    let mut v = 0u32;
    for &b in s {
        if !b.is_ascii_digit() {
            return Err(malformed("expected ASCII digit"));
        }
        v = v * 10 + (b - b'0') as u32;
    }
    Ok(v)
}

/// Converts `YYYY-MM-DD` (ASCII) to days since 1900-01-01 (u16: 1900-01-01..=2079-06-06).
pub fn parse_ymd_days(s: &[u8]) -> R<u16> {
    if s.len() != 10 || at(s, 4) != b'-' || at(s, 7) != b'-' {
        return Err(malformed("invalid YYYY-MM-DD date"));
    }
    let y = parse_dec(s.get(0..4).unwrap_or(&[]))?;
    let m = parse_dec(s.get(5..7).unwrap_or(&[]))?;
    let d = parse_dec(s.get(8..10).unwrap_or(&[]))?;
    if y < 1900 || y > 2079 || m < 1 || m > 12 || d < 1 {
        return Err(malformed("date out of range"));
    }
    if d > days_in_month(y, m) {
        return Err(malformed("non-existent calendar date"));
    }
    let days = days_from_civil(y as i32, m, d) - EPOCH_1900_DAYS;
    if days < 0 {
        return Err(malformed("date before 1900-01-01"));
    }
    if days > 65_535 {
        return Err(malformed("date after 2079-06-06"));
    }
    Ok(days as u16)
}

/// Formats days since 1900-01-01 as `YYYY-MM-DD` into a 10-byte buffer.
pub fn fmt_ymd(days: u16, out: &mut [u8; 10]) {
    let (y_i32, m, d) = civil_from_days(EPOCH_1900_DAYS + days as i64);
    let y = y_i32 as u32;
    out[0] = b'0' + ((y / 1000) % 10) as u8;
    out[1] = b'0' + ((y / 100) % 10) as u8;
    out[2] = b'0' + ((y / 10) % 10) as u8;
    out[3] = b'0' + (y % 10) as u8;
    out[4] = b'-';
    out[5] = b'0' + ((m / 10) % 10) as u8;
    out[6] = b'0' + (m % 10) as u8;
    out[7] = b'-';
    out[8] = b'0' + ((d / 10) % 10) as u8;
    out[9] = b'0' + (d % 10) as u8;
}

pub const MAX_SAFE_INT: u64 = (1u64 << 53) - 1;

pub fn write_uleb64<M: Mem>(m: &mut M, out: &mut Buf, mut v: u64) -> R<()> {
    loop {
        let mut byte = (v & 0x7F) as u8;
        v >>= 7;
        if v != 0 {
            byte |= 0x80;
        }
        out.byte(m, byte)?;
        if v == 0 {
            return Ok(());
        }
    }
}

pub fn read_uleb64(inp: &[u8], pos: &mut usize) -> R<u64> {
    let mut val = 0u64;
    let mut shift = 0u32;
    let mut nbytes = 0u32;
    loop {
        if *pos >= inp.len() {
            return Err(malformed("truncated varint"));
        }
        let byte = at(inp, *pos);
        *pos += 1;
        nbytes += 1;
        if nbytes > 8 {
            return Err(malformed("varint exceeds safe integer range"));
        }
        val |= ((byte & 0x7F) as u64) << shift;
        if (byte & 0x80) == 0 {
            if nbytes > 1 && byte == 0 {
                return Err(malformed("non-canonical varint"));
            }
            if val > MAX_SAFE_INT {
                return Err(malformed("varint exceeds JS safe integer"));
            }
            return Ok(val);
        }
        shift += 7;
    }
}
