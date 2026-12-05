//! Zero-panic, `#![forbid(unsafe_code)]`, `#![no_std]` RFC 1951 raw DEFLATE
//! inflater and encoder with preset dictionary support (up to 32 KiB).
//!
//! - [`inflate_raw`] / [`inflate_raw_exact`]: shared by `shc2-termpack` and `shc2-codec-kit::strpool`.
//! - [`deflate_raw_with_dict`]: deterministic LZ77 (32 KiB sliding window + preset dict,
//!   lazy matching) choosing the strictly smallest RFC 1951 block encoding among
//!   Stored (`BTYPE=00`), Fixed Huffman (`BTYPE=01`), and Dynamic Huffman (`BTYPE=10`).

const MAX_BITS: usize = 15;
const MAX_LCODES: usize = 286;
const MAX_DCODES: usize = 30;
const MAX_CODES: usize = MAX_LCODES + MAX_DCODES;
const MAX_WINDOW: usize = 32_768;

#[inline(always)]
fn get_u8(s: &[u8], i: usize) -> u8 {
    match s.get(i) {
        Some(&v) => v,
        None => 0,
    }
}

#[inline(always)]
fn get_u16(s: &[u16], i: usize) -> u16 {
    match s.get(i) {
        Some(&v) => v,
        None => 0,
    }
}

#[inline(always)]
fn get_u32(s: &[u32], i: usize) -> u32 {
    match s.get(i) {
        Some(&v) => v,
        None => 0,
    }
}

#[inline(always)]
fn set_u8(s: &mut [u8], i: usize, v: u8) {
    if let Some(p) = s.get_mut(i) {
        *p = v;
    }
}

#[inline(always)]
fn set_u16(s: &mut [u16], i: usize, v: u16) {
    if let Some(p) = s.get_mut(i) {
        *p = v;
    }
}

#[inline(always)]
fn set_u32(s: &mut [u32], i: usize, v: u32) {
    if let Some(p) = s.get_mut(i) {
        *p = v;
    }
}

#[inline(always)]
fn inc_u16(s: &mut [u16], i: usize) {
    if let Some(p) = s.get_mut(i) {
        *p = p.saturating_add(1);
    }
}

#[inline(always)]
fn inc_u32(s: &mut [u32], i: usize) {
    if let Some(p) = s.get_mut(i) {
        *p = p.saturating_add(1);
    }
}

#[inline(always)]
fn tail_dict(dict: &[u8]) -> &[u8] {
    if dict.len() > MAX_WINDOW {
        dict.get(dict.len() - MAX_WINDOW..).unwrap_or(dict)
    } else {
        dict
    }
}

// ---------------------------------------------------------------------------
// Shared RFC 1951 Tables
// ---------------------------------------------------------------------------

