//! Zero-panic arena containers, integer formatting, ULEB128, UTF-8 validation, and calendar math.

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum St {
    Malformed = 1,
    Unsupported = 2,
    Limit = 3,
}

#[derive(Clone, Copy)]
pub struct E {
    pub st: St,
    pub msg: &'static str,
}

pub type R<T> = Result<T, E>;

pub const fn malformed(msg: &'static str) -> E {
    E { st: St::Malformed, msg }
}
pub const fn unsupported(msg: &'static str) -> E {
    E { st: St::Unsupported, msg }
}
pub const fn limit(msg: &'static str) -> E {
    E { st: St::Limit, msg }
}

/// Marker trait for types where all-zero bytes are a valid value.
pub trait Pod: Copy + Default + 'static {}
impl Pod for u8 {}
impl Pod for u16 {}
impl Pod for u32 {}
impl Pod for u64 {}
impl Pod for i16 {}
impl Pod for i32 {}
impl Pod for i64 {}
impl Pod for usize {}
impl Pod for bool {}

pub trait Mem {
    fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]>;
    fn used(&self) -> usize;
}

pub fn alloc<M: Mem, T: Pod>(m: &mut M, n: usize) -> R<&'static mut [T]> {
    m.take::<T>(n).ok_or(limit("out of memory"))
}

#[inline(always)]
pub fn at<T: Copy + Default>(s: &[T], i: usize) -> T {
    match s.get(i) {
        Some(v) => *v,
        None => T::default(),
    }
}

#[inline(always)]
pub fn put<T>(s: &mut [T], i: usize, v: T) {
    if let Some(x) = s.get_mut(i) {
        *x = v;
    }
}

/// Arena-backed growable byte buffer (never panics).
pub struct Buf {
    pub b: &'static mut [u8],
    pub n: usize,
}

