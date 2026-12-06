//! Shared `#![no_std]`, `#[forbid(unsafe_code)]`, zero-float, zero-panic strict closed
//! FHIR R4 `Bundle` parser and datatype validator for Full FHIR Lockdown SHC2 codecs.
//!
//! Parses a UTF-8 JSON payload into a compact arena-backed [`JsonDoc`] (using [`Mem`], [`Buf`],
//! and [`Av`], requiring zero heap allocator and zero floats), validates the single canonical
//! card-contents envelope (`{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }`), enforces
//! closed-object key allowlists and primitive-extension guards, indexes `Bundle.entry[]`
//! references (`fullUrl` and `ResourceType/id`), and provides strict parsers for common FHIR R4
//! datatypes.

use crate::json::{JsonReader, MAX_JSON_DEPTH};
use crate::mem::*;
use crate::shlink::{
    base64url_decode_32, emit_shlink_json, ShlInput, MAX_SHL_EXP, MAX_SHL_FLAG_LEN,
    MAX_SHL_LABEL_LEN, MAX_SHL_URL_LEN,
};

pub const MAX_DOC_NODES: usize = 524_288;
pub const MAX_BUNDLE_ENTRIES: usize = 8_192;
pub const MAX_JSON_STR_LEN: usize = 262_144;
pub const MAX_JSON_KEY_LEN: usize = 128;

pub const CODEC_PROVENANCE_SYSTEM: &str = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
pub const CODEC_DERIVED_CODE: &str = "codec-derived";
pub const DAR_EXTENSION_URL: &str = "http://hl7.org/fhir/StructureDefinition/data-absent-reason";

#[inline]
fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

