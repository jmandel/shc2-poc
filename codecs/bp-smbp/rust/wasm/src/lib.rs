//! CODEC-ABI v0.2 WASM export shim for `bp-smbp.wasm` (v3 — 3-Hook Pocket Card).
//! `bp_smbp_core` enforces `#![no_std]` + `alloc` + `#![forbid(unsafe_code)]`.

#![no_std]
extern crate alloc;

shc2_wasm_abi::export_shc2_codec! {
    info_json: br#"{"abi":"0.2","name":"bp-smbp","version":"3.0.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":false,"preserveOriginalIds":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle","http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/average-smbp","http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/self-measured-bp"],"hasEncode":true}"#,
    assets: bp_smbp_core::BpSmbpAssets = bp_smbp_core::BpSmbpAssets::new(),
    decode: bp_smbp_core::decode,
    encode: bp_smbp_core::encode,
}
