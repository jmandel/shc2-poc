//! Strict zero-float JSON reader and reusable FHIR JSON emitters.

use crate::date::{write_compact_date, CompactDate};
use crate::mem::*;

pub const MAX_JSON_DEPTH: usize = 32;

/// Strict zero-float streaming JSON reader (no floats, no panics, bounded recursion).
pub struct JsonReader<'a> {
    pub s: &'a [u8],
    pub p: usize,
    depth: usize,
}

impl<'a> JsonReader<'a> {
    pub fn new(s: &'a [u8]) -> Self {
        Self { s, p: 0, depth: 0 }
    }

    pub fn skip_ws(&mut self) {
        while let Some(&c) = self.s.get(self.p) {
            if c == b' ' || c == b'\t' || c == b'\n' || c == b'\r' {
                self.p += 1;
            } else {
                break;
            }
        }
    }

    pub fn peek(&mut self) -> Option<u8> {
        self.skip_ws();
        self.s.get(self.p).copied()
    }

    pub fn expect(&mut self, c: u8) -> R<()> {
        self.skip_ws();
        match self.s.get(self.p) {
            Some(&x) if x == c => {
                self.p += 1;
                Ok(())
            }
            _ => Err(malformed("unexpected JSON token")),
        }
    }

    pub fn ensure_eof(&mut self) -> R<()> {
        self.skip_ws();
        if self.p != self.s.len() {
            return Err(malformed("trailing characters after JSON"));
        }
        Ok(())
    }

    pub fn eat_null(&mut self) -> R<bool> {
        self.skip_ws();
        if self.s.get(self.p..self.p + 4) == Some(b"null") {
            self.p += 4;
            Ok(true)
        } else {
            Ok(false)
        }
    }

    pub fn parse_bool(&mut self) -> R<bool> {
        self.skip_ws();
        if self.s.get(self.p..self.p + 4) == Some(b"true") {
            self.p += 4;
            Ok(true)
        } else if self.s.get(self.p..self.p + 5) == Some(b"false") {
            self.p += 5;
            Ok(false)
        } else {
            Err(malformed("expected JSON boolean"))
        }
    }

    fn hex4(&mut self) -> R<u32> {
        let mut v = 0u32;
        for _ in 0..4 {
            let c = *self.s.get(self.p).ok_or(malformed("unterminated \\u escape"))?;
            self.p += 1;
            let d = match c {
                b'0'..=b'9' => (c - b'0') as u32,
                b'a'..=b'f' => (c - b'a' + 10) as u32,
                b'A'..=b'F' => (c - b'A' + 10) as u32,
                _ => return Err(malformed("invalid hex in \\u escape")),
            };
            v = (v << 4) | d;
        }
        Ok(v)
    }

    fn push_utf8<M: Mem>(m: &mut M, out: &mut Buf, cp: u32) -> R<()> {
        let ch = char::from_u32(cp).ok_or(malformed("invalid Unicode scalar"))?;
        let mut tmp = [0u8; 4];
        let enc = ch.encode_utf8(&mut tmp);
        out.s(m, enc.as_bytes())
    }

