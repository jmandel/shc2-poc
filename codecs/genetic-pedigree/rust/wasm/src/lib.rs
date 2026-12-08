//! CODEC-ABI v0.2 WASM export shim for `genetic-pedigree.wasm` (v3 — 3-Hook Pocket Card).
//! `genetic_pedigree_core` enforces `#![no_std]` + `alloc` + `#![forbid(unsafe_code)]`.

#![no_std]
extern crate alloc;

shc2_wasm_abi::export_shc2_codec! {
    info_json: br#"{"abi":"0.2","name":"genetic-pedigree","version":"3.0.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":false,"preserveOriginalIds":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-bundle","https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-family-member-history","https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-variant"],"hasEncode":true}"#,
    assets: genetic_pedigree_core::PedigreeAssets = genetic_pedigree_core::PedigreeAssets::new(),
    decode: genetic_pedigree_core::decode,
    encode: genetic_pedigree_core::encode,
}
