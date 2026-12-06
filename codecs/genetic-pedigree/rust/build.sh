#!/usr/bin/env bash
# Builds genetic-pedigree.wasm (CODEC-ABI v0.2: zero imports, zero floats, zero panics).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  -p genetic_pedigree_wasm \
  --out genetic_pedigree_wasm.wasm:../genetic-pedigree.wasm
