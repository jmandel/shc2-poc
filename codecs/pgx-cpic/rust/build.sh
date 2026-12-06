#!/usr/bin/env bash
# Builds pgx-cpic.wasm (CODEC-ABI v0.2 feature set: zero imports, zero floats, zero panics).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  -p pgx_cpic_wasm \
  --out pgx_cpic_wasm.wasm:../pgx-cpic.wasm
