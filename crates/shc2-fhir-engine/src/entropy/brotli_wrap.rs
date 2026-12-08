//! Pure-Rust Brotli (`brotli 8.0.4`, `#![no_std]` + `alloc`, `#![forbid(unsafe_code)]`)
//! with preset dictionary support (`SpecDict-2M`, `-q 11 -w 21`), zero-trap OOM guards,
//! and caller-bounded decompression/compression caps.

use alloc::rc::Rc;
use alloc::vec;
use alloc::vec::Vec;
use brotli::enc::{BrotliAlloc, BrotliCompressCustomIoCustomDict, BrotliEncoderParams};
use brotli::{
    Allocator, BrotliDecompressStream, BrotliResult, BrotliState, CustomRead, CustomWrite,
    SliceWrapper, SliceWrapperMut,
};
use core::cell::Cell;

use crate::error::{EngineError, Result};

#[derive(Clone, Default)]
struct VecAlloc {
    oom: Rc<Cell<bool>>,
}

impl VecAlloc {
    fn new(oom: Rc<Cell<bool>>) -> Self {
        Self { oom }
    }
}

struct VecMem<T>(Vec<T>);

impl<T> Default for VecMem<T> {
    fn default() -> Self {
        Self(Vec::new())
    }
}

impl<T> SliceWrapper<T> for VecMem<T> {
    fn slice(&self) -> &[T] {
        &self.0
    }
}

impl<T> SliceWrapperMut<T> for VecMem<T> {
    fn slice_mut(&mut self) -> &mut [T] {
        &mut self.0
    }
}

impl<T: Default + Clone> Allocator<T> for VecAlloc {
    type AllocatedMemory = VecMem<T>;

    fn alloc_cell(&mut self, len: usize) -> VecMem<T> {
        let mut v = Vec::new();
        if v.try_reserve_exact(len).is_ok() {
            v.resize(len, T::default());
        } else {
            self.oom.set(true);
        }
        VecMem(v)
    }

    fn free_cell(&mut self, mut data: VecMem<T>) {
        data.0.clear();
        data.0.shrink_to_fit();
    }
}

impl BrotliAlloc for VecAlloc {}

struct SliceReader<'a> {
    src: &'a [u8],
    pos: usize,
}

impl<'a> CustomRead<EngineError> for SliceReader<'a> {
    fn read(&mut self, data: &mut [u8]) -> core::result::Result<usize, EngineError> {
        let rem = self.src.len().saturating_sub(self.pos);
        let n = rem.min(data.len());
        if n > 0 {
            data[..n].copy_from_slice(&self.src[self.pos..self.pos + n]);
            self.pos += n;
        }
        Ok(n)
    }
}

struct BoundedVecWriter {
    buf: Vec<u8>,
    max: usize,
}

