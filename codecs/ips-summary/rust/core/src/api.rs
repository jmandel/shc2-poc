//! Public codec API: encode (JSON model -> compact wire bytes) and decode (wire bytes -> FHIR R4 IPS Bundle)
//! with strict canonical re-encode verification.

use crate::bundle;
use crate::json;
use crate::util::*;
use crate::wire;

pub struct Out {
    pub status: u32,
    pub data: &'static [u8],
}

fn fail<M: Mem>(mem: &mut M, e: E) -> Out {
    let msg = e.msg.as_bytes();
    match Buf::new(mem, msg.len().max(1)) {
        Ok(mut b) => {
            let _ = b.s(mem, msg);
            let n = b.n;
            Out { status: e.st as u32, data: b.b.get(..n).unwrap_or(&[]) }
        }
        Err(_) => Out { status: e.st as u32, data: b"out of memory" },
    }
}

pub fn encode<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let model = match json::parse_model(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    match wire::encode_model(mem, &model) {
        Ok(bytes) => Out { status: 0, data: bytes },
        Err(e) => fail(mem, e),
    }
}

pub fn decode<M: Mem>(mem: &mut M, input: &[u8]) -> Out {
    let model = match wire::decode_model(mem, input) {
        Ok(x) => x,
        Err(e) => return fail(mem, e),
    };
    // Canonical check: re-encoding the decoded model MUST produce the exact same input bytes!
    match wire::encode_model(mem, &model) {
        Ok(re) => {
            if re != input {
                return fail(mem, malformed("card is not in canonical form"));
            }
        }
        Err(e) => return fail(mem, e),
    }
    match bundle::emit_bundle(mem, &model) {
        Ok(json_bytes) => Out { status: 0, data: json_bytes },
        Err(e) => fail(mem, e),
    }
}
