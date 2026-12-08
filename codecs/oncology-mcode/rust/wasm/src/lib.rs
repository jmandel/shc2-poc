//! CODEC-ABI v0.2 WASM export shim for `oncology-mcode.wasm` (v3 — 3-Hook Pocket Card).
//!
//! Pure Rust, zero imports, zero SIMD, host-policy bounded memory.
//! Exports: `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info`.

#![no_std]

extern crate alloc;

shc2_wasm_abi::export_shc2_codec! {
    info_json: br#"{"abi":"0.2","name":"oncology-mcode","version":"3.0.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":false,"preserveOriginalIds":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle","http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-primary-cancer-condition","http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-genomic-variant"],"hasEncode":true,"maxMemoryPages":1024}"#,
    assets: oncology_mcode_core::OncologyAssets = oncology_mcode_core::OncologyAssets::new(),
    decode: oncology_mcode_core::decode,
    encode: oncology_mcode_core::encode,
}