    /// Parse a JSON string into `pool`, enforcing `max_len` bytes of decoded UTF-8.
    pub fn parse_str<M: Mem>(&mut self, m: &mut M, pool: &mut Buf, max_len: usize) -> R<StrRef> {
        self.expect(b'"')?;
        let off = pool.n as u32;
        let mut decoded = 0usize;
        loop {
            let c = *self.s.get(self.p).ok_or(malformed("unterminated JSON string"))?;
            self.p += 1;
            if c == b'"' {
                break;
            }
            if c < 0x20 {
                return Err(malformed("unescaped control character in JSON string"));
            }
            if c == b'\\' {
                let esc = *self.s.get(self.p).ok_or(malformed("unterminated escape"))?;
                self.p += 1;
                match esc {
                    b'"' => {
                        decoded += 1;
                        if decoded > max_len {
                            return Err(limit("string exceeds limit"));
                        }
                        pool.byte(m, b'"')?;
                    }
                    b'\\' => {
                        decoded += 1;
                        if decoded > max_len {
                            return Err(limit("string exceeds limit"));
                        }
                        pool.byte(m, b'\\')?;
                    }
                    b'/' => {
                        decoded += 1;
                        if decoded > max_len {
                            return Err(limit("string exceeds limit"));
                        }
                        pool.byte(m, b'/')?;
                    }
                    b'b' => {
                        decoded += 1;
                        if decoded > max_len {
                            return Err(limit("string exceeds limit"));
                        }
                        pool.byte(m, 0x08)?;
                    }
                    b'f' => {
                        decoded += 1;
                        if decoded > max_len {
                            return Err(limit("string exceeds limit"));
                        }
                        pool.byte(m, 0x0c)?;
                    }
                    b'n' => {
                        decoded += 1;
                        if decoded > max_len {
                            return Err(limit("string exceeds limit"));
                        }
                        pool.byte(m, b'\n')?;
                    }
                    b'r' => {
                        decoded += 1;
                        if decoded > max_len {
                            return Err(limit("string exceeds limit"));
                        }
                        pool.byte(m, b'\r')?;
                    }
                    b't' => {
                        decoded += 1;
                        if decoded > max_len {
                            return Err(limit("string exceeds limit"));
                        }
                        pool.byte(m, b'\t')?;
                    }
                    b'u' => {
                        let u1 = self.hex4()?;
                        let cp = if (0xD800..=0xDBFF).contains(&u1) {
                            if self.s.get(self.p..self.p + 2) != Some(b"\\u") {
                                return Err(malformed("unpaired high surrogate"));
                            }
                            self.p += 2;
                            let u2 = self.hex4()?;
                            if !(0xDC00..=0xDFFF).contains(&u2) {
                                return Err(malformed("invalid low surrogate"));
                            }
                            0x10000 + (((u1 - 0xD800) << 10) | (u2 - 0xDC00))
                        } else if (0xDC00..=0xDFFF).contains(&u1) {
                            return Err(malformed("unexpected low surrogate"));
                        } else {
                            u1
                        };
                        let before = pool.n;
                        Self::push_utf8(m, pool, cp)?;
                        decoded += pool.n - before;
                        if decoded > max_len {
                            return Err(limit("string exceeds limit"));
                        }
                    }
                    _ => return Err(malformed("invalid JSON escape")),
                }
            } else {
                decoded += 1;
                if decoded > max_len {
                    return Err(limit("string exceeds limit"));
                }
                pool.byte(m, c)?;
            }
        }
        let r = StrRef { off, len: decoded as u32 };
        if !is_valid_utf8(pool.slice_ref(r)) {
            return Err(malformed("invalid UTF-8 in JSON string"));
        }
        Ok(r)
    }

