//! Core `#![no_std]`, `#![forbid(unsafe_code)]`, zero-float, zero-panic codec for
//! Digital Health Insurance & Benefit Cost-Sharing Cards (`insurance-card`).

#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod json;
pub mod model;
pub mod wire;

pub use shc2_codec_kit::{Mem, Out, Pod};

use shc2_codec_kit::{fail, Buf, St};

pub fn encode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    let mut text_buf = match Buf::new(m, 512) {
        Ok(b) => b,
        Err(e) => return fail(m, e),
    };
    let mut card = model::InsuranceCard::empty();
    match json::parse_card_json(m, input, &mut text_buf, &mut card)
        .and_then(|()| wire::encode_wire(m, &text_buf, &card))
    {
        Ok(bytes) => Out { status: St::Ok as u32, data: bytes },
        Err(e) => fail(m, e),
    }
}

pub fn decode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    let mut text_buf = match Buf::new(m, 512) {
        Ok(b) => b,
        Err(e) => return fail(m, e),
    };
    let mut card = model::InsuranceCard::empty();
    match wire::decode_wire(m, input, &mut text_buf, &mut card)
        .and_then(|()| bundle::render_card_contents(m, &text_buf, &card))
    {
        Ok(json_bytes) => Out { status: St::Ok as u32, data: json_bytes },
        Err(e) => fail(m, e),
    }
}