const LEN_BASE: [u16; 29] = [
    3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131,
    163, 195, 227, 258,
];
const LEN_EXTRA: [u8; 29] = [
    0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE: [u16; 30] = [
    1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537,
    2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA: [u8; 30] = [
    0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13,
    13,
];
const CL_ORDER: [u8; 19] = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

// ===========================================================================
// RFC 1951 Raw DEFLATE Inflater
// ===========================================================================

struct BitStream<'a> {
    src: &'a [u8],
    pos: usize,
    bitbuf: u32,
    bitcnt: u32,
}

impl<'a> BitStream<'a> {
    fn new(src: &'a [u8]) -> Self {
        Self { src, pos: 0, bitbuf: 0, bitcnt: 0 }
    }

    #[inline]
    fn ensure(&mut self, n: u32) -> bool {
        while self.bitcnt < n {
            let Some(&b) = self.src.get(self.pos) else {
                return false;
            };
            self.pos += 1;
            self.bitbuf |= (b as u32) << self.bitcnt;
            self.bitcnt += 8;
        }
        true
    }

    #[inline]
    fn read_bits(&mut self, n: u32) -> Option<u32> {
        if n == 0 {
            return Some(0);
        }
        if !self.ensure(n) {
            return None;
        }
        let v = self.bitbuf & ((1u32 << n) - 1);
        self.bitbuf >>= n;
        self.bitcnt -= n;
        Some(v)
    }

    fn align_byte(&mut self) -> u32 {
        let drop = self.bitcnt & 7;
        let pad = if drop > 0 { self.bitbuf & ((1u32 << drop) - 1) } else { 0 };
        self.bitbuf >>= drop;
        self.bitcnt -= drop;
        pad
    }

    fn read_u16_aligned(&mut self) -> Option<u16> {
        let lo = self.read_bits(8)? as u16;
        let hi = self.read_bits(8)? as u16;
        Some(lo | (hi << 8))
    }
}

fn huff_build(counts: &mut [u16; MAX_BITS + 1], symbols: &mut [u16], lengths: &[u8]) -> bool {
    for c in counts.iter_mut() {
        *c = 0;
    }
    let n = lengths.len().min(symbols.len());
    for &l in lengths.get(..n).unwrap_or(&[]) {
        if (l as usize) > MAX_BITS {
            return false;
        }
        inc_u16(counts, l as usize);
    }
    if get_u16(counts, 0) as usize == n {
        return true;
    }
    let mut left: i32 = 1;
    for len in 1..=MAX_BITS {
        left <<= 1;
        left -= get_u16(counts, len) as i32;
        if left < 0 {
            return false;
        }
    }
    let mut offs = [0u16; MAX_BITS + 1];
    for len in 1..MAX_BITS {
        let next_off = get_u16(&offs, len) + get_u16(counts, len);
        set_u16(&mut offs, len + 1, next_off);
    }
    for sym in 0..n {
        let l = get_u8(lengths, sym) as usize;
        if l != 0 {
            let idx = get_u16(&offs, l) as usize;
            set_u16(&mut offs, l, (idx + 1) as u16);
            set_u16(symbols, idx, sym as u16);
        }
    }
    true
}

#[inline(never)]
fn huff_decode(counts: &[u16; MAX_BITS + 1], symbols: &[u16], bs: &mut BitStream) -> Option<u16> {
    let mut code: i32 = 0;
    let mut first: i32 = 0;
    let mut index: i32 = 0;
    for len in 1..=MAX_BITS {
        let bit = bs.read_bits(1)? as i32;
        code |= bit;
        let count = get_u16(counts, len) as i32;
        if code - count < first {
            return Some(get_u16(symbols, (index + (code - first)) as usize));
        }
        index += count;
        first = (first + count) << 1;
        code <<= 1;
    }
    None
}

#[inline(never)]
fn decode_codes(
    bs: &mut BitStream,
    l_counts: &[u16; MAX_BITS + 1],
    l_syms: &[u16],
    d_counts: &[u16; MAX_BITS + 1],
    d_syms: &[u16],
    dict: &[u8],
    out: &mut [u8],
    out_pos: &mut usize,
) -> bool {
    loop {
        let Some(sym) = huff_decode(l_counts, l_syms, bs) else {
            return false;
        };
        if sym < 256 {
            if *out_pos >= out.len() {
                return false;
            }
            set_u8(out, *out_pos, sym as u8);
            *out_pos += 1;
        } else if sym == 256 {
            return true;
        } else {
            let lidx = (sym - 257) as usize;
            if lidx >= 29 {
                return false;
            }
            let base = get_u16(&LEN_BASE, lidx) as usize;
            let extra_bits = get_u8(&LEN_EXTRA, lidx) as u32;
            let Some(extra) = bs.read_bits(extra_bits) else {
                return false;
            };
            let length = base + extra as usize;

            let Some(dsym) = huff_decode(d_counts, d_syms, bs) else {
                return false;
            };
            let didx = dsym as usize;
            if didx >= 30 {
                return false;
            }
            let dbase = get_u16(&DIST_BASE, didx) as usize;
            let dextra_bits = get_u8(&DIST_EXTRA, didx) as u32;
            let Some(dextra) = bs.read_bits(dextra_bits) else {
                return false;
            };
            let dist = dbase + dextra as usize;

            if out.len().saturating_sub(*out_pos) < length {
                return false;
            }
            if dist == 0 || dist > (*out_pos).saturating_add(dict.len()) {
                return false;
            }
            for _ in 0..length {
                let b = if dist <= *out_pos {
                    get_u8(out, *out_pos - dist)
                } else {
                    let dict_back = dist - *out_pos;
                    get_u8(dict, dict.len() - dict_back)
                };
                set_u8(out, *out_pos, b);
                *out_pos += 1;
            }
        }
    }
}

fn inflate_raw_inner(src: &[u8], dict: &[u8], out: &mut [u8], strict_end: bool) -> Option<usize> {
    let dict = tail_dict(dict);
    let mut bs = BitStream::new(src);
    let mut out_pos = 0usize;

    loop {
        let bfinal = bs.read_bits(1)?;
        let btype = bs.read_bits(2)?;

        match btype {
            0 => {
                let pad = bs.align_byte();
                if strict_end && pad != 0 {
                    return None;
                }
                let len = bs.read_u16_aligned()? as usize;
                let nlen = bs.read_u16_aligned()?;
                if (len as u16) != !nlen {
                    return None;
                }
                if out.len().saturating_sub(out_pos) < len {
                    return None;
                }
                for _ in 0..len {
                    let b = bs.read_bits(8)? as u8;
                    set_u8(out, out_pos, b);
                    out_pos += 1;
                }
            }
            1 => {
                let mut l_lens = [0u8; 288];
                for i in 0..144 {
                    set_u8(&mut l_lens, i, 8);
                }
                for i in 144..256 {
                    set_u8(&mut l_lens, i, 9);
                }
                for i in 256..280 {
                    set_u8(&mut l_lens, i, 7);
                }
                for i in 280..288 {
                    set_u8(&mut l_lens, i, 8);
                }
                let d_lens = [5u8; 32];
                let mut lc = [0u16; MAX_BITS + 1];
                let mut ls = [0u16; 288];
                let mut dc = [0u16; MAX_BITS + 1];
                let mut ds = [0u16; 32];
                if !huff_build(&mut lc, &mut ls, &l_lens) || !huff_build(&mut dc, &mut ds, &d_lens)
                {
                    return None;
                }
                if !decode_codes(&mut bs, &lc, &ls, &dc, &ds, dict, out, &mut out_pos) {
                    return None;
                }
            }
            2 => {
                let hlit = bs.read_bits(5)? as usize + 257;
                let hdist = bs.read_bits(5)? as usize + 1;
                let hclen = bs.read_bits(4)? as usize + 4;
                if hlit > MAX_LCODES || hdist > MAX_DCODES {
                    return None;
                }
                let mut cl_lens = [0u8; 19];
                for i in 0..hclen {
                    let idx = get_u8(&CL_ORDER, i) as usize;
                    set_u8(&mut cl_lens, idx, bs.read_bits(3)? as u8);
                }
                let mut cl_c = [0u16; MAX_BITS + 1];
                let mut cl_s = [0u16; 19];
                if !huff_build(&mut cl_c, &mut cl_s, &cl_lens) {
                    return None;
                }
                let mut lengths = [0u8; MAX_CODES];
                let total = hlit + hdist;
                let mut idx = 0usize;
                while idx < total {
                    let sym = huff_decode(&cl_c, &cl_s, &mut bs)?;
                    if sym < 16 {
                        set_u8(&mut lengths, idx, sym as u8);
                        idx += 1;
                    } else {
                        let (val, rep) = match sym {
                            16 => {
                                if idx == 0 {
                                    return None;
                                }
                                (get_u8(&lengths, idx - 1), bs.read_bits(2)? as usize + 3)
                            }
                            17 => (0u8, bs.read_bits(3)? as usize + 3),
                            18 => (0u8, bs.read_bits(7)? as usize + 11),
                            _ => return None,
                        };
                        if idx + rep > total {
                            return None;
                        }
                        for _ in 0..rep {
                            set_u8(&mut lengths, idx, val);
                            idx += 1;
                        }
                    }
                }
                if get_u8(&lengths, 256) == 0 {
                    return None;
                }
                let mut lc = [0u16; MAX_BITS + 1];
                let mut ls = [0u16; MAX_LCODES];
                let mut dc = [0u16; MAX_BITS + 1];
                let mut ds = [0u16; MAX_DCODES];
                if !huff_build(&mut lc, &mut ls, lengths.get(..hlit)?)
                    || !huff_build(&mut dc, &mut ds, lengths.get(hlit..total)?)
                {
                    return None;
                }
                if !decode_codes(&mut bs, &lc, &ls, &dc, &ds, dict, out, &mut out_pos) {
                    return None;
                }
            }
            _ => return None,
        }

        if bfinal != 0 {
            if strict_end && (bs.pos != src.len() || bs.bitcnt >= 8 || bs.bitbuf != 0) {
                return None;
            }
            return Some(out_pos);
        }
    }
}

/// Decompress an RFC 1951 raw DEFLATE stream using an optional preset dictionary (`dict`) into `out`.
/// If `dict.len() > 32768`, uses the final 32,768 bytes of `dict`.
/// Returns `Some(written_len)` on success, or `None` on malformed stream or buffer overflow.
pub fn inflate_raw(src: &[u8], dict: &[u8], out: &mut [u8]) -> Option<usize> {
    inflate_raw_inner(src, dict, out, false)
}

/// Strict variant of [`inflate_raw`] that also rejects trailing unconsumed bytes
/// and non-zero padding bits after the final DEFLATE block.
pub fn inflate_raw_exact(src: &[u8], dict: &[u8], out: &mut [u8]) -> Option<usize> {
    inflate_raw_inner(src, dict, out, true)
}

// ===========================================================================
// RFC 1951 Raw DEFLATE Encoder (LZ77 + Fixed/Dynamic/Stored Block Selection)
// ===========================================================================

const HASH_BITS: usize = 12;
const HASH_SIZE: usize = 1 << HASH_BITS;
const HASH_MASK: usize = HASH_SIZE - 1;
const WINDOW_MASK: usize = MAX_WINDOW - 1;
const MAX_CHAIN: usize = 128;
const MAX_MATCH: usize = 258;
const MIN_MATCH: usize = 3;
const TOO_FAR: usize = 4096;
const BLOCK_TOKENS: usize = 4096;

struct DeflateBitWriter<'a> {
    out: &'a mut [u8],
    pos: usize,
    bitbuf: u32,
    bitcnt: u32,
    overflow: bool,
}

