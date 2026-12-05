#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod cpic;
pub mod json;
pub mod util;
pub mod wire;

pub use util::{Mem, Out, Pod};

pub fn decode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    match wire::decode_wire(m, input).and_then(|panel| bundle::render_bundle(m, &panel)) {
        Ok(data) => Out { status: 0, data },
        Err(e) => Out { status: e.st as u32, data: e.msg.as_bytes() },
    }
}

pub fn encode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    match json::parse_panel(m, input).and_then(|panel| wire::encode_wire(m, &panel)) {
        Ok(data) => Out { status: 0, data },
        Err(e) => Out { status: e.st as u32, data: e.msg.as_bytes() },
    }
}