#[inline]
fn fnv1a_64_pair(a: &[u8], b: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &c in a {
        h ^= c as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h ^= b'/' as u64;
    h = h.wrapping_mul(0x0000_0100_0000_01b3);
    for &c in b {
        h ^= c as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/* -------------------------------------------------------------------------- */
/* Arena-backed, zero-float, zero-panic JSON DOM (`JsonDoc`)                  */
/* -------------------------------------------------------------------------- */

/// Index of a JSON node inside a [`JsonDoc`].
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub struct NodeId(pub u32);
impl Pod for NodeId {}

/// JSON value kind tag.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
#[repr(u8)]
pub enum JKind {
    Null = 0,
    Bool = 1,
    Number = 2,
    String = 3,
    Array = 4,
    Object = 5,
}

/// Compact arena-backed JSON value node (`Pod`, zero floats).
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub struct JVal {
    pub kind: u8,
    pub bool_val: bool,
    /// `StrRef.off` for String/Number; start index into `elems`/`fields` for Array/Object.
    pub start: u32,
    /// `StrRef.len` for String/Number; element/field count for Array/Object.
    pub len: u32,
    /// Exact decimal representation for Number nodes (zero floating-point math).
    pub dec: Decimal,
}
impl Pod for JVal {}

/// Single `(key, value)` entry inside a JSON object.
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub struct JField {
    pub key: StrRef,
    pub val: NodeId,
}
impl Pod for JField {}

/// Parsed, arena-backed JSON document with contiguous object field slices and array element slices.
///
/// Guarantees valid UTF-8, bounded nesting (`MAX_JSON_DEPTH`), bounded node count (`MAX_DOC_NODES`),
/// zero duplicate keys in any object, strict RFC 8259 numbers (zero floats), and no trailing tokens.
pub struct JsonDoc {
    pub pool: Buf,
    pub nodes: Av<JVal>,
    pub fields: Av<JField>,
    pub elems: Av<NodeId>,
    pub root: NodeId,
}

struct DomParser<'a, M: Mem> {
    jr: JsonReader<'a>,
    mem: &'a mut M,
    pool: Buf,
    nodes: Av<JVal>,
    fields: Av<JField>,
    elems: Av<NodeId>,
    tmp_fields: Av<JField>,
    tmp_elems: Av<NodeId>,
    depth: usize,
}

impl<'a, M: Mem> DomParser<'a, M> {
    fn push_node(&mut self, v: JVal) -> R<NodeId> {
        if self.nodes.n >= MAX_DOC_NODES {
            return Err(limit("JSON document exceeds node limit"));
        }
        let id = NodeId(self.nodes.n as u32);
        self.nodes.push(self.mem, v)?;
        Ok(id)
    }

    fn parse_value(&mut self) -> R<NodeId> {
        match self.jr.peek() {
            Some(b'n') => {
                if !self.jr.eat_null()? {
                    return Err(malformed("expected null"));
                }
                self.push_node(JVal {
                    kind: JKind::Null as u8,
                    ..JVal::default()
                })
            }
            Some(b't') | Some(b'f') => {
                let b = self.jr.parse_bool()?;
                self.push_node(JVal {
                    kind: JKind::Bool as u8,
                    bool_val: b,
                    ..JVal::default()
                })
            }
            Some(b'"') => {
                let r = self.jr.parse_str(self.mem, &mut self.pool, MAX_JSON_STR_LEN)?;
                self.push_node(JVal {
                    kind: JKind::String as u8,
                    start: r.off,
                    len: r.len,
                    ..JVal::default()
                })
            }
            Some(b'-') | Some(b'0'..=b'9') => {
                self.jr.skip_ws();
                let p0 = self.jr.p;
                let dec = self.jr.parse_decimal()?;
                let p1 = self.jr.p;
                let raw = self.jr.s.get(p0..p1).unwrap_or(&[]);
                let r = self.pool.push_str(self.mem, raw)?;
                self.push_node(JVal {
                    kind: JKind::Number as u8,
                    start: r.off,
                    len: r.len,
                    dec,
                    ..JVal::default()
                })
            }
            Some(b'[') => self.parse_array(),
            Some(b'{') => self.parse_object(),
            _ => Err(malformed("unexpected JSON token")),
        }
    }

    fn parse_array(&mut self) -> R<NodeId> {
        if self.depth >= MAX_JSON_DEPTH {
            return Err(limit("JSON nesting depth exceeds limit"));
        }
        self.depth += 1;
        let res = self.parse_array_inner();
        self.depth -= 1;
        res
    }

    fn parse_array_inner(&mut self) -> R<NodeId> {
        self.jr.expect(b'[')?;
        let base = self.tmp_elems.n;
        if self.jr.peek() == Some(b']') {
            self.jr.p += 1;
            return self.push_node(JVal {
                kind: JKind::Array as u8,
                start: self.elems.n as u32,
                len: 0,
                ..JVal::default()
            });
        }
        loop {
            let child = self.parse_value()?;
            self.tmp_elems.push(self.mem, child)?;
            match self.jr.peek() {
                Some(b',') => {
                    self.jr.p += 1;
                }
                Some(b']') => {
                    self.jr.p += 1;
                    break;
                }
                _ => return Err(malformed("expected ',' or ']' in JSON array")),
            }
        }
        let start = self.elems.n as u32;
        let count = self.tmp_elems.n.saturating_sub(base);
        for i in 0..count {
            let elem = self.tmp_elems.get(base + i);
            self.elems.push(self.mem, elem)?;
        }
        self.tmp_elems.n = base;
        self.push_node(JVal {
            kind: JKind::Array as u8,
            start,
            len: count as u32,
            ..JVal::default()
        })
    }

    fn parse_object(&mut self) -> R<NodeId> {
        if self.depth >= MAX_JSON_DEPTH {
            return Err(limit("JSON nesting depth exceeds limit"));
        }
        self.depth += 1;
        let res = self.parse_object_inner();
        self.depth -= 1;
        res
    }

    fn parse_object_inner(&mut self) -> R<NodeId> {
        self.jr.expect(b'{')?;
        let base = self.tmp_fields.n;
        if self.jr.peek() == Some(b'}') {
            self.jr.p += 1;
            return self.push_node(JVal {
                kind: JKind::Object as u8,
                start: self.fields.n as u32,
                len: 0,
                ..JVal::default()
            });
        }
        loop {
            let key = self.jr.parse_str(self.mem, &mut self.pool, MAX_JSON_KEY_LEN)?;
            // Reject duplicate keys within the same JSON object
            let key_bytes = self.pool.slice_ref(key);
            let mut dup = false;
            for i in base..self.tmp_fields.n {
                let prev = self.tmp_fields.get(i);
                if self.pool.slice_ref(prev.key) == key_bytes {
                    dup = true;
                    break;
                }
            }
            if dup {
                return Err(malformed("duplicate JSON key"));
            }
            self.jr.expect(b':')?;
            let val = self.parse_value()?;
            self.tmp_fields.push(self.mem, JField { key, val })?;
            match self.jr.peek() {
                Some(b',') => {
                    self.jr.p += 1;
                }
                Some(b'}') => {
                    self.jr.p += 1;
                    break;
                }
                _ => return Err(malformed("expected ',' or '}' in JSON object")),
            }
        }
        let start = self.fields.n as u32;
        let count = self.tmp_fields.n.saturating_sub(base);
        for i in 0..count {
            let f = self.tmp_fields.get(base + i);
            self.fields.push(self.mem, f)?;
        }
        self.tmp_fields.n = base;
        self.push_node(JVal {
            kind: JKind::Object as u8,
            start,
            len: count as u32,
            ..JVal::default()
        })
    }
}

impl JsonDoc {
    /// Parse a strict UTF-8 JSON document into an arena-backed [`JsonDoc`].
    pub fn parse<M: Mem>(mem: &mut M, inp: &[u8]) -> R<Self> {
        if !is_valid_utf8(inp) {
            return Err(malformed("input is not valid UTF-8"));
        }
        let init_pool = inp.len().clamp(256, 65_536);
        let pool = Buf::new(mem, init_pool)?;
        let nodes = Av::with_cap(mem, 64)?;
        let fields = Av::with_cap(mem, 64)?;
        let elems = Av::with_cap(mem, 64)?;
        let tmp_fields = Av::with_cap(mem, 32)?;
        let tmp_elems = Av::with_cap(mem, 32)?;
        let mut p = DomParser {
            jr: JsonReader::new(inp),
            mem,
            pool,
            nodes,
            fields,
            elems,
            tmp_fields,
            tmp_elems,
            depth: 0,
        };
        let root = p.parse_value()?;
        p.jr.ensure_eof()?;
        Ok(Self {
            pool: p.pool,
            nodes: p.nodes,
            fields: p.fields,
            elems: p.elems,
            root,
        })
    }

    #[inline]
    pub fn node(&self, id: NodeId) -> JVal {
        self.nodes.get(id.0 as usize)
    }

    pub fn kind(&self, id: NodeId) -> JKind {
        match self.node(id).kind {
            0 => JKind::Null,
            1 => JKind::Bool,
            2 => JKind::Number,
            3 => JKind::String,
            4 => JKind::Array,
            5 => JKind::Object,
            _ => JKind::Null,
        }
    }

    pub fn is_null(&self, id: NodeId) -> bool {
        self.node(id).kind == JKind::Null as u8
    }

    pub fn as_bool(&self, id: NodeId) -> Option<bool> {
        let n = self.node(id);
        if n.kind == JKind::Bool as u8 {
            Some(n.bool_val)
        } else {
            None
        }
    }

    pub fn as_str_ref(&self, id: NodeId) -> Option<StrRef> {
        let n = self.node(id);
        if n.kind == JKind::String as u8 {
            Some(StrRef { off: n.start, len: n.len })
        } else {
            None
        }
    }

    pub fn str_from_ref(&self, r: StrRef) -> &str {
        core::str::from_utf8(self.pool.slice_ref(r)).unwrap_or("")
    }

    pub fn as_bytes(&self, id: NodeId) -> Option<&[u8]> {
        let r = self.as_str_ref(id)?;
        Some(self.pool.slice_ref(r))
    }

    pub fn as_str(&self, id: NodeId) -> Option<&str> {
        let b = self.as_bytes(id)?;
        core::str::from_utf8(b).ok()
    }

    /// Exact raw JSON number slice (zero float loss).
    pub fn as_number_str(&self, id: NodeId) -> Option<&str> {
        let n = self.node(id);
        if n.kind == JKind::Number as u8 {
            let b = self.pool.slice_ref(StrRef { off: n.start, len: n.len });
            core::str::from_utf8(b).ok()
        } else {
            None
        }
    }

    /// Exact zero-float [`Decimal`] value for a JSON number node.
    pub fn as_decimal(&self, id: NodeId) -> Option<Decimal> {
        let n = self.node(id);
        if n.kind == JKind::Number as u8 {
            Some(n.dec)
        } else {
            None
        }
    }

    /// Parse a canonical non-negative JSON integer (rejects decimal points, exponents, and negatives).
    pub fn as_strict_u64(&self, id: NodeId) -> Option<u64> {
        let raw = self.as_number_str(id)?.as_bytes();
        if raw.is_empty() {
            return None;
        }
        if raw.len() == 1 && at(raw, 0) == b'0' {
            return Some(0);
        }
        if at(raw, 0) == b'0' || at(raw, 0) == b'-' {
            return None;
        }
        let mut v = 0u64;
        for &c in raw {
            if !c.is_ascii_digit() {
                return None;
            }
            v = v.checked_mul(10)?.checked_add((c - b'0') as u64)?;
        }
        Some(v)
    }

    /// Parse a canonical signed JSON integer (rejects decimal points, exponents, and `-0`).
    pub fn as_strict_i64(&self, id: NodeId) -> Option<i64> {
        let raw = self.as_number_str(id)?.as_bytes();
        if raw.is_empty() {
            return None;
        }
        let (neg, digits) = if at(raw, 0) == b'-' {
            let d = raw.get(1..)?;
            if d.is_empty() || (d.len() == 1 && at(d, 0) == b'0') {
                return None;
            }
            (true, d)
        } else {
            (false, raw)
        };
        if digits.len() > 1 && at(digits, 0) == b'0' {
            return None;
        }
        let mut mag = 0u64;
        for &c in digits {
            if !c.is_ascii_digit() {
                return None;
            }
            mag = mag.checked_mul(10)?.checked_add((c - b'0') as u64)?;
        }
        if neg {
            if mag == (i64::MAX as u64) + 1 {
                Some(i64::MIN)
            } else if mag <= i64::MAX as u64 {
                Some(-(mag as i64))
            } else {
                None
            }
        } else if mag <= i64::MAX as u64 {
            Some(mag as i64)
        } else {
            None
        }
    }

    pub fn as_array(&self, id: NodeId) -> Option<&[NodeId]> {
        let n = self.node(id);
        if n.kind == JKind::Array as u8 {
            let s = n.start as usize;
            let e = s.saturating_add(n.len as usize);
            self.elems.as_slice().get(s..e)
        } else {
            None
        }
    }

    pub fn as_object(&self, id: NodeId) -> Option<&[JField]> {
        let n = self.node(id);
        if n.kind == JKind::Object as u8 {
            let s = n.start as usize;
            let e = s.saturating_add(n.len as usize);
            self.fields.as_slice().get(s..e)
        } else {
            None
        }
    }

    pub fn field_key_bytes(&self, f: JField) -> &[u8] {
        self.pool.slice_ref(f.key)
    }

    pub fn field_key(&self, f: JField) -> &str {
        core::str::from_utf8(self.field_key_bytes(f)).unwrap_or("")
    }

    pub fn get(&self, obj: NodeId, key: &str) -> Option<NodeId> {
        let fields = self.as_object(obj)?;
        let kb = key.as_bytes();
        for &f in fields {
            if self.field_key_bytes(f) == kb {
                return Some(f.val);
            }
        }
        None
    }

    pub fn get_str(&self, obj: NodeId, key: &str) -> Option<&str> {
        self.as_str(self.get(obj, key)?)
    }

    pub fn get_bool(&self, obj: NodeId, key: &str) -> Option<bool> {
        self.as_bool(self.get(obj, key)?)
    }

    pub fn get_array(&self, obj: NodeId, key: &str) -> Option<&[NodeId]> {
        self.as_array(self.get(obj, key)?)
    }

    pub fn get_object(&self, obj: NodeId, key: &str) -> Option<NodeId> {
        let v = self.get(obj, key)?;
        if self.kind(v) == JKind::Object {
            Some(v)
        } else {
            None
        }
    }

    /// Read a required non-empty string property bounded by `max_len` UTF-8 bytes.
    pub fn req_str(&self, obj: NodeId, key: &str, max_len: usize) -> R<&str> {
        let val = self.get(obj, key).ok_or(malformed("missing required string field"))?;
        let s = self.as_str(val).ok_or(malformed("expected JSON string"))?;
        if s.is_empty() {
            return Err(malformed("string field must not be empty"));
        }
        if s.len() > max_len {
            return Err(limit("string field exceeds max length"));
        }
        Ok(s)
    }

    /// Read an optional non-empty string property bounded by `max_len` UTF-8 bytes.
    pub fn opt_str(&self, obj: NodeId, key: &str, max_len: usize) -> R<Option<&str>> {
        let Some(val) = self.get(obj, key) else {
            return Ok(None);
        };
        let s = self.as_str(val).ok_or(malformed("expected JSON string"))?;
        if s.is_empty() {
            return Err(malformed("string field must not be empty"));
        }
        if s.len() > max_len {
            return Err(limit("string field exceeds max length"));
        }
        Ok(Some(s))
    }
}

/* -------------------------------------------------------------------------- */
/* 1. Top-level card input envelope (`CardInput`)                             */
/* -------------------------------------------------------------------------- */

/// Top-level CODEC-ABI v0.2 card contents input parsed from `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }`.
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum CardInput {
    /// Card contents object `{ "bundle": <Bundle> }`.
    BundleOnly(NodeId),
    /// Card contents object `{ "bundle": <Bundle>, "shlink": <ShlInput> }`.
    BundleAndShlink(NodeId, ShlInput),
    /// Link-only card contents `{ "shlink": <ShlInput> }`.
    ShlinkOnly(ShlInput),
}

/// Strictly parse an `ShlInput` object from a [`JsonDoc`] node (matching [`crate::shlink::parse_shlink_json`]).
pub fn parse_shlink_node<M: Mem>(
    doc: &JsonDoc,
    node: NodeId,
    mem: &mut M,
    pool: &mut Buf,
) -> R<ShlInput> {
    let fields = doc.as_object(node).ok_or(malformed("shlink must be a JSON object"))?;
    let mut shl = ShlInput { present: true, ..ShlInput::default() };
    let mut has_url = false;
    let mut has_key = false;

    for &f in fields {
        let k = doc.field_key(f);
        match k {
            "url" => {
                let s = doc.as_str(f.val).ok_or(malformed("shlink.url must be a string"))?;
                if s.is_empty() {
                    return Err(malformed("shlink.url must not be empty"));
                }
                if s.len() > MAX_SHL_URL_LEN {
                    return Err(limit("shlink.url exceeds limit"));
                }
                shl.url = pool.push_str(mem, s.as_bytes())?;
                has_url = true;
            }
            "key" => {
                let s = doc.as_str(f.val).ok_or(malformed("shlink.key must be a string"))?;
                shl.key = base64url_decode_32(s.as_bytes())?;
                has_key = true;
            }
            "exp" => {
                if !doc.is_null(f.val) {
                    let exp = doc
                        .as_strict_u64(f.val)
                        .ok_or(malformed("shlink.exp must be an unsigned integer"))?;
                    if exp > MAX_SHL_EXP {
                        return Err(malformed("shlink.exp exceeds MAX_SAFE_INTEGER"));
                    }
                    shl.exp = exp;
                    shl.has_exp = true;
                }
            }
            "flag" => {
                if !doc.is_null(f.val) {
                    let s = doc.as_str(f.val).ok_or(malformed("shlink.flag must be a string"))?;
                    if s.is_empty() {
                        return Err(malformed("shlink.flag must not be empty"));
                    }
                    if s.len() > MAX_SHL_FLAG_LEN {
                        return Err(limit("shlink.flag exceeds limit"));
                    }
                    shl.flag = pool.push_str(mem, s.as_bytes())?;
                    shl.has_flag = true;
                }
            }
            "label" => {
                if !doc.is_null(f.val) {
                    let s = doc.as_str(f.val).ok_or(malformed("shlink.label must be a string"))?;
                    if s.is_empty() {
                        return Err(malformed("shlink.label must not be empty"));
                    }
                    if s.len() > MAX_SHL_LABEL_LEN {
                        return Err(limit("shlink.label exceeds limit"));
                    }
                    shl.label = pool.push_str(mem, s.as_bytes())?;
                    shl.has_label = true;
                }
            }
            "v" => {
                if !doc.is_null(f.val) {
                    let v = doc
                        .as_strict_u64(f.val)
                        .ok_or(malformed("shlink.v must be 1"))?;
                    if v != 1 {
                        return Err(malformed("shlink.v must be 1"));
                    }
                }
            }
            _ => return Err(malformed("unknown field in shlink object")),
        }
    }

    if !has_url {
        return Err(malformed("shlink.url is required"));
    }
    if !has_key {
        return Err(malformed("shlink.key is required"));
    }
    Ok(shl)
}

/// Strictly parse top-level card contents envelope `{ "bundle"?: Bundle, "shlink"?: EmbeddedLink }`.
///
/// Rejects non-object roots, empty `{}`, unknown keys, bare `{ "resourceType": "Bundle", ... }`,
/// and `{ "shlink": ... }` when `allow_shlink_only` is false.
pub fn parse_card_input<M: Mem>(
    doc: &JsonDoc,
    root: NodeId,
    mem: &mut M,
    shl_pool: &mut Buf,
    allow_shlink_only: bool,
) -> R<CardInput> {
    if doc.as_object(root).is_none() {
        return Err(malformed("card input must be a JSON object"));
    }

    if doc.get(root, "resourceType").is_some() {
        return Err(malformed(
            "expected card contents envelope {bundle?, shlink?}, not bare FHIR resource",
        ));
    }

    check_keys(doc, root, &["bundle", "shlink"])?;

    let bundle_opt = match doc.get(root, "bundle") {
        Some(b_node) => {
            if doc.as_object(b_node).is_none() {
                return Err(malformed("bundle must be a JSON object"));
            }
            if doc.get_str(b_node, "resourceType") != Some("Bundle") {
                return Err(malformed("bundle.resourceType must be \"Bundle\""));
            }
            Some(b_node)
        }
        None => None,
    };

    let shlink_opt = match doc.get(root, "shlink") {
        Some(s_node) => Some(parse_shlink_node(doc, s_node, mem, shl_pool)?),
        None => None,
    };

    match (bundle_opt, shlink_opt) {
        (Some(b), Some(s)) => Ok(CardInput::BundleAndShlink(b, s)),
        (Some(b), None) => Ok(CardInput::BundleOnly(b)),
        (None, Some(s)) => {
            if allow_shlink_only {
                Ok(CardInput::ShlinkOnly(s))
            } else {
                Err(malformed("bundle is required (link-only input not supported)"))
            }
        }
        (None, None) => Err(malformed("card input must contain bundle and/or shlink")),
    }
}

/// Emit canonical minified card contents JSON (`{"bundle":...}`, `{"bundle":...,"shlink":...}`,
/// or `{"shlink":...}`) into `out` with deterministic key order (`bundle` before `shlink`).
pub fn emit_card_contents<M: Mem>(
    mem: &mut M,
    out: &mut Buf,
    bundle_json: Option<&[u8]>,
    shlink_json: Option<&[u8]>,
) -> R<()> {
    if bundle_json.is_none() && shlink_json.is_none() {
        return Err(malformed("card contents must contain bundle and/or shlink"));
    }
    out.byte(mem, b'{')?;
    let mut comma = false;
    if let Some(b) = bundle_json {
        out.s(mem, b"\"bundle\":")?;
        out.s(mem, b)?;
        comma = true;
    }
    if let Some(s) = shlink_json {
        if comma {
            out.byte(mem, b',')?;
        }
        out.s(mem, b"\"shlink\":")?;
        out.s(mem, s)?;
    }
    out.byte(mem, b'}')
}

/// Wrap pre-rendered `bundle_json` and/or `shlink_json` into a newly allocated canonical
/// `{ "bundle"?: ..., "shlink"?: ... }` JSON byte slice.
pub fn wrap_decoded_card_contents<M: Mem>(
    mem: &mut M,
    bundle_json: Option<&[u8]>,
    shlink_json: Option<&[u8]>,
) -> R<&'static [u8]> {
    let cap = 32usize
        .saturating_add(bundle_json.map_or(0, |b| b.len()))
        .saturating_add(shlink_json.map_or(0, |s| s.len()));
    let mut out = Buf::new(mem, cap)?;
    emit_card_contents(mem, &mut out, bundle_json, shlink_json)?;
    Ok(out.into_slice())
}

/// Emit canonical minified card contents JSON directly from optional `bundle_json` and optional
/// [`ShlInput`] (using [`crate::shlink::emit_shlink_json`]).
pub fn emit_card_contents_with_shl<M: Mem>(
    mem: &mut M,
    out: &mut Buf,
    bundle_json: Option<&[u8]>,
    shl_pool: &Buf,
    shl: Option<&ShlInput>,
) -> R<()> {
    let active_shl = shl.filter(|s| s.present);
    if bundle_json.is_none() && active_shl.is_none() {
        return Err(malformed("card contents must contain bundle and/or shlink"));
    }
    out.byte(mem, b'{')?;
    let mut comma = false;
    if let Some(b) = bundle_json {
        out.s(mem, b"\"bundle\":")?;
        out.s(mem, b)?;
        comma = true;
    }
    if let Some(s) = active_shl {
        if comma {
            out.byte(mem, b',')?;
        }
        out.s(mem, b"\"shlink\":")?;
        emit_shlink_json(mem, out, shl_pool, s);
        if out.oom {
            return Err(limit("out of memory"));
        }
    }
    out.byte(mem, b'}')
}

/* -------------------------------------------------------------------------- */
/* 2. Closed-object key validator, meta/narrative/id checks & ext guards      */
/* -------------------------------------------------------------------------- */

fn contains_key(allowed: &[&str], key: &str) -> bool {
    for &a in allowed {
        if a == key {
            return true;
        }
    }
    false
}

/// Strictly verify that `obj` is a JSON object whose keys are all present in `allowed`.
pub fn check_keys(doc: &JsonDoc, obj: NodeId, allowed: &[&str]) -> R<()> {
    let fields = doc.as_object(obj).ok_or(malformed("expected JSON object"))?;
    for &f in fields {
        let k = doc.field_key(f);
        if !contains_key(allowed, k) {
            return Err(malformed("unknown field in FHIR object"));
        }
    }
    Ok(())
}

/// Check FHIR R4 `id` regex `[A-Za-z0-9\-\.]{1,64}`.
pub fn is_valid_fhir_id(s: &str) -> bool {
    let b = s.as_bytes();
    if b.is_empty() || b.len() > 64 {
        return false;
    }
    for &c in b {
        if !(c.is_ascii_alphanumeric() || c == b'-' || c == b'.') {
            return false;
        }
    }
    true
}

/// Validate a closed FHIR `Meta` object: allows ONLY `profile` (non-empty string array)
/// and `tag` (non-empty array of closed `Coding`), rejecting `versionId`, `lastUpdated`,
/// `source`, `security`, extensions, or empty `meta: {}`.
pub fn check_meta(doc: &JsonDoc, meta_node: NodeId) -> R<()> {
    check_keys(doc, meta_node, &["profile", "tag"])?;
    let mut has_any = false;

    if let Some(p_node) = doc.get(meta_node, "profile") {
        let arr = doc
            .as_array(p_node)
            .ok_or(malformed("meta.profile must be an array"))?;
        if arr.is_empty() {
            return Err(malformed("meta.profile must not be empty"));
        }
        for &item in arr {
            let s = doc
                .as_str(item)
                .ok_or(malformed("meta.profile entries must be strings"))?;
            if s.is_empty() {
                return Err(malformed("meta.profile entries must not be empty"));
            }
            if s.len() > 256 {
                return Err(limit("meta.profile URL exceeds limit"));
            }
        }
        has_any = true;
    }

    if let Some(t_node) = doc.get(meta_node, "tag") {
        let arr = doc
            .as_array(t_node)
            .ok_or(malformed("meta.tag must be an array"))?;
        if arr.is_empty() {
            return Err(malformed("meta.tag must not be empty"));
        }
        for &item in arr {
            let _ = parse_coding(doc, item, 256)?;
        }
        has_any = true;
    }

    if !has_any {
        return Err(malformed("meta must contain profile and/or tag"));
    }
    Ok(())
}

/// Validate a FHIR `Narrative` object strictly: only `status` (`"generated"`) and valid `<div...>...</div>` `div`.
pub fn check_generated_narrative(doc: &JsonDoc, text_node: NodeId) -> R<()> {
    check_keys(doc, text_node, &["status", "div"])?;
    let status = doc
        .get_str(text_node, "status")
        .ok_or(malformed("text.status is required"))?;
    if status != "generated" {
        return Err(malformed("text.status must be \"generated\""));
    }
    let div = doc
        .get_str(text_node, "div")
        .ok_or(malformed("text.div is required"))?;
    let trimmed = div.trim();
    if !trimmed.starts_with("<div") || !trimmed.ends_with("</div>") {
        return Err(malformed("text.div must be a valid XHTML <div> element"));
    }
    Ok(())
}

fn check_no_unexpected_primitive_exts_inner(
    doc: &JsonDoc,
    node: NodeId,
    allowed_underscore_keys: &[&str],
    depth: usize,
) -> R<()> {
    if depth > MAX_JSON_DEPTH {
        return Err(limit("JSON nesting depth exceeds limit"));
    }
    match doc.kind(node) {
        JKind::Object => {
            if let Some(fields) = doc.as_object(node) {
                for &f in fields {
                    let k = doc.field_key(f);
                    if k.as_bytes().first() == Some(&b'_') && !contains_key(allowed_underscore_keys, k) {
                        return Err(malformed("unexpected FHIR primitive extension"));
                    }
                    check_no_unexpected_primitive_exts_inner(
                        doc,
                        f.val,
                        allowed_underscore_keys,
                        depth + 1,
                    )?;
                }
            }
        }
        JKind::Array => {
            if let Some(elems) = doc.as_array(node) {
                for &el in elems {
                    check_no_unexpected_primitive_exts_inner(
                        doc,
                        el,
                        allowed_underscore_keys,
                        depth + 1,
                    )?;
                }
            }
        }
        _ => {}
    }
    Ok(())
}

/// Recursively verify that NO object anywhere under `node` carries a FHIR primitive extension
/// key (`_*`) unless explicitly listed in `allowed_underscore_keys`.
pub fn check_no_unexpected_primitive_exts(
    doc: &JsonDoc,
    node: NodeId,
    allowed_underscore_keys: &[&str],
) -> R<()> {
    check_no_unexpected_primitive_exts_inner(doc, node, allowed_underscore_keys, 0)
}

/// Closed FHIR R4 `DomainResource` validator.
///
/// - Always allows `resourceType`, valid FHIR `id`, and strict `meta` (`profile`/`tag` only).
/// - Allows `text` ONLY when `allow_text_generated` is true (or `"text"` is in `allowed_fields`),
///   requiring `status == "generated"` and a valid `<div>...</div>` XHTML string.
/// - Always rejects `contained`, `implicitRules`, `language`, `extension`, `modifierExtension`,
///   and any `_*` primitive extension key UNLESS explicitly listed in `allowed_fields`.
/// - Rejects any unknown field key and recursively verifies no unexpected `_*` primitive
///   extensions appear anywhere in nested objects!
pub fn check_domain_resource_closed(
    doc: &JsonDoc,
    obj: NodeId,
    allowed_fields: &[&str],
    allow_text_generated: bool,
) -> R<()> {
    let fields = doc.as_object(obj).ok_or(malformed("FHIR resource must be a JSON object"))?;

    for &f in fields {
        let k = doc.field_key(f);
        match k {
            "resourceType" => {
                let rt = doc
                    .as_str(f.val)
                    .ok_or(malformed("resourceType must be a string"))?;
                if rt.is_empty() {
                    return Err(malformed("resourceType must not be empty"));
                }
            }
            "id" => {
                let id = doc.as_str(f.val).ok_or(malformed("resource.id must be a string"))?;
                if !is_valid_fhir_id(id) {
                    return Err(malformed("invalid FHIR resource.id"));
                }
            }
            "meta" => {
                check_meta(doc, f.val)?;
            }
            "text" => {
                if allow_text_generated || contains_key(allowed_fields, "text") {
                    check_generated_narrative(doc, f.val)?;
                } else {
                    return Err(malformed("unexpected Narrative text in closed FHIR resource"));
                }
            }
            "contained" => {
                if !contains_key(allowed_fields, "contained") {
                    return Err(malformed("contained resources are not allowed"));
                }
            }
            "implicitRules" => {
                if !contains_key(allowed_fields, "implicitRules") {
                    return Err(malformed("implicitRules is not allowed"));
                }
            }
            "language" => {
                if !contains_key(allowed_fields, "language") {
                    return Err(malformed("language is not allowed"));
                }
            }
            "extension" => {
                if !contains_key(allowed_fields, "extension") {
                    return Err(malformed("unexpected extension in closed FHIR resource"));
                }
            }
            "modifierExtension" => {
                if !contains_key(allowed_fields, "modifierExtension") {
                    return Err(malformed("modifierExtension is not allowed"));
                }
            }
            _ => {
                if !contains_key(allowed_fields, k) {
                    if k.as_bytes().first() == Some(&b'_') {
                        return Err(malformed("unexpected FHIR primitive extension"));
                    }
                    return Err(malformed("unknown field in FHIR resource"));
                }
            }
        }
    }

    check_no_unexpected_primitive_exts(doc, obj, allowed_fields)?;
    Ok(())
}

/* -------------------------------------------------------------------------- */
/* 3. Bundle envelope & entry graph index (`ParsedBundle`)                    */
/* -------------------------------------------------------------------------- */

/// Indexed entry inside a [`ParsedBundle`].
#[derive(Clone, Copy, Default, PartialEq, Eq, Debug)]
pub struct BundleEntry {
    pub index: u32,
    pub full_url: StrRef,
    pub full_url_hash: u64,
    pub resource: NodeId,
    pub resource_type: StrRef,
    pub has_id: bool,
    pub id: StrRef,
    pub rt_id_hash: u64,
    pub codec_derived: bool,
}
impl Pod for BundleEntry {}

/// Validated closed FHIR R4 `Bundle` envelope with fast reference resolution across entries.
pub struct ParsedBundle {
    pub node: NodeId,
    pub id: Option<StrRef>,
    pub bundle_type: StrRef,
    pub identifier: Option<NodeId>,
    pub timestamp: Option<StrRef>,
    pub entries: Av<BundleEntry>,
}

/// Returns true iff `resource_node` carries `meta.tag` with
/// `system == "https://lab.smarthealth.cards/CodeSystem/codec-provenance"` and
/// `code == "codec-derived"`.
pub fn is_codec_derived(doc: &JsonDoc, resource_node: NodeId) -> bool {
    let Some(meta) = doc.get_object(resource_node, "meta") else {
        return false;
    };
    let Some(tags) = doc.get_array(meta, "tag") else {
        return false;
    };
    for &tag in tags {
        if doc.get_str(tag, "system") == Some(CODEC_PROVENANCE_SYSTEM)
            && doc.get_str(tag, "code") == Some(CODEC_DERIVED_CODE)
        {
            return true;
        }
    }
    false
}

/// Returns true iff `resource_node` declares `profile_url` inside `meta.profile`.
pub fn has_profile(doc: &JsonDoc, resource_node: NodeId, profile_url: &str) -> bool {
    let Some(meta) = doc.get_object(resource_node, "meta") else {
        return false;
    };
    let Some(profiles) = doc.get_array(meta, "profile") else {
        return false;
    };
    for &p in profiles {
        if doc.as_str(p) == Some(profile_url) {
            return true;
        }
    }
    false
}

/// Parse and strictly validate a closed FHIR R4 `Bundle` envelope and index its `entry[]` graph.
pub fn parse_bundle_envelope<M: Mem>(
    doc: &JsonDoc,
    mem: &mut M,
    bundle_node: NodeId,
    expected_type: &str,
    allow_identifier: bool,
    allow_timestamp: bool,
) -> R<ParsedBundle> {
    let fields = doc
        .as_object(bundle_node)
        .ok_or(malformed("Bundle must be a JSON object"))?;

    for &f in fields {
        let k = doc.field_key(f);
        match k {
            "resourceType" | "type" | "entry" | "id" | "meta" => {}
            "identifier" if allow_identifier => {}
            "timestamp" if allow_timestamp => {}
            _ => return Err(malformed("unknown or disallowed field in Bundle")),
        }
    }

    if doc.get_str(bundle_node, "resourceType") != Some("Bundle") {
        return Err(malformed("Bundle.resourceType must be \"Bundle\""));
    }

    let type_node = doc
        .get(bundle_node, "type")
        .ok_or(malformed("Bundle.type is required"))?;
    let btype_str = doc
        .as_str(type_node)
        .ok_or(malformed("Bundle.type must be a string"))?;
    if btype_str != expected_type {
        return Err(malformed("unexpected Bundle.type"));
    }
    let bundle_type = doc
        .as_str_ref(type_node)
        .ok_or(malformed("Bundle.type must be a string"))?;

    let id = if let Some(id_node) = doc.get(bundle_node, "id") {
        let s = doc
            .as_str(id_node)
            .ok_or(malformed("Bundle.id must be a string"))?;
        if !is_valid_fhir_id(s) {
            return Err(malformed("invalid Bundle.id"));
        }
        doc.as_str_ref(id_node)
    } else {
        None
    };

    if let Some(meta_node) = doc.get(bundle_node, "meta") {
        check_meta(doc, meta_node)?;
    }

    let identifier = if let Some(ident_node) = doc.get(bundle_node, "identifier") {
        let _ = parse_identifier(doc, ident_node, 256)?;
        Some(ident_node)
    } else {
        None
    };

    let timestamp = if let Some(ts_node) = doc.get(bundle_node, "timestamp") {
        let s = doc
            .as_str(ts_node)
            .ok_or(malformed("Bundle.timestamp must be a string"))?;
        if s.is_empty() {
            return Err(malformed("Bundle.timestamp must not be empty"));
        }
        if s.len() > 64 {
            return Err(limit("Bundle.timestamp exceeds limit"));
        }
        doc.as_str_ref(ts_node)
    } else {
        None
    };

    let entry_nodes = doc
        .get_array(bundle_node, "entry")
        .ok_or(malformed("Bundle.entry must be an array"))?;
    if entry_nodes.is_empty() {
        return Err(malformed("Bundle.entry must not be empty"));
    }
    if entry_nodes.len() > MAX_BUNDLE_ENTRIES {
        return Err(limit("Bundle.entry exceeds limit"));
    }

    let mut entries: Av<BundleEntry> = Av::with_cap(mem, entry_nodes.len())?;

    for (idx, &en) in entry_nodes.iter().enumerate() {
        check_keys(doc, en, &["fullUrl", "resource"])?;

        let fu_node = doc
            .get(en, "fullUrl")
            .ok_or(malformed("Bundle.entry.fullUrl is required"))?;
        let fu_str = doc
            .as_str(fu_node)
            .ok_or(malformed("Bundle.entry.fullUrl must be a string"))?;
        if fu_str.is_empty() {
            return Err(malformed("Bundle.entry.fullUrl must not be empty"));
        }
        if fu_str.len() > 512 {
            return Err(limit("Bundle.entry.fullUrl exceeds limit"));
        }
        let full_url = doc
            .as_str_ref(fu_node)
            .ok_or(malformed("Bundle.entry.fullUrl must be a string"))?;

        let res_node = doc
            .get_object(en, "resource")
            .ok_or(malformed("Bundle.entry.resource must be an object"))?;
        let rt_node = doc
            .get(res_node, "resourceType")
            .ok_or(malformed("Bundle.entry.resource.resourceType is required"))?;
        let rt_str = doc
            .as_str(rt_node)
            .ok_or(malformed("resourceType must be a string"))?;
        if rt_str.is_empty() || rt_str.len() > 64 {
            return Err(malformed("invalid resourceType"));
        }
        let resource_type = doc
            .as_str_ref(rt_node)
            .ok_or(malformed("resourceType must be a string"))?;

        let (has_id, res_id) = if let Some(rid_node) = doc.get(res_node, "id") {
            let rid = doc
                .as_str(rid_node)
                .ok_or(malformed("resource.id must be a string"))?;
            if !is_valid_fhir_id(rid) {
                return Err(malformed("invalid resource.id"));
            }
            (true, doc.as_str_ref(rid_node).unwrap_or(StrRef::EMPTY))
        } else {
            (false, StrRef::EMPTY)
        };

        let full_url_hash = fnv1a_64(fu_str.as_bytes());
        let rt_id_hash = if has_id {
            fnv1a_64_pair(rt_str.as_bytes(), doc.pool.slice_ref(res_id))
        } else {
            0
        };

        // Enforce unique fullUrl and unique (resourceType, id) across entries
        for prev in entries.as_slice() {
            if prev.full_url_hash == full_url_hash
                && doc.pool.slice_ref(prev.full_url) == fu_str.as_bytes()
            {
                return Err(malformed("duplicate Bundle.entry.fullUrl"));
            }
            if has_id
                && prev.has_id
                && prev.rt_id_hash == rt_id_hash
                && doc.pool.slice_ref(prev.resource_type) == rt_str.as_bytes()
                && doc.pool.slice_ref(prev.id) == doc.pool.slice_ref(res_id)
            {
                return Err(malformed("duplicate ResourceType/id in Bundle"));
            }
        }

        let codec_derived = is_codec_derived(doc, res_node);
        entries.push(
            mem,
            BundleEntry {
                index: idx as u32,
                full_url,
                full_url_hash,
                resource: res_node,
                resource_type,
                has_id,
                id: res_id,
                rt_id_hash,
                codec_derived,
            },
        )?;
    }

    Ok(ParsedBundle {
        node: bundle_node,
        id,
        bundle_type,
        identifier,
        timestamp,
        entries,
    })
}

impl ParsedBundle {
    pub fn len(&self) -> usize {
        self.entries.n
    }

    pub fn is_empty(&self) -> bool {
        self.entries.n == 0
    }

    pub fn entries(&self) -> &[BundleEntry] {
        self.entries.as_slice()
    }

    pub fn entry(&self, idx: usize) -> Option<BundleEntry> {
        self.entries.as_slice().get(idx).copied()
    }

    pub fn full_url<'a>(&self, doc: &'a JsonDoc, idx: usize) -> Option<&'a str> {
        let e = self.entry(idx)?;
        Some(doc.str_from_ref(e.full_url))
    }

    pub fn resource_type<'a>(&self, doc: &'a JsonDoc, idx: usize) -> Option<&'a str> {
        let e = self.entry(idx)?;
        Some(doc.str_from_ref(e.resource_type))
    }

    /// Resolve a FHIR `Reference.reference` string to the matching entry index `0..self.len()`.
    ///
    /// Supports:
    /// - Exact `fullUrl` match (`resource:1`, `urn:uuid:...`, `https://...`)
    /// - Relative `ResourceType/id` match against `entry.resource.{resourceType, id}`
    ///   (or a `fullUrl` ending with `/ResourceType/id` for the same `resourceType`).
    pub fn resolve_ref(&self, doc: &JsonDoc, ref_str: &str) -> Option<usize> {
        let rb = ref_str.as_bytes();
        if rb.is_empty() {
            return None;
        }
        // 1. Exact fullUrl match
        let ref_hash = fnv1a_64(rb);
        for e in self.entries.as_slice() {
            if e.full_url_hash == ref_hash && doc.pool.slice_ref(e.full_url) == rb {
                return Some(e.index as usize);
            }
        }
        // 2. Relative ResourceType/id match (single '/', no ':')
        if !rb.contains(&b':') {
            if let Some(slash) = ref_str.find('/') {
                let rt = ref_str.get(..slash)?;
                let id = ref_str.get(slash + 1..)?;
                if !rt.is_empty() && !id.is_empty() && !id.contains('/') {
                    let pair_hash = fnv1a_64_pair(rt.as_bytes(), id.as_bytes());
                    for e in self.entries.as_slice() {
                        if e.has_id
                            && e.rt_id_hash == pair_hash
                            && doc.str_from_ref(e.resource_type) == rt
                            && doc.str_from_ref(e.id) == id
                        {
                            return Some(e.index as usize);
                        }
                    }
                    // Fallback: fullUrl ending in "/<ResourceType>/<id>"
                    for e in self.entries.as_slice() {
                        if doc.str_from_ref(e.resource_type) == rt {
                            let fu = doc.str_from_ref(e.full_url);
                            if let Some(prefix) = fu.strip_suffix(ref_str) {
                                if prefix.ends_with('/') {
                                    return Some(e.index as usize);
                                }
                            }
                        }
                    }
                }
            }
        }
        None
    }
}

