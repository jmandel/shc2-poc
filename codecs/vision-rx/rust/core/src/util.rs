//! Non-panicking utilities, arena buffer, bit-level I/O, calendar math, and fixed-point formatting.

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum E {
    // MALFORMED (status 1)
    EmptyInput = 1,
    UnexpectedEof,
    BadPadding,
    TrailingBytes,
    InvalidVersion0,
    BadDate,
    BadExpires,
    BadUtf8,
    BadText,
    BadNpi,
    BadPd,
    BadSpecCount,
    BadPrismCount,
    BadFieldRange,
    NonCanonical,
    BadJsonSyntax,
    UnknownKey,
    DuplicateKey,
    MissingField,
    BadNumber,
    // UNSUPPORTED (status 2)
    UnsupportedVersion,
    UnsupportedPoolMode,
    // LIMIT (status 3)
    OutOfMemory,
}

impl E {
    pub const fn status(self) -> u32 {
        match self {
            E::UnsupportedVersion | E::UnsupportedPoolMode => 2,
            E::OutOfMemory => 3,
            _ => 1,
        }
    }

    pub const fn msg(self) -> &'static str {
        match self {
            E::EmptyInput => "empty input",
            E::UnexpectedEof => "unexpected end of input",
            E::BadPadding => "non-zero trailing padding bits",
            E::TrailingBytes => "trailing unconsumed bytes",
            E::InvalidVersion0 => "invalid format version 0",
            E::BadDate => "invalid date (expected YYYY-MM-DD in 1900-01-01..2155-12-31)",
            E::BadExpires => "expires must be 1..4095 days after dateWritten",
            E::BadUtf8 => "invalid UTF-8 string",
            E::BadText => "invalid or out-of-range text field",
            E::BadNpi => "prescriber.npi must be 10 ASCII digits",
            E::BadPd => "pupillary distance out of range or non-0.5 step",
            E::BadSpecCount => "lensSpecifications must have 1..4 entries",
            E::BadPrismCount => "prism must have 1..2 entries",
            E::BadFieldRange => "optical field value out of range",
            E::NonCanonical => "non-canonical encoding",
            E::BadJsonSyntax => "malformed JSON",
            E::UnknownKey => "unknown JSON field",
            E::DuplicateKey => "duplicate JSON field",
            E::MissingField => "missing required field",
            E::BadNumber => "number out of range or not an exact step multiple",
            E::UnsupportedVersion => "unsupported vision-rx format version",
            E::UnsupportedPoolMode => "unsupported string pool mode",
            E::OutOfMemory => "out of memory",
        }
    }
}

pub type R<T> = Result<T, E>;

pub struct Out {
    pub status: u32,
    pub data: &'static [u8],
}

impl Out {
    pub fn ok(data: &'static [u8]) -> Self {
        Self { status: 0, data }
    }
    pub fn err(e: E) -> Self {
        Self { status: e.status(), data: e.msg().as_bytes() }
    }
}

/// Marker trait for types where all-zero bytes are valid.
pub trait Pod: Copy + Default + 'static {}
impl Pod for u8 {}
impl Pod for u16 {}
impl Pod for u32 {}
impl Pod for u64 {}
impl Pod for i32 {}

pub trait Mem {
    fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]>;
    fn used(&self) -> usize;
}

pub fn alloc<M: Mem, T: Pod>(m: &mut M, n: usize) -> R<&'static mut [T]> {
    m.take::<T>(n).ok_or(E::OutOfMemory)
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

/// Growable byte buffer backed by Arena (never panics, latches OOM flag).
pub struct Buf {
    pub b: &'static mut [u8],
    pub n: usize,
    pub oom: bool,
}

impl Buf {
    pub fn new<M: Mem>(m: &mut M, cap: usize) -> R<Self> {
        Ok(Self { b: alloc(m, cap.max(32))?, n: 0, oom: false })
    }

