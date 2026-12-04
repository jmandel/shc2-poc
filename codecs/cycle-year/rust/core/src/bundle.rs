//! The canonical Bundle bytes of a normalized model: `stringify(toBundle(m))`
//! (MAPPING.md sections 1-3). Rendered twice, once to count and once to write.
//!
//! Every resource is assembled from fixed byte fragments (below), the shared
//! subject reference, dates, numbers, and each concept's CodeableConcept, which
//! is rendered and escaped once per card (`Cache`). So the work per fact is a
//! handful of `memory.copy` calls whatever the strings contain.

use crate::concepts::{merge_sort, Concepts, Sref, Strings};
use crate::model::*;
use crate::util::*;
use crate::vocab;

/* ---- fixed fragments: the resource shapes of MAPPING.md section 1 ---- */
const BUNDLE_OPEN: &[u8] = b"{\"resourceType\":\"Bundle\",\"type\":\"collection\",\"entry\":[";
const BUNDLE_CLOSE: &[u8] = b"]}";
const ENTRY_OPEN: &[u8] = b"{\"fullUrl\":\"resource:";
const ENTRY_RES: &[u8] = b"\",\"resource\":{\"resourceType\":\"";
const ENTRY_CLOSE: &[u8] = b"}}";
/// The subject of every resource except the Patient: the Patient entry.
const SUBJECT: &[u8] = b",\"subject\":{\"reference\":\"resource:0\"}";
const OBS_HEAD: &[u8] = b"Observation\",\"status\":\"final\",\"code\":";
const OBS_VITAL_HEAD: &[u8] = b"Observation\",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"vital-signs\",\"display\":\"Vital Signs\"}]}],\"code\":";
const OBS_BBT_HEAD: &[u8] = b"Observation\",\"status\":\"final\",\"category\":[{\"coding\":[{\"system\":\"http://terminology.hl7.org/CodeSystem/observation-category\",\"code\":\"vital-signs\",\"display\":\"Vital Signs\"}]}],\"code\":";
const PROC_HEAD: &[u8] = b"Procedure\",\"status\":\"completed\",\"code\":";
const MED_TAKEN_HEAD: &[u8] = b"MedicationStatement\",\"status\":\"completed\",\"medicationCodeableConcept\":";
const MED_MISSED_HEAD: &[u8] = b"MedicationStatement\",\"status\":\"not-taken\",\"medicationCodeableConcept\":";
const PATIENT_MIN: &[u8] = b"Patient\",\"id\":\"0\"";
const PATIENT_HEAD: &[u8] = b"Patient\"";
const EFF_DT: &[u8] = b",\"effectiveDateTime\":\"";
const PERF_DT: &[u8] = b",\"performedDateTime\":\"";
const EFF_PERIOD: &[u8] = b",\"effectivePeriod\":{\"start\":\"";
const PERIOD_END: &[u8] = b"\",\"end\":\"";
const V_TRUE: &[u8] = b"\",\"valueBoolean\":true";
const V_FALSE: &[u8] = b"\",\"valueBoolean\":false";
const V_CC: &[u8] = b"\",\"valueCodeableConcept\":";
const V_QTY: &[u8] = b"\",\"valueQuantity\":{\"value\":";
const Q_UNIT: &[u8] = b",\"unit\":\"";
const Q_SYS: &[u8] = b"\",\"system\":\"http://unitsofmeasure.org\",\"code\":\"";
const Q_END: &[u8] = b"\"}";
const DEVICE_REF: &[u8] = b",\"device\":{\"reference\":\"resource:1\"}";
const CONDITION_HEAD: &[u8] = b"Condition\"";
const ASSERTER: &[u8] = b",\"asserter\":{\"reference\":\"resource:0\"}";