impl<'a> DeflateBitWriter<'a> {
    fn new(out: &'a mut [u8]) -> Self {
        Self { out, pos: 0, bitbuf: 0, bitcnt: 0, overflow: false }
    }

    #[inline]
    fn write_bits(&mut self, val: u32, n: u32) {
        if n == 0 || self.overflow {
            return;
        }
        let mask = if n >= 32 { u32::MAX } else { (1u32 << n) - 1 };
        self.bitbuf |= (val & mask) << self.bitcnt;
        self.bitcnt += n;
        while self.bitcnt >= 8 {
            if self.pos >= self.out.len() {
                self.overflow = true;
                return;
            }
            set_u8(self.out, self.pos, (self.bitbuf & 0xff) as u8);
            self.pos += 1;
            self.bitbuf >>= 8;
            self.bitcnt -= 8;
        }
    }

    #[inline]
    fn align_byte(&mut self) {
        if self.bitcnt > 0 {
            let pad = 8 - self.bitcnt;
            self.write_bits(0, pad);
        }
    }

    fn write_raw_bytes(&mut self, xs: &[u8]) {
        if self.overflow {
            return;
        }
        if self.out.len().saturating_sub(self.pos) < xs.len() {
            self.overflow = true;
            return;
        }
        for &b in xs {
            set_u8(self.out, self.pos, b);
            self.pos += 1;
        }
    }

