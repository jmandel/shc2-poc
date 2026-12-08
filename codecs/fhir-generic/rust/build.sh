#!/usr/bin/env bash
# Builds pure-Rust fhir-generic.wasm (CODEC-ABI v0.2: shc_decode + shc_encode + shc_info,
# zero imports, zero SIMD, 1024-page / 64 MiB bounded memory).
#
# v3 Strictly Tier-1 Pure-Spec Generic Core (shc2-fhir-engine):
# Official HL7 R4/R5 Schema + HL7 Core/THO 7.5.0 + SpecDict-2M + Hybrid-B + Nested Backbone + Act6F-Rng + Brotli-11 / LZMA1(lc=0).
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

export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/tmp/shc2-cargo-target}"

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
