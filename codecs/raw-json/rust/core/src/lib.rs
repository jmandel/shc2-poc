//! Zero-allocation, `#![no_std]`, `#![forbid(unsafe_code)]` RFC 8259 streaming validator
//! for SHC2 Codec #1 (`raw-json`) — the eternal verbatim UTF-8 JSON pass-through codec.
//!
//! Validates in `O(1)` heap memory (bounded stack depth <= 128) so multi-hundred-MB
//! `.shc2` / `.shc2.gz` / SHLink payloads pass straight through with zero copying.

#![no_std]
#![forbid(unsafe_code)]

pub const MAX_JSON_DEPTH: usize = 128;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RawJsonError {
    Malformed(&'static str),
    Limit(&'static str),
}

pub type Result<T> = core::result::Result<T, RawJsonError>;

/// Validate a verbatim UTF-8 JSON `{ "bundle"?: ..., "shlink"?: ... }` card-contents envelope
/// in a single `O(1)`-RAM streaming pass.
///
/// Rules enforced:
/// - Valid UTF-8 and strict RFC 8259 JSON syntax (no trailing tokens, valid escapes/surrogates/numbers).
/// - Nesting depth <= `MAX_JSON_DEPTH` (128), else `Limit`.
/// - Root MUST be a JSON object containing ONLY `"bundle"` and/or `"shlink"` (at least one present,
///   no duplicate keys, no unknown keys).
/// - When `"bundle"` is present: MUST be a JSON object with `"resourceType": "Bundle"` and `"entry": [...]`.
/// - When `"shlink"` is present: MUST be a JSON object with non-empty string `"url"` and `"key"`.
pub fn validate_card_envelope(input: &[u8]) -> Result<()> {
    if input.is_empty() {
        return Err(RawJsonError::Malformed("empty payload"));
    }
    if core::str::from_utf8(input).is_err() {
        return Err(RawJsonError::Malformed("input is not valid UTF-8"));
    }

    let mut p = Scanner { s: input, pos: 0 };
    p.skip_ws();
    if p.peek() != Some(b'{') {
        return Err(RawJsonError::Malformed("input JSON must be a JSON object"));
    }
    p.pos += 1;
    p.skip_ws();

    let mut bundle_seen = 0usize;
    let mut shlink_seen = 0usize;
    let mut other_keys = 0usize;

    if p.peek() != Some(b'}') {
        loop {
            p.skip_ws();
            let mut key_buf = [0u8; 32];
            let key_len = p.read_short_string(&mut key_buf)?;
            p.skip_ws();
            if p.peek() != Some(b':') {
                return Err(RawJsonError::Malformed("expected ':' after object key"));
            }
            p.pos += 1;
            p.skip_ws();

            let key = key_len.map(|n| &key_buf[..n]);
            if key == Some(b"bundle") {
                bundle_seen += 1;
                p.validate_bundle_object(1)?;
            } else if key == Some(b"shlink") {
                shlink_seen += 1;
                p.validate_shlink_object(1)?;
            } else {
                other_keys += 1;
                p.skip_value(1)?;
            }

            p.skip_ws();
            match p.peek() {
                Some(b',') => p.pos += 1,
                Some(b'}') => {
                    p.pos += 1;
                    break;
                }
                _ => return Err(RawJsonError::Malformed("expected ',' or '}' in JSON object")),
            }
        }
    } else {
        p.pos += 1;
    }

    p.skip_ws();
    if p.pos != p.s.len() {
        return Err(RawJsonError::Malformed("trailing tokens after root JSON value"));
    }
    if other_keys > 0 {
        if bundle_seen == 0 && shlink_seen == 0 {
            return Err(RawJsonError::Malformed(
                "expected card contents envelope {bundle?, shlink?}",
            ));
        }
        return Err(RawJsonError::Malformed(
            "unknown field in card contents envelope {bundle?, shlink?}",
        ));
    }
    if bundle_seen > 1 {
        return Err(RawJsonError::Malformed("duplicate \"bundle\" field"));
    }
    if shlink_seen > 1 {
        return Err(RawJsonError::Malformed("duplicate \"shlink\" field"));
    }
    if bundle_seen == 0 && shlink_seen == 0 {
        return Err(RawJsonError::Malformed(
            "expected card contents envelope {bundle?, shlink?}",
        ));
    }
    Ok(())
}

#[inline]
fn is_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n')
}

struct Scanner<'a> {
    s: &'a [u8],
    pos: usize,
}

