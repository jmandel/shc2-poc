//! The wire format as one walk over the model, shared by the encoder (reads
//! the model, writes decisions) and the decoder (reads decisions, writes the
//! model). FORMAT.md describes the same walk in prose, section by section.

use crate::cm::*;
use crate::concepts::{merge_sort, Concepts, Sref, MAX_CONCEPTS, MAX_SYSTEMS};
use crate::model::*;
use crate::util::*;
use crate::vocab;

/* trace categories */
pub const C_HEADER: u8 = 0;
pub const C_INTERVALS: u8 = 1;
pub const C_PROCEDURES: u8 = 2;
pub const C_BLEEDING: u8 = 3;
pub const C_PAIN: u8 = 4;
pub const C_SYMPTOMS: u8 = 5;
pub const C_BBT: u8 = 6;
pub const C_CODED0: u8 = 7; // ..=13
pub const C_SLEEP: u8 = 14;
pub const C_PILL: u8 = 15;
pub const C_MEDS: u8 = 16;
pub const C_CUSTOM: u8 = 17;
pub const C_DECL: u8 = 18;
pub const C_END: u8 = 19;
pub const C_PATIENT: u8 = 20;
pub const C_SOURCE: u8 = 21;
pub const C_CONDITIONS: u8 = 22;
pub const C_COVERAGE: u8 = 23;
pub const C_ANSWERS: u8 = 24;
pub const C_VOLUME: u8 = 25;
pub const C_SKINTEMP: u8 = 26;
pub const C_TIMES: u8 = 27;
pub const NCAT: usize = 28;
pub const CAT_NAMES: [&[u8]; NCAT] = [
    b"header", b"intervals", b"procedures", b"bleeding", b"pain", b"symptoms", b"bbt", b"mucus", b"ovulationTest", b"progesteroneTest",
    b"pregnancyTest", b"sex", b"mood", b"energy", b"sleep", b"pill", b"medications", b"custom", b"declarations", b"termination",
    b"patient", b"source", b"conditions", b"coverage", b"answers", b"volume", b"skinTemp", b"times",
];

/// Trace sink (the tools module implements it; the codec uses `NoTr`).
pub trait Trace: Tr {
    fn begin(&mut self, cat: u8, day: i32);
    /// Ends the innermost open symbol. `merge`: may merge with an identical neighbour run.
    fn end(&mut self, desc: &[u8], merge: bool);
}
impl Trace for NoTr {
    fn begin(&mut self, _cat: u8, _day: i32) {}
    fn end(&mut self, _desc: &[u8], _merge: bool) {}
}

/* concept-reference kinds (a context) */
const CK_SYMPTOM: u32 = 0;
const CK_MED: u32 = 1;
const CK_ESCAPE: u32 = 2;
const CK_CUSTOM_CODE: u32 = 3;
const CK_CUSTOM_VALUE: u32 = 4;
const CK_IV: u32 = 5;
const CK_PROC: u32 = 6;
const CK_COND: u32 = 7;
const CK_COVSER: u32 = 8;
const CK_ANSWER: u32 = 9;
const CK_COMP_CODE: u32 = 10;
const CK_COMP_VALUE: u32 = 11;
const NCK: u32 = 12;

/* contexts of the shared integer model */
const IC_ONSET0: u32 = 0;
const IC_LEN0: u32 = 1;
const IC_SNOMED: u32 = 2;
const IC_NUM: u32 = 3;
const IC_DASH: u32 = 4;
const IC_IV_COUNT: u32 = 8;
const IC_IV_START: u32 = 9;
const IC_IV_LEN: u32 = 10;
const IC_PR_COUNT: u32 = 11;
const IC_CUSTOM_COUNT: u32 = 13;
const IC_GRID: u32 = 14;
const IC_V0: u32 = 15;
const IC_LCP: u32 = 16;
const IC_RESID0: u32 = 20; // ..=23 cycle-length residual by history depth
const IC_COND_COUNT: u32 = 24;
const IC_COND_YEAR: u32 = 25;
const IC_COV_COUNT: u32 = 26;
const IC_COV_START: u32 = 27;
const IC_COV_LEN: u32 = 28;
const IC_PR_PRIOR: u32 = 29;
const IC_PR_YEAR: u32 = 30;
const IC_ANS_COUNT: u32 = 31;
const IC_COV_GAP: u32 = 32;
const IC_TDELTA: u32 = 33;
const IC_TGRID: u32 = 34;
const IC_EXV: u32 = 35;
const IC_EXC: u32 = 36;
const NIC: u32 = 37;

const TEXT_CODE: usize = 0;
const TEXT_URI: usize = 1;
const TEXT_LABEL: usize = 2;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Sid {
    Volume,
    SkinTemp,
    Pain,
    Coded(usize),
    Pill,
    Bbt,
    Sleep,
    Symptoms,
    Meds,
    Custom(usize),
    /// component k of custom series ci
    Comp(usize, usize),
}

/* Mixture shapes: parents (byte j = parent of level j, 0xFF root) and candidates. */
// adherence: 0 root; 1 prev; 2 (prev, activity); 3 (prev, phase); 4 (prev, prev2); 5 (+ activity); 6 (+ phase)
const REC_PAR: u64 = 0x05_04_00_01_01_00_FF;
const REC_CAND: u32 = 0x06_03_02_00;
type RecMix = Mix<7>;
// categorical value: 0 root; 1 previous value; 2 phase; 3 (previous value, phase)
const VAL_PAR: u64 = 0x01_00_00_FF;
const VAL_CAND: u32 = 0x03_02_01_00;
// set item: 0 root; 1 (prev, count); 2 (item, prev, count); 3 (+ phase); 4 (item, prev); 5 (+ phase); 6 (prev, count, phase)
const ITEM_PAR: u64 = 0x03_00_01_00_FF;
const ITEM_CAND: u32 = 0x04_02_01;
// bleeding in an episode: 0 root; 1 yesterday; 2 (yesterday, period day); 3 previous period same day; 4 (+ period day); 5 all three
const EP_PAR: u64 = 0x02_03_00_01_00_FF;
const EP_CAND: u32 = 0x05_04_02_01;

pub fn tree_nodes(k: u32) -> u32 {
    2 * k.max(1).next_power_of_two()
}

/// Byte class of the previous character (text contexts).
fn cclass(c: Option<u8>) -> u32 {
    match c {
        None => 0,
        Some(b'a'..=b'z') => 1,
        Some(b'A'..=b'Z') => 2,
        Some(b'0'..=b'9') => 3,
        Some(b'-') => 4,
        Some(b'_' | b'.' | b'/' | b':') => 5,
        Some(b' ') => 6,
        Some(0..=0x7F) => 7,
        Some(_) => 8,
    }
}
fn len_bucket(n: usize) -> u32 {
    match n {
        0 => 0,
        1 => 1,
        2 => 2,
        3..=4 => 3,
        5..=8 => 4,
        9..=16 => 5,
        17..=32 => 6,
        _ => 7,
    }
}
fn is_bleed(v: u8) -> bool {
    matches!(v, 3 | 5 | 6 | 7)
}

struct TextCm {
    on: bool,
    end: Option<Cm>,
    byte: Option<Cm>,
}

/// A series whose facts can carry times of day.
#[derive(Clone, Copy)]
enum TKey {
    B(usize),
    C(usize),
    A,
    P,
}
/// The models of further entries (FORMAT.md 4.12).
struct ExCm {
    has: Cm,
    more: Cm,
    sym: Cm,
    st: Cm,
    cpres: Cm,
    cbool: Cm,
}
/// The models of times of day (FORMAT.md 4.11).
struct TimeCm {
    has: Cm,
    shared: Cm,
    secs: Cm,
    fact: Cm,
    kind: Cm,
    sign: Cm,
    off: Cm,
    pk: u32,
    /// the series' running level of minutes, × 16: of a day's first entries, and of later ones
    level: [i64; 2],
    /// the minutes of the last time coded (the day reference once the series' day is done)
    last_mi: u16,
    /// the series' grid of minutes (1 = any minute)
    grid: u32,
}

/// One numeric stream: grid, first value, predictor and residual model.
struct NumSt {
    gstep: u64,
    v0: i64,
    have: bool,
    st: Pred,
    rz: Cm,
    ri: IntCm,
    lo: i64,
    hi: i64,
    ranged: bool,
}

/// State of the numeric predictor of one series (FORMAT.md 4.8): the last value,
/// a running level, and running levels by two day keys (`Walk::pkeys`).
struct Pred {
    last: i64,
    all: i64,
    k1: [i64; 8],
    k1_on: [bool; 8],
    k2: [i64; 32],
    k2_on: [bool; 32],
    err: [i64; 4],
    act: i64,
}

pub struct Walk<'c, I: Io, T: Trace, M: Mem> {
    pub cx: Cx<I, T>,
    pub mem: &'c mut M,
    pub m: &'c mut Model,
    pub cs: &'c mut Concepts,
    seen_pos: &'static mut [u32],
    seen: &'static mut [u32],
    nseen: usize,
    card_sys: &'static mut [u16],
    card_sys_pos: &'static mut [u16],
    ncard_sys: usize,
    sym_tab: [u32; 35],
    med_tab: [u32; 7],
    // per-day features
    phase: [u8; MAXD],
    cls: [u8; MAXD],
    act: [u8; MAXD],
    on: [u16; MAXD],
    non: usize,
    ep_end: [u16; MAXD],
    pred_last: i64,
    // times of day: whether the card has any, the offset seen on each day, the last offset
    times_on: bool,
    // whether some day of some series has more than one entry
    ex_on: bool,
    day_off: [u8; MAXD],
    last_off: u32,
    /// the distinct minutes of times already coded on each day by earlier blocks (the most recent 4)
    day_tms: [[u16; 4]; MAXD],
    day_nt: [u8; MAXD],
    nph: u32,
    // shared models
    used: Cm,
    cref: Cm,
    sysch: Cm,
    wk: Cm,
    part: Cm,
    kind: Cm,
    luhn: Cm,
    haslabel: Cm,
    ints: IntCm,
    zs: Cm,
    text: [TextCm; 3],
    last_text: &'static mut [u64],
    last_uri: Sref,
    last_label: Sref,
    last_unit: Sref,
    last_name: Sref,
    // set-series scratch
    vocab: &'static mut [u32],
    vpos: &'static mut [u32],
    vstate: &'static mut [u8],
    sbuf: Buf,
    pbuf: Buf,
    pub desc: Buf,
    // per-day scratch for set series (a day may hold any number of items)
    s_today: &'static mut [u32],
    s_out: &'static mut [u32],
    s_extra: &'static mut [u32],
    s_new: &'static mut [u32],
    s_tmp: &'static mut [u32],
}

fn pack(r: Sref) -> u64 {
    ((r.at as u64) << 32) | r.len as u64
}
fn unpack(v: u64) -> Sref {
    Sref { at: (v >> 32) as u32, len: v as u32 }
}

impl<'c, I: Io, T: Trace, M: Mem> Walk<'c, I, T, M> {
    pub fn new(cx: Cx<I, T>, mem: &'c mut M, m: &'c mut Model, cs: &'c mut Concepts) -> R<Self> {
        let plain = cx.plain;
        let nph = match cx.p.phases {
            0 => 11,
            1 => 4,
            _ => 1,
        };
        let sym_tab = cs.sym_g;
        let med_tab = cs.med_g;
        Ok(Walk {
            seen_pos: alloc(mem, MAX_CONCEPTS)?,
            seen: alloc(mem, MAX_CONCEPTS)?,
            nseen: 0,
            card_sys: alloc(mem, MAX_SYSTEMS)?,
            card_sys_pos: alloc(mem, MAX_SYSTEMS + vocab::WELL_KNOWN.len())?,
            ncard_sys: 0,
            sym_tab,
            med_tab,
            phase: [0; MAXD],
            cls: [0; MAXD],
            act: [0; MAXD],
            on: [0; MAXD],
            non: 0,
            ep_end: [0; MAXD],
            pred_last: -1,
            times_on: false,
            ex_on: false,
            day_off: [0xFF; MAXD],
            last_off: TNONE,
            day_tms: [[0; 4]; MAXD],
            day_nt: [0; MAXD],
            nph,
            used: Cm::new(mem, plain, 1, &[1])?,
            cref: Cm::new(mem, plain, tree_nodes(4), &[1, NCK])?,
            sysch: Cm::new(mem, plain, tree_nodes(4), &[1, NCK])?,
            wk: Cm::new(mem, plain, tree_nodes(vocab::WELL_KNOWN.len() as u32 - 1), &[1])?,
            part: Cm::new(mem, plain, 1, &[1])?,
            kind: Cm::new(mem, plain, tree_nodes(3), &[1, 4])?,
            luhn: Cm::new(mem, plain, 1, &[1])?,
            haslabel: Cm::new(mem, plain, 1, &[1, NCK])?,
            ints: IntCm::new(mem, plain, &[1, NIC])?,
            zs: Cm::new(mem, plain, 2, &[1, NIC])?,
            text: [TextCm { on: false, end: None, byte: None }, TextCm { on: false, end: None, byte: None }, TextCm { on: false, end: None, byte: None }],
            last_text: alloc(mem, MAX_SYSTEMS + vocab::WELL_KNOWN.len())?,
            last_uri: Sref::default(),
            last_label: Sref::default(),
            last_unit: Sref::default(),
            last_name: Sref::default(),
            vocab: alloc(mem, MAX_FACTS + 1)?,
            vpos: alloc(mem, MAX_CONCEPTS)?,
            vstate: alloc(mem, MAX_FACTS + 1)?,
            sbuf: Buf::new(mem, 1024)?,
            pbuf: Buf::new(mem, 1024)?,
            desc: Buf::new(mem, if T::ON { 2048 } else { 0 })?,
            s_today: alloc(mem, DAY_CAP)?,
            s_out: alloc(mem, DAY_CAP)?,
            s_extra: alloc(mem, DAY_CAP)?,
            s_new: alloc(mem, DAY_CAP)?,
            s_tmp: alloc(mem, DAY_CAP)?,
            cx,
            mem,
            m,
            cs,
        })
    }

    fn cm(&mut self, nodes: u32, ctxs: &[u32]) -> R<Cm> {
        Cm::new(self.mem, self.cx.plain, nodes, ctxs)
    }

    /* ---------------- trace helpers ---------------- */
    fn tb(&mut self, cat: u8, day: i32) {
        if T::ON {
            self.cx.tr.begin(cat, day);
            self.desc.clear();
        }
    }
    /// Ends the innermost open symbol and clears the description buffer, so a
    /// symbol nested in another (a concept declaration) leaves nothing behind.
    fn te(&mut self, merge: bool) {
        if T::ON {
            let d = self.desc.as_slice();
            self.cx.tr.end(d, merge);
            self.desc.clear();
        }
    }

    fn ui(&mut self, ctx: u32, maxbits: u32, v: &mut u64) -> R<()> {
        if I::ENC && bitlen(v.wrapping_add(1)) > maxbits {
            return Err(limit("a value is too large for the format"));
        }
        let c = [0, ctx];
        self.cx.uint(&mut self.ints, &c, maxbits, v)
    }
    fn si(&mut self, ctx: u32, maxbits: u32, v: &mut i64) -> R<()> {
        let c = [0, ctx];
        self.cx.sint(&mut self.zs, &mut self.ints, &c, maxbits, v)
    }

    /// Whether an optional part of the card is present: one adaptive context shared
    /// by every such decision (counts, flags, series used), FORMAT.md 4.1.
    fn present(&mut self, b: &mut bool) -> R<()> {
        self.cx.bit(&mut self.used, &[0], 0, b)
    }
    /// A count: present (n > 0), then n - 1 in the integer context `ctx`.
    fn count(&mut self, ctx: u32, maxbits: u32, n: &mut u64) -> R<()> {
        let mut nz = *n > 0;
        self.present(&mut nz)?;
        if !nz {
            *n = 0;
            return Ok(());
        }
        let mut v = n.wrapping_sub(1);
        self.ui(ctx, maxbits, &mut v)?;
        *n = v.wrapping_add(1);
        Ok(())
    }
    /// The day of a dated event in a list sorted by day: the same day as the previous
    /// event (an adaptive flag), else uniform over the rest of the window.
    fn event_day(&mut self, cm: &mut Cm, first: bool, prev: u64, days: u64, day: &mut u64) -> R<()> {
        let lo = if first {
            0
        } else {
            let mut same = *day == prev;
            self.cx.bit(cm, &[0], 0, &mut same)?;
            if same {
                *day = prev;
                return Ok(());
            }
            prev + 1
        };
        if lo >= days {
            return Err(malformed("an event after the window"));
        }
        let mut x = day.wrapping_sub(lo);
        self.cx.uni(days - lo, &mut x)?;
        *day = lo + x;
        Ok(())
    }

    pub fn run(&mut self) -> R<()> {
        self.header()?;
        self.reduced()?;
        self.times_flag()?;
        self.patient()?;
        self.source()?;
        self.conditions()?;
        self.coverage()?;
        self.intervals()?;
        self.procedures()?;
        self.answers()?;
        self.bleeding()?;
        self.features();
        self.num_series(Sid::Volume, C_VOLUME, true)?;
        self.cat_series(Sid::Pain, C_PAIN, 11, false, true)?;
        self.set_series(Sid::Symptoms, C_SYMPTOMS, true)?;
        self.bbt()?;
        self.skin_temp()?;
        for s in 0..7 {
            let k = vocab::coded_levels(s).len() as u32;
            self.cat_series(Sid::Coded(s), C_CODED0 + s as u8, k, true, true)?;
        }
        self.num_series(Sid::Sleep, C_SLEEP, true)?;
        self.cat_series(Sid::Pill, C_PILL, 2, false, true)?;
        self.set_series(Sid::Meds, C_MEDS, true)?;
        self.customs()?;
        self.entries()?;
        self.times()?;
        Ok(())
    }

