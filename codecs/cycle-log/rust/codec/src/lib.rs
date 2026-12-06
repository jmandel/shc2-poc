#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 1_024,
    decode: cycle_log_v2_core::decode,
    encode: cycle_log_v2_core::encode,
    info: br#"{"abi":"0.2","name":"cycle-log","version":"0.2.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle","https://lab.smarthealth.cards/StructureDefinition/cycle-log-bundle"],"hasEncode":true,"maxMemoryPages":1024}"#,
}
