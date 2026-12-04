//! Model JSON (as `JSON.stringify(normalize(model))`, or any model `validate`
//! accepts) to `Model`. Mirrors `validate()` in model.ts: the same paths and
//! nearly the same messages. The one deliberate difference: a field the model
//! does not define is refused (the encoder never drops information).

use crate::concepts::{merge_sort, Concepts, Sref, MAX_CONCEPTS};
use crate::json::{Kind, Num, J};
use crate::model::*;
use crate::util::*;
use crate::vocab;

/// validate() checks sections in this order; the reported error is the first
/// one found in the earliest section.
pub mod rank {
    /// number spelling (`validateJson`), reported first
    pub const NUMBER: u32 = 0;
    pub const START: u32 = 1;
    pub const DAYS: u32 = 2;
    pub const PATIENT: u32 = 3;
    pub const SOURCE: u32 = 4;
    pub const BLEEDING: u32 = 5;
    pub const VOLUME: u32 = 6;
    pub const PAIN: u32 = 7;
    pub const CODED0: u32 = 8; // ..=14
    pub const SLEEP: u32 = 15;
    pub const PILL: u32 = 16;
    pub const SYMPTOMS: u32 = 17;
    pub const MEDS: u32 = 18;
    pub const BBT: u32 = 19;
    pub const SKINTEMP: u32 = 20;
    pub const CONDITIONS: u32 = 21;
    pub const COVERAGE: u32 = 22;
    pub const ANSWERS: u32 = 23;
    pub const INTERVALS: u32 = 24;
    pub const PROCEDURES: u32 = 25;
    pub const CUSTOM: u32 = 26;
    pub const LABELS: u32 = 27;
    pub const FACTS: u32 = 28;
    pub const OTHER: u32 = 29;
    pub const REDUCED: u32 = 30;
    pub const TIMES: u32 = 31;
}

/// The first error per validate section; reported as "<path>: <message> (day d, date)".
pub struct Errs {
    pub best: u32,
    pub msg: Buf,
    pub day: i64,
    pub start: Option<i64>,
    tmp: Buf,
}
impl Errs {
    pub fn new<M: Mem>(m: &mut M) -> R<Errs> {
        Ok(Errs { best: u32::MAX, msg: Buf::new(m, 1024)?, day: -1, start: None, tmp: Buf::new(m, 1024)? })
    }
    pub fn any(&self) -> bool {
        self.best != u32::MAX
    }
    /// Records an error if its section is earlier than the best so far.
    pub fn add(&mut self, rank: u32, day: i64, f: impl FnOnce(&mut Buf)) {
        if rank < self.best {
            self.best = rank;
            self.msg.clear();
            f(&mut self.msg);
            self.day = day;
        }
    }
    /// Final message text in `out`.
    pub fn finish(&mut self) -> &[u8] {
        if self.day >= 0 {
            self.tmp.clear();
            self.tmp.s(b" (day ");
            self.tmp.i(self.day);
            self.tmp.s(b", ");
            match self.start {
                Some(s) => push_date(&mut self.tmp, s + self.day),
                None => self.tmp.s(b"?"),
            }
            self.tmp.s(b")");
            let t = self.tmp.as_slice();
            for &c in t {
                self.msg.byte(c);
            }
            self.day = -1;
        }
        self.msg.as_slice()
    }
}

/// Writes `JSON.stringify(s)` for a string value (for messages).
pub fn quoted(b: &mut Buf, s: &[u8]) {
    b.byte(b'"');
    b.esc(s);
    b.byte(b'"');
}
fn raw_short(b: &mut Buf, raw: &[u8]) {
    let n = raw.len().min(80);
    b.s(raw.get(..n).unwrap_or(&[]));
    if raw.len() > n {
        b.s(b"...");
    }
}

/// A concept key's problem, as `conceptProblem`; on success the (system, code).
/// `canon`: apply `canonKey` first (SNOMED CT written as "http://snomed.info/sct|id").
pub enum KeyRes<'a> {
    Ok(u16, &'a [u8], Option<&'a [u8]>), // well-known system index, or (u16::MAX, code, Some(system uri))
    Bad(&'static str, Option<&'static str>),
}

/// Checks a concept key and returns its parts. The message is written into `msg` on failure.
pub fn check_key<'a>(key: &'a [u8], canon: bool, msg: &mut Buf) -> Option<(Option<u16>, &'a [u8], &'a [u8])> {
    const SCT_PREFIX: &[u8] = b"http://snomed.info/sct|";
    let mut key = key;
    if canon && key.starts_with(SCT_PREFIX) {
        let rest = key.get(SCT_PREFIX.len()..).unwrap_or(&[]);
        if sctid_problem(rest).is_none() {
            key = rest;
        }
    }
    if key.is_empty() {
        msg.s(b"must be a non-empty string");
        return None;
    }
    if is_digits(key) {
        if let Some(p) = sctid_problem(key) {
            msg.s(b"SNOMED CT id ");
            msg.s(key);
            msg.byte(b' ');
            msg.s(p.as_bytes());
            return None;
        }
        return Some((Some(vocab::SCT), b"", key));
    }
    let Some(bar) = key.iter().position(|&c| c == b'|') else {
        quoted(msg, key);
        msg.s(b" is neither a SNOMED CT id nor \"<system>|<code>\"");
        return None;
    };
    let system = key.get(..bar).unwrap_or(&[]);
    let code = key.get(bar + 1..).unwrap_or(&[]);
    if system.is_empty() {
        quoted(msg, key);
        msg.s(b" is neither a SNOMED CT id nor \"<system>|<code>\"");
        return None;
    }
    let utf16_len: usize = {
        let mut n = 0;
        let mut i = 0;
        while i < system.len() {
            let (c, k) = utf8_at(system, i);
            n += if c >= 0x10000 { 2 } else { 1 };
            i += k.max(1);
        }
        n
    };
    if utf16_len > 255 {
        msg.s(b"system URI has ");
        msg.u(utf16_len as u64);
        msg.s(b" characters (limit 255)");
        return None;
    }
    if !system_ok(system) {
        msg.s(b"system ");
        quoted(msg, system);
        msg.s(b" is not an absolute URI of printable ASCII without spaces or \"|\"");
        return None;
    }
    if system == at(&vocab::WELL_KNOWN, 0) {
        if sctid_problem(code).is_none() {
            msg.s(b"SNOMED CT codes are written bare: use ");
            quoted(msg, code);
        } else {
            msg.s(b"SNOMED CT code ");
            quoted(msg, code);
            msg.byte(b' ');
            msg.s(sctid_problem(code).unwrap_or("").as_bytes());
        }
        return None;
    }
    if code.is_empty() {
        msg.s(b"code is empty");
        return None;
    }
    let n = count_chars(code);
    if n > 128 {
        msg.s(b"code has ");
        msg.u(n as u64);
        msg.s(b" characters (limit 128)");
        return None;
    }
    if has_bad_char(code) {
        msg.s(b"code contains a control character or an unpaired surrogate");
        return None;
    }
    if bad_code_space(code) {
        msg.s(b"code must have no leading, trailing, repeated or non-space whitespace (FHIR code syntax)");
        return None;
    }
    let wk = vocab::WELL_KNOWN.iter().position(|w| *w == system).map(|i| i as u16);
    Some((wk, system, code))
}

/// observation-category|vital-signs: a built-in concept (it takes no label) though not one of the interned built-ins.
pub fn is_vital_signs_category(cs: &Concepts, g: u32) -> bool {
    cs.code_of(g) == b"vital-signs" && cs.system_uri(cs.sys_of(g)) == vocab::OBS_CAT
}

/// `labelProblem`.
pub fn label_problem(s: &[u8]) -> Option<&'static str> {
    if s.is_empty() {
        return Some("must be a non-empty string");
    }
    if count_chars(s) > 200 {
        return Some("has more than 200 characters (limit 200)");
    }
    if has_bad_char(s) {
        return Some("contains a control character or an unpaired surrogate");
    }
    if untrimmed(s) {
        return Some("has leading or trailing whitespace");
    }
    None
}