/* -------------------------------------------------------------------------- */
/* 4. Common closed FHIR R4 datatype parsers (strict keys, zero floats)       */
/* -------------------------------------------------------------------------- */

/// Strictly check whether `node` is `{"extension":[{"url":"http://hl7.org/fhir/StructureDefinition/data-absent-reason","valueCode":"unknown"}]}`.
pub fn is_dar_unknown_ext(doc: &JsonDoc, node: NodeId) -> bool {
    let Some(fields) = doc.as_object(node) else {
        return false;
    };
    if fields.len() != 1 || doc.field_key(at(fields, 0)) != "extension" {
        return false;
    }
    let Some(arr) = doc.as_array(at(fields, 0).val) else {
        return false;
    };
    if arr.len() != 1 {
        return false;
    }
    let ext_node = at(arr, 0);
    let Some(ext_fields) = doc.as_object(ext_node) else {
        return false;
    };
    if ext_fields.len() != 2 {
        return false;
    }
    doc.get_str(ext_node, "url") == Some(DAR_EXTENSION_URL)
        && doc.get_str(ext_node, "valueCode") == Some("unknown")
}

/// Strictly require `node` to be the `data-absent-reason: unknown` extension object.
pub fn check_dar_unknown_ext(doc: &JsonDoc, node: NodeId) -> R<()> {
    if is_dar_unknown_ext(doc, node) {
        Ok(())
    } else {
        Err(malformed("expected data-absent-reason unknown extension"))
    }
}

