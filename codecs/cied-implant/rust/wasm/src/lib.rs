//! CODEC-ABI v0.2 WASM export shim for `cied-implant.wasm` (v3 — 3-Hook Pocket Card).
//! `cied_implant_core` enforces `#![no_std]` + `alloc` + `#![forbid(unsafe_code)]`.

#![no_std]
extern crate alloc;

shc2_wasm_abi::export_shc2_codec! {
    info_json: br#"{"abi":"0.2","name":"cied-implant","version":"3.0.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":false,"preserveOriginalIds":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-bundle","http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device","http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient"],"hasEncode":true}"#,
    assets: cied_implant_core::CiedAssets = cied_implant_core::CiedAssets::new(),
    decode: cied_implant_core::decode,
    encode: cied_implant_core::encode,
}
