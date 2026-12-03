//! `validate` (the checks that need the whole model) and `normalize`, on the
//! in-memory model. The parser has already checked types, ranges and concept
//! syntax for JSON input; a decoded model is checked here in full.

use crate::concepts::{rank_key, Concepts};
use crate::model::*;
use crate::parse::{label_problem, Errs};
use crate::util::*;
use crate::vocab;
use crate::walk::insertion_sort;

fn concept_ok(cs: &Concepts, g: u32) -> Result<(), &'static str> {
    let sys = cs.sys_of(g);
    let code = cs.code_of(g);
    if core::str::from_utf8(code).is_err() {
        return Err("a code is not valid UTF-8");
    }
    if sys == vocab::SCT {
        return match sctid_problem(code) {
            Some(p) => Err(p),
            None => Ok(()),
        };
    }
    if code.is_empty() {
        return Err("code is empty");
    }
    if count_chars(code) > 128 {
        return Err("code has more than 128 characters");
    }
    if has_bad_char(code) {
        return Err("code contains a control character or an unpaired surrogate");
    }
    if bad_code_space(code) {
        return Err("code must have no leading, trailing, repeated or non-space whitespace (FHIR code syntax)");
    }
    if let Some(l) = cs.label_of(g) {
        if core::str::from_utf8(l).is_err() {
            return Err("a label is not valid UTF-8");
        }
        if let Some(p) = label_problem(l) {
            return Err(p);
        }
        if Concepts::is_well_known(sys) || crate::parse::is_vital_signs_category(cs, g) {
            return Err("a label on a built-in concept or a concept in a well-known terminology");
        }
    }
    Ok(())
}

fn is_obs(cs: &Concepts, g: u32, from: usize, to: usize) -> bool {
    cs.obs_g.iter().enumerate().any(|(i, &o)| i >= from && i <= to && o == g)
}
fn is_vital(cs: &Concepts, g: u32) -> bool {
    cs.sys_of(g) == vocab::LOINC && vocab::is_vital_sign_loinc(cs.code_of(g))
}

