//! Zero-panic `TPK2` v2 terminology pack reader + stacked multi-pack chain + reversible display transforms.
//!
//! Shared across all 3 tiers:
//! - Tier 1: `assets/tho-7.5.0.tpk.br` (official R4 Core + HL7 THO 7.5.0, 62,508 concepts / 1,254 systems)
//! - Tier 2: `assets/packs/pack-*.tpk.br` (complete published standards: Open-Clinical, Drug-Standards, SNOMED-Full)
//! - Tier 3: ~3 KiB Domain Pocket Card packs (IG-local codes)
//!
//! Zero HashMaps needed: O(log S) URI lookup via `uri_sorted_order`, O(log B) + <=block_size front-coded
//! code lookup, O(log S) + O(1) block jump ordinal decode, dual `PT + HL7-FSN` hydration, and
//! 1-byte reversible case / SNOMED semantic-tag transform (plus compact case-flip diff).

use alloc::string::String;
use alloc::vec::Vec;

use crate::error::{EngineError, Result};

pub const TPK2_MAGIC: &[u8; 4] = b"TPK2";
pub const TPK2_FORMAT_VERSION: u8 = 2;
pub const TPK2_HEADER_SIZE: usize = 24;
pub const TPK2_SYS_DIR_ENTRY_SIZE: usize = 28;

pub const TPK2_DISP_NONE: u8 = 0x00;
pub const TPK2_DISP_PT_ONLY: u8 = 0x01;
pub const TPK2_DISP_PT_AND_FULL_FSN: u8 = 0x02;
pub const TPK2_DISP_PT_AND_SUFFIX_FSN: u8 = 0x03;

