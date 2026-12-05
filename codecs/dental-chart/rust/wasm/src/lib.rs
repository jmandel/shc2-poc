//! ABI shim for dental-chart.wasm (CODEC-ABI v0.2).
//! This is the ONLY file with `unsafe`; dental_chart_core has `#![forbid(unsafe_code)]`.

#![no_std]
#![deny(unsafe_code)]

use core::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use dental_chart_core::{Mem, Out, Pod};

const PAGE: usize = 65_536;
const MAX_PAGES: usize = 256; // 16 MiB (matches shc_info().maxMemoryPages)

const INFO_JSON: &[u8] = br#"{"abi":"0.2","name":"dental-chart","version":"0.2.0","fhirVersion":"4.0.1","bundleType":"collection","canonical":true,"hasEncode":true,"maxMemoryPages":256}"#;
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

fn bump(n: usize) -> Option<usize> {
    let mut p = NEXT.load(Relaxed);
    if p == 0 {
        p = core::arch::wasm32::memory_size(0) * PAGE;
        HEAP0.store(p, Relaxed);
    }
    let p = p.checked_add(7)? & !7;
    let end = p.checked_add(n)?;
    if !grow_to(end) {
        return None;
    }
    NEXT.store(end, Relaxed);
    Some(p)
}

pub struct Arena;

impl Mem for Arena {
    #[allow(unsafe_code)]
    fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
        let bytes = n.checked_mul(core::mem::size_of::<T>())?;
        let p = bump(bytes)?;
        // SAFETY: bump returned an 8-byte aligned, non-overlapping, zero-filled region inside linear memory.
        Some(unsafe { core::slice::from_raw_parts_mut(p as *mut T, n) })
    }
    fn used(&self) -> usize {
        NEXT.load(Relaxed).saturating_sub(HEAP0.load(Relaxed))
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn shc_alloc(len: i32) -> i32 {
    if len < 0 {
        return 0;
    }
    match bump(len as usize) {
        Some(p) => {
            IN_PTR.store(p, Relaxed);
            IN_LEN.store(len as usize, Relaxed);
            p as i32
        }
        None => 0,
    }
}

#[allow(unsafe_code)]
fn input(ptr: i32, len: i32) -> Option<&'static [u8]> {
    let (p, l) = (IN_PTR.load(Relaxed), IN_LEN.load(Relaxed));
    if p == 0 || ptr as u32 as usize != p || len < 0 || len as usize > l {
        return None;
    }
    // SAFETY: [p, p + len) was returned by shc_alloc and populated by host before this call.
    Some(unsafe { core::slice::from_raw_parts(p as *const u8, len as usize) })
}

fn record(o: Out) -> i32 {
    let Some(r) = Arena.take::<u32>(3) else { return 0 };
    if let [a, b, c] = r {
        *a = o.status;
        *b = o.data.as_ptr() as usize as u32;
        *c = o.data.len() as u32;
    }
    r.as_ptr() as usize as i32
}

fn run(ptr: i32, len: i32, op: impl FnOnce(&mut Arena, &'static [u8]) -> Out) -> i32 {
    match input(ptr, len) {
        Some(inp) => record(op(&mut Arena, inp)),
        None => record(Out {
            status: 1,
            data: b"input must be the buffer returned by shc_alloc",
        }),
    }
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn shc_decode(ptr: i32, len: i32) -> i32 {
    run(ptr, len, |m, inp| dental_chart_core::decode(m, inp))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn shc_encode(ptr: i32, len: i32) -> i32 {
    run(ptr, len, |m, inp| dental_chart_core::encode(m, inp))
}

#[allow(unsafe_code)]
#[no_mangle]
pub extern "C" fn shc_info() -> i32 {
    // SAFETY: Single-threaded WASM linear memory; INFO_JSON lives in static .rodata.
    unsafe {
        INFO_REC[0] = 0;
        INFO_REC[1] = INFO_JSON.as_ptr() as usize as u32;
        INFO_REC[2] = INFO_JSON.len() as u32;
        core::ptr::addr_of!(INFO_REC) as usize as i32
    }
}

#[panic_handler]
#[allow(unsafe_code)]
fn panic(_: &core::panic::PanicInfo) -> ! {
    extern "C" {
        fn dental_chart_panic_is_reachable() -> !;
    }
    // SAFETY: Any surviving panic turns into an unresolved import rejected by wasm-audit.
    unsafe { dental_chart_panic_is_reachable() }
}
