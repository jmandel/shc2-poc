//! Common `1A` SMART Health Link (SHLink) compact binary codec & canonical JSON helper.
//!
//! Represents `{ url, key, exp?, flag?, label? }`:
//! - Strips `https://` prefix with a 1-bit flag (lossless for any scheme)
//! - Packs the 43-character unpadded base64url key into its exact 32 raw bytes
//! - Packs optional `exp` (UNIX epoch seconds), `flag` (`L`, `P`, `LP`, or arbitrary short ASCII), and `label`
//! - Emits canonical minified JSON `{"url":"...","key":"..."[,"exp":...][,"flag":"..."][,"label":"..."]}`

use crate::bits::{BitReader, BitWriter};
use crate::json::JsonReader;
use crate::mem::*;
use crate::strpool::{StrPoolReader, StrPoolWriter};

pub const MAX_SHL_URL_LEN: usize = 512;
pub const MAX_SHL_FLAG_LEN: usize = 16;
pub const MAX_SHL_LABEL_LEN: usize = 128;
pub const MAX_SHL_EXP: u64 = 9_007_199_254_740_991; // JS Number.MAX_SAFE_INTEGER (2^53 - 1)

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub struct ShlInput {
    pub present: bool,
    pub url: StrRef,
    pub key: [u8; 32],
    pub has_exp: bool,
    pub exp: u64,
    pub has_flag: bool,
    pub flag: StrRef,
    pub has_label: bool,
    pub label: StrRef,
}

const B64URL_ENC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

fn b64url_val(c: u8) -> Option<u8> {
    match c {
        b'A'..=b'Z' => Some(c - b'A'),
        b'a'..=b'z' => Some(c - b'a' + 26),
        b'0'..=b'9' => Some(c - b'0' + 52),
        b'-' => Some(62),
        b'_' => Some(63),
        _ => None,
    }
}

/// Strictly decode a 43-character unpadded base64url string into 32 raw bytes.
/// Enforces canonical zero trailing padding bits (bottom 2 bits of char 42 must be 0).
pub fn base64url_decode_32(s: &[u8]) -> R<[u8; 32]> {
    if s.len() != 43 {
        return Err(malformed("shlink.key must be 43 base64url chars (32 bytes)"));
    }
    let mut out = [0u8; 32];
    let mut oi = 0usize;
    let mut i = 0usize;
    while i < 40 {
        let a = b64url_val(at(s, i)).ok_or(malformed("invalid base64url in shlink.key"))? as u32;
        let b = b64url_val(at(s, i + 1)).ok_or(malformed("invalid base64url in shlink.key"))? as u32;
        let c = b64url_val(at(s, i + 2)).ok_or(malformed("invalid base64url in shlink.key"))? as u32;
        let d = b64url_val(at(s, i + 3)).ok_or(malformed("invalid base64url in shlink.key"))? as u32;
        let v = (a << 18) | (b << 12) | (c << 6) | d;
        put(&mut out, oi, ((v >> 16) & 0xff) as u8);
        put(&mut out, oi + 1, ((v >> 8) & 0xff) as u8);
        put(&mut out, oi + 2, (v & 0xff) as u8);
        oi += 3;
        i += 4;
    }
    // Final 3 base64url chars -> 2 bytes (18 bits -> 16 bits + 2 zero pad bits)
    let a = b64url_val(at(s, 40)).ok_or(malformed("invalid base64url in shlink.key"))? as u32;
    let b = b64url_val(at(s, 41)).ok_or(malformed("invalid base64url in shlink.key"))? as u32;
    let c = b64url_val(at(s, 42)).ok_or(malformed("invalid base64url in shlink.key"))? as u32;
    if (c & 0x03) != 0 {
        return Err(malformed("non-canonical trailing bits in shlink.key"));
    }
    let v = (a << 12) | (b << 6) | c;
    put(&mut out, 30, ((v >> 10) & 0xff) as u8);
    put(&mut out, 31, ((v >> 2) & 0xff) as u8);
    Ok(out)
}

