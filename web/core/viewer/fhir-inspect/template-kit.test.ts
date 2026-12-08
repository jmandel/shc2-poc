import { describe, expect, test } from "bun:test";
import { BundleIndex } from "./bundle-index.ts";
import { factValueText } from "./datatypes.ts";
import { TrackingCtx } from "./detail-ctx.ts";
import { titleFor } from "./registry.ts";
import {
  arr,
  choiceFacts,
  choiceKeys,
  choiceOf,
  codeGroup,
  codeableRefFact,
  col,
  extFact,
  extFacts,
  joinText,
  mergeValues,
  notesFact,
  objectFacts,
  push,
  refSection,
  statusFact,
  summary,
  tableSection,
  textFact,
} from "./template-kit.ts";
import { hiddenLeaves } from "./test-utils.ts";
import type { ResourceDetail } from "./types.ts";

function makeCtx(resource: any, peers: any[] = []) {
  const bundle = {
    resourceType: "Bundle",
    type: "collection",
    entry: [resource, ...peers].map((r) => ({
      fullUrl: r.id ? `${r.resourceType}/${r.id}` : undefined,
      resource: r,
    })),
  };
  const index = new BundleIndex(bundle, titleFor);
  return new TrackingCtx(resource, index);
}

function fakeDetail(ctx: TrackingCtx, facts = [] as any[], sections = [] as any[]): ResourceDetail {
  const { extensions, modifierExtensions } = ctx.extensionTrees();
  return {
    summary: {
      key: "Test/1",
      resourceType: String(ctx.resource.resourceType ?? "Test"),
      id: String(ctx.resource.id ?? "1"),
      fullUrl: "",
      category: "other",
      title: "Test",
      derived: false,
      refCount: 0,
    },
    facts,
    sections,
    refsOut: [],
    refsIn: [],
    other: ctx.residualFacts(),
    extensions,
    modifierExtensions,
    contained: [],
  };
}

