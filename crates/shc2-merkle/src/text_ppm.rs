//! Bounded substring prediction and adaptive Order-0..5 PPM (`TextPpm`) directly over `range.rs` (`Wire`),
//! with Pass-1 warmup and optional immutable public-lexicon `StaticTextModel` (`TextModelObj`).
//!
//! Pure integer math, zero `unsafe`, bounded memory (fixed tables and a capped arena), bit-exact and
//! deterministic across x86_64 and wasm32.

use crate::range::{BitModel, Wire};
use crate::vocab::read_uvarint;
#[cfg(feature = "encode")]
use crate::vocab::write_uvarint;
use crate::{Error, Result};

/// Alphabet size: bytes `0..=255` plus string terminator `EOS = 256`.
pub const ALPHABET: usize = 257;
pub const EOS: u16 = 256;

const MAX_ORDER: usize = 5;
const HASH_BITS: usize = 16; // 65536 context slots
const HASH_SIZE: usize = 1 << HASH_BITS;
const HASH_MASK: usize = HASH_SIZE - 1;
const PROBE_LEN: usize = 4;
const MAX_ARENA_ENTRIES: usize = 131072; // bounded arena cap
const NONE: u32 = u32::MAX;

/// Immutable, content-addressed static byte n-gram prior (`TextModelObj`, `MKV1` kind = 8).
///
/// Stores quantized conditional next-byte weights for Order-0, Order-1, Order-2, and Order-3
/// contexts compiled strictly from official public assets (FHIR R4 schema, spec text, THO/Big-4
/// terminology displays — zero corpus leakage).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StaticTextModel {
    pub o0: [u16; 256],
    /// Order-1: indexed directly by prev byte `0..256`; slice is `o1_pairs[o1_off[b]..o1_off[b+1]]`.
    pub o1_off: Vec<u32>,
    pub o1_pairs: Vec<(u8, u8)>,
    /// Order-2: sorted 16-bit keys `(b1 << 8) | b0`.
    pub o2_keys: Vec<u16>,
    pub o2_off: Vec<u32>,
    pub o2_pairs: Vec<(u8, u8)>,
    /// Order-3: sorted 24-bit keys `(b2 << 16) | (b1 << 8) | b0`.
    pub o3_keys: Vec<u32>,
    pub o3_off: Vec<u32>,
    pub o3_pairs: Vec<(u8, u8)>,
}

impl Default for StaticTextModel {
    fn default() -> Self {
        Self {
            o0: [0; 256],
            o1_off: Vec::new(),
            o1_pairs: Vec::new(),
            o2_keys: Vec::new(),
            o2_off: Vec::new(),
            o2_pairs: Vec::new(),
            o3_keys: Vec::new(),
            o3_off: Vec::new(),
            o3_pairs: Vec::new(),
        }
    }
}

const TM_MAGIC: &[u8; 4] = b"TM01";

impl StaticTextModel {
    #[inline]
    pub fn lookup_o1(&self, b0: u8) -> &[(u8, u8)] {
        if self.o1_off.len() <= 256 {
            return &[];
        }
        let s = self.o1_off[b0 as usize] as usize;
        let e = self.o1_off[b0 as usize + 1] as usize;
        &self.o1_pairs[s..e]
    }

    #[inline]
    pub fn lookup_o2(&self, b1: u8, b0: u8) -> &[(u8, u8)] {
        let key = ((b1 as u16) << 8) | (b0 as u16);
        match self.o2_keys.binary_search(&key) {
            Ok(i) => {
                let s = self.o2_off[i] as usize;
                let e = self.o2_off[i + 1] as usize;
                &self.o2_pairs[s..e]
            }
            Err(_) => &[],
        }
    }

    #[inline]
    pub fn lookup_o3(&self, b2: u8, b1: u8, b0: u8) -> &[(u8, u8)] {
        let key = ((b2 as u32) << 16) | ((b1 as u32) << 8) | (b0 as u32);
        match self.o3_keys.binary_search(&key) {
            Ok(i) => {
                let s = self.o3_off[i] as usize;
                let e = self.o3_off[i + 1] as usize;
                &self.o3_pairs[s..e]
            }
            Err(_) => &[],
        }
    }

