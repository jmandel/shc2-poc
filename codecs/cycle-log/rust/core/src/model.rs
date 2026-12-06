//! Core data structures, concept interning, validation, and canonical normalization.
//! Zero unsafe, zero floats, zero panics.

use crate::util::*;
use crate::vocab::*;
use core::cmp::Ordering;

pub const MAX_DAYS: usize = 10_000;
pub const MAX_FACTS: usize = 20_000;
pub const MAX_CUSTOM: usize = 32;
pub const MAX_COMP: usize = 16;
pub const MAX_INTERVALS: usize = 256;
pub const MAX_PROCS: usize = 512;
pub const MAX_LABELS: usize = 512;
pub const QNONE: i64 = i64::MIN;
pub const QTY_LIMIT: i64 = 1_000_000_000;
pub const QTY_MAX_ABS: i64 = 999_999_999_999_999;

pub fn pow10(s: u8) -> i64 {
    match s {
        0 => 1,
        1 => 10,
        2 => 100,
        3 => 1_000,
        4 => 10_000,
        5 => 100_000,
        6 => 1_000_000,
        _ => 1,
    }
}

pub fn qty_max_for_scale(scale: u8) -> i64 {
    let p = pow10(scale);
    let m = (QTY_LIMIT as i128 * p as i128 - 1).min(QTY_MAX_ABS as i128);
    m as i64
}

pub fn temp_bounds(kind: u8, deg_f: bool) -> (i64, i64) {
    // kind: 0 = bbt, 1 = skin deviation, 2 = skin absolute
    match (kind, deg_f) {
        (0, false) => (3400, 4200),
        (0, true) => (9300, 10760),
        (1, false) => (-500, 500),
        (1, true) => (-900, 900),
        (_, false) => (2500, 4000),
        (_, true) => (7700, 10400),
    }
}

#[derive(Clone, Copy, Default)]
pub struct Concept {
    pub sys: u16,
    pub code: Sref,
    pub label: Sref,
    pub text: Sref,
    pub is_sct: bool,
    pub is_text_only: bool,
}
impl Pod for Concept {}

pub struct Concepts {
    pub st: StrTab,
    pub sys: Av<Sref>,
    pub list: Av<Concept>,
    pub n_builtins: usize,
    pub sym_tab: [u32; 35],
    pub med_tab: [u32; 7],
    pub cond_tab: [u32; 15],
}

impl Concepts {
    pub fn new<M: Mem>(m: &mut M) -> R<Self> {
        let mut st = StrTab::new(m)?;
        let mut sys = Av::with_cap(m, 16)?;
        for s in WELL_KNOWN_SYSTEMS.iter() {
            let sr = st.add(m, s.as_bytes())?;
            sys.push(m, sr)?;
        }
        let mut cs = Self {
            st,
            sys,
            list: Av::with_cap(m, 256)?,
            n_builtins: 0,
            sym_tab: [0; 35],
            med_tab: [0; 7],
            cond_tab: [0; 15],
        };
        // Intern all built-in concepts in the canonical wire order (FORMAT.md §1.2)
        for &(s, c, _) in OBS_CODES.iter() { cs.intern(m, s.as_bytes(), c.as_bytes())?; }
        for &c in FLOW_CODES.iter() { cs.intern(m, CS_V2.as_bytes(), c.as_bytes())?; }
        for ser in 0..7 {
            for idx in 0..level_count(ser) {
                let (s, c) = level_pair(ser, idx);
                cs.intern(m, s.as_bytes(), c.as_bytes())?;
            }
        }
        for (i, &(s, c)) in BUILTIN_SYMPTOMS.iter().enumerate() {
            let id = cs.intern(m, s.as_bytes(), c.as_bytes())?;
            put(&mut cs.sym_tab, i, id);
        }
        for (i, &c) in BUILTIN_MEDS.iter().enumerate() {
            let id = cs.intern(m, SYS_SCT.as_bytes(), c.as_bytes())?;
            put(&mut cs.med_tab, i, id);
        }
        for &(c, v) in INTERVAL_PAIRS.iter() {
            cs.intern(m, SYS_LOINC.as_bytes(), c.as_bytes())?;
            cs.intern(m, SYS_LOINC.as_bytes(), v.as_bytes())?;
        }
        for &c in PROCEDURE_CODES.iter() { cs.intern(m, SYS_SCT.as_bytes(), c.as_bytes())?; }
        for (i, &c) in BUILTIN_CONDS.iter().enumerate() {
            let id = cs.intern(m, SYS_SCT.as_bytes(), c.as_bytes())?;
            put(&mut cs.cond_tab, i, id);
        }
        cs.intern(m, CS_V2.as_bytes(), b"reading-excluded")?;
        cs.intern(m, CS_V2.as_bytes(), b"reading-exclusion-reason")?;
        for &(s, c) in EXCLUDE_REASON_CODES.iter() { cs.intern(m, s.as_bytes(), c.as_bytes())?; }
        for q in 0..7 {
            cs.intern(m, SYS_LOINC.as_bytes(), at(&QUESTION_LOINC, q).as_bytes())?;
            for &(_, a) in q_answers(q) {
                cs.intern(m, SYS_LOINC.as_bytes(), a.as_bytes())?;
            }
        }
        cs.n_builtins = cs.list.n;
        Ok(cs)
    }

    pub fn intern_sys<M: Mem>(&mut self, m: &mut M, s: &[u8]) -> R<u16> {
        for i in 0..self.sys.n {
            if self.st.get(self.sys.get(i)) == s {
                return Ok(i as u16);
            }
        }
        let sr = self.st.add(m, s)?;
        let id = self.sys.n as u16;
        self.sys.push(m, sr)?;
        Ok(id)
    }

