//! ABI shim for eye-exam.wasm (CODEC-ABI v0.2).
//! This is the ONLY file with `unsafe` (inside `shc2_codec_kit::export_shc_codec!`);
//! `eye_exam_core` enforces `#![forbid(unsafe_code)]`.

#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 256,
    decode: eye_exam_core::decode,
    encode: eye_exam_core::encode,
    info: br#"{"abi":"0.2","name":"eye-exam","version":"0.1.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"hasEncode":true,"maxMemoryPages":256}"#,
}
