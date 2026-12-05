#!/usr/bin/env bash
# Builds vision-rx.wasm (codec ABI v0.1 feature set, zero-panic, zero-float, zero-import).
# Toolchain: rustup "stable" (needs the wasm32-unknown-unknown target). Build output
# goes to $CARGO_TARGET_DIR (default: ./target, which is git-ignored).
set -euo pipefail
cd "$(dirname "$0")"
TC=${RUST_TOOLCHAIN_BIN:-$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
export PATH="$TC:$PATH" RUSTC="$TC/rustc"
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$(pwd)/target}
cargo build --release --target wasm32-unknown-unknown -j 2 -p vision_rx_wasm
cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/vision_rx_wasm.wasm" ../vision-rx.wasm
ls -l ../vision-rx.wasm
sha256sum ../vision-rx.wasm