    pub fn intern<M: Mem>(&mut self, m: &mut M, sys_b: &[u8], code_b: &[u8]) -> R<u32> {
        let is_sct = sys_b == SYS_SCT.as_bytes() && is_valid_sctid(code_b);
        let sid = self.intern_sys(m, sys_b)?;
        for i in 0..self.list.n {
            let c = self.list.get(i);
            if !c.is_text_only && c.sys == sid && self.st.get(c.code) == code_b {
                return Ok(i as u32);
            }
        }
        let cr = self.st.add(m, code_b)?;
        let id = self.list.n as u32;
        self.list.push(m, Concept {
            sys: sid,
            code: cr,
            label: Sref::default(),
            text: Sref::default(),
            is_sct,
            is_text_only: false,
        })?;
        Ok(id)
    }

    pub fn intern_text_only<M: Mem>(&mut self, m: &mut M, text_b: &[u8]) -> R<u32> {
        for i in 0..self.list.n {
            let c = self.list.get(i);
            if c.is_text_only && self.st.get(c.text) == text_b {
                return Ok(i as u32);
            }
        }
        let tr = self.st.add(m, text_b)?;
        let id = self.list.n as u32;
        self.list.push(m, Concept {
            sys: 0,
            code: Sref::default(),
            label: Sref::default(),
            text: tr,
            is_sct: false,
            is_text_only: true,
        })?;
        Ok(id)
    }

    pub fn is_text_only(&self, id: u32) -> bool {
        self.list.get(id as usize).is_text_only
    }

    pub fn is_builtin_display(&self, cid: u32) -> bool {
        let c = self.list.get(cid as usize);
        if c.is_text_only { return false; }
        (cid as usize) < self.n_builtins
            || (self.sys_bytes(cid) == SYS_OBS_CAT.as_bytes() && self.code_bytes(cid) == b"vital-signs")
    }

    pub fn sys_bytes(&self, id: u32) -> &[u8] {
        let c = self.list.get(id as usize);
        if c.is_text_only { return b""; }
        self.st.get(self.sys.get(c.sys as usize))
    }
    pub fn code_bytes(&self, id: u32) -> &[u8] {
        let c = self.list.get(id as usize);
        if c.is_text_only { return b""; }
        self.st.get(c.code)
    }
    pub fn label_bytes(&self, id: u32) -> &[u8] {
        let c = self.list.get(id as usize);
        self.st.get(c.label)
    }
    pub fn text_bytes(&self, id: u32) -> &[u8] {
        let c = self.list.get(id as usize);
        self.st.get(c.text)
    }
    pub fn trace_bytes(&self, id: u32) -> &[u8] {
        let c = self.list.get(id as usize);
        if c.is_text_only { self.st.get(c.text) } else { self.st.get(c.code) }
    }
    pub fn set_label<M: Mem>(&mut self, m: &mut M, id: u32, lbl: &[u8]) -> R<()> {
        let sr = self.st.add(m, lbl)?;
        let mut c = self.list.get(id as usize);
        c.label = sr;
        self.list.set(id as usize, c);
        Ok(())
    }
    pub fn set_text<M: Mem>(&mut self, m: &mut M, id: u32, txt: &[u8]) -> R<()> {
        let sr = self.st.add(m, txt)?;
        let mut c = self.list.get(id as usize);
        c.text = sr;
        self.list.set(id as usize, c);
        Ok(())
    }

    pub fn cmp_any(&self, a: u32, b: u32) -> Ordering {
        if a == b { return Ordering::Equal; }
        let ca = self.list.get(a as usize);
        let cb = self.list.get(b as usize);
        if ca.is_text_only != cb.is_text_only {
            return if ca.is_text_only { Ordering::Greater } else { Ordering::Less };
        }
        if ca.is_text_only && cb.is_text_only {
            return self.st.get(ca.text).cmp(self.st.get(cb.text));
        }
        if ca.is_sct && cb.is_sct {
            let ba = self.st.get(ca.code);
            let bb = self.st.get(cb.code);
            return ba.len().cmp(&bb.len()).then_with(|| ba.cmp(bb));
        }
        if ca.is_sct != cb.is_sct {
            return if ca.is_sct { Ordering::Less } else { Ordering::Greater };
        }
        let sa = self.sys_bytes(a);
        let sb = self.sys_bytes(b);
        let ka = self.code_bytes(a);
        let kb = self.code_bytes(b);
        // Compare "sys|code" in UTF-8 byte order (= Unicode code-point order!)
        let mut i = 0usize;
        let la = sa.len() + 1 + ka.len();
        let lb = sb.len() + 1 + kb.len();
        let ml = la.min(lb);
        while i < ml {
            let ba = if i < sa.len() { at(sa, i) } else if i == sa.len() { b'|' } else { at(ka, i - sa.len() - 1) };
            let bb = if i < sb.len() { at(sb, i) } else if i == sb.len() { b'|' } else { at(kb, i - sb.len() - 1) };
            if ba != bb { return ba.cmp(&bb); }
            i += 1;
        }
        la.cmp(&lb)
    }

    pub fn cmp_with_table(&self, a: u32, b: u32, tab: &[u32]) -> Ordering {
        let ia = tab.iter().position(|&x| x == a);
        let ib = tab.iter().position(|&x| x == b);
        match (ia, ib) {
            (Some(x), Some(y)) => x.cmp(&y),
            (Some(_), None) => Ordering::Less,
            (None, Some(_)) => Ordering::Greater,
            (None, None) => self.cmp_any(a, b),
        }
    }
}

pub fn is_valid_uri(s: &[u8]) -> bool {
    if s.len() < 3 || s.len() > 255 { return false; }
    if !at(s, 0).is_ascii_alphabetic() { return false; }
    let mut colon = None;
    for (i, &b) in s.iter().enumerate() {
        if !(0x21..=0x7E).contains(&b) || b == b'|' { return false; }
        if colon.is_none() {
            if b == b':' { colon = Some(i); }
            else if !(b.is_ascii_alphanumeric() || b == b'+' || b == b'-' || b == b'.') { return false; }
        }
    }
    match colon {
        Some(p) => p + 1 < s.len(),
        None => false,
    }
}

