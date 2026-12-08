#!/usr/bin/env bash
# Builds pure-Rust fhir-generic.wasm (CODEC-ABI v0.2: shc_decode + shc_encode + shc_info,
# zero imports, zero SIMD, host-policy bounded linear memory).
#
# v3 Strictly Tier-1 Pure-Spec Generic Core (shc2-fhir-engine):
# Official HL7 R4/R5 Schema + HL7 Core/THO 7.5.0 + SpecDict-2M + Hybrid-B + Nested Backbone + Act6F-Rng + Brotli-11 / LZMA1(lc=0).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  --opt-level -Os \
  -p fhir_generic_wasm \
  --out fhir_generic_wasm.wasm:../fhir-generic.wasm
