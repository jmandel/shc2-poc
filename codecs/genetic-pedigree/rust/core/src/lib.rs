#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod json;
pub mod model;
pub mod tables;
pub mod wire;

pub use shc2_codec_kit::{Mem, Out, Pod};

pub fn encode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    match json::parse_pedigree_json(m, input).and_then(|ped| wire::encode_wire(m, &ped)) {
        Ok(bytes) => Out { status: shc2_codec_kit::St::Ok as u32, data: bytes },
        Err(e) => shc2_codec_kit::fail(m, e),
    }
}

pub fn decode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    match wire::decode_wire(m, input).and_then(|ped| bundle::emit_output(m, &ped)) {
        Ok(json_bytes) => Out { status: shc2_codec_kit::St::Ok as u32, data: json_bytes },
        Err(e) => shc2_codec_kit::fail(m, e),
    }
}
