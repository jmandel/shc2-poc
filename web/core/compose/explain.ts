import type { MerkleBreakdown } from "../../../src/merkle-wasm.ts";
import { qrVersionForBytes } from "../../../src/transport.ts";

// Fit the actual numeric and viewer-prefix segments. Reusing the transport's
// version calculation also covers count-field changes at V10 and V27.
export function qrBoundary(bytes: number, prefix: string) {
  const current = qrVersionForBytes(bytes, { prefix });
  function capacity(version: number) {
    let lo = 0,
      hi = 3000; // A V40-L numeric SHC2 payload always holds < 3000 B.
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      if ((qrVersionForBytes(mid, { prefix }) ?? 41) <= version) lo = mid;
      else hi = mid;
    }
    return lo;
  }
  const target = (current ?? 41) - 1;
  return {
    current,
    remaining: current ? capacity(current) - bytes : 0,
    target,
    save: target ? bytes - capacity(target) : 0,
  };
}

export function groupCosts(data: MerkleBreakdown, by: "kind" | "path") {
  const sums = new Map<string, number>();
  let rounding = 0;
  for (const row of data.costs ?? []) {
    if (row.kind === "framing and rounding") rounding += row.bits;
    else sums.set(row[by], (sums.get(row[by]) ?? 0) + row.bits);
  }
  const groups = [...sums.entries()].sort((a, b) => b[1] - a[1]);
  const total = groups.reduce((sum, [, n]) => sum + n, rounding);
  return { groups, rounding, total };
}
