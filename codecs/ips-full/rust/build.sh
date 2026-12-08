#!/usr/bin/env bash
# Builds pure-Rust ips-full.wasm (CODEC-ABI v0.2: shc_decode + shc_encode + shc_info,
# zero imports, zero SIMD, host-policy bounded linear memory).
#
# v3 3-Hook IPS Pocket Card over `shc2-fhir-engine`:
#   - Hook 1 (`IpsInvariantHook`): Pure JSON-value exact-match strip/hydrate + dual-mode closed/open-world
#   - Hook 2 (`IpsTerminologyHook`): Tier-2 TPK2 packs (Open-Clinical + Drug-Standards + SNOMED-Full)
#     + IPS-Absent local TPK2 pack + Tier-1 THO 7.5.0
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  --opt-level -Os \
  -p ips_full_wasm \
  --out ips_full_wasm.wasm:../ips-full.wasm
