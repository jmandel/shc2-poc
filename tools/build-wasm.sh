#!/usr/bin/env bash
# Shared helper for reproducible CODEC-ABI v0.2 / VERIFY-ABI v0.1 WASM builds.
#
# - Guards the local x86_64 Linux rustup toolchain path with `[ -d "$TC" ]` so
#   macOS, ARM64, and CI environments with `cargo`/`rustc` on PATH work seamlessly.
# - Appends `--remap-path-prefix` flags via `--config` (preserving each crate's
#   `.cargo/config.toml` `[target.wasm32-unknown-unknown].rustflags` such as
#   `--max-memory` and `-zstack-size`) so zero host paths (`/home/...`, `/Users/...`)
#   leak into `.wasm` binaries.
# - Runs `wasm-opt` with the exact CODEC-ABI / VERIFY-ABI feature set and strips
#   debug/producers sections (unless `--opt-level none` is requested).
# - Normalizes output permissions with `chmod 644`.
#
# Usage:
#   tools/build-wasm.sh [--opt-level -Oz|-Os|none] [--target-dir DIR] \
#     [-p PKG ...] --out <artifact_basename:output_path> [--out ...]
set -euo pipefail

OPT_LEVEL="-Oz"
TARGET_DIR="${CARGO_TARGET_DIR:-$(pwd)/target}"
PACKAGES=()
OUTPUTS=()

while [ $# -gt 0 ]; do
  case "$1" in
    --opt-level)
      OPT_LEVEL="$2"
      shift 2
      ;;
    --target-dir)
      TARGET_DIR="$2"
      shift 2
      ;;
    -p|--package)
      PACKAGES+=(-p "$2")
      shift 2
      ;;
    --out)
      OUTPUTS+=("$2")
      shift 2
      ;;
    *)
      echo "error: unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

if [ "${#OUTPUTS[@]}" -eq 0 ]; then
  echo "error: at least one --out <artifact.wasm:dest.wasm> argument is required" >&2
  exit 2
fi

TC="${RUST_TOOLCHAIN_BIN:-${HOME:-}/.rustup/toolchains/stable-x86_64-unknown-linux-gnu/bin}"
if [ -d "$TC" ]; then
  export PATH="$TC:$PATH"
  export RUSTC="$TC/rustc"
fi
if [ -n "${HOME:-}" ] && [ -d "$HOME/.local/bin" ]; then
  export PATH="$PATH:$HOME/.local/bin"
fi

export CARGO_TARGET_DIR="$TARGET_DIR"

REMAP_ENTRIES=()
if [ -n "${HOME:-}" ]; then
  REMAP_ENTRIES+=("\"--remap-path-prefix=${HOME}=/src\"")
fi
CARGO_HOME_DIR="${CARGO_HOME:-${HOME:-}/.cargo}"
if [ -n "$CARGO_HOME_DIR" ] && [ "$CARGO_HOME_DIR" != "/.cargo" ]; then
  REMAP_ENTRIES+=("\"--remap-path-prefix=${CARGO_HOME_DIR}=/cargo\"")
fi
RUSTUP_HOME_DIR="${RUSTUP_HOME:-${HOME:-}/.rustup}"
if [ -n "$RUSTUP_HOME_DIR" ] && [ "$RUSTUP_HOME_DIR" != "/.rustup" ]; then
  REMAP_ENTRIES+=("\"--remap-path-prefix=${RUSTUP_HOME_DIR}=/rustup\"")
fi
REMAP_ENTRIES+=("\"--remap-path-prefix=$(pwd)=/work\"")

REMAP_ARRAY="$(IFS=,; echo "[${REMAP_ENTRIES[*]}]")"

cargo build --release --target wasm32-unknown-unknown -j 2 \
  "${PACKAGES[@]}" \
  --config "target.wasm32-unknown-unknown.rustflags=${REMAP_ARRAY}"

OUT_FILES=()
for spec in "${OUTPUTS[@]}"; do
  artifact="${spec%%:*}"
  dest="${spec#*:}"
  raw="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/$artifact"
  if [ "$OPT_LEVEL" != "none" ] && command -v wasm-opt >/dev/null 2>&1; then
    wasm-opt "$OPT_LEVEL" \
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
      --strip-debug \
      --strip-producers \
      "$raw" -o "$dest"
  else
    cp "$raw" "$dest"
  fi
  chmod 644 "$dest"
  OUT_FILES+=("$dest")
done

ls -l "${OUT_FILES[@]}"
sha256sum "${OUT_FILES[@]}"