/// Parse a strict closed FHIR `Reference` (`{ "reference": "..." }` only).
pub fn parse_reference<'a>(doc: &'a JsonDoc, node: NodeId) -> R<&'a str> {
    check_keys(doc, node, &["reference"])?;
    doc.req_str(node, "reference", 512)
}

/// Parse a closed FHIR `Reference` allowing optional `display` (`["reference", "display"]`).
pub fn parse_reference_with_display<'a>(
    doc: &'a JsonDoc,
    node: NodeId,
    max_display: usize,
) -> R<(&'a str, Option<&'a str>)> {
    check_keys(doc, node, &["reference", "display"])?;
    let reference = doc.req_str(node, "reference", 512)?;
    let display = doc.opt_str(node, "display", max_display)?;
    Ok((reference, display))
}

/// Parse a FHIR `Reference` OR a `data-absent-reason: unknown` extension (e.g. IPS `performer`).
/// Returns `Ok(Some(reference))` for `{"reference":"..."}` and `Ok(None)` for DAR `unknown`.
pub fn parse_reference_or_dar<'a>(doc: &'a JsonDoc, node: NodeId) -> R<Option<&'a str>> {
    if is_dar_unknown_ext(doc, node) {
        return Ok(None);
    }
    parse_reference(doc, node).map(Some)
}

