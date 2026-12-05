#!/usr/bin/env bash
# Builds genetic-pedigree.wasm (CODEC-ABI v0.2: zero imports, zero floats, zero panics).
# Toolchain: rustup "stable" (with wasm32-unknown-unknown target).
# Build output goes to $CARGO_TARGET_DIR (default: ./target, which is git-ignored).
set -euo pipefail
cd "$(dirname "$0")"
TC=${RUST_TOOLCHAIN_BIN:-$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
export PATH="$TC:$PATH" RUSTC="$TC/rustc"
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$(pwd)/target}
cargo build --release --target wasm32-unknown-unknown -j 2 -p genetic_pedigree_wasm
RAW="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/genetic_pedigree_wasm.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz --enable-mutable-globals --enable-sign-ext --enable-bulk-memory --enable-multivalue "$RAW" -o ../genetic-pedigree.wasm
else
  cp "$RAW" ../genetic-pedigree.wasm
fi
ls -l ../genetic-pedigree.wasm
sha256sum ../genetic-pedigree.wasm
