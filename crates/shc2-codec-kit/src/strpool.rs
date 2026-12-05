//! Unified `#![no_std]`, zero-float, zero-panic free-text string-pool compression
//! for all SHC2 dense-QR bit-packed domain codecs.
//!
//! ## Wire Format (Pool Section)
//!
//! A string pool sits byte-aligned directly after the codec's version header and
//! before the structured bit-stream so decoders decompress the pool once up front
//! and stream strings in-order via [`StrPoolReader::next`] in a single pass:
//!
//! - `0x00`: Empty pool (`0` strings, `0` payload bytes follow).
//! - Non-empty: lead byte `(mode << 6) | low6`:
//!   - `mode = 0` (`0b00`): Raw UTF-8 (`\0`-terminated sequential strings).
//!   - `mode = 1` (`0b01`): Static Order-0 Canonical Huffman (257 symbols: `0..=255` + `EOF=256`,
//!     MSB-first canonical codes from `HUFF_LENGTHS`, zero-padded to byte boundary).
//!   - `mode = 2` (`0b10`): RFC 1951 Raw DEFLATE with the codec's [`PoolProfile`] preset dict.
//!   - `mode = 3` (`0b11`): Reserved — strictly rejected as `Unsupported`.
//!   - `low6 < 63`: encoded pool byte length is `low6` (`low6 == 0` with `mode != 0` is `Malformed`).
//!   - `low6 == 63`: followed by canonical ULEB128 `extra`; encoded byte length is `63 + extra`.
//! - Followed immediately by `len` encoded pool bytes.

use crate::bits::read_uleb_slice;
use crate::mem::*;
use crate::strpool_tables::HUFF_LENGTHS;

#[cfg(feature = "deflate")]
use crate::deflate::{deflate_raw_with_dict, inflate_raw_exact};
#[cfg(feature = "dict-8k")]
use crate::strpool_tables::{CLINICAL_DICT_8K_DEFLATED, CLINICAL_DICT_8K_LEN};
#[cfg(feature = "dict-32k")]
use crate::strpool_tables::{CLINICAL_DICT_32K_DEFLATED, CLINICAL_DICT_32K_LEN};

pub const MODE_RAW: u8 = 0;
pub const MODE_HUFF: u8 = 1;
pub const MODE_DEFLATE: u8 = 2;

const HUFF_SYMS: usize = 257;
const HUFF_EOF: u16 = 256;
const HUFF_MAX_BITS: usize = 15;

/// Codec-selected compression profile for string-pool encoding and decoding.
///
/// Small codecs can compile `shc2-codec-kit` with `default-features = false`
/// and use [`PoolProfile::HuffOnly`] (~0.9 KiB WASM overhead, zero DEFLATE code).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PoolProfile {
    /// Mode `0` (Raw) or Mode `1` (Static Order-0 Canonical Huffman).
    HuffOnly,
    /// Mode `0` (Raw), Mode `1` (Static Huffman), or Mode `2` (Raw DEFLATE, no preset dict).
    #[cfg(feature = "deflate")]
    DeflateNoDict,
    /// Mode `0` (Raw), Mode `1` (Static Huffman), or Mode `2` (Raw DEFLATE + 8 KiB clinical dict).
    #[cfg(feature = "dict-8k")]
    Deflate8k,
    /// Mode `0` (Raw), Mode `1` (Static Huffman), or Mode `2` (Raw DEFLATE + 32 KiB clinical dict).
    #[cfg(feature = "dict-32k")]
    Deflate32k,
}

impl PoolProfile {
    /// Minimum `scratch` byte length required by [`StrPoolReader::decode`] / [`read_pool_section`].
    pub const fn decode_scratch_bytes(self) -> usize {
        match self {
            PoolProfile::HuffOnly => 0,
            #[cfg(feature = "deflate")]
            PoolProfile::DeflateNoDict => 0,
            #[cfg(feature = "dict-8k")]
            PoolProfile::Deflate8k => CLINICAL_DICT_8K_LEN,
            #[cfg(feature = "dict-32k")]
            PoolProfile::Deflate32k => CLINICAL_DICT_32K_LEN,
        }
    }