/// The whole-model checks of `validate`. Errors go to `e` with validate's paths.
pub fn validate(m: &Model, cs: &Concepts, e: &mut Errs, decoded: bool) {
    use crate::parse::rank;
    let n = m.days as usize;
    if decoded {
        if !(1..=MAXD).contains(&n) {
            e.add(rank::DAYS, -1, |b| b.s(b"days: out of range"));
            return;
        }
        if m.start > MAX_START {
            e.add(rank::START, -1, |b| b.s(b"start: out of range"));
        }
        // each declared system once
        for s in 0..cs.nsys {
            let u = cs.system_uri((vocab::WELL_KNOWN.len() + s) as u16);
            if u.len() > 255 || !system_ok(u) || u.contains(&b'|') {
                e.add(rank::SYMPTOMS, -1, |b| b.s(b"concept: a code system is not an absolute URI of printable ASCII without spaces or \"|\""));
            }
        }
        for g in cs.nbuiltin as u32..cs.n as u32 {
            if let Err(p) = concept_ok(cs, g) {
                e.add(rank::SYMPTOMS, -1, |b| {
                    b.s(b"concept: ");
                    b.s(p.as_bytes());
                });
            }
        }
        for d in 0..n {
            for (s, set) in [(rank::SYMPTOMS, &m.symptoms), (rank::MEDS, &m.meds)] {
                if m.day_items(set, d).len() > MAX_SET {
                    e.add(s, d as i64, |b| b.s(b"set: more than 64 entries on one day"));
                }
            }
        }
        for c in m.custom.iter().take(m.ncustom) {
            if is_obs(cs, c.code, 0, vocab::OBS.len()) {
                e.add(rank::CUSTOM, -1, |b| b.s(b"custom: the code of a built-in series"));
            }
            if is_vital(cs, c.code) {
                e.add(rank::CUSTOM, -1, |b| b.s(b"custom: an R4 vital-sign code"));
            }
            if c.shape == SH_QTY {
                let u = cs.st.get(c.unit);
                if u.is_empty() || u.len() > 64 || !u.iter().all(|&x| (0x21..=0x7e).contains(&x)) {
                    e.add(rank::CUSTOM, -1, |b| b.s(b"custom: unit is not a UCUM code"));
                }
                if c.scale > 6 {
                    e.add(rank::CUSTOM, -1, |b| b.s(b"custom: scale out of range"));
                }
            }
            for d in 0..n {
                if c.shape == SH_CODED && m.day_items(&c.set, d).len() > MAX_SET {
                    e.add(rank::CUSTOM, d as i64, |b| b.s(b"custom: more than 64 entries on one day"));
                }
            }
        }
        for (i, c) in m.custom.iter().take(m.ncustom).enumerate() {
            if m.custom.iter().take(i).any(|x| x.code == c.code) {
                e.add(rank::CUSTOM, -1, |b| b.s(b"custom: two series with one code"));
            }
        }
        for i in 0..m.niv {
            if at(m.iv_kind, i) == IV_CUSTOM {
                let c = at(m.iv_code, i);
                if is_obs(cs, c, 0, vocab::O_CONTRACEPTION - 1) || is_vital(cs, c) {
                    e.add(rank::INTERVALS, -1, |b| b.s(b"intervals: a reserved code"));
                }
            }
        }
    }
    // patient: names (decoded only; parsed ones are checked by the parser), birth date range
    let p = &m.patient;
    if decoded && p.on {
        let names = p.family.iter().chain(p.given.iter().take(p.ngiven));
        for r in names {
            let s = cs.st.get(*r);
            if core::str::from_utf8(s).is_err() || label_problem(s).is_some() || count_chars(s) > 64 {
                e.add(rank::PATIENT, -1, |b| b.s(b"patient: a name is not valid"));
            }
        }
        if p.bform > 3 || (p.bform >= 2 && !(1..=12).contains(&p.bm)) {
            e.add(rank::PATIENT, -1, |b| b.s(b"patient.birthDate: not a date"));
        }
        if p.bform == 3 {
            let mut t = [0u8; 10];
            let n = p.birth(&mut t);
            if parse_date(t.get(..n).unwrap_or(&[])).is_none() {
                e.add(rank::PATIENT, -1, |b| b.s(b"patient.birthDate: not a calendar date"));
            }
        }
    }
    if p.bform > 0 {
        let mut t = [0u8; 10];
        let n = p.birth(&mut t);
        let bd = t.get(..n).unwrap_or(&[]);
        let mut sb = [0u8; 10];
        let (y, mo, da) = civil_from_days(m.start as i64 + EPOCH2000);
        let y = y.clamp(0, 9999) as u32;
        let digits = [y / 1000, y / 100 % 10, y / 10 % 10, y % 10, 10, mo / 10, mo % 10, 10, da / 10, da % 10];
        for (i, d) in digits.iter().enumerate() {
            put(&mut sb, i, if *d == 10 { b'-' } else { b'0' + *d as u8 });
        }
        if bd < &b"1900"[..] || bd > &sb[..] {
            e.add(rank::PATIENT, -1, |b| {
                b.s(b"patient.birthDate: ");
                b.s(bd);
                b.s(b" is not between 1900 and the window start");
            });
        }
    }
    // intervals with the same code and value must not overlap
    for j in 0..m.niv {
        for i in 0..j {
            let same = at(m.iv_code, i) == at(m.iv_code, j) && at(m.iv_val, i) == at(m.iv_val, j);
            if same && at(m.iv_start, i) <= at(m.iv_end, j) && at(m.iv_start, j) <= at(m.iv_end, i) {
                e.add(rank::INTERVALS, -1, |b| {
                    b.s(b"intervals[");
                    b.u(j as u64);
                    b.s(b"]: overlaps intervals[");
                    b.u(i as u64);
                    b.s(b"] with the same code and value");
                });
            }
        }
    }
    // the same procedure twice on one day
    for j in 0..m.npr {
        for i in 0..j {
            if at(m.pr_code, i) == at(m.pr_code, j) && at(m.pr_day, i) == at(m.pr_day, j) {
                let d = at(m.pr_day, j) as i64;
                e.add(rank::PROCEDURES, d, |b| {
                    b.s(b"procedures[");
                    b.u(j as u64);
                    b.s(b"]: the same procedure twice on one day");
                });
            }
        }
    }
    if !e.any() {
        let f = m.count_facts();
        if f > MAX_FACTS {
            e.add(rank::FACTS, -1, |b| {
                b.s(b"the model has ");
                b.u(f as u64);
                b.s(b" facts (limit 20000); the Bundle would exceed the codec output limit");
            });
        }
    }
}