    fn bump_act(&mut self, d: usize) {
        if let Some(a) = self.act.get_mut(d) {
            *a = a.saturating_add(1);
        }
    }
    fn days(&self) -> usize {
        (self.m.days as usize).clamp(1, MAXD)
    }

    /* ---------------- 4.1 header ---------------- */
    fn header(&mut self) -> R<()> {
        self.tb(C_HEADER, -1);
        let mut s = self.m.start as u64;
        self.cx.uni(MAX_START as u64 + 1, &mut s)?;
        let mut d = (self.m.days.max(1) - 1) as u64;
        self.cx.uni(MAXD as u64, &mut d)?;
        if !I::ENC {
            self.m.start = s as u32;
            self.m.days = d as u32 + 1;
        }
        if T::ON {
            self.desc.s(b"window: ");
            push_date(&mut self.desc, self.m.start as i64);
            self.desc.s(b", ");
            self.desc.u(self.m.days as u64);
            self.desc.s(b" days");
        }
        self.te(false);
        Ok(())
    }

    /// Whether the sender reduced the card to fit a size: one present decision.
    fn reduced(&mut self) -> R<()> {
        self.tb(C_HEADER, -1);
        let mut r = self.m.reduced;
        self.present(&mut r)?;
        if !I::ENC {
            self.m.reduced = r;
        }
        if T::ON {
            self.desc.s(if r { b"card reduced: values may be coarsened and series left out to fit a size" as &[u8] } else { b"card not marked as reduced" });
        }
        self.te(false);
        Ok(())
    }

    /* ---------------- 4.1b patient ---------------- */
    /// One name: front-coded text in the label model, at most 256 bytes.
    fn name(&mut self, r: &mut Sref) -> R<()> {
        self.sbuf.clear();
        if I::ENC {
            let s = self.cs.st.get(*r);
            self.sbuf.s(s);
        }
        let prev = self.last_name;
        self.text(TEXT_LABEL, prev, 256)?;
        if !I::ENC {
            if self.sbuf.over {
                return Err(malformed("a name is too long"));
            }
            let s: &[u8] = self.sbuf.as_slice();
            *r = self.cs.st.add(self.mem, s)?;
        }
        self.last_name = *r;
        Ok(())
    }
    fn patient(&mut self) -> R<()> {
        self.tb(C_PATIENT, -1);
        let mut p = self.m.patient;
        let mut on = p.on;
        self.present(&mut on)?;
        if on {
            let mut hasf = p.family.is_some();
            self.cx.flag(&mut hasf)?;
            if hasf {
                let mut r = p.family.unwrap_or_default();
                self.name(&mut r)?;
                p.family = Some(r);
            }
            let mut ng = p.ngiven as u64;
            self.cx.uni(4, &mut ng)?;
            for i in 0..(ng as usize).min(3) {
                let mut r = at(&p.given, i);
                self.name(&mut r)?;
                put(&mut p.given, i, r);
            }
            p.ngiven = ng as usize;
            let mut form = p.bform as u64;
            self.cx.uni(4, &mut form)?;
            p.bform = form as u8;
            if form >= 1 {
                let (sy, _, _) = civil_from_days(self.m.start as i64 + EPOCH2000);
                let years = (sy - 1900 + 1).max(1) as u64;
                let mut y = (p.by as u64).wrapping_sub(1900);
                self.cx.uni(years, &mut y)?;
                p.by = 1900 + y as u32;
            }
            if form >= 2 {
                let mut mo = (p.bm as u64).wrapping_sub(1);
                self.cx.uni(12, &mut mo)?;
                p.bm = mo as u32 + 1;
            }
            if form >= 3 {
                let mut da = (p.bd as u64).wrapping_sub(1);
                self.cx.uni(31, &mut da)?;
                p.bd = da as u32 + 1;
            }
            p.on = true;
            if !I::ENC {
                self.m.patient = p;
            }
        }
        if T::ON {
            if on {
                self.desc.s(b"patient:");
                if let Some(f) = p.family {
                    self.desc.s(b" family name \"");
                    let s = self.cs.st.get(f);
                    for &c in s {
                        self.desc.byte(c);
                    }
                    self.desc.s(b"\"");
                }
                if p.ngiven > 0 {
                    self.desc.s(b", ");
                    self.desc.u(p.ngiven as u64);
                    self.desc.s(b" given name(s)");
                }
                if p.bform > 0 {
                    let mut t = [0u8; 10];
                    let n = p.birth(&mut t);
                    self.desc.s(b", born ");
                    self.desc.s(t.get(..n).unwrap_or(&[]));
                }
            } else {
                self.desc.s(b"no patient identity");
            }
        }
        self.te(false);
        Ok(())
    }

    /* ---------------- 4.1c source, conditions, completeness ---------------- */
    /// A short text with no front coding (the label text model), at most `max` bytes.
    fn plain_text(&mut self, r: &mut Sref, max: usize) -> R<()> {
        self.sbuf.clear();
        if I::ENC {
            let s = self.cs.st.get(*r);
            self.sbuf.s(s);
        }
        self.text(TEXT_LABEL, Sref::default(), max)?;
        if !I::ENC {
            if self.sbuf.over {
                return Err(malformed("a text is too long"));
            }
            let s: &[u8] = self.sbuf.as_slice();
            *r = self.cs.st.add(self.mem, s)?;
        }
        Ok(())
    }
    fn desc_text(&mut self, r: Sref) {
        if T::ON {
            self.desc.byte(b'"');
            let s = self.cs.st.get(r);
            self.desc.s(trunc_utf8(s, 64));
            self.desc.byte(b'"');
        }
    }
    fn source(&mut self) -> R<()> {
        self.tb(C_SOURCE, -1);
        let mut on = self.m.src_on;
        self.present(&mut on)?;
        if on {
            let mut name = self.m.src_name;
            self.plain_text(&mut name, 256)?;
            let mut hv = self.m.src_ver.is_some();
            self.cx.flag(&mut hv)?;
            let mut ver = self.m.src_ver.unwrap_or_default();
            if hv {
                self.plain_text(&mut ver, 128)?;
            }
            if !I::ENC {
                self.m.src_on = true;
                self.m.src_name = name;
                self.m.src_ver = if hv { Some(ver) } else { None };
            }
            if T::ON {
                self.desc.s(b"source application ");
                self.desc_text(name);
                if hv {
                    self.desc.s(b", version ");
                    self.desc_text(ver);
                }
            }
        } else if T::ON {
            self.desc.s(b"no source application");
        }
        self.te(false);
        Ok(())
    }

    /// A date of some precision: its form (`optional`: none first), the year as a
    /// distance back from `ref_year`, then month and day uniformly (FORMAT.md 4.4).
    fn pdate(&mut self, fcm: &mut Cm, ctx: u32, ref_year: i64, optional: bool, k: &mut u32) -> R<()> {
        let kk = *k;
        let full = if kk == 0 {
            0
        } else if kk % 10000 == 0 {
            1
        } else if kk % 100 == 0 {
            2
        } else {
            3
        };
        let mut form = if optional { full } else { full.max(1) - 1 };
        self.cx.sym(fcm, &[0], if optional { 4 } else { 3 }, &mut form)?;
        let form = if optional { form } else { form + 1 };
        if form == 0 {
            *k = 0;
            return Ok(());
        }
        let mut back = (ref_year - (kk / 10000) as i64).max(0) as u64;
        self.ui(ctx, 14, &mut back)?;
        let y = ref_year - back as i64;
        if y < 0 {
            return Err(malformed("a date before year 0"));
        }
        let mut mo = ((kk / 100 % 100) as u64).max(1) - 1;
        let mut da = ((kk % 100) as u64).max(1) - 1;
        if form >= 2 {
            self.cx.uni(12, &mut mo)?;
        }
        if form == 3 {
            self.cx.uni(31, &mut da)?;
        }
        *k = y as u32 * 10000 + if form >= 2 { (mo as u32 + 1) * 100 } else { 0 } + if form == 3 { da as u32 + 1 } else { 0 };
        Ok(())
    }
    fn desc_pdate(&mut self, k: u32) {
        if T::ON {
            let mut t = [0u8; 10];
            let n = pdate_text(k, &mut t);
            self.desc.s(t.get(..n).unwrap_or(&[]));
        }
    }
    fn window_years(&self) -> (i64, i64) {
        let s = self.m.start as i64;
        let (sy, _, _) = civil_from_days(s + EPOCH2000);
        let (ey, _, _) = civil_from_days(s + self.days() as i64 - 1 + EPOCH2000);
        (sy, ey)
    }

    fn conditions(&mut self) -> R<()> {
        self.tb(C_CONDITIONS, -1);
        let mut n = self.m.cond.n as u64;
        self.count(IC_COND_COUNT, 16, &mut n)?;
        if n as usize > MAX_FACTS {
            return Err(malformed("more conditions than facts"));
        }
        if T::ON {
            self.desc.s(b"number of reported conditions: ");
            self.desc.u(n);
        }
        self.te(false);
        if n == 0 {
            return Ok(());
        }
        let mut stcm = self.cm(tree_nodes(3), &[1])?;
        let mut fcm = self.cm(tree_nodes(4), &[1])?;
        let tab = self.cs.cond_g;
        let (_, ey) = self.window_years();
        for i in 0..n as usize {
            self.tb(C_CONDITIONS, -1);
            let mut g = self.m.cond.get(i);
            self.concept(CK_COND, &tab, &mut g)?;
            let mut st = self.m.cond_status.get(i) as u32;
            self.cx.sym(&mut stcm, &[0], 3, &mut st)?;
            let mut k = self.m.cond_onset.get(i);
            self.pdate(&mut fcm, IC_COND_YEAR, ey, true, &mut k)?;
            if !I::ENC {
                self.m.cond.push(self.mem, g)?;
                self.m.cond_status.push(self.mem, st as u8)?;
                self.m.cond_onset.push(self.mem, k)?;
            }
            if T::ON {
                self.desc.s(b"condition ");
                self.describe_concept(g);
                if st > 0 {
                    self.desc.s(b", ");
                    self.desc.s(at(&vocab::CONDITION_STATUS, st as usize - 1));
                }
                if k != 0 {
                    self.desc.s(b", onset ");
                    self.desc_pdate(k);
                }
            }
            self.te(false);
        }
        Ok(())
    }

    fn coverage(&mut self) -> R<()> {
        self.tb(C_COVERAGE, -1);
        let mut n = self.m.cov_series.n as u64;
        self.count(IC_COV_COUNT, 16, &mut n)?;
        if n as usize > MAX_FACTS {
            return Err(malformed("more completeness statements than facts"));
        }
        if T::ON {
            self.desc.s(b"number of logging-completeness statements: ");
            self.desc.u(n);
        }
        self.te(false);
        if n == 0 {
            return Ok(());
        }
        let mut scm = self.cm(tree_nodes(NCOV + 1), &[1, NCOV + 2])?;
        let mut stcm = self.cm(tree_nodes(3), &[1, 4])?;
        let mut endcm = self.cm(1, &[1])?;
        let days = self.days() as u64;
        let (mut ps, mut pst) = (NCOV + 1, 3u32);
        let (mut prev_series, mut prev_end) = (u32::MAX, 0u64);
        for i in 0..n as usize {
            self.tb(C_COVERAGE, -1);
            let s = self.m.cov_series.get(i);
            let mut sym = if s & ESC != 0 { NCOV } else { s };
            self.cx.sym(&mut scm, &[0, ps], NCOV + 1, &mut sym)?;
            let mut g = s & !ESC;
            let series = if sym == NCOV {
                self.concept(CK_COVSER, &[], &mut g)?;
                ESC | g
            } else {
                sym
            };
            // after a statement for the same series, the start as the gap after its end
            let base = if i > 0 && series == prev_series { prev_end + 1 } else { 0 };
            let mut gap = (self.m.cov_start.get(i) as u64).wrapping_sub(base);
            self.ui(if base > 0 { IC_COV_GAP } else { IC_COV_START }, 10, &mut gap)?;
            let st = base + gap;
            if st >= days {
                return Err(malformed("completeness statement outside the window"));
            }
            let e0 = self.m.cov_end.get(i) as u64;
            let mut to_end = e0 == days - 1;
            self.cx.bit(&mut endcm, &[0], 0, &mut to_end)?;
            let mut len = e0.wrapping_sub(st);
            if !to_end {
                self.ui(IC_COV_LEN, 10, &mut len)?;
            } else {
                len = days - 1 - st;
            }
            let end = st + len;
            if end >= days {
                return Err(malformed("completeness statement outside the window"));
            }
            let mut status = self.m.cov_status.get(i) as u32;
            self.cx.sym(&mut stcm, &[0, pst], 3, &mut status)?;
            if !I::ENC {
                self.m.cov_series.push(self.mem, series)?;
                self.m.cov_start.push(self.mem, st as u16)?;
                self.m.cov_end.push(self.mem, end as u16)?;
                self.m.cov_status.push(self.mem, status as u8)?;
            }
            if T::ON {
                if sym == NCOV {
                    self.describe_concept(g);
                } else {
                    self.desc.s(at(&vocab::COVERAGE_SERIES, sym as usize));
                }
                self.desc.s(b" logged ");
                self.desc.s(at(&vocab::COVERAGE_STATUS, status as usize));
                self.desc.s(b", days ");
                self.desc.u(st);
                self.desc.s(b"\xE2\x80\x93");
                self.desc.u(end);
            }
            self.te(false);
            ps = sym;
            pst = status;
            prev_series = series;
            prev_end = end;
        }
        Ok(())
    }

    fn answers(&mut self) -> R<()> {
        self.tb(C_ANSWERS, -1);
        let mut n = self.m.ans_q.n as u64;
        self.count(IC_ANS_COUNT, 15, &mut n)?;
        if n as usize > MAX_FACTS {
            return Err(malformed("more answers than questions and days"));
        }
        if T::ON {
            self.desc.s(b"number of screening answers: ");
            self.desc.u(n);
        }
        self.te(false);
        if n == 0 {
            return Ok(());
        }
        let mut qcm = self.cm(tree_nodes(7), &[1, 8])?;
        let mut acm = self.cm(tree_nodes(vocab::MAX_ANSWERS as u32 + 1), &[1, 7])?;
        let mut samecm = self.cm(1, &[1])?;
        let days = self.days() as u64;
        let (mut prevd, mut prevq) = (0u64, 0u32);
        for i in 0..n as usize {
            let mut day = self.m.ans_day.get(i) as u64;
            self.tb(C_ANSWERS, -1);
            self.event_day(&mut samecm, i == 0, prevd, days, &mut day)?;
            let qctx = if i > 0 && day == prevd { prevq + 1 } else { 0 };
            let mut q = self.m.ans_q.get(i) as u32;
            self.cx.sym(&mut qcm, &[0, qctx], 7, &mut q)?;
            let qq = vocab::QUESTIONS.get(q as usize).unwrap_or(&vocab::QUESTIONS[0]);
            let na = qq.answers.len() as u32;
            let mut v = self.m.ans_val.get(i);
            if na > 0 {
                let mut sy = if v & ESC != 0 { na } else { v.max(1) - 1 };
                self.cx.sym(&mut acm, &[0, q], na + 1, &mut sy)?;
                if sy == na {
                    let mut g = v & !ESC;
                    self.concept(CK_ANSWER, &[], &mut g)?;
                    v = ESC | g;
                } else {
                    v = sy + 1;
                }
            } else {
                let mut x = v as u64;
                self.cx.uni((qq.range.1 - qq.range.0 + 1) as u64, &mut x)?;
                v = x as u32;
            }
            if !I::ENC {
                self.m.ans_day.push(self.mem, day as u16)?;
                self.m.ans_q.push(self.mem, q as u8)?;
                self.m.ans_val.push(self.mem, v)?;
                self.m.ans_tm.push(self.mem, TNONE)?;
            }
            if T::ON {
                self.desc.s(b"day ");
                self.desc.u(day);
                self.desc.s(b" answer: ");
                self.desc.s(qq.name);
                self.desc.s(b" = ");
                if na == 0 {
                    self.desc.u(v as u64);
                    self.desc.byte(b' ');
                    self.desc.s(qq.unit);
                } else if v & ESC != 0 {
                    self.describe_concept(v & !ESC);
                } else {
                    self.desc.s(qq.answers.get(v as usize - 1).map(|a| a.0).unwrap_or(b""));
                }
            }
            self.te(false);
            prevd = day;
            prevq = q;
        }
        Ok(())
    }

    /* ---------------- 4.2 concepts ---------------- */
    fn is_seen(&self, g: u32) -> bool {
        at(self.seen_pos, g as usize) != 0
    }
    fn mark_seen(&mut self, g: u32) {
        if !self.is_seen(g) && self.nseen < MAX_CONCEPTS {
            put(self.seen, self.nseen, g);
            self.nseen += 1;
            put(self.seen_pos, g as usize, self.nseen as u32);
        }
    }

