//! Universal multi-FHIR-version (R4/R4B/R5/R6) generic FHIR Bundle + optional `1A` SHLink decoder.
//!
//! Wire format:
//! ```text
//! byte 0: flags
//!   bit 0 (0x01): has_bundle
//!   bit 1 (0x02): has_shlink
//!   bit 2 (0x04): raw_uncompressed (0 = Zstd w/ embedded 112 KiB FHIR dict; 1 = uncompressed UTF-8 JSON)
//!   bits 3..7   : reserved (MUST be 0, else UNSUPPORTED)
//! if has_shlink:
//!   shc2_codec_kit::shlink bit-packed SHLink, zero-padded to next byte boundary
//! if has_bundle:
//!   remaining bytes -> raw UTF-8 JSON (if raw_uncompressed) or Zstd frame w/ embedded 112 KiB FHIR dict
//! ```

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

use alloc::vec::Vec;
use ruzstd::decoding::errors::FrameDecoderError;
use ruzstd::decoding::{BlockDecodingStrategy, Dictionary, FrameDecoder};
use ruzstd::io::{Error as IoError, ErrorKind as IoErrorKind, Write as RuzstdWrite};
use shc2_codec_kit::bits::{BitReader, BitWriter};
use shc2_codec_kit::json::JsonReader;
use shc2_codec_kit::mem::*;
use shc2_codec_kit::shlink::{decode_shlink, emit_shlink_json, encode_shlink, parse_shlink_json, ShlInput};

pub const FLAG_HAS_BUNDLE: u8 = 0x01;
pub const FLAG_HAS_SHLINK: u8 = 0x02;
pub const FLAG_RAW_UNCOMPRESSED: u8 = 0x04;
pub const FLAG_RESERVED_MASK: u8 = 0xF8;

pub const MAX_OUTPUT_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_WINDOW_BYTES: u64 = 4 * 1024 * 1024;
pub const MAX_BLOCKS: usize = 4096;
pub const MAX_JSON_DEPTH: usize = 128;

/// Embedded 112 KiB multi-version FHIR Zstd dictionary trained on strictly held-out R4/R5 packages.
pub static FHIR_112K_DICT: &[u8] = include_bytes!("../../../fhir112k.dict");

pub fn decode<M: Mem>(m: &mut M, inp: &[u8]) -> Out {
    match decode_inner(m, inp) {
        Ok(data) => Out { status: St::Ok as u32, data },
        Err(e) => fail(m, e),
    }
}

pub fn encode<M: Mem, F>(m: &mut M, inp: &[u8], compress_zstd: F) -> Out
where
    F: FnMut(&[u8]) -> R<Vec<u8>>,
{
    match encode_inner(m, inp, compress_zstd) {
        Ok(data) => Out { status: St::Ok as u32, data },
        Err(e) => fail(m, e),
    }
}

