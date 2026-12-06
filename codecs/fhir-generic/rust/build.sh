#!/usr/bin/env bash
# Builds fhir-generic.wasm (CODEC-ABI v0.2: shc_decode + shc_encode + shc_info,
# zero imports, zero floats, zero SIMD, 512-page / 32 MiB bounded memory).
#
# Links a freestanding libzstd 1.5.7 C staticlib (optimal parser + embedded 112 KiB
# FHIR dictionary) alongside the pure-Rust decoder/validator.
set -euo pipefail
cd "$(dirname "$0")"

if [[ -n "${RUST_TOOLCHAIN_BIN:-}" ]] && [[ -d "$RUST_TOOLCHAIN_BIN" ]]; then
  export PATH="$RUST_TOOLCHAIN_BIN:$PATH" RUSTC="$RUST_TOOLCHAIN_BIN/rustc"
elif [[ -n "${HOME:-}" && -d "$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin" ]]; then
  TC="$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin"
  export PATH="$TC:$PATH" RUSTC="$TC/rustc"
fi
if [[ -n "${HOME:-}" && -d "$HOME/.local/bin" ]]; then
  export PATH="$PATH:$HOME/.local/bin"
fi

export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/tmp/shc2-fhir-generic-target}"
ZSTD_BUILD_DIR="$CARGO_TARGET_DIR/zstd-c"
mkdir -p "$ZSTD_BUILD_DIR"

# 1. Locate and verify exact pinned libzstd 1.5.7 C sources.
#    Accepts either $ZSTD_SRC_DIR pointing to a libzstd 1.5.7 checkout OR the
#    exact pinned Cargo cache archive `zstd-sys-2.0.16+zstd.1.5.7.crate` verified
#    against its SHA-256 digest (never unverified glob/tail scraping).
ZSTD_VERSION="1.5.7"
ZSTD_SYS_CRATE_NAME="zstd-sys-2.0.16+zstd.${ZSTD_VERSION}.crate"
ZSTD_SYS_CRATE_SHA256="91e19ebc2adc8f83e43039e79776e3fda8ca919132d68a1fed6a5faca2683748"

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    echo "error: neither sha256sum nor shasum found on PATH" >&2
    exit 1
  fi
}

if [[ -n "${ZSTD_SRC_DIR:-}" ]]; then
  if [[ ! -f "$ZSTD_SRC_DIR/lib/zstd.h" ]]; then
    echo "error: ZSTD_SRC_DIR='$ZSTD_SRC_DIR' does not contain lib/zstd.h" >&2
    exit 1
  fi
  if ! grep -q '^#define ZSTD_VERSION_MAJOR[[:space:]]*1$' "$ZSTD_SRC_DIR/lib/zstd.h" \
    || ! grep -q '^#define ZSTD_VERSION_MINOR[[:space:]]*5$' "$ZSTD_SRC_DIR/lib/zstd.h" \
    || ! grep -q '^#define ZSTD_VERSION_RELEASE[[:space:]]*7$' "$ZSTD_SRC_DIR/lib/zstd.h"; then
    echo "error: ZSTD_SRC_DIR='$ZSTD_SRC_DIR' must be exact libzstd ${ZSTD_VERSION} (check lib/zstd.h)" >&2
    exit 1
  fi
  ZSTD_LIB="$ZSTD_SRC_DIR/lib"
