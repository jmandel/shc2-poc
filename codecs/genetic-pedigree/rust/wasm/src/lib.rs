//! CODEC-ABI v0.2 WASM export shim for `genetic-pedigree.wasm`.
//! `genetic_pedigree_core` enforces `#![forbid(unsafe_code)]`.

#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 256,
    decode: genetic_pedigree_core::decode,
    encode: genetic_pedigree_core::encode,
    info: br#"{"abi":"0.2","name":"genetic-pedigree","version":"0.1.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-bundle","https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-family-member-history","https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-variant"],"maxMemoryPages":256,"hasEncode":true}"#,
}
