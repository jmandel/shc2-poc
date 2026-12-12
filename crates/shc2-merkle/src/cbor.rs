//! Deterministic Canonical RFC 8949 Section 4.2 CBOR encoder/decoder.

use crate::{Error, Result};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{Map, Number, Value};

#[derive(Clone, Debug, PartialEq)]
pub enum CborVal {
    Null,
    Bool(bool),
    Int(i128),
    Float(f64),
    /// A JSON number kept as its exact text (tag `TAG_JSON_NUMBER` around a text string), used
    /// when neither an integer nor an `f64` reproduces the lexeme (`5.50`, `1e2`, `-0`, big integers).
    NumText(String),
    Bytes(Vec<u8>),
    Text(String),
    Array(Vec<CborVal>),
    Map(Vec<(CborVal, CborVal)>),
}

/// CBOR tag wrapping a JSON number's exact text.
pub const TAG_JSON_NUMBER: u64 = 280;

/// A raw pool adds one array around a JSON value. Exact numeric spellings
/// may add one more CBOR level for the text inside a tag.
const MAX_CBOR_DEPTH: usize = crate::json_text::MAX_JSON_DEPTH + 2;

pub fn encode_canonical<T: Serialize>(value: &T) -> Result<Vec<u8>> {
    let jv = serde_json::to_value(value).map_err(|e| Error::Cbor(e.to_string()))?;
    to_cbor_bytes(&json_to_cbor(&jv))
}

pub fn decode_canonical<T: DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    let jv = cbor_to_json(&decode_cbor(bytes)?)?;
    serde_json::from_value(jv).map_err(|e| Error::Cbor(e.to_string()))
}

pub fn to_cbor_bytes(val: &CborVal) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    encode_val(val, &mut out, 0)?;
    Ok(out)
}

pub fn decode_cbor(bytes: &[u8]) -> Result<CborVal> {
    let mut pos = 0;
    let val = decode_item(bytes, &mut pos, 0)?;
    if pos != bytes.len() {
        return Err(Error::Cbor("trailing bytes after CBOR root".into()));
    }
    Ok(val)
}

pub fn json_to_cbor(v: &Value) -> CborVal {
    match v {
        Value::Null => CborVal::Null,
        Value::Bool(b) => CborVal::Bool(*b),
        Value::Number(n) => {
            // Integer if the text is a plain integer in CBOR range, else `f64` if that reproduces
            // the text exactly, else the text itself.
            let t = n.to_string();
            if let Some(i) = t.parse::<i128>().ok().filter(|i| i.to_string() == t && *i >= -(u64::MAX as i128) - 1 && *i <= u64::MAX as i128) { CborVal::Int(i) }
            else if let Some(f) = t.parse::<f64>().ok().filter(|f| f.is_finite() && !(*f == 0.0 && f.is_sign_negative()) && Number::from_f64(*f).is_some_and(|x| x.to_string() == t)) { CborVal::Float(f) }
            else { CborVal::NumText(t) }
        }
        Value::String(s) => CborVal::Text(s.clone()),
        Value::Array(a) => CborVal::Array(a.iter().map(json_to_cbor).collect()),
        Value::Object(m) => CborVal::Map(m.iter().map(|(k, v)| (CborVal::Text(k.clone()), json_to_cbor(v))).collect()),
    }
}

pub fn cbor_to_json(v: &CborVal) -> Result<Value> {
    match v {
        CborVal::Null => Ok(Value::Null),
        CborVal::Bool(b) => Ok(Value::Bool(*b)),
        CborVal::Int(i) => {
            if *i >= 0 && *i <= u64::MAX as i128 { Ok(Value::Number(Number::from(*i as u64))) }
            else if *i >= i64::MIN as i128 && *i <= i64::MAX as i128 { Ok(Value::Number(Number::from(*i as i64))) }
            else { i.to_string().parse::<Number>().map(Value::Number).map_err(|_| Error::Cbor("bad CBOR int".into())) }
        }
        CborVal::Float(f) => Number::from_f64(*f).map(Value::Number).ok_or_else(|| Error::Cbor("non-finite float".into())),
        CborVal::NumText(t) => t.parse::<Number>().map(Value::Number).map_err(|_| Error::Cbor("bad JSON number text".into())),
        CborVal::Bytes(b) => Ok(Value::Array(b.iter().map(|&x| Value::Number(Number::from(x))).collect())),
        CborVal::Text(s) => Ok(Value::String(s.clone())),
        CborVal::Array(a) => Ok(Value::Array(a.iter().map(cbor_to_json).collect::<Result<_>>()?)),
        CborVal::Map(pairs) => {
            let mut m = Map::new();
            for (k, val) in pairs {
                let CborVal::Text(ks) = k else { return Err(Error::Cbor("non-string CBOR map key".into())); };
                m.insert(ks.clone(), cbor_to_json(val)?);
            }
            Ok(Value::Object(m))
        }
    }
}

