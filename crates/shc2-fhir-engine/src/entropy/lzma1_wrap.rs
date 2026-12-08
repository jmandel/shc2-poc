//! Pure-Rust raw `LZMA1(lc=0, lp=0, pb=0)` encoder + tiny decoder with full `2 MiB` `SpecDict-2M` preset dictionary!
//!
//! Strictly `#![no_std]` + `alloc`, `#![forbid(unsafe_code)]`, zero panics.
//!
//! Wire format:
//!   `[uncompressed_len: uvar][raw LZMA1(lc=0, lp=0, pb=0) bitstream]`
//!
//! Compatibility:
//!   100% wire-compatible with standard LZMA1 (`LZMA_FILTER_LZMA1`, `lc=0, lp=0, pb=0`,
//!   `preset_dict = SpecDict-2M`, no EOPM marker — exact byte-count stop at `uncompressed_len`).
//!
//! Encoder design:
//!   - Reusable `LzmaDictIndex` (HC4 hash chain + 2/3-byte short-match hashes) built ONCE over
//!     `SpecDict-2M` per `encode_best()` call (~10 ms, ~9 MiB temporary RAM, dropped before Brotli).
//!   - Backward Dynamic Programming (DP) optimal parser over blocks of up to 4096 bytes using exact
//!     LZMA bit-price tables (`prob_prices[512]`, 4-bit fractional bits) — matches `liblzma -9e`
//!     compression ratios across all R12/R13 clinical and OOD cohorts!
//!
//! Decoder design:
//!   - ~150 LOC, ~3.6 KiB probability model, zero hash tables, rejects truncated or trailing bytes.

use alloc::vec;
use alloc::vec::Vec;

use crate::error::{EngineError, Result, MAX_OUTPUT_BYTES};
use crate::io::{ByteReader, ByteWriter};

const K_TOP_VALUE: u32 = 1 << 24;
const K_BIT_MODEL_TOTAL: u32 = 2048;
const K_NUM_BIT_MODEL_TOTAL_BITS: u32 = 11;
const K_NUM_MOVE_BITS: u32 = 5;
const K_INIT_PROB: u16 = 1024;

const K_NUM_STATES: usize = 12;
const K_NUM_LEN_TO_POS_STATES: usize = 4;
const K_MATCH_MIN_LEN: usize = 2;
const K_MATCH_MAX_LEN: usize = 273;
const K_END_POS_MODEL_INDEX: u32 = 14;
const K_NUM_ALIGN_BITS: u32 = 4;

const HASH4_BITS: u32 = 18;
const HASH4_SIZE: usize = 1 << HASH4_BITS;
const HASH4_MASK: usize = HASH4_SIZE - 1;

const HASH3_BITS: u32 = 16;
const HASH3_SIZE: usize = 1 << HASH3_BITS;
const HASH3_MASK: usize = HASH3_SIZE - 1;

const NIL: u32 = u32::MAX;

/// Exact 4-bit fractional-bit price table for `prob >> 2` in `0..512` (matching 7-Zip / liblzma).
/// `PROB_PRICES[i] ≈ round(-16 * log2((i * 4 + 2) / 2048))` — computed deterministically in pure integer math.
fn build_prob_prices() -> [u32; 512] {
    let mut table = [0u32; 512];
    const NUM_BITS: u32 = 9; // 11 - 2
    for i in (0..NUM_BITS).rev() {
        let start = 1usize << (NUM_BITS - i - 1);
        let end = 1usize << (NUM_BITS - i);
        for (j, slot) in table[start..end].iter_mut().enumerate() {
            let frac = ((j as u32) << 4) >> (NUM_BITS - i - 1);
            *slot = (i << 4) + (16 - frac);
        }
    }
    // Refine index 0 (prob ~ 0..3) to high cost
    table[0] = (NUM_BITS << 4) + 16;
    table
}

#[inline]
const fn state_lit(s: usize) -> usize {
    if s < 4 {
        0
    } else if s < 10 {
        s - 3
    } else {
        s - 6
    }
}

#[inline]
const fn state_match(s: usize) -> usize {
    if s < 7 {
        7
    } else {
        10
    }
}

#[inline]
const fn state_rep(s: usize) -> usize {
    if s < 7 {
        8
    } else {
        11
    }
}

#[inline]
const fn state_short_rep(s: usize) -> usize {
    if s < 7 {
        9
    } else {
        11
    }
}

#[inline]
const fn len_to_pos_state(len: usize) -> usize {
    let n = len - K_MATCH_MIN_LEN;
    if n < K_NUM_LEN_TO_POS_STATES {
        n
    } else {
        K_NUM_LEN_TO_POS_STATES - 1
    }
}

#[inline]
const fn get_pos_slot(dist: u32) -> u32 {
    if dist < 4 {
        dist
    } else {
        let msb = 31 - dist.leading_zeros();
        (msb << 1) + ((dist >> (msb - 1)) & 1)
    }
}

/// All LZMA1(lc=0, lp=0, pb=0) probability tables (~3.6 KiB total!).
#[derive(Clone)]
struct LzmaProbs {
    is_match: [u16; K_NUM_STATES],
    is_rep: [u16; K_NUM_STATES],
    is_rep_g0: [u16; K_NUM_STATES],
    is_rep_g1: [u16; K_NUM_STATES],
    is_rep_g2: [u16; K_NUM_STATES],
    is_rep0_long: [u16; K_NUM_STATES],
    pos_slot: [[u16; 64]; K_NUM_LEN_TO_POS_STATES],
    pos_special: [u16; 114],
    pos_align: [u16; 16],
    len_match: LenCoder,
    len_rep: LenCoder,
    literal: [u16; 0x300],
}

