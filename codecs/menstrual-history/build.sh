#!/usr/bin/env bash
# Builds menstrual-history.wasm from decoder.c (freestanding, no imports).
# Features pinned to codec ABI v0.1: WebAssembly 1.0 (-mcpu=mvp) plus
# mutable-globals, sign-ext, bulk-memory, multivalue. No float use in source.
set -euo pipefail
cd "$(dirname "$0")"
clang --target=wasm32 -Oz -std=c11 -Wall -Wextra -Werror -Wdouble-promotion \
  -mcpu=mvp -mmutable-globals -msign-ext -mbulk-memory -mmultivalue \
  -nostdlib -ffreestanding -fno-builtin \
  -Wl,--no-entry -Wl,--strip-all -Wl,--export-memory \
  -Wl,-z,stack-size=16384 -Wl,--initial-memory=131072 -Wl,--max-memory=16777216 \
  -o menstrual-history.wasm decoder.c
ls -l menstrual-history.wasm
