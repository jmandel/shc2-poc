//! Exact JSON text boundary (`SPEC.md` §4.1).
//!
//! `serde_json` (built with `arbitrary_precision`) keeps every number's digits (`5.50`, `-0`,
//! big integers) but rewrites exponent spellings (`1e2` and `1E2` both become `1e+2`). The card
//! must reproduce the input text's numbers exactly, so the WASM entry points read and write JSON
//! through these two functions:
//!
//! - A number whose `serde_json` text differs from its source text is carried inside the engine
//!   as the string `"\u{1F}#" + source text`.
//! - A string that starts with U+001F is carried with one extra leading U+001F, so it can never be
//!   mistaken for such a number.
//!
//! `to_json_exact` undoes both. Both strings are ordinary literal text to the codec.

use crate::{Error, Result};
use serde_json::{Map, Number, Value};

pub(crate) const MAX_JSON_DEPTH: usize = 128;

const NUM_MARK: &str = "\u{1F}#";

/// Parses JSON text into a `Value`, keeping every number's source spelling (see module docs).
pub fn parse_json_exact(text: &str) -> Result<Value> {
    let mut p = Parser { b: text.as_bytes(), s: text, i: 0 };
    p.ws();
    let v = p.value(0)?;
    p.ws();
    if p.i != p.b.len() {
        return Err(Error::Format(format!("invalid JSON: trailing characters at {}", p.i)));
    }
    Ok(v)
}

/// Writes a `Value` as compact JSON text (members in key order), restoring numbers carried by
/// `parse_json_exact` with their source spelling.
pub fn to_json_exact(v: &Value) -> String {
    let mut out = String::new();
    write(v, &mut out);
    out
}

fn write(v: &Value, out: &mut String) {
    match v {
        Value::String(s) => {
            // Decoded strings can originate outside parse_json_exact. Only a
            // complete JSON number may bypass string quoting.
            if let Some(num) = s.strip_prefix(NUM_MARK).filter(|n| {
                let mut parser = Parser { b: n.as_bytes(), s: n, i: 0 };
                parser.number().is_ok() && parser.i == n.len()
            }) {
                out.push_str(num);
            } else {
                let real = if s.starts_with("\u{1F}\u{1F}") { &s[1..] } else { s.as_str() };
                out.push_str(&serde_json::to_string(real).unwrap_or_default());
            }
        }
        Value::Array(a) => {
            out.push('[');
            for (i, x) in a.iter().enumerate() {
                if i > 0 { out.push(','); }
                write(x, out);
            }
            out.push(']');
        }
        Value::Object(m) => {
            out.push('{');
            for (i, (k, x)) in m.iter().enumerate() {
                if i > 0 { out.push(','); }
                out.push_str(&serde_json::to_string(k).unwrap_or_default());
                out.push(':');
                write(x, out);
            }
            out.push('}');
        }
        other => out.push_str(&other.to_string()),
    }
}

struct Parser<'a> {
    b: &'a [u8],
    s: &'a str,
    i: usize,
}

