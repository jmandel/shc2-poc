//! CODEC-ABI v0.2 WASM export shim for `cycle-log.wasm` (v3 Dual-Mode).
//!
//! - Canonical closed-profile `cycle-log` inputs (`0x00..=0xBF`, `0xC0`, `0xC1`) run the exact
//!   canonical `cycle_log_v2_core` KT-range-coder (100% byte-identical wire output).
//! - Open-world FHIR R4 Bundles run `shc2-fhir-engine` + `CycleLogTermHook` under lead byte `0xC2`.

#![cfg_attr(not(test), no_std)]
extern crate alloc;

pub mod open_world;

#[cfg(not(test))]
shc2_wasm_abi::export_shc2_codec! {
    info_json: br#"{"abi":"0.2","name":"cycle-log","version":"3.0.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"preserveOriginalIds":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle","https://lab.smarthealth.cards/StructureDefinition/cycle-log-bundle"],"hasEncode":true}"#,
    assets: open_world::CycleLogAssets = open_world::CycleLogAssets::new(),
    decode: open_world::decode_dual,
    encode: open_world::encode_dual,
}
