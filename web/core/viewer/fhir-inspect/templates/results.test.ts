import { describe, expect, test } from "bun:test";
import { detailFor, inspectBundle } from "../index.ts";
import { corpusResources, hiddenLeavesFor } from "../test-utils.ts";
import { interpretationTone, obsValueText } from "./results.ts";

const TYPES = ["Observation", "DiagnosticReport", "ImagingStudy"] as const;
const all = corpusResources(TYPES);

const factText = (v: any): string => v?.text ?? v?.ref?.reference ?? "";

describe("results templates (corpus)", () => {
  test("corpus has every type", () => {
    for (const t of TYPES) expect(all.some((x) => x.resource.resourceType === t)).toBe(true);
  });

  test("nothing hidden, ≥1 fact, meaningful title for every corpus resource", () => {
    const failures: string[] = [];
    for (const { file, model, key, resource } of all) {
      const missing = hiddenLeavesFor(model, key);
      if (missing.length) failures.push(`${file} ${key} hidden: ${missing.slice(0, 3).join("; ")}`);
      const d = detailFor(model, key)!;
      if (d.facts.length === 0) failures.push(`${file} ${key}: no facts`);
      if (d.summary.title === resource.resourceType) failures.push(`${file} ${key}: bare title`);
      if (d.sections.some((s) => s.title === "Template error")) failures.push(`${file} ${key}: template error`);
    }
    expect(failures.slice(0, 20)).toEqual([]);
  }, 120_000);
});

describe("results templates (known examples)", () => {
  test("lab Observation: value fact, LOINC group, numeric, reference-range table", () => {
    const x = all.find((r) => r.file.includes("fhir-generic/examples/lab-bmp-cbc") && r.key === "Observation/obs-na")!;
    const d = detailFor(x.model, x.key)!;
    expect(d.summary.group?.key).toBe("http://loinc.org|2951-2");
    expect(d.summary.numeric).toEqual({ value: 140, unit: "mmol/L" });
    expect(d.facts[0]!.label).toBe("Value");
    expect(factText(d.facts[0]!.value)).toBe("140 mmol/L");
    const rr = d.sections.find((s) => s.title === "Reference range")!;
    expect(rr.table!.columns).toEqual(["Low", "High"]);
    expect(rr.table!.rows[0]!.map(factText)).toEqual(["136 mmol/L", "145 mmol/L"]);
  });

  test("blood-pressure Observation: components table and warn-toned interpretation", () => {
    const x = all.find((r) => r.file.includes("bp-smbp/examples/controlled-30d") && r.resource.code?.text === "Overall Average Blood Pressure")!;
    const d = detailFor(x.model, x.key)!;
    const comp = d.sections.find((s) => s.title.startsWith("Components"))!;
    expect(comp.table!.columns.slice(0, 2)).toEqual(["Code", "Value"]);
    expect(comp.table!.rows[0]!.map(factText)).toEqual(["Systolic blood pressure", "124 mmHg"]);
    expect(d.facts.find((f) => f.label === "Interpretation")?.tone).toBe("warn");
    expect(d.summary.headline).toContain("Systolic blood pressure: 124 mmHg");
  });

  test("ECG SampledData: summary section with sample count and rate, data as binary", () => {
    const x = all.find((r) => r.file.includes("ecg-strip/examples/afib") && r.resource.valueSampledData)!;
    const d = detailFor(x.model, x.key)!;
    const sd = d.sections.find((s) => s.title === "Sampled data")!;
    const byLabel = Object.fromEntries(sd.facts!.map((f) => [f.label, f.value]));
    expect((byLabel.Samples as any).value).toBeGreaterThan(100);
    expect(factText(byLabel.Rate)).toMatch(/Hz$/);
    expect(byLabel.Data!.kind).toBe("binary");
    expect(d.summary.headline).toMatch(/^Sampled data · [\d,]+ samples/);
  });

  test("DiagnosticReport: conclusion section and result pills", () => {
    const x = all.find((r) => r.resource.resourceType === "DiagnosticReport" && r.resource.conclusion && r.resource.result?.length > 3)!;
    const d = detailFor(x.model, x.key)!;
    const concl = d.sections.find((s) => s.title === "Conclusion")!;
    expect(concl.facts![0]!.value).toEqual({ kind: "multiline", text: x.resource.conclusion });
    const res = d.sections.find((s) => s.title.startsWith("Results"))!;
    expect(res.refs!.length).toBe(x.resource.result.length);
    expect(res.refs!.some((r) => r.targetKey)).toBe(true);
  });
});

