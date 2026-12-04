//! The concept table: every concept a card mentions, interned. A concept is a
//! (system, code) pair; SNOMED CT codes are decimal strings in system 0.
//! Strings live in fixed-size chunks so memory grows with content.

use crate::util::*;
use crate::vocab;

/// A valid model has at most 20,000 facts (one concept each, two for an interval:
/// at most 256 more), 32 custom codes and 512 label keys, besides fewer than 200
/// built-in concepts, so 21,504 always suffices.
pub const MAX_CONCEPTS: usize = 21_504;
/// Every declared system belongs to at least one concept.
pub const MAX_SYSTEMS: usize = MAX_CONCEPTS;
const CHUNK: usize = 65_536;
const MAX_CHUNKS: usize = 32; // 64 KiB doubling to 64 MiB: about 1.4 GiB in all
const HASH_SLOTS: usize = 1 << 15;

/// A reference to bytes in the string store: chunk (high 8 bits) and offset, plus length.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub struct Sref {
    pub at: u32,
    pub len: u32,
}

/// Strings in chunks that double in size (64 KiB, 128 KiB, ... up to 64 MiB each),
/// so memory follows the content. A reference packs the chunk (5 bits) and the offset.
pub struct Strings {
    chunks: [&'static mut [u8]; MAX_CHUNKS],
    nchunks: usize,
    used: usize, // in the last chunk
}
fn chunk_size(i: usize) -> usize {
    CHUNK << i.min(10)
}
impl Strings {
    pub fn new() -> Strings {
        Strings { chunks: core::array::from_fn(|_| <&mut [u8]>::default()), nchunks: 0, used: 0 }
    }
    pub fn add<M: Mem>(&mut self, m: &mut M, s: &[u8]) -> R<Sref> {
        if s.len() > CHUNK {
            return Err(limit("a string longer than 64 KiB"));
        }
        let cap = if self.nchunks == 0 { 0 } else { chunk_size(self.nchunks - 1) };
        if self.nchunks == 0 || self.used + s.len() > cap {
            if self.nchunks >= MAX_CHUNKS {
                return Err(limit("out of memory (strings)"));
            }
            let c = alloc::<M, u8>(m, chunk_size(self.nchunks))?;
            put(&mut self.chunks, self.nchunks, c);
            self.nchunks += 1;
            self.used = 0;
        }
        let ci = self.nchunks - 1;
        let at0 = self.used;
        if let Some(c) = self.chunks.get_mut(ci) {
            if let Some(dst) = c.get_mut(at0..at0 + s.len()) {
                copy_bytes(dst, s);
            }
        }
        self.used += s.len();
        Ok(Sref { at: ((ci as u32) << 27) | at0 as u32, len: s.len() as u32 })
    }
    pub fn get(&self, r: Sref) -> &[u8] {
        let ci = (r.at >> 27) as usize;
        let off = (r.at & 0x07FF_FFFF) as usize;
        self.chunks.get(ci).and_then(|c| c.get(off..off + r.len as usize)).unwrap_or(&[])
    }
}

pub struct Concepts {
    pub n: usize,
    pub sys: &'static mut [u16],
    pub code: &'static mut [u64], // packed Sref: at << 32 | len
    pub label: &'static mut [u64],
    hash: &'static mut [u32],
    pub nsys: usize, // declared systems beyond the well-known ones
    sys_ref: &'static mut [u64],
    pub st: Strings,
    pub nbuiltin: usize,
    /// per concept: bit 0 the code, bit 1 the label contains '"' or '\\' (needs JSON escaping)
    esc: &'static mut [u8],
    sys_esc: &'static mut [u8],
    /// ids of the built-in tables, fixed at construction
    pub obs_g: [u32; 22],
    pub flow_g: [u32; 5],
    pub level_g: [[u32; 7]; 7],
    pub sym_g: [u32; 35],
    pub med_g: [u32; 7],
    pub iv_code_g: [u32; 15],
    pub iv_val_g: [u32; 15],
    pub proc_g: [u32; 13],
    pub cond_g: [u32; 15],
    pub cov_g: [u32; 17],
    pub covval_g: [u32; 3],
    pub covcomp_g: u32,
    pub q_g: [u32; 7],
    pub ans_g: [[u32; vocab::MAX_ANSWERS]; 7],
}
fn needs_esc(s: &[u8]) -> bool {
    s.iter().any(|&c| c == b'"' || c == b'\\')
}

fn pack(r: Sref) -> u64 {
    ((r.at as u64) << 32) | r.len as u64
}
fn unpack(v: u64) -> Sref {
    Sref { at: (v >> 32) as u32, len: v as u32 }
}
fn fnv(sys: u16, code: &[u8]) -> u32 {
    let mut h: u32 = 0x811c9dc5;
    for b in sys.to_le_bytes().iter().chain(code.iter()) {
        h ^= *b as u32;
        h = h.wrapping_mul(0x01000193);
    }
    h
}

impl Concepts {
    pub fn new<M: Mem>(m: &mut M) -> R<Concepts> {
        let mut c = Concepts {
            n: 0,
            sys: alloc(m, MAX_CONCEPTS)?,
            code: alloc(m, MAX_CONCEPTS)?,
            label: alloc(m, MAX_CONCEPTS)?,
            hash: alloc(m, HASH_SLOTS)?,
            nsys: 0,
            sys_ref: alloc(m, MAX_SYSTEMS)?,
            st: Strings::new(),
            nbuiltin: 0,
            esc: alloc(m, MAX_CONCEPTS)?,
            sys_esc: alloc(m, MAX_SYSTEMS)?,
            obs_g: [0; 22],
            flow_g: [0; 5],
            level_g: [[0; 7]; 7],
            sym_g: [0; 35],
            med_g: [0; 7],
            iv_code_g: [0; 15],
            iv_val_g: [0; 15],
            proc_g: [0; 13],
            cond_g: [0; 15],
            cov_g: [0; 17],
            covval_g: [0; 3],
            covcomp_g: 0,
            q_g: [0; 7],
            ans_g: [[u32::MAX; vocab::MAX_ANSWERS]; 7],
        };
        for (s, code) in vocab::all_builtins() {
            c.intern(m, s, code)?;
        }
        c.nbuiltin = c.n;
        for (i, b) in vocab::OBS.iter().enumerate() {
            let g = c.find(b.0, b.1).unwrap_or(0);
            put(&mut c.obs_g, i, g);
        }
        for (i, b) in vocab::FLOW_VALUE.iter().enumerate() {
            let g = c.find(b.0, b.1).unwrap_or(0);
            put(&mut c.flow_g, i, g);
        }
        for s in 0..7 {
            for (i, b) in vocab::level_concepts(s).iter().enumerate() {
                let g = c.find(b.0, b.1).unwrap_or(0);
                if let Some(row) = c.level_g.get_mut(s) {
                    put(row, i, g);
                }
            }
        }
        for (i, b) in vocab::SYMPTOMS.iter().enumerate() {
            let g = c.find(b.0, b.1).unwrap_or(0);
            put(&mut c.sym_g, i, g);
        }
        for (i, b) in vocab::MEDICATIONS.iter().enumerate() {
            let g = c.find(b.0, b.1).unwrap_or(0);
            put(&mut c.med_g, i, g);
        }
        for (i, (o, v)) in vocab::INTERVAL_CODE.iter().enumerate() {
            let oc = at(&vocab::OBS, *o);
            let g = c.find(oc.0, oc.1).unwrap_or(0);
            put(&mut c.iv_code_g, i, g);
            let g = c.find(v.0, v.1).unwrap_or(0);
            put(&mut c.iv_val_g, i, g);
        }
        for (i, b) in vocab::PROCEDURE_CODE.iter().enumerate() {
            let g = c.find(b.0, b.1).unwrap_or(0);
            put(&mut c.proc_g, i, g);
        }
        for (i, b) in vocab::CONDITIONS.iter().enumerate() {
            let g = c.find(b.0, b.1).unwrap_or(0);
            put(&mut c.cond_g, i, g);
        }
        for (i, b) in vocab::COVERAGE_SERIES_KEY.iter().enumerate() {
            let g = c.find(b.0, b.1).unwrap_or(0);
            put(&mut c.cov_g, i, g);
        }
        for (i, b) in vocab::COVERAGE_VALUE.iter().enumerate() {
            let g = c.find(b.0, b.1).unwrap_or(0);
            put(&mut c.covval_g, i, g);
        }
        c.covcomp_g = c.find(vocab::COVERAGE_COMPONENT.0, vocab::COVERAGE_COMPONENT.1).unwrap_or(0);
        for (i, q) in vocab::QUESTIONS.iter().enumerate() {
            let g = c.find(vocab::LOINC, q.code).unwrap_or(0);
            put(&mut c.q_g, i, g);
            for (j, a) in q.answers.iter().enumerate() {
                let g = c.find(vocab::LOINC, a.1).unwrap_or(0);
                if let Some(row) = c.ans_g.get_mut(i) {
                    put(row, j, g);
                }
            }
        }
        Ok(c)
    }
    pub fn code_of(&self, g: u32) -> &[u8] {
        self.st.get(unpack(at(self.code, g as usize)))
    }
    pub fn sys_of(&self, g: u32) -> u16 {
        at(self.sys, g as usize)
    }
    pub fn label_of(&self, g: u32) -> Option<&[u8]> {
        let r = unpack(at(self.label, g as usize));
        if r.len == 0 {
            None
        } else {
            Some(self.st.get(r))
        }
    }
    pub fn set_label<M: Mem>(&mut self, m: &mut M, g: u32, s: &[u8]) -> R<()> {
        let r = self.st.add(m, s)?;
        put(self.label, g as usize, pack(r));
        let e = at(self.esc, g as usize) & 1;
        put(self.esc, g as usize, e | if needs_esc(s) { 2 } else { 0 });
        Ok(())
    }
    pub fn label_ref(&self, g: u32) -> Sref {
        unpack(at(self.label, g as usize))
    }
    pub fn code_ref(&self, g: u32) -> Sref {
        unpack(at(self.code, g as usize))
    }
    /// The stored URI of a declared (non-well-known) system.
    pub fn sys_ref(&self, s: u16) -> Sref {
        let s = s as usize;
        if s < vocab::WELL_KNOWN.len() {
            Sref::default()
        } else {
            unpack(at(self.sys_ref, s - vocab::WELL_KNOWN.len()))
        }
    }
    pub fn clear_label(&mut self, g: u32) {
        put(self.label, g as usize, 0);
    }
    pub fn system_uri(&self, s: u16) -> &[u8] {
        let s = s as usize;
        if s < vocab::WELL_KNOWN.len() {
            at(&vocab::WELL_KNOWN, s)
        } else {
            self.st.get(unpack(at(self.sys_ref, s - vocab::WELL_KNOWN.len())))
        }
    }
    pub fn is_well_known(s: u16) -> bool {
        (s as usize) < vocab::WELL_KNOWN.len()
    }
    /// System index of a URI, declaring it if new.
    pub fn system<M: Mem>(&mut self, m: &mut M, uri: &[u8]) -> R<u16> {
        if let Some(i) = self.find_system(uri) {
            return Ok(i);
        }
        if self.nsys >= MAX_SYSTEMS {
            return Err(limit("more code systems than concepts"));
        }
        let r = self.st.add(m, uri)?;
        put(self.sys_ref, self.nsys, pack(r));
        put(self.sys_esc, self.nsys, needs_esc(uri) as u8);
        self.nsys += 1;
        Ok((vocab::WELL_KNOWN.len() + self.nsys - 1) as u16)
    }
    pub fn find_system(&self, uri: &[u8]) -> Option<u16> {
        for (i, w) in vocab::WELL_KNOWN.iter().enumerate() {
            if *w == uri {
                return Some(i as u16);
            }
        }
        (0..self.nsys).find(|&i| self.st.get(unpack(at(self.sys_ref, i))) == uri).map(|i| (i + vocab::WELL_KNOWN.len()) as u16)
    }
    pub fn find(&self, sys: u16, code: &[u8]) -> Option<u32> {
        let mut h = fnv(sys, code) as usize & (HASH_SLOTS - 1);
        for _ in 0..HASH_SLOTS {
            let v = at(self.hash, h);
            if v == 0 {
                return None;
            }
            let g = v - 1;
            if self.sys_of(g) == sys && self.code_of(g) == code {
                return Some(g);
            }
            h = (h + 1) & (HASH_SLOTS - 1);
        }
        None
    }
    /// Returns (id, is_new).
    pub fn intern<M: Mem>(&mut self, m: &mut M, sys: u16, code: &[u8]) -> R<(u32, bool)> {
        let mut h = fnv(sys, code) as usize & (HASH_SLOTS - 1);
        for _ in 0..HASH_SLOTS {
            let v = at(self.hash, h);
            if v == 0 {
                break;
            }
            let g = v - 1;
            if self.sys_of(g) == sys && self.code_of(g) == code {
                return Ok((g, false));
            }
            h = (h + 1) & (HASH_SLOTS - 1);
        }
        if self.n >= MAX_CONCEPTS {
            return Err(limit("more than 21504 distinct concepts"));
        }
        let r = self.st.add(m, code)?;
        let g = self.n as u32;
        put(self.esc, self.n, needs_esc(code) as u8);
        put(self.sys, self.n, sys);
        put(self.code, self.n, pack(r));
        put(self.hash, h, g + 1);
        self.n += 1;
        Ok((g, true))
    }
    pub fn code_needs_esc(&self, g: u32) -> bool {
        at(self.esc, g as usize) & 1 != 0
    }
    pub fn label_needs_esc(&self, g: u32) -> bool {
        at(self.esc, g as usize) & 2 != 0
    }
    pub fn sys_needs_esc(&self, s: u16) -> bool {
        (s as usize) >= vocab::WELL_KNOWN.len() && at(self.sys_esc, s as usize - vocab::WELL_KNOWN.len()) != 0
    }
    pub fn builtin(&self, bc: vocab::Bc) -> u32 {
        self.find(bc.0, bc.1).unwrap_or(0)
    }