    /// Parse a short ASCII/UTF-8 key into a fixed stack buffer (zero arena allocation).
    pub fn parse_key<'b>(&mut self, dst: &'b mut [u8]) -> R<&'b [u8]> {
        self.expect(b'"')?;
        let mut n = 0usize;
        loop {
            let c = *self.s.get(self.p).ok_or(malformed("unterminated JSON key"))?;
            self.p += 1;
            if c == b'"' {
                break;
            }
            if c < 0x20 || c == b'\\' {
                return Err(malformed("escaped or control char in JSON key"));
            }
            if n >= dst.len() {
                return Err(malformed("JSON key too long"));
            }
            put(dst, n, c);
            n += 1;
        }
        Ok(dst.get(..n).unwrap_or(&[]))
    }

    /// Parse an unsigned 64-bit integer (no fraction, no exponent, no leading zeros).
    pub fn parse_u64(&mut self) -> R<u64> {
        self.skip_ws();
        let first = *self.s.get(self.p).ok_or(malformed("expected integer"))?;
        if !first.is_ascii_digit() {
            return Err(malformed("expected unsigned integer"));
        }
        self.p += 1;
        let mut v = (first - b'0') as u64;
        if first == b'0' {
            if let Some(&next) = self.s.get(self.p) {
                if next.is_ascii_digit() || next == b'.' || next == b'e' || next == b'E' {
                    return Err(malformed("expected canonical integer"));
                }
            }
            return Ok(0);
        }
        while let Some(&c) = self.s.get(self.p) {
            if c.is_ascii_digit() {
                v = v
                    .checked_mul(10)
                    .and_then(|x| x.checked_add((c - b'0') as u64))
                    .ok_or(malformed("integer overflow"))?;
                self.p += 1;
            } else if c == b'.' || c == b'e' || c == b'E' {
                return Err(malformed("expected integer, got decimal/exponent"));
            } else {
                break;
            }
        }
        Ok(v)
    }

    /// Parse an exact finite decimal number (zero floating-point arithmetic!).
    pub fn parse_decimal(&mut self) -> R<Decimal> {
        self.skip_ws();
        let mut neg = false;
        if self.s.get(self.p) == Some(&b'-') {
            neg = true;
            self.p += 1;
        }
        let first = *self.s.get(self.p).ok_or(malformed("expected JSON number"))?;
        if !first.is_ascii_digit() {
            return Err(malformed("invalid JSON number"));
        }
        let mut mantissa = 0u64;
        let mut digits = 0u8;
        if first == b'0' {
            self.p += 1;
            if let Some(&c) = self.s.get(self.p) {
                if c.is_ascii_digit() {
                    return Err(malformed("leading zero in JSON number"));
                }
            }
        } else {
            while let Some(&c) = self.s.get(self.p) {
                if !c.is_ascii_digit() {
                    break;
                }
                digits = digits.saturating_add(1);
                if digits > 18 {
                    return Err(malformed("number precision exceeds 18 digits"));
                }
                mantissa = mantissa
                    .checked_mul(10)
                    .and_then(|x| x.checked_add((c - b'0') as u64))
                    .ok_or(malformed("number overflow"))?;
                self.p += 1;
            }
        }

        let mut scale: i32 = 0;
        if self.s.get(self.p) == Some(&b'.') {
            self.p += 1;
            let mut frac_digits = 0u8;
            while let Some(&c) = self.s.get(self.p) {
                if !c.is_ascii_digit() {
                    break;
                }
                frac_digits = frac_digits.saturating_add(1);
                if mantissa != 0 || c != b'0' {
                    digits = digits.saturating_add(1);
                    if digits > 18 {
                        return Err(malformed("number precision exceeds 18 digits"));
                    }
                    mantissa = mantissa
                        .checked_mul(10)
                        .and_then(|x| x.checked_add((c - b'0') as u64))
                        .ok_or(malformed("number overflow"))?;
                }
                scale += 1;
                self.p += 1;
            }
            if frac_digits == 0 {
                return Err(malformed("trailing decimal point"));
            }
        }

        if matches!(self.s.get(self.p), Some(&b'e') | Some(&b'E')) {
            self.p += 1;
            let mut exp_neg = false;
            if self.s.get(self.p) == Some(&b'-') {
                exp_neg = true;
                self.p += 1;
            } else if self.s.get(self.p) == Some(&b'+') {
                self.p += 1;
            }
            let mut exp: i32 = 0;
            let mut exp_digits = 0u8;
            while let Some(&c) = self.s.get(self.p) {
                if !c.is_ascii_digit() {
                    break;
                }
                exp_digits = exp_digits.saturating_add(1);
                exp = exp.saturating_mul(10).saturating_add((c - b'0') as i32);
                if exp > 30 {
                    return Err(malformed("exponent out of range"));
                }
                self.p += 1;
            }
            if exp_digits == 0 {
                return Err(malformed("empty exponent"));
            }
            if exp_neg {
                scale += exp;
            } else {
                scale -= exp;
            }
        }

        if mantissa == 0 {
            return Ok(Decimal { neg: false, scale: 0, mantissa: 0 });
        }
        while scale < 0 {
            mantissa = mantissa
                .checked_mul(10)
                .ok_or(malformed("number too large"))?;
            scale += 1;
        }
        if scale > 12 {
            while scale > 12 && mantissa % 10 == 0 {
                mantissa /= 10;
                scale -= 1;
            }
            if scale > 12 {
                return Err(malformed("decimal scale exceeds 12"));
            }
        }
        Ok(Decimal { neg, scale: scale as u8, mantissa }.normalize())
    }

    /// Iterate over fields of a JSON object `{ ... }`, calling `cb(reader, key)`.
    /// Enforces `MAX_JSON_DEPTH` across nested objects and arrays.
    pub fn read_object<F>(&mut self, mut cb: F) -> R<()>
    where
        F: FnMut(&mut Self, &[u8]) -> R<()>,
    {
        if self.depth >= MAX_JSON_DEPTH {
            return Err(limit("JSON nesting depth exceeds limit"));
        }
        self.depth += 1;
        let res = self.read_object_inner(&mut cb);
        self.depth -= 1;
        res
    }

    fn read_object_inner<F>(&mut self, cb: &mut F) -> R<()>
    where
        F: FnMut(&mut Self, &[u8]) -> R<()>,
    {
        self.expect(b'{')?;
        if self.peek() == Some(b'}') {
            self.p += 1;
            return Ok(());
        }
        let mut key_buf = [0u8; 64];
        loop {
            let key = self.parse_key(&mut key_buf)?;
            self.expect(b':')?;
            cb(self, key)?;
            match self.peek() {
                Some(b',') => {
                    self.p += 1;
                }
                Some(b'}') => {
                    self.p += 1;
                    return Ok(());
                }
                _ => return Err(malformed("expected ',' or '}' in JSON object")),
            }
        }
    }

    /// Iterate over elements of a JSON array `[ ... ]`, calling `cb(reader)`.
    /// Enforces `MAX_JSON_DEPTH` across nested objects and arrays.
    pub fn read_array<F>(&mut self, mut cb: F) -> R<()>
    where
        F: FnMut(&mut Self) -> R<()>,
    {
        if self.depth >= MAX_JSON_DEPTH {
            return Err(limit("JSON nesting depth exceeds limit"));
        }
        self.depth += 1;
        let res = self.read_array_inner(&mut cb);
        self.depth -= 1;
        res
    }

    fn read_array_inner<F>(&mut self, cb: &mut F) -> R<()>
    where
        F: FnMut(&mut Self) -> R<()>,
    {
        self.expect(b'[')?;
        if self.peek() == Some(b']') {
            self.p += 1;
            return Ok(());
        }
        loop {
            cb(self)?;
            match self.peek() {
                Some(b',') => {
                    self.p += 1;
                }
                Some(b']') => {
                    self.p += 1;
                    return Ok(());
                }
                _ => return Err(malformed("expected ',' or ']' in JSON array")),
            }
        }
    }
}

