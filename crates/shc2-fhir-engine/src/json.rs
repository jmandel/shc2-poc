//! Lossless, exact-key-order, exact-decimal JSON DOM (`JsonValue`) parser, streaming validator,
//! and minified UTF-8 serializer.
//!
//! Strictly enforces RFC 8259 syntax, UTF-8 validity, bounded nesting depth (`MAX_JSON_DEPTH`),
//! and caller-supplied output caps + fallible OOM checks, with zero panics and `#![forbid(unsafe_code)]`.

use alloc::string::String;
use alloc::vec::Vec;

use crate::error::{EngineError, Result, MAX_JSON_DEPTH};

/// Lossless JSON value preserving exact object key order and exact decimal number text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum JsonValue {
    Null,
    Bool(bool),
    /// Exact validated RFC 8259 JSON number text (e.g. `"12.50"`, `"-0"`, `"1e-5"`).
    Number(String),
    String(String),
    Array(Vec<JsonValue>),
    /// Preserves exact key order (and supports any key names).
    Object(Vec<(String, JsonValue)>),
}

impl JsonValue {
    #[inline]
    pub fn as_str(&self) -> Option<&str> {
        match self {
            JsonValue::String(s) => Some(s.as_str()),
            _ => None,
        }
    }

    #[inline]
    pub fn as_bool(&self) -> Option<bool> {
        match self {
            JsonValue::Bool(b) => Some(*b),
            _ => None,
        }
    }

    #[inline]
    pub fn as_number_str(&self) -> Option<&str> {
        match self {
            JsonValue::Number(s) => Some(s.as_str()),
            _ => None,
        }
    }

    #[inline]
    pub fn as_array(&self) -> Option<&[JsonValue]> {
        match self {
            JsonValue::Array(a) => Some(a.as_slice()),
            _ => None,
        }
    }

    #[inline]
    pub fn as_array_mut(&mut self) -> Option<&mut Vec<JsonValue>> {
        match self {
            JsonValue::Array(a) => Some(a),
            _ => None,
        }
    }

    #[inline]
    pub fn as_object(&self) -> Option<&[(String, JsonValue)]> {
        match self {
            JsonValue::Object(entries) => Some(entries.as_slice()),
            _ => None,
        }
    }

    #[inline]
    pub fn as_object_mut(&mut self) -> Option<&mut Vec<(String, JsonValue)>> {
        match self {
            JsonValue::Object(entries) => Some(entries),
            _ => None,
        }
    }

