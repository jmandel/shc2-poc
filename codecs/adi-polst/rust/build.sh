#!/usr/bin/env bash
# Builds adi-polst.wasm (CODEC-ABI v0.2, zero-panic, zero-float, zero-import, max 256 pages).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  -p adi_polst_wasm \
  --out adi_polst_wasm.wasm:../adi-polst.wasm
