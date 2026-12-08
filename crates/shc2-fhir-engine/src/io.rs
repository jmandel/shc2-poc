//! Zero-panic binary writer/reader primitives (LEB128 uvar/svar, u128 masks, qstr, bitmasks, uvar sequences).

use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::error::{EngineError, Result, MAX_COL_ITEMS};

/// Growable binary writer with fallible memory reservation.
#[derive(Clone, Debug, Default)]
pub struct ByteWriter {
    pub buf: Vec<u8>,
}

impl ByteWriter {
    pub fn with_capacity(cap: usize) -> Self {
        let mut buf = Vec::new();
        let _ = buf.try_reserve(cap);
        Self { buf }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.buf.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.buf.is_empty()
    }

    #[inline]
    pub fn as_slice(&self) -> &[u8] {
        &self.buf
    }

    #[inline]
    pub fn into_vec(self) -> Vec<u8> {
        self.buf
    }

    #[inline]
    pub fn u8(&mut self, v: u8) {
        self.buf.push(v);
    }

    #[inline]
    pub fn u16_le(&mut self, v: u16) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }

    #[inline]
    pub fn u32_le(&mut self, v: u32) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }

    #[inline]
    pub fn bytes(&mut self, b: &[u8]) {
        self.buf.extend_from_slice(b);
    }

    #[inline]
    pub fn len_bytes(&mut self, b: &[u8]) {
        self.uvar(b.len() as u64);
        self.bytes(b);
    }

    /// Unsigned LEB128 for `u64`.
    #[inline]
    pub fn uvar(&mut self, mut v: u64) {
        while v >= 0x80 {
            self.buf.push(((v as u8) & 0x7f) | 0x80);
            v >>= 7;
        }
        self.buf.push(v as u8);
    }

    /// Unsigned LEB128 for `u128` (supports bitmasks up to 128 bits).
    #[inline]
    pub fn uvar_u128(&mut self, mut v: u128) {
        while v >= 0x80 {
            self.buf.push(((v as u8) & 0x7f) | 0x80);
            v >>= 7;
        }
        self.buf.push(v as u8);
    }

    /// Arbitrary-width little-endian bitmask encoded as unsigned LEB128 bytes.
    /// `words` holds 64-bit chunks `[w0, w1, ...]` where bit `i` is `(words[i/64] >> (i%64)) & 1`.
    pub fn uvar_bitwords(&mut self, words: &[u64]) {
        // Find highest non-zero bit.
        let mut hi_word = words.len();
        while hi_word > 0 && words[hi_word - 1] == 0 {
            hi_word -= 1;
        }
        if hi_word == 0 {
            self.buf.push(0);
            return;
        }
        let top_bits = (hi_word - 1) * 64 + (64 - words[hi_word - 1].leading_zeros() as usize);
        let total_groups = top_bits.div_ceil(7);
        for g in 0..total_groups {
            let bit_off = g * 7;
            let w_idx = bit_off / 64;
            let b_idx = bit_off % 64;
            let mut chunk = (words[w_idx] >> b_idx) & 0x7f;
            if b_idx > 57 && w_idx + 1 < hi_word {
                chunk |= (words[w_idx + 1] << (64 - b_idx)) & 0x7f;
            }
            let byte = (chunk as u8) | if g + 1 < total_groups { 0x80 } else { 0 };
            self.buf.push(byte);
        }
    }

    /// ZigZag-encoded signed LEB128 for `i64`.
    #[inline]
    pub fn svar(&mut self, v: i64) {
        let zz = zigzag_encode(v);
        self.uvar(zz);
    }

    /// Quote-terminated UTF-8 string (`"` and `\` escaped with `\`).
    /// Keeps raw UTF-8 text clean for Brotli/LZMA dictionary matching (`SpecDict-2M`).
    pub fn qstr(&mut self, s: &str) {
        let b = s.as_bytes();
        let needs_escape = b.iter().any(|&c| c == b'"' || c == b'\\');
        if !needs_escape {
            self.buf.extend_from_slice(b);
            self.buf.push(b'"');
        } else {
            for &c in b {
                if c == b'"' || c == b'\\' {
                    self.buf.push(b'\\');
                }
                self.buf.push(c);
            }
            self.buf.push(b'"');
        }
    }
}