    /// Recommended `scratch` byte length for [`StrPoolWriter::encode_best`] / [`write_pool_section`]
    /// given the maximum raw pool capacity `max_pool_bytes`.
    pub const fn encode_scratch_bytes(self, max_pool_bytes: usize) -> usize {
        let _ = max_pool_bytes;
        match self {
            PoolProfile::HuffOnly => 0,
            #[cfg(feature = "deflate")]
            PoolProfile::DeflateNoDict => max_pool_bytes,
            #[cfg(feature = "dict-8k")]
            PoolProfile::Deflate8k => CLINICAL_DICT_8K_LEN + max_pool_bytes,
            #[cfg(feature = "dict-32k")]
            PoolProfile::Deflate32k => CLINICAL_DICT_32K_LEN + max_pool_bytes,
        }
    }
}

// ---------------------------------------------------------------------------
// Static Order-0 Canonical Huffman (257 symbols: 0..=255 + EOF=256, MSB-first)
// ---------------------------------------------------------------------------

fn build_static_huff_codes() -> [u16; HUFF_SYMS] {
    let mut bl_count = [0u16; HUFF_MAX_BITS + 1];
    let mut i = 0usize;
    while i < HUFF_SYMS {
        let l = at(&HUFF_LENGTHS, i) as usize;
        if l > 0 && l <= HUFF_MAX_BITS {
            let v = at(&bl_count, l).saturating_add(1);
            put(&mut bl_count, l, v);
        }
        i += 1;
    }

    let mut next_code = [0u16; HUFF_MAX_BITS + 1];
    let mut code = 0u16;
    let mut bits = 1usize;
    while bits <= HUFF_MAX_BITS {
        code = code.wrapping_add(at(&bl_count, bits - 1)) << 1;
        put(&mut next_code, bits, code);
        bits += 1;
    }

    let mut codes = [0u16; HUFF_SYMS];
    let mut sym = 0usize;
    while sym < HUFF_SYMS {
        let l = at(&HUFF_LENGTHS, sym) as usize;
        if l > 0 && l <= HUFF_MAX_BITS {
            let c = at(&next_code, l);
            put(&mut next_code, l, c.wrapping_add(1));
            put(&mut codes, sym, c);
        }
        sym += 1;
    }
    codes
}

/// Exact encoded byte length of `data` under Static Order-0 Canonical Huffman (including EOF).
pub fn huff_encoded_len(data: &[u8]) -> usize {
    let mut bits: usize = at(&HUFF_LENGTHS, HUFF_EOF as usize) as usize;
    for &b in data {
        bits = bits.saturating_add(at(&HUFF_LENGTHS, b as usize) as usize);
    }
    bits.saturating_add(7) / 8
}

/// Encode `data` + `EOF(256)` using Static Order-0 Canonical Huffman (MSB-first, zero-padded).
pub fn huff_encode(data: &[u8], out: &mut [u8]) -> R<usize> {
    let need = huff_encoded_len(data);
    if out.len() < need {
        return Err(limit("huffman string pool exceeds output buffer"));
    }
    for slot in out.get_mut(..need).unwrap_or(&mut []).iter_mut() {
        *slot = 0;
    }

    let codes = build_static_huff_codes();
    let mut bit_pos = 0usize;

    let mut push_sym = |sym: usize| {
        let code = at(&codes, sym);
        let len = at(&HUFF_LENGTHS, sym);
        let mut i = len;
        while i > 0 {
            i -= 1;
            if ((code >> i) & 1) != 0 {
                let byte_idx = bit_pos >> 3;
                let bit_off = 7 - (bit_pos & 7);
                let cur = at(out, byte_idx);
                put(out, byte_idx, cur | (1u8 << bit_off));
            }
            bit_pos += 1;
        }
    };

    for &b in data {
        push_sym(b as usize);
    }
    push_sym(HUFF_EOF as usize);

    Ok((bit_pos + 7) >> 3)
}

