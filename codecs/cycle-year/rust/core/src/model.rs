//! The in-memory model: the same information as `CycleYear` in `model.ts`,
//! with concepts as ids into a `Concepts` table.

use crate::concepts::{Concepts, Sref};
use crate::util::*;

pub const MAXD: usize = 400;
pub const MAX_FACTS: usize = 20_000;
pub const MAX_IV: usize = 256;
pub const MAX_PR: usize = 512;
pub const MAX_CUSTOM: usize = 32;
pub const MAX_SET: usize = 64;
pub const MAX_LABELS: usize = 512;
/// Flag on a coded-series value: the low bits are a concept id (an escape).
pub const ESC: u32 = 1 << 31;
/// Flag on a medication set item: status not-taken.
pub const MISSED: u32 = 1 << 31;
pub const NONE16: u16 = 0xFFFF;
pub const QNONE: i64 = i64::MIN;
pub const SH_BOOL: u8 = 0;
pub const SH_CODED: u8 = 1;
pub const SH_QTY: u8 = 2;
/// A reading of several components (`shape: "components"`).
pub const SH_COMP: u8 = 3;
/// Components per series (`LIMITS.maxComponents`).
pub const MAX_COMP: usize = 16;
pub const IV_CUSTOM: u8 = 15;
pub const PR_CUSTOM: u8 = 13;
/// Skin temperature not recorded.
pub const STNONE: i32 = i32::MIN;
/// Number of coverage series names; a coverage entry's series is a name index below
/// this, or ESC | concept id.
pub const NCOV: u32 = 17;
/// Skin temperature ranges in hundredths by (kind, unit) (`SKIN_TEMP_RANGE`).
pub fn skin_range(kind: u8, unit: u8) -> (i64, i64) {
    match (kind, unit) {
        (0, 0) => (-500, 500),
        (0, _) => (-900, 900),
        (_, 0) => (2500, 4000),
        _ => (7700, 10400),
    }
}

/// A list that grows (doubling) in the arena.
pub struct Grow<T: Pod> {
    pub v: &'static mut [T],
    pub n: usize,
}
impl<T: Pod> Grow<T> {
    pub fn new() -> Self {
        Grow { v: <&mut [T]>::default(), n: 0 }
    }
    pub fn push<M: Mem>(&mut self, m: &mut M, x: T) -> R<()> {
        if self.n >= self.v.len() {
            let nv: &'static mut [T] = alloc(m, (self.v.len() * 2).max(16))?;
            for (d, s) in nv.iter_mut().zip(self.v.iter()) {
                *d = *s;
            }
            self.v = nv;
        }
        put(self.v, self.n, x);
        self.n += 1;
        Ok(())
    }
    #[inline]
    pub fn get(&self, i: usize) -> T {
        at(self.v, i)
    }
    #[inline]
    pub fn set(&mut self, i: usize, x: T) {
        put(self.v, i, x)
    }
    pub fn as_slice(&self) -> &[T] {
        self.v.get(..self.n).unwrap_or(&[])
    }
}

/// A per-day set series: day d's items are items[off[d]..off[d+1]].
pub struct SetS {
    pub off: &'static mut [u32],
}
impl SetS {
    pub fn new<M: Mem>(m: &mut M) -> R<SetS> {
        Ok(SetS { off: alloc(m, MAXD + 1)? })
    }
    pub fn range(&self, d: usize) -> (usize, usize) {
        let a = at(self.off, d) as usize;
        let b = at(self.off, d + 1) as usize;
        (a, b.max(a))
    }
}

