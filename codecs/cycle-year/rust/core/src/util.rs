//! Errors, memory, byte buffers, integer formatting, dates and the text rules
//! of `vocab.ts` (concept keys, labels). Everything here is total: no indexing
//! that can fail, no division by a possibly-zero value.

/// Result status of the ABI (CODEC-ABI.md); 0 = OK is `Ok`.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum St {
    Malformed = 1,
    Unsupported = 2,
    Limit = 3,
}

/// An error: a status and a static message. An empty message means "the
/// detailed message is in the caller's message buffer".
#[derive(Clone, Copy, Debug)]
pub struct E {
    pub st: St,
    pub msg: &'static str,
}
pub type R<T> = Result<T, E>;
pub const fn malformed(msg: &'static str) -> E {
    E { st: St::Malformed, msg }
}
pub const fn limit(msg: &'static str) -> E {
    E { st: St::Limit, msg }
}

/// Plain-old-data element types the arena hands out (all-zero bytes is a valid value).
pub trait Pod: Copy + Default + 'static {}
impl Pod for u8 {}
impl Pod for u16 {}
impl Pod for u32 {}
impl Pod for u64 {}
impl Pod for i32 {}
impl Pod for i64 {}

/// The only source of memory: zero-initialised slices that are never freed.
/// Implemented by the ABI shim (linear memory) and by native tests.
pub trait Mem {
    fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]>;
    /// The same allocator without a receiver, for structures that grow while a
    /// pass runs (the decision record, the trace).
    fn take_static<T: Pod>(n: usize) -> Option<&'static mut [T]>
    where
        Self: Sized;
    /// Bytes handed out so far (for cost reports).
    fn used(&self) -> usize {
        0
    }
}
pub fn alloc<M: Mem, T: Pod>(m: &mut M, n: usize) -> R<&'static mut [T]> {
    m.take::<T>(n).ok_or(limit("out of memory"))
}

#[inline]
pub fn at<T: Copy + Default>(s: &[T], i: usize) -> T {
    match s.get(i) {
        Some(v) => *v,
        None => T::default(),
    }
}
#[inline]
pub fn put<T>(s: &mut [T], i: usize, v: T) {
    if let Some(x) = s.get_mut(i) {
        *x = v;
    }
}

/// A fixed-capacity byte buffer; writes past capacity are dropped and flagged.
pub struct Buf {
    pub b: &'static mut [u8],
    pub n: usize,
    pub over: bool,
}
impl Buf {
    pub fn new<M: Mem>(m: &mut M, cap: usize) -> R<Buf> {
        Ok(Buf { b: alloc(m, cap)?, n: 0, over: false })
    }
    pub fn empty() -> Buf {
        Buf { b: &mut [], n: 0, over: false }
    }
    pub fn clear(&mut self) {
        self.n = 0;
        self.over = false;
    }
    #[inline]
    pub fn byte(&mut self, c: u8) {
        match self.b.get_mut(self.n) {
            Some(x) => {
                *x = c;
                self.n += 1;
            }
            None => self.over = true,
        }
    }
    pub fn s(&mut self, s: &[u8]) {
        let n = self.n;
        let e = n.wrapping_add(s.len());
        match self.b.get_mut(n..e) {
            Some(dst) => {
                copy_bytes(dst, s);
                self.n = e;
            }
            None => {
                for &c in s {
                    self.byte(c);
                }
            }
        }
    }
    pub fn u(&mut self, v: u64) {
        fmt_u64(v, |c| self.byte(c));
    }
    pub fn i(&mut self, v: i64) {
        if v < 0 {
            self.byte(b'-');
        }
        self.u(v.unsigned_abs());
    }
    pub fn as_slice(&self) -> &[u8] {
        self.b.get(..self.n).unwrap_or(&[])
    }
    /// JSON string body escaping as `JSON.stringify` does for strings the model allows
    /// (no control characters, no lone surrogates): only `"` and `\` are escaped.
    pub fn esc(&mut self, s: &[u8]) {
        for &c in s {
            match c {
                b'"' => self.s(b"\\\""),
                b'\\' => self.s(b"\\\\"),
                0..=0x1f => {
                    self.s(b"\\u00");
                    self.byte(HEX[(c >> 4) as usize & 15]);
                    self.byte(HEX[c as usize & 15]);
                }
                _ => self.byte(c),
            }
        }
    }
}
const HEX: [u8; 16] = *b"0123456789abcdef";

