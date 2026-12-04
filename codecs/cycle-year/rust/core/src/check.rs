//! `validate` (the checks that need the whole model) and `normalize`, on the
//! in-memory model. The parser has already checked types, ranges and concept
//! syntax for JSON input; a decoded model is checked here in full.

use crate::concepts::{merge_sort, rank_key, Concepts};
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

fn is_reserved(cs: &Concepts, g: u32, interval: bool) -> bool {
    vocab::is_reserved_code(cs.sys_of(g), cs.code_of(g), interval)
}
fn is_vital(cs: &Concepts, g: u32) -> bool {
    cs.sys_of(g) == vocab::LOINC && vocab::is_vital_sign_loinc(cs.code_of(g))
}

/// The whole-model checks of `validate`. Errors go to `e` with validate's paths.
pub fn validate<M: Mem>(mem: &mut M, m: &Model, cs: &Concepts, e: &mut Errs, decoded: bool) -> R<()> {
    use crate::parse::rank;
    let n = m.days as usize;
    if decoded {
        if !(1..=MAXD).contains(&n) {
            e.add(rank::DAYS, -1, |b| b.s(b"days: out of range"));
            return Ok(());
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
            if is_reserved(cs, c.code, false) {
                e.add(rank::CUSTOM, -1, |b| b.s(b"custom: the code of a built-in series"));
            }
            let unit_ok = |r: crate::concepts::Sref| {
                let u = cs.st.get(r);
                !u.is_empty() && u.len() <= 64 && u.iter().all(|&x| (0x21..=0x7e).contains(&x))
            };
            if c.shape == SH_QTY && (!unit_ok(c.unit) || c.scale > 6) {
                e.add(rank::CUSTOM, -1, |b| b.s(b"custom: unit is not a UCUM code, or scale out of range"));
            }
            if c.shape == SH_COMP {
                for j in 0..c.ncomp {
                    let k = c.k(j);
                    let bad = k.shape > SH_QTY || (k.shape == SH_QTY && (!unit_ok(k.unit) || k.scale > 6)) || (0..j).any(|x| c.k(x).code == k.code);
                    if bad {
                        e.add(rank::CUSTOM, -1, |b| b.s(b"custom: a component is not valid, or repeats a code"));
                    }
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
                if is_reserved(cs, c, true) || is_vital(cs, c) {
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
    validate_wave2(mem, m, cs, e, decoded)?;
    validate_vital(m, cs, e);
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
    // procedures: dates against the window, and the same procedure twice on one date
    let start = m.start as i64;
    let wend = start + n as i64 - 1;
    for j in 0..m.npr {
        let k = at(m.pr_date, j);
        if decoded && (!pdate_valid(k) || k < 1900_0000) {
            e.add(rank::PROCEDURES, -1, |b| b.s(b"procedures: a date is not valid"));
        }
        if pdate_first(k) > wend {
            e.add(rank::PROCEDURES, -1, |b| {
                b.s(b"procedures[");
                b.u(j as u64);
                b.s(b"].date: is after the window");
            });
        } else if k % 100 == 0 && pdate_last(k) >= start {
            e.add(rank::PROCEDURES, -1, |b| {
                b.s(b"procedures[");
                b.u(j as u64);
                b.s(b"].date: overlaps the window; a procedure inside the window needs a full date YYYY-MM-DD");
            });
        }
        for i in 0..j {
            if at(m.pr_code, i) == at(m.pr_code, j) && at(m.pr_date, i) == k {
                e.add(rank::PROCEDURES, -1, |b| {
                    b.s(b"procedures[");
                    b.u(j as u64);
                    b.s(b"]: the same procedure twice on one date");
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
                b.s(b" facts (limit 20000)");
            });
        }
    }
    Ok(())
}

fn path_err(e: &mut Errs, i: usize, suffix: &[u8], j: Option<usize>, msg: &[u8], code: &[u8], profile: &[u8]) {
    use crate::parse::rank;
    e.add(rank::CUSTOM, -1, |b| {
        b.s(b"custom[");
        b.u(i as u64);
        b.byte(b']');
        if let Some(j) = j {
            b.s(b".components[");
            b.u(j as u64);
            b.byte(b']');
        }
        b.s(suffix);
        b.s(b": http://loinc.org|");
        b.s(code);
        b.s(b" is a vital sign");
        if !profile.is_empty() {
            b.s(b" with the R4 ");
            b.s(profile);
            b.s(b" profile");
        }
        b.s(b": ");
        b.s(msg);
    });
}
/// The R4 vital-signs profiles' shapes (`VITAL_SIGN_PROFILES`, rule vital-sign-profile).
fn validate_vital(m: &Model, cs: &Concepts, e: &mut Errs) {
    for (i, c) in m.custom.iter().take(m.ncustom).enumerate() {
        if c.code == u32::MAX || cs.sys_of(c.code) != vocab::LOINC {
            continue;
        }
        let code = cs.code_of(c.code);
        if let Some(p) = vocab::VITAL_PROFILES.iter().find(|p| p.code == code) {
            if !p.units.is_empty() && !(c.shape == SH_QTY && p.units.contains(&cs.st.get(c.unit))) {
                path_err(e, i, if c.shape == SH_QTY { b".unit" } else { b".shape" }, None, b"a quantity series in the profile's unit", code, p.profile);
            }
            if !p.components.is_empty() {
                if c.shape != SH_COMP {
                    path_err(e, i, b".shape", None, b"a components series", code, p.profile);
                } else {
                    for j in 0..c.ncomp {
                        let k = c.k(j);
                        if cs.sys_of(k.code) != vocab::LOINC {
                            continue;
                        }
                        if let Some((_, us)) = p.components.iter().find(|(kc, _)| *kc == cs.code_of(k.code)) {
                            if !(k.shape == SH_QTY && us.contains(&cs.st.get(k.unit))) {
                                path_err(e, i, if k.shape == SH_QTY { b".unit" } else { b".shape" }, Some(j), b"its components with the profile's codes are quantities in the profile's unit", code, p.profile);
                            }
                        }
                    }
                }
            }
        }
        if c.shape == SH_COMP && vocab::is_vital_sign_loinc(code) {
            for j in 0..c.ncomp {
                let k = c.k(j);
                if k.shape == SH_QTY && !vocab::UCUM_VITALS_COMMON.contains(&cs.st.get(k.unit)) {
                    path_err(e, i, b".unit", Some(j), b"a quantity component's unit is one of the R4 profile's (ucum-vitals-common)", code, b"");
                }
            }
        }
    }
}

/// A coverage series in canonical form: a concept naming a built-in series becomes its
/// name. The two skin-temperature codes name `skinTemp` only when they are the code the
/// Bundle writes for it on this card (`abs`: absolute readings); the other stays a concept.
pub fn cov_canon(cs: &Concepts, s: u32, abs: bool) -> u32 {
    if s & ESC == 0 {
        return s;
    }
    let g = s & !ESC;
    let skin = vocab::COV_SKINTEMP as u32;
    if g == at(&cs.obs_g, vocab::O_SKIN_ABS) {
        return if abs { skin } else { s };
    }
    if g == at(&cs.obs_g, vocab::O_SKIN_DEV) {
        return if abs { s } else { skin };
    }
    match cs.cov_g.iter().position(|&x| x == g) {
        Some(k) => k as u32,
        None => s,
    }
}
/// Whether the card's skin temperature is absolute with at least one reading in the window.
pub fn st_absolute(m: &Model) -> bool {
    m.st_on && m.st_kind == 1 && (0..(m.days as usize).min(MAXD)).any(|d| at(m.st, d) != STNONE)
}
/// A coded answer in canonical form: a concept equal to one of the question's answers becomes that answer.
pub fn ans_canon(cs: &Concepts, q: usize, v: u32) -> u32 {
    if v & ESC == 0 {
        return v;
    }
    let g = v & !ESC;
    let na = vocab::QUESTIONS.get(q).map(|x| x.answers.len()).unwrap_or(0);
    let row = cs.ans_g.get(q).copied().unwrap_or([u32::MAX; vocab::MAX_ANSWERS]);
    match row.iter().take(na).position(|&x| x == g) {
        Some(k) => k as u32 + 1,
        None => v,
    }
}
fn ext(b: &mut Buf, name: &[u8], j: usize, suffix: &[u8], msg: &[u8]) {
    b.s(name);
    b.byte(b'[');
    b.u(j as u64);
    b.byte(b']');
    b.s(suffix);
    b.s(b": ");
    b.s(msg);
}

/// The checks of the wave-2 fields that need the whole model (and, for a decoded
/// model, everything the parser would have checked).
fn validate_wave2<M: Mem>(mem: &mut M, m: &Model, cs: &Concepts, e: &mut Errs, decoded: bool) -> R<()> {
    use crate::parse::rank;
    let n = m.days as usize;
    let start = m.start as i64;
    let wend = start + n as i64 - 1;
    let text_ok = |r: crate::concepts::Sref, max: usize| {
        let s = cs.st.get(r);
        core::str::from_utf8(s).is_ok() && label_problem(s).is_none() && count_chars(s) <= max
    };
    if decoded && m.src_on && (!text_ok(m.src_name, 64) || m.src_ver.map(|v| !text_ok(v, 32)).unwrap_or(false)) {
        e.add(rank::SOURCE, -1, |b| b.s(b"source: a name or version is not valid"));
    }
    // conditions: one entry per concept; onset not after the window
    let seen: &'static mut [u8] = alloc(mem, cs.n.max(1))?;
    for j in 0..m.cond.n {
        let g = m.cond.get(j);
        if at(seen, g as usize) != 0 {
            e.add(rank::CONDITIONS, -1, |b| ext(b, b"conditions", j, b".code", b"duplicate condition"));
        }
        put(seen, g as usize, 1);
        let k = m.cond_onset.get(j);
        if decoded && (m.cond_status.get(j) > 2 || (k != 0 && (!pdate_valid(k) || k < 1900_0000))) {
            e.add(rank::CONDITIONS, -1, |b| ext(b, b"conditions", j, b"", b"not a valid condition"));
        }
        if k != 0 && pdate_first(k) > wend {
            e.add(rank::CONDITIONS, -1, |b| ext(b, b"conditions", j, b".onset", b"onset is after the window"));
        }
    }
    // coverage: inside the window; one status per series and day
    let nc = m.cov_series.n;
    for j in 0..nc {
        if m.cov_end.get(j) as usize >= n || m.cov_start.get(j) > m.cov_end.get(j) || (decoded && m.cov_status.get(j) > 2) {
            e.add(rank::COVERAGE, -1, |b| ext(b, b"coverage", j, b"", b"start / end must lie in the window"));
        }
        let s = m.cov_series.get(j);
        if decoded && s & ESC == 0 && s >= NCOV {
            e.add(rank::COVERAGE, -1, |b| ext(b, b"coverage", j, b".series", b"not a coverage series"));
        }
    }
    if nc > 1 {
        let abs = st_absolute(m);
        let idx: &'static mut [u32] = alloc(mem, nc)?;
        let tmp: &'static mut [u32] = alloc(mem, nc)?;
        let key: &'static mut [u64] = alloc(mem, nc)?;
        for j in 0..nc {
            put(idx, j, j as u32);
            put(key, j, ((cov_canon(cs, m.cov_series.get(j), abs) as u64) << 16) | m.cov_start.get(j) as u64);
        }
        let key: &[u64] = key;
        merge_sort(idx, tmp, |a, b| at(key, a as usize) < at(key, b as usize));
        // within each series, sorted by start: a range overlaps an earlier one iff it starts before the furthest end so far
        let (mut prev_series, mut far_end, mut far_at) = (u64::MAX, 0u16, 0usize);
        for &j in idx.iter() {
            let j = j as usize;
            let sr = at(key, j) >> 16;
            if sr != prev_series {
                prev_series = sr;
                far_end = m.cov_end.get(j);
                far_at = j;
                continue;
            }
            if m.cov_start.get(j) <= far_end {
                let later = j.max(far_at);
                e.add(rank::COVERAGE, -1, |b| ext(b, b"coverage", later, b"", b"overlaps another statement for the same series; a series has one status per day"));
            }
            if m.cov_end.get(j) > far_end {
                far_end = m.cov_end.get(j);
                far_at = j;
            }
        }
    }
    // answers: inside the window, each question once a day, values in range
    let once: &'static mut [u8] = alloc(mem, MAXD * 7)?;
    for j in 0..m.ans_q.n {
        let (d, q, v) = (m.ans_day.get(j) as usize, m.ans_q.get(j) as usize, m.ans_val.get(j));
        if d >= n || q >= 7 {
            e.add(rank::ANSWERS, -1, |b| ext(b, b"answers", j, b".day", b"is not an integer 0..days-1"));
            continue;
        }
        let slot = d * 7 + q;
        if at(once, slot) != 0 {
            e.add(rank::ANSWERS, d as i64, |b| ext(b, b"answers", j, b"", b"the same question answered twice on one day"));
        }
        put(once, slot, 1);
        if decoded {
            let qq = vocab::QUESTIONS.get(q);
            let ok = match qq {
                Some(x) if !x.answers.is_empty() => v & ESC != 0 || (v >= 1 && v as usize <= x.answers.len()),
                Some(x) => v as i64 >= x.range.0 && v as i64 <= x.range.1,
                None => false,
            };
            if !ok {
                e.add(rank::ANSWERS, -1, |b| ext(b, b"answers", j, b".value", b"not a valid answer"));
            }
        }
    }
    // intervals inside the window (a parsed model may give days after them)
    for i in 0..m.niv {
        if at(m.iv_end, i) as usize >= n || at(m.iv_start, i) > at(m.iv_end, i) {
            e.add(rank::INTERVALS, -1, |b| ext(b, b"intervals", i, b"", b"start / end must lie in the window"));
        }
    }
    Ok(())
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
pub fn normalize<M: Mem>(mem: &mut M, m: &mut Model, cs: &mut Concepts, rank: &[u32]) -> R<()> {
    let n = (m.days as usize).min(MAXD);
    // days beyond the window are not part of the model
    for d in n..MAXD {
        put(m.volume, d, NONE16);
        put(m.st, d, STNONE);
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
    m.st_on = m.st_on && (0..n).any(|d| at(m.st, d) != STNONE);
    if !m.st_on {
        m.st_kind = 0;
        m.st_unit = 0;
    }
    if !m.src_on {
        m.src_ver = None;
    }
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
    // procedures: built-in codes as kinds, then sorted (date, kind, code)
    for i in 0..m.npr {
        if at(m.pr_kind, i) == PR_CUSTOM {
            let c = at(m.pr_code, i);
            if let Some(k) = cs.proc_g.iter().position(|&b| b == c) {
                put(m.pr_kind, i, k as u8);
            }
        }
    }
    {
        let np = m.npr.min(MAX_PR);
        let mut key = [0u64; MAX_PR];
        for (i, k) in key.iter_mut().enumerate().take(np) {
            let kind = at(m.pr_kind, i);
            let r = if kind == PR_CUSTOM { at(rank, at(m.pr_code, i) as usize) & 0x1FF_FFFF } else { 0 };
            *k = ((at(m.pr_date, i) as u64) << 32) | ((kind as u64) << 25) | r as u64;
        }
        let mut idx = [0u16; MAX_PR];
        for (i, x) in idx.iter_mut().enumerate() {
            *x = i as u16;
        }
        insertion_sort(&mut idx, np, |a, b| at(&key, a as usize) < at(&key, b as usize));
        permute(m.pr_date, &idx, np);
        permute(m.pr_kind, &idx, np);
        permute(m.pr_code, &idx, np);
    }
    // conditions (table order, then canonical concept order)
    let cond_tab = cs.cond_g;
    let nc = m.cond.n;
    let idx = sorted_index(mem, nc, |i| rank_key(rank, &cond_tab, m.cond.get(i)) as u64)?;
    permute_grow(mem, &mut m.cond, idx)?;
    permute_grow(mem, &mut m.cond_status, idx)?;
    permute_grow(mem, &mut m.cond_onset, idx)?;
    // coverage: built-in series named; sorted by (series, custom code, start)
    let abs = st_absolute(m);
    for j in 0..m.cov_series.n {
        let s = cov_canon(cs, m.cov_series.get(j), abs);
        m.cov_series.set(j, s);
    }
    let idx = sorted_index(mem, m.cov_series.n, |i| {
        let s = m.cov_series.get(i);
        let (si, r) = if s & ESC != 0 { (NCOV as u64, at(rank, (s & !ESC) as usize) as u64) } else { (s as u64, 0) };
        (si << 48) | (r << 16) | m.cov_start.get(i) as u64
    })?;
    permute_grow(mem, &mut m.cov_series, idx)?;
    permute_grow(mem, &mut m.cov_start, idx)?;
    permute_grow(mem, &mut m.cov_end, idx)?;
    permute_grow(mem, &mut m.cov_status, idx)?;
    // answers: built-in answers named; sorted by (day, question)
    for j in 0..m.ans_q.n {
        let v = ans_canon(cs, m.ans_q.get(j) as usize, m.ans_val.get(j));
        m.ans_val.set(j, v);
    }
    let idx = sorted_index(mem, m.ans_q.n, |i| ((m.ans_day.get(i) as u64) << 8) | m.ans_q.get(i) as u64)?;
    permute_grow(mem, &mut m.ans_day, idx)?;
    permute_grow(mem, &mut m.ans_q, idx)?;
    permute_grow(mem, &mut m.ans_val, idx)?;
    // custom series: drop empty, reduce scale, sort by code
    let mut k = 0usize;
    for i in 0..m.ncustom {
        let nonempty = match m.custom.get(i) {
            Some(c) => match c.shape {
                SH_BOOL => (0..n).any(|d| matches!(at(c.v, d), 1 | 2)),
                SH_QTY => (0..n).any(|d| at(c.v, d) != QNONE),
                SH_COMP => (0..n).any(|d| c.reading(d)),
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
        if c.shape == SH_COMP {
            normalize_comps(c, n, rank);
        }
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
    Ok(())
}

/// The order of `0..n` by `key` (stable).
fn sorted_index<M: Mem>(mem: &mut M, n: usize, key: impl Fn(usize) -> u64) -> R<&'static [u32]> {
    let idx: &'static mut [u32] = alloc(mem, n)?;
    let tmp: &'static mut [u32] = alloc(mem, n)?;
    let keys: &'static mut [u64] = alloc(mem, n)?;
    for i in 0..n {
        put(idx, i, i as u32);
        put(keys, i, key(i));
    }
    let keys: &[u64] = keys;
    merge_sort(idx, tmp, |a, b| at(keys, a as usize) < at(keys, b as usize));
    Ok(idx)
}
fn permute_grow<M: Mem, T: Pod>(mem: &mut M, g: &mut Grow<T>, idx: &[u32]) -> R<()> {
    let n = g.n;
    if n < 2 {
        return Ok(());
    }
    let tmp: &'static mut [T] = alloc(mem, n)?;
    for i in 0..n {
        put(tmp, i, g.get(at(idx, i) as usize));
    }
    for i in 0..n {
        g.set(i, at(tmp, i));
    }
    Ok(())
}

/// A components series: each quantity component at its smallest exact scale, components
/// never recorded dropped, the rest in canonical concept order.
fn normalize_comps(c: &mut Custom, n: usize, rank: &[u32]) {
    for j in 0..c.ncomp {
        for d in n..MAXD {
            c.set_cval(j, d, QNONE);
        }
        let mut k = c.k(j);
        if k.shape == SH_QTY {
            while k.scale > 0 && (0..n).all(|d| {
                let v = c.cval(j, d);
                v == QNONE || v % 10 == 0
            }) {
                for d in 0..n {
                    let v = c.cval(j, d);
                    if v != QNONE {
                        c.set_cval(j, d, v / 10);
                    }
                }
                k.scale -= 1;
            }
            put(c.comp, j, k);
        }
    }
    let mut kept = 0usize;
    for j in 0..c.ncomp {
        if (0..n).any(|d| c.cval(j, d) != QNONE) {
            if j != kept {
                c.swap_comp(j, kept);
            }
            kept += 1;
        }
    }
    c.ncomp = kept;
    // selection sort by code rank (at most 16)
    for i in 0..kept {
        let mut best = i;
        for j in i + 1..kept {
            if at(rank, c.k(j).code as usize) < at(rank, c.k(best).code as usize) {
                best = j;
            }
        }
        if best != i {
            c.swap_comp(i, best);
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
