import { expect, test } from "bun:test";
import { proposeClosure, type Bundle } from "../../src/card-shape.ts";
import { suggest } from "./suggest.ts";
import core from "./example/core.json";
import plan from "./example/doses.json";
import profile from "./example/Immunization.json";
import values from "./example/kinds.json";

const shape = { ...core, closure: proposeClosure([plan as Bundle]) };
const sd = { ...profile, resourceType: "StructureDefinition" as const };
const vs = { ...values, resourceType: "ValueSet" as const };

test("compression hints derive from reviewed definitions and versioned terminology", () => {
  const { source, warnings } = suggest(shape, [sd, vs]);
  expect(warnings).toEqual([]);
  expect(source.predict).toEqual({ "Bundle.type": ["collection"], "Immunization.status": ["completed"] });
  expect(source.concepts?.[0]?.terms).toHaveLength(2);
  const altered = structuredClone(plan) as Bundle;
  altered.entry[0]!.resource.name[0].family = "NeverPublishMe";
  expect(suggest({ ...shape, closure: proposeClosure([altered]) }, [sd, vs]).source).toEqual(source);
});

test("a missing, ambiguous, partial or wrong-version expansion produces a warning", () => {
  for (const artifacts of [[], [vs, vs], [{ ...vs, version: "0" }],
    [{ ...vs, expansion: { ...vs.expansion, offset: 1 } }],
    [{ ...vs, expansion: { ...vs.expansion, total: 4 } }]]) {
    const result = suggest(shape, [sd, ...artifacts]);
    expect(result.source.concepts).toBeUndefined();
    expect(result.warnings).toHaveLength(1);
  }
});

test("literal patterns are candidates, ambiguous cardinality and decimal literals require review", () => {
  const result = suggest(shape, [{ ...sd, differential: { element: [
    { path: "Immunization.status", max: "1", patternCode: "draft" },
    { path: "Immunization.vaccineCode", max: "*", fixedCodeableConcept: { text: "example" } },
    { path: "Immunization.doseQuantity.value", max: "1", fixedDecimal: 1.0 },
  ] } }]);
  expect(result.source.predict["Immunization.status"]).toEqual(["draft"]);
  expect(result.warnings).toHaveLength(2);
});
