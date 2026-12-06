#!/usr/bin/env bash
# Builds insurance-card.wasm (CODEC-ABI v0.2 feature set, zero-panic, zero-float, zero-import).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  -p insurance_card_wasm \
  --out insurance_card_wasm.wasm:../insurance-card.wasm