pub fn is_valid_fhir_code(s: &[u8]) -> bool {
    if s.is_empty() { return false; }
    let Ok(st) = core::str::from_utf8(s) else { return false; };
    let mut chars = 0usize;
    let mut prev_space = true;
    for ch in st.chars() {
        chars += 1;
        if chars > 128 { return false; }
        if (ch as u32) < 0x20 || ch == '\x7F' { return false; }
        if ch == ' ' {
            if prev_space { return false; }
            prev_space = true;
        } else if ch.is_whitespace() {
            return false;
        } else {
            prev_space = false;
        }
    }
    !prev_space
}

pub fn is_valid_text(s: &[u8], max_chars: usize) -> bool {
    if s.is_empty() { return false; }
    let Ok(st) = core::str::from_utf8(s) else { return false; };
    if st.trim() != st { return false; }
    let mut chars = 0usize;
    for ch in st.chars() {
        chars += 1;
        if chars > max_chars { return false; }
        if (ch as u32) < 0x20 || ch == '\x7F' { return false; }
    }
    true
}

pub fn is_valid_unit(s: &[u8]) -> bool {
    !s.is_empty() && s.len() <= 64 && s.iter().all(|&b| (0x21..=0x7E).contains(&b))
}

/* ---- Model structs ----------------------------------------------------- */

#[derive(Clone, Copy, Default)]
pub struct Cond {
    pub code: u32,
    pub status: u8, // 0=none, 1..=6 = COND_STATUS_NAMES[status-1]
    pub onset: u32, // PDATE
}
impl Pod for Cond {}

#[derive(Clone, Copy, Default)]
pub struct Iv {
    pub kind: i8, // 0..14 or -1 for custom
    pub code: u32,
    pub val: u32,
    pub start: u16,
    pub end: u16,
}
impl Pod for Iv {}

#[derive(Clone, Copy, Default)]
pub struct Proc {
    pub kind: i8, // 0..12 or -1 for custom
    pub code: u32,
    pub date: u32, // PDATE
    pub tm: u32,   // TNONE or packed tod
}
impl Pod for Proc {}

#[derive(Clone, Copy, Default)]
pub struct Ans {
    pub q: u8,
    pub day: u16,
    pub is_esc: bool,
    pub val: i64, // int value, or answer index, or concept id if is_esc
    pub tm: u32,
}
impl Pod for Ans {}

#[derive(Clone, Copy, Default)]
pub struct ScalarItem {
    pub day: u16,
    pub val: i64, // for coded series: >=0 built-in index, <0 => -(concept_id + 1)
    pub tm: u32,
}
impl Pod for ScalarItem {}

#[derive(Clone, Copy, Default)]
pub struct TempItem {
    pub day: u16,
    pub val: i64,
    pub tm: u32,
    pub excluded: u8,
    pub reason: i32, // -1 none, 0..7 built-in, >=8 => 8 + concept_id
}
impl Pod for TempItem {}

#[derive(Clone, Copy, Default)]
pub struct SetItem {
    pub day: u16,
    pub concept: u32,
    pub tm: u32,
}
impl Pod for SetItem {}

#[derive(Clone, Copy, Default)]
pub struct MedItem {
    pub day: u16,
    pub concept: u32,
    pub missed: u8,
    pub tm: u32,
    pub has_dose: u8,
    pub dose_val: i64,
    pub dose_scale: u8,
    pub dose_unit: Sref,
}
impl Pod for MedItem {}

#[derive(Clone, Copy, Default)]
pub struct CompDef {
    pub code: u32,
    pub shape: u8, // 0=bool, 1=coded, 2=quantity
    pub unit: Sref,
    pub scale: u8,
}
impl Pod for CompDef {}

#[derive(Clone, Copy, Default)]
pub struct CompReading {
    pub day: u16,
    pub tm: u32,
    pub vals_off: u32,
}
impl Pod for CompReading {}

pub struct CustomSer {
    pub code: u32,
    pub shape: u8, // 0=bool, 1=coded, 2=quantity, 3=components
    pub unit: Sref,
    pub scale: u8,
    pub scalar: Av<ScalarItem>,
    pub set: Av<SetItem>,
    pub comps: [CompDef; MAX_COMP],
    pub ncomp: usize,
    pub readings: Av<CompReading>,
    pub comp_vals: Av<i64>,
}
impl CustomSer {
    pub fn empty() -> Self {
        Self {
            code: 0,
            shape: 0,
            unit: Sref::default(),
            scale: 0,
            scalar: Av::empty(),
            set: Av::empty(),
            comps: [CompDef::default(); MAX_COMP],
            ncomp: 0,
            readings: Av::empty(),
            comp_vals: Av::empty(),
        }
    }
}

pub struct Model {
    pub has_dated: bool,
    pub start: u32, // days since 2000-01-01 (0 if !has_dated)
    pub days: u16,  // 1..=10000 if has_dated, 0 if !has_dated
    pub reduced: bool,
    // ExportedAt (optional IsoInstant)
    pub has_exp: bool,
    pub exp_day: u32, // days since 2000-01-01 (0..=36524)
    pub exp_tm: u32,  // packed TimeOfDay
    // Patient
    pub pat_on: bool,
    pub pat_family: Sref,
    pub pat_given: [Sref; 3],
    pub pat_ngiven: usize,
    pub pat_bd: u32, // PDATE
    // Source
    pub src_on: bool,
    pub src_name: Sref,
    pub src_ver: Sref,
    // Lists
    pub conds: Av<Cond>,
    pub ivs: Av<Iv>,
    pub procs: Av<Proc>,
    pub ans: Av<Ans>,
    // Built-in per-day series
    pub bleeding: Av<ScalarItem>,
    pub volume: Av<ScalarItem>,
    pub pain: Av<ScalarItem>,
    pub symptoms: Av<SetItem>,
    pub bbt_on: bool,
    pub bbt_degf: bool,
    pub bbt: Av<TempItem>,
    pub skin_on: bool,
    pub skin_abs: bool,
    pub skin_degf: bool,
    pub skin: Av<TempItem>,
    pub coded: [Av<ScalarItem>; 7],
    pub sleep: Av<ScalarItem>,
    pub pill: Av<ScalarItem>,
    pub meds: Av<MedItem>,
    // Custom series
    pub custom: [CustomSer; MAX_CUSTOM],
    pub ncustom: usize,
    // Embedded SMART Health Link
    pub shlink: shc2_codec_kit::ShlInput,
    pub shl_buf: shc2_codec_kit::Buf,
}

