//! Zero-panic utilities: arena allocation, growable buffers, integer math,
//! ISO 8601 calendar/timestamp parsing & formatting, and JSON string escaping.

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

/// Marker trait for types where all-zero bytes are valid.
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

/// Arena-backed growable vector (never panics).
pub struct Av<T: Pod> {
    pub b: &'static mut [T],
    pub n: usize,
}

impl<T: Pod> Av<T> {
    pub fn empty() -> Self {
        Self { b: &mut [], n: 0 }
    }
    pub fn with_cap<M: Mem>(m: &mut M, cap: usize) -> R<Self> {
        Ok(Self {
            b: alloc(m, cap.max(16))?,
            n: 0,
        })
    }
    pub fn as_slice(&self) -> &[T] {
        self.b.get(..self.n).unwrap_or(&[])
    }
    pub fn get(&self, i: usize) -> T {
        at(self.as_slice(), i)
    }
    pub fn push<M: Mem>(&mut self, m: &mut M, v: T) -> R<()> {
        if self.n >= self.b.len() {
            let nc = if self.b.is_empty() {
                16
            } else {
                self.b.len().saturating_mul(2)
            };
            let nb = alloc::<M, T>(m, nc)?;
            for (d, s) in nb.iter_mut().zip(self.b.iter()) {
                *d = *s;
            }
            self.b = nb;
        }
        put(self.b, self.n, v);
        self.n += 1;
        Ok(())
    }
}

/// Arena-backed growable byte buffer (never panics).
pub struct Buf {
    pub b: &'static mut [u8],
    pub n: usize,
}

impl Buf {
    pub fn new<M: Mem>(m: &mut M, cap: usize) -> R<Self> {
        Ok(Self {
            b: alloc(m, cap.max(64))?,
            n: 0,
        })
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
        for (d, s) in nb.iter_mut().zip(self.b.get(..self.n).unwrap_or(&[]).iter()) {
            *d = *s;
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
            for (d, &x) in dst.iter_mut().zip(xs.iter()) {
                *d = x;
            }
            self.n += xs.len();
        }
        Ok(())
    }
    pub fn u<M: Mem>(&mut self, m: &mut M, mut v: u64) -> R<()> {
        let mut tmp = [0u8; 20];
        let mut i = 20usize;
        if v == 0 {
            return self.byte(m, b'0');
        }
        while v > 0 && i > 0 {
            i -= 1;
            put(&mut tmp, i, b'0' + (v % 10) as u8);
            v /= 10;
        }
        self.s(m, tmp.get(i..20).unwrap_or(&[]))
    }
    /// Formats a fixed-point tenths integer (e.g. 1049 -> "104.9", 0 -> "0.0").
    pub fn tenths<M: Mem>(&mut self, m: &mut M, v: u64) -> R<()> {
        self.u(m, v / 10)?;
        self.byte(m, b'.')?;
        self.byte(m, b'0' + (v % 10) as u8)
    }
    pub fn json_str<M: Mem>(&mut self, m: &mut M, xs: &[u8]) -> R<()> {
        self.byte(m, b'"')?;
        for &c in xs {
            match c {
                b'"' => self.s(m, b"\\\"")?,
                b'\\' => self.s(m, b"\\\\")?,
                0x08 => self.s(m, b"\\b")?,
                0x0C => self.s(m, b"\\f")?,
                b'\n' => self.s(m, b"\\n")?,
                b'\r' => self.s(m, b"\\r")?,
                b'\t' => self.s(m, b"\\t")?,
                0x00..=0x1F => {
                    const HEX: &[u8; 16] = b"0123456789abcdef";
                    let esc = [
                        b'\\',
                        b'u',
                        b'0',
                        b'0',
                        at(HEX, (c >> 4) as usize),
                        at(HEX, (c & 0x0F) as usize),
                    ];
                    self.s(m, &esc)?;
                }
                _ => self.byte(m, c)?,
            }
        }
        self.byte(m, b'"')
    }
}

// --- Calendar & ISO 8601 date/time helpers (Howard Hinnant exact integer algorithm) ---

pub const DAYS_1900_TO_1970: i64 = 25_567;
pub const MAX_DAYS_FROM_1900: u32 = 73_048; // 2099-12-31
pub const MAX_MINUTE_1970: u32 = 68_374_079; // 2099-12-31T23:59
pub const MAX_SECOND_1970: u32 = 4_102_444_799; // 2099-12-31T23:59:59

