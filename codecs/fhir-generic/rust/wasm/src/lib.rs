//! CODEC-ABI v0.2 WASM export shim for `fhir-generic.wasm` (Codec #1).
//!
//! Zero imports, zero floats, zero SIMD, bounded 512-page (32 MiB) linear memory.
//! Exports: `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info`.

#![no_std]

extern crate alloc;

use alloc::vec::Vec;
use core::alloc::{GlobalAlloc, Layout};
use core::ffi::c_void;
use core::ptr::null_mut;
use core::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use shc2_codec_kit::mem::{limit, R};
use shc2_codec_kit::{Mem, Out, Pod, St};

const PAGE: usize = 65_536;
const MAX_PAGES: usize = 512; // 32 MiB (matches shc_info().maxMemoryPages)
const ZSTD_ENCODE_LEVEL: i32 = 19;

const INFO_JSON: &[u8] = br#"{"abi":"0.2","name":"fhir-generic","version":"1.0.0","fhirVersion":"any","bundleType":"any","canonical":false,"preserveOriginalIds":true,"maxMemoryPages":512,"hasEncode":true}"#;
static mut INFO_REC: [u32; 3] = [0; 3];

static NEXT: AtomicUsize = AtomicUsize::new(0);
static HEAP0: AtomicUsize = AtomicUsize::new(0);
static IN_PTR: AtomicUsize = AtomicUsize::new(0);
static IN_LEN: AtomicUsize = AtomicUsize::new(0);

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

fn bump_aligned(size: usize, align: usize) -> Option<usize> {
    let align = align.max(8);
    let mask = align.wrapping_sub(1);
    let mut p = NEXT.load(Relaxed);
    if p == 0 {
        p = core::arch::wasm32::memory_size(0) * PAGE;
        HEAP0.store(p, Relaxed);
    }
    let aligned = p.checked_add(mask)? & !mask;
    let end = aligned.checked_add(size)?;
    if !grow_to(end) {
        return None;
    }
    NEXT.store(end, Relaxed);
    Some(aligned)
}

/// Deterministic, single-threaded bounded linear-memory allocator for `alloc` (used by `ruzstd`).
/// Supports in-place top-of-heap shrink/grow in `realloc` and top-of-heap reclaim in `dealloc`
/// so `Vec` growths stay compact inside the 32 MiB ceiling.
struct WasmBumpAlloc;

unsafe impl GlobalAlloc for WasmBumpAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        match bump_aligned(layout.size(), layout.align()) {
            Some(p) => p as *mut u8,
            None => null_mut(),
        }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        let p = ptr as usize;
        if let Some(end) = p.checked_add(layout.size()) {
            if NEXT.load(Relaxed) == end {
                NEXT.store(p, Relaxed);
            }
        }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let p = ptr as usize;
        let old_size = layout.size();
        if let Some(old_end) = p.checked_add(old_size) {
            if NEXT.load(Relaxed) == old_end {
                if let Some(new_end) = p.checked_add(new_size) {
                    if grow_to(new_end) {
                        NEXT.store(new_end, Relaxed);
                        return ptr;
                    }
                    return null_mut();
                }
            }
        }
        let Some(new_p) = bump_aligned(new_size, layout.align()) else {
            return null_mut();
        };
        let copy_len = old_size.min(new_size);
        core::ptr::copy_nonoverlapping(ptr, new_p as *mut u8, copy_len);
        new_p as *mut u8
    }
}

#[global_allocator]
static ALLOCATOR: WasmBumpAlloc = WasmBumpAlloc;

pub struct Arena;

impl Mem for Arena {
    fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
        let bytes = n.checked_mul(core::mem::size_of::<T>())?;
        let p = bump_aligned(bytes, core::mem::align_of::<T>().max(8))?;
        // SAFETY: bump_aligned returned an aligned, non-overlapping region inside linear memory.
        // Zero-fill so Pod invariants hold even if a prior dealloc reclaimed top-of-heap bytes.
        let slice = unsafe { core::slice::from_raw_parts_mut(p as *mut u8, bytes) };
        slice.fill(0);
        Some(unsafe { core::slice::from_raw_parts_mut(p as *mut T, n) })
    }

    fn used(&self) -> usize {
        NEXT.load(Relaxed).saturating_sub(HEAP0.load(Relaxed))
    }
}