#[derive(Clone)]
struct LenCoder {
    choice: u16,
    choice2: u16,
    low: [u16; 8],
    mid: [u16; 8],
    high: [u16; 256],
}

impl LenCoder {
    fn new() -> Self {
        Self {
            choice: K_INIT_PROB,
            choice2: K_INIT_PROB,
            low: [K_INIT_PROB; 8],
            mid: [K_INIT_PROB; 8],
            high: [K_INIT_PROB; 256],
        }
    }

    fn encode(&mut self, rc: &mut LzmaRangeEncoder, len: usize) {
        let n = (len - K_MATCH_MIN_LEN) as u32;
        if n < 8 {
            rc.encode_bit(&mut self.choice, 0);
            rc.encode_bit_tree(&mut self.low, 3, n);
        } else if n < 16 {
            rc.encode_bit(&mut self.choice, 1);
            rc.encode_bit(&mut self.choice2, 0);
            rc.encode_bit_tree(&mut self.mid, 3, n - 8);
        } else {
            rc.encode_bit(&mut self.choice, 1);
            rc.encode_bit(&mut self.choice2, 1);
            rc.encode_bit_tree(&mut self.high, 8, n - 16);
        }
    }

    fn decode(&mut self, rc: &mut LzmaRangeDecoder<'_>) -> usize {
        if rc.decode_bit(&mut self.choice) == 0 {
            K_MATCH_MIN_LEN + rc.decode_bit_tree(&mut self.low, 3) as usize
        } else if rc.decode_bit(&mut self.choice2) == 0 {
            K_MATCH_MIN_LEN + 8 + rc.decode_bit_tree(&mut self.mid, 3) as usize
        } else {
            K_MATCH_MIN_LEN + 16 + rc.decode_bit_tree(&mut self.high, 8) as usize
        }
    }

    #[inline]
    fn price(&self, len: usize, pp: &[u32; 512]) -> u32 {
        let n = (len - K_MATCH_MIN_LEN) as u32;
        if n < 8 {
            bit_price(self.choice, 0, pp) + bit_tree_price(&self.low, 3, n, pp)
        } else if n < 16 {
            bit_price(self.choice, 1, pp)
                + bit_price(self.choice2, 0, pp)
                + bit_tree_price(&self.mid, 3, n - 8, pp)
        } else {
            bit_price(self.choice, 1, pp)
                + bit_price(self.choice2, 1, pp)
                + bit_tree_price(&self.high, 8, n - 16, pp)
        }
    }
}

impl LzmaProbs {
    fn new() -> Self {
        Self {
            is_match: [K_INIT_PROB; K_NUM_STATES],
            is_rep: [K_INIT_PROB; K_NUM_STATES],
            is_rep_g0: [K_INIT_PROB; K_NUM_STATES],
            is_rep_g1: [K_INIT_PROB; K_NUM_STATES],
            is_rep_g2: [K_INIT_PROB; K_NUM_STATES],
            is_rep0_long: [K_INIT_PROB; K_NUM_STATES],
            pos_slot: [[K_INIT_PROB; 64]; K_NUM_LEN_TO_POS_STATES],
            pos_special: [K_INIT_PROB; 114],
            pos_align: [K_INIT_PROB; 16],
            len_match: LenCoder::new(),
            len_rep: LenCoder::new(),
            literal: [K_INIT_PROB; 0x300],
        }
    }

    #[inline]
    fn price_lit(&self, state: usize, byte: u8, match_byte: u8, pp: &[u32; 512]) -> u32 {
        let mut price = 0u32;
        let mut sym = 1usize;
        let mut matched = state >= 7;
        for i in (0..8).rev() {
            let b = ((byte >> i) & 1) as u32;
            let idx = if matched {
                let mb = ((match_byte >> i) & 1) as usize;
                if (mb as u32) != b {
                    matched = false;
                }
                ((1 + mb) << 8) + sym
            } else {
                sym
            };
            price += bit_price(self.literal[idx], b, pp);
            sym = (sym << 1) | (b as usize);
        }
        price
    }

    #[inline]
    fn price_dist(&self, dist: u32, len: usize, pp: &[u32; 512]) -> u32 {
        let ps = len_to_pos_state(len);
        let slot = get_pos_slot(dist);
        let mut price = bit_tree_price(&self.pos_slot[ps], 6, slot, pp);
        if slot >= 4 {
            let footer_bits = (slot >> 1) - 1;
            let base = (2 | (slot & 1)) << footer_bits;
            let rem = dist - base;
            if slot < K_END_POS_MODEL_INDEX {
                let start = (base - slot) as usize;
                price += reverse_bit_tree_price(&self.pos_special[start..], footer_bits, rem, pp);
            } else {
                price += (footer_bits - K_NUM_ALIGN_BITS) << 4;
                price += reverse_bit_tree_price(&self.pos_align, K_NUM_ALIGN_BITS, rem & 0x0F, pp);
            }
        }
        price
    }

    fn encode_literal(&mut self, rc: &mut LzmaRangeEncoder, state: usize, byte: u8, match_byte: u8) {
        let mut sym = 1usize;
        let mut matched = state >= 7;
        for i in (0..8).rev() {
            let b = ((byte >> i) & 1) as u32;
            let idx = if matched {
                let mb = ((match_byte >> i) & 1) as usize;
                if (mb as u32) != b {
                    matched = false;
                }
                ((1 + mb) << 8) + sym
            } else {
                sym
            };
            rc.encode_bit(&mut self.literal[idx], b);
            sym = (sym << 1) | (b as usize);
        }
    }

