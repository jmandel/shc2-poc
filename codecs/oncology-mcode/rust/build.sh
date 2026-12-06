#!/usr/bin/env bash
# Builds oncology-mcode.wasm (CODEC-ABI v0.2: zero imports, zero floats, zero panics).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  -p oncology_mcode_wasm \
  --out oncology_mcode_wasm.wasm:../oncology-mcode.wasm
