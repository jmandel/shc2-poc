#!/usr/bin/env bash
# Builds pure-Rust insurance-card.wasm (CODEC-ABI v0.2: shc_decode + shc_encode + shc_info,
# zero imports, zero SIMD, host-policy bounded linear memory).
#
# v3 3-Hook Pocket Card over shc2-fhir-engine:
# Hook 1 (InsuranceInvariantHook + 4-Level Cost Tree Flat-Tuple Projection + Dual-Mode Closed/Open-World)
# Hook 2 (CARIN C4DIC Tier-3 TPK2 Domain Pack + C4DIC-*-extension URIs)
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  --opt-level -Os \
  -p insurance_card_wasm \
  --out insurance_card_wasm.wasm:../insurance-card.wasm
