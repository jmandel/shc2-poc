#!/usr/bin/env bash
# Builds cied-implant.wasm (CODEC-ABI v0.2 feature set, zero-panic, zero-float, zero-import).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  -p cied_implant_wasm \
  --out cied_implant_wasm.wasm:../cied-implant.wasm
