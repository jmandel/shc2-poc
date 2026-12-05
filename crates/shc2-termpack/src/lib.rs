//! `TPK1` Block-Compressed Clinical Terminology Pack Reader (`#![no_std]`, `#![forbid(unsafe_code)]`).
//!
//! Reads a binary `TPK1` pack (typically embedded via `include_bytes!`) with zero imports,
//! zero floats, zero panics, and O(log B) block binary search + single-block DEFLATE decompression.

#![no_std]
#![forbid(unsafe_code)]

pub mod checkdigit;
pub use shc2_codec_kit::deflate as inflate;

use checkdigit::{
    format_loinc_code, format_snomed_code, format_u64_into, parse_loinc_key, parse_numeric_key,
    parse_snomed_key,
};
use shc2_codec_kit::deflate::inflate_raw;

/// Canonical `TPK1` table IDs for the Big-4 Clinical + IPS 2.0.1 union.
pub const TABLE_SNOMED: u8 = 0;
pub const TABLE_LOINC: u8 = 1;
pub const TABLE_RXNORM: u8 = 2;
pub const TABLE_ICD10CM: u8 = 3;
pub const TABLE_ATC: u8 = 4;
pub const TABLE_EDQM: u8 = 5;
pub const TABLE_UCUM: u8 = 6;
pub const TABLE_CVX: u8 = 7;
pub const TABLE_HCPCS: u8 = 8;
pub const TABLE_IPS_ABSENT: u8 = 9;

pub const CODEC_SNOMED_VERHOEFF: u8 = 0;
pub const CODEC_LOINC_LUHN: u8 = 1;
pub const CODEC_NUMERIC_DELTA: u8 = 2;
pub const CODEC_FRONT_CODED_UTF8: u8 = 3;

/// Recommended caller scratch buffer size (64 KiB) for single-block decompression.
pub const RECOMMENDED_SCRATCH_BYTES: usize = 65_536;

/// Map a canonical table ID to its official FHIR CodeSystem URI.
pub const fn system_uri(table_id: u8) -> Option<&'static str> {
    match table_id {
        TABLE_SNOMED => Some("http://snomed.info/sct"),
        TABLE_LOINC => Some("http://loinc.org"),
        TABLE_RXNORM => Some("http://www.nlm.nih.gov/research/umls/rxnorm"),
        TABLE_ICD10CM => Some("http://hl7.org/fhir/sid/icd-10-cm"),
        TABLE_ATC => Some("http://www.whocc.no/atc"),
        TABLE_EDQM => Some("http://standardterms.edqm.eu"),
        TABLE_UCUM => Some("http://unitsofmeasure.org"),
        TABLE_CVX => Some("http://hl7.org/fhir/sid/cvx"),
        TABLE_HCPCS => Some("http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets"),
        TABLE_IPS_ABSENT => Some("http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips"),
        _ => None,
    }
}

/// Map a FHIR CodeSystem URI to its canonical `TPK1` table ID.
pub fn table_id_for_system(uri: &[u8]) -> Option<u8> {
    match uri {
        b"http://snomed.info/sct" => Some(TABLE_SNOMED),
        b"http://loinc.org" => Some(TABLE_LOINC),
        b"http://www.nlm.nih.gov/research/umls/rxnorm" => Some(TABLE_RXNORM),
        b"http://hl7.org/fhir/sid/icd-10-cm" => Some(TABLE_ICD10CM),
        b"http://www.whocc.no/atc" => Some(TABLE_ATC),
        b"http://standardterms.edqm.eu" => Some(TABLE_EDQM),
        b"http://unitsofmeasure.org" => Some(TABLE_UCUM),
        b"http://hl7.org/fhir/sid/cvx" => Some(TABLE_CVX),
        b"http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets" => Some(TABLE_HCPCS),
        b"http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips" => Some(TABLE_IPS_ABSENT),
        _ => None,
    }
}

