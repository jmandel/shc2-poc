//! Universal multi-FHIR-version (R4/R4B/R5/R6) generic FHIR Bundle + optional `1A` SHLink codec (v2).
//!
//! Pure `#![no_std]` + `alloc`, `#![forbid(unsafe_code)]`, pure-Rust Brotli-11 + `fhir112k.dict`
//! + schema-agnostic `ColFHIR-v2` predictive columnar mode.
//!
//! Wire format:
//! ```text
//! byte 0: flags
//!   bit 0 (0x01): has_bundle
//!   bit 1 (0x02): has_shlink
//!   bit 2 (0x04): raw_uncompressed (0 = Brotli w/ embedded 112 KiB FHIR dict; 1 = uncompressed UTF-8 JSON)
//!   bit 3 (0x08): colfhir_v2 (0 = Flat UTF-8 JSON; 1 = ColFHIR-v2 columnar+DAG+predictive container in Brotli)
//!   bits 4..7   : reserved (MUST be 0, else UNSUPPORTED)
//! if has_shlink:
//!   shc2_codec_kit::shlink bit-packed SHLink, zero-padded to next byte boundary
//! if has_bundle:
//!   remaining bytes -> raw UTF-8 JSON (if raw_uncompressed) or Brotli stream w/ embedded 112 KiB FHIR dict
//!                      containing either Flat UTF-8 JSON (colfhir_v2 == 0) or ColFHIR-v2 (colfhir_v2 == 1)
//! ```

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod colfhir;

use alloc::vec;
use alloc::vec::Vec;
use brotli::enc::{BrotliAlloc, BrotliCompressCustomIoCustomDict, BrotliEncoderParams};
use brotli::{
    Allocator, BrotliDecompressStream, BrotliResult, BrotliState, CustomRead, CustomWrite,
    SliceWrapper, SliceWrapperMut,
};
use shc2_codec_kit::bits::{BitReader, BitWriter};
use shc2_codec_kit::json::JsonReader;
use shc2_codec_kit::mem::*;
use shc2_codec_kit::shlink::{decode_shlink, emit_shlink_json, encode_shlink, parse_shlink_json, ShlInput};

pub const FLAG_HAS_BUNDLE: u8 = 0x01;
pub const FLAG_HAS_SHLINK: u8 = 0x02;
pub const FLAG_RAW_UNCOMPRESSED: u8 = 0x04;
pub const FLAG_COLFHIR: u8 = 0x08;
pub const FLAG_RESERVED_MASK: u8 = 0xF0;

pub const MAX_OUTPUT_BYTES: usize = 16 * 1024 * 1024;
pub const MAX_JSON_DEPTH: usize = 128;

/// Embedded 112 KiB multi-version FHIR dictionary trained on strictly held-out R4/R5 packages.
pub static FHIR_112K_DICT: &[u8] = include_bytes!("../../../fhir112k.dict");

pub fn decode<M: Mem>(m: &mut M, inp: &[u8]) -> Out {
    match decode_inner(m, inp) {
        Ok(data) => Out { status: St::Ok as u32, data },
        Err(e) => fail(m, e),
    }
}

pub fn encode<M: Mem>(m: &mut M, inp: &[u8]) -> Out {
    encode_with(m, inp, compress_brotli_bundle)
}

pub fn encode_with<M: Mem, F>(m: &mut M, inp: &[u8], compress: F) -> Out
where
    F: FnMut(&[u8]) -> R<Vec<u8>>,
{
    match encode_inner(m, inp, compress) {
        Ok(data) => Out { status: St::Ok as u32, data },
        Err(e) => fail(m, e),
    }
}

