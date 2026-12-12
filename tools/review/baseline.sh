#!/usr/bin/env bash
# Recheck exact inputs, per-card bytes, QR fits, object pins and known upstream mismatches.
set -euo pipefail
cd "$(dirname "$0")/../.."
mkdir -p .scratch/tmp
export TMPDIR="$PWD/.scratch/tmp"
export SHC2_BENCH_OUTPUT=$(mktemp -d)
if [[ $# != 2 ]]; then echo "Usage: $0 MAIN_TREE PRIOR_TREE" >&2; exit 2; fi
for label in main candidate; do
  root=$1
  if [[ $label = candidate ]]; then root=$2; fi
  for mode in samples mixed independent; do
    bun tools/proposal-bench/run.ts "$label" "$root" "$mode"
    cmp "$SHC2_BENCH_OUTPUT/$label-$mode.json" <(git show "cdd1db7:measurements/proposal-bench/$label-$mode.json")
  done
done
for mode in samples mixed independent; do
  mv "$SHC2_BENCH_OUTPUT/candidate-$mode.json" "$SHC2_BENCH_OUTPUT/prior-$mode.json"
  bun tools/proposal-bench/run.ts candidate . "$mode"
  cmp "$SHC2_BENCH_OUTPUT/candidate-$mode.json" "measurements/proposal-bench/candidate-$mode.json"
  python3 - "$SHC2_BENCH_OUTPUT" "$mode" <<'PYTHON'
import json, sys
root, mode = sys.argv[1:]
def rows(label):
    with open(f"{root}/{label}-{mode}.json") as stream:
        return json.load(stream)["rows"]
if rows("prior") != rows("candidate"):
    sys.exit(f"Results changed on {mode}, review all differences")
PYTHON
done
echo "Matched main, cdd1db7 and current. Fresh timings in $SHC2_BENCH_OUTPUT"
