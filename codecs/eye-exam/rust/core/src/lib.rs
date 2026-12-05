//! Core library for the `eye-exam` hash-addressed SHC2 WASM codec.
//! `#![no_std]`, `#![forbid(unsafe_code)]`, zero floats, zero panics.

#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod json;
pub mod model;
pub mod wire;

use shc2_codec_kit::{fail, Buf, Mem, Out};

pub fn encode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    match encode_inner(m, input) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(m, e),
    }
}

pub fn decode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    match decode_inner(m, input) {
        Ok(json_bytes) => Out { status: 0, data: json_bytes },
        Err(e) => fail(m, e),
    }
}

fn encode_inner<M: Mem>(m: &mut M, input: &[u8]) -> shc2_codec_kit::R<&'static [u8]> {
    let mut text = Buf::new(m, 512)?;
    let rec = json::parse_model_json(m, input, &mut text)?;
    wire::encode_wire(m, &rec, &text)
}

fn decode_inner<M: Mem>(m: &mut M, input: &[u8]) -> shc2_codec_kit::R<&'static [u8]> {
    let mut text = Buf::new(m, 512)?;
    let rec = wire::decode_wire(m, input, &mut text)?;
    bundle::render_output(m, &rec, &text)
}
