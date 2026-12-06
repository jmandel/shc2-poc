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

pub use util::{Mem, Out, Pod};

fn finish<M: Mem>(m: &mut M, res: util::R<&'static [u8]>) -> Out {
    match res {
        Ok(data) => Out { status: 0, data },
        Err(e) => util::fail(m, e),
    }
}

pub fn decode<M: Mem>(m: &mut M, inp: &[u8]) -> Out {
    let res = (|| {
        let chart = codec::decode_chart(m, inp)?;
        bundle::emit_bundle(m, &chart)
    })();
    finish(m, res)
}

pub fn encode<M: Mem>(m: &mut M, inp: &[u8]) -> Out {
    let res = (|| {
        let chart = model::parse_model_json(m, inp)?;
        codec::encode_chart(m, &chart)
    })();
    finish(m, res)
}
