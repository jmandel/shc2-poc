#!/usr/bin/env bash
# Builds ips-full.wasm (CODEC-ABI v0.2, zero imports, zero floats, link-time zero-panic).
set -euo pipefail
cd "$(dirname "$0")"
TC=${RUST_TOOLCHAIN_BIN:-$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
export PATH="$TC:$PATH" RUSTC="$TC/rustc"
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-/tmp/shc2-ips-full-target}
cargo build --release --target wasm32-unknown-unknown -j 2 -p ips_full_wasm
cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/ips_full_wasm.wasm" ../ips-full.wasm
ls -l ../ips-full.wasm
sha256sum ../ips-full.wasm