    #[inline]
    pub fn get(&self, key: &str) -> Option<&JsonValue> {
        let entries = self.as_object()?;
        // Return last occurrence to match JSON.parse semantics if duplicates ever occur
        entries.iter().rev().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    #[inline]
    pub fn get_mut(&mut self, key: &str) -> Option<&mut JsonValue> {
        let entries = self.as_object_mut()?;
        entries.iter_mut().rev().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    /// Insert or overwrite a key in a `JsonValue::Object`.
    pub fn obj_set(&mut self, key: String, val: JsonValue) {
        if let JsonValue::Object(entries) = self {
            for (k, v) in entries.iter_mut() {
                if *k == key {
                    *v = val;
                    return;
                }
            }
            entries.push((key, val));
        }
    }

    /// Remove a key from a `JsonValue::Object`, returning its value if present.
    pub fn obj_remove(&mut self, key: &str) -> Option<JsonValue> {
        if let JsonValue::Object(entries) = self {
            if let Some(pos) = entries.iter().position(|(k, _)| k == key) {
                return Some(entries.remove(pos).1);
            }
        }
        None
    }

    /// Parse exact integer if the JSON number has no fraction/exponent and fits `i64` (and is not `"-0"`).
    pub fn as_exact_i64(&self) -> Option<i64> {
        let s = self.as_number_str()?;
        if s == "-0" || s.contains('.') || s.contains('e') || s.contains('E') {
            return None;
        }
        s.parse::<i64>().ok()
    }

    /// Serialize to minified UTF-8 JSON bytes (bounded by fallible allocation / caller cap).
    pub fn to_minified_bytes(&self) -> Result<Vec<u8>> {
        self.to_minified_bytes_with_cap(usize::MAX)
    }

    /// Serialize to minified UTF-8 JSON bytes bounded by `max_out`.
    pub fn to_minified_bytes_with_cap(&self, max_out: usize) -> Result<Vec<u8>> {
        let mut out = Vec::new();
        self.write_minified_with_cap(&mut out, 0, max_out)?;
        Ok(out)
    }

    /// Serialize directly into an output buffer with depth bounds.
    pub fn write_minified(&self, out: &mut Vec<u8>, depth: usize) -> Result<()> {
        self.write_minified_with_cap(out, depth, usize::MAX)
    }

    /// Serialize directly into an output buffer with depth & caller `max_out` bounds.
    pub fn write_minified_with_cap(
        &self,
        out: &mut Vec<u8>,
        depth: usize,
        max_out: usize,
    ) -> Result<()> {
        if depth > MAX_JSON_DEPTH {
            return Err(EngineError::Limit("JSON serialization depth exceeded"));
        }
        match self {
            JsonValue::Null => push_bytes(out, b"null", max_out)?,
            JsonValue::Bool(true) => push_bytes(out, b"true", max_out)?,
            JsonValue::Bool(false) => push_bytes(out, b"false", max_out)?,
            JsonValue::Number(n) => push_bytes(out, n.as_bytes(), max_out)?,
            JsonValue::String(s) => write_json_string_with_cap(out, s, max_out)?,
            JsonValue::Array(arr) => {
                push_byte(out, b'[', max_out)?;
                for (i, item) in arr.iter().enumerate() {
                    if i > 0 {
                        push_byte(out, b',', max_out)?;
                    }
                    item.write_minified_with_cap(out, depth + 1, max_out)?;
                }
                push_byte(out, b']', max_out)?;
            }
            JsonValue::Object(entries) => {
                push_byte(out, b'{', max_out)?;
                for (i, (k, v)) in entries.iter().enumerate() {
                    if i > 0 {
                        push_byte(out, b',', max_out)?;
                    }
                    write_json_string_with_cap(out, k, max_out)?;
                    push_byte(out, b':', max_out)?;
                    v.write_minified_with_cap(out, depth + 1, max_out)?;
                }
                push_byte(out, b'}', max_out)?;
            }
        }
        Ok(())
    }
}

#[inline]
fn push_byte(out: &mut Vec<u8>, b: u8, max_out: usize) -> Result<()> {
    if out.len() >= max_out {
        return Err(EngineError::Limit("JSON output exceeds caller cap"));
    }
    out.try_reserve(1)
        .map_err(|_| EngineError::Limit("out of memory serializing JSON"))?;
    out.push(b);
    Ok(())
}

#[inline]
fn push_bytes(out: &mut Vec<u8>, bytes: &[u8], max_out: usize) -> Result<()> {
    let new_len = out
        .len()
        .checked_add(bytes.len())
        .ok_or(EngineError::Limit("JSON output size overflow"))?;
    if new_len > max_out {
        return Err(EngineError::Limit("JSON output exceeds caller cap"));
    }
    out.try_reserve(bytes.len())
        .map_err(|_| EngineError::Limit("out of memory serializing JSON"))?;
    out.extend_from_slice(bytes);
    Ok(())
}

/// Write an RFC 8259 JSON string literal with minimal escaping.
pub fn write_json_string(out: &mut Vec<u8>, s: &str) -> Result<()> {
    write_json_string_with_cap(out, s, usize::MAX)
}

fn write_json_string_with_cap(out: &mut Vec<u8>, s: &str, max_out: usize) -> Result<()> {
    push_byte(out, b'"', max_out)?;
    let bytes = s.as_bytes();
    let mut start = 0usize;
    for (i, &b) in bytes.iter().enumerate() {
        let esc: Option<&[u8]> = match b {
            b'"' => Some(b"\\\""),
            b'\\' => Some(b"\\\\"),
            0x08 => Some(b"\\b"),
            0x0c => Some(b"\\f"),
            b'\n' => Some(b"\\n"),
            b'\r' => Some(b"\\r"),
            b'\t' => Some(b"\\t"),
            c if c < 0x20 => {
                if start < i {
                    push_bytes(out, &bytes[start..i], max_out)?;
                }
                const HEX: &[u8; 16] = b"0123456789abcdef";
                let buf = [b'\\', b'u', b'0', b'0', HEX[(c >> 4) as usize], HEX[(c & 0x0f) as usize]];
                push_bytes(out, &buf, max_out)?;
                start = i + 1;
                continue;
            }
            _ => None,
        };
        if let Some(e) = esc {
            if start < i {
                push_bytes(out, &bytes[start..i], max_out)?;
            }
            push_bytes(out, e, max_out)?;
            start = i + 1;
        }
    }
    if start < bytes.len() {
        push_bytes(out, &bytes[start..], max_out)?;
    }
    push_byte(out, b'"', max_out)?;
    Ok(())
}

/// Parse strict UTF-8 RFC 8259 JSON into a lossless `JsonValue`.
pub fn parse_json(input: &[u8]) -> Result<JsonValue> {
    if core::str::from_utf8(input).is_err() {
        return Err(EngineError::Malformed("input is not valid UTF-8"));
    }
    let mut p = Parser { s: input, pos: 0 };
    p.skip_ws();
    let val = p.parse_value(0)?;
    p.skip_ws();
    if p.pos != p.s.len() {
        return Err(EngineError::Malformed("trailing tokens after root JSON value"));
    }
    Ok(val)
}

/// Validate that a JSON number string obeys RFC 8259 number grammar.
pub fn is_valid_json_number(s: &str) -> bool {
    let b = s.as_bytes();
    if b.is_empty() {
        return false;
    }
    let mut i = 0;
    if b[i] == b'-' {
        i += 1;
        if i >= b.len() {
            return false;
        }
    }
    if b[i] == b'0' {
        i += 1;
    } else if b[i].is_ascii_digit() {
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
    } else {
        return false;
    }
    if i < b.len() && b[i] == b'.' {
        i += 1;
        let start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == start {
            return false;
        }
    }
    if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
        i += 1;
        if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
            i += 1;
        }
        let start = i;
        while i < b.len() && b[i].is_ascii_digit() {
            i += 1;
        }
        if i == start {
            return false;
        }
    }
    i == b.len()
}