    #[cfg(feature = "encode")]
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(
            512 + self.o1_pairs.len() * 2 + self.o2_keys.len() * 3 + self.o2_pairs.len() * 2
                + self.o3_keys.len() * 4 + self.o3_pairs.len() * 2,
        );
        out.extend_from_slice(TM_MAGIC);
        for &w in &self.o0 {
            write_uvarint(w as u64, &mut out);
        }
        // Order-1
        for i in 0..256 {
            let len = if self.o1_off.len() > 256 {
                self.o1_off[i + 1] - self.o1_off[i]
            } else {
                0
            };
            write_uvarint(len as u64, &mut out);
        }
        for &(sym, w) in &self.o1_pairs {
            out.push(sym);
            out.push(w);
        }
        // Order-2: delta-coded sorted keys, lengths, then pairs
        write_uvarint(self.o2_keys.len() as u64, &mut out);
        let mut prev = 0u32;
        for &k in &self.o2_keys {
            write_uvarint((k as u32 - prev) as u64, &mut out);
            prev = k as u32;
        }
        for i in 0..self.o2_keys.len() {
            write_uvarint((self.o2_off[i + 1] - self.o2_off[i]) as u64, &mut out);
        }
        for &(sym, w) in &self.o2_pairs {
            out.push(sym);
            out.push(w);
        }
        // Order-3: delta-coded sorted keys, lengths, then pairs
        write_uvarint(self.o3_keys.len() as u64, &mut out);
        let mut prev3 = 0u32;
        for &k in &self.o3_keys {
            write_uvarint((k - prev3) as u64, &mut out);
            prev3 = k;
        }
        for i in 0..self.o3_keys.len() {
            write_uvarint((self.o3_off[i + 1] - self.o3_off[i]) as u64, &mut out);
        }
        for &(sym, w) in &self.o3_pairs {
            out.push(sym);
            out.push(w);
        }
        out
    }

    pub fn from_bytes(buf: &[u8]) -> Result<Self> {
        if buf.len() < 4 || &buf[..4] != TM_MAGIC {
            return Err(Error::Format("bad TextModelObj magic".into()));
        }
        let mut pos = 4usize;
        let mut o0 = [0u16; 256];
        for slot in &mut o0 {
            *slot = read_uvarint(buf, &mut pos)? as u16;
        }
        let read_pairs = |buf: &[u8], pos: &mut usize, total: usize| -> Result<Vec<(u8, u8)>> {
            if *pos + total * 2 > buf.len() {
                return Err(Error::Format("truncated TextModelObj pairs".into()));
            }
            let mut pairs = Vec::with_capacity(total);
            for _ in 0..total {
                pairs.push((buf[*pos], buf[*pos + 1]));
                *pos += 2;
            }
            Ok(pairs)
        };
        // Order-1
        let mut o1_off = Vec::with_capacity(257);
        let mut acc = 0u32;
        o1_off.push(0);
        for _ in 0..256 {
            acc += read_uvarint(buf, &mut pos)? as u32;
            o1_off.push(acc);
        }
        let o1_pairs = read_pairs(buf, &mut pos, acc as usize)?;
        // Order-2
        let n2 = read_uvarint(buf, &mut pos)? as usize;
        let mut o2_keys = Vec::with_capacity(n2);
        let mut prev2 = 0u32;
        for _ in 0..n2 {
            prev2 += read_uvarint(buf, &mut pos)? as u32;
            o2_keys.push(prev2 as u16);
        }
        let mut o2_off = Vec::with_capacity(n2 + 1);
        let mut acc2 = 0u32;
        o2_off.push(0);
        for _ in 0..n2 {
            acc2 += read_uvarint(buf, &mut pos)? as u32;
            o2_off.push(acc2);
        }
        let o2_pairs = read_pairs(buf, &mut pos, acc2 as usize)?;
        // Order-3
        let n3 = read_uvarint(buf, &mut pos)? as usize;
        let mut o3_keys = Vec::with_capacity(n3);
        let mut prev3 = 0u32;
        for _ in 0..n3 {
            prev3 += read_uvarint(buf, &mut pos)? as u32;
            o3_keys.push(prev3);
        }
        let mut o3_off = Vec::with_capacity(n3 + 1);
        let mut acc3 = 0u32;
        o3_off.push(0);
        for _ in 0..n3 {
            acc3 += read_uvarint(buf, &mut pos)? as u32;
            o3_off.push(acc3);
        }
        let o3_pairs = read_pairs(buf, &mut pos, acc3 as usize)?;
        Ok(Self { o0, o1_off, o1_pairs, o2_keys, o2_off, o2_pairs, o3_keys, o3_off, o3_pairs })
    }
}

