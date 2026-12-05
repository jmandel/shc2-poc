#!/usr/bin/env bash
# Builds cycle-log.wasm and cycle-log-tools.wasm (codec ABI v0.2 feature set).
# Toolchain: rustup "stable" (needs the wasm32-unknown-unknown std). Build output
# goes to $CARGO_TARGET_DIR (default: ./target, which is git-ignored).
set -euo pipefail
cd "$(dirname "$0")"
TC=${RUST_TOOLCHAIN_BIN:-$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
export PATH="$TC:$PATH" RUSTC="$TC/rustc"
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$(pwd)/target}
cargo build --release --target wasm32-unknown-unknown -j 2 -p cycle_log_v2 -p cycle_log_v2_tools
cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/cycle_log_v2.wasm" ../cycle-log.wasm
cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/cycle_log_v2_tools.wasm" ../cycle-log-tools.wasm
ls -l ../cycle-log.wasm ../cycle-log-tools.wasm
sha256sum ../cycle-log.wasm ../cycle-log-tools.wasm