    pub fn finish(self) -> R<&'static [u8]> {
        if self.oom {
            Err(E::OutOfMemory)
        } else {
            Ok(self.b.get(..self.n).unwrap_or(&[]))
        }
    }

    #[inline(never)]
    pub fn reserve<M: Mem>(&mut self, m: &mut M, extra: usize) -> bool {
        if self.oom {
            return false;
        }
        let Some(need) = self.n.checked_add(extra) else {
            self.oom = true;
            return false;
        };
        if need <= self.b.len() {
            return true;
        }
        let mut nc = self.b.len().max(32);
        while nc < need {
            let Some(next) = nc.checked_mul(2) else {
                self.oom = true;
                return false;
            };
            nc = next;
        }
        let Some(nb) = m.take::<u8>(nc) else {
            self.oom = true;
            return false;
        };
        for (d, s) in nb.iter_mut().zip(self.b.iter()) {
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
    pub fn s<M: Mem>(&mut self, m: &mut M, bytes: &[u8]) {
        if !self.reserve(m, bytes.len()) {
            return;
        }
        for (i, &b) in bytes.iter().enumerate() {
            put(self.b, self.n + i, b);
        }
        self.n += bytes.len();
    }

    #[inline(never)]
    pub fn u<M: Mem>(&mut self, m: &mut M, mut v: u64) {
        let mut tmp = [0u8; 20];
        let mut len = 0usize;
        if v == 0 {
            self.byte(m, b'0');
            return;
        }
        while v > 0 {
            put(&mut tmp, len, b'0' + (v % 10) as u8);
            v /= 10;
            len += 1;
        }
        if !self.reserve(m, len) {
            return;
        }
        let mut i = len;
        while i > 0 {
            i -= 1;
            put(self.b, self.n, at(&tmp, i));
            self.n += 1;
        }
    }

    #[inline(never)]
    pub fn u_pad<M: Mem>(&mut self, m: &mut M, mut v: u64, width: usize) {
        let mut tmp = [b'0'; 20];
        let w = width.min(20);
        let mut i = w;
        while i > 0 {
            i -= 1;
            put(&mut tmp, i, b'0' + (v % 10) as u8);
            v /= 10;
        }
        self.s(m, tmp.get(..w).unwrap_or(&[]));
    }

    /// Formats a JSON-escaped UTF-8 string with surrounding quotes.
    #[inline(never)]
    pub fn json_str<M: Mem>(&mut self, m: &mut M, s: &[u8]) {
        self.byte(m, b'"');
        for &c in s {
            match c {
                b'"' => self.s(m, b"\\\""),
                b'\\' => self.s(m, b"\\\\"),
                0x08 => self.s(m, b"\\b"),
                0x0c => self.s(m, b"\\f"),
                b'\n' => self.s(m, b"\\n"),
                b'\r' => self.s(m, b"\\r"),
                b'\t' => self.s(m, b"\\t"),
                0x00..=0x1f | 0x7f => {
                    const HEX: &[u8; 16] = b"0123456789abcdef";
                    self.s(m, b"\\u00");
                    self.byte(m, at(HEX, (c >> 4) as usize));
                    self.byte(m, at(HEX, (c & 0x0f) as usize));
                }
                _ => self.byte(m, c),
            }
        }
        self.byte(m, b'"');
    }

    /// Formats signed quarter-units (`q / 4`) with minimal canonical decimals.
    #[inline(never)]
    pub fn quarter<M: Mem>(&mut self, m: &mut M, q: i32) {
        if q < 0 {
            self.byte(m, b'-');
        }
        let a = q.unsigned_abs();
        self.u(m, (a / 4) as u64);
        match a % 4 {
            0 => {}
            1 => self.s(m, b".25"),
            2 => self.s(m, b".5"),
            _ => self.s(m, b".75"),
        }
    }

    /// Formats unsigned half-units (`h / 2`) with minimal canonical decimals.
    #[inline(never)]
    pub fn half<M: Mem>(&mut self, m: &mut M, h: u32) {
        self.u(m, (h / 2) as u64);
        if h % 2 == 1 {
            self.s(m, b".5");
        }
    }

    /// Formats unsigned tenths (`t / 10`) with minimal canonical decimals.
    #[inline(never)]
    pub fn tenth<M: Mem>(&mut self, m: &mut M, t: u32) {
        self.u(m, (t / 10) as u64);
        let f = t % 10;
        if f != 0 {
            self.byte(m, b'.');
            self.byte(m, b'0' + f as u8);
        }
    }

    /// Formats unsigned hundredths (`c / 100`) with minimal canonical decimals.
    #[inline(never)]
    pub fn hundredth<M: Mem>(&mut self, m: &mut M, c: u32) {
        self.u(m, (c / 100) as u64);
        let f = c % 100;
        if f != 0 {
            self.byte(m, b'.');
            self.byte(m, b'0' + (f / 10) as u8);
            let d2 = f % 10;
            if d2 != 0 {
                self.byte(m, b'0' + d2 as u8);
            }
        }
    }
}

/// MSB-first bit writer backed by `Buf`.
pub struct BitWriter {
    pub buf: Buf,
    acc: u8,
    bits: u8,
}

impl BitWriter {
    pub fn new<M: Mem>(m: &mut M, cap: usize) -> R<Self> {
        Ok(Self { buf: Buf::new(m, cap)?, acc: 0, bits: 0 })
    }

    #[inline(never)]
    pub fn write_bits<M: Mem>(&mut self, m: &mut M, val: u64, nbits: u8) {
        let mut i = nbits;
        while i > 0 {
            i -= 1;
            let bit = ((val >> i) & 1) as u8;
            self.acc = (self.acc << 1) | bit;
            self.bits += 1;
            if self.bits == 8 {
                self.buf.byte(m, self.acc);
                self.acc = 0;
                self.bits = 0;
            }
        }
    }

    #[inline(never)]
    pub fn write_bytes<M: Mem>(&mut self, m: &mut M, bytes: &[u8]) {
        for &b in bytes {
            self.write_bits(m, b as u64, 8);
        }
    }

    pub fn finish<M: Mem>(mut self, m: &mut M) -> R<&'static [u8]> {
        if self.bits > 0 {
            let padded = self.acc << (8 - self.bits);
            self.buf.byte(m, padded);
        }
        self.buf.finish()
    }
}

