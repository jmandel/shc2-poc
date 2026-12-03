#!/usr/bin/env bash
# Builds fhir-deflate.wasm (and, for the tests, inflate-raw.wasm) from codec.c.
# Freestanding, no imports; WebAssembly 1.0 only (-mcpu=mvp, no extra features).
set -euo pipefail
cd "$(dirname "$0")"
FLAGS=(--target=wasm32 -mcpu=mvp -Oz -std=c11 -Wall -Wextra -Werror
  -nostdlib -ffreestanding -fno-builtin
  -Wl,--no-entry -Wl,--strip-all -Wl,--export-memory
  -Wl,-z,stack-size=16384 -Wl,--initial-memory=131072 -Wl,--max-memory=5242880)
clang "${FLAGS[@]}" -o fhir-deflate.wasm codec.c
clang "${FLAGS[@]}" -DRAW_TEST -Wl,--initial-memory=393216 -o inflate-raw.wasm codec.c
ls -l fhir-deflate.wasm inflate-raw.wasm
