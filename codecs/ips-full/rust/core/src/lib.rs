//! `ips-full` Core: 732,411-concept HL7 FHIR R4 IPS 2.0.1 + Big-4 Clinical + `1A` SHLink Codec.
//! `#![no_std]`, `#![forbid(unsafe_code)]`, zero floats, zero panics, strict canonicality.

#![no_std]
#![forbid(unsafe_code)]

pub mod bundle;
pub mod json;
pub mod model;
pub mod wire;

use shc2_codec_kit::{fail, malformed, Mem, Out};
use shc2_termpack::TermPack;

/// Embedded Tier T7 `TPK1` terminology pack (SNOMED CT US, LOINC 2.83, RxNorm 2026,
/// ICD-10-CM 2026, WHO ATC, EDQM, UCUM Common, CVX, HCPCS 2025, IPS Absent/Unknown).
pub static TERMPACK_BYTES: &[u8] = include_bytes!("termpack.tpk");

pub fn termpack() -> Option<TermPack<'static>> {
    TermPack::parse(TERMPACK_BYTES)
}

pub fn encode<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let Some(tp) = termpack() else {
        return fail(mem, malformed("embedded termpack corrupt"));
    };
    let model = match json::parse_model(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    match wire::encode_model(mem, &tp, &model) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(mem, e),
    }
}

pub fn decode<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let Some(tp) = termpack() else {
        return fail(mem, malformed("embedded termpack corrupt"));
    };
    let model = match wire::decode_model(mem, &tp, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    // Strict canonicality check: re-encoding the decoded model MUST match input bit-for-bit.
    match wire::encode_model(mem, &tp, &model) {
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
