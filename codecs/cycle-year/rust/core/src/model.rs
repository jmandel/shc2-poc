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
pub const IV_CUSTOM: u8 = 15;
pub const PR_CUSTOM: u8 = 5;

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
    pub pr_day: &'static mut [u16],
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
        Ok(Model {
            patient: Patient::default(),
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
            pr_day: alloc(m, MAX_PR)?,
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
            for s in self.coded.iter() {
                c += (at(s, d) != 0) as usize;
            }
        }
        c += self.nitems; // symptoms, medications and custom coded sets
        c += self.niv + self.npr;
        for cs in self.custom.iter().take(self.ncustom) {
            if cs.shape != SH_CODED {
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