/// Stack-allocated reconstructed code string (up to 64 bytes, zero heap allocation).
#[derive(Clone, Copy)]
pub struct CodeString {
    pub buf: [u8; 64],
    pub len: u8,
}

impl CodeString {
    pub const fn empty() -> Self {
        Self { buf: [0u8; 64], len: 0 }
    }

    pub fn as_bytes(&self) -> &[u8] {
        self.buf.get(..self.len as usize).unwrap_or(&[])
    }

    pub fn as_str(&self) -> &str {
        core::str::from_utf8(self.as_bytes()).unwrap_or("")
    }
}

#[derive(Clone, Copy)]
pub struct TableMeta {
    pub table_id: u8,
    pub codec_kind: u8,
    pub block_size: u16,
    pub concept_count: u32,
    pub block_count: u32,
    pub block_offsets_off: u32,
    pub block_data_off: u32,
    pub first_codes_off: u32,
    pub first_codes_len: u32,
    pub dict_off: u32,
    pub dict_len: u32,
}

#[derive(Clone, Copy)]
pub struct TermPack<'a> {
    data: &'a [u8],
    table_count: u16,
    dict: &'a [u8],
}

#[inline]
fn read_u16_le(b: &[u8], off: usize) -> Option<u16> {
    let lo = *b.get(off)? as u16;
    let hi = *b.get(off + 1)? as u16;
    Some(lo | (hi << 8))
}

#[inline]
fn read_u32_le(b: &[u8], off: usize) -> Option<u32> {
    let b0 = *b.get(off)? as u32;
    let b1 = *b.get(off + 1)? as u32;
    let b2 = *b.get(off + 2)? as u32;
    let b3 = *b.get(off + 3)? as u32;
    Some(b0 | (b1 << 8) | (b2 << 16) | (b3 << 24))
}

#[inline]
fn read_u64_le(b: &[u8], off: usize) -> Option<u64> {
    let lo = read_u32_le(b, off)? as u64;
    let hi = read_u32_le(b, off + 4)? as u64;
    Some(lo | (hi << 32))
}

#[inline]
fn read_uleb(b: &[u8], pos: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    let mut shift = 0u32;
    for _ in 0..10 {
        let &byte = b.get(*pos)?;
        *pos += 1;
        if shift == 63 && (byte & 0xfe) != 0 {
            return None;
        }
        v |= ((byte & 0x7f) as u64) << shift;
        if (byte & 0x80) == 0 {
            return Some(v);
        }
        shift += 7;
    }
    None
}

impl<'a> TermPack<'a> {
    /// Parse and validate the `TPK1` header and dictionary slice.
    pub fn parse(data: &'a [u8]) -> Option<Self> {
        if data.get(0..4) != Some(b"TPK1") {
            return None;
        }
        let version = *data.get(4)?;
        let compression = *data.get(5)?;
        if version != 1 || compression != 0 {
            return None;
        }
        let table_count = read_u16_le(data, 6)?;
        let dict_off = read_u32_le(data, 8)? as usize;
        let dict_len = read_u32_le(data, 12)? as usize;
        if dict_len > 32_768 {
            return None;
        }
        let dict = if dict_len == 0 {
            &[]
        } else {
            data.get(dict_off..dict_off.checked_add(dict_len)?)?
        };
        let dir_end = 16usize.checked_add((table_count as usize).checked_mul(36)?)?;
        if dir_end > data.len() {
            return None;
        }
        Some(Self { data, table_count, dict })
    }

    pub fn table_count(&self) -> usize {
        self.table_count as usize
    }

