//! Strict, non-recursive JSON parser + validator for CycleYearV2 input models.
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
                if core::str::from_utf8(out.as_slice()).is_err() {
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

pub fn parse_model<M: Mem>(mem: &mut M, input: &[u8]) -> R<(Model, Concepts)> {
    let mut j = J::new(input);
    let mut cs = Concepts::new(mem)?;
    let mut m = Model::new();
    let mut kb = Buf::new(mem, 256)?;
    let mut vb = Buf::new(mem, 256)?;

    let mut has_start = false;
    let mut has_days = false;
    let mut max_arr_len = 0usize;
    let mut pending_labels: Av<(u32, Sref)> = Av::empty();

    j.expect(b'{')?;
    if !j.eat(b'}') {
        loop {
            j.str_into(mem, &mut kb)?;
            j.expect(b':')?;
            match kb.as_slice() {
                b"start" => {
                    j.str_into(mem, &mut vb)?;
                    let (y, mo, da) = parse_iso_date(vb.as_slice()).ok_or(malformed("invalid start date"))?;
                    if !(2000..=2099).contains(&y) { return Err(malformed("start year out of range 2000..2099")); }
                    m.start = (days_from_civil(y, mo, da) - EPOCH2000) as u32;
                    has_start = true;
                }
                b"days" => {
                    let d = j.int()?;
                    if !(1..=MAX_DAYS as i64).contains(&d) { return Err(malformed("days out of range 1..400")); }
                    m.days = d as u16;
                    has_days = true;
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
                                j.str_into(mem, &mut kb)?;
                                j.expect(b':')?;
                                match kb.as_slice() {
                                    b"family" => if !j.null() {
                                        j.str_into(mem, &mut vb)?;
                                        if !is_valid_text(vb.as_slice(), 64) { return Err(malformed("invalid patient.family")); }
                                        m.pat_family = cs.st.add(mem, vb.as_slice())?;
                                    },
                                    b"given" => if !j.null() {
                                        j.expect(b'[')?;
                                        if !j.eat(b']') {
                                            loop {
                                                if m.pat_ngiven >= 3 { return Err(malformed("too many given names")); }
                                                j.str_into(mem, &mut vb)?;
                                                if !is_valid_text(vb.as_slice(), 64) { return Err(malformed("invalid patient.given")); }
                                                let sr = cs.st.add(mem, vb.as_slice())?;
                                                put(&mut m.pat_given, m.pat_ngiven, sr);
                                                m.pat_ngiven += 1;
                                                if !j.eat(b',') { j.expect(b']')?; break; }
                                            }
                                        }
                                    },
                                    b"birthDate" => if !j.null() {
                                        j.str_into(mem, &mut vb)?;
                                        m.pat_bd = parse_pdate(vb.as_slice()).ok_or(malformed("invalid patient.birthDate"))?;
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
                                j.str_into(mem, &mut kb)?;
                                j.expect(b':')?;
                                match kb.as_slice() {
                                    b"name" => {
                                        j.str_into(mem, &mut vb)?;
                                        if !is_valid_text(vb.as_slice(), 64) { return Err(malformed("invalid source.name")); }
                                        m.src_name = cs.st.add(mem, vb.as_slice())?;
                                        got_name = true;
                                    }
                                    b"version" => if !j.null() {
                                        j.str_into(mem, &mut vb)?;
                                        if !is_valid_text(vb.as_slice(), 32) { return Err(malformed("invalid source.version")); }
                                        m.src_ver = cs.st.add(mem, vb.as_slice())?;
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
                            j.expect(b'{')?;
                            let mut co = Cond::default();
                            let mut got_code = false;
                            if !j.eat(b'}') {
                                loop {
                                    j.str_into(mem, &mut kb)?;
                                    j.expect(b':')?;
                                    match kb.as_slice() {
                                        b"code" => { j.str_into(mem, &mut vb)?; co.code = cs.intern_key(mem, vb.as_slice())?; got_code = true; }
                                        b"status" => if !j.null() {
                                            j.str_into(mem, &mut vb)?;
                                            co.status = match vb.as_slice() { b"active" => 1, b"resolved" => 2, _ => return Err(malformed("invalid condition status")) };
                                        },
                                        b"onset" => if !j.null() {
                                            j.str_into(mem, &mut vb)?;
                                            co.onset = parse_pdate(vb.as_slice()).ok_or(malformed("invalid condition onset"))?;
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
                b"coverage" => if !j.null() {
                    j.expect(b'[')?;
                    if !j.eat(b']') {
                        loop {
                            j.expect(b'{')?;
                            let mut cv = Cov { built_idx: -1, ..Cov::default() };
                            let (mut gs, mut gst, mut ge, mut gstat) = (false, false, false, false);
                            if !j.eat(b'}') {
                                loop {
                                    j.str_into(mem, &mut kb)?;
                                    j.expect(b':')?;
                                    match kb.as_slice() {
                                        b"series" => {
                                            j.str_into(mem, &mut vb)?;
                                            if let Some(bi) = find_str(&COVERAGE_SERIES_NAMES, vb.as_slice()) {
                                                cv.built_idx = bi as i8;
                                            } else {
                                                cv.series_concept = cs.intern_key(mem, vb.as_slice())?;
                                            }
                                            gs = true;
                                        }
                                        b"start" => { let v = j.int()?; if v < 0 || v >= MAX_DAYS as i64 { return Err(malformed("coverage start")); } cv.start = v as u16; gst = true; }
                                        b"end" => { let v = j.int()?; if v < 0 || v >= MAX_DAYS as i64 { return Err(malformed("coverage end")); } cv.end = v as u16; ge = true; }
                                        b"status" => {
                                            j.str_into(mem, &mut vb)?;
                                            cv.status = find_str(&COVERAGE_STATUS_NAMES, vb.as_slice()).ok_or(malformed("invalid coverage status"))? as u8;
                                            gstat = true;
                                        }
                                        _ => return Err(malformed("unknown coverage field")),
                                    }
                                    if !j.eat(b',') { j.expect(b'}')?; break; }
                                }
                            }
                            if !(gs && gst && ge && gstat) || cv.end < cv.start { return Err(malformed("incomplete coverage")); }
                            m.covs.push(mem, cv)?;
                            if !j.eat(b',') { j.expect(b']')?; break; }
                        }
                    }
                },
                b"intervals" => if !j.null() {
                    j.expect(b'[')?;
                    if !j.eat(b']') {
                        loop {
                            if m.ivs.n >= MAX_INTERVALS { return Err(malformed("too many intervals")); }
                            j.expect(b'{')?;
                            let mut iv = Iv { kind: -1, ..Iv::default() };
                            let (mut gk, mut gc, mut gv, mut gs, mut ge) = (false, false, false, false, false);
                            if !j.eat(b'}') {
                                loop {
                                    j.str_into(mem, &mut kb)?;
                                    j.expect(b':')?;
                                    match kb.as_slice() {
                                        b"kind" => {
                                            j.str_into(mem, &mut vb)?;
                                            iv.kind = find_str(&INTERVAL_NAMES, vb.as_slice()).ok_or(malformed("invalid interval kind"))? as i8;
                                            gk = true;
                                        }
                                        b"code" => { j.str_into(mem, &mut vb)?; iv.code = cs.intern_key(mem, vb.as_slice())?; gc = true; }
                                        b"value" => { j.str_into(mem, &mut vb)?; iv.val = cs.intern_key(mem, vb.as_slice())?; gv = true; }
                                        b"start" => { let v = j.int()?; if v < 0 || v >= MAX_DAYS as i64 { return Err(malformed("interval start")); } iv.start = v as u16; gs = true; }
                                        b"end" => { let v = j.int()?; if v < 0 || v >= MAX_DAYS as i64 { return Err(malformed("interval end")); } iv.end = v as u16; ge = true; }
                                        _ => return Err(malformed("unknown interval field")),
                                    }
                                    if !j.eat(b',') { j.expect(b'}')?; break; }
                                }
                            }
                            if !(gs && ge) || iv.end < iv.start { return Err(malformed("bad interval bounds")); }
                            if gk && (gc || gv) { return Err(malformed("interval cannot have both kind and code/value")); }
                            if !gk {
                                if !(gc && gv) { return Err(malformed("interval needs kind or code+value")); }
                                if is_r4_vital_sign(cs.sys_bytes(iv.code), cs.code_bytes(iv.code)) { return Err(malformed("vital sign in interval")); }
                                // Fold built-in interval pairs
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
                            j.expect(b'{')?;
                            let mut pr = Proc { kind: -1, code: 0, date: PDATE_NONE, tm: TNONE };
                            let (mut gk, mut gc, mut gd) = (false, false, false);
                            if !j.eat(b'}') {
                                loop {
                                    j.str_into(mem, &mut kb)?;
                                    j.expect(b':')?;
                                    match kb.as_slice() {
                                        b"kind" => {
                                            j.str_into(mem, &mut vb)?;
                                            pr.kind = find_str(&PROCEDURE_NAMES, vb.as_slice()).ok_or(malformed("invalid procedure kind"))? as i8;
                                            gk = true;
                                        }
                                        b"code" => { j.str_into(mem, &mut vb)?; pr.code = cs.intern_key(mem, vb.as_slice())?; gc = true; }
                                        b"date" => {
                                            j.str_into(mem, &mut vb)?;
                                            pr.date = parse_pdate(vb.as_slice()).ok_or(malformed("invalid procedure date"))?;
                                            gd = true;
                                        }
                                        b"time" => if !j.null() {
                                            j.str_into(mem, &mut vb)?;
                                            pr.tm = parse_tod(vb.as_slice()).ok_or(malformed("invalid procedure time"))?;
                                        },
                                        _ => return Err(malformed("unknown procedure field")),
                                    }
                                    if !j.eat(b',') { j.expect(b'}')?; break; }
                                }
                            }
                            if !gd || (!gk && !gc) || (gk && gc) { return Err(malformed("incomplete or mixed procedure")); }
                            if !gk && cs.list.get(pr.code as usize).is_sct {
                                for (ki, &pc) in PROCEDURE_CODES.iter().enumerate() {
                                    if cs.code_bytes(pr.code) == pc.as_bytes() { pr.kind = ki as i8; break; }
                                }
                            }
                            m.procs.push(mem, pr)?;
                            if !j.eat(b',') { j.expect(b']')?; break; }
                        }
                    }
                },
                b"answers" => if !j.null() {
                    j.expect(b'[')?;
                    if !j.eat(b']') {
                        loop {
                            j.expect(b'{')?;
                            let mut an = Ans { q: 0, day: 0, is_esc: false, val: 0, tm: TNONE };
                            let (mut gq, mut gd, mut gv) = (false, false, false);
                            let mut raw_val_str = false;
                            let mut val_buf = Buf::new(mem, 64)?;
                            if !j.eat(b'}') {
                                loop {
                                    j.str_into(mem, &mut kb)?;
                                    j.expect(b':')?;
                                    match kb.as_slice() {
                                        b"question" => {
                                            j.str_into(mem, &mut vb)?;
                                            an.q = find_str(&QUESTION_NAMES, vb.as_slice()).ok_or(malformed("invalid question"))? as u8;
                                            gq = true;
                                        }
                                        b"day" => { let v = j.int()?; if v < 0 || v >= MAX_DAYS as i64 { return Err(malformed("answer day")); } an.day = v as u16; gd = true; }
                                        b"time" => if !j.null() {
                                            j.str_into(mem, &mut vb)?;
                                            an.tm = parse_tod(vb.as_slice()).ok_or(malformed("invalid answer time"))?;
                                        },
                                        b"value" => {
                                            if j.peek() == Some(b'"') { j.str_into(mem, &mut val_buf)?; raw_val_str = true; }
                                            else { an.val = j.int()?; }
                                            gv = true;
                                        }
                                        _ => return Err(malformed("unknown answer field")),
                                    }
                                    if !j.eat(b',') { j.expect(b'}')?; break; }
                                }
                            }
                            if !(gq && gd && gv) { return Err(malformed("incomplete answer")); }
                            if let Some((lo, hi, _)) = q_range(an.q as usize) {
                                if raw_val_str || an.val < lo || an.val > hi { return Err(malformed("numeric answer out of range")); }
                            } else {
                                if !raw_val_str { return Err(malformed("coded answer must be string")); }
                                let ans_list = q_answers(an.q as usize);
                                if let Some(idx) = ans_list.iter().position(|&(nm, _)| nm.as_bytes() == val_buf.as_slice()) {
                                    an.val = idx as i64;
                                } else {
                                    let ck = cs.intern_key(mem, val_buf.as_slice())?;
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
                b"bleeding" => if !j.null() { max_arr_len = max_arr_len.max(parse_scalar_arr(mem, &mut j, &mut m.bleeding, &mut vb, |mem, j, vb| { j.str_into(mem, vb)?; Ok(find_str(&BLEEDING_NAMES, vb.as_slice()).ok_or(malformed("bad bleeding"))? as i64) })?); },
                b"volume" => if !j.null() { max_arr_len = max_arr_len.max(parse_scalar_arr(mem, &mut j, &mut m.volume, &mut vb, |_, j, _| { let v = j.int()?; if !(0..=500).contains(&v) { return Err(malformed("volume 0..500")); } Ok(v) })?); },
                b"pain" => if !j.null() { max_arr_len = max_arr_len.max(parse_scalar_arr(mem, &mut j, &mut m.pain, &mut vb, |_, j, _| { let v = j.int()?; if !(0..=10).contains(&v) { return Err(malformed("pain 0..10")); } Ok(v) })?); },
                b"sleep" => if !j.null() { max_arr_len = max_arr_len.max(parse_scalar_arr(mem, &mut j, &mut m.sleep, &mut vb, |_, j, _| { let v = j.int()?; if !(0..=1440).contains(&v) { return Err(malformed("sleep 0..1440")); } Ok(v) })?); },
                b"pill" => if !j.null() { max_arr_len = max_arr_len.max(parse_scalar_arr(mem, &mut j, &mut m.pill, &mut vb, |mem, j, vb| { j.str_into(mem, vb)?; Ok(find_str(&PILL_NAMES, vb.as_slice()).ok_or(malformed("bad pill"))? as i64) })?); },
                b"mucus" | b"ovulationTest" | b"progesteroneTest" | b"pregnancyTest" | b"sex" | b"mood" | b"energy" => {
                    let sidx = match kb.as_slice() {
                        b"mucus" => 0, b"ovulationTest" => 1, b"progesteroneTest" => 2, b"pregnancyTest" => 3,
                        b"sex" => 4, b"mood" => 5, _ => 6,
                    };
                    if !j.null() {
                        max_arr_len = max_arr_len.max(parse_coded_arr(mem, &mut j, &mut cs, &mut m.coded[sidx], sidx, &mut vb)?);
                    }
                }
                b"bbt" => if !j.null() { max_arr_len = max_arr_len.max(parse_temp_obj(mem, &mut j, &mut cs, 0, &mut m.bbt_on, &mut m.bbt_degf, &mut false, &mut m.bbt, &mut kb, &mut vb)?); },
                b"skinTemp" => if !j.null() { max_arr_len = max_arr_len.max(parse_temp_obj(mem, &mut j, &mut cs, 1, &mut m.skin_on, &mut m.skin_degf, &mut m.skin_abs, &mut m.skin, &mut kb, &mut vb)?); },
                b"symptoms" => if !j.null() { max_arr_len = max_arr_len.max(parse_set_arr(mem, &mut j, &mut cs, &mut m.symptoms, &mut kb, &mut vb)?); },
                b"medications" => if !j.null() { max_arr_len = max_arr_len.max(parse_med_arr(mem, &mut j, &mut cs, &mut m.meds, &mut kb, &mut vb)?); },
                b"custom" => if !j.null() { max_arr_len = max_arr_len.max(parse_custom_arr(mem, &mut j, &mut cs, &mut m, &mut kb, &mut vb)?); },
                b"labels" => if !j.null() {
                    j.expect(b'{')?;
                    if !j.eat(b'}') {
                        loop {
                            if pending_labels.n >= MAX_LABELS { return Err(malformed("too many labels")); }
                            j.str_into(mem, &mut kb)?;
                            j.expect(b':')?;
                            j.str_into(mem, &mut vb)?;
                            if !is_valid_text(vb.as_slice(), 200) { return Err(malformed("invalid label text")); }
                            let cid = cs.intern_key(mem, kb.as_slice())?;
                            let sb = cs.sys_bytes(cid);
                            let cb = cs.code_bytes(cid);
                            if well_known_idx(sb).is_some() || (cid as usize) < cs.n_builtins
                                || (sb == SYS_OBS_CAT.as_bytes() && cb == b"vital-signs")
                            {
                                return Err(malformed("label forbidden on well-known/builtin concept"));
                            }
                            let sr = cs.st.add(mem, vb.as_slice())?;
                            pending_labels.push(mem, (cid, sr))?;
                            if !j.eat(b',') { j.expect(b'}')?; break; }
                        }
                    }
                },
                _ => return Err(malformed("unknown top-level field")),
            }
            if !j.eat(b',') { j.expect(b'}')?; break; }
        }
    }
    j.ws();
    if j.p != j.s.len() { return Err(malformed("trailing garbage after JSON")); }
    if !(has_start && has_days) { return Err(malformed("missing start or days")); }
    if max_arr_len > m.days as usize { return Err(malformed("series longer than days")); }

    // Apply labels for concepts that appear in the model (unused labels are warnings in validate(), dropped)
    for i in 0..pending_labels.n {
        let (cid, sr) = pending_labels.get(i);
        if !concept_used_in_model(&m, cid) {
            continue;
        }
        let mut c = cs.list.get(cid as usize);
        c.label = sr;
        cs.list.set(cid as usize, c);
    }

    // Validate dates against window [m.start, m.start + m.days - 1]
    let d2000 = days_from_civil(2000, 1, 1);
    let win_start = d2000 + m.start as i64;
    let win_end = win_start + (m.days as i64) - 1;
    let pdate_first = |p: u32| -> i64 {
        let f = pdate_form(p);
        let y = pdate_year(p) as i64;
        let mo = if f >= 2 { pdate_month(p) } else { 1 };
        let da = if f == 3 { pdate_day(p) } else { 1 };
        days_from_civil(y, mo, da)
    };
    let pdate_last = |p: u32| -> i64 {
        let f = pdate_form(p);
        let y = pdate_year(p) as i64;
        let mo = if f >= 2 { pdate_month(p) } else { 12 };
        let da = if f == 3 { pdate_day(p) } else { days_in_month(y, mo) };
        days_from_civil(y, mo, da)
    };
    if m.pat_bd != PDATE_NONE && pdate_first(m.pat_bd) > win_start {
        return Err(malformed("patient.birthDate: after start"));
    }
    for i in 0..m.conds.n {
        let onset = m.conds.get(i).onset;
        if onset != PDATE_NONE && pdate_first(onset) > win_end {
            return Err(malformed("conditions: onset after window"));
        }
    }
    for i in 0..m.procs.n {
        let pr = m.procs.get(i);
        let f = pdate_form(pr.date);
        if pdate_first(pr.date) > win_end {
            return Err(malformed("procedures: date after window"));
        }
        if f < 3 && pdate_last(pr.date) >= win_start {
            return Err(malformed("procedures: partial date overlaps window"));
        }
        if pr.tm != TNONE && (f < 3 || pdate_first(pr.date) < win_start) {
            return Err(malformed("procedures: time before window"));
        }
    }
    // Check component codes across all custom series have consistent shape and unit
    for ci in 0..m.ncustom.min(MAX_CUSTOM) {
        let ca = m.cust(ci);
        if ca.shape != 3 { continue; }
        for ja in 0..ca.ncomp.min(MAX_COMP) {
            let da = at(&ca.comps, ja);
            for cj in ci..m.ncustom.min(MAX_CUSTOM) {
                let cb = m.cust(cj);
                if cb.shape != 3 { continue; }
                let jb_start = if ci == cj { ja + 1 } else { 0 };
                for jb in jb_start..cb.ncomp.min(MAX_COMP) {
                    let db = at(&cb.comps, jb);
                    if da.code == db.code {
                        if ci == cj { return Err(malformed("custom: duplicate component code")); }
                        if da.shape != db.shape { return Err(malformed("custom: component code has two shapes")); }
                        if da.shape == 2 && cs.st.get(da.unit) != cs.st.get(db.unit) {
                            return Err(malformed("custom: component code has two units"));
                        }
                    }
                }
            }
        }
    }

    // Validate day bounds against m.days
    let check_day = |d: u16| -> R<()> { if d >= m.days { Err(malformed("day >= days")) } else { Ok(()) } };
    for i in 0..m.covs.n { check_day(m.covs.get(i).start)?; check_day(m.covs.get(i).end)?; }
    for i in 0..m.ivs.n { check_day(m.ivs.get(i).start)?; check_day(m.ivs.get(i).end)?; }
    for i in 0..m.ans.n { check_day(m.ans.get(i).day)?; }
    for i in 0..m.bleeding.n { check_day(m.bleeding.get(i).day)?; }
    for i in 0..m.volume.n { check_day(m.volume.get(i).day)?; }
    for i in 0..m.pain.n { check_day(m.pain.get(i).day)?; }
    for i in 0..m.symptoms.n { check_day(m.symptoms.get(i).day)?; }
    for i in 0..m.bbt.n { check_day(m.bbt.get(i).day)?; }
    for i in 0..m.skin.n { check_day(m.skin.get(i).day)?; }
    for k in 0..7 { for i in 0..m.coded[k].n { check_day(m.coded[k].get(i).day)?; } }
    for i in 0..m.sleep.n { check_day(m.sleep.get(i).day)?; }
    for i in 0..m.pill.n { check_day(m.pill.get(i).day)?; }
    for i in 0..m.meds.n { check_day(m.meds.get(i).day)?; }
    for ci in 0..m.ncustom.min(MAX_CUSTOM) {
        let c = m.cust(ci);
        for i in 0..c.scalar.n { check_day(c.scalar.get(i).day)?; }
        for i in 0..c.set.n { check_day(c.set.get(i).day)?; }
        for i in 0..c.readings.n { check_day(c.readings.get(i).day)?; }
    }

    m.normalize(mem, &mut cs)?;
    Ok((m, cs))
}

fn concept_used_in_model(m: &Model, cid: u32) -> bool {
    for i in 0..m.conds.n { if m.conds.get(i).code == cid { return true; } }
    for i in 0..m.covs.n { let x = m.covs.get(i); if x.built_idx < 0 && x.series_concept == cid { return true; } }
    for i in 0..m.ivs.n { let x = m.ivs.get(i); if x.kind < 0 && (x.code == cid || x.val == cid) { return true; } }
    for i in 0..m.procs.n { let x = m.procs.get(i); if x.kind < 0 && x.code == cid { return true; } }
    for i in 0..m.ans.n { let x = m.ans.get(i); if x.is_esc && x.val == cid as i64 { return true; } }
    for i in 0..m.symptoms.n { if m.symptoms.get(i).concept == cid { return true; } }
    for i in 0..m.bbt.n { let r = m.bbt.get(i).reason; if r >= 8 && (r - 8) as u32 == cid { return true; } }
    for i in 0..m.skin.n { let r = m.skin.get(i).reason; if r >= 8 && (r - 8) as u32 == cid { return true; } }
    for k in 0..7 {
        for i in 0..m.coded[k].n { let v = m.coded[k].get(i).val; if v < 0 && (-v - 1) as u32 == cid { return true; } }
    }
    for i in 0..m.meds.n { if m.meds.get(i).concept == cid { return true; } }
    for ci in 0..m.ncustom.min(MAX_CUSTOM) {
        let c = m.cust(ci);
        if c.code == cid { return true; }
        for i in 0..c.set.n { if c.set.get(i).concept == cid { return true; } }
        if c.shape == 3 {
            let nc = c.ncomp.min(MAX_COMP);
            for j in 0..nc { if at(&c.comps, j).code == cid { return true; } }
            for ri in 0..c.readings.n {
                let off = c.readings.get(ri).vals_off as usize;
                for j in 0..nc {
                    if at(&c.comps, j).shape == 1 {
                        let v = c.comp_vals.get(off + j);
                        if v != QNONE && v as u32 == cid { return true; }
                    }
                }
            }
        }
    }
    false
}

fn parse_scalar_arr<M: Mem>(
    mem: &mut M,
    j: &mut J,
    out: &mut Av<ScalarItem>,
    vb: &mut Buf,
    mut parse_val: impl FnMut(&mut M, &mut J, &mut Buf) -> R<i64>,
) -> R<usize> {
    j.expect(b'[')?;
    if j.eat(b']') { return Ok(0); }
    let mut day = 0usize;
    let mut kb = Buf::new(mem, 32)?;
    loop {
        if day >= MAX_DAYS { return Err(malformed("series longer than 400 days")); }
        if !j.null() {
            if j.eat(b'[') {
                if j.eat(b']') { return Err(malformed("empty entries array")); }
                loop {
                    j.expect(b'{')?;
                    let mut val = 0i64;
                    let mut gv = false;
                    let mut tm = TNONE;
                    if !j.eat(b'}') {
                        loop {
                            j.str_into(mem, &mut kb)?;
                            j.expect(b':')?;
                            match kb.as_slice() {
                                b"value" => { val = parse_val(mem, j, vb)?; gv = true; }
                                b"time" => if !j.null() { j.str_into(mem, vb)?; tm = parse_tod(vb.as_slice()).ok_or(malformed("invalid time"))?; },
                                _ => return Err(malformed("unknown entry field")),
                            }
                            if !j.eat(b',') { j.expect(b'}')?; break; }
                        }
                    }
                    if !gv { return Err(malformed("entry missing value")); }
                    out.push(mem, ScalarItem { day: day as u16, val, tm })?;
                    if !j.eat(b',') { j.expect(b']')?; break; }
                }
            } else {
                let val = parse_val(mem, j, vb)?;
                out.push(mem, ScalarItem { day: day as u16, val, tm: TNONE })?;
            }
        }
        day += 1;
        if !j.eat(b',') { j.expect(b']')?; break; }
    }
    Ok(day)
}

fn parse_coded_val<M: Mem>(mem: &mut M, cs: &mut Concepts, sidx: usize, s: &[u8]) -> R<i64> {
    let k = level_count(sidx);
    for i in 0..k {
        if level_name(sidx, i).as_bytes() == s { return Ok(i as i64); }
    }
    let cid = cs.intern_key(mem, s)?;
    let sb = cs.sys_bytes(cid);
    let cb = cs.code_bytes(cid);
    for i in 0..k {
        let (ls, lc) = level_pair(sidx, i);
        if sb == ls.as_bytes() && cb == lc.as_bytes() { return Ok(i as i64); }
    }
    Ok(-(cid as i64) - 1)
}

fn parse_coded_arr<M: Mem>(mem: &mut M, j: &mut J, cs: &mut Concepts, out: &mut Av<ScalarItem>, sidx: usize, vb: &mut Buf) -> R<usize> {
    parse_scalar_arr(mem, j, out, vb, |mem, j, vb| {
        j.str_into(mem, vb)?;
        parse_coded_val(mem, cs, sidx, vb.as_slice())
    })
}

fn parse_temp_obj<M: Mem>(
    mem: &mut M,
    j: &mut J,
    cs: &mut Concepts,
    is_skin: u8,
    on: &mut bool,
    degf: &mut bool,
    abs_flag: &mut bool,
    out: &mut Av<TempItem>,
    kb: &mut Buf,
    vb: &mut Buf,
) -> R<usize> {
    j.expect(b'{')?;
    let mut got_unit = false;
    let mut got_kind = is_skin == 0;
    let mut raw_vals_start: Option<usize> = None;
    let mut raw_vals_end = 0usize;
    if !j.eat(b'}') {
        loop {
            j.str_into(mem, kb)?;
            j.expect(b':')?;
            match kb.as_slice() {
                b"unit" => {
                    j.str_into(mem, vb)?;
                    *degf = match vb.as_slice() { b"Cel" => false, b"[degF]" => true, _ => return Err(malformed("invalid temp unit")) };
                    got_unit = true;
                }
                b"kind" if is_skin != 0 => {
                    j.str_into(mem, vb)?;
                    *abs_flag = match vb.as_slice() { b"deviation" => false, b"absolute" => true, _ => return Err(malformed("invalid skinTemp kind")) };
                    got_kind = true;
                }
                b"values" => {
                    if !j.null() {
                        j.ws();
                        raw_vals_start = Some(j.p);
                        skip_json_val(j)?;
                        raw_vals_end = j.p;
                    }
                }
                _ => return Err(malformed("unknown temp field")),
            }
            if !j.eat(b',') { j.expect(b'}')?; break; }
        }
    }
    if !(got_unit && got_kind) { return Err(malformed("temp missing unit or kind")); }
    let Some(vs) = raw_vals_start else { return Ok(0); };
    let kind_id = if is_skin == 0 { 0 } else if *abs_flag { 2 } else { 1 };
    let (lo, hi) = temp_bounds(kind_id, *degf);
    let mut sub = J::new(j.s.get(vs..raw_vals_end).unwrap_or(&[]));
    sub.expect(b'[')?;
    let mut day = 0usize;
    if !sub.eat(b']') {
        let mut fk = Buf::new(mem, 32)?;
        loop {
            if day >= MAX_DAYS { return Err(malformed("temp array > 400")); }
            if !sub.null() {
                if sub.eat(b'[') {
                    if sub.eat(b']') { return Err(malformed("empty temp entries")); }
                    loop {
                        sub.expect(b'{')?;
                        let mut it = TempItem { day: day as u16, val: 0, tm: TNONE, excluded: 0, reason: -1 };
                        let mut gv = false;
                        if !sub.eat(b'}') {
                            loop {
                                sub.str_into(mem, &mut fk)?;
                                sub.expect(b':')?;
                                match fk.as_slice() {
                                    b"value" => { let v = sub.int()?; if v < lo || v > hi { return Err(malformed("temp out of range")); } it.val = v; gv = true; }
                                    b"time" => if !sub.null() { sub.str_into(mem, vb)?; it.tm = parse_tod(vb.as_slice()).ok_or(malformed("invalid temp time"))?; },
                                    b"excluded" => if !sub.null() { it.excluded = if sub.bool()? { 1 } else { 0 }; },
                                    b"excludeReason" => if !sub.null() {
                                        sub.str_into(mem, vb)?;
                                        if let Some(ri) = find_str(&EXCLUDE_REASON_NAMES, vb.as_slice()) {
                                            it.reason = ri as i32;
                                        } else {
                                            let cid = cs.intern_key(mem, vb.as_slice())?;
                                            let mut found = -1i32;
                                            for (ri, &(es, ec)) in EXCLUDE_REASON_CODES.iter().enumerate() {
                                                if cs.sys_bytes(cid) == es.as_bytes() && cs.code_bytes(cid) == ec.as_bytes() { found = ri as i32; break; }
                                            }
                                            it.reason = if found >= 0 { found } else { 8 + cid as i32 };
                                        }
                                    },
                                    _ => return Err(malformed("unknown TempEntry field")),
                                }
                                if !sub.eat(b',') { sub.expect(b'}')?; break; }
                            }
                        }
                        if !gv { return Err(malformed("TempEntry missing value")); }
                        if it.reason >= 0 && it.excluded == 0 { return Err(malformed("excludeReason requires excluded=true")); }
                        out.push(mem, it)?;
                        if !sub.eat(b',') { sub.expect(b']')?; break; }
                    }
                } else {
                    let v = sub.int()?;
                    if v < lo || v > hi { return Err(malformed("temp out of range")); }
                    out.push(mem, TempItem { day: day as u16, val: v, tm: TNONE, excluded: 0, reason: -1 })?;
                }
            }
            day += 1;
            if !sub.eat(b',') { sub.expect(b']')?; break; }
        }
    }
    if out.n > 0 { *on = true; }
    Ok(day)
}

fn parse_set_arr<M: Mem>(mem: &mut M, j: &mut J, cs: &mut Concepts, out: &mut Av<SetItem>, kb: &mut Buf, vb: &mut Buf) -> R<usize> {
    j.expect(b'[')?;
    if j.eat(b']') { return Ok(0); }
    let mut day = 0usize;
    loop {
        if day >= MAX_DAYS { return Err(malformed("set series > 400 days")); }
        if !j.null() {
            j.expect(b'[')?;
            if !j.eat(b']') {
                let mut day_mode: i8 = -1;
                loop {
                    let is_obj = j.peek() == Some(b'{');
                    let cur_mode = if is_obj { 1i8 } else { 0i8 };
                    if day_mode >= 0 && day_mode != cur_mode {
                        return Err(malformed("symptoms/custom: day mixes plain values and entries"));
                    }
                    day_mode = cur_mode;
                    if is_obj {
                        j.expect(b'{')?;
                        let mut cid = 0u32;
                        let mut gv = false;
                        let mut tm = TNONE;
                        if !j.eat(b'}') {
                            loop {
                                j.str_into(mem, kb)?;
                                j.expect(b':')?;
                                match kb.as_slice() {
                                    b"value" => { j.str_into(mem, vb)?; cid = cs.intern_key(mem, vb.as_slice())?; gv = true; }
                                    b"time" => if !j.null() { j.str_into(mem, vb)?; tm = parse_tod(vb.as_slice()).ok_or(malformed("invalid time"))?; },
                                    _ => return Err(malformed("unknown set entry field")),
                                }
                                if !j.eat(b',') { j.expect(b'}')?; break; }
                            }
                        }
                        if !gv { return Err(malformed("set entry missing value")); }
                        out.push(mem, SetItem { day: day as u16, concept: cid, tm })?;
                    } else {
                        j.str_into(mem, vb)?;
                        let cid = cs.intern_key(mem, vb.as_slice())?;
                        out.push(mem, SetItem { day: day as u16, concept: cid, tm: TNONE })?;
                    }
                    if !j.eat(b',') { j.expect(b']')?; break; }
                }
            }
        }
        day += 1;
        if !j.eat(b',') { j.expect(b']')?; break; }
    }
    Ok(day)
}

fn parse_med_obj<M: Mem>(mem: &mut M, j: &mut J, cs: &mut Concepts, kb: &mut Buf, vb: &mut Buf, day: u16, tm: u32) -> R<MedItem> {
    j.expect(b'{')?;
    let mut it = MedItem { day, concept: 0, missed: 0, tm, has_dose: 0, dose_val: 0, dose_scale: 0, dose_unit: Sref::default() };
    let (mut gc, mut gs) = (false, false);
    if !j.eat(b'}') {
        loop {
            j.str_into(mem, kb)?;
            j.expect(b':')?;
            match kb.as_slice() {
                b"code" => { j.str_into(mem, vb)?; it.concept = cs.intern_key(mem, vb.as_slice())?; gc = true; }
                b"status" => {
                    j.str_into(mem, vb)?;
                    it.missed = match vb.as_slice() { b"taken" => 0, b"not-taken" => 1, _ => return Err(malformed("invalid med status")) };
                    gs = true;
                }
                b"dose" => if !j.null() {
                    j.expect(b'{')?;
                    let (mut dv, mut ds, mut du) = (false, false, false);
                    if !j.eat(b'}') {
                        loop {
                            j.str_into(mem, kb)?;
                            j.expect(b':')?;
                            match kb.as_slice() {
                                b"value" => { it.dose_val = j.int()?; dv = true; }
                                b"scale" => { let sc = j.int()?; if !(0..=6).contains(&sc) { return Err(malformed("dose scale 0..6")); } it.dose_scale = sc as u8; ds = true; }
                                b"unit" => {
                                    j.str_into(mem, vb)?;
                                    if !is_valid_unit(vb.as_slice()) { return Err(malformed("invalid dose unit")); }
                                    it.dose_unit = cs.st.add(mem, vb.as_slice())?;
                                    du = true;
                                }
                                _ => return Err(malformed("unknown dose field")),
                            }
                            if !j.eat(b',') { j.expect(b'}')?; break; }
                        }
                    }
                    if !(dv && ds && du) || it.dose_val <= 0 || it.dose_val > qty_max_for_scale(it.dose_scale) {
                        return Err(malformed("invalid medication dose"));
                    }
                    it.has_dose = 1;
                },
                _ => return Err(malformed("unknown MedEntry field")),
            }
            if !j.eat(b',') { j.expect(b'}')?; break; }
        }
    }
    if !(gc && gs) { return Err(malformed("MedEntry missing code or status")); }
    Ok(it)
}

fn parse_med_arr<M: Mem>(mem: &mut M, j: &mut J, cs: &mut Concepts, out: &mut Av<MedItem>, kb: &mut Buf, vb: &mut Buf) -> R<usize> {
    j.expect(b'[')?;
    if j.eat(b']') { return Ok(0); }
    let mut day = 0usize;
    loop {
        if day >= MAX_DAYS { return Err(malformed("medications > 400 days")); }
        if !j.null() {
            j.expect(b'[')?;
            if !j.eat(b']') {
                let mut day_mode: i8 = -1;
                loop {
                    // Could be {code, status, dose?} OR {value: {code, status, dose?}, time?}
                    j.ws();
                    let save = j.p;
                    j.expect(b'{')?;
                    let mut is_wrapped = false;
                    if j.peek() == Some(b'"') {
                        j.str_into(mem, kb)?;
                        if kb.as_slice() == b"value" || kb.as_slice() == b"time" { is_wrapped = true; }
                    }
                    j.p = save;
                    let cur_mode = if is_wrapped { 1i8 } else { 0i8 };
                    if day_mode >= 0 && day_mode != cur_mode {
                        return Err(malformed("medications: day mixes plain values and entries"));
                    }
                    day_mode = cur_mode;
                    if is_wrapped {
                        j.expect(b'{')?;
                        let mut tm = TNONE;
                        let mut val_s = 0usize;
                        let mut val_e = 0usize;
                        let mut gv = false;
                        if !j.eat(b'}') {
                            loop {
                                j.str_into(mem, kb)?;
                                j.expect(b':')?;
                                match kb.as_slice() {
                                    b"value" => { j.ws(); val_s = j.p; skip_json_val(j)?; val_e = j.p; gv = true; }
                                    b"time" => if !j.null() { j.str_into(mem, vb)?; tm = parse_tod(vb.as_slice()).ok_or(malformed("invalid med time"))?; },
                                    _ => return Err(malformed("unknown med entry field")),
                                }
                                if !j.eat(b',') { j.expect(b'}')?; break; }
                            }
                        }
                        if !gv { return Err(malformed("med entry missing value")); }
                        let mut sub = J::new(j.s.get(val_s..val_e).unwrap_or(&[]));
                        let it = parse_med_obj(mem, &mut sub, cs, kb, vb, day as u16, tm)?;
                        out.push(mem, it)?;
                    } else {
                        let it = parse_med_obj(mem, j, cs, kb, vb, day as u16, TNONE)?;
                        out.push(mem, it)?;
                    }
                    if !j.eat(b',') { j.expect(b']')?; break; }
                }
            }
        }
        day += 1;
        if !j.eat(b',') { j.expect(b']')?; break; }
    }
    Ok(day)
}

fn parse_custom_arr<M: Mem>(mem: &mut M, j: &mut J, cs: &mut Concepts, m: &mut Model, kb: &mut Buf, vb: &mut Buf) -> R<usize> {
    j.expect(b'[')?;
    if j.eat(b']') { return Ok(0); }
    let mut max_len = 0usize;
    loop {
        if m.ncustom >= MAX_CUSTOM { return Err(malformed("too many custom series")); }
        j.expect(b'{')?;
        let mut ser = CustomSer::empty();
        let (mut gc, mut gs, mut gu, mut gsc, mut gcomp) = (false, false, false, false, false);
        let mut val_span: Option<(usize, usize)> = None;
        if !j.eat(b'}') {
            loop {
                j.str_into(mem, kb)?;
                j.expect(b':')?;
                match kb.as_slice() {
                    b"code" => { j.str_into(mem, vb)?; ser.code = cs.intern_key(mem, vb.as_slice())?; gc = true; }
                    b"shape" => {
                        j.str_into(mem, vb)?;
                        ser.shape = match vb.as_slice() { b"boolean" => 0, b"coded" => 1, b"quantity" => 2, b"components" => 3, _ => return Err(malformed("invalid custom shape")) };
                        gs = true;
                    }
                    b"unit" => {
                        j.str_into(mem, vb)?;
                        if !is_valid_unit(vb.as_slice()) { return Err(malformed("invalid unit")); }
                        ser.unit = cs.st.add(mem, vb.as_slice())?;
                        gu = true;
                    }
                    b"scale" => { let v = j.int()?; if !(0..=6).contains(&v) { return Err(malformed("scale 0..6")); } ser.scale = v as u8; gsc = true; }
                    b"components" => {
                        gcomp = true;
                        j.expect(b'[')?;
                        if !j.eat(b']') {
                            loop {
                                if ser.ncomp >= MAX_COMP { return Err(malformed("too many components")); }
                                j.expect(b'{')?;
                                let mut cd = CompDef::default();
                                let (mut kc, mut ks, mut ku, mut ksc) = (false, false, false, false);
                                if !j.eat(b'}') {
                                    loop {
                                        j.str_into(mem, kb)?;
                                        j.expect(b':')?;
                                        match kb.as_slice() {
                                            b"code" => { j.str_into(mem, vb)?; cd.code = cs.intern_key(mem, vb.as_slice())?; kc = true; }
                                            b"shape" => {
                                                j.str_into(mem, vb)?;
                                                cd.shape = match vb.as_slice() { b"boolean" => 0, b"coded" => 1, b"quantity" => 2, _ => return Err(malformed("bad component shape")) };
                                                ks = true;
                                            }
                                            b"unit" => { j.str_into(mem, vb)?; if !is_valid_unit(vb.as_slice()) { return Err(malformed("bad comp unit")); } cd.unit = cs.st.add(mem, vb.as_slice())?; ku = true; }
                                            b"scale" => { let v = j.int()?; if !(0..=6).contains(&v) { return Err(malformed("comp scale 0..6")); } cd.scale = v as u8; ksc = true; }
                                            _ => return Err(malformed("custom.components: unknown field")),
                                        }
                                        if !j.eat(b',') { j.expect(b'}')?; break; }
                                    }
                                }
                                if !(kc && ks) || (cd.shape == 2 && !(ku && ksc)) { return Err(malformed("custom.components: incomplete component")); }
                                if cd.shape != 2 && (ku || ksc) { return Err(malformed("custom.components: unit/scale only on quantity component")); }
                                put(&mut ser.comps, ser.ncomp, cd);
                                ser.ncomp += 1;
                                if !j.eat(b',') { j.expect(b']')?; break; }
                            }
                        }
                    }
                    b"values" => if !j.null() {
                        j.ws();
                        let s0 = j.p;
                        skip_json_val(j)?;
                        val_span = Some((s0, j.p));
                    },
                    _ => return Err(malformed("custom: unknown series field")),
                }
                if !j.eat(b',') { j.expect(b'}')?; break; }
            }
        }
        if !(gc && gs) { return Err(malformed("custom: series missing code or shape")); }
        if ser.shape == 2 && !(gu && gsc) { return Err(malformed("custom: quantity series missing unit or scale")); }
        if ser.shape != 2 && (gu || gsc) { return Err(malformed("custom: unit/scale only on quantity series")); }
        if ser.shape == 3 && ser.ncomp == 0 { return Err(malformed("custom: components series needs >=1 component")); }
        if ser.shape != 3 && gcomp { return Err(malformed("custom: components only on components series")); }
        if let Some((vs, ve)) = val_span {
            let mut sub = J::new(j.s.get(vs..ve).unwrap_or(&[]));
            let n = match ser.shape {
                0 => parse_scalar_arr(mem, &mut sub, &mut ser.scalar, vb, |_, j, _| Ok(if j.bool()? { 1 } else { 0 }))?,
                1 => parse_set_arr(mem, &mut sub, cs, &mut ser.set, kb, vb)?,
                2 => {
                    let lim = qty_max_for_scale(ser.scale);
                    parse_scalar_arr(mem, &mut sub, &mut ser.scalar, vb, |_, j, _| {
                        let v = j.int()?;
                        if v.unsigned_abs() > lim as u64 { return Err(malformed("quantity out of bounds")); }
                        Ok(v)
                    })?
                }
                _ => parse_comp_values(mem, &mut sub, cs, &mut ser, kb, vb)?,
            };
            max_len = max_len.max(n);
        }
        let idx = m.ncustom;
        if idx >= MAX_CUSTOM { return Err(malformed("too many custom series")); }
        *m.cust_mut(idx) = ser;
        m.ncustom += 1;
        if !j.eat(b',') { j.expect(b']')?; break; }
    }
    Ok(max_len)
}

fn parse_reading_arr<M: Mem>(mem: &mut M, j: &mut J, cs: &mut Concepts, ser: &mut CustomSer, vb: &mut Buf, day: u16, tm: u32) -> R<()> {
    j.expect(b'[')?;
    let off = ser.comp_vals.n as u32;
    let mut any = false;
    for k in 0..ser.ncomp.min(MAX_COMP) {
        if k > 0 { j.expect(b',')?; }
        if j.null() {
            ser.comp_vals.push(mem, QNONE)?;
        } else {
            any = true;
            let comp = at(&ser.comps, k);
            let v = match comp.shape {
                0 => if j.bool()? { 1 } else { 0 },
                1 => { j.str_into(mem, vb)?; cs.intern_key(mem, vb.as_slice())? as i64 }
                _ => {
                    let v = j.int()?;
                    let lim = qty_max_for_scale(comp.scale);
                    if v.unsigned_abs() > lim as u64 { return Err(malformed("component qty out of bounds")); }
                    v
                }
            };
            ser.comp_vals.push(mem, v)?;
        }
    }
    j.expect(b']')?;
    if !any { return Err(malformed("reading with all null components")); }
    ser.readings.push(mem, CompReading { day, tm, vals_off: off })?;
    Ok(())
}

fn parse_comp_values<M: Mem>(mem: &mut M, j: &mut J, cs: &mut Concepts, ser: &mut CustomSer, kb: &mut Buf, vb: &mut Buf) -> R<usize> {
    j.expect(b'[')?;
    if j.eat(b']') { return Ok(0); }
    let mut day = 0usize;
    loop {
        if day >= MAX_DAYS { return Err(malformed("components > 400 days")); }
        if !j.null() {
            j.expect(b'[')?;
            if j.peek() == Some(b'{') {
                // Entry objects [{value: [...], time?}, ...]
                loop {
                    j.expect(b'{')?;
                    let mut tm = TNONE;
                    let mut vs = 0usize;
                    let mut ve = 0usize;
                    let mut gv = false;
                    if !j.eat(b'}') {
                        loop {
                            j.str_into(mem, kb)?;
                            j.expect(b':')?;
                            match kb.as_slice() {
                                b"value" => { j.ws(); vs = j.p; skip_json_val(j)?; ve = j.p; gv = true; }
                                b"time" => if !j.null() { j.str_into(mem, vb)?; tm = parse_tod(vb.as_slice()).ok_or(malformed("invalid reading time"))?; },
                                _ => return Err(malformed("unknown reading entry field")),
                            }
                            if !j.eat(b',') { j.expect(b'}')?; break; }
                        }
                    }
                    if !gv { return Err(malformed("reading entry missing value")); }
                    let mut sub = J::new(j.s.get(vs..ve).unwrap_or(&[]));
                    parse_reading_arr(mem, &mut sub, cs, ser, vb, day as u16, tm)?;
                    if !j.eat(b',') { j.expect(b']')?; break; }
                }
            } else {
                // Single reading array (we already ate '[')
                let off = ser.comp_vals.n as u32;
                let mut any = false;
                for k in 0..ser.ncomp.min(MAX_COMP) {
                    if k > 0 { j.expect(b',')?; }
                    if j.null() {
                        ser.comp_vals.push(mem, QNONE)?;
                    } else {
                        any = true;
                        let comp = at(&ser.comps, k);
                        let v = match comp.shape {
                            0 => if j.bool()? { 1 } else { 0 },
                            1 => { j.str_into(mem, vb)?; cs.intern_key(mem, vb.as_slice())? as i64 }
                            _ => {
                                let v = j.int()?;
                                let lim = qty_max_for_scale(comp.scale);
                                if v.unsigned_abs() > lim as u64 { return Err(malformed("component qty out of bounds")); }
                                v
                            }
                        };
                        ser.comp_vals.push(mem, v)?;
                    }
                }
                j.expect(b']')?;
                if any {
                    ser.readings.push(mem, CompReading { day: day as u16, tm: TNONE, vals_off: off })?;
                } else {
                    ser.comp_vals.n = off as usize;
                }
            }
        }
        day += 1;
        if !j.eat(b',') { j.expect(b']')?; break; }
    }
    Ok(day)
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