pub struct Sink {
    pub out: &'static mut [u8],
    pub n: usize,
}
impl Sink {
    #[inline]
    fn s(&mut self, b: &[u8]) {
        let n = self.n;
        let e = n.wrapping_add(b.len());
        if let Some(dst) = self.out.get_mut(n..e) {
            copy_bytes(dst, b);
        }
        self.n = e;
    }
    /// JSON string escaping as `JSON.stringify` does for strings the model allows
    /// (no control characters, no lone surrogates): `"` and `\` only.
    fn esc(&mut self, b: &[u8]) {
        let mut start = 0usize;
        for (i, &c) in b.iter().enumerate() {
            if c == b'"' || c == b'\\' {
                self.s(b.get(start..i).unwrap_or(&[]));
                self.s(if c == b'"' { b"\\\"" } else { b"\\\\" });
                start = i + 1;
            }
        }
        self.s(b.get(start..).unwrap_or(&[]));
    }
}
fn esc_buf(b: &mut Buf, s: &[u8]) {
    for &c in s {
        if c == b'"' || c == b'\\' {
            b.byte(b'\\');
        }
        b.byte(c);
    }
}

/// Each concept's CodeableConcept `{"coding":[{...}]}`, rendered once per card.
pub struct Cache {
    st: Strings,
    cc: &'static mut [u64],
    obs: [Sref; 22],
    db: DayBuf,
}