/// Validate strict RFC 8259 FHIR Bundle JSON (root object with `"resourceType":"Bundle"` and `"entry":[...]`).
pub fn validate_bundle_value(val: &JsonValue) -> Result<()> {
    let Some(entries) = val.as_object() else {
        return Err(EngineError::Malformed("bundle JSON must be a JSON object"));
    };
    let mut has_rt = false;
    let mut has_entry = false;
    for (k, v) in entries {
        if k == "resourceType" {
            has_rt = v.as_str() == Some("Bundle");
        } else if k == "entry" {
            has_entry = v.as_array().is_some();
        }
    }
    if !has_rt {
        return Err(EngineError::Malformed("JSON object missing resourceType:\"Bundle\""));
    }
    if !has_entry {
        return Err(EngineError::Malformed("Bundle JSON missing \"entry\" array"));
    }
    Ok(())
}

/// Minify already-validated UTF-8 JSON bytes while preserving exact tokens & key order.
pub fn minify_validated_json(validated: &[u8]) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    out.try_reserve(validated.len())
        .map_err(|_| EngineError::Limit("out of memory minifying JSON"))?;
    let mut in_str = false;
    let mut escaped = false;
    for &b in validated {
        if in_str {
            out.push(b);
            if escaped {
                escaped = false;
            } else if b == b'\\' {
                escaped = true;
            } else if b == b'"' {
                in_str = false;
            }
        } else if !is_ws(b) {
            out.push(b);
            if b == b'"' {
                in_str = true;
            }
        }
    }
    Ok(out)
}

#[inline]
fn is_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n')
}

struct Parser<'a> {
    s: &'a [u8],
    pos: usize,
}

impl<'a> Parser<'a> {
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

