//! In-memory DentalChart model and strict zero-panic JSON parser for shc_encode.

use crate::util::*;

pub const MAX_FAMILY: usize = 64;
pub const MAX_GIVEN_COUNT: usize = 4;
pub const MAX_GIVEN_LEN: usize = 48;
pub const MAX_PROVIDER: usize = 80;
pub const MAX_NOTE: usize = 128;
pub const MAX_RESTORATIONS: usize = 6;

/// Tooth status code:
/// 0 = omitted (not charted), 1 = present, 2 = missing, 3 = implant, 4 = unerupted, 5 = root-tip.
pub const ST_OMITTED: u8 = 0;
pub const ST_PRESENT: u8 = 1;
pub const ST_MISSING: u8 = 2;
pub const ST_IMPLANT: u8 = 3;
pub const ST_UNERUPTED: u8 = 4;
pub const ST_ROOT_TIP: u8 = 5;

/// Restorative kind code (0..7):
/// 0=amalgam, 1=composite, 2=crown, 3=veneer, 4=pontic, 5=root-canal, 6=sealant.
pub const RK_AMALGAM: u8 = 0;
pub const RK_COMPOSITE: u8 = 1;
pub const RK_CROWN: u8 = 2;
pub const RK_VENEER: u8 = 3;
pub const RK_PONTIC: u8 = 4;
pub const RK_ROOT_CANAL: u8 = 5;
pub const RK_SEALANT: u8 = 6;

#[derive(Clone, Copy, Default)]
pub struct Restoration {
    pub kind: u8,
    /// 5-bit surface mask (bit0=M, bit1=O, bit2=D, bit3=B, bit4=L); 0 = omitted.
    pub surfaces: u8,
}

#[derive(Clone, Copy, Default)]
pub struct Tooth {
    pub status: u8,
    pub has_probing: bool,
    pub probing: [u8; 6], // 0..=15
    pub has_margin: bool,
    pub margin: [i8; 6],  // -10..=+10
    pub has_bop: bool,
    pub bop_mask: u8,     // bit 0..5 for MB, B, DB, ML, L, DL
    /// 0 = omitted, 1..=4 = grade 0..=3.
    pub mobility: u8,
    /// 0 = omitted, 1..=4 = grade 0..=3.
    pub furcation: u8,
    /// 5-bit active caries surface mask; 0 = none.
    pub caries_mask: u8,
    pub rest_count: u8,
    pub restorations: [Restoration; MAX_RESTORATIONS],
}

pub struct Chart {
    pub family: [u8; MAX_FAMILY],
    pub family_len: u8,
    pub given: [[u8; MAX_GIVEN_LEN]; MAX_GIVEN_COUNT],
    pub given_lens: [u8; MAX_GIVEN_COUNT],
    pub given_count: u8,
    pub has_birth_date: bool,
    pub birth_date_days: u32, // days since 1900-01-01 (0..=73049)
    pub provider: [u8; MAX_PROVIDER],
    pub provider_len: u8,
    pub exam_date_days: u16,  // days since 2000-01-01 (0..=36524)
    pub note: [u8; MAX_NOTE],
    pub note_len: u8,
    pub teeth: [Tooth; 32],
}

impl Default for Chart {
    fn default() -> Self {
        Self {
            family: [0; MAX_FAMILY],
            family_len: 0,
            given: [[0; MAX_GIVEN_LEN]; MAX_GIVEN_COUNT],
            given_lens: [0; MAX_GIVEN_COUNT],
            given_count: 0,
            has_birth_date: false,
            birth_date_days: 0,
            provider: [0; MAX_PROVIDER],
            provider_len: 0,
            exam_date_days: 0,
            note: [0; MAX_NOTE],
            note_len: 0,
            teeth: [Tooth::default(); 32],
        }
    }
}