fn encode_inner<M: Mem, F>(m: &mut M, inp: &[u8], mut compress_zstd: F) -> R<&'static [u8]>
where
    F: FnMut(&[u8]) -> R<Vec<u8>>,
{
    if inp.len() > MAX_OUTPUT_BYTES {
        return Err(limit("input exceeds 16 MiB limit"));
    }
    if core::str::from_utf8(inp).is_err() {
        return Err(malformed("input is not valid UTF-8"));
    }

    let trimmed = trim_json_ws(inp);
    if trimmed.is_empty() || at(trimmed, 0) != b'{' {
        return Err(malformed("input JSON must be a JSON object"));
    }

    let mut v = JsonValidator { s: trimmed, p: 0 };
    let root = v.scan_root_encode_input()?;
    v.skip_ws();
    if v.p != trimmed.len() {
        return Err(malformed("trailing tokens after root JSON"));
    }

    let mut pool = Buf::new(m, 256)?;
    let mut shl = ShlInput::default();
    let mut has_shlink = false;
    let mut bundle_min: Option<Vec<u8>> = None;

    if root.other_keys > 0 {
        if root.bundle_count == 0 && root.shlink_count == 0 {
            return Err(malformed("expected card contents envelope {bundle?, shlink?}"));
        }
        return Err(malformed("unknown field in card contents envelope {bundle?, shlink?}"));
    }
    if root.bundle_count > 1 {
        return Err(malformed("duplicate \"bundle\" field"));
    }
    if root.shlink_count > 1 {
        return Err(malformed("duplicate \"shlink\" field"));
    }
    if let Some((s, e)) = root.shlink_span {
        let slice = trimmed.get(s..e).unwrap_or(&[]);
        let mut jr = JsonReader::new(slice);
        shl = parse_shlink_json(&mut jr, m, &mut pool)?;
        has_shlink = true;
    }
    if let Some((s, e)) = root.bundle_span {
        let slice = trimmed.get(s..e).unwrap_or(&[]);
        let validated = validate_fhir_bundle_json(slice)?;
        bundle_min = Some(minify_json(validated)?);
    }
    if !has_shlink && bundle_min.is_none() {
        return Err(malformed("expected card contents envelope {bundle?, shlink?}"));
    }

    let mut flags: u8 = 0;
    let shlink_wire: &[u8] = if has_shlink {
        flags |= FLAG_HAS_SHLINK;
        let mut bw = BitWriter::new(m, 1024)?;
        encode_shlink(&mut bw, &pool, &shl)?;
        bw.finish()
    } else {
        &[]
    };

    let bundle_wire: Vec<u8> = if let Some(raw_min) = bundle_min {
        flags |= FLAG_HAS_BUNDLE;
        let compressed = compress_zstd(&raw_min)?;
        if raw_min.len() < compressed.len() {
            flags |= FLAG_RAW_UNCOMPRESSED;
            raw_min
        } else {
            compressed
        }
    } else {
        Vec::new()
    };

    let total = 1usize
        .checked_add(shlink_wire.len())
        .and_then(|n| n.checked_add(bundle_wire.len()))
        .ok_or(limit("encoded payload size overflow"))?;
    if total > MAX_OUTPUT_BYTES {
        return Err(limit("encoded payload exceeds 16 MiB limit"));
    }

    let out = alloc::<M, u8>(m, total)?;
    put(out, 0, flags);
    if !shlink_wire.is_empty() {
        if let Some(dst) = out.get_mut(1..1 + shlink_wire.len()) {
            dst.copy_from_slice(shlink_wire);
        }
    }
    let b_off = 1 + shlink_wire.len();
    if !bundle_wire.is_empty() {
        if let Some(dst) = out.get_mut(b_off..b_off + bundle_wire.len()) {
            dst.copy_from_slice(&bundle_wire);
        }
    }
    Ok(out)
}

fn trim_json_ws(raw: &[u8]) -> &[u8] {
    let mut start = 0usize;
    let mut end = raw.len();
    while start < end && is_json_ws(at(raw, start)) {
        start += 1;
    }
    while end > start && is_json_ws(at(raw, end - 1)) {
        end -= 1;
    }
    raw.get(start..end).unwrap_or(&[])
}

fn minify_json(validated: &[u8]) -> R<Vec<u8>> {
    let mut out = Vec::new();
    if out.try_reserve(validated.len()).is_err() {
        return Err(limit("out of memory"));
    }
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
        } else if !is_json_ws(b) {
            out.push(b);
            if b == b'"' {
                in_str = true;
            }
        }
    }
    Ok(out)
}

