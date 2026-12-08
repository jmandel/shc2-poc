import { describe, expect, test } from "bun:test";
import { factValueText } from "../datatypes.ts";
import { detailFor, inspectBundle } from "../index.ts";
import { corpusResources, hiddenLeavesFor } from "../test-utils.ts";
import type { ResourceDetail } from "../types.ts";
import { clinicalTemplates } from "./clinical.ts";

const TYPES = clinicalTemplates.flatMap((t) => t.types);
const all = corpusResources(TYPES);

const summaryOf = (x: (typeof all)[number]) => x.model.summaries.find((s) => s.key === x.key)!;
const factText = (d: ResourceDetail, label: string) => {
  const f = d.facts.find((x) => x.label === label);
  return f ? factValueText(f.value) : undefined;
};
const find = (type: string, pred: (r: any) => boolean) => {
  const hit = all.find((x) => x.resource.resourceType === type && pred(x.resource));
  if (!hit) throw new Error(`no corpus ${type} matching predicate`);
  return { ...hit, detail: detailFor(hit.model, hit.key)!, summary: summaryOf(hit) };
};

describe("clinical templates", () => {
  test("corpus covers the clinical types", () => {
    const seen = new Set(all.map((x) => x.resource.resourceType));
    for (const t of ["Condition", "AllergyIntolerance", "FamilyMemberHistory", "Flag", "Goal", "BodyStructure"]) {
      expect(seen.has(t)).toBe(true);
    }
  });

  test("every corpus resource: nothing hidden, ≥1 fact, meaningful title", () => {
    const failures: string[] = [];
    for (const x of all) {
      const tag = `${x.file} ${x.key}`;
      const hidden = hiddenLeavesFor(x.model, x.key);
      if (hidden.length) failures.push(`${tag} hidden: ${hidden.slice(0, 3).join("; ")}`);
      const d = detailFor(x.model, x.key)!;
      if (d.facts.length === 0) failures.push(`${tag} no facts`);
      if (d.sections.some((s) => s.title === "Template error")) failures.push(`${tag} template error`);
      const s = summaryOf(x);
      if (!s.title || s.title === x.resource.resourceType) failures.push(`${tag} title "${s.title}"`);
    }
    expect(failures.slice(0, 20)).toEqual([]);
  }, 120_000);

  test("AllergyIntolerance: reaction table keeps substance, manifestation, severity and description per row", () => {
    const x = find("AllergyIntolerance", (r) => r.reaction?.[0]?.substance?.coding?.[0]?.display === "Hazelnut");
    expect(factText(x.detail, "Substance")).toBe("Allergy to nut");
    expect(factText(x.detail, "Criticality")).toBe("low");
    const sec = x.detail.sections.find((s) => s.title.startsWith("Reactions"))!;
    expect(sec.table!.columns).toEqual(["Substance", "Manifestation", "Severity", "Description"]);
    const row = sec.table!.rows[0]!.map(factValueText);
    expect(row).toEqual(["Hazelnut", "Coughing", "mild", "Only present when combined with birch pollen or eating apple"]);
    expect(x.detail.other.find((f) => f.path === "reaction")).toBeUndefined();
    expect(x.summary.status?.text).toBe("Active · Unconfirmed");
  });

  test("Condition: mCODE histology + stage table", () => {
    const x = find("Condition", (r) => r.extension?.some((e: any) => e.url.endsWith("mcode-histology-morphology-behavior")) && r.stage);
    expect(factText(x.detail, "Histology / morphology")).toContain("carcinoma");
    const stage = x.detail.sections.find((s) => s.title.startsWith("Stage"))!;
    expect(stage.table!.columns.slice(0, 1)).toEqual(["Summary"]);
    expect(x.detail.extensions.some((f) => f.url?.endsWith("mcode-histology-morphology-behavior"))).toBe(false);
    expect(x.summary.group?.key).toContain("http://snomed.info/sct|");
  });

  test("FamilyMemberHistory: pedigree variant fact + condition table with onset age", () => {
    const x = find("FamilyMemberHistory", (r) => r.extension?.some((e: any) => e.url.endsWith("pedigree-genetic-variant")) && r.condition?.some((c: any) => c.onsetAge));
    expect(x.detail.facts.find((f) => f.label === "Genetic variant")?.value.kind).toBe("struct");
    expect(factText(x.detail, "Relationship")).toBeTruthy();
    const conds = x.detail.sections.find((s) => s.title.startsWith("Conditions"))!;
    expect(conds.table!.columns).toContain("Onset");
    expect(x.detail.sections.find((s) => s.title === "Pedigree")!.facts!.some((f) => f.label === "Member index")).toBe(true);
    expect(x.detail.extensions.filter((f) => f.url?.includes("/pedigree-"))).toEqual([]);
  });

  test("Goal: target table renders measure and comparator detail", () => {
    const x = find("Goal", (r) => r.target?.some((t: any) => t.detailQuantity?.comparator === "<" && t.measure?.coding?.[0]?.code === "8480-6"));
    const sec = x.detail.sections.find((s) => s.title.startsWith("Targets"))!;
    expect(sec.table!.columns.slice(0, 2)).toEqual(["Measure", "Target"]);
    expect(sec.table!.rows[0]!.map(factValueText).slice(0, 2)).toEqual(["Systolic blood pressure", "<130 mmHg"]);
    expect(x.summary.headline).toContain("Systolic blood pressure <130 mmHg");
  });

  test("synthetic DetectedIssue + R5 AllergyIntolerance: tables keep row alignment, leftovers in Other", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "urn:uuid:p", resource: { resourceType: "Patient", id: "p", name: [{ family: "Doe" }] } },
        {
          fullUrl: "urn:uuid:di",
          resource: {
            resourceType: "DetectedIssue", id: "di", status: "final", severity: "high",
            code: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ActCode", code: "DRG", display: "Drug Interaction Alert" }] },
            patient: { reference: "urn:uuid:p" }, identifiedDateTime: "2024-02-01",
            implicated: [{ reference: "MedicationRequest/a" }, { reference: "MedicationRequest/b" }],
            detail: "Warfarin + aspirin",
            mitigation: [{ action: { text: "Stopped aspirin" }, date: "2024-02-02", extension: [{ url: "http://x/y", valueString: "zz-ext" }] }],
          },
        },
        {
          fullUrl: "urn:uuid:ai",
          resource: {
            resourceType: "AllergyIntolerance", id: "ai", criticality: "high",
            type: { coding: [{ system: "http://hl7.org/fhir/allergy-intolerance-type", code: "allergy" }] },
            code: { text: "Penicillin" }, patient: { reference: "urn:uuid:p" },
            participant: [{ function: { text: "author" }, actor: { reference: "urn:uuid:p" } }],
            reaction: [
              { manifestation: [{ concept: { text: "Hives" } }], severity: "moderate" },
              { manifestation: [{ concept: { text: "Anaphylaxis" } }], severity: "severe", exposureRoute: { text: "IV" } },
            ],
          },
        },
      ],
    };
    const model = inspectBundle(bundle);
    for (const key of ["urn:uuid:di", "urn:uuid:ai"]) {
      const k = model.summaries.find((s) => s.fullUrl === key)!.key;
      expect(hiddenLeavesFor(model, k)).toEqual([]);
    }
    const di = detailFor(model, model.summaries.find((s) => s.resourceType === "DetectedIssue")!.key)!;
    expect(di.summary.title).toBe("Drug Interaction Alert");
    expect(di.facts.find((f) => f.label === "Severity")?.tone).toBe("alert");
    const mit = di.sections.find((s) => s.title === "Mitigation")!.table!;
    expect(mit.columns).toEqual(["Action", "Date", "Other"]);
    expect(factValueText(mit.rows[0]![2]!)).toContain("zz-ext");
    const ai = detailFor(model, model.summaries.find((s) => s.resourceType === "AllergyIntolerance")!.key)!;
    expect(ai.summary.headline).toBe("high criticality · Hives, Anaphylaxis");
    expect(ai.facts.find((f) => f.label === "Criticality")?.tone).toBe("alert");
    const rx = ai.sections.find((s) => s.title.startsWith("Reactions"))!;
    expect(rx.tone).toBe("alert");
    expect(rx.table!.columns).toEqual(["Manifestation", "Severity", "Exposure route"]);
    expect(rx.table!.rows[1]![1]).toEqual({ kind: "pill", text: "severe", tone: "alert", raw: "severe" });
    expect(ai.sections.find((s) => s.title === "Participants")!.table!.rows[0]!.map(factValueText)).toEqual(["author", "Doe"]);
  });
});