/// Encode 32 raw bytes to a canonical 43-character unpadded base64url string.
pub fn base64url_encode_32(key: &[u8; 32]) -> [u8; 43] {
    let mut out = [0u8; 43];
    let mut oi = 0usize;
    let mut i = 0usize;
    while i < 30 {
        let v = ((at(key, i) as u32) << 16)
            | ((at(key, i + 1) as u32) << 8)
            | (at(key, i + 2) as u32);
        put(&mut out, oi, at(B64URL_ENC, ((v >> 18) & 0x3f) as usize));
        put(&mut out, oi + 1, at(B64URL_ENC, ((v >> 12) & 0x3f) as usize));
        put(&mut out, oi + 2, at(B64URL_ENC, ((v >> 6) & 0x3f) as usize));
        put(&mut out, oi + 3, at(B64URL_ENC, (v & 0x3f) as usize));
        oi += 4;
        i += 3;
    }
    let v = ((at(key, 30) as u32) << 8) | (at(key, 31) as u32);
    put(&mut out, 40, at(B64URL_ENC, ((v >> 10) & 0x3f) as usize));
    put(&mut out, 41, at(B64URL_ENC, ((v >> 4) & 0x3f) as usize));
    put(&mut out, 42, at(B64URL_ENC, ((v << 2) & 0x3f) as usize));
    out
}

/// Parse a `"shlink": { url, key, exp?, flag?, label? }` JSON object.
pub fn parse_shlink_json<M: Mem>(
    jr: &mut JsonReader,
    m: &mut M,
    pool: &mut Buf,
) -> R<ShlInput> {
    const SEEN_URL: u8 = 1 << 0;
    const SEEN_KEY: u8 = 1 << 1;
    const SEEN_EXP: u8 = 1 << 2;
    const SEEN_FLAG: u8 = 1 << 3;
    const SEEN_LABEL: u8 = 1 << 4;
    const SEEN_V: u8 = 1 << 5;

    let mut shl = ShlInput { present: true, ..ShlInput::default() };
    let mut seen: u8 = 0;

    jr.read_object(|r, key| {
        if key == b"url" {
            if (seen & SEEN_URL) != 0 {
                return Err(malformed("duplicate field in shlink object"));
            }
            seen |= SEEN_URL;
            let s = r.parse_str(m, pool, MAX_SHL_URL_LEN)?;
            if s.is_empty() {
                return Err(malformed("shlink.url must not be empty"));
            }
            shl.url = s;
        } else if key == b"key" {
            if (seen & SEEN_KEY) != 0 {
                return Err(malformed("duplicate field in shlink object"));
            }
            seen |= SEEN_KEY;
            let s = r.parse_str(m, pool, 64)?;
            shl.key = base64url_decode_32(pool.slice_ref(s))?;
        } else if key == b"exp" {
            if (seen & SEEN_EXP) != 0 {
                return Err(malformed("duplicate field in shlink object"));
            }
            seen |= SEEN_EXP;
            if !r.eat_null()? {
                let exp = r.parse_u64()?;
                if exp > MAX_SHL_EXP {
                    return Err(malformed("shlink.exp exceeds MAX_SAFE_INTEGER"));
                }
                shl.exp = exp;
                shl.has_exp = true;
            }
        } else if key == b"flag" {
            if (seen & SEEN_FLAG) != 0 {
                return Err(malformed("duplicate field in shlink object"));
            }
            seen |= SEEN_FLAG;
            if !r.eat_null()? {
                let s = r.parse_str(m, pool, MAX_SHL_FLAG_LEN)?;
                if s.is_empty() {
                    return Err(malformed("shlink.flag must not be empty"));
                }
                shl.flag = s;
                shl.has_flag = true;
            }
        } else if key == b"label" {
            if (seen & SEEN_LABEL) != 0 {
                return Err(malformed("duplicate field in shlink object"));
            }
            seen |= SEEN_LABEL;
            if !r.eat_null()? {
                let s = r.parse_str(m, pool, MAX_SHL_LABEL_LEN)?;
                if s.is_empty() {
                    return Err(malformed("shlink.label must not be empty"));
                }
                shl.label = s;
                shl.has_label = true;
            }
        } else if key == b"v" {
            if (seen & SEEN_V) != 0 {
                return Err(malformed("duplicate field in shlink object"));
            }
            seen |= SEEN_V;
            if !r.eat_null()? {
                let v = r.parse_u64()?;
                if v != 1 {
                    return Err(malformed("shlink.v must be 1"));
                }
            }
        } else {
            return Err(malformed("unknown field in shlink object"));
        }
        Ok(())
    })?;

    if (seen & SEEN_URL) == 0 {
        return Err(malformed("shlink.url is required"));
    }
    if (seen & SEEN_KEY) == 0 {
        return Err(malformed("shlink.key is required"));
    }
    Ok(shl)
}

