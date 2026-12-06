#!/usr/bin/env bash
# Builds cgm-agp.wasm (CODEC-ABI v0.2 zero-panic, zero-float, zero-import feature set).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  -p cgm_agp_wasm \
  --out cgm_agp_wasm.wasm:../cgm-agp.wasm
