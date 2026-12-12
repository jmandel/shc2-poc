import { test, expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compileShape } from "../../../src/card-shape.ts";
import bp from "../../../cards/bp-smbp.json";
import ips from "../../../cards/ips-full.json";
import { renderReactCardToView, resolveReactCards } from "../../components/cards/index.ts";
import { displayProjection, summaryProjection } from "./display-projection.ts";
import type { RenderContext } from "./renderers.ts";

function display(bundle: any) {
  const text = JSON.stringify(bundle);
  const ctx: RenderContext = {
    source: { kind: "json", text },
    bundle,
    text,
    label: "Synthetic",
    hasCard: false,
    bundleBytes: new TextEncoder().encode(text).length,
    qrVersion: null,
  };
  const selected = resolveReactCards(bundle)[0]!;
  return { id: selected.id, html: renderReactCardToView(selected.card, ctx).html };
}

for (const shape of [bp, ips]) {
  const dir = join(import.meta.dir, "../../../codecs", shape.id, "examples");
  const bundles = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")).bundle)
    .filter(Boolean);
  const id = shape === bp ? "bp-smbp" : "ips-summary";
  test(shape.id + " indexes every source occurrence and keeps native summary controls", () => {
    for (const b of bundles) {
      const before = JSON.stringify(b);
      const summary = summaryProjection(b);
      const indices = summary.groups.flatMap((g) => g.indices).sort((a, b) => a - b);
      expect(indices).toEqual(b.entry.map((_: any, i: number) => i));
      const { id: actual, html } = display(b);
      expect(actual).toBe(id);
      expect(html).toContain("<summary>Source entries in this Bundle</summary>");
      expect(html).toContain("<nav");
      expect(JSON.stringify(b)).toBe(before);
    }
  });
  test(shape.id + " display tolerance never grants profile conformance", () => {
    const assess = compileShape(shape);
    const b = structuredClone(bundles[0]);
    expect(assess(b).match).toBe("strict");
    const patient = b.entry.find((e: any) => e.resource.resourceType === "Patient").resource;
    patient.extension = [{ url: "https://issuer.example/extra", valueBoolean: true }];
    expect(assess(b).match).toBe("open");
    expect(display(b).id).toBe(id);
    b.entry.push({ fullUrl: "urn:uuid:another", resource: { resourceType: "Patient" } });
    expect(assess(b).match).toBe("neither");
    expect(display(b).id).toBe("fhir-generic");
    expect(display(b).html).toContain("more than one patient");
  });
  test(shape.id + " unsupported nested modifiers suppress summaries and announce the fallback", () => {
    const b = structuredClone(bundles[0]);
    b.entry[1].resource.contained = [
      {
        resourceType: "Observation",
        id: "local",
        modifierExtension: [{ url: "urn:local", valueBoolean: true }],
      },
    ];
    expect(() => summaryProjection(b)).toThrow("modifier extension");
    const { id, html } = display(b);
    expect(id).toBe("fhir-generic");
    expect(html).toContain('role="alert"');
    expect(html).toContain("modifier extension");
  });
}
test("identity, versioned values, explicit full URLs and contained scopes are distinct", () => {
  const patient = { resourceType: "Patient", id: "0" };
  const observation = {
    resourceType: "Observation",
    subject: { reference: "Patient/0/_history/4" },
    contained: [{ id: "local" }],
  };
  const b = {
    entry: [
      { fullUrl: "https://server.example/Observation/a", resource: observation },
      { fullUrl: "https://server.example/Patient/0", resource: patient },
    ],
  };
  const p = summaryProjection(b);
  expect(p.resolve(observation.subject, observation)).toBeNull();
  expect(p.resolve("https://other.example/Patient/0")).toBeNull();
  expect(p.resolve("resource:0")).toBeNull();
  expect(p.resolve("./Patient/0", observation)).toBe(patient);
  expect(p.resolve("#local", observation)).toBe(observation.contained[0]);
  expect(p.resolve("#local", patient)).toBeNull();
  observation.subject.reference = "https://other.example/Patient/0";
  expect(displayProjection(b).issue).toContain("patient reference");
});
