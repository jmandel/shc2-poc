//! CODEC-ABI v0.2 WASM export shim for `growth-chart.wasm`.
//! All core logic in `growth_chart_core` enforces `#![no_std]` and `#![forbid(unsafe_code)]`.

#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 256,
    decode: growth_chart_core::decode,
    encode: growth_chart_core::encode,
    info: br#"{"abi":"0.2","name":"growth-chart","version":"0.1.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bundle","http://hl7.org/fhir/StructureDefinition/bodyheight","http://hl7.org/fhir/StructureDefinition/bodyweight","http://hl7.org/fhir/StructureDefinition/bmi","http://hl7.org/fhir/StructureDefinition/headcircum"],"maxMemoryPages":256,"hasEncode":true}"#,
}