/// MSB-first bit reader with strict bounds and canonical padding checks.
pub struct BitReader<'a> {
    data: &'a [u8],
    bit_pos: usize,
    total_bits: usize,
}

impl<'a> BitReader<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Self { data, bit_pos: 0, total_bits: data.len().saturating_mul(8) }
    }

    #[inline(never)]
    pub fn read_bits(&mut self, nbits: u8) -> R<u64> {
        let n = nbits as usize;
        if self.bit_pos.saturating_add(n) > self.total_bits {
            return Err(E::UnexpectedEof);
        }
        let mut val = 0u64;
        for _ in 0..n {
            let byte_idx = self.bit_pos >> 3;
            let shift = 7 - (self.bit_pos & 7);
            let bit = ((at(self.data, byte_idx) >> shift) & 1) as u64;
            val = (val << 1) | bit;
            self.bit_pos += 1;
        }
        Ok(val)
    }

    #[inline(never)]
    pub fn read_bytes(&mut self, dst: &mut [u8], len: usize) -> R<()> {
        if len > dst.len() {
            return Err(E::BadText);
        }
        for i in 0..len {
            let b = self.read_bits(8)? as u8;
            put(dst, i, b);
        }
        Ok(())
    }

    /// Enforces zero-padded final byte and no trailing unconsumed bytes.
    pub fn finish(&mut self) -> R<()> {
        let rem_in_byte = (8 - (self.bit_pos & 7)) & 7;
        if rem_in_byte > 0 {
            let pad = self.read_bits(rem_in_byte as u8)?;
            if pad != 0 {
                return Err(E::BadPadding);
            }
        }
        if self.bit_pos != self.total_bits {
            return Err(E::TrailingBytes);
        }
        Ok(())
    }
}

// --- Calendar date utilities (1900-01-01 .. 2155-12-31) ---

pub const MAX_DATE_DAYS: u32 = 93_501; // 2155-12-31

pub const fn is_leap(y: u32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)
}