    /// A concept reference: an entry of `table`, a concept already seen on this
    /// card, a built-in concept not yet seen, or a new concept spelled out.
    fn concept(&mut self, ck: u32, table: &[u32], g: &mut u32) -> R<()> {
        let mut choice = 3u32;
        let mut idx = 0u64;
        if I::ENC {
            if let Some(i) = table.iter().position(|&x| x == *g) {
                choice = 0;
                idx = i as u64;
            } else if self.is_seen(*g) {
                choice = 1;
                idx = (at(self.seen_pos, *g as usize) - 1) as u64;
            } else if (*g as usize) < self.cs.nbuiltin {
                choice = 2;
                idx = *g as u64;
            }
        }
        let has_table = !table.is_empty();
        let mut sym = if has_table { choice } else { choice.saturating_sub(1) };
        self.cx.sym(&mut self.cref, &[0, ck], if has_table { 4 } else { 3 }, &mut sym)?;
        if !I::ENC {
            choice = if has_table { sym } else { sym + 1 };
        }
        match choice {
            0 => {
                self.cx.uni(table.len() as u64, &mut idx)?;
                if !I::ENC {
                    *g = at(table, idx as usize);
                }
            }
            1 => {
                self.cx.uni(self.nseen as u64, &mut idx)?;
                if !I::ENC {
                    *g = at(self.seen, idx as usize);
                    if table.contains(g) {
                        return Err(malformed("non-canonical concept reference"));
                    }
                }
            }
            2 => {
                self.cx.uni(self.cs.nbuiltin as u64, &mut idx)?;
                if !I::ENC {
                    *g = idx as u32;
                    if table.contains(g) || self.is_seen(*g) {
                        return Err(malformed("non-canonical concept reference"));
                    }
                }
            }
            _ => self.spell(ck, g)?,
        }
        self.mark_seen(*g);
        Ok(())
    }

    fn spell(&mut self, ck: u32, g: &mut u32) -> R<()> {
        self.tb(C_DECL, -1);
        let nwk = vocab::WELL_KNOWN.len() as u32;
        let mut sys = if I::ENC { self.cs.sys_of(*g) as u32 } else { 0 };
        let mut ch = if sys == 0 {
            0
        } else if sys < nwk {
            1
        } else if at(self.card_sys_pos, sys as usize) != 0 {
            2
        } else {
            3
        };
        self.cx.sym(&mut self.sysch, &[0, ck], 4, &mut ch)?;
        match ch {
            0 => sys = 0,
            1 => {
                let mut w = sys.wrapping_sub(1);
                self.cx.sym(&mut self.wk, &[0], nwk - 1, &mut w)?;
                sys = (w + 1).min(nwk - 1);
            }
            2 => {
                let mut i = (at(self.card_sys_pos, sys as usize) as u64).wrapping_sub(1);
                self.cx.uni(self.ncard_sys as u64, &mut i)?;
                if !I::ENC {
                    sys = at(self.card_sys, i as usize) as u32;
                }
            }
            _ => sys = self.new_system(sys as u16)? as u32,
        }
        let sys16 = sys as u16;
        // the code, into sbuf
        self.sbuf.clear();
        if I::ENC {
            let c = self.cs.code_of(*g);
            self.sbuf.s(c);
        }
        let textual = if sys == 0 { self.snomed()? } else { self.other_code(sys16)? };
        if !I::ENC {
            if self.sbuf.over {
                return Err(malformed("a code is too long"));
            }
            let code: &[u8] = self.sbuf.as_slice();
            let (gg, fresh) = self.cs.intern(self.mem, sys16, code)?;
            if !fresh {
                return Err(malformed("non-canonical: a known concept spelled out again"));
            }
            *g = gg;
        }
        if textual {
            put(self.last_text, sys as usize, pack(self.cs.code_ref(*g)));
        }
        // label, for concepts outside the well-known systems
        if !Concepts::is_well_known(sys16) {
            let mut has = I::ENC && self.cs.label_of(*g).is_some();
            self.cx.bit(&mut self.haslabel, &[0, ck], 0, &mut has)?;
            if has {
                self.sbuf.clear();
                if I::ENC {
                    let l = self.cs.label_of(*g).unwrap_or(&[]);
                    self.sbuf.s(l);
                }
                let prev = self.last_label;
                self.text(TEXT_LABEL, prev, 800)?;
                if !I::ENC {
                    if self.sbuf.over {
                        return Err(malformed("a label is too long"));
                    }
                    let s: &[u8] = self.sbuf.as_slice();
                    self.cs.set_label(self.mem, *g, s)?;
                }
                self.last_label = self.cs.label_ref(*g);
            }
        }
        if T::ON {
            self.desc.s(b"new concept ");
            self.describe_concept(*g);
        }
        self.te(false);
        Ok(())
    }

    fn new_system(&mut self, sys: u16) -> R<u16> {
        self.sbuf.clear();
        if I::ENC {
            let u = self.cs.system_uri(sys);
            self.sbuf.s(u);
        }
        let prev = self.last_uri;
        self.text(TEXT_URI, prev, 255)?;
        let sys = if I::ENC {
            sys
        } else {
            let uri: &[u8] = self.sbuf.as_slice();
            if self.sbuf.over || uri.contains(&b'|') || self.cs.find_system(uri).is_some() {
                return Err(malformed("non-canonical or invalid code system declaration"));
            }
            self.cs.system(self.mem, uri)?
        };
        if self.ncard_sys >= MAX_SYSTEMS {
            return Err(limit("more code systems than concepts"));
        }
        put(self.card_sys, self.ncard_sys, sys);
        self.ncard_sys += 1;
        put(self.card_sys_pos, sys as usize, self.ncard_sys as u16);
        self.last_uri = self.cs.sys_ref(sys);
        Ok(sys)
    }

    /// SNOMED CT id: partition flag, item identifier (check digit implied).
    fn snomed(&mut self) -> R<bool> {
        let (mut item, mut part) = (0u64, false);
        if I::ENC {
            let s = self.sbuf.as_slice();
            let n = s.len();
            for &c in s.get(..n.saturating_sub(3)).unwrap_or(&[]) {
                item = item * 10 + (c - b'0') as u64;
            }
            part = at(s, n.saturating_sub(3)) == b'1';
        }
        self.cx.bit(&mut self.part, &[0], 0, &mut part)?;
        let mut v = item.wrapping_sub(100);
        self.ui(IC_SNOMED, 50, &mut v)?;
        if !I::ENC {
            let item = v.wrapping_add(100);
            if !(100..1_000_000_000_000_000).contains(&item) {
                return Err(malformed("bad SNOMED CT id"));
            }
            self.sbuf.clear();
            self.sbuf.u(item);
            self.sbuf.s(if part { b"10" } else { b"00" });
            let dg = verhoeff_digit(self.sbuf.as_slice());
            self.sbuf.byte(b'0' + dg);
        }
        Ok(false)
    }

    /// Any other code: a number, digits-check digit, or text. Returns true for text.
    fn other_code(&mut self, sys: u16) -> R<bool> {
        let mut kind = 2u32;
        let (mut num, mut chk) = (0u64, 0u8);
        if I::ENC {
            let s = self.sbuf.as_slice();
            let numeric = !s.is_empty() && s.len() <= 18 && is_digits(s) && (s.len() == 1 || at(s, 0) != b'0');
            let dash = s.len() >= 3
                && s.len() <= 17
                && at(s, s.len() - 2) == b'-'
                && at(s, s.len() - 1).is_ascii_digit()
                && is_digits(s.get(..s.len() - 2).unwrap_or(&[]))
                && at(s, 0) != b'0';
            if numeric {
                kind = 0;
                for &c in s {
                    num = num * 10 + (c - b'0') as u64;
                }
            } else if dash {
                kind = 1;
                for &c in s.get(..s.len() - 2).unwrap_or(&[]) {
                    num = num * 10 + (c - b'0') as u64;
                }
                chk = at(s, s.len() - 1) - b'0';
            }
        }
        let sclass = match sys {
            1 => 0,
            2 => 1,
            _ if Concepts::is_well_known(sys) => 2,
            _ => 3,
        };
        self.cx.sym(&mut self.kind, &[0, sclass], 3, &mut kind)?;
        match kind {
            0 => {
                self.ui(IC_NUM, 60, &mut num)?;
                if !I::ENC {
                    if num >= 1_000_000_000_000_000_000 {
                        return Err(malformed("bad numeric code"));
                    }
                    self.sbuf.clear();
                    self.sbuf.u(num);
                }
                Ok(false)
            }
            1 => {
                let mut v = num.wrapping_sub(1);
                self.ui(IC_DASH, 50, &mut v)?;
                let digits = v.wrapping_add(1);
                if !I::ENC && digits >= 1_000_000_000_000_000 {
                    return Err(malformed("bad code"));
                }
                self.pbuf.clear();
                self.pbuf.u(digits);
                let l = luhn_digit(self.pbuf.as_slice());
                let mut is_l = chk == l;
                self.cx.bit(&mut self.luhn, &[0], 0, &mut is_l)?;
                if !is_l {
                    let mut i = ((chk as u64 + 10 - l as u64 - 1) % 10).min(8);
                    self.cx.uni(9, &mut i)?;
                    chk = ((l as u64 + 1 + i) % 10) as u8;
                } else {
                    chk = l;
                }
                if !I::ENC {
                    self.sbuf.clear();
                    self.sbuf.u(digits);
                    self.sbuf.byte(b'-');
                    self.sbuf.byte(b'0' + chk);
                }
                Ok(false)
            }
            _ => {
                let prev = unpack(at(self.last_text, sys as usize));
                self.text(TEXT_CODE, prev, 512)?;
                Ok(true)
            }
        }
    }

    /// Text: common-prefix length with `prev`, then bytes with end flags (FORMAT.md 4.3).
    /// Encoder: string in sbuf. Decoder: result in sbuf.
    fn text(&mut self, fam: usize, prev: Sref, maxlen: usize) -> R<()> {
        if !self.text.get(fam).map(|t| t.on).unwrap_or(true) {
            let end = self.cm(1, &[1, 9, 72])?;
            let byte = self.cm(512, &[1, 9, 256])?;
            if let Some(t) = self.text.get_mut(fam) {
                t.on = true;
                t.end = Some(end);
                t.byte = Some(byte);
            }
        }
        self.pbuf.clear();
        let p = self.cs.st.get(prev);
        self.pbuf.s(p);
        let plen = self.pbuf.n;
        let mut pos = 0usize;
        if plen > 0 {
            let mut lcp = 0u64;
            if I::ENC {
                let a = self.sbuf.as_slice();
                let b = self.pbuf.as_slice();
                lcp = a.iter().zip(b.iter()).take_while(|(x, y)| x == y).count() as u64;
            }
            self.ui(IC_LCP, 11, &mut lcp)?;
            self.cx.charge(lcp)?;
            if !I::ENC {
                if lcp as usize > plen || lcp as usize > maxlen {
                    return Err(malformed("bad text prefix"));
                }
                self.sbuf.clear();
                for i in 0..lcp as usize {
                    let c = at(self.pbuf.b, i);
                    self.sbuf.byte(c);
                }
            }
            pos = lcp as usize;
        } else if !I::ENC {
            self.sbuf.clear();
        }
        let enc_len = if I::ENC { self.sbuf.n } else { 0 };
        let Some(t) = self.text.get_mut(fam) else { return Err(malformed("text model")) };
        let (Some(endm), Some(bytem)) = (t.end.as_mut(), t.byte.as_mut()) else { return Err(malformed("text model")) };
        loop {
            if pos >= maxlen {
                break;
            }
            let prevc = if pos == 0 { None } else { Some(at(self.sbuf.b, pos - 1)) };
            let cl = cclass(prevc);
            let mut end = I::ENC && pos >= enc_len;
            self.cx.bit(endm, &[0, cl, cl * 8 + len_bucket(pos)], 0, &mut end)?;
            if end {
                break;
            }
            let mut b = if I::ENC { at(self.sbuf.b, pos) as u32 } else { 0 };
            self.cx.byte_sym(bytem, &[0, cl, prevc.unwrap_or(0) as u32], &mut b)?;
            if !I::ENC {
                self.sbuf.byte(b as u8);
            }
            pos += 1;
        }
        Ok(())
    }

    /* ---------------- 4.4 intervals and procedures ---------------- */
    fn intervals(&mut self) -> R<()> {
        self.tb(C_INTERVALS, -1);
        let mut n = self.m.niv as u64;
        self.count(IC_IV_COUNT, 9, &mut n)?;
        if n as usize > MAX_IV {
            return Err(malformed("more than 256 intervals"));
        }
        if T::ON {
            self.desc.s(b"number of intervals: ");
            self.desc.u(n);
        }
        self.te(false);
        let mut kcm = self.cm(tree_nodes(16), &[1, 17])?;
        let mut endcm = self.cm(1, &[1])?;
        let days = self.days() as u64;
        let (mut prev_start, mut prev_kind) = (0u64, 16u32);
        for i in 0..n as usize {
            self.tb(C_INTERVALS, -1);
            let mut delta = (at(self.m.iv_start, i) as u64).wrapping_sub(prev_start);
            self.ui(IC_IV_START, 10, &mut delta)?;
            let start = prev_start + delta;
            if start >= days {
                return Err(malformed("interval outside the window"));
            }
            let mut kind = at(self.m.iv_kind, i) as u32;
            self.cx.sym(&mut kcm, &[0, prev_kind], 16, &mut kind)?;
            let (mut code, mut value) = (at(self.m.iv_code, i), at(self.m.iv_val, i));
            if kind == IV_CUSTOM as u32 {
                self.concept(CK_IV, &[], &mut code)?;
                self.concept(CK_IV, &[], &mut value)?;
            } else {
                code = at(&self.cs.iv_code_g, kind as usize);
                value = at(&self.cs.iv_val_g, kind as usize);
            }
            let mut to_end = at(self.m.iv_end, i) as u64 == days - 1;
            self.cx.bit(&mut endcm, &[0], 0, &mut to_end)?;
            let mut len = (at(self.m.iv_end, i) as u64).wrapping_sub(start);
            if !to_end {
                self.ui(IC_IV_LEN, 10, &mut len)?;
            } else {
                len = days - 1 - start;
            }
            let end = start + len;
            if end >= days {
                return Err(malformed("interval outside the window"));
            }
            if !I::ENC {
                put(self.m.iv_start, i, start as u16);
                put(self.m.iv_end, i, end as u16);
                put(self.m.iv_kind, i, kind as u8);
                put(self.m.iv_code, i, code);
                put(self.m.iv_val, i, value);
                self.m.niv = i + 1;
            }
            if T::ON {
                self.desc.s(b"interval ");
                if kind < 15 {
                    self.desc.s(at(&vocab::INTERVAL_KIND, kind as usize));
                } else {
                    self.describe_concept(code);
                    self.desc.s(b" = ");
                    self.describe_concept(value);
                }
                self.desc.s(b", days ");
                self.desc.u(start);
                self.desc.s(b"\xE2\x80\x93");
                self.desc.u(end);
            }
            self.te(false);
            prev_start = start;
            prev_kind = kind;
        }
        Ok(())
    }

    /// Procedures: those before the window (dates of any precision), then those in it (days).
    fn procedures(&mut self) -> R<()> {
        let start = self.m.start as i64;
        let sk = day_key(start);
        let np = self.m.npr.min(MAX_PR);
        let mut a = if I::ENC { (0..np).take_while(|&i| at(self.m.pr_date, i) < sk).count() as u64 } else { 0 };
        let mut b = np as u64 - a.min(np as u64);
        self.tb(C_PROCEDURES, -1);
        self.count(IC_PR_PRIOR, 10, &mut a)?;
        self.count(IC_PR_COUNT, 10, &mut b)?;
        if (a + b) as usize > MAX_PR {
            return Err(malformed("more than 512 procedures"));
        }
        if T::ON {
            self.desc.s(b"number of procedures: ");
            self.desc.u(a);
            self.desc.s(b" before the window, ");
            self.desc.u(b);
            self.desc.s(b" in it");
        }
        self.te(false);
        if a + b == 0 {
            return Ok(());
        }
        let mut kcm = self.cm(tree_nodes(PR_CUSTOM as u32 + 1), &[1])?;
        let mut fcm = self.cm(tree_nodes(3), &[1])?;
        let mut samecm = self.cm(1, &[1])?;
        let (sy, _) = self.window_years();
        let days = self.days() as u64;
        let mut prev = 0u64;
        for i in 0..(a + b) as usize {
            self.tb(C_PROCEDURES, -1);
            let prior = (i as u64) < a;
            let mut k = at(self.m.pr_date, i);
            if prior {
                self.pdate(&mut fcm, IC_PR_YEAR, sy, false, &mut k)?;
            } else {
                let mut day = if I::ENC { (pdate_first(k) - start).max(0) as u64 } else { 0 };
                self.event_day(&mut samecm, i as u64 == a, prev, days, &mut day)?;
                prev = day;
                k = day_key(start + day as i64);
            }
            let mut kind = at(self.m.pr_kind, i) as u32;
            self.cx.sym(&mut kcm, &[0], PR_CUSTOM as u32 + 1, &mut kind)?;
            let mut code = at(self.m.pr_code, i);
            if kind == PR_CUSTOM as u32 {
                self.concept(CK_PROC, &[], &mut code)?;
            } else {
                code = at(&self.cs.proc_g, kind as usize);
            }
            if !I::ENC {
                put(self.m.pr_date, i, k);
                put(self.m.pr_kind, i, kind as u8);
                put(self.m.pr_code, i, code);
                self.m.npr = i + 1;
            }
            if T::ON {
                self.desc_pdate(k);
                self.desc.s(if prior { b" (before the window) procedure: " as &[u8] } else { b" procedure: " });
                if kind < PR_CUSTOM as u32 {
                    self.desc.s(at(&vocab::PROCEDURE, kind as usize));
                } else {
                    self.describe_concept(code);
                }
            }
            self.te(false);
        }
        Ok(())
    }

