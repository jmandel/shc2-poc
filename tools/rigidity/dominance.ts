// Dominance gate: for every card a baseline run produced at QR Version ≤ LIMIT (viewer link form,
// error correction L, unsigned), the same input in the candidate run must decode correctly and need
// the same QR version or a smaller one.
//
//   bun tools/rigidity/run.ts dominance <baselineLabel> <candidateLabel> [--limit 35]
//
// Cards the baseline decoded wrongly are skipped (their size describes a corrupt card), as are the
// Base Pack comparison rows (`a0-baseline@<pack>`), which measure another question.

import { versionFor } from "../../web/site/shared/qrfit.ts";
import type { Row } from "./harness.ts";

export interface DominanceViolation {
  key: string;
  pack: string;
  sample: string;
  perturbation: string;
  mode: string;
  oldBytes: number;
  newBytes: number | null;
  oldVersion: number;
  newVersion: number | null;
  reason: "bigger" | "failed" | "missing";
}

const keyOf = (r: Row) => `${r.pack}|${r.sample}|${r.perturbation}|${r.variant}|${r.mode}`;

export function dominance(base: Row[], cand: Row[], limit = 35): { checked: number; violations: DominanceViolation[] } {
  const byKey = new Map(cand.map((r) => [keyOf(r), r]));
  const violations: DominanceViolation[] = [];
  let checked = 0;
  for (const a of base) {
    if (a.pack.includes("@") || a.status !== "ok" || a.cardBytes == null) continue;
    const ov = versionFor(a.cardBytes, "viewer");
    if (ov == null || ov > limit) continue;
    checked++;
    const b = byKey.get(keyOf(a));
    const v = { key: keyOf(a), pack: a.pack, sample: a.sample, perturbation: a.perturbation, mode: a.mode, oldBytes: a.cardBytes, oldVersion: ov };
    if (!b) { violations.push({ ...v, newBytes: null, newVersion: null, reason: "missing" }); continue; }
    if (b.status !== "ok" || b.cardBytes == null) { violations.push({ ...v, newBytes: b.cardBytes, newVersion: null, reason: "failed" }); continue; }
    const nv = versionFor(b.cardBytes, "viewer") ?? 41;
    if (nv > ov) violations.push({ ...v, newBytes: b.cardBytes, newVersion: nv, reason: "bigger" });
  }
  return { checked, violations };
}

export function dominanceReport(aLabel: string, bLabel: string, limit: number, res: ReturnType<typeof dominance>): string {
  const { checked, violations } = res;
  const lines = [
    `# Dominance: ${bLabel} vs ${aLabel} (cards at QR Version ≤ ${limit} in ${aLabel})`,
    "",
    violations.length
      ? `**FAIL**: ${violations.length} of ${checked} cards need a bigger QR code (or fail) in ${bLabel}.`
      : `**PASS**: all ${checked} cards need the same QR version or a smaller one in ${bLabel}.`,
    "",
  ];
  if (violations.length) {
    lines.push("| Pack | Sample | Perturbation | Mode | Bytes | QR version | Why |", "|---|---|---|---|---|---|---|");
    for (const v of [...violations].sort((x, y) => x.pack.localeCompare(y.pack) || x.perturbation.localeCompare(y.perturbation))) {
      lines.push(
        `| ${v.pack} | ${v.sample} | ${v.perturbation} | ${v.mode} | ${v.oldBytes} → ${v.newBytes ?? "—"} | ${v.oldVersion} → ${v.newVersion ?? "—"} | ${v.reason} |`,
      );
    }
  }
  return lines.join("\n") + "\n";
}
