#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod json;
pub mod model;
pub mod wire;

use shc2_codec_kit::{fail, Buf, Mem, Out, St};

pub fn encode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    let mut text = match Buf::new(m, 512) {
        Ok(b) => b,
        Err(e) => return fail(m, e),
    };
    let res = json::parse_record(m, &mut text, input)
        .and_then(|rec| wire::encode_wire(m, &text, &rec));
    match res {
        Ok(bytes) => Out { status: St::Ok as u32, data: bytes },
        Err(e) => fail(m, e),
    }
}

pub fn decode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    let mut text = match Buf::new(m, 512) {
        Ok(b) => b,
        Err(e) => return fail(m, e),
    };
    let res = wire::decode_wire(m, &mut text, input)
        .and_then(|rec| bundle::render_output(m, &text, &rec));
    match res {
        Ok(bytes) => Out { status: St::Ok as u32, data: bytes },
        Err(e) => fail(m, e),
    }
}
