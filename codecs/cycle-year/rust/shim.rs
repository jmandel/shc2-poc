//! The ABI shim: linear-memory allocator and the exported entry points
//! (CODEC-ABI.md v0.1). This is the only code in the crate that uses `unsafe`;
//! each block states why it is sound. Everything else is in `cycle_year_core`,
//! which is `#![forbid(unsafe_code)]`.

use core::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use cycle_year_core::{Mem, Out, Params, Pod};

const PAGE: usize = 65_536;
/// The module's declared memory maximum (16,384 pages = 1 GiB), far above the
/// worst case the model allows (FORMAT.md 5).
const MAX_PAGES: usize = 16_384;

/// Next free byte of the bump allocator; 0 until first use. Wasm without the
/// threads feature is single-threaded, so relaxed atomics are plain loads/stores.
static NEXT: AtomicUsize = AtomicUsize::new(0);
/// The region the last `shc_alloc` returned (the only region accepted as input).
static IN_PTR: AtomicUsize = AtomicUsize::new(0);
/// Where the heap started (for usage reports).
static HEAP0: AtomicUsize = AtomicUsize::new(0);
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

/// Reserves `n` bytes aligned to 8, beyond everything handed out before.
fn bump(n: usize) -> Option<usize> {
    let mut p = NEXT.load(Relaxed);
    if p == 0 {
        // The heap starts after the initial memory, which holds the stack and the
        // static data; so no allocation can overlap them.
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
    fn take<T: Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
        let bytes = n.checked_mul(core::mem::size_of::<T>())?;
        let p = bump(bytes)?;
        // SAFETY: `bump` returned [p, p + bytes) inside linear memory (it grew the
        // memory to cover it); p is non-null (>= one page) and 8-byte aligned, which
        // satisfies every `Pod` type (u8..u64, i32, i64); the range lies above the
        // initial memory and is never handed out again, so no other reference
        // aliases it; it is zero-filled (fresh pages from memory.grow, or initial
        // memory beyond the data and stack that nothing writes), and all-zero bytes
        // are a valid value of every `Pod` type. The slice lives as long as the
        // instance, which is what 'static means here.
        Some(unsafe { core::slice::from_raw_parts_mut(p as *mut T, n) })
    }
    fn take_static<T: Pod>(n: usize) -> Option<&'static mut [T]> {
        Arena.take::<T>(n)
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
    match bump(len as usize) {
        Some(p) => {
            IN_PTR.store(p, Relaxed);
            IN_LEN.store(len as usize, Relaxed);
            p as i32
        }
        None => 0,
    }
}

/// The input bytes, if (ptr, len) lies in the region `shc_alloc` returned last.
fn input(ptr: i32, len: i32) -> Option<&'static [u8]> {
    let (p, l) = (IN_PTR.load(Relaxed), IN_LEN.load(Relaxed));
    if p == 0 || ptr as u32 as usize != p || len < 0 || len as usize > l {
        return None;
    }
    // SAFETY: [p, p + len) was returned by `shc_alloc`, so it lies inside linear
    // memory, is non-null, and is never handed out again by the allocator; the
    // host wrote the input there before calling us. No `&mut` to it exists, so a
    // shared slice over it aliases nothing.
    Some(unsafe { core::slice::from_raw_parts(p as *const u8, len as usize) })
}

/// Writes the 12-byte result record (status, out_ptr, out_len) and returns its address.
pub fn record(o: Out) -> i32 {
    let Some(r) = Arena.take::<u32>(3) else { return 0 };
    if let [a, b, c] = r {
        *a = o.status;
        *b = o.data.as_ptr() as usize as u32;
        *c = o.data.len() as u32;
    }
    r.as_ptr() as usize as i32
}

pub fn run(ptr: i32, len: i32, op: impl FnOnce(&mut Arena, &'static [u8]) -> Out) -> i32 {
    match input(ptr, len) {
        Some(inp) => record(op(&mut Arena, inp)),
        None => record(Out { status: 1, data: b"the input must be the buffer shc_alloc returned" }),
    }
}

#[cfg(not(feature = "tools"))]
#[no_mangle]
pub extern "C" fn shc_decode(ptr: i32, len: i32) -> i32 {
    run(ptr, len, |m, inp| cycle_year_core::decode(m, inp, Params::DEFAULT))
}
#[cfg(feature = "tools")]
#[no_mangle]
pub extern "C" fn shc_decode(ptr: i32, len: i32) -> i32 {
    run(ptr, len, |m, inp| cycle_year_core::decode_traced(m, inp, Params::DEFAULT))
}

#[no_mangle]
pub extern "C" fn shc_encode(ptr: i32, len: i32) -> i32 {
    run(ptr, len, |m, inp| cycle_year_core::encode(m, inp, Params::DEFAULT))
}

/// Any panic path that survives optimisation references this undefined symbol,
/// which turns into a module import: the host refuses such a module and the
/// audit fails. So a module that loads contains no reachable panic.
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    extern "C" {
        fn cycle_year_panic_is_reachable() -> !;
    }
    // SAFETY: never executed in a valid build (see above); if it is linked, the
    // build is rejected before it can run.
    unsafe { cycle_year_panic_is_reachable() }
}