pub struct P<'a, M: Mem> {
    pub j: J<'a>,
    pub mem: &'a mut M,
    pub e: Errs,
    pub card: Card,
    key: Buf,
    sv: Buf,
    path: Buf,
    /// lengths of per-day arrays as given (checked against days at the end)
    lens: [(u32, usize, &'static [u8]); 64],
    nlens: usize,
    days: Option<i64>,
    /// raw custom values counts per custom series (for length checks)
    labels_seen: bool,
    /// the series key of the per-day array being read (entries form allowed), and the
    /// index of the entry whose value is being read (paths `name[d][j].value`)
    ekey: Option<usize>,
    ent: Option<usize>,
    ek: Buf,
    /// one day's entries, and index scratch to sort them
    ents: &'static mut [Ent],
    six: &'static mut [u32],
    stmp: &'static mut [u32],
    /// per concept: its item's position + 1 in the pool, for the day being read
    dpos: &'static mut [u32],
}

const KEYS: [&[u8]; 28] = [
    b"start", b"days", b"bleeding", b"pain", b"symptoms", b"bbt", b"mucus", b"ovulationTest", b"progesteroneTest",
    b"pregnancyTest", b"sex", b"mood", b"energy", b"sleep", b"pill", b"medications", b"intervals", b"procedures", b"custom",
    b"labels", b"patient", b"source", b"conditions", b"coverage", b"volume", b"skinTemp", b"answers", b"reduced",
];

/// Parses and type-checks a model. Returns the card; errors are in `e`.
pub fn parse<'a, M: Mem>(mem: &'a mut M, input: &'a [u8]) -> R<P<'a, M>> {
    if core::str::from_utf8(input).is_err() {
        return Err(malformed("the model JSON is not valid UTF-8"));
    }
    let m = Model::new(mem)?;
    let cs = Concepts::new(mem)?;
    let e = Errs::new(mem)?;
    let key = Buf::new(mem, 8192)?;
    let sv = Buf::new(mem, 8192)?;
    let path = Buf::new(mem, 1024)?;
    let ek = Buf::new(mem, 8192)?;
    let ents: &'static mut [Ent] = alloc(mem, DAY_CAP)?;
    let six: &'static mut [u32] = alloc(mem, DAY_CAP)?;
    let stmp: &'static mut [u32] = alloc(mem, DAY_CAP)?;
    let dpos: &'static mut [u32] = alloc(mem, MAX_CONCEPTS + 1)?;
    let mut p = P {
        j: J::new(input),
        mem,
        e,
        card: Card { m, cs },
        key,
        sv,
        path,
        lens: [(0, 0, b""); 64],
        nlens: 0,
        days: None,
        labels_seen: false,
        ekey: None,
        ent: None,
        ek,
        ents,
        six,
        stmp,
        dpos,
    };
    p.number_spellings();
    p.top()?;
    Ok(p)
}

impl<'a, M: Mem> P<'a, M> {
    /// `validateJson`: every number outside strings must be spelled -?(0|[1-9][0-9]*), not "-0".
    /// The reported position is in UTF-16 code units, as JavaScript counts.
    fn number_spellings(&mut self) {
        let s = self.j.s;
        let (mut i, mut u16pos, mut in_str) = (0usize, 0usize, false);
        while i < s.len() {
            let c = at(s, i);
            if in_str {
                if c == b'\\' {
                    // the escaped character is one UTF-16 unit unless it is a raw multi-byte one
                    i += 1;
                    u16pos += 1;
                    let c2 = at(s, i);
                    if c2 >= 0x80 {
                        let w = if c2 >= 0xF0 { 4 } else if c2 >= 0xE0 { 3 } else { 2 };
                        u16pos += if w == 4 { 2 } else { 1 };
                        i += w;
                        continue;
                    }
                    u16pos += 1;
                    i += 1;
                    continue;
                }
                if c == b'"' {
                    in_str = false;
                }
                if c >= 0x80 {
                    let w = if c >= 0xF0 { 4 } else if c >= 0xE0 { 3 } else { 2 };
                    u16pos += if w == 4 { 2 } else { 1 };
                    i += w;
                    continue;
                }
                u16pos += 1;
                i += 1;
                continue;
            }
            if c == b'"' {
                in_str = true;
                u16pos += 1;
                i += 1;
                continue;
            }
            if c == b'-' || c.is_ascii_digit() {
                // the token /^-?\d+(\.\d+)?([eE][+-]?\d+)?/, or the single character
                let st = i;
                let mut k = i;
                if at(s, k) == b'-' {
                    k += 1;
                }
                let d0 = k;
                while k < s.len() && at(s, k).is_ascii_digit() {
                    k += 1;
                }
                let tok_end = if k == d0 {
                    st + 1
                } else {
                    if at(s, k) == b'.' && at(s, k + 1).is_ascii_digit() {
                        k += 1;
                        while k < s.len() && at(s, k).is_ascii_digit() {
                            k += 1;
                        }
                    }
                    if matches!(at(s, k), b'e' | b'E') {
                        let mut q = k + 1;
                        if matches!(at(s, q), b'+' | b'-') {
                            q += 1;
                        }
                        if at(s, q).is_ascii_digit() {
                            while q < s.len() && at(s, q).is_ascii_digit() {
                                q += 1;
                            }
                            k = q;
                        }
                    }
                    k
                };
                let tok = s.get(st..tok_end).unwrap_or(&[]);
                let digits = tok.strip_prefix(b"-").unwrap_or(tok);
                let plain = !digits.is_empty() && digits.iter().all(|x| x.is_ascii_digit()) && (digits.len() == 1 || at(digits, 0) != b'0') && tok != b"-0";
                if !plain {
                    let pos = u16pos;
                    self.e.add(rank::NUMBER, -1, |b| {
                        b.byte(b'@');
                        b.u(pos as u64);
                        b.s(b": number \"");
                        b.s(tok);
                        b.s(b"\" is not a plain integer; the model JSON allows only -?(0|[1-9][0-9]*) and not -0");
                    });
                }
                u16pos += tok_end - st;
                i = tok_end;
                continue;
            }
            u16pos += 1;
            i += 1;
        }
    }
    fn top(&mut self) -> R<()> {
        if self.j.kind()? != Kind::Obj {
            return Err(malformed("the model must be a JSON object"));
        }
        let mut seen = [false; 28];
        let mut more = self.j.obj_first(&mut self.key)?;
        // labels are parsed last (they need every other concept interned first
        // only for the "unused" warning, which is not an error), so remember where they are
        let mut labels_at: Option<usize> = None;
        while more {
            let k = KEYS.iter().position(|k| *k == self.key.as_slice());
            match k {
                None => {
                    let kk = self.key.as_slice();
                    self.e.add(rank::OTHER, -1, |b| {
                        b.s(kk);
                        b.s(b": not a field of the cycle-year model; the encoder refuses rather than drop it");
                    });
                    self.j.skip()?;
                }
                Some(i) => {
                    if at(&seen, i) {
                        return Err(malformed("the model JSON has a duplicate key"));
                    }
                    put(&mut seen, i, true);
                    match i {
                        0 => self.start()?,
                        1 => self.days_()?,
                        2 => self.bleeding()?,
                        3 => self.pain()?,
                        4 => self.sets(0)?,
                        5 => self.bbt()?,
                        6..=12 => self.coded(i - 6)?,
                        13 => self.sleep()?,
                        14 => self.pill()?,
                        15 => self.sets(1)?,
                        16 => self.intervals()?,
                        17 => self.procedures()?,
                        18 => self.customs()?,
                        20 => self.patient()?,
                        21 => self.source()?,
                        22 => self.conditions()?,
                        23 => self.coverage()?,
                        24 => self.volume()?,
                        25 => self.skin_temp()?,
                        26 => self.answers()?,
                        27 => self.reduced()?,
                        _ => {
                            labels_at = Some(self.j.i);
                            self.j.skip()?;
                        }
                    }
                }
            }
            more = self.j.obj_next(&mut self.key)?;
        }
        if !self.j.at_end() {
            return Err(malformed("the model JSON has trailing characters"));
        }
        if !at(&seen, 0) {
            self.e.add(rank::START, -1, |b| b.s(b"start: \"undefined\" is not a calendar date YYYY-MM-DD"));
        }
        if !at(&seen, 1) {
            self.e.add(rank::DAYS, -1, |b| b.s(b"days: undefined is not an integer in 1..400"));
        }
        if let Some(pos) = labels_at {
            let save = self.j.i;
            self.j.i = pos;
            self.labels()?;
            self.j.i = save;
            self.labels_seen = true;
        }
        // per-day array lengths
        if let Some(n) = self.days {
            for k in 0..self.nlens {
                let (rk, len, name) = at(&self.lens, k);
                if len as i64 > n {
                    self.e.add(rk, -1, |b| {
                        b.s(name);
                        b.s(b": has ");
                        b.u(len as u64);
                        b.s(b" entries for a ");
                        b.i(n);
                        b.s(b"-day window");
                    });
                }
            }
            self.card.m.days = n as u32;
        }
        Ok(())
    }

    fn note_len(&mut self, rk: u32, len: usize, name: &'static [u8]) {
        if self.nlens < 64 {
            put(&mut self.lens, self.nlens, (rk, len, name));
            self.nlens += 1;
        }
    }

    fn start(&mut self) -> R<()> {
        let ok = if self.j.kind()? == Kind::Str {
            self.j.string(&mut self.sv)?;
            parse_date(self.sv.as_slice())
        } else {
            self.j.skip()?;
            None
        };
        match ok {
            Some(d) if (0..=MAX_START as i64).contains(&d) => {
                self.card.m.start = d as u32;
                self.e.start = Some(d);
            }
            Some(_) => {
                let s = self.sv.as_slice();
                self.e.add(rank::START, -1, |b| {
                    b.s(b"start: ");
                    b.s(s);
                    b.s(b" is outside 2000-01-01..2099-12-31");
                })
            }
            None => self.e.add(rank::START, -1, |b| b.s(b"start: not a calendar date YYYY-MM-DD")),
        }
        Ok(())
    }
    fn days_(&mut self) -> R<()> {
        let v = if self.j.kind()? == Kind::Num { self.j.num()? } else { self.j.skip().map(|_| Num::Other)? };
        match v {
            Num::Int(n) if (1..=MAXD as i64).contains(&n) => self.days = Some(n),
            _ => self.e.add(rank::DAYS, -1, |b| b.s(b"days: is not an integer in 1..400")),
        }
        Ok(())
    }

    /// Iterates a per-day array (or null). `f` handles one non-null element at day i.
    fn per_day(&mut self, rk: u32, name: &'static [u8], mut f: impl FnMut(&mut Self, usize) -> R<()>) -> R<()> {
        match self.j.kind()? {
            Kind::Null => {
                self.j.null()?;
                return Ok(());
            }
            Kind::Arr => {}
            _ => {
                self.j.skip()?;
                self.e.add(rk, -1, |b| {
                    b.s(name);
                    b.s(b": must be an array");
                });
                return Ok(());
            }
        }
        let key = self.ekey.take();
        let mut i = 0usize;
        let mut more = self.j.arr_first()?;
        while more {
            if self.j.kind()? == Kind::Null {
                self.j.null()?;
            } else if key.is_some() && self.entries_ahead()? {
                self.day_entries(rk, name, key.unwrap_or(0), i, &mut f)?;
            } else {
                f(self, i)?;
            }
            i += 1;
            more = self.j.arr_next()?;
        }
        self.note_len(rk, i, name);
        Ok(())
    }

    /// Whether the value at the current position is a day in the entries form: an
    /// array with at least one object that has a "value" field.
    fn entries_ahead(&mut self) -> R<bool> {
        if self.j.kind()? != Kind::Arr {
            return Ok(false);
        }
        let raw = self.j.raw_value()?;
        let mut q = J::new(raw);
        let mut more = q.arr_first()?;
        while more {
            if q.kind()? == Kind::Obj {
                let mut m2 = q.obj_first(&mut self.ek)?;
                while m2 {
                    if self.ek.as_slice() == b"value" {
                        return Ok(true);
                    }
                    q.skip()?;
                    m2 = q.obj_next(&mut self.ek)?;
                }
            } else {
                q.skip()?;
            }
            more = q.arr_next()?;
        }
        Ok(false)
    }

    /// An error at `name[i][j]<suffix>`.
    fn err_ent(&mut self, rk: u32, name: &[u8], i: usize, j: usize, suffix: &[u8], msg: &[u8]) {
        let p = &mut self.path;
        p.clear();
        p.s(name);
        p.byte(b'[');
        p.u(i as u64);
        if j != usize::MAX {
            p.s(b"][");
            p.u(j as u64);
        }
        p.byte(b']');
        p.s(suffix);
        let path = p.as_slice();
        self.e.add(rk, i as i64, |b| {
            b.s(path);
            b.s(b": ");
            b.s(msg);
        });
    }

    /// The `time` of entry j of day i: TNONE when null or invalid (with an error).
    fn ent_time(&mut self, rk: u32, name: &[u8], i: usize, j: usize) -> R<u32> {
        let t = match self.j.kind()? {
            Kind::Null => {
                self.j.null()?;
                return Ok(TNONE);
            }
            Kind::Str => {
                self.j.string(&mut self.sv)?;
                parse_tod(self.sv.as_slice())
            }
            _ => {
                self.j.skip()?;
                None
            }
        };
        if t.is_none() {
            self.err_ent(rk, name, i, j, b".time", TOD_MSG);
        }
        Ok(t.unwrap_or(TNONE))
    }

    /// Reads entry j's value through the series' own reader `f` (which stores into day
    /// i's base slot), then restores the slot: the value, or for a components reading
    /// the index of its values appended to `ex_cv`.
    fn capture(&mut self, rk: u32, name: &[u8], key: usize, i: usize, j: usize, f: &mut dyn FnMut(&mut Self, usize) -> R<()>) -> R<Option<i64>> {
        if self.card.m.is_comp(key) {
            let ci = key - NTIMED;
            let nc = self.card.m.custom.get(ci).map(|c| c.ncomp).unwrap_or(0);
            let mut old = [QNONE; MAX_COMP];
            if let Some(c) = self.card.m.custom.get_mut(ci) {
                for (k, o) in old.iter_mut().enumerate().take(nc) {
                    *o = c.cval(k, i);
                    c.set_cval(k, i, QNONE);
                }
            }
            self.ent = Some(j);
            f(self, i)?;
            self.ent = None;
            let start = self.card.m.ex_cv.n;
            let mut any = false;
            for (k, o) in old.iter().enumerate().take(nc) {
                let v = self.card.m.custom.get(ci).map(|c| c.cval(k, i)).unwrap_or(QNONE);
                any |= v != QNONE;
                self.card.m.ex_cv.push(self.mem, v)?;
                if let Some(c) = self.card.m.custom.get_mut(ci) {
                    c.set_cval(k, i, *o);
                }
            }
            if !any {
                self.err_ent(rk, name, i, j, b".value", b"records no component");
                return Ok(None);
            }
            return Ok(Some(start as i64));
        }
        let old = self.card.m.base_get(key, i);
        self.card.m.base_set(key, i, None);
        self.ent = Some(j);
        f(self, i)?;
        self.ent = None;
        let v = self.card.m.base_get(key, i);
        self.card.m.base_set(key, i, old);
        Ok(v)
    }

    /// One day in the entries form of a single-valued series (model.ts checkEntries):
    /// the first entry becomes the day's base value, the others `Ex` entries (check.rs
    /// puts them in canonical order).
    fn day_entries(&mut self, rk: u32, name: &'static [u8], key: usize, i: usize, f: &mut dyn FnMut(&mut Self, usize) -> R<()>) -> R<()> {
        let comp = self.card.m.is_comp(key);
        let nc = if comp { self.card.m.custom.get(key - NTIMED).map(|c| c.ncomp).unwrap_or(0) } else { 0 };
        let mut ng = 0usize;
        let mut j = 0usize;
        let mut more = self.j.arr_first()?;
        while more {
            if self.j.kind()? != Kind::Obj {
                self.j.skip()?;
                self.err_ent(rk, name, i, j, b"", b"must be an entry {value, time?}: a day is written either as plain values or as entries, never both");
            } else {
                let (mut val, mut tm, mut has) = (None::<i64>, TNONE, false);
                let mut m2 = self.j.obj_first(&mut self.ek)?;
                while m2 {
                    if self.ek.as_slice() == b"value" {
                        has = true;
                        if self.j.kind()? == Kind::Null {
                            self.j.null()?;
                            self.err_ent(rk, name, i, j, b".value", b"is required: an entry without a value is no entry");
                        } else if i < MAXD {
                            val = self.capture(rk, name, key, i, j, f)?;
                        } else {
                            self.ent = Some(j);
                            f(self, i)?;
                            self.ent = None;
                        }
                    } else if self.ek.as_slice() == b"time" {
                        tm = self.ent_time(rk, name, i, j)?;
                    } else {
                        let mut kb = [0u8; 64];
                        let kl = self.ek.n.min(64);
                        for (d, s) in kb.iter_mut().zip(self.ek.as_slice().iter()) {
                            *d = *s;
                        }
                        let mut sfx = [0u8; 65];
                        put(&mut sfx, 0, b'.');
                        for (d, s) in sfx.iter_mut().skip(1).zip(kb.iter().take(kl)) {
                            *d = *s;
                        }
                        self.err_ent(rank::OTHER, name, i, j, sfx.get(..kl + 1).unwrap_or(b"."), b"unknown field (allowed: value, time)");
                        self.j.skip()?;
                    }
                    m2 = self.j.obj_next(&mut self.ek)?;
                }
                if !has {
                    self.err_ent(rk, name, i, j, b"", b"must be an entry {value, time?}: a day is written either as plain values or as entries, never both");
                }
                if let (Some(v), true) = (val, ng < DAY_CAP) {
                    put(self.ents, ng, Ent { v, t: tm, j: j as u32 });
                    ng += 1;
                }
            }
            j += 1;
            more = self.j.arr_next()?;
        }
        // identical entries (the same value and time, or both without one; a reading is
        // identified by its time alone) are adjacent once sorted by (time, value, position)
        for q in 0..ng {
            put(self.six, q, q as u32);
        }
        {
            let (six, stmp, ents) = (&mut *self.six, &mut *self.stmp, &*self.ents);
            let k = |q: u32| {
                let e = at(ents, q as usize);
                (e.t, if comp { 0 } else { e.v }, e.j)
            };
            merge_sort(six.get_mut(..ng).unwrap_or(&mut []), stmp.get_mut(..ng).unwrap_or(&mut []), |a, b| k(a) < k(b));
        }
        let ent = |p: &Self, q: usize| at(p.ents, at(p.six, q) as usize);
        let dup = (1..ng).any(|q| {
            let (x, y) = (ent(self, q - 1), ent(self, q));
            x.t == y.t && (comp || x.v == y.v)
        });
        if dup {
            self.err_ent(rk, name, i, usize::MAX, b"", b"two identical entries on one day (the same value, and the same time or both without a time)");
        }
        if key == T_BLEEDING {
            let bleeds = |v: i64| v != 1 && v != 2;
            // one state per time: every timed entry after the first (in input order) at its time
            let mut q = 0usize;
            while q < ng {
                let t = ent(self, q).t;
                let mut r = q;
                let mut first = u32::MAX;
                while r < ng && ent(self, r).t == t {
                    first = first.min(ent(self, r).j);
                    r += 1;
                }
                if t != TNONE {
                    for s in q..r {
                        let jj = ent(self, s).j;
                        if jj != first {
                            self.err_ent(rk, name, i, jj as usize, b"", b"a second bleeding entry at the same time; one bleeding state per time");
                        }
                    }
                }
                q = r;
            }
            // untimed entries, in input order (ents are in input order)
            let mut untimed = [usize::MAX; 2];
            let mut nu = 0usize;
            for a in 0..ng {
                if at(self.ents, a).t == TNONE {
                    if nu < 2 {
                        put(&mut untimed, nu, a);
                    }
                    nu += 1;
                }
            }
            if nu > 1 {
                let jj = at(self.ents, at(&untimed, 1)).j as usize;
                self.err_ent(rk, name, i, jj, b"", b"a second bleeding entry without a time; a day has one bleeding state unless its entries carry times");
            } else if nu == 1 {
                let u = at(self.ents, at(&untimed, 0));
                for a in 0..ng {
                    let g = at(self.ents, a);
                    if g.t != TNONE && bleeds(g.v) != bleeds(u.v) {
                        self.err_ent(rk, name, i, g.j.max(u.j) as usize, b"", b"contradicts the day's bleeding entry without a time (bleeding against no bleeding); only timed entries can change during a day");
                    }
                }
            }
        }
        if i >= MAXD || ng == 0 {
            return Ok(());
        }
        let Ent { v: v0, t: t0, .. } = at(self.ents, 0);
        if comp {
            if let Some(c) = self.card.m.custom.get_mut(key - NTIMED) {
                for k in 0..nc {
                    let v = self.card.m.ex_cv.get(v0 as usize + k);
                    c.set_cval(k, i, v);
                }
            }
        } else {
            self.card.m.base_set(key, i, Some(v0));
        }
        self.card.m.set_base_tm(self.mem, key, i, t0)?;
        for a in 1..ng {
            let Ent { v, t, .. } = at(self.ents, a);
            self.push_ex(key, i, v, t)?;
        }
        Ok(())
    }

    fn push_ex(&mut self, key: usize, d: usize, val: i64, tm: u32) -> R<()> {
        if self.card.m.ex.n >= MAX_FACTS {
            self.e.add(rank::FACTS, -1, |b| b.s(b"the model has more than 20000 facts (limit 20000); the Bundle would exceed the codec output limit"));
            return Err(malformed("the model has more than 20000 facts (limit 20000); the Bundle would exceed the codec output limit"));
        }
        let uk = if key >= NTIMED { NTIMED + self.card.m.custom.get(key - NTIMED).map(|c| c.uid as usize).unwrap_or(0) } else { key };
        self.card.m.ex.push(self.mem, Ex { key: uk as u8, day: d as u16, val, tm })
    }

    fn err_day(&mut self, rk: u32, name: &[u8], i: usize, raw: &[u8], what: &[u8]) {
        let p = &mut self.path;
        p.clear();
        p.s(name);
        p.byte(b'[');
        p.u(i as u64);
        p.byte(b']');
        if let Some(j) = self.ent {
            p.byte(b'[');
            p.u(j as u64);
            p.s(b"].value");
        }
        let path = p.as_slice();
        self.e.add(rk, i as i64, |b| {
            b.s(path);
            b.s(b": ");
            raw_short(b, raw);
            b.s(what);
        });
    }

    fn enum_day(&mut self, rk: u32, name: &'static [u8], table: &'static [&'static [u8]], store: fn(&mut Model, usize, u8)) -> R<()> {
        self.ekey = Some(if name == b"bleeding" { T_BLEEDING } else { T_PILL });
        self.per_day(rk, name, |p, i| {
            let raw = p.j.raw_value()?;
            let mut idx = None;
            if p.j.kind()? == Kind::Str {
                p.j.string(&mut p.sv)?;
                idx = table.iter().position(|t| *t == p.sv.as_slice());
            } else {
                p.j.skip()?;
            }
            match idx {
                Some(k) if i < MAXD => store(&mut p.card.m, i, k as u8 + 1),
                Some(_) => {}
                None => {
                    let mut w = Buf::empty();
                    let _ = &mut w;
                    p.err_day(rk, name, i, raw, b" is not one of the allowed values");
                }
            }
            Ok(())
        })
    }
    fn bleeding(&mut self) -> R<()> {
        self.enum_day(rank::BLEEDING, b"bleeding", &vocab::BLEEDING, |m, i, v| put(m.bleeding, i, v))
    }
    fn pill(&mut self) -> R<()> {
        self.enum_day(rank::PILL, b"pill", &vocab::PILL_LOG, |m, i, v| put(m.pill, i, v))
    }
    fn int_day(&mut self, rk: u32, name: &'static [u8], lo: i64, hi: i64, what: &'static [u8], store: fn(&mut Model, usize, i64)) -> R<()> {
        self.ekey = Some(match name {
            b"volume" => T_VOLUME,
            b"pain" => T_PAIN,
            _ => T_SLEEP,
        });
        self.per_day(rk, name, |p, i| {
            let raw = p.j.raw_value()?;
            let v = if p.j.kind()? == Kind::Num { p.j.num()? } else { p.j.skip().map(|_| Num::Other)? };
            match v {
                Num::Int(x) if x >= lo && x <= hi => {
                    if i < MAXD {
                        store(&mut p.card.m, i, x)
                    }
                }
                _ => p.err_day(rk, name, i, raw, what),
            }
            Ok(())
        })
    }
    fn pain(&mut self) -> R<()> {
        self.int_day(
            rank::PAIN,
            b"pain",
            0,
            10,
            b" is not an integer 0..10 (LOINC 72514-3 is a 0-10 scale; use a custom quantity series for other scales)",
            |m, i, v| put(m.pain, i, v as u8 + 1),
        )
    }
    fn sleep(&mut self) -> R<()> {
        self.int_day(rank::SLEEP, b"sleep", 0, 1440, b" is not an integer number of minutes 0..1440", |m, i, v| put(m.sleep, i, v as u16))
    }

    /// Reads a concept key string at the current position (any JSON value).
    /// Returns the concept id, or None after recording an error at `path`.
    fn concept(&mut self, rk: u32, day: i64, canon: bool) -> R<Option<u32>> {
        let raw = self.j.raw_value()?;
        if self.j.kind()? != Kind::Str {
            self.j.skip()?;
            let path = self.path.as_slice();
            self.e.add(rk, day, |b| {
                b.s(path);
                b.s(b": ");
                raw_short(b, raw);
                b.s(b": must be a non-empty string");
            });
            return Ok(None);
        }
        self.j.string(&mut self.sv)?;
        self.key_to_concept(rk, day, canon)
    }
    /// The concept in `self.sv`.
    fn key_to_concept(&mut self, rk: u32, day: i64, canon: bool) -> R<Option<u32>> {
        let mut msg = Buf::new(self.mem, 600)?;
        let s: &[u8] = self.sv.as_slice();
        let too_long = self.sv.over;
        let res = if too_long {
            msg.s(b"is longer than any valid concept key");
            None
        } else {
            check_key(s, canon, &mut msg)
        };
        match res {
            None => {
                let path = self.path.as_slice();
                let mm = msg.as_slice();
                self.e.add(rk, day, |b| {
                    b.s(path);
                    b.s(b": ");
                    quoted(b, s);
                    b.s(b": ");
                    b.s(mm);
                });
                Ok(None)
            }
            Some((wk, system, code)) => {
                let sys = match wk {
                    Some(i) => i,
                    None => self.card.cs.system(self.mem, system)?,
                };
                let (g, _) = self.card.cs.intern(self.mem, sys, code)?;
                Ok(Some(g))
            }
        }
    }

    fn coded(&mut self, s: usize) -> R<()> {
        let rk = rank::CODED0 + s as u32;
        let name = at(&vocab::CODED_NAMES, s);
        let levels = vocab::coded_levels(s);
        self.ekey = Some(T_CODED0 + s);
        self.per_day(rk, name, |p, i| {
            let raw = p.j.raw_value()?;
            if p.j.kind()? != Kind::Str {
                p.j.skip()?;
                p.err_day(rk, name, i, raw, b" must be a level name or a concept key");
                return Ok(());
            }
            p.j.string(&mut p.sv)?;
            if let Some(k) = levels.iter().position(|l| *l == p.sv.as_slice()) {
                if i < MAXD {
                    put(p.card.m.coded.get_mut(s).map(|x| &mut **x).unwrap_or(&mut []), i, k as u32 + 1);
                }
                return Ok(());
            }
            // codedOk: conceptProblem(canonKey(v))
            p.path.clear();
            p.path.s(name);
            p.path.byte(b'[');
            p.path.u(i as u64);
            p.path.byte(b']');
            if let Some(j) = p.ent {
                p.path.byte(b'[');
                p.path.u(j as u64);
                p.path.s(b"].value");
            }
            if let Some(g) = p.key_to_concept(rk, i as i64, true)? {
                if i < MAXD {
                    put(p.card.m.coded.get_mut(s).map(|x| &mut **x).unwrap_or(&mut []), i, ESC | g);
                }
            }
            Ok(())
        })
    }

    /// symptoms (which = 0) or medications (which = 1)
    fn sets(&mut self, which: usize) -> R<()> {
        let (rk, name): (u32, &'static [u8]) = if which == 0 { (rank::SYMPTOMS, b"symptoms") } else { (rank::MEDS, b"medications") };
        self.set_series(rk, name, which, None)
    }

    /// A per-day set series. `which`: 0 symptoms, 1 medications, 2 custom coded (custom index in `ci`).
    fn set_series(&mut self, rk: u32, name: &'static [u8], which: usize, ci: Option<usize>) -> R<()> {
        let pname: &'static [u8] = name;
        let mut last_day = 0usize;
        let first = self.card.m.nitems as u32;
        // all days before the first item point at `first`
        let set_off = |m: &mut Model, d: usize, v: u32| match (which, ci) {
            (0, _) => put(m.symptoms.off, d, v),
            (1, _) => put(m.meds.off, d, v),
            (_, Some(c)) => {
                if let Some(cs) = m.custom.get_mut(c) {
                    put(cs.set.off, d, v)
                }
            }
            _ => {}
        };
        for d in 0..=MAXD {
            set_off(&mut self.card.m, d, first);
        }
        self.per_day(rk, pname, |p, i| {
            if i < MAXD {
                // days between last_day and i are empty
                let cur = p.card.m.nitems as u32;
                for d in last_day..=i {
                    set_off(&mut p.card.m, d, cur);
                }
            }
            if p.entries_ahead()? {
                p.set_entries(rk, pname, which, ci, i)?;
                if i < MAXD {
                    let cur = p.card.m.nitems as u32;
                    set_off(&mut p.card.m, i + 1, cur);
                }
                last_day = i + 1;
                return Ok(());
            }
            if p.j.kind()? != Kind::Arr {
                let raw = p.j.raw_value()?;
                p.j.skip()?;
                p.err_day(rk, pname, i, raw, b" must be an array");
                last_day = i + 1;
                return Ok(());
            }
            let day_start = p.card.m.nitems;
            let mut j = 0usize;
            let mut more = p.j.arr_first()?;
            while more {
                p.path.clear();
                match ci {
                    Some(c) => {
                        p.path.s(b"custom[");
                        p.path.u(c as u64);
                        p.path.s(b"].values");
                    }
                    None => p.path.s(pname),
                }
                p.path.byte(b'[');
                p.path.u(i as u64);
                p.path.s(b"][");
                p.path.u(j as u64);
                p.path.byte(b']');
                let item = if which == 1 { p.med_item(rk, i)? } else { p.concept(rk, i as i64, true)? };
                if let Some(v) = item {
                    // duplicate check (by concept)
                    let dup = p.day_has(day_start, v & !MISSED, true).is_some();
                    if dup {
                        let path = p.path.as_slice();
                        p.e.add(rk, i as i64, |b| {
                            b.s(path);
                            b.s(b": duplicate concept on one day");
                        });
                    } else if i < MAXD {
                        p.card.m.push_item(v).map_err(|e| {
                            p.e.add(rank::FACTS, -1, |b| b.s(b"the model has more than 20000 facts (limit 20000); the Bundle would exceed the codec output limit"));
                            e
                        })?;
                        let q = p.card.m.nitems;
                        put(p.dpos, (v & !MISSED) as usize, q as u32);
                    }
                }
                j += 1;
                more = p.j.arr_next()?;
            }
            if i < MAXD {
                let cur = p.card.m.nitems as u32;
                set_off(&mut p.card.m, i + 1, cur);
            }
            last_day = i + 1;
            Ok(())
        })?;
        let cur = self.card.m.nitems as u32;
        for d in last_day.min(MAXD)..=MAXD {
            set_off(&mut self.card.m, d, cur);
        }
        Ok(())
    }

    /// One day of a set series in the entries form: each item's first occurrence joins
    /// the day's set (with its time), a repeat becomes an `Ex` entry.
    fn set_entries(&mut self, rk: u32, name: &'static [u8], which: usize, ci: Option<usize>, i: usize) -> R<()> {
        let key = match (which, ci) {
            (1, _) => T_MEDS,
            (2, Some(c)) => NTIMED + c,
            _ => T_SYMPTOMS,
        };
        let idm = move |x: u32| if which == 1 { x & !MISSED } else { x };
        let day_start = self.card.m.nitems;
        let ex_start = self.card.m.ex.n;
        let mut j = 0usize;
        let mut more = self.j.arr_first()?;
        while more {
            if self.j.kind()? != Kind::Obj {
                self.j.skip()?;
                self.err_ent(rk, name, i, j, b"", b"must be an entry {value, time?}: a day is written either as plain values or as entries, never both");
            } else {
                let (mut item, mut tm, mut has) = (None::<u32>, TNONE, false);
                let mut m2 = self.j.obj_first(&mut self.ek)?;
                while m2 {
                    if self.ek.as_slice() == b"value" {
                        has = true;
                        self.path.clear();
                        self.path.s(name);
                        self.path.byte(b'[');
                        self.path.u(i as u64);
                        self.path.s(b"][");
                        self.path.u(j as u64);
                        self.path.s(b"].value");
                        item = if which == 1 { self.med_item(rk, i)? } else { self.concept(rk, i as i64, true)? };
                    } else if self.ek.as_slice() == b"time" {
                        tm = self.ent_time(rk, name, i, j)?;
                    } else {
                        let kl = self.ek.n.min(64);
                        let mut sfx = [0u8; 65];
                        put(&mut sfx, 0, b'.');
                        for (d, s) in sfx.iter_mut().skip(1).zip(self.ek.as_slice().iter().take(kl)) {
                            *d = *s;
                        }
                        self.err_ent(rank::OTHER, name, i, j, sfx.get(..kl + 1).unwrap_or(b"."), b"unknown field (allowed: value, time)");
                        self.j.skip()?;
                    }
                    m2 = self.j.obj_next(&mut self.ek)?;
                }
                if !has {
                    self.err_ent(rk, name, i, j, b"", b"must be an entry {value, time?}: a day is written either as plain values or as entries, never both");
                }
                if let (Some(v), true) = (item, i < MAXD) {
                    if self.day_has(day_start, idm(v), which == 1).is_some() {
                        self.push_ex(key, i, v as i64, tm)?;
                    } else {
                        self.card.m.push_item(v).map_err(|e| {
                            self.e.add(rank::FACTS, -1, |b| b.s(b"the model has more than 20000 facts (limit 20000); the Bundle would exceed the codec output limit"));
                            e
                        })?;
                        let q = self.card.m.nitems;
                        put(self.dpos, idm(v) as usize, q as u32);
                        self.card.m.set_item_tm(self.mem, q - 1, tm)?;
                    }
                }
            }
            j += 1;
            more = self.j.arr_next()?;
        }
        // identical entries (the same item and time; a medication whatever its status) are adjacent sorted by (item, time)
        let mut n = 0usize;
        for q in day_start..self.card.m.nitems {
            if n < DAY_CAP {
                put(self.ents, n, Ent { v: idm(at(self.card.m.items, q)) as i64, t: self.card.m.item_tm_get(q), j: 0 });
                n += 1;
            }
        }
        for q in ex_start..self.card.m.ex.n {
            let x = self.card.m.ex.get(q);
            if n < DAY_CAP {
                put(self.ents, n, Ent { v: idm(x.val as u32) as i64, t: x.tm, j: 0 });
                n += 1;
            }
        }
        for q in 0..n {
            put(self.six, q, q as u32);
        }
        {
            let (six, stmp, ents) = (&mut *self.six, &mut *self.stmp, &*self.ents);
            let k = |q: u32| {
                let e = at(ents, q as usize);
                (e.v, e.t)
            };
            merge_sort(six.get_mut(..n).unwrap_or(&mut []), stmp.get_mut(..n).unwrap_or(&mut []), |a, b| k(a) < k(b));
        }
        let dup = (1..n).any(|q| {
            let (x, y) = (at(self.ents, at(self.six, q - 1) as usize), at(self.ents, at(self.six, q) as usize));
            x.v == y.v && x.t == y.t
        });
        if dup {
            self.err_ent(rk, name, i, usize::MAX, b"", b"two identical entries on one day (the same value, and the same time or both without a time)");
        }
        Ok(())
    }

    /// The pool position of concept `id` among the items read so far for the day that
    /// began at `day_start` (`dpos` remembers the latest position of each concept).
    fn day_has(&self, day_start: usize, id: u32, meds: bool) -> Option<usize> {
        let p = at(self.dpos, id as usize) as usize;
        if p > day_start && p <= self.card.m.nitems {
            let x = at(self.card.m.items, p - 1);
            if (if meds { x & !MISSED } else { x }) == id {
                return Some(p - 1);
            }
        }
        None
    }

    fn med_item(&mut self, rk: u32, day: usize) -> R<Option<u32>> {
        if self.j.kind()? != Kind::Obj {
            self.j.skip()?;
            let path = self.path.as_slice();
            self.e.add(rk, day as i64, |b| {
                b.s(path);
                b.s(b": must be {code, status}");
            });
            return Ok(None);
        }
        let mut code: Option<u32> = None;
        let mut status: Option<u32> = None;
        let mut code_seen = false;
        let mut status_ok = false;
        let mut more = self.j.obj_first(&mut self.key)?;
        let mut bad_key = false;
        while more {
            let k = self.key.as_slice();
            if k == b"code" {
                code_seen = true;
                code = self.concept(rk, day as i64, true)?;
            } else if k == b"status" {
                if self.j.kind()? == Kind::Str {
                    self.j.string(&mut self.sv)?;
                    status = vocab::MED_STATUS.iter().position(|s| *s == self.sv.as_slice()).map(|x| x as u32);
                } else {
                    self.j.skip()?;
                }
                status_ok = status.is_some();
            } else {
                bad_key = true;
                self.j.skip()?;
            }
            more = self.j.obj_next(&mut self.key)?;
        }
        if !status_ok {
            let path = self.path.as_slice();
            self.e.add(rk, day as i64, |b| {
                b.s(path);
                b.s(b": status is not taken or not-taken");
            });
            return Ok(None);
        }
        if !code_seen {
            let path = self.path.as_slice();
            self.e.add(rk, day as i64, |b| {
                b.s(path);
                b.s(b": code must be a non-empty string");
            });
            return Ok(None);
        }
        if bad_key {
            let path = self.path.as_slice();
            self.e.add(rank::OTHER, -1, |b| {
                b.s(path);
                b.s(b": has a field other than code and status; the encoder refuses rather than drop it");
            });
        }
        Ok(code.map(|g| g | if status == Some(1) { MISSED } else { 0 }))
    }

    fn bbt(&mut self) -> R<()> {
        match self.j.kind()? {
            Kind::Null => {
                self.j.null()?;
                return Ok(());
            }
            Kind::Obj => {}
            _ => {
                self.j.skip()?;
                self.e.add(rank::BBT, -1, |b| b.s(b"bbt: must be an object or null"));
                return Ok(());
            }
        }
        self.card.m.bbt_on = true;
        let mut unit: Option<u8> = None;
        let mut more = self.j.obj_first(&mut self.key)?;
        let mut values_at: Option<usize> = None;
        while more {
            let k = self.key.as_slice();
            if k == b"unit" {
                if self.j.kind()? == Kind::Str {
                    self.j.string(&mut self.sv)?;
                    unit = match self.sv.as_slice() {
                        b"Cel" => Some(0),
                        b"[degF]" => Some(1),
                        _ => None,
                    };
                } else {
                    self.j.skip()?;
                }
                if unit.is_none() {
                    self.e.add(rank::BBT, -1, |b| b.s(b"bbt.unit: is not Cel or [degF] (another temperature series can be a custom quantity series)"));
                }
            } else if k == b"values" {
                values_at = Some(self.j.i);
                self.j.skip()?;
            } else {
                let kk = self.key.as_slice();
                self.e.add(rank::OTHER, -1, |b| {
                    b.s(b"bbt.");
                    b.s(kk);
                    b.s(b": not a field of bbt; the encoder refuses rather than drop it");
                });
                self.j.skip()?;
            }
            more = self.j.obj_next(&mut self.key)?;
        }
        if unit.is_none() {
            self.e.add(rank::BBT, -1, |b| b.s(b"bbt.unit: is not Cel or [degF] (another temperature series can be a custom quantity series)"));
        }
        self.card.m.bbt_unit = unit.unwrap_or(0);
        if let Some(pos) = values_at {
            let save = self.j.i;
            self.j.i = pos;
            let (lo, hi) = match unit {
                Some(0) => (3400, 4200),
                Some(_) => (9300, 10760),
                None => (0, 0),
            };
            self.ekey = Some(T_BBT);
            self.per_day(rank::BBT, b"bbt.values", |p, i| {
                let raw = p.j.raw_value()?;
                let v = if p.j.kind()? == Kind::Num { p.j.num()? } else { p.j.skip().map(|_| Num::Other)? };
                match v {
                    Num::Int(x) if x >= lo && x <= hi && hi > 0 => {
                        if i < MAXD {
                            put(p.card.m.bbt, i, x as u16)
                        }
                    }
                    _ => p.err_day(rank::BBT, b"bbt.values", i, raw, b" is not an integer number of hundredths in the unit's range (Cel 3400..4200, [degF] 9300..10760)"),
                }
                Ok(())
            })?;
            self.j.i = save;
        }
        Ok(())
    }

    fn int_field(&mut self) -> R<Option<i64>> {
        Ok(match self.j.kind()? {
            Kind::Num => match self.j.num()? {
                Num::Int(v) => Some(v),
                Num::Other => None,
            },
            _ => {
                self.j.skip()?;
                None
            }
        })
    }

    fn intervals(&mut self) -> R<()> {
        match self.j.kind()? {
            Kind::Null => return self.j.null(),
            Kind::Arr => {}
            _ => {
                self.j.skip()?;
                self.e.add(rank::INTERVALS, -1, |b| b.s(b"intervals: must be an array"));
                return Ok(());
            }
        }
        let mut idx = 0usize;
        let mut more = self.j.arr_first()?;
        while more {
            self.interval(idx)?;
            idx += 1;
            more = self.j.arr_next()?;
        }
        if idx > MAX_IV {
            self.e.add(rank::INTERVALS, -1, |b| {
                b.s(b"intervals: has ");
                b.u(idx as u64);
                b.s(b" intervals (limit 256)");
            });
        }
        Ok(())
    }
    fn ipath(&mut self, base: &[u8], i: usize, suffix: &[u8]) {
        self.path.clear();
        self.path.s(base);
        self.path.byte(b'[');
        self.path.u(i as u64);
        self.path.byte(b']');
        self.path.s(suffix);
    }
    fn interval(&mut self, i: usize) -> R<()> {
        if self.j.kind()? != Kind::Obj {
            self.j.skip()?;
            self.ipath(b"intervals", i, b"");
            let path = self.path.as_slice();
            self.e.add(rank::INTERVALS, -1, |b| {
                b.s(path);
                b.s(b": must be {kind, start, end} or {code, value, start, end}");
            });
            return Ok(());
        }
        let (mut kind, mut code, mut value, mut start, mut end) = (None, None, None, None, None);
        let (mut has_kind, mut has_code, mut has_value, mut bad_kind, mut ok) = (false, false, false, false, true);
        let mut more = self.j.obj_first(&mut self.key)?;
        while more {
            let k = self.key.as_slice();
            match k {
                b"kind" => {
                    has_kind = true;
                    if self.j.kind()? == Kind::Str {
                        self.j.string(&mut self.sv)?;
                        kind = vocab::INTERVAL_KIND.iter().position(|x| *x == self.sv.as_slice());
                    } else {
                        self.j.skip()?;
                    }
                    if kind.is_none() {
                        bad_kind = true;
                    }
                }
                b"code" => {
                    has_code = true;
                    self.ipath(b"intervals", i, b".code");
                    code = self.concept(rank::INTERVALS, -1, true)?;
                    if code.is_none() {
                        ok = false;
                    }
                }
                b"value" => {
                    has_value = true;
                    self.ipath(b"intervals", i, b".value");
                    value = self.concept(rank::INTERVALS, -1, true)?;
                    if value.is_none() {
                        ok = false;
                    }
                }
                b"start" => start = self.int_field()?,
                b"end" => end = self.int_field()?,
                _ => {
                    self.ipath(b"intervals", i, b".");
                    self.path.s(self.key.as_slice());
                    let path = self.path.as_slice();
                    self.e.add(rank::OTHER, -1, |b| {
                        b.s(path);
                        b.s(b": has a field the model does not define; the encoder refuses rather than drop it");
                    });
                    self.j.skip()?;
                }
            }
            more = self.j.obj_next(&mut self.key)?;
        }
        self.ipath(b"intervals", i, b"");
        if has_kind {
            if bad_kind {
                let path = self.path.as_slice();
                self.e.add(rank::INTERVALS, -1, |b| {
                    b.s(path);
                    b.s(b": kind is not one of the built-in kinds (use {code, value} for others)");
                });
                ok = false;
            }
            if has_code || has_value {
                let path = self.path.as_slice();
                self.e.add(rank::OTHER, -1, |b| {
                    b.s(path);
                    b.s(b": has both kind and code/value; the encoder refuses rather than drop one");
                });
            }
        } else if has_code {
            if !has_value {
                self.ipath(b"intervals", i, b".value");
                let path = self.path.as_slice();
                self.e.add(rank::INTERVALS, -1, |b| {
                    b.s(path);
                    b.s(b": must be a non-empty string");
                });
                ok = false;
            }
            if let Some(c) = code {
                let (sys, cc) = (self.card.cs.sys_of(c), self.card.cs.code_of(c));
                let reserved = vocab::OBS.iter().enumerate().any(|(oi, o)| o.0 == sys && o.1 == cc && !(vocab::O_CONTRACEPTION..=vocab::O_LACTATION).contains(&oi));
                let vital = sys == vocab::LOINC && vocab::is_vital_sign_loinc(cc);
                if reserved {
                    self.ipath(b"intervals", i, b".code");
                    let path = self.path.as_slice();
                    self.e.add(rank::INTERVALS, -1, |b| {
                        b.s(path);
                        b.s(b": is a built-in per-day series code and cannot be an interval code");
                    });
                    ok = false;
                }
                if vital {
                    self.ipath(b"intervals", i, b".code");
                    let path = self.path.as_slice();
                    self.e.add(rank::INTERVALS, -1, |b| {
                        b.s(path);
                        b.s(b": is an R4 vital-sign code, which requires a subject and category this card does not emit");
                    });
                    ok = false;
                }
            }
        } else {
            let path = self.path.as_slice();
            self.e.add(rank::INTERVALS, -1, |b| {
                b.s(path);
                b.s(b": must be {kind, start, end} or {code, value, start, end}");
            });
            ok = false;
        }
        let n = self.days.unwrap_or(MAXD as i64);
        let range_ok = matches!((start, end), (Some(s), Some(e)) if s >= 0 && e < n && s <= e);
        if !range_ok {
            self.ipath(b"intervals", i, b"");
            let path = self.path.as_slice();
            self.e.add(rank::INTERVALS, -1, |b| {
                b.s(path);
                b.s(b": start / end must be integers with 0 \xE2\x89\xA4 start \xE2\x89\xA4 end \xE2\x89\xA4 days - 1");
            });
            ok = false;
        }
        if ok && i < MAX_IV {
            let m = &mut self.card.m;
            let (s, e) = (start.unwrap_or(0), end.unwrap_or(0));
            put(m.iv_start, i, s as u16);
            put(m.iv_end, i, e as u16);
            match kind {
                Some(k) => {
                    let (o, v) = at(&vocab::INTERVAL_CODE, k);
                    put(m.iv_kind, i, k as u8);
                    put(m.iv_code, i, self.card.cs.builtin(at(&vocab::OBS, o)));
                    put(m.iv_val, i, self.card.cs.builtin(v));
                }
                None => {
                    put(m.iv_kind, i, IV_CUSTOM);
                    put(m.iv_code, i, code.unwrap_or(0));
                    put(m.iv_val, i, value.unwrap_or(0));
                }
            }
            m.niv = m.niv.max(i + 1);
        } else {
            self.card.m.niv = self.card.m.niv.max((i + 1).min(MAX_IV));
        }
        Ok(())
    }

    fn procedures(&mut self) -> R<()> {
        match self.j.kind()? {
            Kind::Null => return self.j.null(),
            Kind::Arr => {}
            _ => {
                self.j.skip()?;
                self.e.add(rank::PROCEDURES, -1, |b| b.s(b"procedures: must be an array"));
                return Ok(());
            }
        }
        let mut i = 0usize;
        let mut more = self.j.arr_first()?;
        while more {
            self.procedure(i)?;
            i += 1;
            more = self.j.arr_next()?;
        }
        if i > MAX_PR {
            self.e.add(rank::PROCEDURES, -1, |b| {
                b.s(b"procedures: has ");
                b.u(i as u64);
                b.s(b" procedures (limit 512)");
            });
        }
        Ok(())
    }
    /// A FHIR date of any precision at the current position (`partialDateOk`, the
    /// window-independent part): its key, or None after recording an error at `self.path`.
    fn pdate(&mut self, rk: u32, what: &[u8]) -> R<Option<u32>> {
        let raw = self.j.raw_value()?;
        let k = if self.j.kind()? == Kind::Str {
            self.j.string(&mut self.sv)?;
            if self.sv.over { None } else { pdate_parse(self.sv.as_slice()) }
        } else {
            self.j.skip()?;
            None
        };
        let path = self.path.as_slice();
        match k {
            None => {
                self.e.add(rk, -1, |b| {
                    b.s(path);
                    b.s(b": ");
                    raw_short(b, raw);
                    b.s(b" is not a FHIR date (YYYY, YYYY-MM or YYYY-MM-DD)");
                });
                Ok(None)
            }
            Some(k) if k < 1900_0000 => {
                self.e.add(rk, -1, |b| {
                    b.s(path);
                    b.s(b": ");
                    b.s(what);
                    b.s(b" is before 1900");
                });
                Ok(None)
            }
            Some(k) => Ok(Some(k)),
        }
    }
    fn procedure(&mut self, i: usize) -> R<()> {
        self.ipath(b"procedures", i, b"");
        if self.j.kind()? != Kind::Obj {
            self.j.skip()?;
            let path = self.path.as_slice();
            self.e.add(rank::PROCEDURES, -1, |b| {
                b.s(path);
                b.s(b": must be {kind, date} or {code, date}");
            });
            return Ok(());
        }
        let (mut kind, mut code, mut date) = (None, None, None);
        let (mut has_kind, mut has_code, mut has_date, mut ok) = (false, false, false, true);
        let mut more = self.j.obj_first(&mut self.key)?;
        while more {
            let k = self.key.as_slice();
            match k {
                b"kind" => {
                    has_kind = true;
                    if self.j.kind()? == Kind::Str {
                        self.j.string(&mut self.sv)?;
                        kind = vocab::PROCEDURE.iter().position(|x| *x == self.sv.as_slice());
                    } else {
                        self.j.skip()?;
                    }
                }
                b"code" => {
                    has_code = true;
                    self.ipath(b"procedures", i, b".code");
                    code = self.concept(rank::PROCEDURES, -1, true)?;
                }
                b"date" => {
                    has_date = true;
                    self.ipath(b"procedures", i, b".date");
                    date = self.pdate(rank::PROCEDURES, b"date")?;
                }
                b"time" => {
                    let t = self.tod_field(rank::PROCEDURES, b"procedures", i)?;
                    put(self.card.m.pr_tm, i, t);
                }
                _ => {
                    self.ipath(b"procedures", i, b".");
                    self.path.s(self.key.as_slice());
                    let path = self.path.as_slice();
                    self.e.add(rank::OTHER, -1, |b| {
                        b.s(path);
                        b.s(b": has a field the model does not define; the encoder refuses rather than drop it");
                    });
                    self.j.skip()?;
                }
            }
            more = self.j.obj_next(&mut self.key)?;
        }
        self.ipath(b"procedures", i, b"");
        if has_kind {
            if kind.is_none() {
                let path = self.path.as_slice();
                self.e.add(rank::PROCEDURES, -1, |b| {
                    b.s(path);
                    b.s(b": kind is not one of the built-in procedures (use {code} for others)");
                });
                ok = false;
            }
            if has_code {
                let path = self.path.as_slice();
                self.e.add(rank::OTHER, -1, |b| {
                    b.s(path);
                    b.s(b": has both kind and code; the encoder refuses rather than drop one");
                });
            }
        } else if has_code {
            if code.is_none() {
                ok = false;
            }
        } else {
            let path = self.path.as_slice();
            self.e.add(rank::PROCEDURES, -1, |b| {
                b.s(path);
                b.s(b": must be {kind, date} or {code, date}");
            });
            ok = false;
        }
        if !has_date {
            self.ipath(b"procedures", i, b".date");
            let path = self.path.as_slice();
            self.e.add(rank::PROCEDURES, -1, |b| {
                b.s(path);
                b.s(b": undefined is not a FHIR date (YYYY, YYYY-MM or YYYY-MM-DD)");
            });
        }
        if ok && i < MAX_PR {
            let g = match kind {
                Some(k) => self.card.cs.builtin(at(&vocab::PROCEDURE_CODE, k)),
                None => code.unwrap_or(0),
            };
            let m = &mut self.card.m;
            put(m.pr_date, i, date.unwrap_or(0));
            put(m.pr_kind, i, kind.map(|k| k as u8).unwrap_or(PR_CUSTOM));
            put(m.pr_code, i, g);
            m.npr = m.npr.max(i + 1);
        } else {
            self.card.m.npr = self.card.m.npr.max((i + 1).min(MAX_PR));
        }
        Ok(())
    }

    fn customs(&mut self) -> R<()> {
        match self.j.kind()? {
            Kind::Null => return self.j.null(),
            Kind::Arr => {}
            _ => {
                self.j.skip()?;
                self.e.add(rank::CUSTOM, -1, |b| b.s(b"custom: must be an array"));
                return Ok(());
            }
        }
        let mut i = 0usize;
        let mut more = self.j.arr_first()?;
        while more {
            if i < MAX_CUSTOM {
                self.custom(i)?;
            } else {
                self.j.skip()?;
            }
            i += 1;
            more = self.j.arr_next()?;
        }
        if i > MAX_CUSTOM {
            self.e.add(rank::CUSTOM, -1, |b| {
                b.s(b"custom: has ");
                b.u(i as u64);
                b.s(b" custom series (limit 32)");
            });
        }
        Ok(())
    }
    fn custom(&mut self, i: usize) -> R<()> {
        let ci = self.card.m.add_custom(self.mem)?;
        self.ipath(b"custom", i, b"");
        if self.j.kind()? != Kind::Obj {
            self.j.skip()?;
            let path = self.path.as_slice();
            self.e.add(rank::CUSTOM, -1, |b| {
                b.s(path);
                b.s(b": must be {code, shape, values} (plus unit and scale for quantity, components for components)");
            });
            return Ok(());
        }
        let mut shape: Option<u8> = None;
        let mut code: Option<u32> = None;
        let mut code_seen = false;
        let mut unit_ok = false;
        let mut unit_seen = false;
        let mut scale: Option<i64> = None;
        let mut scale_seen = false;
        let mut values_at: Option<usize> = None;
        let mut comps_at: Option<usize> = None;
        let mut extra = false;
        let mut extra_key = [0u8; 64];
        let mut extra_len = 0usize;
        let mut more = self.j.obj_first(&mut self.key)?;
        while more {
            let k = self.key.as_slice();
            match k {
                b"code" => {
                    code_seen = true;
                    self.ipath(b"custom", i, b".code");
                    code = self.concept(rank::CUSTOM, -1, true)?;
                }
                b"shape" => {
                    if self.j.kind()? == Kind::Str {
                        self.j.string(&mut self.sv)?;
                        shape = match self.sv.as_slice() {
                            b"boolean" => Some(SH_BOOL),
                            b"coded" => Some(SH_CODED),
                            b"quantity" => Some(SH_QTY),
                            b"components" => Some(SH_COMP),
                            _ => None,
                        };
                    } else {
                        self.j.skip()?;
                    }
                }
                b"unit" => {
                    unit_seen = true;
                    let r = self.unit_value()?;
                    unit_ok = r.is_some();
                    if let (Some(r), Some(c)) = (r, self.card.m.custom.get_mut(ci)) {
                        c.unit = r;
                    }
                }
                b"scale" => {
                    scale_seen = true;
                    scale = self.int_field()?;
                }
                b"values" => {
                    values_at = Some(self.j.i);
                    self.j.skip()?;
                }
                b"components" => {
                    comps_at = Some(self.j.i);
                    self.j.skip()?;
                }
                _ => {
                    if !extra {
                        let k = self.key.as_slice();
                        let n = k.len().min(64);
                        for (d, s) in extra_key.iter_mut().zip(k.iter().take(n)) {
                            *d = *s;
                        }
                        extra_len = n;
                    }
                    extra = true;
                    self.j.skip()?;
                }
            }
            more = self.j.obj_next(&mut self.key)?;
        }
        if !code_seen {
            self.ipath(b"custom", i, b".code");
            let path = self.path.as_slice();
            self.e.add(rank::CUSTOM, -1, |b| {
                b.s(path);
                b.s(b": must be a non-empty string");
            });
        }
        if let Some(c) = code {
            let (sys, cc) = (self.card.cs.sys_of(c), self.card.cs.code_of(c));
            let reserved = vocab::is_reserved_code(sys, cc, false);
            self.ipath(b"custom", i, b".code");
            if reserved {
                let path = self.path.as_slice();
                self.e.add(rank::CUSTOM, -1, |b| {
                    b.s(path);
                    b.s(b": is the code of a built-in series; put the values in that built-in (its coded values accept any concept as an escape)");
                });
            }
            // one series per code
            let dup = self.card.m.custom.iter().take(ci).any(|x| x.code == c && x.code != u32::MAX);
            if dup {
                let path = self.path.as_slice();
                self.e.add(rank::CUSTOM, -1, |b| {
                    b.s(path);
                    b.s(b": another custom series already uses this code; one series per code");
                });
            }
            if let Some(cs) = self.card.m.custom.get_mut(ci) {
                cs.code = c;
            }
        } else if let Some(cs) = self.card.m.custom.get_mut(ci) {
            cs.code = u32::MAX;
        }
        let Some(sh) = shape else {
            self.ipath(b"custom", i, b".shape");
            let path = self.path.as_slice();
            self.e.add(rank::CUSTOM, -1, |b| {
                b.s(path);
                b.s(b": is not boolean, coded, quantity or components");
            });
            return Ok(());
        };
        if let Some(cs) = self.card.m.custom.get_mut(ci) {
            cs.shape = sh;
        }
        // fields the shape does not define
        let stray: Option<&'static [u8]> = match sh {
            SH_QTY if comps_at.is_some() => Some(b"components"),
            SH_COMP if unit_seen => Some(b"unit"),
            SH_COMP if scale_seen => Some(b"scale"),
            SH_BOOL | SH_CODED if unit_seen => Some(b"unit"),
            SH_BOOL | SH_CODED if scale_seen => Some(b"scale"),
            SH_BOOL | SH_CODED if comps_at.is_some() => Some(b"components"),
            _ => None,
        };
        if let (Some(k), false) = (stray, extra) {
            for (d, s) in extra_key.iter_mut().zip(k.iter()) {
                *d = *s;
            }
            extra_len = k.len();
            extra = true;
        }
        if sh == SH_QTY {
            if !unit_ok {
                self.ipath(b"custom", i, b".unit");
                let path = self.path.as_slice();
                self.e.add(rank::CUSTOM, -1, |b| {
                    b.s(path);
                    b.s(b": is not a UCUM code (printable ASCII without spaces, \xE2\x89\xA4 64 characters)");
                });
            }
            match scale {
                Some(s) if (0..=6).contains(&s) => {
                    if let Some(cs) = self.card.m.custom.get_mut(ci) {
                        cs.scale = s as u32;
                    }
                }
                _ => {
                    self.ipath(b"custom", i, b".scale");
                    let path = self.path.as_slice();
                    self.e.add(rank::CUSTOM, -1, |b| {
                        b.s(path);
                        b.s(b": is not an integer 0..6");
                    });
                }
            }
        }
        if extra {
            self.ipath(b"custom", i, b".");
            self.path.s(extra_key.get(..extra_len).unwrap_or(&[]));
            let path = self.path.as_slice();
            self.e.add(rank::OTHER, -1, |b| {
                b.s(path);
                b.s(b": has a field its shape does not define; the encoder refuses rather than drop it");
            });
        }
        // the components (declared count, as given, for the reading length check)
        let mut ndecl = 0usize;
        if sh == SH_COMP {
            match comps_at {
                Some(pos) => {
                    let save = self.j.i;
                    self.j.i = pos;
                    ndecl = self.components(i, ci)?;
                    self.j.i = save;
                }
                None => {
                    self.ipath(b"custom", i, b".components");
                    let path = self.path.as_slice();
                    self.e.add(rank::CUSTOM, -1, |b| {
                        b.s(path);
                        b.s(b": must be an array of 1..16 components");
                    });
                }
            }
        }
        if let Some(pos) = values_at {
            let save = self.j.i;
            self.j.i = pos;
            let mut pb = Buf::new(self.mem, 64)?;
            pb.s(b"custom[");
            pb.u(i as u64);
            pb.s(b"].values");
            let name: &'static [u8] = {
                let n = pb.n;
                let b: &'static mut [u8] = core::mem::take(&mut pb.b);
                let (a, _) = b.split_at_mut(n.min(b.len()));
                a
            };
            if sh != SH_CODED {
                self.ekey = Some(NTIMED + ci);
            }
            match sh {
                SH_CODED => self.set_series(rank::CUSTOM, name, 2, Some(ci))?,
                SH_BOOL => self.per_day(rank::CUSTOM, name, |p, d| {
                    let raw = p.j.raw_value()?;
                    if matches!(p.j.kind()?, Kind::True | Kind::False) {
                        let b = p.j.boolean()?;
                        if d < MAXD {
                            if let Some(cs) = p.card.m.custom.get_mut(ci) {
                                put(cs.v, d, if b { 2 } else { 1 });
                            }
                        }
                    } else {
                        p.j.skip()?;
                        p.err_day(rank::CUSTOM, name, d, raw, b" is not true, false or null");
                    }
                    Ok(())
                })?,
                SH_QTY => self.per_day(rank::CUSTOM, name, |p, d| {
                    let raw = p.j.raw_value()?;
                    let v = if p.j.kind()? == Kind::Num { p.j.num()? } else { p.j.skip().map(|_| Num::Other)? };
                    match v {
                        Num::Int(x) if x.unsigned_abs() as i64 <= qty_max(p.card.m.custom.get(ci).map(|c| c.scale).unwrap_or(0)) => {
                            if d < MAXD {
                                if let Some(cs) = p.card.m.custom.get_mut(ci) {
                                    put(cs.v, d, x);
                                }
                            }
                        }
                        _ => p.err_day(rank::CUSTOM, name, d, raw, b" is not an integer with |v / 10^scale| < 1,000,000,000"),
                    }
                    Ok(())
                })?,
                _ => self.per_day(rank::CUSTOM, name, |p, d| p.reading(name, ci, d, ndecl))?,
            }
            self.j.i = save;
        }
        Ok(())
    }

    /// An optional `TimeOfDay` field of entry `base[i]`: TNONE when null; an error at `base[i].time` when invalid.
    fn tod_field(&mut self, rk: u32, base: &[u8], i: usize) -> R<u32> {
        match self.j.kind()? {
            Kind::Null => {
                self.j.null()?;
                Ok(TNONE)
            }
            Kind::Str => {
                self.j.string(&mut self.sv)?;
                match parse_tod(self.sv.as_slice()) {
                    Some(t) => Ok(t),
                    None => {
                        self.err_at(rk, base, i, b".time", TOD_MSG);
                        Ok(TNONE)
                    }
                }
            }
            _ => {
                self.j.skip()?;
                self.err_at(rk, base, i, b".time", TOD_MSG);
                Ok(TNONE)
            }
        }
    }

    /// A UCUM unit string (printable ASCII, 1..64), stored; None if invalid.
    fn unit_value(&mut self) -> R<Option<Sref>> {
        if self.j.kind()? != Kind::Str {
            self.j.skip()?;
            return Ok(None);
        }
        self.j.string(&mut self.sv)?;
        let u = self.sv.as_slice();
        let ok = !self.sv.over && !u.is_empty() && u.len() <= 64 && u.iter().all(|&c| (0x21..=0x7e).contains(&c));
        Ok(if ok { Some(self.card.cs.st.add(self.mem, u)?) } else { None })
    }

    /// The components array of custom[i]; returns the number of entries given.
    fn components(&mut self, i: usize, ci: usize) -> R<usize> {
        if self.j.kind()? != Kind::Arr {
            self.j.skip()?;
            self.ipath(b"custom", i, b".components");
            let path = self.path.as_slice();
            self.e.add(rank::CUSTOM, -1, |b| {
                b.s(path);
                b.s(b": must be an array of 1..16 components");
            });
            return Ok(0);
        }
        let mut n = 0usize;
        let mut more = self.j.arr_first()?;
        while more {
            self.component(i, ci, n)?;
            n += 1;
            more = self.j.arr_next()?;
        }
        if n == 0 || n > MAX_COMP {
            self.ipath(b"custom", i, b".components");
            let path = self.path.as_slice();
            self.e.add(rank::CUSTOM, -1, |b| {
                b.s(path);
                b.s(b": must be an array of 1..16 components");
            });
        }
        Ok(n)
    }
    fn comp_path(&mut self, i: usize, j: usize, suffix: &[u8]) {
        self.ipath(b"custom", i, b".components[");
        self.path.u(j as u64);
        self.path.byte(b']');
        self.path.s(suffix);
    }
    fn comp_err(&mut self, i: usize, j: usize, suffix: &[u8], msg: &[u8]) {
        self.comp_path(i, j, suffix);
        let path = self.path.as_slice();
        self.e.add(rank::CUSTOM, -1, |b| {
            b.s(path);
            b.s(b": ");
            b.s(msg);
        });
    }
    /// One component definition; always takes a slot (so entry j of a reading is component j).
    fn component(&mut self, i: usize, ci: usize, j: usize) -> R<()> {
        let slot = if j < MAX_COMP { self.card.m.custom.get_mut(ci).map(|c| c.add_comp(self.mem)).transpose()? } else { None };
        if self.j.kind()? != Kind::Obj {
            self.j.skip()?;
            self.comp_err(i, j, b"", b"must be {code, shape} (plus unit and scale for quantity)");
            return Ok(());
        }
        let (mut code, mut code_seen, mut shape, mut unit, mut unit_seen, mut scale, mut scale_seen) = (None, false, None, None, false, None, false);
        let mut more = self.j.obj_first(&mut self.key)?;
        while more {
            match self.key.as_slice() {
                b"code" => {
                    code_seen = true;
                    self.comp_path(i, j, b".code");
                    code = self.concept(rank::CUSTOM, -1, true)?;
                }
                b"shape" => {
                    if self.j.kind()? == Kind::Str {
                        self.j.string(&mut self.sv)?;
                        shape = match self.sv.as_slice() {
                            b"boolean" => Some(SH_BOOL),
                            b"coded" => Some(SH_CODED),
                            b"quantity" => Some(SH_QTY),
                            _ => None,
                        };
                    } else {
                        self.j.skip()?;
                    }
                }
                b"unit" => {
                    unit_seen = true;
                    unit = self.unit_value()?;
                }
                b"scale" => {
                    scale_seen = true;
                    scale = self.int_field()?;
                }
                _ => {
                    self.comp_path(i, j, b".");
                    self.path.s(self.key.as_slice());
                    let path = self.path.as_slice();
                    self.e.add(rank::OTHER, -1, |b| {
                        b.s(path);
                        b.s(b": unknown field; the encoder refuses rather than drop it");
                    });
                    self.j.skip()?;
                }
            }
            more = self.j.obj_next(&mut self.key)?;
        }
        if !code_seen {
            self.comp_err(i, j, b".code", b"must be a non-empty string");
        }
        match shape {
            None => self.comp_err(i, j, b".shape", b"is not boolean, coded or quantity"),
            Some(SH_QTY) => {
                if unit.is_none() {
                    self.comp_err(i, j, b".unit", b"is not a UCUM code (printable ASCII without spaces, \xE2\x89\xA4 64 characters)");
                }
                if !matches!(scale, Some(0..=6)) {
                    self.comp_err(i, j, b".scale", b"is not an integer 0..6");
                }
            }
            Some(_) => {
                if unit_seen || scale_seen {
                    self.comp_path(i, j, if unit_seen { b".unit" as &[u8] } else { b".scale" });
                    let path = self.path.as_slice();
                    self.e.add(rank::OTHER, -1, |b| {
                        b.s(path);
                        b.s(b": unknown field; the encoder refuses rather than drop it");
                    });
                }
            }
        }
        if let (Some(k), Some(c)) = (slot, self.card.m.custom.get_mut(ci)) {
            let dup = code.is_some() && (0..k).any(|x| Some(c.k(x).code) == code);
            put(c.comp, k, Comp { code: code.unwrap_or(u32::MAX), shape: shape.unwrap_or(SH_BOOL), unit: unit.unwrap_or_default(), scale: scale.unwrap_or(0).clamp(0, 6) as u32 });
            if dup {
                self.comp_err(i, j, b".code", b"another component of this series already uses this code");
            }
        }
        Ok(())
    }

    /// One day's reading of a components series (an array, one entry per component).
    fn reading(&mut self, name: &'static [u8], ci: usize, d: usize, ndecl: usize) -> R<()> {
        let raw = self.j.raw_value()?;
        if self.j.kind()? != Kind::Arr {
            self.j.skip()?;
            self.err_day(rank::CUSTOM, name, d, raw, b" must be an array with one entry per component, or null");
            return Ok(());
        }
        let mut j = 0usize;
        let mut more = self.j.arr_first()?;
        while more {
            let sh = self.card.m.custom.get(ci).and_then(|c| if j < c.ncomp { Some(c.k(j).shape) } else { None });
            let raw = self.j.raw_value()?;
            let mut v: Option<i64> = None;
            let mut bad = false;
            match (self.j.kind()?, sh) {
                (Kind::Null, _) => self.j.null()?,
                (Kind::True | Kind::False, Some(SH_BOOL)) => v = Some(self.j.boolean()? as i64),
                (Kind::Num, Some(SH_QTY)) => match self.j.num()? {
                    Num::Int(x) if x.unsigned_abs() as i64 <= qty_max(self.card.m.custom.get(ci).map(|c| c.k(j).scale).unwrap_or(0)) => v = Some(x),
                    _ => bad = true,
                },
                (Kind::Str, Some(SH_CODED)) => {
                    self.comp_vpath(name, d, j);
                    self.j.string(&mut self.sv)?;
                    v = self.key_to_concept(rank::CUSTOM, d as i64, true)?.map(|g| g as i64);
                }
                (_, None) => self.j.skip()?,
                _ => {
                    self.j.skip()?;
                    bad = true;
                }
            }
            if bad {
                self.comp_vpath(name, d, j);
                let path = self.path.as_slice();
                self.e.add(rank::CUSTOM, d as i64, |b| {
                    b.s(path);
                    b.s(b": ");
                    raw_short(b, raw);
                    b.s(b" does not fit the component's shape (true, false or null; a concept; or an integer with |v / 10^scale| < 1,000,000,000)");
                });
            }
            if let (Some(v), true) = (v, d < MAXD) {
                if let Some(c) = self.card.m.custom.get_mut(ci) {
                    if j < c.ncomp {
                        c.set_cval(j, d, v);
                    }
                }
            }
            j += 1;
            more = self.j.arr_next()?;
        }
        if j != ndecl {
            self.err_day(rank::CUSTOM, name, d, raw, b" must be an array with one entry per component, or null");
        }
        Ok(())
    }

    /// The path of component j of day d's reading: `name[d][j]`, or in the entries form `name[d][e].value`.
    fn comp_vpath(&mut self, name: &[u8], d: usize, j: usize) {
        self.path.clear();
        self.path.s(name);
        self.path.byte(b'[');
        self.path.u(d as u64);
        self.path.s(b"][");
        match self.ent {
            Some(e) => {
                self.path.u(e as u64);
                self.path.s(b"].value");
            }
            None => {
                self.path.u(j as u64);
                self.path.byte(b']');
            }
        }
    }

    /// A patient name (family or one given name): label rules, at most 64 characters.
    fn name(&mut self, path: &[u8]) -> R<Option<Sref>> {
        let problem = if self.j.kind()? == Kind::Str {
            self.j.string(&mut self.sv)?;
            if self.sv.over {
                Some("has more than 64 characters (limit 64)")
            } else {
                match label_problem(self.sv.as_slice()) {
                    Some(p) => Some(p),
                    None if count_chars(self.sv.as_slice()) > 64 => Some("has more than 64 characters (limit 64)"),
                    None => None,
                }
            }
        } else {
            self.j.skip()?;
            Some("must be a non-empty string")
        };
        match problem {
            Some(pr) => {
                self.e.add(rank::PATIENT, -1, |b| {
                    b.s(path);
                    b.s(b": name ");
                    b.s(pr.as_bytes());
                });
                Ok(None)
            }
            None => Ok(Some(self.card.cs.st.add(self.mem, self.sv.as_slice())?)),
        }
    }
    fn patient(&mut self) -> R<()> {
        match self.j.kind()? {
            Kind::Null => return self.j.null(),
            Kind::Obj => {}
            _ => {
                self.j.skip()?;
                self.e.add(rank::PATIENT, -1, |b| b.s(b"patient: must be an object {family?, given?, birthDate?} or null"));
                return Ok(());
            }
        }
        let mut p = Patient::default();
        let mut more = self.j.obj_first(&mut self.key)?;
        while more {
            let k = self.key.as_slice();
            if k == b"family" {
                if self.j.kind()? == Kind::Null {
                    self.j.null()?;
                } else {
                    p.family = self.name(b"patient.family")?;
                }
            } else if k == b"given" {
                match self.j.kind()? {
                    Kind::Null => self.j.null()?,
                    Kind::Arr => {
                        let mut i = 0usize;
                        let mut more2 = self.j.arr_first()?;
                        while more2 {
                            self.path.clear();
                            self.path.s(b"patient.given[");
                            self.path.u(i as u64);
                            self.path.byte(b']');
                            let mut pb = [0u8; 32];
                            let n = self.path.n.min(32);
                            for (d, s) in pb.iter_mut().zip(self.path.as_slice()) {
                                *d = *s;
                            }
                            let g = self.name(pb.get(..n).unwrap_or(&[]))?;
                            if let (Some(g), true) = (g, i < 3) {
                                put(&mut p.given, i, g);
                            }
                            i += 1;
                            more2 = self.j.arr_next()?;
                        }
                        if i > 3 {
                            self.e.add(rank::PATIENT, -1, |b| {
                                b.s(b"patient.given: has ");
                                b.u(i as u64);
                                b.s(b" names (limit 3)");
                            });
                        }
                        p.ngiven = i.min(3);
                    }
                    _ => {
                        self.j.skip()?;
                        self.e.add(rank::PATIENT, -1, |b| b.s(b"patient.given: must be an array of names"));
                    }
                }
            } else if k == b"birthDate" {
                if self.j.kind()? == Kind::Null {
                    self.j.null()?;
                } else {
                    let ok = if self.j.kind()? == Kind::Str {
                        self.j.string(&mut self.sv)?;
                        parse_birth(self.sv.as_slice(), &mut p)
                    } else {
                        self.j.skip()?;
                        false
                    };
                    if !ok {
                        self.e.add(rank::PATIENT, -1, |b| b.s(b"patient.birthDate: is not a FHIR date (YYYY, YYYY-MM or YYYY-MM-DD)"));
                    }
                }
            } else {
                let kk = self.key.as_slice();
                self.e.add(rank::PATIENT, -1, |b| {
                    b.s(b"patient.");
                    b.s(kk);
                    b.s(b": is not carried; the card holds only family, given names and birth date");
                });
                self.j.skip()?;
            }
            more = self.j.obj_next(&mut self.key)?;
        }
        p.on = p.family.is_some() || p.ngiven > 0 || p.bform > 0;
        self.card.m.patient = p;
        Ok(())
    }

    /// A short text (source name or version): label rules and at most `max` characters.
    fn short_text(&mut self, rk: u32, path: &'static [u8], max: usize) -> R<Option<Sref>> {
        let problem: Option<&'static [u8]> = if self.j.kind()? == Kind::Str {
            self.j.string(&mut self.sv)?;
            if self.sv.over {
                Some(b"is longer than the limit")
            } else {
                match label_problem(self.sv.as_slice()) {
                    Some(p) => Some(p.as_bytes()),
                    None if count_chars(self.sv.as_slice()) > max => Some(b"is longer than the limit"),
                    None => None,
                }
            }
        } else {
            self.j.skip()?;
            Some(b"must be a non-empty string")
        };
        match problem {
            Some(pr) => {
                self.e.add(rk, -1, |b| {
                    b.s(path);
                    b.s(b": ");
                    b.s(pr);
                });
                Ok(None)
            }
            None => Ok(Some(self.card.cs.st.add(self.mem, self.sv.as_slice())?)),
        }
    }
    fn source(&mut self) -> R<()> {
        match self.j.kind()? {
            Kind::Null => return self.j.null(),
            Kind::Obj => {}
            _ => {
                self.j.skip()?;
                self.e.add(rank::SOURCE, -1, |b| b.s(b"source: must be an object {name, version?} or null"));
                return Ok(());
            }
        }
        let (mut name, mut ver, mut name_seen) = (None, None, false);
        let mut more = self.j.obj_first(&mut self.key)?;
        while more {
            let k = self.key.as_slice();
            if k == b"name" {
                name_seen = true;
                name = self.short_text(rank::SOURCE, b"source.name", 64)?;
            } else if k == b"version" {
                if self.j.kind()? == Kind::Null {
                    self.j.null()?;
                } else {
                    ver = self.short_text(rank::SOURCE, b"source.version", 32)?;
                }
            } else {
                let kk = self.key.as_slice();
                self.e.add(rank::OTHER, -1, |b| {
                    b.s(b"source.");
                    b.s(kk);
                    b.s(b": unknown field (allowed: name, version)");
                });
                self.j.skip()?;
            }
            more = self.j.obj_next(&mut self.key)?;
        }
        if !name_seen {
            self.e.add(rank::SOURCE, -1, |b| b.s(b"source.name: must be a non-empty string"));
        }
        if let Some(n) = name {
            let m = &mut self.card.m;
            m.src_on = true;
            m.src_name = n;
            m.src_ver = ver;
        }
        Ok(())
    }

    /// An array of entries (or null) at `rk`, each handled by `f(self, index)`.
    fn entries(&mut self, rk: u32, name: &'static [u8], mut f: impl FnMut(&mut Self, usize) -> R<()>) -> R<()> {
        match self.j.kind()? {
            Kind::Null => return self.j.null(),
            Kind::Arr => {}
            _ => {
                self.j.skip()?;
                self.e.add(rk, -1, |b| {
                    b.s(name);
                    b.s(b": must be an array");
                });
                return Ok(());
            }
        }
        let mut i = 0usize;
        let mut more = self.j.arr_first()?;
        while more {
            self.ipath(name, i, b"");
            if self.j.kind()? != Kind::Obj {
                self.j.skip()?;
                let path = self.path.as_slice();
                self.e.add(rk, -1, |b| {
                    b.s(path);
                    b.s(b": must be an object");
                });
            } else {
                f(self, i)?;
            }
            i += 1;
            more = self.j.arr_next()?;
        }
        Ok(())
    }
    fn unknown_field(&mut self, base: &[u8], i: usize) {
        self.ipath(base, i, b".");
        self.path.s(self.key.as_slice());
        let path = self.path.as_slice();
        self.e.add(rank::OTHER, -1, |b| {
            b.s(path);
            b.s(b": unknown field; the encoder refuses rather than drop it");
        });
    }
    fn err_at(&mut self, rk: u32, base: &[u8], i: usize, suffix: &[u8], msg: &[u8]) {
        self.ipath(base, i, suffix);
        let path = self.path.as_slice();
        self.e.add(rk, -1, |b| {
            b.s(path);
            b.s(b": ");
            b.s(msg);
        });
    }

    fn conditions(&mut self) -> R<()> {
        self.entries(rank::CONDITIONS, b"conditions", |p, i| {
            let rk = rank::CONDITIONS;
            let (mut code, mut code_seen, mut status, mut onset, mut ok) = (None, false, 0u8, 0u32, true);
            let mut more = p.j.obj_first(&mut p.key)?;
            while more {
                match p.key.as_slice() {
                    b"code" => {
                        code_seen = true;
                        p.ipath(b"conditions", i, b".code");
                        code = p.concept(rk, -1, true)?;
                    }
                    b"status" => match p.j.kind()? {
                        Kind::Null => p.j.null()?,
                        Kind::Str => {
                            p.j.string(&mut p.sv)?;
                            match vocab::CONDITION_STATUS.iter().position(|x| *x == p.sv.as_slice()) {
                                Some(k) => status = k as u8 + 1,
                                None => {
                                    ok = false;
                                    p.err_at(rk, b"conditions", i, b".status", b"is not active or resolved (omit when not stated)");
                                }
                            }
                        }
                        _ => {
                            p.j.skip()?;
                            ok = false;
                            p.err_at(rk, b"conditions", i, b".status", b"is not active or resolved (omit when not stated)");
                        }
                    },
                    b"onset" => {
                        if p.j.kind()? == Kind::Null {
                            p.j.null()?;
                        } else {
                            p.ipath(b"conditions", i, b".onset");
                            match p.pdate(rk, b"onset")? {
                                Some(k) => onset = k,
                                None => ok = false,
                            }
                        }
                    }
                    _ => {
                        p.unknown_field(b"conditions", i);
                        p.j.skip()?;
                    }
                }
                more = p.j.obj_next(&mut p.key)?;
            }
            if !code_seen {
                p.err_at(rk, b"conditions", i, b".code", b"must be a non-empty string");
            }
            match code {
                Some(g) if ok => {
                    let m = &mut p.card.m;
                    m.cond.push(p.mem, g)?;
                    m.cond_status.push(p.mem, status)?;
                    m.cond_onset.push(p.mem, onset)?;
                }
                _ => {}
            }
            Ok(())
        })
    }

    fn coverage(&mut self) -> R<()> {
        self.entries(rank::COVERAGE, b"coverage", |p, i| {
            let rk = rank::COVERAGE;
            let (mut series, mut start, mut end, mut status) = (None, None, None, None);
            let mut more = p.j.obj_first(&mut p.key)?;
            while more {
                match p.key.as_slice() {
                    b"series" => {
                        p.ipath(b"coverage", i, b".series");
                        if p.j.kind()? == Kind::Str {
                            p.j.string(&mut p.sv)?;
                            series = match vocab::COVERAGE_SERIES.iter().position(|x| *x == p.sv.as_slice()) {
                                Some(k) => Some(k as u32),
                                None => p.key_to_concept(rk, -1, true)?.map(|g| ESC | g),
                            };
                        } else {
                            p.j.skip()?;
                        }
                        if series.is_none() {
                            p.err_at(rk, b"coverage", i, b".series", b"is neither a coverage series name nor a custom series code");
                        }
                    }
                    b"start" => start = p.int_field()?,
                    b"end" => end = p.int_field()?,
                    b"status" => {
                        if p.j.kind()? == Kind::Str {
                            p.j.string(&mut p.sv)?;
                            status = vocab::COVERAGE_STATUS.iter().position(|x| *x == p.sv.as_slice());
                        } else {
                            p.j.skip()?;
                        }
                    }
                    _ => {
                        p.unknown_field(b"coverage", i);
                        p.j.skip()?;
                    }
                }
                more = p.j.obj_next(&mut p.key)?;
            }
            if series.is_none() {
                p.err_at(rk, b"coverage", i, b".series", b"is neither a coverage series name nor a custom series code");
            }
            if status.is_none() {
                p.err_at(rk, b"coverage", i, b".status", b"is not complete, incomplete, unsure");
            }
            let n = p.days.unwrap_or(MAXD as i64);
            let range_ok = matches!((start, end), (Some(s), Some(e)) if s >= 0 && e < n && s <= e);
            if !range_ok {
                p.err_at(rk, b"coverage", i, b"", b"start / end must be integers with 0 \xE2\x89\xA4 start \xE2\x89\xA4 end \xE2\x89\xA4 days - 1");
            }
            if let (Some(sr), Some(st), true) = (series, status, range_ok) {
                let m = &mut p.card.m;
                m.cov_series.push(p.mem, sr)?;
                m.cov_start.push(p.mem, start.unwrap_or(0) as u16)?;
                m.cov_end.push(p.mem, end.unwrap_or(0) as u16)?;
                m.cov_status.push(p.mem, st as u8)?;
            }
            Ok(())
        })
    }

    fn answers(&mut self) -> R<()> {
        self.entries(rank::ANSWERS, b"answers", |p, i| {
            let rk = rank::ANSWERS;
            let (mut q, mut q_seen, mut day, mut value_at, mut tm) = (None, false, None, None, TNONE);
            let mut more = p.j.obj_first(&mut p.key)?;
            while more {
                match p.key.as_slice() {
                    b"question" => {
                        q_seen = true;
                        if p.j.kind()? == Kind::Str {
                            p.j.string(&mut p.sv)?;
                            q = vocab::QUESTIONS.iter().position(|x| x.name == p.sv.as_slice());
                        } else {
                            p.j.skip()?;
                        }
                    }
                    b"day" => day = p.int_field()?,
                    b"value" => {
                        value_at = Some(p.j.i);
                        p.j.skip()?;
                    }
                    b"time" => tm = p.tod_field(rk, b"answers", i)?,
                    _ => {
                        p.unknown_field(b"answers", i);
                        p.j.skip()?;
                    }
                }
                more = p.j.obj_next(&mut p.key)?;
            }
            let _ = q_seen;
            let Some(qi) = q else {
                p.err_at(rk, b"answers", i, b".question", b"is not one of the questions");
                return Ok(());
            };
            let n = p.days.unwrap_or(MAXD as i64);
            let day_ok = matches!(day, Some(d) if d >= 0 && d < n);
            if !day_ok {
                p.err_at(rk, b"answers", i, b".day", b"is not an integer 0..days-1");
            }
            let qq = at_q(qi);
            let mut val: Option<u32> = None;
            if let Some(pos) = value_at {
                let save = p.j.i;
                p.j.i = pos;
                if !qq.answers.is_empty() {
                    if p.j.kind()? == Kind::Str {
                        p.j.string(&mut p.sv)?;
                        val = match qq.answers.iter().position(|a| a.0 == p.sv.as_slice()) {
                            Some(k) => Some(k as u32 + 1),
                            None => {
                                p.ipath(b"answers", i, b".value");
                                p.key_to_concept(rk, -1, true)?.map(|g| ESC | g)
                            }
                        };
                    } else {
                        p.j.skip()?;
                    }
                } else if p.j.kind()? == Kind::Num {
                    if let Num::Int(v) = p.j.num()? {
                        if v >= qq.range.0 && v <= qq.range.1 {
                            val = Some(v as u32);
                        }
                    }
                } else {
                    p.j.skip()?;
                }
                p.j.i = save;
            }
            if val.is_none() {
                p.err_at(rk, b"answers", i, b".value", b"is not a valid answer to this question");
            }
            if let (Some(v), true) = (val, day_ok) {
                let m = &mut p.card.m;
                m.ans_day.push(p.mem, day.unwrap_or(0) as u16)?;
                m.ans_q.push(p.mem, qi as u8)?;
                m.ans_val.push(p.mem, v)?;
                m.ans_tm.push(p.mem, tm)?;
            }
            Ok(())
        })
    }

    fn reduced(&mut self) -> R<()> {
        match self.j.kind()? {
            Kind::Null => self.j.null()?,
            Kind::True | Kind::False => self.card.m.reduced = self.j.boolean()?,
            _ => {
                self.j.skip()?;
                self.e.add(rank::REDUCED, -1, |b| b.s(b"reduced: is not true, false or null"));
            }
        }
        Ok(())
    }

    fn volume(&mut self) -> R<()> {
        self.int_day(rank::VOLUME, b"volume", 0, 500, b" is not a whole number of mL in 0..500", |m, i, v| put(m.volume, i, v as u16))
    }

    fn skin_temp(&mut self) -> R<()> {
        match self.j.kind()? {
            Kind::Null => return self.j.null(),
            Kind::Obj => {}
            _ => {
                self.j.skip()?;
                self.e.add(rank::SKINTEMP, -1, |b| b.s(b"skinTemp: must be an object {kind, unit, values} or null"));
                return Ok(());
            }
        }
        let (mut kind, mut unit, mut values_at) = (None, None, None);
        let mut more = self.j.obj_first(&mut self.key)?;
        while more {
            let k = self.key.as_slice();
            if k == b"kind" || k == b"unit" {
                let is_kind = k == b"kind";
                let v = if self.j.kind()? == Kind::Str {
                    self.j.string(&mut self.sv)?;
                    let x = self.sv.as_slice();
                    if is_kind {
                        vocab::SKIN_TEMP_KIND.iter().position(|t| *t == x).map(|v| v as u8)
                    } else {
                        match x {
                            b"Cel" => Some(0),
                            b"[degF]" => Some(1),
                            _ => None,
                        }
                    }
                } else {
                    self.j.skip()?;
                    None
                };
                if is_kind {
                    kind = v;
                } else {
                    unit = v;
                }
            } else if k == b"values" {
                values_at = Some(self.j.i);
                self.j.skip()?;
            } else {
                let kk = self.key.as_slice();
                self.e.add(rank::OTHER, -1, |b| {
                    b.s(b"skinTemp.");
                    b.s(kk);
                    b.s(b": unknown field (allowed: kind, unit, values)");
                });
                self.j.skip()?;
            }
            more = self.j.obj_next(&mut self.key)?;
        }
        if kind.is_none() {
            self.e.add(rank::SKINTEMP, -1, |b| b.s(b"skinTemp.kind: is not deviation or absolute"));
        }
        if unit.is_none() {
            self.e.add(rank::SKINTEMP, -1, |b| b.s(b"skinTemp.unit: is not Cel or [degF]"));
        }
        self.card.m.st_on = true;
        self.card.m.st_kind = kind.unwrap_or(0);
        self.card.m.st_unit = unit.unwrap_or(0);
        if let Some(pos) = values_at {
            let save = self.j.i;
            self.j.i = pos;
            let (lo, hi) = match (kind, unit) {
                (Some(k), Some(u)) => skin_range(k, u),
                _ => (0, -1),
            };
            self.ekey = Some(T_SKINTEMP);
            self.per_day(rank::SKINTEMP, b"skinTemp.values", |p, i| {
                let raw = p.j.raw_value()?;
                let v = if p.j.kind()? == Kind::Num { p.j.num()? } else { p.j.skip().map(|_| Num::Other)? };
                match v {
                    Num::Int(x) if x >= lo && x <= hi => {
                        if i < MAXD {
                            put(p.card.m.st, i, x as i32)
                        }
                    }
                    _ => p.err_day(rank::SKINTEMP, b"skinTemp.values", i, raw, b" is not an integer number of hundredths in the range of its kind and unit"),
                }
                Ok(())
            })?;
            self.j.i = save;
        }
        Ok(())
    }

    fn labels(&mut self) -> R<()> {
        match self.j.kind()? {
            Kind::Null => return self.j.null(),
            Kind::Obj => {}
            _ => {
                self.j.skip()?;
                self.e.add(rank::LABELS, -1, |b| b.s(b"labels: must be an object"));
                return Ok(());
            }
        }
        let mut n = 0usize;
        let mut more = self.j.obj_first(&mut self.key)?;
        let mut keybuf = Buf::new(self.mem, 8192)?;
        while more {
            n += 1;
            keybuf.clear();
            keybuf.s(self.key.as_slice());
            self.path.clear();
            self.path.s(b"labels[");
            quoted(&mut self.path, keybuf.as_slice());
            self.path.byte(b']');
            // the key
            self.sv.clear();
            self.sv.s(keybuf.as_slice());
            self.sv.over = self.key.over;
            let g = self.key_to_concept(rank::LABELS, -1, true)?;
            // the label value
            let is_str = self.j.kind()? == Kind::Str;
            if is_str {
                self.j.string(&mut self.sv)?;
            } else {
                self.j.skip()?;
            }
            if let Some(g) = g {
                let sys = self.card.cs.sys_of(g);
                if g < self.card.cs.nbuiltin as u32 || is_vital_signs_category(&self.card.cs, g) {
                    let path = self.path.as_slice();
                    self.e.add(rank::LABELS, -1, |b| {
                        b.s(path);
                        b.s(b": is a built-in concept; built-ins carry no label");
                    });
                } else if Concepts::is_well_known(sys) {
                    let path = self.path.as_slice();
                    self.e.add(rank::LABELS, -1, |b| {
                        b.s(path);
                        b.s(b": is in a well-known terminology; receivers look its display up, and a label that is not one of its official displays fails validation (\"Wrong Display Name\"). Labels are for concepts in other code systems.");
                    });
                }
                let problem = if !is_str { Some("must be a non-empty string") } else if self.sv.over { Some("has more than 200 characters (limit 200)") } else { label_problem(self.sv.as_slice()) };
                match problem {
                    Some(pr) => {
                        let path = self.path.as_slice();
                        self.e.add(rank::LABELS, -1, |b| {
                            b.s(path);
                            b.s(b": label ");
                            b.s(pr.as_bytes());
                        });
                    }
                    None => {
                        if self.card.cs.label_of(g).is_some() {
                            return Err(malformed("the model JSON has two labels for one concept"));
                        }
                        let s = self.sv.as_slice();
                        let mut tmp = Buf::new(self.mem, s.len().max(1))?;
                        tmp.s(s);
                        self.card.cs.set_label(self.mem, g, tmp.as_slice())?;
                    }
                }
            }
            more = self.j.obj_next(&mut self.key)?;
        }
        if n > MAX_LABELS {
            self.e.add(rank::LABELS, -1, |b| {
                b.s(b"labels: has ");
                b.u(n as u64);
                b.s(b" labels (limit 512)");
            });
        }
        Ok(())
    }
}