/// Compactly bit-pack an `ShlInput` (`https://` elision + 32-byte raw key + optional fields).
pub fn encode_shlink(w: &mut BitWriter, pool: &Buf, shl: &ShlInput) -> R<()> {
    let url = pool.slice_ref(shl.url);
    if url.is_empty() || url.len() > MAX_SHL_URL_LEN {
        return Err(malformed("invalid shlink.url"));
    }
    if let Some(rest) = url.strip_prefix(b"https://") {
        w.write_bit(true)?;
        w.write_bytes(rest)?;
    } else {
        w.write_bit(false)?;
        w.write_bytes(url)?;
    }
    w.write_raw_bytes(&shl.key)?;
    w.write_bit(shl.has_exp)?;
    w.write_bit(shl.has_flag)?;
    w.write_bit(shl.has_label)?;
    if shl.has_exp {
        w.write_uleb(shl.exp)?;
    }
    if shl.has_flag {
        let fl = pool.slice_ref(shl.flag);
        match fl {
            b"L" => w.write_bits(0, 2)?,
            b"P" => w.write_bits(1, 2)?,
            b"LP" => w.write_bits(2, 2)?,
            _ => {
                w.write_bits(3, 2)?;
                w.write_bytes(fl)?;
            }
        }
    }
    if shl.has_label {
        w.write_bytes(pool.slice_ref(shl.label))?;
    }
    Ok(())
}

/// Decode an `ShlInput` from a `BitReader`.
pub fn decode_shlink<M: Mem>(r: &mut BitReader, m: &mut M, pool: &mut Buf) -> R<ShlInput> {
    let mut shl = ShlInput { present: true, ..ShlInput::default() };
    let https = r.read_bit()?;
    let url = if https {
        let rest = r.read_str(m, pool, MAX_SHL_URL_LEN - 8)?;
        if rest.is_empty() {
            return Err(malformed("empty https shlink.url"));
        }
        let off = pool.n as u32;
        pool.s(m, b"https://")?;
        // Copy rest bytes cleanly from pool (reserve first so slice stays valid)
        let rlen = rest.len as usize;
        pool.reserve(m, rlen)?;
        for i in 0..rlen {
            let b = at(pool.b, rest.off as usize + i);
            pool.byte(m, b)?;
        }
        StrRef { off, len: (8 + rlen) as u32 }
    } else {
        let raw = r.read_str(m, pool, MAX_SHL_URL_LEN)?;
        if raw.is_empty() {
            return Err(malformed("empty shlink.url"));
        }
        raw
    };
    shl.url = url;
    r.read_exact_bytes(&mut shl.key)?;
    shl.has_exp = r.read_bit()?;
    shl.has_flag = r.read_bit()?;
    shl.has_label = r.read_bit()?;
    if shl.has_exp {
        shl.exp = r.read_uleb()?;
    }
    if shl.has_flag {
        match r.read_bits(2)? {
            0 => shl.flag = pool.push_str(m, b"L")?,
            1 => shl.flag = pool.push_str(m, b"P")?,
            2 => shl.flag = pool.push_str(m, b"LP")?,
            _ => {
                let fl = r.read_str(m, pool, MAX_SHL_FLAG_LEN)?;
                if fl.is_empty() {
                    return Err(malformed("empty shlink.flag"));
                }
                shl.flag = fl;
            }
        }
    }
    if shl.has_label {
        let lb = r.read_str(m, pool, MAX_SHL_LABEL_LEN)?;
        if lb.is_empty() {
            return Err(malformed("empty shlink.label"));
        }
        shl.label = lb;
    }
    Ok(shl)
}

/// Compactly bit-pack an `ShlInput` while routing text fields (`url` body, custom `flag`, `label`)
/// into `str_pool`. Keeps `is_https`, raw 32-byte `key` (never pooled!), `exp`, and common `flag`
/// bits in the structured bit-stream.
pub fn encode_shlink_pooled(
    w: &mut BitWriter,
    text_buf: &Buf,
    shl: &ShlInput,
    str_pool: &mut StrPoolWriter,
) -> R<()> {
    let url = text_buf.slice_ref(shl.url);
    if url.is_empty() || url.len() > MAX_SHL_URL_LEN {
        return Err(malformed("invalid shlink.url"));
    }
    if let Some(rest) = url.strip_prefix(b"https://") {
        if rest.is_empty() {
            return Err(malformed("empty https shlink.url"));
        }
        w.write_bit(true)?;
        str_pool.push(rest)?;
    } else {
        w.write_bit(false)?;
        str_pool.push(url)?;
    }
    w.write_raw_bytes(&shl.key)?;
    w.write_bit(shl.has_exp)?;
    w.write_bit(shl.has_flag)?;
    w.write_bit(shl.has_label)?;
    if shl.has_exp {
        w.write_uleb(shl.exp)?;
    }
    if shl.has_flag {
        let fl = text_buf.slice_ref(shl.flag);
        match fl {
            b"L" => w.write_bits(0, 2)?,
            b"P" => w.write_bits(1, 2)?,
            b"LP" => w.write_bits(2, 2)?,
            _ => {
                if fl.is_empty() || fl.len() > MAX_SHL_FLAG_LEN {
                    return Err(malformed("invalid shlink.flag"));
                }
                w.write_bits(3, 2)?;
                str_pool.push(fl)?;
            }
        }
    }
    if shl.has_label {
        let lb = text_buf.slice_ref(shl.label);
        if lb.is_empty() || lb.len() > MAX_SHL_LABEL_LEN {
            return Err(malformed("invalid shlink.label"));
        }
        str_pool.push(lb)?;
    }
    Ok(())
}