#[derive(Clone, Copy, Debug)]
struct Entry {
    sym: u16,
    weight: u16,
    next: u32,
}

// A single previous occurrence, chosen identically on both sides. The
// continuation may overlap the new run. The ring provides a fixed memory
// and distance bound. No lengths or offsets are read from untrusted input.
const MIN_MATCH: usize = 20;
const WINDOW: usize = 1 << 16;
#[derive(Clone)]
struct Matches {
    last: Vec<u32>,
    bytes: Vec<u16>,
    pos: usize,
    src: usize,
    run: usize,
    hit: [BitModel; 12],
}

impl Matches {
    fn new() -> Self {
        Self {
            last: vec![0; 1 << 16],
            bytes: vec![0; WINDOW],
            pos: 0,
            src: 0,
            run: 0,
            hit: [BitModel::from_counts(2, 12); 12],
        }
    }

    fn predict(&mut self) -> Option<u16> {
        let i = self.pos;
        if i < MIN_MATCH {
            return None;
        }
        let mut key = 0u32;
        for j in i - MIN_MATCH..i {
            key = key.wrapping_mul(317) ^ self.bytes[j % WINDOW] as u32;
        }
        let slot = (key.wrapping_mul(0x9e3779b1) >> 16) as usize;
        let p = std::mem::replace(&mut self.last[slot], i as u32) as usize;
        if self.run == 0 {
            if p < MIN_MATCH
                || i - p > WINDOW - MIN_MATCH
                || (1..=MIN_MATCH)
                    .any(|j| self.bytes[(i - j) % WINDOW] != self.bytes[(p - j) % WINDOW])
            {
                return None;
            }
            self.src = p;
        }
        Some(self.bytes[self.src % WINDOW])
    }
    fn record(&mut self, sym: u16) {
        self.bytes[self.pos % WINDOW] = sym;
        self.pos += 1;
    }
}

/// Online adaptive Order-0..5 PPM coder with full exclusion, Pass-1 warmup, and optional
/// static public-lexicon prior.
#[derive(Clone)]
pub struct TextPpm {
    matches: Matches,
    escapes: Vec<BitModel>,
    /// Order-0 dynamic weights, initialized on first observation.
    o0: [u16; ALPHABET],
    o0_total: u32,
    /// Open-addressed 4-way probe context table for orders 1..=5.
    tags: Vec<u32>,
    heads: Vec<u32>,
    entries: Vec<Entry>,
    /// Last 5 symbols (`ctx[0]` is most recent; initialized to `EOS` at string start).
    ctx: [u16; MAX_ORDER],
}

impl Default for TextPpm {
    fn default() -> Self {
        Self::new()
    }
}

impl TextPpm {
    pub fn new() -> Self {
        Self {
            matches: Matches::new(),
            escapes: vec![BitModel::default(); 3 * 2 * MAX_ORDER * 8 * 8],
            o0: [0u16; ALPHABET],
            o0_total: 0,
            tags: vec![0u32; HASH_SIZE],
            heads: vec![NONE; HASH_SIZE],
            entries: Vec::with_capacity(2048),
            ctx: [EOS; MAX_ORDER],
        }
    }

    #[inline]
    pub fn reset_ctx(&mut self) {
        self.ctx = [EOS; MAX_ORDER];
    }

