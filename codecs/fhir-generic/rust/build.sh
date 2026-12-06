#!/usr/bin/env bash
# Builds fhir-generic.wasm (CODEC-ABI v0.2: shc_decode + shc_encode + shc_info,
# zero imports, zero floats, zero SIMD, 512-page / 32 MiB bounded memory).
#
# Links a freestanding libzstd 1.5.7 C staticlib (optimal parser + embedded 112 KiB
# FHIR dictionary) alongside the pure-Rust decoder/validator.
set -euo pipefail
cd "$(dirname "$0")"

if [[ -n "${RUST_TOOLCHAIN_BIN:-}" ]]; then
  export PATH="$RUST_TOOLCHAIN_BIN:$PATH" RUSTC="$RUST_TOOLCHAIN_BIN/rustc"
elif [[ -d "${HOME:-}/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin" ]]; then
  TC="$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin"
  export PATH="$TC:$PATH" RUSTC="$TC/rustc"
fi

export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/tmp/shc2-fhir-generic-target}"
ZSTD_BUILD_DIR="$CARGO_TARGET_DIR/zstd-c"
mkdir -p "$ZSTD_BUILD_DIR"

# 1. Locate libzstd 1.5.x C sources ($ZSTD_SRC_DIR or ~/.cargo/registry/cache/zstd-sys)
if [[ -n "${ZSTD_SRC_DIR:-}" && -d "$ZSTD_SRC_DIR/lib" ]]; then
  ZSTD_LIB="$ZSTD_SRC_DIR/lib"
else
  CRATE="$(ls "${HOME:-}"/.cargo/registry/cache/*/zstd-sys-*+zstd.1.5.*.crate 2>/dev/null | tail -n 1 || true)"
  if [[ -z "$CRATE" ]]; then
    echo "error: set ZSTD_SRC_DIR to a libzstd 1.5.x checkout or ensure zstd-sys crate is cached in ~/.cargo/registry/cache/" >&2
    exit 1
  fi
  rm -rf "$ZSTD_BUILD_DIR/src"
  mkdir -p "$ZSTD_BUILD_DIR/src"
  tar -xzf "$CRATE" -C "$ZSTD_BUILD_DIR/src"
  ZSTD_LIB="$(echo "$ZSTD_BUILD_DIR"/src/zstd-sys-*/zstd/lib)"
fi

# 2. Compile freestanding libzstd 1.5.7 compressor staticlib for wasm32-unknown-unknown
#    Strictly MVP + sign-ext + bulk-memory (zero floats, zero SIMD, zero reference-types).
CFLAGS=(
  --target=wasm32-unknown-unknown
  -Os
  -nostdlib
  -ffreestanding
  -fno-builtin
  -fvisibility=hidden
  -mcpu=mvp
  -msign-ext
  -mbulk-memory
  -mno-reference-types
  -mno-simd128
  -mno-nontrapping-fptoint
  -mno-tail-call
  -mno-extended-const
  -DNDEBUG
  -DXXH_NAMESPACE=ZSTD_
  -DZSTD_LEGACY_SUPPORT=0
  -DZSTD_DISABLE_ASM=1
  -DZSTD_NO_UNUSED_FUNCTIONS=1
  -DZSTD_STRIP_ERROR_STRINGS=1
  -DZSTDLIB_VISIBLE=
  -DZSTDLIB_HIDDEN=
  -DZSTDERRORLIB_VISIBLE=
  -DZSTD_EXCLUDE_DFAST_BLOCK_COMPRESSOR=1
  -DZSTD_EXCLUDE_GREEDY_BLOCK_COMPRESSOR=1
  -DZSTD_EXCLUDE_LAZY_BLOCK_COMPRESSOR=1
  -DZSTD_EXCLUDE_LAZY2_BLOCK_COMPRESSOR=1
  -DZSTD_EXCLUDE_BTLAZY2_BLOCK_COMPRESSOR=1
  -I"$PWD/zstd-c/shim"
  -I"$ZSTD_LIB"
  -I"$ZSTD_LIB/common"
  -I"$ZSTD_LIB/compress"
)

C_SRCS=(
  "$PWD/zstd-c/zstd_enc.c"
  "$ZSTD_LIB/common/entropy_common.c"
  "$ZSTD_LIB/common/error_private.c"
  "$ZSTD_LIB/common/fse_decompress.c"
  "$ZSTD_LIB/common/xxhash.c"
  "$ZSTD_LIB/common/zstd_common.c"
  "$ZSTD_LIB/compress/fse_compress.c"
  "$ZSTD_LIB/compress/hist.c"
  "$ZSTD_LIB/compress/huf_compress.c"
  "$ZSTD_LIB/compress/zstd_compress.c"
  "$ZSTD_LIB/compress/zstd_compress_literals.c"
  "$ZSTD_LIB/compress/zstd_compress_sequences.c"
  "$ZSTD_LIB/compress/zstd_compress_superblock.c"
  "$ZSTD_LIB/compress/zstd_fast.c"
  "$ZSTD_LIB/compress/zstd_ldm.c"
  "$ZSTD_LIB/compress/zstd_opt.c"
  "$ZSTD_LIB/compress/zstd_preSplit.c"
)

C_OBJS=()
for src in "${C_SRCS[@]}"; do
  base="$(basename "$src" .c)"
  obj="$ZSTD_BUILD_DIR/${base}.o"
  clang "${CFLAGS[@]}" -c "$src" -o "$obj"
  C_OBJS+=("$obj")
done

AR_TOOL="$(command -v llvm-ar || command -v ar)"
rm -f "$ZSTD_BUILD_DIR/libzstd_enc.a"
"$AR_TOOL" rcs "$ZSTD_BUILD_DIR/libzstd_enc.a" "${C_OBJS[@]}"

# 3. Build Rust cdylib linking libzstd_enc.a
export SHC_ZSTD_LIB_DIR="$ZSTD_BUILD_DIR"
REMAP_FLAGS=()
if [[ -n "${HOME:-}" ]]; then
  REMAP_FLAGS=(--config "target.wasm32-unknown-unknown.rustflags=['-C','target-cpu=mvp','-C','target-feature=+mutable-globals,+sign-ext,+bulk-memory,+multivalue,-nontrapping-fptoint,-reference-types,-simd128,-tail-call,-extended-const','-C','link-arg=--max-memory=33554432','-C','link-arg=-zstack-size=131072','-C','link-arg=--strip-all','--remap-path-prefix=${HOME}=/src']")
fi

cargo build --release --target wasm32-unknown-unknown -j 2 -p fhir_generic_wasm "${REMAP_FLAGS[@]}"
RAW_WASM="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/fhir_generic_wasm.wasm"

if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Os \
    --enable-mutable-globals \
    --enable-sign-ext \
    --enable-bulk-memory \
    --enable-multivalue \
    --disable-nontrapping-float-to-int \
    --disable-reference-types \
    --disable-simd \
    --disable-tail-call \
    --disable-extended-const \
    --strip-debug \
    --strip-producers \
    "$RAW_WASM" -o ../fhir-generic.wasm
else
  cp "$RAW_WASM" ../fhir-generic.wasm
fi

ls -l ../fhir-generic.wasm
sha256sum ../fhir-generic.wasm