/// Sorts every day of every set series into canonical order (the decoder stores
/// items in coding order).
pub fn sort_sets(m: &mut Model, cs: &Concepts, rank: &[u32]) {
    let n = (m.days as usize).min(MAXD);
    let one = |items: &mut [u32], off: &[u32], table: &[u32]| {
        for d in 0..n {
            let a = at(off, d) as usize;
            let b = (at(off, d + 1) as usize).max(a);
            if let Some(day) = items.get_mut(a..b) {
                sort_day(day, rank, table);
            }
        }
    };
    one(m.items, m.symptoms.off, &cs.sym_g);
    one(m.items, m.meds.off, &cs.med_g);
    for c in m.custom.iter().take(m.ncustom) {
        if c.shape == SH_CODED {
            one(m.items, c.set.off, &[]);
        }
    }
}

/// `normalize`, in place (FORMAT.md 1.2).
pub fn normalize(m: &mut Model, cs: &mut Concepts, rank: &[u32]) {
    let n = (m.days as usize).min(MAXD);
    // days beyond the window are not part of the model
    for d in n..MAXD {
        put(m.bleeding, d, 0);
        put(m.pain, d, 0);
        put(m.pill, d, 0);
        put(m.sleep, d, NONE16);
        put(m.bbt, d, 0);
        for s in m.coded.iter_mut() {
            put(s, d, 0);
        }
    }
    m.bbt_on = m.bbt_on && (0..n).any(|d| at(m.bbt, d) != 0);
    let p = &mut m.patient;
    p.on = p.family.is_some() || p.ngiven > 0 || p.bform > 0;
    if !p.on {
        *p = Patient::default();
    }
    if !m.bbt_on {
        m.bbt_time = -1;
        m.bbt_off = -1;
        m.bbt_unit = 0;
    }
    // escape values equal to a built-in level are written as the level
    for s in 0..7 {
        let nl = vocab::level_concepts(s).len();
        let lv: [u32; 7] = cs.level_g.get(s).copied().unwrap_or([u32::MAX; 7]);
        if let Some(series) = m.coded.get_mut(s) {
            for d in 0..n {
                let v = at(series, d);
                if v & ESC != 0 {
                    let g = v & !ESC;
                    if let Some(k) = lv.iter().take(nl).position(|&b| b == g) {
                        put(series, d, k as u32 + 1);
                    }
                }
            }
        }
    }
    // sets: canonical order within each day
    let sym_tab: [u32; 35] = cs.sym_g;
    let med_tab: [u32; 7] = cs.med_g;
    {
        let sort_set = |items: &mut [u32], off: &[u32], table: &[u32]| {
            for d in 0..n {
                let a = at(off, d) as usize;
                let b = (at(off, d + 1) as usize).max(a);
                if let Some(day) = items.get_mut(a..b) {
                    sort_day(day, rank, table);
                }
            }
        };
        sort_set(m.items, m.symptoms.off, &sym_tab);
        sort_set(m.items, m.meds.off, &med_tab);
        for c in m.custom.iter().take(m.ncustom) {
            if c.shape == SH_CODED {
                sort_set(m.items, c.set.off, &[]);
            }
        }
    }
    // intervals: built-in pairs as kinds, then sorted
    for i in 0..m.niv {
        if at(m.iv_kind, i) == IV_CUSTOM {
            let (c, v) = (at(m.iv_code, i), at(m.iv_val, i));
            for k in 0..vocab::INTERVAL_CODE.len() {
                if at(&cs.iv_code_g, k) == c && at(&cs.iv_val_g, k) == v {
                    put(m.iv_kind, i, k as u8);
                }
            }
        }
    }
    {
        let mut idx = [0u16; MAX_IV];
        for (i, x) in idx.iter_mut().enumerate() {
            *x = i as u16;
        }
        let (st, en, ki, co, va) = (&*m.iv_start, &*m.iv_end, &*m.iv_kind, &*m.iv_code, &*m.iv_val);
        insertion_sort(&mut idx, m.niv, |a, b| {
            let (a, b) = (a as usize, b as usize);
            let o = at(st, a)
                .cmp(&at(st, b))
                .then(at(ki, a).cmp(&at(ki, b)))
                .then_with(|| {
                    if at(ki, a) == IV_CUSTOM && at(ki, b) == IV_CUSTOM {
                        at(rank, at(co, a) as usize).cmp(&at(rank, at(co, b) as usize)).then(at(rank, at(va, a) as usize).cmp(&at(rank, at(va, b) as usize)))
                    } else {
                        core::cmp::Ordering::Equal
                    }
                })
                .then(at(en, a).cmp(&at(en, b)));
            o == core::cmp::Ordering::Less
        });
        permute(m.iv_start, &idx, m.niv);
        permute(m.iv_end, &idx, m.niv);
        permute(m.iv_kind, &idx, m.niv);
        permute(m.iv_code, &idx, m.niv);
        permute(m.iv_val, &idx, m.niv);
    }
    // procedures: built-in codes as kinds, then sorted (day, kind, code)
    for i in 0..m.npr {
        if at(m.pr_kind, i) == PR_CUSTOM {
            let c = at(m.pr_code, i);
            if let Some(k) = cs.proc_g.iter().position(|&b| b == c) {
                put(m.pr_kind, i, k as u8);
            }
        }
    }
    {
        let mut idx = [0u16; MAX_PR];
        for (i, x) in idx.iter_mut().enumerate() {
            *x = i as u16;
        }
        let (dy, ki, co) = (&*m.pr_day, &*m.pr_kind, &*m.pr_code);
        insertion_sort(&mut idx, m.npr, |a, b| {
            let (a, b) = (a as usize, b as usize);
            let o = at(dy, a).cmp(&at(dy, b)).then(at(ki, a).cmp(&at(ki, b))).then_with(|| {
                if at(ki, a) == PR_CUSTOM && at(ki, b) == PR_CUSTOM {
                    at(rank, at(co, a) as usize).cmp(&at(rank, at(co, b) as usize))
                } else {
                    core::cmp::Ordering::Equal
                }
            });
            o == core::cmp::Ordering::Less
        });
        permute(m.pr_day, &idx, m.npr);
        permute(m.pr_kind, &idx, m.npr);
        permute(m.pr_code, &idx, m.npr);
    }
    // custom series: drop empty, reduce scale, sort by code
    let mut k = 0usize;
    for i in 0..m.ncustom {
        let nonempty = match m.custom.get(i) {
            Some(c) => match c.shape {
                SH_BOOL => (0..n).any(|d| matches!(at(c.v, d), 1 | 2)),
                SH_QTY => (0..n).any(|d| at(c.v, d) != QNONE),
                _ => (0..n).any(|d| !m.day_items(&c.set, d).is_empty()),
            },
            None => false,
        };
        if nonempty {
            if i != k {
                swap_custom(&mut m.custom, i, k);
            }
            k += 1;
        }
    }
    m.ncustom = k;
    for c in m.custom.iter_mut().take(k) {
        if c.shape == SH_QTY {
            while c.scale > 0 && (0..n).all(|d| {
                let v = at(c.v, d);
                v == QNONE || v % 10 == 0
            }) {
                for d in 0..n {
                    let v = at(c.v, d);
                    if v != QNONE {
                        put(c.v, d, v / 10);
                    }
                }
                c.scale -= 1;
            }
        }
    }
    // selection sort by code (at most 32)
    for i in 0..k {
        let mut best = i;
        for j in i + 1..k {
            let (cj, cb) = (m.custom.get(j).map(|c| c.code).unwrap_or(0), m.custom.get(best).map(|c| c.code).unwrap_or(0));
            if at(rank, cj as usize) < at(rank, cb as usize) {
                best = j;
            }
        }
        if best != i {
            swap_custom(&mut m.custom, i, best);
        }
    }
}