impl Tooth {
    pub fn sort_restorations(&mut self) {
        let n = (self.rest_count as usize).min(MAX_RESTORATIONS);
        let mut i = 1usize;
        while i < n {
            let key = at(&self.restorations, i);
            let mut j = i;
            while j > 0 {
                let prev = at(&self.restorations, j - 1);
                if key.kind < prev.kind || (key.kind == prev.kind && key.surfaces < prev.surfaces) {
                    put(&mut self.restorations, j, prev);
                    j -= 1;
                } else {
                    break;
                }
            }
            put(&mut self.restorations, j, key);
            i += 1;
        }
    }
}

// --- Zero-panic JSON parser specialized for DentalChart ---

struct Jp<'a> {
    s: &'a [u8],
    p: usize,
}

impl<'a> Jp<'a> {
    fn new(s: &'a [u8]) -> Self {
        Self { s, p: 0 }
    }

    fn ws(&mut self) {
        while self.p < self.s.len() {
            match at(self.s, self.p) {
                b' ' | b'\t' | b'\n' | b'\r' => self.p += 1,
                _ => break,
            }
        }
    }

    fn peek(&mut self) -> Option<u8> {
        self.ws();
        self.s.get(self.p).copied()
    }

    fn expect(&mut self, ch: u8) -> R<()> {
        self.ws();
        if self.s.get(self.p).copied() == Some(ch) {
            self.p += 1;
            Ok(())
        } else {
            Err(malformed("unexpected JSON token"))
        }
    }

    fn hex4(&mut self) -> R<u16> {
        let mut v = 0u16;
        for _ in 0..4 {
            let b = self.s.get(self.p).copied().ok_or(malformed("truncated \\u escape"))?;
            self.p += 1;
            let d = match b {
                b'0'..=b'9' => (b - b'0') as u16,
                b'a'..=b'f' => (b - b'a' + 10) as u16,
                b'A'..=b'F' => (b - b'A' + 10) as u16,
                _ => return Err(malformed("invalid hex digit in \\u escape")),
            };
            v = (v << 4) | d;
        }
        Ok(v)
    }

    fn push_utf8(out: &mut [u8], len: &mut usize, cp: u32) -> R<()> {
        let mut tmp = [0u8; 4];
        let n = if cp < 0x80 {
            put(&mut tmp, 0, cp as u8);
            1
        } else if cp < 0x800 {
            put(&mut tmp, 0, 0xC0 | ((cp >> 6) as u8));
            put(&mut tmp, 1, 0x80 | ((cp & 0x3F) as u8));
            2
        } else if cp < 0x10000 {
            put(&mut tmp, 0, 0xE0 | ((cp >> 12) as u8));
            put(&mut tmp, 1, 0x80 | (((cp >> 6) & 0x3F) as u8));
            put(&mut tmp, 2, 0x80 | ((cp & 0x3F) as u8));
            3
        } else if cp <= 0x10FFFF {
            put(&mut tmp, 0, 0xF0 | ((cp >> 18) as u8));
            put(&mut tmp, 1, 0x80 | (((cp >> 12) & 0x3F) as u8));
            put(&mut tmp, 2, 0x80 | (((cp >> 6) & 0x3F) as u8));
            put(&mut tmp, 3, 0x80 | ((cp & 0x3F) as u8));
            4
        } else {
            return Err(malformed("invalid unicode scalar"));
        };
        if len.saturating_add(n) > out.len() {
            return Err(malformed("string exceeds field length limit"));
        }
        for i in 0..n {
            put(out, *len, at(&tmp, i));
            *len += 1;
        }
        Ok(())
    }