describe("template-kit", () => {
  test("arr, push, joinText, mergeValues, summary, codeGroup", () => {
    expect(arr(null)).toEqual([]);
    expect(arr(undefined)).toEqual([]);
    expect(arr("x")).toEqual(["x"]);
    expect(arr([1, 2])).toEqual([1, 2]);

    expect(push(["a"], null, "b", undefined)).toEqual(["a", "b"]);
    expect(joinText("Order", "", null, false, "routine")).toBe("Order · routine");

    expect(mergeValues([null, undefined])).toBeNull();
    expect(mergeValues([{ kind: "text", text: "one" }])).toEqual({ kind: "text", text: "one" });
    expect(
      mergeValues([
        { kind: "list", items: [{ kind: "text", text: "a" }, { kind: "text", text: "b" }] },
        { kind: "text", text: "c" },
      ]),
    ).toEqual({
      kind: "list",
      items: [{ kind: "text", text: "a" }, { kind: "text", text: "b" }, { kind: "text", text: "c" }],
    });

    const s = summary({ title: "A", subtitle: "", headline: null, status: { text: "active", tone: "ok" } });
    expect(s).toEqual({ title: "A", status: { text: "active", tone: "ok" } });
    expect("subtitle" in s).toBe(false);

    expect(codeGroup({ coding: [{ system: "http://loinc.org", code: "1234-5", display: "Test" }] })).toEqual({
      key: "http://loinc.org|1234-5",
      label: "Test",
    });
  });

  test("choiceKeys, choiceOf, choiceFacts handle [x] suffixes and R5 bare base keys", () => {
    const r = {
      resourceType: "Observation",
      effectiveDateTime: "2026-01-15",
      valueQuantity: { value: 5.4, unit: "mg/dL" },
      asNeeded: true,
      effectiveNote: "should not match because EffectiveNote is not [x] on effective? wait: E is uppercase!",
    };
    expect(choiceKeys(r, "value")).toEqual(["valueQuantity"]);
    expect(choiceKeys(r, "asNeeded")).toEqual(["asNeeded"]);
    expect(choiceOf(r, "value")).toEqual({ value: 5.4, unit: "mg/dL" });

    const ctx = makeCtx({ resourceType: "Procedure", performedPeriod: { start: "2026-01-01", end: "2026-01-02" } });
    const facts = choiceFacts(ctx, "Performed", "performed");
    expect(facts).toHaveLength(1);
    expect(facts[0]!.label).toBe("Performed");
    expect(ctx.residualFacts()).toEqual([]);
  });

  test("codeableRefFact handles R4 split Code/Reference and R5 CodeableReference losslessly", () => {
    const cond = { resourceType: "Condition", id: "c1", code: { text: "Asthma" } };
    const r = {
      resourceType: "MedicationRequest",
      id: "mr1",
      reasonCode: [{ text: "Wheezing" }],
      reasonReference: [{ reference: "Condition/c1" }],
      reason: [{ concept: { text: "Bronchospasm" }, reference: { reference: "Condition/c1" } }],
    };
    const ctx = makeCtx(r, [cond]);
    const f = codeableRefFact(ctx, "Reason", "reason")!;
    expect(f.label).toBe("Reason");
    expect(factValueText(f.value)).toContain("Wheezing");
    expect(factValueText(f.value)).toContain("Bronchospasm");
    expect(factValueText(f.value)).toContain("Asthma");
    expect(hiddenLeaves(r, fakeDetail(ctx, [f]))).toEqual([]);
    expect(ctx.residualFacts()).toEqual([]);
  });

  test("tableSection drops empty columns, routes unmapped keys/extensions to Other, and hides nothing", () => {
    const r = {
      resourceType: "Immunization",
      id: "imm1",
      protocolApplied: [
        {
          doseNumberPositiveInt: 1,
          targetDisease: [{ text: "Measles" }],
          extension: [{ url: "http://example.org/proto-note", valueString: "catch-up" }],
        },
        {
          doseNumberString: "Booster",
          targetDisease: [{ text: "Mumps" }],
          extraFutureField: "r6-flag",
        },
      ],
    };
    const ctx = makeCtx(r);
    const sec = tableSection(
      ctx,
      "protocolApplied",
      "Protocol applied",
      [col("Series", "series"), col("Dose #", "doseNumber*"), col("Target disease", "targetDisease")],
      { tone: "ok" },
    )!;
    // "Series" is empty in every row → dropped; unmapped extension + extraFutureField → "Other"
    expect(sec.tone).toBe("ok");
    expect(sec.table!.columns).toEqual(["Dose #", "Target disease", "Other"]);
    expect(sec.table!.rows).toHaveLength(2);
    expect(factValueText(sec.table!.rows[0]![0]!)).toBe("1");
    expect(factValueText(sec.table!.rows[1]![0]!)).toBe("Booster");
    expect(factValueText(sec.table!.rows[0]![2]!)).toContain("catch-up");
    expect(factValueText(sec.table!.rows[1]![2]!)).toContain("r6-flag");
    expect(ctx.residualFacts()).toEqual([]);
    expect(hiddenLeaves(r, fakeDetail(ctx, [], [sec]))).toEqual([]);
  });

  test("tableSection returns null and does not consume when all items are primitives", () => {
    const r = { resourceType: "Organization", id: "o1", alias: ["General Hospital"] };
    const ctx = makeCtx(r);
    const sec = tableSection(ctx, "alias", "Aliases", [col("Name", "name")]);
    expect(sec).toBeNull();
    expect(ctx.residualFacts().map((f) => f.path)).toEqual(["alias"]);
  });

  test("statusFact, textFact, notesFact, objectFacts preserve every leaf", () => {
    const r = {
      resourceType: "DiagnosticReport",
      id: "dr1",
      status: "final",
      conclusion: "Normal sinus rhythm",
      note: [{ text: "First plain note" }, { text: "Authored note", time: "2026-03-01", authorString: "Dr. Lee" }],
      batch: { lotNumber: "LOT-42", expirationDate: "2027-06-01", unexpectedBatchKey: "keep-me" },
    };
    const ctx = makeCtx(r);
    const facts = push(
      [],
      statusFact(ctx, "Status", "status"),
      textFact(ctx, "Conclusion", "conclusion"),
      notesFact(ctx),
      ...objectFacts(ctx, "batch", [["Lot", "lotNumber"], ["Expires", "expirationDate"]]),
    );
    expect(facts[0]!.value).toEqual({ kind: "pill", text: "final", tone: "ok", raw: "final" });
    expect(facts[1]!.value).toEqual({ kind: "multiline", text: "Normal sinus rhythm" });
    expect(facts.some((f) => factValueText(f.value).includes("keep-me"))).toBe(true);
    expect(ctx.residualFacts()).toEqual([]);
    expect(hiddenLeaves(r, fakeDetail(ctx, facts))).toEqual([]);
  });

  test("extFact and extFacts preserve URLs and support subLabels and custom text", () => {
    const r = {
      resourceType: "Procedure",
      id: "p1",
      extension: [
        { url: "http://example.org/fhir/StructureDefinition/simple-ext", valueCode: "curative" },
        {
          url: "http://example.org/fhir/StructureDefinition/dose-to-volume",
          extension: [
            { url: "totalDoseDelivered", valueQuantity: { value: 5000, unit: "cGy" } },
            { url: "fractionsDelivered", valueUnsignedInt: 25 },
          ],
        },
      ],
    };
    const ctx = makeCtx(r);
    const f1 = extFact(ctx, "Intent", "simple-ext", "ok")!;
    const f2 = extFacts(ctx, "Dose delivered", "dose-to-volume", {
      subLabels: { totalDoseDelivered: "Total dose", fractionsDelivered: "Fractions" },
    });
    expect(f1.tone).toBe("ok");
    expect(f1.url).toContain("simple-ext");
    expect(f2).toHaveLength(1);
    expect(f2[0]!.value.kind).toBe("struct");
    if (f2[0]!.value.kind === "struct") {
      expect(f2[0]!.value.text).toBe("5000 cGy · 25");
      expect(f2[0]!.value.facts.map((x) => x.label)).toEqual(["Total dose", "Fractions"]);
    }
    const detail = fakeDetail(ctx, [f1, ...f2]);
    expect(detail.extensions).toEqual([]);
    expect(hiddenLeaves(r, detail)).toEqual([]);
  });

  test("refSection renders pure references as section pills and preserves extra fields", () => {
    const obs = { resourceType: "Observation", id: "o1", status: "final", code: { text: "Glucose" } };
    const r = {
      resourceType: "DiagnosticReport",
      id: "dr1",
      result: [{ reference: "Observation/o1", identifier: { system: "urn:oid:1.2.3", value: "ACC-9" } }],
    };
    const ctx = makeCtx(r, [obs]);
    const sec = refSection(ctx, "Results", "result")!;
    expect(sec.title).toBe("Results (1)");
    expect(sec.refs).toHaveLength(1);
    expect(sec.refs![0]!.targetTitle).toBe("Glucose");
    expect(ctx.residualFacts()).toEqual([]);
    expect(hiddenLeaves(r, fakeDetail(ctx, [], [sec]))).toEqual([]);
  });
});