    /// Deterministically warm up the dynamic PPM tables with a Pass-1 string.
    pub fn warmup_str(&mut self, bytes: &[u8]) {
        self.reset_ctx();
        for &b in bytes {
            self.update(b as u16, 2, 0);
        }
        self.update(EOS, 2, 0);
    }

    /// Warm up softly (`step = 1`) with a newline/NUL-delimited byte chunk (e.g. `PriorObj.text_dict_chunks`).
    pub fn warmup_lines(&mut self, data: &[u8], step: u16) {
        self.reset_ctx();
        for &b in data {
            if b == b'\n' || b == 0 {
                self.update(EOS, step, 0);
                self.reset_ctx();
            } else {
                self.update(b as u16, step, 0);
            }
        }
    }

    /// Symmetrically encode or decode a single UTF-8 string terminated by `EOS`.
    pub fn code_str(&mut self, w: &mut Wire<'_, '_>, sm: Option<&StaticTextModel>, s: &mut String) -> Result<()> {
        self.code_str_bounded(w, sm, s, 4 * 1024 * 1024)
    }

    /// `code_str`, failing when a decoded string would exceed `max_len` bytes.
    pub fn code_str_bounded(&mut self, w: &mut Wire<'_, '_>, sm: Option<&StaticTextModel>, s: &mut String, max_len: usize) -> Result<()> {
        self.reset_ctx();
        if w.is_enc() {
            for &b in s.as_bytes() {
                let _ = self.code_sym(w, sm, b as u16);
            }
            let _ = self.code_sym(w, sm, EOS);
            Ok(())
        } else {
            let mut out = Vec::with_capacity(24);
            loop {
                let sym = self.code_sym(w, sm, 0);
                w.check_input()?;
                if sym == EOS {
                    break;
                }
                out.push(sym as u8);
                if out.len() > max_len {
                    return Err(Error::Format("PPM string exceeds the card item budget".into()));
                }
            }
            *s = String::from_utf8(out).map_err(|_| Error::Format("invalid UTF-8 from PPM".into()))?;
            Ok(())
        }
    }

    /// Symmetrically encode or decode a raw byte slice of known length `len` (no EOS needed).
    pub fn code_bytes(&mut self, w: &mut Wire<'_, '_>, sm: Option<&StaticTextModel>, buf: &mut Vec<u8>, len: usize) -> Result<()> {
        self.reset_ctx();
        if !w.is_enc() {
            buf.clear();
            buf.reserve(len);
        }
        for i in 0..len {
            let sym_in = if w.is_enc() { buf[i] as u16 } else { 0 };
            let sym = self.code_sym(w, sm, sym_in);
            if !w.is_enc() {
                w.check_input()?;
                if sym == EOS {
                    return Err(Error::Format("unexpected EOS in raw pool".into()));
                }
                buf.push(sym as u8);
            }
        }
        Ok(())
    }

    #[inline]
    fn ctx_key(&self, order: usize) -> u32 {
        let mut h = (order as u32).wrapping_mul(0x9E37_79B1) ^ 0x85EB_CA6B;
        for i in 0..order {
            h ^= (self.ctx[i] as u32).wrapping_add(1);
            h = h.wrapping_mul(0x27D4_EB2D);
            h ^= h >> 15;
        }
        if h == 0 { 1 } else { h }
    }

    #[inline]
    fn find_slot(&self, key: u32) -> Option<usize> {
        let base = (key as usize) & HASH_MASK;
        for p in 0..PROBE_LEN {
            let idx = (base + p) & HASH_MASK;
            let t = self.tags[idx];
            if t == key {
                return Some(idx);
            }
            if t == 0 {
                return None;
            }
        }
        None
    }

