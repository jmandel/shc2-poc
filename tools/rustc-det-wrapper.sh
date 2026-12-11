#!/usr/bin/env bash
# Deterministic RUSTC_WRAPPER for SHC2 WASM builds.
#
# Cargo hashes the absolute filesystem path of local `path = "..."` dependencies
# into `-C metadata=<hash>` (rust-lang/cargo#11552). Even with `--remap-path-prefix`,
# a path-dependent `-C metadata` changes Rust's StableCrateId, which changes mangled
# symbol hashes and causes LLVM/LLD to reorder functions across checkout directories!
#
# This wrapper leaves `-C extra-filename` untouched (so Cargo's artifact naming and
# `--extern` paths work normally) and leaves registry crates untouched (their Cargo
# metadata hashes are already path-independent), while canonicalizing `-C metadata=...`
# for in-repo local crates to a path-independent value derived solely from `--crate-name`.
set -euo pipefail

RUSTC_REAL="$1"
shift

REPO_ROOT="${SHC2_REPO_ROOT:-}"
REPO_ROOT_REAL="${SHC2_REPO_ROOT_REAL:-$REPO_ROOT}"

CRATE_NAME=""
IS_LOCAL=0
REG_IDX_DIR=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "--crate-name" ]; then
    CRATE_NAME="$arg"
  fi
  case "$arg" in
    *.rs)
      case "$arg" in
        */registry/src/*/*)
          # Canonicalize Cargo registry index hash dir even on a cold runner where
          # $CARGO_HOME/registry/src did not exist before `cargo build` started.
          prefix="${arg%%/registry/src/*}"
          after="${arg#*/registry/src/}"
          idx="${after%%/*}"
          if [ -n "$idx" ]; then
            REG_IDX_DIR="${prefix}/registry/src/${idx}"
          fi
          ;;
        /*)
          if [ -n "$REPO_ROOT" ] && [[ "$arg" == "$REPO_ROOT"/* ]]; then
            IS_LOCAL=1
          elif [ -n "$REPO_ROOT_REAL" ] && [[ "$arg" == "$REPO_ROOT_REAL"/* ]]; then
            IS_LOCAL=1
          fi
          ;;
        *)
          # Relative crate root path (e.g. src/lib.rs, core/src/lib.rs) is always in-repo
          IS_LOCAL=1
          ;;
      esac
      ;;
  esac
  prev="$arg"
done

EXTRA_REMAP=()
if [ -n "$REG_IDX_DIR" ]; then
  EXTRA_REMAP=("--remap-path-prefix=${REG_IDX_DIR}=/cargo/registry/src")
fi

if [ "$IS_LOCAL" -eq 1 ] && [ -n "$CRATE_NAME" ]; then
  NEW_ARGS=()
  prev=""
  for arg in "$@"; do
    if [ "$prev" = "-C" ] && [[ "$arg" == metadata=* ]]; then
      NEW_ARGS+=("metadata=shc2-det-${CRATE_NAME}")
    elif [[ "$arg" == -Cmetadata=* ]]; then
      NEW_ARGS+=("-Cmetadata=shc2-det-${CRATE_NAME}")
    else
      NEW_ARGS+=("$arg")
    fi
    prev="$arg"
  done
  exec "$RUSTC_REAL" "${NEW_ARGS[@]}" "${EXTRA_REMAP[@]}"
else
  exec "$RUSTC_REAL" "$@" "${EXTRA_REMAP[@]}"
fi
