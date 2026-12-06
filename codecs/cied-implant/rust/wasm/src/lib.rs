//! ABI shim for cied-implant.wasm (CODEC-ABI v0.2).
//! `cied_implant_core` enforces `#![forbid(unsafe_code)]`; only this shim touches raw linear memory.

#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 256,
    decode: cied_implant_core::decode,
    encode: cied_implant_core::encode,
    info: br#"{"abi":"0.2","name":"cied-implant","version":"0.1.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"hasEncode":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-bundle","http://hl7.org/fhir/us/core/StructureDefinition/us-core-implantable-device","http://hl7.org/fhir/us/core/StructureDefinition/us-core-patient"],"maxMemoryPages":256}"#,
}