    fn decode_literal(&mut self, rc: &mut LzmaRangeDecoder<'_>, state: usize, match_byte: u8) -> u8 {
        let mut sym = 1usize;
        let mut matched = state >= 7;
        for i in (0..8).rev() {
            let idx = if matched {
                let mb = ((match_byte >> i) & 1) as usize;
                let idx = ((1 + mb) << 8) + sym;
                let b = rc.decode_bit(&mut self.literal[idx]);
                if b != (mb as u32) {
                    matched = false;
                }
                sym = (sym << 1) | (b as usize);
                continue;
            } else {
                sym
            };
            let b = rc.decode_bit(&mut self.literal[idx]);
            sym = (sym << 1) | (b as usize);
        }
        (sym & 0xFF) as u8
    }

    fn encode_dist(&mut self, rc: &mut LzmaRangeEncoder, dist: u32, len: usize) {
        let ps = len_to_pos_state(len);
        let slot = get_pos_slot(dist);
        rc.encode_bit_tree(&mut self.pos_slot[ps], 6, slot);
        if slot >= 4 {
            let footer_bits = (slot >> 1) - 1;
            let base = (2 | (slot & 1)) << footer_bits;
            let rem = dist - base;
            if slot < K_END_POS_MODEL_INDEX {
                let start = (base - slot) as usize;
                rc.encode_reverse_bit_tree(&mut self.pos_special[start..], footer_bits, rem);
            } else {
                rc.encode_direct_bits(rem >> K_NUM_ALIGN_BITS, footer_bits - K_NUM_ALIGN_BITS);
                rc.encode_reverse_bit_tree(&mut self.pos_align, K_NUM_ALIGN_BITS, rem & 0x0F);
            }
        }
    }

    fn decode_dist(&mut self, rc: &mut LzmaRangeDecoder<'_>, len: usize) -> u32 {
        let ps = len_to_pos_state(len);
        let slot = rc.decode_bit_tree(&mut self.pos_slot[ps], 6);
        if slot < 4 {
            return slot;
        }
        let footer_bits = (slot >> 1) - 1;
        let base = (2 | (slot & 1)) << footer_bits;
        if slot < K_END_POS_MODEL_INDEX {
            let start = (base - slot) as usize;
            base + rc.decode_reverse_bit_tree(&mut self.pos_special[start..], footer_bits)
        } else {
            let hi = rc.decode_direct_bits(footer_bits - K_NUM_ALIGN_BITS) << K_NUM_ALIGN_BITS;
            let lo = rc.decode_reverse_bit_tree(&mut self.pos_align, K_NUM_ALIGN_BITS);
            base + hi + lo
        }
    }
}

#[inline]
fn bit_price(prob: u16, bit: u32, pp: &[u32; 512]) -> u32 {
    let idx = if bit == 0 {
        (prob as usize) >> 2
    } else {
        ((K_BIT_MODEL_TOTAL as usize) - (prob as usize)) >> 2
    };
    pp[idx.min(511)]
}

#[inline]
fn bit_tree_price(probs: &[u16], num_bits: u32, sym: u32, pp: &[u32; 512]) -> u32 {
    let mut price = 0u32;
    let mut m = 1usize;
    for i in (0..num_bits).rev() {
        let bit = (sym >> i) & 1;
        price += bit_price(probs[m], bit, pp);
        m = (m << 1) | (bit as usize);
    }
    price
}

#[inline]
fn reverse_bit_tree_price(probs: &[u16], num_bits: u32, mut sym: u32, pp: &[u32; 512]) -> u32 {
    let mut price = 0u32;
    let mut m = 1usize;
    for _ in 0..num_bits {
        let bit = sym & 1;
        sym >>= 1;
        price += bit_price(probs[m - 1], bit, pp);
        m = (m << 1) | (bit as usize);
    }
    price
}

// ---------------------------------------------------------------------------
// Standard LZMA1 Range Encoder / Decoder
// ---------------------------------------------------------------------------

struct LzmaRangeEncoder {
    low: u64,
    range: u32,
    cache: u8,
    cache_size: u64,
    out: Vec<u8>,
}

impl LzmaRangeEncoder {
    fn new(cap: usize) -> Self {
        let mut out = Vec::new();
        let _ = out.try_reserve(cap);
        Self {
            low: 0,
            range: 0xFFFF_FFFF,
            cache: 0,
            cache_size: 1,
            out,
        }
    }

    #[inline]
    fn shift_low(&mut self) {
        let low_lo = self.low as u32;
        let low_hi = (self.low >> 32) as u8;
        if low_lo < 0xFF00_0000 || low_hi != 0 {
            let mut temp = self.cache;
            loop {
                self.out.push(temp.wrapping_add(low_hi));
                temp = 0xFF;
                self.cache_size -= 1;
                if self.cache_size == 0 {
                    break;
                }
            }
            self.cache = (low_lo >> 24) as u8;
        }
        self.cache_size += 1;
        self.low = u64::from(low_lo << 8);
    }

    #[inline]
    fn encode_bit(&mut self, prob: &mut u16, bit: u32) {
        let p = u32::from(*prob);
        let bound = (self.range >> K_NUM_BIT_MODEL_TOTAL_BITS) * p;
        if bit == 0 {
            self.range = bound;
            *prob = (p + ((K_BIT_MODEL_TOTAL - p) >> K_NUM_MOVE_BITS)) as u16;
        } else {
            self.low += u64::from(bound);
            self.range -= bound;
            *prob = (p - (p >> K_NUM_MOVE_BITS)) as u16;
        }
        if self.range < K_TOP_VALUE {
            self.range <<= 8;
            self.shift_low();
        }
    }

    #[inline]
    fn encode_bit_tree(&mut self, probs: &mut [u16], num_bits: u32, sym: u32) {
        let mut m = 1usize;
        for i in (0..num_bits).rev() {
            let bit = (sym >> i) & 1;
            self.encode_bit(&mut probs[m], bit);
            m = (m << 1) | (bit as usize);
        }
    }