    fn string_into(&mut self, out: &mut [u8]) -> R<usize> {
        self.expect(b'"')?;
        let mut n = 0usize;
        while self.p < self.s.len() {
            let b = at(self.s, self.p);
            self.p += 1;
            if b == b'"' {
                let slice = out.get(..n).unwrap_or(&[]);
                if !is_valid_text(slice) {
                    return Err(malformed("invalid UTF-8 or control char in string"));
                }
                return Ok(n);
            }
            if b == b'\\' {
                let esc = self.s.get(self.p).copied().ok_or(malformed("truncated escape"))?;
                self.p += 1;
                match esc {
                    b'"' | b'\\' | b'/' => {
                        if n >= out.len() { return Err(malformed("string exceeds field limit")); }
                        put(out, n, esc);
                        n += 1;
                    }
                    b'n' => {
                        if n >= out.len() { return Err(malformed("string exceeds field limit")); }
                        put(out, n, b'\n');
                        n += 1;
                    }
                    b'r' => {
                        if n >= out.len() { return Err(malformed("string exceeds field limit")); }
                        put(out, n, b'\r');
                        n += 1;
                    }
                    b't' => {
                        if n >= out.len() { return Err(malformed("string exceeds field limit")); }
                        put(out, n, b'\t');
                        n += 1;
                    }
                    b'u' => {
                        let u1 = self.hex4()?;
                        if (0xD800..=0xDBFF).contains(&u1) {
                            if self.s.get(self.p..self.p + 2) != Some(b"\\u") {
                                return Err(malformed("unpaired UTF-16 high surrogate"));
                            }
                            self.p += 2;
                            let u2 = self.hex4()?;
                            if !(0xDC00..=0xDFFF).contains(&u2) {
                                return Err(malformed("invalid UTF-16 low surrogate"));
                            }
                            let cp = 0x10000 + (((u1 as u32 - 0xD800) << 10) | (u2 as u32 - 0xDC00));
                            Self::push_utf8(out, &mut n, cp)?;
                        } else if (0xDC00..=0xDFFF).contains(&u1) {
                            return Err(malformed("unexpected UTF-16 low surrogate"));
                        } else {
                            Self::push_utf8(out, &mut n, u1 as u32)?;
                        }
                    }
                    _ => return Err(malformed("unsupported JSON escape")),
                }
            } else if b < 0x20 {
                return Err(malformed("unescaped control character in JSON string"));
            } else {
                if n >= out.len() {
                    return Err(malformed("string exceeds field length limit"));
                }
                put(out, n, b);
                n += 1;
            }
        }
        Err(malformed("unterminated JSON string"))
    }

    fn key(&mut self, buf: &mut [u8; 32]) -> R<usize> {
        self.string_into(buf)
    }

    fn int(&mut self) -> R<i32> {
        self.ws();
        let neg = if self.s.get(self.p).copied() == Some(b'-') {
            self.p += 1;
            true
        } else {
            false
        };
        let start = self.p;
        let mut val = 0i32;
        while self.p < self.s.len() {
            let b = at(self.s, self.p);
            if b.is_ascii_digit() {
                val = val
                    .checked_mul(10)
                    .and_then(|x| x.checked_add((b - b'0') as i32))
                    .ok_or(malformed("integer overflow"))?;
                self.p += 1;
            } else {
                break;
            }
        }
        if self.p == start {
            return Err(malformed("expected integer"));
        }
        if let Some(b'.' | b'e' | b'E') = self.s.get(self.p).copied() {
            return Err(malformed("expected integer, got float"));
        }
        Ok(if neg { -val } else { val })
    }

    fn boolean(&mut self) -> R<bool> {
        self.ws();
        if self.s.get(self.p..self.p + 4) == Some(b"true") {
            self.p += 4;
            Ok(true)
        } else if self.s.get(self.p..self.p + 5) == Some(b"false") {
            self.p += 5;
            Ok(false)
        } else {
            Err(malformed("expected boolean"))
        }
    }

