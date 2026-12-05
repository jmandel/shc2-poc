//! `#![no_std]`, `#![forbid(unsafe_code)]`, zero-float, zero-panic core for the `cied-implant`
//! Cardiac Implantable Electronic Device (Pacemaker / ICD / CRT-D / CRT-P / ILR) Wallet Card codec.

#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod json;
pub mod model;
pub mod wire;

use shc2_codec_kit::{fail, Mem, Out, St};

pub fn encode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    match json::parse_model(m, input).and_then(|model| wire::encode_wire(m, &model)) {
        Ok(bytes) => Out { status: St::Ok as u32, data: bytes },
        Err(e) => fail(m, e),
    }
}

pub fn decode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    match wire::decode_wire(m, input).and_then(|model| bundle::render_output(m, &model)) {
        Ok(json_bytes) => Out { status: St::Ok as u32, data: json_bytes },
        Err(e) => fail(m, e),
    }
}
