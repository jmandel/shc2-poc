//! Core library for the Dental Chart SHA-256 extension codec.
//! `#![no_std]`, `#![forbid(unsafe_code)]`, zero floats, zero panics.

#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod codec;
pub mod model;
pub mod rc;
pub mod tooth;
pub mod util;

pub use util::{Mem, Pod};

pub struct Out {
    pub status: u32,
    pub data: &'static [u8],
}

fn finish(res: util::R<&'static [u8]>) -> Out {
    match res {
        Ok(data) => Out { status: 0, data },
        Err(e) => Out {
            status: e.st as u32,
            data: e.msg.as_bytes(),
        },
    }
}

pub fn decode<M: Mem>(m: &mut M, inp: &[u8]) -> Out {
    finish((|| {
        let chart = codec::decode_chart(m, inp)?;
        bundle::emit_bundle(m, &chart)
    })())
}

pub fn encode<M: Mem>(m: &mut M, inp: &[u8]) -> Out {
    finish((|| {
        let chart = model::parse_model_json(inp)?;
        codec::encode_chart(m, &chart)
    })())
}