/// Decimal digits of an unsigned integer, most significant first.
pub fn fmt_u64(mut v: u64, mut f: impl FnMut(u8)) {
    let mut d = [0u8; 20];
    let mut n = 0usize;
    loop {
        if let Some(x) = d.get_mut(n) {
            *x = b'0' + (v % 10) as u8;
        }
        n += 1;
        v /= 10;
        if v == 0 || n >= 20 {
            break;
        }
    }
    while n > 0 {
        n -= 1;
        f(at(&d, n));
    }
}

/// `v / 10^scale` in ECMAScript shortest form for |v| < 2^31, scale <= 6
/// (equal to the plain decimal literal with trailing fraction zeros removed).
pub fn fmt_scaled(v: i64, scale: u32, mut f: impl FnMut(u8)) {
    if v < 0 {
        f(b'-');
    }
    let a = v.unsigned_abs();
    let p = 10u64.pow(scale.min(18));
    let int = a.checked_div(p).unwrap_or(a);
    let mut frac = a.checked_rem(p).unwrap_or(0);
    fmt_u64(int, &mut f);
    if frac == 0 {
        return;
    }
    let mut digits = scale;
    while frac % 10 == 0 && digits > 0 {
        frac /= 10;
        digits -= 1;
    }
    f(b'.');
    // print frac with `digits` digits, zero padded on the left
    let mut d = [b'0'; 20];
    let mut i = digits as usize;
    let mut x = frac;
    while i > 0 {
        i -= 1;
        put(&mut d, i, b'0' + (x % 10) as u8);
        x /= 10;
    }
    for k in 0..digits as usize {
        f(at(&d, k));
    }
}

/* ---------------- dates (proleptic Gregorian) ---------------- */

/// Days from 1970-01-01 to y-m-d (Howard Hinnant's days_from_civil).
pub fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}
pub fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}
/// Day number of 2000-01-01 (days since 1970-01-01).
pub const EPOCH2000: i64 = 10957;
/// Last allowed start, 2099-12-31, as days since 2000-01-01.
pub const MAX_START: u32 = 36524;

