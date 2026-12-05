//! Arena memory traits, non-panicking containers, exact zero-float `Decimal`, and CODEC-ABI status codes.

/// CODEC-ABI status codes.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u32)]
pub enum St {
    Ok = 0,
    Malformed = 1,
    Unsupported = 2,
    Limit = 3,
}

#[derive(Clone, Copy, Debug)]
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

/// Codec return record payload (`status`, `data`).
pub struct Out {
    pub status: u32,
    pub data: &'static [u8],
}

/// Build an error `Out` record copying the message into the arena buffer.
pub fn fail<M: Mem>(mem: &mut M, e: E) -> Out {
    let msg = e.msg.as_bytes();
    match Buf::new(mem, msg.len().max(1)) {
        Ok(mut b) => {
            let _ = b.s(mem, msg);
            let n = b.n;
            Out { status: e.st as u32, data: b.b.get(..n).unwrap_or(&[]) }
        }
        Err(_) => Out { status: e.st as u32, data: b"out of memory" },
    }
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

/// Bump-arena allocator interface provided by the WASM shim (or a test arena).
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

/// Arena-backed byte slice reference (`offset`, `len` into a byte pool).
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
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

/// Growable byte buffer backed by a `Mem` arena (never panics).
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

    pub fn into_slice(self) -> &'static [u8] {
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

    #[inline(never)]
    pub fn i<M: Mem>(&mut self, m: &mut M, v: i64) -> R<()> {
        if v < 0 {
            self.byte(m, b'-')?;
            self.u(m, v.unsigned_abs())
        } else {
            self.u(m, v as u64)
        }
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

    /// Write XML-escaped text inside a JSON string literal (JSON + XHTML safe).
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

    /// Sticky-OOM helpers for compact JSON/FHIR emission without verbose `?` chains.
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
    pub fn wi<M: Mem>(&mut self, m: &mut M, v: i64) {
        if !self.oom && self.i(m, v).is_err() {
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

/// Exact decimal representation (zero floats!): `value = (-1)^neg * mantissa / 10^scale`.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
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

/// Check valid UTF-8 (strict, non-panicking).
pub fn is_valid_utf8(s: &[u8]) -> bool {
    core::str::from_utf8(s).is_ok()
}