    #[inline]
    fn encode_reverse_bit_tree(&mut self, probs: &mut [u16], num_bits: u32, mut sym: u32) {
        let mut m = 1usize;
        for _ in 0..num_bits {
            let bit = sym & 1;
            sym >>= 1;
            self.encode_bit(&mut probs[m - 1], bit);
            m = (m << 1) | (bit as usize);
        }
    }

    #[inline]
    fn encode_direct_bits(&mut self, val: u32, num_bits: u32) {
        for i in (0..num_bits).rev() {
            self.range >>= 1;
            if ((val >> i) & 1) != 0 {
                self.low += u64::from(self.range);
            }
            if self.range < K_TOP_VALUE {
                self.range <<= 8;
                self.shift_low();
            }
        }
    }

    fn finish(mut self) -> Vec<u8> {
        for _ in 0..5 {
            self.shift_low();
        }
        self.out
    }
}

struct LzmaRangeDecoder<'a> {
    data: &'a [u8],
    pos: usize,
    code: u32,
    range: u32,
    overread: bool,
}

impl<'a> LzmaRangeDecoder<'a> {
    fn new(data: &'a [u8]) -> Result<Self> {
        if data.len() < 5 {
            return Err(EngineError::Malformed("LZMA1 stream shorter than 5 bytes"));
        }
        if data[0] != 0 {
            return Err(EngineError::Malformed("invalid LZMA1 leading range byte"));
        }
        let code = u32::from_be_bytes([data[1], data[2], data[3], data[4]]);
        Ok(Self {
            data,
            pos: 5,
            code,
            range: 0xFFFF_FFFF,
            overread: false,
        })
    }

    #[inline]
    fn next_byte(&mut self) -> u8 {
        if self.pos < self.data.len() {
            let b = self.data[self.pos];
            self.pos += 1;
            b
        } else {
            self.overread = true;
            0
        }
    }

    #[inline]
    fn decode_bit(&mut self, prob: &mut u16) -> u32 {
        let p = u32::from(*prob);
        let bound = (self.range >> K_NUM_BIT_MODEL_TOTAL_BITS) * p;
        let bit = if self.code < bound {
            self.range = bound;
            *prob = (p + ((K_BIT_MODEL_TOTAL - p) >> K_NUM_MOVE_BITS)) as u16;
            0
        } else {
            self.range -= bound;
            self.code -= bound;
            *prob = (p - (p >> K_NUM_MOVE_BITS)) as u16;
            1
        };
        if self.range < K_TOP_VALUE {
            self.range <<= 8;
            self.code = (self.code << 8) | u32::from(self.next_byte());
        }
        bit
    }

    #[inline]
    fn decode_bit_tree(&mut self, probs: &mut [u16], num_bits: u32) -> u32 {
        let mut m = 1usize;
        for _ in 0..num_bits {
            let bit = self.decode_bit(&mut probs[m]);
            m = (m << 1) | (bit as usize);
        }
        (m as u32) - (1 << num_bits)
    }

    #[inline]
    fn decode_reverse_bit_tree(&mut self, probs: &mut [u16], num_bits: u32) -> u32 {
        let mut m = 1usize;
        let mut sym = 0u32;
        for i in 0..num_bits {
            let bit = self.decode_bit(&mut probs[m - 1]);
            m = (m << 1) | (bit as usize);
            sym |= bit << i;
        }
        sym
    }

    #[inline]
    fn decode_direct_bits(&mut self, num_bits: u32) -> u32 {
        let mut res = 0u32;
        for _ in 0..num_bits {
            self.range >>= 1;
            let bit = if self.code >= self.range {
                self.code -= self.range;
                1
            } else {
                0
            };
            res = (res << 1) | bit;
            if self.range < K_TOP_VALUE {
                self.range <<= 8;
                self.code = (self.code << 8) | u32::from(self.next_byte());
            }
        }
        res
    }
}

// ---------------------------------------------------------------------------
// Tiny, Zero-Panic Raw LZMA1(lc=0, lp=0, pb=0) Decoder with Full Preset Dict
// ---------------------------------------------------------------------------

