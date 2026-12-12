// QR version (viewer link, level L) of every Pack card in the baseline run (77781f1) and package B's run (b-final).
import { readFileSync, writeFileSync } from "node:fs";
import { versionFor } from "/home/jmandel/hobby/shc2-lab/web/site/shared/qrfit.ts";
const load = (run: string) => {
  const [head, ...lines] = readFileSync(`/home/jmandel/hobby/shc2-lab/tools/rigidity/results/${run}/rows.csv`, "utf8").trim().split("\n");
  const cols = head!.split(",");
  return new Map(lines.map((l) => { const v = l.split(","); const r: any = Object.fromEntries(cols.map((c, i) => [c, v[i]])); return [`${r.pack}|${r.sample}|${r.perturbation}|${r.variant}|${r.mode}`, r]; }));
};
const NEW = process.argv[2] ?? "b-final";
const A = load("77781f1"), B = load(NEW);
const out: any[] = [];
for (const [k, a] of A) {
  if (a.pack.includes("@")) continue; // Base Pack comparisons of other Packs' samples: left out
  const b = B.get(k); if (!b || !a.card_bytes || !b.card_bytes || b.status !== "ok") continue;
  const va = versionFor(+a.card_bytes, "viewer") ?? 41, vb = versionFor(+b.card_bytes, "viewer") ?? 41;
  out.push({ pack: a.pack, sample: a.sample, pert: a.perturbation, variant: a.variant, mode: a.mode, oldOk: a.status === "ok", ob: +a.card_bytes, nb: +b.card_bytes, ov: va, nv: vb });
}
writeFileSync("/home/jmandel/hobby/.agent-scratch/qr-shift.json", JSON.stringify(out));
console.log(out.length, "card pairs;", out.filter((r) => !r.oldOk).length, "where the old codec decoded wrongly");
