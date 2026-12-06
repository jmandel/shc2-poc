//! CODEC-ABI v0.2 WASM shim for ecg-strip.wasm.
//! All clinical, parsing, DSP, wire, and FHIR rendering logic lives in
//! `ecg_strip_core` with `#![forbid(unsafe_code)]`.

#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 256,
    decode: ecg_strip_core::decode,
    encode: ecg_strip_core::encode,
    info: br#"{"abi":"0.2","name":"ecg-strip","version":"0.2.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"hasEncode":true,"maxMemoryPages":256}"#,
}