impl Buf {
    pub fn new<M: Mem>(m: &mut M, cap: usize) -> R<Self> {
        Ok(Self { b: alloc(m, cap.max(16))?, n: 0 })
    }
    pub fn as_slice(&self) -> &[u8] {
        self.b.get(..self.n).unwrap_or(&[])
    }
    pub fn into_slice(self) -> &'static [u8] {
        self.b.get(..self.n).unwrap_or(&[])
    }
    pub fn reserve<M: Mem>(&mut self, m: &mut M, extra: usize) -> R<()> {
        let need = self.n.saturating_add(extra);
        if need <= self.b.len() {
            return Ok(());
        }
        let mut nc = self.b.len().max(64);
        while nc < need {
            nc = nc.saturating_mul(2);
            if nc == usize::MAX {
                return Err(limit("out of memory"));
            }
        }
        let nb = alloc::<M, u8>(m, nc)?;
        if let Some(src) = self.b.get(..self.n) {
            for (d, s) in nb.iter_mut().zip(src.iter()) {
                *d = *s;
            }
        }
        self.b = nb;
        Ok(())
    }
    pub fn byte<M: Mem>(&mut self, m: &mut M, c: u8) -> R<()> {
        self.reserve(m, 1)?;
        put(self.b, self.n, c);
        self.n += 1;
        Ok(())
    }
    pub fn s<M: Mem>(&mut self, m: &mut M, xs: &[u8]) -> R<()> {
        self.reserve(m, xs.len())?;
        if let Some(dst) = self.b.get_mut(self.n..self.n + xs.len()) {
            for (d, s) in dst.iter_mut().zip(xs.iter()) {
                *d = *s;
            }
            self.n += xs.len();
        }
        Ok(())
    }
    pub fn u<M: Mem>(&mut self, m: &mut M, mut v: u64) -> R<()> {
        let mut tmp = [0u8; 20];
        let mut k = 0usize;
        loop {
            put(&mut tmp, k, b'0' + (v % 10) as u8);
            k += 1;
            v /= 10;
            if v == 0 {
                break;
            }
        }
        self.reserve(m, k)?;
        while k > 0 {
            k -= 1;
            put(self.b, self.n, at(&tmp, k));
            self.n += 1;
        }
        Ok(())
    }
    pub fn i<M: Mem>(&mut self, m: &mut M, v: i64) -> R<()> {
        if v < 0 {
            self.byte(m, b'-')?;
            self.u(m, v.unsigned_abs())
        } else {
            self.u(m, v as u64)
        }
    }
    /// Appends a JSON-escaped quoted UTF-8 string.
    pub fn jstr<M: Mem>(&mut self, m: &mut M, xs: &[u8]) -> R<()> {
        self.byte(m, b'"')?;
        for &c in xs {
            match c {
                b'"' => self.s(m, b"\\\"")?,
                b'\\' => self.s(m, b"\\\\")?,
                0x08 => self.s(m, b"\\b")?,
                0x0c => self.s(m, b"\\f")?,
                b'\n' => self.s(m, b"\\n")?,
                b'\r' => self.s(m, b"\\r")?,
                b'\t' => self.s(m, b"\\t")?,
                0x00..=0x1f => {
                    const HEX: &[u8; 16] = b"0123456789abcdef";
                    let esc = [
                        b'\\',
                        b'u',
                        b'0',
                        b'0',
                        at(HEX, (c >> 4) as usize),
                        at(HEX, (c & 0x0f) as usize),
                    ];
                    self.s(m, &esc)?;
                }
                _ => self.byte(m, c)?,
            }
        }
        self.byte(m, b'"')
    }
    /// Appends ULEB128 unsigned integer.
    pub fn uleb<M: Mem>(&mut self, m: &mut M, mut v: u32) -> R<()> {
        loop {
            let mut b = (v & 0x7f) as u8;
            v >>= 7;
            if v != 0 {
                b |= 0x80;
            }
            self.byte(m, b)?;
            if v == 0 {
                break;
            }
        }
        Ok(())
    }
    /// Formats `scaled_x1000 / 1000` as minimal exact decimal (e.g. 4000 -> "4", 2778 -> "2.778", 5 -> "0.005").
    pub fn dec_milli<M: Mem>(&mut self, m: &mut M, scaled_x1000: u64) -> R<()> {
        let whole = scaled_x1000 / 1000;
        let frac = (scaled_x1000 % 1000) as u32;
        self.u(m, whole)?;
        if frac == 0 {
            return Ok(());
        }
        self.byte(m, b'.')?;
        let d0 = (frac / 100) as u8;
        let d1 = ((frac / 10) % 10) as u8;
        let d2 = (frac % 10) as u8;
        self.byte(m, b'0' + d0)?;
        if d1 != 0 || d2 != 0 {
            self.byte(m, b'0' + d1)?;
            if d2 != 0 {
                self.byte(m, b'0' + d2)?;
            }
        }
        Ok(())
    }
}

/// Copies a byte slice into the arena.
pub fn copy_bytes<M: Mem>(m: &mut M, xs: &[u8]) -> R<&'static [u8]> {
    let dst = alloc::<M, u8>(m, xs.len())?;
    for (d, s) in dst.iter_mut().zip(xs.iter()) {
        *d = *s;
    }
    Ok(dst)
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

pub fn is_valid_utf8(s: &[u8]) -> bool {
    core::str::from_utf8(s).is_ok()
}

pub fn is_leap(y: i32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)
}

pub fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap(y) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Howard Hinnant's integer civil-to-days (days since 1970-01-01).
pub fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let y = y as i64 - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let mp = if m > 2 { m - 3 } else { m + 9 } as u64;
    let doy = (153 * mp + 2) / 5 + d as u64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe as i64 - 719468
}

/// Inverse of `days_from_civil`.
pub fn civil_from_days(z: i64) -> (i32, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = y + if m <= 2 { 1 } else { 0 };
    (y as i32, m as u32, d as u32)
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
    if !(1900..=2079).contains(&y) || !(1..=12).contains(&m) || d < 1 || d > days_in_month(y as i32, m) {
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
        || d > days_in_month(y as i32, mo)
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
            let (Some(y), Some(m), Some(d)) = (parse_digits(s, 0, 4), parse_digits(s, 5, 2), parse_digits(s, 8, 2)) else {
                return false;
            };
            (1..=12).contains(&m) && d >= 1 && d <= days_in_month(y as i32, m)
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
    let (Some(h), Some(mi), Some(se)) = (parse_digits(s, 11, 2), parse_digits(s, 14, 2), parse_digits(s, 17, 2)) else {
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
