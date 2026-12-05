//! CODEC-ABI v0.2 WASM shim for bp-smbp.wasm.
//! All clinical, parsing, wire, stats, and FHIR rendering logic lives in
//! `bp_smbp_core` with `#![forbid(unsafe_code)]`.

#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 512,
    decode: bp_smbp_core::decode,
    encode: bp_smbp_core::encode,
    info: br#"{"abi":"0.2","name":"bp-smbp","version":"0.1.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"profileHints":["http://hl7.org/fhir/us/cardx-htn-mngmt/StructureDefinition/average-blood-pressure","http://hl7.org/fhir/us/core/StructureDefinition/us-core-blood-pressure"],"maxMemoryPages":512,"hasEncode":true}"#,
}
