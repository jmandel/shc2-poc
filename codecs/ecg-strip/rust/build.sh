#!/usr/bin/env bash
# Builds pure-Rust ecg-strip.wasm (CODEC-ABI v0.2: shc_decode + shc_encode + shc_info,
# zero imports, zero SIMD, O(1) coalescing allocator).
#
# v3 3-Hook Pocket Card over shc2-fhir-engine:
# - Hook 1: EcgInvariantHook (dual-mode strict closed-profile + 100% open-world zero-coercion)
# - Hook 2: Tier-1 THO 7.5.0 + tiny ~35-code ECG MDC/LOINC/SNOMED local TPK2 pack
# - Hook 3: 15-LOC EinthovenLeadHook + Act6F-Rng
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  --opt-level -Os \
  -p ecg_strip_wasm \
  --out ecg_strip_wasm.wasm:../ecg-strip.wasm
