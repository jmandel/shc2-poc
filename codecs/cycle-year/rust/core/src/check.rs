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
        }
        validate_entries(mem, m, e)?;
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
    // a component code has one shape (and for a quantity one unit) on the whole card
    for (i, c) in m.custom.iter().take(m.ncustom).enumerate() {
        if c.shape != SH_COMP {
            continue;
        }
        for j in 0..c.ncomp {
            let k = c.k(j);
            let clash = m.custom.iter().take(i + 1).enumerate().any(|(i2, c2)| {
                c2.shape == SH_COMP
                    && (0..if i2 == i { j } else { c2.ncomp }).any(|j2| {
                        let k2 = c2.k(j2);
                        k2.code == k.code && (k2.shape != k.shape || (k.shape == SH_QTY && cs.st.get(k2.unit) != cs.st.get(k.unit)))
                    })
            });
            if clash {
                e.add(crate::parse::rank::CUSTOM, -1, |b| {
                    b.s(b"custom[");
                    b.u(i as u64);
                    b.s(b"].components[");
                    b.u(j as u64);
                    b.s(b"]: a component code has one shape and unit on the card");
                });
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
    // intervals with the same code and value overlap only in a parsed model (normalize merges
    // them); a decoded one is canonical, merged
    for j in 0..if decoded { m.niv } else { 0 } {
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
        // a time of day only on a procedure dated inside the window
        if tget(m.pr_tm, j) != TNONE && (k % 100 == 0 || pdate_first(k) < start) {
            e.add(rank::PROCEDURES, -1, |b| {
                b.s(b"procedures[");
                b.u(j as u64);
                b.s(b"].time: a time of day only on a procedure dated inside the window");
            });
        }
        for i in 0..j {
            if at(m.pr_code, i) == at(m.pr_code, j) && at(m.pr_date, i) == k && tget(m.pr_tm, i) == tget(m.pr_tm, j) {
                e.add(rank::PROCEDURES, -1, |b| {
                    b.s(b"procedures[");
                    b.u(j as u64);
                    b.s(b"]: the same procedure twice on one date at the same time (or both without a time)");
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

/// A sortable key of a time of day in canonical entry order: none first (0), then by
/// instant, then by local time.
pub fn tm_key(t: u32) -> u64 {
    if t == TNONE {
        0
    } else {
        1 + ((((tsecs(t) as i64 - toff_secs(t) + 50400).max(0)) as u64) << 17 | tsecs(t) as u64)
    }
}

/// A decoded model's entries obey the model's rules (model.ts checkEntries): at most 64
/// a day per series, no two identical, a reading records something, and bleeding has
/// one state per time and no untimed contradiction. (`ex` is in decoding order: by key, then day.)
fn validate_entries<M: Mem>(mem: &mut M, m: &Model, e: &mut Errs) -> R<()> {
    use crate::parse::rank;
    let nex = m.ex.n;
    if nex == 0 {
        return Ok(());
    }
    let ents: &'static mut [Ent] = alloc(mem, DAY_CAP)?;
    let six: &'static mut [u32] = alloc(mem, DAY_CAP)?;
    let stmp: &'static mut [u32] = alloc(mem, DAY_CAP)?;
    let mut i = 0usize;
    while i < nex {
        let (k, d) = (m.ex.get(i).key as usize, m.ex.get(i).day as usize);
        let mut j = i;
        while j < nex && m.ex.get(j).key as usize == k && m.ex.get(j).day as usize == d {
            j += 1;
        }
        let bad = |e: &mut Errs, what: &[u8]| {
            e.add(rank::OTHER, d as i64, |b| {
                b.s(b"entries: ");
                b.s(what);
            })
        };
        if k >= NKEY || d >= m.days as usize {
            bad(e, b"an entry outside the series or the window");
            i = j;
            continue;
        }
        let set = m.is_set(k);
        let comp = m.is_comp(k);
        let nc = if comp { m.custom.get(k - NTIMED).map(|c| c.ncomp).unwrap_or(0) } else { 0 };
        // the day's entries as (identity, time): a set item by its concept (a medication
        // whatever its status), a reading by its time alone, any other entry by its value
        let idm = |v: i64| if k == T_MEDS { v & !(MISSED as i64) } else { v };
        let mut na = 0usize;
        let mut add = |v: i64, t: u32| {
            if na < DAY_CAP {
                put(ents, na, Ent { v, t, j: 0 });
                na += 1;
            }
        };
        if set {
            if let Some(sr) = m.set_of(k) {
                let (a, b) = sr.range(d);
                for q in a..b {
                    add(idm(at(m.items, q) as i64), m.item_tm_get(q));
                }
            }
        } else if comp {
            if m.custom.get(k - NTIMED).map(|c| c.reading(d)).unwrap_or(false) {
                add(0, m.base_tm(k, d));
            } else {
                bad(e, b"entries on a day without a first entry");
            }
        } else if let Some(v) = m.base_get(k, d) {
            add(v, m.base_tm(k, d));
        } else {
            bad(e, b"entries on a day without a first entry");
        }
        for q in i..j {
            let x = m.ex.get(q);
            if comp && !(0..nc).any(|c| m.ex_cv.get(x.val as usize + c) != QNONE) {
                bad(e, b"a reading that records no component");
            }
            add(if comp { 0 } else if set { idm(x.val) } else { x.val }, x.tm);
        }
        for q in 0..na {
            put(six, q, q as u32);
        }
        {
            let ents: &[Ent] = ents;
            let key = |q: u32| {
                let x = at(ents, q as usize);
                (x.t, x.v)
            };
            merge_sort(six.get_mut(..na).unwrap_or(&mut []), stmp.get_mut(..na).unwrap_or(&mut []), |a, b| key(a) < key(b));
        }
        let ent = |q: usize| at(ents, at(six, q) as usize);
        for q in 1..na {
            let (x, y) = (ent(q - 1), ent(q));
            if x.t == y.t && x.v == y.v {
                bad(e, b"two identical entries");
            }
            if k == T_BLEEDING && x.t == y.t {
                bad(e, b"two bleeding entries at one time");
            }
        }
        if k == T_BLEEDING {
            let bleeds = |v: i64| v != 1 && v != 2;
            let untimed = (0..na).filter(|&a| at(ents, a).t == TNONE).count();
            if let Some(u) = (0..na).find(|&a| at(ents, a).t == TNONE) {
                let ub = bleeds(at(ents, u).v);
                if untimed == 1 && (0..na).any(|a| at(ents, a).t != TNONE && bleeds(at(ents, a).v) != ub) {
                    bad(e, b"a bleeding entry without a time contradicts a timed one");
                }
            }
        }
        i = j;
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
    // the same question twice at one time on one day: adjacent once sorted by (day, question, time)
    let na = m.ans_q.n;
    let akey = |i: usize| ((m.ans_day.get(i) as u64) << 48) | ((m.ans_q.get(i) as u64) << 40) | tm_key(m.ans_tm.get(i));
    let idx = sorted_index(mem, na, akey)?;
    let twice: &'static mut [u8] = alloc(mem, na.max(1))?;
    for q in 1..na {
        let (a, b) = (at(idx, q - 1) as usize, at(idx, q) as usize);
        if akey(a) == akey(b) {
            put(twice, a.max(b), 1);
        }
    }
    for j in 0..m.ans_q.n {
        let (d, q, v) = (m.ans_day.get(j) as usize, m.ans_q.get(j) as usize, m.ans_val.get(j));
        if d >= n || q >= 7 {
            e.add(rank::ANSWERS, -1, |b| ext(b, b"answers", j, b".day", b"is not an integer 0..days-1"));
            continue;
        }
        if at(twice, j) != 0 {
            e.add(rank::ANSWERS, d as i64, |b| ext(b, b"answers", j, b"", b"the same question answered twice on one day at the same time (or both without a time)"));
        }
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
pub fn sort_sets<M: Mem>(mem: &mut M, m: &mut Model, cs: &Concepts, rank: &[u32]) -> R<()> {
    let n = (m.days as usize).min(MAXD);
    let mut sc = SortScratch::new(mem)?;
    let mut one = |items: &mut [u32], tms: &mut [u32], off: &[u32], table: &[u32]| {
        for d in 0..n {
            let a = at(off, d) as usize;
            let b = (at(off, d + 1) as usize).max(a);
            sort_day_tm(&mut sc, items, tms, a, b, rank, table);
        }
    };
    one(m.items, m.item_tm, m.symptoms.off, &cs.sym_g);
    one(m.items, m.item_tm, m.meds.off, &cs.med_g);
    for c in m.custom.iter().take(m.ncustom) {
        if c.shape == SH_CODED {
            one(m.items, m.item_tm, c.set.off, &[]);
        }
    }
    Ok(())
}

/// `normalize`, in place (FORMAT.md 1.2).
pub fn normalize<M: Mem>(mem: &mut M, m: &mut Model, cs: &mut Concepts, rank: &[u32]) -> R<()> {
    let n = (m.days as usize).min(MAXD);
    // days beyond the window are not part of the model
    for d in n..MAXD {
        put(m.volume, d, NONE16);
        put(m.st, d, STNONE);
        for a in m.tm.iter_mut() {
            put(a, d, TNONE);
        }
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
    for q in 0..m.ex.n {
        let mut x = m.ex.get(q);
        let k = x.key as usize;
        if (T_CODED0..T_CODED0 + 7).contains(&k) && (x.val as u32) & ESC != 0 {
            let s = k - T_CODED0;
            let nl = vocab::level_concepts(s).len();
            let lv: [u32; 7] = cs.level_g.get(s).copied().unwrap_or([u32::MAX; 7]);
            if let Some(l) = lv.iter().take(nl).position(|&b| b == (x.val as u32) & !ESC) {
                x.val = l as i64 + 1;
                m.ex.set(q, x);
            }
        }
    }
    // sets: canonical order within each day
    let sym_tab: [u32; 35] = cs.sym_g;
    let med_tab: [u32; 7] = cs.med_g;
    {
        let mut sc = SortScratch::new(mem)?;
        let mut sort_set = |items: &mut [u32], tms: &mut [u32], off: &[u32], table: &[u32]| {
            for d in 0..n {
                let a = at(off, d) as usize;
                let b = (at(off, d + 1) as usize).max(a);
                sort_day_tm(&mut sc, items, tms, a, b, rank, table);
            }
        };
        sort_set(m.items, m.item_tm, m.symptoms.off, &sym_tab);
        sort_set(m.items, m.item_tm, m.meds.off, &med_tab);
        for c in m.custom.iter().take(m.ncustom) {
            if c.shape == SH_CODED {
                sort_set(m.items, m.item_tm, c.set.off, &[]);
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
    // intervals of one state that overlap or touch are one interval (model.ts normalize)
    {
        let mut k = 0usize;
        for i in 0..m.niv {
            let (s, e, ki, co, va) = (at(m.iv_start, i), at(m.iv_end, i), at(m.iv_kind, i), at(m.iv_code, i), at(m.iv_val, i));
            let same = |q: usize| at(m.iv_kind, q) == ki && (ki != IV_CUSTOM || (at(m.iv_code, q) == co && at(m.iv_val, q) == va));
            if let Some(q) = (0..k).find(|&q| same(q) && s as u32 <= at(m.iv_end, q) as u32 + 1) {
                put(m.iv_end, q, at(m.iv_end, q).max(e));
                continue;
            }
            put(m.iv_start, k, s);
            put(m.iv_end, k, e);
            put(m.iv_kind, k, ki);
            put(m.iv_code, k, co);
            put(m.iv_val, k, va);
            k += 1;
        }
        m.niv = k;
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
        let tk = |i: usize| tm_key(tget(m.pr_tm, i));
        insertion_sort(&mut idx, np, |a, b| (at(&key, a as usize), tk(a as usize)) < (at(&key, b as usize), tk(b as usize)));
        permute(m.pr_date, &idx, np);
        permute(m.pr_kind, &idx, np);
        permute(m.pr_code, &idx, np);
        permute(m.pr_tm, &idx, np);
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
    let idx = sorted_index(mem, m.ans_q.n, |i| ((m.ans_day.get(i) as u64) << 48) | ((m.ans_q.get(i) as u64) << 40) | tm_key(m.ans_tm.get(i)))?;
    permute_grow(mem, &mut m.ans_day, idx)?;
    permute_grow(mem, &mut m.ans_q, idx)?;
    permute_grow(mem, &mut m.ans_val, idx)?;
    permute_grow(mem, &mut m.ans_tm, idx)?;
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
        let key = (NTIMED + c.uid as usize) as u8;
        if c.shape == SH_COMP {
            normalize_comps(c, n, rank, &m.ex, &mut m.ex_cv, key);
        }
        if c.shape == SH_QTY {
            let ex_ok = |ex: &Grow<Ex>| ex.as_slice().iter().filter(|x| x.key == key).all(|x| x.val % 10 == 0);
            while c.scale > 0
                && (0..n).all(|d| {
                    let v = at(c.v, d);
                    v == QNONE || v % 10 == 0
                })
                && ex_ok(&m.ex)
            {
                for d in 0..n {
                    let v = at(c.v, d);
                    if v != QNONE {
                        put(c.v, d, v / 10);
                    }
                }
                for q in 0..m.ex.n {
                    let mut x = m.ex.get(q);
                    if x.key == key {
                        x.val /= 10;
                        m.ex.set(q, x);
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
    // entry keys: from the series' index when read to its canonical index
    let mut map = [0u8; MAX_CUSTOM];
    for (i, c) in m.custom.iter_mut().take(k).enumerate() {
        put(&mut map, c.uid as usize, i as u8);
        c.uid = i as u8;
    }
    for q in 0..m.ex.n {
        let mut x = m.ex.get(q);
        if x.key as usize >= NTIMED {
            x.key = (NTIMED + at(&map, x.key as usize - NTIMED) as usize) as u8;
            m.ex.set(q, x);
        }
    }
    canon_entries(mem, m, cs, rank)?;
    Ok(())
}

/// The value order of single-valued series k, or of a set item (built-in tables first).
fn val_key(m: &Model, cs: &Concepts, rank: &[u32], k: usize, v: i64) -> u64 {
    if (T_CODED0..T_CODED0 + 7).contains(&k) {
        let u = v as u32;
        if u & ESC != 0 {
            (1u64 << 40) | at(rank, (u & !ESC) as usize) as u64
        } else {
            u as u64
        }
    } else if k == T_SYMPTOMS {
        rank_key(rank, &cs.sym_g, v as u32) as u64
    } else if k == T_MEDS {
        ((rank_key(rank, &cs.med_g, (v as u32) & !MISSED) as u64) << 1) | (((v as u32) & MISSED != 0) as u64)
    } else if m.is_set(k) {
        at(rank, v as usize) as u64
    } else {
        (v.clamp(-(1i64 << 40), 1i64 << 40) + (1i64 << 41)) as u64
    }
}
/// The order of two component readings (values at ex_cv[a..] and [b..], or the base when None).
fn reading_cmp(c: &Custom, rank: &[u32], cv: &Grow<i64>, a: usize, b: usize) -> core::cmp::Ordering {
    use core::cmp::Ordering::*;
    for j in 0..c.ncomp {
        let (x, y) = (cv.get(a + j), cv.get(b + j));
        if x == y {
            continue;
        }
        if x == QNONE {
            return Less;
        }
        if y == QNONE {
            return Greater;
        }
        let o = if c.k(j).shape == SH_CODED { at(rank, x as usize).cmp(&at(rank, y as usize)) } else { x.cmp(&y) };
        if o != Equal {
            return o;
        }
    }
    Equal
}

/// Every day's entries in canonical order (model.ts compareEntries): the base value is the
/// first entry, the others follow in order; for a set, each item's base occurrence is its
/// first. Then `ex` sorted by (key, day, order) and indexed.
fn canon_entries<M: Mem>(mem: &mut M, m: &mut Model, cs: &Concepts, rank: &[u32]) -> R<()> {
    use core::cmp::Ordering;
    let nex = m.ex.n;
    if nex == 0 {
        return m.index_ex(mem);
    }
    let idx = sorted_index(mem, nex, |i| ((m.ex.get(i).key as u64) << 16) | m.ex.get(i).day as u64)?;
    permute_grow(mem, &mut m.ex, idx)?;
    let dpos: &'static mut [u32] = alloc(mem, cs.n.max(1) + 1)?;
    let mut i = 0usize;
    while i < m.ex.n {
        let (k, d) = (m.ex.get(i).key as usize, m.ex.get(i).day as usize);
        let mut j = i;
        while j < m.ex.n && m.ex.get(j).key as usize == k && m.ex.get(j).day as usize == d {
            j += 1;
        }
        // the base (first) entry must be the least of the day's entries; the global sort
        // below orders the others
        if m.is_set(k) {
            // each item's base occurrence is its least: one pass, swapping a lesser repeat in
            let idm = |v: i64| if k == T_MEDS { v & !(MISSED as i64) } else { v };
            let (a, b) = m.set_of(k).map(|s| s.range(d)).unwrap_or((0, 0));
            for p in a..b {
                put(dpos, idm(at(m.items, p) as i64) as usize, p as u32 + 1);
            }
            for q in i..j {
                let x = m.ex.get(q);
                let p = at(dpos, idm(x.val) as usize) as usize;
                if p == 0 || p - 1 < a || p - 1 >= b {
                    continue;
                }
                let p = p - 1;
                let (bv, bt) = (at(m.items, p) as i64, m.item_tm_get(p));
                let less = tm_cmp(x.tm, bt).then(val_key(m, cs, rank, k, x.val).cmp(&val_key(m, cs, rank, k, bv))) == Ordering::Less;
                if less {
                    put(m.items, p, x.val as u32);
                    m.set_item_tm(mem, p, x.tm)?;
                    m.ex.set(q, Ex { val: bv, tm: bt, ..x });
                }
            }
        } else if m.is_comp(k) {
            let ci = k - NTIMED;
            let nc = m.custom.get(ci).map(|c| c.ncomp).unwrap_or(0);
            // the least further reading, compared with the base
            let mut best = i;
            for q in i + 1..j {
                let (x, y) = (m.ex.get(q), m.ex.get(best));
                if let Some(cu) = m.custom.get(ci) {
                    if tm_cmp(x.tm, y.tm).then_with(|| reading_cmp(cu, rank, &m.ex_cv, x.val as usize, y.val as usize)) == Ordering::Less {
                        best = q;
                    }
                }
            }
            let start = m.ex_cv.n;
            for c in 0..nc {
                let v = m.custom.get(ci).map(|cu| cu.cval(c, d)).unwrap_or(QNONE);
                m.ex_cv.push(mem, v)?;
            }
            let x = m.ex.get(best);
            let less = m.custom.get(ci).map(|cu| tm_cmp(x.tm, m.base_tm(k, d)).then_with(|| reading_cmp(cu, rank, &m.ex_cv, x.val as usize, start)) == Ordering::Less).unwrap_or(false);
            if less {
                let bt = m.base_tm(k, d);
                for c in 0..nc {
                    let v = m.ex_cv.get(x.val as usize + c);
                    if let Some(cu) = m.custom.get_mut(ci) {
                        cu.set_cval(c, d, v);
                    }
                }
                m.set_base_tm(mem, k, d, x.tm)?;
                m.ex.set(best, Ex { val: start as i64, tm: bt, ..x });
            }
        } else if let Some(bv) = m.base_get(k, d) {
            let mut best = i;
            for q in i + 1..j {
                let (x, y) = (m.ex.get(q), m.ex.get(best));
                if tm_cmp(x.tm, y.tm).then(val_key(m, cs, rank, k, x.val).cmp(&val_key(m, cs, rank, k, y.val))) == Ordering::Less {
                    best = q;
                }
            }
            let x = m.ex.get(best);
            let bt = m.base_tm(k, d);
            if tm_cmp(x.tm, bt).then(val_key(m, cs, rank, k, x.val).cmp(&val_key(m, cs, rank, k, bv))) == Ordering::Less {
                m.base_set(k, d, Some(x.val));
                m.set_base_tm(mem, k, d, x.tm)?;
                m.ex.set(best, Ex { val: bv, tm: bt, ..x });
            }
        }
        i = j;
    }
    // the whole list in canonical order
    let n2 = m.ex.n;
    let ix: &'static mut [u32] = alloc(mem, n2)?;
    let tmp: &'static mut [u32] = alloc(mem, n2)?;
    for q in 0..n2 {
        put(ix, q, q as u32);
    }
    {
        let mm: &Model = m;
        merge_sort(ix, tmp, |a, b| {
            let (x, y) = (mm.ex.get(a as usize), mm.ex.get(b as usize));
            let o = x.key.cmp(&y.key).then(x.day.cmp(&y.day)).then(tm_cmp(x.tm, y.tm)).then_with(|| {
                let k = x.key as usize;
                if mm.is_comp(k) {
                    mm.custom.get(k - NTIMED).map(|c| reading_cmp(c, rank, &mm.ex_cv, x.val as usize, y.val as usize)).unwrap_or(Ordering::Equal)
                } else {
                    val_key(mm, cs, rank, k, x.val).cmp(&val_key(mm, cs, rank, k, y.val))
                }
            });
            o == Ordering::Less
        });
    }
    permute_grow(mem, &mut m.ex, ix)?;
    m.index_ex(mem)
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
fn normalize_comps(c: &mut Custom, n: usize, rank: &[u32], ex: &Grow<Ex>, cv: &mut Grow<i64>, key: u8) {
    // the readings of this series' further entries: their first value in `cv`
    let xs = |ex: &Grow<Ex>, q: usize| -> Option<usize> { let x = ex.get(q); if x.key == key { Some(x.val as usize) } else { None } };
    let nex = ex.n;
    for j in 0..c.ncomp {
        for d in n..MAXD {
            c.set_cval(j, d, QNONE);
        }
        let mut k = c.k(j);
        if k.shape == SH_QTY {
            while k.scale > 0
                && (0..n).all(|d| {
                    let v = c.cval(j, d);
                    v == QNONE || v % 10 == 0
                })
                && (0..nex).filter_map(|q| xs(ex, q)).all(|s| {
                    let v = cv.get(s + j);
                    v == QNONE || v % 10 == 0
                })
            {
                for d in 0..n {
                    let v = c.cval(j, d);
                    if v != QNONE {
                        c.set_cval(j, d, v / 10);
                    }
                }
                for q in 0..nex {
                    if let Some(s) = xs(ex, q) {
                        let v = cv.get(s + j);
                        if v != QNONE {
                            cv.set(s + j, v / 10);
                        }
                    }
                }
                k.scale -= 1;
            }
            put(c.comp, j, k);
        }
    }
    let swap = |c: &mut Custom, cv: &mut Grow<i64>, a: usize, b: usize| {
        c.swap_comp(a, b);
        for q in 0..nex {
            if let Some(s) = xs(ex, q) {
                let (x, y) = (cv.get(s + a), cv.get(s + b));
                cv.set(s + a, y);
                cv.set(s + b, x);
            }
        }
    };
    let mut kept = 0usize;
    for j in 0..c.ncomp {
        if (0..n).any(|d| c.cval(j, d) != QNONE) || (0..nex).filter_map(|q| xs(ex, q)).any(|s| cv.get(s + j) != QNONE) {
            if j != kept {
                swap(c, cv, j, kept);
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
            swap(c, cv, i, best);
        }
    }
}

/// Scratch for sorting days of set items.
pub struct SortScratch {
    keys: &'static mut [u64],
    tms: &'static mut [u32],
    ix: &'static mut [u32],
    tmp: &'static mut [u32],
}
impl SortScratch {
    pub fn new<M: Mem>(mem: &mut M) -> R<SortScratch> {
        Ok(SortScratch { keys: alloc(mem, DAY_CAP)?, tms: alloc(mem, DAY_CAP)?, ix: alloc(mem, DAY_CAP)?, tmp: alloc(mem, DAY_CAP)? })
    }
}

/// Sorts one day's items (items[a..b]) by canonical key, computed once per item, with their
/// times of day (when the card has any).
fn sort_day_tm(sc: &mut SortScratch, items: &mut [u32], tms: &mut [u32], a: usize, b: usize, rank: &[u32], table: &[u32]) {
    let n = b.saturating_sub(a).min(DAY_CAP);
    if n < 2 {
        return;
    }
    for i in 0..n {
        let x = at(items, a + i);
        put(sc.keys, i, ((rank_key(rank, table, x & !MISSED) as u64) << 32) | x as u64);
        put(sc.tms, i, tget(tms, a + i));
        put(sc.ix, i, i as u32);
    }
    {
        let keys: &[u64] = sc.keys;
        merge_sort(sc.ix.get_mut(..n).unwrap_or(&mut []), sc.tmp.get_mut(..n).unwrap_or(&mut []), |x, y| at(keys, x as usize) < at(keys, y as usize));
    }
    for i in 0..n {
        let q = at(sc.ix, i) as usize;
        put(items, a + i, at(sc.keys, q) as u32);
        if !tms.is_empty() {
            put(tms, a + i, at(sc.tms, q));
        }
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
