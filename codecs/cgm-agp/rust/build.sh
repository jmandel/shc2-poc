#!/usr/bin/env bash
# Builds pure-Rust cgm-agp.wasm (CODEC-ABI v0.2: shc_decode + shc_encode + shc_info,
# zero imports, zero SIMD, host-policy bounded linear memory).
#
# v3 3-Hook Pocket Card over shc2-fhir-engine:
# - Hook 1: CgmInvariantHook (dual-mode strict closed-profile + 100% open-world zero-coercion)
# - Hook 2: Tier-1 THO 7.5.0 + tiny CGM LOINC/UCUM local TPK2 pack
# - Hook 3: Generic damped-d2 + stride-RLE + step-anchor + Act6F-Rng
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  --opt-level -Os \
  -p cgm_agp_wasm \
  --out cgm_agp_wasm.wasm:../cgm-agp.wasm
