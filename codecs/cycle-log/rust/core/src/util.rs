//! Non-panicking utilities, arena containers, calendar arithmetic, and check digits.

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

pub fn map_kit_err(e: shc2_codec_kit::E) -> E {
    let st = match e.st {
        shc2_codec_kit::St::Malformed => St::Malformed,
        shc2_codec_kit::St::Unsupported => St::Unsupported,
        shc2_codec_kit::St::Limit => St::Limit,
        shc2_codec_kit::St::Ok => St::Malformed,
    };
    E { st, msg: e.msg }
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
pub fn bitlen(v: u64) -> u32 {
    if v == 0 { 0 } else { 64 - v.leading_zeros() }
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
    pub fn as_mut_slice(&mut self) -> &mut [T] {
        self.b.get_mut(..self.n).unwrap_or(&mut [])
    }
    pub fn get(&self, i: usize) -> T {
        at(self.as_slice(), i)
    }
    pub fn set(&mut self, i: usize, v: T) {
        put(self.as_mut_slice(), i, v);
    }
    pub fn push<M: Mem>(&mut self, m: &mut M, v: T) -> R<()> {
        if self.n >= self.b.len() {
            let nc = if self.b.is_empty() { 16 } else { self.b.len().saturating_mul(2) };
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

/// Growable byte buffer backed by Arena.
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
            dst.copy_from_slice(xs);
            self.n += xs.len();
        }
        Ok(())
    }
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
            self.byte(m, at(&tmp, k))?;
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
    pub fn json_str<M: Mem>(&mut self, m: &mut M, xs: &[u8]) -> R<()> {
        self.byte(m, b'"')?;
        for &c in xs {
            match c {
                b'"' => self.s(m, b"\\\"")?,
                b'\\' => self.s(m, b"\\\\")?,
                _ => self.byte(m, c)?,
            }
        }
        self.byte(m, b'"')
    }
    pub fn dec_qty<M: Mem>(&mut self, m: &mut M, val: i64, scale: u8) -> R<()> {
        if scale == 0 || val == 0 {
            return self.i(m, val);
        }
        let neg = val < 0;
        let mut mag = val.unsigned_abs();
        let mut sc = scale as usize;
        while sc > 0 && mag % 10 == 0 {
            mag /= 10;
            sc -= 1;
        }
        if neg {
            self.byte(m, b'-')?;
        }
        if sc == 0 {
            return self.u(m, mag);
        }
        const POW10: [u64; 7] = [1, 10, 100, 1000, 10000, 100000, 1000000];
        let sc = sc.min(6);
        let pow = at(&POW10, sc).max(1);
        self.u(m, mag.checked_div(pow).unwrap_or(0))?;
        self.byte(m, b'.')?;
        let mut frac = mag.checked_rem(pow).unwrap_or(0);
        let mut digits = [b'0'; 8];
        for i in (0..sc).rev() {
            put(&mut digits, i, b'0' + (frac % 10) as u8);
            frac /= 10;
        }
        self.s(m, digits.get(..sc).unwrap_or(&[]))
    }
}

/// Reference to a slice inside `StrTab` (packed as u64: off | len << 32).
#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct Sref {
    pub off: u32,
    pub len: u32,
}
impl Pod for Sref {}

pub struct StrTab {
    pub data: Buf,
}
impl StrTab {
    pub fn new<M: Mem>(m: &mut M) -> R<Self> {
        Ok(Self { data: Buf::new(m, 4096)? })
    }
    pub fn add<M: Mem>(&mut self, m: &mut M, s: &[u8]) -> R<Sref> {
        let off = self.data.n as u32;
        self.data.s(m, s)?;
        Ok(Sref { off, len: s.len() as u32 })
    }
    pub fn get(&self, r: Sref) -> &[u8] {
        let a = r.off as usize;
        let b = a.saturating_add(r.len as usize);
        self.data.as_slice().get(a..b).unwrap_or(&[])
    }
}

/// Proleptic Gregorian civil calendar (Howard Hinnant's algorithm).
pub const EPOCH2000: i64 = 10957; // days from 1970-01-01 to 2000-01-01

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
    if m == 2 && is_leap(y) { 29 } else { at(&D, m as usize) }
}

