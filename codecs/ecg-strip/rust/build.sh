#!/usr/bin/env bash
# Builds ecg-strip.wasm (CODEC-ABI v0.2 deterministic, zero-import, zero-panic).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  -p ecg_strip_wasm \
  --out ecg_strip_wasm.wasm:../ecg-strip.wasm
