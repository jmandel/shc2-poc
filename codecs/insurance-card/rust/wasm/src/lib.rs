//! CODEC-ABI v0.2 WASM export shim for `insurance-card.wasm`.
//! `insurance_card_core` enforces `#![forbid(unsafe_code)]`; only the macro-generated
//! linear-memory ABI boundary here uses `unsafe`.

#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 256,
    decode: insurance_card_core::decode,
    encode: insurance_card_core::encode,
    info: br#"{"abi":"0.2","name":"insurance-card","version":"0.1.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"hasEncode":true,"maxMemoryPages":256}"#,
}