fn decode_inner<M: Mem>(m: &mut M, inp: &[u8]) -> R<&'static [u8]> {
    let Some(&flags) = inp.first() else {
        return Err(malformed("empty payload"));
    };
    if (flags & FLAG_RESERVED_MASK) != 0 {
        return Err(unsupported("unsupported reserved flag bits"));
    }

    let has_bundle = (flags & FLAG_HAS_BUNDLE) != 0;
    let has_shlink = (flags & FLAG_HAS_SHLINK) != 0;
    let raw_uncompressed = (flags & FLAG_RAW_UNCOMPRESSED) != 0;

    if !has_bundle && !has_shlink {
        return Err(malformed("flags must set has_bundle and/or has_shlink"));
    }
    if !has_bundle && raw_uncompressed {
        return Err(malformed("raw_uncompressed flag requires has_bundle"));
    }

    let mut rest = inp.get(1..).unwrap_or(&[]);
    let mut pool = Buf::new(m, 256)?;
    let mut shl = ShlInput::default();

    if has_shlink {
        let mut br = BitReader::new(rest);
        shl = decode_shlink(&mut br, m, &mut pool)?;
        // Byte-align the SHLink bitstream and verify zero padding bits.
        if br.bit_pos != 0 {
            let rem = 8 - br.bit_pos;
            let pad = br.read_bits(rem)?;
            if pad != 0 {
                return Err(malformed("non-zero padding bits after shlink"));
            }
        }
        rest = rest.get(br.byte_pos..).unwrap_or(&[]);
        if !has_bundle && !rest.is_empty() {
            return Err(malformed("trailing bytes after shlink"));
        }
    }

    if !has_bundle {
        let mut out = Buf::new(m, 256)?;
        out.ws(m, b"{\"shlink\":");
        emit_shlink_json(m, &mut out, &pool, &shl);
        out.wb(m, b'}');
        if out.oom {
            return Err(limit("out of memory"));
        }
        return Ok(out.into_slice());
    }

    if rest.is_empty() {
        return Err(malformed("empty bundle payload"));
    }

    let bundle_vec: Vec<u8>;
    let bundle_raw: &[u8] = if raw_uncompressed {
        if rest.len() > MAX_OUTPUT_BYTES {
            return Err(limit("bundle exceeds 16 MiB limit"));
        }
        rest
    } else {
        bundle_vec = decompress_zstd_bundle(rest)?;
        &bundle_vec
    };

    let bundle_trimmed = validate_fhir_bundle_json(bundle_raw)?;

    // Always emit card contents envelope: {"bundle":<Bundle>} or {"bundle":<Bundle>,"shlink":<ShLink>}.
    let extra = if has_shlink { 512 } else { 11 };
    let cap = bundle_trimmed.len().saturating_add(extra);
    if cap > MAX_OUTPUT_BYTES {
        return Err(limit("output exceeds 16 MiB limit"));
    }
    let mut out = Buf::new(m, cap)?;
    out.ws(m, b"{\"bundle\":");
    out.ws(m, bundle_trimmed);
    if has_shlink {
        out.ws(m, b",\"shlink\":");
        emit_shlink_json(m, &mut out, &pool, &shl);
    }
    out.wb(m, b'}');
    if out.oom {
        return Err(limit("out of memory"));
    }
    if out.n > MAX_OUTPUT_BYTES {
        return Err(limit("output exceeds 16 MiB limit"));
    }
    Ok(out.into_slice())
}

struct BoundedVecWriter {
    buf: Vec<u8>,
    max: usize,
    exceeded: bool,
}