    pub fn table_meta_by_slot(&self, slot: usize) -> Option<TableMeta> {
        if slot >= self.table_count as usize {
            return None;
        }
        let off = 16 + slot * 36;
        Some(TableMeta {
            table_id: *self.data.get(off)?,
            codec_kind: *self.data.get(off + 1)?,
            block_size: read_u16_le(self.data, off + 2)?,
            concept_count: read_u32_le(self.data, off + 4)?,
            block_count: read_u32_le(self.data, off + 8)?,
            block_offsets_off: read_u32_le(self.data, off + 12)?,
            block_data_off: read_u32_le(self.data, off + 16)?,
            first_codes_off: read_u32_le(self.data, off + 20)?,
            first_codes_len: read_u32_le(self.data, off + 24)?,
            dict_off: read_u32_le(self.data, off + 28)?,
            dict_len: read_u32_le(self.data, off + 32)?,
        })
    }

    pub fn find_table(&self, table_id: u8) -> Option<TableMeta> {
        for slot in 0..(self.table_count as usize) {
            let tm = self.table_meta_by_slot(slot)?;
            if tm.table_id == table_id {
                return Some(tm);
            }
        }
        None
    }

    pub fn concept_count(&self, table_id: u8) -> u32 {
        self.find_table(table_id).map(|t| t.concept_count).unwrap_or(0)
    }

    pub fn total_concepts(&self) -> u32 {
        let mut total = 0u32;
        for slot in 0..(self.table_count as usize) {
            if let Some(tm) = self.table_meta_by_slot(slot) {
                total = total.saturating_add(tm.concept_count);
            }
        }
        total
    }

    fn first_numeric_key(&self, tm: &TableMeta, block_idx: u32) -> Option<u64> {
        if block_idx >= tm.block_count {
            return None;
        }
        let off = (tm.first_codes_off as usize).checked_add((block_idx as usize).checked_mul(8)?)?;
        read_u64_le(self.data, off)
    }