/// Sorts one day's items (at most 64) by canonical key, computed once per item.
fn sort_day(day: &mut [u32], rank: &[u32], table: &[u32]) {
    let mut kv = [0u64; MAX_SET];
    let n = day.len().min(MAX_SET);
    for (i, &x) in day.iter().take(n).enumerate() {
        put(&mut kv, i, ((rank_key(rank, table, x & !MISSED) as u64) << 32) | x as u64);
    }
    insertion_sort(&mut kv, n, |a, b| a < b);
    for (i, d) in day.iter_mut().take(n).enumerate() {
        *d = at(&kv, i) as u32;
    }
}

fn swap_custom(a: &mut [Custom; MAX_CUSTOM], i: usize, j: usize) {
    let (i, j) = (i.min(j), i.max(j));
    if i < j && j < MAX_CUSTOM {
        let (x, y) = a.split_at_mut(j);
        if let (Some(p), Some(q)) = (x.get_mut(i), y.get_mut(0)) {
            core::mem::swap(p, q);
        }
    }
}

fn permute<T: Copy + Default>(a: &mut [T], idx: &[u16], n: usize) {
    let mut tmp = [T::default(); MAX_PR];
    for i in 0..n {
        put(&mut tmp, i, at(a, at(idx, i) as usize));
    }
    for i in 0..n {
        put(a, i, at(&tmp, i));
    }
}