    fn surfaces(&mut self) -> R<u8> {
        self.expect(b'[')?;
        let mut mask = 0u8;
        let mut count = 0u8;
        if self.peek() == Some(b']') {
            return Err(malformed("surfaces array must not be empty"));
        }
        loop {
            let mut sb = [0u8; 8];
            let sl = self.string_into(&mut sb)?;
            let bit = match sb.get(..sl) {
                Some(b"M") => 1u8 << 0,
                Some(b"O") => 1u8 << 1,
                Some(b"D") => 1u8 << 2,
                Some(b"B") => 1u8 << 3,
                Some(b"L") => 1u8 << 4,
                _ => return Err(malformed("invalid tooth surface (expected M, O, D, B, or L)")),
            };
            if (mask & bit) != 0 {
                return Err(malformed("duplicate tooth surface"));
            }
            mask |= bit;
            count += 1;
            if count > 5 {
                return Err(malformed("too many surfaces"));
            }
            match self.peek() {
                Some(b',') => { self.p += 1; }
                Some(b']') => { self.p += 1; break; }
                _ => return Err(malformed("expected ',' or ']' in surfaces")),
            }
        }
        Ok(mask)
    }
}

pub fn parse_model_json(inp: &[u8]) -> R<Chart> {
    let mut jp = Jp::new(inp);
    let mut c = Chart::default();
    let mut has_patient = false;
    let mut has_exam_date = false;
    let mut has_teeth = false;
    let mut has_provider = false;
    let mut has_note = false;

    jp.expect(b'{')?;
    if jp.peek() != Some(b'}') {
        loop {
            let mut kb = [0u8; 32];
            let kl = jp.key(&mut kb)?;
            jp.expect(b':')?;
            match kb.get(..kl) {
                Some(b"patient") => {
                    if has_patient { return Err(malformed("duplicate patient")); }
                    has_patient = true;
                    parse_patient(&mut jp, &mut c)?;
                }
                Some(b"provider") => {
                    if has_provider { return Err(malformed("duplicate provider")); }
                    has_provider = true;
                    parse_provider(&mut jp, &mut c)?;
                }
                Some(b"examDate") => {
                    if has_exam_date { return Err(malformed("duplicate examDate")); }
                    has_exam_date = true;
                    let mut db = [0u8; 16];
                    let dl = jp.string_into(&mut db)?;
                    let days = parse_date_since(db.get(..dl).unwrap_or(&[]), 2000, 2099, EPOCH2000)
                        .ok_or(malformed("invalid examDate (expected YYYY-MM-DD in 2000..2099)"))?;
                    c.exam_date_days = days as u16;
                }
                Some(b"teeth") => {
                    if has_teeth { return Err(malformed("duplicate teeth")); }
                    has_teeth = true;
                    parse_teeth(&mut jp, &mut c)?;
                }
                Some(b"note") => {
                    if has_note { return Err(malformed("duplicate note")); }
                    has_note = true;
                    let nl = jp.string_into(&mut c.note)?;
                    if nl == 0 {
                        return Err(malformed("note must not be empty when present"));
                    }
                    c.note_len = nl as u8;
                }
                _ => return Err(malformed("unknown top-level field in DentalChart")),
            }
            match jp.peek() {
                Some(b',') => { jp.p += 1; }
                Some(b'}') => { jp.p += 1; break; }
                _ => return Err(malformed("expected ',' or '}' in DentalChart")),
            }
        }
    } else {
        jp.p += 1;
    }

    jp.ws();
    if jp.p != jp.s.len() {
        return Err(malformed("trailing data after JSON object"));
    }
    if !has_patient || !has_exam_date || !has_teeth {
        return Err(malformed("DentalChart requires patient, examDate, and teeth"));
    }
    Ok(c)
}