    fn finish(mut self) -> Option<usize> {
        self.align_byte();
        if self.overflow {
            None
        } else {
            Some(self.pos)
        }
    }
}

#[inline(always)]
fn vbyte(dict: &[u8], input: &[u8], idx: usize) -> u8 {
    if idx < dict.len() {
        get_u8(dict, idx)
    } else {
        get_u8(input, idx - dict.len())
    }
}

#[inline(always)]
fn hash3(b0: u8, b1: u8, b2: u8) -> usize {
    let v = ((b0 as u32) << 16) | ((b1 as u32) << 8) | (b2 as u32);
    ((v.wrapping_mul(2654435761)) >> (32 - HASH_BITS)) as usize & HASH_MASK
}

#[inline(always)]
fn reverse_bits(mut v: u16, len: u8) -> u16 {
    let mut r = 0u16;
    let mut i = 0u8;
    while i < len {
        r = (r << 1) | (v & 1);
        v >>= 1;
        i += 1;
    }
    r
}

#[inline]
fn len_to_code(length: usize) -> (usize, u32, u32) {
    if length == 258 {
        return (28, 0, 0);
    }
    let mut i = 0usize;
    while i < 27 {
        if length < get_u16(&LEN_BASE, i + 1) as usize {
            let base = get_u16(&LEN_BASE, i) as usize;
            return (i, (length - base) as u32, get_u8(&LEN_EXTRA, i) as u32);
        }
        i += 1;
    }
    let base = get_u16(&LEN_BASE, 27) as usize;
    (27, (length - base) as u32, get_u8(&LEN_EXTRA, 27) as u32)
}

#[inline]
fn dist_to_code(dist: usize) -> (usize, u32, u32) {
    let mut i = 0usize;
    while i < 29 {
        if dist < get_u16(&DIST_BASE, i + 1) as usize {
            let base = get_u16(&DIST_BASE, i) as usize;
            return (i, (dist - base) as u32, get_u8(&DIST_EXTRA, i) as u32);
        }
        i += 1;
    }
    let base = get_u16(&DIST_BASE, 29) as usize;
    (29, (dist - base) as u32, get_u8(&DIST_EXTRA, 29) as u32)
}

#[inline]
fn fixed_litlen_code(sym: usize) -> (u16, u8) {
    if sym <= 143 {
        (reverse_bits((0x30 + sym) as u16, 8), 8)
    } else if sym <= 255 {
        (reverse_bits((0x190 + (sym - 144)) as u16, 9), 9)
    } else if sym <= 279 {
        (reverse_bits((sym - 256) as u16, 7), 7)
    } else {
        (reverse_bits((0xc0 + (sym - 280)) as u16, 8), 8)
    }
}

#[inline]
fn fixed_litlen_bits(sym: usize) -> u32 {
    if sym <= 143 {
        8
    } else if sym <= 255 {
        9
    } else if sym <= 279 {
        7
    } else {
        8
    }
}

