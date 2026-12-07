import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FromBundleSafetyError } from "../../src/from-bundle.ts";
import { callCodecExport, encodeCodec, runCodec } from "../../src/host.ts";
import {
  canProject,
  fromBundle,
  FromBundleStrictError,
  GENETIC_PEDIGREE_FROM_BUNDLE,
  SHC2_GENETIC_PEDIGREE_BUNDLE_PROFILE,
} from "./from-bundle.ts";

const CODEC_DIR = new URL(".", import.meta.url).pathname;
const POS_DIR = join(CODEC_DIR, "profiles", "fixtures", "positive");
const NEG_DIR = join(CODEC_DIR, "profiles", "fixtures", "negative");
const EX_DIR = join(CODEC_DIR, "examples");
const WASM_BYTES = new Uint8Array(await Bun.file(new URL("./genetic-pedigree.wasm", import.meta.url)).arrayBuffer());
const WASM_MOD = await WebAssembly.compile(WASM_BYTES);

function loadJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

describe("genetic-pedigree from-bundle: closed positive fixtures, examples & WASM round-trip", () => {
  const posFiles = readdirSync(POS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  test("discovers positive fixtures", () => {
    expect(posFiles.length).toBeGreaterThanOrEqual(2);
  });

  for (const file of posFiles) {
    test(`strict fromBundle + genetic-pedigree.wasm round-trip: ${file}`, async () => {
      const bundle = loadJson(join(POS_DIR, file));
      const before = JSON.stringify(bundle);

      expect(canProject(bundle)).toBe(100);
      const res = fromBundle(bundle, { strict: true });

      expect(res.codecName).toBe("genetic-pedigree");
      expect(res.clinicalUnmapped).toEqual([]);
      expect(JSON.stringify(bundle)).toBe(before);

      const { bytes: wire1 } = await encodeCodec(WASM_MOD, res.model);
      expect(wire1.length).toBeGreaterThan(0);

      const decoded = await runCodec(WASM_MOD, wire1);
      expect(decoded.bundle?.resourceType).toBe("Bundle");
      expect(decoded.bundle?.meta?.profile).toContain(SHC2_GENETIC_PEDIGREE_BUNDLE_PROFILE);

      const enc2 = await callCodecExport(WASM_MOD, "shc_encode", JSON.stringify({ bundle: decoded.bundle }));
      expect(enc2.status).toBe(0);
      expect(Array.from(enc2.bytes)).toEqual(Array.from(wire1));
    });
  }

  const exampleFiles = readdirSync(EX_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  for (const file of exampleFiles) {
    test(`strict fromBundle on showcase example bundle: ${file}`, async () => {
      const card = loadJson(join(EX_DIR, file));
      const bundle = card.bundle as Record<string, unknown>;
      const res = fromBundle(bundle, { strict: true });
      expect(res.clinicalUnmapped).toEqual([]);
      const { bytes } = await encodeCodec(WASM_MOD, res.model);
      expect(bytes.length).toBeGreaterThan(0);
    });
  }

  test("negative closed fixtures are refused in strict mode", () => {
    const negFiles = readdirSync(NEG_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(negFiles.length).toBeGreaterThan(0);

    for (const file of negFiles) {
      const bundle = loadJson(join(NEG_DIR, file));
      expect(() => fromBundle(bundle, { strict: true })).toThrow();
    }
  });
});

describe("genetic-pedigree from-bundle: upstream R4 / mCODE / Genomics projection & honest accounting", () => {
  test("projects upstream FamilyMemberHistory + proband Variant + DiagnosticImplication without meta.profile", async () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:pat",
          resource: {
            resourceType: "Patient",
            id: "proband-1",
            name: [{ family: "Kowalski", given: ["Maya"] }],
            gender: "female",
            birthDate: "1986-04-12",
          },
        },
        {
          fullUrl: "urn:uuid:fmh-mom",
          resource: {
            resourceType: "FamilyMemberHistory",
            id: "mom",
            status: "completed",
            patient: { reference: "Patient/proband-1" },
            date: "2026-03-01",
            name: "Mother",
            relationship: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode", code: "NMTH", display: "natural mother" }],
            },
            bornDate: "1958-11-02",
            ageAge: { value: 67, unit: "yr", system: "http://unitsofmeasure.org", code: "a" },
            deceasedBoolean: false,
            condition: [
              {
                code: {
                  coding: [{ system: "http://snomed.info/sct", code: "254837009", display: "Malignant neoplasm of breast (disorder)" }],
                },
                onsetAge: { value: 52, system: "http://unitsofmeasure.org", code: "a" },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:fmh-dad",
          resource: {
            resourceType: "FamilyMemberHistory",
            id: "dad",
            status: "completed",
            patient: { reference: "Patient/proband-1" },
            date: "2026-03-01",
            relationship: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode", code: "FTH", display: "father" }],
            },
            condition: [
              {
                code: { coding: [{ system: "http://snomed.info/sct", code: "315619001", display: "Myocardial Infarction" }] },
                contributedToDeath: true,
                onsetAge: { value: 74, unit: "yr", system: "http://unitsofmeasure.org", code: "a" },
                note: [{ text: "Occurred while fishing" }],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:var-1",
          resource: {
            resourceType: "Observation",
            id: "brca1-var",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "69548-6" }] },
            subject: { reference: "Patient/proband-1" },
            effectiveDateTime: "2026-03-01",
            valueCodeableConcept: { coding: [{ system: "http://loinc.org", code: "LA9633-4", display: "Present" }] },
            component: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "48018-6" }] },
                valueCodeableConcept: {
                  coding: [{ system: "http://www.genenames.org/geneId", code: "HGNC:1100", display: "BRCA1" }],
                },
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "48004-6" }] },
                valueCodeableConcept: {
                  coding: [{ system: "http://varnomen.hgvs.org", code: "NM_007294.4:c.5266dupC" }],
                },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:imp-1",
          resource: {
            resourceType: "Observation",
            id: "brca1-imp",
            status: "final",
            code: { coding: [{ system: "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs", code: "diagnostic-implication" }] },
            subject: { reference: "Patient/proband-1" },
            derivedFrom: [{ reference: "Observation/brca1-var" }],
            component: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "53037-8" }] },
                valueCodeableConcept: { coding: [{ system: "http://loinc.org", code: "LA6668-3", display: "Pathogenic" }] },
              },
            ],
          },
        },
      ],
    };

    const snapshot = JSON.stringify(bundle);
    expect(GENETIC_PEDIGREE_FROM_BUNDLE.canProject(bundle)).toBe(75);

    const res = GENETIC_PEDIGREE_FROM_BUNDLE.fromBundle(bundle);
    expect(JSON.stringify(bundle)).toBe(snapshot);

    // Honest reporting: birthDate truncation, mom bornDate truncation, dad condition.note
    expect(res.clinicalUnmapped.some((u) => u.path === "birthDate")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.path === "bornDate")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.path === "condition[0].note")).toBe(true);

    // Encodes & decodes cleanly through real genetic-pedigree.wasm (respecting fhs-1: bornString + pedigree-age-years!)
    const { bytes } = await encodeCodec(WASM_MOD, res.model);
    const decoded = await runCodec(WASM_MOD, bytes);
    const resources = (decoded.bundle?.entry ?? []).map((e: any) => e.resource);
    const fmhs = resources.filter((r: any) => r.resourceType === "FamilyMemberHistory");
    const vars = resources.filter((r: any) => r.resourceType === "Observation");

    expect(fmhs.length).toBe(2);
    expect(fmhs[0].bornString).toBe("1958");
    expect(fmhs[0].ageAge).toBeUndefined();
    expect(fmhs[0].extension.some((ex: any) => ex.url.endsWith("pedigree-age-years"))).toBe(true);
    // Father inferred deceased from contributedToDeath: true
    expect(fmhs[1].deceasedBoolean).toBe(true);
    expect(fmhs[1].condition[0].contributedToDeath).toBe(true);
    // Variant joined with DiagnosticImplication
    expect(vars.length).toBe(1);
    expect(vars[0].component.some((c: any) => c.valueCodeableConcept?.text === "BRCA1")).toBe(true);
    expect(vars[0].component.some((c: any) => c.valueCodeableConcept?.text === "pathogenic")).toBe(true);
  });

  test("preserves remission Condition while excluding entered-in-error FMH, refuted Condition, and unmapped resources honestly", async () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:p",
          resource: { resourceType: "Patient", id: "p1", gender: "male", birthDate: "1990" },
        },
        {
          fullUrl: "urn:uuid:f1",
          resource: {
            resourceType: "FamilyMemberHistory",
            id: "good",
            status: "completed",
            patient: { reference: "Patient/p1" },
            date: "2026-01-10",
            relationship: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode", code: "MTH" }] },
          },
        },
        {
          fullUrl: "urn:uuid:f2",
          resource: {
            resourceType: "FamilyMemberHistory",
            id: "err",
            status: "entered-in-error",
            patient: { reference: "Patient/p1" },
            relationship: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode", code: "FTH" }] },
          },
        },
        {
          fullUrl: "urn:uuid:c1",
          resource: {
            resourceType: "Condition",
            id: "rem",
            clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "remission" }] },
            verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }] },
            code: { text: "Breast cancer" },
            subject: { reference: "Patient/p1" },
          },
        },
        {
          fullUrl: "urn:uuid:c2",
          resource: {
            resourceType: "Condition",
            id: "ref",
            clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }] },
            verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "refuted" }] },
            code: { text: "Ruled-out melanoma" },
            subject: { reference: "Patient/p1" },
          },
        },
        {
          fullUrl: "urn:uuid:m1",
          resource: {
            resourceType: "MedicationRequest",
            id: "rx1",
            status: "active",
            subject: { reference: "Patient/p1" },
          },
        },
      ],
    };

    const res = fromBundle(bundle);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "FamilyMemberHistory" && u.path === "status")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Condition" && u.path === "verificationStatus")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "MedicationRequest")).toBe(true);

    // Rule B: remission Condition survives projection AND WASM round-trip!
    const conds = res.model.bundle.entry.filter((e) => e.resource.resourceType === "Condition").map((e) => e.resource as any);
    expect(conds.length).toBe(1);
    expect(conds[0].clinicalStatus.coding[0].code).toBe("remission");

    const { bytes } = await encodeCodec(WASM_MOD, res.model);
    expect(bytes.length).toBeGreaterThan(0);
    const dec = await runCodec(WASM_MOD, bytes);
    const decConds = dec.bundle!.entry.filter((e: any) => e.resource.resourceType === "Condition").map((e: any) => e.resource);
    expect(decConds.length).toBe(1);
    expect(decConds[0].clinicalStatus.coding[0].code).toBe("remission");

    expect(() => fromBundle(bundle, { strict: true })).toThrow(FromBundleStrictError);
  });

  test("Rules A/B/C: omits recordedDate when source lacks dates, preserves remission cancer, and preserves custom HGNC:882 ATR", async () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:jenny",
          resource: { resourceType: "Patient", id: "jenny", gender: "female", birthDate: "1974-05-10" },
        },
        {
          fullUrl: "urn:uuid:cond-rem",
          resource: {
            resourceType: "Condition",
            id: "c-rem",
            clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "remission" }] },
            verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }] },
            code: { coding: [{ system: "http://snomed.info/sct", code: "254837009", display: "Malignant neoplasm of breast" }] },
            subject: { reference: "Patient/jenny" },
          },
        },
        {
          fullUrl: "urn:uuid:var-atr",
          resource: {
            resourceType: "Observation",
            id: "v-atr",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "69548-6" }] },
            subject: { reference: "Patient/jenny" },
            component: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "48018-6" }] },
                valueCodeableConcept: {
                  coding: [{ system: "http://www.genenames.org/geneId", code: "HGNC:882", display: "ATR" }],
                },
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "53037-8" }] },
                valueCodeableConcept: { coding: [{ system: "http://loinc.org", code: "LA26333-7", display: "Uncertain significance" }] },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:mom",
          resource: {
            resourceType: "FamilyMemberHistory",
            id: "mom",
            status: "completed",
            patient: { reference: "Patient/jenny" },
            relationship: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode", code: "MTH" }] },
            sex: { coding: [{ system: "http://hl7.org/fhir/administrative-gender", code: "female" }] },
          },
        },
      ],
    };

    const res = fromBundle(bundle);
    // Rule A: No synthetic 1970-01-01 date!
    const grp = res.model.bundle.entry.find((e) => e.resource.resourceType === "Group")!.resource as any;
    expect(grp.extension.some((x: any) => x.url.endsWith("pedigree-recorded-date"))).toBe(false);
    expect(JSON.stringify(res.model.bundle)).not.toContain("1970-01-01");
    expect(res.clinicalUnmapped.some((u) => u.path === "extension[pedigree-recorded-date]")).toBe(false);

    // Rule C: Custom HGNC:882 ATR preserved cleanly without unmapped drop!
    expect(res.clinicalUnmapped.some((u) => u.path === "component[48018-6]")).toBe(false);

    const { bytes } = await encodeCodec(WASM_MOD, res.model);
    const dec = await runCodec(WASM_MOD, bytes);
    const decGrp = dec.bundle!.entry.find((e: any) => e.resource.resourceType === "Group")!.resource;
    expect(decGrp.extension.some((x: any) => x.url.endsWith("pedigree-recorded-date"))).toBe(false);
    const decCond = dec.bundle!.entry.find((e: any) => e.resource.resourceType === "Condition")!.resource;
    expect(decCond.clinicalStatus.coding[0].code).toBe("remission");
    expect(decCond.recordedDate).toBeUndefined();
    const decVar = dec.bundle!.entry.find((e: any) => e.resource.resourceType === "Observation")!.resource;
    expect(decVar.effectiveDateTime).toBeUndefined();
    const geneComp = decVar.component.find((c: any) => c.code.coding[0].code === "48018-6");
    expect(geneComp.valueCodeableConcept.coding[0]).toEqual({
      system: "http://www.genenames.org/geneId",
      code: "HGNC:882",
      display: "ATR",
    });
    expect(geneComp.valueCodeableConcept.text).toBe("ATR");
  });

  test("refuses Bundles containing safety-critical modifierExtension with FromBundleSafetyError", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:p1",
          resource: { resourceType: "Patient", id: "p1", gender: "female" },
        },
        {
          fullUrl: "urn:uuid:f1",
          resource: {
            resourceType: "FamilyMemberHistory",
            status: "completed",
            modifierExtension: [{ url: "http://example.org/fhir/StructureDefinition/negated", valueBoolean: true }],
            patient: { reference: "Patient/p1" },
            relationship: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode", code: "MTH" }] },
          },
        },
      ],
    };
    expect(() => fromBundle(bundle)).toThrow(FromBundleSafetyError);
  });

  test("refuses multi-patient Bundles (including mismatched FamilyMemberHistory.patient)", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:p1",
          resource: { resourceType: "Patient", id: "p1", gender: "female" },
        },
        {
          fullUrl: "urn:uuid:f1",
          resource: {
            resourceType: "FamilyMemberHistory",
            status: "completed",
            patient: { reference: "Patient/p1" },
            relationship: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode", code: "MTH" }] },
          },
        },
        {
          fullUrl: "urn:uuid:f2",
          resource: {
            resourceType: "FamilyMemberHistory",
            status: "completed",
            patient: { reference: "Patient/other-patient" },
            relationship: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode", code: "FTH" }] },
          },
        },
      ],
    };

    expect(canProject(bundle)).toBe(0);
    expect(() => fromBundle(bundle)).toThrow(/Multi-patient|mismatched/i);
  });
});
