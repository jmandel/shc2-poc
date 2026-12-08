//! CODEC-ABI v0.2 WASM export shim for `growth-chart.wasm` (v3 — 3-Hook Pocket Card).
//! `growth_chart_core` enforces `#![no_std]` + `alloc` + `#![forbid(unsafe_code)]`.

#![no_std]
extern crate alloc;

shc2_wasm_abi::export_shc2_codec! {
    info_json: br#"{"abi":"0.2","name":"growth-chart","version":"3.0.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":false,"preserveOriginalIds":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bundle","http://hl7.org/fhir/StructureDefinition/bodyheight","http://hl7.org/fhir/StructureDefinition/bodyweight","http://hl7.org/fhir/StructureDefinition/bmi","http://hl7.org/fhir/StructureDefinition/headcircum"],"hasEncode":true}"#,
    assets: growth_chart_core::GrowthChartAssets = growth_chart_core::GrowthChartAssets::new(),
    decode: growth_chart_core::decode,
    encode: growth_chart_core::encode,
}