/// Build length-limited canonical Huffman code lengths (`1..=max_bits`, exact Kraft sum)
/// for symbols with `freqs[s] > 0`. Zero-frequency symbols receive length `0`.
#[inline(never)]
fn build_huff_lengths(freqs: &[u32], max_bits: u8, lens: &mut [u8]) {
    let n = freqs.len().min(lens.len());
    for l in lens.iter_mut() {
        *l = 0;
    }

    // Collect active symbols.
    let mut active = [0u16; 288];
    let mut n_act = 0usize;
    let mut s = 0usize;
    while s < n {
        if get_u32(freqs, s) > 0 {
            set_u16(&mut active, n_act, s as u16);
            n_act += 1;
        }
        s += 1;
    }

    if n_act == 0 {
        return;
    }
    if n_act == 1 {
        set_u8(lens, get_u16(&active, 0) as usize, 1);
        return;
    }

    // Insertion-sort active symbols ascending by (freq, sym).
    let mut i = 1usize;
    while i < n_act {
        let key_sym = get_u16(&active, i);
        let key_freq = get_u32(freqs, key_sym as usize);
        let mut j = i;
        while j > 0 {
            let prev_sym = get_u16(&active, j - 1);
            let prev_freq = get_u32(freqs, prev_sym as usize);
            if prev_freq > key_freq || (prev_freq == key_freq && prev_sym > key_sym) {
                set_u16(&mut active, j, prev_sym);
                j -= 1;
            } else {
                break;
            }
        }
        set_u16(&mut active, j, key_sym);
        i += 1;
    }

    // Standard two-queue O(N) Huffman tree merge.
    const MAX_NODES: usize = 576;
    let mut weight = [0u32; MAX_NODES];
    let mut parent = [0u16; MAX_NODES];
    let mut depth = [0u8; MAX_NODES];

    let mut k = 0usize;
    while k < n_act {
        set_u32(&mut weight, k, get_u32(freqs, get_u16(&active, k) as usize));
        k += 1;
    }

    let mut leaf_i = 0usize;
    let mut int_i = n_act;
    let mut int_end = n_act;

    let mut merges = 0usize;
    while merges + 1 < n_act && int_end < MAX_NODES {
        let a = if leaf_i < n_act
            && (int_i >= int_end || get_u32(&weight, leaf_i) <= get_u32(&weight, int_i))
        {
            let r = leaf_i;
            leaf_i += 1;
            r
        } else {
            let r = int_i;
            int_i += 1;
            r
        };

        let b = if leaf_i < n_act
            && (int_i >= int_end || get_u32(&weight, leaf_i) <= get_u32(&weight, int_i))
        {
            let r = leaf_i;
            leaf_i += 1;
            r
        } else {
            let r = int_i;
            int_i += 1;
            r
        };

        set_u16(&mut parent, a, int_end as u16);
        set_u16(&mut parent, b, int_end as u16);
        let w = get_u32(&weight, a).saturating_add(get_u32(&weight, b));
        set_u32(&mut weight, int_end, w);
        int_end += 1;
        merges += 1;
    }

    // Compute depths top-down from root (int_end - 1).
    let root = int_end.saturating_sub(1);
    set_u8(&mut depth, root, 0);
    let mut idx = root;
    while idx > 0 {
        idx -= 1;
        let p = get_u16(&parent, idx) as usize;
        let d = get_u8(&depth, p).saturating_add(1);
        set_u8(&mut depth, idx, d);
    }

    // Clamp to max_bits and rebalance Kraft sum to exact 2^max_bits.
    let mut overflowed = false;
    let mut c = 0usize;
    while c < n_act {
        let d = get_u8(&depth, c);
        if d > max_bits {
            set_u8(&mut depth, c, max_bits);
            overflowed = true;
        }
        c += 1;
    }

    if overflowed {
        let target: u32 = 1u32 << (max_bits as u32);
        let mut kraft: u32 = 0;
        let mut c = 0usize;
        while c < n_act {
            let d = get_u8(&depth, c);
            kraft = kraft.saturating_add(1u32 << ((max_bits - d) as u32));
            c += 1;
        }

        // Lengthen least-frequent symbols with depth < max_bits until kraft <= target.
        while kraft > target {
            let mut found = false;
            let mut c = 0usize;
            while c < n_act {
                let d = get_u8(&depth, c);
                if d < max_bits {
                    let nd = d + 1;
                    set_u8(&mut depth, c, nd);
                    kraft = kraft.saturating_sub(1u32 << ((max_bits - nd) as u32));
                    found = true;
                    break;
                }
                c += 1;
            }
            if !found {
                break;
            }
        }

        // If kraft < target, shorten most-frequent symbols where it fits.
        let mut c = n_act;
        while c > 0 && kraft < target {
            c -= 1;
            loop {
                let d = get_u8(&depth, c);
                if d <= 1 {
                    break;
                }
                let delta = 1u32 << ((max_bits - d) as u32);
                if kraft.saturating_add(delta) <= target {
                    set_u8(&mut depth, c, d - 1);
                    kraft += delta;
                } else {
                    break;
                }
            }
        }
    }

    let mut c = 0usize;
    while c < n_act {
        let sym = get_u16(&active, c) as usize;
        set_u8(lens, sym, get_u8(&depth, c));
        c += 1;
    }
}

/// Generate LSB-reversed RFC 1951 canonical Huffman codes from `lens`.
#[inline(never)]
fn build_canonical_codes(lens: &[u8], codes: &mut [u16]) {
    let n = lens.len().min(codes.len());
    let mut bl_count = [0u16; MAX_BITS + 1];
    let mut s = 0usize;
    while s < n {
        let l = get_u8(lens, s) as usize;
        if l > 0 && l <= MAX_BITS {
            inc_u16(&mut bl_count, l);
        }
        set_u16(codes, s, 0);
        s += 1;
    }

    let mut next_code = [0u16; MAX_BITS + 1];
    let mut code = 0u16;
    let mut bits = 1usize;
    while bits <= MAX_BITS {
        code = code.wrapping_add(get_u16(&bl_count, bits - 1)) << 1;
        set_u16(&mut next_code, bits, code);
        bits += 1;
    }

    let mut s = 0usize;
    while s < n {
        let l = get_u8(lens, s);
        if l > 0 && (l as usize) <= MAX_BITS {
            let c = get_u16(&next_code, l as usize);
            set_u16(&mut next_code, l as usize, c.wrapping_add(1));
            set_u16(codes, s, reverse_bits(c, l));
        }
        s += 1;
    }
}