    /* ---------------- 4.5 bleeding and the cycle ---------------- */
    fn predict(&self, lens: &[i64]) -> i64 {
        let n = lens.len();
        let last = |k: usize| at(lens, n - k);
        match (n, self.cx.p.pred) {
            (0, _) => -1,
            (_, 0) | (1, _) => last(1),
            (2, _) => (last(1) + last(2) + 1) / 2,
            (_, 1) => (last(1) + last(2) + last(3) + 1) / 3,
            _ => {
                let (a, b, c) = (last(1), last(2), last(3));
                a.max(b).min(a.min(b).max(c))
            }
        }
    }

    fn bleeding(&mut self) -> R<()> {
        let n = self.days();
        let g = self.cx.p.gap.clamp(1, 60) as usize;
        // onsets (encoder: derived from the values)
        let mut onsets = [0u16; MAXD];
        let mut non = 0usize;
        if I::ENC {
            let mut last_bleed: Option<usize> = None;
            for d in 0..n {
                let v = at(self.m.bleeding, d);
                if is_bleed(v) {
                    if last_bleed.map(|b| d - b > g).unwrap_or(true) {
                        put(&mut onsets, non, d as u16);
                        non += 1;
                    }
                    last_bleed = Some(d);
                }
            }
        }
        let mut flag = self.cm(1, &[1, 4])?;
        let mut lens = [0i64; MAXD];
        let mut nl = 0usize;
        // first onset
        self.tb(C_BLEEDING, -1);
        let mut any = non > 0;
        self.cx.bit(&mut flag, &[0, 0], 0, &mut any)?;
        let mut count = 0usize;
        if any {
            let mut o = at(&onsets, 0) as u64;
            self.ui(IC_ONSET0, 10, &mut o)?;
            if o as usize >= n {
                return Err(malformed("period onset outside the window"));
            }
            put(&mut onsets, 0, o as u16);
            count = 1;
            if T::ON {
                self.desc.s(b"first period starts on day ");
                self.desc.u(o);
            }
        } else if T::ON {
            self.desc.s(b"no period onset in the window");
        }
        self.te(false);
        while any {
            self.tb(C_BLEEDING, -1);
            let prev = at(&onsets, count - 1) as i64;
            let p = self.predict(lens.get(..nl).unwrap_or(&[]));
            let ctxv = if p < 0 { 1 } else if prev + p < n as i64 { 2 } else { 3 };
            let mut another = count < non;
            self.cx.bit(&mut flag, &[0, ctxv], 0, &mut another)?;
            if !another {
                if T::ON {
                    self.desc.s(b"no further period onset in the window");
                    if p > 0 {
                        self.desc.s(b" (next predicted for day ");
                        self.desc.i(prev + p);
                        self.desc.s(b")");
                    }
                }
                self.te(false);
                break;
            }
            let mut len = (at(&onsets, count) as i64) - prev;
            if p < 0 {
                let mut v = (len - g as i64 - 1) as u64;
                self.ui(IC_LEN0, 10, &mut v)?;
                len = v as i64 + g as i64 + 1;
            } else {
                let mut r = len - p;
                self.si(IC_RESID0 + nl.min(3) as u32, 12, &mut r)?;
                len = p + r;
            }
            if len <= g as i64 || prev + len >= n as i64 {
                return Err(malformed("bad cycle length"));
            }
            put(&mut onsets, count, (prev + len) as u16);
            count += 1;
            if nl < MAXD {
                put(&mut lens, nl, len);
                nl += 1;
            }
            if T::ON {
                self.desc.s(b"cycle ");
                self.desc.u(count as u64 - 1);
                self.desc.s(b" length: ");
                self.desc.i(len);
                self.desc.s(b" days");
                if p >= 0 {
                    self.desc.s(b", predicted ");
                    self.desc.i(p);
                }
            }
            self.te(false);
        }
        self.non = count;
        self.on = onsets;
        self.pred_last = self.predict(lens.get(..nl).unwrap_or(&[]));

        // daily values
        let mut rec = self.cm(1, &[1, 4, 8])?;
        let mut onv = self.cm(tree_nodes(4), &[1, 5])?;
        let mut epv: Mix<6> = Mix::new(self.mem, self.cx.plain, tree_nodes(7), [1, 8, 56, 9, 63, 504])?;
        let mut outv = self.cm(tree_nodes(3), &[1, 4])?;
        let (mut prev, mut prev2) = (false, false);
        let mut last_bleed: Option<usize> = None;
        let mut k_on = 0usize; // next onset index
        let mut cur_on: Option<usize> = None;
        let mut prev_on: Option<usize> = None;
        let mut prev_out = 0u32;
        for d in 0..n {
            self.tb(C_BLEEDING, d as i32);
            let is_onset = k_on < self.non && at(&self.on, k_on) as usize == d;
            let in_ep = last_bleed.map(|b| d - b <= g).unwrap_or(false);
            let mut v = at(self.m.bleeding, d);
            if is_onset {
                prev_on = cur_on;
                cur_on = Some(d);
                k_on += 1;
                let pov = prev_on.map(|o| match at(self.m.bleeding, o) {
                    3 => 1,
                    5 => 2,
                    6 => 3,
                    7 => 4,
                    _ => 0,
                });
                let mut s = match v {
                    5 => 1,
                    6 => 2,
                    7 => 3,
                    _ => 0,
                };
                self.cx.sym(&mut onv, &[0, pov.unwrap_or(0)], 4, &mut s)?;
                v = [3u8, 5, 6, 7][s as usize & 3];
                if T::ON {
                    self.desc.s(b"day ");
                    self.desc.u(d as u64);
                    self.desc.s(b" bleeding (period starts): ");
                    self.desc.s(at(&vocab::BLEEDING, v as usize - 1));
                    if let Some(o) = prev_on {
                        self.desc.s(b"; previous period started ");
                        self.desc.s(at(&vocab::BLEEDING, (at(self.m.bleeding, o) as usize).max(1) - 1));
                    }
                }
            } else {
                let mut r = v != 0;
                let tctx = (prev as u32) * 2 + prev2 as u32;
                self.cx.bit(&mut rec, &[0, tctx, tctx * 2 + in_ep as u32], 0, &mut r)?;
                if !r {
                    v = 0;
                    if T::ON {
                        self.desc.s(b"bleeding not recorded");
                    }
                } else if in_ep {
                    let k = cur_on.map(|o| d - o).unwrap_or(1);
                    let kb = (k.clamp(1, 7) - 1) as u32;
                    let pd = if d > 0 { at(self.m.bleeding, d - 1) as u32 } else { 0 };
                    let same = match (prev_on, cur_on) {
                        (Some(po), Some(co)) if po + k < co => at(self.m.bleeding, po + k) as u32,
                        _ => 8,
                    };
                    let mut s = (v as u32).saturating_sub(1);
                    let ec = [0, pd, pd * 7 + kb, same, same * 7 + kb, (pd * 7 + kb) * 9 + same];
                    self.cx.msym::<6, EP_PAR, EP_CAND, 4>(&mut epv, &ec, 7, &mut s)?;
                    v = s as u8 + 1;
                    if T::ON {
                        self.desc.s(b"day ");
                        self.desc.u(d as u64);
                        self.desc.s(b" bleeding: ");
                        self.desc.s(at(&vocab::BLEEDING, v as usize - 1));
                        self.desc.s(b" (period day ");
                        self.desc.u(k as u64 + 1);
                        if pd > 0 {
                            self.desc.s(b", yesterday ");
                            self.desc.s(at(&vocab::BLEEDING, pd as usize - 1));
                        }
                        if same > 0 && same < 8 {
                            self.desc.s(if same == v as u32 { b", same as previous period's day " as &[u8] } else { b", previous period's day " });
                            self.desc.u(k as u64 + 1);
                            if same != v as u32 {
                                self.desc.s(b": ");
                                self.desc.s(at(&vocab::BLEEDING, same as usize - 1));
                            }
                        }
                        self.desc.s(b")");
                    }
                } else {
                    let mut s = match v {
                        2 => 1,
                        4 => 2,
                        _ => 0,
                    };
                    if I::ENC && is_bleed(v) {
                        return Err(malformed("internal: bleeding outside an episode"));
                    }
                    self.cx.sym(&mut outv, &[0, prev_out], 3, &mut s)?;
                    v = [1u8, 2, 4, 1][s as usize & 3];
                    prev_out = s + 1;
                    if T::ON {
                        self.desc.s(b"day ");
                        self.desc.u(d as u64);
                        self.desc.s(b" bleeding: ");
                        self.desc.s(at(&vocab::BLEEDING, v as usize - 1));
                    }
                }
            }
            if !I::ENC {
                put(self.m.bleeding, d, v);
            }
            if is_bleed(v) {
                last_bleed = Some(d);
            }
            let r = v != 0;
            if r {
                self.bump_act(d);
            }
            self.te(!r);
            prev2 = prev;
            prev = r;
        }
        // episode ends: the last bleed day before the next onset
        for k in 0..self.non {
            let o = at(&self.on, k) as usize;
            let next = if k + 1 < self.non { at(&self.on, k + 1) as usize } else { n };
            let mut e = o;
            for d in o..next.min(n) {
                if is_bleed(at(self.m.bleeding, d)) {
                    e = d;
                }
            }
            put(&mut self.ep_end, k, e as u16);
        }
        Ok(())
    }

    /// Phase buckets (FORMAT.md 4.6).
    fn features(&mut self) {
        let n = self.days();
        let mut e: Option<usize> = None; // current episode index
        for d in 0..n {
            while (e.map(|x| x + 1).unwrap_or(0)) < self.non && at(&self.on, e.map(|x| x + 1).unwrap_or(0)) as usize <= d {
                e = Some(e.map(|x| x + 1).unwrap_or(0));
            }
            let ph: u8 = match e {
                Some(k) if d <= at(&self.ep_end, k) as usize => (d - at(&self.on, k) as usize).min(3) as u8,
                _ => {
                    let next = e.map(|x| x + 1).unwrap_or(0);
                    let t: Option<i64> = if next < self.non {
                        Some(at(&self.on, next) as i64 - d as i64)
                    } else if let (Some(k), true) = (e, self.pred_last > 0) {
                        Some(at(&self.on, k) as i64 + self.pred_last - d as i64)
                    } else {
                        None
                    };
                    match t {
                        None => 10,
                        Some(t) if t <= 0 => 9,
                        Some(1..=3) => 4,
                        Some(4..=7) => 5,
                        Some(8..=12) => 6,
                        Some(13..=16) => 7,
                        Some(_) => 8,
                    }
                }
            };
            let cl = match ph {
                4..=6 => 1,
                9 => 2,
                10 => 3,
                _ => 0,
            };
            let ph = match self.cx.p.phases {
                0 => ph,
                1 => match ph {
                    0..=3 => 0,
                    4..=6 => 1,
                    10 => 3,
                    _ => 2,
                },
                _ => 0,
            };
            put(&mut self.phase, d, ph);
            put(&mut self.cls, d, if self.cx.p.phases >= 2 { 3 } else { cl });
        }
    }
    fn phase_name(&mut self, d: usize) {
        if !T::ON {
            return;
        }
        let ph = at(&self.phase, d);
        let s: &[u8] = if self.cx.p.phases != 0 {
            b"phase"
        } else {
            match ph {
                0 => b"period day 1",
                1 => b"period day 2",
                2 => b"period day 3",
                3 => b"period day 4+",
                4 => b"1-3 days before a period",
                5 => b"4-7 days before a period",
                6 => b"8-12 days before a period",
                7 => b"13-16 days before a period (around ovulation)",
                8 => b"17+ days before a period",
                9 => b"period overdue",
                _ => b"no cycle information",
            }
        };
        self.desc.s(s);
    }

    /* ---------------- 4.7 per-day series ---------------- */
    /// Adherence ("recorded today?") mixture: four candidate context sets (FORMAT.md 4.7).
    fn rec_mix(&mut self) -> R<RecMix> {
        self.rec_mix_k(3)
    }
    /// `k`: number of values of the day's second context (activity, or for measured
    /// volume the day's bleeding state).
    fn rec_mix_k(&mut self, k: u32) -> R<RecMix> {
        let nph = self.nph;
        Mix::new(self.mem, self.cx.plain, 1, [1, 2, 2 * k, 2 * nph, 4, 4 * k, 4 * k * nph])
    }
    fn rec_ctx(&self, prev: bool, prev2: bool, d: usize) -> [u32; 7] {
        self.rec_ctx_a(prev, prev2, d, at(&self.act, d).min(2) as u32, 3)
    }
    fn rec_ctx_a(&self, prev: bool, prev2: bool, d: usize, a: u32, k: u32) -> [u32; 7] {
        let (p, p2) = (prev as u32, prev2 as u32);
        let ph = at(&self.phase, d) as u32;
        let l1 = p * 2 + p2;
        let nph = self.nph;
        [0, p, p * k + a, p * nph + ph, l1, l1 * k + a, (l1 * k + a) * nph + ph]
    }

    fn used_flag(&mut self, cat: u8, used: &mut bool) -> R<()> {
        self.tb(cat, -1);
        self.cx.bit(&mut self.used, &[0], 0, used)?;
        if T::ON {
            self.desc.s(at(&CAT_NAMES, cat as usize));
            self.desc.s(if *used { b": series used" as &[u8] } else { b": series not used (nothing recorded all year)" });
        }
        self.te(false);
        Ok(())
    }

    /// Categorical value: 0 = not recorded, else symbol + 1 (escape = k + 1).
    fn cat_get(&self, sid: Sid, d: usize, k: u32) -> (u32, u32) {
        match sid {
            Sid::Pain => (at(self.m.pain, d) as u32, 0),
            Sid::Pill => (at(self.m.pill, d) as u32, 0),
            Sid::Coded(s) => {
                let v = self.m.coded.get(s).map(|x| at(x, d)).unwrap_or(0);
                if v & ESC != 0 {
                    (k + 1, v & !ESC)
                } else {
                    (v, 0)
                }
            }
            Sid::Custom(ci) => (match self.m.custom.get(ci).map(|c| at(c.v, d)) { Some(v @ (1 | 2)) => v as u32, _ => 0 }, 0),
            _ => (0, 0),
        }
    }
    fn cat_set(&mut self, sid: Sid, d: usize, v: u32, esc: u32, k: u32) {
        match sid {
            Sid::Pain => put(self.m.pain, d, v as u8),
            Sid::Pill => put(self.m.pill, d, v as u8),
            Sid::Coded(s) => {
                if let Some(x) = self.m.coded.get_mut(s) {
                    put(x, d, if v == k + 1 { ESC | esc } else { v });
                }
            }
            Sid::Custom(ci) => {
                if let Some(c) = self.m.custom.get_mut(ci) {
                    put(c.v, d, v as i64);
                }
            }
            _ => {}
        }
    }
    fn cat_name(&mut self, sid: Sid, v: u32, esc: u32) {
        if !T::ON {
            return;
        }
        match sid {
            Sid::Pain => self.desc.u(v as u64 - 1),
            Sid::Pill => self.desc.s(at(&vocab::PILL_LOG, v as usize - 1)),
            Sid::Coded(s) => {
                let lv = vocab::coded_levels(s);
                if (v as usize) <= lv.len() {
                    self.desc.s(at(lv, v as usize - 1));
                } else {
                    self.describe_concept(esc);
                }
            }
            _ => self.desc.s(if v == 2 { b"true" as &[u8] } else { b"false" }),
        }
    }

