//! Strict, non-recursive JSON parser + validator for v3 CycleLog input models.
//! Zero unsafe, zero floats, zero panics.

use crate::model::*;
use crate::util::*;
use crate::vocab::*;

struct J<'a> {
    s: &'a [u8],
    p: usize,
}

impl<'a> J<'a> {
    fn new(s: &'a [u8]) -> Self { Self { s, p: 0 } }
    fn ws(&mut self) {
        while self.p < self.s.len() && matches!(at(self.s, self.p), b' ' | b'\t' | b'\n' | b'\r') {
            self.p += 1;
        }
    }
    fn peek(&mut self) -> Option<u8> {
        self.ws();
        self.s.get(self.p).copied()
    }
    fn eat(&mut self, b: u8) -> bool {
        if self.peek() == Some(b) { self.p += 1; true } else { false }
    }
    fn expect(&mut self, b: u8) -> R<()> {
        if self.eat(b) { Ok(()) } else { Err(malformed("unexpected JSON token")) }
    }
    fn finish(&mut self) -> R<()> {
        self.ws();
        if self.p == self.s.len() { Ok(()) } else { Err(malformed("trailing JSON token")) }
    }
    fn null(&mut self) -> bool {
        self.ws();
        if self.s.get(self.p..self.p + 4) == Some(b"null") { self.p += 4; true } else { false }
    }
    fn bool(&mut self) -> R<bool> {
        self.ws();
        if self.s.get(self.p..self.p + 4) == Some(b"true") { self.p += 4; return Ok(true); }
        if self.s.get(self.p..self.p + 5) == Some(b"false") { self.p += 5; return Ok(false); }
        Err(malformed("expected boolean"))
    }
    fn int(&mut self) -> R<i64> {
        self.ws();
        let neg = if self.s.get(self.p) == Some(&b'-') { self.p += 1; true } else { false };
        let start = self.p;
        if self.s.get(self.p) == Some(&b'0') {
            self.p += 1;
            if self.s.get(self.p).map(|b| b.is_ascii_digit()).unwrap_or(false) {
                return Err(malformed("leading zero in integer"));
            }
            if neg { return Err(malformed("-0 is not allowed")); }
        } else {
            while self.s.get(self.p).map(|b| b.is_ascii_digit()).unwrap_or(false) { self.p += 1; }
        }
        if self.p == start { return Err(malformed("expected integer")); }
        if matches!(self.s.get(self.p), Some(b'.' | b'e' | b'E')) {
            return Err(malformed("expected integer, not decimal/exponent"));
        }
        let mut mag = 0u64;
        for &b in self.s.get(start..self.p).unwrap_or(&[]) {
            mag = mag.checked_mul(10).and_then(|x| x.checked_add((b - b'0') as u64)).ok_or(malformed("integer overflow"))?;
        }
        if neg {
            if mag > i64::MAX as u64 { return Err(malformed("integer underflow")); }
            Ok(-(mag as i64))
        } else {
            if mag > i64::MAX as u64 { return Err(malformed("integer overflow")); }
            Ok(mag as i64)
        }
    }
    /// Pure-integer decimal parser: `-?(0|[1-9][0-9]*)(\.[0-9]{1,max_dec})?`.
    /// Rejects `-0`, `-0.0...`, leading zeros, scientific notation, trailing dot, or > max_dec fraction digits.
    /// Returns canonical `(mantissa, scale)` with trailing fractional zeros stripped.
    fn decimal(&mut self, max_dec: u8) -> R<(i64, u8)> {
        self.ws();
        let neg = if self.s.get(self.p) == Some(&b'-') { self.p += 1; true } else { false };
        let int_start = self.p;
        if self.s.get(self.p) == Some(&b'0') {
            self.p += 1;
            if self.s.get(self.p).map(|b| b.is_ascii_digit()).unwrap_or(false) {
                return Err(malformed("leading zero in number"));
            }
        } else {
            while self.s.get(self.p).map(|b| b.is_ascii_digit()).unwrap_or(false) {
                self.p += 1;
            }
        }
        let int_end = self.p;
        if int_end == int_start { return Err(malformed("expected number")); }
        let (frac_start, frac_end) = if self.s.get(self.p) == Some(&b'.') {
            self.p += 1;
            let fs = self.p;
            while self.s.get(self.p).map(|b| b.is_ascii_digit()).unwrap_or(false) {
                self.p += 1;
            }
            let fe = self.p;
            if fe == fs { return Err(malformed("trailing decimal point")); }
            if fe - fs > max_dec as usize { return Err(malformed("too many decimal places")); }
            (fs, fe)
        } else {
            (int_end, int_end)
        };
        if matches!(self.s.get(self.p), Some(b'e' | b'E' | b'.')) {
            return Err(malformed("scientific notation is not allowed"));
        }
        let mut trim_end = frac_end;
        while trim_end > frac_start && at(self.s, trim_end - 1) == b'0' {
            trim_end -= 1;
        }
        let scale = (trim_end - frac_start) as u8;
        let mut mag = 0u64;
        for &b in self.s.get(int_start..int_end).unwrap_or(&[]) {
            mag = mag.checked_mul(10).and_then(|x| x.checked_add((b - b'0') as u64)).ok_or(malformed("number overflow"))?;
        }
        for &b in self.s.get(frac_start..trim_end).unwrap_or(&[]) {
            mag = mag.checked_mul(10).and_then(|x| x.checked_add((b - b'0') as u64)).ok_or(malformed("number overflow"))?;
        }
        if neg && mag == 0 {
            return Err(malformed("-0 is not allowed"));
        }
        if mag > i64::MAX as u64 {
            return Err(malformed("number overflow"));
        }
        Ok((if neg { -(mag as i64) } else { mag as i64 }, scale))
    }
    fn hex4(&mut self) -> R<u16> {
        let mut v = 0u16;
        for _ in 0..4 {
            let b = *self.s.get(self.p).ok_or(malformed("truncated \\u escape"))?;
            self.p += 1;
            let d = match b {
                b'0'..=b'9' => (b - b'0') as u16,
                b'a'..=b'f' => (b - b'a' + 10) as u16,
                b'A'..=b'F' => (b - b'A' + 10) as u16,
                _ => return Err(malformed("bad hex digit in \\u escape")),
            };
            v = (v << 4) | d;
        }
        Ok(v)
    }
    fn str_into<M: Mem>(&mut self, m: &mut M, out: &mut Buf) -> R<()> {
        out.n = 0;
        self.expect(b'"')?;
        while self.p < self.s.len() {
            let b = at(self.s, self.p);
            self.p += 1;
            if b == b'"' {
                if !is_valid_utf8(out.as_slice()) {
                    return Err(malformed("invalid UTF-8 in JSON string"));
                }
                return Ok(());
            }
            if b < 0x20 { return Err(malformed("unescaped control character")); }
            if b != b'\\' {
                out.byte(m, b)?;
                continue;
            }
            let esc = *self.s.get(self.p).ok_or(malformed("truncated escape"))?;
            self.p += 1;
            match esc {
                b'"' => out.byte(m, b'"')?,
                b'\\' => out.byte(m, b'\\')?,
                b'/' => out.byte(m, b'/')?,
                b'b' => out.byte(m, 0x08)?,
                b'f' => out.byte(m, 0x0C)?,
                b'n' => out.byte(m, b'\n')?,
                b'r' => out.byte(m, b'\r')?,
                b't' => out.byte(m, b'\t')?,
                b'u' => {
                    let u1 = self.hex4()?;
                    let cp = if (0xD800..=0xDBFF).contains(&u1) {
                        if self.s.get(self.p..self.p + 2) != Some(b"\\u") { return Err(malformed("unpaired high surrogate")); }
                        self.p += 2;
                        let u2 = self.hex4()?;
                        if !(0xDC00..=0xDFFF).contains(&u2) { return Err(malformed("invalid low surrogate")); }
                        0x10000 + (((u1 as u32 - 0xD800) << 10) | (u2 as u32 - 0xDC00))
                    } else if (0xDC00..=0xDFFF).contains(&u1) {
                        return Err(malformed("unpaired low surrogate"));
                    } else {
                        u1 as u32
                    };
                    if let Some(ch) = char::from_u32(cp) {
                        let mut enc = [0u8; 4];
                        let sl = ch.encode_utf8(&mut enc).as_bytes();
                        out.s(m, sl)?;
                    } else {
                        return Err(malformed("invalid unicode code point"));
                    }
                }
                _ => return Err(malformed("unknown JSON escape")),
            }
        }
        Err(malformed("unterminated JSON string"))
    }
}

#[derive(Clone, Copy, Default)]
struct SeenStr(u32, Sref);
impl Pod for SeenStr {}

struct ParseCtx {
    kb: Buf,
    vb: Buf,
    cckb: Buf,
    ckb: Buf,
    sb: Buf,
    cb: Buf,
    db: Buf,
    tb: Buf,
    seen_disp: Av<SeenStr>,
    seen_text: Av<SeenStr>,
    seen_text_only: Av<u32>,
    facts: usize,
}

impl ParseCtx {
    fn new<M: Mem>(mem: &mut M) -> R<Self> {
        Ok(Self {
            kb: Buf::new(mem, 64)?,
            vb: Buf::new(mem, 256)?,
            cckb: Buf::new(mem, 32)?,
            ckb: Buf::new(mem, 32)?,
            sb: Buf::new(mem, 256)?,
            cb: Buf::new(mem, 256)?,
            db: Buf::new(mem, 256)?,
            tb: Buf::new(mem, 256)?,
            seen_disp: Av::empty(),
            seen_text: Av::empty(),
            seen_text_only: Av::empty(),
            facts: 0,
        })
    }
    fn total_labels(&self) -> usize {
        self.seen_disp.n + self.seen_text.n + self.seen_text_only.n
    }
    fn add_facts(&mut self, n: usize) -> R<()> {
        self.facts = self.facts.saturating_add(n);
        if self.facts > MAX_FACTS {
            return Err(malformed("exceeds 20000 facts"));
        }
        Ok(())
    }
}

fn apply_disp(cs: &mut Concepts, cid: u32, sr: Sref) {
    if sr.len > 0 && cs.list.get(cid as usize).label.len == 0 {
        let mut c = cs.list.get(cid as usize);
        c.label = sr;
        cs.list.set(cid as usize, c);
    }
}

fn apply_text(cs: &mut Concepts, cid: u32, sr: Sref) {
    if sr.len > 0 && cs.list.get(cid as usize).text.len == 0 {
        let mut c = cs.list.get(cid as usize);
        c.text = sr;
        cs.list.set(cid as usize, c);
    }
}

/// Parse a FHIR R4 `CodeableConcept` (`{ coding: [Coding], text? }` or `{ text }`),
/// validate it, check display & text consistency across the card, intern it,
/// and optionally attach its display & text immediately to `cs`.
fn parse_cc<M: Mem>(
    mem: &mut M,
    j: &mut J,
    cs: &mut Concepts,
    ctx: &mut ParseCtx,
    apply_now: bool,
) -> R<(u32, Sref, Sref)> {
    j.expect(b'{')?;
    let (mut has_coding, mut gs, mut gc, mut gd, mut gt) = (false, false, false, false, false);
    if !j.eat(b'}') {
        loop {
            j.str_into(mem, &mut ctx.cckb)?;
            j.expect(b':')?;
            match ctx.cckb.as_slice() {
                b"coding" => {
                    if !j.null() {
                        j.expect(b'[')?;
                        if j.eat(b']') {
                            return Err(malformed("CodeableConcept.coding must be a 1-element array"));
                        }
                        j.expect(b'{')?;
                        gs = false;
                        gc = false;
                        gd = false;
                        if !j.eat(b'}') {
                            loop {
                                j.str_into(mem, &mut ctx.ckb)?;
                                j.expect(b':')?;
                                match ctx.ckb.as_slice() {
                                    b"system" => { j.str_into(mem, &mut ctx.sb)?; gs = true; }
                                    b"code" => { j.str_into(mem, &mut ctx.cb)?; gc = true; }
                                    b"display" => {
                                        if !j.null() {
                                            j.str_into(mem, &mut ctx.db)?;
                                            gd = true;
                                        } else {
                                            gd = false;
                                        }
                                    }
                                    _ => return Err(malformed("Coding: unknown field")),
                                }
                                if !j.eat(b',') { j.expect(b'}')?; break; }
                            }
                        }
                        j.expect(b']')?;
                        has_coding = true;
                    } else {
                        has_coding = false;
                    }
                }
                b"text" => {
                    if !j.null() {
                        j.str_into(mem, &mut ctx.tb)?;
                        gt = true;
                    } else {
                        gt = false;
                    }
                }
                _ => return Err(malformed("CodeableConcept: unknown field")),
            }
            if !j.eat(b',') { j.expect(b'}')?; break; }
        }
    }
    if !has_coding && !gt {
        return Err(malformed("CodeableConcept must have coding and/or text"));
    }
    if gt && !is_valid_text(ctx.tb.as_slice(), 128) {
        return Err(malformed("invalid CodeableConcept.text"));
    }
    if !has_coding {
        let cid = cs.intern_text_only(mem, ctx.tb.as_slice())?;
        if !ctx.seen_text_only.as_slice().contains(&cid) {
            if ctx.total_labels() >= MAX_LABELS {
                return Err(malformed("exceeds 512 distinct escape labels"));
            }
            ctx.seen_text_only.push(mem, cid)?;
        }
        return Ok((cid, Sref::default(), Sref::default()));
    }
    if !(gs && gc) { return Err(malformed("Coding missing system or code")); }
    let sys_b = ctx.sb.as_slice();
    let code_b = ctx.cb.as_slice();
    if !is_valid_uri(sys_b) { return Err(malformed("invalid Coding.system")); }
    if sys_b == SYS_SCT.as_bytes() {
        if !is_valid_sctid(code_b) { return Err(malformed("invalid SNOMED CT code")); }
    } else if !is_valid_fhir_code(code_b) {
        return Err(malformed("invalid Coding.code"));
    }
    if gd && !is_valid_text(ctx.db.as_slice(), 128) {
        return Err(malformed("invalid Coding.display"));
    }
    let cid = cs.intern(mem, sys_b, code_b)?;
    if cs.is_builtin_display(cid) {
        if gt {
            return Err(malformed("text forbidden on built-in concept"));
        }
        return Ok((cid, Sref::default(), Sref::default()));
    }
    let mut disp_sr = Sref::default();
    if gd {
        let mut found_sr: Option<Sref> = None;
        for i in 0..ctx.seen_disp.n {
            let SeenStr(id, sr) = ctx.seen_disp.get(i);
            if id == cid {
                if cs.st.get(sr) != ctx.db.as_slice() {
                    return Err(malformed("conflicting Coding.display"));
                }
                found_sr = Some(sr);
                break;
            }
        }
        disp_sr = match found_sr {
            Some(sr) => sr,
            None => {
                if ctx.total_labels() >= MAX_LABELS {
                    return Err(malformed("exceeds 512 distinct escape labels"));
                }
                let sr = cs.st.add(mem, ctx.db.as_slice())?;
                ctx.seen_disp.push(mem, SeenStr(cid, sr))?;
                sr
            }
        };
    }
    let mut text_sr = Sref::default();
    if gt {
        let mut found_sr: Option<Sref> = None;
        for i in 0..ctx.seen_text.n {
            let SeenStr(id, sr) = ctx.seen_text.get(i);
            if id == cid {
                if cs.st.get(sr) != ctx.tb.as_slice() {
                    return Err(malformed("conflicting CodeableConcept.text"));
                }
                found_sr = Some(sr);
                break;
            }
        }
        text_sr = match found_sr {
            Some(sr) => sr,
            None => {
                if ctx.total_labels() >= MAX_LABELS {
                    return Err(malformed("exceeds 512 distinct escape labels"));
                }
                let sr = cs.st.add(mem, ctx.tb.as_slice())?;
                ctx.seen_text.push(mem, SeenStr(cid, sr))?;
                sr
            }
        };
    }
    if apply_now {
        apply_disp(cs, cid, disp_sr);
        apply_text(cs, cid, text_sr);
    }
    Ok((cid, disp_sr, text_sr))
}

fn parse_temp_hundredths(j: &mut J, lo: i64, hi: i64) -> R<i64> {
    let (v, sc) = j.decimal(2)?;
    let h = v.checked_mul(pow10(2 - sc)).ok_or(malformed("temp overflow"))?;
    if h < lo || h > hi {
        return Err(malformed("temp out of range"));
    }
    Ok(h)
}

fn parse_qty_e6(j: &mut J) -> R<i64> {
    let (v, sc) = j.decimal(6)?;
    let lim = qty_max_for_scale(sc);
    if v.unsigned_abs() > lim as u64 {
        return Err(malformed("quantity out of bounds"));
    }
    v.checked_mul(pow10(6 - sc)).ok_or(malformed("quantity overflow"))
}

pub fn parse_model<M: Mem>(mem: &mut M, input: &[u8]) -> R<(Model, Concepts)> {
    let mut j = J::new(input);
    let mut cs = Concepts::new(mem)?;
    let mut m = Model::new();
    let mut ctx = ParseCtx::new(mem)?;

    j.expect(b'{')?;
    if !j.eat(b'}') {
        loop {
            j.str_into(mem, &mut ctx.kb)?;
            j.expect(b':')?;
            match ctx.kb.as_slice() {
                b"exportedAt" => {
                    if !j.null() {
                        j.str_into(mem, &mut ctx.vb)?;
                        let (d, t) = parse_instant(ctx.vb.as_slice()).ok_or(malformed("invalid exportedAt instant"))?;
                        m.has_exp = true;
                        m.exp_day = d;
                        m.exp_tm = t;
                    }
                }
                b"reduced" => {
                    if !j.null() { m.reduced = j.bool()?; }
                }
                b"patient" => {
                    if !j.null() {
                        m.pat_on = true;
                        j.expect(b'{')?;
                        if !j.eat(b'}') {
                            loop {
                                j.str_into(mem, &mut ctx.kb)?;
                                j.expect(b':')?;
                                match ctx.kb.as_slice() {
                                    b"family" => if !j.null() {
                                        j.str_into(mem, &mut ctx.vb)?;
                                        if !is_valid_text(ctx.vb.as_slice(), 64) { return Err(malformed("invalid patient.family")); }
                                        m.pat_family = cs.st.add(mem, ctx.vb.as_slice())?;
                                    },
                                    b"given" => if !j.null() {
                                        j.expect(b'[')?;
                                        if !j.eat(b']') {
                                            loop {
                                                if m.pat_ngiven >= 3 { return Err(malformed("too many given names")); }
                                                j.str_into(mem, &mut ctx.vb)?;
                                                if !is_valid_text(ctx.vb.as_slice(), 64) { return Err(malformed("invalid patient.given")); }
                                                let sr = cs.st.add(mem, ctx.vb.as_slice())?;
                                                put(&mut m.pat_given, m.pat_ngiven, sr);
                                                m.pat_ngiven += 1;
                                                if !j.eat(b',') { j.expect(b']')?; break; }
                                            }
                                        }
                                    },
                                    b"birthDate" => if !j.null() {
                                        j.str_into(mem, &mut ctx.vb)?;
                                        m.pat_bd = parse_pdate(ctx.vb.as_slice()).ok_or(malformed("invalid patient.birthDate"))?;
                                    },
                                    _ => return Err(malformed("unknown patient field")),
                                }
                                if !j.eat(b',') { j.expect(b'}')?; break; }
                            }
                        }
                    }
                }
                b"source" => {
                    if !j.null() {
                        m.src_on = true;
                        let mut got_name = false;
                        j.expect(b'{')?;
                        if !j.eat(b'}') {
                            loop {
                                j.str_into(mem, &mut ctx.kb)?;
                                j.expect(b':')?;
                                match ctx.kb.as_slice() {
                                    b"name" => {
                                        j.str_into(mem, &mut ctx.vb)?;
                                        if !is_valid_text(ctx.vb.as_slice(), 64) { return Err(malformed("invalid source.name")); }
                                        m.src_name = cs.st.add(mem, ctx.vb.as_slice())?;
                                        got_name = true;
                                    }
                                    b"version" => if !j.null() {
                                        j.str_into(mem, &mut ctx.vb)?;
                                        if !is_valid_text(ctx.vb.as_slice(), 32) { return Err(malformed("invalid source.version")); }
                                        m.src_ver = cs.st.add(mem, ctx.vb.as_slice())?;
                                    },
                                    _ => return Err(malformed("unknown source field")),
                                }
                                if !j.eat(b',') { j.expect(b'}')?; break; }
                            }
                        }
                        if !got_name { return Err(malformed("source missing name")); }
                    }
                }
                b"conditions" => if !j.null() {
                    j.expect(b'[')?;
                    if !j.eat(b']') {
                        loop {
                            ctx.add_facts(1)?;
                            j.expect(b'{')?;
                            let mut co = Cond::default();
                            let mut got_code = false;
                            if !j.eat(b'}') {
                                loop {
                                    j.str_into(mem, &mut ctx.kb)?;
                                    j.expect(b':')?;
                                    match ctx.kb.as_slice() {
                                        b"code" => {
                                            if j.peek() == Some(b'"') {
                                                j.str_into(mem, &mut ctx.vb)?;
                                                let idx = find_str(&COND_NAMES, ctx.vb.as_slice()).ok_or(malformed("invalid ConditionKind"))?;
                                                co.code = at(&cs.cond_tab, idx);
                                            } else {
                                                co.code = parse_cc(mem, &mut j, &mut cs, &mut ctx, true)?.0;
                                            }
                                            got_code = true;
                                        }
                                        b"status" => if !j.null() {
                                            j.str_into(mem, &mut ctx.vb)?;
                                            let idx = find_str(&COND_STATUS_NAMES, ctx.vb.as_slice()).ok_or(malformed("invalid condition status"))?;
                                            co.status = (idx + 1) as u8;
                                        },
                                        b"onset" => if !j.null() {
                                            j.str_into(mem, &mut ctx.vb)?;
                                            co.onset = parse_pdate(ctx.vb.as_slice()).ok_or(malformed("invalid condition onset"))?;
                                        },
                                        _ => return Err(malformed("unknown condition field")),
                                    }
                                    if !j.eat(b',') { j.expect(b'}')?; break; }
                                }
                            }
                            if !got_code { return Err(malformed("condition missing code")); }
                            m.conds.push(mem, co)?;
                            if !j.eat(b',') { j.expect(b']')?; break; }
                        }
                    }
                },
                b"intervals" => if !j.null() {
                    j.expect(b'[')?;
                    if !j.eat(b']') {
                        loop {
                            if m.ivs.n >= MAX_INTERVALS { return Err(malformed("too many intervals")); }
                            ctx.add_facts(1)?;
                            j.expect(b'{')?;
                            let mut iv = Iv { kind: -1, ..Iv::default() };
                            let (mut gk, mut gc, mut gv, mut gs, mut ge) = (false, false, false, false, false);
                            if !j.eat(b'}') {
                                loop {
                                    j.str_into(mem, &mut ctx.kb)?;
                                    j.expect(b':')?;
                                    match ctx.kb.as_slice() {
                                        b"kind" => {
                                            j.str_into(mem, &mut ctx.vb)?;
                                            iv.kind = find_str(&INTERVAL_NAMES, ctx.vb.as_slice()).ok_or(malformed("invalid interval kind"))? as i8;
                                            gk = true;
                                        }
                                        b"code" => { iv.code = parse_cc(mem, &mut j, &mut cs, &mut ctx, true)?.0; gc = true; }
                                        b"value" => { iv.val = parse_cc(mem, &mut j, &mut cs, &mut ctx, true)?.0; gv = true; }
                                        b"start" => {
                                            j.str_into(mem, &mut ctx.vb)?;
                                            iv.start = parse_cal_date(ctx.vb.as_slice()).ok_or(malformed("invalid interval start date"))? as u16;
                                            gs = true;
                                        }
                                        b"end" => {
                                            j.str_into(mem, &mut ctx.vb)?;
                                            iv.end = parse_cal_date(ctx.vb.as_slice()).ok_or(malformed("invalid interval end date"))? as u16;
                                            ge = true;
                                        }
                                        _ => return Err(malformed("unknown interval field")),
                                    }
                                    if !j.eat(b',') { j.expect(b'}')?; break; }
                                }
                            }
                            if !(gs && ge) || iv.end < iv.start { return Err(malformed("bad interval bounds")); }
                            if gk && (gc || gv) { return Err(malformed("interval cannot have both kind and code/value")); }
                            if !gk {
                                if !(gc && gv) { return Err(malformed("interval needs kind or code+value")); }
                                if is_interval_reserved_code(cs.sys_bytes(iv.code), cs.code_bytes(iv.code)) {
                                    return Err(malformed("intervals: reserved or vital-sign code"));
                                }
                                if cs.sys_bytes(iv.code) == SYS_LOINC.as_bytes() && cs.sys_bytes(iv.val) == SYS_LOINC.as_bytes() {
                                    for (ki, &(ic, ivv)) in INTERVAL_PAIRS.iter().enumerate() {
                                        if cs.code_bytes(iv.code) == ic.as_bytes() && cs.code_bytes(iv.val) == ivv.as_bytes() {
                                            iv.kind = ki as i8;
                                            break;
                                        }
                                    }
                                }
                            }
                            m.ivs.push(mem, iv)?;
                            if !j.eat(b',') { j.expect(b']')?; break; }
                        }
                    }
                },
                b"procedures" => if !j.null() {
                    j.expect(b'[')?;
                    if !j.eat(b']') {
                        loop {
                            if m.procs.n >= MAX_PROCS { return Err(malformed("too many procedures")); }
                            ctx.add_facts(1)?;
                            j.expect(b'{')?;
                            let mut pr = Proc { kind: -1, code: 0, date: PDATE_NONE, tm: TNONE };
                            let (mut gc, mut gd) = (false, false);
                            if !j.eat(b'}') {
                                loop {
                                    j.str_into(mem, &mut ctx.kb)?;
                                    j.expect(b':')?;
                                    match ctx.kb.as_slice() {
                                        b"date" => {
                                            j.str_into(mem, &mut ctx.vb)?;
                                            let (pd, tm) = parse_fhir_datetime(ctx.vb.as_slice()).ok_or(malformed("invalid procedure date"))?;
                                            pr.date = pd;
                                            pr.tm = tm;
                                            gd = true;
                                        }
                                        b"code" => {
                                            if j.peek() == Some(b'"') {
                                                j.str_into(mem, &mut ctx.vb)?;
                                                pr.kind = find_str(&PROCEDURE_NAMES, ctx.vb.as_slice()).ok_or(malformed("invalid procedure kind"))? as i8;
                                                pr.code = 0;
                                            } else {
                                                pr.code = parse_cc(mem, &mut j, &mut cs, &mut ctx, true)?.0;
                                                pr.kind = -1;
                                                if cs.list.get(pr.code as usize).is_sct {
                                                    for (ki, &pc) in PROCEDURE_CODES.iter().enumerate() {
                                                        if cs.code_bytes(pr.code) == pc.as_bytes() { pr.kind = ki as i8; break; }
                                                    }
                                                }
                                            }
                                            gc = true;
                                        }
                                        _ => return Err(malformed("unknown procedure field")),
                                    }
                                    if !j.eat(b',') { j.expect(b'}')?; break; }
                                }
                            }
                            if !(gd && gc) { return Err(malformed("incomplete procedure")); }
                            m.procs.push(mem, pr)?;
                            if !j.eat(b',') { j.expect(b']')?; break; }
                        }
                    }
                },
                b"answers" => if !j.null() {
                    j.expect(b'[')?;
                    if !j.eat(b']') {
                        loop {
                            ctx.add_facts(1)?;
                            j.expect(b'{')?;
                            let mut an = Ans { q: 0, day: 0, is_esc: false, val: 0, tm: TNONE };
                            let (mut gq, mut gd, mut gv) = (false, false, false);
                            let mut val_span = (0usize, 0usize);
                            if !j.eat(b'}') {
                                loop {
                                    j.str_into(mem, &mut ctx.kb)?;
                                    j.expect(b':')?;
                                    match ctx.kb.as_slice() {
                                        b"question" => {
                                            j.str_into(mem, &mut ctx.vb)?;
                                            an.q = find_str(&QUESTION_NAMES, ctx.vb.as_slice()).ok_or(malformed("invalid question"))? as u8;
                                            gq = true;
                                        }
                                        b"date" => {
                                            j.str_into(mem, &mut ctx.vb)?;
                                            let (day, tm) = parse_datetime(ctx.vb.as_slice()).ok_or(malformed("invalid answer date"))?;
                                            an.day = day;
                                            an.tm = tm;
                                            gd = true;
                                        }
                                        b"value" => {
                                            j.ws();
                                            let s0 = j.p;
                                            skip_json_val(&mut j)?;
                                            val_span = (s0, j.p);
                                            gv = true;
                                        }
                                        _ => return Err(malformed("unknown answer field")),
                                    }
                                    if !j.eat(b',') { j.expect(b'}')?; break; }
                                }
                            }
                            if !(gq && gd && gv) { return Err(malformed("incomplete answer")); }
                            let mut sub = J::new(j.s.get(val_span.0..val_span.1).unwrap_or(&[]));
                            if let Some((lo, hi, _)) = q_range(an.q as usize) {
                                let v = sub.int()?;
                                sub.finish()?;
                                if v < lo || v > hi { return Err(malformed("numeric answer out of range")); }
                                an.val = v;
                            } else {
                                let ans_list = q_answers(an.q as usize);
                                if sub.peek() == Some(b'"') {
                                    sub.str_into(mem, &mut ctx.vb)?;
                                    sub.finish()?;
                                    let idx = ans_list
                                        .iter()
                                        .position(|&(nm, _)| nm.as_bytes() == ctx.vb.as_slice())
                                        .ok_or(malformed("invalid coded answer"))?;
                                    an.val = idx as i64;
                                } else {
                                    let ck = parse_cc(mem, &mut sub, &mut cs, &mut ctx, true)?.0;
                                    sub.finish()?;
                                    if cs.sys_bytes(ck) == SYS_LOINC.as_bytes() {
                                        if let Some(idx) = ans_list.iter().position(|&(_, lc)| lc.as_bytes() == cs.code_bytes(ck)) {
                                            an.val = idx as i64;
                                        } else { an.is_esc = true; an.val = ck as i64; }
                                    } else { an.is_esc = true; an.val = ck as i64; }
                                }
                            }
                            m.ans.push(mem, an)?;
                            if !j.eat(b',') { j.expect(b']')?; break; }
                        }
                    }
                },
                b"bleeding" => if !j.null() {
                    parse_scalar_obs_arr(mem, &mut j, &mut cs, &mut ctx, &mut m.bleeding, true, |mem, j, cs, ctx| {
                        if j.peek() == Some(b'"') {
                            j.str_into(mem, &mut ctx.vb)?;
                            return Ok(find_str(&BLEEDING_NAMES, ctx.vb.as_slice()).ok_or(malformed("bad bleeding"))? as i64);
                        }
                        let cid = parse_cc(mem, j, cs, ctx, true)?.0;
                        let sb = cs.sys_bytes(cid);
                        let cb = cs.code_bytes(cid);
                        if sb == CS_V2.as_bytes() {
                            match cb {
                                b"flow-none" => return Ok(1),
                                b"flow-spotting" => return Ok(3),
                                b"flow-light" => return Ok(4),
                                b"flow-moderate" => return Ok(5),
                                b"flow-heavy" => return Ok(6),
                                _ => {}
                            }
                        }
                        Ok(-(cid as i64) - 1)
                    })?;
                },
                b"volume" => if !j.null() {
                    parse_scalar_obs_arr(mem, &mut j, &mut cs, &mut ctx, &mut m.volume, false, |_, j, _, _| {
                        let v = j.int()?;
                        if !(0..=500).contains(&v) { return Err(malformed("volume 0..500")); }
                        Ok(v)
                    })?;
                },
                b"pain" => if !j.null() {
                    parse_scalar_obs_arr(mem, &mut j, &mut cs, &mut ctx, &mut m.pain, false, |_, j, _, _| {
                        let v = j.int()?;
                        if !(0..=10).contains(&v) { return Err(malformed("pain 0..10")); }
                        Ok(v)
                    })?;
                },
                b"sleep" => if !j.null() {
                    parse_scalar_obs_arr(mem, &mut j, &mut cs, &mut ctx, &mut m.sleep, false, |_, j, _, _| {
                        let v = j.int()?;
                        if !(0..=1440).contains(&v) { return Err(malformed("sleep 0..1440")); }
                        Ok(v)
                    })?;
                },
                b"pill" => if !j.null() {
                    parse_scalar_obs_arr(mem, &mut j, &mut cs, &mut ctx, &mut m.pill, false, |mem, j, _, ctx| {
                        j.str_into(mem, &mut ctx.vb)?;
                        Ok(find_str(&PILL_NAMES, ctx.vb.as_slice()).ok_or(malformed("bad pill"))? as i64)
                    })?;
                },
                b"mucus" | b"ovulationTest" | b"progesteroneTest" | b"pregnancyTest" | b"sex" | b"mood" | b"energy" => {
                    let sidx = match ctx.kb.as_slice() {
                        b"mucus" => 0, b"ovulationTest" => 1, b"progesteroneTest" => 2, b"pregnancyTest" => 3,
                        b"sex" => 4, b"mood" => 5, _ => 6,
                    };
                    if !j.null() {
                        parse_coded_obs_arr(mem, &mut j, &mut cs, &mut ctx, &mut m.coded[sidx], sidx)?;
                    }
                }
                b"bbt" => if !j.null() {
                    parse_temp_obj(mem, &mut j, &mut cs, &mut ctx, 0, &mut m.bbt_on, &mut m.bbt_degf, &mut false, &mut m.bbt)?;
                },
                b"skinTemp" => if !j.null() {
                    parse_temp_obj(mem, &mut j, &mut cs, &mut ctx, 1, &mut m.skin_on, &mut m.skin_degf, &mut m.skin_abs, &mut m.skin)?;
                },
                b"symptoms" => if !j.null() {
                    parse_set_obs_arr(mem, &mut j, &mut cs, &mut ctx, &mut m.symptoms, true)?;
                },
                b"medications" => if !j.null() {
                    parse_med_arr(mem, &mut j, &mut cs, &mut ctx, &mut m.meds)?;
                },
                b"custom" => if !j.null() {
                    parse_custom_arr(mem, &mut j, &mut cs, &mut ctx, &mut m)?;
                },
                b"shlink" => if !j.null() {
                    let mut jr = shc2_codec_kit::JsonReader::new(j.s.get(j.p..).unwrap_or(&[]));
                    let shl = shc2_codec_kit::parse_shlink_json(&mut jr, mem, &mut m.shl_buf)?;
                    j.p += jr.p;
                    let u = m.shl_buf.slice_ref(shl.url);
                    if u == b"https://" || u.contains(&0) {
                        return Err(malformed("invalid shlink.url"));
                    }
                    if shl.has_flag && m.shl_buf.slice_ref(shl.flag).contains(&0) {
                        return Err(malformed("invalid shlink.flag"));
                    }
                    if shl.has_label && m.shl_buf.slice_ref(shl.label).contains(&0) {
                        return Err(malformed("invalid shlink.label"));
                    }
                    m.shlink = shl;
                },
                _ => return Err(malformed("unknown top-level field")),
            }
            if !j.eat(b',') { j.expect(b'}')?; break; }
        }
    }
    j.finish()?;

    // Validate custom definitions even if a custom series has empty entries
    m.validate_custom_defs(&cs)?;

    // Compute internal dated span from all daily series, intervals, and answers
    if let Some((min_d, max_d)) = m.dated_min_max() {
        let span = (max_d as usize) - (min_d as usize) + 1;
        if span > MAX_DAYS {
            return Err(malformed("dated facts span exceeds 10000 days"));
        }
        m.has_dated = true;
        m.start = min_d as u32;
        m.days = span as u16;
        m.shift_dated_days(min_d);
    } else {
        m.has_dated = false;
        m.start = 0;
        m.days = 0;
    }

    m.normalize(mem, &mut cs)?;
    Ok((m, cs))
}

fn parse_scalar_obs_arr<M: Mem>(
    mem: &mut M,
    j: &mut J,
    cs: &mut Concepts,
    ctx: &mut ParseCtx,
    out: &mut Av<ScalarItem>,
    is_bleeding: bool,
    mut parse_val: impl FnMut(&mut M, &mut J, &mut Concepts, &mut ParseCtx) -> R<i64>,
) -> R<()> {
    j.expect(b'[')?;
    if j.eat(b']') { return Ok(()); }
    loop {
        j.expect(b'{')?;
        let mut day = 0u16;
        let mut tm = TNONE;
        let mut val = 0i64;
        let (mut gd, mut gv) = (false, false);
        if !j.eat(b'}') {
            loop {
                j.str_into(mem, &mut ctx.kb)?;
                j.expect(b':')?;
                match ctx.kb.as_slice() {
                    b"date" => {
                        j.str_into(mem, &mut ctx.vb)?;
                        let (d, t) = parse_datetime(ctx.vb.as_slice()).ok_or(malformed("invalid entry date"))?;
                        day = d;
                        tm = t;
                        gd = true;
                    }
                    b"value" => { val = parse_val(mem, j, cs, ctx)?; gv = true; }
                    _ => return Err(malformed("unknown observation entry field")),
                }
                if !j.eat(b',') { j.expect(b'}')?; break; }
            }
        }
        if !(gd && gv) { return Err(malformed("observation entry missing date or value")); }
        let fc = if is_bleeding && val >= 0 && val != 0 && val != 2 { 2 } else { 1 };
        ctx.add_facts(fc)?;
        out.push(mem, ScalarItem { day, val, tm })?;
        if !j.eat(b',') { j.expect(b']')?; break; }
    }
    Ok(())
}

fn parse_coded_obs_arr<M: Mem>(
    mem: &mut M,
    j: &mut J,
    cs: &mut Concepts,
    ctx: &mut ParseCtx,
    out: &mut Av<ScalarItem>,
    sidx: usize,
) -> R<()> {
    parse_scalar_obs_arr(mem, j, cs, ctx, out, false, |mem, j, cs, ctx| {
        let k = level_count(sidx);
        if j.peek() == Some(b'"') {
            j.str_into(mem, &mut ctx.vb)?;
            for i in 0..k {
                if level_name(sidx, i).as_bytes() == ctx.vb.as_slice() { return Ok(i as i64); }
            }
            return Err(malformed("invalid coded level name"));
        }
        let cid = parse_cc(mem, j, cs, ctx, true)?.0;
        let sb = cs.sys_bytes(cid);
        let cb = cs.code_bytes(cid);
        for i in 0..k {
            let (ls, lc) = level_pair(sidx, i);
            if sb == ls.as_bytes() && cb == lc.as_bytes() { return Ok(i as i64); }
        }
        Ok(-(cid as i64) - 1)
    })
}

fn parse_set_obs_arr<M: Mem>(
    mem: &mut M,
    j: &mut J,
    cs: &mut Concepts,
    ctx: &mut ParseCtx,
    out: &mut Av<SetItem>,
    allow_symptom_kw: bool,
) -> R<()> {
    j.expect(b'[')?;
    if j.eat(b']') { return Ok(()); }
    loop {
        ctx.add_facts(1)?;
        j.expect(b'{')?;
        let mut day = 0u16;
        let mut tm = TNONE;
        let mut cid = 0u32;
        let (mut gd, mut gv) = (false, false);
        if !j.eat(b'}') {
            loop {
                j.str_into(mem, &mut ctx.kb)?;
                j.expect(b':')?;
                match ctx.kb.as_slice() {
                    b"date" => {
                        j.str_into(mem, &mut ctx.vb)?;
                        let (d, t) = parse_datetime(ctx.vb.as_slice()).ok_or(malformed("invalid entry date"))?;
                        day = d;
                        tm = t;
                        gd = true;
                    }
                    b"value" => {
                        if allow_symptom_kw && j.peek() == Some(b'"') {
                            j.str_into(mem, &mut ctx.vb)?;
                            let idx = find_str(&SYMPTOM_NAMES, ctx.vb.as_slice()).ok_or(malformed("invalid SymptomKind"))?;
                            cid = at(&cs.sym_tab, idx);
                        } else {
                            cid = parse_cc(mem, j, cs, ctx, true)?.0;
                        }
                        gv = true;
                    }
                    _ => return Err(malformed("unknown observation entry field")),
                }
                if !j.eat(b',') { j.expect(b'}')?; break; }
            }
        }
        if !(gd && gv) { return Err(malformed("observation entry missing date or value")); }
        out.push(mem, SetItem { day, concept: cid, tm })?;
        if !j.eat(b',') { j.expect(b']')?; break; }
    }
    Ok(())
}

fn parse_temp_obj<M: Mem>(
    mem: &mut M,
    j: &mut J,
    cs: &mut Concepts,
    ctx: &mut ParseCtx,
    is_skin: u8,
    on: &mut bool,
    degf: &mut bool,
    abs_flag: &mut bool,
    out: &mut Av<TempItem>,
) -> R<()> {
    j.expect(b'{')?;
    let mut got_unit = false;
    let mut got_kind = is_skin == 0;
    let mut entries_span: Option<(usize, usize)> = None;
    if !j.eat(b'}') {
        loop {
            j.str_into(mem, &mut ctx.kb)?;
            j.expect(b':')?;
            match ctx.kb.as_slice() {
                b"unit" => {
                    j.str_into(mem, &mut ctx.vb)?;
                    *degf = match ctx.vb.as_slice() { b"Cel" => false, b"[degF]" => true, _ => return Err(malformed("invalid temp unit")) };
                    got_unit = true;
                }
                b"kind" if is_skin != 0 => {
                    j.str_into(mem, &mut ctx.vb)?;
                    *abs_flag = match ctx.vb.as_slice() { b"deviation" => false, b"absolute" => true, _ => return Err(malformed("invalid skinTemp kind")) };
                    got_kind = true;
                }
                b"entries" => {
                    j.ws();
                    let s0 = j.p;
                    skip_json_val(j)?;
                    entries_span = Some((s0, j.p));
                }
                _ => return Err(malformed("unknown temp field")),
            }
            if !j.eat(b',') { j.expect(b'}')?; break; }
        }
    }
    if !(got_unit && got_kind) { return Err(malformed("temp missing unit or kind")); }
    let Some((es, ee)) = entries_span else { return Err(malformed("temp missing entries")); };
    let kind_id = if is_skin == 0 { 0 } else if *abs_flag { 2 } else { 1 };
    let (lo, hi) = temp_bounds(kind_id, *degf);
    let mut sub = J::new(j.s.get(es..ee).unwrap_or(&[]));
    sub.expect(b'[')?;
    if !sub.eat(b']') {
        loop {
            ctx.add_facts(1)?;
            sub.expect(b'{')?;
            let mut it = TempItem { day: 0, val: 0, tm: TNONE, excluded: 0, reason: -1 };
            let (mut gd, mut gv) = (false, false);
            if !sub.eat(b'}') {
                loop {
                    sub.str_into(mem, &mut ctx.kb)?;
                    sub.expect(b':')?;
                    match ctx.kb.as_slice() {
                        b"date" => {
                            sub.str_into(mem, &mut ctx.vb)?;
                            let (d, t) = parse_datetime(ctx.vb.as_slice()).ok_or(malformed("invalid temp date"))?;
                            it.day = d;
                            it.tm = t;
                            gd = true;
                        }
                        b"value" => { it.val = parse_temp_hundredths(&mut sub, lo, hi)?; gv = true; }
                        b"excluded" => if !sub.null() { it.excluded = if sub.bool()? { 1 } else { 0 }; },
                        b"excludeReason" => if !sub.null() {
                            if sub.peek() == Some(b'"') {
                                sub.str_into(mem, &mut ctx.vb)?;
                                it.reason = find_str(&EXCLUDE_REASON_NAMES, ctx.vb.as_slice())
                                    .ok_or(malformed("invalid excludeReason"))? as i32;
                            } else {
                                let cid = parse_cc(mem, &mut sub, cs, ctx, true)?.0;
                                let mut found = -1i32;
                                for (ri, &(es, ec)) in EXCLUDE_REASON_CODES.iter().enumerate() {
                                    if cs.sys_bytes(cid) == es.as_bytes() && cs.code_bytes(cid) == ec.as_bytes() {
                                        found = ri as i32;
                                        break;
                                    }
                                }
                                it.reason = if found >= 0 { found } else { 8 + cid as i32 };
                            }
                        },
                        _ => return Err(malformed("unknown TempEntry field")),
                    }
                    if !sub.eat(b',') { sub.expect(b'}')?; break; }
                }
            }
            if !(gd && gv) { return Err(malformed("TempEntry missing date or value")); }
            if it.reason >= 0 && it.excluded == 0 { return Err(malformed("excludeReason requires excluded=true")); }
            out.push(mem, it)?;
            if !sub.eat(b',') { sub.expect(b']')?; break; }
        }
    }
    sub.finish()?;
    if out.n > 0 { *on = true; }
    Ok(())
}

fn parse_med_arr<M: Mem>(
    mem: &mut M,
    j: &mut J,
    cs: &mut Concepts,
    ctx: &mut ParseCtx,
    out: &mut Av<MedItem>,
) -> R<()> {
    j.expect(b'[')?;
    if j.eat(b']') { return Ok(()); }
    loop {
        ctx.add_facts(1)?;
        j.expect(b'{')?;
        let mut it = MedItem { day: 0, concept: 0, missed: 0, tm: TNONE, has_dose: 0, dose_val: 0, dose_scale: 0, dose_unit: Sref::default() };
        let (mut gd, mut gc, mut gs) = (false, false, false);
        if !j.eat(b'}') {
            loop {
                j.str_into(mem, &mut ctx.kb)?;
                j.expect(b':')?;
                match ctx.kb.as_slice() {
                    b"date" => {
                        j.str_into(mem, &mut ctx.vb)?;
                        let (d, t) = parse_datetime(ctx.vb.as_slice()).ok_or(malformed("invalid med date"))?;
                        it.day = d;
                        it.tm = t;
                        gd = true;
                    }
                    b"code" => {
                        if j.peek() == Some(b'"') {
                            j.str_into(mem, &mut ctx.vb)?;
                            let idx = find_str(&MED_NAMES, ctx.vb.as_slice()).ok_or(malformed("invalid MedicationKind"))?;
                            it.concept = at(&cs.med_tab, idx);
                        } else {
                            it.concept = parse_cc(mem, j, cs, ctx, true)?.0;
                        }
                        gc = true;
                    }
                    b"status" => {
                        j.str_into(mem, &mut ctx.vb)?;
                        it.missed = match ctx.vb.as_slice() { b"taken" => 0, b"not-taken" => 1, _ => return Err(malformed("invalid med status")) };
                        gs = true;
                    }
                    b"dose" => if !j.null() {
                        j.expect(b'{')?;
                        let (mut dv, mut du) = (false, false);
                        if !j.eat(b'}') {
                            loop {
                                j.str_into(mem, &mut ctx.kb)?;
                                j.expect(b':')?;
                                match ctx.kb.as_slice() {
                                    b"value" => {
                                        let (val, sc) = j.decimal(6)?;
                                        it.dose_val = val;
                                        it.dose_scale = sc;
                                        dv = true;
                                    }
                                    b"unit" => {
                                        j.str_into(mem, &mut ctx.vb)?;
                                        if !is_valid_unit(ctx.vb.as_slice()) { return Err(malformed("invalid dose unit")); }
                                        it.dose_unit = cs.st.add(mem, ctx.vb.as_slice())?;
                                        du = true;
                                    }
                                    _ => return Err(malformed("unknown dose field")),
                                }
                                if !j.eat(b',') { j.expect(b'}')?; break; }
                            }
                        }
                        if !(dv && du) || it.dose_val <= 0 || it.dose_val > qty_max_for_scale(it.dose_scale) {
                            return Err(malformed("invalid medication dose"));
                        }
                        it.has_dose = 1;
                    },
                    _ => return Err(malformed("unknown MedEntry field")),
                }
                if !j.eat(b',') { j.expect(b'}')?; break; }
            }
        }
        if !(gd && gc && gs) { return Err(malformed("MedEntry missing date, code, or status")); }
        out.push(mem, it)?;
        if !j.eat(b',') { j.expect(b']')?; break; }
    }
    Ok(())
}

fn parse_custom_arr<M: Mem>(
    mem: &mut M,
    j: &mut J,
    cs: &mut Concepts,
    ctx: &mut ParseCtx,
    m: &mut Model,
) -> R<()> {
    j.expect(b'[')?;
    if j.eat(b']') { return Ok(()); }
    loop {
        if m.ncustom >= MAX_CUSTOM { return Err(malformed("too many custom series")); }
        j.expect(b'{')?;
        let mut ser = CustomSer::empty();
        let (mut gc, mut gs, mut gu, mut gcomp) = (false, false, false, false);
        let mut code_disp = Sref::default();
        let mut code_text = Sref::default();
        let mut comp_disp = [Sref::default(); MAX_COMP];
        let mut comp_text = [Sref::default(); MAX_COMP];
        let mut ent_span: Option<(usize, usize)> = None;
        if !j.eat(b'}') {
            loop {
                j.str_into(mem, &mut ctx.kb)?;
                j.expect(b':')?;
                match ctx.kb.as_slice() {
                    b"code" => {
                        let (cid, dsr, tsr) = parse_cc(mem, j, cs, ctx, false)?;
                        ser.code = cid;
                        code_disp = dsr;
                        code_text = tsr;
                        gc = true;
                    }
                    b"valueType" => {
                        j.str_into(mem, &mut ctx.vb)?;
                        ser.shape = match ctx.vb.as_slice() {
                            b"boolean" => 0, b"coded" => 1, b"quantity" => 2, b"components" => 3,
                            _ => return Err(malformed("invalid custom valueType")),
                        };
                        gs = true;
                    }
                    b"unit" => {
                        j.str_into(mem, &mut ctx.vb)?;
                        if !is_valid_unit(ctx.vb.as_slice()) { return Err(malformed("invalid unit")); }
                        ser.unit = cs.st.add(mem, ctx.vb.as_slice())?;
                        gu = true;
                    }
                    b"components" => {
                        gcomp = true;
                        j.expect(b'[')?;
                        if !j.eat(b']') {
                            loop {
                                if ser.ncomp >= MAX_COMP { return Err(malformed("too many components")); }
                                j.expect(b'{')?;
                                let mut cd = CompDef::default();
                                let mut cd_disp = Sref::default();
                                let mut cd_text = Sref::default();
                                let (mut kc, mut ks, mut ku) = (false, false, false);
                                if !j.eat(b'}') {
                                    loop {
                                        j.str_into(mem, &mut ctx.kb)?;
                                        j.expect(b':')?;
                                        match ctx.kb.as_slice() {
                                            b"code" => {
                                                let (cid, dsr, tsr) = parse_cc(mem, j, cs, ctx, false)?;
                                                cd.code = cid;
                                                cd_disp = dsr;
                                                cd_text = tsr;
                                                kc = true;
                                            }
                                            b"valueType" => {
                                                j.str_into(mem, &mut ctx.vb)?;
                                                cd.shape = match ctx.vb.as_slice() {
                                                    b"boolean" => 0, b"coded" => 1, b"quantity" => 2,
                                                    _ => return Err(malformed("bad component valueType")),
                                                };
                                                ks = true;
                                            }
                                            b"unit" => {
                                                j.str_into(mem, &mut ctx.vb)?;
                                                if !is_valid_unit(ctx.vb.as_slice()) { return Err(malformed("bad comp unit")); }
                                                cd.unit = cs.st.add(mem, ctx.vb.as_slice())?;
                                                ku = true;
                                            }
                                            _ => return Err(malformed("custom.components: unknown field")),
                                        }
                                        if !j.eat(b',') { j.expect(b'}')?; break; }
                                    }
                                }
                                if !(kc && ks) || (cd.shape == 2 && !ku) { return Err(malformed("custom.components: incomplete component")); }
                                if cd.shape != 2 && ku { return Err(malformed("custom.components: unit only on quantity component")); }
                                if cd.shape == 2 { cd.scale = 6; }
                                for prev in 0..ser.ncomp {
                                    if at(&ser.comps, prev).code == cd.code {
                                        return Err(malformed("custom: duplicate component code"));
                                    }
                                }
                                put(&mut ser.comps, ser.ncomp, cd);
                                put(&mut comp_disp, ser.ncomp, cd_disp);
                                put(&mut comp_text, ser.ncomp, cd_text);
                                ser.ncomp += 1;
                                if !j.eat(b',') { j.expect(b']')?; break; }
                            }
                        }
                    }
                    b"entries" => {
                        j.ws();
                        let s0 = j.p;
                        skip_json_val(j)?;
                        ent_span = Some((s0, j.p));
                    }
                    _ => return Err(malformed("custom: unknown series field")),
                }
                if !j.eat(b',') { j.expect(b'}')?; break; }
            }
        }
        if !(gc && gs) { return Err(malformed("custom: series missing code or valueType")); }
        if ser.shape == 2 && !gu { return Err(malformed("custom: quantity series missing unit")); }
        if ser.shape != 2 && gu { return Err(malformed("custom: unit only on quantity series")); }
        if ser.shape == 3 && ser.ncomp == 0 { return Err(malformed("custom: components series needs >=1 component")); }
        if ser.shape != 3 && gcomp { return Err(malformed("custom: components only on components series")); }
        let Some((es, ee)) = ent_span else { return Err(malformed("custom: series missing entries")); };
        if ser.shape == 2 { ser.scale = 6; }

        let mut sub = J::new(j.s.get(es..ee).unwrap_or(&[]));
        match ser.shape {
            0 => parse_scalar_obs_arr(mem, &mut sub, cs, ctx, &mut ser.scalar, false, |_, j, _, _| Ok(if j.bool()? { 1 } else { 0 }))?,
            1 => parse_set_obs_arr(mem, &mut sub, cs, ctx, &mut ser.set, false)?,
            2 => parse_scalar_obs_arr(mem, &mut sub, cs, ctx, &mut ser.scalar, false, |_, j, _, _| parse_qty_e6(j))?,
            _ => parse_comp_entries(mem, &mut sub, cs, ctx, &mut ser)?,
        }
        sub.finish()?;

        // Apply deferred displays & texts for surviving series & used components
        let non_empty = match ser.shape {
            1 => ser.set.n > 0,
            3 => ser.readings.n > 0,
            _ => ser.scalar.n > 0,
        };
        if non_empty {
            apply_disp(cs, ser.code, code_disp);
            apply_text(cs, ser.code, code_text);
            if ser.shape == 3 {
                let nc = ser.ncomp.min(MAX_COMP);
                for k in 0..nc {
                    let mut used = false;
                    for ri in 0..ser.readings.n {
                        if ser.comp_vals.get(ser.readings.get(ri).vals_off as usize + k) != QNONE {
                            used = true;
                            break;
                        }
                    }
                    if used {
                        apply_disp(cs, at(&ser.comps, k).code, at(&comp_disp, k));
                        apply_text(cs, at(&ser.comps, k).code, at(&comp_text, k));
                    }
                }
            }
        }

        let idx = m.ncustom;
        if idx >= MAX_CUSTOM { return Err(malformed("too many custom series")); }
        *m.cust_mut(idx) = ser;
        m.ncustom += 1;
        if !j.eat(b',') { j.expect(b']')?; break; }
    }
    Ok(())
}

fn parse_comp_entries<M: Mem>(
    mem: &mut M,
    j: &mut J,
    cs: &mut Concepts,
    ctx: &mut ParseCtx,
    ser: &mut CustomSer,
) -> R<()> {
    j.expect(b'[')?;
    if j.eat(b']') { return Ok(()); }
    let nc = ser.ncomp.min(MAX_COMP);
    loop {
        j.expect(b'{')?;
        let mut day = 0u16;
        let mut tm = TNONE;
        let (mut gd, mut gc) = (false, false);
        let mut row = [QNONE; MAX_COMP];
        let mut seen_col = [false; MAX_COMP];
        let mut n_vals = 0usize;
        if !j.eat(b'}') {
            loop {
                j.str_into(mem, &mut ctx.kb)?;
                j.expect(b':')?;
                match ctx.kb.as_slice() {
                    b"date" => {
                        j.str_into(mem, &mut ctx.vb)?;
                        let (d, t) = parse_datetime(ctx.vb.as_slice()).ok_or(malformed("invalid reading date"))?;
                        day = d;
                        tm = t;
                        gd = true;
                    }
                    b"components" => {
                        j.expect(b'[')?;
                        if j.eat(b']') { return Err(malformed("empty reading components")); }
                        let mut count = 0usize;
                        loop {
                            count += 1;
                            if count > MAX_COMP { return Err(malformed("too many reading components")); }
                            ctx.add_facts(1)?;
                            j.expect(b'{')?;
                            let mut cv_cid = 0u32;
                            let (mut has_c, mut has_v) = (false, false);
                            let mut val_span = (0usize, 0usize);
                            if !j.eat(b'}') {
                                loop {
                                    j.str_into(mem, &mut ctx.kb)?;
                                    j.expect(b':')?;
                                    match ctx.kb.as_slice() {
                                        b"code" => {
                                            cv_cid = parse_cc(mem, j, cs, ctx, true)?.0;
                                            has_c = true;
                                        }
                                        b"value" => {
                                            j.ws();
                                            let s0 = j.p;
                                            skip_json_val(j)?;
                                            val_span = (s0, j.p);
                                            has_v = true;
                                        }
                                        _ => return Err(malformed("unknown component value field")),
                                    }
                                    if !j.eat(b',') { j.expect(b'}')?; break; }
                                }
                            }
                            if !(has_c && has_v) { return Err(malformed("component value missing code or value")); }
                            let mut col = usize::MAX;
                            for k in 0..nc {
                                if at(&ser.comps, k).code == cv_cid { col = k; break; }
                            }
                            if col == usize::MAX { return Err(malformed("undeclared component code")); }
                            if at(&seen_col, col) { return Err(malformed("duplicate component in entry")); }
                            put(&mut seen_col, col, true);
                            let mut vsub = J::new(j.s.get(val_span.0..val_span.1).unwrap_or(&[]));
                            let v = match at(&ser.comps, col).shape {
                                0 => if vsub.bool()? { 1 } else { 0 },
                                1 => parse_cc(mem, &mut vsub, cs, ctx, true)?.0 as i64,
                                _ => parse_qty_e6(&mut vsub)?,
                            };
                            vsub.finish()?;
                            put(&mut row, col, v);
                            n_vals += 1;
                            if !j.eat(b',') { j.expect(b']')?; break; }
                        }
                        gc = true;
                    }
                    _ => return Err(malformed("unknown reading entry field")),
                }
                if !j.eat(b',') { j.expect(b'}')?; break; }
            }
        }
        if !(gd && gc) || n_vals == 0 { return Err(malformed("incomplete reading entry")); }
        let off = ser.comp_vals.n as u32;
        for k in 0..nc {
            ser.comp_vals.push(mem, at(&row, k))?;
        }
        ser.readings.push(mem, CompReading { day, tm, vals_off: off })?;
        if !j.eat(b',') { j.expect(b']')?; break; }
    }
    Ok(())
}

/// Non-recursive JSON skipper (explicit stack <= 128).
fn skip_json_val(j: &mut J) -> R<()> {
    let mut stack = [0u8; 128];
    let mut sp = 0usize;
    loop {
        let Some(b) = j.peek() else { return Err(malformed("unexpected EOF")); };
        match b {
            b'{' | b'[' => {
                if sp >= 128 { return Err(malformed("JSON nesting too deep")); }
                put(&mut stack, sp, if b == b'{' { b'}' } else { b']' });
                sp += 1;
                j.p += 1;
                if j.peek() == Some(at(&stack, sp - 1)) {
                    j.p += 1;
                    sp -= 1;
                } else {
                    if at(&stack, sp - 1) == b'}' {
                        skip_str(j)?;
                        j.expect(b':')?;
                    }
                    continue;
                }
            }
            b'"' => skip_str(j)?,
            b't' => if j.s.get(j.p..j.p + 4) == Some(b"true") { j.p += 4; } else { return Err(malformed("bad token")); },
            b'f' => if j.s.get(j.p..j.p + 5) == Some(b"false") { j.p += 5; } else { return Err(malformed("bad token")); },
            b'n' => if j.s.get(j.p..j.p + 4) == Some(b"null") { j.p += 4; } else { return Err(malformed("bad token")); },
            b'-' | b'0'..=b'9' => {
                while j.p < j.s.len() && matches!(at(j.s, j.p), b'-' | b'+' | b'.' | b'e' | b'E' | b'0'..=b'9') { j.p += 1; }
            }
            _ => return Err(malformed("unexpected JSON char")),
        }
        while sp > 0 {
            let close = at(&stack, sp - 1);
            if j.eat(b',') {
                if close == b'}' {
                    skip_str(j)?;
                    j.expect(b':')?;
                }
                break;
            }
            j.expect(close)?;
            sp -= 1;
        }
        if sp == 0 { return Ok(()); }
    }
}

fn skip_str(j: &mut J) -> R<()> {
    j.expect(b'"')?;
    while j.p < j.s.len() {
        let b = at(j.s, j.p);
        j.p += 1;
        if b == b'"' { return Ok(()); }
        if b == b'\\' { j.p += 1; }
    }
    Err(malformed("unterminated string"))
}
