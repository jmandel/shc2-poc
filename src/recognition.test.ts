import { expect, test } from "bun:test";
import { BundleIndex, occurrences, signalsOf } from "./recognition.ts";
import { clinicalReader } from "./clinical.ts";
import { draftShape, profiles, type Bundle } from "./card-shape.ts";
import { definitions } from "./definitions.ts";
import { catalog } from "./pack-catalog.ts";
import { TARGETS } from "../tools/rigidity/samples.ts";
import { resolveReactCards } from "../web/components/cards/index.ts";
import core from "../tools/cards/example/core.json";
import { records, original } from "../tools/cards/example/records.ts";
import bp from "../cards/bp-smbp.json";
import source from "../codecs/bp-smbp/examples/minimal-7d.json";
const read = clinicalReader(definitions);
const bpBundle = source.bundle as Bundle;

test("published recognition covers every specialty Pack, including optional IPS, and excludes Base", async () => {
  const mapped = definitions.flatMap((d) => d.packs ?? []);
  expect(mapped.sort()).toEqual(catalog.packs.map((p) => p.name).sort());
  const tested = new Set<string>();
  for (const target of TARGETS) {
    if (target.pack === "a0-baseline") continue;
    const shape = definitions.find((d) => d.packs?.includes(target.pack))!;
    expect(shape.id).toBe(target.source);
    for (const { bundle, name } of await target.samples()) {
      if (!bundle) continue;
      const index = new BundleIndex(bundle);
      const signals = signalsOf(shape);
      expect(
        signals.some((s) => occurrences(index, s) >= (s.minimum ?? 1)),
        name,
      ).toBe(true);
      expect(
        resolveReactCards(bundle).map((m) => m.card.definitionId),
        name,
      ).toContain(shape.id);
      tested.add(target.pack);
    }
  }
  expect([...tested].sort()).toEqual(mapped);
});

test("an Immunization in an independent definition works without a plugin or declaration", () => {
  const shape = draftShape(core, [original]);
  expect(shape.recognize).toEqual([{ resource: "Immunization" }]);
  const inspect = clinicalReader([...definitions, shape]);
  for (const [mode, , bundle] of records) {
    const result = inspect({ bundle });
    if (result.kind === "link") throw Error();
    expect(result.checks.map((c) => c.id)).toEqual([shape.id]);
    expect(result.checks[0]!.assessment?.match).toBe(
      mode === "generic" ? "neither" : mode === "strict" ? "strict" : "open",
    );
    expect(resolveReactCards(bundle)[0]?.isGeneric).toBe(true);
  }
  expect(
    signalsOf({
      ...core,
      requires: [
        {
          key: "either",
          human: "Either",
          expression: "entry.resource.ofType(Immunization).exists() or true",
        },
      ],
    }),
  ).toEqual([]);
  expect(() => signalsOf({ ...core, recognize: [{ resource: "Patient", minimum: 0 }] })).toThrow();
  const fallback = clinicalReader([{ ...shape, recognize: [] }])({ bundle: bpBundle });
  if (fallback.kind !== "link") expect(fallback.checks[0]!.assessment?.match).toBe("neither");
});

test("distinct entries, exact system, code, field and minimum, even after worker transfer", () => {
  const rule = { resource: "Observation", field: "code", system: "urn:x", codes: ["A", "B"], minimum: 2 };
  const r = {
    resourceType: "Observation",
    code: {
      coding: [
        { system: "urn:x", code: "A" },
        { system: "urn:x", code: "B" },
      ],
    },
  };
  const index = new BundleIndex({
    entry: [
      { resource: r },
      { resource: { resourceType: "Observation", bodySite: r.code } },
      { resource: { resourceType: "Observation", code: { coding: [{ system: "urn:y", code: "A" }] } } },
    ],
  });
  expect(occurrences(structuredClone(index), rule)).toBe(1);
  const check = clinicalReader([{ ...bp, recognize: [rule] }])({
    bundle: { resourceType: "Bundle", type: "collection", entry: [{ resource: r }] },
  });
  if (check.kind !== "link") expect(check.checks).toHaveLength(0);
});

test("failed declarations are checked without enabling a renderer. Unknown versions remain unchecked", () => {
  const bundle = structuredClone(original);
  const url = profiles(bp).strict.url;
  bundle.meta = { profile: [url + "|" + bp.version, url + "|other"] };
  const report = read({ bundle });
  if (report.kind === "link") throw Error();
  expect(report.checks.map((c) => [c.id, c.failed])).toEqual([[bp.id, ["strict"]]]);
  expect(report.unchecked).toEqual([url + "|other"]);
  expect(resolveReactCards(bundle, bp.id, report)[0]?.isGeneric).toBe(true);
  const all = read({ bundle, all: true });
  if (all.kind !== "link") expect(all.checks).toHaveLength(definitions.length);
});

test("ordinary observations cannot establish cycle or eye care conformance even in exhaustive mode", () => {
  const bundle = structuredClone(bpBundle);
  for (const { resource: r } of bundle.entry)
    if (r.resourceType === "Observation") r.bodySite = { text: "arm" };
  const automatic = read({ bundle });
  const all = read({ bundle, all: true });
  if (automatic.kind === "link" || all.kind === "link") throw Error();
  expect(automatic.checks.map((c) => c.id)).toEqual(["bp-smbp"]);
  expect(all.checks.filter((c) => c.assessment?.match !== "neither").map((c) => c.id)).toEqual(["bp-smbp"]);
});

test("declared conformance beats a Pack, a Pack breaks a tie, and a partial match cannot outvote either", () => {
  const bundle = structuredClone(bpBundle);
  bundle.entry.push({ resource: { resourceType: "VisionPrescription" } });
  const order = (pack?: string) => resolveReactCards(bundle, pack, read({ bundle })).map((c) => c.id);
  expect(order()).toEqual(["bp-smbp", "vision-rx", "fhir-generic"]);
  expect(order("eye-exam")[0]).toBe("vision-rx");
  bundle.meta = { profile: [profiles(bp).open.url] };
  expect(order("eye-exam")[0]).toBe("bp-smbp");
  for (const { resource: r } of bundle.entry) if (r.resourceType === "Observation") delete r.component;
  expect(order("bp-smbp")[0]).toBe("vision-rx");
});
