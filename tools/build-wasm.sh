#!/usr/bin/env bash
# Shared helper for deterministic, reproducible CODEC-ABI v0.2 / VERIFY-ABI v0.1 WASM builds.
#
# Determinism guarantees:
# - Resolves the Rust toolchain pinned in `rust-toolchain.toml` (honoring `RUST_TOOLCHAIN_BIN`,
#   `rustup`, or `~/.rustup/toolchains/<channel>-*` / `stable-*` with `wasm32-unknown-unknown`).
# - Enforces `--locked` against committed `Cargo.lock` files and disables incremental compilation
#   (`CARGO_INCREMENTAL=0`) with canonical locale/timezone (`LC_ALL=C`, `TZ=UTC`, `SOURCE_DATE_EPOCH=0`).
# - Appends canonical `--remap-path-prefix` flags via `--config` (preserving each crate's
#   `.cargo/config.toml` `[target.wasm32-unknown-unknown].rustflags`) ordered least-specific to
#   most-specific (rustc evaluates remaps in reverse order, last match wins):
#     * `$HOME` -> `/home-redacted`
#     * `$CARGO_TARGET_DIR` -> `/target`
#     * `$CARGO_HOME` -> `/cargo`, plus each `$CARGO_HOME/registry/src/<index>` -> `/cargo/registry/src`
#     * `$RUSTUP_HOME` -> `/rustup`
#     * `$(rustc --print sysroot)` -> `/rust-sysroot`
#     * `$(rustc --print sysroot)/lib/rustlib/src/rust` -> `/rustc/<commit-hash>`
#       (matches precompiled libcore/liballoc paths identically whether `rust-src` is installed or not!)
#     * `$REPO_ROOT` (and its realpath) -> `/repo`
#       (canonicalizes both local crate paths AND `../../../crates/*` shared workspace deps across
#       any checkout directory!)
# - Runs `wasm-opt` single-threaded (`BINARYEN_CORES=1`) with the exact CODEC-ABI / VERIFY-ABI
#   feature set and strips debug + producers sections (failing loudly if `wasm-opt` is missing
#   unless `--opt-level none` or `--allow-no-wasm-opt` is explicitly passed).
# - Normalizes output permissions with `chmod 644`.
#
# Usage:
#   # Default builds the codec and issuer modules. Use --prepare-only for issuer modules.
#   # Unified Merkle v1 WASMs (decoder-only + full encode+decode, + .wasm.br):
#   tools/build-wasm.sh [merkle|--merkle|--merkle-decode-only|--merkle-encode-only] \
#     [--out-dir DIR] [--opt-level -Oz|-Os|none] [--target-dir DIR] [--no-brotli] \
#     [--strict-toolchain] [--allow-no-wasm-opt]
#
#   # Legacy per-crate CODEC-ABI / VERIFY-ABI builds:
#   tools/build-wasm.sh [--opt-level -Oz|-Os|none] [--target-dir DIR] \
#     [--strict-toolchain] [--allow-no-wasm-opt] \
#     [-p PKG ...] --out <artifact_basename:output_path> [--out ...]
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT_REAL="$(cd "$SCRIPT_DIR/.." && pwd -P)"

OPT_LEVEL="-Oz"
TARGET_DIR="${CARGO_TARGET_DIR:-$REPO_ROOT/.scratch/wasm-target}"
STRICT_TOOLCHAIN=0
ALLOW_NO_WASM_OPT=0
MERKLE_MODE=""
MERKLE_OUT_DIR="$REPO_ROOT/web/generated/wasm"
EMIT_BROTLI=1
PACKAGES=()
OUTPUTS=()

while [ $# -gt 0 ]; do
  case "$1" in
    --prepare-only)
      MERKLE_MODE="prepare"
      shift
      ;;
    merkle|--merkle)
      MERKLE_MODE="both"
      shift
      ;;
    merkle-decode|--merkle-decode-only)
      MERKLE_MODE="decode"
      shift
      ;;
    merkle-encode|--merkle-encode-only)
      MERKLE_MODE="encode"
      shift
      ;;
    --out-dir)
      MERKLE_OUT_DIR="$2"
      shift 2
      ;;
    --no-brotli)
      EMIT_BROTLI=0
      shift
      ;;
    --opt-level)
      OPT_LEVEL="$2"
      shift 2
      ;;
    --target-dir)
      TARGET_DIR="$2"
      shift 2
      ;;
    --strict-toolchain)
      STRICT_TOOLCHAIN=1
      shift
      ;;
    --allow-no-wasm-opt)
      ALLOW_NO_WASM_OPT=1
      shift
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

