#!/usr/bin/env bash
# Builds dental-chart.wasm (codec ABI v0.1 feature set, zero-panic, zero-float, no_std).
# Toolchain: rustup "stable" (with wasm32-unknown-unknown target).
# Build output goes to $CARGO_TARGET_DIR (default: ./target, git-ignored).
set -euo pipefail
cd "$(dirname "$0")"
TC=${RUST_TOOLCHAIN_BIN:-$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
export PATH="$TC:$PATH" RUSTC="$TC/rustc"
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$(pwd)/target}
cargo build --release --target wasm32-unknown-unknown -j 2 -p dental_chart_wasm
OUT="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/dental_chart_wasm.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz \
    --mvp-features \
    --enable-mutable-globals \
    --enable-sign-ext \
    --enable-bulk-memory \
    --enable-multivalue \
    "$OUT" -o ../dental-chart.wasm
else
  cp "$OUT" ../dental-chart.wasm
fi
ls -l ../dental-chart.wasm
sha256sum ../dental-chart.wasm
