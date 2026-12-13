import { test, expect } from "bun:test";
import { orderCollection, type OrderConsent } from "./issuer-order.ts";
import { cycleOrder, cycleOrderId } from "../codecs/cycle-log/order.ts";
import { readFileSync } from "node:fs";

const original = readFileSync(new URL("../cards/order/cycle-log-v1.fixture.json", import.meta.url), "utf8");
const consent = { incidental: true, addresses: "resource-index" } as const;
function apply(text: string, options: OrderConsent = consent) {
  return orderCollection(text, cycleOrderId, cycleOrder, options);
}

test("cycle-log/v1 preserves occurrence identity, precise quantities, local days and nested order", () => {
  const { text, receipt } = apply(original);
  expect(receipt.sourceIndices).toEqual([1, 4, 2, 3, 0]);
  expect(receipt.moves).toBe(3);
  expect(receipt.referencesChecked).toBe(5);
  expect(receipt.rewrites).toHaveLength(10);
  expect(receipt.rewrites.filter((r) => r.path.endsWith("/resource/id"))).toEqual([
    { path: "/entry/0/resource/id", from: "1", to: "0" },
    { path: "/entry/1/resource/id", from: "4", to: "1" },
    { path: "/entry/4/resource/id", from: "0", to: "4" },
  ]);
  expect(text).toContain('"value":1.50');
  const entries = JSON.parse(text).entry;
  for (const [i, e] of entries.entries()) {
    expect(e.resource.id).toBe(String(i));
    expect(e.fullUrl).toBe("resource:" + i);
  }
  expect(entries[4].resource.subject.reference).toBe("resource:0");
  expect(entries[4].resource.code.coding).toEqual(JSON.parse(original).entry[0].resource.code.coding);
  expect(entries[1].resource.derivedFrom[0].reference).toBe("resource:3");
  const second = apply(text);
  expect(second.text).toBe(text);
  expect(second.receipt.moves).toBe(0);
  expect(second.receipt.rewrites).toHaveLength(0);
});

test("a reference follows the second of two otherwise identical observations even if both move", () => {
  const b = JSON.parse(original);
  b.entry.push({ fullUrl: "resource:5", resource: { resourceType: "Device", id: "5" } });
  const { text } = apply(JSON.stringify(b));
  expect(JSON.parse(text).entry[2].resource.derivedFrom[0].reference).toBe("resource:4");
});

test("only top-level paired IDs change, even when nested IDs happen to match", () => {
  const b = JSON.parse(original);
  const observation = b.entry[0].resource;
  observation.contained = [{ resourceType: "Patient", id: "0" }];
  observation.subject.reference = "#0";
  observation.identifier = [{ id: "0", value: "0" }];
  const moved = JSON.parse(apply(JSON.stringify(b)).text).entry[4].resource;
  expect(moved).toEqual({ ...observation, id: "4" });
});

test("stable REST references, external targets and contained scopes remain unchanged", () => {
  const b = JSON.parse(original);
  const p = "https://fhir.example.org/r4/";
  for (const [i, e] of b.entry.entries()) {
    e.fullUrl = p + e.resource.resourceType + "/" + i;
    if (e.resource.subject) e.resource.subject.reference = "Patient/1";
  }
  b.entry[4].resource.contained = [{ resourceType: "Observation", id: "c", subject: { reference: "#" } }];
  b.entry[4].resource.derivedFrom = [
    { reference: "#c" },
    { reference: "https://other.example/Observation/3" },
  ];
  const { text, receipt } = apply(JSON.stringify(b), { incidental: true, addresses: "stable" });
  expect(receipt.rewrites).toEqual([]);
  expect(JSON.parse(text).entry[1]).toEqual(b.entry[4]);
});

test("only declared, unambiguous, unsigned, order-insensitive collections can be normalized", () => {
  expect(() => apply(original, { incidental: false, addresses: "resource-index" } as any)).toThrow("Confirm");
  expect(() => apply(original, { incidental: true, addresses: "stable" })).toThrow("declaration");
  expect(() => apply(original.replace('"value":1.50', '"value":1.50,"value":1.5'))).toThrow("Duplicate");
  for (const edit of [
    (b: any) => (b.type = "document"),
    (b: any) => (b.signature = {}),
    (b: any) => (b.entry[0].resource.modifierExtension = [{}]),
    (b: any) => (b.entry[1].resource.extension = [{}]),
    (b: any) => (b.entry[0].resource.text = { div: "resource:2" }),
    (b: any) => (b.entry[1].resource.resourceType = "List"),
    (b: any) => (b.entry[0].fullUrl = "resource:1"),
    (b: any) => delete b.entry[1].resource.id,
    (b: any) => (b.entry[0].resource.id = "99"),
    (b: any) => (b.entry[0].resource._id = { id: "local" }),
    (b: any) => (b.entry[0].resource.subject.reference = "resource:9"),
    (b: any) => (b.entry[0].resource.subject.reference = "#missing"),
    (b: any) => (b.entry[0].resource.subject.reference = "Patient/1"),
  ]) {
    const b = JSON.parse(original);
    edit(b);
    expect(() => apply(JSON.stringify(b))).toThrow();
  }
  for (const bad of [
    [0, 1, 2, 3, 3],
    [0, 1],
    [1, 0, 2, 3, 4],
  ]) {
    expect(() => orderCollection(original, "test", () => bad, consent)).toThrow();
  }
});
