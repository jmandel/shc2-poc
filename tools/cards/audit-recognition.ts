// Compare the actual reader choices with an exhaustive reference pass.
// This includes Base, and runs the European IPS with each supported IPS Pack.
import assert from "node:assert/strict";
import { clinicalReader, type ClinicalReport } from "../../src/clinical.ts";
import { definitions } from "../../src/definitions.ts";
import { resolveReactCards } from "../../web/components/cards/index.ts";
import { TARGETS } from "../rigidity/samples.ts";

const read = clinicalReader(definitions);

function matches(report: ClinicalReport) {
  assert(report.kind !== "link");
  const results = new Map<string, string>();
  for (const { id, assessment } of report.checks) {
    assert(assessment, "Unavailable check for " + id);
    if (assessment.match !== "neither") results.set(id, assessment.match);
  }
  return results;
}

for (const target of TARGETS) {
  let count = 0;
  for (const { name, bundle } of await target.samples()) {
    if (!bundle) continue;
    const report = read({ bundle });
    const found = matches(report);
    assert.deepEqual(found, matches(read({ bundle, all: true })), name);
    if (target.pack !== "a0-baseline") {
      assert(found.has(target.source), name);
      const [view] = resolveReactCards(bundle, target.pack, report);
      assert.equal(view?.card.definitionId, target.source, name);
    }
    count++;
  }
  console.log(target.pack, count, "automatic and exhaustive results agree");
}