fn parse_patient(jp: &mut Jp<'_>, c: &mut Chart) -> R<()> {
    jp.expect(b'{')?;
    let mut seen_family = false;
    let mut seen_given = false;
    let mut seen_bd = false;
    if jp.peek() != Some(b'}') {
        loop {
            let mut kb = [0u8; 32];
            let kl = jp.key(&mut kb)?;
            jp.expect(b':')?;
            match kb.get(..kl) {
                Some(b"family") => {
                    if seen_family { return Err(malformed("duplicate patient.family")); }
                    seen_family = true;
                    let fl = jp.string_into(&mut c.family)?;
                    if fl == 0 { return Err(malformed("patient.family must not be empty")); }
                    c.family_len = fl as u8;
                }
                Some(b"given") => {
                    if seen_given { return Err(malformed("duplicate patient.given")); }
                    seen_given = true;
                    jp.expect(b'[')?;
                    if jp.peek() == Some(b']') {
                        return Err(malformed("patient.given must not be empty when present"));
                    }
                    let mut gc = 0usize;
                    loop {
                        if gc >= MAX_GIVEN_COUNT {
                            return Err(malformed("patient.given exceeds 4 entries"));
                        }
                        let mut gb = [0u8; MAX_GIVEN_LEN];
                        let gl = jp.string_into(&mut gb)?;
                        if gl == 0 { return Err(malformed("patient.given entry must not be empty")); }
                        if let Some(slot) = c.given.get_mut(gc) {
                            *slot = gb;
                        }
                        put(&mut c.given_lens, gc, gl as u8);
                        gc += 1;
                        match jp.peek() {
                            Some(b',') => { jp.p += 1; }
                            Some(b']') => { jp.p += 1; break; }
                            _ => return Err(malformed("expected ',' or ']' in patient.given")),
                        }
                    }
                    c.given_count = gc as u8;
                }
                Some(b"birthDate") => {
                    if seen_bd { return Err(malformed("duplicate patient.birthDate")); }
                    seen_bd = true;
                    let mut db = [0u8; 16];
                    let dl = jp.string_into(&mut db)?;
                    let days = parse_date_since(db.get(..dl).unwrap_or(&[]), 1900, 2099, EPOCH1900)
                        .ok_or(malformed("invalid patient.birthDate"))?;
                    c.has_birth_date = true;
                    c.birth_date_days = days;
                }
                _ => return Err(malformed("unknown field in patient")),
            }
            match jp.peek() {
                Some(b',') => { jp.p += 1; }
                Some(b'}') => { jp.p += 1; break; }
                _ => return Err(malformed("expected ',' or '}' in patient")),
            }
        }
    } else {
        jp.p += 1;
    }
    Ok(())
}

fn parse_provider(jp: &mut Jp<'_>, c: &mut Chart) -> R<()> {
    jp.expect(b'{')?;
    let mut seen_name = false;
    if jp.peek() != Some(b'}') {
        loop {
            let mut kb = [0u8; 32];
            let kl = jp.key(&mut kb)?;
            jp.expect(b':')?;
            match kb.get(..kl) {
                Some(b"name") => {
                    if seen_name { return Err(malformed("duplicate provider.name")); }
                    seen_name = true;
                    let pl = jp.string_into(&mut c.provider)?;
                    if pl == 0 { return Err(malformed("provider.name must not be empty")); }
                    c.provider_len = pl as u8;
                }
                _ => return Err(malformed("unknown field in provider")),
            }
            match jp.peek() {
                Some(b',') => { jp.p += 1; }
                Some(b'}') => { jp.p += 1; break; }
                _ => return Err(malformed("expected ',' or '}' in provider")),
            }
        }
    } else {
        jp.p += 1;
    }
    if !seen_name {
        return Err(malformed("provider requires name"));
    }
    Ok(())
}

fn parse_teeth(jp: &mut Jp<'_>, c: &mut Chart) -> R<()> {
    jp.expect(b'[')?;
    if jp.peek() == Some(b']') {
        jp.p += 1;
        return Ok(());
    }
    let mut seen_mask = 0u32;
    loop {
        let (tooth_num, tooth) = parse_tooth(jp)?;
        let idx = (tooth_num - 1) as usize;
        let bit = 1u32 << idx;
        if (seen_mask & bit) != 0 {
            return Err(malformed("duplicate tooth number"));
        }
        seen_mask |= bit;
        put(&mut c.teeth, idx, tooth);
        match jp.peek() {
            Some(b',') => { jp.p += 1; }
            Some(b']') => { jp.p += 1; break; }
            _ => return Err(malformed("expected ',' or ']' in teeth")),
        }
    }
    Ok(())
}