describe("results templates (synthetic)", () => {
  const bundle = {
    resourceType: "Bundle",
    type: "collection",
    entry: [
      {
        fullUrl: "urn:uuid:is1",
        resource: {
          resourceType: "ImagingStudy",
          id: "is1",
          status: "available",
          modality: [{ system: "http://dicom.nema.org/resources/ontology/DCM", code: "CT" }],
          started: "2026-01-02T10:00:00Z",
          numberOfSeries: 2,
          numberOfInstances: 3,
          description: "CT chest without contrast",
          endpoint: [{ reference: "Endpoint/pacs" }],
          series: [
            {
              uid: "2.16.124.113543.1",
              number: 1,
              modality: { system: "http://dicom.nema.org/resources/ontology/DCM", code: "CT" },
              description: "Axial",
              numberOfInstances: 2,
              bodySite: { system: "http://snomed.info/sct", code: "51185008", display: "Thorax" },
              instance: [
                { uid: "2.16.124.113543.1.1", number: 1, sopClass: { system: "urn:ietf:rfc:3986", code: "urn:oid:1.2.840.10008.5.1.4.1.1.2" } },
                { uid: "2.16.124.113543.1.2", number: 2, sopClass: { system: "urn:ietf:rfc:3986", code: "urn:oid:1.2.840.10008.5.1.4.1.1.2" }, title: "Key image" },
              ],
            },
            { uid: "2.16.124.113543.2", number: 2, modality: { system: "http://dicom.nema.org/resources/ontology/DCM", code: "SR" }, numberOfInstances: 1, extension: [{ url: "http://example.org/x", valueString: "series-ext" }] },
          ],
        },
      },
      {
        fullUrl: "urn:uuid:dr1",
        resource: {
          resourceType: "DiagnosticReport",
          id: "dr1",
          status: "final",
          code: { text: "CT chest report" },
          effectiveDateTime: "2026-01-02",
          conclusion: "No acute findings.\nStable 4 mm nodule.",
          conclusionCode: [{ coding: [{ system: "http://snomed.info/sct", code: "281900007", display: "No abnormality detected" }] }],
          presentedForm: [{ contentType: "application/pdf", data: "A".repeat(2000), title: "Report PDF" }],
          imagingStudy: [{ reference: "urn:uuid:is1" }],
        },
      },
      {
        fullUrl: "urn:uuid:o1",
        resource: {
          resourceType: "Observation",
          id: "o1",
          status: "final",
          code: { coding: [{ system: "http://loinc.org", code: "2823-3", display: "Potassium" }] },
          valueQuantity: { value: 6.8, unit: "mmol/L", system: "http://unitsofmeasure.org", code: "mmol/L" },
          interpretation: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation", code: "HH" }] }],
          component: [{ code: { text: "Hemolysis" }, dataAbsentReason: { text: "not asked" }, id: "c1" }],
          hasMember: [{ reference: "urn:uuid:dr1" }, { identifier: { system: "urn:x", value: "y" }, display: "external" }],
        },
      },
    ],
  };
  const model = inspectBundle(bundle);

  test("ImagingStudy: series table + per-series instance children, nothing hidden", () => {
    const d = detailFor(model, model.summaries[0]!.key)!;
    expect(d.summary.title).toBe("CT chest without contrast");
    expect(d.summary.headline).toBe("2 series · 3 instances");
    const series = d.sections.find((s) => s.title.startsWith("Series"))!;
    expect(series.table!.columns).toEqual(["#", "Modality", "Body site", "Description", "Instances", "UID", "Other"]);
    expect(series.children![0]!.table!.rows.length).toBe(2);
    expect(d.other).toEqual([]);
    expect(hiddenLeavesFor(model, model.summaries[0]!.key)).toEqual([]);
  });

  test("DiagnosticReport: multiline conclusion, presentedForm as binary, nothing hidden", () => {
    const key = model.summaries[1]!.key;
    const d = detailFor(model, key)!;
    expect(d.summary.headline).toBe("No acute findings.");
    const pf = d.sections.find((s) => s.title === "Presented form")!;
    expect(JSON.stringify(pf)).toContain('"kind":"binary"');
    expect(hiddenLeavesFor(model, key)).toEqual([]);
  });

  test("Observation: critical interpretation → alert; refs with identifiers stay lossless", () => {
    const key = model.summaries[2]!.key;
    const d = detailFor(model, key)!;
    expect(d.facts[0]!.tone).toBe("alert");
    expect(d.summary.headline).toBe("6.8 mmol/L · HH");
    expect(hiddenLeavesFor(model, key)).toEqual([]);
  });

  test("helpers", () => {
    expect(interpretationTone([{ coding: [{ code: "N" }] }])).toBe("ok");
    expect(interpretationTone([{ coding: [{ code: "L" }] }])).toBe("warn");
    expect(interpretationTone(undefined)).toBeUndefined();
    expect(obsValueText({ valueRatio: { numerator: { value: 1 }, denominator: { value: 40 } } })).toBe("1 / 40");
    expect(obsValueText({ valueBoolean: false })).toBe("No");
  });
});