fn encode_inner<M: Mem, F>(m: &mut M, inp: &[u8], mut compress: F) -> R<&'static [u8]>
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

        // Try schema-agnostic ColFHIR-v2 + per-column predictive coding first for bundles >= 1024 B.
        let col_container = if raw_min.len() >= 1024 {
            colfhir::try_encode_colfhir(&raw_min)?
        } else {
            None
        };

        // If raw JSON is huge (> 256 KiB) and ColFHIR-v2 already shrank it by >= 4x (e.g.
        // multi-day CGM timeseries: 2.6 MB JSON -> 15 KB ColFHIR), skip compressing raw JSON
        // to save ~40 MiB of peak Brotli encoder state and hundreds of ms.
        let skip_flat = raw_min.len() > 256 * 1024
            && col_container
                .as_ref()
                .is_some_and(|c| c.len().saturating_mul(4) < raw_min.len());

        let mut best_flag: u8 = FLAG_RAW_UNCOMPRESSED;
        let mut best_wire: Vec<u8> = raw_min.clone();

        if !skip_flat {
            let flat_br = compress(&raw_min)?;
            if flat_br.len() <= best_wire.len() {
                best_flag = 0;
                best_wire = flat_br;
            }
        }

        if let Some(col_raw) = col_container {
            let col_br = compress(&col_raw)?;
            if col_br.len() < best_wire.len() {
                best_flag = FLAG_COLFHIR;
                best_wire = col_br;
            }
        }

        flags |= best_flag;
        best_wire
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
    let is_colfhir = (flags & FLAG_COLFHIR) != 0;

    if !has_bundle && !has_shlink {
        return Err(malformed("flags must set has_bundle and/or has_shlink"));
    }
    if !has_bundle && (raw_uncompressed || is_colfhir) {
        return Err(malformed("bundle mode flag requires has_bundle"));
    }
    if raw_uncompressed && is_colfhir {
        return Err(malformed("raw_uncompressed and colfhir flags are mutually exclusive"));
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
    } else if is_colfhir {
        let br_out = decompress_brotli_bundle(rest)?;
        bundle_vec = colfhir::decode_colfhir_to_json(&br_out)?;
        &bundle_vec
    } else {
        bundle_vec = decompress_brotli_bundle(rest)?;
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

#[derive(Clone, Copy, Default)]
struct VecAlloc;

struct VecMem<T>(Vec<T>);

impl<T> Default for VecMem<T> {
    fn default() -> Self {
        Self(Vec::new())
    }
}

impl<T> SliceWrapper<T> for VecMem<T> {
    fn slice(&self) -> &[T] {
        &self.0
    }
}

impl<T> SliceWrapperMut<T> for VecMem<T> {
    fn slice_mut(&mut self) -> &mut [T] {
        &mut self.0
    }
}

impl<T: Default + Clone> Allocator<T> for VecAlloc {
    type AllocatedMemory = VecMem<T>;

    fn alloc_cell(&mut self, len: usize) -> VecMem<T> {
        let mut v = Vec::new();
        if v.try_reserve_exact(len).is_ok() {
            v.resize(len, T::default());
        }
        VecMem(v)
    }

    fn free_cell(&mut self, mut data: VecMem<T>) {
        data.0.clear();
        data.0.shrink_to_fit();
    }
}

impl BrotliAlloc for VecAlloc {}

struct SliceReader<'a> {
    src: &'a [u8],
    pos: usize,
}

impl<'a> CustomRead<E> for SliceReader<'a> {
    fn read(&mut self, data: &mut [u8]) -> Result<usize, E> {
        let rem = self.src.len().saturating_sub(self.pos);
        let n = rem.min(data.len());
        if n > 0 {
            data[..n].copy_from_slice(&self.src[self.pos..self.pos + n]);
            self.pos += n;
        }
        Ok(n)
    }
}

struct BoundedVecWriter {
    buf: Vec<u8>,
    max: usize,
}