impl RuzstdWrite for BoundedVecWriter {
    fn write(&mut self, data: &[u8]) -> Result<usize, IoError> {
        let Some(new_len) = self.buf.len().checked_add(data.len()) else {
            self.exceeded = true;
            return Err(IoError::from(IoErrorKind::Other));
        };
        if new_len > self.max {
            self.exceeded = true;
            return Err(IoError::from(IoErrorKind::Other));
        }
        if self.buf.try_reserve(data.len()).is_err() {
            self.exceeded = true;
            return Err(IoError::from(IoErrorKind::Other));
        }
        self.buf.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> Result<(), IoError> {
        Ok(())
    }
}

fn map_zstd_error(err: FrameDecoderError) -> E {
    match err {
        FrameDecoderError::WindowSizeTooBig { .. } => limit("zstd window size exceeds limit"),
        _ => malformed("invalid zstd frame"),
    }
}

fn decompress_zstd_bundle(src: &[u8]) -> R<Vec<u8>> {
    let dict = Dictionary::decode_dict(FHIR_112K_DICT)
        .map_err(|_| malformed("embedded dictionary decode error"))?;
    let dict_id = dict.id;

    let mut dec = FrameDecoder::new();
    dec.set_max_window_size(MAX_WINDOW_BYTES);
    dec.add_dict(dict).map_err(map_zstd_error)?;

    let mut cursor: &[u8] = src;
    dec.reset(&mut cursor).map_err(map_zstd_error)?;

    if dec.content_size() > MAX_OUTPUT_BYTES as u64 {
        return Err(limit("zstd declared content size exceeds 16 MiB limit"));
    }

    // Apply embedded FHIR 112 KiB dictionary even when ZSTD_c_dictIDFlag=0 omitted dict_id from frame header.
    dec.force_dict(dict_id).map_err(map_zstd_error)?;

    let mut writer = BoundedVecWriter {
        buf: Vec::new(),
        max: MAX_OUTPUT_BYTES,
        exceeded: false,
    };

    let mut blocks = 0usize;
    while !dec.is_finished() {
        blocks += 1;
        if blocks > MAX_BLOCKS {
            return Err(limit("zstd frame exceeds maximum block count"));
        }
        let before = cursor.len();
        dec.decode_blocks(&mut cursor, BlockDecodingStrategy::UptoBlocks(1))
            .map_err(map_zstd_error)?;
        if dec.collect_to_writer(&mut writer).is_err() {
            return Err(if writer.exceeded {
                limit("decompressed bundle exceeds 16 MiB limit")
            } else {
                malformed("zstd output drain failed")
            });
        }
        if !dec.is_finished() && cursor.len() == before {
            return Err(malformed("truncated zstd frame"));
        }
    }

    if dec.collect_to_writer(&mut writer).is_err() {
        return Err(if writer.exceeded {
            limit("decompressed bundle exceeds 16 MiB limit")
        } else {
            malformed("zstd final drain failed")
        });
    }

    if !cursor.is_empty() {
        return Err(malformed("trailing bytes after zstd frame"));
    }

    Ok(writer.buf)
}

/// Validate strict UTF-8 + RFC 8259 JSON syntax (bounded nesting depth, zero panics)
/// and verify the root JSON object is a FHIR Bundle (`"resourceType":"Bundle"` and `"entry":[...]`).
fn validate_fhir_bundle_json(raw: &[u8]) -> R<&[u8]> {
    if core::str::from_utf8(raw).is_err() {
        return Err(malformed("bundle payload is not valid UTF-8"));
    }

    // Trim optional outer JSON whitespace
    let mut start = 0usize;
    let mut end = raw.len();
    while start < end && is_json_ws(at(raw, start)) {
        start += 1;
    }
    while end > start && is_json_ws(at(raw, end - 1)) {
        end -= 1;
    }
    let trimmed = raw.get(start..end).unwrap_or(&[]);
    if trimmed.is_empty() || at(trimmed, 0) != b'{' {
        return Err(malformed("bundle JSON must be a JSON object"));
    }

    let mut v = JsonValidator { s: trimmed, p: 0 };
    let (has_rt_bundle, has_entry_array) = v.validate_root_bundle_object()?;
    v.skip_ws();
    if v.p != trimmed.len() {
        return Err(malformed("trailing tokens after bundle JSON"));
    }
    if !has_rt_bundle {
        return Err(malformed("JSON object missing resourceType:\"Bundle\""));
    }
    if !has_entry_array {
        return Err(malformed("Bundle JSON missing \"entry\" array"));
    }
    Ok(trimmed)
}

#[inline]
fn is_json_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\r' | b'\n')
}

struct JsonValidator<'a> {
    s: &'a [u8],
    p: usize,
}

impl<'a> JsonValidator<'a> {
    #[inline]
    fn peek(&self) -> Option<u8> {
        self.s.get(self.p).copied()
    }

    #[inline]
    fn skip_ws(&mut self) {
        while let Some(b) = self.peek() {
            if is_json_ws(b) {
                self.p += 1;
            } else {
                break;
            }
        }
    }

    fn expect(&mut self, ch: u8) -> R<()> {
        if self.peek() == Some(ch) {
            self.p += 1;
            Ok(())
        } else {
            Err(malformed("invalid JSON syntax"))
        }
    }