fn at_q(i: usize) -> &'static vocab::Question {
    vocab::QUESTIONS.get(i).unwrap_or(&vocab::QUESTIONS[0])
}

/// A FHIR date YYYY, YYYY-MM (month 01-12) or YYYY-MM-DD (a calendar date).
pub fn parse_birth(s: &[u8], p: &mut Patient) -> bool {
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
        4 => match num(0, 4) {
            Some(y) => {
                p.bform = 1;
                p.by = y;
                true
            }
            None => false,
        },
        7 => match (num(0, 4), at(s, 4) == b'-', num(5, 7)) {
            (Some(y), true, Some(m)) if (1..=12).contains(&m) => {
                p.bform = 2;
                p.by = y;
                p.bm = m;
                true
            }
            _ => false,
        },
        10 => match parse_date(s) {
            Some(_) => {
                p.bform = 3;
                p.by = num(0, 4).unwrap_or(0);
                p.bm = num(5, 7).unwrap_or(0);
                p.bd = num(8, 10).unwrap_or(0);
                true
            }
            None => false,
        },
        _ => false,
    }
}

const TOD_MSG: &[u8] = b"is not a time of day HH:MM or HH:MM:SS with a UTC offset \xC2\xB1HH:MM (hours \xE2\x89\xA4 14, minutes 00/15/30/45, not -00:00)";

