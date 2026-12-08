//! Pure-Rust Brotli (`brotli 8.0.4`, `#![no_std]` + `alloc`, `#![forbid(unsafe_code)]`)
//! with preset dictionary support (`SpecDict-2M`, `-q 11 -w 22`) and strict decompression bounds.

use alloc::vec;
use alloc::vec::Vec;
use brotli::enc::{BrotliAlloc, BrotliCompressCustomIoCustomDict, BrotliEncoderParams};
use brotli::{
    Allocator, BrotliDecompressStream, BrotliResult, BrotliState, CustomRead, CustomWrite,
    SliceWrapper, SliceWrapperMut,
};

use crate::error::{EngineError, Result, MAX_OUTPUT_BYTES};

#[derive(Clone, Copy, Default)]
struct VecAlloc;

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
            return Err(EngineError::Limit("compressed output exceeds 16 MiB limit"));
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

/// Compress `raw` using pure-Rust Brotli with optional raw preset dictionary (`dict`),
/// `-q 11` (Zopfli HQ) and `-w 21` (2 MiB window: covers `2,097,136` of `2,097,152` B of
/// `SpecDict-2M` while halving H10 forest RAM from 32 MiB to 16 MiB so 400 KB–3 MB bundles
/// stay comfortably inside 64 MiB WASM linear memory).
///
/// For giant raw inputs (`> 512 KiB`) uses `quality = 4` to keep WASM memory and latency bounded.
pub fn brotli_compress_with_dict(raw: &[u8], dict: &[u8]) -> Result<Vec<u8>> {
    brotli_compress_with_dict_lgwin(raw, dict, 21)
}

/// Same as `brotli_compress_with_dict` with an explicit maximum `lgwin` cap (e.g. `21` on
/// multi-megabyte inputs to save 18 MiB of H10 forest RAM while keeping >99% of `SpecDict-2M`).
pub fn brotli_compress_with_dict_lgwin(
    raw: &[u8],
    dict: &[u8],
    max_lgwin: i32,
) -> Result<Vec<u8>> {
    brotli_compress_ex(
        raw,
        dict,
        if raw.len() <= 512 * 1024 { 11 } else { 4 },
        max_lgwin,
    )
}

/// Fast Brotli compression helper (e.g. for scoring predictor candidates inside `predictors.rs`).
pub fn brotli_compress_fast(raw: &[u8], quality: i32) -> Result<Vec<u8>> {
    brotli_compress_ex(raw, &[], quality, 18)
}

/// Compress `raw` with explicit `quality` and `max_lgwin`.
pub fn brotli_compress_ex(
    raw: &[u8],
    dict: &[u8],
    quality: i32,
    max_lgwin: i32,
) -> Result<Vec<u8>> {
    let mut params = BrotliEncoderParams::default();
    params.quality = quality;
    params.size_hint = raw.len();

    let need = dict.len().saturating_add(raw.len()).saturating_add(16);
    // For quality >= 10 with a 2 MiB dict, lgwin = 22 holds the full 2 MiB dict + up to 2 MiB input.
    // When no dict is supplied, pick the smallest lgwin >= 16 covering the input.
    let mut lgwin = if dict.is_empty() { 16i32 } else { 18i32 };
    while lgwin < max_lgwin && (1usize << (lgwin as u32)) < need {
        lgwin += 1;
    }
    params.lgwin = lgwin;

    let mut reader = SliceReader { src: raw, pos: 0 };
    let mut writer = BoundedVecWriter {
        buf: Vec::new(),
        max: MAX_OUTPUT_BYTES,
    };
    let mut in_buf = vec![0u8; 16_384];
    let mut out_buf = vec![0u8; 16_384];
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
        VecAlloc,
        &mut noop_cb,
        dict,
        EngineError::Malformed("unexpected EOF during brotli compression"),
    )?;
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

    let mut state = BrotliState::new_with_custom_dictionary(
        VecAlloc,
        VecAlloc,
        VecAlloc,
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

/// Decompress an embedded Brotli-11 asset (e.g. `fhir-schema.bin.br`, `tho-7.5.0.tpk.br`, `spec-dict-2m.br`).
pub fn decompress_asset_br(br_bytes: &[u8]) -> Result<Vec<u8>> {
    // Tier-2 SNOMED pack is ~16.8 MiB uncompressed; allow up to 32 MiB for asset decompression.
    brotli_decompress_with_dict(br_bytes, &[], 32 * 1024 * 1024)
}
