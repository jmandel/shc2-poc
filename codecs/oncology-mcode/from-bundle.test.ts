import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { callCodecExport } from "../../src/host.ts";
import {
  canProject,
  fromBundle,
  FromBundleStrictError,
  ONCOLOGY_MCODE_FROM_BUNDLE,
  SHC2_ONCOLOGY_MCODE_BUNDLE_PROFILE,
} from "./from-bundle.ts";

const DIR = fileURLToPath(new URL(".", import.meta.url));
const POS_DIR = join(DIR, "profiles", "fixtures", "positive");
const NEG_DIR = join(DIR, "profiles", "fixtures", "negative");

const wasmBytes = new Uint8Array(
  await Bun.file(new URL("./oncology-mcode.wasm", import.meta.url)).arrayBuffer(),
);
const wasmMod = await WebAssembly.compile(wasmBytes);

describe("oncology-mcode from-bundle", () => {
  test("exports conform to FromBundleProcessor contract", () => {
    expect(ONCOLOGY_MCODE_FROM_BUNDLE.codecName).toBe("oncology-mcode");
    expect(ONCOLOGY_MCODE_FROM_BUNDLE.canProject).toBe(canProject);
    expect(ONCOLOGY_MCODE_FROM_BUNDLE.fromBundle).toBe(fromBundle);
    expect(SHC2_ONCOLOGY_MCODE_BUNDLE_PROFILE).toBe(
      "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle",
    );
  });

  const posFiles = readdirSync(POS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  for (const f of posFiles) {
    test(`positive fixture ${f}: strict projection (0 clinicalUnmapped) + WASM round-trip + non-mutation`, async () => {
      const bundle = JSON.parse(readFileSync(join(POS_DIR, f), "utf8"));
      const snapshot = structuredClone(bundle);

      expect(canProject(bundle)).toBe(100);

      const res = fromBundle(bundle, { strict: true });
      expect(res.codecName).toBe("oncology-mcode");
      expect(res.clinicalUnmapped).toEqual([]);
      expect(res.mappedEntries).toBe(res.sourceEntries);

      // Verify zero input mutation
      expect(bundle).toEqual(snapshot);

      // Verify real WASM encode -> decode -> re-encode idempotence
      const enc1 = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(res.model));
      expect(enc1.status).toBe(0);
      const dec1 = await callCodecExport(wasmMod, "shc_decode", enc1.bytes);
      expect(dec1.status).toBe(0);
      const enc2 = await callCodecExport(wasmMod, "shc_encode", new TextDecoder().decode(dec1.bytes));
      expect(enc2.status).toBe(0);
      expect(enc2.bytes).toEqual(enc1.bytes);
    });
  }

  const negFiles = readdirSync(NEG_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  for (const f of negFiles) {
    test(`negative fixture ${f}: rejected in strict mode`, () => {
      const bundle = JSON.parse(readFileSync(join(NEG_DIR, f), "utf8"));
      expect(() => fromBundle(bundle, { strict: true })).toThrow(FromBundleStrictError);
    });
  }

  test("projects upstream mCODE STU4 Bundle without meta.profile reliance, honestly accounting unmapped items, and encodes via WASM", async () => {
    const upstreamMcode = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:pat-1",
          resource: {
            resourceType: "Patient",
            id: "pat-1",
            text: { status: "generated", div: "<div xmlns=\"http://www.w3.org/1999/xhtml\">Jenny M</div>" },
            identifier: [{ system: "http://hospital.example.org/mrn", value: "MRN-42" }],
            name: [{ family: "M", given: ["Jenny"] }],
            telecom: [{ system: "phone", value: "555-0199" }],
            gender: "female",
            birthDate: "1965-03-10",
          },
        },
        {
          fullUrl: "urn:uuid:prac-1",
          resource: {
            resourceType: "Practitioner",
            id: "prac-1",
            name: [{ prefix: ["Dr."], given: ["Owen"], family: "Oncologist" }],
            telecom: [{ system: "phone", value: "555-0123" }],
          },
        },
        {
          fullUrl: "urn:uuid:cond-primary",
          resource: {
            resourceType: "Condition",
            id: "cond-primary",
            extension: [
              {
                url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-histology-morphology-behavior",
                valueCodeableConcept: {
                  coding: [{ system: "http://snomed.info/sct", code: "82711006", display: "Infiltrating duct carcinoma" }],
                },
              },
            ],
            clinicalStatus: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }],
            },
            verificationStatus: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }],
            },
            category: [
              { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-category", code: "problem-list-item" }] },
            ],
            code: {
              coding: [{ system: "http://snomed.info/sct", code: "254837009", display: "Malignant neoplasm of breast" }],
            },
            subject: { reference: "Patient/pat-1" },
            onsetDateTime: "2024-03-16T08:30:00Z",
            asserter: { reference: "Practitioner/prac-1" },
          },
        },
        {
          fullUrl: "urn:uuid:cond-sec",
          resource: {
            resourceType: "Condition",
            id: "cond-sec",
            extension: [
              {
                url: "http://hl7.org/fhir/StructureDefinition/condition-related",
                valueReference: { reference: "Condition/cond-primary" },
              },
            ],
            clinicalStatus: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }],
            },
            verificationStatus: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }],
            },
            code: {
              coding: [{ system: "http://snomed.info/sct", code: "94225005", display: "Secondary malignant neoplasm of brain" }],
            },
            subject: { reference: "Patient/pat-1" },
            onsetDateTime: "2024-06-01",
          },
        },
        {
          fullUrl: "urn:uuid:cond-htn",
          resource: {
            resourceType: "Condition",
            id: "cond-htn",
            clinicalStatus: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }],
            },
            code: { coding: [{ system: "http://snomed.info/sct", code: "38341003", display: "Hypertension" }] },
            subject: { reference: "Patient/pat-1" },
          },
        },
        {
          fullUrl: "urn:uuid:obs-ecog",
          resource: {
            resourceType: "Observation",
            id: "obs-ecog",
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "survey" }] }],
            code: { coding: [{ system: "http://loinc.org", code: "89247-1", display: "ECOG Performance Status score" }] },
            subject: { reference: "Patient/pat-1" },
            effectiveDateTime: "2024-04-01",
            valueInteger: 1,
            method: { coding: [{ system: "http://snomed.info/sct", code: "5880005", display: "Clinical examination" }] },
          },
        },
        {
          fullUrl: "urn:uuid:obs-tmb",
          resource: {
            resourceType: "Observation",
            id: "obs-tmb",
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "laboratory" }] }],
            code: { coding: [{ system: "http://loinc.org", code: "94076-7" }] },
            subject: { reference: "Patient/pat-1" },
            effectiveDateTime: "2024-04-01",
            valueQuantity: { value: 14.5, system: "http://unitsofmeasure.org", code: "1/1000000{Base}" },
          },
        },
        {
          fullUrl: "urn:uuid:obs-var",
          resource: {
            resourceType: "Observation",
            id: "obs-var",
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "laboratory" }] }],
            code: { coding: [{ system: "http://loinc.org", code: "69548-6" }] },
            subject: { reference: "Patient/pat-1" },
            effectiveDateTime: "2024-04-01",
            valueCodeableConcept: { coding: [{ system: "http://loinc.org", code: "LA9633-4", display: "Present" }] },
            component: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "48018-6" }] },
                valueCodeableConcept: { coding: [{ system: "http://www.genenames.org", code: "HGNC:3236", display: "EGFR" }] },
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "48005-3", display: "Amino acid change (pHGVS)" }] },
                valueCodeableConcept: { text: "p.L858R" },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:med-req",
          resource: {
            resourceType: "MedicationRequest",
            id: "med-req",
            extension: [
              {
                url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent",
                valueCodeableConcept: {
                  coding: [{ system: "http://snomed.info/sct", code: "373808002", display: "Curative - procedure intent" }],
                },
              },
            ],
            status: "active",
            intent: "order",
            medicationCodeableConcept: {
              coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "84857", display: "anastrozole" }],
            },
            subject: { reference: "Patient/pat-1" },
            authoredOn: "2024-05-01",
            reasonReference: [{ reference: "Condition/cond-primary" }],
            dosageInstruction: [{ text: "1mg PO daily" }],
          },
        },
        {
          fullUrl: "urn:uuid:obs-wbc",
          resource: {
            resourceType: "Observation",
            id: "obs-wbc",
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "laboratory" }] }],
            code: { coding: [{ system: "http://loinc.org", code: "6690-2", display: "Leukocytes [#/volume] in Blood" }] },
            subject: { reference: "Patient/pat-1" },
            valueQuantity: { value: 6.1, unit: "10*3/uL" },
          },
        },
      ],
    };

    const snap = structuredClone(upstreamMcode);
    expect(canProject(upstreamMcode)).toBeGreaterThanOrEqual(80);

    const res = fromBundle(upstreamMcode);
    expect(upstreamMcode).toEqual(snap);

    // Check honest unmapped accounting
    const paths = res.clinicalUnmapped.map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}`);
    expect(paths).toContain("Patient.telecom");
    expect(paths).toContain("Condition.extension");
    expect(paths).toContain("Condition.onsetDateTime");
    expect(paths).toContain("Condition"); // hypertension comorbidity
    expect(paths).toContain("Observation.method"); // ECOG method
    expect(paths).toContain("Observation.valueQuantity"); // TMB quantitative flattening
    expect(paths).toContain("Observation.component[1]"); // pHGVS extra component
    expect(paths).toContain("MedicationRequest.dosageInstruction");
    expect(paths).toContain("Observation"); // WBC general lab

    // Real WASM encode -> decode round-trip!
    const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(res.model));
    expect(enc.status).toBe(0);
    const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
    expect(dec.status).toBe(0);

    // Strict mode must refuse lossy upstream bundle
    expect(() => fromBundle(upstreamMcode, { strict: true })).toThrow(FromBundleStrictError);
  });

  test("refuses multi-patient Bundles and Bundles without a primary cancer Condition", () => {
    const multiPatient = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:1",
          resource: {
            resourceType: "Patient",
            id: "p1",
            name: [{ family: "A", given: ["One"] }],
            gender: "male",
            birthDate: "1960-01-01",
          },
        },
        {
          fullUrl: "urn:uuid:2",
          resource: {
            resourceType: "Patient",
            id: "p2",
            name: [{ family: "B", given: ["Two"] }],
            gender: "female",
            birthDate: "1962-01-01",
          },
        },
        {
          fullUrl: "urn:uuid:3",
          resource: {
            resourceType: "Condition",
            code: { coding: [{ system: "http://snomed.info/sct", code: "254837009", display: "Malignant neoplasm of breast" }] },
            subject: { reference: "Patient/p1" },
            onsetDateTime: "2024-01-01",
          },
        },
      ],
    };
    expect(canProject(multiPatient)).toBe(0);
    expect(() => fromBundle(multiPatient)).toThrow();

    const noCancerCondition = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:1",
          resource: {
            resourceType: "Patient",
            id: "p1",
            name: [{ family: "A", given: ["One"] }],
            gender: "male",
            birthDate: "1960-01-01",
          },
        },
        {
          fullUrl: "urn:uuid:2",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "Patient/p1" },
          },
        },
      ],
    };
    expect(canProject(noCancerCondition)).toBe(0);
    expect(() => fromBundle(noCancerCondition)).toThrow();
  });
});
