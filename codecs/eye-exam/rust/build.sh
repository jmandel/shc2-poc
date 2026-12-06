#!/usr/bin/env bash
# Builds eye-exam.wasm (CODEC-ABI v0.2 feature set, zero-panic, zero-float, zero-import).
set -euo pipefail
cd "$(dirname "$0")"
exec ../../../tools/build-wasm.sh \
  -p eye_exam_wasm \
  --out eye_exam_wasm.wasm:../eye-exam.wasm
