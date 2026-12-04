//! The in-memory model: the same information as `CycleYear` in `model.ts`,
//! with concepts as ids into a `Concepts` table.

use crate::concepts::{Concepts, Sref};
use crate::util::*;

pub const MAXD: usize = 400;
pub const MAX_FACTS: usize = 20_000;
pub const MAX_IV: usize = 256;
pub const MAX_PR: usize = 512;
pub const MAX_CUSTOM: usize = 32;
/// Entries of one series on one day are not limited apart from the fact limit; this is the
/// size of per-day scratch (a day's set items and their repeats).
pub const DAY_CAP: usize = 2 * MAX_FACTS + 2;
/// One entry while a day is being read or ordered: value, time, input position.
#[derive(Clone, Copy, Default)]
pub struct Ent {
    pub v: i64,
    pub t: u32,
    pub j: u32,
}
impl Pod for Ent {}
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
/// Time of day not recorded.
pub const TNONE: u32 = u32::MAX;
/// Built-in series that can carry times of day (`TIMED_SERIES`), in canonical order.
pub const NTIMED: usize = 16;
pub const T_BLEEDING: usize = 0;
pub const T_VOLUME: usize = 1;
pub const T_PAIN: usize = 2;
pub const T_SYMPTOMS: usize = 3;
pub const T_BBT: usize = 4;
pub const T_SKINTEMP: usize = 5;
pub const T_CODED0: usize = 6; // ..=12
pub const T_SLEEP: usize = 13;
pub const T_PILL: usize = 14;
pub const T_MEDS: usize = 15;
pub const TIMED_NAMES: [&[u8]; NTIMED] = [
    b"bleeding", b"volume", b"pain", b"symptoms", b"bbt", b"skinTemp", b"mucus", b"ovulationTest", b"progesteroneTest", b"pregnancyTest",
    b"sex", b"mood", b"energy", b"sleep", b"pill", b"medications",
];
/// A time of day packed: seconds since midnight (0..86399) in bits 0..17, the
/// offset index (sign·60 + hours·4 + quarter, 0..119, not 60) in bits 17..24.
pub fn tpack(secs: u32, off: u32) -> u32 {
    (off << 17) | secs
}
pub fn tsecs(t: u32) -> u32 {
    t & 0x1_FFFF
}
pub fn toff(t: u32) -> u32 {
    (t >> 17) & 0x7F
}
/// A growable-on-first-use per-day (or per-entry) array of times.
pub fn tget(a: &[u32], i: usize) -> u32 {
    match a.get(i) {
        Some(v) => *v,
        None => TNONE,
    }
}
/// Series keys of entries: the built-in per-day series 0..16 (the T_* order), then
/// custom series 16 + their index.
pub const NKEY: usize = NTIMED + MAX_CUSTOM;
/// One entry of a per-day series beyond the day's first canonical entry (for a set
/// series: an item that repeats). `val` as the series stores it (a components reading:
/// the index of its first value in `Model::ex_cv`); `tm` its time of day or TNONE.
#[derive(Clone, Copy, Default)]
pub struct Ex {
    pub key: u8,
    pub day: u16,
    pub val: i64,
    pub tm: u32,
}
impl Pod for Ex {}
/// The offset of a packed time in seconds east of UTC.
pub fn toff_secs(t: u32) -> i64 {
    let o = toff(t) as i64;
    let a = (o % 60) / 4 * 3600 + (o % 4) * 900;
    if o >= 60 {
        -a
    } else {
        a
    }
}
/// The canonical order of two times of entries: none first, then by instant, then by local time.
pub fn tm_cmp(a: u32, b: u32) -> core::cmp::Ordering {
    use core::cmp::Ordering::*;
    match (a == TNONE, b == TNONE) {
        (true, true) => Equal,
        (true, false) => Less,
        (false, true) => Greater,
        _ => {
            let ia = tsecs(a) as i64 - toff_secs(a);
            let ib = tsecs(b) as i64 - toff_secs(b);
            ia.cmp(&ib).then(tsecs(a).cmp(&tsecs(b)))
        }
    }
}
/// The largest |v| of a quantity at a scale: the value v / 10^scale is below 10^9 (model.ts quantityLimit).
pub fn qty_max(scale: u32) -> i64 {
    10i64.pow(9 + scale.min(6)) - 1
}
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
    /// times of day per day; empty until set
    pub tm: &'static mut [u32],
    /// the index this series had when its entries were read (entry keys use it until normalize)
    pub uid: u8,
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
    /// times of day of the built-in series (TIMED_NAMES order), per day; empty until set
    pub tm: [&'static mut [u32]; NTIMED],
    /// times of day of answers and procedures, per entry
    pub ans_tm: Grow<u32>,
    pub pr_tm: &'static mut [u32],
    /// entries beyond each day's first (sorted by key, day, canonical order once normalized)
    pub ex: Grow<Ex>,
    /// component readings of entries in `ex`
    pub ex_cv: Grow<i64>,
    /// times of day of set items, parallel to `items`; empty until set
    pub item_tm: &'static mut [u32],
    /// `ex` index by (key, day): entries of key k on day d are ex[off[k*(MAXD+1)+d]..off[..+1]]
    pub ex_off: &'static mut [u32],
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
        let pr_tm: &'static mut [u32] = alloc(m, MAX_PR)?;
        pr_tm.fill(TNONE);
        Ok(Model {
            patient: Patient::default(),
            tm: core::array::from_fn(|_| <&mut [u32]>::default()),
            ans_tm: Grow::new(),
            pr_tm,
            ex: Grow::new(),
            ex_cv: Grow::new(),
            item_tm: <&mut [u32]>::default(),
            ex_off: <&mut [u32]>::default(),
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
                tm: <&mut [u32]>::default(),
                uid: 0,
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
            c.tm = <&mut [u32]>::default();
            c.uid = i as u8;
        }
        self.ncustom += 1;
        Ok(i)
    }
    /// Sets the time of day of built-in series k on day d (allocating the series' times).
    pub fn set_tm<M: Mem>(&mut self, m: &mut M, k: usize, d: usize, t: u32) -> R<()> {
        let Some(a) = self.tm.get_mut(k) else { return Ok(()) };
        if a.is_empty() {
            let v: &'static mut [u32] = alloc(m, MAXD)?;
            v.fill(TNONE);
            *a = v;
        }
        put(a, d, t);
        Ok(())
    }
    /// Sets the time of day of custom series ci on day d.
    pub fn set_ctm<M: Mem>(&mut self, m: &mut M, ci: usize, d: usize, t: u32) -> R<()> {
        let Some(c) = self.custom.get_mut(ci) else { return Ok(()) };
        if c.tm.is_empty() {
            let v: &'static mut [u32] = alloc(m, MAXD)?;
            v.fill(TNONE);
            c.tm = v;
        }
        put(c.tm, d, t);
        Ok(())
    }
    /// Whether built-in timed series k has a value on day d.
    pub fn has_value(&self, k: usize, d: usize) -> bool {
        match k {
            T_BLEEDING => at(self.bleeding, d) != 0,
            T_VOLUME => at(self.volume, d) != NONE16,
            T_PAIN => at(self.pain, d) != 0,
            T_SYMPTOMS => !self.day_items(&self.symptoms, d).is_empty(),
            T_BBT => self.bbt_on && at(self.bbt, d) != 0,
            T_SKINTEMP => self.st_on && at(self.st, d) != STNONE,
            T_SLEEP => at(self.sleep, d) != NONE16,
            T_PILL => at(self.pill, d) != 0,
            T_MEDS => !self.day_items(&self.meds, d).is_empty(),
            _ => self.coded.get(k.wrapping_sub(T_CODED0)).map(|s| at(s, d) != 0).unwrap_or(false),
        }
    }
    /// Whether custom series ci has a value on day d.
    pub fn custom_has(&self, ci: usize, d: usize) -> bool {
        match self.custom.get(ci) {
            Some(c) => match c.shape {
                SH_BOOL => matches!(at(c.v, d), 1 | 2),
                SH_QTY => at(c.v, d) != QNONE,
                SH_CODED => !self.day_items(&c.set, d).is_empty(),
                _ => c.reading(d),
            },
            None => false,
        }
    }
    /// Whether any fact on the card has a time of day.
    pub fn any_times(&self) -> bool {
        let n = (self.days as usize).min(MAXD);
        self.tm.iter().any(|a| a.iter().take(n).any(|&t| t != TNONE))
            || self.custom.iter().take(self.ncustom).any(|c| c.tm.iter().take(n).any(|&t| t != TNONE))
            || self.ans_tm.as_slice().iter().any(|&t| t != TNONE)
            || self.pr_tm.iter().take(self.npr).any(|&t| t != TNONE)
            || self.item_tm.iter().take(self.nitems).any(|&t| t != TNONE)
            || self.ex.as_slice().iter().any(|e| e.tm != TNONE)
    }
    /// Whether series `key` is a set series (symptoms, medications, custom coded).
    pub fn is_set(&self, key: usize) -> bool {
        key == T_SYMPTOMS || key == T_MEDS || (key >= NTIMED && self.custom.get(key - NTIMED).map(|c| c.shape == SH_CODED).unwrap_or(false))
    }
    /// Whether series `key` is a components series.
    pub fn is_comp(&self, key: usize) -> bool {
        key >= NTIMED && self.custom.get(key - NTIMED).map(|c| c.shape == SH_COMP).unwrap_or(false)
    }
    /// The set of a set series.
    pub fn set_of(&self, key: usize) -> Option<&SetS> {
        match key {
            T_SYMPTOMS => Some(&self.symptoms),
            T_MEDS => Some(&self.meds),
            _ if key >= NTIMED => self.custom.get(key - NTIMED).filter(|c| c.shape == SH_CODED).map(|c| &c.set),
            _ => None,
        }
    }
    /// The first (base) value of single-valued series `key` on day d, as stored; None if none.
    pub fn base_get(&self, key: usize, d: usize) -> Option<i64> {
        let v: i64 = match key {
            T_BLEEDING => at(self.bleeding, d) as i64,
            T_VOLUME => return Some(at(self.volume, d)).filter(|&v| v != NONE16).map(|v| v as i64),
            T_PAIN => at(self.pain, d) as i64,
            T_BBT => at(self.bbt, d) as i64,
            T_SKINTEMP => return Some(at(self.st, d)).filter(|&v| v != STNONE).map(|v| v as i64),
            T_SLEEP => return Some(at(self.sleep, d)).filter(|&v| v != NONE16).map(|v| v as i64),
            T_PILL => at(self.pill, d) as i64,
            T_SYMPTOMS | T_MEDS => 0,
            _ if key < NTIMED => self.coded.get(key - T_CODED0).map(|s| at(s, d) as i64).unwrap_or(0),
            _ => {
                let c = self.custom.get(key - NTIMED)?;
                return match c.shape {
                    SH_BOOL => Some(at(c.v, d)).filter(|&v| v == 1 || v == 2),
                    SH_QTY => Some(at(c.v, d)).filter(|&v| v != QNONE),
                    _ => None,
                };
            }
        };
        if v == 0 {
            None
        } else {
            Some(v)
        }
    }
    /// Sets the base value of single-valued series `key` on day d (None: not recorded).
    pub fn base_set(&mut self, key: usize, d: usize, v: Option<i64>) {
        match key {
            T_BLEEDING => put(self.bleeding, d, v.unwrap_or(0) as u8),
            T_VOLUME => put(self.volume, d, v.map(|x| x as u16).unwrap_or(NONE16)),
            T_PAIN => put(self.pain, d, v.unwrap_or(0) as u8),
            T_BBT => put(self.bbt, d, v.unwrap_or(0) as u16),
            T_SKINTEMP => put(self.st, d, v.map(|x| x as i32).unwrap_or(STNONE)),
            T_SLEEP => put(self.sleep, d, v.map(|x| x as u16).unwrap_or(NONE16)),
            T_PILL => put(self.pill, d, v.unwrap_or(0) as u8),
            T_SYMPTOMS | T_MEDS => {}
            _ if key < NTIMED => {
                if let Some(s) = self.coded.get_mut(key - T_CODED0) {
                    put(s, d, v.unwrap_or(0) as u32)
                }
            }
            _ => {
                if let Some(c) = self.custom.get_mut(key - NTIMED) {
                    match c.shape {
                        SH_BOOL => put(c.v, d, v.unwrap_or(0)),
                        SH_QTY => put(c.v, d, v.unwrap_or(QNONE)),
                        _ => {}
                    }
                }
            }
        }
    }
    /// The base time of day of single-valued series `key` on day d.
    pub fn base_tm(&self, key: usize, d: usize) -> u32 {
        if key < NTIMED {
            tget(self.tm.get(key).map(|a| &**a).unwrap_or(&[]), d)
        } else {
            self.custom.get(key - NTIMED).map(|c| tget(c.tm, d)).unwrap_or(TNONE)
        }
    }
    pub fn set_base_tm<M: Mem>(&mut self, m: &mut M, key: usize, d: usize, t: u32) -> R<()> {
        if t == TNONE && self.base_tm(key, d) == TNONE {
            return Ok(());
        }
        if key < NTIMED {
            self.set_tm(m, key, d, t)
        } else {
            self.set_ctm(m, key - NTIMED, d, t)
        }
    }
    /// Time of set item i (pool index).
    pub fn item_tm_get(&self, i: usize) -> u32 {
        tget(self.item_tm, i)
    }
    pub fn set_item_tm<M: Mem>(&mut self, m: &mut M, i: usize, t: u32) -> R<()> {
        if self.item_tm.is_empty() {
            if t == TNONE {
                return Ok(());
            }
            let v: &'static mut [u32] = alloc(m, MAX_FACTS + 1)?;
            v.fill(TNONE);
            self.item_tm = v;
        }
        put(self.item_tm, i, t);
        Ok(())
    }
    /// Builds `ex_off` (requires `ex` sorted by key, then day).
    pub fn index_ex<M: Mem>(&mut self, m: &mut M) -> R<()> {
        if self.ex_off.is_empty() {
            self.ex_off = alloc(m, NKEY * (MAXD + 1) + 1)?;
        }
        let mut i = 0usize;
        for k in 0..NKEY {
            for d in 0..=MAXD {
                put(self.ex_off, k * (MAXD + 1) + d, i as u32);
                if d < MAXD {
                    while i < self.ex.n && self.ex.get(i).key as usize == k && self.ex.get(i).day as usize == d {
                        i += 1;
                    }
                }
            }
        }
        put(self.ex_off, NKEY * (MAXD + 1), i as u32);
        Ok(())
    }
    /// The range in `ex` of key k's entries on day d (after `index_ex`).
    pub fn ex_day(&self, k: usize, d: usize) -> (usize, usize) {
        if self.ex_off.is_empty() || k >= NKEY || d >= MAXD {
            return (0, 0);
        }
        let a = at(self.ex_off, k * (MAXD + 1) + d) as usize;
        let b = at(self.ex_off, k * (MAXD + 1) + d + 1) as usize;
        (a, b.max(a))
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
        for e in self.ex.as_slice() {
            let k = e.key as usize;
            c += if k == T_BLEEDING {
                if e.val == 1 || e.val == 3 {
                    1
                } else {
                    2
                }
            } else if k >= NTIMED && self.custom.get(k - NTIMED).map(|x| x.shape == SH_COMP).unwrap_or(false) {
                let nc = self.custom.get(k - NTIMED).map(|x| x.ncomp).unwrap_or(0);
                (0..nc).filter(|&j| self.ex_cv.get(e.val as usize + j) != QNONE).count()
            } else {
                1
            };
        }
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