impl CustomWrite<EngineError> for BoundedVecWriter {
    fn write(&mut self, data: &[u8]) -> core::result::Result<usize, EngineError> {
        let new_len = self
            .buf
            .len()
            .checked_add(data.len())
            .ok_or(EngineError::Limit("compressed output size overflow"))?;
        if new_len > self.max {
            return Err(EngineError::Limit("compressed output exceeds caller cap"));
        }
        self.buf
            .try_reserve(data.len())
            .map_err(|_| EngineError::Limit("out of memory in brotli writer"))?;
        self.buf.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> core::result::Result<(), EngineError> {
        Ok(())
    }
}

/// Estimate peak temporary working-set RAM required by `brotli 8.0.4` for `(quality, lgwin, raw_len)`
/// and perform a fallible pre-flight `try_reserve_exact` probe so low-memory hosts return
/// `EngineError::Limit` cleanly BEFORE entering `brotli-8.0.4` (0 WASM traps on OOM).
fn preflight_brotli_ram(quality: i32, lgwin: i32, raw_len: usize) -> Result<()> {
    let win = 1usize.checked_shl(lgwin as u32).unwrap_or(usize::MAX);
    let ring = win.saturating_add(256 * 1024);
    let hasher = if quality >= 10 {
        win.saturating_mul(8).saturating_add(512 * 1024)
    } else if quality >= 6 {
        33 * 1024 * 1024
    } else if quality == 5 {
        2 * 1024 * 1024
    } else {
        1024 * 1024
    };
    let zopfli = if quality >= 10 {
        raw_len.saturating_mul(24).min(8 * 1024 * 1024)
    } else {
        512 * 1024
    };
    let est = ring
        .saturating_add(hasher)
        .saturating_add(zopfli)
        .saturating_add(512 * 1024);
    let mut probe = Vec::<u8>::new();
    probe
        .try_reserve_exact(est)
        .map_err(|_| EngineError::Limit("insufficient memory for brotli compressor"))?;
    drop(probe);
    Ok(())
}

/// Compress `raw` using pure-Rust Brotli with optional raw preset dictionary (`dict`),
/// `-q 11` (Zopfli HQ) and `-w 21` (2 MiB window: covers `2,097,136` of `2,097,152` B of
/// `SpecDict-2M` while halving H10 forest RAM from 32 MiB to 16 MiB).
///
/// For giant raw inputs (`> 512 KiB`) uses `quality = 4` to keep memory and latency low.
pub fn brotli_compress_with_dict(raw: &[u8], dict: &[u8]) -> Result<Vec<u8>> {
    brotli_compress_with_dict_lgwin(raw, dict, 21)
}

/// Same as `brotli_compress_with_dict` with an explicit maximum `lgwin` cap.
pub fn brotli_compress_with_dict_lgwin(
    raw: &[u8],
    dict: &[u8],
    max_lgwin: i32,
) -> Result<Vec<u8>> {
    brotli_compress_ex_with_cap(
        raw,
        dict,
        if raw.len() <= 512 * 1024 { 11 } else { 4 },
        max_lgwin,
        usize::MAX,
    )
}

/// Fast Brotli compression helper (e.g. for scoring predictor candidates inside `predictors.rs`).
pub fn brotli_compress_fast(raw: &[u8], quality: i32) -> Result<Vec<u8>> {
    brotli_compress_ex_with_cap(raw, &[], quality, 18, usize::MAX)
}

/// Compress `raw` with explicit `quality` and `max_lgwin`.
pub fn brotli_compress_ex(
    raw: &[u8],
    dict: &[u8],
    quality: i32,
    max_lgwin: i32,
) -> Result<Vec<u8>> {
    brotli_compress_ex_with_cap(raw, dict, quality, max_lgwin, usize::MAX)
}

/// Compress `raw` with explicit `quality`, `max_lgwin`, and `max_out` caller cap.
pub fn brotli_compress_ex_with_cap(
    raw: &[u8],
    dict: &[u8],
    quality: i32,
    max_lgwin: i32,
    max_out: usize,
) -> Result<Vec<u8>> {
    let mut params = BrotliEncoderParams::default();
    params.quality = quality;
    params.size_hint = raw.len();

    let need = dict.len().saturating_add(raw.len()).saturating_add(16);
    let mut lgwin = if dict.is_empty() { 16i32 } else { 18i32 };
    while lgwin < max_lgwin && (1usize << (lgwin as u32)) < need {
        lgwin += 1;
    }
    params.lgwin = lgwin;

    preflight_brotli_ram(quality, lgwin, raw.len())?;

    let mut reader = SliceReader { src: raw, pos: 0 };
    let mut writer = BoundedVecWriter {
        buf: Vec::new(),
        max: max_out,
    };
    let mut in_buf = vec![0u8; 16_384];
    let mut out_buf = vec![0u8; 16_384];
    let oom = Rc::new(Cell::new(false));
    let alloc = VecAlloc::new(Rc::clone(&oom));
    let mut noop_cb = |_: &mut brotli::interface::PredictionModeContextMap<
        brotli::InputReferenceMut,
    >,
                       _: &mut [brotli::interface::StaticCommand],
                       _: brotli::InputPair,
                       _: &mut VecAlloc| {};

    BrotliCompressCustomIoCustomDict(
        &mut reader,
        &mut writer,
        &mut in_buf,
        &mut out_buf,
        &params,
        alloc,
        &mut noop_cb,
        dict,
        EngineError::Malformed("unexpected EOF during brotli compression"),
    )?;
    if oom.get() {
        return Err(EngineError::Limit("out of memory in brotli compressor"));
    }
    Ok(writer.buf)
}

/// Strictly bounded Brotli decompression with optional raw preset dictionary (`dict`).
/// Rejects truncated streams, invalid streams, trailing bytes, or outputs > `max_out`.
pub fn brotli_decompress_with_dict(src: &[u8], dict: &[u8], max_out: usize) -> Result<Vec<u8>> {
    let mut dict_vec = Vec::new();
    if !dict.is_empty() {
        dict_vec
            .try_reserve_exact(dict.len())
            .map_err(|_| EngineError::Limit("out of memory copying brotli dictionary"))?;
        dict_vec.extend_from_slice(dict);
    }

    // Pre-flight probe for Brotli decoder ringbuffer (~4 MiB max for standard RFC 7932 lgwin <= 22)
    {
        let mut probe = Vec::<u8>::new();
        let probe_sz = if dict.is_empty() { 512 * 1024 } else { 4 * 1024 * 1024 };
        probe
            .try_reserve_exact(probe_sz)
            .map_err(|_| EngineError::Limit("insufficient memory for brotli decompressor"))?;
        drop(probe);
    }

    let oom = Rc::new(Cell::new(false));
    let mut state = BrotliState::new_with_custom_dictionary(
        VecAlloc::new(Rc::clone(&oom)),
        VecAlloc::new(Rc::clone(&oom)),
        VecAlloc::new(Rc::clone(&oom)),
        VecMem(dict_vec),
    );

    let mut available_in = src.len();
    let mut input_offset = 0usize;
    let mut out_chunk = vec![0u8; 16_384];
    let mut out = Vec::new();
    let mut total_out = 0usize;

    loop {
        let mut available_out = out_chunk.len();
        let mut output_offset = 0usize;
        let res = BrotliDecompressStream(
            &mut available_in,
            &mut input_offset,
            src,
            &mut available_out,
            &mut output_offset,
            &mut out_chunk,
            &mut total_out,
            &mut state,
        );
        if oom.get() {
            return Err(EngineError::Limit("out of memory in brotli decompressor"));
        }

        if output_offset > 0 {
            let new_len = out
                .len()
                .checked_add(output_offset)
                .ok_or(EngineError::Limit("decompressed output size overflow"))?;
            if new_len > max_out {
                return Err(EngineError::Limit("decompressed output exceeds limit"));
            }
            out.try_reserve(output_offset)
                .map_err(|_| EngineError::Limit("out of memory in brotli decompress"))?;
            out.extend_from_slice(&out_chunk[..output_offset]);
        }

        match res {
            BrotliResult::ResultSuccess => {
                if available_in != 0 {
                    return Err(EngineError::Malformed("trailing bytes after brotli stream"));
                }
                return Ok(out);
            }
            BrotliResult::NeedsMoreOutput => continue,
            BrotliResult::NeedsMoreInput => {
                return Err(EngineError::Malformed("truncated brotli stream"));
            }
            BrotliResult::ResultFailure => {
                return Err(EngineError::Malformed("invalid brotli stream"));
            }
        }
    }
}

/// Decompress an embedded Brotli-11 asset (e.g. `fhir-schema.bin.br`, `tho-7.5.0.tpk.br`,
/// `spec-dict-2m.br`, or Tier-2 terminology packs of arbitrary size).
pub fn decompress_asset_br(br_bytes: &[u8]) -> Result<Vec<u8>> {
    brotli_decompress_with_dict(br_bytes, &[], usize::MAX)
}
