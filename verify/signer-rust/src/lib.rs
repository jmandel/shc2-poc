//! Zero-import, zero-float `#![no_std]` FIPS 204 ML-DSA-65 demo signer.
//!
//! Exports:
//! - `memory`: linear memory (declared max 8 MiB / 128 pages, <= 256 pages)
//! - `shc_alloc(len: i32) -> i32`: bump allocator returning a writable pointer, or 0 on failure
//! - `shc_sign_seed(seed32_ptr, seed32_len, msg_ptr, msg_len, rnd32_ptr, rnd32_len) -> i32`:
//!     Signs `msg` with either a 32-byte FIPS 204 keygen seed `xi` (`seed32_len == 32`)
//!     or a 4,032-byte expanded FIPS 204 ML-DSA-65 private key `sk` (`seed32_len == 4032`),
//!     using 32 bytes of caller-supplied signing randomness `rnd32` and empty context `&[]`.
//!     Returns a pointer to a 12-byte little-endian ABI result record `(status: i32, out_ptr: u32, out_len: u32)`:
//!     - `status == 0`: `out_ptr..out_ptr+3309` holds the raw 3,309-byte FIPS 204 ML-DSA-65 signature.
//!     - `status == 1`: signing failed; `out_ptr..out_ptr+out_len` holds a UTF-8 error message.
//!     - `status == 2`: malformed input; `out_ptr..out_ptr+out_len` holds a UTF-8 error message.

#![no_std]

use core::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use fips204::ml_dsa_65;
use fips204::traits::{KeyGen, SerDes, Signer};

const PAGE: usize = 65_536;
const MAX_PAGES: usize = 128; // 8 MiB (<= 256 pages / 16 MiB)
const SEED_LEN: usize = 32;
const RND_LEN: usize = 32;

const STATUS_OK: i32 = 0;
const STATUS_ERROR: i32 = 1;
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

fn write_result(status: i32, payload: &[u8]) -> i32 {
    let Some(out_ptr) = bump(payload.len()) else {
        return 0;
    };
    if !payload.is_empty() {
        // SAFETY: `bump(payload.len())` returned a valid non-overlapping region of size `payload.len()`.
        unsafe {
            core::ptr::copy_nonoverlapping(payload.as_ptr(), out_ptr as *mut u8, payload.len());
        }
    }
    let Some(rec_ptr) = bump(12) else {
        return 0;
    };
    // SAFETY: `bump(12)` returned an 8-byte aligned region of 12 bytes for 3 x u32 fields.
    let rec = unsafe { core::slice::from_raw_parts_mut(rec_ptr as *mut u32, 3) };
    rec[0] = status as u32;
    rec[1] = out_ptr as u32;
    rec[2] = payload.len() as u32;
    rec_ptr as i32
}

#[no_mangle]
pub extern "C" fn shc_sign_seed(
    seed32_ptr: i32,
    seed32_len: i32,
    msg_ptr: i32,
    msg_len: i32,
    rnd32_ptr: i32,
    rnd32_len: i32,
) -> i32 {
    let Some(key_slice) = slice_from_raw(seed32_ptr, seed32_len) else {
        return write_result(STATUS_MALFORMED, b"invalid key buffer");
    };
    let Some(msg_slice) = slice_from_raw(msg_ptr, msg_len) else {
        return write_result(STATUS_MALFORMED, b"invalid message buffer");
    };
    let Some(rnd_slice) = slice_from_raw(rnd32_ptr, rnd32_len) else {
        return write_result(STATUS_MALFORMED, b"invalid rnd buffer");
    };

    let Ok(rnd): Result<[u8; RND_LEN], _> = rnd_slice.try_into() else {
        return write_result(STATUS_MALFORMED, b"rnd32 must be 32 bytes");
    };

    let sk: ml_dsa_65::PrivateKey = match key_slice.len() {
        SEED_LEN => {
            let Ok(seed): Result<[u8; SEED_LEN], _> = key_slice.try_into() else {
                return write_result(STATUS_MALFORMED, b"invalid 32-byte seed");
            };
            let (_pk, sk) = ml_dsa_65::KG::keygen_from_seed(&seed);
            sk
        }
        ml_dsa_65::SK_LEN => {
            let Ok(sk_arr): Result<[u8; ml_dsa_65::SK_LEN], _> = key_slice.try_into() else {
                return write_result(STATUS_MALFORMED, b"invalid 4032-byte sk");
            };
            match ml_dsa_65::PrivateKey::try_from_bytes(sk_arr) {
                Ok(sk) => sk,
                Err(_) => return write_result(STATUS_MALFORMED, b"malformed ml-dsa-65 private key"),
            }
        }
        _ => {
            return write_result(
                STATUS_MALFORMED,
                b"private key must be 32-byte seed or 4032-byte sk",
            );
        }
    };

    match sk.try_sign_with_seed(&rnd, msg_slice, &[]) {
        Ok(sig) => write_result(STATUS_OK, &sig),
        Err(_) => write_result(STATUS_ERROR, b"ml-dsa-65 signing failed"),
    }
}

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}