fn write_head(major: u8, val: u64, out: &mut Vec<u8>) {
    let m = major << 5;
    if val <= 23 { out.push(m | val as u8); }
    else if val <= u8::MAX as u64 { out.extend_from_slice(&[m | 24, val as u8]); }
    else if val <= u16::MAX as u64 { out.push(m | 25); out.extend_from_slice(&(val as u16).to_be_bytes()); }
    else if val <= u32::MAX as u64 { out.push(m | 26); out.extend_from_slice(&(val as u32).to_be_bytes()); }
    else { out.push(m | 27); out.extend_from_slice(&val.to_be_bytes()); }
}

fn encode_val(val: &CborVal, out: &mut Vec<u8>, depth: usize) -> Result<()> {
    if depth > MAX_CBOR_DEPTH || (depth == MAX_CBOR_DEPTH && matches!(val, CborVal::NumText(_))) {
        return Err(Error::Cbor("depth limit".into()));
    }
    match val {
        CborVal::Null => out.push(0xF6),
        CborVal::Bool(b) => out.push(if *b { 0xF5 } else { 0xF4 }),
        CborVal::Int(i) if *i >= 0 => {
            if *i > u64::MAX as i128 { return Err(Error::Cbor("int > u64::MAX".into())); }
            write_head(0, *i as u64, out);
        }
        CborVal::Int(i) => {
            let neg = (-1i128).checked_sub(*i).ok_or_else(|| Error::Cbor("int underflow".into()))?;
            if neg > u64::MAX as i128 { return Err(Error::Cbor("int < -u64-1".into())); }
            write_head(1, neg as u64, out);
        }
        CborVal::Float(f) => {
            if !f.is_finite() { return Err(Error::Cbor("non-finite float".into())); }
            out.push(0xFB);
            out.extend_from_slice(&(if *f == 0.0 { 0u64 } else { f.to_bits() }).to_be_bytes());
        }
        CborVal::NumText(t) => { write_head(6, TAG_JSON_NUMBER, out); write_head(3, t.len() as u64, out); out.extend_from_slice(t.as_bytes()); }
        CborVal::Bytes(b) => { write_head(2, b.len() as u64, out); out.extend_from_slice(b); }
        CborVal::Text(s) => { write_head(3, s.len() as u64, out); out.extend_from_slice(s.as_bytes()); }
        CborVal::Array(a) => {
            write_head(4, a.len() as u64, out);
            for item in a { encode_val(item, out, depth + 1)?; }
        }
        CborVal::Map(pairs) => {
            let mut enc: Vec<(Vec<u8>, Vec<u8>)> = Vec::with_capacity(pairs.len());
            for (k, v) in pairs {
                let (mut kb, mut vb) = (Vec::new(), Vec::new());
                encode_val(k, &mut kb, depth + 1)?;
                encode_val(v, &mut vb, depth + 1)?;
                enc.push((kb, vb));
            }
            enc.sort_by(|a, b| a.0.cmp(&b.0)); // RFC 8949 §4.2.1
            write_head(5, enc.len() as u64, out);
            for (kb, vb) in enc { out.extend_from_slice(&kb); out.extend_from_slice(&vb); }
        }
    }
    Ok(())
}

