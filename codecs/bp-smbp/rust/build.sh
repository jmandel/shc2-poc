#!/usr/bin/env bash
# Builds bp-smbp.wasm (CODEC-ABI v0.2 zero-panic, zero-float, zero-import feature set).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  -p bp_smbp_wasm \
  --out bp_smbp_wasm.wasm:../bp-smbp.wasm