    #[inline]
    fn static_slice<'s>(&self, sm: Option<&'s StaticTextModel>, order: usize) -> &'s [(u8, u8)] {
        let Some(sm) = sm else { return &[]; };
        if self.ctx[0] >= 256 {
            return &[];
        }
        match order {
            1 => sm.lookup_o1(self.ctx[0] as u8),
            2 if self.ctx[1] < 256 => sm.lookup_o2(self.ctx[1] as u8, self.ctx[0] as u8),
            3 if self.ctx[1] < 256 && self.ctx[2] < 256 => {
                sm.lookup_o3(self.ctx[2] as u8, self.ctx[1] as u8, self.ctx[0] as u8)
            }
            _ => &[],
        }
    }

    fn code_sym(&mut self, w: &mut Wire<'_, '_>, sm: Option<&StaticTextModel>, sym_in: u16) -> u16 {
        let mut excl = [0u64; 5];
        if let Some(expected) = self.matches.predict() {
            let model = ((self.matches.run + 1).ilog2() as usize).min(11);
            if w.bm(&mut self.matches.hit[model], sym_in == expected) {
                self.matches.src += 1;
                self.matches.run += 1;
                self.matches.record(expected);
                // Advance context without teaching the model a long copied run.
                self.ctx.rotate_right(1);
                self.ctx[0] = expected;
                return expected;
            }
            set_excl(&mut excl, expected);
            self.matches.run = 0;
        }
        let mut out_sym: Option<u16> = None;
        let mut matched_order: usize = 0;

        // Orders MAX_ORDER down to 1 (Orders 4..5 purely online; Orders 1..3 optionally blended with static prior)
        for order in (1..=MAX_ORDER).rev() {
            let key = self.ctx_key(order);
            let dyn_head = self.find_slot(key).map_or(NONE, |slot| self.heads[slot]);
            let st_pairs = if order <= 3 { self.static_slice(sm, order) } else { &[] };
            if dyn_head == NONE && st_pairs.is_empty() {
                continue;
            }

            let mut syms = [(0u16, 0u16); ALPHABET];
            let mut n = 0usize;
            let mut dyn_sum = 0u32;


            // 1) Collect non-excluded dynamic observations in exact PPMD units
            let mut cur = dyn_head;
            while cur != NONE {
                let e = self.entries[cur as usize];
                if !is_excl(&excl, e.sym) {
                    syms[n] = (e.sym, e.weight);
                    n += 1;
                    dyn_sum += e.weight as u32;

                }
                cur = e.next;
            }

            // 2) Blend optional static prior ONLY while dynamic evidence is light (dyn_sum < 16),
            // so card-local adaptation dominates cleanly once seen!
            let use_static = !st_pairs.is_empty() && dyn_sum < 16;
            let sum = if !use_static {
                if n == 0 {
                    continue;
                }
                dyn_sum
            } else {
                // Scale dynamic observations up (6x) so even 1-2 card-local hits strongly outrank static prior
                let mut sum = 0u32;
                for item in &mut syms[..n] {
                    let wt = (item.1 as u32 * 6).min(16384) as u16;
                    item.1 = wt;
                    sum += wt as u32;
                }
                // Normalize non-excluded static mass to a soft budget (<= 28) so it guides cold contexts
                // without ever clobbering dynamic counts or inflating escape penalty!
                let mut st_raw_sum = 0u32;
                for &(sb, sw) in st_pairs {
                    if !is_excl(&excl, sb as u16) {
                        st_raw_sum += sw.max(1) as u32;
                    }
                }

                if st_raw_sum > 0 {
                    let budget = if dyn_sum == 0 { 28u32 } else { 14u32 };
                    for &(sb, sw) in st_pairs {
                        let s = sb as u16;
                        if is_excl(&excl, s) {
                            continue;
                        }
                        let sw16 = ((sw.max(1) as u32 * budget + st_raw_sum / 2) / st_raw_sum).clamp(1, 28) as u16;
                        let mut merged = false;
                        for item in &mut syms[..n] {
                            if item.0 == s {
                                item.1 = item.1.saturating_add(sw16);
                                sum += sw16 as u32;
                                merged = true;
                                break;
                            }
                        }
                        if !merged {
                            syms[n] = (s, sw16);
                            n += 1;
                            sum += sw16 as u32;

                        }
                    }
                }
                if n == 0 {
                    continue;
                }
                sum
            };

            // Estimate the escape probability separately from the distribution
            // within a context. Similar contexts share evidence on this card.
            let class = match self.ctx[0] {
                48..=57 => 1,
                65..=90 | 97..=122 => 2,
                _ => 0,
            };
            let bucket = ((class * MAX_ORDER + order - 1) * 2 + use_static as usize) * 64
                + n.ilog2().min(7) as usize * 8
                + (sum / n as u32).ilog2().min(7) as usize;
            let hit = w.is_enc() && syms[..n].iter().any(|&(sym, _)| sym == sym_in);
            if !w.bm(&mut self.escapes[bucket], !hit) {
                out_sym = if n == 1 { Some(syms[0].0) }
                    else { code_dist(w, &syms[..n], sum, 0, sum, sym_in) };
                matched_order = order;
                break;
            }
            for &(s, _) in &syms[..n] {
                set_excl(&mut excl, s);
            }
        }

        // Order 0 (dynamic + optional static o0)
        if out_sym.is_none() {
            let mut syms = [(0u16, 0u16); ALPHABET];
            let mut n = 0usize;
            let mut sum = 0u32;
            let mut dyn_u = 0u32;
            let st_o0 = sm.map(|m| &m.o0);
            for s in 0..ALPHABET {
                if is_excl(&excl, s as u16) {
                    continue;
                }
                let dw = self.o0[s];
                let sw = if s < 256 { st_o0.map_or(0, |a| (a[s] + 3) >> 2) } else { 0 };
                let wt = (dw as u32 * 2 + sw as u32).min(16384) as u16;
                if wt > 0 {
                    syms[n] = (s as u16, wt);
                    n += 1;
                    sum += wt as u32;
                    if dw > 0 {
                        dyn_u += 1;
                    }
                }
            }
            if n > 0 {
                let esc = (dyn_u * 4 + 4).clamp(1, 256);
                let total = sum + esc;
                if let Some(decoded) = code_dist(w, &syms[..n], sum, esc, total, sym_in) {
                    out_sym = Some(decoded);
                    matched_order = 0;
                } else {
                    for &(s, _) in &syms[..n] {
                        set_excl(&mut excl, s);
                    }
                }
            }
        }

        // Order -1: uniform over remaining non-excluded symbols in 0..ALPHABET
        let final_sym = match out_sym {
            Some(s) => s,
            None => {
                matched_order = 0;
                let mut rem = [0u16; ALPHABET];
                let mut nr = 0usize;
                let mut pos_in = 0u32;
                for s in 0..ALPHABET {
                    if !is_excl(&excl, s as u16) {
                        if w.is_enc() && s as u16 == sym_in {
                            pos_in = nr as u32;
                        }
                        rem[nr] = s as u16;
                        nr += 1;
                    }
                }
                let idx = w.uniform(pos_in, nr.max(1) as u32) as usize;
                rem[idx]
            }
        };

        // Textbook PPMD update exclusion: only update contexts at or above `matched_order`!
        self.matches.record(final_sym);
        self.update(final_sym, 2, matched_order);
        final_sym
    }

    fn update(&mut self, sym: u16, step: u16, min_order: usize) {
        if min_order == 0 {
            let s = sym as usize;
            let inc = if self.o0[s] == 0 { 1 } else { step };
            self.o0[s] = self.o0[s].saturating_add(inc);
            self.o0_total += inc as u32;
            if self.o0_total >= 4096 {
                self.o0_total = 0;
                for w in &mut self.o0 {
                    if *w > 0 {
                        *w = ((*w + 1) >> 1).max(1);
                        self.o0_total += *w as u32;
                    }
                }
            }
        }

        for order in min_order.max(1)..=MAX_ORDER {
            let key = self.ctx_key(order);
            let base = (key as usize) & HASH_MASK;
            let mut slot_opt = None;
            for p in 0..PROBE_LEN {
                let idx = (base + p) & HASH_MASK;
                if self.tags[idx] == key || self.tags[idx] == 0 {
                    slot_opt = Some(idx);
                    break;
                }
            }
            let Some(slot) = slot_opt else { continue; };
            if self.tags[slot] == 0 {
                self.tags[slot] = key;
                self.heads[slot] = NONE;
            }
            let mut cur = self.heads[slot];
            let mut found = false;
            let mut ctx_sum = 0u32;
            while cur != NONE {
                let e = &mut self.entries[cur as usize];
                if e.sym == sym {
                    e.weight = e.weight.saturating_add(step);
                    found = true;
                }
                ctx_sum += e.weight as u32;
                cur = e.next;
            }
            if !found && self.entries.len() < MAX_ARENA_ENTRIES {
                let id = self.entries.len() as u32;
                let next = self.heads[slot];
                self.entries.push(Entry { sym, weight: 1, next });
                self.heads[slot] = id;
                ctx_sum += 1;
            }
            if ctx_sum >= 1024 {
                let mut c = self.heads[slot];
                while c != NONE {
                    let e = &mut self.entries[c as usize];
                    e.weight = ((e.weight + 1) >> 1).max(1);
                    c = e.next;
                }
            }
        }

        for i in (1..MAX_ORDER).rev() {
            self.ctx[i] = self.ctx[i - 1];
        }
        self.ctx[0] = sym;
    }
}