    /// Parse a JSON string and return its raw inner slice (without quotes) if it contains no escapes,
    /// or `None` if it contained escape sequences (still fully validated).
    fn parse_string(&mut self) -> R<Option<&'a [u8]>> {
        self.expect(b'"')?;
        let start = self.p;
        let mut has_escape = false;
        while let Some(b) = self.peek() {
            self.p += 1;
            if b == b'"' {
                let raw = self.s.get(start..self.p - 1).unwrap_or(&[]);
                return Ok(if has_escape { None } else { Some(raw) });
            }
            if b < 0x20 {
                return Err(malformed("unescaped control character in JSON string"));
            }
            if b == b'\\' {
                has_escape = true;
                let Some(esc) = self.peek() else {
                    return Err(malformed("unterminated JSON escape"));
                };
                self.p += 1;
                match esc {
                    b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't' => {}
                    b'u' => {
                        for _ in 0..4 {
                            let Some(h) = self.peek() else {
                                return Err(malformed("truncated \\u escape"));
                            };
                            if !h.is_ascii_hexdigit() {
                                return Err(malformed("invalid hex in \\u escape"));
                            }
                            self.p += 1;
                        }
                    }
                    _ => return Err(malformed("invalid JSON escape sequence")),
                }
            }
        }
        Err(malformed("unterminated JSON string"))
    }

    fn parse_number(&mut self) -> R<()> {
        if self.peek() == Some(b'-') {
            self.p += 1;
        }
        match self.peek() {
            Some(b'0') => {
                self.p += 1;
            }
            Some(b'1'..=b'9') => {
                self.p += 1;
                while matches!(self.peek(), Some(b'0'..=b'9')) {
                    self.p += 1;
                }
            }
            _ => return Err(malformed("invalid JSON number")),
        }
        if self.peek() == Some(b'.') {
            self.p += 1;
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(malformed("invalid JSON fraction"));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.p += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            self.p += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.p += 1;
            }
            if !matches!(self.peek(), Some(b'0'..=b'9')) {
                return Err(malformed("invalid JSON exponent"));
            }
            while matches!(self.peek(), Some(b'0'..=b'9')) {
                self.p += 1;
            }
        }
        Ok(())
    }

    fn expect_literal(&mut self, lit: &[u8]) -> R<()> {
        let Some(slice) = self.s.get(self.p..self.p.saturating_add(lit.len())) else {
            return Err(malformed("truncated JSON literal"));
        };
        if slice != lit {
            return Err(malformed("invalid JSON literal"));
        }
        self.p += lit.len();
        Ok(())
    }

    fn parse_value(&mut self, depth: usize) -> R<()> {
        if depth > MAX_JSON_DEPTH {
            return Err(limit("JSON nesting depth exceeds limit"));
        }
        self.skip_ws();
        match self.peek() {
            Some(b'"') => {
                self.parse_string()?;
                Ok(())
            }
            Some(b'{') => self.parse_object(depth + 1),
            Some(b'[') => self.parse_array(depth + 1),
            Some(b't') => self.expect_literal(b"true"),
            Some(b'f') => self.expect_literal(b"false"),
            Some(b'n') => self.expect_literal(b"null"),
            Some(b'-' | b'0'..=b'9') => self.parse_number(),
            _ => Err(malformed("unexpected token in JSON")),
        }
    }

    fn parse_array(&mut self, depth: usize) -> R<()> {
        if depth > MAX_JSON_DEPTH {
            return Err(limit("JSON nesting depth exceeds limit"));
        }
        self.expect(b'[')?;
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.p += 1;
            return Ok(());
        }
        loop {
            self.parse_value(depth)?;
            self.skip_ws();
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

    fn parse_object(&mut self, depth: usize) -> R<()> {
        if depth > MAX_JSON_DEPTH {
            return Err(limit("JSON nesting depth exceeds limit"));
        }
        self.expect(b'{')?;
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.p += 1;
            return Ok(());
        }
        loop {
            self.skip_ws();
            self.parse_string()?;
            self.skip_ws();
            self.expect(b':')?;
            self.parse_value(depth)?;
            self.skip_ws();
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

    fn validate_root_bundle_object(&mut self) -> R<(bool, bool)> {
        self.expect(b'{')?;
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.p += 1;
            return Ok((false, false));
        }
        let mut has_rt_bundle = false;
        let mut has_entry_array = false;
        loop {
            self.skip_ws();
            let key = self.parse_string()?;
            self.skip_ws();
            self.expect(b':')?;
            self.skip_ws();

            if key == Some(b"resourceType") {
                if self.peek() == Some(b'"') {
                    let val = self.parse_string()?;
                    if val == Some(b"Bundle") {
                        has_rt_bundle = true;
                    }
                } else {
                    self.parse_value(1)?;
                }
            } else if key == Some(b"entry") {
                if self.peek() == Some(b'[') {
                    has_entry_array = true;
                    self.parse_array(1)?;
                } else {
                    self.parse_value(1)?;
                }
            } else {
                self.parse_value(1)?;
            }

            self.skip_ws();
            match self.peek() {
                Some(b',') => {
                    self.p += 1;
                }
                Some(b'}') => {
                    self.p += 1;
                    return Ok((has_rt_bundle, has_entry_array));
                }
                _ => return Err(malformed("expected ',' or '}' in Bundle root object")),
            }
        }
    }

    fn scan_root_encode_input(&mut self) -> R<RootEncodeScan> {
        self.expect(b'{')?;
        self.skip_ws();
        let mut scan = RootEncodeScan::default();
        if self.peek() == Some(b'}') {
            self.p += 1;
            return Ok(scan);
        }
        loop {
            self.skip_ws();
            let key = self.parse_string()?;
            self.skip_ws();
            self.expect(b':')?;
            self.skip_ws();

            let val_start = self.p;
            if key == Some(b"bundle") {
                scan.bundle_count += 1;
                let is_null = self.peek() == Some(b'n');
                self.parse_value(1)?;
                if !is_null {
                    scan.bundle_span = Some((val_start, self.p));
                }
            } else if key == Some(b"shlink") {
                scan.shlink_count += 1;
                let is_null = self.peek() == Some(b'n');
                self.parse_value(1)?;
                if !is_null {
                    scan.shlink_span = Some((val_start, self.p));
                }
            } else {
                scan.other_keys += 1;
                self.parse_value(1)?;
            }

            self.skip_ws();
            match self.peek() {
                Some(b',') => {
                    self.p += 1;
                }
                Some(b'}') => {
                    self.p += 1;
                    return Ok(scan);
                }
                _ => return Err(malformed("expected ',' or '}' in root object")),
            }
        }
    }
}

