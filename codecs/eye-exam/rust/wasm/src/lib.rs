//! CODEC-ABI v0.2 WASM export shim for `eye-exam.wasm` (v3 — 3-Hook Pocket Card).
//!
//! Pure Rust, zero imports, zero SIMD, host-policy bounded memory.
//! Exports: `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info`.

#![no_std]

extern crate alloc;

shc2_wasm_abi::export_shc2_codec! {
    info_json: br#"{"abi":"0.2","name":"eye-exam","version":"3.0.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":false,"preserveOriginalIds":true,"hasEncode":true,"maxMemoryPages":1024}"#,
    assets: eye_exam_core::EyeExamAssets = eye_exam_core::EyeExamAssets::new(),
    decode: eye_exam_core::decode,
    encode: eye_exam_core::encode,
}
