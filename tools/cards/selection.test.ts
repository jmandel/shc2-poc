import { publishShape } from "./publication.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { compileShape } from "../../src/card-shape.ts";
import { cycleWindow } from "./recipes.ts";
import { GENERIC, reviewSelection } from "./selection.ts";
import { issuerPack } from "./release.ts";
import { catalog, release } from "../../src/pack-catalog.ts";
import cycle from "../../cards/cycle-log.json";

const source = readFileSync(new URL("../../cards/order/cycle-log-v1.fixture.json", import.meta.url), "utf8");
const policy = { cardUse: cycle.id, assess: compileShape(cycle), mode: "open" as const };
const order = { incidental: true, addresses: "resource-index" } as const;
test("local entry addresses bind exact string IDs for generic and specialty issuance", () => {
  for (const [url, id] of [
    ["resource:0", undefined],
    ["resource:0", 0],
    ["resource:0", "1"],
    ["resource:", ""],
    ["resource:01", "01"],
    ["resource:-1", "-1"],
    ["resource:1.0", "1.0"],
    ["resource:1/path", "1/path"],
    ["resource:" + "9".repeat(65), "9".repeat(65)],
    ["RESOURCE:0", "0"],
  ]) {
    const b = JSON.parse(source);
    b.entry[0].fullUrl = url;
    b.entry[0].resource.id = id;
    for (const cardUse of [cycle.id, GENERIC])
      expect(() => reviewSelection(JSON.stringify(b), { ...policy, cardUse })).toThrow("entry[0]");
  }
});

test("generic issuance checks only top-level local addresses without inferring an index", () => {
  const id = "9".repeat(64);
  const entry = [
    { fullUrl: "resource:" + id, resource: { resourceType: "Patient", id } },
    { fullUrl: "urn:uuid:example", resource: { resourceType: "Patient" } },
    { resource: { resourceType: "Bundle", type: "collection", entry: JSON.parse(source).entry } },
  ];
  delete entry[2]!.resource.entry[0].resource.id;
  const json = JSON.stringify({ resourceType: "Bundle", type: "collection", entry });
  expect(reviewSelection(json, { ...policy, cardUse: GENERIC }).text).toBe(json);
});

test("thinning leaves paired addresses intact across gaps and catches a broken intermediate", () => {
  const strict = { ...policy, assess: () => ({ match: "strict" as const, coreIssues: [], strictIssues: [] }) };
  const b = JSON.parse(source);
  b.entry[0].resource.effectiveDateTime = "2024-01-01";
  const json = JSON.stringify(b);
  const selected = reviewSelection(json, { ...strict, steps: [cycleWindow(1)] });
  expect(JSON.parse(selected.text).entry).toEqual(b.entry.slice(1));
  expect(() =>
    reviewSelection(json, {
      ...strict,
      steps: [
        {
          id: "break-pair",
          apply(bundle) {
            delete bundle.entry[0]!.resource.id;
            return { bundle, receipt: "drop ID" };
          },
        },
        cycleWindow(1),
      ],
    }),
  ).toThrow("entry[0].resource.id");
});

test("ordered open preview reassesses after the exact-token transform", () => {
  const result = reviewSelection(source, { ...policy, order });
  expect(result.stages.map((s) => [s.step, s.assessment.match])).toEqual([
    ["source", "open"],
    ["cycle-log/v1", "open"],
  ]);
  expect(result.changes).toHaveLength(0);
  expect(result.text).toContain("1.50");
  expect(() => reviewSelection(source, { ...policy, order, mode: "strict" })).toThrow("Cannot issue");
  expect(() => reviewSelection(source, { ...policy, order, cardUse: "ips-full" })).toThrow(
    "No ordering recipe",
  );
  expect(() => reviewSelection(source, { ...policy, order, cardUse: "fhir-generic" })).toThrow(
    "Generic issuance",
  );
});
test("an invalid intermediate cannot be laundered by a later repair", () => {
  const strict = {
    ...policy,
    assess: (b: any) => ({
      match: b.entry.length ? ("strict" as const) : ("neither" as const),
      coreIssues: [],
      strictIssues: [],
    }),
  };
  let reached = false;
  expect(() =>
    reviewSelection(source.replace("1.50", "1.5"), {
      ...strict,
      steps: [
        {
          id: "bad",
          apply(bundle) {
            bundle.entry.length = 0;
            return { bundle, receipt: "clear" };
          },
        },
        {
          id: "repair",
          apply() {
            reached = true;
            return { bundle: JSON.parse(source), receipt: "restore" };
          },
        },
      ],
    }),
  ).toThrow("Cannot issue");
  expect(reached).toBe(false);
});
test("issuer pins bind the decoder, Base and specialty digest", () => {
  const bp = catalog.packs.find((p) => p.name === "bp-smbp")!;
  const current = { base: catalog.base, decoder: catalog.decoder, hash: bp.hash };
  expect(issuerPack(bp.name, bp.name, current).offlineRelease).toBe(release);
  for (const key of ["base", "decoder", "hash"])
    expect(() => issuerPack(bp.name, bp.name, { ...current, [key]: "stale" })).toThrow("differs");
  expect(issuerPack("ips-full", "ips-eu").offlineRelease).toBeNull();
  expect(issuerPack("ips-full").offlineRelease).toBe(release);
  expect(issuerPack("fhir-generic").hash).toBeNull();
});

test("the cycle issuer release includes both profiles, the ranked recipe and the exact decimal fixture", () => {
  const dir = mkdtempSync(join(tmpdir(), "cycle-release-"));
  try {
    publishShape(cycle, dir);
    const read = (path: string) => readFileSync(join(dir, path), "utf8");
    for (const mode of ["open", "strict"])
      expect(read("StructureDefinition-card-cycle-log-" + mode + ".json")).not.toContain("cycle-log/v1");
    expect(JSON.parse(read("order/cycle-log-v1.json")).id).toBe(cycle.ordering);
    expect(read("order/cycle-log-v1.fixture.json")).toBe(source);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { declareProfile } from "./declaration.ts";
import { clinicalReader } from "../../src/clinical.ts";
test("Optional profile declaration preserves decimal precision, other hints and clinical checks", () => {
  const b = JSON.parse(source);
  const wrapped = !!b.bundle;
  const declared = declareProfile(source, cycle, "open");
  const value = JSON.parse(declared);
  const bundle = wrapped ? value.bundle : value;
  expect(declared).toContain("1.50");
  expect(declareProfile(declared, cycle, "open")).toBe(declared);
  expect(bundle.meta.profile.slice(0, -1)).toEqual((wrapped ? b.bundle : b).meta?.profile ?? []);
  const report = clinicalReader([cycle])({ bundle });
  if (report.kind === "link") throw Error();
  expect(report.checks[0].declared).toEqual(["open"]);
  expect(report.checks[0].failed).toEqual([]);
  expect(() => declareProfile(source, cycle, "strict")).toThrow();
  expect(() => declareProfile(JSON.stringify({ ...bundle, signature: {} }), cycle, "open")).toThrow();
});