# The default builds both codec variants and the optional issuer modules.
if [ -z "$MERKLE_MODE" ] && [ "${#OUTPUTS[@]}" -eq 0 ]; then
  if [ "${#PACKAGES[@]}" -gt 0 ]; then
    echo "error: at least one --out <artifact.wasm:dest.wasm> argument is required" >&2
    exit 2
  fi
  MERKLE_MODE="all"
fi

# Read pinned Rust channel from repo root rust-toolchain.toml (if present).
PINNED_CHANNEL=""
if [ -f "$REPO_ROOT/rust-toolchain.toml" ]; then
  PINNED_CHANNEL="$(sed -n 's/^[[:space:]]*channel[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$REPO_ROOT/rust-toolchain.toml" | head -n 1)"
fi

# Resolve Rust toolchain deterministically:
#   1. Explicit RUST_TOOLCHAIN_BIN override
#   2. rustup on PATH (which automatically honors rust-toolchain.toml)
#   3. Local ~/.rustup/toolchains/<pinned>-* or stable-* that has wasm32-unknown-unknown stdlib
#   4. System cargo/rustc on PATH
has_wasm_target() {
  local bin_dir="$1"
  [ -x "$bin_dir/rustc" ] || return 1
  local sr
  sr="$("$bin_dir/rustc" --print sysroot 2>/dev/null || true)"
  [ -n "$sr" ] && [ -d "$sr/lib/rustlib/wasm32-unknown-unknown" ]
}

RUSTUP_HOME_DIR="${RUSTUP_HOME:-${HOME:-}/.rustup}"

if [ -n "${RUST_TOOLCHAIN_BIN:-}" ] && [ -d "$RUST_TOOLCHAIN_BIN" ]; then
  export PATH="$RUST_TOOLCHAIN_BIN:$PATH"
  export RUSTC="$RUST_TOOLCHAIN_BIN/rustc"
elif ! command -v rustup >/dev/null 2>&1; then
  CHOSEN_TC=""
  if [ -n "$PINNED_CHANNEL" ] && [ -d "$RUSTUP_HOME_DIR/toolchains" ]; then
    for cand in "$RUSTUP_HOME_DIR/toolchains/${PINNED_CHANNEL}"-*/bin; do
      if has_wasm_target "$cand"; then
        CHOSEN_TC="$cand"
        break
      fi
    done
  fi
  if [ -z "$CHOSEN_TC" ] && [ -d "$RUSTUP_HOME_DIR/toolchains" ]; then
    for cand in "$RUSTUP_HOME_DIR/toolchains/stable"-*/bin; do
      if has_wasm_target "$cand"; then
        CHOSEN_TC="$cand"
        break
      fi
    done
  fi
  if [ -n "$CHOSEN_TC" ]; then
    export PATH="$CHOSEN_TC:$PATH"
    export RUSTC="$CHOSEN_TC/rustc"
  fi
fi

if [ -n "${HOME:-}" ] && [ -d "$HOME/.local/bin" ]; then
  export PATH="$PATH:$HOME/.local/bin"
fi

RUSTC_BIN="${RUSTC:-rustc}"
RUSTC_VV="$("$RUSTC_BIN" --version --verbose)"
RUSTC_RELEASE="$(printf '%s\n' "$RUSTC_VV" | awk '/^release:/ {print $2}')"
RUSTC_COMMIT="$(printf '%s\n' "$RUSTC_VV" | awk '/^commit-hash:/ {print $2}')"
RUSTC_SYSROOT="$("$RUSTC_BIN" --print sysroot)"

if [ -n "$PINNED_CHANNEL" ] && [ "$RUSTC_RELEASE" != "$PINNED_CHANNEL" ]; then
  if [ "$STRICT_TOOLCHAIN" -eq 1 ]; then
    echo "error: rustc version $RUSTC_RELEASE does not match rust-toolchain.toml channel $PINNED_CHANNEL" >&2
    exit 1
  else
    echo "warning: rustc version $RUSTC_RELEASE differs from rust-toolchain.toml ($PINNED_CHANNEL); output SHA-256 may differ" >&2
  fi
fi

if [ "$OPT_LEVEL" != "none" ] && ! command -v wasm-opt >/dev/null 2>&1; then
  if [ "$ALLOW_NO_WASM_OPT" -eq 1 ]; then
    echo "warning: wasm-opt not found; copying unoptimized WASM (--allow-no-wasm-opt)" >&2
  else
    echo "error: wasm-opt not found on PATH (required for reproducible $OPT_LEVEL builds; pass --allow-no-wasm-opt to override)" >&2
    exit 1
  fi
fi

PINNED_WASM_OPT=""
if [ -f "$REPO_ROOT/tools/assets-manifest.json" ]; then
  PINNED_WASM_OPT="$(sed -n 's/^[[:space:]]*"wasmOptVersion"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$REPO_ROOT/tools/assets-manifest.json" | head -n 1)"
