//! Pure `#![no_std]`, `#![forbid(unsafe_code)]`, zero-float, zero-panic
//! Home Blood Pressure & Self-Measured Blood Pressure (SMBP) codec
//! targeting CardX Hypertension Management IG, HL7 PHD STU2.0.1, and US Core Blood Pressure.

#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod codec;
pub mod json;
pub mod model;
pub mod stats;

use shc2_codec_kit::{fail, Mem, Out};

pub fn encode<M: Mem>(mem: &mut M, inp: &'static [u8]) -> Out {
    match json::parse_record(mem, inp).and_then(|rec| codec::encode_record(mem, &rec)) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(mem, e),
    }
}

pub fn decode<M: Mem>(mem: &mut M, inp: &'static [u8]) -> Out {
    match codec::decode_record(mem, inp).and_then(|rec| bundle::render_bundle(mem, &rec)) {
        Ok(out) => Out { status: 0, data: out },
        Err(e) => fail(mem, e),
    }
}