/// A `TimeOfDay` "HH:MM[:SS]±HH:MM" (offset not -00:00) → packed (model::tpack).
pub fn parse_tod(s: &[u8]) -> Option<u32> {
    let (hm, sec, off) = match s.len() {
        11 => (s.get(..5)?, 0, s.get(5..)?),
        14 => {
            if at(s, 5) != b':' {
                return None;
            }
            let (a, b) = (at(s, 6).wrapping_sub(b'0'), at(s, 7).wrapping_sub(b'0'));
            if a > 5 || b > 9 {
                return None;
            }
            (s.get(..5)?, (a * 10 + b) as u32, s.get(8..)?)
        }
        _ => return None,
    };
    let m = parse_time(hm)? as u32;
    let o = parse_offset(off)? as u32;
    Some(tpack(m * 60 + sec, o))
}
/// The text of a packed time: "HH:MM±HH:MM", with ":SS" when the seconds are not 00.
pub fn push_tod(b: &mut Buf, t: u32) {
    let s = tsecs(t);
    push_time(b, (s / 60) as i32);
    if s % 60 != 0 {
        b.byte(b':');
        b.byte(b'0' + (s % 60 / 10) as u8);
        b.byte(b'0' + (s % 10) as u8);
    }
    push_offset(b, toff(t) as i32);
}