impl<'a> Scanner<'a> {
    #[inline]
    fn peek(&self) -> Option<u8> {
        self.s.get(self.pos).copied()
    }

    #[inline]
    fn skip_ws(&mut self) {
        while let Some(b) = self.peek() {
            if is_ws(b) {
                self.pos += 1;
            } else {
                break;
            }
        }
    }

    fn parse_hex4(&mut self) -> Result<u16> {
        let slice = self
            .s
            .get(self.pos..self.pos + 4)
            .ok_or(RawJsonError::Malformed("truncated \\uXXXX escape"))?;
        self.pos += 4;
        let mut v = 0u16;
        for &b in slice {
            let d = match b {
                b'0'..=b'9' => (b - b'0') as u16,
                b'a'..=b'f' => (b - b'a' + 10) as u16,
                b'A'..=b'F' => (b - b'A' + 10) as u16,
                _ => return Err(RawJsonError::Malformed("invalid hex digit in \\uXXXX")),
            };
            v = (v << 4) | d;
        }
        Ok(v)
    }

    /// Parse & strictly validate a JSON string, decoding into `out` if it fits (`<= out.len()`).
    /// Returns `Ok(Some(len))` when decoded length <= `out.len()`, or `Ok(None)` if longer.
    fn read_short_string(&mut self, out: &mut [u8]) -> Result<Option<usize>> {
        if self.peek() != Some(b'"') {
            return Err(RawJsonError::Malformed("expected JSON string"));
        }
        self.pos += 1;
        let mut len = 0usize;
        let mut fits = true;

        let push_byte = |buf: &mut [u8], len: &mut usize, fits: &mut bool, b: u8| {
            if *fits && *len < buf.len() {
                buf[*len] = b;
                *len += 1;
            } else {
                *fits = false;
            }
        };

        while let Some(&b) = self.s.get(self.pos) {
            if b == b'"' {
                self.pos += 1;
                return Ok(if fits { Some(len) } else { None });
            }
            if b < 0x20 {
                return Err(RawJsonError::Malformed(
                    "unescaped control character in JSON string",
                ));
            }
            if b == b'\\' {
                self.pos += 1;
                let esc = *self
                    .s
                    .get(self.pos)
                    .ok_or(RawJsonError::Malformed("unterminated escape in JSON string"))?;
                self.pos += 1;
                match esc {
                    b'"' => push_byte(out, &mut len, &mut fits, b'"'),
                    b'\\' => push_byte(out, &mut len, &mut fits, b'\\'),
                    b'/' => push_byte(out, &mut len, &mut fits, b'/'),
                    b'b' => push_byte(out, &mut len, &mut fits, 0x08),
                    b'f' => push_byte(out, &mut len, &mut fits, 0x0c),
                    b'n' => push_byte(out, &mut len, &mut fits, b'\n'),
                    b'r' => push_byte(out, &mut len, &mut fits, b'\r'),
                    b't' => push_byte(out, &mut len, &mut fits, b'\t'),
                    b'u' => {
                        let cp1 = self.parse_hex4()?;
                        let ch = if (0xD800..=0xDBFF).contains(&cp1) {
                            if self.s.get(self.pos..self.pos + 2) != Some(b"\\u") {
                                return Err(RawJsonError::Malformed(
                                    "unpaired high surrogate in JSON string",
                                ));
                            }
                            self.pos += 2;
                            let cp2 = self.parse_hex4()?;
                            if !(0xDC00..=0xDFFF).contains(&cp2) {
                                return Err(RawJsonError::Malformed(
                                    "invalid low surrogate in JSON string",
                                ));
                            }
                            let combined =
                                0x10000 + (((cp1 as u32 - 0xD800) << 10) | (cp2 as u32 - 0xDC00));
                            char::from_u32(combined)
                                .ok_or(RawJsonError::Malformed("invalid surrogate codepoint"))?
                        } else if (0xDC00..=0xDFFF).contains(&cp1) {
                            return Err(RawJsonError::Malformed(
                                "unpaired low surrogate in JSON string",
                            ));
                        } else {
                            char::from_u32(cp1 as u32)
                                .ok_or(RawJsonError::Malformed("invalid \\uXXXX codepoint"))?
                        };
                        let mut tmp = [0u8; 4];
                        for &ub in ch.encode_utf8(&mut tmp).as_bytes() {
                            push_byte(out, &mut len, &mut fits, ub);
                        }
                    }
                    _ => return Err(RawJsonError::Malformed("invalid JSON escape sequence")),
                }
            } else {
                push_byte(out, &mut len, &mut fits, b);
                self.pos += 1;
            }
        }
        Err(RawJsonError::Malformed("unterminated JSON string"))
    }

