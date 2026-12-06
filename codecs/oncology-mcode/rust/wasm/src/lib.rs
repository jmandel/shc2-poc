//! CODEC-ABI v0.2 WASM export shim for `oncology-mcode.wasm`.
//! This is the ONLY crate that touches raw linear memory via `shc2_codec_kit::export_shc_codec!`;
//! `oncology_mcode_core` enforces `#![forbid(unsafe_code)]`.

#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 256,
    decode: oncology_mcode_core::decode,
    encode: oncology_mcode_core::encode,
    info: br#"{"abi":"0.2","name":"oncology-mcode","version":"0.1.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle","http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-primary-cancer-condition","http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-genomic-variant"],"maxMemoryPages":256,"hasEncode":true}"#,
}