/// Decode an `ShlInput` written by [`encode_shlink_pooled`], pulling `url` body,
/// custom `flag`, and `label` from `str_pool`.
pub fn decode_shlink_pooled<M: Mem>(
    r: &mut BitReader,
    m: &mut M,
    text_buf: &mut Buf,
    str_pool: &mut StrPoolReader,
) -> R<ShlInput> {
    let mut shl = ShlInput { present: true, ..ShlInput::default() };
    let https = r.read_bit()?;
    let url = if https {
        let rest = str_pool.next_with_max(MAX_SHL_URL_LEN - 8)?;
        if rest.is_empty() {
            return Err(malformed("empty https shlink.url"));
        }
        let off = text_buf.n as u32;
        text_buf.s(m, b"https://")?;
        text_buf.s(m, rest)?;
        StrRef { off, len: (8 + rest.len()) as u32 }
    } else {
        let raw = str_pool.next_with_max(MAX_SHL_URL_LEN)?;
        if raw.is_empty() {
            return Err(malformed("empty shlink.url"));
        }
        text_buf.push_str(m, raw)?
    };
    shl.url = url;
    r.read_exact_bytes(&mut shl.key)?;
    shl.has_exp = r.read_bit()?;
    shl.has_flag = r.read_bit()?;
    shl.has_label = r.read_bit()?;
    if shl.has_exp {
        shl.exp = r.read_uleb()?;
    }
    if shl.has_flag {
        match r.read_bits(2)? {
            0 => shl.flag = text_buf.push_str(m, b"L")?,
            1 => shl.flag = text_buf.push_str(m, b"P")?,
            2 => shl.flag = text_buf.push_str(m, b"LP")?,
            _ => {
                let fl = str_pool.next_ref(m, text_buf, MAX_SHL_FLAG_LEN)?;
                if fl.is_empty() {
                    return Err(malformed("empty shlink.flag"));
                }
                shl.flag = fl;
            }
        }
    }
    if shl.has_label {
        let lb = str_pool.next_ref(m, text_buf, MAX_SHL_LABEL_LEN)?;
        if lb.is_empty() {
            return Err(malformed("empty shlink.label"));
        }
        shl.label = lb;
    }
    Ok(shl)
}