    fn skip_string(&mut self) -> Result<()> {
        if self.peek() != Some(b'"') {
            return Err(RawJsonError::Malformed("expected JSON string"));
        }
        self.pos += 1;
        while let Some(&b) = self.s.get(self.pos) {
            if b == b'"' {
                self.pos += 1;
                return Ok(());
            }
            if b < 0x20 {
                return Err(RawJsonError::Malformed(
                    "unescaped control character in JSON string",
                ));
            }
            if b == b'\\' {
                self.pos += 1;
                let esc = *self
                    .s
                    .get(self.pos)
                    .ok_or(RawJsonError::Malformed("unterminated escape in JSON string"))?;
                self.pos += 1;
                match esc {
                    b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => {}
                    b'u' => {
                        let cp1 = self.parse_hex4()?;
                        if (0xD800..=0xDBFF).contains(&cp1) {
                            if self.s.get(self.pos..self.pos + 2) != Some(b"\\u") {
                                return Err(RawJsonError::Malformed(
                                    "unpaired high surrogate in JSON string",
                                ));
                            }
                            self.pos += 2;
                            let cp2 = self.parse_hex4()?;
                            if !(0xDC00..=0xDFFF).contains(&cp2) {
                                return Err(RawJsonError::Malformed(
                                    "invalid low surrogate in JSON string",
                                ));
                            }
                        } else if (0xDC00..=0xDFFF).contains(&cp1) {
                            return Err(RawJsonError::Malformed(
                                "unpaired low surrogate in JSON string",
                            ));
                        }
                    }
                    _ => return Err(RawJsonError::Malformed("invalid JSON escape sequence")),
                }
            } else {
                self.pos += 1;
            }
        }
        Err(RawJsonError::Malformed("unterminated JSON string"))
    }

    fn skip_literal(&mut self, lit: &[u8]) -> Result<()> {
        if self.s.get(self.pos..self.pos + lit.len()) == Some(lit) {
            self.pos += lit.len();
            Ok(())
        } else {
            Err(RawJsonError::Malformed("invalid JSON literal"))
        }
    }

    fn skip_number(&mut self) -> Result<()> {
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        match self.peek() {
            Some(b'0') => self.pos += 1,
            Some(b'1'..=b'9') => {
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.pos += 1;
                }
            }
            _ => return Err(RawJsonError::Malformed("invalid JSON number")),
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(RawJsonError::Malformed("missing fractional digits in JSON number"));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(RawJsonError::Malformed("missing exponent digits in JSON number"));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        Ok(())
    }