/// Emit a FHIR `Coding` JSON object (`system`, `code`, `display`).
pub fn emit_coding<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    system: Option<&[u8]>,
    code: Option<&[u8]>,
    display: Option<&[u8]>,
) {
    out.wb(m, b'{');
    let mut f = false;
    if let Some(sys) = system {
        out.ws(m, b"\"system\":");
        out.wjstr(m, sys);
        f = true;
    }
    if let Some(c) = code {
        if f {
            out.wb(m, b',');
        }
        out.ws(m, b"\"code\":");
        out.wjstr(m, c);
        f = true;
    }
    if let Some(d) = display {
        if f {
            out.wb(m, b',');
        }
        out.ws(m, b"\"display\":");
        out.wjstr(m, d);
    }
    out.wb(m, b'}');
}

/// Emit a FHIR `CodeableConcept` JSON object from slice of `(system, code, display)` tuples + optional `text`.
pub fn emit_codeable_concept<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    codings: &[(Option<&[u8]>, Option<&[u8]>, Option<&[u8]>)],
    text: Option<&[u8]>,
) {
    out.wb(m, b'{');
    let mut comma = false;
    if !codings.is_empty() {
        out.ws(m, b"\"coding\":[");
        for (i, &(sys, code, disp)) in codings.iter().enumerate() {
            if i > 0 {
                out.wb(m, b',');
            }
            emit_coding(m, out, sys, code, disp);
        }
        out.wb(m, b']');
        comma = true;
    }
    if let Some(t) = text {
        if comma {
            out.wb(m, b',');
        }
        out.ws(m, b"\"text\":");
        out.wjstr(m, t);
    }
    out.wb(m, b'}');
}

