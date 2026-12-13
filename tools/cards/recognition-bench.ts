// Local cost of content recognition and full checks. No network access or UI work.
import { definitions } from "../../src/definitions.ts";
import { clinicalReader } from "../../src/clinical.ts";
import { BundleIndex, evidenceFor, signalsOf } from "../../src/recognition.ts";
import { TARGETS } from "../rigidity/samples.ts";
import assert from "node:assert/strict";

const bp = definitions.find((d) => d.id === "bp-smbp")!;
const expanded = [
  ...definitions,
  ...Array.from({ length: 500 - definitions.length }, (_, i) => ({
    ...bp,
    id: "synthetic-" + i,
    recognize: [{ resource: "Observation", field: "code", system: "urn:bench", codes: [String(i)] }],
    requires: [
      {
        key: "test",
        human: "Synthetic observation",
        expression:
          "entry.resource.ofType(Observation).where(code.coding.where(system = 'urn:bench' and code = '" +
          i +
          "').exists()).exists()",
      },
    ],
  })),
];
const catalogs = [definitions, expanded].map((shapes) => ({
  rules: shapes.map(signalsOf),
  read: clinicalReader(shapes),
}));
function median(run: () => unknown, iterations: number) {
  run();
  const samples = Array.from({ length: iterations }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  });
  return +samples.sort((a, b) => a - b)[Math.floor(iterations / 2)]!.toFixed(3);
}
for (const name of ["bp-smbp", "cgm-agp"]) {
  const samples = await TARGETS.find((t) => t.pack === name)!.samples();
  const { bundle } = samples.sort((a, b) => b.bundle.entry.length - a.bundle.entry.length)[0]!;
  const index = new BundleIndex(bundle);
  const build = median(() => new BundleIndex(bundle), 21);
  for (const { read, rules } of catalogs) {
    const match = median(() => rules.map((list) => evidenceFor(index, list)), 41);
    const report = read({ bundle, index });
    assert(report.kind !== "link");
    assert.deepEqual(
      report.checks.map((c) => c.id),
      [name],
    );
    assert(report.checks[0]!.assessment?.match !== "neither" && report.checks[0]!.assessment);
    const check = median(() => read({ bundle, index }), 3);
    const exhaustive =
      rules.length === definitions.length ? median(() => read({ bundle, index, all: true }), 3) : null;
    console.log(
      JSON.stringify({
        name,
        entries: bundle.entry.length,
        definitions: rules.length,
        build,
        match,
        check,
        exhaustive,
      }),
    );
  }
}