else
  CARGO_HOME_DIR="${CARGO_HOME:-${HOME:-}/.cargo}"
  CRATE=""
  shopt -s nullglob
  for candidate in "$CARGO_HOME_DIR"/registry/cache/*/"$ZSTD_SYS_CRATE_NAME"; do
    if [[ -f "$candidate" ]]; then
      CRATE="$candidate"
      break
    fi
  done
  shopt -u nullglob

  if [[ -z "$CRATE" ]]; then
    cat >&2 <<EOF
error: pinned libzstd ${ZSTD_VERSION} sources not found.
Either:
  1. Download and extract libzstd ${ZSTD_VERSION}, then pass ZSTD_SRC_DIR:
       curl -fsSL https://github.com/facebook/zstd/releases/download/v${ZSTD_VERSION}/zstd-${ZSTD_VERSION}.tar.gz -o /tmp/zstd-${ZSTD_VERSION}.tar.gz
       tar -xzf /tmp/zstd-${ZSTD_VERSION}.tar.gz -C /tmp
       ZSTD_SRC_DIR=/tmp/zstd-${ZSTD_VERSION} ./build.sh
  2. Or populate Cargo's registry cache with exact ${ZSTD_SYS_CRATE_NAME} (SHA-256 ${ZSTD_SYS_CRATE_SHA256}).
EOF
    exit 1
  fi

  ACTUAL_SHA256="$(sha256_file "$CRATE")"
  if [[ "$ACTUAL_SHA256" != "$ZSTD_SYS_CRATE_SHA256" ]]; then
    echo "error: SHA-256 mismatch for $CRATE" >&2
    echo "  expected: $ZSTD_SYS_CRATE_SHA256" >&2
    echo "  actual:   $ACTUAL_SHA256" >&2
    exit 1
  fi

  rm -rf "$ZSTD_BUILD_DIR/src"
  mkdir -p "$ZSTD_BUILD_DIR/src"
  tar -xzf "$CRATE" -C "$ZSTD_BUILD_DIR/src"
  ZSTD_LIB="$ZSTD_BUILD_DIR/src/zstd-sys-2.0.16+zstd.${ZSTD_VERSION}/zstd/lib"
  if [[ ! -f "$ZSTD_LIB/zstd.h" ]]; then
    echo "error: extracted crate did not contain expected path $ZSTD_LIB/zstd.h" >&2
    exit 1
  fi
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
REMAP_ENTRIES=()
if [[ -n "${HOME:-}" ]]; then
  REMAP_ENTRIES+=("\"--remap-path-prefix=${HOME}=/src\"")
fi
CARGO_HOME_DIR="${CARGO_HOME:-${HOME:-}/.cargo}"
if [[ -n "$CARGO_HOME_DIR" && "$CARGO_HOME_DIR" != "/.cargo" ]]; then
  REMAP_ENTRIES+=("\"--remap-path-prefix=${CARGO_HOME_DIR}=/cargo\"")
fi
RUSTUP_HOME_DIR="${RUSTUP_HOME:-${HOME:-}/.rustup}"
if [[ -n "$RUSTUP_HOME_DIR" && "$RUSTUP_HOME_DIR" != "/.rustup" ]]; then
  REMAP_ENTRIES+=("\"--remap-path-prefix=${RUSTUP_HOME_DIR}=/rustup\"")
fi
REMAP_ENTRIES+=("\"--remap-path-prefix=$(pwd)=/work\"")
REMAP_ARRAY="$(IFS=,; echo "[${REMAP_ENTRIES[*]}]")"

cargo build --release --target wasm32-unknown-unknown -j 2 -p fhir_generic_wasm \
  --config "target.wasm32-unknown-unknown.rustflags=${REMAP_ARRAY}"
RAW_WASM="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/fhir_generic_wasm.wasm"

if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Os \
    --enable-mutable-globals \
    --enable-sign-ext \
    --enable-bulk-memory \
    --enable-multivalue \
    --disable-simd \
    --disable-threads \
    --disable-nontrapping-float-to-int \
    --disable-reference-types \
    --disable-tail-call \
    --disable-extended-const \
    --strip-debug \
    --strip-producers \
    "$RAW_WASM" -o ../fhir-generic.wasm
else
  cp "$RAW_WASM" ../fhir-generic.wasm
fi
chmod 644 ../fhir-generic.wasm

ls -l ../fhir-generic.wasm
sha256sum ../fhir-generic.wasm
