#!/usr/bin/env bash
# Builds cgm-agp.wasm (CODEC-ABI v0.1 zero-panic, zero-float feature set).
# Toolchain: rustup "stable" (needs wasm32-unknown-unknown target).
# Build output goes to $CARGO_TARGET_DIR (default: ./target).
set -euo pipefail
cd "$(dirname "$0")"
TC=${RUST_TOOLCHAIN_BIN:-$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
if [ -d "$TC" ]; then
  export PATH="$TC:$PATH" RUSTC="$TC/rustc"
fi
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$(pwd)/target}
cargo build --release --target wasm32-unknown-unknown -j 2 -p cgm_agp_wasm
RAW="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/cgm_agp_wasm.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz --enable-mutable-globals --enable-sign-ext --enable-bulk-memory --enable-multivalue "$RAW" -o ../cgm-agp.wasm
else
  cp "$RAW" ../cgm-agp.wasm
fi
ls -l ../cgm-agp.wasm
sha256sum ../cgm-agp.wasm