    fn parse_value(&mut self, depth: usize) -> Result<JsonValue> {
        if depth > MAX_JSON_DEPTH {
            return Err(EngineError::Limit("JSON nesting depth exceeds 128"));
        }
        let b = self
            .peek()
            .ok_or(EngineError::Malformed("unexpected EOF expecting JSON value"))?;
        match b {
            b'{' => self.parse_object(depth + 1),
            b'[' => self.parse_array(depth + 1),
            b'"' => self.parse_string().map(JsonValue::String),
            b't' => self.parse_literal(b"true").map(|()| JsonValue::Bool(true)),
            b'f' => self.parse_literal(b"false").map(|()| JsonValue::Bool(false)),
            b'n' => self.parse_literal(b"null").map(|()| JsonValue::Null),
            b'-' | b'0'..=b'9' => self.parse_number().map(JsonValue::Number),
            _ => Err(EngineError::Malformed("unexpected byte in JSON value")),
        }
    }

    fn parse_literal(&mut self, lit: &[u8]) -> Result<()> {
        let end = self
            .pos
            .checked_add(lit.len())
            .ok_or(EngineError::Malformed("literal overflow"))?;
        if self.s.get(self.pos..end) != Some(lit) {
            return Err(EngineError::Malformed("invalid JSON literal"));
        }
        self.pos = end;
        Ok(())
    }