/// Bounds-checked zero-panic binary reader.
#[derive(Clone, Copy, Debug)]
pub struct ByteReader<'a> {
    pub buf: &'a [u8],
    pub pos: usize,
}

impl<'a> ByteReader<'a> {
    #[inline]
    pub const fn new(buf: &'a [u8]) -> Self {
        Self { buf, pos: 0 }
    }

    #[inline]
    pub fn remaining(&self) -> usize {
        self.buf.len().saturating_sub(self.pos)
    }

    #[inline]
    pub fn is_eof(&self) -> bool {
        self.pos >= self.buf.len()
    }

    #[inline]
    pub fn peek(&self) -> Option<u8> {
        self.buf.get(self.pos).copied()
    }

    #[inline]
    pub fn u8(&mut self) -> Result<u8> {
        let b = *self
            .buf
            .get(self.pos)
            .ok_or(EngineError::Malformed("unexpected EOF reading u8"))?;
        self.pos += 1;
        Ok(b)
    }

    #[inline]
    pub fn u16_le(&mut self) -> Result<u16> {
        let s = self.bytes(2)?;
        Ok(u16::from_le_bytes([s[0], s[1]]))
    }

    #[inline]
    pub fn u32_le(&mut self) -> Result<u32> {
        let s = self.bytes(4)?;
        Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
    }

    #[inline]
    pub fn bytes(&mut self, n: usize) -> Result<&'a [u8]> {
        let end = self
            .pos
            .checked_add(n)
            .ok_or(EngineError::Malformed("byte slice length overflow"))?;
        let slice = self
            .buf
            .get(self.pos..end)
            .ok_or(EngineError::Malformed("unexpected EOF reading bytes"))?;
        self.pos = end;
        Ok(slice)
    }

    /// Unsigned LEB128 up to 64 bits.
    #[inline]
    pub fn uvar(&mut self) -> Result<u64> {
        let mut res = 0u64;
        let mut shift = 0u32;
        loop {
            let b = self.u8()?;
            if shift == 63 && (b & 0xfe) != 0 {
                return Err(EngineError::Malformed("uvar u64 overflow"));
            }
            res |= u64::from(b & 0x7f) << shift;
            if (b & 0x80) == 0 {
                return Ok(res);
            }
            shift += 7;
            if shift >= 64 {
                return Err(EngineError::Malformed("uvar u64 too long"));
            }
        }
    }

    #[inline]
    pub fn uvar_usize(&mut self) -> Result<usize> {
        let v = self.uvar()?;
        usize::try_from(v).map_err(|_| EngineError::Limit("uvar exceeds usize"))
    }

    /// Arbitrary-width unsigned LEB128 bitmask into up to `max_bits` bits (returned as `Vec<u64>`).
    pub fn uvar_bitwords(&mut self, max_bits: usize) -> Result<Vec<u64>> {
        let max_bytes = max_bits.div_ceil(7).max(1);
        let mut words: Vec<u64> = Vec::new();
        let mut bit_off = 0usize;
        let mut count = 0usize;
        loop {
            let b = self.u8()?;
            count += 1;
            if count > max_bytes + 4 {
                return Err(EngineError::Malformed("bitmask uvar too wide"));
            }
            let chunk = u64::from(b & 0x7f);
            if chunk != 0 {
                let w_idx = bit_off / 64;
                let b_idx = bit_off % 64;
                let need_words = if b_idx > 57 { w_idx + 2 } else { w_idx + 1 };
                if words.len() < need_words {
                    words.resize(need_words, 0);
                }
                words[w_idx] |= chunk << b_idx;
                if b_idx > 57 {
                    words[w_idx + 1] |= chunk >> (64 - b_idx);
                }
            }
            if (b & 0x80) == 0 {
                return Ok(words);
            }
            bit_off += 7;
        }
    }

    #[inline]
    pub fn svar(&mut self) -> Result<i64> {
        let zz = self.uvar()?;
        Ok(zigzag_decode(zz))
    }

    /// Read quote-terminated UTF-8 string (`"` / `\` unescaped).
    pub fn qstr(&mut self) -> Result<String> {
        let start = self.pos;
        let mut has_escape = false;
        while self.pos < self.buf.len() {
            let b = self.buf[self.pos];
            if b == b'"' {
                break;
            }
            if b == b'\\' {
                has_escape = true;
                self.pos = self
                    .pos
                    .checked_add(2)
                    .ok_or(EngineError::Malformed("qstr escape overflow"))?;
                if self.pos > self.buf.len() {
                    return Err(EngineError::Malformed("unterminated qstr escape"));
                }
            } else {
                self.pos += 1;
            }
        }
        if self.pos >= self.buf.len() {
            return Err(EngineError::Malformed("unterminated qstr"));
        }
        let end = self.pos;
        self.pos += 1; // skip closing '"'
        if !has_escape {
            let s = core::str::from_utf8(&self.buf[start..end])
                .map_err(|_| EngineError::Malformed("invalid UTF-8 in qstr"))?;
            let mut out_s = String::new();
            out_s
                .try_reserve(s.len())
                .map_err(|_| EngineError::Limit("out of memory in qstr"))?;
            out_s.push_str(s);
            return Ok(out_s);
        }
        let mut out = Vec::new();
        out.try_reserve(end - start)
            .map_err(|_| EngineError::Limit("out of memory in qstr"))?;
        let mut i = start;
        while i < end {
            let b = self.buf[i];
            if b == b'\\' {
                i += 1;
                if i >= end {
                    return Err(EngineError::Malformed("truncated escape in qstr"));
                }
                out.push(self.buf[i]);
            } else {
                out.push(b);
            }
            i += 1;
        }
        String::from_utf8(out).map_err(|_| EngineError::Malformed("invalid UTF-8 in escaped qstr"))
    }

    /// Read length-prefixed UTF-8 string (`uvar len` + bytes) as used in FSHM/TPK2.
    pub fn len_str(&mut self) -> Result<&'a str> {
        let len = self.uvar_usize()?;
        let b = self.bytes(len)?;
        core::str::from_utf8(b).map_err(|_| EngineError::Malformed("invalid UTF-8 in len_str"))
    }
}