/// Parsed FHIR `Identifier`.
#[derive(Clone, Copy, Debug)]
pub struct ParsedIdentifier<'a> {
    pub system: Option<&'a str>,
    pub value: &'a str,
    pub ident_type: Option<NodeId>,
    pub use_code: Option<&'a str>,
}

/// Parse a strict closed FHIR `Identifier` (`["system", "value"]`), returning `(system, value)`.
pub fn parse_identifier<'a>(
    doc: &'a JsonDoc,
    node: NodeId,
    max_len: usize,
) -> R<(Option<&'a str>, &'a str)> {
    check_keys(doc, node, &["system", "value"])?;
    let system = doc.opt_str(node, "system", max_len)?;
    let value = doc.req_str(node, "value", max_len)?;
    Ok((system, value))
}

/// Parse a closed FHIR `Identifier` with optional `type` and/or `use` fields.
pub fn parse_identifier_full<'a>(
    doc: &'a JsonDoc,
    node: NodeId,
    max_len: usize,
    allow_type: bool,
    allow_use: bool,
) -> R<ParsedIdentifier<'a>> {
    let fields = doc.as_object(node).ok_or(malformed("Identifier must be a JSON object"))?;
    for &f in fields {
        match doc.field_key(f) {
            "system" | "value" => {}
            "type" if allow_type => {}
            "use" if allow_use => {}
            _ => return Err(malformed("unknown field in Identifier")),
        }
    }
    let system = doc.opt_str(node, "system", max_len)?;
    let value = doc.req_str(node, "value", max_len)?;
    let ident_type = if let Some(t) = doc.get(node, "type") {
        let _ = parse_codeable_concept(doc, t, 4, max_len)?;
        Some(t)
    } else {
        None
    };
    let use_code = if let Some(u) = doc.opt_str(node, "use", 16)? {
        if !matches!(u, "usual" | "official" | "temp" | "secondary" | "old") {
            return Err(malformed("invalid Identifier.use"));
        }
        Some(u)
    } else {
        None
    };
    Ok(ParsedIdentifier { system, value, ident_type, use_code })
}

