//! Non-panicking utilities, arena buffer, UTF-8 check, and Gregorian calendar arithmetic.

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
impl Pod for i8 {}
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

/// Arena-backed growable byte buffer with sticky OOM flag (never panics, tiny codegen).
pub struct Buf {
    pub b: &'static mut [u8],
    pub n: usize,
    pub oom: bool,
}

impl Buf {
    pub fn new<M: Mem>(m: &mut M, cap: usize) -> R<Self> {
        Ok(Self {
            b: alloc(m, cap.max(64))?,
            n: 0,
            oom: false,
        })
    }

    pub fn into_slice(self) -> R<&'static [u8]> {
        if self.oom {
            return Err(limit("out of memory"));
        }
        Ok(self.b.get(..self.n).unwrap_or(&[]))
    }

    #[inline(never)]
    pub fn reserve<M: Mem>(&mut self, m: &mut M, extra: usize) -> bool {
        if self.oom {
            return false;
        }
        let need = self.n.saturating_add(extra);
        if need <= self.b.len() {
            return true;
        }
        let mut nc = self.b.len().max(64);
        while nc < need {
            nc = nc.saturating_mul(2);
            if nc == usize::MAX {
                self.oom = true;
                return false;
            }
        }
        let Some(nb) = m.take::<u8>(nc) else {
            self.oom = true;
            return false;
        };
        for (d, s) in nb.iter_mut().zip(self.b.get(..self.n).unwrap_or(&[]).iter()) {
            *d = *s;
        }
        self.b = nb;
        true
    }

    #[inline(never)]
    pub fn byte<M: Mem>(&mut self, m: &mut M, c: u8) {
        if !self.reserve(m, 1) {
            return;
        }
        put(self.b, self.n, c);
        self.n += 1;
    }

    #[inline(never)]
    pub fn s<M: Mem>(&mut self, m: &mut M, xs: &[u8]) {
        if !self.reserve(m, xs.len()) {
            return;
        }
        if let Some(dst) = self.b.get_mut(self.n..self.n + xs.len()) {
            for (d, s) in dst.iter_mut().zip(xs.iter()) {
                *d = *s;
            }
            self.n += xs.len();
        }
    }

    #[inline(never)]
    pub fn u<M: Mem>(&mut self, m: &mut M, mut v: u64) {
        let mut tmp = [0u8; 24];
        let mut k = 0usize;
        loop {
            put(&mut tmp, k, b'0' + (v % 10) as u8);
            k += 1;
            v /= 10;
            if v == 0 {
                break;
            }
        }
        if !self.reserve(m, k) {
            return;
        }
        while k > 0 {
            k -= 1;
            put(self.b, self.n, at(&tmp, k));
            self.n += 1;
        }
    }

    #[inline(never)]
    pub fn i<M: Mem>(&mut self, m: &mut M, v: i64) {
        if v < 0 {
            self.byte(m, b'-');
            self.u(m, v.unsigned_abs());
        } else {
            self.u(m, v as u64);
        }
    }

    /// Formats `tenths` as a decimal with 1 fractional digit (e.g., 24 -> "2.4", 0 -> "0.0").
    pub fn tenths<M: Mem>(&mut self, m: &mut M, tenths: u64) {
        self.u(m, tenths / 10);
        self.byte(m, b'.');
        self.byte(m, b'0' + (tenths % 10) as u8);
    }

    #[inline(never)]
    pub fn json_str<M: Mem>(&mut self, m: &mut M, xs: &[u8]) {
        self.byte(m, b'"');
        for &c in xs {
            match c {
                b'"' => self.s(m, b"\\\""),
                b'\\' => self.s(m, b"\\\\"),
                b'\n' => self.s(m, b"\\n"),
                b'\r' => self.s(m, b"\\r"),
                b'\t' => self.s(m, b"\\t"),
                0x00..=0x1F => {
                    const HEX: &[u8; 16] = b"0123456789abcdef";
                    self.s(m, b"\\u00");
                    self.byte(m, at(HEX, (c >> 4) as usize));
                    self.byte(m, at(HEX, (c & 0x0F) as usize));
                }
                _ => self.byte(m, c),
            }
        }
        self.byte(m, b'"');
    }
}

/// Validates that `s` is valid UTF-8 and contains no NUL or unescaped control chars (< 0x20 except \t/\n/\r).
pub fn is_valid_text(s: &[u8]) -> bool {
    if core::str::from_utf8(s).is_err() {
        return false;
    }
    for &b in s {
        if b < 0x20 && b != b'\t' && b != b'\n' && b != b'\r' {
            return false;
        }
    }
    true
}

// --- Proleptic Gregorian civil calendar (Howard Hinnant's algorithm) ---

pub const EPOCH1900: i64 = -25567; // days from 1970-01-01 to 1900-01-01
pub const EPOCH2000: i64 = 10957;  // days from 1970-01-01 to 2000-01-01
pub const DAYS_1900_TO_2099: u32 = 73049; // 2099-12-31 - 1900-01-01
pub const DAYS_2000_TO_2099: u32 = 36524; // 2099-12-31 - 2000-01-01

pub fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let mp = if m > 2 { m - 3 } else { m + 9 } as u64;
    let doy = (153 * mp + 2) / 5 + d as u64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe as i64 - 719468
}

pub fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    (y + if m <= 2 { 1 } else { 0 }, m as u32, d as u32)
}

pub fn is_leap(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

pub fn days_in_month(y: i64, m: u32) -> u32 {
    const D: [u32; 13] = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if m == 2 && is_leap(y) {
        29
    } else {
        at(&D, m as usize)
    }
}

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

pub fn parse_iso_date(s: &[u8]) -> Option<(i64, u32, u32)> {
    if s.len() != 10 || at(s, 4) != b'-' || at(s, 7) != b'-' {
        return None;
    }
    let y = parse_u32_ascii(s.get(0..4)?)? as i64;
    let m = parse_u32_ascii(s.get(5..7)?)?;
    let d = parse_u32_ascii(s.get(8..10)?)?;
    if !(1..=12).contains(&m) || d < 1 || d > days_in_month(y, m) {
        return None;
    }
    Some((y, m, d))
}

pub fn parse_date_since(s: &[u8], min_y: i64, max_y: i64, epoch: i64) -> Option<u32> {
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
