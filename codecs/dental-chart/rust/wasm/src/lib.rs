//! CODEC-ABI v0.2 WASM shim for dental-chart.wasm.
//! All clinical, parsing, wire, and FHIR rendering logic lives in
//! `dental_chart_core` with `#![forbid(unsafe_code)]`.

#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 256,
    decode: dental_chart_core::decode,
    encode: dental_chart_core::encode,
    info: br#"{"abi":"0.2","name":"dental-chart","version":"0.2.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"hasEncode":true,"maxMemoryPages":256}"#,
}