pub fn push_date(b: &mut Buf, day2000: i64) {
    let (y, m, d) = civil_from_days(day2000 + EPOCH2000);
    let two = |b: &mut Buf, v: u32| {
        b.byte(b'0' + (v / 10 % 10) as u8);
        b.byte(b'0' + (v % 10) as u8);
    };
    let yy = y.clamp(0, 9999) as u32;
    two(b, yy / 100);
    two(b, yy % 100);
    b.byte(b'-');
    two(b, m);
    b.byte(b'-');
    two(b, d);
}
/// Parses "YYYY-MM-DD" exactly like `isDate` (a real calendar date); returns days since 2000-01-01.
pub fn parse_date(s: &[u8]) -> Option<i64> {
    if s.len() != 10 || at(s, 4) != b'-' || at(s, 7) != b'-' {
        return None;
    }
    let num = |a: usize, b: usize| -> Option<u32> {
        let mut v = 0u32;
        for i in a..b {
            let c = at(s, i);
            if !c.is_ascii_digit() {
                return None;
            }
            v = v * 10 + (c - b'0') as u32;
        }
        Some(v)
    };
    let (y, m, d) = (num(0, 4)?, num(5, 7)?, num(8, 10)?);
    if !(1..=12).contains(&m) || d < 1 {
        return None;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    let dim = [31u32, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if d > at(&dim, (m - 1) as usize) {
        return None;
    }
    Some(days_from_civil(y as i64, m, d) - EPOCH2000)
}

/* ---------------- FHIR dates of any precision ---------------- */
// A date YYYY, YYYY-MM or YYYY-MM-DD is kept as the key y * 10000 + m * 100 + d,
// with m and d 0 when absent. Keys order exactly as the date strings do.

fn days_in_month(y: u32, m: u32) -> u32 {
    let leap = (y % 4 == 0 && y % 100 != 0) || y % 400 == 0;
    at(&[31u32, if leap { 29 } else { 28 }, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31], (m.max(1) - 1) as usize)
}
/// `isPartialDate`: the key of YYYY, YYYY-MM (month 01-12) or a calendar date YYYY-MM-DD.
pub fn pdate_parse(s: &[u8]) -> Option<u32> {
    let num = |a: usize, b: usize| -> Option<u32> {
        let mut v = 0u32;
        for i in a..b {
            let c = at(s, i);
            if !c.is_ascii_digit() {
                return None;
            }
            v = v * 10 + (c - b'0') as u32;
        }
        Some(v)
    };
    match s.len() {
        4 => num(0, 4).map(|y| y * 10000),
        7 if at(s, 4) == b'-' => match (num(0, 4), num(5, 7)) {
            (Some(y), Some(m)) if (1..=12).contains(&m) => Some(y * 10000 + m * 100),
            _ => None,
        },
        10 => parse_date(s).and_then(|_| Some(num(0, 4)? * 10000 + num(5, 7)? * 100 + num(8, 10)?)),
        _ => None,
    }
}
/// Whether a key is a valid date of some precision (year 0..9999).
pub fn pdate_valid(k: u32) -> bool {
    let (y, m, d) = (k / 10000, k / 100 % 100, k % 100);
    y <= 9999 && (m == 0 && d == 0 || (1..=12).contains(&m) && (d == 0 || d <= days_in_month(y, m)))
}
/// The first and the last calendar day a key covers, in days since 2000-01-01.
pub fn pdate_first(k: u32) -> i64 {
    let (y, m, d) = (k / 10000, k / 100 % 100, k % 100);
    days_from_civil(y as i64, m.max(1), d.max(1)) - EPOCH2000
}
pub fn pdate_last(k: u32) -> i64 {
    let (y, m, d) = (k / 10000, k / 100 % 100, k % 100);
    if m == 0 {
        days_from_civil(y as i64, 12, 31) - EPOCH2000
    } else if d == 0 {
        days_from_civil(y as i64, m, days_in_month(y, m)) - EPOCH2000
    } else {
        days_from_civil(y as i64, m, d) - EPOCH2000
    }
}
/// The key of a calendar day (days since 2000-01-01).
pub fn day_key(day2000: i64) -> u32 {
    let (y, m, d) = civil_from_days(day2000 + EPOCH2000);
    y.clamp(0, 9999) as u32 * 10000 + m * 100 + d
}
/// The text of a key: YYYY, YYYY-MM or YYYY-MM-DD.
pub fn pdate_text(k: u32, out: &mut [u8; 10]) -> usize {
    let (y, m, d) = (k / 10000 % 10000, k / 100 % 100, k % 100);
    let digits = [y / 1000, y / 100 % 10, y / 10 % 10, y % 10, 10, m / 10, m % 10, 10, d / 10, d % 10];
    for (i, x) in digits.iter().enumerate() {
        put(out, i, if *x == 10 { b'-' } else { b'0' + *x as u8 });
    }
    if m == 0 {
        4
    } else if d == 0 {
        7
    } else {
        10
    }
}

/* ---------------- text rules (vocab.ts) ---------------- */

/// Decodes one UTF-8 scalar at `i` (input already known to be valid UTF-8).
pub fn utf8_at(s: &[u8], i: usize) -> (u32, usize) {
    let b0 = at(s, i) as u32;
    if b0 < 0x80 {
        (b0, 1)
    } else if b0 < 0xE0 {
        (((b0 & 0x1F) << 6) | (at(s, i + 1) as u32 & 0x3F), 2)
    } else if b0 < 0xF0 {
        (((b0 & 0x0F) << 12) | ((at(s, i + 1) as u32 & 0x3F) << 6) | (at(s, i + 2) as u32 & 0x3F), 3)
    } else {
        (
            ((b0 & 0x07) << 18) | ((at(s, i + 1) as u32 & 0x3F) << 12) | ((at(s, i + 2) as u32 & 0x3F) << 6) | (at(s, i + 3) as u32 & 0x3F),
            4,
        )
    }
}
/// ECMAScript `\s` (WhiteSpace + LineTerminator).
pub fn is_js_space(c: u32) -> bool {
    matches!(c, 0x09..=0x0D | 0x20 | 0xA0 | 0x1680 | 0x2000..=0x200A | 0x2028 | 0x2029 | 0x202F | 0x205F | 0x3000 | 0xFEFF)
}
/// Our strings carry a lone surrogate as the 3-byte WTF-8 sequence ED A0..BF xx
/// (only the JSON parser can create one; it is always reported as invalid).
pub fn is_surrogate(c: u32) -> bool {
    (0xD800..=0xDFFF).contains(&c)
}
pub fn count_chars(s: &[u8]) -> usize {
    s.iter().filter(|&&c| (c & 0xC0) != 0x80).count()
}
/// `BAD_CHARS`: C0 controls, DEL, unpaired surrogates.
pub fn has_bad_char(s: &[u8]) -> bool {
    let mut i = 0;
    while i < s.len() {
        let (c, n) = utf8_at(s, i);
        if c < 0x20 || c == 0x7F || is_surrogate(c) {
            return true;
        }
        i += n.max(1);
    }
    false
}
/// FHIR `code` whitespace rule of `conceptProblem`.
pub fn bad_code_space(s: &[u8]) -> bool {
    let mut i = 0;
    let mut prev_space = true; // leading space is an error
    let mut last_space = false;
    while i < s.len() {
        let (c, n) = utf8_at(s, i);
        if c == 0x20 {
            if prev_space {
                return true;
            }
            prev_space = true;
            last_space = true;
        } else if is_js_space(c) {
            return true;
        } else {
            prev_space = false;
            last_space = false;
        }
        i += n.max(1);
    }
    last_space
}
/// `label.trim() !== label`.
pub fn untrimmed(s: &[u8]) -> bool {
    if s.is_empty() {
        return false;
    }
    let (c0, _) = utf8_at(s, 0);
    if is_js_space(c0) {
        return true;
    }
    // last scalar
    let mut j = s.len();
    while j > 0 {
        j -= 1;
        if at(s, j) & 0xC0 != 0x80 {
            break;
        }
    }
    let (cl, _) = utf8_at(s, j);
    is_js_space(cl)
}

/// Verhoeff tables (SNOMED CT check digit).
const VD: [[u8; 10]; 10] = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    [1, 2, 3, 4, 0, 6, 7, 8, 9, 5],
    [2, 3, 4, 0, 1, 7, 8, 9, 5, 6],
    [3, 4, 0, 1, 2, 8, 9, 5, 6, 7],
    [4, 0, 1, 2, 3, 9, 5, 6, 7, 8],
    [5, 9, 8, 7, 6, 0, 4, 3, 2, 1],
    [6, 5, 9, 8, 7, 1, 0, 4, 3, 2],
    [7, 6, 5, 9, 8, 2, 1, 0, 4, 3],
    [8, 7, 6, 5, 9, 3, 2, 1, 0, 4],
    [9, 8, 7, 6, 5, 4, 3, 2, 1, 0],
];
const VP: [[u8; 10]; 8] = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
    [1, 5, 7, 6, 2, 8, 3, 0, 9, 4],
    [5, 8, 0, 3, 7, 9, 6, 1, 4, 2],
    [8, 9, 1, 6, 0, 4, 3, 5, 2, 7],
    [9, 4, 5, 3, 1, 2, 6, 8, 7, 0],
    [4, 2, 8, 6, 5, 7, 3, 9, 0, 1],
    [2, 7, 9, 3, 8, 0, 6, 4, 1, 5],
    [7, 0, 4, 6, 9, 1, 3, 2, 5, 8],
];
const VINV: [u8; 10] = [0, 4, 3, 2, 1, 5, 6, 7, 8, 9];
fn vd(a: u8, b: u8) -> u8 {
    VD.get(a as usize).and_then(|r| r.get(b as usize)).copied().unwrap_or(0)
}
fn vp(i: usize, d: u8) -> u8 {
    VP.get(i % 8).and_then(|r| r.get(d as usize)).copied().unwrap_or(0)
}
/// Verhoeff checksum over decimal digits (rightmost first), 0 when valid.
pub fn verhoeff_ok(digits: &[u8]) -> bool {
    let mut c = 0u8;
    for (i, &ch) in digits.iter().rev().enumerate() {
        c = vd(c, vp(i, ch.wrapping_sub(b'0')));
    }
    c == 0
}
/// The Verhoeff check digit to append to `digits`.
pub fn verhoeff_digit(digits: &[u8]) -> u8 {
    let mut c = 0u8;
    for (i, &ch) in digits.iter().rev().enumerate() {
        c = vd(c, vp(i + 1, ch.wrapping_sub(b'0')));
    }
    at(&VINV, c as usize)
}
/// Why `s` is not a SNOMED CT concept id (`sctidProblem`), or None.
pub fn sctid_problem(s: &[u8]) -> Option<&'static str> {
    if s.is_empty() || !s.iter().all(|c| c.is_ascii_digit()) {
        return Some("is not all digits");
    }
    if s.len() < 6 || s.len() > 18 {
        return Some("has the wrong number of digits (SNOMED CT ids have 6–18)");
    }
    if at(s, 0) == b'0' {
        return Some("has a leading zero");
    }
    if !verhoeff_ok(s) {
        return Some("fails the Verhoeff check digit");
    }
    let p = (at(s, s.len() - 3), at(s, s.len() - 2));
    if !(p == (b'0', b'0') || p == (b'1', b'0')) {
        return Some("has a partition that is not 00 or 10, so it is a description or relationship id, not a concept id");
    }
    None
}
pub fn is_digits(s: &[u8]) -> bool {
    !s.is_empty() && s.iter().all(|c| c.is_ascii_digit())
}
/// `SYSTEM_RE` = ^[A-Za-z][A-Za-z0-9+.-]*:[\x21-\x7e]+$ (and the caller guarantees no '|').
pub fn system_ok(s: &[u8]) -> bool {
    let Some(&c0) = s.first() else { return false };
    if !c0.is_ascii_alphabetic() {
        return false;
    }
    let Some(colon) = s.iter().position(|&c| c == b':') else { return false };
    let scheme_ok = s.get(1..colon).map(|x| x.iter().all(|&c| c.is_ascii_alphanumeric() || c == b'+' || c == b'.' || c == b'-')).unwrap_or(false);
    let rest = s.get(colon + 1..).unwrap_or(&[]);
    scheme_ok && !rest.is_empty() && rest.iter().all(|&c| (0x21..=0x7e).contains(&c))
}
/// LOINC-style mod-10 (Luhn) check digit of a digit string.
pub fn luhn_digit(digits: &[u8]) -> u8 {
    let mut sum = 0u32;
    for (i, &ch) in digits.iter().rev().enumerate() {
        let d = ch.wrapping_sub(b'0') as u32 % 10;
        sum += if i % 2 == 0 {
            let x = d * 2;
            x / 10 + x % 10
        } else {
            d
        };
    }
    ((10 - sum % 10) % 10) as u8
}
pub fn bitlen(v: u64) -> u32 {
    64 - v.leading_zeros()
}
pub fn gcd(mut a: u64, mut b: u64) -> u64 {
    while b != 0 {
        let t = a % b;
        a = b;
        b = t;
    }
    a
}

/// The longest prefix of `s` of at most `n` bytes that ends on a UTF-8 boundary.
pub fn trunc_utf8(s: &[u8], n: usize) -> &[u8] {
    if s.len() <= n {
        return s;
    }
    let mut k = n;
    while k > 0 && at(s, k) & 0xC0 == 0x80 {
        k -= 1;
    }
    s.get(..k).unwrap_or(&[])
}

/// `dst = src` (a single `memory.copy`); a no-op when the lengths differ, so
/// there is no panic path.
#[inline]
pub fn copy_bytes(dst: &mut [u8], src: &[u8]) {
    if dst.len() == src.len() {
        dst.copy_from_slice(src);
    }
}
