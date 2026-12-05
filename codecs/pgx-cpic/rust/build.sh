#!/usr/bin/env bash
# Builds pgx-cpic.wasm (codec ABI v0.1 feature set: zero imports, zero floats, zero panics).
# Toolchain: rustup "stable" (with wasm32-unknown-unknown target).
# Build output goes to $CARGO_TARGET_DIR (default: ./target, which is git-ignored).
set -euo pipefail
cd "$(dirname "$0")"
TC=${RUST_TOOLCHAIN_BIN:-$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
export PATH="$TC:$PATH" RUSTC="$TC/rustc"
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$(pwd)/target}
cargo build --release --target wasm32-unknown-unknown -j 2 -p pgx_cpic_wasm
RAW="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/pgx_cpic_wasm.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz --enable-mutable-globals --enable-sign-ext --enable-bulk-memory --enable-multivalue "$RAW" -o ../pgx-cpic.wasm
else
  cp "$RAW" ../pgx-cpic.wasm
fi
ls -l ../pgx-cpic.wasm
sha256sum ../pgx-cpic.wasm