#[inline]
fn is_excl(excl: &[u64; 5], sym: u16) -> bool {
    let s = sym as usize;
    (excl[s >> 6] & (1u64 << (s & 63))) != 0
}

#[inline]
fn set_excl(excl: &mut [u64; 5], sym: u16) {
    let s = sym as usize;
    excl[s >> 6] |= 1u64 << (s & 63);
}

/// Code either a symbol from `syms` or an escape (`None`) directly on `Wire`.
#[inline]
fn code_dist(
    w: &mut Wire<'_, '_>,
    syms: &[(u16, u16)],
    sum: u32,
    esc: u32,
    total: u32,
    sym_in: u16,
) -> Option<u16> {
    #[cfg(not(feature = "encode"))]
    let _ = sym_in;
    match w {
        #[cfg(feature = "encode")]
        Wire::Enc(e) => {
            let mut cum = 0u32;
            for &(s, wt) in syms {
                if s == sym_in {
                    e.enc_freq(cum, wt as u32, total);
                    return Some(s);
                }
                cum += wt as u32;
            }
            e.enc_freq(sum, esc, total);
            None
        }
        Wire::Dec(d) => {
            let (target, step) = d.dec_freq_target(total);
            if target >= sum {
                d.dec_freq_consume(sum, esc, step);
                return None;
            }
            let mut cum = 0u32;
            for &(s, wt) in syms {
                let w32 = wt as u32;
                if target < cum + w32 {
                    d.dec_freq_consume(cum, w32, step);
                    return Some(s);
                }
                cum += w32;
            }
            d.dec_freq_consume(sum, esc, step);
            None
        }
    }
}