impl Model {
    pub fn new() -> Self {
        Self {
            has_dated: false,
            start: 0,
            days: 0,
            reduced: false,
            has_exp: false,
            exp_day: 0,
            exp_tm: TNONE,
            pat_on: false,
            pat_family: Sref::default(),
            pat_given: [Sref::default(); 3],
            pat_ngiven: 0,
            pat_bd: PDATE_NONE,
            src_on: false,
            src_name: Sref::default(),
            src_ver: Sref::default(),
            conds: Av::empty(),
            ivs: Av::empty(),
            procs: Av::empty(),
            ans: Av::empty(),
            bleeding: Av::empty(),
            volume: Av::empty(),
            pain: Av::empty(),
            symptoms: Av::empty(),
            bbt_on: false,
            bbt_degf: false,
            bbt: Av::empty(),
            skin_on: false,
            skin_abs: false,
            skin_degf: false,
            skin: Av::empty(),
            coded: [Av::empty(), Av::empty(), Av::empty(), Av::empty(), Av::empty(), Av::empty(), Av::empty()],
            sleep: Av::empty(),
            pill: Av::empty(),
            meds: Av::empty(),
            custom: core::array::from_fn(|_| CustomSer::empty()),
            ncustom: 0,
            shlink: shc2_codec_kit::ShlInput::default(),
            shl_buf: shc2_codec_kit::Buf { b: &mut [], n: 0, oom: false },
        }
    }

    pub fn has_clinical(&self) -> bool {
        self.has_dated
            || self.reduced
            || self.has_exp
            || self.pat_on
            || self.src_on
            || self.conds.n > 0
            || self.procs.n > 0
    }

    /// Min and max day across all daily series, intervals (start/end), and answers (NOT procedures/conditions/birthDate/exportedAt).
    pub fn dated_min_max(&self) -> Option<(u16, u16)> {
        let mut lo = u16::MAX;
        let mut hi = 0u16;
        let mut any = false;
        let mut seen = |d: u16| {
            if !any || d < lo { lo = d; }
            if !any || d > hi { hi = d; }
            any = true;
        };
        for i in 0..self.ivs.n { let x = self.ivs.get(i); seen(x.start); seen(x.end); }
        for i in 0..self.ans.n { seen(self.ans.get(i).day); }
        for i in 0..self.bleeding.n { seen(self.bleeding.get(i).day); }
        for i in 0..self.volume.n { seen(self.volume.get(i).day); }
        for i in 0..self.pain.n { seen(self.pain.get(i).day); }
        for i in 0..self.symptoms.n { seen(self.symptoms.get(i).day); }
        for i in 0..self.bbt.n { seen(self.bbt.get(i).day); }
        for i in 0..self.skin.n { seen(self.skin.get(i).day); }
        for k in 0..7 { for i in 0..self.coded[k].n { seen(self.coded[k].get(i).day); } }
        for i in 0..self.sleep.n { seen(self.sleep.get(i).day); }
        for i in 0..self.pill.n { seen(self.pill.get(i).day); }
        for i in 0..self.meds.n { seen(self.meds.get(i).day); }
        for ci in 0..self.ncustom.min(MAX_CUSTOM) {
            let c = self.cust(ci);
            match c.shape {
                1 => for i in 0..c.set.n { seen(c.set.get(i).day); },
                3 => for i in 0..c.readings.n { seen(c.readings.get(i).day); },
                _ => for i in 0..c.scalar.n { seen(c.scalar.get(i).day); },
            }
        }
        if any { Some((lo, hi)) } else { None }
    }

    /// Shift all dated items' day fields down by `offset` (converting absolute cal_day to relative day).
    pub fn shift_dated_days(&mut self, offset: u16) {
        for i in 0..self.ivs.n { let mut x = self.ivs.get(i); x.start = x.start.saturating_sub(offset); x.end = x.end.saturating_sub(offset); self.ivs.set(i, x); }
        for i in 0..self.ans.n { let mut x = self.ans.get(i); x.day = x.day.saturating_sub(offset); self.ans.set(i, x); }
        for i in 0..self.bleeding.n { let mut x = self.bleeding.get(i); x.day = x.day.saturating_sub(offset); self.bleeding.set(i, x); }
        for i in 0..self.volume.n { let mut x = self.volume.get(i); x.day = x.day.saturating_sub(offset); self.volume.set(i, x); }
        for i in 0..self.pain.n { let mut x = self.pain.get(i); x.day = x.day.saturating_sub(offset); self.pain.set(i, x); }
        for i in 0..self.symptoms.n { let mut x = self.symptoms.get(i); x.day = x.day.saturating_sub(offset); self.symptoms.set(i, x); }
        for i in 0..self.bbt.n { let mut x = self.bbt.get(i); x.day = x.day.saturating_sub(offset); self.bbt.set(i, x); }
        for i in 0..self.skin.n { let mut x = self.skin.get(i); x.day = x.day.saturating_sub(offset); self.skin.set(i, x); }
        for k in 0..7 { for i in 0..self.coded[k].n { let mut x = self.coded[k].get(i); x.day = x.day.saturating_sub(offset); self.coded[k].set(i, x); } }
        for i in 0..self.sleep.n { let mut x = self.sleep.get(i); x.day = x.day.saturating_sub(offset); self.sleep.set(i, x); }
        for i in 0..self.pill.n { let mut x = self.pill.get(i); x.day = x.day.saturating_sub(offset); self.pill.set(i, x); }
        for i in 0..self.meds.n { let mut x = self.meds.get(i); x.day = x.day.saturating_sub(offset); self.meds.set(i, x); }
        for ci in 0..self.ncustom.min(MAX_CUSTOM) {
            let c = self.cust_mut(ci);
            match c.shape {
                1 => for i in 0..c.set.n { let mut x = c.set.get(i); x.day = x.day.saturating_sub(offset); c.set.set(i, x); },
                3 => for i in 0..c.readings.n { let mut x = c.readings.get(i); x.day = x.day.saturating_sub(offset); c.readings.set(i, x); },
                _ => for i in 0..c.scalar.n { let mut x = c.scalar.get(i); x.day = x.day.saturating_sub(offset); c.scalar.set(i, x); },
            }
        }
    }

