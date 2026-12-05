#!/usr/bin/env bash
# Builds eye-exam.wasm (CODEC-ABI v0.2 feature set, zero-panic, zero-float, zero-import).
# Toolchain: rustup "stable" (needs the wasm32-unknown-unknown target). Build output
# goes to $CARGO_TARGET_DIR (default: ./target, which is git-ignored).
set -euo pipefail
cd "$(dirname "$0")"
TC=${RUST_TOOLCHAIN_BIN:-$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
export PATH="$TC:$PATH" RUSTC="$TC/rustc"
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$(pwd)/target}
cargo build --release --target wasm32-unknown-unknown -j 2 -p eye_exam_wasm
RAW="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/eye_exam_wasm.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz --enable-mutable-globals --enable-sign-ext --enable-bulk-memory --enable-multivalue "$RAW" -o ../eye-exam.wasm
else
  cp "$RAW" ../eye-exam.wasm
fi
ls -l ../eye-exam.wasm
sha256sum ../eye-exam.wasm