/// One day's entries of a series in canonical order (a day may hold any number).
pub struct DayBuf {
    v: &'static mut [i64],
    t: &'static mut [u32],
    ord: &'static mut [u32],
    ix: &'static mut [u32],
    tmp: &'static mut [u32],
    /// per concept: its item's position + 1 in the pool (sets)
    dpos: &'static mut [u32],
}
impl DayBuf {
    pub fn new<M: Mem>(m: &mut M, nconcepts: usize) -> R<DayBuf> {
        Ok(DayBuf { v: alloc(m, DAY_CAP)?, t: alloc(m, DAY_CAP)?, ord: alloc(m, DAY_CAP)?, ix: alloc(m, DAY_CAP)?, tmp: alloc(m, DAY_CAP)?, dpos: alloc(m, nconcepts.max(1) + 1)? })
    }
    #[inline]
    pub fn get(&self, q: usize) -> (i64, u32) {
        let i = at(self.ix, q) as usize;
        (at(self.v, i), at(self.t, i))
    }
    /// Fills the buffer with series k's entries on day d (FORMAT.md 4.12, MAPPING.md §3): a
    /// components series' base reading has value -1 (its other readings: their index in
    /// `ex_cv`). A set's entries merge its items and its repeats: those without a time first
    /// in item order, then by time, ties in item order. Returns the count.
    pub fn fill(&mut self, m: &Model, k: usize, d: usize) -> usize {
        let mut n = 0usize;
        let (a, b) = m.ex_day(k, d);
        let mut push = |db: &mut DayBuf, v: i64, t: u32, o: u32| {
            if n < db.v.len() {
                put(db.v, n, v);
                put(db.t, n, t);
                put(db.ord, n, o);
                put(db.ix, n, n as u32);
                n += 1;
            }
        };
        if let Some(sr) = m.set_of(k) {
            let (ia, ib) = sr.range(d);
            let idm = |v: i64| if k == T_MEDS { v & !(MISSED as i64) } else { v };
            for q in ia..ib {
                push(self, at(m.items, q) as i64, m.item_tm_get(q), (q - ia) as u32);
            }
            if a == b && m.item_tm.is_empty() {
                return n; // no repeats and no times: the items in their (canonical) order
            }
            for q in ia..ib {
                put(self.dpos, idm(at(m.items, q) as i64) as usize, (q + 1) as u32);
            }
            for q in a..b {
                let x = m.ex.get(q);
                let p = at(self.dpos, idm(x.val) as usize) as usize;
                let ord = if p > ia && p <= ib { (p - 1 - ia) as u32 } else { 0 };
                push(self, x.val, x.tm, ord);
            }
            let (t, ord) = (&*self.t, &*self.ord);
            merge_sort(self.ix.get_mut(..n).unwrap_or(&mut []), self.tmp.get_mut(..n).unwrap_or(&mut []), |x, y| {
                tm_cmp(at(t, x as usize), at(t, y as usize)).then(at(ord, x as usize).cmp(&at(ord, y as usize))) == core::cmp::Ordering::Less
            });
            return n;
        }
        if m.is_comp(k) {
            if !m.custom.get(k - NTIMED).map(|c| c.reading(d)).unwrap_or(false) {
                return 0;
            }
            push(self, -1, m.base_tm(k, d), 0);
        } else if let Some(v) = m.base_get(k, d) {
            push(self, v, m.base_tm(k, d), 0);
        } else {
            return 0;
        }
        for q in a..b {
            let x = m.ex.get(q);
            push(self, x.val, x.tm, 0);
        }
        n
    }
}
fn pack(r: Sref) -> u64 {
    ((r.at as u64) << 32) | r.len as u64
}
fn unpack(v: u64) -> Sref {
    Sref { at: (v >> 32) as u32, len: v as u32 }
}
/// `{"coding":[{"system":"<system>","code":"` per system (escaped once).
fn render_sys(b: &mut Buf, cs: &Concepts, sys: u16) {
    b.s(b"{\"coding\":[{\"system\":\"");
    let u = cs.system_uri(sys);
    if cs.sys_needs_esc(sys) {
        esc_buf(b, u);
    } else {
        b.s(u);
    }
    b.s(b"\",\"code\":\"");
}
fn render_cc(b: &mut Buf, cs: &Concepts, sys_prefix: &[u8], g: u32, fixed: Option<&[u8]>) {
    b.s(sys_prefix);
    let c = cs.code_of(g);
    if cs.code_needs_esc(g) {
        esc_buf(b, c);
    } else {
        b.s(c);
    }
    b.s(b"\"");
    match fixed {
        Some(f) => {
            b.s(b",\"display\":\"");
            b.s(f);
            b.s(b"\"");
        }
        None => {
            if let Some(d) = cs.label_of(g) {
                b.s(b",\"display\":\"");
                if cs.label_needs_esc(g) {
                    esc_buf(b, d);
                } else {
                    b.s(d);
                }
                b.s(b"\"");
            }
        }
    }
    b.s(b"}]}");
}
impl Cache {
    pub fn new<M: Mem>(m: &mut M, cs: &Concepts) -> R<Cache> {
        let mut c = Cache { st: Strings::new(), cc: alloc(m, cs.n.max(1))?, obs: [Sref::default(); 22], db: DayBuf::new(m, cs.n)? };
        let mut tmp = Buf::new(m, 8192)?;
        // the system prefix of each system, rendered once
        let nsys = vocab::WELL_KNOWN.len() + cs.nsys;
        let sp: &'static mut [u64] = alloc(m, nsys)?;
        let mut sst = Strings::new();
        for s in 0..nsys {
            tmp.clear();
            render_sys(&mut tmp, cs, s as u16);
            let r = sst.add(m, tmp.as_slice())?;
            put(sp, s, pack(r));
        }
        let mut pre = Buf::new(m, 1024)?;
        for g in 0..cs.n as u32 {
            pre.clear();
            pre.s(sst.get(unpack(at(sp, cs.sys_of(g) as usize))));
            tmp.clear();
            render_cc(&mut tmp, cs, pre.as_slice(), g, None);
            let r = c.st.add(m, tmp.as_slice())?;
            put(c.cc, g as usize, pack(r));
        }
        for o in 0..vocab::OBS.len() {
            let g = at(&cs.obs_g, o);
            pre.clear();
            pre.s(sst.get(unpack(at(sp, cs.sys_of(g) as usize))));
            tmp.clear();
            render_cc(&mut tmp, cs, pre.as_slice(), g, vocab::obs_display(o));
            let r = c.st.add(m, tmp.as_slice())?;
            put(&mut c.obs, o, r);
        }
        Ok(c)
    }
    fn cc(&self, g: u32) -> &[u8] {
        self.st.get(unpack(at(self.cc, g as usize)))
    }
    fn obs(&self, o: usize) -> &[u8] {
        self.st.get(at(&self.obs, o))
    }
}