/// Emit one RFC 1951 block (`tokens[..tok_n]` representing `raw_chunk`), choosing
/// the strictly smallest bit-length among Stored (`00`), Fixed (`01`), and Dynamic (`10`).
fn emit_best_block(
    bw: &mut DeflateBitWriter,
    tokens: &[u32],
    tok_n: usize,
    raw_chunk: &[u8],
    is_final: bool,
) {
    let bfinal = if is_final { 1u32 } else { 0u32 };

    // 1. Gather symbol frequencies & compute exact Fixed Huffman bit length.
    let mut lit_freqs = [0u32; MAX_LCODES];
    let mut dist_freqs = [0u32; MAX_DCODES];
    set_u32(&mut lit_freqs, 256, 1); // EOB

    let mut fixed_bits: u32 = 3 + 7; // header (3) + fixed EOB (7)
    let mut extra_total_bits: u32 = 0;

    let mut i = 0usize;
    while i < tok_n {
        let tok = get_u32(tokens, i);
        let dist = (tok >> 16) as usize;
        let val = (tok & 0xffff) as usize;
        if dist == 0 {
            inc_u32(&mut lit_freqs, val);
            fixed_bits += fixed_litlen_bits(val);
        } else {
            let (lidx, _, lextra) = len_to_code(val);
            let lsym = 257 + lidx;
            inc_u32(&mut lit_freqs, lsym);
            let (didx, _, dextra) = dist_to_code(dist);
            inc_u32(&mut dist_freqs, didx);
            fixed_bits += fixed_litlen_bits(lsym) + lextra + 5 + dextra;
            extra_total_bits += lextra + dextra;
        }
        i += 1;
    }

    // 2. Stored block bit length (valid only when raw_chunk.len() <= 65535).
    let stored_bits: u32 = if raw_chunk.len() <= 65_535 {
        let pad_after_hdr = (8 - ((bw.bitcnt + 3) & 7)) & 7;
        3 + pad_after_hdr + 32 + (raw_chunk.len() as u32) * 8
    } else {
        u32::MAX
    };

    // 3. Build Dynamic Huffman trees & compute exact Dynamic block bit length.
    let mut lit_lens = [0u8; MAX_LCODES];
    let mut dist_lens = [0u8; MAX_DCODES];
    build_huff_lengths(&lit_freqs, 15, &mut lit_lens);
    build_huff_lengths(&dist_freqs, 15, &mut dist_lens);

    let mut hlit = MAX_LCODES;
    while hlit > 257 && get_u8(&lit_lens, hlit - 1) == 0 {
        hlit -= 1;
    }
    let mut hdist = MAX_DCODES;
    while hdist > 1 && get_u8(&dist_lens, hdist - 1) == 0 {
        hdist -= 1;
    }

    let mut combined = [0u8; MAX_CODES];
    let total_codes = hlit + hdist;
    let mut ci = 0usize;
    while ci < hlit {
        set_u8(&mut combined, ci, get_u8(&lit_lens, ci));
        ci += 1;
    }
    let mut di = 0usize;
    while di < hdist {
        set_u8(&mut combined, hlit + di, get_u8(&dist_lens, di));
        di += 1;
    }

    // RLE-encode combined code lengths.
    let mut rle_sym = [0u8; MAX_CODES + 16];
    let mut rle_ext = [0u8; MAX_CODES + 16];
    let mut rle_n = 0usize;
    let mut cl_freqs = [0u32; 19];

    let mut pos = 0usize;
    while pos < total_codes {
        let v = get_u8(&combined, pos);
        let mut run = 1usize;
        while pos + run < total_codes && get_u8(&combined, pos + run) == v {
            run += 1;
        }
        pos += run;

        if v == 0 {
            while run >= 11 {
                let chunk = run.min(138);
                set_u8(&mut rle_sym, rle_n, 18);
                set_u8(&mut rle_ext, rle_n, (chunk - 11) as u8);
                rle_n += 1;
                inc_u32(&mut cl_freqs, 18);
                run -= chunk;
            }
            if run >= 3 {
                set_u8(&mut rle_sym, rle_n, 17);
                set_u8(&mut rle_ext, rle_n, (run - 3) as u8);
                rle_n += 1;
                inc_u32(&mut cl_freqs, 17);
                run = 0;
            }
            while run > 0 {
                set_u8(&mut rle_sym, rle_n, 0);
                set_u8(&mut rle_ext, rle_n, 0);
                rle_n += 1;
                inc_u32(&mut cl_freqs, 0);
                run -= 1;
            }
        } else {
            set_u8(&mut rle_sym, rle_n, v);
            set_u8(&mut rle_ext, rle_n, 0);
            rle_n += 1;
            inc_u32(&mut cl_freqs, v as usize);
            run -= 1;
            while run >= 3 {
                let chunk = run.min(6);
                set_u8(&mut rle_sym, rle_n, 16);
                set_u8(&mut rle_ext, rle_n, (chunk - 3) as u8);
                rle_n += 1;
                inc_u32(&mut cl_freqs, 16);
                run -= chunk;
            }
            while run > 0 {
                set_u8(&mut rle_sym, rle_n, v);
                set_u8(&mut rle_ext, rle_n, 0);
                rle_n += 1;
                inc_u32(&mut cl_freqs, v as usize);
                run -= 1;
            }
        }
    }

    let mut cl_lens = [0u8; 19];
    build_huff_lengths(&cl_freqs, 7, &mut cl_lens);

    let mut hclen = 19usize;
    while hclen > 4 && get_u8(&cl_lens, get_u8(&CL_ORDER, hclen - 1) as usize) == 0 {
        hclen -= 1;
    }

    let mut dyn_bits: u32 = 3 + 5 + 5 + 4 + (hclen as u32) * 3 + extra_total_bits;
    let mut ri = 0usize;
    while ri < rle_n {
        let sym = get_u8(&rle_sym, ri) as usize;
        dyn_bits += get_u8(&cl_lens, sym) as u32;
        if sym == 16 {
            dyn_bits += 2;
        } else if sym == 17 {
            dyn_bits += 3;
        } else if sym == 18 {
            dyn_bits += 7;
        }
        ri += 1;
    }
    let mut s = 0usize;
    while s < MAX_LCODES {
        let f = get_u32(&lit_freqs, s);
        if f > 0 {
            dyn_bits += f.saturating_mul(get_u8(&lit_lens, s) as u32);
        }
        s += 1;
    }
    let mut d = 0usize;
    while d < MAX_DCODES {
        let f = get_u32(&dist_freqs, d);
        if f > 0 {
            dyn_bits += f.saturating_mul(get_u8(&dist_lens, d) as u32);
        }
        d += 1;
    }

    // 4. Emit whichever block type is strictly smallest!
    if stored_bits <= fixed_bits && stored_bits <= dyn_bits {
        bw.write_bits(bfinal, 1);
        bw.write_bits(0, 2); // BTYPE = 00 (Stored)
        bw.align_byte();
        let len = raw_chunk.len() as u16;
        let nlen = !len;
        bw.write_bits(len as u32, 16);
        bw.write_bits(nlen as u32, 16);
        bw.write_raw_bytes(raw_chunk);
    } else if dyn_bits < fixed_bits {
        let mut lit_codes = [0u16; MAX_LCODES];
        let mut dist_codes = [0u16; MAX_DCODES];
        let mut cl_codes = [0u16; 19];
        build_canonical_codes(&lit_lens, &mut lit_codes);
        build_canonical_codes(&dist_lens, &mut dist_codes);
        build_canonical_codes(&cl_lens, &mut cl_codes);

        bw.write_bits(bfinal, 1);
        bw.write_bits(2, 2); // BTYPE = 10 (Dynamic Huffman)
        bw.write_bits((hlit - 257) as u32, 5);
        bw.write_bits((hdist - 1) as u32, 5);
        bw.write_bits((hclen - 4) as u32, 4);

        let mut k = 0usize;
        while k < hclen {
            let sym = get_u8(&CL_ORDER, k) as usize;
            bw.write_bits(get_u8(&cl_lens, sym) as u32, 3);
            k += 1;
        }

        let mut ri = 0usize;
        while ri < rle_n {
            let sym = get_u8(&rle_sym, ri) as usize;
            bw.write_bits(get_u16(&cl_codes, sym) as u32, get_u8(&cl_lens, sym) as u32);
            if sym == 16 {
                bw.write_bits(get_u8(&rle_ext, ri) as u32, 2);
            } else if sym == 17 {
                bw.write_bits(get_u8(&rle_ext, ri) as u32, 3);
            } else if sym == 18 {
                bw.write_bits(get_u8(&rle_ext, ri) as u32, 7);
            }
            ri += 1;
        }

        let mut ti = 0usize;
        while ti < tok_n {
            let tok = get_u32(tokens, ti);
            let dist = (tok >> 16) as usize;
            let val = (tok & 0xffff) as usize;
            if dist == 0 {
                bw.write_bits(get_u16(&lit_codes, val) as u32, get_u8(&lit_lens, val) as u32);
            } else {
                let (lidx, lextra_val, lextra_bits) = len_to_code(val);
                let lsym = 257 + lidx;
                bw.write_bits(get_u16(&lit_codes, lsym) as u32, get_u8(&lit_lens, lsym) as u32);
                bw.write_bits(lextra_val, lextra_bits);
                let (didx, dextra_val, dextra_bits) = dist_to_code(dist);
                bw.write_bits(get_u16(&dist_codes, didx) as u32, get_u8(&dist_lens, didx) as u32);
                bw.write_bits(dextra_val, dextra_bits);
            }
            ti += 1;
        }
        // EOB (256)
        bw.write_bits(get_u16(&lit_codes, 256) as u32, get_u8(&lit_lens, 256) as u32);
    } else {
        bw.write_bits(bfinal, 1);
        bw.write_bits(1, 2); // BTYPE = 01 (Fixed Huffman)
        let mut ti = 0usize;
        while ti < tok_n {
            let tok = get_u32(tokens, ti);
            let dist = (tok >> 16) as usize;
            let val = (tok & 0xffff) as usize;
            if dist == 0 {
                let (code, bits) = fixed_litlen_code(val);
                bw.write_bits(code as u32, bits as u32);
            } else {
                let (lidx, lextra_val, lextra_bits) = len_to_code(val);
                let (code, bits) = fixed_litlen_code(257 + lidx);
                bw.write_bits(code as u32, bits as u32);
                bw.write_bits(lextra_val, lextra_bits);
                let (didx, dextra_val, dextra_bits) = dist_to_code(dist);
                bw.write_bits(reverse_bits(didx as u16, 5) as u32, 5);
                bw.write_bits(dextra_val, dextra_bits);
            }
            ti += 1;
        }
        // EOB (256) -> 7 zero bits
        bw.write_bits(0, 7);
    }
}