    pub fn validate_custom_defs(&self, cs: &Concepts) -> R<()> {
        for ci in 0..self.ncustom.min(MAX_CUSTOM) {
            let c = self.cust(ci);
            let s_b = cs.sys_bytes(c.code);
            let c_b = cs.code_bytes(c.code);
            if is_reserved_series_code(s_b, c_b) {
                return Err(malformed("custom: uses reserved built-in series code"));
            }
            for cj in (ci + 1)..self.ncustom.min(MAX_CUSTOM) {
                if self.cust(cj).code == c.code {
                    return Err(malformed("custom: duplicate series code"));
                }
            }
            if let Some(allowed_u) = vital_profile_units(s_b, c_b) {
                if c.shape != 2 {
                    return Err(malformed("custom: R4 vital-sign profile requires quantity valueType"));
                }
                let u_b = cs.st.get(c.unit);
                if !allowed_u.iter().any(|&au| au.as_bytes() == u_b) {
                    return Err(malformed("custom: unit not allowed by R4 vital-sign profile"));
                }
            }
            if is_bp_panel(s_b, c_b) {
                if c.shape != 3 {
                    return Err(malformed("custom: 85354-9 blood pressure requires components valueType"));
                }
                for j in 0..c.ncomp.min(MAX_COMP) {
                    let cd = at(&c.comps, j);
                    if is_bp_component(cs.sys_bytes(cd.code), cs.code_bytes(cd.code)) {
                        if cd.shape != 2 || cs.st.get(cd.unit) != b"mm[Hg]" {
                            return Err(malformed("custom: blood pressure component must be quantity in mm[Hg]"));
                        }
                    }
                }
            }
            if c.shape == 3 && is_r4_vital_sign(s_b, c_b) {
                for j in 0..c.ncomp.min(MAX_COMP) {
                    let cd = at(&c.comps, j);
                    if cd.shape == 2 {
                        let u_b = cs.st.get(cd.unit);
                        if !UCUM_VITALS_COMMON.iter().any(|&au| au.as_bytes() == u_b) {
                            return Err(malformed("custom: vital-sign component unit not in UCUM_VITALS_COMMON"));
                        }
                    }
                }
            }
            if c.shape == 3 {
                for ja in 0..c.ncomp.min(MAX_COMP) {
                    let da = at(&c.comps, ja);
                    for cj in ci..self.ncustom.min(MAX_CUSTOM) {
                        let cb = self.cust(cj);
                        if cb.shape != 3 { continue; }
                        let jb_start = if ci == cj { ja + 1 } else { 0 };
                        for jb in jb_start..cb.ncomp.min(MAX_COMP) {
                            let db = at(&cb.comps, jb);
                            if da.code == db.code {
                                if ci == cj { return Err(malformed("custom: duplicate component code")); }
                                if da.shape != db.shape { return Err(malformed("custom: component code has two valueTypes")); }
                                if da.shape == 2 && cs.st.get(da.unit) != cs.st.get(db.unit) {
                                    return Err(malformed("custom: component code has two units"));
                                }
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    }

    #[inline]
    pub fn cust(&self, i: usize) -> &CustomSer {
        &self.custom[i.min(MAX_CUSTOM - 1)]
    }
    #[inline]
    pub fn cust_mut(&mut self, i: usize) -> &mut CustomSer {
        &mut self.custom[i.min(MAX_CUSTOM - 1)]
    }

    pub fn count_facts(&self) -> usize {
        let mut n = self.conds.n + self.ivs.n + self.procs.n + self.ans.n;
        for i in 0..self.bleeding.n {
            let v = self.bleeding.get(i).val;
            n += if v >= 0 && v != 0 && v != 2 { 2 } else { 1 };
        }
        n += self.volume.n + self.pain.n + self.symptoms.n + self.bbt.n + self.skin.n + self.sleep.n + self.pill.n + self.meds.n;
        for k in 0..7 { n += self.coded[k].n; }
        for ci in 0..self.ncustom.min(MAX_CUSTOM) {
            let c = self.cust(ci);
            match c.shape {
                1 => n += c.set.n,
                3 => {
                    for ri in 0..c.readings.n {
                        let off = c.readings.get(ri).vals_off as usize;
                        for j in 0..c.ncomp.min(MAX_COMP) {
                            if c.comp_vals.get(off + j) != QNONE { n += 1; }
                        }
                    }
                }
                _ => n += c.scalar.n,
            }
        }
        n
    }

    pub fn normalize<M: Mem>(&mut self, mem: &mut M, cs: &mut Concepts) -> R<()> {
        if self.pat_family.len == 0 && self.pat_ngiven == 0 && self.pat_bd == PDATE_NONE {
            self.pat_on = false;
        }
        if self.bbt.n == 0 { self.bbt_on = false; }
        if self.skin.n == 0 { self.skin_on = false; }

        // Canonicalize any escape concepts that match built-in values (guards against non-canonical cards on decode)
        for i in 0..self.bleeding.n {
            let mut it = self.bleeding.get(i);
            if it.val < 0 {
                let cid = (-it.val - 1) as u32;
                let s_b = cs.sys_bytes(cid);
                let c_b = cs.code_bytes(cid);
                if s_b == CS_V2.as_bytes() {
                    let mapped = match c_b {
                        b"flow-none" => Some(1i64),
                        b"flow-spotting" => Some(3i64),
                        b"flow-light" => Some(4i64),
                        b"flow-moderate" => Some(5i64),
                        b"flow-heavy" => Some(6i64),
                        _ => None,
                    };
                    if let Some(v) = mapped {
                        it.val = v;
                        self.bleeding.set(i, it);
                    }
                }
            }
        }
        for k in 0..7 {
            let n_lv = level_count(k);
            for i in 0..self.coded[k].n {
                let mut it = self.coded[k].get(i);
                if it.val < 0 {
                    let cid = (-it.val - 1) as u32;
                    let s_b = cs.sys_bytes(cid);
                    let c_b = cs.code_bytes(cid);
                    for l in 0..n_lv {
                        let (ls, lc) = level_pair(k, l);
                        if s_b == ls.as_bytes() && c_b == lc.as_bytes() {
                            it.val = l as i64;
                            self.coded[k].set(i, it);
                            break;
                        }
                    }
                }
            }
        }
        for av in [&mut self.bbt, &mut self.skin] {
            for i in 0..av.n {
                let mut it = av.get(i);
                if it.reason >= 8 {
                    let cid = (it.reason - 8) as u32;
                    let s_b = cs.sys_bytes(cid);
                    let c_b = cs.code_bytes(cid);
                    for (ri, &(es, ec)) in EXCLUDE_REASON_CODES.iter().enumerate() {
                        if s_b == es.as_bytes() && c_b == ec.as_bytes() {
                            it.reason = ri as i32;
                            av.set(i, it);
                            break;
                        }
                    }
                }
            }
        }
        for i in 0..self.ivs.n {
            let mut iv = self.ivs.get(i);
            if iv.kind < 0 {
                let cs_b = cs.sys_bytes(iv.code);
                let cc_b = cs.code_bytes(iv.code);
                if is_interval_reserved_code(cs_b, cc_b) {
                    return Err(malformed("intervals: reserved or vital-sign code"));
                }
                let vs_b = cs.sys_bytes(iv.val);
                let vc_b = cs.code_bytes(iv.val);
                for (ki, &(kc, kv)) in INTERVAL_PAIRS.iter().enumerate() {
                    if cs_b == SYS_LOINC.as_bytes() && cc_b == kc.as_bytes() && vs_b == SYS_LOINC.as_bytes() && vc_b == kv.as_bytes() {
                        iv.kind = ki as i8;
                        self.ivs.set(i, iv);
                        break;
                    }
                }
            }
        }
        for i in 0..self.procs.n {
            let mut pr = self.procs.get(i);
            if pr.kind < 0 && cs.list.get(pr.code as usize).is_sct {
                let cb = cs.code_bytes(pr.code);
                for (ki, &pc) in PROCEDURE_CODES.iter().enumerate() {
                    if cb == pc.as_bytes() {
                        pr.kind = ki as i8;
                        self.procs.set(i, pr);
                        break;
                    }
                }
            }
        }
        for i in 0..self.ans.n {
            let mut an = self.ans.get(i);
            let qa = q_answers(an.q as usize);
            if an.is_esc && !qa.is_empty() {
                let cid = an.val as u32;
                let s_b = cs.sys_bytes(cid);
                let c_b = cs.code_bytes(cid);
                for (ai, &(_, acode)) in qa.iter().enumerate() {
                    if s_b == SYS_LOINC.as_bytes() && c_b == acode.as_bytes() {
                        an.is_esc = false;
                        an.val = ai as i64;
                        self.ans.set(i, an);
                        break;
                    }
                }
            }
        }

        // Conditions
        sort_by(mem, self.conds.as_mut_slice(), |a, b| {
            cs.cmp_with_table(a.code, b.code, &cs.cond_tab)
                .then(a.status.cmp(&b.status))
                .then_with(|| cmp_pdate(a.onset, b.onset))
        })?;

        // Intervals: merge overlapping/touching identical states, then sort
        if self.ivs.n > 0 {
            sort_by(mem, self.ivs.as_mut_slice(), |a, b| {
                a.kind.cmp(&b.kind)
                    .then_with(|| if a.kind < 0 { cs.cmp_any(a.code, b.code).then_with(|| cs.cmp_any(a.val, b.val)) } else { Ordering::Equal })
                    .then(a.start.cmp(&b.start))
                    .then(a.end.cmp(&b.end))
            })?;
            let mut w = 0usize;
            for i in 0..self.ivs.n {
                let cur = self.ivs.get(i);
                if w > 0 {
                    let mut prev = self.ivs.get(w - 1);
                    let same = prev.kind == cur.kind && (cur.kind >= 0 || (prev.code == cur.code && prev.val == cur.val));
                    if same && cur.start <= prev.end + 1 {
                        if cur.end > prev.end { prev.end = cur.end; self.ivs.set(w - 1, prev); }
                        continue;
                    }
                }
                self.ivs.set(w, cur);
                w += 1;
            }
            self.ivs.n = w;
            sort_by(mem, self.ivs.as_mut_slice(), |a, b| {
                a.start.cmp(&b.start)
                    .then_with(|| {
                        let ka = if a.kind >= 0 { a.kind as usize } else { 1000 };
                        let kb = if b.kind >= 0 { b.kind as usize } else { 1000 };
                        ka.cmp(&kb)
                    })
                    .then_with(|| if a.kind < 0 && b.kind < 0 { cs.cmp_any(a.code, b.code).then_with(|| cs.cmp_any(a.val, b.val)) } else { Ordering::Equal })
                    .then(a.end.cmp(&b.end))
            })?;
        }

        // Procedures
        sort_by(mem, self.procs.as_mut_slice(), |a, b| {
            cmp_pdate(a.date, b.date)
                .then_with(|| {
                    let ka = if a.kind >= 0 { a.kind as usize } else { 1000 };
                    let kb = if b.kind >= 0 { b.kind as usize } else { 1000 };
                    ka.cmp(&kb)
                })
                .then_with(|| if a.kind < 0 && b.kind < 0 { cs.cmp_any(a.code, b.code) } else { Ordering::Equal })
                .then_with(|| cmp_tod(a.tm, b.tm))
        })?;

        // Answers
        sort_by(mem, self.ans.as_mut_slice(), |a, b| {
            a.day.cmp(&b.day)
                .then(a.q.cmp(&b.q))
                .then_with(|| cmp_tod(a.tm, b.tm))
                .then_with(|| {
                    if a.is_esc != b.is_esc { return a.is_esc.cmp(&b.is_esc); }
                    if a.is_esc { cs.cmp_any(a.val as u32, b.val as u32) } else { a.val.cmp(&b.val) }
                })
        })?;

        // Scalar series
        let sort_scalar = |mem: &mut M, av: &mut Av<ScalarItem>, coded_idx: Option<usize>| -> R<()> {
            sort_by(mem, av.as_mut_slice(), |a, b| {
                a.day.cmp(&b.day).then_with(|| cmp_tod(a.tm, b.tm)).then_with(|| {
                    if coded_idx.is_some() {
                        match (a.val >= 0, b.val >= 0) {
                            (true, true) => a.val.cmp(&b.val),
                            (true, false) => Ordering::Less,
                            (false, true) => Ordering::Greater,
                            (false, false) => cs.cmp_any((-a.val - 1) as u32, (-b.val - 1) as u32),
                        }
                    } else {
                        a.val.cmp(&b.val)
                    }
                })
            })
        };
        sort_scalar(mem, &mut self.bleeding, Some(0))?;
        sort_scalar(mem, &mut self.volume, None)?;
        sort_scalar(mem, &mut self.pain, None)?;
        sort_scalar(mem, &mut self.sleep, None)?;
        sort_scalar(mem, &mut self.pill, None)?;
        for k in 0..7 { sort_scalar(mem, &mut self.coded[k], Some(k))?; }

        // Temps
        let sort_temp = |mem: &mut M, av: &mut Av<TempItem>| -> R<()> {
            sort_by(mem, av.as_mut_slice(), |a, b| {
                a.day.cmp(&b.day)
                    .then_with(|| cmp_tod(a.tm, b.tm))
                    .then(a.val.cmp(&b.val))
                    .then(a.excluded.cmp(&b.excluded))
                    .then_with(|| cmp_excl_reason(cs, a.reason, b.reason))
            })
        };
        sort_temp(mem, &mut self.bbt)?;
        sort_temp(mem, &mut self.skin)?;

        // Symptoms
        sort_by(mem, self.symptoms.as_mut_slice(), |a, b| {
            a.day.cmp(&b.day)
                .then_with(|| cmp_tod(a.tm, b.tm))
                .then_with(|| cs.cmp_with_table(a.concept, b.concept, &cs.sym_tab))
        })?;

        // Meds: reduce dose scale and sort
        for i in 0..self.meds.n {
            let mut it = self.meds.get(i);
            if it.has_dose != 0 {
                while it.dose_scale > 0 && it.dose_val % 10 == 0 {
                    it.dose_val /= 10;
                    it.dose_scale -= 1;
                }
                self.meds.set(i, it);
            }
        }
        sort_by(mem, self.meds.as_mut_slice(), |a, b| {
            a.day.cmp(&b.day)
                .then_with(|| cmp_tod(a.tm, b.tm))
                .then_with(|| cs.cmp_with_table(a.concept, b.concept, &cs.med_tab))
                .then(a.missed.cmp(&b.missed))
                .then(a.has_dose.cmp(&b.has_dose))
                .then_with(|| {
                    if a.has_dose == 0 { return Ordering::Equal; }
                    cs.st.get(a.dose_unit).cmp(cs.st.get(b.dose_unit))
                        .then_with(|| {
                            let da = a.dose_val as i128 * pow10(6 - a.dose_scale) as i128;
                            let db = b.dose_val as i128 * pow10(6 - b.dose_scale) as i128;
                            da.cmp(&db)
                        })
                        .then(a.dose_scale.cmp(&b.dose_scale))
                })
        })?;

        // Custom series: drop empty, reduce scales, sort components & entries, sort custom series by code
        let mut keep = 0usize;
        let nc_in = self.ncustom.min(MAX_CUSTOM);
        for ci in 0..nc_in {
            let empty = match self.cust(ci).shape {
                1 => self.cust(ci).set.n == 0,
                3 => self.cust(ci).readings.n == 0,
                _ => self.cust(ci).scalar.n == 0,
            };
            if empty { continue; }
            if keep != ci && keep < MAX_CUSTOM {
                let t = core::mem::replace(self.cust_mut(keep), CustomSer::empty());
                *self.cust_mut(keep) = core::mem::replace(self.cust_mut(ci), CustomSer::empty());
                *self.cust_mut(ci) = t;
            }
            let c = self.cust_mut(keep);
            if c.shape == 0 {
                sort_by(mem, c.scalar.as_mut_slice(), |a, b| a.day.cmp(&b.day).then_with(|| cmp_tod(a.tm, b.tm)).then(a.val.cmp(&b.val)))?;
            } else if c.shape == 1 {
                sort_by(mem, c.set.as_mut_slice(), |a, b| a.day.cmp(&b.day).then_with(|| cmp_tod(a.tm, b.tm)).then_with(|| cs.cmp_any(a.concept, b.concept)))?;
            } else if c.shape == 2 {
                while c.scale > 0 {
                    let mut all_div = true;
                    for i in 0..c.scalar.n { if c.scalar.get(i).val % 10 != 0 { all_div = false; break; } }
                    if !all_div { break; }
                    for i in 0..c.scalar.n { let mut it = c.scalar.get(i); it.val /= 10; c.scalar.set(i, it); }
                    c.scale -= 1;
                }
                sort_by(mem, c.scalar.as_mut_slice(), |a, b| a.day.cmp(&b.day).then_with(|| cmp_tod(a.tm, b.tm)).then(a.val.cmp(&b.val)))?;
            } else {
                // Drop unused components, sort components canonically, reduce scales
                let old_nc = c.ncomp.min(MAX_COMP);
                let mut map_old = [0usize; MAX_COMP];
                let mut new_nc = 0usize;
                for j in 0..old_nc {
                    let mut used = false;
                    for ri in 0..c.readings.n {
                        if c.comp_vals.get(c.readings.get(ri).vals_off as usize + j) != QNONE { used = true; break; }
                    }
                    if used { put(&mut map_old, new_nc, j); new_nc += 1; }
                }
                if new_nc == 0 { continue; }
                // Sort map_old by component code
                for i in 1..new_nc {
                    let x = at(&map_old, i);
                    let mut j = i;
                    while j > 0 && cs.cmp_any(at(&c.comps, x).code, at(&c.comps, at(&map_old, j - 1)).code) == Ordering::Less {
                        let prev = at(&map_old, j - 1);
                        put(&mut map_old, j, prev);
                        j -= 1;
                    }
                    put(&mut map_old, j, x);
                }
                let old_comps = c.comps;
                let mut new_comps = [CompDef::default(); MAX_COMP];
                let mut divs = [1i64; MAX_COMP];
                for nj in 0..new_nc {
                    let oj = at(&map_old, nj);
                    let mut cd = at(&old_comps, oj);
                    if cd.shape == 2 {
                        while cd.scale > 0 {
                            let d10 = at(&divs, nj).saturating_mul(10);
                            if d10 <= 0 { break; }
                            let mut ok = true;
                            for ri in 0..c.readings.n {
                                let v = c.comp_vals.get(c.readings.get(ri).vals_off as usize + oj);
                                if v != QNONE && v.checked_rem(d10).unwrap_or(1) != 0 { ok = false; break; }
                            }
                            if !ok { break; }
                            put(&mut divs, nj, d10);
                            cd.scale -= 1;
                        }
                    }
                    put(&mut new_comps, nj, cd);
                }
                let mut new_vals = Av::with_cap(mem, c.readings.n * new_nc)?;
                for ri in 0..c.readings.n {
                    let mut rd = c.readings.get(ri);
                    let old_off = rd.vals_off as usize;
                    rd.vals_off = new_vals.n as u32;
                    for nj in 0..new_nc {
                        let oj = at(&map_old, nj);
                        let mut v = c.comp_vals.get(old_off + oj);
                        if v != QNONE && at(&new_comps, nj).shape == 2 {
                            let dv = at(&divs, nj).max(1);
                            v = v.checked_div(dv).unwrap_or(v);
                        }
                        new_vals.push(mem, v)?;
                    }
                    c.readings.set(ri, rd);
                }
                c.comps = new_comps;
                c.ncomp = new_nc;
                c.comp_vals = new_vals;
                let cv_slice = c.comp_vals.as_slice();
                let comps_copy = c.comps;
                sort_by(mem, c.readings.as_mut_slice(), |a, b| {
                    a.day.cmp(&b.day).then_with(|| cmp_tod(a.tm, b.tm)).then_with(|| {
                        for j in 0..new_nc {
                            let va = at(cv_slice, a.vals_off as usize + j);
                            let vb = at(cv_slice, b.vals_off as usize + j);
                            if va == vb { continue; }
                            if va == QNONE { return Ordering::Less; }
                            if vb == QNONE { return Ordering::Greater; }
                            if at(&comps_copy, j).shape == 1 {
                                let o = cs.cmp_any(va as u32, vb as u32);
                                if o != Ordering::Equal { return o; }
                            } else {
                                return va.cmp(&vb);
                            }
                        }
                        Ordering::Equal
                    })
                })?;
            }
            keep += 1;
        }
        self.ncustom = keep.min(MAX_CUSTOM);
        // Insertion sort custom series by code
        for i in 1..self.ncustom {
            let mut j = i;
            while j > 0 && cs.cmp_any(self.cust(j).code, self.cust(j - 1).code) == Ordering::Less {
                let t = core::mem::replace(self.cust_mut(j), CustomSer::empty());
                *self.cust_mut(j) = core::mem::replace(self.cust_mut(j - 1), CustomSer::empty());
                *self.cust_mut(j - 1) = t;
                j -= 1;
            }
        }

        // Validate custom series codes, uniqueness, and R4 vital-sign profile constraints (on both encode & decode)
        self.validate_custom_defs(cs)?;

        let mut n_lbl = 0usize;
        for i in 0..cs.list.n {
            let c = cs.list.get(i);
            if c.is_text_only {
                n_lbl += 1;
            } else {
                if c.label.len > 0 { n_lbl += 1; }
                if c.text.len > 0 { n_lbl += 1; }
            }
        }
        if n_lbl > MAX_LABELS {
            return Err(malformed("exceeds 512 distinct escape labels"));
        }

        if self.count_facts() > MAX_FACTS {
            return Err(malformed("exceeds 20000 facts"));
        }
        Ok(())
    }
}

fn cmp_excl_reason(cs: &Concepts, a: i32, b: i32) -> Ordering {
    if a == b { return Ordering::Equal; }
    if a < 0 { return Ordering::Less; }
    if b < 0 { return Ordering::Greater; }
    match (a < 8, b < 8) {
        (true, true) => a.cmp(&b),
        (true, false) => Ordering::Less,
        (false, true) => Ordering::Greater,
        (false, false) => cs.cmp_any((a - 8) as u32, (b - 8) as u32),
    }
}