    fn validate_bundle_object(&mut self, depth: usize) -> Result<()> {
        if depth > MAX_JSON_DEPTH {
            return Err(RawJsonError::Limit("JSON nesting depth exceeds 128"));
        }
        if self.peek() != Some(b'{') {
            return Err(RawJsonError::Malformed("bundle field must be a JSON object"));
        }
        self.pos += 1;
        self.skip_ws();
        let mut has_rt = false;
        let mut has_entry = false;
        if self.peek() != Some(b'}') {
            loop {
                self.skip_ws();
                let mut key_buf = [0u8; 32];
                let key_len = self.read_short_string(&mut key_buf)?;
                self.skip_ws();
                if self.peek() != Some(b':') {
                    return Err(RawJsonError::Malformed("expected ':' after object key"));
                }
                self.pos += 1;
                self.skip_ws();

                let key = key_len.map(|n| &key_buf[..n]);
                if key == Some(b"resourceType") {
                    if self.peek() == Some(b'"') {
                        let mut val_buf = [0u8; 16];
                        let val_len = self.read_short_string(&mut val_buf)?;
                        has_rt = val_len.map(|n| &val_buf[..n]) == Some(b"Bundle");
                    } else {
                        has_rt = false;
                        self.skip_value(depth + 1)?;
                    }
                } else if key == Some(b"entry") {
                    has_entry = self.peek() == Some(b'[');
                    self.skip_value(depth + 1)?;
                } else {
                    self.skip_value(depth + 1)?;
                }

                self.skip_ws();
                match self.peek() {
                    Some(b',') => self.pos += 1,
                    Some(b'}') => {
                        self.pos += 1;
                        break;
                    }
                    _ => return Err(RawJsonError::Malformed("expected ',' or '}' in JSON object")),
                }
            }
        } else {
            self.pos += 1;
        }
        if !has_rt {
            return Err(RawJsonError::Malformed(
                "bundle missing resourceType:\"Bundle\"",
            ));
        }
        if !has_entry {
            return Err(RawJsonError::Malformed("bundle missing \"entry\" array"));
        }
        Ok(())
    }

    fn validate_shlink_object(&mut self, depth: usize) -> Result<()> {
        if depth > MAX_JSON_DEPTH {
            return Err(RawJsonError::Limit("JSON nesting depth exceeds 128"));
        }
        if self.peek() != Some(b'{') {
            return Err(RawJsonError::Malformed("shlink field must be a JSON object"));
        }
        self.pos += 1;
        self.skip_ws();
        let mut has_url = false;
        let mut has_key = false;
        if self.peek() != Some(b'}') {
            loop {
                self.skip_ws();
                let mut key_buf = [0u8; 32];
                let key_len = self.read_short_string(&mut key_buf)?;
                self.skip_ws();
                if self.peek() != Some(b':') {
                    return Err(RawJsonError::Malformed("expected ':' after object key"));
                }
                self.pos += 1;
                self.skip_ws();

                let key = key_len.map(|n| &key_buf[..n]);
                if key == Some(b"url") {
                    if self.peek() != Some(b'"') {
                        return Err(RawJsonError::Malformed("shlink.url must be a string"));
                    }
                    let start = self.pos;
                    self.skip_string()?;
                    has_url = self.pos > start + 2;
                } else if key == Some(b"key") {
                    if self.peek() != Some(b'"') {
                        return Err(RawJsonError::Malformed("shlink.key must be a string"));
                    }
                    let start = self.pos;
                    self.skip_string()?;
                    has_key = self.pos > start + 2;
                } else {
                    self.skip_value(depth + 1)?;
                }

                self.skip_ws();
                match self.peek() {
                    Some(b',') => self.pos += 1,
                    Some(b'}') => {
                        self.pos += 1;
                        break;
                    }
                    _ => return Err(RawJsonError::Malformed("expected ',' or '}' in JSON object")),
                }
            }
        } else {
            self.pos += 1;
        }
        if !has_url || !has_key {
            return Err(RawJsonError::Malformed(
                "shlink object must contain non-empty url and key",
            ));
        }
        Ok(())
    }