fn parse_tooth(jp: &mut Jp<'_>) -> R<(u8, Tooth)> {
    jp.expect(b'{')?;
    let mut t = Tooth::default();
    let mut tooth_num = 0u8;
    let mut seen_status = false;
    let mut seen_mob = false;
    let mut seen_furc = false;
    let mut seen_caries = false;
    let mut seen_rest = false;

    if jp.peek() != Some(b'}') {
        loop {
            let mut kb = [0u8; 32];
            let kl = jp.key(&mut kb)?;
            jp.expect(b':')?;
            match kb.get(..kl) {
                Some(b"tooth") => {
                    if tooth_num != 0 { return Err(malformed("duplicate tooth")); }
                    let n = jp.int()?;
                    if !(1..=32).contains(&n) {
                        return Err(malformed("tooth number must be in 1..32"));
                    }
                    tooth_num = n as u8;
                }
                Some(b"status") => {
                    if seen_status { return Err(malformed("duplicate status")); }
                    seen_status = true;
                    let mut sb = [0u8; 16];
                    let sl = jp.string_into(&mut sb)?;
                    t.status = match sb.get(..sl) {
                        Some(b"present") => ST_PRESENT,
                        Some(b"missing") => ST_MISSING,
                        Some(b"implant") => ST_IMPLANT,
                        Some(b"unerupted") => ST_UNERUPTED,
                        Some(b"root-tip") => ST_ROOT_TIP,
                        _ => return Err(malformed("invalid tooth status")),
                    };
                }
                Some(b"probingMm") => {
                    if t.has_probing { return Err(malformed("duplicate probingMm")); }
                    t.has_probing = true;
                    jp.expect(b'[')?;
                    for i in 0..6 {
                        let v = jp.int()?;
                        if !(0..=15).contains(&v) {
                            return Err(malformed("probingMm values must be 0..15"));
                        }
                        put(&mut t.probing, i, v as u8);
                        if i < 5 { jp.expect(b',')?; }
                    }
                    jp.expect(b']')?;
                }
                Some(b"marginMm") => {
                    if t.has_margin { return Err(malformed("duplicate marginMm")); }
                    t.has_margin = true;
                    jp.expect(b'[')?;
                    for i in 0..6 {
                        let v = jp.int()?;
                        if !(-10..=10).contains(&v) {
                            return Err(malformed("marginMm values must be -10..10"));
                        }
                        put(&mut t.margin, i, v as i8);
                        if i < 5 { jp.expect(b',')?; }
                    }
                    jp.expect(b']')?;
                }
                Some(b"bop") => {
                    if t.has_bop { return Err(malformed("duplicate bop")); }
                    t.has_bop = true;
                    jp.expect(b'[')?;
                    let mut bm = 0u8;
                    for i in 0..6 {
                        if jp.boolean()? {
                            bm |= 1u8 << i;
                        }
                        if i < 5 { jp.expect(b',')?; }
                    }
                    jp.expect(b']')?;
                    t.bop_mask = bm;
                }
                Some(b"mobility") => {
                    if seen_mob { return Err(malformed("duplicate mobility")); }
                    seen_mob = true;
                    let v = jp.int()?;
                    if !(0..=3).contains(&v) {
                        return Err(malformed("mobility must be 0..3"));
                    }
                    t.mobility = (v + 1) as u8;
                }
                Some(b"furcation") => {
                    if seen_furc { return Err(malformed("duplicate furcation")); }
                    seen_furc = true;
                    let v = jp.int()?;
                    if !(0..=3).contains(&v) {
                        return Err(malformed("furcation must be 0..3"));
                    }
                    t.furcation = (v + 1) as u8;
                }
                Some(b"caries") => {
                    if seen_caries { return Err(malformed("duplicate caries")); }
                    seen_caries = true;
                    t.caries_mask = jp.surfaces()?;
                }
                Some(b"restorations") => {
                    if seen_rest { return Err(malformed("duplicate restorations")); }
                    seen_rest = true;
                    jp.expect(b'[')?;
                    if jp.peek() == Some(b']') {
                        return Err(malformed("restorations array must not be empty when present"));
                    }
                    let mut rc = 0usize;
                    loop {
                        if rc >= MAX_RESTORATIONS {
                            return Err(malformed("too many restorations on one tooth (max 6)"));
                        }
                        let r = parse_restoration(jp)?;
                        put(&mut t.restorations, rc, r);
                        rc += 1;
                        match jp.peek() {
                            Some(b',') => { jp.p += 1; }
                            Some(b']') => { jp.p += 1; break; }
                            _ => return Err(malformed("expected ',' or ']' in restorations")),
                        }
                    }
                    t.rest_count = rc as u8;
                    t.sort_restorations();
                }
                _ => return Err(malformed("unknown field in ToothFinding")),
            }
            match jp.peek() {
                Some(b',') => { jp.p += 1; }
                Some(b'}') => { jp.p += 1; break; }
                _ => return Err(malformed("expected ',' or '}' in ToothFinding")),
            }
        }
    } else {
        jp.p += 1;
    }

    if tooth_num == 0 || !seen_status {
        return Err(malformed("ToothFinding requires tooth and status"));
    }
    let can_probe = t.status == ST_PRESENT || t.status == ST_IMPLANT;
    if !can_probe && (t.has_probing || t.has_margin || t.has_bop || t.mobility != 0 || t.furcation != 0) {
        return Err(malformed("periodontal findings only allowed on present or implant teeth"));
    }
    if t.caries_mask != 0 && t.status != ST_PRESENT && t.status != ST_ROOT_TIP {
        return Err(malformed("caries only allowed on present or root-tip teeth"));
    }
    if t.rest_count != 0 && t.status == ST_UNERUPTED {
        return Err(malformed("restorations not allowed on unerupted teeth"));
    }
    Ok((tooth_num, t))
}

