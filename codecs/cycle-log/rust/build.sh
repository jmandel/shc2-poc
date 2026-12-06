#!/usr/bin/env bash
# Builds cycle-log.wasm and cycle-log-tools.wasm (CODEC-ABI v0.2 feature set).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  --opt-level none \
  -p cycle_log_v2 \
  -p cycle_log_v2_tools \
  --out cycle_log_v2.wasm:../cycle-log.wasm \
  --out cycle_log_v2_tools.wasm:../cycle-log-tools.wasm
