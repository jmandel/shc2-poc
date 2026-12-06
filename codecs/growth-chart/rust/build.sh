#!/usr/bin/env bash
# Builds growth-chart.wasm (CODEC-ABI v0.2 zero-panic, zero-float, <= 256 pages / 16 MiB).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  -p growth_chart_wasm \
  --out growth_chart_wasm.wasm:../growth-chart.wasm
