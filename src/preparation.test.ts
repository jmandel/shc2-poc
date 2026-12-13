import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { describePreparation, installPreparation, prepareBundle, portableStep } from "./preparation.ts";
import pins from "../preparation.json";
import { preparationIndex } from "../tools/prepare-index.ts";
import { reviewSelection } from "../tools/cards/selection.ts";

const source = JSON.stringify({
  resourceType: "Bundle",
  type: "collection",
  entry: [
    { fullUrl: "resource:0", resource: { resourceType: "Patient", id: "0" } },
    {
      fullUrl: "resource:1",
      resource: { resourceType: "Observation", id: "1", effectiveDateTime: "2026-01-01" },
    },
    {
      fullUrl: "resource:7",
      resource: {
        resourceType: "Observation",
        id: "7",
        effectiveDateTime: "2026-01-02",
        valueQuantity: { value: 1.25 },
        extension: [{ valueDecimal: 3.4 }],
      },
    },
  ],
})
  .replace("1.25", "1.2500")
  .replace("3.4", "3.40E+00");

test("Every preparation pin matches an import-free, single-purpose module and its author definition", () => {
  expect(preparationIndex()).toEqual(pins);
  for (const name of Object.keys(pins.modules)) {
    const { operations } = describePreparation(name);
    expect(operations.length).toBeGreaterThan(0);
    expect(new Set(operations.map((step) => step.id)).size).toBe(operations.length);
    expect(() => prepareBundle(name, "not-installed", source)).toThrow("Unsupported operation");
  }
});

test("Refuse changed WASM before compilation and keep the known module usable", () => {
  const bytes = new Uint8Array(
    readFileSync(new URL("../web/generated/wasm/prepare/cycle.wasm", import.meta.url))
  );
  bytes[0] ^= 1;
  expect(() => installPreparation("cycle-log", bytes)).toThrow("digest mismatch");
  expect(describePreparation("cycle-log").abi).toBe(1);
});

test("Exact numbers, gaps, subset status and an honest no-op survive multiple steps", () => {
  const step = portableStep("cycle-log", "retain-last-days", { days: 1 });
  const result = reviewSelection(source, {
    cardUse: "cycle-log",
    mode: "strict",
    steps: [step, step],
    assess: () => ({ match: "strict", coreIssues: [], strictIssues: [] }),
  });
  expect(result.text).toContain("1.2500");
  expect(result.text).toContain("3.40E+00");
  expect(result.text).not.toContain("resource:1");
  expect(result.text).toContain("resource:7");
  expect(JSON.parse(result.text).meta.tag[0].code).toBe("SUBSETTED");
  expect(result.changes).toHaveLength(1);
  expect(result.changes[0]!.warnings?.length).toBeGreaterThan(0);
  expect(result.stages).toHaveLength(3);
});

test("Preparation refuses invalid input before returning any edited Bundle", () => {
  const run = (text = source, args: object = { days: 1 }) =>
    prepareBundle("cycle-log", "retain-last-days", text, args);
  for (const args of [{ days: 0 }, { days: -1 }, { days: 1.1 }, { days: true }, { days: 1, typo: 1 }, {}])
    expect(() => run(source, args)).toThrow();
  for (const text of [
    source.replace('"id":"7"', '"id":"0"'),
    source.replace('"type":', '"signature":{},"type":'),
    source.replace('"id":"0"', '"id":"1","id":"0"'),
    '{"shlink":{}}',
  ])
    expect(() => run(text)).toThrow();
});

test("Issuer extensions cannot silently round a result from a portable step", () => {
  const step = portableStep("cycle-log", "retain-last-days", { days: 1 });
  expect(() =>
    reviewSelection(source, {
      cardUse: "cycle-log",
      mode: "strict",
      steps: [
        step,
        {
          id: "custom",
          apply(bundle) {
            return { bundle, receipt: "noop" };
          },
        },
      ],
      assess: () => ({ match: "strict", coreIssues: [], strictIssues: [] }),
    })
  ).toThrow("numeric precision");
});
