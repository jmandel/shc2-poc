#!/usr/bin/env bash
# Builds verify/ml-dsa-65-demo-signer.wasm (zero-import, zero-float #![no_std] ML-DSA-65 demo signer).
set -euo pipefail
cd "$(dirname "$0")"
TC=${RUST_TOOLCHAIN_BIN:-$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
export PATH="$TC:$HOME/.local/bin:$PATH" RUSTC="$TC/rustc"
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-/tmp/shc2-demo-signer-target}
cargo build --release --target wasm32-unknown-unknown -j 2
RAW="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/shc2_demo_signer_ml_dsa_65.wasm"
OUT="../ml-dsa-65-demo-signer.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
  wasm-opt -Oz \
    --enable-mutable-globals \
    --enable-sign-ext \
    --enable-bulk-memory \
    --enable-multivalue \
    --disable-simd \
    --disable-threads \
    --disable-reference-types \
    --disable-nontrapping-float-to-int \
    --disable-tail-call \
    --disable-extended-const \
    --strip-debug --strip-producers \
    "$RAW" -o "$OUT"
else
  cp "$RAW" "$OUT"
fi
ls -l "$OUT"
sha256sum "$OUT"
