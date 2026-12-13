// Run from a checkout with the two pinned WASMs. No central Pack build needed.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clinicalReader } from "../../../src/clinical.ts";
import { compileShape, draftShape } from "../../../src/card-shape.ts";
import { issue } from "../../../src/card-issuer.ts";
import { catalog } from "../../../src/pack-catalog.ts";
import { qrVersionForBytes } from "../../../src/transport.ts";
import { publicationEncoder } from "../publication-encoder.ts";
import { openInstallation, publish } from "../publication.ts";
import { suggest } from "../suggest.ts";
import core from "./core.json";
import { original, records, sampleText } from "./records.ts";

const out = process.argv[2];
if (!out) throw Error("Usage: bun run card:example NEW_DIRECTORY");
mkdirSync(out);
const read = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, name + ".json"), "utf8"));

const shape = draftShape(core, [original]);
assert.deepEqual(shape.recognize, [{ resource: "Immunization" }]);
const assess = compileShape(shape);
const { source, warnings } = suggest(shape, [read("Immunization"), read("kinds")]);
assert.deepEqual(warnings, []);
writeFileSync(join(out, "suggested.json"), JSON.stringify(source, null, 2) + "\n");
// Review step. The society adds relationships and common public constants.
// No ids, names, instruction text or other values mined from examples.
const reviewed = {
  ...source,
  roles: { patient: "Patient" },
  predict: {
    ...source.predict,
    "Immunization.patient": [{ $ref: "patient" }],
  },
};
const dir = join(out, "publication");
const receipt = await publish(shape, reviewed, dir);
assert(!catalog.packs.some((p) => p.hash === receipt.hash));
const reader = await openInstallation(dir, receipt.release);
await assert.rejects(openInstallation(dir, "0".repeat(64)), /digest mismatch/);
const encode = await publicationEncoder(dir, receipt.release);
// The independent reader only installs a published definition. No UI plugin is registered.
const inspect = clinicalReader([JSON.parse(readFileSync(join(dir, "shape.json"), "utf8"))]);
const rows = [];
for (const [mode, , bundle] of records) {
  const match = mode === "strict" ? "strict" : mode === "generic" ? "neither" : "open";
  assert.equal(assess(bundle).match, match);
  const result = inspect({ bundle });
  assert(result.kind !== "link");
  const [check] = result.checks;
  assert(check && check.evidence.length && !check.declared.length);
  assert.equal(check.assessment?.match, match);
  const reject = async () => {
    throw Error("Unexpected encode");
  };
  if (match !== "strict") await assert.rejects(issue(bundle, assess, "strict", [], reject), /Cannot issue/);
  if (match === "neither") await assert.rejects(issue(bundle, assess, "open", [], reject), /Cannot issue/);
  const text = '{"bundle":' + sampleText(bundle) + "}";
  const base = await encode(text, null); // publication measurement only
  const card =
    mode === "generic"
      ? base
      : (await issue(bundle, assess, mode === "second" ? "open" : mode, [], () => encode(text, shape.id)))
          .result;
  writeFileSync(join(out, mode + ".bin"), card);
  writeFileSync(join(out, mode + ".json"), text + "\n");
  rows.push({
    mode,
    recognition: check.evidence,
    conformance: match,
    unsigned: card.length,
    base: base.length,
    viewerLWith40Bytes: qrVersionForBytes(card.length + 40),
  });
}
const report = JSON.stringify({ ...receipt, rows }, null, 2);
writeFileSync(join(out, "report.json"), report + "\n");
console.log(report);
