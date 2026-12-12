#!/usr/bin/env bash
# Builds verify/ml-dsa-65-demo-signer.wasm (zero-import, zero-float #![no_std] ML-DSA-65 demo signer).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../tools/build-wasm.sh \
  --opt-level -Oz \
  --target-dir "${CARGO_TARGET_DIR:-$PWD/../../.scratch/verify-target}" \
  --out shc2_demo_signer_ml_dsa_65.wasm:../ml-dsa-65-demo-signer.wasm
