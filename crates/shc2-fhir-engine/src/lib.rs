//! Clean-slate, zero-overfit, composable FHIR R4/R5/R6 compression engine (`shc2-fhir-engine` v3).
//!
//! Strictly `#![no_std]` + `alloc` and `#![forbid(unsafe_code)]`.
//!
//! Architecture:
//! - **Tier 1 (Universal Pure-Spec Core):** Official HL7 R4+R5 Schema (`FSHM` v1) + 33 universal
//!   spec URL roots/prefixes + Official HL7 Core + THO 7.5.0 (`TPK2` v2) + Pure-Spec Hot-Last
//!   `SpecDict-2M` + `Hybrid-B` templates + `minLen >= 8` Nested Backbone + `L2..L5` + `Act6F-Rng`
//!   + `Brotli-11 (-w 22)` / `LZMA1(lc=0, lp=0, pb=0)` auto-selection.
//! - **Tier 2 & Tier 3 (3-Hook Pocket Card API):** `InvariantHook` + `TerminologyPackHook` +
//!   `ColumnPredictorHook` in [`hooks`].

#![no_std]
#![forbid(unsafe_code)]

extern crate alloc;

pub mod codec;
pub mod entropy;
pub mod error;
pub mod hooks;
pub mod io;
pub mod json;
pub mod leaves;
pub mod predictors;
pub mod schema;
pub mod tpk2;
pub mod wire;

pub use error::{EngineError, Result, MAX_JSON_DEPTH, MAX_OUTPUT_BYTES};
pub use hooks::{
    ColumnPredictorHook, EmptyTerminologyHook, EngineConfig, InvariantHook, TerminologyPackHook,
};
pub use json::{parse_json, validate_bundle_value, JsonValue};
pub use schema::{FhirSchema, SchemaVer};
pub use tpk2::{Tpk2Chain, Tpk2Concept, Tpk2Pack};
pub use wire::{
    decode_card_envelope, decode_card_envelope_with_cap, encode_best, encode_card_envelope,
    encode_card_envelope_with_cap, Tier1Assets, FLAG_ENTROPY_BR11, FLAG_ENTROPY_LZMA1,
    FLAG_ENTROPY_MASK, FLAG_ENTROPY_RAW, FLAG_ENTROPY_RESERVED, FLAG_HAS_ACT6F,
    FLAG_HAS_NESTED_COL, FLAG_HAS_SHLINK, FLAG_HAS_TEMPLATES, FLAG_SCHEMA_VER_MASK,
};
