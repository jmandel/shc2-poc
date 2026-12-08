//! CODEC-ABI v0.2 WASM export shim for `dental-chart.wasm` (v3 — 3-Hook Pocket Card).
//!
//! Pure Rust, zero imports, zero SIMD, host-policy bounded memory.
//! Exports: `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info`.

#![no_std]

extern crate alloc;

shc2_wasm_abi::export_shc2_codec! {
    info_json: br#"{"abi":"0.2","name":"dental-chart","version":"3.0.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":false,"preserveOriginalIds":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle","https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio-summary","https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-tooth-status","https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-perio","https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-restoration","https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-caries"],"hasEncode":true,"maxMemoryPages":1024}"#,
    assets: dental_chart_core::DentalChartAssets = dental_chart_core::DentalChartAssets::new(),
    decode: dental_chart_core::decode,
    encode: dental_chart_core::encode,
}
