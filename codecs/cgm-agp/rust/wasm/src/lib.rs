//! CODEC-ABI v0.2 WASM shim for cgm-agp.wasm.
//! All clinical, parsing, wire, stats, and FHIR rendering logic lives in
//! `cgm_agp_core` with `#![forbid(unsafe_code)]`.

#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 512,
    decode: cgm_agp_core::decode,
    encode: cgm_agp_core::encode,
    info: br#"{"abi":"0.2","name":"cgm-agp","version":"1.1.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle","http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-summary"],"maxMemoryPages":512,"hasEncode":true}"#,
}
