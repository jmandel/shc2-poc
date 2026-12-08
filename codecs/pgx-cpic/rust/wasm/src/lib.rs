//! CODEC-ABI v0.2 WASM export shim for `pgx-cpic.wasm` (v3 — 3-Hook Pocket Card).
//!
//! Pure Rust, zero imports, zero SIMD, host-policy bounded memory.
//! Exports: `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info`.

#![no_std]

extern crate alloc;

shc2_wasm_abi::export_shc2_codec! {
    info_json: br#"{"abi":"0.2","name":"pgx-cpic","version":"3.0.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":false,"preserveOriginalIds":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-bundle","http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomic-report","http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genotype","http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/therapeutic-implication"],"hasEncode":true,"maxMemoryPages":1024}"#,
    assets: pgx_cpic_core::PgxAssets = pgx_cpic_core::PgxAssets::new(),
    decode: pgx_cpic_core::decode,
    encode: pgx_cpic_core::encode,
}
