//! Zero-panic, zero-float utilities, arena byte buffer, UTF-8 checks, and calendar math.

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

pub struct Out {
    pub status: u32,
    pub data: &'static [u8],
}

pub trait Pod: Copy + Default + 'static {}
impl Pod for u8 {}
impl Pod for u16 {}
impl Pod for u32 {}
impl Pod for u64 {}
impl Pod for usize {}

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

/// Arena-backed growable byte buffer with sticky error (never panics, tiny WASM codegen).
pub struct Buf {
    pub b: &'static mut [u8],
    pub n: usize,
    pub err: Option<E>,
}

impl Buf {
    pub fn new<M: Mem>(m: &mut M, cap: usize) -> R<Self> {
        let c = if cap < 32 { 32 } else { cap };
        Ok(Self { b: alloc(m, c)?, n: 0, err: None })
    }

    pub fn into_slice(self) -> &'static [u8] {
        self.b.get(..self.n).unwrap_or(&[])
    }

    pub fn into_result(self) -> R<&'static [u8]> {
        if let Some(e) = self.err {
            Err(e)
        } else {
            Ok(self.b.get(..self.n).unwrap_or(&[]))
        }
    }

    #[inline(never)]
    pub fn reserve<M: Mem>(&mut self, m: &mut M, extra: usize) -> R<()> {
        if let Some(e) = self.err {
            return Err(e);
        }
        let need = match self.n.checked_add(extra) {
            Some(v) => v,
            None => {
                let e = limit("buffer overflow");
                self.err = Some(e);
                return Err(e);
            }
        };
        if need <= self.b.len() {
            return Ok(());
        }
        let mut nc = if self.b.is_empty() { 64 } else { self.b.len() };
        while nc < need {
            nc = match nc.checked_mul(2) {
                Some(v) => v,
                None => {
                    let e = limit("buffer overflow");
                    self.err = Some(e);
                    return Err(e);
                }
            };
        }
        let nb = match alloc::<M, u8>(m, nc) {
            Ok(v) => v,
            Err(e) => {
                self.err = Some(e);
                return Err(e);
            }
        };
        for (d, s) in nb.iter_mut().zip(self.b.iter().take(self.n)) {
            *d = *s;
        }
        self.b = nb;
        Ok(())
    }

    #[inline(never)]
    pub fn byte<M: Mem>(&mut self, m: &mut M, v: u8) -> R<()> {
        self.reserve(m, 1)?;
        put(self.b, self.n, v);
        self.n += 1;
        Ok(())
    }

    #[inline(never)]
    pub fn s<M: Mem>(&mut self, m: &mut M, src: &[u8]) -> R<()> {
        self.reserve(m, src.len())?;
        if let Some(dst) = self.b.get_mut(self.n..self.n + src.len()) {
            for (d, b) in dst.iter_mut().zip(src.iter()) {
                *d = *b;
            }
            self.n += src.len();
            Ok(())
        } else {
            let e = limit("buffer write failed");
            self.err = Some(e);
            Err(e)
        }
    }

    #[inline(never)]
    pub fn ws<M: Mem>(&mut self, m: &mut M, src: &[u8]) {
        let _ = self.s(m, src);
    }

    #[inline(never)]
    pub fn wb<M: Mem>(&mut self, m: &mut M, v: u8) {
        let _ = self.byte(m, v);
    }

    #[inline(never)]
    pub fn wu<M: Mem>(&mut self, m: &mut M, v: u64) {
        let _ = self.u(m, v);
    }

    #[inline(never)]
    pub fn wj<M: Mem>(&mut self, m: &mut M, raw: &[u8]) {
        let _ = self.json_str(m, raw);
    }

    #[inline(never)]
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
        self.s(m, tmp.get(i..).unwrap_or(&[]))
    }

    /// Emits a JSON-escaped string including surrounding double quotes.
    pub fn json_str<M: Mem>(&mut self, m: &mut M, raw: &[u8]) -> R<()> {
        self.byte(m, b'"')?;
        for &c in raw {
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
                    let seq = [
                        b'\\',
                        b'u',
                        b'0',
                        b'0',
                        at(HEX, (c >> 4) as usize),
                        at(HEX, (c & 0x0f) as usize),
                    ];
                    self.s(m, &seq)?;
                }
                _ => self.byte(m, c)?,
            }
        }
        self.byte(m, b'"')
    }
}

/// Strict RFC-3629 UTF-8 validator with ASCII control-char rejection (zero panic, tiny code size).
pub fn validate_text(bytes: &[u8], max_len: usize) -> R<()> {
    if bytes.is_empty() || bytes.len() > max_len {
        return Err(malformed("text length out of range"));
    }
    let mut i = 0;
    while i < bytes.len() {
        let b0 = at(bytes, i);
        if b0 < 0x80 {
            if b0 < 0x20 || b0 == 0x7f {
                return Err(malformed("control character in text"));
            }
            i += 1;
        } else if (0xC2..=0xDF).contains(&b0) {
            let b1 = bytes.get(i + 1).copied().ok_or(malformed("invalid UTF-8"))?;
            if (b1 & 0xC0) != 0x80 {
                return Err(malformed("invalid UTF-8"));
            }
            i += 2;
        } else if (0xE0..=0xEF).contains(&b0) {
            let b1 = bytes.get(i + 1).copied().ok_or(malformed("invalid UTF-8"))?;
            let b2 = bytes.get(i + 2).copied().ok_or(malformed("invalid UTF-8"))?;
            if (b1 & 0xC0) != 0x80 || (b2 & 0xC0) != 0x80 {
                return Err(malformed("invalid UTF-8"));
            }
            if (b0 == 0xE0 && b1 < 0xA0) || (b0 == 0xED && b1 >= 0xA0) {
                return Err(malformed("invalid UTF-8"));
            }
            i += 3;
        } else if (0xF0..=0xF4).contains(&b0) {
            let b1 = bytes.get(i + 1).copied().ok_or(malformed("invalid UTF-8"))?;
            let b2 = bytes.get(i + 2).copied().ok_or(malformed("invalid UTF-8"))?;
            let b3 = bytes.get(i + 3).copied().ok_or(malformed("invalid UTF-8"))?;
            if (b1 & 0xC0) != 0x80 || (b2 & 0xC0) != 0x80 || (b3 & 0xC0) != 0x80 {
                return Err(malformed("invalid UTF-8"));
            }
            if (b0 == 0xF0 && b1 < 0x90) || (b0 == 0xF4 && b1 >= 0x90) {
                return Err(malformed("invalid UTF-8"));
            }
            i += 4;
        } else {
            return Err(malformed("invalid UTF-8"));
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
    let max_d = days_in_month(y, m);
    if d > max_d {
        return Err(malformed("non-existent calendar date"));
    }
    let y_adj = if m <= 2 { y - 1 } else { y };
    let era = y_adj / 400;
    let yoe = y_adj - era * 400;
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let z = era * 146_097 + doe;
    // 1900-01-01 has z = 693_901
    if z < 693_901 {
        return Err(malformed("date before 1900-01-01"));
    }
    let days = z - 693_901;
    if days > 65_535 {
        return Err(malformed("date after 2079-06-06"));
    }
    Ok(days as u16)
}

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

fn days_in_month(y: u32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Formats days since 1900-01-01 as `YYYY-MM-DD` into a 10-byte buffer.
pub fn fmt_ymd(days: u16, out: &mut [u8; 10]) {
    let z = (days as u64) + 693_901;
    let era = z / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    if m <= 2 {
        y += 1;
    }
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