pub struct Custom {
    pub code: u32,
    pub shape: u8,
    pub unit: Sref,
    pub scale: u32,
    /// boolean: 0 not recorded, 1 false, 2 true; quantity: QNONE or the integer
    pub v: &'static mut [i64],
    pub set: SetS,
    /// components (shape SH_COMP), allocated on the first: code, shape (SH_BOOL /
    /// SH_CODED / SH_QTY), unit, scale; their values in `cv`, MAXD per component
    pub ncomp: usize,
    pub comp: &'static mut [Comp],
    pub cv: &'static mut [i64],
}
/// One component of a components series. Values (in `Custom::cv`): QNONE not
/// recorded; boolean 0 false / 1 true; coded the concept id; quantity the integer.
#[derive(Clone, Copy, Default)]
pub struct Comp {
    pub code: u32,
    pub shape: u8,
    pub unit: Sref,
    pub scale: u32,
}
impl Pod for Comp {}
impl Custom {
    #[inline]
    pub fn k(&self, k: usize) -> Comp {
        at(self.comp, k)
    }
    #[inline]
    pub fn cval(&self, k: usize, d: usize) -> i64 {
        match self.cv.get(k * MAXD + d) {
            Some(v) => *v,
            None => QNONE,
        }
    }
    #[inline]
    pub fn set_cval(&mut self, k: usize, d: usize, v: i64) {
        put(self.cv, k * MAXD + d, v)
    }
    /// Whether day d has a reading (components: any component recorded).
    pub fn reading(&self, d: usize) -> bool {
        (0..self.ncomp).any(|k| self.cval(k, d) != QNONE)
    }
    /// Swaps components a and b with their values.
    pub fn swap_comp(&mut self, a: usize, b: usize) {
        let (x, y) = (self.k(a), self.k(b));
        put(self.comp, a, y);
        put(self.comp, b, x);
        for d in 0..MAXD {
            let (u, v) = (self.cval(a, d), self.cval(b, d));
            self.set_cval(a, d, v);
            self.set_cval(b, d, u);
        }
    }
    /// Adds a component slot (storage allocated with the first).
    pub fn add_comp<M: Mem>(&mut self, m: &mut M) -> R<usize> {
        if self.ncomp >= MAX_COMP {
            return Err(malformed("more than 16 components"));
        }
        if self.comp.is_empty() {
            self.comp = alloc(m, MAX_COMP)?;
            let cv: &'static mut [i64] = alloc(m, MAX_COMP * MAXD)?;
            cv.fill(QNONE);
            self.cv = cv;
        }
        let k = self.ncomp;
        put(self.comp, k, Comp::default());
        self.ncomp += 1;
        Ok(k)
    }
}

/// Optional identity (model.ts `PatientInfo`).
#[derive(Clone, Copy, Default)]
pub struct Patient {
    pub on: bool,
    pub family: Option<Sref>,
    pub given: [Sref; 3],
    pub ngiven: usize,
    /// 0 none, 1 YYYY, 2 YYYY-MM, 3 YYYY-MM-DD
    pub bform: u8,
    pub by: u32,
    pub bm: u32,
    pub bd: u32,
}
impl Patient {
    /// The birth date as text.
    pub fn birth(&self, b: &mut [u8; 10]) -> usize {
        let y = self.by.min(9999);
        let d4 = [y / 1000, y / 100 % 10, y / 10 % 10, y % 10];
        for (i, x) in d4.iter().enumerate() {
            put(b, i, b'0' + *x as u8);
        }
        if self.bform == 1 {
            return 4;
        }
        put(b, 4, b'-');
        put(b, 5, b'0' + (self.bm / 10 % 10) as u8);
        put(b, 6, b'0' + (self.bm % 10) as u8);
        if self.bform == 2 {
            return 7;
        }
        put(b, 7, b'-');
        put(b, 8, b'0' + (self.bd / 10 % 10) as u8);
        put(b, 9, b'0' + (self.bd % 10) as u8);
        10
    }
}