    fn cat_series(&mut self, sid: Sid, cat: u8, k: u32, esc: bool, with_used: bool) -> R<()> {
        let n = self.days();
        let kk = k + esc as u32;
        if with_used {
            let mut used = I::ENC && (0..n).any(|d| self.cat_get(sid, d, k).0 != 0);
            self.used_flag(cat, &mut used)?;
            if !used {
                return Ok(());
            }
        }
        let nph = self.nph;
        let mut rec = self.rec_mix()?;
        let mut val: Mix<4> = Mix::new(self.mem, self.cx.plain, tree_nodes(kk), [1, kk + 1, nph, (kk + 1) * nph])?;
        let mut escnew = self.cm(1, &[1])?;
        let mut escl = [0u32; MAXD];
        let mut nesc = 0usize;
        let (mut prev, mut prev2, mut pv) = (false, false, 0u32);
        for d in 0..n {
            self.tb(cat, d as i32);
            let (cur, mut eg) = if I::ENC { self.cat_get(sid, d, k) } else { (0, 0) };
            let mut r = cur != 0;
            let c = self.rec_ctx(prev, prev2, d);
            self.cx.mbit::<7, REC_PAR, REC_CAND, 4>(&mut rec, &c, 0, &mut r)?;
            let mut v = 0u32;
            if r {
                let mut s = cur.saturating_sub(1);
                let ph = at(&self.phase, d) as u32;
                let vc = [0, pv, ph, pv * nph + ph];
                self.cx.msym::<4, VAL_PAR, VAL_CAND, 4>(&mut val, &vc, kk, &mut s)?;
                v = s + 1;
                if esc && s == k {
                    // an escape value: one seen before in this series, or a new concept
                    let known = escl.get(..nesc).and_then(|l| l.iter().position(|&x| x == eg));
                    let mut new = known.is_none();
                    if nesc > 0 {
                        self.cx.bit(&mut escnew, &[0], 0, &mut new)?;
                    } else if !I::ENC {
                        new = true;
                    }
                    if !new {
                        let mut i = known.unwrap_or(0) as u64;
                        self.cx.uni(nesc as u64, &mut i)?;
                        eg = at(&escl, i as usize);
                    } else {
                        self.concept(CK_ESCAPE, &[], &mut eg)?;
                        if nesc < MAXD {
                            put(&mut escl, nesc, eg);
                            nesc += 1;
                        }
                    }
                }
                if !I::ENC {
                    self.cat_set(sid, d, v, eg, k);
                }
                self.bump_act(d);
            }
            if T::ON {
                self.desc.s(b"day ");
                self.desc.u(d as u64);
                self.desc.byte(b' ');
                self.desc.s(at(&CAT_NAMES, cat as usize));
                self.desc.s(b": ");
                if r {
                    self.cat_name(sid, v, eg);
                    self.desc.s(b" (");
                    if pv > 0 {
                        self.desc.s(b"previous ");
                        self.cat_name(sid, pv, 0);
                        self.desc.s(b"; ");
                    }
                    self.phase_name(d);
                    self.desc.s(b")");
                } else {
                    self.desc.s(b"not recorded");
                }
            }
            self.te(!r);
            if r {
                pv = v.min(kk);
            }
            prev2 = prev;
            prev = r;
        }
        Ok(())
    }

    /* ---------------- 4.8 numbers ---------------- */
    fn num_get(&self, sid: Sid, d: usize) -> Option<i64> {
        match sid {
            Sid::Volume => {
                let v = at(self.m.volume, d);
                if v == NONE16 {
                    None
                } else {
                    Some(v as i64)
                }
            }
            Sid::SkinTemp => {
                let v = at(self.m.st, d);
                if v == STNONE || !self.m.st_on {
                    None
                } else {
                    Some(v as i64)
                }
            }
            Sid::Bbt => {
                let v = at(self.m.bbt, d);
                if v == 0 {
                    None
                } else {
                    Some(v as i64)
                }
            }
            Sid::Sleep => {
                let v = at(self.m.sleep, d);
                if v == NONE16 {
                    None
                } else {
                    Some(v as i64)
                }
            }
            Sid::Custom(ci) => {
                let v = self.m.custom.get(ci).map(|c| at(c.v, d)).unwrap_or(QNONE);
                if v == QNONE {
                    None
                } else {
                    Some(v)
                }
            }
            Sid::Comp(ci, k) => {
                let v = self.m.custom.get(ci).map(|c| c.cval(k, d)).unwrap_or(QNONE);
                if v == QNONE {
                    None
                } else {
                    Some(v)
                }
            }
            _ => None,
        }
    }
    fn num_set(&mut self, sid: Sid, d: usize, v: i64) {
        match sid {
            Sid::Volume => put(self.m.volume, d, v as u16),
            Sid::SkinTemp => put(self.m.st, d, v as i32),
            Sid::Bbt => put(self.m.bbt, d, v as u16),
            Sid::Sleep => put(self.m.sleep, d, v as u16),
            Sid::Custom(ci) => {
                if let Some(c) = self.m.custom.get_mut(ci) {
                    put(c.v, d, v)
                }
            }
            Sid::Comp(ci, k) => {
                if let Some(c) = self.m.custom.get_mut(ci) {
                    c.set_cval(k, d, v)
                }
            }
            _ => {}
        }
    }
    fn num_range(&self, sid: Sid) -> (i64, i64, bool) {
        match sid {
            Sid::Bbt => {
                if self.m.bbt_unit == 0 {
                    (3400, 4200, true)
                } else {
                    (9300, 10760, true)
                }
            }
            Sid::Sleep => (0, 1440, true),
            Sid::Volume => (0, 500, true),
            Sid::SkinTemp => {
                let (lo, hi) = skin_range(self.m.st_kind, self.m.st_unit);
                (lo, hi, true)
            }
            Sid::Custom(ci) => {
                let x = qty_max(self.m.custom.get(ci).map(|c| c.scale).unwrap_or(0));
                (-x, x, false)
            }
            Sid::Comp(ci, k) => {
                let x = qty_max(self.m.custom.get(ci).map(|c| c.k(k).scale).unwrap_or(0));
                (-x, x, false)
            }
            _ => (-qty_max(6), qty_max(6), false),
        }
    }
    fn num_print(&mut self, sid: Sid, v: i64) {
        match sid {
            Sid::Bbt => {
                fmt_scaled(v, 2, |c| self.desc.byte(c));
                self.desc.s(if self.m.bbt_unit == 0 { b" \xC2\xB0C" as &[u8] } else { b" \xC2\xB0F" });
            }
            Sid::Sleep => {
                self.desc.i(v);
                self.desc.s(b" min");
            }
            Sid::Volume => {
                self.desc.i(v);
                self.desc.s(b" mL");
            }
            Sid::SkinTemp => {
                fmt_scaled(v, 2, |c| self.desc.byte(c));
                self.desc.s(if self.m.st_unit == 0 { b" \xC2\xB0C" as &[u8] } else { b" \xC2\xB0F" });
            }
            Sid::Comp(ci, k) => {
                let (sc, u) = self.m.custom.get(ci).map(|c| c.k(k)).map(|x| (x.scale, x.unit)).unwrap_or((0, Sref::default()));
                fmt_scaled(v, sc, |c| self.desc.byte(c));
                let us = self.cs.st.get(u);
                self.desc.byte(b' ');
                for &c in us {
                    self.desc.byte(c);
                }
            }
            Sid::Custom(ci) => {
                let sc = self.m.custom.get(ci).map(|c| c.scale).unwrap_or(0);
                fmt_scaled(v, sc, |c| self.desc.byte(c));
                let u = self.m.custom.get(ci).map(|c| c.unit).unwrap_or_default();
                let us = self.cs.st.get(u);
                self.desc.byte(b' ');
                for &c in us {
                    self.desc.byte(c);
                }
            }
            _ => {}
        }
    }

    /// The state of one numeric stream (a series, or one component); the encoder's
    /// first value and grid step come from the whole stream.
    fn num_st(&mut self, sid: Sid) -> R<NumSt> {
        let n = self.days();
        let (lo, hi, ranged) = self.num_range(sid);
        let (mut v0, mut gstep) = (0i64, 0u64);
        if I::ENC {
            let mut first: Option<i64> = None;
            for d in 0..n {
                if let Some(v) = self.num_get(sid, d) {
                    match first {
                        None => first = Some(v),
                        Some(f) => gstep = gcd(gstep, v.abs_diff(f)),
                    }
                }
            }
            v0 = first.unwrap_or(0);
        }
        Ok(NumSt {
            gstep,
            v0,
            have: false,
            st: Pred { last: 0, all: 0, k1: [0; 8], k1_on: [false; 8], k2: [0; 32], k2_on: [false; 32], err: [0; 4], act: 0 },
            rz: self.cm(2, &[1, 16])?,
            ri: IntCm::new(self.mem, self.cx.plain, &[1, 16])?,
            lo,
            hi,
            ranged,
        })
    }

    /// One recorded value of a numeric stream (FORMAT.md 4.8). `cat`: describe as a
    /// series' day (`day d <cat>: ...`); None: describe the value alone (a component).
    fn num_value(&mut self, ns: &mut NumSt, sid: Sid, d: usize, cur: Option<i64>, cat: Option<u8>) -> R<i64> {
        let ema = self.cx.p.ema.clamp(1, 16);
        let decay = self.cx.p.decay.clamp(1, 16);
        let (lo, hi) = (ns.lo, ns.hi);
        let head = |w: &mut Self, sep: &[u8]| {
            if let Some(cat) = cat {
                w.desc.s(b"day ");
                w.desc.u(d as u64);
                w.desc.byte(b' ');
                w.desc.s(at(&CAT_NAMES, cat as usize));
                w.desc.s(sep);
            }
        };
        let value: i64;
        if !ns.have {
            // the grid step (0 = every value equal), then the first value
            self.ui(IC_GRID, 56, &mut ns.gstep)?;
            if ns.ranged {
                let mut x = (ns.v0 - lo) as u64;
                self.cx.uni((hi - lo + 1) as u64, &mut x)?;
                ns.v0 = lo + x as i64;
            } else {
                self.si(IC_V0, 56, &mut ns.v0)?;
            }
            if ns.v0 < lo || ns.v0 > hi {
                return Err(malformed("value out of range"));
            }
            if ns.gstep > (hi - lo) as u64 {
                return Err(malformed("bad grid step"));
            }
            ns.have = true;
            value = ns.v0;
            if T::ON && cat.is_some() {
                head(self, b": ");
                self.desc.s(b"first value ");
                self.num_print(sid, value);
                if ns.gstep > 1 {
                    self.desc.s(b"; values lie on a grid of ");
                    self.desc.u(ns.gstep);
                }
            }
            self.pred_update(sid, &mut ns.st, 0, d, ema, decay, true);
        } else if ns.gstep == 0 {
            value = ns.v0;
            if T::ON && cat.is_some() {
                self.desc.s(b"day ");
                self.desc.u(d as u64);
                self.desc.s(b": recorded (every value is the same)");
            }
        } else {
            let g = ns.gstep as i64;
            let (pfx, which) = self.pred_choose(sid, &ns.st, d);
            let pred = (pfx + 128) >> 8;
            let q = if I::ENC { (cur.unwrap_or(ns.v0) - ns.v0).checked_div(g).unwrap_or(0) } else { 0 };
            let mut res = q - pred;
            let ab = (bitlen(ns.st.act.max(0) as u64) as u32).min(15);
            let zc = [0, ab];
            self.cx.sint(&mut ns.rz, &mut ns.ri, &zc, 56, &mut res)?;
            let q = pred.checked_add(res).ok_or(malformed("value out of range"))?;
            value = q.checked_mul(g).and_then(|x| x.checked_add(ns.v0)).ok_or(malformed("value out of range"))?;
            if value < lo || value > hi {
                return Err(malformed("value out of range"));
            }
            if T::ON && cat.is_some() {
                head(self, b": ");
                self.num_print(sid, value);
                self.desc.s(b", predicted ");
                self.num_print(sid, ns.v0 + pred * g);
                let vol = sid == Sid::Volume;
                self.desc.s(match (which, vol) {
                    (0, _) => b" (last value)" as &[u8],
                    (1, _) => b" (running level)",
                    (2, false) => b" (level of this cycle phase)",
                    (3, false) => b" (level of this weekday)",
                    (2, true) => b" (level for this bleeding state)",
                    _ => b" (level for this bleeding state and period day)",
                });
            }
            self.pred_update(sid, &mut ns.st, q, d, ema, decay, false);
            ns.st.act += ((res.unsigned_abs().min(1 << 40) as i64) * 16 - ns.st.act) >> 3;
        }
        Ok(value)
    }

    fn num_series(&mut self, sid: Sid, cat: u8, with_used: bool) -> R<()> {
        let n = self.days();
        if with_used {
            let mut used = I::ENC && (0..n).any(|d| self.num_get(sid, d).is_some());
            self.used_flag(cat, &mut used)?;
            if !used {
                return Ok(());
            }
        }
        let mut ns = self.num_st(sid)?;
        // measured volume: whether it is recorded depends on the day's bleeding state
        let vol = sid == Sid::Volume;
        let mut rec = if vol { self.rec_mix_k(8)? } else { self.rec_mix()? };
        let (mut prev, mut prev2) = (false, false);
        for d in 0..n {
            self.tb(cat, d as i32);
            let cur = if I::ENC { self.num_get(sid, d) } else { None };
            let mut r = cur.is_some();
            let c = if vol { self.rec_ctx_a(prev, prev2, d, at(self.m.bleeding, d).min(7) as u32, 8) } else { self.rec_ctx(prev, prev2, d) };
            self.cx.mbit::<7, REC_PAR, REC_CAND, 4>(&mut rec, &c, 0, &mut r)?;
            if r {
                let value = self.num_value(&mut ns, sid, d, cur, Some(cat))?;
                if !I::ENC {
                    self.num_set(sid, d, value);
                }
                self.bump_act(d);
            } else if T::ON {
                self.desc.s(b"day ");
                self.desc.u(d as u64);
                self.desc.byte(b' ');
                self.desc.s(at(&CAT_NAMES, cat as usize));
                self.desc.s(b": not recorded");
            }
            self.te(!r);
            prev2 = prev;
            prev = r;
        }
        Ok(())
    }
    fn wday(&self, d: usize) -> usize {
        ((self.m.start as usize + d) % 7).min(6)
    }
    /// The two day keys of the level predictors: the cycle class and the weekday,
    /// or for measured volume the bleeding state and (bleeding state, period day).
    fn pkeys(&self, sid: Sid, d: usize) -> (usize, usize) {
        if sid == Sid::Volume {
            let b = (at(self.m.bleeding, d) as usize).min(7);
            let ph = (at(&self.phase, d) as usize).min(3);
            (b, b * 4 + ph)
        } else {
            ((at(&self.cls, d) as usize).min(3), self.wday(d))
        }
    }
    fn pred_cands(&self, sid: Sid, st: &Pred, d: usize) -> [i64; 4] {
        let (k1, k2) = self.pkeys(sid, d);
        let l1 = if at(&st.k1_on, k1) { at(&st.k1, k1) } else { st.all };
        // volume's second key refines its first, so an unseen one falls back to it
        let fb2 = if sid == Sid::Volume { l1 } else { st.all };
        [st.last << 8, st.all, l1, if at(&st.k2_on, k2) { at(&st.k2, k2) } else { fb2 }]
    }
    fn pred_choose(&self, sid: Sid, st: &Pred, d: usize) -> (i64, usize) {
        let c = self.pred_cands(sid, st, d);
        let mut best = 0usize;
        for i in 1..4 {
            if at(&st.err, i) < at(&st.err, best) {
                best = i;
            }
        }
        (at(&c, best), best)
    }
    fn pred_update(&self, sid: Sid, st: &mut Pred, q: i64, d: usize, ema: u32, decay: u32, first: bool) {
        let qf = q << 8;
        let (k1, k2) = self.pkeys(sid, d);
        if !first {
            let c = self.pred_cands(sid, st, d);
            for i in 0..4 {
                let e = at(&st.err, i);
                put(&mut st.err, i, (e - (e >> decay)).saturating_add(qf.wrapping_sub(at(&c, i)).saturating_abs()));
            }
        }
        st.last = q;
        st.all = if first { qf } else { st.all + ((qf - st.all) >> ema) };
        if at(&st.k1_on, k1) {
            let x = at(&st.k1, k1);
            put(&mut st.k1, k1, x + ((qf - x) >> ema));
        } else {
            put(&mut st.k1, k1, qf);
            put(&mut st.k1_on, k1, true);
        }
        if at(&st.k2_on, k2) {
            let x = at(&st.k2, k2);
            put(&mut st.k2, k2, x + ((qf - x) >> ema));
        } else {
            put(&mut st.k2, k2, qf);
            put(&mut st.k2_on, k2, true);
        }
    }

    fn bbt(&mut self) -> R<()> {
        let n = self.days();
        let mut used = I::ENC && self.m.bbt_on && (0..n).any(|d| at(self.m.bbt, d) != 0);
        self.used_flag(C_BBT, &mut used)?;
        if !used {
            return Ok(());
        }
        self.tb(C_BBT, -1);
        let mut f = self.m.bbt_unit == 1;
        self.cx.flag(&mut f)?;
        if !I::ENC {
            self.m.bbt_on = true;
            self.m.bbt_unit = f as u8;
        }
        if T::ON {
            self.desc.s(if f { b"BBT unit [degF]" as &[u8] } else { b"BBT unit Cel" });
        }
        self.te(false);
        self.num_series(Sid::Bbt, C_BBT, false)
    }

    /// Wearable nightly temperature: kind and unit, then a numeric series (FORMAT.md 4.8).
    fn skin_temp(&mut self) -> R<()> {
        let n = self.days();
        let mut used = I::ENC && self.m.st_on && (0..n).any(|d| at(self.m.st, d) != STNONE);
        self.used_flag(C_SKINTEMP, &mut used)?;
        if !used {
            return Ok(());
        }
        self.tb(C_SKINTEMP, -1);
        let mut absolute = self.m.st_kind == 1;
        self.cx.flag(&mut absolute)?;
        let mut f = self.m.st_unit == 1;
        self.cx.flag(&mut f)?;
        if !I::ENC {
            self.m.st_on = true;
            self.m.st_kind = absolute as u8;
            self.m.st_unit = f as u8;
        }
        if T::ON {
            self.desc.s(if absolute { b"skin temperature: absolute, unit " as &[u8] } else { b"skin temperature: deviation from baseline, unit " });
            self.desc.s(if f { b"[degF]" as &[u8] } else { b"Cel" });
        }
        self.te(false);
        self.num_series(Sid::SkinTemp, C_SKINTEMP, false)
    }