    /// The order of two systems as key prefixes: "uriA|" vs "uriB|".
    fn cmp_sys(&self, a: u16, b: u16) -> core::cmp::Ordering {
        let ka = self.system_uri(a).iter().chain(b"|".iter());
        let kb = self.system_uri(b).iter().chain(b"|".iter());
        ka.cmp(kb)
    }
    /// Canonical rank of every concept (0 = first in `compareAnyConcept` order).
    /// One bottom-up merge sort; systems are ranked first so that comparing two
    /// concepts costs at most the shorter code's length (FORMAT.md 5).
    /// Canonical concept order of two concepts (as `ranks`), without building the ranks;
    /// the same on both sides of the codec whatever the order the concepts were interned in.
    pub fn cmp_concepts(&self, a: u32, b: u32) -> core::cmp::Ordering {
        let (sa, sb) = (self.sys_of(a), self.sys_of(b));
        if sa == vocab::SCT && sb == vocab::SCT {
            let (x, y) = (self.code_of(a), self.code_of(b));
            x.len().cmp(&y.len()).then_with(|| x.cmp(y))
        } else if sa == vocab::SCT {
            core::cmp::Ordering::Less
        } else if sb == vocab::SCT {
            core::cmp::Ordering::Greater
        } else if sa != sb {
            self.cmp_sys(sa, sb)
        } else {
            self.code_of(a).cmp(self.code_of(b))
        }
    }
    pub fn ranks<M: Mem>(&self, m: &mut M) -> R<&'static [u32]> {
        let ns = vocab::WELL_KNOWN.len() + self.nsys;
        let sord: &'static mut [u32] = alloc(m, ns)?;
        let stmp: &'static mut [u32] = alloc(m, ns)?;
        for (i, x) in sord.iter_mut().enumerate() {
            *x = i as u32;
        }
        merge_sort(sord, stmp, |a, b| self.cmp_sys(a as u16, b as u16) == core::cmp::Ordering::Less);
        let srank: &'static mut [u32] = alloc(m, ns)?;
        for (r, &s) in sord.iter().enumerate() {
            put(srank, s as usize, r as u32);
        }
        let n = self.n;
        let ord: &'static mut [u32] = alloc(m, n)?;
        let tmp: &'static mut [u32] = alloc(m, n)?;
        for (i, x) in ord.iter_mut().enumerate() {
            *x = i as u32;
        }
        let srank: &[u32] = srank;
        merge_sort(ord, tmp, |a, b| {
            let (sa, sb) = (self.sys_of(a), self.sys_of(b));
            let o = if sa == vocab::SCT && sb == vocab::SCT {
                let (x, y) = (self.code_of(a), self.code_of(b));
                x.len().cmp(&y.len()).then_with(|| x.cmp(y))
            } else if sa == vocab::SCT {
                core::cmp::Ordering::Less
            } else if sb == vocab::SCT {
                core::cmp::Ordering::Greater
            } else if sa != sb {
                at(srank, sa as usize).cmp(&at(srank, sb as usize))
            } else {
                self.code_of(a).cmp(self.code_of(b))
            };
            o == core::cmp::Ordering::Less
        });
        let rank: &'static mut [u32] = alloc(m, n)?;
        for (r, &g) in ord.iter().enumerate() {
            put(rank, g as usize, r as u32);
        }
        Ok(rank)
    }