#[cfg(all(test, feature = "encode"))]
mod tests {
    use super::*;
    use crate::range::{RangeDecoder, RangeEncoder};

    #[test]
    fn reject_eos_in_counted_bytes_and_stop_on_truncation() {
        let mut enc = RangeEncoder::new();
        TextPpm::new().code_str(&mut Wire::Enc(&mut enc), None, &mut String::new()).unwrap();
        let data = enc.finish();
        let mut dec = RangeDecoder::new(&data).unwrap();
        let mut raw = Vec::new();
        assert!(TextPpm::new().code_bytes(&mut Wire::Dec(&mut dec), None, &mut raw, 1).is_err());
        assert!(raw.is_empty());

        let mut enc = RangeEncoder::new();
        let mut bytes: Vec<u8> = (0..=255).collect();
        TextPpm::new().code_bytes(&mut Wire::Enc(&mut enc), None, &mut bytes, 256).unwrap();
        let data = enc.finish();
        let mut dec = RangeDecoder::new(&data[..5]).unwrap();
        assert!(TextPpm::new().code_bytes(&mut Wire::Dec(&mut dec), None, &mut raw, 256).is_err());
        assert!(dec.overran() && raw.len() < 256);
    }

    fn roundtrip_strings(warmup: &[&str], strs: &[&str], sm: Option<&StaticTextModel>) -> Vec<u8> {
        let mut enc = RangeEncoder::new();
        {
            let mut w = Wire::Enc(&mut enc);
            let mut ppm = TextPpm::new();
            for s in warmup {
                ppm.warmup_str(s.as_bytes());
            }
            for s in strs {
                let mut owned = (*s).to_owned();
                ppm.code_str(&mut w, sm, &mut owned).unwrap();
            }
        }
        let bytes = enc.finish();

        // Deterministic check: second encode must produce identical bytes
        let mut enc2 = RangeEncoder::new();
        {
            let mut w = Wire::Enc(&mut enc2);
            let mut ppm = TextPpm::new();
            for s in warmup {
                ppm.warmup_str(s.as_bytes());
            }
            for s in strs {
                let mut owned = (*s).to_owned();
                ppm.code_str(&mut w, sm, &mut owned).unwrap();
            }
        }
        assert_eq!(bytes, enc2.finish(), "PPM must be 100% deterministic");

        // Decode check
        let mut dec = RangeDecoder::new(&bytes).unwrap();
        let mut w = Wire::Dec(&mut dec);
        let mut ppm = TextPpm::new();
        for s in warmup {
            ppm.warmup_str(s.as_bytes());
        }
        for expected in strs {
            let mut got = String::new();
            ppm.code_str(&mut w, sm, &mut got).unwrap();
            assert_eq!(&got, expected);
        }
        bytes
    }