    /* ---------------- 4.9 sets ---------------- */
    fn set_ref(&mut self, sid: Sid) -> Option<&mut SetS> {
        match sid {
            Sid::Symptoms => Some(&mut self.m.symptoms),
            Sid::Meds => Some(&mut self.m.meds),
            Sid::Custom(ci) => self.m.custom.get_mut(ci).map(|c| &mut c.set),
            _ => None,
        }
    }
    fn set_day(&self, sid: Sid, d: usize, out: &mut [u32]) -> usize {
        let s = match sid {
            Sid::Symptoms => Some(&self.m.symptoms),
            Sid::Meds => Some(&self.m.meds),
            Sid::Custom(ci) => self.m.custom.get(ci).map(|c| &c.set),
            _ => None,
        };
        let Some(s) = s else { return 0 };
        let items = self.m.day_items(s, d);
        let n = items.len().min(out.len());
        for (i, &x) in items.iter().take(n).enumerate() {
            put(out, i, x);
        }
        n
    }

    fn set_series(&mut self, sid: Sid, cat: u8, with_used: bool) -> R<()> {
        let n = self.days();
        let (table, ck, statusful): (&[u32], u32, bool) = match sid {
            Sid::Symptoms => (&[], CK_SYMPTOM, false),
            Sid::Meds => (&[], CK_MED, true),
            _ => (&[], CK_CUSTOM_VALUE, false),
        };
        let _ = table;
        let tab: [u32; 35] = match sid {
            Sid::Symptoms => self.sym_tab,
            Sid::Meds => {
                let mut t = [u32::MAX; 35];
                for (i, &x) in self.med_tab.iter().enumerate() {
                    put(&mut t, i, x);
                }
                t
            }
            _ => [u32::MAX; 35],
        };
        let tlen = match sid {
            Sid::Symptoms => 35,
            Sid::Meds => 7,
            _ => 0,
        };
        let table: &[u32] = tab.get(..tlen).unwrap_or(&[]);
        if with_used {
            let mut used = false;
            if I::ENC {
                let s = match sid {
                    Sid::Symptoms => Some(&self.m.symptoms),
                    Sid::Meds => Some(&self.m.meds),
                    Sid::Custom(ci) => self.m.custom.get(ci).map(|c| &c.set),
                    _ => None,
                };
                used = s.map(|s| (0..n).any(|d| !self.m.day_items(s, d).is_empty())).unwrap_or(false);
            }
            self.used_flag(cat, &mut used)?;
            if !used {
                return Ok(());
            }
        }
        let nph = self.nph;
        let scan = self.cx.p.scan.clamp(1, 64) as usize;
        let mut ne = self.rec_mix()?;
        let sc = scan as u32;
        let mut item: Mix<5> = Mix::new(self.mem, self.cx.plain, 1, [1, 9, sc * 9, sc * 3, sc * 3 * nph])?;
        let mut stat = self.cm(1, &[1, 3, (scan as u32 + 1) * 3])?;
        let mut cnts = IntCm::new(self.mem, self.cx.plain, &[1, 3])?;
        let mut nv = 0usize;
        let (mut prev, mut prev2) = (false, false);
        let start_items = self.m.nitems as u32;
        if !I::ENC {
            if let Some(s) = self.set_ref(sid) {
                for d in 0..=MAXD {
                    put(s.off, d, start_items);
                }
            }
        }
        let mut today = core::mem::take(&mut self.s_today);
        let mut out = core::mem::take(&mut self.s_out);
        let mut extra = core::mem::take(&mut self.s_extra);
        let mut newl = core::mem::take(&mut self.s_new);
        let stmp = core::mem::take(&mut self.s_tmp);
        let cap = today.len();
        for d in 0..n {
            self.tb(cat, d as i32);
            let nt = if I::ENC { self.set_day(sid, d, &mut today) } else { 0 };
            let mut nout = 0usize;
            let mut nonempty = nt > 0;
            let c = self.rec_ctx(prev, prev2, d);
            self.cx.mbit::<7, REC_PAR, REC_CAND, 4>(&mut ne, &c, 0, &mut nonempty)?;
            let ph = at(&self.phase, d) as u32;
            let find = |today: &[u32], g: u32| today.iter().take(nt).position(|&x| x & !MISSED == g);
            if nonempty {
                let mut cnt = 0u32;
                let ns = nv.min(scan);
                for slot in 0..ns {
                    let g = at(self.vocab, slot);
                    let pos = if I::ENC { find(&today, g) } else { None };
                    let mut present = pos.is_some();
                    let ps = at(self.vstate, slot) as u32;
                    let l1 = ps * 3 + cnt.min(2);
                    let l2 = slot as u32 * 9 + l1;
                    let si = slot as u32 * 3 + ps;
                    let ic = [0, l1, l2, si, si * nph + ph];
                    self.cx.mbit::<5, ITEM_PAR, ITEM_CAND, 3>(&mut item, &ic, 0, &mut present)?;
                    let mut st = 0u8;
                    if present {
                        let mut missed = pos.map(|p| at(&today, p) & MISSED != 0).unwrap_or(false);
                        if statusful {
                            self.cx.bit(&mut stat, &[0, ps, slot as u32 * 3 + ps], 0, &mut missed)?;
                        }
                        st = 1 + missed as u8;
                        cnt += 1;
                        if nout < cap {
                            put(&mut out, nout, g | if missed { MISSED } else { 0 });
                            nout += 1;
                        }
                    }
                    put(self.vstate, slot, st);
                }
                // known items beyond the scanned ones, by index
                let mut nx = 0usize;
                if nv > scan {
                    if I::ENC {
                        for &x in today.iter().take(nt) {
                            let p = at(self.vpos, (x & !MISSED) as usize) as usize;
                            if p > scan && nx < cap {
                                put(&mut extra, nx, (p - 1) as u32);
                                nx += 1;
                            }
                        }
                        merge_sort(extra.get_mut(..nx).unwrap_or(&mut []), stmp.get_mut(..nx).unwrap_or(&mut []), |a, b| a < b);
                    }
                    let mut cntx = nx as u64;
                    self.cx.uint(&mut cnts, &[0, 0], 15, &mut cntx)?;
                    if cntx as usize > MAX_FACTS {
                        return Err(malformed("more items on one day than the model's facts"));
                    }
                    let mut lo = scan as u64;
                    for i in 0..cntx as usize {
                        let mut off = (at(&extra, i) as u64).wrapping_sub(lo);
                        let range = (nv as u64).saturating_sub(lo);
                        if range == 0 {
                            return Err(malformed("bad set index"));
                        }
                        self.cx.uni(range, &mut off)?;
                        let idx = lo + off;
                        lo = idx + 1;
                        let g = at(self.vocab, idx as usize);
                        let mut missed = false;
                        if statusful {
                            if I::ENC {
                                missed = find(&today, g).map(|p| at(&today, p) & MISSED != 0).unwrap_or(false);
                            }
                            self.cx.bit(&mut stat, &[0, 0, scan as u32 * 3], 0, &mut missed)?;
                        }
                        if nout < cap {
                            put(&mut out, nout, g | if missed { MISSED } else { 0 });
                            nout += 1;
                        }
                    }
                    nx = cntx as usize;
                }
                // new items, in canonical order
                let mut nn = 0usize;
                if I::ENC {
                    for &x in today.iter().take(nt) {
                        if at(self.vpos, (x & !MISSED) as usize) == 0 && nn < cap {
                            put(&mut newl, nn, x);
                            nn += 1;
                        }
                    }
                }
                let forced = cnt == 0 && nx == 0;
                let mut cn = if forced { nn as u64 - 1 } else { nn as u64 };
                self.cx.uint(&mut cnts, &[0, if forced { 1 } else { 2 }], 15, &mut cn)?;
                let total_new = if forced { cn + 1 } else { cn };
                if total_new as usize + nout > MAX_FACTS {
                    return Err(malformed("more items on one day than the model's facts"));
                }
                for i in 0..total_new as usize {
                    let x = at(&newl, i);
                    let mut g = x & !MISSED;
                    self.concept(ck, table, &mut g)?;
                    // (a concept coded as new gets a vocabulary position at once, so a repeat within the
                    // day is caught by vpos; past the vocabulary's capacity, by a scan)
                    if !I::ENC && (at(self.vpos, g as usize) != 0 || (nv >= MAX_FACTS && out.iter().take(nout).any(|&y| y & !MISSED == g))) {
                        return Err(malformed("non-canonical: a known concept coded as new"));
                    }
                    let mut missed = x & MISSED != 0;
                    if statusful {
                        self.cx.bit(&mut stat, &[0, 0, scan as u32 * 3], 0, &mut missed)?;
                    }
                    if nv < MAX_FACTS {
                        put(self.vocab, nv, g);
                        put(self.vstate, nv, 1 + missed as u8);
                        nv += 1;
                        put(self.vpos, g as usize, nv as u32);
                    }
                    if nout < cap {
                        put(&mut out, nout, g | if missed { MISSED } else { 0 });
                        nout += 1;
                    }
                }
                if !I::ENC {
                    // stored in coding order; sorted canonically after the walk (api::decode_model)
                    for &x in out.iter().take(nout) {
                        self.m.push_item(x)?;
                    }
                }
                self.bump_act(d);
            } else {
                for slot in 0..nv.min(scan) {
                    put(self.vstate, slot, 0);
                }
            }
            if !I::ENC {
                let cur = self.m.nitems as u32;
                if let Some(s) = self.set_ref(sid) {
                    put(s.off, d + 1, cur);
                }
            }
            if T::ON {
                self.desc.s(b"day ");
                self.desc.u(d as u64);
                self.desc.byte(b' ');
                self.desc.s(at(&CAT_NAMES, cat as usize));
                self.desc.s(b": ");
                if nonempty {
                    let shown = if I::ENC { nt } else { nout };
                    let list: &[u32] = if I::ENC { &today } else { &out };
                    for (i, &x) in list.iter().take(shown.min(6)).enumerate() {
                        if i > 0 {
                            self.desc.s(b", ");
                        }
                        self.describe_concept(x & !MISSED);
                        if statusful && x & MISSED != 0 {
                            self.desc.s(b" (missed)");
                        }
                    }
                    if shown > 6 {
                        self.desc.s(b", ...");
                    }
                    self.desc.s(b" (");
                    self.phase_name(d);
                    self.desc.s(b")");
                } else {
                    self.desc.s(b"nothing recorded");
                }
            }
            self.te(!nonempty);
            prev2 = prev;
            prev = nonempty;
        }
        if !I::ENC {
            let cur = self.m.nitems as u32;
            if let Some(s) = self.set_ref(sid) {
                for dd in n + 1..=MAXD {
                    put(s.off, dd, cur);
                }
            }
        }
        // reset the vocabulary map for the next set series
        for i in 0..nv {
            let g = at(self.vocab, i);
            put(self.vpos, g as usize, 0);
            put(self.vstate, i, 0);
        }
        self.s_today = today;
        self.s_out = out;
        self.s_extra = extra;
        self.s_new = newl;
        self.s_tmp = stmp;
        Ok(())
    }

    /* ---------------- 4.10 custom series ---------------- */
    fn customs(&mut self) -> R<()> {
        self.tb(C_CUSTOM, -1);
        let mut n = self.m.ncustom as u64;
        self.count(IC_CUSTOM_COUNT, 6, &mut n)?;
        if n as usize > MAX_CUSTOM {
            return Err(malformed("more than 32 custom series"));
        }
        if T::ON {
            self.desc.s(b"number of custom series: ");
            self.desc.u(n);
        }
        self.te(false);
        let mut shape_cm = self.cm(tree_nodes(4), &[1])?;
        let mut cshape_cm = self.cm(tree_nodes(3), &[1])?;
        for i in 0..n as usize {
            let ci = if I::ENC { i } else { self.m.add_custom(self.mem)? };
            let mut code = self.m.custom.get(ci).map(|c| c.code).unwrap_or(0);
            self.tb(C_CUSTOM, -1);
            self.concept(CK_CUSTOM_CODE, &[], &mut code)?;
            let mut shape = self.m.custom.get(ci).map(|c| c.shape as u32).unwrap_or(0);
            self.cx.sym(&mut shape_cm, &[0], 4, &mut shape)?;
            if !I::ENC {
                if let Some(c) = self.m.custom.get_mut(ci) {
                    c.code = code;
                    c.shape = shape as u8;
                }
            }
            if shape == SH_QTY as u32 {
                self.sbuf.clear();
                if I::ENC {
                    let u = self.m.custom.get(ci).map(|c| c.unit).unwrap_or_default();
                    let us = self.cs.st.get(u);
                    self.sbuf.s(us);
                }
                let prev = self.last_unit;
                self.text(TEXT_CODE, prev, 64)?;
                if !I::ENC {
                    if self.sbuf.over {
                        return Err(malformed("bad unit"));
                    }
                    let s: &[u8] = self.sbuf.as_slice();
                    let r = self.cs.st.add(self.mem, s)?;
                    if let Some(c) = self.m.custom.get_mut(ci) {
                        c.unit = r;
                    }
                }
                self.last_unit = self.m.custom.get(ci).map(|c| c.unit).unwrap_or_default();
                let mut sc = self.m.custom.get(ci).map(|c| c.scale as u64).unwrap_or(0);
                self.cx.uni(7, &mut sc)?;
                if !I::ENC {
                    if let Some(c) = self.m.custom.get_mut(ci) {
                        c.scale = sc as u32;
                    }
                }
            }
            if shape == SH_COMP as u32 {
                self.comp_decl(ci, &mut cshape_cm)?;
            }
            if T::ON {
                self.desc.s(b"custom series ");
                self.describe_concept(code);
                self.desc.s(match shape {
                    0 => b" (boolean)" as &[u8],
                    1 => b" (coded)",
                    2 => b" (quantity)",
                    _ => b" (reading with components",
                });
                if shape == SH_COMP as u32 {
                    let nc = self.m.custom.get(ci).map(|c| c.ncomp).unwrap_or(0);
                    for k in 0..nc {
                        let kc = self.m.custom.get(ci).map(|c| c.k(k).code).unwrap_or(0);
                        self.desc.s(if k == 0 { b": " as &[u8] } else { b", " });
                        self.describe_concept(kc);
                    }
                    self.desc.s(b")");
                }
            }
            self.te(false);
            match shape as u8 {
                SH_BOOL => self.cat_series(Sid::Custom(ci), C_CUSTOM, 2, false, false)?,
                SH_CODED => self.set_series(Sid::Custom(ci), C_CUSTOM, false)?,
                SH_QTY => self.num_series(Sid::Custom(ci), C_CUSTOM, false)?,
                _ => self.comp_series(ci)?,
            }
        }
        Ok(())
    }

    /// The components of a components series: count, then each one's code, shape
    /// and (quantity) unit and scale (FORMAT.md 4.10).
    fn comp_decl(&mut self, ci: usize, scm: &mut Cm) -> R<()> {
        let mut nc = (self.m.custom.get(ci).map(|c| c.ncomp).unwrap_or(1) as u64).wrapping_sub(1);
        self.cx.uni(MAX_COMP as u64, &mut nc)?;
        for k in 0..nc as usize + 1 {
            if !I::ENC {
                if let Some(c) = self.m.custom.get_mut(ci) {
                    c.add_comp(self.mem)?;
                }
            }
            let (mut code, mut shape, unit, scale) =
                self.m.custom.get(ci).map(|c| c.k(k)).map(|x| (x.code, x.shape as u32, x.unit, x.scale as u64)).unwrap_or((0, 0, Sref::default(), 0));
            self.concept(CK_COMP_CODE, &[], &mut code)?;
            self.cx.sym(scm, &[0], 3, &mut shape)?;
            let (mut unit, mut scale) = (unit, scale);
            if shape == SH_QTY as u32 {
                self.sbuf.clear();
                if I::ENC {
                    let us = self.cs.st.get(unit);
                    self.sbuf.s(us);
                }
                let prev = self.last_unit;
                self.text(TEXT_CODE, prev, 64)?;
                if !I::ENC {
                    if self.sbuf.over {
                        return Err(malformed("bad unit"));
                    }
                    let s: &[u8] = self.sbuf.as_slice();
                    unit = self.cs.st.add(self.mem, s)?;
                }
                self.last_unit = unit;
                self.cx.uni(7, &mut scale)?;
            }
            if !I::ENC {
                if let Some(c) = self.m.custom.get_mut(ci) {
                    put(c.comp, k, Comp { code, shape: shape as u8, unit, scale: scale as u32 });
                }
            }
        }
        Ok(())
    }