pub const fn days_in_month(y: u32, m: u32) -> u32 {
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

fn digit(b: u8) -> Option<u32> {
    if b >= b'0' && b <= b'9' {
        Some((b - b'0') as u32)
    } else {
        None
    }
}

#[inline(never)]
pub fn parse_date_days(s: &[u8]) -> R<u32> {
    if s.len() != 10 || at(s, 4) != b'-' || at(s, 7) != b'-' {
        return Err(E::BadDate);
    }
    let y = digit(at(s, 0)).ok_or(E::BadDate)? * 1000
        + digit(at(s, 1)).ok_or(E::BadDate)? * 100
        + digit(at(s, 2)).ok_or(E::BadDate)? * 10
        + digit(at(s, 3)).ok_or(E::BadDate)?;
    let m = digit(at(s, 5)).ok_or(E::BadDate)? * 10 + digit(at(s, 6)).ok_or(E::BadDate)?;
    let d = digit(at(s, 8)).ok_or(E::BadDate)? * 10 + digit(at(s, 9)).ok_or(E::BadDate)?;

    if y < 1900 || y > 2155 || m < 1 || m > 12 || d < 1 || d > days_in_month(y, m) {
        return Err(E::BadDate);
    }
    let mut days = 0u32;
    let mut yr = 1900u32;
    while yr < y {
        days += if is_leap(yr) { 366 } else { 365 };
        yr += 1;
    }
    let mut mo = 1u32;
    while mo < m {
        days += days_in_month(y, mo);
        mo += 1;
    }
    Ok(days + (d - 1))
}

#[inline(never)]
pub fn format_date_days(mut days: u32, out: &mut [u8; 10]) -> R<()> {
    if days > MAX_DATE_DAYS {
        return Err(E::BadDate);
    }
    let mut y = 1900u32;
    loop {
        let yd = if is_leap(y) { 366 } else { 365 };
        if days < yd {
            break;
        }
        days -= yd;
        y += 1;
    }
    let mut m = 1u32;
    loop {
        let md = days_in_month(y, m);
        if days < md {
            break;
        }
        days -= md;
        m += 1;
    }
    let d = days + 1;
    put(out, 0, b'0' + ((y / 1000) % 10) as u8);
    put(out, 1, b'0' + ((y / 100) % 10) as u8);
    put(out, 2, b'0' + ((y / 10) % 10) as u8);
    put(out, 3, b'0' + (y % 10) as u8);
    put(out, 4, b'-');
    put(out, 5, b'0' + ((m / 10) % 10) as u8);
    put(out, 6, b'0' + (m % 10) as u8);
    put(out, 7, b'-');
    put(out, 8, b'0' + ((d / 10) % 10) as u8);
    put(out, 9, b'0' + (d % 10) as u8);
    Ok(())
}

/// Validates non-empty UTF-8 string with no ASCII control characters.
#[inline(never)]
pub fn validate_text(s: &[u8], max_len: usize) -> R<()> {
    if s.is_empty() || s.len() > max_len {
        return Err(E::BadText);
    }
    if !is_valid_utf8(s) {
        return Err(E::BadUtf8);
    }
    for &b in s {
        if b < 0x20 || b == 0x7f {
            return Err(E::BadText);
        }
    }
    Ok(())
}

/// Compact, zero-panic RFC 3629 UTF-8 validator.
#[inline(never)]
pub fn is_valid_utf8(s: &[u8]) -> bool {
    let mut i = 0usize;
    let n = s.len();
    while i < n {
        let b0 = at(s, i);
        if b0 < 0x80 {
            i += 1;
        } else if (0xC2..=0xDF).contains(&b0) {
            if i + 1 >= n || (at(s, i + 1) & 0xC0) != 0x80 {
                return false;
            }
            i += 2;
        } else if (0xE0..=0xEF).contains(&b0) {
            if i + 2 >= n {
                return false;
            }
            let b1 = at(s, i + 1);
            let b2 = at(s, i + 2);
            let b1_ok = match b0 {
                0xE0 => (0xA0..=0xBF).contains(&b1),
                0xED => (0x80..=0x9F).contains(&b1),
                _ => (0x80..=0xBF).contains(&b1),
            };
            if !b1_ok || (b2 & 0xC0) != 0x80 {
                return false;
            }
            i += 3;
        } else if (0xF0..=0xF4).contains(&b0) {
            if i + 3 >= n {
                return false;
            }
            let b1 = at(s, i + 1);
            let b2 = at(s, i + 2);
            let b3 = at(s, i + 3);
            let b1_ok = match b0 {
                0xF0 => (0x90..=0xBF).contains(&b1),
                0xF4 => (0x80..=0x8F).contains(&b1),
                _ => (0x80..=0xBF).contains(&b1),
            };
            if !b1_ok || (b2 & 0xC0) != 0x80 || (b3 & 0xC0) != 0x80 {
                return false;
            }
            i += 4;
        } else {
            return false;
        }
    }
    true
}
