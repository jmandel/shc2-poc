//! `#![no_std]`, zero-float, zero-panic core for `oncology-mcode`
//! (Cancer Treatment, Biomarker & Survivorship Passports — HL7 mCODE 4.0.0 Full FHIR Lockdown).

#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod json;
pub mod model;
pub mod tables;
pub mod wire;

pub use shc2_codec_kit::{fail, Mem, Out, Pod};

/// Encode a closed `{ "bundle": Shc2OncologyMcodeBundle, "shlink"?: ShlInput }` JSON envelope
/// into a canonical `oncology-mcode` wire payload.
pub fn encode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    match encode_inner(m, input) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(m, e),
    }
}

fn encode_inner<M: Mem>(m: &mut M, input: &[u8]) -> shc2_codec_kit::R<&'static [u8]> {
    let mut text = shc2_codec_kit::Buf::new(m, 1024)?;
    let mut summary = model::OncologySummary::default();
    json::parse_model_json(m, input, &mut text, &mut summary)?;
    wire::encode_wire(m, &summary, &text)
}

/// Decode a canonical `oncology-mcode` wire payload into a canonical card-contents envelope
/// (`{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}`).
pub fn decode<M: Mem>(m: &mut M, input: &[u8]) -> Out {
    match decode_inner(m, input) {
        Ok(json_bytes) => Out { status: 0, data: json_bytes },
        Err(e) => fail(m, e),
    }
}

fn decode_inner<M: Mem>(m: &mut M, input: &[u8]) -> shc2_codec_kit::R<&'static [u8]> {
    let mut text = shc2_codec_kit::Buf::new(m, 1024)?;
    let mut summary = model::OncologySummary::default();
    wire::decode_wire(m, input, &mut text, &mut summary)?;
    bundle::render_output(m, &summary, &text)
}