/// Standard published SNOMED CT editorial hierarchy semantic tags (for 1-byte reversible transform).
pub const SNOMED_TAGS: &[&str] = &[
    "disorder",
    "finding",
    "procedure",
    "qualifier value",
    "substance",
    "body structure",
    "morphologic abnormality",
    "observable entity",
    "situation",
    "physical object",
    "regime/therapy",
    "product",
    "clinical drug",
    "medicinal product",
    "medicinal product form",
    "organism",
    "occupation",
    "person",
    "environment",
    "event",
    "specimen",
    "tumor staging",
    "staging scale",
    "assessment scale",
    "cell structure",
    "attribute",
    "navigational concept",
    "social concept",
    "record artifact",
    "geographic location",
    "dose form",
    "unit of presentation",
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tpk2Concept {
    pub ordinal: u32,
    pub system: String,
    pub code: String,
    pub pt: String,
    pub fsn: Option<String>,
}

#[derive(Clone, Copy, Debug)]
struct SystemDirEntry {
    uri_off: usize,
    uri_len: usize,
    base_ordinal: u32,
    concept_count: u32,
    block_count: u32,
    block_offsets_off: usize,
    block_data_off: usize,
}

/// Zero-copy, zero-panic reader over a single uncompressed `TPK2` v2 binary pack.
#[derive(Clone, Debug)]
pub struct Tpk2Pack {
    data: Vec<u8>,
    pub flags: u8,
    pub block_size: u16,
    pub system_count: u32,
    pub total_concepts: u32,
    systems_dir_off: usize,
    uri_order_off: usize,
    pub pack_name: String,
    pub pack_version: String,
}

impl Tpk2Pack {
    /// Validate and wrap uncompressed `TPK2` v2 bytes.
    pub fn from_bytes(data: Vec<u8>) -> Result<Self> {
        if data.len() < TPK2_HEADER_SIZE {
            return Err(EngineError::Malformed("TPK2 buffer too short"));
        }
        if &data[0..4] != TPK2_MAGIC {
            return Err(EngineError::Malformed("invalid TPK2 magic"));
        }
        if data[4] != TPK2_FORMAT_VERSION {
            return Err(EngineError::Unsupported("unsupported TPK2 format version"));
        }
        let flags = data[5];
        let block_size = read_u16_le(&data, 6)?;
        if block_size == 0 {
            return Err(EngineError::Malformed("TPK2 block_size is zero"));
        }
        let system_count = read_u32_le(&data, 8)?;
        let total_concepts = read_u32_le(&data, 12)?;
        let systems_dir_off = read_u32_le(&data, 16)? as usize;
        let uri_order_off = read_u32_le(&data, 20)? as usize;

        let dir_bytes = (system_count as usize)
            .checked_mul(TPK2_SYS_DIR_ENTRY_SIZE)
            .ok_or(EngineError::Malformed("TPK2 system dir overflow"))?;
        let dir_end = systems_dir_off
            .checked_add(dir_bytes)
            .ok_or(EngineError::Malformed("TPK2 system dir end overflow"))?;
        if dir_end > data.len() {
            return Err(EngineError::Malformed("TPK2 system directory out of bounds"));
        }

        let uri_order_bytes = (system_count as usize)
            .checked_mul(4)
            .ok_or(EngineError::Malformed("TPK2 uri order overflow"))?;
        let uri_order_end = uri_order_off
            .checked_add(uri_order_bytes)
            .ok_or(EngineError::Malformed("TPK2 uri order end overflow"))?;
        if uri_order_end > data.len() {
            return Err(EngineError::Malformed("TPK2 uri_order table out of bounds"));
        }

        let mut pos = TPK2_HEADER_SIZE;
        let name_len = read_uvar_at(&data, &mut pos)?;
        let name_bytes = data
            .get(pos..pos.saturating_add(name_len))
            .ok_or(EngineError::Malformed("TPK2 pack_name out of bounds"))?;
        let pack_name = String::from(
            core::str::from_utf8(name_bytes)
                .map_err(|_| EngineError::Malformed("invalid UTF-8 in TPK2 pack_name"))?,
        );
        pos += name_len;

        let ver_len = read_uvar_at(&data, &mut pos)?;
        let ver_bytes = data
            .get(pos..pos.saturating_add(ver_len))
            .ok_or(EngineError::Malformed("TPK2 pack_version out of bounds"))?;
        let pack_version = String::from(
            core::str::from_utf8(ver_bytes)
                .map_err(|_| EngineError::Malformed("invalid UTF-8 in TPK2 pack_version"))?,
        );

        Ok(Self {
            data,
            flags,
            block_size,
            system_count,
            total_concepts,
            systems_dir_off,
            uri_order_off,
            pack_name,
            pack_version,
        })
    }

    fn sys_entry(&self, sid: u32) -> Result<SystemDirEntry> {
        if sid >= self.system_count {
            return Err(EngineError::Malformed("TPK2 system_id out of bounds"));
        }
        let off = self.systems_dir_off + (sid as usize) * TPK2_SYS_DIR_ENTRY_SIZE;
        Ok(SystemDirEntry {
            uri_off: read_u32_le(&self.data, off)? as usize,
            uri_len: read_u16_le(&self.data, off + 4)? as usize,
            base_ordinal: read_u32_le(&self.data, off + 8)?,
            concept_count: read_u32_le(&self.data, off + 12)?,
            block_count: read_u32_le(&self.data, off + 16)?,
            block_offsets_off: read_u32_le(&self.data, off + 20)? as usize,
            block_data_off: read_u32_le(&self.data, off + 24)? as usize,
        })
    }

    fn sys_uri_bytes(&self, entry: &SystemDirEntry) -> Result<&[u8]> {
        let end = entry
            .uri_off
            .checked_add(entry.uri_len)
            .ok_or(EngineError::Malformed("TPK2 uri span overflow"))?;
        self.data
            .get(entry.uri_off..end)
            .ok_or(EngineError::Malformed("TPK2 uri span out of bounds"))
    }

    /// O(log S) lookup of `system_id` by system URI (exact UTF-8 byte order).
    pub fn find_system_id(&self, uri: &str) -> Result<Option<u32>> {
        let target = uri.as_bytes();
        let mut lo = 0u32;
        let mut hi = self.system_count;
        while lo < hi {
            let mid = lo + ((hi - lo) >> 1);
            let sid = read_u32_le(&self.data, self.uri_order_off + (mid as usize) * 4)?;
            let entry = self.sys_entry(sid)?;
            let u = self.sys_uri_bytes(&entry)?;
            match u.cmp(target) {
                core::cmp::Ordering::Equal => return Ok(Some(sid)),
                core::cmp::Ordering::Less => lo = mid + 1,
                core::cmp::Ordering::Greater => hi = mid,
            }
        }
        Ok(None)
    }

    fn block_start(&self, sys: &SystemDirEntry, blk: u32) -> Result<usize> {
        let rel = read_u32_le(&self.data, sys.block_offsets_off + (blk as usize) * 4)? as usize;
        sys.block_data_off
            .checked_add(rel)
            .ok_or(EngineError::Malformed("TPK2 block offset overflow"))
    }

    fn first_code_of_block(&self, sys: &SystemDirEntry, blk: u32) -> Result<&[u8]> {
        let start = self.block_start(sys, blk)?;
        let mut pos = start
            .checked_add(1) // byte 0 is shared_prefix (= 0)
            .ok_or(EngineError::Malformed("TPK2 block start overflow"))?;
        let len = read_uvar_at(&self.data, &mut pos)?;
        let end = pos
            .checked_add(len)
            .ok_or(EngineError::Malformed("TPK2 first code len overflow"))?;
        self.data
            .get(pos..end)
            .ok_or(EngineError::Malformed("TPK2 first code out of bounds"))
    }

    /// O(log S + log B + block_size) lookup `(system_uri, code) -> Tpk2Concept`.
    pub fn lookup(&self, system_uri: &str, code: &str) -> Result<Option<Tpk2Concept>> {
        let Some(sid) = self.find_system_id(system_uri)? else {
            return Ok(None);
        };
        let sys = self.sys_entry(sid)?;
        if sys.block_count == 0 {
            return Ok(None);
        }
        let target = code.as_bytes();

        // Binary search for rightmost block with first_code <= target
        let mut lo = 0u32;
        let mut hi = sys.block_count;
        while lo < hi {
            let mid = lo + ((hi - lo) >> 1);
            let fc = self.first_code_of_block(&sys, mid)?;
            if fc <= target {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        if lo == 0 {
            return Ok(None);
        }
        let blk = lo - 1;
        let blk_size = self.block_size as u32;
        let entry_count = blk_size.min(sys.concept_count.saturating_sub(blk * blk_size)) as usize;

        let mut pos = self.block_start(&sys, blk)?;
        let mut cur: Vec<u8> = Vec::new();
        let mut matched_idx: Option<usize> = None;

        for i in 0..entry_count {
            let shared = *self
                .data
                .get(pos)
                .ok_or(EngineError::Malformed("TPK2 EOF in block code"))? as usize;
            pos += 1;
            let suf_len = read_uvar_at(&self.data, &mut pos)?;
            let suf_end = pos
                .checked_add(suf_len)
                .ok_or(EngineError::Malformed("TPK2 suffix overflow"))?;
            let suf = self
                .data
                .get(pos..suf_end)
                .ok_or(EngineError::Malformed("TPK2 suffix out of bounds"))?;
            pos = suf_end;

            if matched_idx.is_none() {
                if shared > cur.len() {
                    return Err(EngineError::Malformed("TPK2 front-coding shared > prev"));
                }
                cur.truncate(shared);
                cur.extend_from_slice(suf);
                match cur.as_slice().cmp(target) {
                    core::cmp::Ordering::Equal => {
                        matched_idx = Some(i);
                    }
                    core::cmp::Ordering::Greater => {
                        return Ok(None);
                    }
                    core::cmp::Ordering::Less => {}
                }
            }
        }

        let Some(in_blk) = matched_idx else {
            return Ok(None);
        };
        let (pt, fsn) = self.read_display_at(pos, entry_count, in_blk)?;
        Ok(Some(Tpk2Concept {
            ordinal: sys.base_ordinal + blk * blk_size + (in_blk as u32),
            system: String::from(system_uri),
            code: String::from(code),
            pt,
            fsn,
        }))
    }

    /// O(log S) + O(1) block jump reverse decode: `ordinal -> Tpk2Concept`.
    pub fn decode_ordinal(&self, ordinal: u32) -> Result<Option<Tpk2Concept>> {
        if ordinal >= self.total_concepts || self.system_count == 0 {
            return Ok(None);
        }
        // Binary search system directory on monotonic base_ordinal
        let mut lo = 0u32;
        let mut hi = self.system_count;
        while lo < hi {
            let mid = lo + ((hi - lo) >> 1);
            let base = read_u32_le(
                &self.data,
                self.systems_dir_off + (mid as usize) * TPK2_SYS_DIR_ENTRY_SIZE + 8,
            )?;
            if base <= ordinal {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        if lo == 0 {
            return Ok(None);
        }
        let sid = lo - 1;
        let sys = self.sys_entry(sid)?;
        let local_idx = ordinal.saturating_sub(sys.base_ordinal);
        if local_idx >= sys.concept_count {
            return Ok(None);
        }
        let blk_size = self.block_size as u32;
        let blk = local_idx / blk_size;
        let in_blk = (local_idx % blk_size) as usize;
        let entry_count = blk_size.min(sys.concept_count.saturating_sub(blk * blk_size)) as usize;

        let mut pos = self.block_start(&sys, blk)?;
        let mut cur: Vec<u8> = Vec::new();
        let mut target_code = Vec::new();
        for i in 0..entry_count {
            let shared = *self
                .data
                .get(pos)
                .ok_or(EngineError::Malformed("TPK2 EOF decoding block code"))? as usize;
            pos += 1;
            let suf_len = read_uvar_at(&self.data, &mut pos)?;
            let suf_end = pos
                .checked_add(suf_len)
                .ok_or(EngineError::Malformed("TPK2 suffix overflow"))?;
            let suf = self
                .data
                .get(pos..suf_end)
                .ok_or(EngineError::Malformed("TPK2 suffix out of bounds"))?;
            pos = suf_end;

            if i <= in_blk {
                if shared > cur.len() {
                    return Err(EngineError::Malformed("TPK2 front-coding shared > prev"));
                }
                cur.truncate(shared);
                cur.extend_from_slice(suf);
                if i == in_blk {
                    target_code.clone_from(&cur);
                }
            }
        }

        let (pt, fsn) = self.read_display_at(pos, entry_count, in_blk)?;
        let uri_str = core::str::from_utf8(self.sys_uri_bytes(&sys)?)
            .map_err(|_| EngineError::Malformed("invalid UTF-8 in TPK2 system URI"))?;
        let code_str = String::from_utf8(target_code)
            .map_err(|_| EngineError::Malformed("invalid UTF-8 in TPK2 concept code"))?;

        Ok(Some(Tpk2Concept {
            ordinal,
            system: String::from(uri_str),
            code: code_str,
            pt,
            fsn,
        }))
    }

    fn read_display_at(
        &self,
        mut pos: usize,
        count: usize,
        target_idx: usize,
    ) -> Result<(String, Option<String>)> {
        for i in 0..count {
            let df = *self
                .data
                .get(pos)
                .ok_or(EngineError::Malformed("TPK2 EOF in display record"))?;
            pos += 1;
            match df {
                TPK2_DISP_NONE => {
                    if i == target_idx {
                        return Ok((String::new(), None));
                    }
                }
                TPK2_DISP_PT_ONLY => {
                    let pt = read_len_str_at(&self.data, &mut pos)?;
                    if i == target_idx {
                        return Ok((String::from(pt), None));
                    }
                }
                TPK2_DISP_PT_AND_FULL_FSN => {
                    let pt = read_len_str_at(&self.data, &mut pos)?;
                    let fsn = read_len_str_at(&self.data, &mut pos)?;
                    if i == target_idx {
                        return Ok((String::from(pt), Some(String::from(fsn))));
                    }
                }
                TPK2_DISP_PT_AND_SUFFIX_FSN => {
                    let pt = read_len_str_at(&self.data, &mut pos)?;
                    let suf = read_len_str_at(&self.data, &mut pos)?;
                    if i == target_idx {
                        let mut fsn = String::with_capacity(pt.len() + suf.len());
                        fsn.push_str(pt);
                        fsn.push_str(suf);
                        return Ok((String::from(pt), Some(fsn)));
                    }
                }
                _ => return Err(EngineError::Malformed("invalid TPK2 display flags")),
            }
        }
        Err(EngineError::Malformed("TPK2 target display index out of bounds"))
    }
}

/// Stacked multi-pack terminology chain (e.g. `[DomainPack (Tier 3), StandardPacks (Tier 2), THO (Tier 1)]`).
///
/// Packs listed FIRST occupy the lowest global ordinals (`0..N0`), so Tier-3 Domain Pocket Card codes
/// naturally get 1-byte uvarint ordinals while Tier-1 THO concepts follow seamlessly!
pub struct Tpk2Chain<'a> {
    packs: Vec<&'a Tpk2Pack>,
    offsets: Vec<u32>,
    total: u32,
}

impl<'a> Tpk2Chain<'a> {
    pub fn new(packs: Vec<&'a Tpk2Pack>) -> Result<Self> {
        let mut offsets = Vec::with_capacity(packs.len());
        let mut total = 0u32;
        for p in &packs {
            offsets.push(total);
            total = total
                .checked_add(p.total_concepts)
                .ok_or(EngineError::Limit("TPK2 chain concept count overflow"))?;
        }
        Ok(Self {
            packs,
            offsets,
            total,
        })
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.total == 0
    }

    #[inline]
    pub fn total_concepts(&self) -> u32 {
        self.total
    }

    /// Lookup `(system, code)` across the stacked packs in priority order, returning global ordinal + displays.
    pub fn lookup(&self, system_uri: &str, code: &str) -> Result<Option<Tpk2Concept>> {
        for (idx, pack) in self.packs.iter().enumerate() {
            if let Some(mut c) = pack.lookup(system_uri, code)? {
                c.ordinal += self.offsets[idx];
                return Ok(Some(c));
            }
        }
        Ok(None)
    }

    /// Decode a global ordinal across the stacked packs.
    pub fn decode_ordinal(&self, global_ordinal: u32) -> Result<Option<Tpk2Concept>> {
        if global_ordinal >= self.total {
            return Ok(None);
        }
        for (idx, pack) in self.packs.iter().enumerate() {
            let base = self.offsets[idx];
            if global_ordinal < base + pack.total_concepts {
                let local = global_ordinal - base;
                if let Some(mut c) = pack.decode_ordinal(local)? {
                    c.ordinal = global_ordinal;
                    return Ok(Some(c));
                }
                return Ok(None);
            }
        }
        Ok(None)
    }
}

// ---------------------------------------------------------------------------
// 1-Byte Reversible Display Transforms (Case + SNOMED Semantic Tags + Case-Flip Diff)
// ---------------------------------------------------------------------------

pub fn capitalize_first(s: &str) -> String {
    let mut chars = s.chars();
    let mut out = String::with_capacity(s.len());
    if let Some(first) = chars.next() {
        for c in first.to_uppercase() {
            out.push(c);
        }
        out.push_str(chars.as_str());
    }
    out
}

pub fn sentence_case(s: &str) -> String {
    let mut chars = s.chars();
    let mut out = String::with_capacity(s.len());
    if let Some(first) = chars.next() {
        for c in first.to_uppercase() {
            out.push(c);
        }
        for c in chars {
            for lc in c.to_lowercase() {
                out.push(lc);
            }
        }
    }
    out
}

pub fn title_case(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut prev_ws = true;
    for ch in s.chars() {
        if prev_ws && ch.is_ascii_lowercase() {
            out.push(ch.to_ascii_uppercase());
        } else {
            out.push(ch);
        }
        prev_ws = ch.is_whitespace();
    }
    out
}

/// Strip a trailing SNOMED semantic tag matching `\s+\([a-z][a-z0-9/ ,-]{1,40}\)$`.
pub fn strip_snomed_tag(s: &str) -> &str {
    let b = s.as_bytes();
    if !b.ends_with(b")") {
        return s;
    }
    // Search backwards for '(' within last 45 bytes
    let min_open = b.len().saturating_sub(45);
    let mut open_pos = None;
    for i in (min_open..b.len() - 1).rev() {
        if b[i] == b'(' {
            open_pos = Some(i);
            break;
        }
    }
    let Some(open) = open_pos else {
        return s;
    };
    let inside = &b[open + 1..b.len() - 1];
    if inside.len() < 2 || inside.len() > 41 {
        return s;
    }
    if !inside[0].is_ascii_lowercase() {
        return s;
    }
    if !inside[1..].iter().all(|&c| {
        c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, b'/' | b' ' | b',' | b'-')
    }) {
        return s;
    }
    // Must be preceded by >= 1 whitespace
    let mut ws_start = open;
    while ws_start > 0 && b[ws_start - 1].is_ascii_whitespace() {
        ws_start -= 1;
    }
    if ws_start == open {
        return s;
    }
    &s[..ws_start]
}

/// Apply 1-byte reversible display transform `tid` (`bit 7 = use FSN`, `bits 0..6 = op`).
pub fn apply_display_transform(pt: &str, fsn: Option<&str>, tid: u8) -> Result<String> {
    let base = if (tid & 0x80) != 0 {
        fsn.unwrap_or(pt)
    } else {
        pt
    };
    let op = (tid & 0x7f) as usize;
    match op {
        0 => Ok(capitalize_first(base)),
        1 => Ok(sentence_case(base)),
        2 => Ok(base.to_lowercase()),
        3 => Ok(title_case(base)),
        4 => Ok(base.to_uppercase()),
        5 => Ok(String::from(strip_snomed_tag(base))),
        6 => Ok(sentence_case(strip_snomed_tag(base))),
        10..=41 if op - 10 < SNOMED_TAGS.len() => {
            let tag = SNOMED_TAGS[op - 10];
            let mut out = String::with_capacity(base.len() + tag.len() + 3);
            out.push_str(base);
            out.push_str(" (");
            out.push_str(tag);
            out.push(')');
            Ok(out)
        }
        50..=81 if op - 50 < SNOMED_TAGS.len() => {
            let stripped = strip_snomed_tag(base);
            let tag = SNOMED_TAGS[op - 50];
            let mut out = String::with_capacity(stripped.len() + tag.len() + 3);
            out.push_str(stripped);
            out.push_str(" (");
            out.push_str(tag);
            out.push(')');
            Ok(out)
        }
        _ => Err(EngineError::Malformed("unknown TPK2 display transform id")),
    }
}

/// Find a 1-byte reversible display transform `tid` such that `apply_display_transform(pt, fsn, tid) == target`.
pub fn find_display_transform(pt: &str, fsn: Option<&str>, target: &str) -> Option<u8> {
    let bases: [(&str, u8); 2] = [(pt, 0u8), (fsn.unwrap_or(""), 0x80u8)];
    for (base, hi) in bases {
        if base.is_empty() {
            continue;
        }
        if capitalize_first(base) == target {
            return Some(hi | 0);
        }
        if sentence_case(base) == target {
            return Some(hi | 1);
        }
        if base.to_lowercase() == target {
            return Some(hi | 2);
        }
        if title_case(base) == target {
            return Some(hi | 3);
        }
        if base.to_uppercase() == target {
            return Some(hi | 4);
        }
        let stripped = strip_snomed_tag(base);
        if stripped == target {
            return Some(hi | 5);
        }
        if sentence_case(stripped) == target {
            return Some(hi | 6);
        }
        if let Some(rest) = target.strip_prefix(base) {
            if let Some(tag) = rest.strip_prefix(" (").and_then(|r| r.strip_suffix(')')) {
                if let Some(ti) = SNOMED_TAGS.iter().position(|&t| t == tag) {
                    return Some(hi | (10 + ti as u8));
                }
            }
        }
        if stripped != base {
            if let Some(rest) = target.strip_prefix(stripped) {
                if let Some(tag) = rest.strip_prefix(" (").and_then(|r| r.strip_suffix(')')) {
                    if let Some(ti) = SNOMED_TAGS.iter().position(|&t| t == tag) {
                        return Some(hi | (50 + ti as u8));
                    }
                }
            }
        }
    }
    None
}

/// Find sparse ASCII case-flip positions (`<= 16` flips) between `base` and `target`.
pub fn find_case_diff(base: &str, target: &str) -> Option<Vec<usize>> {
    if !base.is_ascii() || !target.is_ascii() || base.len() != target.len() {
        return None;
    }
    let mut flips = Vec::new();
    for (i, (&a, &b)) in base.as_bytes().iter().zip(target.as_bytes().iter()).enumerate() {
        if a != b {
            if a.to_ascii_lowercase() != b.to_ascii_lowercase() {
                return None;
            }
            flips.push(i);
            if flips.len() > 16 {
                return None;
            }
        }
    }
    if flips.is_empty() {
        None
    } else {
        Some(flips)
    }
}

/// Apply ASCII case-flip positions to `base` with strict bounds checks.
pub fn apply_case_diff(base: &str, flips: &[usize]) -> Result<String> {
    if !base.is_ascii() {
        return Err(EngineError::Malformed("case_diff requires ASCII base display"));
    }
    let mut bytes = base.as_bytes().to_vec();
    for &idx in flips {
        let b = bytes
            .get_mut(idx)
            .ok_or(EngineError::Malformed("case_diff index out of bounds"))?;
        if b.is_ascii_lowercase() {
            *b = b.to_ascii_uppercase();
        } else if b.is_ascii_uppercase() {
            *b = b.to_ascii_lowercase();
        }
    }
    String::from_utf8(bytes).map_err(|_| EngineError::Malformed("invalid UTF-8 after case_diff"))
}

#[inline]
fn read_u16_le(buf: &[u8], off: usize) -> Result<u16> {
    let s = buf
        .get(off..off + 2)
        .ok_or(EngineError::Malformed("TPK2 u16 out of bounds"))?;
    Ok(u16::from_le_bytes([s[0], s[1]]))
}

#[inline]
fn read_u32_le(buf: &[u8], off: usize) -> Result<u32> {
    let s = buf
        .get(off..off + 4)
        .ok_or(EngineError::Malformed("TPK2 u32 out of bounds"))?;
    Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

#[inline]
fn read_uvar_at(buf: &[u8], pos: &mut usize) -> Result<usize> {
    let mut v = 0u64;
    let mut shift = 0u32;
    loop {
        let b = *buf
            .get(*pos)
            .ok_or(EngineError::Malformed("TPK2 EOF reading uvar"))?;
        *pos += 1;
        v |= u64::from(b & 0x7f) << shift;
        if (b & 0x80) == 0 {
            return usize::try_from(v).map_err(|_| EngineError::Limit("TPK2 uvar exceeds usize"));
        }
        shift += 7;
        if shift > 35 {
            return Err(EngineError::Malformed("TPK2 uvar overflow"));
        }
    }
}

#[inline]
fn read_len_str_at<'a>(buf: &'a [u8], pos: &mut usize) -> Result<&'a str> {
    let len = read_uvar_at(buf, pos)?;
    let end = pos
        .checked_add(len)
        .ok_or(EngineError::Malformed("TPK2 str len overflow"))?;
    let slice = buf
        .get(*pos..end)
        .ok_or(EngineError::Malformed("TPK2 str out of bounds"))?;
    *pos = end;
    core::str::from_utf8(slice).map_err(|_| EngineError::Malformed("invalid UTF-8 in TPK2 str"))
}
