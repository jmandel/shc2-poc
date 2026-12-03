//! cycle-year codec core: the wire format (FORMAT.md), encoder, decoder and
//! canonical Bundle renderer. No `unsafe`, no allocation crate, no floating
//! point; all memory comes from a `Mem` the ABI shim provides.
#![cfg_attr(not(test), no_std)]
#![forbid(unsafe_code)]

pub mod api;
pub mod bundle;
pub mod check;
pub mod cm;
pub mod concepts;
pub mod json;
pub mod model;
pub mod parse;
pub mod rc;
pub mod trace;
pub mod util;
pub mod vocab;
pub mod walk;

pub use api::{cost, decode, decode_traced, encode, encode_forced, sizes, trace, Out};
pub use cm::Params;
pub use util::{Mem, Pod};