fn read_u(buf: &[u8], pos: &mut usize, ai: u8) -> Result<u64> {
    if ai <= 23 { return Ok(ai as u64); }
    let n = match ai { 24 => 1, 25 => 2, 26 => 4, 27 => 8, _ => return Err(Error::Cbor(format!("bad ai {ai}"))) };
    if *pos + n > buf.len() { return Err(Error::Cbor("unexpected EOF".into())); }
    let s = &buf[*pos..*pos + n];
    *pos += n;
    Ok(match n {
        1 => s[0] as u64,
        2 => u16::from_be_bytes([s[0], s[1]]) as u64,
        4 => u32::from_be_bytes([s[0], s[1], s[2], s[3]]) as u64,
        _ => u64::from_be_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]),
    })
}

fn decode_item(buf: &[u8], pos: &mut usize, depth: usize) -> Result<CborVal> {
    if depth > MAX_CBOR_DEPTH || *pos >= buf.len() { return Err(Error::Cbor("EOF or depth limit".into())); }
    let head = buf[*pos];
    *pos += 1;
    let (major, ai) = (head >> 5, head & 0x1F);
    match major {
        0 => Ok(CborVal::Int(read_u(buf, pos, ai)? as i128)),
        1 => Ok(CborVal::Int(-1 - read_u(buf, pos, ai)? as i128)),
        2 => {
            let len = usize::try_from(read_u(buf, pos, ai)?).map_err(|_| Error::Cbor("length overflow".into()))?;
            if len > buf.len() - *pos { return Err(Error::Cbor("EOF in bytes".into())); }
            let b = buf[*pos..*pos + len].to_vec();
            *pos += len;
            Ok(CborVal::Bytes(b))
        }
        3 => {
            let len = usize::try_from(read_u(buf, pos, ai)?).map_err(|_| Error::Cbor("length overflow".into()))?;
            if len > buf.len() - *pos { return Err(Error::Cbor("EOF in text".into())); }
            let s = std::str::from_utf8(&buf[*pos..*pos + len]).map_err(|_| Error::Cbor("bad UTF-8".into()))?.to_owned();
            *pos += len;
            Ok(CborVal::Text(s))
        }
        4 => {
            let len = usize::try_from(read_u(buf, pos, ai)?).map_err(|_| Error::Cbor("length overflow".into()))?;
            if len > buf.len() - *pos { return Err(Error::Cbor("array length overflow".into())); }
            let mut items = Vec::with_capacity(len.min(1024));
            for _ in 0..len { items.push(decode_item(buf, pos, depth + 1)?); }
            Ok(CborVal::Array(items))
        }
        5 => {
            let len = usize::try_from(read_u(buf, pos, ai)?).map_err(|_| Error::Cbor("length overflow".into()))?;
            if len > (buf.len() - *pos) / 2 { return Err(Error::Cbor("map length overflow".into())); }
            let mut pairs = Vec::with_capacity(len.min(1024));
            for _ in 0..len { pairs.push((decode_item(buf, pos, depth + 1)?, decode_item(buf, pos, depth + 1)?)); }
            Ok(CborVal::Map(pairs))
        }
        6 => {
            let tag = read_u(buf, pos, ai)?;
            match (tag, decode_item(buf, pos, depth + 1)?) {
                (TAG_JSON_NUMBER, CborVal::Text(t)) => Ok(CborVal::NumText(t)),
                _ => Err(Error::Cbor(format!("unsupported tag {tag}"))),
            }
        }
        7 => match ai {
            20 => Ok(CborVal::Bool(false)),
            21 => Ok(CborVal::Bool(true)),
            22 | 23 => Ok(CborVal::Null),
            26 if *pos + 4 <= buf.len() => {
                let f = f32::from_be_bytes(buf[*pos..*pos + 4].try_into().unwrap());
                *pos += 4;
                Ok(CborVal::Float(f as f64))
            }
            27 if *pos + 8 <= buf.len() => {
                let f = f64::from_be_bytes(buf[*pos..*pos + 8].try_into().unwrap());
                *pos += 8;
                Ok(CborVal::Float(f))
            }
            _ => Err(Error::Cbor(format!("unsupported simple/float {ai}"))),
        },
        _ => Err(Error::Cbor(format!("unsupported major {major}"))),
    }
}