#[no_mangle]
pub extern "C" fn shc_alloc(len: i32) -> i32 {
    if len < 0 {
        return 0;
    }
    match bump_aligned(len as usize, 8) {
        Some(p) => {
            IN_PTR.store(p, Relaxed);
            IN_LEN.store(len as usize, Relaxed);
            p as i32
        }
        None => 0,
    }
}

fn input(ptr: i32, len: i32) -> Option<&'static [u8]> {
    let (p, l) = (IN_PTR.load(Relaxed), IN_LEN.load(Relaxed));
    if p == 0 || ptr as u32 as usize != p || len < 0 || len as usize > l {
        return None;
    }
    // SAFETY: [p, p + len) was returned by shc_alloc and populated by host before this call.
    Some(unsafe { core::slice::from_raw_parts(p as *const u8, len as usize) })
}

fn record(o: Out) -> i32 {
    let Some(r) = Arena.take::<u32>(3) else {
        return 0;
    };
    if let [a, b, c] = r {
        *a = o.status;
        *b = o.data.as_ptr() as usize as u32;
        *c = o.data.len() as u32;
    }
    r.as_ptr() as usize as i32
}

type CAllocFn = unsafe extern "C" fn(*mut c_void, usize) -> *mut c_void;
type CFreeFn = unsafe extern "C" fn(*mut c_void, *mut c_void);

extern "C" {
    fn shc_zstd_compress_bound(src_len: usize) -> usize;
    fn shc_zstd_compress_dict(
        src_ptr: *const u8,
        src_len: usize,
        dict_ptr: *const u8,
        dict_len: usize,
        level: i32,
        dst_ptr: *mut u8,
        dst_cap: usize,
        alloc_fn: CAllocFn,
        free_fn: CFreeFn,
    ) -> i32;
}

unsafe extern "C" fn c_alloc(_opaque: *mut c_void, size: usize) -> *mut c_void {
    let Some(total) = size.checked_add(16) else {
        return null_mut();
    };
    let Some(base) = bump_aligned(total, 16) else {
        return null_mut();
    };
    *(base as *mut usize) = total;
    (base + 16) as *mut c_void
}

unsafe extern "C" fn c_free(_opaque: *mut c_void, ptr: *mut c_void) {
    if ptr.is_null() {
        return;
    }
    let base = (ptr as usize).wrapping_sub(16);
    let total = *(base as *const usize);
    if let Some(end) = base.checked_add(total) {
        if NEXT.load(Relaxed) == end {
            NEXT.store(base, Relaxed);
        }
    }
}

fn compress_with_fhir_dict(raw: &[u8]) -> R<Vec<u8>> {
    let cap = unsafe { shc_zstd_compress_bound(raw.len()) }.saturating_add(64);
    let mut dst = Vec::<u8>::new();
    if dst.try_reserve_exact(cap).is_err() {
        return Err(limit("out of memory allocating zstd output buffer"));
    }
    let written = unsafe {
        shc_zstd_compress_dict(
            raw.as_ptr(),
            raw.len(),
            fhir_generic_core::FHIR_112K_DICT.as_ptr(),
            fhir_generic_core::FHIR_112K_DICT.len(),
            ZSTD_ENCODE_LEVEL,
            dst.as_mut_ptr(),
            cap,
            c_alloc,
            c_free,
        )
    };
    if written < 0 || (written as usize) > cap {
        return Err(limit("zstd compression failed"));
    }
    // SAFETY: shc_zstd_compress_dict initialized `written` bytes within `cap`.
    unsafe {
        dst.set_len(written as usize);
    }
    Ok(dst)
}

#[no_mangle]
pub extern "C" fn shc_decode(ptr: i32, len: i32) -> i32 {
    match input(ptr, len) {
        Some(inp) => record(fhir_generic_core::decode(&mut Arena, inp)),
        None => record(Out {
            status: St::Malformed as u32,
            data: b"input must be the buffer returned by shc_alloc",
        }),
    }
}

#[no_mangle]
pub extern "C" fn shc_encode(ptr: i32, len: i32) -> i32 {
    match input(ptr, len) {
        Some(inp) => record(fhir_generic_core::encode(&mut Arena, inp, compress_with_fhir_dict)),
        None => record(Out {
            status: St::Malformed as u32,
            data: b"input must be the buffer returned by shc_alloc",
        }),
    }
}

#[no_mangle]
pub extern "C" fn shc_info() -> i32 {
    // SAFETY: Single-threaded WASM execution; INFO_JSON lives in static .rodata.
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