    /// The readings of a components series: a recorded flag per day (as for any
    /// series), then per component a present flag and its value (FORMAT.md 4.10).
    fn comp_series(&mut self, ci: usize) -> R<()> {
        let n = self.days();
        let nc = self.m.custom.get(ci).map(|c| c.ncomp).unwrap_or(0).min(MAX_COMP);
        let mut rec = self.rec_mix()?;
        let mc = MAX_COMP as u32;
        let mut kp = self.cm(1, &[1, mc * 3])?;
        let mut kb = self.cm(1, &[1, mc * 3])?;
        let mut same = self.cm(1, &[1, mc])?;
        let mut newc = self.cm(1, &[1, mc])?;
        let mut nums: [Option<NumSt>; MAX_COMP] = core::array::from_fn(|_| None);
        for (k, slot) in nums.iter_mut().enumerate().take(nc) {
            if self.m.custom.get(ci).map(|c| c.k(k).shape) == Some(SH_QTY) {
                *slot = Some(self.num_st(Sid::Comp(ci, k))?);
            }
        }
        let mut pstate = [0u32; MAX_COMP];
        let mut pval = [QNONE; MAX_COMP];
        let seen: &'static mut [u32] = alloc(self.mem, MAX_COMP * MAXD)?;
        let mut nseen = [0usize; MAX_COMP];
        let (mut prev, mut prev2) = (false, false);
        for d in 0..n {
            self.tb(C_CUSTOM, d as i32);
            let mut r = I::ENC && self.m.custom.get(ci).map(|c| c.reading(d)).unwrap_or(false);
            let c = self.rec_ctx(prev, prev2, d);
            self.cx.mbit::<7, REC_PAR, REC_CAND, 4>(&mut rec, &c, 0, &mut r)?;
            if r {
                let mut any = false;
                for k in 0..nc {
                    let (shape, cur, kcode) = self.m.custom.get(ci).map(|c| (c.k(k).shape, c.cval(k, d), c.k(k).code)).unwrap_or((0, QNONE, 0));
                    let mut pres = cur != QNONE;
                    if k + 1 == nc && !any {
                        pres = true; // a reading has at least one value
                    } else {
                        let ps = at(&pstate, k);
                        self.cx.bit(&mut kp, &[0, k as u32 * 3 + ps], 0, &mut pres)?;
                    }
                    if !pres {
                        put(&mut pstate, k, 2);
                        continue;
                    }
                    let _ = kcode;
                    any = true;
                    let v: i64 = match shape {
                        SH_QTY => {
                            let Some(ns) = nums.get_mut(k).and_then(|x| x.as_mut()) else { return Err(malformed("component state")) };
                            let curv = if cur == QNONE { None } else { Some(cur) };
                            self.num_value(ns, Sid::Comp(ci, k), d, curv, None)?
                        }
                        SH_BOOL => {
                            let pv = at(&pval, k);
                            let ctx = k as u32 * 3 + if pv == QNONE { 0 } else { pv as u32 + 1 };
                            let mut b = cur == 1;
                            self.cx.bit(&mut kb, &[0, ctx], 0, &mut b)?;
                            b as i64
                        }
                        _ => {
                            let pv = at(&pval, k);
                            let mut g = cur as u32;
                            let mut sm = I::ENC && pv != QNONE && cur == pv;
                            if pv != QNONE {
                                self.cx.bit(&mut same, &[0, k as u32], 0, &mut sm)?;
                            }
                            if sm {
                                g = pv as u32;
                            } else {
                                let ns = at(&nseen, k);
                                let base = k * MAXD;
                                let known = if I::ENC { (0..ns).position(|i| at(seen, base + i) == g) } else { None };
                                let mut new = known.is_none();
                                if ns > 0 {
                                    self.cx.bit(&mut newc, &[0, k as u32], 0, &mut new)?;
                                } else {
                                    new = true;
                                }
                                if !new {
                                    let mut i = known.unwrap_or(0) as u64;
                                    self.cx.uni(ns as u64, &mut i)?;
                                    g = at(seen, base + i as usize);
                                } else {
                                    self.concept(CK_COMP_VALUE, &[], &mut g)?;
                                    if ns < MAXD {
                                        put(seen, base + ns, g);
                                        put(&mut nseen, k, ns + 1);
                                    }
                                }
                            }
                            g as i64
                        }
                    };
                    if !I::ENC {
                        if let Some(c) = self.m.custom.get_mut(ci) {
                            c.set_cval(k, d, v);
                        }
                    }
                    put(&mut pstate, k, 1);
                    put(&mut pval, k, v);
                }
                self.bump_act(d);
            }
            if T::ON {
                // described after coding: a concept spelled out inside the reading is its own symbol
                self.desc.s(b"day ");
                self.desc.u(d as u64);
                self.desc.s(b" custom reading: ");
                if !r {
                    self.desc.s(b"not recorded");
                }
                let mut first = true;
                for k in 0..if r { nc } else { 0 } {
                    let (kk, v) = self.m.custom.get(ci).map(|c| (c.k(k), c.cval(k, d))).unwrap_or((Comp::default(), QNONE));
                    if v == QNONE {
                        continue;
                    }
                    if !first {
                        self.desc.s(b", ");
                    }
                    first = false;
                    self.describe_concept(kk.code);
                    self.desc.byte(b' ');
                    match kk.shape {
                        SH_QTY => self.num_print(Sid::Comp(ci, k), v),
                        SH_BOOL => self.desc.s(if v == 1 { b"true" as &[u8] } else { b"false" }),
                        _ => self.describe_concept(v as u32),
                    }
                }
            }
            self.te(!r);
            prev2 = prev;
            prev = r;
        }
        Ok(())
    }

    /* ---------------- 4.11 times of day ---------------- */
    /// Whether the card has times of day or days with several entries: one present
    /// decision after the window; if so, a flag for each (at least one is set).
    fn times_flag(&mut self) -> R<()> {
        self.tb(C_TIMES, -1);
        let (mut t, mut x) = (I::ENC && self.m.any_times(), I::ENC && self.m.ex.n > 0);
        let mut rich = t || x;
        self.present(&mut rich)?;
        if rich {
            let mut cm = self.cm(2, &[1])?;
            self.cx.bit(&mut cm, &[0], 0, &mut t)?;
            if t {
                self.cx.bit(&mut cm, &[0], 1, &mut x)?;
            } else {
                x = true;
            }
        } else {
            t = false;
            x = false;
        }
        self.times_on = t;
        self.ex_on = x;
        if T::ON {
            self.desc.s(match (t, x) {
                (false, false) => b"no times of day and one entry per series per day on this card" as &[u8],
                (true, false) => b"times of day on this card",
                (false, true) => b"days with several entries on this card",
                (true, true) => b"times of day and days with several entries on this card",
            });
        }
        self.te(false);
        Ok(())
    }

    /* ---------------- 4.12 several entries a day ---------------- */
    /// The trace category of series key k.
    fn key_cat(&self, k: usize) -> u8 {
        match k {
            T_BLEEDING => C_BLEEDING,
            T_VOLUME => C_VOLUME,
            T_PAIN => C_PAIN,
            T_SYMPTOMS => C_SYMPTOMS,
            T_BBT => C_BBT,
            T_SKINTEMP => C_SKINTEMP,
            T_SLEEP => C_SLEEP,
            T_PILL => C_PILL,
            T_MEDS => C_MEDS,
            _ if k < NTIMED => C_CODED0 + (k - T_CODED0) as u8,
            _ => C_CUSTOM,
        }
    }
    /// Whether series k has a first entry on day d.
    fn has_base(&self, k: usize, d: usize) -> bool {
        if k < NTIMED {
            self.m.has_value(k, d)
        } else {
            self.m.custom_has(k - NTIMED, d)
        }
    }
    /// The value class of series k: 0 categorical (symbols, `ncat` of them; coded series
    /// add an escape), 1 numeric, 2 set, 3 components.
    fn ex_class(&self, k: usize) -> (u8, u32) {
        match k {
            T_BLEEDING => (0, 7),
            T_PILL => (0, 2),
            T_SYMPTOMS | T_MEDS => (2, 0),
            T_VOLUME | T_PAIN | T_BBT | T_SKINTEMP | T_SLEEP => (1, 0),
            _ if k < NTIMED => (0, vocab::coded_levels(k - T_CODED0).len() as u32 + 1),
            _ => match self.m.custom.get(k - NTIMED).map(|c| c.shape) {
                Some(SH_BOOL) => (0, 2),
                Some(SH_CODED) => (2, 0),
                Some(SH_QTY) => (1, 0),
                _ => (3, 0),
            },
        }
    }
    /// The range of a numeric series' stored values.
    fn ex_range(&self, k: usize) -> (i64, i64) {
        match k {
            T_VOLUME => (0, 500),
            T_PAIN => (1, 11),
            T_SLEEP => (0, 1440),
            T_BBT => {
                if self.m.bbt_unit == 0 {
                    (3400, 4200)
                } else {
                    (9300, 10760)
                }
            }
            T_SKINTEMP => skin_range(self.m.st_kind, self.m.st_unit),
            _ => {
                let x = qty_max(self.m.custom.get(k.wrapping_sub(NTIMED)).map(|c| c.scale).unwrap_or(0));
                (-x, x)
            }
        }
    }

    /// FORMAT.md 4.12: for every series with days, whether it has further entries; then
    /// per day the number of further entries and their values.
    fn entries(&mut self) -> R<()> {
        if !self.ex_on {
            return Ok(());
        }
        let mut ec = ExCm {
            has: self.cm(1, &[1])?,
            more: self.cm(1, &[1, (NKEY * 9) as u32])?,
            sym: self.cm(tree_nodes(16), &[1, (NKEY * 16) as u32])?,
            st: self.cm(1, &[1])?,
            cpres: self.cm(1, &[1, 2 * MAX_COMP as u32])?,
            cbool: self.cm(1, &[1, 3])?,
        };
        let nk = NTIMED + self.m.ncustom.min(MAX_CUSTOM);
        for k in 0..nk {
            self.entry_series(&mut ec, k)?;
        }
        if !I::ENC {
            self.m.index_ex(self.mem)?;
        }
        Ok(())
    }

    fn entry_series(&mut self, ec: &mut ExCm, k: usize) -> R<()> {
        let n = self.days();
        if !(0..n).any(|d| self.has_base(k, d)) {
            return Ok(());
        }
        let cat = self.key_cat(k);
        self.tb(cat, -1);
        let mut has = I::ENC && (0..n).any(|d| {
            let (a, b) = self.m.ex_day(k, d);
            b > a
        });
        self.cx.bit(&mut ec.has, &[0], 0, &mut has)?;
        let (class, ncat) = self.ex_class(k);
        let (mut total, mut ndays) = (0u64, 0u64);
        if has {
            let mut prevc = 0usize;
            for d in 0..n {
                if !self.has_base(k, d) {
                    continue;
                }
                let (a, b) = if I::ENC { self.m.ex_day(k, d) } else { (0, 0) };
                // the day's set (a set series): repeats name one of its items
                let (ia, ib) = self.m.set_of(k).map(|s| s.range(d)).unwrap_or((0, 0));
                let nbase = if class == 2 { ib - ia } else { 1 };
                let mut ids = core::mem::take(&mut self.s_new);
                let mut itmp = core::mem::take(&mut self.s_tmp);
                if class == 2 {
                    self.day_ids_into(ia, ib, k == T_MEDS, &mut ids, &mut itmp);
                }
                let mut c = 0usize;
                loop {
                    let mut more = if I::ENC { a + c < b } else { false };
                    if nbase + c >= MAX_FACTS {
                        if I::ENC && more {
                            return Err(malformed("more than 64 entries on one day"));
                        }
                        break;
                    }
                    let ctx = (k * 9 + c.min(2) * 3 + prevc.min(2)) as u32;
                    self.cx.bit(&mut ec.more, &[0, ctx], 0, &mut more)?;
                    if !more {
                        break;
                    }
                    let q = a + c;
                    let x = if I::ENC { self.m.ex.get(q) } else { Ex { key: k as u8, day: d as u16, val: 0, tm: TNONE } };
                    let mut val = x.val;
                    match class {
                        0 => {
                            // the previous entry's symbol (the base's for the first)
                            let pv = if c == 0 { self.m.base_get(k, d).unwrap_or(0) } else { self.m.ex.get(self.m.ex.n.saturating_sub(1)).val };
                            let pv = if I::ENC && c > 0 { self.m.ex.get(q - 1).val } else { pv };
                            let sy = |v: i64| -> u32 { if (v as u32) & ESC != 0 { ncat - 1 } else { (v.max(1) - 1) as u32 } };
                            let mut s0 = sy(val);
                            let ctx = (k * 16) as u32 + sy(pv).min(15);
                            self.cx.sym(&mut ec.sym, &[0, ctx], ncat, &mut s0)?;
                            let coded = (T_CODED0..T_CODED0 + 7).contains(&k);
                            if coded && s0 == ncat - 1 {
                                let mut g = (val as u32) & !ESC;
                                self.concept(CK_ESCAPE, &[], &mut g)?;
                                val = (ESC | g) as i64;
                            } else {
                                val = s0 as i64 + 1;
                            }
                        }
                        1 => {
                            let pv = if c == 0 { self.m.base_get(k, d).unwrap_or(0) } else if I::ENC { self.m.ex.get(q - 1).val } else { self.m.ex.get(self.m.ex.n.saturating_sub(1)).val };
                            let mut dl = val - pv;
                            self.si(IC_EXV, 56, &mut dl)?;
                            val = pv + dl;
                            let (lo, hi) = self.ex_range(k);
                            if val < lo || val > hi {
                                return Err(malformed("an entry outside its series' range"));
                            }
                        }
                        2 => {
                            // the repeated item by its place among the day's items in canonical
                            // concept order (which the decoder knows before it sorts the set)
                            let idm = |v: u32| if k == T_MEDS { v & !MISSED } else { v };
                            let mut ix = if I::ENC {
                                let cs = &*self.cs;
                                let g = idm(val as u32);
                                ids.get(..nbase).map(|s| s.binary_search_by(|&x| cs.cmp_concepts(x, g)).unwrap_or(0)).unwrap_or(0) as u64
                            } else {
                                0
                            };
                            self.cx.uni(nbase.max(1) as u64, &mut ix)?;
                            let item = at(&ids, ix as usize);
                            if k == T_MEDS {
                                let mut miss = (val as u32) & MISSED != 0;
                                self.cx.bit(&mut ec.st, &[0], 0, &mut miss)?;
                                val = (item | if miss { MISSED } else { 0 }) as i64;
                            } else {
                                val = item as i64;
                            }
                        }
                        _ => {
                            let ci = k - NTIMED;
                            let nc = self.m.custom.get(ci).map(|cu| cu.ncomp).unwrap_or(0);
                            let start = if I::ENC { val as usize } else { self.m.ex_cv.n };
                            // the previous reading: the base's for the first entry
                            let prev_at = |w: &Self, j: usize| -> i64 {
                                if c == 0 {
                                    w.m.custom.get(ci).map(|cu| cu.cval(j, d)).unwrap_or(QNONE)
                                } else if I::ENC {
                                    w.m.ex_cv.get(w.m.ex.get(q - 1).val as usize + j)
                                } else {
                                    w.m.ex_cv.get(w.m.ex.get(w.m.ex.n.saturating_sub(1)).val as usize + j)
                                }
                            };
                            let mut any = false;
                            let mut vals = [QNONE; MAX_COMP];
                            for j in 0..nc {
                                let pvj = prev_at(self, j);
                                let mut v = if I::ENC { self.m.ex_cv.get(start + j) } else { QNONE };
                                let mut pres = v != QNONE;
                                self.cx.bit(&mut ec.cpres, &[0, (2 * j + (pvj != QNONE) as usize) as u32], 0, &mut pres)?;
                                if pres {
                                    any = true;
                                    match self.m.custom.get(ci).map(|cu| cu.k(j).shape).unwrap_or(SH_QTY) {
                                        SH_BOOL => {
                                            let mut b1 = v == 1;
                                            let ctx = if pvj == QNONE { 0 } else { 1 + pvj.clamp(0, 1) as u32 };
                                            self.cx.bit(&mut ec.cbool, &[0, ctx], 0, &mut b1)?;
                                            v = b1 as i64;
                                        }
                                        SH_CODED => {
                                            let mut g = v as u32;
                                            self.concept(CK_COMP_VALUE, &[], &mut g)?;
                                            v = g as i64;
                                        }
                                        _ => {
                                            let base = if pvj == QNONE { 0 } else { pvj };
                                            let mut dl = v - base;
                                            self.si(IC_EXC, 56, &mut dl)?;
                                            v = base + dl;
                                            if v.unsigned_abs() as i64 > qty_max(self.m.custom.get(ci).map(|cu| cu.k(j).scale).unwrap_or(0)) {
                                                return Err(malformed("an entry outside its series' range"));
                                            }
                                        }
                                    }
                                } else {
                                    v = QNONE;
                                }
                                put(&mut vals, j, v);
                            }
                            if !any {
                                return Err(malformed("a reading with no value"));
                            }
                            if !I::ENC {
                                for j in 0..nc {
                                    self.m.ex_cv.push(self.mem, at(&vals, j))?;
                                }
                            }
                            val = start as i64;
                        }
                    }
                    if !I::ENC {
                        self.m.ex.push(self.mem, Ex { key: k as u8, day: d as u16, val, tm: TNONE })?;
                        if self.m.ex.n > MAX_FACTS {
                            return Err(malformed("more than 20000 entries"));
                        }
                    }
                    c += 1;
                }
                self.s_new = ids;
                self.s_tmp = itmp;
                prevc = c;
                total += c as u64;
                ndays += (c > 0) as u64;
            }
        }
        if T::ON {
            match k {
                _ if k < NTIMED => self.desc.s(at(&TIMED_NAMES, k)),
                _ => {
                    self.desc.s(b"custom ");
                    let g = self.m.custom.get(k - NTIMED).map(|c| c.code).unwrap_or(0);
                    self.describe_concept(g);
                }
            }
            if total == 0 {
                self.desc.s(b": one entry a day");
            } else {
                self.desc.s(b": ");
                self.desc.u(total);
                self.desc.s(if total == 1 { b" further entry on " as &[u8] } else { b" further entries on " });
                self.desc.u(ndays);
                self.desc.s(if ndays == 1 { b" day" as &[u8] } else { b" days" });
            }
        }
        self.te(false);
        Ok(())
    }

