//! CODEC-ABI v0.2 WASM export shim macro (`shc_alloc`, `shc_decode`, optional `shc_encode`,
//! optional `shc_info`, bounded linear-memory bump allocator, and link-time zero-panic guard).

/// Generate CODEC-ABI exports (`shc_alloc`, `shc_decode`, optional `shc_encode`, optional `shc_info`),
/// a bounded bump `Arena`, and a link-time zero-panic guard.
///
/// Example:
/// ```ignore
/// shc2_codec_kit::export_shc_codec! {
///     max_pages: 512,
///     decode: my_core::decode,
///     encode: my_core::encode,
///     info: br#"{"abi":"0.2","name":"my-codec",...}"#,
/// }
/// ```
#[macro_export]
macro_rules! export_shc_codec {
    (
        max_pages: $max_pages:expr,
        decode: $decode:path
        $(, encode: $encode:path)?
        $(, info: $info:expr)?
        $(,)?
    ) => {
        const __SHC_PAGE: usize = 65_536;
        const __SHC_MAX_PAGES: usize = $max_pages;

        static __SHC_NEXT: core::sync::atomic::AtomicUsize = core::sync::atomic::AtomicUsize::new(0);
        static __SHC_HEAP0: core::sync::atomic::AtomicUsize = core::sync::atomic::AtomicUsize::new(0);
        static __SHC_IN_PTR: core::sync::atomic::AtomicUsize = core::sync::atomic::AtomicUsize::new(0);
        static __SHC_IN_LEN: core::sync::atomic::AtomicUsize = core::sync::atomic::AtomicUsize::new(0);

        fn __shc_grow_to(end: usize) -> bool {
            let have = core::arch::wasm32::memory_size(0) * __SHC_PAGE;
            if end <= have {
                return true;
            }
            let need = (end - have).div_ceil(__SHC_PAGE);
            if have / __SHC_PAGE + need > __SHC_MAX_PAGES {
                return false;
            }
            core::arch::wasm32::memory_grow(0, need) != usize::MAX
        }

        fn __shc_bump(n: usize) -> Option<usize> {
            use core::sync::atomic::Ordering::Relaxed;
            let mut p = __SHC_NEXT.load(Relaxed);
            if p == 0 {
                p = core::arch::wasm32::memory_size(0) * __SHC_PAGE;
                __SHC_HEAP0.store(p, Relaxed);
            }
            let p = p.checked_add(7)? & !7;
            let end = p.checked_add(n)?;
            if !__shc_grow_to(end) {
                return None;
            }
            __SHC_NEXT.store(end, Relaxed);
            Some(p)
        }

        pub struct Arena;

        impl $crate::Mem for Arena {
            fn take<T: $crate::Pod>(&mut self, n: usize) -> Option<&'static mut [T]> {
                const { assert!(core::mem::align_of::<T>() <= 8); }
                let bytes = n.checked_mul(core::mem::size_of::<T>())?;
                let p = __shc_bump(bytes)?;
                // SAFETY: __shc_bump returns an 8-byte aligned (>= align_of::<T>()), non-overlapping, zero-filled region in linear memory.
                Some(unsafe { core::slice::from_raw_parts_mut(p as *mut T, n) })
            }
            fn used(&self) -> usize {
                use core::sync::atomic::Ordering::Relaxed;
                __SHC_NEXT.load(Relaxed).saturating_sub(__SHC_HEAP0.load(Relaxed))
            }
        }

        #[no_mangle]
        pub extern "C" fn shc_alloc(len: i32) -> i32 {
            use core::sync::atomic::Ordering::Relaxed;
            if len < 0 {
                return 0;
            }
            match __shc_bump(len as usize) {
                Some(p) => {
                    __SHC_IN_PTR.store(p, Relaxed);
                    __SHC_IN_LEN.store(len as usize, Relaxed);
                    p as i32
                }
                None => 0,
            }
        }

        fn __shc_input(ptr: i32, len: i32) -> Option<&'static [u8]> {
            use core::sync::atomic::Ordering::Relaxed;
            let (p, l) = (__SHC_IN_PTR.load(Relaxed), __SHC_IN_LEN.load(Relaxed));
            if p == 0 || ptr as u32 as usize != p || len < 0 || len as usize > l {
                return None;
            }
            // SAFETY: [p, p + len) was returned by shc_alloc and populated by host before this call.
            Some(unsafe { core::slice::from_raw_parts(p as *const u8, len as usize) })
        }

        fn __shc_record(o: $crate::Out) -> i32 {
            use $crate::Mem;
            let Some(r) = Arena.take::<u32>(3) else { return 0 };
            if let [a, b, c] = r {
                *a = o.status;
                *b = o.data.as_ptr() as usize as u32;
                *c = o.data.len() as u32;
            }
            r.as_ptr() as usize as i32
        }

        fn __shc_run(ptr: i32, len: i32, op: impl FnOnce(&mut Arena, &'static [u8]) -> $crate::Out) -> i32 {
            match __shc_input(ptr, len) {
                Some(inp) => __shc_record(op(&mut Arena, inp)),
                None => __shc_record($crate::Out {
                    status: $crate::St::Malformed as u32,
                    data: b"input must be the buffer returned by shc_alloc",
                }),
            }
        }

        #[no_mangle]
        pub extern "C" fn shc_decode(ptr: i32, len: i32) -> i32 {
            __shc_run(ptr, len, |m, inp| $decode(m, inp))
        }

        $(
            #[no_mangle]
            pub extern "C" fn shc_encode(ptr: i32, len: i32) -> i32 {
                __shc_run(ptr, len, |m, inp| $encode(m, inp))
            }
        )?

        $(
            static __SHC_INFO_REC: [core::sync::atomic::AtomicU32; 3] = [
                core::sync::atomic::AtomicU32::new(0),
                core::sync::atomic::AtomicU32::new(0),
                core::sync::atomic::AtomicU32::new(0),
            ];

            #[no_mangle]
            pub extern "C" fn shc_info() -> i32 {
                use core::sync::atomic::Ordering::Relaxed;
                const INFO_BYTES: &[u8] = $info;
                __SHC_INFO_REC[0].store(0, Relaxed);
                __SHC_INFO_REC[1].store(INFO_BYTES.as_ptr() as usize as u32, Relaxed);
                __SHC_INFO_REC[2].store(INFO_BYTES.len() as u32, Relaxed);
                __SHC_INFO_REC.as_ptr() as usize as i32
            }
        )?

        #[panic_handler]
        fn __shc_panic(_: &core::panic::PanicInfo) -> ! {
            extern "C" {
                fn shc_codec_panic_is_reachable() -> !;
            }
            // SAFETY: Any surviving panic turns into an unresolved import rejected by auditWasm.
            unsafe { shc_codec_panic_is_reachable() }
        }
    };
}