/// Strictly decode a Static Order-0 Canonical Huffman stream into `out`.
/// Rejects truncated streams, invalid codes, non-zero trailing padding bits, and trailing bytes.
pub fn huff_decode_exact(encoded: &[u8], out: &mut [u8]) -> R<usize> {
    let mut counts = [0u16; HUFF_MAX_BITS + 1];
    let mut i = 0usize;
    while i < HUFF_SYMS {
        let l = at(&HUFF_LENGTHS, i) as usize;
        if l > 0 && l <= HUFF_MAX_BITS {
            let v = at(&counts, l).saturating_add(1);
            put(&mut counts, l, v);
        }
        i += 1;
    }

    let mut offs = [0u16; HUFF_MAX_BITS + 1];
    let mut l = 1usize;
    while l < HUFF_MAX_BITS {
        let next_off = at(&offs, l).saturating_add(at(&counts, l));
        put(&mut offs, l + 1, next_off);
        l += 1;
    }

    let mut syms = [0u16; HUFF_SYMS];
    let mut sym = 0usize;
    while sym < HUFF_SYMS {
        let len = at(&HUFF_LENGTHS, sym) as usize;
        if len > 0 && len <= HUFF_MAX_BITS {
            let idx = at(&offs, len) as usize;
            put(&mut offs, len, (idx + 1) as u16);
            put(&mut syms, idx, sym as u16);
        }
        sym += 1;
    }

    let mut byte_pos = 0usize;
    let mut bit_pos = 0u8;
    let mut out_pos = 0usize;

    loop {
        let mut code: i32 = 0;
        let mut first: i32 = 0;
        let mut index: i32 = 0;
        let mut found: i32 = -1;

        let mut len = 1usize;
        while len <= HUFF_MAX_BITS {
            let b = match encoded.get(byte_pos) {
                Some(&x) => x,
                None => return Err(malformed("truncated huffman string pool")),
            };
            let bit = ((b >> (7 - bit_pos)) & 1) as i32;
            bit_pos += 1;
            if bit_pos == 8 {
                bit_pos = 0;
                byte_pos += 1;
            }

            code = (code << 1) | bit;
            let cnt = at(&counts, len) as i32;
            if code - cnt < first {
                found = at(&syms, (index + (code - first)) as usize) as i32;
                break;
            }
            index += cnt;
            first = (first + cnt) << 1;
            len += 1;
        }

        if found < 0 {
            return Err(malformed("invalid huffman code in string pool"));
        }
        if found == HUFF_EOF as i32 {
            break;
        }
        if out_pos >= out.len() {
            return Err(limit("decoded string pool exceeds buffer"));
        }
        put(out, out_pos, found as u8);
        out_pos += 1;
    }

    if bit_pos != 0 {
        let rem_bits = 8 - bit_pos;
        let mask = (1u8 << rem_bits) - 1;
        if (at(encoded, byte_pos) & mask) != 0 {
            return Err(malformed("non-zero huffman padding bits"));
        }
        byte_pos += 1;
    }
    if byte_pos != encoded.len() {
        return Err(malformed("trailing bytes after huffman EOF"));
    }

    Ok(out_pos)
}

// ---------------------------------------------------------------------------
// Preset Dictionary Materialization Helper (feature-gated)
// ---------------------------------------------------------------------------