pub fn fmt_date(days_since_2000: u32, out: &mut [u8; 10]) {
    let (y, m, d) = civil_from_days(days_since_2000 as i64 + EPOCH2000);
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

pub fn parse_u64_ascii(s: &[u8]) -> Option<u64> {
    if s.is_empty() {
        return None;
    }
    let mut v = 0u64;
    for &b in s {
        if !b.is_ascii_digit() {
            return None;
        }
        v = v.checked_mul(10)?.checked_add((b - b'0') as u64)?;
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

/// Real Gregorian calendar date YYYY-MM-DD in 2000-01-01..2099-12-31, returned as days since 2000-01-01 (0..=36524).
pub fn parse_cal_date(s: &[u8]) -> Option<u32> {
    let (y, m, d) = parse_iso_date(s)?;
    if !(2000..=2099).contains(&y) {
        return None;
    }
    Some((days_from_civil(y, m, d) - EPOCH2000) as u32)
}

/// FHIR instant YYYY-MM-DDTHH:MM[:SS](Z|±HH:MM) in 2000-01-01..2099-12-31 with Z or quarter-hour UTC offset (never -00:00).
pub fn parse_instant(s: &[u8]) -> Option<(u32, u32)> {
    if s.len() < 17 || at(s, 10) != b'T' {
        return None;
    }
    let day = parse_cal_date(s.get(0..10)?)?;
    let tm = parse_tod(s.get(11..)?)?;
    Some((day, tm))
}

/// FHIR DateTime on the daily timeline (2000-01-01..2099-12-31):
/// `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM[:SS](Z|±HH:MM)`.
pub fn parse_datetime(s: &[u8]) -> Option<(u16, u32)> {
    if s.len() == 10 {
        return Some((parse_cal_date(s)? as u16, TNONE));
    }
    if s.len() >= 17 && at(s, 10) == b'T' {
        let day = parse_cal_date(s.get(0..10)?)? as u16;
        let tm = parse_tod(s.get(11..)?)?;
        return Some((day, tm));
    }
    None
}

/// FHIR dateTime for procedures (1900..2150):
/// `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or `YYYY-MM-DDTHH:MM[:SS](Z|±HH:MM)`.
pub fn parse_fhir_datetime(s: &[u8]) -> Option<(u32, u32)> {
    if s.len() <= 10 {
        return Some((parse_pdate(s)?, TNONE));
    }
    if s.len() >= 17 && at(s, 10) == b'T' {
        let pd = parse_pdate(s.get(0..10)?)?;
        let tm = parse_tod(s.get(11..)?)?;
        return Some((pd, tm));
    }
    None
}

/// FHIR instant spelling YYYY-MM-DDTHH:MM:SS±HH:MM (always with seconds).
pub fn fmt_instant_fhir(day: u32, tm: u32, out: &mut [u8; 25]) {
    let mut db = [0u8; 10];
    let mut tb = [0u8; 14];
    fmt_date(day, &mut db);
    fmt_tod_fhir(tm, &mut tb);
    for i in 0..10 { put(out, i, at(&db, i)); }
    put(out, 10, b'T');
    for i in 0..14 { put(out, 11 + i, at(&tb, i)); }
}

/// Partial date (YYYY, YYYY-MM, YYYY-MM-DD) packed into u32:
/// form (0=none, 1=Y, 2=YM, 3=YMD) << 28 | year << 12 | month << 6 | day.
pub const PDATE_NONE: u32 = 0;
pub fn pack_pdate(form: u8, y: u32, m: u32, d: u32) -> u32 {
    ((form as u32) << 28) | ((y & 0xFFFF) << 12) | ((m & 0x3F) << 6) | (d & 0x3F)
}
pub fn pdate_form(p: u32) -> u8 {
    (p >> 28) as u8
}
pub fn pdate_year(p: u32) -> u32 {
    (p >> 12) & 0xFFFF
}
pub fn pdate_month(p: u32) -> u32 {
    (p >> 6) & 0x3F
}
pub fn pdate_day(p: u32) -> u32 {
    p & 0x3F
}

pub fn parse_pdate(s: &[u8]) -> Option<u32> {
    if s.len() == 4 {
        let y = parse_u32_ascii(s)?;
        if !(1900..=2150).contains(&y) { return None; }
        Some(pack_pdate(1, y, 0, 0))
    } else if s.len() == 7 && at(s, 4) == b'-' {
        let y = parse_u32_ascii(s.get(0..4)?)?;
        let m = parse_u32_ascii(s.get(5..7)?)?;
        if !(1900..=2150).contains(&y) || !(1..=12).contains(&m) { return None; }
        Some(pack_pdate(2, y, m, 0))
    } else if s.len() == 10 {
        let (y, m, d) = parse_iso_date(s)?;
        if !(1900..=2150).contains(&y) { return None; }
        Some(pack_pdate(3, y as u32, m, d))
    } else {
        None
    }
}

pub fn fmt_pdate(p: u32, out: &mut [u8; 10]) -> usize {
    let f = pdate_form(p);
    if f == 0 { return 0; }
    let y = pdate_year(p);
    put(out, 0, b'0' + ((y / 1000) % 10) as u8);
    put(out, 1, b'0' + ((y / 100) % 10) as u8);
    put(out, 2, b'0' + ((y / 10) % 10) as u8);
    put(out, 3, b'0' + (y % 10) as u8);
    if f == 1 { return 4; }
    let m = pdate_month(p);
    put(out, 4, b'-');
    put(out, 5, b'0' + (m / 10) as u8);
    put(out, 6, b'0' + (m % 10) as u8);
    if f == 2 { return 7; }
    let d = pdate_day(p);
    put(out, 7, b'-');
    put(out, 8, b'0' + (d / 10) as u8);
    put(out, 9, b'0' + (d % 10) as u8);
    10
}

pub fn cmp_pdate(a: u32, b: u32) -> core::cmp::Ordering {
    let mut ba = [0u8; 10];
    let mut bb = [0u8; 10];
    let la = fmt_pdate(a, &mut ba);
    let lb = fmt_pdate(b, &mut bb);
    ba.get(..la).unwrap_or(&[]).cmp(bb.get(..lb).unwrap_or(&[]))
}

/// Time of day packed in u32: TNONE = u32::MAX, else (offsetIdx << 17) | secs_of_day (0..86399).
pub const TNONE: u32 = u32::MAX;
pub fn tpack(secs: u32, off_idx: u32) -> u32 {
    (off_idx << 17) | (secs & 0x1FFFF)
}
pub fn tsecs(t: u32) -> u32 {
    t & 0x1FFFF
}
pub fn toff(t: u32) -> u32 {
    t >> 17
}
pub fn toff_min(off_idx: u32) -> i32 {
    let sign = if off_idx >= 60 { -1 } else { 1 };
    let rem = (off_idx % 60) as i32;
    sign * rem * 15
}

pub fn parse_tod(s: &[u8]) -> Option<u32> {
    // HH:MMZ (6), HH:MM:SSZ (9), HH:MM±HH:MM (11), or HH:MM:SS±HH:MM (14)
    let (hh, mm, ss, tz_pos) = if (s.len() == 6 || s.len() == 11) && at(s, 2) == b':' {
        (parse_u32_ascii(s.get(0..2)?)?, parse_u32_ascii(s.get(3..5)?)?, 0u32, 5usize)
    } else if (s.len() == 9 || s.len() == 14) && at(s, 2) == b':' && at(s, 5) == b':' {
        (parse_u32_ascii(s.get(0..2)?)?, parse_u32_ascii(s.get(3..5)?)?, parse_u32_ascii(s.get(6..8)?)?, 8usize)
    } else {
        return None;
    };
    if hh > 23 || mm > 59 || ss > 59 { return None; }
    let off_idx = if s.len() == tz_pos + 1 {
        if at(s, tz_pos) != b'Z' { return None; }
        0u32
    } else {
        let sign = match at(s, tz_pos) {
            b'+' => 0u32,
            b'-' => 1u32,
            _ => return None,
        };
        if at(s, tz_pos + 3) != b':' { return None; }
        let oh = parse_u32_ascii(s.get(tz_pos + 1..tz_pos + 3)?)?;
        let om = parse_u32_ascii(s.get(tz_pos + 4..tz_pos + 6)?)?;
        if oh > 14 || (om != 0 && om != 15 && om != 30 && om != 45) { return None; }
        if sign == 1 && oh == 0 && om == 0 { return None; }
        sign * 60 + oh * 4 + om / 15
    };
    Some(tpack(hh * 3600 + mm * 60 + ss, off_idx))
}

pub fn fmt_tod_fhir(t: u32, out: &mut [u8; 14]) {
    let s = tsecs(t);
    let hh = s / 3600;
    let mm = (s % 3600) / 60;
    let ss = s % 60;
    let oi = toff(t);
    let sign = if oi >= 60 { b'-' } else { b'+' };
    let rem = oi % 60;
    let oh = rem / 4;
    let om = (rem % 4) * 15;
    put(out, 0, b'0' + (hh / 10) as u8);
    put(out, 1, b'0' + (hh % 10) as u8);
    put(out, 2, b':');
    put(out, 3, b'0' + (mm / 10) as u8);
    put(out, 4, b'0' + (mm % 10) as u8);
    put(out, 5, b':');
    put(out, 6, b'0' + (ss / 10) as u8);
    put(out, 7, b'0' + (ss % 10) as u8);
    put(out, 8, sign);
    put(out, 9, b'0' + (oh / 10) as u8);
    put(out, 10, b'0' + (oh % 10) as u8);
    put(out, 11, b':');
    put(out, 12, b'0' + (om / 10) as u8);
    put(out, 13, b'0' + (om % 10) as u8);
}

pub fn cmp_tod(a: u32, b: u32) -> core::cmp::Ordering {
    if a == TNONE && b == TNONE { return core::cmp::Ordering::Equal; }
    if a == TNONE { return core::cmp::Ordering::Less; }
    if b == TNONE { return core::cmp::Ordering::Greater; }
    let sa = tsecs(a) as i32;
    let sb = tsecs(b) as i32;
    let ua = sa - toff_min(toff(a)) * 60;
    let ub = sb - toff_min(toff(b)) * 60;
    ua.cmp(&ub).then(sa.cmp(&sb)).then(toff(a).cmp(&toff(b)))
}

// Verhoeff check digit for SNOMED CT.
const VD: [[u8; 10]; 10] = [
    [0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],
    [5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0],
];
const VP: [[u8; 10]; 8] = [
    [0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],
    [9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8],
];
const VINV: [u8; 10] = [0,4,3,2,1,5,6,7,8,9];

pub fn verhoeff_check(digits_no_check: &[u8]) -> u8 {
    let mut c = 0usize;
    let n = digits_no_check.len();
    for i in 0..n {
        let d = (at(digits_no_check, n - 1 - i).saturating_sub(b'0') as usize).min(9);
        c = at(&at(&VD, c), at(&at(&VP, (i + 1) % 8), d) as usize) as usize;
    }
    at(&VINV, c)
}

pub fn is_valid_sctid(s: &[u8]) -> bool {
    if s.len() < 6 || s.len() > 18 || at(s, 0) == b'0' {
        return false;
    }
    let mut c = 0usize;
    let n = s.len();
    for i in 0..n {
        let b = at(s, n - 1 - i);
        if !b.is_ascii_digit() { return false; }
        let d = (b - b'0') as usize;
        c = at(&at(&VD, c), at(&at(&VP, i % 8), d) as usize) as usize;
    }
    if c != 0 { return false; }
    let p0 = at(s, n - 3);
    let p1 = at(s, n - 2);
    (p0 == b'0' || p0 == b'1') && p1 == b'0'
}

pub fn luhn_check(digits: &[u8]) -> u8 {
    let mut sum = 0u32;
    let mut dbl = true;
    for i in (0..digits.len()).rev() {
        let mut d = (at(digits, i).saturating_sub(b'0')) as u32;
        if dbl {
            d *= 2;
            if d > 9 { d -= 9; }
        }
        sum += d;
        dbl = !dbl;
    }
    ((10 - (sum % 10)) % 10) as u8
}

/// Stable merge sort using Arena scratch (no recursion stack risk; bottom-up).
pub fn sort_by<M: Mem, T: Pod>(m: &mut M, a: &mut [T], mut cmp: impl FnMut(T, T) -> core::cmp::Ordering) -> R<()> {
    let n = a.len();
    if n <= 1 { return Ok(()); }
    if n <= 32 {
        for i in 1..n {
            let x = at(a, i);
            let mut j = i;
            while j > 0 && cmp(x, at(a, j - 1)) == core::cmp::Ordering::Less {
                put(a, j, at(a, j - 1));
                j -= 1;
            }
            put(a, j, x);
        }
        return Ok(());
    }
    let tmp = alloc::<M, T>(m, n)?;
    let mut w = 1usize;
    while w < n {
        let mut i = 0usize;
        while i < n {
            let mid = (i + w).min(n);
            let hi = (i + 2 * w).min(n);
            let (mut l, mut r, mut k) = (i, mid, i);
            while l < mid && r < hi {
                if cmp(at(a, l), at(a, r)) != core::cmp::Ordering::Greater {
                    put(tmp, k, at(a, l));
                    l += 1;
                } else {
                    put(tmp, k, at(a, r));
                    r += 1;
                }
                k += 1;
            }
            while l < mid { put(tmp, k, at(a, l)); l += 1; k += 1; }
            while r < hi { put(tmp, k, at(a, r)); r += 1; k += 1; }
            for idx in i..hi { put(a, idx, at(tmp, idx)); }
            i += 2 * w;
        }
        w <<= 1;
    }
    Ok(())
}
