//! CODEC-ABI v0.2 WASM export shim for `raw-json.wasm` (Codec #1 — Eternal Pass-Through).
//!
//! Pure Rust, `#![no_std]`, zero imports, zero SIMD, zero dicts/schemas, zero heap copies,
//! no hardcoded `--max-memory` cap (host runtime enforces memory policy).
//! Exports: `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info`.

#![no_std]

use core::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use raw_json_core::{validate_card_envelope, RawJsonError};

const PAGE: usize = 65_536;

const INFO_JSON: &[u8] = br#"{"abi":"0.2","name":"raw-json","version":"1.0.0","fhirVersion":"any","bundleType":"any","canonical":false,"preserveOriginalIds":true,"hasEncode":true}"#;

static mut INFO_REC: [u32; 3] = [0; 3];
static mut OUT_REC: [u32; 3] = [0; 3];

static NEXT: AtomicUsize = AtomicUsize::new(0);
static IN_PTR: AtomicUsize = AtomicUsize::new(0);
static IN_LEN: AtomicUsize = AtomicUsize::new(0);

fn grow_to(end: usize) -> bool {
    let have = core::arch::wasm32::memory_size(0) * PAGE;
    if end <= have {
        return true;
    }
    let need = (end - have).div_ceil(PAGE);
    core::arch::wasm32::memory_grow(0, need) != usize::MAX
}

#[no_mangle]
pub extern "C" fn shc_alloc(len: i32) -> i32 {
    if len < 0 {
        return 0;
    }
    let size = (len as usize).max(1);
    let mut base = NEXT.load(Relaxed);
    if base == 0 {
        base = core::arch::wasm32::memory_size(0) * PAGE;
    }
    let aligned = (base + 15) & !15;
    let Some(end) = aligned.checked_add(size) else {
        return 0;
    };
    if !grow_to(end) {
        return 0;
    }
    NEXT.store(end, Relaxed);
    IN_PTR.store(aligned, Relaxed);
    IN_LEN.store(len as usize, Relaxed);
    aligned as i32
}

fn input_slice(ptr: i32, len: i32) -> Option<&'static [u8]> {
    let (p, l) = (IN_PTR.load(Relaxed), IN_LEN.load(Relaxed));
    if p == 0 || ptr as u32 as usize != p || len < 0 || len as usize > l {
        return None;
    }
    Some(unsafe { core::slice::from_raw_parts(p as *const u8, len as usize) })
}

fn write_record(status: u32, data: &[u8]) -> i32 {
    unsafe {
        OUT_REC[0] = status;
        OUT_REC[1] = data.as_ptr() as usize as u32;
        OUT_REC[2] = data.len() as u32;
        core::ptr::addr_of!(OUT_REC) as usize as i32
    }
}

fn pass_through(ptr: i32, len: i32) -> i32 {
    let Some(inp) = input_slice(ptr, len) else {
        return write_record(1, b"input must be the buffer returned by shc_alloc");
    };
    match validate_card_envelope(inp) {
        Ok(()) => write_record(0, inp),
        Err(RawJsonError::Malformed(msg)) => write_record(1, msg.as_bytes()),
        Err(RawJsonError::Limit(msg)) => write_record(3, msg.as_bytes()),
    }
}

#[no_mangle]
pub extern "C" fn shc_decode(ptr: i32, len: i32) -> i32 {
    pass_through(ptr, len)
}

#[no_mangle]
pub extern "C" fn shc_encode(ptr: i32, len: i32) -> i32 {
    pass_through(ptr, len)
}

#[no_mangle]
pub extern "C" fn shc_info() -> i32 {
    unsafe {
        INFO_REC[0] = 0;
        INFO_REC[1] = INFO_JSON.as_ptr() as usize as u32;
        INFO_REC[2] = INFO_JSON.len() as u32;
        core::ptr::addr_of!(INFO_REC) as usize as i32
    }
}

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
