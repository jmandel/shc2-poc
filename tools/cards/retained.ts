// Compare identical Bundle-level choices across two installed releases.
// This is a synthetic capacity experiment. No user data or issuer defaults.
import { resolve } from "node:path";
import type { Bundle } from "../../src/card-shape.ts";
import { compileShape } from "../../src/card-shape.ts";
import { preview } from "../../src/card-issuer.ts";
import { packMerkleCard } from "../../src/card.ts";
import { qrVersionForBytes } from "../../src/transport.ts";
import { warm } from "../proposal-bench/runtime.ts";
import { TARGETS } from "../rigidity/samples.ts";
import { diffLex, parseLex } from "../rigidity/json-lex.ts";
import { recipes } from "./recipes.ts";

function count(bundle: Bundle) {
  const days = new Set<string>();
  let observations = 0,
    channels = 0,
    samples = 0,
    sections = 0;
  for (const { resource: r } of bundle.entry) {
    if (r.resourceType === "Observation") observations++;
    const time = r.effectiveDateTime ?? r.effectivePeriod?.start;
    if (time && /^\d{4}-\d\d-\d\d/.test(time)) days.add(time.slice(0, 10));
    if (r.valueSampledData?.data) {
      channels += r.valueSampledData.dimensions;
      samples += r.valueSampledData.data.trim().split(/\s+/).length;
    }
    if (r.resourceType === "Composition") sections += r.section?.length ?? 0;
  }
  return { entries: bundle.entry.length, observations, days: days.size, channels, samples, sections };
}

if (!process.argv[2]) throw Error("Specify the baseline asset root");
const releases = await Promise.all([warm(resolve(process.argv[2])), warm(process.cwd())]);
const rows = [];
for (const t of TARGETS) {
  if (t.pack === "a0-baseline") continue;
  const assess = compileShape(await Bun.file("cards/" + t.source + ".json").json());
  for (const { bundle, name, shlink } of await t.samples()) {
    Bun.gc(true);
    console.error(t.pack, name);
    for (const steps of [[], ...(recipes[t.source] ?? [])]) {
      const p = preview(bundle, assess, steps, { mode: "strict" });
      if (steps.length && !p.changes.length) continue;
      if (p.issues.length || p.assessment.match !== "strict") {
        if (!steps.length) throw Error("Invalid input " + name);
        continue;
      }
      const text = JSON.stringify({ bundle: p.bundle, shlink });
      const [baseline, candidate] = releases.map(({ rt }) => {
        const manifestHash = rt.manifestHashForDomain(t.pack);
        const { bytes } = rt.encoder.encodeCard(text, { manifestHash });
        if (diffLex(parseLex(text), parseLex(rt.decoder.decodeCardRaw(bytes).text)).length)
          throw Error("Failed round trip " + name);
        return packMerkleCard(bytes).length;
      });
      rows.push({
        pack: t.pack,
        name,
        policy: p.changes.map((c) => c.step).join("+") || "original",
        ...count(p.bundle),
        baseline,
        candidate,
        v0: qrVersionForBytes(baseline + 40),
        v1: qrVersionForBytes(candidate + 40),
      });
    }
  }
}
console.log(Object.keys(rows[0]).join(","));
for (const row of rows) console.log(Object.values(row).join(","));