    fn parse_object(&mut self, depth: usize) -> Result<JsonValue> {
        if depth > MAX_JSON_DEPTH {
            return Err(EngineError::Limit("JSON nesting depth exceeds 128"));
        }
        self.pos += 1; // '{'
        self.skip_ws();
        let mut entries = Vec::new();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(JsonValue::Object(entries));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err(EngineError::Malformed("expected string key in JSON object"));
            }
            let key = self.parse_string()?;
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(EngineError::Malformed("expected ':' after JSON object key"));
            }
            self.pos += 1;
            self.skip_ws();
            let val = self.parse_value(depth)?;
            entries.push((key, val));
            self.skip_ws();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(JsonValue::Object(entries));
                }
                _ => return Err(EngineError::Malformed("expected ',' or '}' in JSON object")),
            }
        }
    }

    fn parse_array(&mut self, depth: usize) -> Result<JsonValue> {
        if depth > MAX_JSON_DEPTH {
            return Err(EngineError::Limit("JSON nesting depth exceeds 128"));
        }
        self.pos += 1; // '['
        self.skip_ws();
        let mut items = Vec::new();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(JsonValue::Array(items));
        }
        loop {
            self.skip_ws();
            let val = self.parse_value(depth)?;
            items.push(val);
            self.skip_ws();
            match self.peek() {
                Some(b',') => {
                    self.pos += 1;
                }
                Some(b']') => {
                    self.pos += 1;
                    return Ok(JsonValue::Array(items));
                }
                _ => return Err(EngineError::Malformed("expected ',' or ']' in JSON array")),
            }
        }
    }

    fn parse_string(&mut self) -> Result<String> {
        self.pos += 1; // opening '"'
        let start = self.pos;
        // Fast path: scan for '"' or '\' or control char
        while let Some(&b) = self.s.get(self.pos) {
            if b == b'"' {
                let s = core::str::from_utf8(&self.s[start..self.pos])
                    .map_err(|_| EngineError::Malformed("invalid UTF-8 in JSON string"))?;
                self.pos += 1;
                return Ok(String::from(s));
            }
            if b == b'\\' {
                break;
            }
            if b < 0x20 {
                return Err(EngineError::Malformed("unescaped control character in JSON string"));
            }
            self.pos += 1;
        }
        // Slow path with escape decoding
        let mut out = String::new();
        if self.pos > start {
            let prefix = core::str::from_utf8(&self.s[start..self.pos])
                .map_err(|_| EngineError::Malformed("invalid UTF-8 in JSON string"))?;
            out.push_str(prefix);
        }
        while let Some(&b) = self.s.get(self.pos) {
            if b == b'"' {
                self.pos += 1;
                return Ok(out);
            }
            if b < 0x20 {
                return Err(EngineError::Malformed("unescaped control character in JSON string"));
            }
            if b == b'\\' {
                self.pos += 1;
                let esc = *self
                    .s
                    .get(self.pos)
                    .ok_or(EngineError::Malformed("unterminated escape in JSON string"))?;
                self.pos += 1;
                match esc {
                    b'"' => out.push('"'),
                    b'\\' => out.push('\\'),
                    b'/' => out.push('/'),
                    b'b' => out.push('\x08'),
                    b'f' => out.push('\x0c'),
                    b'n' => out.push('\n'),
                    b'r' => out.push('\r'),
                    b't' => out.push('\t'),
                    b'u' => {
                        let cp1 = self.parse_hex4()?;
                        if (0xD800..=0xDBFF).contains(&cp1) {
                            // High surrogate must be followed by \uXXXX low surrogate
                            if self.s.get(self.pos..self.pos + 2) != Some(b"\\u") {
                                return Err(EngineError::Malformed("unpaired high surrogate in JSON string"));
                            }
                            self.pos += 2;
                            let cp2 = self.parse_hex4()?;
                            if !(0xDC00..=0xDFFF).contains(&cp2) {
                                return Err(EngineError::Malformed("invalid low surrogate in JSON string"));
                            }
                            let combined = 0x10000 + (((cp1 as u32 - 0xD800) << 10) | (cp2 as u32 - 0xDC00));
                            let ch = char::from_u32(combined)
                                .ok_or(EngineError::Malformed("invalid surrogate codepoint"))?;
                            out.push(ch);
                        } else if (0xDC00..=0xDFFF).contains(&cp1) {
                            return Err(EngineError::Malformed("unpaired low surrogate in JSON string"));
                        } else {
                            let ch = char::from_u32(cp1 as u32)
                                .ok_or(EngineError::Malformed("invalid \\uXXXX codepoint"))?;
                            out.push(ch);
                        }
                    }
                    _ => return Err(EngineError::Malformed("invalid JSON escape sequence")),
                }
            } else {
                // Advance full UTF-8 char
                let rest = core::str::from_utf8(&self.s[self.pos..])
                    .map_err(|_| EngineError::Malformed("invalid UTF-8 in JSON string"))?;
                let ch = rest
                    .chars()
                    .next()
                    .ok_or(EngineError::Malformed("unterminated JSON string"))?;
                out.push(ch);
                self.pos += ch.len_utf8();
            }
        }
        Err(EngineError::Malformed("unterminated JSON string"))
    }

    fn parse_hex4(&mut self) -> Result<u16> {
        let slice = self
            .s
            .get(self.pos..self.pos + 4)
            .ok_or(EngineError::Malformed("truncated \\uXXXX escape"))?;
        self.pos += 4;
        let mut v = 0u16;
        for &b in slice {
            let d = match b {
                b'0'..=b'9' => (b - b'0') as u16,
                b'a'..=b'f' => (b - b'a' + 10) as u16,
                b'A'..=b'F' => (b - b'A' + 10) as u16,
                _ => return Err(EngineError::Malformed("invalid hex digit in \\uXXXX")),
            };
            v = (v << 4) | d;
        }
        Ok(v)
    }

    fn parse_number(&mut self) -> Result<String> {
        let start = self.pos;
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
            _ => return Err(EngineError::Malformed("invalid JSON number")),
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(EngineError::Malformed("missing fractional digits in JSON number"));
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
                return Err(EngineError::Malformed("missing exponent digits in JSON number"));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        let s = core::str::from_utf8(&self.s[start..self.pos])
            .map_err(|_| EngineError::Malformed("invalid UTF-8 in JSON number"))?;
        Ok(String::from(s))
    }

    // --- Zero-AST streaming RFC 8259 validators (O(depth) RAM for multi-100MB payloads) ---

    fn skip_string(&mut self) -> Result<()> {
        if self.peek() != Some(b'"') {
            return Err(EngineError::Malformed("expected '\"'"));
        }
        self.pos += 1;
        while let Some(&b) = self.s.get(self.pos) {
            if b == b'"' {
                self.pos += 1;
                return Ok(());
            }
            if b < 0x20 {
                return Err(EngineError::Malformed("unescaped control character in JSON string"));
            }
            if b == b'\\' {
                self.pos += 1;
                let esc = *self
                    .s
                    .get(self.pos)
                    .ok_or(EngineError::Malformed("unterminated escape in JSON string"))?;
                self.pos += 1;
                match esc {
                    b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => {}
                    b'u' => {
                        let cp1 = self.parse_hex4()?;
                        if (0xD800..=0xDBFF).contains(&cp1) {
                            if self.s.get(self.pos..self.pos + 2) != Some(b"\\u") {
                                return Err(EngineError::Malformed("unpaired high surrogate in JSON string"));
                            }
                            self.pos += 2;
                            let cp2 = self.parse_hex4()?;
                            if !(0xDC00..=0xDFFF).contains(&cp2) {
                                return Err(EngineError::Malformed("invalid low surrogate in JSON string"));
                            }
                        } else if (0xDC00..=0xDFFF).contains(&cp1) {
                            return Err(EngineError::Malformed("unpaired low surrogate in JSON string"));
                        }
                    }
                    _ => return Err(EngineError::Malformed("invalid JSON escape sequence")),
                }
            } else {
                self.pos += 1;
            }
        }
        Err(EngineError::Malformed("unterminated JSON string"))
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
            _ => return Err(EngineError::Malformed("invalid JSON number")),
        }
        if self.peek() == Some(b'.') {
            self.pos += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(EngineError::Malformed("missing fractional digits in JSON number"));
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
                return Err(EngineError::Malformed("missing exponent digits in JSON number"));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.pos += 1;
            }
        }
        Ok(())
    }

    fn skip_value(&mut self, depth: usize) -> Result<()> {
        if depth > MAX_JSON_DEPTH {
            return Err(EngineError::Limit("JSON nesting depth exceeds 128"));
        }
        let b = self
            .peek()
            .ok_or(EngineError::Malformed("unexpected EOF expecting JSON value"))?;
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
                        return Err(EngineError::Malformed("expected ':' after object key"));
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
                        _ => return Err(EngineError::Malformed("expected ',' or '}' in JSON object")),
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
                        _ => return Err(EngineError::Malformed("expected ',' or ']' in JSON array")),
                    }
                }
            }
            b'"' => self.skip_string(),
            b't' => self.parse_literal(b"true"),
            b'f' => self.parse_literal(b"false"),
            b'n' => self.parse_literal(b"null"),
            b'-' | b'0'..=b'9' => self.skip_number(),
            _ => Err(EngineError::Malformed("unexpected byte in JSON value")),
        }
    }
}

