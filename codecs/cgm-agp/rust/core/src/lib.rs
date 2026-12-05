//! Pure `#![no_std]`, `#![forbid(unsafe_code)]`, zero-float, zero-panic
//! lossless CGM + deterministic HL7 FHIR CGM IG summary codec.

#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod codec;
pub mod json;
pub mod model;
pub mod rc;
pub mod stats;
pub mod util;

pub use util::{Mem, Pod};

#[derive(Clone, Copy)]
pub struct Out {
    pub status: u32,
    pub data: &'static [u8],
}

fn err_out(e: util::E) -> Out {
    Out {
        status: e.st as u32,
        data: e.msg.as_bytes(),
    }
}

pub fn encode<M: Mem>(mem: &mut M, inp: &'static [u8]) -> Out {
    match json::parse_record(mem, inp).and_then(|rec| codec::encode_record(mem, &rec)) {
        Ok(bytes) => Out {
            status: 0,
            data: bytes,
        },
        Err(e) => err_out(e),
    }
}

pub fn decode<M: Mem>(mem: &mut M, inp: &'static [u8]) -> Out {
    match codec::decode_record(mem, inp).and_then(|rec| bundle::render_bundle(mem, &rec)) {
        Ok(json) => Out {
            status: 0,
            data: json,
        },
        Err(e) => err_out(e),
    }
}