pub fn is_leap(y: u32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

pub fn days_in_month(y: u32, m: u32) -> u32 {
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

/// Days since 1970-01-01 (can be negative before 1970).
pub fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y } as i64;
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let mp = if m > 2 { m - 3 } else { m + 9 } as u64;
    let doy = (153 * mp + 2) / 5 + (d as u64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

/// Inverse of `days_from_civil`: days since 1970-01-01 -> (year, month, day).
pub fn civil_from_days(z: i64) -> (u32, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let y = (y + if m <= 2 { 1 } else { 0 }) as u32;
    (y, m, d)
}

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

/// Parse local ISO timestamp (`minute` -> 22 bytes, `second` -> 25 bytes) into local ticks since 1970-01-01.
pub fn parse_local_ts(s: &[u8], second_prec: bool, expected_offset: i16) -> Option<u32> {
    let want_len = if second_prec { 25 } else { 22 };
    if s.len() != want_len
        || at(s, 4) != b'-'
        || at(s, 7) != b'-'
        || at(s, 10) != b'T'
        || at(s, 13) != b':'
    {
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
    let (ss, off_slice) = if second_prec {
        if at(s, 16) != b':' {
            return None;
        }
        let ss = dec2(s, 17)?;
        if ss > 59 {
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

/// Format local ticks since 1970-01-01 into ISO timestamp buffer; returns length (22 or 25).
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
    let mut off_buf = [0u8; 6];
    fmt_utc_offset(off_min, &mut off_buf);
    if second_prec {
        put(out, 16, b':');
        put(out, 17, b'0' + (ss / 10) as u8);
        put(out, 18, b'0' + (ss % 10) as u8);
        for k in 0..6 {
            put(out, 19 + k, at(&off_buf, k));
        }
        25
    } else {
        for k in 0..6 {
            put(out, 16 + k, at(&off_buf, k));
        }
        22
    }
}

/// Validate a human-readable UTF-8 string (1..=max_len bytes, valid UTF-8, no ASCII control chars).
pub fn valid_text(s: &[u8], max_len: usize) -> bool {
    if s.is_empty() || s.len() > max_len {
        return false;
    }
    if core::str::from_utf8(s).is_err() {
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

fn b64url_val(b: u8) -> Option<u8> {
    match b {
        b'A'..=b'Z' => Some(b - b'A'),
        b'a'..=b'z' => Some(b - b'a' + 26),
        b'0'..=b'9' => Some(b - b'0' + 52),
        b'-' => Some(62),
        b'_' => Some(63),
        _ => None,
    }
}

/// Decodes a canonical 43-character unpadded base64url string representing 32 raw bytes.
pub fn try_decode_b64url_32(s: &[u8]) -> Option<[u8; 32]> {
    if s.len() != 43 {
        return None;
    }
    let mut out = [0u8; 32];
    let mut i = 0usize;
    let mut o = 0usize;
    while i < 40 {
        let v0 = b64url_val(at(s, i))?;
        let v1 = b64url_val(at(s, i + 1))?;
        let v2 = b64url_val(at(s, i + 2))?;
        let v3 = b64url_val(at(s, i + 3))?;
        put(&mut out, o, (v0 << 2) | (v1 >> 4));
        put(&mut out, o + 1, (v1 << 4) | (v2 >> 2));
        put(&mut out, o + 2, (v2 << 6) | v3);
        i += 4;
        o += 3;
    }
    let v0 = b64url_val(at(s, 40))?;
    let v1 = b64url_val(at(s, 41))?;
    let v2 = b64url_val(at(s, 42))?;
    if (v2 & 0x03) != 0 {
        return None;
    }
    put(&mut out, 30, (v0 << 2) | (v1 >> 4));
    put(&mut out, 31, (v1 << 4) | (v2 >> 2));
    Some(out)
}

/// Encodes 32 raw bytes into a canonical 43-character unpadded base64url string.
pub fn encode_b64url_32(raw: &[u8; 32], out: &mut [u8; 43]) {
    const ALPHA: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut i = 0usize;
    let mut o = 0usize;
    while i < 30 {
        let b0 = at(raw, i);
        let b1 = at(raw, i + 1);
        let b2 = at(raw, i + 2);
        put(out, o, at(ALPHA, (b0 >> 2) as usize));
        put(out, o + 1, at(ALPHA, (((b0 & 0x03) << 4) | (b1 >> 4)) as usize));
        put(out, o + 2, at(ALPHA, (((b1 & 0x0F) << 2) | (b2 >> 6)) as usize));
        put(out, o + 3, at(ALPHA, (b2 & 0x3F) as usize));
        i += 3;
        o += 4;
    }
    let b0 = at(raw, 30);
    let b1 = at(raw, 31);
    put(out, 40, at(ALPHA, (b0 >> 2) as usize));
    put(out, 41, at(ALPHA, (((b0 & 0x03) << 4) | (b1 >> 4)) as usize));
    put(out, 42, at(ALPHA, ((b1 & 0x0F) << 2) as usize));
}
