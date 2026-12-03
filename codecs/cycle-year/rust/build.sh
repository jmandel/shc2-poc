#!/usr/bin/env bash
# Builds cycle-year.wasm and cycle-year-tools.wasm (codec ABI v0.1 feature set).
# Toolchain: rustup "stable" (needs the wasm32-unknown-unknown std). Build output
# goes to $CARGO_TARGET_DIR (default: ../../../../../.agent-scratch/cycle-year-rust/target).
set -euo pipefail
cd "$(dirname "$0")"
TC=${RUST_TOOLCHAIN_BIN:-$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}
export PATH="$TC:$PATH" RUSTC="$TC/rustc"
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-$HOME/hobby/.agent-scratch/cycle-year-rust/target}
cargo build --release --target wasm32-unknown-unknown -j 2 -p cycle_year -p cycle_year_tools
cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/cycle_year.wasm" ../cycle-year.wasm
cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/cycle_year_tools.wasm" ../cycle-year-tools.wasm
ls -l ../cycle-year.wasm ../cycle-year-tools.wasm
sha256sum ../cycle-year.wasm ../cycle-year-tools.wasm