/// Parsed FHIR `HumanName` (`family`, `given`, `text`).
#[derive(Clone, Copy, Debug)]
pub struct ParsedHumanName<'a> {
    pub family: Option<&'a str>,
    pub given_nodes: &'a [NodeId],
    pub text: Option<&'a str>,
}

impl<'a> ParsedHumanName<'a> {
    pub fn given_len(&self) -> usize {
        self.given_nodes.len()
    }

    pub fn given<'d>(&self, doc: &'d JsonDoc, idx: usize) -> Option<&'d str> {
        let &n = self.given_nodes.get(idx)?;
        doc.as_str(n)
    }
}

/// Parse a strict closed FHIR `HumanName` (`["family", "given", "text"]`).
pub fn parse_human_name<'a>(
    doc: &'a JsonDoc,
    node: NodeId,
    max_len: usize,
    max_given: usize,
) -> R<ParsedHumanName<'a>> {
    check_keys(doc, node, &["family", "given", "text"])?;
    let family = doc.opt_str(node, "family", max_len)?;
    let text = doc.opt_str(node, "text", max_len)?;
    let given_nodes: &[NodeId] = if let Some(g_node) = doc.get(node, "given") {
        let arr = doc
            .as_array(g_node)
            .ok_or(malformed("HumanName.given must be an array"))?;
        if arr.is_empty() {
            return Err(malformed("HumanName.given must not be empty"));
        }
        if arr.len() > max_given {
            return Err(limit("HumanName.given exceeds limit"));
        }
        for &item in arr {
            let s = doc
                .as_str(item)
                .ok_or(malformed("HumanName.given entries must be strings"))?;
            if s.is_empty() {
                return Err(malformed("HumanName.given entry must not be empty"));
            }
            if s.len() > max_len {
                return Err(limit("HumanName.given entry exceeds limit"));
            }
        }
        arr
    } else {
        &[]
    };
    if family.is_none() && given_nodes.is_empty() && text.is_none() {
        return Err(malformed("HumanName requires family, given, or text"));
    }
    Ok(ParsedHumanName { family, given_nodes, text })
}