fi
if [ "$OPT_LEVEL" != "none" ] && [ -n "$PINNED_WASM_OPT" ] && command -v wasm-opt >/dev/null 2>&1; then
  WASM_OPT_VER="$(wasm-opt --version 2>/dev/null | awk '{for (i=1;i<=NF;i++) if ($i ~ /^[0-9]+$/) {print $i; exit}}')"
  if [ -n "$WASM_OPT_VER" ] && [ "$WASM_OPT_VER" != "$PINNED_WASM_OPT" ]; then
    if [ "$STRICT_TOOLCHAIN" -eq 1 ]; then
      echo "error: wasm-opt version $WASM_OPT_VER does not match tools/assets-manifest.json wasmOptVersion $PINNED_WASM_OPT" >&2
      exit 1
    else
      echo "warning: wasm-opt version $WASM_OPT_VER differs from pinned version $PINNED_WASM_OPT; output SHA-256 may differ" >&2
    fi
  fi
fi

# Canonical deterministic build environment
export CARGO_TARGET_DIR="$TARGET_DIR"
export CARGO_INCREMENTAL=0
export LC_ALL=C
export TZ=UTC
export SOURCE_DATE_EPOCH=0
export BINARYEN_CORES=1
export SHC2_REPO_ROOT="$REPO_ROOT"
export SHC2_REPO_ROOT_REAL="$REPO_ROOT_REAL"
export RUSTC_WRAPPER="$SCRIPT_DIR/rustc-det-wrapper.sh"

# Build --remap-path-prefix entries from LEAST specific to MOST specific
# (rustc evaluates remap rules in reverse order; the last matching prefix wins).
REMAP_ENTRIES=()
add_remap() {
  local from="$1"
  local to="$2"
  [ -n "$from" ] || return 0
  # Escape backslashes and quotes for TOML string array syntax
  local esc_from="${from//\\/\\\\}"
  esc_from="${esc_from//\"/\\\"}"
  local esc_to="${to//\\/\\\\}"
  esc_to="${esc_to//\"/\\\"}"
  REMAP_ENTRIES+=("\"--remap-path-prefix=${esc_from}=${esc_to}\"")
}

if [ -n "${HOME:-}" ]; then
  add_remap "$HOME" "/home-redacted"
fi

add_remap "$CARGO_TARGET_DIR" "/target"

CARGO_HOME_DIR="${CARGO_HOME:-${HOME:-}/.cargo}"
if [ -n "$CARGO_HOME_DIR" ] && [ "$CARGO_HOME_DIR" != "/.cargo" ]; then
  add_remap "$CARGO_HOME_DIR" "/cargo"
  # Normalize registry index hash directories (e.g. index.crates.io-1949cf8c6b5b557f)
  # so builds do not depend on Cargo's registry URL hash or mirror path.
  if [ -d "$CARGO_HOME_DIR/registry/src" ]; then
    while IFS= read -r idx_dir; do
      [ -n "$idx_dir" ] && add_remap "$idx_dir" "/cargo/registry/src"
    done < <(find "$CARGO_HOME_DIR/registry/src" -mindepth 1 -maxdepth 1 -type d | LC_ALL=C sort)
  fi
fi

if [ -n "$RUSTUP_HOME_DIR" ] && [ "$RUSTUP_HOME_DIR" != "/.rustup" ]; then
  add_remap "$RUSTUP_HOME_DIR" "/rustup"
fi

if [ -n "$RUSTC_SYSROOT" ]; then
  add_remap "$RUSTC_SYSROOT" "/rust-sysroot"
  # Map rust-src stdlib sources to the exact same /rustc/<commit-hash> prefix baked into
  # precompiled libcore/liballoc, ensuring bit-for-bit parity whether rust-src is installed or not.
  if [ -n "$RUSTC_COMMIT" ]; then
    add_remap "$RUSTC_SYSROOT/lib/rustlib/src/rust" "/rustc/$RUSTC_COMMIT"
  else
    add_remap "$RUSTC_SYSROOT/lib/rustlib/src/rust" "/rustlib"
  fi
fi

# Remap repository root (both logical and physical paths) to /repo so both the crate under
# $(pwd) AND shared workspace crates (../../../crates/*) canonicalize identically regardless
# of checkout directory!
add_remap "$REPO_ROOT" "/repo"
if [ "$REPO_ROOT_REAL" != "$REPO_ROOT" ]; then
  add_remap "$REPO_ROOT_REAL" "/repo"
fi

REMAP_ARRAY="$(IFS=,; echo "[${REMAP_ENTRIES[*]}]")"

