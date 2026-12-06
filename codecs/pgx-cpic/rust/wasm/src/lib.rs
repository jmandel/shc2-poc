//! CODEC-ABI v0.2 WASM shim for pgx-cpic.wasm.
//! All clinical, parsing, CPIC tables, wire, and FHIR rendering logic lives in
//! `pgx_cpic_core` with `#![forbid(unsafe_code)]`.

#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 256,
    decode: pgx_cpic_core::decode,
    encode: pgx_cpic_core::encode,
    info: br#"{"abi":"0.2","name":"pgx-cpic","version":"1.2.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-bundle","http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomic-report","http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genotype","http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/therapeutic-implication"],"maxMemoryPages":256,"hasEncode":true}"#,
}
