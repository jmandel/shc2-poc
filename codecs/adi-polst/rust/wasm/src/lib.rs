//! CODEC-ABI v0.2 WASM export shim for `adi-polst.wasm`.
//! Zero imports, zero floats, bounded 16 MiB linear memory, link-time zero-panic guard.

#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 256,
    decode: adi_polst_core::decode,
    encode: adi_polst_core::encode,
    info: br#"{"abi":"0.2","name":"adi-polst","version":"0.1.0","fhirVersion":"4.0.1","bundleType":"document","canonical":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle","https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-composition","https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-consent"],"hasEncode":true,"maxMemoryPages":256}"#,
}
