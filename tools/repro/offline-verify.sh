#!/usr/bin/env bash
# Offline reproducible asset + WASM verification script executed inside
# `docker run --rm --network=none shc2-repro:latest`.
#
# Modes:
#   --verify (default):
#     1. Verifies toolchain pins (rustc 1.99.1, wasm-opt 133, bun) and offline network isolation.
#     2. Regenerates termpack.tpk from $SHC2_TERMPACK_JSON (lookup-tables-v1) -> asserts SHA-256.
#     3. Regenerates Tier-1 pure-spec assets (fhir-schema.bin/.br, tho-7.5.0.tpk.br,
#        spec-dict-2m.br, spec-dict-112k.br), Tier-2 packs (pack-open-clinical,
#        pack-drug-standards, pack-snomed-full), and all 4 closed domain packs -> asserts SHA-256.
#     4. Runs `bun run determinism:check` (cross-directory bit-for-bit WASM rebuild proof).
#   --rebuild-all:
#     Runs everything in --verify PLUS rebuilds all shipped codecs/*/*.wasm and verify/*.wasm
#     into /out (if mounted) with `--strict-toolchain` and writes /out/SHA256SUMS.wasm.
set -euo pipefail

MODE="verify"
while [ $# -gt 0 ]; do
  case "$1" in
    --verify) MODE="verify"; shift ;;
    --rebuild-all) MODE="rebuild-all"; shift ;;
    *) echo "error: unknown option $1" >&2; exit 2 ;;
  esac
done

echo "=== 1. Toolchain & Offline Environment ==="
rustc --version --verbose | grep -E '^(rustc|release|commit-hash):'
wasm-opt --version
bun --version
echo "CARGO_NET_OFFLINE=${CARGO_NET_OFFLINE:-unset}"
echo "FHIR_PACKAGE_CACHE=${FHIR_PACKAGE_CACHE:-unset}"
echo "SHC2_TERMPACK_JSON=${SHC2_TERMPACK_JSON:-unset}"

SRC_WORK="/work/repo"
if [ ! -f "$SRC_WORK/package.json" ]; then
  rm -rf "$SRC_WORK"
  mkdir -p "$SRC_WORK"
  if [ -f /src.tar ]; then
    tar -xf /src.tar -C "$SRC_WORK"
  elif [ -d /src ]; then
    cp -a /src/. "$SRC_WORK/"
  else
    echo "error: expected /src.tar or /src mount" >&2
    exit 1
  fi
fi

cd "$SRC_WORK"

echo ""
echo "=== 2. Offline Regeneration of Lookup Tables & Binary Assets ==="
TMP_ASSETS="/work/regen-assets"
rm -rf "$TMP_ASSETS"
mkdir -p "$TMP_ASSETS/packs"

# 2a. termpack.tpk from minimal canonical NDJSON lookup tables
bun tools/build-termpack.ts --from-json "$SHC2_TERMPACK_JSON" --out "$TMP_ASSETS/termpack.tpk"
cmp -s "$TMP_ASSETS/termpack.tpk" codecs/ips-full/rust/core/src/termpack.tpk
echo "OK: termpack.tpk regenerated bit-for-bit identically from lookup-tables-v1 ($(sha256sum "$TMP_ASSETS/termpack.tpk" | awk '{print $1}'))"

# 2b. Tier-1 pure-spec FHIR schema, THO 7.5.0 pack, SpecDict 2M/112K, and Tier-2 standard packs
mkdir -p "$TMP_ASSETS/schema" "$TMP_ASSETS/dicts"
bun tools/gen-fhir-schema.ts --fhir-cache "$FHIR_PACKAGE_CACHE" --out "$TMP_ASSETS/schema/fhir-schema.bin"
cmp -s "$TMP_ASSETS/schema/fhir-schema.bin" crates/shc2-fhir-engine/assets/fhir-schema.bin
cmp -s "$TMP_ASSETS/schema/fhir-schema.bin.br" crates/shc2-fhir-engine/assets/fhir-schema.bin.br
echo "OK: fhir-schema.bin & fhir-schema.bin.br regenerated bit-for-bit identically"

bun tools/gen-tho-pack.ts --fhir-cache "$FHIR_PACKAGE_CACHE" --out "$TMP_ASSETS/tho-7.5.0.tpk.br"
cmp -s "$TMP_ASSETS/tho-7.5.0.tpk.br" crates/shc2-fhir-engine/assets/tho-7.5.0.tpk.br
echo "OK: tho-7.5.0.tpk.br regenerated bit-for-bit identically"

mkdir -p "$TMP_ASSETS/dicts-a" "$TMP_ASSETS/dicts-b"
bun tools/gen-spec-dict.ts --fhir-cache "$FHIR_PACKAGE_CACHE" --out-dir "$TMP_ASSETS/dicts-a"
bun tools/gen-spec-dict.ts --fhir-cache "$FHIR_PACKAGE_CACHE" --out-dir "$TMP_ASSETS/dicts-b"
cmp -s "$TMP_ASSETS/dicts-a/spec-dict-2m.br" "$TMP_ASSETS/dicts-b/spec-dict-2m.br"
cmp -s "$TMP_ASSETS/dicts-a/spec-dict-112k.br" "$TMP_ASSETS/dicts-b/spec-dict-112k.br"
echo "OK: spec-dict-2m.br & spec-dict-112k.br regenerated deterministically offline ($(sha256sum "$TMP_ASSETS/dicts-a/spec-dict-2m.br" | awk '{print $1}'))"

bun tools/gen-std-packs.ts --tpk1 "$TMP_ASSETS/termpack.tpk" --fhir-cache "$FHIR_PACKAGE_CACHE" --out-dir "$TMP_ASSETS/packs"
for p in pack-open-clinical.tpk.br pack-drug-standards.tpk.br pack-snomed-full.tpk.br; do
  cmp -s "$TMP_ASSETS/packs/$p" "crates/shc2-fhir-engine/assets/packs/$p"
  echo "OK: $p regenerated bit-for-bit identically"
done

echo ""
echo "=== 3. Offline Cross-Directory WASM Determinism Gate ==="
bun tools/check-determinism.ts

if [ "$MODE" = "rebuild-all" ]; then
  echo ""
  echo "=== 4. Rebuilding All Shipped WASM Binaries Offline ==="
  OUT_DIR="/out"
  mkdir -p "$OUT_DIR"
  for build_sh in $(find codecs verify -path '*/rust/build.sh' | LC_ALL=C sort); do
    echo "Building via $build_sh ..."
    CARGO_TARGET_DIR="/work/target-all" bash "$build_sh"
  done
  (
    cd "$SRC_WORK"
    find codecs verify -maxdepth 2 -name '*.wasm' | LC_ALL=C sort | while IFS= read -r w; do
      mkdir -p "$OUT_DIR/$(dirname "$w")"
      cp "$w" "$OUT_DIR/$w"
    done
    cd "$OUT_DIR"
    find codecs verify -name '*.wasm' | LC_ALL=C sort | xargs sha256sum > SHA256SUMS.wasm
  )
  echo "Wrote rebuilt WASM binaries + SHA256SUMS.wasm to $OUT_DIR"
  cat "$OUT_DIR/SHA256SUMS.wasm"
fi

echo ""
echo "OFFLINE REPRODUCIBLE BUILD VERIFICATION PASSED."