/// Parsed FHIR `Coding` (`system`, `code`, `display`).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct ParsedCoding<'a> {
    pub system: Option<&'a str>,
    pub code: Option<&'a str>,
    pub display: Option<&'a str>,
}

/// Parse a strict closed FHIR `Coding` (`["system", "code", "display"]`; rejects `version`, `userSelected`).
pub fn parse_coding<'a>(doc: &'a JsonDoc, node: NodeId, max_len: usize) -> R<ParsedCoding<'a>> {
    check_keys(doc, node, &["system", "code", "display"])?;
    let system = doc.opt_str(node, "system", max_len)?;
    let code = doc.opt_str(node, "code", max_len)?;
    let display = doc.opt_str(node, "display", max_len)?;
    if system.is_none() && code.is_none() && display.is_none() {
        return Err(malformed("Coding requires at least one of system, code, or display"));
    }
    Ok(ParsedCoding { system, code, display })
}

/// Parsed FHIR `CodeableConcept` (`coding`, `text`).
#[derive(Clone, Copy, Debug)]
pub struct ParsedCodeableConcept<'a> {
    pub coding_nodes: &'a [NodeId],
    pub text: Option<&'a str>,
}

impl<'a> ParsedCodeableConcept<'a> {
    pub fn coding_len(&self) -> usize {
        self.coding_nodes.len()
    }

