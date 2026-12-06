#!/usr/bin/env bash
# Builds dental-chart.wasm (CODEC-ABI v0.2 feature set, zero-panic, zero-float, no_std).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  -p dental_chart_wasm \
  --out dental_chart_wasm.wasm:../dental-chart.wasm