impl Parser<'_> {
    fn err(&self, what: &str) -> Error {
        Error::Format(format!("invalid JSON: {what} at {}", self.i))
    }

    fn ws(&mut self) {
        while self.i < self.b.len() && matches!(self.b[self.i], b' ' | b'\t' | b'\n' | b'\r') {
            self.i += 1;
        }
    }

    fn value(&mut self, depth: usize) -> Result<Value> {
        if depth > MAX_JSON_DEPTH {
            return Err(self.err("nesting too deep"));
        }
        match self.b.get(self.i) {
            Some(b'{') => {
                self.i += 1;
                let mut m = Map::new();
                self.ws();
                if self.b.get(self.i) == Some(&b'}') {
                    self.i += 1;
                    return Ok(Value::Object(m));
                }
                loop {
                    self.ws();
                    let k = self.string()?;
                    self.ws();
                    if self.b.get(self.i) != Some(&b':') { return Err(self.err("expected ':'")); }
                    self.i += 1;
                    self.ws();
                    let v = self.value(depth + 1)?;
                    m.insert(k, v);
                    self.ws();
                    match self.b.get(self.i) {
                        Some(b',') => self.i += 1,
                        Some(b'}') => { self.i += 1; return Ok(Value::Object(m)); }
                        _ => return Err(self.err("expected ',' or '}'")),
                    }
                }
            }
            Some(b'[') => {
                self.i += 1;
                let mut a = Vec::new();
                self.ws();
                if self.b.get(self.i) == Some(&b']') {
                    self.i += 1;
                    return Ok(Value::Array(a));
                }
                loop {
                    self.ws();
                    a.push(self.value(depth + 1)?);
                    self.ws();
                    match self.b.get(self.i) {
                        Some(b',') => self.i += 1,
                        Some(b']') => { self.i += 1; return Ok(Value::Array(a)); }
                        _ => return Err(self.err("expected ',' or ']'")),
                    }
                }
            }
            Some(b'"') => {
                let s = self.string()?;
                Ok(Value::String(if s.starts_with('\u{1F}') { format!("\u{1F}{s}") } else { s }))
            }
            Some(b't') => self.lit("true", Value::Bool(true)),
            Some(b'f') => self.lit("false", Value::Bool(false)),
            Some(b'n') => self.lit("null", Value::Null),
            Some(b'-' | b'0'..=b'9') => self.number(),
            _ => Err(self.err("unexpected character")),
        }
    }

    fn lit(&mut self, word: &str, v: Value) -> Result<Value> {
        if self.s[self.i..].starts_with(word) {
            self.i += word.len();
            Ok(v)
        } else {
            Err(self.err("bad literal"))
        }
    }

    fn string(&mut self) -> Result<String> {
        if self.b.get(self.i) != Some(&b'"') { return Err(self.err("expected string")); }
        let st = self.i;
        self.i += 1;
        while self.i < self.b.len() && self.b[self.i] != b'"' {
            if self.b[self.i] == b'\\' { self.i += 1; }
            self.i += 1;
        }
        if self.i >= self.b.len() { return Err(self.err("unterminated string")); }
        self.i += 1;
        serde_json::from_str::<String>(&self.s[st..self.i]).map_err(|e| Error::Format(format!("invalid JSON string: {e}")))
    }

    fn number(&mut self) -> Result<Value> {
        let st = self.i;
        let digits = |p: &mut Self| { let s = p.i; while p.i < p.b.len() && p.b[p.i].is_ascii_digit() { p.i += 1; } p.i - s };
        if self.b.get(self.i) == Some(&b'-') { self.i += 1; }
        match self.b.get(self.i) {
            Some(b'0') => self.i += 1,
            Some(b'1'..=b'9') => { digits(self); }
            _ => return Err(self.err("bad number")),
        }
        if self.b.get(self.i) == Some(&b'.') {
            self.i += 1;
            if digits(self) == 0 { return Err(self.err("bad fraction")); }
        }
        if matches!(self.b.get(self.i), Some(b'e' | b'E')) {
            self.i += 1;
            if matches!(self.b.get(self.i), Some(b'+' | b'-')) { self.i += 1; }
            if digits(self) == 0 { return Err(self.err("bad exponent")); }
        }
        let text = &self.s[st..self.i];
        let n: Number = text.parse().map_err(|_| self.err("bad number"))?;
        Ok(if n.to_string() == text { Value::Number(n) } else { Value::String(format!("{NUM_MARK}{text}")) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn number_marker_cannot_emit_other_json() {
        for suffix in ["", "null", "1,2", "01", "1e", " 1", "2 ", "{}", "1.2.3"] {
            let value = Value::String(format!("{NUM_MARK}{suffix}"));
            assert_eq!(serde_json::from_str::<Value>(&to_json_exact(&value)).unwrap(), value);
        }
        let value = Value::String(format!("{NUM_MARK}-1.0E+2"));
        assert_eq!(to_json_exact(&value), "-1.0E+2");
    }

    #[test]
    fn exact_text_round_trip() {
        for t in [
            r#"{"a":5.50,"b":1e2,"c":1E+2,"d":-0,"e":12345678901234567890123,"f":1e+2,"g":-0.0}"#,
            r#"["\u001f#1","\u001fx","plain",true,false,null,0,-1.25e-7]"#,
            r#"{"x":{"y":[1,2,{"z":"\u001f\u001f"}]}}"#,
        ] {
            let v = parse_json_exact(t).unwrap();
            assert_eq!(to_json_exact(&v), t);
        }
        assert!(parse_json_exact("01").is_err());
        assert!(parse_json_exact("[1,]").is_err());
        assert!(parse_json_exact("{\"a\":1} x").is_err());
    }
}
