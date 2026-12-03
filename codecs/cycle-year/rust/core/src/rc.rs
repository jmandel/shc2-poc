//! Binary range coder (the LZMA range coder without its constant leading zero
//! byte) with 16-bit probabilities, and a minimal, exactly specified
//! termination. See FORMAT.md section 2.

use crate::util::*;

/// Probabilities are P(bit = 0) in units of 1/65536, in 1..=65535.
pub const ONE: u32 = 1 << 16;
const TOP: u32 = 1 << 24;

/// Maximum card length the ABI allows.
pub const MAX_CARD: usize = 4096;

pub struct Enc {
    low: u64,
    range: u32,
    cache: u8,
    cache_size: u64,
    first: bool,
    pub out: &'static mut [u8],
    pub n: usize,
    /// index of the last non-zero byte written + 1 (the final length is at least this)
    pub nz: usize,
    pub over: bool,
}

impl Enc {
    pub fn new(out: &'static mut [u8]) -> Enc {
        Enc { low: 0, range: 0xFFFF_FFFF, cache: 0, cache_size: 1, first: true, out, n: 0, nz: 0, over: false }
    }
    fn put(&mut self, b: u8) {
        if self.first {
            // the first byte of an LZMA stream is always 0: not transmitted
            self.first = false;
            return;
        }
        match self.out.get_mut(self.n) {
            Some(x) => *x = b,
            None => self.over = true,
        }
        self.n += 1;
        if b != 0 {
            self.nz = self.n;
        }
    }
    fn shift_low(&mut self) {
        if (self.low as u32) < 0xFF00_0000 || (self.low >> 32) != 0 {
            let carry = (self.low >> 32) as u8;
            let mut temp = self.cache;
            loop {
                self.put(temp.wrapping_add(carry));
                temp = 0xFF;
                self.cache_size -= 1;
                if self.cache_size == 0 {
                    break;
                }
            }
            self.cache = ((self.low >> 24) & 0xFF) as u8;
        }
        self.cache_size += 1;
        self.low = (self.low & 0x00FF_FFFF) << 8;
    }
    #[inline]
    pub fn bit(&mut self, p0: u32, bit: bool) {
        let bound = (self.range >> 16).wrapping_mul(p0);
        if !bit {
            self.range = bound;
        } else {
            self.low = self.low.wrapping_add(bound as u64);
            self.range = self.range.wrapping_sub(bound);
        }
        while self.range < TOP {
            self.range <<= 8;
            self.shift_low();
        }
    }
    /// Terminates the stream: picks the value in [low, low + range) with the most
    /// trailing zero bytes, flushes, and drops trailing zero bytes (a decoder reads
    /// zeros past the end). Returns the card length.
    pub fn finish(&mut self) -> usize {
        let hi = self.low.wrapping_add(self.range as u64);
        for j in (1..=4u32).rev() {
            let m = (1u64 << (8 * j)) - 1;
            let x = self.low.wrapping_add(m) & !m;
            if x < hi {
                self.low = x;
                break;
            }
        }
        for _ in 0..5 {
            self.shift_low();
        }
        self.nz
    }
}

pub struct Dec<'a> {
    code: u32,
    range: u32,
    inp: &'a [u8],
    pos: usize,
}
impl<'a> Dec<'a> {
    pub fn new(inp: &'a [u8]) -> R<Dec<'a>> {
        let mut d = Dec { code: 0, range: 0xFFFF_FFFF, inp, pos: 0 };
        for _ in 0..4 {
            d.code = (d.code << 8) | d.next() as u32;
        }
        if d.code == 0xFFFF_FFFF {
            return Err(malformed("not a cycle-year card (bad range-coder start)"));
        }
        Ok(d)
    }
    fn next(&mut self) -> u8 {
        let b = at(self.inp, self.pos);
        self.pos += 1;
        b
    }
    #[inline]
    pub fn bit(&mut self, p0: u32) -> bool {
        let bound = (self.range >> 16).wrapping_mul(p0);
        let bit = if self.code < bound {
            self.range = bound;
            false
        } else {
            self.code = self.code.wrapping_sub(bound);
            self.range = self.range.wrapping_sub(bound);
            true
        };
        while self.range < TOP {
            self.range <<= 8;
            self.code = (self.code << 8) | self.next() as u32;
        }
        bit
    }
}

/// Length of the card the recorded decisions give in the other mode: the mode
/// decision flipped to `plain`, every non-exact decision at probability 1/2 when plain.
pub fn replay_len(rec: &[u32], plain: bool) -> usize {
    let mut e = Enc::new(&mut []);
    for (i, &r) in rec.iter().enumerate() {
        let bit = if i == 0 { plain } else { (r >> 16) & 1 == 1 };
        let p = if i == 0 || (plain && (r >> 17) & 1 == 0) { 32768 } else { r & 0xFFFF };
        e.bit(p.clamp(1, ONE - 1), bit);
    }
    e.finish()
}

/// 256 * -log2(p / 65536), rounded, for p in 1..=65535 (trace costs only).
pub fn cost256(p: u32) -> u32 {
    let p = p.clamp(1, ONE - 1);
    // log2(p) in 1/256 units, integer only
    let ip = 31 - p.leading_zeros(); // floor(log2 p)
    let mut m: u64 = (p as u64) << (16 - ip.min(16)); // in [2^16, 2^17)
    let mut frac: u32 = 0;
    for _ in 0..8 {
        m = (m * m) >> 16;
        frac <<= 1;
        if m >= 1 << 17 {
            m >>= 1;
            frac |= 1;
        }
    }
    let log256 = ip * 256 + frac;
    16 * 256 - log256
}