impl CustomWrite<E> for BoundedVecWriter {
    fn write(&mut self, data: &[u8]) -> Result<usize, E> {
        let Some(new_len) = self.buf.len().checked_add(data.len()) else {
            return Err(limit("compressed output size overflow"));
        };
        if new_len > self.max {
            return Err(limit("compressed output exceeds 16 MiB limit"));
        }
        if self.buf.try_reserve(data.len()).is_err() {
            return Err(limit("out of memory"));
        }
        self.buf.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> Result<(), E> {
        Ok(())
    }
}

pub fn compress_brotli_bundle(raw: &[u8]) -> R<Vec<u8>> {
    let mut params = BrotliEncoderParams::default();
    // Quality 11 (Zopfli HQ) for all payloads up to 512 KiB (covers every ColFHIR container and
    // every real QR-bound bundle); quality 6 for multi-megabyte non-columnar raw JSON so encoding
    // stays fast and well within the 64 MiB WASM memory ceiling.
    params.quality = if raw.len() <= 512 * 1024 { 11 } else { 6 };
    params.size_hint = raw.len();
    // Window covers the embedded 112 KiB FHIR dictionary + input, capped at 1 MiB (lgwin=20)
    // (or 512 KiB for huge >512 KiB raw JSON) so peak memory stays well under 64 MiB.
    let need = FHIR_112K_DICT.len().saturating_add(raw.len());
    let max_lgwin = if raw.len() <= 512 * 1024 { 20i32 } else { 19i32 };
    let mut lgwin = 18i32;
    while lgwin < max_lgwin && (1usize << (lgwin as u32)) < need {
        lgwin += 1;
    }
    params.lgwin = lgwin;

    let mut reader = SliceReader { src: raw, pos: 0 };
    let mut writer = BoundedVecWriter {
        buf: Vec::new(),
        max: MAX_OUTPUT_BYTES,
    };
    let mut in_buf = vec![0u8; 16_384];
    let mut out_buf = vec![0u8; 16_384];
    let mut noop_cb = |_: &mut brotli::interface::PredictionModeContextMap<brotli::InputReferenceMut>,
                       _: &mut [brotli::interface::StaticCommand],
                       _: brotli::InputPair,
                       _: &mut VecAlloc| {};

    BrotliCompressCustomIoCustomDict(
        &mut reader,
        &mut writer,
        &mut in_buf,
        &mut out_buf,
        &params,
        VecAlloc,
        &mut noop_cb,
        FHIR_112K_DICT,
        malformed("unexpected EOF during brotli compression"),
    )?;
    Ok(writer.buf)
}

fn decompress_brotli_bundle(src: &[u8]) -> R<Vec<u8>> {
    let mut dict_vec = Vec::new();
    if dict_vec.try_reserve_exact(FHIR_112K_DICT.len()).is_err() {
        return Err(limit("out of memory"));
    }
    dict_vec.extend_from_slice(FHIR_112K_DICT);

    let mut state = BrotliState::new_with_custom_dictionary(
        VecAlloc,
        VecAlloc,
        VecAlloc,
        VecMem(dict_vec),
    );

    let mut available_in = src.len();
    let mut input_offset = 0usize;
    let mut out_chunk = vec![0u8; 16_384];
    let mut out = Vec::new();
    let mut total_out = 0usize;

    loop {
        let mut available_out = out_chunk.len();
        let mut output_offset = 0usize;
        let res = BrotliDecompressStream(
            &mut available_in,
            &mut input_offset,
            src,
            &mut available_out,
            &mut output_offset,
            &mut out_chunk,
            &mut total_out,
            &mut state,
        );

        if output_offset > 0 {
            let Some(new_len) = out.len().checked_add(output_offset) else {
                return Err(limit("decompressed bundle exceeds 16 MiB limit"));
            };
            if new_len > MAX_OUTPUT_BYTES {
                return Err(limit("decompressed bundle exceeds 16 MiB limit"));
            }
            if out.try_reserve(output_offset).is_err() {
                return Err(limit("out of memory"));
            }
            out.extend_from_slice(&out_chunk[..output_offset]);
        }

        match res {
            BrotliResult::ResultSuccess => {
                if available_in != 0 {
                    return Err(malformed("trailing bytes after brotli stream"));
                }
                return Ok(out);
            }
            BrotliResult::NeedsMoreOutput => continue,
            BrotliResult::NeedsMoreInput => {
                return Err(malformed("truncated brotli stream"));
            }
            BrotliResult::ResultFailure => {
                return Err(malformed("invalid brotli stream"));
            }
        }
    }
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
        let out = encode_with(&mut mem, br#"{"resourceType":"Bundle","entry":[]}"#, |b| Ok(b.to_vec()));
        assert_eq!(out.status, St::Malformed as u32);
        assert!(core::str::from_utf8(out.data).unwrap().contains("envelope"));
    }

    #[test]
    fn encodes_and_decodes_bundle_envelope_only() {
        let mut mem = TestArena { used: 0 };
        let inp = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[]}}"#;
        let enc = encode_with(&mut mem, inp, |b| Ok(alloc::vec![0u8; b.len() + 10]));
        assert_eq!(enc.status, St::Ok as u32);
        assert_eq!(enc.data[0], FLAG_HAS_BUNDLE | FLAG_RAW_UNCOMPRESSED);
        // Wire bytes contain ONLY the raw bundle JSON after flags byte (0 extra wire bytes).
        assert_eq!(&enc.data[1..], br#"{"resourceType":"Bundle","type":"collection","entry":[]}"#);

        let dec = decode(&mut mem, enc.data);
        assert_eq!(dec.status, St::Ok as u32);
        assert_eq!(dec.data, inp);
    }

    #[test]
    fn brotli_dict_round_trip() {
        let mut mem = TestArena { used: 0 };
        let inp = br#"{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","name":[{"family":"Okafor","given":["Chidi"]}],"gender":"male","birthDate":"1965-11-18"}}]}}"#;
        let enc = encode(&mut mem, inp);
        assert_eq!(enc.status, St::Ok as u32);
        assert_eq!(enc.data[0], FLAG_HAS_BUNDLE);
        assert!(enc.data.len() < inp.len());

        let dec = decode(&mut mem, enc.data);
        assert_eq!(dec.status, St::Ok as u32);
        assert_eq!(dec.data, inp);
    }

    #[test]
    fn rejects_unknown_and_duplicate_keys_on_encode() {
        let mut mem = TestArena { used: 0 };
        let dup = br#"{"bundle":{"resourceType":"Bundle","entry":[]},"bundle":null}"#;
        assert_eq!(encode_with(&mut mem, dup, |b| Ok(b.to_vec())).status, St::Malformed as u32);

        let extra = br#"{"bundle":{"resourceType":"Bundle","entry":[]},"foo":1}"#;
        assert_eq!(encode_with(&mut mem, extra, |b| Ok(b.to_vec())).status, St::Malformed as u32);

        let empty = br#"{}"#;
        assert_eq!(encode_with(&mut mem, empty, |b| Ok(b.to_vec())).status, St::Malformed as u32);
    }
}
