#!/usr/bin/env bash
# Builds growth-chart.wasm (CODEC-ABI v0.2 zero-panic, zero-float, <= 256 pages / 16 MiB).
# Toolchain: rustup "stable" (needs wasm32-unknown-unknown target).
# Build output goes to $CARGO_TARGET_DIR (default: ./target).
set -euo pipefail
cd "$(dirname "$0")"
TC=${RUST_TOOLCHAIN_BIN:-$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
if [ -d "$TC" ]; then
  export PATH="$TC:$PATH" RUSTC="$TC/rustc"
fi
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$(pwd)/target}
cargo build --release --target wasm32-unknown-unknown -j 2 -p growth_chart_wasm
RAW="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/growth_chart_wasm.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz --enable-mutable-globals --enable-sign-ext --enable-bulk-memory --enable-multivalue "$RAW" -o ../growth-chart.wasm
else
  cp "$RAW" ../growth-chart.wasm
fi
ls -l ../growth-chart.wasm
sha256sum ../growth-chart.wasm