    fn skip_value(&mut self, depth: usize) -> Result<()> {
        if depth > MAX_JSON_DEPTH {
            return Err(RawJsonError::Limit("JSON nesting depth exceeds 128"));
        }
        let b = self
            .peek()
            .ok_or(RawJsonError::Malformed("unexpected EOF expecting JSON value"))?;
        match b {
            b'{' => {
                self.pos += 1;
                self.skip_ws();
                if self.peek() == Some(b'}') {
                    self.pos += 1;
                    return Ok(());
                }
                loop {
                    self.skip_ws();
                    self.skip_string()?;
                    self.skip_ws();
                    if self.peek() != Some(b':') {
                        return Err(RawJsonError::Malformed("expected ':' after object key"));
                    }
                    self.pos += 1;
                    self.skip_ws();
                    self.skip_value(depth + 1)?;
                    self.skip_ws();
                    match self.peek() {
                        Some(b',') => self.pos += 1,
                        Some(b'}') => {
                            self.pos += 1;
                            return Ok(());
                        }
                        _ => {
                            return Err(RawJsonError::Malformed("expected ',' or '}' in JSON object"));
                        }
                    }
                }
            }
            b'[' => {
                self.pos += 1;
                self.skip_ws();
                if self.peek() == Some(b']') {
                    self.pos += 1;
                    return Ok(());
                }
                loop {
                    self.skip_ws();
                    self.skip_value(depth + 1)?;
                    self.skip_ws();
                    match self.peek() {
                        Some(b',') => self.pos += 1,
                        Some(b']') => {
                            self.pos += 1;
                            return Ok(());
                        }
                        _ => {
                            return Err(RawJsonError::Malformed("expected ',' or ']' in JSON array"));
                        }
                    }
                }
            }
            b'"' => self.skip_string(),
            b't' => self.skip_literal(b"true"),
            b'f' => self.skip_literal(b"false"),
            b'n' => self.skip_literal(b"null"),
            b'-' | b'0'..=b'9' => self.skip_number(),
            _ => Err(RawJsonError::Malformed("unexpected byte in JSON value")),
        }
    }
}

#[cfg(test)]
mod tests {
    extern crate alloc;
    use super::*;
    use alloc::string::String;

    #[test]
    fn accepts_bundle_shlink_and_hybrid() {
        assert!(validate_card_envelope(
            br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[]}}"#
        )
        .is_ok());
        assert!(validate_card_envelope(
            br#"{"shlink":{"url":"https://shl.example/m","key":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","flag":"L"}}"#
        )
        .is_ok());
        assert!(validate_card_envelope(
            br#" { "shlink": { "url": "https://a.co/x", "key": "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" }, "bundle": { "resourceType": "Bundle", "entry": [] } } "#
        )
        .is_ok());
    }

    #[test]
    fn rejects_malformed_and_excessive_depth() {
        assert!(matches!(validate_card_envelope(b""), Err(RawJsonError::Malformed(_))));
        assert!(matches!(validate_card_envelope(b"{}"), Err(RawJsonError::Malformed(_))));
        assert!(matches!(
            validate_card_envelope(br#"{"resourceType":"Bundle","entry":[]}"#),
            Err(RawJsonError::Malformed(_))
        ));
        assert!(matches!(
            validate_card_envelope(br#"{"bundle":{"resourceType":"Patient","id":"1"}}"#),
            Err(RawJsonError::Malformed(_))
        ));
        assert!(matches!(
            validate_card_envelope(br#"{"bundle":{"resourceType":"Bundle","entry":[]},"extra":1}"#),
            Err(RawJsonError::Malformed(_))
        ));
        assert!(matches!(
            validate_card_envelope(&[b'{', 0xff, 0xfe, b'}']),
            Err(RawJsonError::Malformed(_))
        ));

        let mut deep = String::from(r#"{"bundle":{"resourceType":"Bundle","entry":"#);
        for _ in 0..150 {
            deep.push('[');
        }
        for _ in 0..150 {
            deep.push(']');
        }
        deep.push_str("}}");
        assert!(matches!(
            validate_card_envelope(deep.as_bytes()),
            Err(RawJsonError::Limit(_))
        ));
    }
}