    /// Canonical concept order with an optional built-in table (`compareConcepts`):
    /// table index first, then SNOMED CT ids numerically, then the key "system|code"
    /// in code-point (UTF-8 byte) order.
    pub fn cmp(&self, a: u32, b: u32, table: &[u32]) -> core::cmp::Ordering {
        use core::cmp::Ordering::*;
        if a == b {
            return Equal;
        }
        let ia = table.iter().position(|&x| x == a);
        let ib = table.iter().position(|&x| x == b);
        match (ia, ib) {
            (Some(x), Some(y)) => return x.cmp(&y),
            (Some(_), None) => return Less,
            (None, Some(_)) => return Greater,
            _ => {}
        }
        let (sa, sb) = (self.sys_of(a) == vocab::SCT, self.sys_of(b) == vocab::SCT);
        if sa && sb {
            let (x, y) = (self.code_of(a), self.code_of(b));
            return x.len().cmp(&y.len()).then_with(|| x.cmp(y));
        }
        if sa != sb {
            return if sa { Less } else { Greater };
        }
        // compare "system|code" byte strings
        let ka = self.system_uri(self.sys_of(a)).iter().chain(b"|".iter()).chain(self.code_of(a).iter());
        let kb = self.system_uri(self.sys_of(b)).iter().chain(b"|".iter()).chain(self.code_of(b).iter());
        ka.cmp(kb)
    }
}

