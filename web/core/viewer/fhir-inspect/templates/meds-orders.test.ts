import { describe, expect, test } from "bun:test";
import { detailFor, inspectBundle } from "../index.ts";
import { corpusResources, hiddenLeavesFor } from "../test-utils.ts";
import type { Fact, FactValue, ResourceDetail } from "../types.ts";
import { medsOrdersTemplates } from "./meds-orders.ts";

const TYPES = medsOrdersTemplates.flatMap((t) => t.types);
const all = corpusResources(TYPES);

const factText = (v: FactValue | undefined): string => {
  if (!v) return "";
  switch (v.kind) {
    case "ref":
      return v.ref.targetTitle || v.ref.display || v.ref.reference;
    case "list":
      return v.items.map(factText).join(", ");
    case "struct":
      return v.text ?? v.facts.map((f) => factText(f.value)).join("; ");
    default:
      return v.text;
  }
};
const fact = (d: ResourceDetail, label: string): Fact | undefined => d.facts.find((f) => f.label === label);
const find = (type: string, pred: (r: any) => boolean) => {
  const hit = all.find((x) => x.resource.resourceType === type && pred(x.resource));
  if (!hit) throw new Error(`no corpus ${type} matching predicate`);
  return { ...hit, detail: detailFor(hit.model, hit.key)!, summary: hit.model.byKey.get(hit.key)! };
};

describe("meds-orders templates", () => {
  test("corpus covers most types", () => {
    const seen = new Set(all.map((x) => x.resource.resourceType));
    for (const t of ["Medication", "MedicationRequest", "MedicationStatement", "Immunization", "ServiceRequest", "Procedure", "VisionPrescription", "Device", "DeviceUseStatement"]) {
      expect(seen.has(t)).toBe(true);
    }
  });

  test("every corpus resource: nothing hidden, ≥1 fact, real title, no template error", () => {
    const failures: string[] = [];
    for (const { file, model, key, resource } of all) {
      const missing = hiddenLeavesFor(model, key);
      if (missing.length) failures.push(`${file} ${key}: hidden ${missing.slice(0, 3).join("; ")}`);
      const d = detailFor(model, key)!;
      if (d.facts.length === 0) failures.push(`${file} ${key}: no facts`);
      if (d.sections.some((s) => s.title === "Template error")) failures.push(`${file} ${key}: template error ${d.sections.find((s) => s.title === "Template error")?.text}`);
      const s = model.byKey.get(key)!;
      if (!s.title || s.title === resource.resourceType) failures.push(`${file} ${key}: title "${s.title}"`);
    }
    expect(failures.slice(0, 20)).toEqual([]);
  }, 120_000);

  test("ServiceRequest doNotPerform=true → leading alert pill", () => {
    const { detail, summary } = find("ServiceRequest", (r) => r.doNotPerform === true);
    const f = detail.facts[0]!;
    expect(f.label).toBe("Do not perform");
    expect(f.value).toMatchObject({ kind: "pill", text: "Do not perform", tone: "alert", raw: true });
    expect(summary.headline).toContain("Do not perform");
    expect(detail.other.some((o) => o.path === "doNotPerform")).toBe(false);
  });

  test("VisionPrescription lens table has per-eye rows with signed sphere", () => {
    const { detail } = find("VisionPrescription", (r) => r.lensSpecification?.some((l: any) => l.cylinder != null));
    const lens = detail.sections.find((s) => s.title === "Lens specification")!;
    expect(lens.table!.columns.slice(0, 4)).toEqual(["Product", "Eye", "Sphere", "Cylinder"]);
    expect(lens.table!.rows.length).toBeGreaterThanOrEqual(2);
    const eyes = lens.table!.rows.map((r) => factText(r[1]));
    expect(eyes).toContain("right");
    expect(eyes).toContain("left");
    const sphere = lens.table!.rows[0]![2]!;
    expect(sphere.kind).toBe("number");
    expect(factText(sphere)).toMatch(/^[+-]?\d+\.\d\d$/);
    expect(detail.facts.some((f) => f.label === "Expires")).toBe(true);
  });

  test("MedicationRequest with medicationReference resolves the Medication title and builds a dosage table", () => {
    const { detail, summary, model, resource } = find(
      "MedicationRequest",
      (r) => typeof r.medicationReference?.reference === "string" && Array.isArray(r.dosageInstruction),
    );
    const med = fact(detail, "Medication")!;
    expect(med.value.kind).toBe("ref");
    if (med.value.kind === "ref" && med.value.ref.targetKey) {
      expect(summary.title).toBe(model.byKey.get(med.value.ref.targetKey)!.title);
    }
    const dosage = detail.sections.find((s) => s.title === "Dosage instructions")!;
    expect(dosage.table!.rows.length).toBe(resource.dosageInstruction.length);
    expect(dosage.table!.columns).toContain("Instructions");
  });

  test("Procedure mCODE radiotherapy extensions become a labelled section", () => {
    const { detail } = find("Procedure", (r) =>
      r.extension?.some((e: any) => String(e.url).endsWith("mcode-radiotherapy-dose-delivered-to-volume")),
    );
    const rt = detail.sections.find((s) => s.title === "Radiotherapy (mCODE)")!;
    const dose = rt.facts!.find((f) => f.label === "Dose delivered")!;
    expect(dose.value.kind).toBe("struct");
    const total = dose.value.kind === "struct" ? dose.value.facts.find((f) => f.label === "Total dose") : undefined;
    expect(total?.url).toBe("totalDoseDelivered");
    expect(total?.value).toMatchObject({ kind: "quantity" });
    expect(factText(total?.value)).toMatch(/Gy/);
    expect(detail.extensions.some((e) => String(e.url).endsWith("dose-delivered-to-volume"))).toBe(false);
  });

  test("Immunization: vaccine first, protocolApplied table", () => {
    const { detail } = find("Immunization", (r) => Array.isArray(r.protocolApplied) && r.protocolApplied.length > 0);
    expect(detail.facts[0]!.label).toBe("Vaccine");
    const proto = detail.sections.find((s) => s.title === "Protocol applied")!;
    expect(proto.table!.columns).toContain("Target disease");
  });

  test("Device property table and DeviceUseStatement title from resolved device", () => {
    const { detail } = find("Device", (r) => Array.isArray(r.property) && r.property.length > 0);
    const props = detail.sections.find((s) => s.title === "Properties")!;
    expect(props.table!.columns).toEqual(["Property", "Value"]);
    const dus = find("DeviceUseStatement", (r) => typeof r.device?.reference === "string");
    const ref = fact(dus.detail, "Device")!;
    if (ref.value.kind === "ref" && ref.value.ref.targetKey) {
      expect(dus.summary.title).toBe(dus.model.byKey.get(ref.value.ref.targetKey)!.title);
    }
  });
});