/// Emit a FHIR UCUM `Quantity` JSON object (zero floats!).
pub fn emit_quantity<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    value: Decimal,
    unit: &[u8],
    ucum_code: Option<&[u8]>,
) {
    let code = ucum_code.unwrap_or(unit);
    out.ws(m, b"{\"value\":");
    if value.write_json(m, out).is_err() {
        out.oom = true;
    }
    out.ws(m, b",\"unit\":");
    out.wjstr(m, unit);
    out.ws(m, b",\"system\":\"http://unitsofmeasure.org\",\"code\":");
    out.wjstr(m, code);
    out.wb(m, b'}');
}

/// Emit a FHIR R4 `Patient` resource JSON object.
#[allow(clippy::too_many_arguments)]
pub fn emit_patient<M: Mem>(
    m: &mut M,
    out: &mut Buf,
    pool: &Buf,
    id: u32,
    profile: Option<&[u8]>,
    identifier: Option<&[u8]>,
    family: &[u8],
    givens: &[StrRef],
    gender: &[u8],
    birth_date: CompactDate,
) {
    out.ws(m, b"{\"resourceType\":\"Patient\",\"id\":\"");
    out.wu(m, id as u64);
    out.wb(m, b'"');
    if let Some(prof) = profile {
        out.ws(m, b",\"meta\":{\"profile\":[");
        out.wjstr(m, prof);
        out.ws(m, b"]}");
    }
    if let Some(ident) = identifier {
        out.ws(m, b",\"identifier\":[{\"value\":");
        out.wjstr(m, ident);
        out.ws(m, b"}]");
    }
    out.ws(m, b",\"name\":[{\"family\":");
    out.wjstr(m, family);
    out.ws(m, b",\"given\":[");
    for (i, &g) in givens.iter().enumerate() {
        if i > 0 {
            out.wb(m, b',');
        }
        out.wjstr(m, pool.slice_ref(g));
    }
    out.ws(m, b"]}],\"gender\":");
    out.wjstr(m, gender);
    out.ws(m, b",\"birthDate\":\"");
    if write_compact_date(m, out, pool, birth_date).is_err() {
        out.oom = true;
    }
    out.ws(m, b"\"}");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::vec::Vec;

    fn consume_nested(r: &mut JsonReader) -> R<()> {
        match r.peek() {
            Some(b'[') => r.read_array(consume_nested),
            Some(b'{') => r.read_object(|r2, _k| consume_nested(r2)),
            _ => {
                let _ = r.parse_u64()?;
                Ok(())
            }
        }
    }

    #[test]
    fn json_reader_enforces_max_json_depth() {
        // Exact MAX_JSON_DEPTH nested arrays succeeds
        let mut ok_input = Vec::new();
        for _ in 0..MAX_JSON_DEPTH {
            ok_input.push(b'[');
        }
        ok_input.push(b'1');
        for _ in 0..MAX_JSON_DEPTH {
            ok_input.push(b']');
        }
        let mut jr_ok = JsonReader::new(&ok_input);
        consume_nested(&mut jr_ok).expect("MAX_JSON_DEPTH should succeed");
        jr_ok.ensure_eof().expect("should reach EOF");

        // MAX_JSON_DEPTH + 1 nested arrays fails with St::Limit
        let mut deep_input = Vec::new();
        for _ in 0..=MAX_JSON_DEPTH {
            deep_input.push(b'[');
        }
        deep_input.push(b'1');
        for _ in 0..=MAX_JSON_DEPTH {
            deep_input.push(b']');
        }
        let mut jr_deep = JsonReader::new(&deep_input);
        let err = consume_nested(&mut jr_deep).err().expect("MAX_JSON_DEPTH + 1 should fail");
        assert_eq!(err.st, St::Limit);
    }
}