#[inline]
fn insert_hash(
    head: &mut [u32; HASH_SIZE],
    prev: &mut [u16; MAX_WINDOW],
    dict: &[u8],
    input: &[u8],
    pos: usize,
    total_len: usize,
) {
    if pos + 2 >= total_len {
        return;
    }
    let h = hash3(vbyte(dict, input, pos), vbyte(dict, input, pos + 1), vbyte(dict, input, pos + 2));
    let old = get_u32(head, h);
    let delta = if old == 0 {
        0u16
    } else {
        let prev_pos = (old - 1) as usize;
        let d = pos.saturating_sub(prev_pos);
        if d > 0 && d <= MAX_WINDOW {
            d as u16
        } else {
            0u16
        }
    };
    set_u16(prev, pos & WINDOW_MASK, delta);
    set_u32(head, h, (pos + 1) as u32);
}

fn find_best_match(
    head: &[u32; HASH_SIZE],
    prev: &[u16; MAX_WINDOW],
    dict: &[u8],
    input: &[u8],
    pos: usize,
    total_len: usize,
) -> (usize, usize) {
    let avail = total_len.saturating_sub(pos);
    if avail < MIN_MATCH {
        return (0, 0);
    }
    let max_len = avail.min(MAX_MATCH);
    let b0 = vbyte(dict, input, pos);
    let b1 = vbyte(dict, input, pos + 1);
    let b2 = vbyte(dict, input, pos + 2);
    let h = hash3(b0, b1, b2);

    let mut cur_raw = get_u32(head, h);
    if cur_raw == 0 {
        return (0, 0);
    }
    let mut cur = (cur_raw - 1) as usize;
    let mut best_len = MIN_MATCH - 1;
    let mut best_dist = 0usize;
    let mut steps = 0usize;

    while steps < MAX_CHAIN {
        if cur >= pos {
            break;
        }
        let dist = pos - cur;
        if dist > MAX_WINDOW {
            break;
        }

        // Quick rejection on the current best end byte + first 3 bytes.
        if vbyte(dict, input, cur + best_len) == vbyte(dict, input, pos + best_len)
            && vbyte(dict, input, cur) == b0
            && vbyte(dict, input, cur + 1) == b1
            && vbyte(dict, input, cur + 2) == b2
        {
            let mut mlen = 3usize;
            while mlen < max_len
                && vbyte(dict, input, cur + mlen) == vbyte(dict, input, pos + mlen)
            {
                mlen += 1;
            }
            if mlen > best_len {
                best_len = mlen;
                best_dist = dist;
                if best_len == max_len {
                    break;
                }
            }
        }

        let delta = get_u16(prev, cur & WINDOW_MASK) as usize;
        if delta == 0 || delta > cur {
            break;
        }
        cur -= delta;
        cur_raw = (cur + 1) as u32;
        let _ = cur_raw;
        steps += 1;
    }

    if best_len < MIN_MATCH || (best_len == 3 && best_dist > TOO_FAR) {
        (0, 0)
    } else {
        (best_len, best_dist)
    }
}