/// Emit canonical minified JSON for `shlink`: `{"url":"...","key":"..."[,"exp":...][,"flag":"..."][,"label":"..."]}`.
pub fn emit_shlink_json<M: Mem>(m: &mut M, out: &mut Buf, pool: &Buf, shl: &ShlInput) {
    out.ws(m, b"{\"url\":");
    out.wjstr(m, pool.slice_ref(shl.url));
    out.ws(m, b",\"key\":\"");
    let b64 = base64url_encode_32(&shl.key);
    out.ws(m, &b64);
    out.wb(m, b'"');
    if shl.has_exp {
        out.ws(m, b",\"exp\":");
        out.wu(m, shl.exp);
    }
    if shl.has_flag {
        out.ws(m, b",\"flag\":");
        out.wjstr(m, pool.slice_ref(shl.flag));
    }
    if shl.has_label {
        out.ws(m, b",\"label\":");
        out.wjstr(m, pool.slice_ref(shl.label));
    }
    out.wb(m, b'}');
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::boxed::Box;
    use std::vec;

    struct SafeTestMem {
        used: usize,
    }

    impl Mem for SafeTestMem {
        fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
            let slice = Box::leak(vec![T::default(); n].into_boxed_slice());
            self.used += n * core::mem::size_of::<T>();
            Some(slice)
        }
        fn used(&self) -> usize {
            self.used
        }
    }

    #[test]
    fn parse_shlink_accepts_v_1_and_null_and_rejects_other_v() {
        let key = "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA";

        // v: 1 is accepted
        let json_v1 = std::format!(
            r#"{{"url":"https://shl.example.org/m/1","key":"{}","v":1,"flag":"L"}}"#,
            key
        );
        let mut mem = SafeTestMem { used: 0 };
        let mut pool = Buf::new(&mut mem, 256).unwrap();
        let mut jr = JsonReader::new(json_v1.as_bytes());
        let parsed = parse_shlink_json(&mut jr, &mut mem, &mut pool).expect("v: 1 should parse");
        assert!(parsed.present);
        assert_eq!(pool.slice_ref(parsed.url), b"https://shl.example.org/m/1");
        assert_eq!(pool.slice_ref(parsed.flag), b"L");

        // v: null is accepted
        let json_null = std::format!(
            r#"{{"url":"https://shl.example.org/m/2","key":"{}","v":null}}"#,
            key
        );
        let mut jr2 = JsonReader::new(json_null.as_bytes());
        let parsed2 = parse_shlink_json(&mut jr2, &mut mem, &mut pool).expect("v: null should parse");
        assert!(parsed2.present);
        assert_eq!(pool.slice_ref(parsed2.url), b"https://shl.example.org/m/2");

        // v: 2 is rejected
        let json_v2 = std::format!(
            r#"{{"url":"https://shl.example.org/m/3","key":"{}","v":2}}"#,
            key
        );
        let mut jr3 = JsonReader::new(json_v2.as_bytes());
        let err = parse_shlink_json(&mut jr3, &mut mem, &mut pool).err().expect("v: 2 should fail");
        assert_eq!(err.st, St::Malformed);
        assert_eq!(err.msg, "shlink.v must be 1");

        // v: 0 is rejected
        let json_v0 = std::format!(
            r#"{{"url":"https://shl.example.org/m/4","key":"{}","v":0}}"#,
            key
        );
        let mut jr4 = JsonReader::new(json_v0.as_bytes());
        let err0 = parse_shlink_json(&mut jr4, &mut mem, &mut pool).err().expect("v: 0 should fail");
        assert_eq!(err0.st, St::Malformed);
    }

    #[test]
    fn parse_shlink_rejects_duplicate_keys_and_oversized_exp() {
        let key = "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA";
        let mut mem = SafeTestMem { used: 0 };
        let mut pool = Buf::new(&mut mem, 512).unwrap();

        let dup_cases = [
            std::format!(r#"{{"url":"https://a.example/1","url":"https://a.example/2","key":"{}"}}"#, key),
            std::format!(r#"{{"url":"https://a.example/1","key":"{}","key":"{}"}}"#, key, key),
            std::format!(r#"{{"url":"https://a.example/1","key":"{}","exp":10,"exp":20}}"#, key),
            std::format!(r#"{{"url":"https://a.example/1","key":"{}","exp":null,"exp":20}}"#, key),
            std::format!(r#"{{"url":"https://a.example/1","key":"{}","flag":"L","flag":"P"}}"#, key),
            std::format!(r#"{{"url":"https://a.example/1","key":"{}","label":"A","label":"B"}}"#, key),
            std::format!(r#"{{"url":"https://a.example/1","key":"{}","v":1,"v":1}}"#, key),
        ];
        for case in &dup_cases {
            let mut jr = JsonReader::new(case.as_bytes());
            let err = parse_shlink_json(&mut jr, &mut mem, &mut pool)
                .err()
                .expect("duplicate key should fail");
            assert_eq!(err.st, St::Malformed);
            assert_eq!(err.msg, "duplicate field in shlink object");
        }

        // exp == MAX_SHL_EXP (2^53 - 1) is accepted
        let ok_exp = std::format!(
            r#"{{"url":"https://a.example/1","key":"{}","exp":{}}}"#,
            key, MAX_SHL_EXP
        );
        let mut jr_ok = JsonReader::new(ok_exp.as_bytes());
        let parsed = parse_shlink_json(&mut jr_ok, &mut mem, &mut pool).expect("MAX_SAFE_INT exp should parse");
        assert!(parsed.has_exp);
        assert_eq!(parsed.exp, MAX_SHL_EXP);

        // exp == MAX_SHL_EXP + 1 is rejected
        let bad_exp = std::format!(
            r#"{{"url":"https://a.example/1","key":"{}","exp":{}}}"#,
            key,
            MAX_SHL_EXP + 1
        );
        let mut jr_bad = JsonReader::new(bad_exp.as_bytes());
        let err = parse_shlink_json(&mut jr_bad, &mut mem, &mut pool)
            .err()
            .expect("oversized exp should fail");
        assert_eq!(err.st, St::Malformed);
        assert_eq!(err.msg, "shlink.exp exceeds MAX_SAFE_INTEGER");
    }
}