/// Validate strict UTF-8 RFC 8259 FHIR Bundle JSON (`"resourceType":"Bundle"` + `"entry":[...]`)
/// in a single zero-AST streaming pass (`O(depth)` RAM, works on 100+ MiB Bundles!).
pub fn validate_bundle_json_streaming(input: &[u8]) -> Result<()> {
    if core::str::from_utf8(input).is_err() {
        return Err(EngineError::Malformed("input is not valid UTF-8"));
    }
    let mut p = Parser { s: input, pos: 0 };
    p.skip_ws();
    if p.peek() != Some(b'{') {
        return Err(EngineError::Malformed("bundle JSON must be a JSON object"));
    }
    p.pos += 1;
    p.skip_ws();
    let mut has_rt = false;
    let mut has_entry = false;
    if p.peek() != Some(b'}') {
        loop {
            p.skip_ws();
            if p.peek() != Some(b'"') {
                return Err(EngineError::Malformed("expected string key in JSON object"));
            }
            let key = p.parse_string()?;
            p.skip_ws();
            if p.peek() != Some(b':') {
                return Err(EngineError::Malformed("expected ':' after object key"));
            }
            p.pos += 1;
            p.skip_ws();
            if key == "resourceType" {
                if p.peek() == Some(b'"') {
                    let v = p.parse_string()?;
                    has_rt = v == "Bundle";
                } else {
                    has_rt = false;
                    p.skip_value(1)?;
                }
            } else if key == "entry" {
                has_entry = p.peek() == Some(b'[');
                p.skip_value(1)?;
            } else {
                p.skip_value(1)?;
            }
            p.skip_ws();
            match p.peek() {
                Some(b',') => p.pos += 1,
                Some(b'}') => {
                    p.pos += 1;
                    break;
                }
                _ => return Err(EngineError::Malformed("expected ',' or '}' in JSON object")),
            }
        }
    } else {
        p.pos += 1;
    }
    p.skip_ws();
    if p.pos != p.s.len() {
        return Err(EngineError::Malformed("trailing tokens after root JSON value"));
    }
    if !has_rt {
        return Err(EngineError::Malformed("JSON object missing resourceType:\"Bundle\""));
    }
    if !has_entry {
        return Err(EngineError::Malformed("Bundle JSON missing \"entry\" array"));
    }
    Ok(())
}