describe("meds-orders templates: R5 shapes", () => {
  const bundle = {
    resourceType: "Bundle",
    type: "collection",
    entry: [
      { fullUrl: "urn:uuid:med1", resource: { resourceType: "Medication", id: "med1", code: { coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "197361", display: "amlodipine 5 MG Oral Tablet" }] }, doseForm: { text: "tablet" }, ingredient: [{ item: { concept: { text: "amlodipine" } }, strengthRatio: { numerator: { value: 5, unit: "mg" }, denominator: { value: 1, unit: "tablet" } }, isActive: true }] } },
      { fullUrl: "urn:uuid:mr1", resource: { resourceType: "MedicationRequest", id: "mr1", status: "active", intent: "order", medication: { reference: { reference: "urn:uuid:med1" } }, reason: [{ concept: { text: "Hypertension" } }], dosageInstruction: [{ text: "1 tab daily", asNeeded: false, maxDosePerPeriod: [{ numerator: { value: 1 }, denominator: { value: 1, unit: "d" } }] }], dispenseRequest: { quantity: { value: 30, unit: "tablet" }, numberOfRepeatsAllowed: 3, dispenser: { display: "Corner pharmacy" } } } },
      { fullUrl: "urn:uuid:dev1", resource: { resourceType: "Device", id: "dev1", name: [{ value: "Pump X", type: "user-friendly-name", display: true }], type: [{ text: "Insulin pump" }], version: [{ type: { text: "firmware" }, value: "2.1" }], property: [{ type: { text: "Basal" }, valueQuantity: { value: 0.8, unit: "U/h" } }] } },
      { fullUrl: "urn:uuid:du1", resource: { resourceType: "DeviceUsage", id: "du1", status: "active", patient: { display: "Pat" }, device: { reference: { reference: "urn:uuid:dev1" } }, timingDateTime: "2025-01-01", reason: [{ reference: { display: "T1DM" } }] } },
      { fullUrl: "urn:uuid:p1", resource: { resourceType: "Procedure", id: "p1", status: "completed", code: { text: "Appendectomy" }, occurrenceDateTime: "2020-05-01", reason: [{ concept: { text: "Appendicitis" } }], performer: [{ actor: { display: "Dr A" }, function: { text: "surgeon" } }] } },
    ],
  };
  const model = inspectBundle(bundle);

  test("nothing hidden for synthetic R5 resources and titles resolve", () => {
    for (const s of model.summaries) {
      expect(hiddenLeavesFor(model, s.key)).toEqual([]);
      expect(s.title).not.toBe(s.resourceType);
    }
    const mr = model.summaries.find((s) => s.resourceType === "MedicationRequest")!;
    expect(mr.title).toBe("amlodipine 5 MG Oral Tablet");
    expect(mr.group?.key).toBe("http://www.nlm.nih.gov/research/umls/rxnorm|197361");
    expect(model.summaries.find((s) => s.resourceType === "DeviceUsage")!.title).toBe("Pump X");
    const d = detailFor(model, mr.key)!;
    expect(factText(fact(d, "Reason")?.value)).toBe("Hypertension");
    expect(d.sections.find((s) => s.title === "Dispense request")!.facts!.map((f) => f.label)).toEqual(["Quantity", "Refills allowed", "Dispenser"]);
    expect(d.other).toEqual([]);
  });
});
