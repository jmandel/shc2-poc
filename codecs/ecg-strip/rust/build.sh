#!/usr/bin/env bash
# Builds ecg-strip.wasm (CODEC-ABI v0.1 deterministic, zero-import, zero-panic).
# Toolchain: rustup "stable" with wasm32-unknown-unknown target.
# Build output goes to $CARGO_TARGET_DIR (default: ./target).
set -euo pipefail
cd "$(dirname "$0")"
TC=${RUST_TOOLCHAIN_BIN:-$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
if [ -d "$TC" ]; then
  export PATH="$TC:$PATH"
  export RUSTC="$TC/rustc"
fi
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$(pwd)/target}
cargo build --release --target wasm32-unknown-unknown -j 2 -p ecg_strip_wasm
OUT="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/ecg_strip_wasm.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz \
    --mvp-features \
    --enable-mutable-globals \
    --enable-sign-ext \
    --enable-bulk-memory \
    --enable-multivalue \
    "$OUT" -o ../ecg-strip.wasm
else
  cp "$OUT" ../ecg-strip.wasm
fi
ls -l ../ecg-strip.wasm
sha256sum ../ecg-strip.wasm