/// The entry counter `resource:N`, kept as decimal digits.
struct Counter {
    d: [u8; 8],
    n: usize,
    first: bool,
}
impl Counter {
    fn bump(&mut self) {
        self.first = false;
        let mut i = self.n;
        while i > 0 {
            i -= 1;
            let c = at(&self.d, i);
            if c == b'9' {
                put(&mut self.d, i, b'0');
            } else {
                put(&mut self.d, i, c + 1);
                return;
            }
        }
        // all nines: one more digit
        if self.n < 8 {
            self.n += 1;
            put(&mut self.d, 0, b'1');
            for k in 1..self.n {
                put(&mut self.d, k, b'0');
            }
        }
    }
}

struct Rd<'a> {
    s: &'a mut Sink,
    k: Counter,
    date: [u8; 10],
    /// every Observation references the source Device
    dev: bool,
    /// the time of day of the fact being written (TNONE: day precision)
    tm: u32,
}
impl<'a> Rd<'a> {
    /// `[,]{"fullUrl":"resource:N","resource":{"resourceType":"` + head
    fn open(&mut self, head: &[u8]) {
        if !self.k.first {
            self.s.s(b",");
        }
        self.s.s(ENTRY_OPEN);
        let (d, n) = (self.k.d, self.k.n);
        self.s.s(d.get(..n).unwrap_or(&[]));
        self.s.s(ENTRY_RES);
        self.s.s(head);
        self.k.bump();
    }
    /// The fact's date, with "THH:MM:SS±HH:MM" when it has a time of day.
    fn date(&mut self) {
        let d = self.date;
        self.s.s(&d);
        let t = self.tm;
        if t != TNONE {
            let (sec, o) = (tsecs(t), toff(t));
            let (h, mi, se) = (sec / 3600, sec / 60 % 60, sec % 60);
            let (sign, oh, oq) = (o / 60, (o % 60) / 4, o % 4);
            let mm: [u8; 2] = match oq {
                0 => *b"00",
                1 => *b"15",
                2 => *b"30",
                _ => *b"45",
            };
            let tb: [u8; 15] = [
                b'T', b'0' + (h / 10 % 10) as u8, b'0' + (h % 10) as u8, b':', b'0' + (mi / 10 % 10) as u8, b'0' + (mi % 10) as u8, b':',
                b'0' + (se / 10 % 10) as u8, b'0' + (se % 10) as u8,
                if sign == 1 { b'-' } else { b'+' }, b'0' + (oh / 10 % 10) as u8, b'0' + (oh % 10) as u8, b':', mm[0], mm[1],
            ];
            self.s.s(&tb);
        }
    }
    /// A dated Observation: head + code + subject + effectiveDateTime (a value follows).
    fn day_obs(&mut self, code: &[u8]) {
        self.day_obs_v(code, false);
    }
    /// The same, with category vital-signs when `vital`.
    fn day_obs_v(&mut self, code: &[u8], vital: bool) {
        self.open(if vital { OBS_VITAL_HEAD } else { OBS_HEAD });
        self.s.s(code);
        self.s.s(SUBJECT);
        self.s.s(EFF_DT);
        self.date();
    }
    /// The end of an Observation: its device reference, if the card has a source.
    fn obs_end(&mut self) {
        if self.dev {
            self.s.s(DEVICE_REF);
        }
        self.s.s(ENTRY_CLOSE);
    }
    fn v_bool(&mut self, b: bool) {
        self.s.s(if b { V_TRUE } else { V_FALSE });
        self.obs_end();
    }
    fn v_cc(&mut self, cc: &[u8]) {
        self.s.s(V_CC);
        self.s.s(cc);
        self.obs_end();
    }
    fn v_qty(&mut self, v: i64, scale: u32, unit: &[u8]) {
        self.s.s(V_QTY);
        let mut tmp = [0u8; 32];
        let mut k = 0usize;
        fmt_scaled(v, scale, |c| {
            put(&mut tmp, k, c);
            k += 1;
        });
        self.s.s(tmp.get(..k).unwrap_or(&[]));
        self.s.s(Q_UNIT);
        self.s.esc(unit);
        self.s.s(Q_SYS);
        self.s.esc(unit);
        self.s.s(Q_END);
        self.obs_end();
    }
}

