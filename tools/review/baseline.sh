#!/usr/bin/env bash
# Recheck exact inputs, per-card bytes, QR fits, object pins and known upstream mismatches.
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p .scratch/tmp
export TMPDIR="$PWD/.scratch/tmp"
export SHC2_BENCH_OUTPUT=$(mktemp -d)
for label in main candidate; do
  root=$1
  if [[ $label = candidate ]]; then root=${2:-.}; fi
  for mode in samples mixed independent; do
    bun tools/proposal-bench/run.ts "$label" "$root" "$mode"
    cmp "$SHC2_BENCH_OUTPUT/$label-$mode.json" <(git show "cdd1db7:measurements/proposal-bench/$label-$mode.json")
  done
done
echo "Matched main and cdd1db7. Fresh timings in $SHC2_BENCH_OUTPUT"
