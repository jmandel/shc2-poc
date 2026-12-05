//! VERIFY-ABI v0.1 zero-import, zero-float FIPS 204 ML-DSA-65 verifier.
//!
//! Exports:
//! - `memory`: linear memory (declared max 8 MiB / 128 pages)
//! - `shc_alloc(len: i32) -> i32`: bump allocator returning a writable pointer, or 0 on failure
//! - `shc_verify(pk_ptr, pk_len, msg_ptr, msg_len, sig_ptr, sig_len) -> i32`:
//!     0 = VALID, 1 = INVALID, 2 = MALFORMED

#![no_std]

use core::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use fips204::ml_dsa_65;
use fips204::traits::{SerDes, Verifier};

const PAGE: usize = 65_536;
const MAX_PAGES: usize = 128; // 8 MiB

const STATUS_VALID: i32 = 0;
const STATUS_INVALID: i32 = 1;
const STATUS_MALFORMED: i32 = 2;

static NEXT: AtomicUsize = AtomicUsize::new(0);

fn grow_to(end: usize) -> bool {
    let have = core::arch::wasm32::memory_size(0) * PAGE;
    if end <= have {
        return true;
    }
    let need = (end - have).div_ceil(PAGE);
    if have / PAGE + need > MAX_PAGES {
        return false;
    }
    core::arch::wasm32::memory_grow(0, need) != usize::MAX
}

fn bump(n: usize) -> Option<usize> {
    let mut p = NEXT.load(Relaxed);
    if p == 0 {
        p = core::arch::wasm32::memory_size(0) * PAGE;
    }
    let p = p.checked_add(7)? & !7;
    let end = p.checked_add(n)?;
    if !grow_to(end) {
        return None;
    }
    NEXT.store(end, Relaxed);
    Some(p)
}

#[no_mangle]
pub extern "C" fn shc_alloc(len: i32) -> i32 {
    if len < 0 {
        return 0;
    }
    match bump(len as usize) {
        Some(p) => p as i32,
        None => 0,
    }
}

fn slice_from_raw(ptr: i32, len: i32) -> Option<&'static [u8]> {
    if len < 0 {
        return None;
    }
    let p = ptr as u32 as usize;
    let l = len as usize;
    let mem_bytes = core::arch::wasm32::memory_size(0) * PAGE;
    let end = p.checked_add(l)?;
    if end > mem_bytes {
        return None;
    }
    if l == 0 {
        return Some(&[]);
    }
    if p == 0 {
        return None;
    }
    // SAFETY: Caller (host) placed valid initialized bytes in [p, p + l) within linear memory.
    Some(unsafe { core::slice::from_raw_parts(p as *const u8, l) })
}

#[no_mangle]
pub extern "C" fn shc_verify(
    pk_ptr: i32,
    pk_len: i32,
    msg_ptr: i32,
    msg_len: i32,
    sig_ptr: i32,
    sig_len: i32,
) -> i32 {
    let Some(pk_slice) = slice_from_raw(pk_ptr, pk_len) else {
        return STATUS_MALFORMED;
    };
    let Some(msg_slice) = slice_from_raw(msg_ptr, msg_len) else {
        return STATUS_MALFORMED;
    };
    let Some(sig_slice) = slice_from_raw(sig_ptr, sig_len) else {
        return STATUS_MALFORMED;
    };

    let Ok(pk_arr): Result<[u8; ml_dsa_65::PK_LEN], _> = pk_slice.try_into() else {
        return STATUS_MALFORMED;
    };
    let Ok(sig_arr): Result<[u8; ml_dsa_65::SIG_LEN], _> = sig_slice.try_into() else {
        return STATUS_MALFORMED;
    };

    let Ok(pk) = ml_dsa_65::PublicKey::try_from_bytes(pk_arr) else {
        return STATUS_MALFORMED;
    };

    if pk.verify(msg_slice, &sig_arr, &[]) {
        STATUS_VALID
    } else {
        STATUS_INVALID
    }
}

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