#[cfg(feature = "deflate")]
fn load_profile_dict<'s>(profile: PoolProfile, scratch: &'s mut [u8]) -> R<(&'s [u8], &'s mut [u8])> {
    match profile {
        PoolProfile::HuffOnly => Err(unsupported("DEFLATE string pool mode not enabled for this profile")),
        PoolProfile::DeflateNoDict => Ok((&[], scratch)),
        #[cfg(feature = "dict-8k")]
        PoolProfile::Deflate8k => {
            if scratch.len() < CLINICAL_DICT_8K_LEN {
                return Err(limit("string pool scratch buffer too small for 8K dict"));
            }
            let (dict_buf, rest) = scratch.split_at_mut(CLINICAL_DICT_8K_LEN);
            let n = inflate_raw_exact(CLINICAL_DICT_8K_DEFLATED, &[], dict_buf)
                .ok_or(malformed("failed to inflate embedded 8K clinical dict"))?;
            Ok((dict_buf.get(..n).unwrap_or(&[]), rest))
        }
        #[cfg(feature = "dict-32k")]
        PoolProfile::Deflate32k => {
            if scratch.len() < CLINICAL_DICT_32K_LEN {
                return Err(limit("string pool scratch buffer too small for 32K dict"));
            }
            let (dict_buf, rest) = scratch.split_at_mut(CLINICAL_DICT_32K_LEN);
            let n = inflate_raw_exact(CLINICAL_DICT_32K_DEFLATED, &[], dict_buf)
                .ok_or(malformed("failed to inflate embedded 32K clinical dict"))?;
            Ok((dict_buf.get(..n).unwrap_or(&[]), rest))
        }
    }
}

// ---------------------------------------------------------------------------
// StrPoolWriter
// ---------------------------------------------------------------------------

/// Accumulates `\0`-terminated UTF-8 strings into a caller-provided slice and
/// encodes them using the strictly smallest mode allowed by [`PoolProfile`].
pub struct StrPoolWriter<'a> {
    buf: &'a mut [u8],
    len: usize,
    count: usize,
}

impl<'a> StrPoolWriter<'a> {
    pub fn new(buf: &'a mut [u8]) -> Self {
        Self { buf, len: 0, count: 0 }
    }

    /// Append a UTF-8 string to the pool (rejects embedded NUL bytes and invalid UTF-8).
    pub fn push(&mut self, s: &[u8]) -> R<()> {
        if !is_valid_utf8(s) {
            return Err(malformed("invalid UTF-8 string"));
        }
        for &b in s {
            if b == 0 {
                return Err(unsupported("string contains NUL byte"));
            }
        }
        let need = s.len().saturating_add(1);
        if self.buf.len().saturating_sub(self.len) < need {
            return Err(limit("string pool capacity exceeded"));
        }
        if let Some(dst) = self.buf.get_mut(self.len..self.len + s.len()) {
            for (d, &c) in dst.iter_mut().zip(s.iter()) {
                *d = c;
            }
        }
        put(self.buf, self.len + s.len(), 0);
        self.len += need;
        self.count += 1;
        Ok(())
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.len
    }

    #[inline]
    pub fn count(&self) -> usize {
        self.count
    }

    #[inline]
    pub fn raw_bytes(&self) -> &[u8] {
        self.buf.get(..self.len).unwrap_or(&[])
    }

