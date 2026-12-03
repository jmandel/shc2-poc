//! cycle-year-tools.wasm: the codec's exports plus a trace and parameterised
//! encode/decode for sensitivity studies. Not a registry module.
#![no_std]
#![deny(unsafe_code)]

#[allow(unsafe_code)]
#[path = "../../shim.rs"]
mod shim;

use cycle_year_core::Params;
use shim::run;

fn params(a: i32, b: i32, c: i32, d: i32, e: i32, f: i32, g: i32, h: i32, i: i32) -> Params {
    let x = |v: i32, def: u32| if v < 0 { def } else { v as u32 };
    let p = Params::DEFAULT;
    Params {
        alpha: x(a, p.alpha),
        limit: x(b, p.limit),
        pmin: x(c, p.pmin),
        gap: x(d, p.gap),
        pred: x(e, p.pred),
        ema: x(f, p.ema),
        decay: x(g, p.decay),
        phases: x(h, p.phases),
        scan: x(i, p.scan),
    }
}

/// JSON: how the bits of a card are spent (per category and per symbol).
// `no_mangle` trips the unsafe_code lint (exported names could collide at link
// time); these names are unique to this module. No unsafe operation is involved.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn cy_trace(ptr: i32, len: i32) -> i32 {
    run(ptr, len, |m, inp| cycle_year_core::trace(m, inp, Params::DEFAULT))
}

/// Encode with alternative model constants (-1 = default). For sensitivity studies only.
// `no_mangle` trips the unsafe_code lint (exported names could collide at link
// time); these names are unique to this module. No unsafe operation is involved.
#[allow(unsafe_code)]
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn cy_encode_p(ptr: i32, len: i32, a: i32, b: i32, c: i32, d: i32, e: i32, f: i32, g: i32, h: i32, i: i32) -> i32 {
    let p = params(a, b, c, d, e, f, g, h, i);
    run(ptr, len, |m, inp| cycle_year_core::encode(m, inp, p))
}
// `no_mangle` trips the unsafe_code lint (exported names could collide at link
// time); these names are unique to this module. No unsafe operation is involved.
#[allow(unsafe_code)]
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn cy_decode_p(ptr: i32, len: i32, a: i32, b: i32, c: i32, d: i32, e: i32, f: i32, g: i32, h: i32, i: i32) -> i32 {
    let p = params(a, b, c, d, e, f, g, h, i);
    run(ptr, len, |m, inp| cycle_year_core::decode_traced(m, inp, p))
}

/// JSON {"modelled","plain","decisions"}: both coding modes' sizes, without the card limit.
// `no_mangle` trips the unsafe_code lint; see above.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn cy_sizes(ptr: i32, len: i32) -> i32 {
    run(ptr, len, |m, inp| cycle_year_core::sizes(m, inp, Params::DEFAULT))
}
/// The card in a forced mode (0 modelled, 1 plain): for canonical-form tests.
// `no_mangle` trips the unsafe_code lint; see above.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn cy_encode_mode(ptr: i32, len: i32, plain: i32) -> i32 {
    run(ptr, len, |m, inp| cycle_year_core::encode_forced(m, inp, Params::DEFAULT, plain != 0))
}

/// JSON cost report of a card (kind 0) or of a model's card (kind 1): work, decisions,
/// facts, Bundle bytes, memory and an instruction estimate, for "costly to decode" warnings.
// `no_mangle` trips the unsafe_code lint; see above.
#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn cy_cost(ptr: i32, len: i32, kind: i32) -> i32 {
    run(ptr, len, |m, inp| cycle_year_core::cost(m, inp, kind == 1, Params::DEFAULT))
}
