//! Zero-panic canonical MSB-first `BitWriter` / `BitReader`, ULEB128 varints, and zigzag encoding.

use crate::mem::*;

pub const MAX_CARD_BYTES: usize = 4096;

#[inline(always)]
pub const fn zigzag_encode(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}

#[inline(always)]
pub const fn zigzag_decode(v: u64) -> i64 {
    ((v >> 1) as i64) ^ (-((v & 1) as i64))
}

/// Decode a canonical ULEB128 varint from a byte slice, advancing `*pos`.
pub fn read_uleb_slice(data: &[u8], pos: &mut usize) -> Option<u64> {
    let mut v = 0u64;
    let mut shift = 0u32;
    for _ in 0..10 {
        let &b = data.get(*pos)?;
        *pos += 1;
        if shift == 63 && (b & 0xfe) != 0 {
            return None;
        }
        v |= ((b & 0x7f) as u64) << shift;
        if (b & 0x80) == 0 {
            if shift > 0 && b == 0 {
                return None;
            }
            return Some(v);
        }
        shift += 7;
    }
    None
}

pub struct BitWriter {
    pub buf: &'static mut [u8],
    pub byte_pos: usize,
    pub bit_pos: u8, // 0..8 bits written in current byte (MSB-first)
}

impl BitWriter {
    pub fn new<M: Mem>(m: &mut M, cap: usize) -> R<Self> {
        Ok(Self { buf: alloc(m, cap)?, byte_pos: 0, bit_pos: 0 })
    }

    #[inline]
    pub fn write_bit(&mut self, bit: bool) -> R<()> {
        if self.byte_pos >= self.buf.len() {
            return Err(limit("encoded card exceeds capacity"));
        }
        if bit {
            let cur = at(self.buf, self.byte_pos);
            put(self.buf, self.byte_pos, cur | (1u8 << (7 - self.bit_pos)));
        }
        self.bit_pos += 1;
        if self.bit_pos == 8 {
            self.bit_pos = 0;
            self.byte_pos += 1;
        }
        Ok(())
    }

    #[inline(never)]
    pub fn write_bits(&mut self, val: u64, nbits: u8) -> R<()> {
        let mut i = nbits;
        while i > 0 {
            i -= 1;
            self.write_bit(((val >> i) & 1) != 0)?;
        }
        Ok(())
    }

    pub fn write_uleb(&mut self, mut v: u64) -> R<()> {
        loop {
            let mut b = (v & 0x7f) as u64;
            v >>= 7;
            if v != 0 {
                b |= 0x80;
            }
            self.write_bits(b, 8)?;
            if v == 0 {
                break;
            }
        }
        Ok(())
    }

    pub fn write_zigzag(&mut self, v: i64) -> R<()> {
        self.write_uleb(zigzag_encode(v))
    }

    pub fn write_small_len(&mut self, len: usize) -> R<()> {
        if len < 31 {
            self.write_bits(len as u64, 5)
        } else {
            self.write_bits(31, 5)?;
            self.write_uleb((len - 31) as u64)
        }
    }

    pub fn write_raw_bytes(&mut self, xs: &[u8]) -> R<()> {
        for &b in xs {
            self.write_bits(b as u64, 8)?;
        }
        Ok(())
    }

    pub fn write_bytes(&mut self, xs: &[u8]) -> R<()> {
        self.write_small_len(xs.len())?;
        self.write_raw_bytes(xs)
    }

    pub fn finish(self) -> &'static [u8] {
        let total = if self.bit_pos == 0 {
            self.byte_pos
        } else {
            self.byte_pos + 1
        };
        self.buf.get(..total).unwrap_or(&[])
    }
}

pub struct BitReader<'a> {
    pub data: &'a [u8],
    pub byte_pos: usize,
    pub bit_pos: u8,
}

impl<'a> BitReader<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Self { data, byte_pos: 0, bit_pos: 0 }
    }

    #[inline]
    pub fn read_bit(&mut self) -> R<bool> {
        let b = match self.data.get(self.byte_pos) {
            Some(&x) => x,
            None => return Err(malformed("unexpected end of card")),
        };
        let bit = ((b >> (7 - self.bit_pos)) & 1) != 0;
        self.bit_pos += 1;
        if self.bit_pos == 8 {
            self.bit_pos = 0;
            self.byte_pos += 1;
        }
        Ok(bit)
    }

    #[inline(never)]
    pub fn read_bits(&mut self, nbits: u8) -> R<u64> {
        let mut v = 0u64;
        for _ in 0..nbits {
            v = (v << 1) | (self.read_bit()? as u64);
        }
        Ok(v)
    }

    pub fn read_uleb(&mut self) -> R<u64> {
        let mut v = 0u64;
        let mut shift = 0u32;
        for _ in 0..10 {
            let b = self.read_bits(8)? as u8;
            if shift == 63 && (b & 0xfe) != 0 {
                return Err(malformed("varint overflow"));
            }
            v |= ((b & 0x7f) as u64) << shift;
            if (b & 0x80) == 0 {
                if shift > 0 && b == 0 {
                    return Err(malformed("non-canonical varint"));
                }
                return Ok(v);
            }
            shift += 7;
        }
        Err(malformed("varint too long"))
    }

    pub fn read_zigzag(&mut self) -> R<i64> {
        Ok(zigzag_decode(self.read_uleb()?))
    }

    pub fn read_small_len(&mut self, max_len: usize) -> R<usize> {
        let low = self.read_bits(5)? as usize;
        let len = if low < 31 {
            low
        } else {
            let extra = self.read_uleb()?;
            if extra > max_len as u64 {
                return Err(limit("string/array too long"));
            }
            31usize.saturating_add(extra as usize)
        };
        if len > max_len {
            return Err(limit("string/array exceeds limit"));
        }
        Ok(len)
    }

    pub fn read_exact_bytes(&mut self, dst: &mut [u8]) -> R<()> {
        for slot in dst.iter_mut() {
            *slot = self.read_bits(8)? as u8;
        }
        Ok(())
    }

    pub fn read_str<M: Mem>(&mut self, m: &mut M, pool: &mut Buf, max_len: usize) -> R<StrRef> {
        let len = self.read_small_len(max_len)?;
        let off = pool.n as u32;
        pool.reserve(m, len)?;
        for _ in 0..len {
            let b = self.read_bits(8)? as u8;
            pool.byte(m, b)?;
        }
        let s = pool.slice_ref(StrRef { off, len: len as u32 });
        if !is_valid_utf8(s) {
            return Err(malformed("invalid UTF-8 string"));
        }
        Ok(StrRef { off, len: len as u32 })
    }

    pub fn finish(&mut self) -> R<()> {
        if self.bit_pos != 0 {
            let rem = 8 - self.bit_pos;
            let pad = self.read_bits(rem)?;
            if pad != 0 {
                return Err(malformed("non-zero trailing padding bits"));
            }
        }
        if self.byte_pos != self.data.len() {
            return Err(malformed("trailing bytes after payload"));
        }
        Ok(())
    }
}
