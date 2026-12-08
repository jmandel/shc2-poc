//! Shared `#![no_std]` CODEC-ABI v0.2 WASM coalescing allocator + export macro.
//!
//! Eliminates copy-pasting the 360-LOC `wasm/src/lib.rs` boilerplate across every SHC2
//! Pocket Card codec. Each codec's `wasm/src/lib.rs` becomes ~10 lines:
//!
//! ```ignore
//! #![no_std]
//! extern crate alloc;
//! shc2_wasm_abi::export_shc2_codec! {
//!     info_json: br#"{"abi":"0.2","name":"my-codec",...}"#,
//!     assets: my_codec_core::MyAssets = my_codec_core::MyAssets::new(),
//!     decode: my_codec_core::decode,
//!     encode: my_codec_core::encode,
//! }
//! ```

#![no_std]

pub use shc2_codec_kit;

/// Declare the global coalescing WASM allocator, `Arena`, `shc_alloc`, `shc_decode`,
/// `shc_encode`, `shc_info`, and `#[panic_handler]` for a `wasm32-unknown-unknown` SHC2 codec.
#[macro_export]
macro_rules! export_shc2_codec {
    (
        info_json: $info_json:expr,
        assets: $assets_ty:ty = $assets_init:expr,
        decode: $decode_fn:path,
        encode: $encode_fn:path $(,)?
    ) => {
        const PAGE: usize = 65_536;
        const INFO_JSON: &[u8] = $info_json;
        static mut INFO_REC: [u32; 3] = [0; 3];

        struct SingleThreadCell<T>(core::cell::UnsafeCell<T>);
        unsafe impl<T> Sync for SingleThreadCell<T> {}

        static ASSETS: SingleThreadCell<$assets_ty> =
            SingleThreadCell(core::cell::UnsafeCell::new($assets_init));

        static NEXT: core::sync::atomic::AtomicUsize = core::sync::atomic::AtomicUsize::new(0);
        static HEAP0: core::sync::atomic::AtomicUsize = core::sync::atomic::AtomicUsize::new(0);
        static IN_PTR: core::sync::atomic::AtomicUsize = core::sync::atomic::AtomicUsize::new(0);
        static IN_LEN: core::sync::atomic::AtomicUsize = core::sync::atomic::AtomicUsize::new(0);

        const HDR_SIZE: usize = 16;
        const FTR_SIZE: usize = 8;
        const MIN_BLK_SIZE: usize = 32;
        static mut FREE_HEAD: usize = 0;

        #[inline]
        fn align16(n: usize) -> Option<usize> {
            n.checked_add(15).map(|v| v & !15)
        }

        fn grow_to(end: usize) -> bool {
            let have = core::arch::wasm32::memory_size(0) * PAGE;
            if end <= have {
                return true;
            }
            let need = (end - have).div_ceil(PAGE);
            core::arch::wasm32::memory_grow(0, need) != usize::MAX
        }

        fn ensure_heap_init() -> usize {
            let p = NEXT.load(core::sync::atomic::Ordering::Relaxed);
            if p != 0 {
                return p;
            }
            let base = core::arch::wasm32::memory_size(0) * PAGE;
            let aligned = (base + 15) & !15;
            HEAP0.store(aligned, core::sync::atomic::Ordering::Relaxed);
            NEXT.store(aligned, core::sync::atomic::Ordering::Relaxed);
            aligned
        }

        #[inline]
        unsafe fn read_hdr(blk: usize) -> usize {
            *(blk as *const usize)
        }

        #[inline]
        unsafe fn write_tags(blk: usize, total_size: usize, in_use: bool) {
            let tag = total_size | usize::from(in_use);
            *(blk as *mut usize) = tag;
            *((blk + total_size - FTR_SIZE) as *mut usize) = tag;
        }

        #[inline]
        unsafe fn free_next(blk: usize) -> usize {
            *((blk + HDR_SIZE) as *const usize)
        }

        #[inline]
        unsafe fn free_prev(blk: usize) -> usize {
            *((blk + HDR_SIZE + 4) as *const usize)
        }

        #[inline]
        unsafe fn set_free_links(blk: usize, next: usize, prev: usize) {
            *((blk + HDR_SIZE) as *mut usize) = next;
            *((blk + HDR_SIZE + 4) as *mut usize) = prev;
        }

        unsafe fn unlink_free(blk: usize) {
            let prev = free_prev(blk);
            let next = free_next(blk);
            if prev != 0 {
                *((prev + HDR_SIZE) as *mut usize) = next;
            } else {
                FREE_HEAD = next;
            }
            if next != 0 {
                *((next + HDR_SIZE + 4) as *mut usize) = prev;
            }
        }

        unsafe fn push_free(blk: usize, total_size: usize) {
            write_tags(blk, total_size, false);
            let head = FREE_HEAD;
            set_free_links(blk, head, 0);
            if head != 0 {
                *((head + HDR_SIZE + 4) as *mut usize) = blk;
            }
            FREE_HEAD = blk;
        }

        unsafe fn alloc_block(payload_size: usize) -> *mut u8 {
            let need = match payload_size
                .max(16)
                .checked_add(HDR_SIZE + FTR_SIZE)
                .and_then(align16)
            {
                Some(n) => n.max(MIN_BLK_SIZE),
                None => return core::ptr::null_mut(),
            };

            ensure_heap_init();

            let mut cur = FREE_HEAD;
            while cur != 0 {
                let cur_sz = read_hdr(cur) & !1;
                if cur_sz >= need {
                    unlink_free(cur);
                    let rem = cur_sz - need;
                    if rem >= MIN_BLK_SIZE {
                        write_tags(cur, need, true);
                        push_free(cur + need, rem);
                    } else {
                        write_tags(cur, cur_sz, true);
                    }
                    return (cur + HDR_SIZE) as *mut u8;
                }
                cur = free_next(cur);
            }

            let p = NEXT.load(core::sync::atomic::Ordering::Relaxed);
            let Some(end) = p.checked_add(need) else {
                return core::ptr::null_mut();
            };
            if !grow_to(end) {
                return core::ptr::null_mut();
            }
            NEXT.store(end, core::sync::atomic::Ordering::Relaxed);
            write_tags(p, need, true);
            (p + HDR_SIZE) as *mut u8
        }

        unsafe fn free_block(ptr: *mut u8) {
            if ptr.is_null() {
                return;
            }
            let mut blk = (ptr as usize) - HDR_SIZE;
            let mut sz = read_hdr(blk) & !1;
            let heap_start = HEAP0.load(core::sync::atomic::Ordering::Relaxed);
            let heap_end = NEXT.load(core::sync::atomic::Ordering::Relaxed);

            let next_blk = blk + sz;
            if next_blk < heap_end {
                let nhdr = read_hdr(next_blk);
                if (nhdr & 1) == 0 {
                    unlink_free(next_blk);
                    sz += nhdr;
                }
            }

            if blk > heap_start {
                let pftr = *((blk - FTR_SIZE) as *const usize);
                if (pftr & 1) == 0 {
                    let psz = pftr;
                    let prev_blk = blk - psz;
                    unlink_free(prev_blk);
                    blk = prev_blk;
                    sz += psz;
                }
            }

            if blk + sz == heap_end {
                NEXT.store(blk, core::sync::atomic::Ordering::Relaxed);
            } else {
                push_free(blk, sz);
            }
        }

        struct WasmCoalescingAlloc;

        unsafe impl core::alloc::GlobalAlloc for WasmCoalescingAlloc {
            unsafe fn alloc(&self, layout: core::alloc::Layout) -> *mut u8 {
                if layout.align() <= 16 {
                    return alloc_block(layout.size());
                }
                let extra = layout.align() + 16;
                let Some(total) = layout.size().checked_add(extra) else {
                    return core::ptr::null_mut();
                };
                let raw = alloc_block(total);
                if raw.is_null() {
                    return core::ptr::null_mut();
                }
                let raw_addr = raw as usize;
                let aligned = (raw_addr + 4 + layout.align() - 1) & !(layout.align() - 1);
                *((aligned - 4) as *mut usize) = raw_addr;
                aligned as *mut u8
            }

            unsafe fn dealloc(&self, ptr: *mut u8, layout: core::alloc::Layout) {
                if ptr.is_null() {
                    return;
                }
                if layout.align() <= 16 {
                    free_block(ptr);
                } else {
                    let raw_addr = *((ptr as usize - 4) as *const usize);
                    free_block(raw_addr as *mut u8);
                }
            }

            unsafe fn realloc(
                &self,
                ptr: *mut u8,
                layout: core::alloc::Layout,
                new_size: usize,
            ) -> *mut u8 {
                if layout.align() <= 16 && !ptr.is_null() {
                    let blk = (ptr as usize) - HDR_SIZE;
                    let cur_sz = read_hdr(blk) & !1;
                    let need = match new_size
                        .max(16)
                        .checked_add(HDR_SIZE + FTR_SIZE)
                        .and_then(align16)
                    {
                        Some(n) => n.max(MIN_BLK_SIZE),
                        None => return core::ptr::null_mut(),
                    };
                    if cur_sz >= need {
                        return ptr;
                    }
                    let heap_end = NEXT.load(core::sync::atomic::Ordering::Relaxed);
                    if blk + cur_sz == heap_end {
                        let Some(new_end) = blk.checked_add(need) else {
                            return core::ptr::null_mut();
                        };
                        if grow_to(new_end) {
                            NEXT.store(new_end, core::sync::atomic::Ordering::Relaxed);
                            write_tags(blk, need, true);
                            return ptr;
                        }
                        return core::ptr::null_mut();
                    }
                }
                let Ok(new_layout) = core::alloc::Layout::from_size_align(new_size, layout.align())
                else {
                    return core::ptr::null_mut();
                };
                let new_p = self.alloc(new_layout);
                if new_p.is_null() {
                    return core::ptr::null_mut();
                }
                core::ptr::copy_nonoverlapping(ptr, new_p, layout.size().min(new_size));
                self.dealloc(ptr, layout);
                new_p
            }
        }

        #[global_allocator]
        static ALLOCATOR: WasmCoalescingAlloc = WasmCoalescingAlloc;

        pub struct Arena;

        impl $crate::shc2_codec_kit::Mem for Arena {
            fn take<T: $crate::shc2_codec_kit::Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
                let bytes = n.checked_mul(core::mem::size_of::<T>())?;
                let p = unsafe { alloc_block(bytes.max(1)) };
                if p.is_null() {
                    return None;
                }
                let slice = unsafe { core::slice::from_raw_parts_mut(p, bytes) };
                slice.fill(0);
                Some(unsafe { core::slice::from_raw_parts_mut(p as *mut T, n) })
            }

            fn used(&self) -> usize {
                NEXT.load(core::sync::atomic::Ordering::Relaxed)
                    .saturating_sub(HEAP0.load(core::sync::atomic::Ordering::Relaxed))
            }
        }

        fn get_assets() -> &'static $assets_ty {
            unsafe { &*ASSETS.0.get() }
        }

        #[no_mangle]
        pub extern "C" fn shc_alloc(len: i32) -> i32 {
            if len < 0 {
                return 0;
            }
            let p = unsafe { alloc_block((len as usize).max(1)) };
            if p.is_null() {
                return 0;
            }
            let addr = p as usize;
            IN_PTR.store(addr, core::sync::atomic::Ordering::Relaxed);
            IN_LEN.store(len as usize, core::sync::atomic::Ordering::Relaxed);
            addr as i32
        }

        fn input(ptr: i32, len: i32) -> Option<&'static [u8]> {
            let (p, l) = (
                IN_PTR.load(core::sync::atomic::Ordering::Relaxed),
                IN_LEN.load(core::sync::atomic::Ordering::Relaxed),
            );
            if p == 0 || ptr as u32 as usize != p || len < 0 || len as usize > l {
                return None;
            }
            Some(unsafe { core::slice::from_raw_parts(p as *const u8, len as usize) })
        }

        fn record(o: $crate::shc2_codec_kit::Out) -> i32 {
            let Some(r) = $crate::shc2_codec_kit::Mem::take::<u32>(&mut Arena, 3) else {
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
                Some(inp) => record($decode_fn(&mut Arena, get_assets(), inp)),
                None => record($crate::shc2_codec_kit::Out {
                    status: $crate::shc2_codec_kit::St::Malformed as u32,
                    data: b"input must be the buffer returned by shc_alloc",
                }),
            }
        }

        #[no_mangle]
        pub extern "C" fn shc_encode(ptr: i32, len: i32) -> i32 {
            match input(ptr, len) {
                Some(inp) => record($encode_fn(&mut Arena, get_assets(), inp)),
                None => record($crate::shc2_codec_kit::Out {
                    status: $crate::shc2_codec_kit::St::Malformed as u32,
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
    };
}
