import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../src/merkle-local.ts";
import { capacity } from "../../web/site/shared/qrfit.ts";
import { TARGETS } from "../rigidity/samples.ts";

type Size = { unsigned: number; bytes: number; version: number | null };
type Row = {
  pack: string;
  name: string;
  original: Size;
  open?: Size;
  selected: Size;
  base: Size;
  steps: { step: string; receipt: string }[];
};
const rows: Row[] = JSON.parse(readFileSync(join(REPO_ROOT, "measurements/card-shapes.json"), "utf8"));
const fits = (sizes: Size[], v = 25) => sizes.filter((s) => (s.version ?? 41) <= v).length;
const range = (sizes: Size[]) => {
  const vs = sizes.map((s) => s.version ?? 41);
  const label = (v: number) => (v > 40 ? "over V40" : "V" + v);
  return [...new Set([Math.min(...vs), Math.max(...vs)])].map(label).join("–");
};
const overheads = new Set(rows.flatMap(r => [r.original, r.base, r.selected, ...(r.open ? [r.open] : [])])
  .map(s => s.bytes - s.unsigned));
if (overheads.size !== 1) throw Error("Recheck the authentication budget across the suite");
const full = rows.map((r) => r.original);
const richer = rows.flatMap((r) => (r.open ? [r.open] : []));
const selected = rows.map((r) => r.selected);
const out = [
  "# QR fit across the card catalog",
  "",
  "Of " +
    rows.length +
    " example and Pack combinations, " +
    fits(full) +
    " fit V25-L unchanged and " +
    fits(selected) +
    " fit with the demonstration policy available. The policy changed " +
    rows.filter((r) => r.steps.length).length +
    " records. All sizes include the viewer prefix in the QR calculation and " + [...overheads][0] + " bytes of hash-list framing for issuer.example.org/x.",
  "",
  "## How many fit?",
  "",
  "| Input | Cases | V25 | V30 | V35 | V40 |",
  "|---|---:|---:|---:|---:|---:|",
];
for (const [label, sizes] of Object.entries({
  "Base Pack, original": rows.map((r) => r.base),
  "Selected Pack, original": full,
  "With additions, preserved": richer,
  "After optional thinning": selected,
})) {
  out.push("| " + [label, sizes.length, ...[25, 30, 35, 40].map((v) => fits(sizes, v))].join(" | ") + " |");
}
out.push(
  "",
  "## By family",
  "",
  "The EU IPS row reuses an IPS record with a regional Pack. The generic controls carry no specialty claim. The additions column covers a patient extension plus a local coding first where a suitable concept exists. Those variants use open issuance without thinning.",
  "",
  "| Pack | Cases | Original QR | With additions | Original fits V25 | Changed | Selected QR | Largest selected (B) |",
  "|---|---:|---|---|---:|---:|---|---:|",
);
for (const t of TARGETS) {
  const group = rows.filter((r) => r.pack === t.pack);
  const expected = (await t.samples()).map((s) => s.name);
  if (JSON.stringify(expected) !== JSON.stringify(group.map((r) => r.name)))
    throw Error("Stale results for " + t.pack);
  const before = group.map((r) => r.original),
    after = group.map((r) => r.selected),
    extra = group.flatMap((r) => (r.open ? [r.open] : []));
  out.push(
    "| " +
      [
        t.pack === "a0-baseline" ? "Base" : t.pack,
        group.length,
        range(before),
        extra.length ? range(extra) : "—",
        fits(before),
        group.filter((r) => r.steps.length).length,
        range(after),
        Math.max(...after.map((s) => s.bytes)),
      ].join(" | ") +
      " |",
  );
}
const cap = capacity(25, "viewer");
out.push(
  "",
  "## What changed",
  "",
  "With this viewer address, V25-L holds " +
    cap +
    " card bytes. A zero margin means one extra byte, for instance a longer issuer name, would exceed the target. These experimental alternatives illustrate size tradeoffs on synthetic inputs. Only an issuer can decide whether omitting history or reducing signal fidelity is appropriate.",
  "",
  "| Pack and sample | Original | Selected | Margin (B) | Bundle changes |",
  "|---|---:|---:|---:|---|",
);
for (const r of rows.filter((r) => r.steps.length)) {
  const size = (s: Size) => range([s]) + " (" + s.bytes + " B)";
  out.push(
    "| " +
      [
        (r.pack === "a0-baseline" ? "Base" : r.pack) + " / " + r.name,
        size(r.original),
        size(r.selected),
        cap - r.selected.bytes,
        r.steps.map((s) => s.receipt).join("<br>"),
      ].join(" | ") +
      " |",
  );
}
out.push(
  "",
  "## Reproduction",
  "",
  "Run `bun run cards:bench` with the generated WASM and Packs. The [per-case data](../measurements/card-shapes.json) include the alternatives and the unsigned and framed sizes. The script checks shape constraints for specialty inputs and rejects a missing patient in both modes. It uses a full 32-byte Pack hash for specialty cards, preserves embedded links, and uses the Base Pack for the generic comparison. It constructs a level L viewer QR matrix for each fitting measurement, parses the transport text and frame, and compares the decoded JSON with the selected input, including number spelling and array order.",
  "",
  "The test issuer is issuer.example.org/x with a fixed 16-byte test salt. This measures framing overhead only. There is no live authentication or camera scan in this experiment. The results describe the listed samples. They give no size guarantee for arbitrary conformant inputs.",
  "",
);
writeFileSync(join(REPO_ROOT, "docs/card-qr-results.md"), out.join("\n"));