#[inline]
pub fn bit_is_set(words: &[u64], bit: usize) -> bool {
    let w = bit / 64;
    let b = bit % 64;
    w < words.len() && ((words[w] >> b) & 1) != 0
}

#[inline]
pub fn set_bit(words: &mut Vec<u64>, bit: usize) {
    let w = bit / 64;
    let b = bit % 64;
    if words.len() <= w {
        words.resize(w + 1, 0);
    }
    words[w] |= 1u64 << b;
}

#[inline]
pub fn clear_bit(words: &mut [u64], bit: usize) {
    let w = bit / 64;
    let b = bit % 64;
    if w < words.len() {
        words[w] &= !(1u64 << b);
    }
}

#[inline]
pub const fn zigzag_encode(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}

#[inline]
pub const fn zigzag_decode(z: u64) -> i64 {
    ((z >> 1) as i64) ^ (-((z & 1) as i64))
}

/// Compact bitmask encoder (matching R5/R13 `encodeBitmask`):
/// - tag 0: all false
/// - tag 1: all true
/// - tag 2: raw packed bytes (LSB-first)
/// - tag 3: RLE of alternating runs (start_bit + run lengths)
pub fn encode_bitmask(bits: &[bool], w: &mut ByteWriter) {
    let n = bits.len();
    if n == 0 {
        w.u8(0);
        return;
    }
    let mut all_true = true;
    let mut all_false = true;
    for &b in bits {
        if b {
            all_false = false;
        } else {
            all_true = false;
        }
    }
    if all_false {
        w.u8(0);
        return;
    }
    if all_true {
        w.u8(1);
        return;
    }
    let raw_bytes = n.div_ceil(8);
    // Compute RLE runs
    let mut rle = ByteWriter::with_capacity(16);
    rle.u8(if bits[0] { 1 } else { 0 });
    let mut cur = bits[0];
    let mut run = 1usize;
    for &b in &bits[1..] {
        if b == cur {
            run += 1;
        } else {
            rle.uvar(run as u64);
            cur = b;
            run = 1;
        }
    }
    rle.uvar(run as u64);

    if rle.len() < raw_bytes {
        w.u8(3);
        w.bytes(rle.as_slice());
    } else {
        w.u8(2);
        let mut packed = vec![0u8; raw_bytes];
        for (i, &b) in bits.iter().enumerate() {
            if b {
                packed[i >> 3] |= 1u8 << (i & 7);
            }
        }
        w.bytes(&packed);
    }
}