/// Validate a `{ bundle?, shlink? }` card-contents envelope in a single zero-AST streaming pass,
/// returning the raw UTF-8 byte slices of non-null `bundle` and `shlink` fields (`O(depth)` RAM).
pub fn extract_envelope_slices_streaming(input: &[u8]) -> Result<(Option<&[u8]>, Option<&[u8]>)> {
    if core::str::from_utf8(input).is_err() {
        return Err(EngineError::Malformed("input is not valid UTF-8"));
    }
    let mut p = Parser { s: input, pos: 0 };
    p.skip_ws();
    if p.peek() != Some(b'{') {
        return Err(EngineError::Malformed("input JSON must be a JSON object"));
    }
    p.pos += 1;
    p.skip_ws();

    let mut bundle_slice: Option<&[u8]> = None;
    let mut shlink_slice: Option<&[u8]> = None;
    let mut bundle_seen = 0usize;
    let mut shlink_seen = 0usize;
    let mut other_keys = 0usize;

    if p.peek() != Some(b'}') {
        loop {
            p.skip_ws();
            if p.peek() != Some(b'"') {
                return Err(EngineError::Malformed("expected string key in JSON object"));
            }
            let key = p.parse_string()?;
            p.skip_ws();
            if p.peek() != Some(b':') {
                return Err(EngineError::Malformed("expected ':' after object key"));
            }
            p.pos += 1;
            p.skip_ws();
            let v_start = p.pos;
            p.skip_value(1)?;
            let v_end = p.pos;
            let raw_val = &input[v_start..v_end];

            if key == "bundle" {
                bundle_seen += 1;
                if raw_val != b"null" {
                    bundle_slice = Some(raw_val);
                }
            } else if key == "shlink" {
                shlink_seen += 1;
                if raw_val != b"null" {
                    shlink_slice = Some(raw_val);
                }
            } else {
                other_keys += 1;
            }
            p.skip_ws();
            match p.peek() {
                Some(b',') => p.pos += 1,
                Some(b'}') => {
                    p.pos += 1;
                    break;
                }
                _ => return Err(EngineError::Malformed("expected ',' or '}' in JSON object")),
            }
        }
    } else {
        p.pos += 1;
    }
    p.skip_ws();
    if p.pos != p.s.len() {
        return Err(EngineError::Malformed("trailing tokens after root JSON value"));
    }
    if other_keys > 0 {
        if bundle_seen == 0 && shlink_seen == 0 {
            return Err(EngineError::Malformed(
                "expected card contents envelope {bundle?, shlink?}",
            ));
        }
        return Err(EngineError::Malformed(
            "unknown field in card contents envelope {bundle?, shlink?}",
        ));
    }
    if bundle_seen > 1 {
        return Err(EngineError::Malformed("duplicate \"bundle\" field"));
    }
    if shlink_seen > 1 {
        return Err(EngineError::Malformed("duplicate \"shlink\" field"));
    }
    if bundle_slice.is_none() && shlink_slice.is_none() {
        return Err(EngineError::Malformed(
            "expected card contents envelope {bundle?, shlink?}",
        ));
    }
    Ok((bundle_slice, shlink_slice))
}