fn parse_restoration(jp: &mut Jp<'_>) -> R<Restoration> {
    jp.expect(b'{')?;
    let mut r = Restoration::default();
    let mut seen_kind = false;
    let mut seen_surf = false;
    if jp.peek() != Some(b'}') {
        loop {
            let mut kb = [0u8; 32];
            let kl = jp.key(&mut kb)?;
            jp.expect(b':')?;
            match kb.get(..kl) {
                Some(b"kind") => {
                    if seen_kind { return Err(malformed("duplicate restoration.kind")); }
                    seen_kind = true;
                    let mut sb = [0u8; 16];
                    let sl = jp.string_into(&mut sb)?;
                    r.kind = match sb.get(..sl) {
                        Some(b"amalgam") => RK_AMALGAM,
                        Some(b"composite") => RK_COMPOSITE,
                        Some(b"crown") => RK_CROWN,
                        Some(b"veneer") => RK_VENEER,
                        Some(b"pontic") => RK_PONTIC,
                        Some(b"root-canal") => RK_ROOT_CANAL,
                        Some(b"sealant") => RK_SEALANT,
                        _ => return Err(malformed("invalid restoration kind")),
                    };
                }
                Some(b"surfaces") => {
                    if seen_surf { return Err(malformed("duplicate restoration.surfaces")); }
                    seen_surf = true;
                    r.surfaces = jp.surfaces()?;
                }
                _ => return Err(malformed("unknown field in restoration")),
            }
            match jp.peek() {
                Some(b',') => { jp.p += 1; }
                Some(b'}') => { jp.p += 1; break; }
                _ => return Err(malformed("expected ',' or '}' in restoration")),
            }
        }
    } else {
        jp.p += 1;
    }
    if !seen_kind {
        return Err(malformed("restoration requires kind"));
    }
    Ok(r)
}
