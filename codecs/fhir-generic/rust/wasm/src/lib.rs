//! CODEC-ABI v0.2 WASM export shim for `fhir-generic.wasm` (Codec #1, v2).
//!
//! Pure Rust, zero imports, zero SIMD, bounded 1024-page (64 MiB) linear memory.
//! Exports: `memory`, `shc_alloc`, `shc_decode`, `shc_encode`, `shc_info`.

#![no_std]

extern crate alloc;

use core::alloc::{GlobalAlloc, Layout};
use core::ptr::null_mut;
use core::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use shc2_codec_kit::{Mem, Out, Pod, St};

const PAGE: usize = 65_536;
const MAX_PAGES: usize = 1024; // 64 MiB (matches shc_info().maxMemoryPages)

const INFO_JSON: &[u8] = br#"{"abi":"0.2","name":"fhir-generic","version":"2.0.0","fhirVersion":"any","bundleType":"any","canonical":false,"preserveOriginalIds":true,"maxMemoryPages":1024,"hasEncode":true}"#;
static mut INFO_REC: [u32; 3] = [0; 3];

static NEXT: AtomicUsize = AtomicUsize::new(0);
static HEAP0: AtomicUsize = AtomicUsize::new(0);
static IN_PTR: AtomicUsize = AtomicUsize::new(0);
static IN_LEN: AtomicUsize = AtomicUsize::new(0);

// Segregated power-of-2 free lists for classes 16 B (2^4) through 32 MiB (2^25): 22 buckets.
const MIN_CLASS_SHIFT: u32 = 4;
const NUM_CLASSES: usize = 22;
static mut FREE_HEADS: [usize; NUM_CLASSES] = [0; NUM_CLASSES];

#[inline]
fn class_for(size: usize, align: usize) -> Option<usize> {
    if align > 16 {
        return None;
    }
    let need = size.max(1 << MIN_CLASS_SHIFT);
    let pow2 = need.checked_next_power_of_two()?;
    let shift = pow2.trailing_zeros();
    let idx = (shift - MIN_CLASS_SHIFT) as usize;
    if idx < NUM_CLASSES {
        Some(idx)
    } else {
        None
    }
}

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
    let align = align.max(16);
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

/// Deterministic, single-threaded bounded linear-memory allocator for `alloc`.
/// Uses segregated power-of-2 free lists (16 B .. 4 MiB) so intermediate Brotli-11 and
/// ColFHIR-v2 buffers are cleanly recycled inside the 64 MiB (1024-page) memory ceiling.
struct WasmPoolAlloc;

unsafe impl GlobalAlloc for WasmPoolAlloc {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if let Some(cls) = class_for(layout.size(), layout.align()) {
            let head = FREE_HEADS[cls];
            if head != 0 {
                FREE_HEADS[cls] = *(head as *const usize);
                return head as *mut u8;
            }
            let block_size = 1usize << (cls as u32 + MIN_CLASS_SHIFT);
            return match bump_aligned(block_size, 16) {
                Some(p) => p as *mut u8,
                None => null_mut(),
            };
        }
        match bump_aligned(layout.size(), layout.align()) {
            Some(p) => p as *mut u8,
            None => null_mut(),
        }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        if ptr.is_null() {
            return;
        }
        if let Some(cls) = class_for(layout.size(), layout.align()) {
            let p = ptr as usize;
            *(p as *mut usize) = FREE_HEADS[cls];
            FREE_HEADS[cls] = p;
            return;
        }
        let p = ptr as usize;
        if let Some(end) = p.checked_add(layout.size()) {
            if NEXT.load(Relaxed) == end {
                NEXT.store(p, Relaxed);
            }
        }
    }

    unsafe fn realloc(&self, ptr: *mut u8, layout: Layout, new_size: usize) -> *mut u8 {
        let old_cls = class_for(layout.size(), layout.align());
        let new_cls = class_for(new_size, layout.align());
        if old_cls.is_some() && old_cls == new_cls {
            return ptr;
        }
        if old_cls.is_none() {
            let p = ptr as usize;
            if let Some(old_end) = p.checked_add(layout.size()) {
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
        }
        let new_layout = match Layout::from_size_align(new_size, layout.align()) {
            Ok(l) => l,
            Err(_) => return null_mut(),
        };
        let new_p = self.alloc(new_layout);
        if new_p.is_null() {
            return null_mut();
        }
        let copy_len = layout.size().min(new_size);
        core::ptr::copy_nonoverlapping(ptr, new_p, copy_len);
        self.dealloc(ptr, layout);
        new_p
    }
}

#[global_allocator]
static ALLOCATOR: WasmPoolAlloc = WasmPoolAlloc;

pub struct Arena;

impl Mem for Arena {
    fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
        let bytes = n.checked_mul(core::mem::size_of::<T>())?;
        let p = bump_aligned(bytes, core::mem::align_of::<T>().max(8))?;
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
        Some(inp) => record(fhir_generic_core::encode(&mut Arena, inp)),
        None => record(Out {
            status: St::Malformed as u32,
            data: b"input must be the buffer returned by shc_alloc",
        }),
    }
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
