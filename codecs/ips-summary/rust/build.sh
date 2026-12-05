#!/usr/bin/env bash
# Builds ips-summary.wasm (codec ABI v0.1 feature set, zero imports, zero panics).
# Toolchain: rustup "stable" (needs wasm32-unknown-unknown target).
# Build output goes to $CARGO_TARGET_DIR (default: ./target, which is git-ignored).
set -euo pipefail
cd "$(dirname "$0")"
TC=${RUST_TOOLCHAIN_BIN:-$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
export PATH="$TC:$PATH" RUSTC="$TC/rustc"
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$(pwd)/target}
cargo build --release --target wasm32-unknown-unknown -j 2 -p ips_summary_wasm
cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/ips_summary_wasm.wasm" ../ips-summary.wasm
ls -l ../ips-summary.wasm
sha256sum ../ips-summary.wasm