    pub fn coding<'d>(&self, doc: &'d JsonDoc, idx: usize) -> Option<ParsedCoding<'d>> {
        let &n = self.coding_nodes.get(idx)?;
        Some(ParsedCoding {
            system: doc.get_str(n, "system"),
            code: doc.get_str(n, "code"),
            display: doc.get_str(n, "display"),
        })
    }
}

/// Parse a strict closed FHIR `CodeableConcept` (`["coding", "text"]`; requires non-empty `coding` or `text`).
pub fn parse_codeable_concept<'a>(
    doc: &'a JsonDoc,
    node: NodeId,
    max_codings: usize,
    max_len: usize,
) -> R<ParsedCodeableConcept<'a>> {
    check_keys(doc, node, &["coding", "text"])?;
    let text = doc.opt_str(node, "text", max_len)?;
    let coding_nodes: &[NodeId] = if let Some(c_node) = doc.get(node, "coding") {
        let arr = doc
            .as_array(c_node)
            .ok_or(malformed("CodeableConcept.coding must be an array"))?;
        if arr.is_empty() {
            return Err(malformed("CodeableConcept.coding must not be empty"));
        }
        if arr.len() > max_codings {
            return Err(limit("CodeableConcept.coding exceeds limit"));
        }
        for &item in arr {
            let _ = parse_coding(doc, item, max_len)?;
        }
        arr
    } else {
        &[]
    };
    if coding_nodes.is_empty() && text.is_none() {
        return Err(malformed("CodeableConcept requires non-empty coding or text"));
    }
    Ok(ParsedCodeableConcept { coding_nodes, text })
}

/// Parse a required-ValueSet `CodeableConcept` (e.g., `clinicalStatus`, `verificationStatus`,
/// `category`, `emptyReason`): strictly allows ONLY `coding` with exactly 1 `Coding` whose
/// `system == expected_system`, returning `code`.
pub fn parse_single_code_cc<'a>(
    doc: &'a JsonDoc,
    node: NodeId,
    expected_system: &str,
) -> R<&'a str> {
    check_keys(doc, node, &["coding"])?;
    let arr = doc
        .get_array(node, "coding")
        .ok_or(malformed("CodeableConcept.coding is required"))?;
    if arr.len() != 1 {
        return Err(malformed("CodeableConcept.coding must have exactly 1 entry"));
    }
    let c = parse_coding(doc, at(arr, 0), 256)?;
    if c.system != Some(expected_system) {
        return Err(malformed("unexpected Coding.system"));
    }
    c.code.ok_or(malformed("Coding.code is required"))
}

/// Parse a strict closed FHIR `Period` (`["start", "end"]`, at least one present).
pub fn parse_period<'a>(doc: &'a JsonDoc, node: NodeId) -> R<(Option<&'a str>, Option<&'a str>)> {
    check_keys(doc, node, &["start", "end"])?;
    let start = doc.opt_str(node, "start", 64)?;
    let end = doc.opt_str(node, "end", 64)?;
    if start.is_none() && end.is_none() {
        return Err(malformed("Period requires start and/or end"));
    }
    Ok((start, end))
}

/// Parse a strict closed FHIR `Annotation` (`["text"]` only).
pub fn parse_annotation<'a>(doc: &'a JsonDoc, node: NodeId, max_len: usize) -> R<&'a str> {
    check_keys(doc, node, &["text"])?;
    doc.req_str(node, "text", max_len)
}

/// Parsed FHIR `Quantity` with exact zero-float decimal representation and raw JSON number slice.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct ParsedQuantity<'a> {
    pub raw_value: &'a str,
    pub decimal: Decimal,
    pub comparator: Option<&'a str>,
    pub unit: Option<&'a str>,
    pub system: Option<&'a str>,
    pub code: Option<&'a str>,
}

/// Parse a strict closed FHIR `Quantity` (zero floats!): returns exact `raw_value` slice,
/// exact [`Decimal`], optional `comparator` (when `allow_comparator` is true), `unit`, `system`, `code`.
pub fn parse_quantity_raw<'a>(
    doc: &'a JsonDoc,
    node: NodeId,
    allow_comparator: bool,
) -> R<ParsedQuantity<'a>> {
    if allow_comparator {
        check_keys(doc, node, &["value", "comparator", "unit", "system", "code"])?;
    } else {
        check_keys(doc, node, &["value", "unit", "system", "code"])?;
    }
    let val_node = doc
        .get(node, "value")
        .ok_or(malformed("Quantity.value is required"))?;
    let raw_value = doc
        .as_number_str(val_node)
        .ok_or(malformed("Quantity.value must be a number"))?;
    let decimal = doc
        .as_decimal(val_node)
        .ok_or(malformed("Quantity.value must be a number"))?;

    let comparator = if let Some(c) = doc.opt_str(node, "comparator", 4)? {
        if !matches!(c, "<" | "<=" | ">=" | ">") {
            return Err(malformed("invalid Quantity.comparator"));
        }
        Some(c)
    } else {
        None
    };

    let unit = doc.opt_str(node, "unit", 128)?;
    let system = doc.opt_str(node, "system", 256)?;
    let code = doc.opt_str(node, "code", 128)?;

    Ok(ParsedQuantity {
        raw_value,
        decimal,
        comparator,
        unit,
        system,
        code,
    })
}

/// Parsed FHIR `ContactPoint` (`system`, `value`, optional `use`).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct ParsedContactPoint<'a> {
    pub system: &'a str,
    pub value: &'a str,
    pub use_code: Option<&'a str>,
}

/// Parse a strict closed FHIR `ContactPoint` (`["system", "value", "use"]`).
pub fn parse_contact_point<'a>(doc: &'a JsonDoc, node: NodeId) -> R<ParsedContactPoint<'a>> {
    check_keys(doc, node, &["system", "value", "use"])?;
    let system = doc.req_str(node, "system", 16)?;
    if !matches!(system, "phone" | "fax" | "email" | "pager" | "url" | "sms" | "other") {
        return Err(malformed("invalid ContactPoint.system"));
    }
    let value = doc.req_str(node, "value", 256)?;
    let use_code = if let Some(u) = doc.opt_str(node, "use", 16)? {
        if !matches!(u, "home" | "work" | "temp" | "old" | "mobile") {
            return Err(malformed("invalid ContactPoint.use"));
        }
        Some(u)
    } else {
        None
    };
    Ok(ParsedContactPoint { system, value, use_code })
}

/// Parsed FHIR `Address` (`text`, `city`, `state`, `postalCode`, `country`).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct ParsedAddress<'a> {
    pub text: Option<&'a str>,
    pub city: Option<&'a str>,
    pub state: Option<&'a str>,
    pub postal_code: Option<&'a str>,
    pub country: Option<&'a str>,
}

/// Parse a strict closed FHIR `Address` (`["text", "city", "state", "postalCode", "country"]`).
pub fn parse_address<'a>(doc: &'a JsonDoc, node: NodeId) -> R<ParsedAddress<'a>> {
    check_keys(doc, node, &["text", "city", "state", "postalCode", "country"])?;
    let text = doc.opt_str(node, "text", 256)?;
    let city = doc.opt_str(node, "city", 128)?;
    let state = doc.opt_str(node, "state", 64)?;
    let postal_code = doc.opt_str(node, "postalCode", 32)?;
    let country = doc.opt_str(node, "country", 64)?;
    if text.is_none()
        && city.is_none()
        && state.is_none()
        && postal_code.is_none()
        && country.is_none()
    {
        return Err(malformed("Address must contain at least one field"));
    }
    Ok(ParsedAddress { text, city, state, postal_code, country })
}