    #[test]
    fn roundtrip_empty_ascii_utf8_repetitive_clinical() {
        let samples = [
            "",
            "a",
            "Patient/12345",
            "Essential hypertension (disorder)",
            "Hyvää päivää! Ääkköset ja öljyä — €12,50 / µg/mL",
            "日本語テスト 🏥💊",
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "Blood pressure systolic and diastolic reading taken while seated at rest.",
            "Blood pressure systolic and diastolic reading taken while standing.",
            "<div xmlns=\"http://www.w3.org/1999/xhtml\"><p>Essential hypertension</p></div>",
            "",
            "2026-12-11T15:53:37Z",
        ];
        let cold = roundtrip_strings(&[], &samples, None);
        let warmed = roundtrip_strings(
            &[
                "Essential hypertension (disorder)",
                "Blood pressure systolic and diastolic",
                "<div xmlns=\"http://www.w3.org/1999/xhtml\"><p></p></div>",
            ],
            &samples,
            None,
        );
        let raw_len: usize = samples.iter().map(|s| s.len()).sum();
        assert!(cold.len() < raw_len, "PPM should compress: {} vs {}", cold.len(), raw_len);
        assert!(warmed.len() < cold.len(), "Pass-1 warmup should reduce size: {} vs {}", warmed.len(), cold.len());
    }

    #[test]
    fn matches_overlap_wrap_and_reset() {
        let source = "ab日\n--".repeat(15_000);
        let changed = format!("{source} changed");
        let pool = [source.as_str(), "", changed.as_str(), "ab日", source.as_str()];
        let first = roundtrip_strings(&[], &pool, None);
        assert_eq!(first, roundtrip_strings(&[], &pool, None));
        assert!(first.len() < 256);
    }

    #[test]
    fn static_model_serialization_and_blending() {
        let mut sm = StaticTextModel {
            o0: [0; 256],
            o1_off: vec![0; 257],
            o1_pairs: Vec::new(),
            o2_keys: vec![((b't' as u16) << 8) | b'h' as u16],
            o2_off: vec![0, 2],
            o2_pairs: vec![(b'e', 40), (b'a', 10)],
            o3_keys: vec![((b't' as u32) << 16) | ((b'h' as u32) << 8) | b'e' as u32],
            o3_off: vec![0, 1],
            o3_pairs: vec![(b' ', 50)],
        };
        sm.o0[b'e' as usize] = 20;
        sm.o0[b' ' as usize] = 25;
        let enc_bytes = sm.to_bytes();
        let dec_sm = StaticTextModel::from_bytes(&enc_bytes).unwrap();
        assert_eq!(sm, dec_sm);

        let samples = ["the patient has the therapy in the clinic"];
        let c_none = roundtrip_strings(&[], &samples, None);
        let c_stat = roundtrip_strings(&[], &samples, Some(&dec_sm));
        assert!(c_stat.len() <= c_none.len());
    }
}
