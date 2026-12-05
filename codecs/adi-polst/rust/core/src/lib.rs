//! `adi-polst` Core: Advance Directives, Healthcare Proxy & Portable Medical Orders (ADI / POLST).
//! `#![no_std]`, `#![forbid(unsafe_code)]`, zero floats, zero panics, strict canonicality.

#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod json;
pub mod model;
pub mod wire;

use shc2_codec_kit::{fail, malformed, Mem, Out};

pub fn encode<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let model = match json::parse_model(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    match wire::encode_wire(mem, &model) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(mem, e),
    }
}

pub fn decode<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let model = match wire::decode_wire(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    // Strict canonicality check: re-encoding the decoded model MUST match input bit-for-bit.
    match wire::encode_wire(mem, &model) {
        Ok(re) => {
            if re != input {
                return fail(mem, malformed("card is not in canonical form"));
            }
        }
        Err(e) => return fail(mem, e),
    }
    match bundle::emit_output(mem, &model) {
        Ok(json_bytes) => Out { status: 0, data: json_bytes },
        Err(e) => fail(mem, e),
    }
}
