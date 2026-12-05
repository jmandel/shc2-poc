#!/usr/bin/env bash
# Builds verify/ml-dsa-65.wasm (VERIFY-ABI v0.1: zero-import, zero-float #![no_std]).
set -euo pipefail
cd "$(dirname "$0")"
TC=${RUST_TOOLCHAIN_BIN:-$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
export PATH="$TC:$PATH" RUSTC="$TC/rustc"
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-/tmp/shc2-verify-target}
cargo build --release --target wasm32-unknown-unknown -j 2
cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/shc2_verify_ml_dsa_65.wasm" ../ml-dsa-65.wasm
ls -l ../ml-dsa-65.wasm
sha256sum ../ml-dsa-65.wasm
