//! Entropy coding backends for `shc2-fhir-engine`:
//! - `act6f_rng`: 6-bucket Activity-Context Adaptive Carry-Range Coder for physiological signal columns
//! - `brotli_wrap`: Pure-Rust Brotli-11 (`-w 22`) with `SpecDict-2M` preset dictionary
//! - `lzma1_wrap`: Pure-Rust raw `LZMA1(lc=0, lp=0, pb=0)` with full `2 MiB` `SpecDict-2M` preset dictionary

pub mod act6f_rng;
pub mod brotli_wrap;
pub mod lzma1_wrap;
