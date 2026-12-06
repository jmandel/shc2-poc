#!/usr/bin/env bash
# Builds ips-full.wasm (CODEC-ABI v0.2, zero imports, zero floats, link-time zero-panic).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  --opt-level none \
  --target-dir "${CARGO_TARGET_DIR:-/tmp/shc2-ips-full-target}" \
  -p ips_full_wasm \
  --out ips_full_wasm.wasm:../ips-full.wasm
