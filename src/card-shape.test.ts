import { describe, expect, test } from "bun:test";
import { compileShape, proposeClosure, profiles, type Bundle } from "./card-shape.ts";
import { issue, preview, referenceIssues } from "./card-issuer.ts";
import plan from "../tools/cards/example/doses.json";
import core from "../tools/cards/example/core.json";
import { cycleWindow } from "../tools/cards/recipes.ts";
import { measure } from "../tools/cards/measure.ts";

const original = plan as Bundle;
const shape = { ...core, closure: proposeClosure([original]) };
const assess = compileShape(shape);
const clone = () => structuredClone(original);
const encode = (b: Bundle) => measure(JSON.stringify({ bundle: b }), null);

describe("Independent card author", () => {
  test("strict derives from open and accepts the original in both modes", async () => {
    const pair = profiles(shape);
    expect(pair.strict.baseDefinition).toBe(pair.open.url);
    expect(assess(original).match).toBe("strict");
    for (const mode of ["open", "strict"] as const) {
      const { candidate, result } = await issue(original, assess, mode, [], encode);
      expect(candidate.bundle).toEqual(original);
      expect(result.version!).toBeLessThanOrEqual(25);
    }
  });
  for (const variant of [
    "extension",
    "extra coding first",
    "extra resource",
    "extra field",
    "primitive extension",
    "combined",
  ]) {
    test(variant + " is open only and decodes intact", async () => {
      const b = clone();
      const cp = b.entry[1]!.resource;
      const extension = [{ url: "https://other.example/extra", valueString: "retain" }];
      if (variant === "extension" || variant === "combined") cp.extension = extension;
      if (variant === "extra coding first" || variant === "combined")
        cp.vaccineCode.coding.unshift({ system: "urn:local", code: "A" });
      if (variant === "extra resource")
        b.entry.push({ resource: { resourceType: "Organization", name: "Example" } });
      if (variant === "extra field") cp.expirationDate = "2026-01-01";
      if (variant === "primitive extension") cp._status = { extension };
      expect(assess(b).match).toBe("open");
      await expect(issue(b, assess, "strict", [], encode)).rejects.toThrow("Cannot issue");
      const { candidate } = await issue(b, assess, "open", [], encode);
      expect(candidate.bundle).toEqual(b);
    });
  }
  test("missing required facts stop both modes before encoding", async () => {
    const b = clone();
    delete b.entry[1]!.resource.occurrenceDateTime;
    b.entry[1]!.resource.occurrenceString = "Date unknown";
    let invoked = false;
    for (const mode of ["strict", "open"] as const)
      await expect(
        issue(b, assess, mode, [], async () => {
          invoked = true;
        }),
      ).rejects.toThrow("Every dose");
    expect(invoked).toBe(false);
  });
  test("a destructive recipe is isolated and reassessed", async () => {
    const b = clone();
    await expect(
      issue(
        b,
        assess,
        "open",
        [
          {
            id: "bad",
            apply(x) {
              x.entry.splice(1);
              return { bundle: x, receipt: "removed all doses" };
            },
          },
        ],
        encode,
      ),
    ).rejects.toThrow("Cannot issue");
    expect(b).toEqual(original);
  });
  test("a long lot number still validates", async () => {
    const b = clone();
    let n = 123456;
    b.entry[1]!.resource.lotNumber = Array.from({ length: 9000 }, () =>
      String.fromCharCode(65 + (((n = (Math.imul(n, 1664525) + 1013904223) >>> 0) >>> 24) % 26)),
    ).join("");
    const { result } = await issue(b, assess, "strict", [], encode);
    expect(result.version).toBeNull();
  });
});

test("relative references stay on the referring server after thinning", () => {
  const bundle: Bundle = {
    resourceType: "Bundle",
    type: "collection",
    entry: [
      ...["a", "b"].map((host) => ({
        fullUrl: "https://" + host + ".example/fhir/Patient/1",
        resource: { resourceType: "Patient", id: "1" },
      })),
      {
        fullUrl: "https://b.example/fhir/Observation/2",
        resource: { resourceType: "Observation", subject: { reference: "Patient/1" } },
      },
    ],
  };
  const drop = (i: number) => ({ ...bundle, entry: bundle.entry.filter((_, j) => j !== i) });
  expect(referenceIssues(drop(0), bundle)).toEqual([]);
  expect(referenceIssues(drop(1), bundle)).toEqual(["Missing entry https://b.example/fhir/Patient/1"]);
});

test("window keeps the cutoff date, partial dates and non-series resources", () => {
  const b = clone();
  for (const effectiveDateTime of ["2025-11", "2025-12-30", "2025-12-31", "2026-01-01"])
    b.entry.push({ resource: { resourceType: "Observation", effectiveDateTime } });
  const p = preview(b, assess, [cycleWindow(2)]);
  expect(p.changes).toHaveLength(1);
  expect(p.bundle.entry.slice(original.entry.length).map((e) => e.resource.effectiveDateTime)).toEqual([
    "2025-11",
    "2025-12-31",
    "2026-01-01",
  ]);
  expect(p.bundle.meta.tag[0].code).toBe("SUBSETTED");
  expect(b.entry).toHaveLength(original.entry.length + 4);
});

describe("Structured card rules", () => {
  test("editing or repeating prose and reordering rules preserves constraint identity", () => {
    const requires = [...shape.requires].reverse().map((rule) => ({ ...rule, human: "Dose <check>" }));
    const { open } = profiles({ ...shape, requires });
    const constraints = open.differential.element[0]!.constraint;
    for (const rule of shape.requires) {
      expect(constraints.find((c) => c.key === "card-" + shape.id + "-" + rule.key)).toMatchObject({
        human: "Dose <check>",
        expression: rule.expression,
      });
    }
    expect(open.text.div).toContain("Dose &lt;check&gt;");
  });

  test("strict-only rules use the same fields and report their human text", () => {
    const rule = {
      key: "single-coding",
      human: "One coding per vaccine",
      expression: "entry.resource.ofType(Immunization).all(vaccineCode.coding.count() = 1)",
    };
    const custom = { ...shape, closure: { ...shape.closure, rules: [rule] } };
    expect(profiles(custom).strict.differential.element[0]!.constraint[0]).toMatchObject({
      ...rule,
      key: "card-vaccination-history-single-coding",
    });
    expect(compileShape(custom)(original)).toEqual({
      match: "open",
      coreIssues: [],
      strictIssues: [rule.human],
    });
  });

  test("invalid arrays, duplicate keys across modes and malformed rules fail before publication", () => {
    const rule = shape.requires[0]!;
    expect(() => profiles({ ...shape, requires: [] })).toThrow("nonempty array");
    expect(() => profiles({ ...shape, requires: {} as any })).toThrow("nonempty array");
    expect(() => profiles({ ...shape, closure: { ...shape.closure, rules: [rule] } })).toThrow(
      "Duplicate rule key",
    );
    expect(() => profiles({ ...shape, closure: { ...shape.closure, rules: {} as any } })).toThrow(
      "closure.rules",
    );
    for (const invalid of [
      { key: "auto-entries" },
      { key: "One patient" },
      { human: " " },
      { expression: "" },
    ]) {
      expect(() => profiles({ ...shape, requires: [{ ...rule, ...invalid }] })).toThrow();
    }
  });
});