fn date_of(start: u32, d: usize) -> [u8; 10] {
    let mut arr = [0u8; 10];
    let (y, mo, da) = civil_from_days(start as i64 + d as i64 + EPOCH2000);
    let y = y.clamp(0, 9999) as u32;
    let digits = [y / 1000 % 10, y / 100 % 10, y / 10 % 10, y % 10, 10, mo / 10, mo % 10, 10, da / 10, da % 10];
    for (i, x) in digits.iter().enumerate() {
        put(&mut arr, i, if *x == 10 { b'-' } else { b'0' + *x as u8 });
    }
    arr
}

/// Renders the Bundle into `s` (or counts it when `s.out` is empty). Returns the length.
pub fn render(m: &Model, cs: &Concepts, cache: &mut Cache, s: &mut Sink) -> usize {
    let n = (m.days as usize).clamp(1, MAXD);
    if m.reduced {
        s.s(b"{\"resourceType\":\"Bundle\",");
        s.s(vocab::SUBSETTED_META);
        s.s(b"\"type\":\"collection\",\"entry\":[");
    } else {
        s.s(BUNDLE_OPEN);
    }
    let mut r = Rd { s, k: Counter { d: [b'0'; 8], n: 1, first: true }, date: date_of(m.start, 0), dev: m.src_on, tm: TNONE };
    // resource:0, the Patient
    let p = &m.patient;
    if !p.on {
        r.open(PATIENT_MIN);
    } else {
        r.open(PATIENT_HEAD);
        if p.family.is_some() || p.ngiven > 0 {
            r.s.s(b",\"name\":[{");
            let mut first = true;
            if let Some(f) = p.family {
                r.s.s(b"\"family\":\"");
                r.s.esc(cs.st.get(f));
                r.s.s(b"\"");
                first = false;
            }
            if p.ngiven > 0 {
                r.s.s(if first { b"\"given\":[" as &[u8] } else { b",\"given\":[" });
                for (i, g) in p.given.iter().take(p.ngiven).enumerate() {
                    r.s.s(if i == 0 { b"\"" as &[u8] } else { b",\"" });
                    r.s.esc(cs.st.get(*g));
                    r.s.s(b"\"");
                }
                r.s.s(b"]");
            }
            r.s.s(b"}]");
        }
        if p.bform > 0 {
            let mut t = [0u8; 10];
            let k = p.birth(&mut t);
            r.s.s(b",\"birthDate\":\"");
            r.s.s(t.get(..k).unwrap_or(&[]));
            r.s.s(b"\"");
        }
    }
    r.s.s(ENTRY_CLOSE);
    // resource:1, the source application's Device
    if m.src_on {
        r.open(b"Device\",\"deviceName\":[{\"name\":\"");
        r.s.esc(cs.st.get(m.src_name));
        r.s.s(b"\",\"type\":\"user-friendly-name\"}]");
        if let Some(v) = m.src_ver {
            r.s.s(b",\"version\":[{\"value\":\"");
            r.s.esc(cs.st.get(v));
            r.s.s(b"\"}]");
        }
        r.s.s(ENTRY_CLOSE);
    }
    // the tracking window
    r.open(OBS_HEAD);
    r.s.s(cache.obs(vocab::O_WINDOW));
    r.s.s(SUBJECT);
    r.s.s(EFF_PERIOD);
    r.s.s(&date_of(m.start, 0));
    r.s.s(PERIOD_END);
    r.s.s(&date_of(m.start, n - 1));
    r.s.s(b"\"}");
    r.obs_end();
    // reported conditions
    let mut t = [0u8; 10];
    for i in 0..m.cond.n {
        r.open(CONDITION_HEAD);
        let st = m.cond_status.get(i) as usize;
        if st > 0 {
            r.s.s(b",\"clinicalStatus\":{\"coding\":[{\"system\":\"");
            r.s.s(vocab::CONDITION_CLINICAL);
            r.s.s(b"\",\"code\":\"");
            r.s.s(at(&vocab::CONDITION_STATUS, st - 1));
            r.s.s(b"\"}]}");
        }
        r.s.s(b",\"code\":");
        r.s.s(cache.cc(m.cond.get(i)));
        r.s.s(SUBJECT);
        let k = m.cond_onset.get(i);
        if k != 0 {
            let l = pdate_text(k, &mut t);
            r.s.s(b",\"onsetDateTime\":\"");
            r.s.s(t.get(..l).unwrap_or(&[]));
            r.s.s(b"\"");
        }
        r.s.s(ASSERTER);
        r.s.s(ENTRY_CLOSE);
    }
    // logging-completeness statements
    for i in 0..m.cov_series.n {
        r.open(OBS_HEAD);
        r.s.s(cache.obs(vocab::O_COVERAGE));
        r.s.s(SUBJECT);
        r.s.s(EFF_PERIOD);
        r.s.s(&date_of(m.start, m.cov_start.get(i) as usize));
        r.s.s(PERIOD_END);
        r.s.s(&date_of(m.start, m.cov_end.get(i) as usize));
        r.s.s(b"\"},\"valueCodeableConcept\":");
        r.s.s(cache.cc(at(&cs.covval_g, m.cov_status.get(i) as usize)));
        if r.dev {
            r.s.s(DEVICE_REF);
        }
        r.s.s(b",\"component\":[{\"code\":");
        r.s.s(cache.cc(cs.covcomp_g));
        r.s.s(b",\"valueCodeableConcept\":");
        let sr = m.cov_series.get(i);
        let g = if sr & ESC != 0 {
            sr & !ESC
        } else if sr as usize == vocab::COV_SKINTEMP && m.st_on && m.st_kind == 1 {
            at(&cs.obs_g, vocab::O_SKIN_ABS)
        } else {
            at(&cs.cov_g, sr as usize)
        };
        r.s.s(cache.cc(g));
        r.s.s(b"}]");
        r.s.s(ENTRY_CLOSE);
    }
    // procedures before the window, then everything dated inside it
    let sk = day_key(m.start as i64);
    let mut pi = 0usize;
    while pi < m.npr && at(m.pr_date, pi) < sk {
        let l = pdate_text(at(m.pr_date, pi), &mut t);
        r.open(PROC_HEAD);
        r.s.s(cache.cc(at(m.pr_code, pi)));
        r.s.s(SUBJECT);
        r.s.s(PERF_DT);
        r.s.s(t.get(..l).unwrap_or(&[]));
        r.s.s(b"\"");
        r.s.s(ENTRY_CLOSE);
        pi += 1;
    }

    let (mut ii, mut ai) = (0usize, 0usize);
    for d in 0..n {
        r.date = date_of(m.start, d);
        let dk = day_key(m.start as i64 + d as i64);
        // rank 1: procedures
        while pi < m.npr && at(m.pr_date, pi) == dk {
            r.tm = tget(m.pr_tm, pi);
            r.open(PROC_HEAD);
            r.s.s(cache.cc(at(m.pr_code, pi)));
            r.s.s(SUBJECT);
            r.s.s(PERF_DT);
            r.date();
            r.s.s(b"\"");
            r.s.s(ENTRY_CLOSE);
            pi += 1;
        }
        // rank 2: intervals starting today
        r.tm = TNONE;
        while ii < m.niv && at(m.iv_start, ii) as usize == d {
            r.open(OBS_HEAD);
            r.s.s(cache.cc(at(m.iv_code, ii)));
            r.s.s(SUBJECT);
            r.s.s(EFF_PERIOD);
            r.date();
            r.s.s(PERIOD_END);
            r.s.s(&date_of(m.start, at(m.iv_end, ii) as usize));
            r.s.s(b"\"},\"valueCodeableConcept\":");
            r.s.s(cache.cc(at(m.iv_val, ii)));
            r.obs_end();
            ii += 1;
        }
        // rank 3: screening answers
        while ai < m.ans_q.n && m.ans_day.get(ai) as usize == d {
            let q = m.ans_q.get(ai) as usize;
            let v = m.ans_val.get(ai);
            r.tm = m.ans_tm.get(ai);
            r.day_obs(cache.cc(at(&cs.q_g, q)));
            let qq = vocab::QUESTIONS.get(q).unwrap_or(&vocab::QUESTIONS[0]);
            if qq.answers.is_empty() {
                r.v_qty(v as i64, 0, qq.unit);
            } else if v & ESC != 0 {
                r.v_cc(cache.cc(v & !ESC));
            } else {
                let g = cs.ans_g.get(q).map(|row| at(row, (v as usize).max(1) - 1)).unwrap_or(0);
                r.v_cc(cache.cc(g));
            }
            ai += 1;
        }
        // rank 4: bleeding, each entry's bleeding fact followed by its flow fact
        let ne = cache.db.fill(m, T_BLEEDING, d);
        for q in 0..ne {
            let (b, t) = cache.db.get(q);
            let b = b as usize;
            r.tm = t;
            r.day_obs(cache.obs(vocab::O_BLEEDING));
            r.v_bool(b != 1 && b != 2);
            if let Some(f) = vocab::flow_of(b - 1) {
                r.day_obs(cache.obs(vocab::O_FLOW));
                r.v_cc(cache.cc(at(&cs.flow_g, f)));
            }
        }
        // rank 6: measured volume
        let ne = cache.db.fill(m, T_VOLUME, d);
        for q in 0..ne {
            let (v, t) = cache.db.get(q);
            r.tm = t;
            r.day_obs(cache.obs(vocab::O_VOLUME));
            r.v_qty(v, 0, b"mL");
        }
        // rank 7: pain
        let ne = cache.db.fill(m, T_PAIN, d);
        for q in 0..ne {
            let (v, t) = cache.db.get(q);
            r.tm = t;
            r.day_obs(cache.obs(vocab::O_PAIN));
            r.v_qty(v - 1, 0, b"{score}");
        }
        // rank 8: symptoms
        let ne = cache.db.fill(m, T_SYMPTOMS, d);
        for q in 0..ne {
            let (g, t) = cache.db.get(q);
            r.tm = t;
            r.day_obs(cache.obs(vocab::O_SYMPTOM));
            r.v_cc(cache.cc(g as u32));
        }
        // rank 9: BBT
        if m.bbt_on {
            let ne = cache.db.fill(m, T_BBT, d);
            for q in 0..ne {
                let (v, t) = cache.db.get(q);
                r.tm = t;
                r.open(OBS_BBT_HEAD);
                r.s.s(cache.obs(vocab::O_BBT));
                r.s.s(SUBJECT);
                r.s.s(EFF_DT);
                r.date();
                r.v_qty(v, 2, if m.bbt_unit == 0 { b"Cel" } else { b"[degF]" });
            }
        }
        // rank 10: skin temperature
        if m.st_on {
            let ne = cache.db.fill(m, T_SKINTEMP, d);
            for q in 0..ne {
                let (v, t) = cache.db.get(q);
                r.tm = t;
                r.day_obs(cache.obs(if m.st_kind == 1 { vocab::O_SKIN_ABS } else { vocab::O_SKIN_DEV }));
                r.v_qty(v, 2, if m.st_unit == 0 { b"Cel" } else { b"[degF]" });
            }
        }
        // ranks 11-17: coded series
        for si in 0..7 {
            let ne = cache.db.fill(m, T_CODED0 + si, d);
            for q in 0..ne {
                let (v, t) = cache.db.get(q);
                let v = v as u32;
                let g = if v & ESC != 0 { v & !ESC } else { cs.level_g.get(si).map(|row| at(row, (v.max(1) - 1) as usize)).unwrap_or(0) };
                r.tm = t;
                r.day_obs(cache.obs(vocab::O_CODED0 + si));
                r.v_cc(cache.cc(g));
            }
        }
        // rank 18: sleep
        let ne = cache.db.fill(m, T_SLEEP, d);
        for q in 0..ne {
            let (v, t) = cache.db.get(q);
            r.tm = t;
            r.day_obs(cache.obs(vocab::O_SLEEP));
            r.v_qty(v, 0, b"min");
        }
        // rank 19: pill
        let ne = cache.db.fill(m, T_PILL, d);
        for q in 0..ne {
            let (v, t) = cache.db.get(q);
            r.tm = t;
            r.day_obs(cache.obs(vocab::O_PILL));
            r.v_bool(v == 1);
        }
        // rank 20: medications
        let ne = cache.db.fill(m, T_MEDS, d);
        for q in 0..ne {
            let (x, t) = cache.db.get(q);
            let x = x as u32;
            r.tm = t;
            r.open(if x & MISSED != 0 { MED_MISSED_HEAD } else { MED_TAKEN_HEAD });
            r.s.s(cache.cc(x & !MISSED));
            r.s.s(SUBJECT);
            r.s.s(EFF_DT);
            r.date();
            r.s.s(b"\"");
            r.s.s(ENTRY_CLOSE);
        }
        // rank 21: custom series
        for (ci, cu) in m.custom.iter().take(m.ncustom).enumerate() {
            let vital = cs.sys_of(cu.code) == vocab::LOINC && vocab::is_vital_sign_loinc(cs.code_of(cu.code));
            let ne = cache.db.fill(m, NTIMED + ci, d);
            for q in 0..ne {
                let (v, t) = cache.db.get(q);
                r.tm = t;
                match cu.shape {
                    SH_BOOL => {
                        r.day_obs_v(cache.cc(cu.code), vital);
                        r.v_bool(v == 2);
                    }
                    SH_CODED => {
                        r.day_obs_v(cache.cc(cu.code), vital);
                        r.v_cc(cache.cc(v as u32));
                    }
                    SH_QTY => {
                        r.day_obs_v(cache.cc(cu.code), vital);
                        r.v_qty(v, cu.scale, cs.st.get(cu.unit));
                    }
                    _ => {
                        // v < 0: the day's base reading; otherwise its values at ex_cv[v..]
                        let val = |j: usize| if v < 0 { cu.cval(j, d) } else { m.ex_cv.get(v as usize + j) };
                        r.day_obs_v(cache.cc(cu.code), vital);
                        r.s.s(b"\"");
                        if r.dev {
                            r.s.s(DEVICE_REF);
                        }
                        r.s.s(b",\"component\":[");
                        let mut first = true;
                        for j in 0..cu.ncomp {
                            let k = cu.k(j);
                            let v = val(j);
                            if v == QNONE {
                                continue;
                            }
                            r.s.s(if first { b"{\"code\":" as &[u8] } else { b",{\"code\":" });
                            first = false;
                            r.s.s(cache.cc(k.code));
                            match k.shape {
                                SH_BOOL => r.s.s(if v == 1 { b",\"valueBoolean\":true}" as &[u8] } else { b",\"valueBoolean\":false}" }),
                                SH_CODED => {
                                    r.s.s(b",\"valueCodeableConcept\":");
                                    r.s.s(cache.cc(v as u32));
                                    r.s.s(b"}");
                                }
                                _ => {
                                    r.s.s(b",\"valueQuantity\":{\"value\":");
                                    let mut tmp = [0u8; 32];
                                    let mut n = 0usize;
                                    fmt_scaled(v, k.scale, |c| {
                                        put(&mut tmp, n, c);
                                        n += 1;
                                    });
                                    r.s.s(tmp.get(..n).unwrap_or(&[]));
                                    r.s.s(Q_UNIT);
                                    r.s.esc(cs.st.get(k.unit));
                                    r.s.s(Q_SYS);
                                    r.s.esc(cs.st.get(k.unit));
                                    r.s.s(b"\"}}");
                                }
                            }
                        }
                        r.s.s(b"]");
                        r.s.s(ENTRY_CLOSE);
                    }
                }
            }
        }
    }
    r.s.s(BUNDLE_CLOSE);
    r.s.n
}
