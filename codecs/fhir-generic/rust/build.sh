#!/usr/bin/env bash
# Builds fhir-generic.wasm (CODEC-ABI v0.2, zero imports, zero floats, zero SIMD).
set -euo pipefail
cd "$(dirname "$0")"
if [[ -n "${RUST_TOOLCHAIN_BIN:-}" ]]; then
  export PATH="$RUST_TOOLCHAIN_BIN:$PATH" RUSTC="$RUST_TOOLCHAIN_BIN/rustc"
elif [[ -d "${HOME:-}/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin" ]]; then
  TC="$HOME/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin"
  export PATH="$TC:$PATH" RUSTC="$TC/rustc"
fi
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-/tmp/shc2-fhir-generic-target}"
REMAP_FLAGS=()
if [[ -n "${HOME:-}" ]]; then
  REMAP_FLAGS=(--config "target.wasm32-unknown-unknown.rustflags=['-C','target-cpu=mvp','-C','target-feature=+mutable-globals,+sign-ext,+bulk-memory,+multivalue,-nontrapping-fptoint,-reference-types,-simd128,-tail-call,-extended-const','-C','link-arg=--max-memory=33554432','-C','link-arg=-zstack-size=131072','-C','link-arg=--strip-all','--remap-path-prefix=${HOME}=/src']")
fi
cargo build --release --target wasm32-unknown-unknown -j 2 -p fhir_generic_wasm "${REMAP_FLAGS[@]}"
cp "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/fhir_generic_wasm.wasm" ../fhir-generic.wasm
ls -l ../fhir-generic.wasm
sha256sum ../fhir-generic.wasm