/// TIME_RE ^([01]\d|2[0-3]):[0-5]\d$ → minutes.
pub fn parse_time(s: &[u8]) -> Option<i32> {
    if s.len() != 5 || at(s, 2) != b':' {
        return None;
    }
    let d = |i: usize| at(s, i).wrapping_sub(b'0') as i32;
    if !(0..=9).contains(&d(0)) || !(0..=9).contains(&d(1)) || !(0..=9).contains(&d(3)) || !(0..=9).contains(&d(4)) {
        return None;
    }
    let h = d(0) * 10 + d(1);
    let m = d(3) * 10 + d(4);
    if h > 23 || d(3) > 5 {
        return None;
    }
    Some(h * 60 + m)
}
/// OFFSET_RE ^[+-](0\d|1[0-4]):(00|15|30|45)$, not "-00:00" → sign*60 + hours*4 + quarter.
pub fn parse_offset(s: &[u8]) -> Option<i32> {
    if s.len() != 6 || at(s, 3) != b':' {
        return None;
    }
    let sign = match at(s, 0) {
        b'+' => 0,
        b'-' => 1,
        _ => return None,
    };
    let d = |i: usize| at(s, i).wrapping_sub(b'0') as i32;
    if !(0..=9).contains(&d(1)) || !(0..=9).contains(&d(2)) {
        return None;
    }
    let h = d(1) * 10 + d(2);
    if h > 14 {
        return None;
    }
    let q = match s.get(4..6) {
        Some(b"00") => 0,
        Some(b"15") => 1,
        Some(b"30") => 2,
        Some(b"45") => 3,
        _ => return None,
    };
    let v = sign * 60 + h * 4 + q;
    if v == 60 {
        return None; // -00:00
    }
    Some(v)
}
pub fn push_offset(b: &mut Buf, v: i32) {
    let sign = v / 60;
    let h = (v % 60) / 4;
    let q = v % 4;
    b.byte(if sign == 1 { b'-' } else { b'+' });
    b.byte(b'0' + (h / 10) as u8);
    b.byte(b'0' + (h % 10) as u8);
    b.byte(b':');
    b.s(match q {
        0 => b"00",
        1 => b"15",
        2 => b"30",
        _ => b"45",
    });
}
pub fn push_time(b: &mut Buf, t: i32) {
    let (h, m) = (t / 60, t % 60);
    b.byte(b'0' + (h / 10) as u8);
    b.byte(b'0' + (h % 10) as u8);
    b.byte(b':');
    b.byte(b'0' + (m / 10) as u8);
    b.byte(b'0' + (m % 10) as u8);
}