    /// Evaluate all modes permitted by `profile` (`Raw`, `Static Huffman`, and if enabled
    /// `DEFLATE [+ preset dict]`) and emit the strictly smallest encoding into `out`.
    ///
    /// Returns `(mode, encoded_byte_len)`. An empty pool returns `(MODE_RAW, 0)`.
    pub fn encode_best(
        &self,
        profile: PoolProfile,
        out: &mut [u8],
        scratch: &mut [u8],
    ) -> R<(u8, usize)> {
        let raw = self.raw_bytes();
        if raw.is_empty() {
            return Ok((MODE_RAW, 0));
        }

        let mut best_mode = MODE_RAW;
        let mut best_len = raw.len();

        let huff_len = huff_encoded_len(raw);
        if huff_len < best_len {
            best_mode = MODE_HUFF;
            best_len = huff_len;
        }

        #[cfg(feature = "deflate")]
        if !matches!(profile, PoolProfile::HuffOnly) {
            let (dict, def_buf) = load_profile_dict(profile, scratch)?;
            if def_buf.len() < best_len {
                return Err(limit("string pool scratch buffer too small for DEFLATE"));
            }
            if let Some(dlen) = deflate_raw_with_dict(raw, dict, def_buf) {
                if dlen < best_len {
                    if out.len() < dlen {
                        return Err(limit("encoded string pool exceeds output buffer"));
                    }
                    if let (Some(dst), Some(src)) = (out.get_mut(..dlen), def_buf.get(..dlen)) {
                        for (d, &c) in dst.iter_mut().zip(src.iter()) {
                            *d = c;
                        }
                    }
                    return Ok((MODE_DEFLATE, dlen));
                }
            }
        }
        #[cfg(not(feature = "deflate"))]
        let _ = (profile, scratch);

        if out.len() < best_len {
            return Err(limit("encoded string pool exceeds output buffer"));
        }

        if best_mode == MODE_HUFF {
            let n = huff_encode(raw, out)?;
            Ok((MODE_HUFF, n))
        } else {
            if let Some(dst) = out.get_mut(..raw.len()) {
                for (d, &c) in dst.iter_mut().zip(raw.iter()) {
                    *d = c;
                }
            }
            Ok((MODE_RAW, raw.len()))
        }
    }
}

// ---------------------------------------------------------------------------
// StrPoolReader
// ---------------------------------------------------------------------------