/// Deterministically compress `input` into a raw RFC 1951 DEFLATE stream using an
/// optional preset dictionary (`dict`, up to last 32 KiB).
///
/// Returns `Some(written_len)` on success, or `None` if `out` is too small.
pub fn deflate_raw_with_dict(input: &[u8], dict: &[u8], out: &mut [u8]) -> Option<usize> {
    let mut bw = DeflateBitWriter::new(out);

    if input.is_empty() {
        // Final Fixed Huffman block with only EOB (0x03, 0x00).
        bw.write_bits(1, 1); // BFINAL = 1
        bw.write_bits(1, 2); // BTYPE = 01
        bw.write_bits(0, 7); // EOB (256)
        return bw.finish();
    }

    let dict = tail_dict(dict);
    let dlen = dict.len();
    let total_len = dlen.saturating_add(input.len());

    let mut head = [0u32; HASH_SIZE];
    let mut prev = [0u16; MAX_WINDOW];

    // Prime hash chains with the preset dictionary.
    let mut p = 0usize;
    while p < dlen {
        insert_hash(&mut head, &mut prev, dict, input, p, total_len);
        p += 1;
    }

    let mut tokens = [0u32; BLOCK_TOKENS];
    let mut tok_n = 0usize;
    let mut block_raw_start = 0usize;

    let mut pos = dlen;
    while pos < total_len {
        let (mlen, mdist) = find_best_match(&head, &prev, dict, input, pos, total_len);
        insert_hash(&mut head, &mut prev, dict, input, pos, total_len);

        if mlen >= MIN_MATCH {
            // Lazy matching: check if position pos + 1 yields a strictly longer match.
            let mut take_lazy = false;
            if mlen < 32 && pos + 1 + MIN_MATCH <= total_len {
                let (next_len, _) = find_best_match(&head, &prev, dict, input, pos + 1, total_len);
                if next_len > mlen {
                    take_lazy = true;
                }
            }

            if take_lazy {
                let lit = get_u8(input, pos - dlen) as u32;
                set_u32(&mut tokens, tok_n, lit);
                tok_n += 1;
                pos += 1;
            } else {
                let tok = ((mdist as u32) << 16) | (mlen as u32);
                set_u32(&mut tokens, tok_n, tok);
                tok_n += 1;

                // Insert remaining positions covered by this match into the hash table.
                let mut skip = 1usize;
                while skip < mlen {
                    insert_hash(&mut head, &mut prev, dict, input, pos + skip, total_len);
                    skip += 1;
                }
                pos += mlen;
            }
        } else {
            let lit = get_u8(input, pos - dlen) as u32;
            set_u32(&mut tokens, tok_n, lit);
            tok_n += 1;
            pos += 1;
        }

        if tok_n == BLOCK_TOKENS || pos >= total_len {
            let block_raw_end = pos - dlen;
            let raw_chunk = input.get(block_raw_start..block_raw_end).unwrap_or(&[]);
            let is_final = pos >= total_len;
            emit_best_block(&mut bw, &tokens, tok_n, raw_chunk, is_final);
            if bw.overflow {
                return None;
            }
            tok_n = 0;
            block_raw_start = block_raw_end;
        }
    }

    bw.finish()
}
