//! Public codec API (`encode` and canonical-checked `decode`).

use crate::bundle;
use crate::json;
use crate::util::*;
use crate::wire;

pub struct Out {
    pub status: u32,
    pub data: &'static [u8],
}

fn fail<M: Mem>(mem: &mut M, e: E) -> Out {
    let msg = e.msg.as_bytes();
    match Buf::new(mem, msg.len().max(1)) {
        Ok(mut b) => {
            let _ = b.s(mem, msg);
            Out { status: e.st as u32, data: b.into_slice() }
        }
        Err(_) => Out { status: e.st as u32, data: b"out of memory" },
    }
}

pub fn encode<M: Mem + shc2_codec_kit::Mem>(mem: &mut M, input: &[u8]) -> Out {
    let mut kit_text = match shc2_codec_kit::Buf::new(mem, 256) {
        Ok(b) => b,
        Err(_) => return fail(mem, limit("out of memory")),
    };
    let strip = match json::parse_strip(mem, input, &mut kit_text) {
        Ok(s) => s,
        Err(e) => return fail(mem, e),
    };
    match wire::encode_strip(mem, &strip, &kit_text) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(mem, e),
    }
}

pub fn decode<M: Mem + shc2_codec_kit::Mem>(mem: &mut M, card: &[u8]) -> Out {
    let mut kit_text = match shc2_codec_kit::Buf::new(mem, 256) {
        Ok(b) => b,
        Err(_) => return fail(mem, limit("out of memory")),
    };
    let strip = match wire::decode_strip(mem, card, &mut kit_text) {
        Ok(s) => s,
        Err(e) => return fail(mem, e),
    };
    // Strict canonicality check: re-encoding the decoded model must reproduce the exact input bytes.
    let again = match wire::encode_strip(mem, &strip, &kit_text) {
        Ok(bytes) => bytes,
        Err(e) => return fail(mem, e),
    };
    if again != card {
        return fail(mem, malformed("non-canonical ecg-strip card"));
    }
    match bundle::render_bundle(mem, &strip, &kit_text) {
        Ok(json_out) => Out { status: 0, data: json_out },
        Err(e) => fail(mem, e),
    }
}