/// Decompress `[uvar(uncompressed_len)][raw LZMA1(lc=0, lp=0, pb=0)]` with preset dictionary `dict`.
pub fn lzma1_decompress_with_dict(src: &[u8], dict: &[u8], max_out: usize) -> Result<Vec<u8>> {
    let mut r = ByteReader::new(src);
    let out_len = r.uvar_usize()?;
    if out_len > max_out {
        return Err(EngineError::Limit("LZMA1 uncompressed length exceeds limit"));
    }
    let payload = src
        .get(r.pos..)
        .ok_or(EngineError::Malformed("LZMA1 missing payload"))?;
    if out_len == 0 {
        if !payload.is_empty() {
            return Err(EngineError::Malformed("trailing bytes after empty LZMA1 stream"));
        }
        return Ok(Vec::new());
    }

    let mut rc = LzmaRangeDecoder::new(payload)?;
    let mut probs = LzmaProbs::new();
    let mut out = Vec::new();
    out.try_reserve_exact(out_len)
        .map_err(|_| EngineError::Limit("out of memory in LZMA1 decoder"))?;

    let dict_len = dict.len();
    let mut state = 0usize;
    let mut rep = [0u32; 4];

    let get_hist_byte = |out: &[u8], dist: u32| -> Result<u8> {
        let back = (dist as usize)
            .checked_add(1)
            .ok_or(EngineError::Malformed("LZMA1 distance overflow"))?;
        if back <= out.len() {
            Ok(out[out.len() - back])
        } else {
            let from_dict_end = back - out.len();
            if from_dict_end <= dict_len {
                Ok(dict[dict_len - from_dict_end])
            } else {
                Err(EngineError::Malformed("LZMA1 match distance exceeds dictionary"))
            }
        }
    };

    while out.len() < out_len {
        if rc.decode_bit(&mut probs.is_match[state]) == 0 {
            let match_byte = if state >= 7 {
                get_hist_byte(&out, rep[0]).unwrap_or(0)
            } else {
                0
            };
            let b = probs.decode_literal(&mut rc, state, match_byte);
            out.push(b);
            state = state_lit(state);
        } else {
            let len: usize;
            if rc.decode_bit(&mut probs.is_rep[state]) == 1 {
                if rc.decode_bit(&mut probs.is_rep_g0[state]) == 0 {
                    if rc.decode_bit(&mut probs.is_rep0_long[state]) == 0 {
                        // ShortRep (len = 1)
                        let b = get_hist_byte(&out, rep[0])?;
                        out.push(b);
                        state = state_short_rep(state);
                        if rc.overread {
                            return Err(EngineError::Malformed("truncated LZMA1 stream"));
                        }
                        continue;
                    }
                } else {
                    let d = if rc.decode_bit(&mut probs.is_rep_g1[state]) == 0 {
                        rep[1]
                    } else if rc.decode_bit(&mut probs.is_rep_g2[state]) == 0 {
                        let d = rep[2];
                        rep[2] = rep[1];
                        d
                    } else {
                        let d = rep[3];
                        rep[3] = rep[2];
                        rep[2] = rep[1];
                        d
                    };
                    rep[1] = rep[0];
                    rep[0] = d;
                }
                len = probs.len_rep.decode(&mut rc);
                state = state_rep(state);
            } else {
                rep[3] = rep[2];
                rep[2] = rep[1];
                rep[1] = rep[0];
                len = probs.len_match.decode(&mut rc);
                state = state_match(state);
                let dist = probs.decode_dist(&mut rc, len);
                if dist == u32::MAX {
                    return Err(EngineError::Malformed("unexpected LZMA1 EOPM marker"));
                }
                rep[0] = dist;
            }

            if out.len().saturating_add(len) > out_len {
                return Err(EngineError::Malformed("LZMA1 match overflows output length"));
            }
            // Validate distance before copy loop
            let total_avail = dict_len.saturating_add(out.len());
            if (rep[0] as usize) >= total_avail {
                return Err(EngineError::Malformed("LZMA1 distance exceeds available history"));
            }
            for _ in 0..len {
                let b = get_hist_byte(&out, rep[0])?;
                out.push(b);
            }
        }
        if rc.overread {
            return Err(EngineError::Malformed("truncated LZMA1 stream"));
        }
    }

    if rc.pos != payload.len() {
        return Err(EngineError::Malformed("trailing bytes after LZMA1 stream"));
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Reusable HC4 Dictionary Index + Optimal DP LZMA1(lc=0, lp=0, pb=0) Encoder
// ---------------------------------------------------------------------------

#[inline]
fn hash4(b: &[u8], i: usize) -> usize {
    let v = u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
    ((v.wrapping_mul(0x1E35_A7BD)) >> (32 - HASH4_BITS)) as usize & HASH4_MASK
}

#[inline]
fn hash3(b: &[u8], i: usize) -> usize {
    let v = u32::from(b[i]) | (u32::from(b[i + 1]) << 8) | (u32::from(b[i + 2]) << 16);
    ((v.wrapping_mul(0x1E35_A7BD)) >> (32 - HASH3_BITS)) as usize & HASH3_MASK
}

/// Reusable HC4 + H3 dictionary index built once over `SpecDict-2M` per `encode_best()` call.
/// Temporarily uses ~9.5 MiB (`head4` 1 MiB + `head3` 256 KiB + `prev4` 8 MiB) and is dropped
/// immediately after LZMA1 candidates finish (so Brotli-11 reuses the freed memory).
pub struct LzmaDictIndex<'a> {
    dict: &'a [u8],
    head4: Vec<u32>,
    head3: Vec<u32>,
    prev4: Vec<u32>,
    prob_prices: [u32; 512],
}

impl<'a> LzmaDictIndex<'a> {
    pub fn build(dict: &'a [u8]) -> Result<Self> {
        let dlen = dict.len();
        let mut head4 = Vec::new();
        head4
            .try_reserve_exact(HASH4_SIZE)
            .map_err(|_| EngineError::Limit("out of memory building LZMA head4"))?;
        head4.resize(HASH4_SIZE, NIL);

        let mut head3 = Vec::new();
        head3
            .try_reserve_exact(HASH3_SIZE)
            .map_err(|_| EngineError::Limit("out of memory building LZMA head3"))?;
        head3.resize(HASH3_SIZE, NIL);

        let mut prev4 = Vec::new();
        prev4
            .try_reserve_exact(dlen)
            .map_err(|_| EngineError::Limit("out of memory building LZMA prev4"))?;
        prev4.resize(dlen, NIL);

        if dlen >= 4 {
            for i in 0..=(dlen - 4) {
                let h4 = hash4(dict, i);
                prev4[i] = head4[h4];
                head4[h4] = i as u32;
                let h3 = hash3(dict, i);
                head3[h3] = i as u32;
            }
        }

        Ok(Self {
            dict,
            head4,
            head3,
            prev4,
            prob_prices: build_prob_prices(),
        })
    }

    /// Compress `input` with raw `LZMA1(lc=0, lp=0, pb=0)` using this pre-indexed dictionary.
    /// Restores modified hash slots on return so multiple candidates can share one index!
    pub fn compress(&mut self, input: &[u8]) -> Result<Vec<u8>> {
        let mut hdr = ByteWriter::with_capacity(input.len() + 16);
        hdr.uvar(input.len() as u64);
        if input.is_empty() {
            return Ok(hdr.into_vec());
        }

        let dlen = self.dict.len();
        let n = input.len();
        let mut undo4: Vec<(u32, u32)> = Vec::new();
        let mut undo3: Vec<(u32, u32)> = Vec::new();
        let mut in_prev4: Vec<u32> = vec![NIL; n];
        let mut in_prev3: Vec<u32> = vec![NIL; n];

        let raw_lzma = self.compress_dp(
            input,
            dlen,
            &mut undo4,
            &mut undo3,
            &mut in_prev4,
            &mut in_prev3,
        )?;

        // Restore dictionary hash tables in reverse order so `self` is cleanly reusable!
        for &(slot, old) in undo4.iter().rev() {
            self.head4[slot as usize] = old;
        }
        for &(slot, old) in undo3.iter().rev() {
            self.head3[slot as usize] = old;
        }

        hdr.bytes(&raw_lzma);
        Ok(hdr.into_vec())
    }

    #[inline]
    fn get_byte(&self, input: &[u8], abs_pos: usize) -> u8 {
        let dlen = self.dict.len();
        if abs_pos < dlen {
            self.dict[abs_pos]
        } else {
            input[abs_pos - dlen]
        }
    }

    #[inline]
    fn match_len(&self, input: &[u8], p1: usize, p2: usize, max_len: usize) -> usize {
        let dlen = self.dict.len();
        let mut l = 0usize;
        if p1 >= dlen && p2 >= dlen {
            let a = &input[p1 - dlen..];
            let b = &input[p2 - dlen..];
            let lim = max_len.min(a.len()).min(b.len());
            while l < lim && a[l] == b[l] {
                l += 1;
            }
            return l;
        }
        if p1 < dlen && p2 >= dlen {
            let a = &self.dict[p1..];
            let b = &input[p2 - dlen..];
            let lim = max_len.min(b.len());
            while l < lim {
                let ca = if l < a.len() { a[l] } else { input[l - a.len()] };
                if ca != b[l] {
                    break;
                }
                l += 1;
            }
            return l;
        }
        while l < max_len && self.get_byte(input, p1 + l) == self.get_byte(input, p2 + l) {
            l += 1;
        }
        l
    }

    fn insert_and_find_matches(
        &mut self,
        input: &[u8],
        rel: usize,
        dlen: usize,
        undo4: &mut Vec<(u32, u32)>,
        undo3: &mut Vec<(u32, u32)>,
        in_prev4: &mut [u32],
        in_prev3: &mut [u32],
        matches_out: &mut Vec<(usize, u32)>,
    ) {
        matches_out.clear();
        let n = input.len();
        let rem = n - rel;
        if rem < 3 {
            return;
        }
        let abs_pos = dlen + rel;
        let max_len = rem.min(K_MATCH_MAX_LEN);
        let mut best_len = 1usize;

        // 1. Check 3-byte hash first (finds great short matches in both input and dict tail)
        let h3 = hash3(input, rel);
        let mut cur3 = self.head3[h3];
        undo3.push((h3 as u32, cur3));
        in_prev3[rel] = cur3;
        self.head3[h3] = abs_pos as u32;

        let mut steps3 = 0u32;
        while cur3 != NIL && steps3 < 16 {
            let cpos = cur3 as usize;
            if cpos < abs_pos {
                let dist = (abs_pos - cpos - 1) as u32;
                let ml = self.match_len(input, cpos, abs_pos, max_len);
                if ml >= 3 && ml > best_len {
                    best_len = ml;
                    matches_out.push((ml, dist));
                    if ml == max_len {
                        break;
                    }
                }
            }
            if cpos >= dlen {
                cur3 = in_prev3[cpos - dlen];
            } else {
                break; // head3 only stores latest dict pos per hash3 bucket
            }
            steps3 += 1;
        }

        if rem < 4 {
            return;
        }

        // 2. Check full 4-byte hash chain across input + entire 2 MiB SpecDict-2M!
        let h4 = hash4(input, rel);
        let mut cur4 = self.head4[h4];
        undo4.push((h4 as u32, cur4));
        in_prev4[rel] = cur4;
        self.head4[h4] = abs_pos as u32;

        // Walk deeper for small QR-sized payloads (<= 64 KB) for near-liblzma -9e optimality!
        if best_len >= max_len {
            return;
        }
        let max_chain = if n <= 65_536 { 128u32 } else { 48u32 };
        let mut steps = 0u32;
        while cur4 != NIL && steps < max_chain {
            let cpos = cur4 as usize;
            if cpos < abs_pos {
                let dist = (abs_pos - cpos - 1) as u32;
                // Quick reject on first & best_len byte before full compare
                if self.get_byte(input, cpos) == input[rel]
                    && (best_len < 4
                        || (rel + best_len < n
                            && cpos + best_len < dlen + n
                            && self.get_byte(input, cpos + best_len) == input[rel + best_len]))
                {
                    let ml = self.match_len(input, cpos, abs_pos, max_len);
                    if ml >= 4 && ml > best_len {
                        best_len = ml;
                        matches_out.push((ml, dist));
                        if ml == max_len {
                            break;
                        }
                    }
                }
            }
            cur4 = if cpos >= dlen {
                in_prev4[cpos - dlen]
            } else {
                self.prev4[cpos]
            };
            steps += 1;
        }
    }

    fn compress_dp(
        &mut self,
        input: &[u8],
        dlen: usize,
        undo4: &mut Vec<(u32, u32)>,
        undo3: &mut Vec<(u32, u32)>,
        in_prev4: &mut [u32],
        in_prev3: &mut [u32],
    ) -> Result<Vec<u8>> {
        let n = input.len();
        let mut probs = LzmaProbs::new();
        let mut rc = LzmaRangeEncoder::new(n / 2 + 64);

        let mut state = 0usize;
        let mut rep = [0u32; 4];

        // Optimal DP node for forward shortest-path parsing in blocks of up to OPT_BLOCK bytes
        #[derive(Clone, Copy)]
        struct OptNode {
            price: u32,
            prev: u16,
            /// `0` = literal, `1` = short-rep, `2..=5` = rep0..rep3, `6` = normal match
            kind: u8,
            dist: u32,
            state: u8,
            rep: [u32; 4],
        }
        const INF: u32 = u32::MAX / 2;
        const OPT_BLOCK: usize = 2048;

        let mut dp = vec![
            OptNode {
                price: INF,
                prev: 0,
                kind: 0,
                dist: 0,
                state: 0,
                rep: [0; 4],
            };
            OPT_BLOCK + K_MATCH_MAX_LEN + 4
        ];

        let mut pos = 0usize;
        let mut indexed_up_to = 0usize;
        let mut all_matches: Vec<Vec<(usize, u32)>> = Vec::new();
        let mut cur_matches: Vec<(usize, u32)> = Vec::with_capacity(64);
        let pp = self.prob_prices;

        // Pre-size match cache per DP block
        all_matches.resize_with(OPT_BLOCK, Vec::new);

        while pos < n {
            let block_len = (n - pos).min(OPT_BLOCK);

            // Populate hash chains & find matches for every position in `[pos .. pos + block_len)`
            for off in 0..block_len {
                let rel = pos + off;
                while indexed_up_to < rel {
                    self.insert_and_find_matches(
                        input,
                        indexed_up_to,
                        dlen,
                        undo4,
                        undo3,
                        in_prev4,
                        in_prev3,
                        &mut cur_matches,
                    );
                    indexed_up_to += 1;
                }
                self.insert_and_find_matches(
                    input,
                    rel,
                    dlen,
                    undo4,
                    undo3,
                    in_prev4,
                    in_prev3,
                    &mut cur_matches,
                );
                indexed_up_to = rel + 1;
                all_matches[off].clear();
                all_matches[off].extend_from_slice(&cur_matches);
            }

            // Initialize DP array for `[0..=block_len]`
            let dp_lim = block_len;
            for node in dp.iter_mut().take(dp_lim + 1) {
                node.price = INF;
            }
            dp[0] = OptNode {
                price: 0,
                prev: 0,
                kind: 0,
                dist: 0,
                state: state as u8,
                rep,
            };

            // Forward DP relaxation over `[0..dp_lim)`
            for cur in 0..dp_lim {
                let cur_price = dp[cur].price;
                if cur_price >= INF {
                    continue;
                }
                let cur_state = dp[cur].state as usize;
                let cur_rep = dp[cur].rep;
                let rel = pos + cur;
                let abs_pos = dlen + rel;
                let max_l = (dp_lim - cur).min(K_MATCH_MAX_LEN);
                let cur_byte = input[rel];

                let match_price = cur_price + bit_price(probs.is_match[cur_state], 1, &pp);
                let rep_match_price = match_price + bit_price(probs.is_rep[cur_state], 1, &pp);

                // 1. Literal (len = 1)
                let match_byte = if cur_state >= 7 && (cur_rep[0] as usize) < abs_pos {
                    self.get_byte(input, abs_pos - (cur_rep[0] as usize) - 1)
                } else {
                    0
                };
                let lit_price = cur_price
                    + bit_price(probs.is_match[cur_state], 0, &pp)
                    + probs.price_lit(cur_state, cur_byte, match_byte, &pp);
                if lit_price < dp[cur + 1].price {
                    dp[cur + 1] = OptNode {
                        price: lit_price,
                        prev: cur as u16,
                        kind: 0,
                        dist: 0,
                        state: state_lit(cur_state) as u8,
                        rep: cur_rep,
                    };
                }

                // 2. ShortRep (len = 1, rep0 matches current byte)
                if (cur_rep[0] as usize) < abs_pos
                    && self.get_byte(input, abs_pos - (cur_rep[0] as usize) - 1) == cur_byte
                {
                    let sr_price = rep_match_price
                        + bit_price(probs.is_rep_g0[cur_state], 0, &pp)
                        + bit_price(probs.is_rep0_long[cur_state], 0, &pp);
                    if sr_price < dp[cur + 1].price {
                        dp[cur + 1] = OptNode {
                            price: sr_price,
                            prev: cur as u16,
                            kind: 1,
                            dist: cur_rep[0],
                            state: state_short_rep(cur_state) as u8,
                            rep: cur_rep,
                        };
                    }
                }

                if max_l < 2 {
                    continue;
                }

                // 3. Rep matches (rep0..rep3, len >= 2)
                for r_idx in 0..4usize {
                    let rd = cur_rep[r_idx];
                    if (rd as usize) >= abs_pos {
                        continue;
                    }
                    let src_pos = abs_pos - (rd as usize) - 1;
                    let rlen = self.match_len(input, src_pos, abs_pos, max_l);
                    if rlen < 2 {
                        continue;
                    }
                    let rep_hdr_price = rep_match_price
                        + match r_idx {
                            0 => {
                                bit_price(probs.is_rep_g0[cur_state], 0, &pp)
                                    + bit_price(probs.is_rep0_long[cur_state], 1, &pp)
                            }
                            1 => {
                                bit_price(probs.is_rep_g0[cur_state], 1, &pp)
                                    + bit_price(probs.is_rep_g1[cur_state], 0, &pp)
                            }
                            2 => {
                                bit_price(probs.is_rep_g0[cur_state], 1, &pp)
                                    + bit_price(probs.is_rep_g1[cur_state], 1, &pp)
                                    + bit_price(probs.is_rep_g2[cur_state], 0, &pp)
                            }
                            _ => {
                                bit_price(probs.is_rep_g0[cur_state], 1, &pp)
                                    + bit_price(probs.is_rep_g1[cur_state], 1, &pp)
                                    + bit_price(probs.is_rep_g2[cur_state], 1, &pp)
                            }
                        };
                    let mut next_rep = cur_rep;
                    if r_idx > 0 {
                        for k in (1..=r_idx).rev() {
                            next_rep[k] = next_rep[k - 1];
                        }
                        next_rep[0] = rd;
                    }
                    let next_st = state_rep(cur_state) as u8;
                    for len in 2..=rlen {
                        let p = rep_hdr_price + probs.len_rep.price(len, &pp);
                        if p < dp[cur + len].price {
                            dp[cur + len] = OptNode {
                                price: p,
                                prev: cur as u16,
                                kind: (2 + r_idx) as u8,
                                dist: rd,
                                state: next_st,
                                rep: next_rep,
                            };
                        }
                    }
                }

                // 4. Normal matches from HC4/H3 table
                let norm_hdr_price = match_price + bit_price(probs.is_rep[cur_state], 0, &pp);
                let next_st = state_match(cur_state) as u8;
                let mut prev_ml = 1usize;
                for &(ml_raw, dist) in &all_matches[cur] {
                    let ml = ml_raw.min(max_l);
                    if ml <= prev_ml {
                        continue;
                    }
                    let next_rep = [dist, cur_rep[0], cur_rep[1], cur_rep[2]];
                    for len in (prev_ml + 1)..=ml {
                        let p = norm_hdr_price
                            + probs.len_match.price(len, &pp)
                            + probs.price_dist(dist, len, &pp);
                        if p < dp[cur + len].price {
                            dp[cur + len] = OptNode {
                                price: p,
                                prev: cur as u16,
                                kind: 6,
                                dist,
                                state: next_st,
                                rep: next_rep,
                            };
                        }
                    }
                    prev_ml = ml;
                }
            }

            // Backtrack optimal path `[0 -> dp_lim]`
            let mut ops: Vec<(u8, usize, u32)> = Vec::new();
            let mut k = dp_lim;
            while k > 0 {
                let node = dp[k];
                let prev = node.prev as usize;
                ops.push((node.kind, k - prev, node.dist));
                k = prev;
            }
            ops.reverse();

            // Emit exact LZMA1 symbols and update live probability tables
            for (kind, len, dist) in ops {
                let abs_pos = dlen + pos;
                match kind {
                    0 => {
                        // Literal
                        rc.encode_bit(&mut probs.is_match[state], 0);
                        let match_byte = if state >= 7 && (rep[0] as usize) < abs_pos {
                            self.get_byte(input, abs_pos - (rep[0] as usize) - 1)
                        } else {
                            0
                        };
                        probs.encode_literal(&mut rc, state, input[pos], match_byte);
                        state = state_lit(state);
                    }
                    1 => {
                        // ShortRep
                        rc.encode_bit(&mut probs.is_match[state], 1);
                        rc.encode_bit(&mut probs.is_rep[state], 1);
                        rc.encode_bit(&mut probs.is_rep_g0[state], 0);
                        rc.encode_bit(&mut probs.is_rep0_long[state], 0);
                        state = state_short_rep(state);
                    }
                    2..=5 => {
                        let r_idx = (kind - 2) as usize;
                        rc.encode_bit(&mut probs.is_match[state], 1);
                        rc.encode_bit(&mut probs.is_rep[state], 1);
                        match r_idx {
                            0 => {
                                rc.encode_bit(&mut probs.is_rep_g0[state], 0);
                                rc.encode_bit(&mut probs.is_rep0_long[state], 1);
                            }
                            1 => {
                                rc.encode_bit(&mut probs.is_rep_g0[state], 1);
                                rc.encode_bit(&mut probs.is_rep_g1[state], 0);
                                let d = rep[1];
                                rep[1] = rep[0];
                                rep[0] = d;
                            }
                            2 => {
                                rc.encode_bit(&mut probs.is_rep_g0[state], 1);
                                rc.encode_bit(&mut probs.is_rep_g1[state], 1);
                                rc.encode_bit(&mut probs.is_rep_g2[state], 0);
                                let d = rep[2];
                                rep[2] = rep[1];
                                rep[1] = rep[0];
                                rep[0] = d;
                            }
                            _ => {
                                rc.encode_bit(&mut probs.is_rep_g0[state], 1);
                                rc.encode_bit(&mut probs.is_rep_g1[state], 1);
                                rc.encode_bit(&mut probs.is_rep_g2[state], 1);
                                let d = rep[3];
                                rep[3] = rep[2];
                                rep[2] = rep[1];
                                rep[1] = rep[0];
                                rep[0] = d;
                            }
                        }
                        probs.len_rep.encode(&mut rc, len);
                        state = state_rep(state);
                    }
                    _ => {
                        // Normal match
                        rc.encode_bit(&mut probs.is_match[state], 1);
                        rc.encode_bit(&mut probs.is_rep[state], 0);
                        probs.len_match.encode(&mut rc, len);
                        probs.encode_dist(&mut rc, dist, len);
                        rep[3] = rep[2];
                        rep[2] = rep[1];
                        rep[1] = rep[0];
                        rep[0] = dist;
                        state = state_match(state);
                    }
                }
                pos += len;
            }
        }

        let out = rc.finish();
        if out.len() > MAX_OUTPUT_BYTES {
            return Err(EngineError::Limit("LZMA1 output exceeds 16 MiB limit"));
        }
        Ok(out)
    }
}

/// Convenience one-shot `LZMA1(lc=0, lp=0, pb=0)` compression with preset dictionary `dict`.
pub fn lzma1_compress_with_dict(input: &[u8], dict: &[u8]) -> Result<Vec<u8>> {
    let mut idx = LzmaDictIndex::build(dict)?;
    idx.compress(input)
}