/// Decoded sequential `\0`-terminated UTF-8 string pool cursor.
pub struct StrPoolReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> StrPoolReader<'a> {
    pub fn empty() -> Self {
        Self { data: &[], pos: 0 }
    }

    /// Decode an encoded string pool (`mode`, `encoded`) into `out` according to `profile`.
    pub fn decode(
        mode: u8,
        encoded: &[u8],
        profile: PoolProfile,
        out: &'a mut [u8],
        scratch: &mut [u8],
    ) -> R<Self> {
        if mode >= 3 {
            return Err(unsupported("unsupported string pool mode"));
        }
        if encoded.is_empty() {
            if mode == MODE_RAW {
                return Ok(Self::empty());
            }
            return Err(malformed("empty encoded string pool"));
        }

        let raw_len = match mode {
            MODE_RAW => {
                if out.len() < encoded.len() {
                    return Err(limit("decoded string pool exceeds buffer"));
                }
                if let Some(dst) = out.get_mut(..encoded.len()) {
                    for (d, &c) in dst.iter_mut().zip(encoded.iter()) {
                        *d = c;
                    }
                }
                encoded.len()
            }
            MODE_HUFF => huff_decode_exact(encoded, out)?,
            MODE_DEFLATE => {
                #[cfg(feature = "deflate")]
                {
                    if matches!(profile, PoolProfile::HuffOnly) {
                        return Err(unsupported(
                            "DEFLATE string pool mode not enabled for this profile",
                        ));
                    }
                    let (dict, _) = load_profile_dict(profile, scratch)?;
                    inflate_raw_exact(encoded, dict, out)
                        .ok_or(malformed("invalid DEFLATE string pool"))?
                }
                #[cfg(not(feature = "deflate"))]
                {
                    let _ = (profile, scratch);
                    return Err(unsupported(
                        "DEFLATE string pool mode not enabled for this profile",
                    ));
                }
            }
            _ => return Err(unsupported("unsupported string pool mode")),
        };

        if raw_len == 0 || at(out, raw_len - 1) != 0 {
            return Err(malformed("unterminated string pool"));
        }

        Ok(Self { data: out.get(..raw_len).unwrap_or(&[]), pos: 0 })
    }

    /// Read the next `\0`-terminated UTF-8 string from the pool.
    pub fn next(&mut self) -> R<&'a [u8]> {
        if self.pos >= self.data.len() {
            return Err(malformed("unexpected end of string pool"));
        }
        let start = self.pos;
        let mut p = start;
        while p < self.data.len() {
            if at(self.data, p) == 0 {
                let s = self.data.get(start..p).unwrap_or(&[]);
                if !is_valid_utf8(s) {
                    return Err(malformed("invalid UTF-8 string in pool"));
                }
                self.pos = p + 1;
                return Ok(s);
            }
            p += 1;
        }
        Err(malformed("unterminated string in pool"))
    }

    /// Read the next string and enforce `len <= max_len`.
    pub fn next_with_max(&mut self, max_len: usize) -> R<&'a [u8]> {
        let s = self.next()?;
        if s.len() > max_len {
            return Err(limit("string exceeds limit"));
        }
        Ok(s)
    }

    /// Read the next string into an arena-backed [`Buf`] and return its [`StrRef`]
    /// (drop-in replacement for [`crate::BitReader::read_str`]).
    pub fn next_ref<M: Mem>(&mut self, m: &mut M, dst: &mut Buf, max_len: usize) -> R<StrRef> {
        let s = self.next_with_max(max_len)?;
        dst.push_str(m, s)
    }

    #[inline]
    pub fn remaining(&self) -> usize {
        self.data.len().saturating_sub(self.pos)
    }

    #[inline]
    pub fn is_finished(&self) -> bool {
        self.pos == self.data.len()
    }

    /// Assert that every string in the pool has been consumed (strict canonical check).
    pub fn finish(&self) -> R<()> {
        if self.pos != self.data.len() {
            return Err(malformed("unconsumed trailing strings in pool"));
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// Section Framing Helpers (Option B: Header + Pool Bytes before Structured Bits)
// ---------------------------------------------------------------------------

fn encode_uleb_into(mut v: u64, dst: &mut [u8; 10]) -> usize {
    let mut n = 0usize;
    loop {
        let mut b = (v & 0x7f) as u8;
        v >>= 7;
        if v != 0 {
            b |= 0x80;
        }
        put(dst, n, b);
        n += 1;
        if v == 0 {
            break;
        }
    }
    n
}

/// Write `[pool_header][encoded_pool_bytes]` into `dst` and return total bytes written.
///
/// Header cost:
/// - Empty pool: `1` byte (`0x00`).
/// - Encoded pool `1..=62` B: `1` byte (`(mode << 6) | len`).
/// - Encoded pool `63..=190` B: `2` bytes (`(mode << 6) | 63`, ULEB128 `len - 63`).
/// - Encoded pool `191..=16446` B: `3` bytes.
pub fn write_pool_section(
    dst: &mut [u8],
    pool: &StrPoolWriter,
    profile: PoolProfile,
    scratch: &mut [u8],
) -> R<usize> {
    if pool.is_empty() {
        if dst.is_empty() {
            return Err(limit("encoded card exceeds capacity"));
        }
        put(dst, 0, 0x00);
        return Ok(1);
    }

    if dst.len() < 2 {
        return Err(limit("encoded card exceeds capacity"));
    }

    let body_dst = dst.get_mut(1..).unwrap_or(&mut []);
    let (mode, len) = pool.encode_best(profile, body_dst, scratch)?;

    if len < 63 {
        put(dst, 0, (mode << 6) | (len as u8));
        Ok(1 + len)
    } else {
        let mut uleb = [0u8; 10];
        let ulen = encode_uleb_into((len - 63) as u64, &mut uleb);
        let total = 1usize.saturating_add(ulen).saturating_add(len);
        if dst.len() < total {
            return Err(limit("encoded card exceeds capacity"));
        }
        // Shift payload right by `ulen` bytes (back-to-front to handle overlap).
        let mut i = len;
        while i > 0 {
            i -= 1;
            let b = at(dst, 1 + i);
            put(dst, 1 + ulen + i, b);
        }
        put(dst, 0, (mode << 6) | 63);
        let mut j = 0usize;
        while j < ulen {
            put(dst, 1 + j, at(&uleb, j));
            j += 1;
        }
        Ok(total)
    }
}

/// Parse `[pool_header][encoded_pool_bytes]` from the front of `input`, decode into `out`,
/// and return `(StrPoolReader, remaining_structured_bytes)`.
pub fn read_pool_section<'a, 'b>(
    input: &'b [u8],
    profile: PoolProfile,
    out: &'a mut [u8],
    scratch: &mut [u8],
) -> R<(StrPoolReader<'a>, &'b [u8])> {
    let &hdr = input.first().ok_or(malformed("unexpected end of card before string pool"))?;
    if hdr == 0x00 {
        return Ok((StrPoolReader::empty(), input.get(1..).unwrap_or(&[])));
    }

    let mode = hdr >> 6;
    if mode >= 3 {
        return Err(unsupported("unsupported string pool mode"));
    }
    let low6 = (hdr & 0x3f) as usize;
    if low6 == 0 {
        return Err(malformed("empty encoded string pool"));
    }

    let mut pos = 1usize;
    let len = if low6 < 63 {
        low6
    } else {
        let extra = read_uleb_slice(input, &mut pos)
            .ok_or(malformed("invalid string pool length varint"))?;
        if extra > (usize::MAX - 63) as u64 {
            return Err(limit("string pool length overflow"));
        }
        63usize.saturating_add(extra as usize)
    };

    let end = pos.checked_add(len).ok_or(malformed("string pool length overflow"))?;
    if end > input.len() {
        return Err(malformed("truncated string pool section"));
    }
    let encoded = input.get(pos..end).unwrap_or(&[]);
    let rest = input.get(end..).unwrap_or(&[]);
    let reader = StrPoolReader::decode(mode, encoded, profile, out, scratch)?;
    Ok((reader, rest))
}

/// Assemble `[version][pool_section][structured]` into caller-supplied `dst`.
pub fn write_versioned_pooled_into(
    dst: &mut [u8],
    version: u8,
    pool: &StrPoolWriter,
    structured: &[u8],
    profile: PoolProfile,
    scratch: &mut [u8],
) -> R<usize> {
    if dst.is_empty() {
        return Err(limit("encoded card exceeds capacity"));
    }
    put(dst, 0, version);
    let pool_dst = dst.get_mut(1..).unwrap_or(&mut []);
    let pool_bytes = write_pool_section(pool_dst, pool, profile, scratch)?;
    let total = 1usize.saturating_add(pool_bytes).saturating_add(structured.len());
    if dst.len() < total {
        return Err(limit("encoded card exceeds capacity"));
    }
    if let Some(s_dst) = dst.get_mut(1 + pool_bytes..total) {
        for (d, &c) in s_dst.iter_mut().zip(structured.iter()) {
            *d = c;
        }
    }
    Ok(total)
}

/// Arena-allocating convenience wrapper around [`write_versioned_pooled_into`].
pub fn write_versioned_pooled_payload<M: Mem>(
    m: &mut M,
    version: u8,
    pool: &StrPoolWriter,
    structured: &[u8],
    profile: PoolProfile,
    scratch: &mut [u8],
) -> R<&'static [u8]> {
    let cap = 1usize
        .saturating_add(11)
        .saturating_add(pool.len())
        .saturating_add(structured.len());
    let dst = alloc::<M, u8>(m, cap)?;
    let n = write_versioned_pooled_into(dst, version, pool, structured, profile, scratch)?;
    Ok(dst.get(..n).unwrap_or(&[]))
}

/// Validate leading `version` byte, decode `[pool_section]`, and return
/// `(StrPoolReader, structured_bytes)`.
pub fn read_versioned_pooled<'a, 'b>(
    input: &'b [u8],
    expected_version: u8,
    profile: PoolProfile,
    out: &'a mut [u8],
    scratch: &mut [u8],
) -> R<(StrPoolReader<'a>, &'b [u8])> {
    let &ver = input.first().ok_or(malformed("empty payload"))?;
    if ver != expected_version {
        return Err(unsupported("unsupported wire version"));
    }
    read_pool_section(input.get(1..).unwrap_or(&[]), profile, out, scratch)
}