pub fn decode_bitmask(r: &mut ByteReader<'_>, count: usize) -> Result<Vec<bool>> {
    if count > MAX_COL_ITEMS {
        return Err(EngineError::Limit("bitmask count exceeds limit"));
    }
    let tag = r.u8()?;
    match tag {
        0 => Ok(vec![false; count]),
        1 => Ok(vec![true; count]),
        2 => {
            let nbytes = count.div_ceil(8);
            let raw = r.bytes(nbytes)?;
            let mut out = Vec::new();
            out.try_reserve_exact(count)
                .map_err(|_| EngineError::Limit("out of memory in decode_bitmask"))?;
            for i in 0..count {
                out.push(((raw[i >> 3] >> (i & 7)) & 1) != 0);
            }
            Ok(out)
        }
        3 => {
            let start = r.u8()?;
            if start > 1 {
                return Err(EngineError::Malformed("invalid bitmask RLE start bit"));
            }
            let mut cur = start == 1;
            let mut out = Vec::new();
            out.try_reserve_exact(count)
                .map_err(|_| EngineError::Limit("out of memory in decode_bitmask RLE"))?;
            while out.len() < count {
                let run = r.uvar_usize()?;
                if run == 0 || out.len().saturating_add(run) > count {
                    return Err(EngineError::Malformed("invalid bitmask RLE run length"));
                }
                for _ in 0..run {
                    out.push(cur);
                }
                cur = !cur;
            }
            Ok(out)
        }
        _ => Err(EngineError::Malformed("invalid bitmask tag")),
    }
}

/// Compact sequence of non-negative integers (`encodeUvarSeq` from R5/R13):
/// - tag 0: constant value (`uvar(v)`)
/// - tag 1: raw uvar sequence
/// - tag 2: RLE (`(val, run)` pairs)
pub fn encode_uvar_seq(vals: &[u64], w: &mut ByteWriter) {
    let n = vals.len();
    if n == 0 {
        w.u8(1);
        return;
    }
    let first = vals[0];
    if vals.iter().all(|&v| v == first) {
        w.u8(0);
        w.uvar(first);
        return;
    }
    let mut raw = ByteWriter::with_capacity(n);
    for &v in vals {
        raw.uvar(v);
    }
    let mut rle = ByteWriter::with_capacity(n);
    let mut i = 0;
    while i < n {
        let v = vals[i];
        let mut run = 1usize;
        while i + run < n && vals[i + run] == v {
            run += 1;
        }
        rle.uvar(v);
        rle.uvar(run as u64);
        i += run;
    }
    if rle.len() < raw.len() {
        w.u8(2);
        w.bytes(rle.as_slice());
    } else {
        w.u8(1);
        w.bytes(raw.as_slice());
    }
}

pub fn decode_uvar_seq(r: &mut ByteReader<'_>, count: usize) -> Result<Vec<u64>> {
    if count > MAX_COL_ITEMS {
        return Err(EngineError::Limit("uvar_seq count exceeds limit"));
    }
    let tag = r.u8()?;
    match tag {
        0 => {
            if count == 0 {
                return Ok(Vec::new());
            }
            let v = r.uvar()?;
            Ok(vec![v; count])
        }
        1 => {
            let mut out = Vec::new();
            out.try_reserve_exact(count)
                .map_err(|_| EngineError::Limit("out of memory in decode_uvar_seq"))?;
            for _ in 0..count {
                out.push(r.uvar()?);
            }
            Ok(out)
        }
        2 => {
            let mut out = Vec::new();
            out.try_reserve_exact(count)
                .map_err(|_| EngineError::Limit("out of memory in decode_uvar_seq RLE"))?;
            while out.len() < count {
                let v = r.uvar()?;
                let run = r.uvar_usize()?;
                if run == 0 || out.len().saturating_add(run) > count {
                    return Err(EngineError::Malformed("invalid uvar_seq RLE run length"));
                }
                for _ in 0..run {
                    out.push(v);
                }
            }
            Ok(out)
        }
        _ => Err(EngineError::Malformed("invalid uvar_seq tag")),
    }
}