#[derive(Default)]
struct RootEncodeScan {
    bundle_count: usize,
    bundle_span: Option<(usize, usize)>,
    shlink_count: usize,
    shlink_span: Option<(usize, usize)>,
    other_keys: usize,
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::boxed::Box;
    use alloc::vec;

    struct TestArena {
        used: usize,
    }

    impl Mem for TestArena {
        fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
            self.used += n * core::mem::size_of::<T>();
            let v = vec![T::default(); n];
            Some(Box::leak(v.into_boxed_slice()))
        }
        fn used(&self) -> usize {
            self.used
        }
    }

    #[test]
    fn rejects_bare_bundle_on_encode() {
        let mut mem = TestArena { used: 0 };
        let out = encode(&mut mem, br#"{"resourceType":"Bundle","entry":[]}"#, |b| Ok(b.to_vec()));
        assert_eq!(out.status, St::Malformed as u32);
        assert!(core::str::from_utf8(out.data).unwrap().contains("envelope"));
    }

    #[test]
    fn encodes_and_decodes_bundle_envelope_only() {
        let mut mem = TestArena { used: 0 };
        let inp = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[]}}"#;
        let enc = encode(&mut mem, inp, |b| Ok(alloc::vec![0u8; b.len() + 10]));
        assert_eq!(enc.status, St::Ok as u32);
        assert_eq!(enc.data[0], FLAG_HAS_BUNDLE | FLAG_RAW_UNCOMPRESSED);
        // Wire bytes contain ONLY the raw bundle JSON after flags byte (0 extra wire bytes).
        assert_eq!(&enc.data[1..], br#"{"resourceType":"Bundle","type":"collection","entry":[]}"#);

        let dec = decode(&mut mem, enc.data);
        assert_eq!(dec.status, St::Ok as u32);
        assert_eq!(dec.data, inp);
    }

    #[test]
    fn rejects_unknown_and_duplicate_keys_on_encode() {
        let mut mem = TestArena { used: 0 };
        let dup = br#"{"bundle":{"resourceType":"Bundle","entry":[]},"bundle":null}"#;
        assert_eq!(encode(&mut mem, dup, |b| Ok(b.to_vec())).status, St::Malformed as u32);

        let extra = br#"{"bundle":{"resourceType":"Bundle","entry":[]},"foo":1}"#;
        assert_eq!(encode(&mut mem, extra, |b| Ok(b.to_vec())).status, St::Malformed as u32);

        let empty = br#"{}"#;
        assert_eq!(encode(&mut mem, empty, |b| Ok(b.to_vec())).status, St::Malformed as u32);
    }
}
