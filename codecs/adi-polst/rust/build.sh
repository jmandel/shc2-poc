#!/usr/bin/env bash
# Builds pure-Rust adi-polst.wasm (CODEC-ABI v0.2: shc_decode + shc_encode + shc_info,
# zero imports, zero SIMD, host-policy bounded linear memory).
#
# v3 3-Hook Pocket Card over shc2-fhir-engine:
# Hook 1 (AdiInvariantHook + POLST Flat-Tuple Projection + Dual-Mode Closed/Open-World)
# Hook 2 (PACIO ADI / POLST Tier-3 TPK2 Domain Pack + adi-* extension URIs)
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  --opt-level -Os \
  -p adi_polst_wasm \
  --out adi_polst_wasm.wasm:../adi-polst.wasm
