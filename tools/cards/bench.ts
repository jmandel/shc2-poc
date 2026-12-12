import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { compileShape, type Bundle } from "../../src/card-shape.ts";
import { issue, preview } from "../../src/card-issuer.ts";
import { REPO_ROOT } from "../../src/merkle-local.ts";
import { SAMPLES } from "../../codecs/cycle-log/sample.ts";
import { stringifyCardContents } from "../../codecs/cycle-log/to-bundle.ts";
import { TARGETS } from "../rigidity/samples.ts";
import { diffLex, parseLex } from "../rigidity/json-lex.ts";
import { measure } from "./measure.ts";
import { recipes } from "./recipes.ts";

function rich(bundle: Bundle) {
  const copy = structuredClone(bundle);
  const patient = copy.entry.find((e) => e.resource.resourceType === "Patient")!.resource;
  patient.extension = [...(patient.extension ?? []), { url: "https://example.org/extra", valueString: "test" }];
  const concept = copy.entry
    .map((e) => e.resource)
    .flatMap((r) => [r.code, r.type, r.medicationCodeableConcept])
    .find((c) => c?.coding?.length);
  if (concept) concept.coding.unshift({ system: "https://example.org/local", code: "L1" });
  return copy;
}
const rows = [];
for (const t of TARGETS) {
  const assess =
    t.pack === "a0-baseline"
      ? null
      : compileShape(JSON.parse(readFileSync(join(REPO_ROOT, "cards", t.source + ".json"), "utf8")));
  for (const sample of await t.samples()) {
    const { name, bundle, shlink } = sample;
    const text = (b: Bundle) => JSON.stringify({ bundle: b, shlink });
    {
      const file =
        t.source === "cycle-log"
          ? stringifyCardContents(SAMPLES.find((s) => s.name === name)!.model)
          : readFileSync(join(REPO_ROOT, "codecs", t.source, "examples", name + ".json"), "utf8");
      if (diffLex(parseLex(file), parseLex(text(bundle))).length) throw Error("Source changed: " + name);
    }
    const encode = (b: Bundle) => measure(text(b), t.pack);
    if (assess) {
      const missing = { ...bundle, entry: bundle.entry.filter((e: any) => e.resource.resourceType !== "Patient") };
      if (assess(missing).match !== "neither") throw Error("Missing patient accepted: " + name);
    }
    const original = assess ? (await issue(bundle, assess, "strict", [], encode)).result : await encode(bundle);
    const base = assess ? await measure(text(bundle), null) : original;
    let open;
    if (assess) {
      const extra = await issue(rich(bundle), assess, "open", [], encode);
      if (extra.candidate.assessment.match !== "open") throw Error("Unexpected strict match " + name);
      open = extra.result;
    }
    let selected = original;
    let steps: { step: string; receipt: string }[] = [];
    const attempts = [];
    // Explicit demonstration policy on synthetic data. Keep the first eligible
    // alternative meeting V25, otherwise report the smallest eligible candidate.
    if (assess && (original.version ?? 41) > 25) {
      for (const plan of recipes[t.source] ?? []) {
        const p = preview(bundle, assess, plan);
        if (!p.changes.length) continue;
        const applied = p.changes.map((c) => c.step);
        if (p.issues.length || p.assessment.match !== "strict") {
          attempts.push({
            applied,
            rejected: [...p.issues, ...p.assessment.coreIssues, ...p.assessment.strictIssues],
          });
          continue;
        }
        const result = await encode(p.bundle);
        attempts.push({ applied, ...result });
        if (result.bytes < selected.bytes) {
          selected = result;
          steps = p.changes;
        }
        if ((selected.version ?? 41) <= 25) break;
      }
    }
    if ((selected.version ?? 41) > 25) console.warn("Unmet V25 goal:", t.pack, name);
    const row = { pack: t.pack, name, base, original, open, selected, steps, attempts };
    rows.push(row);
    console.log(
      t.pack,
      name,
      original.version,
      open?.version,
      selected.version,
      steps.map((s) => s.step).join(","),
    );
  }
}
writeFileSync(join(REPO_ROOT, "measurements/card-shapes.json"), JSON.stringify(rows, null, 2) + "\n");