optimize_wasm() {
  local raw="$1"
  local dest="$2"
  local enable_nontrap="${3:-0}"
  mkdir -p "$(dirname "$dest")"
  if [ "$OPT_LEVEL" != "none" ] && command -v wasm-opt >/dev/null 2>&1; then
    local extra_flags=(--disable-nontrapping-float-to-int)
    if [ "$enable_nontrap" -eq 1 ]; then
      extra_flags=(--enable-nontrapping-float-to-int)
    fi
    wasm-opt "$OPT_LEVEL" \
      --enable-mutable-globals \
      --enable-sign-ext \
      --enable-bulk-memory \
      --enable-multivalue \
      --disable-simd \
      --disable-threads \
      --disable-reference-types \
      "${extra_flags[@]}" \
      --disable-tail-call \
      --disable-extended-const \
      --strip-debug \
      --strip-producers \
      "$raw" -o "$dest"
  else
    cp "$raw" "$dest"
  fi
  chmod 644 "$dest"
}

emit_brotli() {
  local src="$1"
  local dst="${src}.br"
  if [ "$EMIT_BROTLI" -ne 1 ]; then
    return 0
  fi
  if command -v brotli >/dev/null 2>&1; then
    brotli -q 11 -f -k -n -o "$dst" "$src"
    chmod 644 "$dst"
    OUT_FILES+=("$dst")
  else
    echo "warning: brotli CLI not found on PATH; skipping ${dst}" >&2
  fi
}

OUT_FILES=()

if [ -n "$MERKLE_MODE" ]; then
  MERKLE_MANIFEST="$REPO_ROOT/crates/shc2-merkle/Cargo.toml"
  LOCK_ARGS=()
  if [ -f "$REPO_ROOT/crates/shc2-merkle/Cargo.lock" ]; then
    LOCK_ARGS=(--locked)
  fi
  mkdir -p "$MERKLE_OUT_DIR"

  build_merkle_variant() {
    local variant="$1"
    local features="$2"
    local out_name="$3"
    local variant_target_dir="$TARGET_DIR/merkle-$variant"
    echo "==> Building $out_name (features: $features)" >&2
    CARGO_TARGET_DIR="$variant_target_dir" cargo build "${LOCK_ARGS[@]}" --release \
      --manifest-path "$MERKLE_MANIFEST" \
      --target wasm32-unknown-unknown -j 2 \
      --no-default-features --features "$features" \
      --config "target.wasm32-unknown-unknown.rustflags=${REMAP_ARRAY}"
    local raw="$variant_target_dir/wasm32-unknown-unknown/release/shc2_merkle.wasm"
    local dest="$MERKLE_OUT_DIR/$out_name"
    optimize_wasm "$raw" "$dest" 1
    OUT_FILES+=("$dest")
    emit_brotli "$dest"
  }

  if [ "$MERKLE_MODE" = "all" ] || [ "$MERKLE_MODE" = "both" ] || [ "$MERKLE_MODE" = "decode" ]; then
    build_merkle_variant "decode" "wasm" "shc2-merkle-decode.wasm"
  fi
  if [ "$MERKLE_MODE" = "all" ] || [ "$MERKLE_MODE" = "both" ] || [ "$MERKLE_MODE" = "encode" ]; then
    build_merkle_variant "encode" "wasm,encode" "shc2-merkle-encode.wasm"
  fi
  if [ "$MERKLE_MODE" = "all" ] || [ "$MERKLE_MODE" = "prepare" ]; then
    PREP_FLAGS="$(IFS=,; echo "[${REMAP_ENTRIES[*]},\"-Clink-arg=--max-memory=268435456\"]")"
    for feature in cycle cgm ecg ips growth generic bp eye; do
      CARGO_TARGET_DIR="$TARGET_DIR/prepare" cargo build --locked --release \
        --manifest-path "$REPO_ROOT/crates/shc2-prepare/Cargo.toml" \
        --target wasm32-unknown-unknown --no-default-features --features "$feature" \
        --config "target.wasm32-unknown-unknown.rustflags=${PREP_FLAGS}"
      dest="$MERKLE_OUT_DIR/prepare/$feature.wasm"
      optimize_wasm "$TARGET_DIR/prepare/wasm32-unknown-unknown/release/shc2_prepare.wasm" "$dest" 1
      OUT_FILES+=("$dest")
    done
  fi
else
  cargo build --locked --release --target wasm32-unknown-unknown -j 2 \
    "${PACKAGES[@]}" \
    --config "target.wasm32-unknown-unknown.rustflags=${REMAP_ARRAY}"

  for spec in "${OUTPUTS[@]}"; do
    artifact="${spec%%:*}"
    dest="${spec#*:}"
    raw="$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/$artifact"
    optimize_wasm "$raw" "$dest" 0
    OUT_FILES+=("$dest")
  done
fi

ls -l "${OUT_FILES[@]}"
sha256sum "${OUT_FILES[@]}"
