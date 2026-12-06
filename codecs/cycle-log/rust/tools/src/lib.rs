#![no_std]

shc2_codec_kit::export_shc_codec! {
    max_pages: 1_024,
    decode: cycle_log_v2_core::decode,
    encode: cycle_log_v2_core::encode,
    info: br#"{"abi":"0.2","name":"cycle-log","version":"0.2.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"profileHints":["https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle","https://lab.smarthealth.cards/StructureDefinition/cycle-log-bundle"],"hasEncode":true,"maxMemoryPages":1024}"#,
}

#[no_mangle]
pub extern "C" fn cy_trace(ptr: i32, len: i32) -> i32 {
    __shc_run(ptr, len, |m, inp| cycle_log_v2_core::trace(m, inp))
}

#[no_mangle]
pub extern "C" fn cy_cost(ptr: i32, len: i32, is_model: i32) -> i32 {
    __shc_run(ptr, len, |m, inp| cycle_log_v2_core::cost(m, inp, is_model != 0))
}

#[no_mangle]
pub extern "C" fn cy_sizes(ptr: i32, len: i32) -> i32 {
    __shc_run(ptr, len, |m, inp| cycle_log_v2_core::sizes(m, inp))
}

#[no_mangle]
pub extern "C" fn cy_encode_mode(ptr: i32, len: i32, plain: i32) -> i32 {
    __shc_run(ptr, len, |m, inp| cycle_log_v2_core::encode_forced(m, inp, plain != 0))
}
