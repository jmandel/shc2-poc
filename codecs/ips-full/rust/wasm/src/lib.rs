//! CODEC-ABI v0.2 WASM export shim for `ips-full.wasm`.
//! Zero imports, zero floats, link-time zero-panic proof.

#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 512,
    decode: ips_full_core::decode,
    encode: ips_full_core::encode,
    info: br#"{"abi":"0.2","name":"ips-full","version":"1.0.0","fhirVersion":"4.0.1","bundleType":"document","canonical":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle","http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"],"maxMemoryPages":512,"hasEncode":true}"#,
}
