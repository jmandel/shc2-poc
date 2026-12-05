#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod json;
pub mod model;
pub mod util;
pub mod wire;

pub use util::{Mem, Out, Pod};

pub fn encode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    let mut rx = model::VisionRx::empty();
    match json::parse_model_json(input, &mut rx).and_then(|()| wire::encode_wire(m, &rx)) {
        Ok(bytes) => Out::ok(bytes),
        Err(e) => Out::err(e),
    }
}

pub fn decode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    let mut rx = model::VisionRx::empty();
    match wire::decode_wire(m, input, &mut rx).and_then(|()| bundle::render_bundle(m, &rx)) {
        Ok(json_bytes) => Out::ok(json_bytes),
        Err(e) => Out::err(e),
    }
}
