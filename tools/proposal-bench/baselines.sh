#!/usr/bin/env bash
# Build historical assets in isolated directories. Run measurements from the proposal.
set -euo pipefail
cd "$(dirname "$0")/../.."
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
for pair in main:944c887ae42bec10e7d84f082913b8e0c2ef6df7 v2:08f6fa6fbc8a6ef6707320770dba810551ca45c8 prototype:ca72ebaf73e5cc665a1288306511fe739e025a0e; do
  label=${pair%:*}
  tree="$scratch/$label"
  mkdir "$tree"
  git archive "${pair#*:}" | tar -x -C "$tree"
  (
    cd "$tree"
    bash tools/build-wasm.sh merkle --target-dir "$tree/wasm-target"
    CARGO_TARGET_DIR="$tree/native-target" cargo run --locked --release \
      --manifest-path crates/shc2-merkle/Cargo.toml --features pack-builder \
      --bin build_packs -- web/generated/packs .
  )
  for mode in samples mixed independent; do
    bun tools/proposal-bench/run.ts "$label" "$tree" "$mode"
  done
  bun tools/proposal-bench/memory.ts "$label" "$tree"
  if [[ "$label" == prototype ]]; then
    for feature in base numeric literal relational text table view vocab rank phrases presence local hot tiers weights shared-text structural dynamic markov; do
      bun tools/proposal-bench/research.ts prototype "$tree" "$feature"
    done
  fi
done