pub struct Model {
    pub patient: Patient,
    /// the sender coarsened or left out data to fit a size (Bundle tag SUBSETTED)
    pub reduced: bool,
    /// the source application (a Device): name, optional version
    pub src_on: bool,
    pub src_name: Sref,
    pub src_ver: Option<Sref>,
    /// conditions: concept, status (0 not stated, 1 active, 2 resolved), onset date key (0 none)
    pub cond: Grow<u32>,
    pub cond_status: Grow<u8>,
    pub cond_onset: Grow<u32>,
    /// coverage: series (name index < NCOV, or ESC | concept), day range, status index
    pub cov_series: Grow<u32>,
    pub cov_start: Grow<u16>,
    pub cov_end: Grow<u16>,
    pub cov_status: Grow<u8>,
    /// answers: day, question index, value (coded: answer index + 1 or ESC | concept; else the integer)
    pub ans_day: Grow<u16>,
    pub ans_q: Grow<u8>,
    pub ans_val: Grow<u32>,
    /// whole mL or NONE16
    pub volume: &'static mut [u16],
    /// skin temperature: kind (0 deviation, 1 absolute), unit (0 Cel, 1 [degF]), hundredths or STNONE
    pub st_on: bool,
    pub st_kind: u8,
    pub st_unit: u8,
    pub st: &'static mut [i32],
    pub start: u32,
    pub days: u32,
    /// 0 not recorded, 1..=7 index into BLEEDING + 1
    pub bleeding: &'static mut [u8],
    /// 0 not recorded, v + 1
    pub pain: &'static mut [u8],
    /// 0 not recorded, 1..=K level + 1, or ESC | concept id
    pub coded: [&'static mut [u32]; 7],
    /// minutes or NONE16
    pub sleep: &'static mut [u16],
    /// 0 not recorded, 1 taken, 2 missed
    pub pill: &'static mut [u8],
    pub bbt_on: bool,
    /// 0 Cel, 1 [degF]
    pub bbt_unit: u8,
    /// minutes after midnight, or -1
    pub bbt_time: i32,
    /// sign * 60 + hours * 4 + quarter (0..119), or -1
    pub bbt_off: i32,
    /// hundredths, 0 = not recorded
    pub bbt: &'static mut [u16],
    pub symptoms: SetS,
    pub meds: SetS,
    pub items: &'static mut [u32],
    pub nitems: usize,
    pub niv: usize,
    pub iv_start: &'static mut [u16],
    pub iv_end: &'static mut [u16],
    pub iv_kind: &'static mut [u8],
    pub iv_code: &'static mut [u32],
    pub iv_val: &'static mut [u32],
    pub npr: usize,
    /// date key (util::pdate_*): a full date inside the window, any precision before it
    pub pr_date: &'static mut [u32],
    pub pr_kind: &'static mut [u8],
    pub pr_code: &'static mut [u32],
    pub ncustom: usize,
    pub custom: [Custom; MAX_CUSTOM],
}

impl Model {
    pub fn new<M: Mem>(m: &mut M) -> R<Model> {
        let mut coded: [&'static mut [u32]; 7] = core::array::from_fn(|_| <&mut [u32]>::default());
        for c in coded.iter_mut() {
            *c = alloc(m, MAXD)?;
        }
        let sleep: &'static mut [u16] = alloc(m, MAXD)?;
        sleep.fill(NONE16);
        let volume: &'static mut [u16] = alloc(m, MAXD)?;
        volume.fill(NONE16);
        let st: &'static mut [i32] = alloc(m, MAXD)?;
        st.fill(STNONE);
        Ok(Model {
            patient: Patient::default(),
            reduced: false,
            src_on: false,
            src_name: Sref::default(),
            src_ver: None,
            cond: Grow::new(),
            cond_status: Grow::new(),
            cond_onset: Grow::new(),
            cov_series: Grow::new(),
            cov_start: Grow::new(),
            cov_end: Grow::new(),
            cov_status: Grow::new(),
            ans_day: Grow::new(),
            ans_q: Grow::new(),
            ans_val: Grow::new(),
            volume,
            st_on: false,
            st_kind: 0,
            st_unit: 0,
            st,
            start: 0,
            days: 1,
            bleeding: alloc(m, MAXD)?,
            pain: alloc(m, MAXD)?,
            coded,
            sleep,
            pill: alloc(m, MAXD)?,
            bbt_on: false,
            bbt_unit: 0,
            bbt_time: -1,
            bbt_off: -1,
            bbt: alloc(m, MAXD)?,
            symptoms: SetS::new(m)?,
            meds: SetS::new(m)?,
            items: alloc(m, MAX_FACTS + 1)?,
            nitems: 0,
            niv: 0,
            iv_start: alloc(m, MAX_IV)?,
            iv_end: alloc(m, MAX_IV)?,
            iv_kind: alloc(m, MAX_IV)?,
            iv_code: alloc(m, MAX_IV)?,
            iv_val: alloc(m, MAX_IV)?,
            npr: 0,
            pr_date: alloc(m, MAX_PR)?,
            pr_kind: alloc(m, MAX_PR)?,
            pr_code: alloc(m, MAX_PR)?,
            ncustom: 0,
            custom: core::array::from_fn(|_| Custom {
                code: 0,
                shape: 0,
                unit: Sref::default(),
                scale: 0,
                v: <&mut [i64]>::default(),
                set: SetS { off: <&mut [u32]>::default() },
                ncomp: 0,
                comp: <&mut [Comp]>::default(),
                cv: <&mut [i64]>::default(),
            }),
        })
    }
    /// Adds a custom series slot (storage allocated now).
    pub fn add_custom<M: Mem>(&mut self, m: &mut M) -> R<usize> {
        if self.ncustom >= MAX_CUSTOM {
            return Err(malformed("more than 32 custom series"));
        }
        let i = self.ncustom;
        let v: &'static mut [i64] = alloc(m, MAXD)?;
        v.fill(QNONE);
        let set = SetS::new(m)?;
        if let Some(c) = self.custom.get_mut(i) {
            c.v = v;
            c.set = set;
            c.code = 0;
            c.shape = 0;
            c.unit = Sref::default();
            c.scale = 0;
            c.ncomp = 0;
            c.comp = <&mut [Comp]>::default();
            c.cv = <&mut [i64]>::default();
        }
        self.ncustom += 1;
        Ok(i)
    }
    /// Appends an item to the shared set pool.
    pub fn push_item(&mut self, v: u32) -> R<()> {
        if self.nitems >= MAX_FACTS {
            return Err(malformed("the model has more than 20000 facts (limit 20000); the Bundle would exceed the codec output limit"));
        }
        put(self.items, self.nitems, v);
        self.nitems += 1;
        Ok(())
    }
    pub fn day_items(&self, s: &SetS, d: usize) -> &[u32] {
        let (a, b) = s.range(d);
        self.items.get(a..b).unwrap_or(&[])
    }
    /// Number of facts (Bundle entries minus the window), as `countFacts`.
    pub fn count_facts(&self) -> usize {
        let n = self.days as usize;
        let mut c = 0usize;
        for d in 0..n {
            let b = at(self.bleeding, d);
            if b != 0 {
                c += if b == 1 || b == 3 { 1 } else { 2 };
            }
            c += (at(self.pain, d) != 0) as usize;
            c += (self.bbt_on && at(self.bbt, d) != 0) as usize;
            c += (at(self.sleep, d) != NONE16) as usize;
            c += (at(self.pill, d) != 0) as usize;
            c += (at(self.volume, d) != NONE16) as usize;
            c += (self.st_on && at(self.st, d) != STNONE) as usize;
            for s in self.coded.iter() {
                c += (at(s, d) != 0) as usize;
            }
        }
        c += self.nitems; // symptoms, medications and custom coded sets
        c += self.niv + self.npr + self.cond.n + self.cov_series.n + self.ans_q.n;
        for cs in self.custom.iter().take(self.ncustom) {
            if cs.shape == SH_COMP {
                for k in 0..cs.ncomp {
                    c += (0..n).filter(|&d| cs.cval(k, d) != QNONE).count();
                }
            } else if cs.shape != SH_CODED {
                for d in 0..n {
                    let v = at(cs.v, d);
                    c += if cs.shape == SH_BOOL { (v == 1 || v == 2) as usize } else { (v != QNONE) as usize };
                }
            }
        }
        c
    }
}

/// Everything about one card in memory.
pub struct Card {
    pub m: Model,
    pub cs: Concepts,
}
