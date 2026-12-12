#!/usr/bin/env bash
# Requires the proposal's built WASMs and Pack store. Supply a different asset root as $1.
set -euo pipefail
cd "$(dirname "$0")/../.."
root=${1:-"$PWD"}
for mode in samples independent mixed; do
  bun tools/proposal-bench/run.ts candidate "$root" "$mode"
done
bun tools/proposal-bench/memory.ts candidate "$root"
for feature in base rank rank-independent vocab table view literal dynamic structural relational numeric text shared-text phrases presence local weights; do
  bun tools/proposal-bench/research.ts candidate "$root" "$feature"
done
python tools/proposal-bench/report.py