    fn first_utf8_code(&self, tm: &TableMeta, block_idx: u32) -> Option<&'a [u8]> {
        if block_idx >= tm.block_count {
            return None;
        }
        let base = tm.first_codes_off as usize;
        let strs_base = base.checked_add(((tm.block_count as usize) + 1).checked_mul(4)?)?;
        let s0 = read_u32_le(self.data, base + (block_idx as usize) * 4)? as usize;
        let s1 = read_u32_le(self.data, base + ((block_idx as usize) + 1) * 4)? as usize;
        self.data.get(strs_base.checked_add(s0)?..strs_base.checked_add(s1)?)
    }

    fn table_dict(&self, tm: &TableMeta) -> Option<&'a [u8]> {
        if tm.dict_len > 0 {
            let off = tm.dict_off as usize;
            let len = tm.dict_len as usize;
            if len > 32_768 {
                return None;
            }
            self.data.get(off..off.checked_add(len)?)
        } else {
            Some(self.dict)
        }
    }

    fn decompress_block(&self, tm: &TableMeta, block_idx: u32, scratch: &mut [u8]) -> Option<usize> {
        if block_idx >= tm.block_count {
            return None;
        }
        let offs_base = tm.block_offsets_off as usize;
        let c0 = read_u32_le(self.data, offs_base + (block_idx as usize) * 4)? as usize;
        let c1 = read_u32_le(self.data, offs_base + ((block_idx as usize) + 1) * 4)? as usize;
        let data_base = tm.block_data_off as usize;
        let comp = self.data.get(data_base.checked_add(c0)?..data_base.checked_add(c1)?)?;
        let dict = self.table_dict(tm)?;
        inflate_raw(comp, dict, scratch)
    }

    /// Binary search block directory for numeric tables (`key >= first_key[b]`).
    fn find_numeric_block(&self, tm: &TableMeta, target: u64) -> Option<u32> {
        if tm.block_count == 0 {
            return None;
        }
        if target < self.first_numeric_key(tm, 0)? {
            return None;
        }
        let mut lo = 0u32;
        let mut hi = tm.block_count - 1;
        while lo < hi {
            let mid = lo + (hi - lo + 1) / 2;
            let fk = self.first_numeric_key(tm, mid)?;
            if fk <= target {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        Some(lo)
    }

    /// Binary search block directory for front-coded UTF-8 tables.
    fn find_utf8_block(&self, tm: &TableMeta, target: &[u8]) -> Option<u32> {
        if tm.block_count == 0 {
            return None;
        }
        if target < self.first_utf8_code(tm, 0)? {
            return None;
        }
        let mut lo = 0u32;
        let mut hi = tm.block_count - 1;
        while lo < hi {
            let mid = lo + (hi - lo + 1) / 2;
            let fk = self.first_utf8_code(tm, mid)?;
            if fk <= target {
                lo = mid;
            } else {
                hi = mid - 1;
            }
        }
        Some(lo)
    }

    /// Extract the `local_idx`-th NUL-terminated display string from a decompressed block starting at `pos`.
    fn extract_display<'s>(
        raw: &'s [u8],
        mut pos: usize,
        entry_count: usize,
        local_idx: usize,
    ) -> Option<&'s str> {
        if local_idx >= entry_count {
            return None;
        }
        for i in 0..entry_count {
            let start = pos;
            while let Some(&b) = raw.get(pos) {
                if b == 0 {
                    break;
                }
                pos += 1;
            }
            if pos >= raw.len() {
                return None;
            }
            if i == local_idx {
                return core::str::from_utf8(raw.get(start..pos)?).ok();
            }
            pos += 1; // skip NUL terminator
        }
        None
    }

    /// Look up both ordinal and official display string for `(table_id, code_str)`.
    /// Decompresses at most ONE block into `scratch`.
    pub fn lookup_code<'s>(
        &self,
        table_id: u8,
        code_str: &str,
        scratch: &'s mut [u8],
    ) -> Option<(u32, &'s str)> {
        let tm = self.find_table(table_id)?;
        let code_bytes = code_str.as_bytes();

        if tm.codec_kind == CODEC_FRONT_CODED_UTF8 {
            let blk = self.find_utf8_block(&tm, code_bytes)?;
            let raw_len = self.decompress_block(&tm, blk, scratch)?;
            let raw = scratch.get(..raw_len)?;
            let entry_count = read_u16_le(raw, 0)? as usize;
            let mut pos = 2usize;
            let mut cur = [0u8; 64];
            let mut cur_len = 0usize;
            let mut found_idx: Option<usize> = None;

            for i in 0..entry_count {
                let shared = *raw.get(pos)? as usize;
                let suff = *raw.get(pos + 1)? as usize;
                pos += 2;
                if shared > cur_len || shared + suff > cur.len() || pos + suff > raw.len() {
                    return None;
                }
                let src_suff = raw.get(pos..pos + suff)?;
                for (j, &b) in src_suff.iter().enumerate() {
                    if let Some(slot) = cur.get_mut(shared + j) {
                        *slot = b;
                    }
                }
                cur_len = shared + suff;
                pos += suff;
                if found_idx.is_none() && cur.get(..cur_len) == Some(code_bytes) {
                    found_idx = Some(i);
                }
            }
            let local_idx = found_idx?;
            let disp = Self::extract_display(raw, pos, entry_count, local_idx)?;
            let ord = blk * (tm.block_size as u32) + (local_idx as u32);
            return Some((ord, disp));
        }

        // Numeric tables (SNOMED_VERHOEFF, LOINC_LUHN, NUMERIC_DELTA)
        let target_key = match tm.codec_kind {
            CODEC_SNOMED_VERHOEFF => parse_snomed_key(code_bytes)?,
            CODEC_LOINC_LUHN => parse_loinc_key(code_bytes)?,
            CODEC_NUMERIC_DELTA => parse_numeric_key(code_bytes)?,
            _ => return None,
        };

        let blk = self.find_numeric_block(&tm, target_key)?;
        let mut cur_key = self.first_numeric_key(&tm, blk)?;
        let raw_len = self.decompress_block(&tm, blk, scratch)?;
        let raw = scratch.get(..raw_len)?;
        let entry_count = read_u16_le(raw, 0)? as usize;
        let mut pos = 2usize;
        let mut found_idx: Option<usize> = None;

        for i in 0..entry_count {
            if i > 0 {
                let delta = read_uleb(raw, &mut pos)?;
                cur_key = cur_key.checked_add(delta)?;
            }
            if cur_key == target_key {
                found_idx = Some(i);
            }
        }
        let local_idx = found_idx?;
        let disp = Self::extract_display(raw, pos, entry_count, local_idx)?;
        let ord = blk * (tm.block_size as u32) + (local_idx as u32);
        Some((ord, disp))
    }

    /// Look up official display string by `(table_id, code_str)`.
    pub fn lookup_display<'s>(
        &self,
        table_id: u8,
        code_str: &str,
        scratch: &'s mut [u8],
    ) -> Option<&'s str> {
        self.lookup_code(table_id, code_str, scratch).map(|(_, d)| d)
    }

    /// Look up compact ordinal (`0..concept_count`) by `(table_id, code_str)`.
    pub fn lookup_ordinal(&self, table_id: u8, code_str: &str, scratch: &mut [u8]) -> Option<u32> {
        self.lookup_code(table_id, code_str, scratch).map(|(ord, _)| ord)
    }

    /// O(1) block jump by `(table_id, ordinal)` -> reconstructs exact code (+ check digit) & official display.
    pub fn lookup_by_ordinal<'s>(
        &self,
        table_id: u8,
        ordinal: u32,
        scratch: &'s mut [u8],
    ) -> Option<(CodeString, &'s str)> {
        let tm = self.find_table(table_id)?;
        if ordinal >= tm.concept_count || tm.block_size == 0 {
            return None;
        }
        let blk = ordinal / (tm.block_size as u32);
        let local_idx = (ordinal % (tm.block_size as u32)) as usize;
        let raw_len = self.decompress_block(&tm, blk, scratch)?;
        let raw = scratch.get(..raw_len)?;
        let entry_count = read_u16_le(raw, 0)? as usize;
        if local_idx >= entry_count {
            return None;
        }
        let mut pos = 2usize;
        let mut cs = CodeString::empty();

        if tm.codec_kind == CODEC_FRONT_CODED_UTF8 {
            let mut cur_len = 0usize;
            let mut saved = CodeString::empty();
            for i in 0..entry_count {
                let shared = *raw.get(pos)? as usize;
                let suff = *raw.get(pos + 1)? as usize;
                pos += 2;
                if shared > cur_len || shared + suff > cs.buf.len() || pos + suff > raw.len() {
                    return None;
                }
                let src_suff = raw.get(pos..pos + suff)?;
                for (j, &b) in src_suff.iter().enumerate() {
                    if let Some(slot) = cs.buf.get_mut(shared + j) {
                        *slot = b;
                    }
                }
                cur_len = shared + suff;
                cs.len = cur_len as u8;
                pos += suff;
                if i == local_idx {
                    saved = cs;
                }
            }
            let disp = Self::extract_display(raw, pos, entry_count, local_idx)?;
            return Some((saved, disp));
        }

        // Numeric tables
        let mut cur_key = self.first_numeric_key(&tm, blk)?;
        let mut target_key = cur_key;
        for i in 0..entry_count {
            if i > 0 {
                let delta = read_uleb(raw, &mut pos)?;
                cur_key = cur_key.checked_add(delta)?;
            }
            if i == local_idx {
                target_key = cur_key;
            }
        }
        let len = match tm.codec_kind {
            CODEC_SNOMED_VERHOEFF => format_snomed_code(target_key, &mut cs.buf),
            CODEC_LOINC_LUHN => format_loinc_code(target_key, &mut cs.buf),
            CODEC_NUMERIC_DELTA => format_u64_into(target_key, &mut cs.buf),
            _ => return None,
        };
        cs.len = len as u8;
        let disp = Self::extract_display(raw, pos, entry_count, local_idx)?;
        Some((cs, disp))
    }
}