    /// The concept ids of items[a..b] (without the medication status), in canonical concept
    /// order, into `ids`; returns their number.
    fn day_ids_into(&self, a: usize, b: usize, meds: bool, ids: &mut [u32], tmp: &mut [u32]) -> usize {
        let n = b.saturating_sub(a).min(ids.len());
        for i in 0..n {
            let x = at(self.m.items, a + i);
            put(ids, i, if meds { x & !MISSED } else { x });
        }
        let cs = &*self.cs;
        merge_sort(ids.get_mut(..n).unwrap_or(&mut []), tmp.get_mut(..n).unwrap_or(&mut []), |x, y| cs.cmp_concepts(x, y) == core::cmp::Ordering::Less);
        n
    }
    /// The positions of items[a..b] in canonical concept order, into `ix`; returns their number.
    fn day_order_into(&self, a: usize, b: usize, meds: bool, ix: &mut [u32], tmp: &mut [u32]) -> usize {
        let n = b.saturating_sub(a).min(ix.len());
        for i in 0..n {
            put(ix, i, (a + i) as u32);
        }
        let items = &*self.m.items;
        let id = |q: u32| {
            let x = at(items, q as usize);
            if meds {
                x & !MISSED
            } else {
                x
            }
        };
        let cs = &*self.cs;
        merge_sort(ix.get_mut(..n).unwrap_or(&mut []), tmp.get_mut(..n).unwrap_or(&mut []), |x, y| cs.cmp_concepts(id(x), id(y)) == core::cmp::Ordering::Less);
        n
    }

    /// The facts of a timed series, in order: per day the first entry (a set: its items),
    /// then the day's further entries; answers and procedures in order. Each as a tagged
    /// reference (tag in bits 30..32: 0 a day's first entry, 1 a set item, 2 an `ex`
    /// entry, 3 an answer or procedure) and its day. Returns the count.
    fn time_facts(&mut self, key: TKey, idx: &mut [u32], day: &mut [u16]) -> usize {
        let n = self.days();
        let mut ord = core::mem::take(&mut self.s_extra);
        let mut otmp = core::mem::take(&mut self.s_tmp);
        let mut k = 0usize;
        let mut add = |r: u32, d: usize| {
            put(idx, k, r);
            put(day, k, d as u16);
            k += 1;
        };
        match key {
            TKey::B(_) | TKey::C(_) => {
                let sk = match key {
                    TKey::B(s) => s,
                    TKey::C(ci) => NTIMED + ci,
                    _ => 0,
                };
                for d in 0..n {
                    let has = if sk < NTIMED { self.m.has_value(sk, d) } else { self.m.custom_has(sk - NTIMED, d) };
                    if !has {
                        continue;
                    }
                    match self.m.set_of(sk).map(|sr| sr.range(d)) {
                        Some((a, b)) => {
                            // items in canonical concept order (known to the decoder before it sorts the set)
                            let no = self.day_order_into(a, b, sk == T_MEDS, &mut ord, &mut otmp);
                            for q in ord.iter().take(no) {
                                add(1 << 30 | *q, d);
                            }
                        }
                        None => add(d as u32, d),
                    }
                    let (a, b) = self.m.ex_day(sk, d);
                    for q in a..b {
                        add(2 << 30 | q as u32, d);
                    }
                }
            }
            TKey::A => (0..self.m.ans_q.n).for_each(|i| add(3 << 30 | i as u32, self.m.ans_day.get(i) as usize)),
            TKey::P => {
                let start = self.m.start as i64;
                let sk = day_key(start);
                for i in 0..self.m.npr.min(MAX_PR) {
                    let dk = at(self.m.pr_date, i);
                    if dk >= sk {
                        add(3 << 30 | i as u32, (pdate_first(dk) - start).clamp(0, MAXD as i64 - 1) as usize);
                    }
                }
            }
        }
        self.s_extra = ord;
        self.s_tmp = otmp;
        k
    }
    fn tm_get(&self, key: TKey, r: u32) -> u32 {
        let i = (r & 0x3FFF_FFFF) as usize;
        match (r >> 30, key) {
            (0, TKey::B(s)) => self.m.base_tm(s, i),
            (0, TKey::C(ci)) => self.m.base_tm(NTIMED + ci, i),
            (1, _) => self.m.item_tm_get(i),
            (2, _) => self.m.ex.get(i).tm,
            (_, TKey::A) => tget(self.m.ans_tm.as_slice(), i),
            (_, TKey::P) => tget(self.m.pr_tm, i),
            _ => TNONE,
        }
    }
    fn tm_set(&mut self, key: TKey, r: u32, t: u32) -> R<()> {
        let i = (r & 0x3FFF_FFFF) as usize;
        match (r >> 30, key) {
            (0, TKey::B(s)) => self.m.set_tm(self.mem, s, i, t),
            (0, TKey::C(ci)) => self.m.set_ctm(self.mem, ci, i, t),
            (1, _) => self.m.set_item_tm(self.mem, i, t),
            (2, _) => {
                let x = self.m.ex.get(i);
                self.m.ex.set(i, Ex { tm: t, ..x });
                Ok(())
            }
            (_, TKey::A) => {
                self.m.ans_tm.set(i, t);
                Ok(())
            }
            (_, TKey::P) => {
                put(self.m.pr_tm, i, t);
                Ok(())
            }
            _ => Ok(()),
        }
    }
    /// Adds a minute to day d's references (distinct; the most recent 4 are kept).
    fn day_ref_add(&mut self, d: usize, mi: u16) {
        let d = d.min(MAXD - 1);
        let n = at(&self.day_nt, d) as usize;
        let mut r = at(&self.day_tms, d);
        if r.iter().take(n).any(|&x| x == mi) {
            return;
        }
        if n < 4 {
            put(&mut r, n, mi);
            put(&mut self.day_nt, d, n as u8 + 1);
        } else {
            r.rotate_left(1);
            put(&mut r, 3, mi);
        }
        put(&mut self.day_tms, d, r);
    }

    /// The predicted offset of a fact on day d: the offset of the nearest earlier (or same)
    /// day that has one on this card, else the last offset coded.
    fn pred_off(&self, d: usize) -> u32 {
        for dd in (0..=d.min(MAXD - 1)).rev() {
            let o = at(&self.day_off, dd);
            if o != 0xFF {
                return o as u32;
            }
        }
        self.last_off
    }

    /// One time of day: the minutes (same as, near or far from the series' previous
    /// time), the seconds when the series has them, and the offset (as predicted, or one
    /// of 120).
    fn code_time(&mut self, tc: &mut TimeCm, prev: u32, rc: usize, day: usize, secs: bool, t: &mut u32) -> R<()> {
        let s = tsecs(*t);
        let g = tc.grid.max(1) as i64;
        let mut q = (s / 60) as i64 / g; // minutes on the series' grid
        let mut se = (s % 60) as u64;
        // references: a time already coded for this day (another series), the series' previous
        // time, and the series' running level; all in grid steps
        // the day's references on the grid (another series' times that day)
        let dd = day.min(MAXD - 1);
        let mut cand = [0i64; 4];
        let mut nc = 0usize;
        let tms = at(&self.day_tms, dd);
        for &mi in tms.iter().take(at(&self.day_nt, dd) as usize) {
            if mi as i64 % g == 0 {
                put(&mut cand, nc, mi as i64 / g);
                nc += 1;
            }
        }
        let dpos = (0..nc).find(|&c| at(&cand, c) == q);
        let pq = if prev == TNONE { None } else { Some((tsecs(prev) / 60) as i64 / g) };
        let lvl = if pq.is_some() { Some(((at(&tc.level, rc) + 8) >> 4) / g) } else { None };
        let near = (60 / g).max(1);
        let steps = (1439 / g + 1) as u64;
        let mut kind = if dpos.is_some() {
            0
        } else if pq == Some(q) {
            1
        } else if matches!(lvl, Some(l) if (q - l).abs() <= near) {
            2
        } else {
            3
        };
        self.cx.sym(&mut tc.kind, &[0, tc.pk * 2 + rc as u32], 4, &mut kind)?;
        tc.pk = kind;
        match kind {
            0 => {
                if nc == 0 {
                    return Err(malformed("a time as another series' without one"));
                }
                let mut p = dpos.unwrap_or(0) as u64;
                if nc > 1 {
                    self.cx.uni(nc as u64, &mut p)?;
                }
                q = at(&cand, (p as usize).min(nc - 1));
            }
            1 => q = pq.ok_or(malformed("a time as the previous without one"))?,
            2 => {
                let l = lvl.ok_or(malformed("a time near a level without one"))?;
                let dl = q - l;
                let mut neg = dl < 0;
                self.cx.bit(&mut tc.sign, &[0], 0, &mut neg)?;
                let mut a = dl.unsigned_abs();
                self.ui(IC_TDELTA, 7, &mut a)?;
                if a as i64 > near {
                    return Err(malformed("a time step beyond an hour coded as near"));
                }
                q = if neg { l - a as i64 } else { l + a as i64 };
            }
            _ => {
                let mut x = q as u64;
                self.cx.uni(steps, &mut x)?;
                q = x as i64;
            }
        }
        if !(0..steps as i64).contains(&q) {
            return Err(malformed("a time of day out of range"));
        }
        let mut mi = (q * g) as u64;
        let lv = at(&tc.level, rc);
        put(&mut tc.level, rc, if pq.is_none() { (mi as i64) << 4 } else { lv + ((((mi as i64) << 4) - lv) >> 2) });
        tc.last_mi = mi as u16;
        if secs {
            self.cx.uni(60, &mut se)?;
        } else {
            se = 0;
        }
        let o = toff(*t);
        let p = self.pred_off(day);
        let mut oo = o as u64;
        if p != TNONE {
            let mut same = o == p;
            self.cx.bit(&mut tc.off, &[0], 0, &mut same)?;
            if same {
                oo = p as u64;
            } else {
                self.cx.uni(120, &mut oo)?;
            }
        } else {
            self.cx.uni(120, &mut oo)?;
        }
        if oo == 60 || oo >= 120 {
            return Err(malformed("a UTC offset -00:00"));
        }
        put(&mut self.day_off, day, oo as u8);
        self.last_off = oo as u32;
        mi = mi.min(1439);
        *t = tpack((mi * 60 + se) as u32, oo as u32);
        Ok(())
    }

    /// The times of one series (FORMAT.md 4.11): whether it has any; then either one time
    /// shared by every fact, or per fact a has-time flag and the time.
    fn time_block(&mut self, tc: &mut TimeCm, key: TKey, idx: &mut [u32], day: &mut [u16]) -> R<()> {
        let nf = self.time_facts(key, idx, day);
        if nf == 0 {
            return Ok(());
        }
        self.tb(C_TIMES, -1);
        let first = self.tm_get(key, at(idx, 0));
        let (mut has, mut shared, mut secs) = (false, true, false);
        if I::ENC {
            for f in 0..nf {
                let t = self.tm_get(key, at(idx, f));
                has |= t != TNONE;
                shared &= t == first;
                secs |= t != TNONE && tsecs(t) % 60 != 0;
            }
            shared &= first != TNONE;
        }
        self.cx.bit(&mut tc.has, &[0], 0, &mut has)?;
        let (mut ntimed, mut one) = (0usize, TNONE);
        if has {
            self.cx.bit(&mut tc.shared, &[0], 0, &mut shared)?;
            self.cx.bit(&mut tc.secs, &[0], 0, &mut secs)?;
            tc.pk = 4;
            tc.grid = 1;
            if shared {
                let mut t = first;
                self.code_time(tc, TNONE, 0, at(day, 0) as usize, secs, &mut t)?;
                for f in 0..nf {
                    let d = at(day, f) as usize;
                    put(&mut self.day_off, d, toff(t) as u8);
                    self.day_ref_add(d, (tsecs(t) / 60) as u16);
                    if !I::ENC {
                        self.tm_set(key, at(idx, f), t)?;
                    }
                }
                ntimed = nf;
                one = t;
            } else {
                // the grid of minutes: the gcd of the timed facts' minutes of day (0: all on the hour 00:00)
                let mut gq = 0u64;
                if I::ENC {
                    for f in 0..nf {
                        let t = self.tm_get(key, at(idx, f));
                        if t != TNONE {
                            gq = gcd(gq, (tsecs(t) / 60) as u64);
                        }
                    }
                }
                let mut gv = gq.min(1440).max(1) - 1;
                self.ui(IC_TGRID, 11, &mut gv)?;
                if gv >= 1440 {
                    return Err(malformed("a time grid over a day"));
                }
                tc.grid = gv as u32 + 1;
                // the previous time of the day's first entries and of later ones; the day reference
                // (another series' time that day) is updated once the series' day is done
                let (mut prev, mut ph) = ([TNONE; 2], 2u32);
                let (mut pend, mut np, mut pd) = ([0u16; 4], 0usize, 0usize);
                for f in 0..nf {
                    let i = at(idx, f);
                    let d = at(day, f) as usize;
                    let rc = (f > 0 && at(day, f - 1) as usize == d) as usize;
                    if rc == 0 {
                        for &mi in pend.iter().take(np) {
                            self.day_ref_add(pd, mi);
                        }
                        np = 0;
                        pd = d;
                    }
                    let mut t = if I::ENC { self.tm_get(key, i) } else { TNONE };
                    let mut h = t != TNONE;
                    self.cx.bit(&mut tc.fact, &[0, ph], 0, &mut h)?;
                    ph = h as u32;
                    if h {
                        self.code_time(tc, at(&prev, rc), rc, d, secs, &mut t)?;
                        if !I::ENC {
                            self.tm_set(key, i, t)?;
                        }
                        put(&mut prev, rc, t);
                        if np < 4 {
                            put(&mut pend, np, tc.last_mi);
                            np += 1;
                        }
                        ntimed += 1;
                    }
                }
                for &mi in pend.iter().take(np) {
                    self.day_ref_add(pd, mi);
                }
            }
        }
        if T::ON {
            match key {
                TKey::B(s) => self.desc.s(at(&TIMED_NAMES, s)),
                TKey::C(ci) => {
                    self.desc.s(b"custom ");
                    let g = self.m.custom.get(ci).map(|c| c.code).unwrap_or(0);
                    self.describe_concept(g);
                }
                TKey::A => self.desc.s(b"answers"),
                TKey::P => self.desc.s(b"procedures"),
            }
            self.desc.s(b" times of day: ");
            if ntimed == 0 {
                self.desc.s(b"none");
            } else {
                self.desc.u(ntimed as u64);
                self.desc.s(b" of ");
                self.desc.u(nf as u64);
                self.desc.s(if nf == 1 { b" fact" as &[u8] } else { b" facts" });
                if one != TNONE && nf > 1 {
                    self.desc.s(b", all at ");
                    crate::parse::push_tod(&mut self.desc, one);
                }
            }
        }
        self.te(false);
        Ok(())
    }

    /// Every series' times, in a fixed order: the built-in series, the custom series,
    /// answers, then procedures inside the window.
    fn times(&mut self) -> R<()> {
        if !self.times_on {
            return Ok(());
        }
        let mut tc = TimeCm {
            has: self.cm(1, &[1])?,
            shared: self.cm(1, &[1])?,
            secs: self.cm(1, &[1])?,
            fact: self.cm(1, &[1, 3])?,
            kind: self.cm(tree_nodes(4), &[1, 10])?,
            sign: self.cm(1, &[1])?,
            off: self.cm(1, &[1])?,
            pk: 4,
            level: [0; 2],
            last_mi: 0,
            grid: 1,
        };
        let cap = 2 * MAX_FACTS + MAXD + MAX_PR;
        let idx: &'static mut [u32] = alloc(self.mem, cap)?;
        let day: &'static mut [u16] = alloc(self.mem, cap)?;
        for k in 0..NTIMED {
            self.time_block(&mut tc, TKey::B(k), idx, day)?;
        }
        for ci in 0..self.m.ncustom.min(MAX_CUSTOM) {
            self.time_block(&mut tc, TKey::C(ci), idx, day)?;
        }
        self.time_block(&mut tc, TKey::A, idx, day)?;
        self.time_block(&mut tc, TKey::P, idx, day)?;
        Ok(())
    }

    /* ---------------- descriptions ---------------- */
    pub fn describe_concept(&mut self, g: u32) {
        if !T::ON {
            return;
        }
        let sys = self.cs.sys_of(g);
        match sys {
            0 => self.desc.s(b"SNOMED CT "),
            1 => self.desc.s(b"LOINC "),
            2 => self.desc.s(b"RxNorm "),
            _ => {
                let u = self.cs.system_uri(sys);
                let tail = u.iter().rposition(|&c| c == b'/' || c == b':').map(|p| p + 1).unwrap_or(0);
                let t = u.get(tail..).unwrap_or(&[]);
                self.desc.s(t);
                self.desc.byte(b'|');
            }
        }
        let c = self.cs.code_of(g);
        self.desc.s(trunc_utf8(c, 60));
        if let Some(l) = self.cs.label_of(g) {
            self.desc.s(b" (\"");
            self.desc.s(trunc_utf8(l, 60));
            self.desc.s(b"\")");
        }
    }
}

pub fn insertion_sort<T: Copy + Default>(a: &mut [T], n: usize, less: impl Fn(T, T) -> bool) {
    let n = n.min(a.len());
    for i in 1..n {
        let x = at(a, i);
        let mut j = i;
        while j > 0 && less(x, at(a, j - 1)) {
            let y = at(a, j - 1);
            put(a, j, y);
            j -= 1;
        }
        put(a, j, x);
    }
}