/// Stable bottom-up merge sort of `a` (scratch `t`, same length).
pub fn merge_sort(a: &mut [u32], t: &mut [u32], less: impl Fn(u32, u32) -> bool) {
    let n = a.len().min(t.len());
    let mut w = 1usize;
    while w < n {
        let mut lo = 0usize;
        while lo < n {
            let mid = (lo + w).min(n);
            let hi = (lo + 2 * w).min(n);
            let (mut i, mut j, mut k) = (lo, mid, lo);
            while k < hi {
                let take_left = j >= hi || (i < mid && !less(at(a, j), at(a, i)));
                if take_left {
                    put(t, k, at(a, i));
                    i += 1;
                } else {
                    put(t, k, at(a, j));
                    j += 1;
                }
                k += 1;
            }
            lo = hi;
        }
        for k in 0..n {
            put(a, k, at(t, k));
        }
        w *= 2;
    }
}

/// Sort key of a concept: its table position, else table length + canonical rank.
#[inline]
pub fn rank_key(rank: &[u32], table: &[u32], g: u32) -> u32 {
    match table.iter().position(|&x| x == g) {
        Some(i) => i as u32,
        None => table.len() as u32 + at(rank, g as usize),
    }
}

/// Canonical order of two concepts given ranks and an optional table (table first).
#[inline]
pub fn rank_less(rank: &[u32], table: &[u32], a: u32, b: u32) -> bool {
    let ia = table.iter().position(|&x| x == a);
    let ib = table.iter().position(|&x| x == b);
    match (ia, ib) {
        (Some(x), Some(y)) => x < y,
        (Some(_), None) => true,
        (None, Some(_)) => false,
        _ => at(rank, a as usize) < at(rank, b as usize),
    }
}
