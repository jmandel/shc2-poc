//! Non-panicking utilities, arena containers, exact Decimal, and FHIR date helpers.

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

/// Arena-backed byte slice reference (`offset`, `len` into a byte pool or arena slice).
#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct StrRef {
    pub off: u32,
    pub len: u32,
}
impl Pod for StrRef {}

impl StrRef {
    pub const EMPTY: Self = Self { off: 0, len: 0 };
    #[inline(always)]
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }
}

/// Growable byte buffer backed by Arena.
pub struct Buf {
    pub b: &'static mut [u8],
    pub n: usize,
    pub oom: bool,
}
impl Buf {
    pub fn new<M: Mem>(m: &mut M, cap: usize) -> R<Self> {
        Ok(Self { b: alloc(m, cap.max(16))?, n: 0, oom: false })
    }
    pub fn as_slice(&self) -> &[u8] {
        self.b.get(..self.n).unwrap_or(&[])
    }
    pub fn slice_ref(&self, r: StrRef) -> &[u8] {
        let start = r.off as usize;
        let end = start.saturating_add(r.len as usize);
        self.b.get(start..end).unwrap_or(&[])
    }
    pub fn reserve<M: Mem>(&mut self, m: &mut M, extra: usize) -> R<()> {
        let need = self.n.saturating_add(extra);
        if need <= self.b.len() {
            return Ok(());
        }
        let mut nc = self.b.len().max(64);
        while nc < need {
            nc = nc.saturating_mul(2);
            if nc == usize::MAX || nc > 16 * 1024 * 1024 {
                return Err(limit("buffer limit exceeded"));
            }
        }
        let nb = alloc::<M, u8>(m, nc)?;
        for (d, s) in nb.iter_mut().zip(self.b.get(..self.n).unwrap_or(&[]).iter()) {
            *d = *s;
        }
        self.b = nb;
        Ok(())
    }
    #[inline(never)]
    pub fn byte<M: Mem>(&mut self, m: &mut M, c: u8) -> R<()> {
        self.reserve(m, 1)?;
        put(self.b, self.n, c);
        self.n += 1;
        Ok(())
    }
    #[inline(never)]
    pub fn s<M: Mem>(&mut self, m: &mut M, xs: &[u8]) -> R<()> {
        self.reserve(m, xs.len())?;
        if let Some(dst) = self.b.get_mut(self.n..self.n + xs.len()) {
            for (d, c) in dst.iter_mut().zip(xs.iter()) {
                *d = *c;
            }
            self.n += xs.len();
        }
        Ok(())
    }
    pub fn push_str<M: Mem>(&mut self, m: &mut M, xs: &[u8]) -> R<StrRef> {
        let off = self.n as u32;
        self.s(m, xs)?;
        Ok(StrRef { off, len: xs.len() as u32 })
    }
    #[inline(never)]
    pub fn u<M: Mem>(&mut self, m: &mut M, mut v: u64) -> R<()> {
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
        self.reserve(m, k)?;
        while k > 0 {
            k -= 1;
            put(self.b, self.n, at(&tmp, k));
            self.n += 1;
        }
        Ok(())
    }
    pub fn u_pad2<M: Mem>(&mut self, m: &mut M, v: u32) -> R<()> {
        self.byte(m, b'0' + ((v / 10) % 10) as u8)?;
        self.byte(m, b'0' + (v % 10) as u8)
    }
    pub fn u_pad4<M: Mem>(&mut self, m: &mut M, v: u32) -> R<()> {
        self.byte(m, b'0' + ((v / 1000) % 10) as u8)?;
        self.byte(m, b'0' + ((v / 100) % 10) as u8)?;
        self.byte(m, b'0' + ((v / 10) % 10) as u8)?;
        self.byte(m, b'0' + (v % 10) as u8)
    }
    /// Write a JSON-escaped quoted string.
    #[inline(never)]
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
                0..=0x1f => {
                    self.s(m, b"\\u00")?;
                    const HEX: &[u8] = b"0123456789abcdef";
                    self.byte(m, at(HEX, (c >> 4) as usize))?;
                    self.byte(m, at(HEX, (c & 0xf) as usize))?;
                }
                _ => self.byte(m, c)?,
            }
        }
        self.byte(m, b'"')
    }
    /// Write XML-escaped bytes (inside a JSON string, so also JSON-escaped).
    #[inline(never)]
    pub fn jxml<M: Mem>(&mut self, m: &mut M, xs: &[u8]) -> R<()> {
        for &c in xs {
            match c {
                b'&' => self.s(m, b"&amp;")?,
                b'<' => self.s(m, b"&lt;")?,
                b'>' => self.s(m, b"&gt;")?,
                b'"' => self.s(m, b"&quot;")?,
                b'\\' => self.s(m, b"\\\\")?,
                0..=0x1f => {}
                _ => self.byte(m, c)?,
            }
        }
        Ok(())
    }
    /// Sticky-OOM helpers for compact code generation in JSON/FHIR emitters.
    pub fn ws<M: Mem>(&mut self, m: &mut M, xs: &[u8]) {
        if !self.oom && self.s(m, xs).is_err() {
            self.oom = true;
        }
    }
    pub fn wb<M: Mem>(&mut self, m: &mut M, c: u8) {
        if !self.oom && self.byte(m, c).is_err() {
            self.oom = true;
        }
    }
    pub fn wu<M: Mem>(&mut self, m: &mut M, v: u64) {
        if !self.oom && self.u(m, v).is_err() {
            self.oom = true;
        }
    }
    pub fn wjstr<M: Mem>(&mut self, m: &mut M, xs: &[u8]) {
        if !self.oom && self.jstr(m, xs).is_err() {
            self.oom = true;
        }
    }
    pub fn wjxml<M: Mem>(&mut self, m: &mut M, xs: &[u8]) {
        if !self.oom && self.jxml(m, xs).is_err() {
            self.oom = true;
        }
    }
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
        Ok(Self { b: alloc(m, cap)?, n: 0 })
    }
    pub fn as_slice(&self) -> &[T] {
        self.b.get(..self.n).unwrap_or(&[])
    }
    pub fn get(&self, i: usize) -> T {
        at(self.as_slice(), i)
    }
    pub fn push<M: Mem>(&mut self, m: &mut M, v: T) -> R<()> {
        if self.n >= self.b.len() {
            let nc = if self.b.is_empty() { 8 } else { self.b.len().saturating_mul(2) };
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

/// Exact decimal representation (zero floats!): value = (-1)^neg * mantissa / 10^scale.
/// Normalized so trailing decimal zeros are stripped (`scale > 0 && mantissa % 10 == 0` never occurs)
/// and `mantissa == 0` always has `neg == false && scale == 0`.
#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Decimal {
    pub neg: bool,
    pub scale: u8,
    pub mantissa: u64,
}
impl Pod for Decimal {}

impl Decimal {
    pub fn normalize(mut self) -> Self {
        if self.mantissa == 0 {
            return Self { neg: false, scale: 0, mantissa: 0 };
        }
        while self.scale > 0 && self.mantissa % 10 == 0 {
            self.mantissa /= 10;
            self.scale -= 1;
        }
        self
    }

    pub fn write_json<M: Mem>(&self, m: &mut M, out: &mut Buf) -> R<()> {
        let d = self.normalize();
        if d.neg && d.mantissa != 0 {
            out.byte(m, b'-')?;
        }
        if d.scale == 0 {
            return out.u(m, d.mantissa);
        }
        let mut digits = [0u8; 24];
        let mut k = 0usize;
        let mut v = d.mantissa;
        loop {
            put(&mut digits, k, b'0' + (v % 10) as u8);
            k += 1;
            v /= 10;
            if v == 0 {
                break;
            }
        }
        let sc = d.scale as usize;
        if k <= sc {
            out.s(m, b"0.")?;
            for _ in 0..(sc - k) {
                out.byte(m, b'0')?;
            }
            while k > 0 {
                k -= 1;
                out.byte(m, at(&digits, k))?;
            }
        } else {
            let int_len = k - sc;
            for i in 0..int_len {
                out.byte(m, at(&digits, k - 1 - i))?;
            }
            out.byte(m, b'.')?;
            for i in 0..sc {
                out.byte(m, at(&digits, sc - 1 - i))?;
            }
        }
        Ok(())
    }
}

/// Compact representation of a FHIR date (YYYY, YYYY-MM, YYYY-MM-DD, or raw string).
#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct CompactDate {
    /// 0 = empty/none, 1 = YYYY, 2 = YYYY-MM, 3 = YYYY-MM-DD, 4 = raw StrRef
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

pub fn days_in_month(y: u32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

pub fn parse_compact_date<M: Mem>(m: &mut M, pool: &mut Buf, s: &[u8]) -> R<CompactDate> {
    if s.is_empty() {
        return Err(malformed("empty date"));
    }
    if s.len() == 4 {
        if let Some(y) = parse_u32_fixed(s) {
            if y >= 1900 && y <= 2155 {
                return Ok(CompactDate { kind: 1, year_off: (y - 1900) as u8, month: 0, day: 0, raw: StrRef::EMPTY });
            }
        }
    } else if s.len() == 7 && at(s, 4) == b'-' {
        if let (Some(y), Some(mo)) = (
            s.get(0..4).and_then(parse_u32_fixed),
            s.get(5..7).and_then(parse_u32_fixed),
        ) {
            if y >= 1900 && y <= 2155 && mo >= 1 && mo <= 12 {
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
            if y >= 1900 && y <= 2155 && mo >= 1 && mo <= 12 && d >= 1 && d <= days_in_month(y, mo) {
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
    // Validate basic FHIR date/dateTime prefix (4 digits) before storing raw
    if s.len() < 4 || s.get(0..4).and_then(parse_u32_fixed).is_none() {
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

pub fn write_bundle_timestamp<M: Mem>(m: &mut M, out: &mut Buf, pool: &Buf, d: CompactDate) -> R<()> {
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

/// Check valid UTF-8 (strict, non-panicking).
pub fn is_valid_utf8(s: &[u8]) -> bool {
    core::str::from_utf8(s).is_ok()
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
