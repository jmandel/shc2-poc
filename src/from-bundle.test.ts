import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildBundleRefMap,
  checkResourceNarrative,
  recordStructuralMeta,
  type FromBundleIgnoredItem,
  type FromBundleUnmappedItem,
} from "./from-bundle.ts";
import { IPS_FROM_BUNDLE } from "../codecs/ips-full/from-bundle.ts";
import { BP_SMBP_FROM_BUNDLE } from "../codecs/bp-smbp/from-bundle.ts";
import { CGM_AGP_FROM_BUNDLE } from "../codecs/cgm-agp/from-bundle.ts";
import {
  decodePayload as decodeIps,
  encodeModel as encodeIps,
  loadModule as loadIpsModule,
  ST as IPS_ST,
} from "../codecs/ips-full/codec-host.ts";
import {
  decodeInput as decodeBp,
  encodeModel as encodeBp,
  loadModule as loadBpModule,
  ST as BP_ST,
} from "../codecs/bp-smbp/codec-host.ts";
import {
  decodeInput as decodeCgm,
  encodeModel as encodeCgm,
  loadModule as loadCgmModule,
  ST as CGM_ST,
} from "../codecs/cgm-agp/codec-host.ts";

const REPO_ROOT = join(import.meta.dir, "..");

function loadJson(relPath: string): any {
  return JSON.parse(readFileSync(join(REPO_ROOT, relPath), "utf8"));
}

describe("shared from-bundle helpers", () => {
  test("buildBundleRefMap resolves fullUrl, ResourceType/id, absolute URLs, and contained #id", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "document",
      entry: [
        {
          fullUrl: "urn:uuid:pat-1",
          resource: { resourceType: "Patient", id: "p1" },
        },
        {
          fullUrl: "https://ehr.example/fhir/Medication/med-42",
          resource: { resourceType: "Medication", id: "med-42", code: { text: "Lisinopril" } },
        },
        {
          fullUrl: "resource:2",
          resource: {
            resourceType: "MedicationStatement",
            id: "ms1",
            contained: [{ resourceType: "Medication", id: "inner-med", code: { text: "Aspirin" } }],
          },
        },
      ],
    };

    const refMap = buildBundleRefMap(bundle);
    expect(refMap.entries.length).toBe(3);
    expect(refMap.resolve("urn:uuid:pat-1")?.entryIndex).toBe(0);
    expect(refMap.resolve({ reference: "Patient/p1" })?.entryIndex).toBe(0);
    expect(refMap.resolve("Medication/med-42")?.entryIndex).toBe(1);
    expect(refMap.resolve("https://other.example/fhir/Medication/med-42/_history/3")?.entryIndex).toBe(1);
    expect(refMap.resolve("resource:2")?.entryIndex).toBe(2);

    const contained = refMap.resolve("#inner-med", bundle.entry[2]!.resource as Record<string, unknown>);
    expect(contained?.entryIndex).toBe(-1);
    expect(contained?.resourceType).toBe("Medication");
    expect((contained?.resource.code as { text?: string })?.text).toBe("Aspirin");
  });

  test("checkResourceNarrative routes generated/empty to structuralIgnored and additional/extensions to clinicalUnmapped", () => {
    const unmapped: FromBundleUnmappedItem[] = [];
    const ignored: FromBundleIgnoredItem[] = [];

    checkResourceNarrative(
      {
        resourceType: "Patient",
        text: { status: "generated", div: "<div>Auto-generated summary</div>" },
      },
      0,
      unmapped,
      ignored,
    );
    checkResourceNarrative(
      {
        resourceType: "Condition",
        text: { status: "empty", div: "<div/>" },
      },
      1,
      unmapped,
      ignored,
    );
    checkResourceNarrative(
      {
        resourceType: "Condition",
        text: {
          status: "additional",
          div: "<div xmlns='http://www.w3.org/1999/xhtml'><p>Clinician addendum: monitor closely after travel.</p></div>",
        },
      },
      2,
      unmapped,
      ignored,
    );
    checkResourceNarrative(
      {
        resourceType: "AllergyIntolerance",
        text: { status: "extensions", div: "<div>Extra reaction detail in narrative</div>" },
      },
      3,
      unmapped,
      ignored,
    );

    expect(ignored.length).toBe(2);
    expect(ignored[0]!.reason).toContain("Generated narrative ignored");
    expect(unmapped.length).toBe(2);
    expect(unmapped[0]!.entryIndex).toBe(2);
    expect(unmapped[0]!.reason).toContain("status: additional");
    expect(unmapped[0]!.summary).toContain("Clinician addendum: monitor closely after travel.");
    expect(unmapped[1]!.reason).toContain("status: extensions");
  });

  test("recordStructuralMeta records meta fields and narrativeLink extension", () => {
    const ignored: FromBundleIgnoredItem[] = [];
    recordStructuralMeta(
      {
        resourceType: "Condition",
        meta: {
          versionId: "2",
          lastUpdated: "2026-04-01T12:00:00Z",
          source: "#srv",
          profile: ["http://hl7.org/fhir/uv/ips/StructureDefinition/Condition-uv-ips"],
        },
        extension: [
          {
            url: "http://hl7.org/fhir/StructureDefinition/narrativeLink",
            valueUrl: "urn:uuid:comp#cond-1",
          },
        ],
      },
      4,
      ignored,
    );

    expect(ignored.length).toBe(2);
    expect(ignored[0]!.path).toBe("meta");
    expect(ignored[0]!.reason).toContain("versionId");
    expect(ignored[0]!.reason).toContain("lastUpdated");
    expect(ignored[0]!.reason).toContain("source");
    expect(ignored[0]!.reason).toContain("profile");
    expect(ignored[1]!.path).toBe("extension");
  });
});

describe("ips-full fromBundle processor", () => {
  test("round-trips decoded FHIR Bundles from real ips-full examples through ips-full.wasm", async () => {
    const mod = await loadIpsModule();
    const examples = [
      "codecs/ips-full/examples/ed-trauma-transfer.model.json",
      "codecs/ips-full/examples/epatient-dave.model.json",
      "codecs/ips-full/examples/oncology-traveler.model.json",
      "codecs/ips-full/examples/us-polypharmacy-ips.model.json",
    ];

    for (const relPath of examples) {
      const origModel = loadJson(relPath);
      const enc1 = encodeIps(mod, origModel);
      expect(enc1.status).toBe(IPS_ST.OK);

      const dec1 = decodeIps(mod, enc1.bytes);
      expect(dec1.status).toBe(IPS_ST.OK);
      const bundle = dec1.json;
      const snapshot = JSON.stringify(bundle);

      expect(IPS_FROM_BUNDLE.canProject(bundle)).toBeGreaterThanOrEqual(90);
      const projected = IPS_FROM_BUNDLE.fromBundle(bundle);
      expect(JSON.stringify(bundle)).toBe(snapshot); // zero mutation

      expect(projected.codecName).toBe("ips-full");
      expect(projected.clinicalUnmapped).toEqual([]);
      expect(projected.mappedEntries).toBe(projected.sourceEntries);

      const enc2 = encodeIps(mod, projected.model);
      expect(enc2.status).toBe(IPS_ST.OK);

      const dec2 = decodeIps(mod, enc2.bytes);
      expect(dec2.status).toBe(IPS_ST.OK);
      expect(dec2.json.entry.length).toBe(bundle.entry.length);
    }
  });

  test("handles messy real-world IPS Bundle: on-hold meds, medicationReference, absent-unknown allergy, narratives, and unmapped resources", async () => {
    const mod = await loadIpsModule();
    const messyIpsBundle = {
      resourceType: "Bundle",
      type: "document",
      timestamp: "2026-04-10T09:15:00Z",
      entry: [
        {
          fullUrl: "urn:uuid:comp-1",
          resource: {
            resourceType: "Composition",
            text: { status: "generated", div: "<div>Generated composition narrative</div>" },
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5", display: "Patient summary Document" }] },
            subject: { reference: "urn:uuid:pat-1" },
            date: "2026-04-10T09:15:00Z",
            author: [{ reference: "urn:uuid:org-1" }],
            title: "Patient Summary",
            section: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "48765-2" }] },
                text: { status: "generated", div: "<div>No info about allergies</div>" },
                entry: [{ reference: "urn:uuid:allergy-1" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "10160-0" }] },
                text: { status: "additional", div: "<div>Patient pauses propranolol before marathon runs.</div>" },
                entry: [{ reference: "urn:uuid:ms-1" }, { reference: "urn:uuid:mr-1" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "11450-4" }] },
                entry: [{ reference: "urn:uuid:cond-1" }],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:pat-1",
          resource: {
            resourceType: "Patient",
            meta: { versionId: "3", lastUpdated: "2026-04-10T09:00:00Z" },
            text: { status: "generated", div: "<div>Jordan Rivera</div>" },
            identifier: [{ value: "MRN-44901" }],
            name: [{ use: "official", family: "Rivera", given: ["Jordan", "M"] }],
            gender: "female",
            birthDate: "1978-11-04",
          },
        },
        {
          fullUrl: "urn:uuid:org-1",
          resource: {
            resourceType: "Organization",
            name: "Harborview Primary Care",
            address: [{ country: "US" }],
          },
        },
        {
          fullUrl: "urn:uuid:med-1",
          resource: {
            resourceType: "Medication",
            code: {
              coding: [{ system: "http://www.whocc.no/atc", code: "C07AA05", display: "propranolol" }],
              text: "Propranolol 20 mg tablet",
            },
            form: {
              coding: [{ system: "http://standardterms.edqm.eu", code: "10219000", display: "Tablet" }],
            },
          },
        },
        {
          fullUrl: "urn:uuid:ms-1",
          resource: {
            resourceType: "MedicationStatement",
            status: "on-hold",
            medicationReference: { reference: "urn:uuid:med-1" },
            subject: { reference: "urn:uuid:pat-1" },
            effectivePeriod: { start: "2025-08" },
            dosage: [
              {
                text: "20 mg PO BID",
                route: { coding: [{ system: "http://standardterms.edqm.eu", code: "20053000", display: "Oral use" }] },
                doseAndRate: [{ doseQuantity: { value: 20, unit: "mg", system: "http://unitsofmeasure.org", code: "mg" } }],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:mr-1",
          resource: {
            resourceType: "MedicationRequest",
            status: "on-hold",
            intent: "order",
            medicationCodeableConcept: {
              coding: [{ system: "http://www.whocc.no/atc", code: "C08CA01", display: "amlodipine" }],
              text: "amlodipine",
            },
            subject: { reference: "urn:uuid:pat-1" },
            authoredOn: "2025-09",
            reasonCode: [{ text: "Raynaud episodes" }],
            dosageInstruction: [{ asNeededBoolean: true }],
          },
        },
        {
          fullUrl: "urn:uuid:allergy-1",
          resource: {
            resourceType: "AllergyIntolerance",
            clinicalStatus: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical", code: "active" }],
            },
            code: {
              coding: [
                {
                  system: "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips",
                  code: "no-allergy-info",
                  display: "No information about allergies",
                },
              ],
            },
            patient: { reference: "urn:uuid:pat-1" },
          },
        },
        {
          fullUrl: "urn:uuid:cond-1",
          resource: {
            resourceType: "Condition",
            text: {
              status: "additional",
              div: "<div>Confirmed essential hypertension; patient tracks home BP twice daily.</div>",
            },
            clinicalStatus: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }],
            },
            verificationStatus: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }],
            },
            severity: {
              coding: [{ system: "http://snomed.info/sct", code: "6736007", display: "Moderate" }],
            },
            code: {
              coding: [{ system: "http://snomed.info/sct", code: "38341003", display: "Hypertension" }],
            },
            subject: { reference: "urn:uuid:pat-1" },
            onsetDateTime: "2021-03-15",
          },
        },
        {
          fullUrl: "urn:uuid:docref-1",
          resource: {
            resourceType: "DocumentReference",
            status: "current",
            type: { text: "Cardiology Consult PDF" },
            subject: { reference: "urn:uuid:pat-1" },
          },
        },
      ],
    };

    const snapshot = JSON.stringify(messyIpsBundle);
    expect(IPS_FROM_BUNDLE.canProject(messyIpsBundle)).toBe(95);

    const res = IPS_FROM_BUNDLE.fromBundle(messyIpsBundle);
    expect(JSON.stringify(messyIpsBundle)).toBe(snapshot);

    // 8 mapped (Composition, Patient, Organization, Medication, MedicationStatement, MedicationRequest, AllergyIntolerance, Condition); 1 unmapped (DocumentReference)
    expect(res.sourceEntries).toBe(9);
    expect(res.mappedEntries).toBe(8);

    // Referenced Medication & Organization MUST NOT appear in clinicalUnmapped
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Medication")).toBe(false);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Organization")).toBe(false);

    // DocumentReference and both `additional` narratives MUST appear in clinicalUnmapped
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "DocumentReference")).toBe(true);
    expect(
      res.clinicalUnmapped.some(
        (u) => u.resourceType === "Composition" && u.path === "section[1].text" && u.summary?.includes("marathon"),
      ),
    ).toBe(true);
    expect(
      res.clinicalUnmapped.some(
        (u) => u.resourceType === "Condition" && u.path === "text" && u.summary?.includes("home BP"),
      ),
    ).toBe(true);

    // Generated narratives and meta MUST appear in structuralIgnored
    expect(res.structuralIgnored.some((i) => i.resourceType === "Composition" && i.path === "text")).toBe(true);
    expect(res.structuralIgnored.some((i) => i.resourceType === "Patient" && i.path === "meta")).toBe(true);

    // Medications preserve native `on-hold` status and resolved Medication details
    const model = res.model as Extract<typeof res.model, { patient: unknown }>;
    expect(model.medications?.length).toBe(2);
    expect(model.medications?.[0]?.status).toBe("on-hold");
    expect(model.medications?.[0]?.doseForm?.coding?.[0]?.code).toBe("10219000");
    expect(model.medications?.[0]?.dose).toEqual({ value: 20, unit: "mg" });
    expect(model.medications?.[1]?.status).toBe("on-hold");
    expect(model.medications?.[1]?.frequency).toBe("as needed");
    expect(model.medications?.[1]?.note).toBe("Indication: Raynaud episodes");

    // Allergy preserves absent-unknown-uv-ips code
    expect(model.allergies?.[0]?.code.coding?.[0]?.code).toBe("no-allergy-info");

    // WASM shc_encode MUST succeed with status 0
    const enc = encodeIps(mod, res.model);
    expect(enc.status).toBe(IPS_ST.OK);
    const dec = decodeIps(mod, enc.bytes);
    expect(dec.status).toBe(IPS_ST.OK);
  });

  test("stress test 1 (HL7 Official IPS IG style): urn:uuid, Practitioner+Organization author & custodian, multi-coding Medication, hasMember panel + BP component[], valueCodeableConcept, AllergyIntolerance without clinicalStatus", async () => {
    const mod = await loadIpsModule();
    const hl7IpsBundle = {
      resourceType: "Bundle",
      id: "IPS-examples-Bundle-01-stress",
      type: "document",
      timestamp: "2026-04-12T10:30:00Z",
      entry: [
        {
          fullUrl: "urn:uuid:30551ce1-5a28-4356-b684-2e639094ad48",
          resource: {
            resourceType: "Composition",
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5", display: "Patient summary Document" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            date: "2026-04-12T10:30:00Z",
            author: [
              { reference: "urn:uuid:1c616b24-3895-48c4-9a02-9a64110351ef" },
              { reference: "urn:uuid:890751f4-2924-4636-bab7-efffc7f3cf15" },
            ],
            custodian: { reference: "urn:uuid:9f12a871-98a4-456d-8d2e-4f1b05b98e11" },
            title: "Patient Summary as of April 12, 2026",
            section: [
              {
                title: "Allergies and Intolerances",
                code: { coding: [{ system: "http://loinc.org", code: "48765-2" }] },
                entry: [{ reference: "urn:uuid:72884cad-ebe6-4f43-a51a-2f978275f132" }],
              },
              {
                title: "Medication Summary",
                code: { coding: [{ system: "http://loinc.org", code: "10160-0" }] },
                entry: [{ reference: "urn:uuid:c220e36c-eb67-4fc4-9ba1-2fabc52acec6" }],
              },
              {
                title: "Results",
                code: { coding: [{ system: "http://loinc.org", code: "30954-2" }] },
                entry: [{ reference: "urn:uuid:aa114f01-9c2a-4c3b-b3ef-111111111111" }],
              },
              {
                title: "Vital Signs",
                code: { coding: [{ system: "http://loinc.org", code: "8716-3" }] },
                entry: [{ reference: "urn:uuid:bb224f01-9c2a-4c3b-b3ef-222222222222" }],
              },
              {
                title: "Social History",
                code: { coding: [{ system: "http://loinc.org", code: "29762-2" }] },
                entry: [{ reference: "urn:uuid:cc334f01-9c2a-4c3b-b3ef-333333333333" }],
              },
              {
                title: "History of Pregnancies",
                code: { coding: [{ system: "http://loinc.org", code: "10162-6" }] },
                entry: [
                  { reference: "urn:uuid:dd444f01-9c2a-4c3b-b3ef-444444444444" },
                  { reference: "urn:uuid:dd444f01-9c2a-4c3b-b3ef-444444444445" },
                ],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8",
          resource: {
            resourceType: "Patient",
            name: [{ family: "DeCarlo", given: ["Martha", "Maria"] }],
            gender: "female",
            birthDate: "1977-05-01",
            identifier: [{ value: "574687583" }],
          },
        },
        {
          fullUrl: "urn:uuid:1c616b24-3895-48c4-9a02-9a64110351ef",
          resource: {
            resourceType: "Practitioner",
            name: [{ family: "Beetle", given: ["Beetle", "MD"] }],
            address: [{ country: "NL" }],
          },
        },
        {
          fullUrl: "urn:uuid:890751f4-2924-4636-bab7-efffc7f3cf15",
          resource: {
            resourceType: "Organization",
            name: "Anorg Clinic",
            address: [{ country: "NL" }],
          },
        },
        {
          fullUrl: "urn:uuid:9f12a871-98a4-456d-8d2e-4f1b05b98e11",
          resource: {
            resourceType: "Organization",
            name: "National IPS Health Exchange",
            address: [{ country: "NL" }],
          },
        },
        {
          fullUrl: "urn:uuid:976d0804-cae0-45ae-afe3-a19f3ceba6bc",
          resource: {
            resourceType: "Medication",
            code: {
              coding: [
                { system: "http://www.whocc.no/atc", code: "L02BG04", display: "letrozole" },
                { system: "http://snomed.info/sct", code: "329569000", display: "Letrozole 2.5 mg oral tablet" },
                { system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "199224", display: "letrozole 2.5 MG Oral Tablet" },
              ],
              text: "Letrozole 2.5 mg oral tablet",
            },
            form: {
              coding: [{ system: "http://standardterms.edqm.eu", code: "10219000", display: "Tablet" }],
            },
          },
        },
        {
          fullUrl: "urn:uuid:c220e36c-eb67-4fc4-9ba1-2fabc52acec6",
          resource: {
            resourceType: "MedicationStatement",
            status: "active",
            medicationReference: { reference: "urn:uuid:976d0804-cae0-45ae-afe3-a19f3ceba6bc" },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectivePeriod: { start: "2023-03" },
            dosage: [
              {
                text: "1 tablet daily",
                route: { coding: [{ system: "http://standardterms.edqm.eu", code: "20053000", display: "Oral use" }] },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:72884cad-ebe6-4f43-a51a-2f978275f132",
          resource: {
            resourceType: "AllergyIntolerance",
            // clinicalStatus intentionally omitted!
            type: "allergy",
            category: ["medication"],
            criticality: "high",
            code: {
              coding: [{ system: "http://snomed.info/sct", code: "373270004", display: "Substance with penicillin structure" }],
            },
            patient: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            reaction: [
              {
                manifestation: [
                  { coding: [{ system: "http://snomed.info/sct", code: "39579001", display: "Anaphylaxis" }] },
                  { coding: [{ system: "http://snomed.info/sct", code: "247472004", display: "Wheal" }] },
                ],
                severity: "severe",
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:aa114f01-9c2a-4c3b-b3ef-111111111111",
          resource: {
            resourceType: "Observation",
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "laboratory" }] }],
            code: { coding: [{ system: "http://loinc.org", code: "24357-6", display: "Hematology & Blood Group Panel" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectiveDateTime: "2026-04-01",
            hasMember: [
              { reference: "urn:uuid:aa114f01-9c2a-4c3b-b3ef-111111111112" },
              { reference: "urn:uuid:aa114f01-9c2a-4c3b-b3ef-111111111113" },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:aa114f01-9c2a-4c3b-b3ef-111111111112",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "718-7", display: "Hemoglobin [Mass/volume] in Blood" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectiveDateTime: "2026-04-01",
            valueQuantity: { value: 13.4, unit: "g/dL", system: "http://unitsofmeasure.org", code: "g/dL" },
          },
        },
        {
          fullUrl: "urn:uuid:aa114f01-9c2a-4c3b-b3ef-111111111113",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "882-1", display: "ABO and Rh group [Type] in Blood" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectiveDateTime: "2026-04-01",
            valueCodeableConcept: {
              coding: [{ system: "http://snomed.info/sct", code: "278149003", display: "Blood group A Rh(D) positive" }],
            },
          },
        },
        {
          fullUrl: "urn:uuid:bb224f01-9c2a-4c3b-b3ef-222222222222",
          resource: {
            resourceType: "Observation",
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs" }] }],
            code: { coding: [{ system: "http://loinc.org", code: "85354-9", display: "Blood pressure panel" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectiveDateTime: "2026-04-12T09:00:00Z",
            component: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] },
                valueQuantity: { value: 124, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] },
                valueQuantity: { value: 78, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:cc334f01-9c2a-4c3b-b3ef-333333333333",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "72166-2", display: "Tobacco smoking status" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectiveDateTime: "2026-04-12",
            valueCodeableConcept: {
              coding: [{ system: "http://snomed.info/sct", code: "266919005", display: "Never smoked tobacco" }],
            },
          },
        },
        {
          fullUrl: "urn:uuid:dd444f01-9c2a-4c3b-b3ef-444444444444",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "82810-3", display: "Pregnancy status" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectiveDateTime: "2026-04-12",
            valueCodeableConcept: {
              coding: [{ system: "http://loinc.org", code: "LA15173-0", display: "Pregnant" }],
            },
          },
        },
        {
          fullUrl: "urn:uuid:dd444f01-9c2a-4c3b-b3ef-444444444445",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "11778-8", display: "Delivery date Estimated" }] },
            subject: { reference: "urn:uuid:2b90dd2b-2dab-4c75-9bb9-a355e07401e8" },
            effectiveDateTime: "2026-04-12",
            valueDateTime: "2026-10-20",
          },
        },
      ],
    };

    const snapshot = JSON.stringify(hl7IpsBundle);
    expect(IPS_FROM_BUNDLE.canProject(hl7IpsBundle)).toBe(95);
    const res = IPS_FROM_BUNDLE.fromBundle(hl7IpsBundle);
    expect(JSON.stringify(hl7IpsBundle)).toBe(snapshot);

    const model = res.model as Extract<typeof res.model, { patient: unknown }>;
    expect(res.mappedEntries).toBe(res.sourceEntries);
    expect(model.author.name).toBe("Beetle MD Beetle");
    expect(model.custodian?.name).toBe("National IPS Health Exchange");
    expect(model.medications?.[0]?.code.coding?.length).toBe(3);
    expect(model.medications?.[0]?.doseForm?.coding?.[0]?.code).toBe("10219000");

    // Allergy without clinicalStatus still projects reaction + severity, and logs 2nd manifestation
    expect(model.allergies?.[0]?.clinicalStatus).toBeUndefined();
    expect(model.allergies?.[0]?.reaction?.coding?.[0]?.code).toBe("39579001");
    expect(model.allergies?.[0]?.severity).toBe("severe");
    expect(res.clinicalUnmapped.some((u) => u.path === "reaction[0].manifestation")).toBe(true);

    // Pure hasMember panel grouper flattened into structuralIgnored; both member Observations emitted in results
    expect(res.structuralIgnored.some((i) => i.path === "hasMember")).toBe(true);
    expect(model.results?.length).toBe(2);
    expect(model.results?.[0]?.valueQuantity).toEqual({ value: 13.4, unit: "g/dL" });
    expect(model.results?.[1]?.valueCodeableConcept?.coding?.[0]?.code).toBe("278149003");

    // BP panel component[] flattened cleanly to "124/78 mmHg"
    expect(model.vitalSigns?.length).toBe(1);
    expect(model.vitalSigns?.[0]?.valueString).toBe("124/78 mmHg");
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Observation" && u.path === "component")).toBe(true);

    // Social history & pregnancy valueCodeableConcept + valueDateTime preserved
    expect(model.socialHistory?.[0]?.valueCodeableConcept?.coding?.[0]?.code).toBe("266919005");
    expect(model.pregnancy?.length).toBe(2);
    expect(model.pregnancy?.[0]?.valueCodeableConcept?.coding?.[0]?.code).toBe("LA15173-0");
    expect(model.pregnancy?.[1]?.valueString).toBe("2026-10-20");

    // Real ips-full.wasm round-trip
    const enc = encodeIps(mod, res.model);
    expect(enc.status).toBe(IPS_ST.OK);
    const dec = decodeIps(mod, enc.bytes);
    expect(dec.status).toBe(IPS_ST.OK);
    expect(dec.json.resourceType).toBe("Bundle");
    expect(dec.json.type).toBe("document");
  });

  test("stress test 2 (EU eHDSI / MyHealth@EU IPS style): diacritics, ATC, ICD-10 WHO, Device+UDI, Procedure performedPeriod, Condition onsetAge/onsetString, MedicationStatement missing status, comparator lab", async () => {
    const mod = await loadIpsModule();
    const euIpsBundle = {
      resourceType: "Bundle",
      type: "document",
      timestamp: "2026-04-14T14:00:00+02:00",
      entry: [
        {
          fullUrl: "urn:uuid:eu-comp",
          resource: {
            resourceType: "Composition",
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
            subject: { reference: "urn:uuid:eu-pat" },
            date: "2026-04-14T14:00:00+02:00",
            author: [{ reference: "urn:uuid:eu-org" }],
            title: "Resumen del Paciente (eHDSI)",
            section: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "11450-4" }] },
                entry: [{ reference: "urn:uuid:eu-cond-1" }, { reference: "urn:uuid:eu-cond-2" }, { reference: "urn:uuid:eu-cond-3" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "10160-0" }] },
                entry: [{ reference: "urn:uuid:eu-medstmt" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "47519-4" }] },
                entry: [{ reference: "urn:uuid:eu-proc" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "46264-8" }] },
                entry: [{ reference: "urn:uuid:eu-devuse" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "30954-2" }] },
                entry: [{ reference: "urn:uuid:eu-lab-cmp" }],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:eu-pat",
          resource: {
            resourceType: "Patient",
            name: [{ use: "official", family: "García-López", given: ["José", "María"] }],
            gender: "male",
            birthDate: "1964-09-23",
            identifier: [{ value: "ES-SNS-9928471" }],
          },
        },
        {
          fullUrl: "urn:uuid:eu-org",
          resource: {
            resourceType: "Organization",
            name: "Hospital Universitario Clínico San Carlos",
            address: [{ country: "ES" }],
          },
        },
        {
          fullUrl: "urn:uuid:eu-cond-1",
          resource: {
            resourceType: "Condition",
            clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }] },
            code: {
              coding: [{ system: "http://hl7.org/fhir/sid/icd-10", code: "E11.9", display: "Type 2 diabetes mellitus without complications" }],
            },
            subject: { reference: "urn:uuid:eu-pat" },
            onsetAge: { value: 52, unit: "yr", system: "http://unitsofmeasure.org", code: "a" },
          },
        },
        {
          fullUrl: "urn:uuid:eu-cond-2",
          resource: {
            resourceType: "Condition",
            clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }] },
            code: {
              coding: [{ system: "http://hl7.org/fhir/sid/icd-10", code: "J45.9", display: "Asthma, unspecified" }],
            },
            subject: { reference: "urn:uuid:eu-pat" },
            onsetString: "Since early childhood",
          },
        },
        {
          fullUrl: "urn:uuid:eu-cond-3",
          resource: {
            resourceType: "Condition",
            clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }] },
            code: {
              coding: [{ system: "http://hl7.org/fhir/sid/icd-10", code: "I10", display: "Essential (primary) hypertension" }],
            },
            subject: { reference: "urn:uuid:eu-pat" },
            onsetString: "2019-06",
          },
        },
        {
          fullUrl: "urn:uuid:eu-medstmt",
          resource: {
            resourceType: "MedicationStatement",
            // status intentionally omitted!
            medicationCodeableConcept: {
              coding: [{ system: "http://www.whocc.no/atc", code: "A10BA02", display: "metformin" }],
            },
            subject: { reference: "urn:uuid:eu-pat" },
            effectivePeriod: { start: "2018-02-01", end: "2026-12-31" },
            dosage: [{ text: "850 mg con desayuno y cena" }],
          },
        },
        {
          fullUrl: "urn:uuid:eu-proc",
          resource: {
            resourceType: "Procedure",
            status: "completed",
            code: {
              coding: [{ system: "http://snomed.info/sct", code: "232717009", display: "Coronary artery bypass graft" }],
            },
            subject: { reference: "urn:uuid:eu-pat" },
            performedPeriod: { start: "2022-05-14T08:00:00+02:00", end: "2022-05-14T12:30:00+02:00" },
          },
        },
        {
          fullUrl: "urn:uuid:eu-dev",
          resource: {
            resourceType: "Device",
            udiCarrier: [
              {
                deviceIdentifier: "00844588003288",
                carrierHRF: "(01)00844588003288(17)280501(21)SN99210",
              },
            ],
            serialNumber: "SN99210",
            type: {
              coding: [{ system: "http://snomed.info/sct", code: "704707009", display: "Cardiac pacemaker" }],
            },
            patient: { reference: "urn:uuid:eu-pat" },
          },
        },
        {
          fullUrl: "urn:uuid:eu-devuse",
          resource: {
            resourceType: "DeviceUseStatement",
            status: "active",
            subject: { reference: "urn:uuid:eu-pat" },
            device: { reference: "urn:uuid:eu-dev" },
            timingPeriod: { start: "2022-05-15" },
          },
        },
        {
          fullUrl: "urn:uuid:eu-lab-cmp",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "1988-5", display: "C reactive protein" }] },
            subject: { reference: "urn:uuid:eu-pat" },
            effectiveDateTime: "2026-04-10",
            valueQuantity: { comparator: "<", value: 0.5, unit: "mg/L", system: "http://unitsofmeasure.org", code: "mg/L" },
          },
        },
      ],
    };

    const snapshot = JSON.stringify(euIpsBundle);
    expect(IPS_FROM_BUNDLE.canProject(euIpsBundle)).toBe(95);
    const res = IPS_FROM_BUNDLE.fromBundle(euIpsBundle);
    expect(JSON.stringify(euIpsBundle)).toBe(snapshot);

    const model = res.model as Extract<typeof res.model, { patient: unknown }>;
    expect(model.patient.family).toBe("García-López");
    expect(model.patient.given).toEqual(["José", "María"]);
    expect(model.author.country).toBe("ES");

    // Conditions: ICD-10 WHO preserved, onsetAge & non-date onsetString logged, date-formatted onsetString mapped
    expect(model.problems?.length).toBe(3);
    expect(model.problems?.[0]?.code.coding?.[0]?.system).toBe("http://hl7.org/fhir/sid/icd-10");
    expect(model.problems?.[0]?.onset).toBeUndefined();
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Condition" && u.path === "onsetAge" && u.summary?.includes("52"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Condition" && u.path === "onsetString" && u.summary?.includes("childhood"))).toBe(true);
    expect(model.problems?.[2]?.onset).toBe("2019-06");

    // MedicationStatement with missing status maps safely to "unknown" (never falsely "active") + effectivePeriod.start preserved
    expect(model.medications?.[0]?.status).toBe("unknown");
    expect(model.medications?.[0]?.start).toBe("2018-02-01");

    // Procedure performedPeriod.start mapped cleanly
    expect(model.procedures?.length).toBe(1);
    expect(model.procedures?.[0]?.date).toBe("2022-05-14T08:00:00+02:00");

    // Device + UDI: mapped device with start date, UDI & serial logged explicitly
    expect(model.devices?.length).toBe(1);
    expect(model.devices?.[0]?.start).toBe("2022-05-15");
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Device" && u.path === "udiCarrier")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Device" && u.path === "serialNumber")).toBe(true);

    // Comparator lab value preserves "<" safely as valueString
    expect(model.results?.[0]?.valueString).toBe("< 0.5 mg/L");
    expect(res.clinicalUnmapped.some((u) => u.path === "valueQuantity.comparator")).toBe(true);

    // Real ips-full.wasm round-trip preserves UTF-8 diacritics verbatim
    const enc = encodeIps(mod, res.model);
    expect(enc.status).toBe(IPS_ST.OK);
    const dec = decodeIps(mod, enc.bytes);
    expect(dec.status).toBe(IPS_ST.OK);
    const patDec = dec.json.entry.find((e: any) => e.resource?.resourceType === "Patient")?.resource;
    expect(patDec.name[0].family).toBe("García-López");
    expect(patDec.name[0].given).toEqual(["José", "María"]);
  });

  test("stress test 3 (Canadian PS-CA / US Core messy EHR style): RESTful fullUrls, MedicationRequest PRN + oversized note truncation, Immunization CVX+lot, Consent+Flag, additional/extensions narratives, and unsupported Goal/Encounter/DocumentReference/CarePlan", async () => {
    const mod = await loadIpsModule();
    const longNote = "Patient instructed to hold dose 48 hours prior to contrast CT; ".repeat(12).trim(); // > 512 UTF-8 bytes
    const caUsIpsBundle = {
      resourceType: "Bundle",
      type: "document",
      timestamp: "2026-04-15T16:20:00-04:00",
      entry: [
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Composition/ips-901",
          resource: {
            resourceType: "Composition",
            id: "ips-901",
            status: "final",
            text: { status: "extensions", div: "<div>Extension narrative: provincial health summary addendum.</div>" },
            type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
            subject: { reference: "https://ehr.clinic.example.org/fhir/Patient/12345" },
            date: "2026-04-15T16:20:00-04:00",
            author: [{ reference: "Organization/org-ca-1" }],
            title: "Patient Summary — Canada (PS-CA)",
            section: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "10160-0" }] },
                entry: [{ reference: "https://ehr.clinic.example.org/fhir/MedicationRequest/mr-77/_history/2" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "11369-6" }] },
                entry: [{ reference: "Immunization/imm-33" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "42348-3" }] },
                entry: [{ reference: "Consent/consent-1" }],
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "104605-1" }] },
                entry: [{ reference: "Flag/flag-1" }],
              },
            ],
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Patient/12345",
          resource: {
            resourceType: "Patient",
            id: "12345",
            identifier: [
              {
                type: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0203", code: "MR" }] },
                value: "ON-MRN-12345",
              },
            ],
            name: [{ use: "official", family: "Tremblay", given: ["Chloé"] }],
            gender: "female",
            birthDate: "1985-02-14",
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Organization/org-ca-1",
          resource: {
            resourceType: "Organization",
            id: "org-ca-1",
            name: "Ottawa Civic Family Health Team",
            address: [{ country: "CA" }],
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/MedicationRequest/mr-77",
          resource: {
            resourceType: "MedicationRequest",
            id: "mr-77",
            status: "active",
            intent: "order",
            text: { status: "additional", div: "<div>Clinical caveat: use inhaler before cold-air exercise.</div>" },
            medicationCodeableConcept: {
              coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm", code: "2103164", display: "albuterol 90 MCG/ACTUAT Metered Dose Inhaler" }],
            },
            subject: { reference: "Patient/12345" },
            authoredOn: "2026-01-10",
            dosageInstruction: [
              {
                text: "2 puffs every 4-6 hours",
                route: { coding: [{ system: "http://snomed.info/sct", code: "447694001", display: "Respiratory tract route" }] },
                asNeededBoolean: true,
              },
            ],
            note: [{ text: longNote }],
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Immunization/imm-33",
          resource: {
            resourceType: "Immunization",
            id: "imm-33",
            status: "completed",
            vaccineCode: {
              coding: [{ system: "http://hl7.org/fhir/sid/cvx", code: "208", display: "COVID-19, mRNA, LNP-S, PF, 30 mcg/0.3 mL dose" }],
            },
            patient: { reference: "Patient/12345" },
            occurrenceDateTime: "2025-10-18",
            lotNumber: "CVX-LOT-9041B",
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Consent/consent-1",
          resource: {
            resourceType: "Consent",
            id: "consent-1",
            status: "active",
            scope: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/consentscope", code: "adr" }] },
            category: [{ coding: [{ system: "http://loinc.org", code: "42348-3", display: "Advance directives" }] }],
            patient: { reference: "Patient/12345" },
            dateTime: "2025-03-01",
            policyRule: { text: "Full code; spouse designated as substitute decision maker" },
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Flag/flag-1",
          resource: {
            resourceType: "Flag",
            id: "flag-1",
            status: "active",
            code: { coding: [{ system: "http://snomed.info/sct", code: "718530001", display: "Difficult airway" }] },
            subject: { reference: "Patient/12345" },
            period: { start: "2024-06-12" },
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Goal/goal-1",
          resource: {
            resourceType: "Goal",
            id: "goal-1",
            lifecycleStatus: "active",
            description: { text: "Maintain peak flow > 450 L/min" },
            subject: { reference: "Patient/12345" },
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/Encounter/enc-1",
          resource: {
            resourceType: "Encounter",
            id: "enc-1",
            status: "finished",
            class: { code: "AMB" },
            subject: { reference: "Patient/12345" },
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/DocumentReference/doc-1",
          resource: {
            resourceType: "DocumentReference",
            id: "doc-1",
            status: "current",
            type: { text: "Pulmonology Discharge Summary" },
            subject: { reference: "Patient/12345" },
          },
        },
        {
          fullUrl: "https://ehr.clinic.example.org/fhir/CarePlan/cp-1",
          resource: {
            resourceType: "CarePlan",
            id: "cp-1",
            status: "active",
            intent: "plan",
            title: "Asthma Action Plan",
            subject: { reference: "Patient/12345" },
          },
        },
      ],
    };

    const snapshot = JSON.stringify(caUsIpsBundle);
    expect(IPS_FROM_BUNDLE.canProject(caUsIpsBundle)).toBe(95);
    const res = IPS_FROM_BUNDLE.fromBundle(caUsIpsBundle);
    expect(JSON.stringify(caUsIpsBundle)).toBe(snapshot);

    const model = res.model as Extract<typeof res.model, { patient: unknown }>;
    expect(res.sourceEntries).toBe(11);
    expect(res.mappedEntries).toBe(7); // Composition, Patient, Organization, MedicationRequest, Immunization, Consent, Flag
    expect(model.patient.identifier).toBe("ON-MRN-12345");
    expect(model.author.name).toBe("Ottawa Civic Family Health Team");
    expect(model.author.country).toBe("CA");

    // MedicationRequest: PRN preserved alongside dosageInstruction.text + oversized note truncated & logged
    expect(model.medications?.[0]?.frequency).toBe("2 puffs every 4-6 hours (as needed)");
    expect(model.medications?.[0]?.route?.coding?.[0]?.code).toBe("447694001");
    expect(new TextEncoder().encode(model.medications?.[0]?.note ?? "").length).toBeLessThanOrEqual(512);
    expect(
      res.clinicalUnmapped.some(
        (u) => u.resourceType === "MedicationRequest" && u.path === "note" && u.reason.includes("512"),
      ),
    ).toBe(true);

    // Immunization, Consent, Flag projected cleanly
    expect(model.immunizations?.[0]?.vaccine.coding?.[0]?.code).toBe("208");
    expect(model.immunizations?.[0]?.lotNumber).toBe("CVX-LOT-9041B");
    expect(model.advanceDirectives?.[0]?.note).toContain("substitute decision maker");
    expect(model.alerts?.[0]?.code.coding?.[0]?.code).toBe("718530001");

    // Both `extensions` and `additional` narratives flagged in clinicalUnmapped
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Composition" && u.reason.includes("status: extensions"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "MedicationRequest" && u.reason.includes("status: additional"))).toBe(true);

    // All 4 unsupported resources caught cleanly in clinicalUnmapped
    for (const unsupportedType of ["Goal", "Encounter", "DocumentReference", "CarePlan"]) {
      expect(res.clinicalUnmapped.some((u) => u.resourceType === unsupportedType)).toBe(true);
    }

    // Real ips-full.wasm round-trip succeeds without rejecting anything
    const enc = encodeIps(mod, res.model);
    expect(enc.status).toBe(IPS_ST.OK);
    const dec = decodeIps(mod, enc.bytes);
    expect(dec.status).toBe(IPS_ST.OK);
  });

  test("stress test 4 (Minimal / Edge-case IPS Bundle): missing Patient.gender, missing Composition.author, empty sections with emptyReason, no-known-allergies, duplicate codings, valueString lab + referenceRange", async () => {
    const mod = await loadIpsModule();
    const oversizedVal = "Moderate polymorphonuclear leukocytes seen; ".repeat(15).trim(); // > 512 UTF-8 bytes
    const minimalEdgeBundle = {
      resourceType: "Bundle",
      type: "document",
      timestamp: "2026-04-16",
      entry: [
        {
          fullUrl: "urn:uuid:min-comp",
          resource: {
            resourceType: "Composition",
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "60591-5" }] },
            subject: { reference: "urn:uuid:min-pat" },
            date: "2026-04-16",
            // author intentionally omitted!
            title: "Minimal Patient Summary",
            section: [
              {
                title: "Allergies",
                code: { coding: [{ system: "http://loinc.org", code: "48765-2" }] },
                entry: [{ reference: "urn:uuid:min-nka" }],
              },
              {
                title: "Problems",
                code: { coding: [{ system: "http://loinc.org", code: "11450-4" }] },
                emptyReason: {
                  coding: [{ system: "http://terminology.hl7.org/CodeSystem/list-empty-reason", code: "nilknown", display: "Nil Known" }],
                },
              },
              {
                title: "Medications",
                code: { coding: [{ system: "http://loinc.org", code: "10160-0" }] },
                emptyReason: {
                  coding: [{ system: "http://terminology.hl7.org/CodeSystem/list-empty-reason", code: "unavailable", display: "Unavailable" }],
                },
              },
              {
                title: "Results",
                code: { coding: [{ system: "http://loinc.org", code: "30954-2" }] },
                entry: [{ reference: "urn:uuid:min-lab-str" }],
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:min-pat",
          resource: {
            resourceType: "Patient",
            name: [{ family: "Nguyen", given: ["Minh"] }],
            // gender intentionally omitted!
            birthDate: "1990-07-08",
          },
        },
        {
          fullUrl: "urn:uuid:min-nka",
          resource: {
            resourceType: "AllergyIntolerance",
            code: {
              coding: [
                {
                  system: "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips",
                  code: "no-known-allergies",
                },
                // Intentional duplicate coding (same system+code, with display)
                {
                  system: "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips",
                  code: "no-known-allergies",
                  display: "No known allergies",
                },
              ],
            },
            patient: { reference: "urn:uuid:min-pat" },
          },
        },
        {
          fullUrl: "urn:uuid:min-lab-str",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: {
              coding: [
                { system: "http://loinc.org", code: "664-3", display: "Microscopic observation in Specimen by Gram stain" },
                { system: "http://loinc.org", code: "664-3", display: "Microscopic observation in Specimen by Gram stain" },
              ],
            },
            subject: { reference: "urn:uuid:min-pat" },
            effectiveDateTime: "2026-04-15",
            valueString: oversizedVal,
            referenceRange: [{ text: "No organisms seen" }],
          },
        },
      ],
    };

    const snapshot = JSON.stringify(minimalEdgeBundle);
    expect(IPS_FROM_BUNDLE.canProject(minimalEdgeBundle)).toBe(95);
    const res = IPS_FROM_BUNDLE.fromBundle(minimalEdgeBundle);
    expect(JSON.stringify(minimalEdgeBundle)).toBe(snapshot);

    const model = res.model as Extract<typeof res.model, { patient: unknown }>;
    expect(model.patient.gender).toBe("unknown");
    expect(model.author.name).toBe("Unknown Author");

    // Empty sections: nilknown -> structuralIgnored; unavailable -> clinicalUnmapped
    expect(res.structuralIgnored.some((i) => i.path === "section[1].emptyReason")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.path === "section[2].emptyReason")).toBe(true);

    // Duplicate codings deduplicated cleanly to length 1 while retaining display
    expect(model.allergies?.[0]?.code.coding?.length).toBe(1);
    expect(model.allergies?.[0]?.code.coding?.[0]?.code).toBe("no-known-allergies");
    expect(model.results?.[0]?.code.coding?.length).toBe(1);

    // Oversized valueString truncated cleanly + logged; referenceRange logged in clinicalUnmapped
    expect(new TextEncoder().encode(model.results?.[0]?.valueString ?? "").length).toBeLessThanOrEqual(512);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Observation" && u.path === "valueString" && u.reason.includes("512"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Observation" && u.path === "referenceRange" && u.summary === "No organisms seen")).toBe(true);

    // Real ips-full.wasm round-trip succeeds
    const enc = encodeIps(mod, res.model);
    expect(enc.status).toBe(IPS_ST.OK);
    const dec = decodeIps(mod, enc.bytes);
    expect(dec.status).toBe(IPS_ST.OK);
    expect(dec.json.resourceType).toBe("Bundle");
  });
});

describe("bp-smbp fromBundle processor", () => {
  test("round-trips decoded FHIR Bundles from real bp-smbp examples through bp-smbp.wasm", async () => {
    const mod = await loadBpModule();
    const examples = [
      "codecs/bp-smbp/examples/minimal-7d.json",
      "codecs/bp-smbp/examples/controlled-30d.json",
      "codecs/bp-smbp/examples/pregnancy-preeclampsia-watch.json",
    ];

    for (const relPath of examples) {
      const origModel = loadJson(relPath);
      const { shlink: _shlink, ...clinicalOnly } = origModel;
      const enc1 = encodeBp(mod, JSON.stringify(origModel));
      expect(enc1.status).toBe(BP_ST.OK);
      const encClinical = encodeBp(mod, JSON.stringify(clinicalOnly));
      expect(encClinical.status).toBe(BP_ST.OK);

      const dec1 = decodeBp(mod, enc1.bytes);
      expect(dec1.status).toBe(BP_ST.OK);
      const decoded = JSON.parse(dec1.text);
      const bundle = decoded.resourceType === "Bundle" ? decoded : decoded.bundle;
      const snapshot = JSON.stringify(bundle);

      expect(BP_SMBP_FROM_BUNDLE.canProject(bundle)).toBeGreaterThanOrEqual(90);
      expect(IPS_FROM_BUNDLE.canProject(bundle)).toBe(0);
      expect(CGM_AGP_FROM_BUNDLE.canProject(bundle)).toBe(0);

      const projected = BP_SMBP_FROM_BUNDLE.fromBundle(bundle);
      expect(JSON.stringify(bundle)).toBe(snapshot);
      expect(projected.clinicalUnmapped).toEqual([]);
      expect(projected.structuralIgnored.some((i) => i.reason.includes("Derived BP summary"))).toBe(true);
      expect(projected.model.readings.length).toBe(origModel.readings.length);

      const enc2 = encodeBp(mod, JSON.stringify(projected.model));
      expect(enc2.status).toBe(BP_ST.OK);
      expect(enc2.bytes.length).toBe(encClinical.bytes.length);
    }
  });

  test("handles messy US Core BP Bundle with standing posture, standalone HR, Goal, additional narrative, and unmapped Condition", async () => {
    const mod = await loadBpModule();
    const messyBpBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:pat-bp",
          resource: {
            resourceType: "Patient",
            name: [{ family: "Chen", given: ["Maya"] }],
            birthDate: "1982-07-19",
            gender: "female",
          },
        },
        {
          fullUrl: "urn:uuid:dev-bp",
          resource: {
            resourceType: "Device",
            manufacturer: "OMRON",
            modelNumber: "BP7450",
            deviceName: [{ name: "Omron 10 Series", type: "user-friendly-name" }],
          },
        },
        {
          fullUrl: "urn:uuid:goal-bp",
          resource: {
            resourceType: "Goal",
            lifecycleStatus: "active",
            description: { text: "Home BP target" },
            subject: { reference: "urn:uuid:pat-bp" },
            target: [
              {
                measure: { coding: [{ system: "http://loinc.org", code: "8480-6" }] },
                detailQuantity: { value: 130, unit: "mmHg" },
              },
              {
                measure: { coding: [{ system: "http://loinc.org", code: "8462-4" }] },
                detailQuantity: { value: 80, unit: "mmHg" },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:bp-avg",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "96607-7", display: "Mean BP" }] },
            effectivePeriod: { start: "2026-04-01T08:00:00-05:00", end: "2026-04-02T08:00:00-05:00" },
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "96608-5" }] }, valueQuantity: { value: 124 } },
              { code: { coding: [{ system: "http://loinc.org", code: "96609-3" }] }, valueQuantity: { value: 78 } },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:bp-2",
          resource: {
            resourceType: "Observation",
            status: "final",
            text: { status: "additional", div: "<div>Felt lightheaded upon standing.</div>" },
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            effectiveDateTime: "2026-04-02T08:05:00-05:00",
            device: { reference: "urn:uuid:dev-bp" },
            bodySite: { coding: [{ system: "http://snomed.info/sct", code: "368208006", display: "Left upper arm" }] },
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 118, unit: "mmHg" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 74, unit: "mmHg" } },
              {
                code: { coding: [{ system: "http://loinc.org", code: "8361-8" }] },
                valueCodeableConcept: { coding: [{ system: "http://snomed.info/sct", code: "10904000", display: "Standing" }] },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:bp-1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "55284-4" }] },
            effectiveDateTime: "2026-04-01T08:00:00-05:00",
            bodySite: { coding: [{ system: "http://snomed.info/sct", code: "368208006" }] },
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 130, unit: "mmHg" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 82, unit: "mmHg" } },
            ],
            note: [{ text: "Rested 5 min" }],
          },
        },
        {
          fullUrl: "urn:uuid:hr-1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }] },
            effectiveDateTime: "2026-04-01T08:00:00-05:00",
            valueQuantity: { value: 66, unit: "/min" },
          },
        },
        {
          fullUrl: "urn:uuid:cond-extra",
          resource: {
            resourceType: "Condition",
            code: { text: "Essential hypertension" },
          },
        },
      ],
    };

    const snapshot = JSON.stringify(messyBpBundle);
    expect(BP_SMBP_FROM_BUNDLE.canProject(messyBpBundle)).toBeGreaterThanOrEqual(70);

    const res = BP_SMBP_FROM_BUNDLE.fromBundle(messyBpBundle);
    expect(JSON.stringify(messyBpBundle)).toBe(snapshot);

    expect(res.model.utcOffset).toBe("-05:00");
    expect(res.model.targetBp).toEqual({ systolicMmHg: 130, diastolicMmHg: 80 });
    expect(res.model.defaultArm).toBe("left");
    expect(res.model.readings.length).toBe(2);
    // Chronologically sorted: 2026-04-01 first, 2026-04-02 second
    expect(res.model.readings[0]!.time).toBe("2026-04-01T08:00-05:00");
    expect(res.model.readings[0]!.heartRateBpm).toBe(66);
    expect(res.model.readings[1]!.time).toBe("2026-04-02T08:05-05:00");
    expect(res.model.readings[1]!.posture).toBe("standing");

    // Derived average BP ignored; additional narrative & Condition flagged in clinicalUnmapped
    expect(res.structuralIgnored.some((i) => i.entryIndex === 3)).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Condition")).toBe(true);
    expect(
      res.clinicalUnmapped.some(
        (u) => u.resourceType === "Observation" && u.path === "text" && u.summary?.includes("lightheaded"),
      ),
    ).toBe(true);

    const enc = encodeBp(mod, JSON.stringify(res.model));
    expect(enc.status).toBe(BP_ST.OK);
  });
});

describe("cgm-agp fromBundle processor", () => {
  test("round-trips decoded FHIR Bundles from real cgm-agp examples through cgm-agp.wasm", async () => {
    const mod = await loadCgmModule();
    const examples = [
      "codecs/cgm-agp/examples/clinic-3d-compact.json",
      "codecs/cgm-agp/examples/libre-7d-exact.json",
    ];

    for (const relPath of examples) {
      const origModel = loadJson(relPath);
      const enc1 = encodeCgm(mod, JSON.stringify(origModel));
      expect(enc1.status).toBe(CGM_ST.OK);

      const dec1 = decodeCgm(mod, enc1.bytes);
      expect(dec1.status).toBe(CGM_ST.OK);
      const bundle = JSON.parse(dec1.text);
      const snapshot = JSON.stringify(bundle);

      expect(CGM_AGP_FROM_BUNDLE.canProject(bundle)).toBeGreaterThanOrEqual(90);
      expect(IPS_FROM_BUNDLE.canProject(bundle)).toBe(0);
      expect(BP_SMBP_FROM_BUNDLE.canProject(bundle)).toBe(0);

      const projected = CGM_AGP_FROM_BUNDLE.fromBundle(bundle);
      expect(JSON.stringify(bundle)).toBe(snapshot);
      expect(projected.clinicalUnmapped).toEqual([]);
      // All 7 codec-derived AGP summary Observations go into structuralIgnored
      const ignoredSummaries = projected.structuralIgnored.filter((i) =>
        i.reason.includes("Derived CGM/AGP summary"),
      );
      expect(ignoredSummaries.length).toBe(7);
      expect(projected.model.readings.length).toBe(origModel.readings.length);
      expect(projected.model.nominalIntervalMin).toBe(origModel.nominalIntervalMin);

      const enc2 = encodeCgm(mod, JSON.stringify(projected.model));
      expect(enc2.status).toBe(CGM_ST.OK);
      expect(Buffer.from(enc2.bytes).equals(Buffer.from(enc1.bytes))).toBe(true);
    }
  });

  test("handles messy HL7 CGM IG Bundle: mg/dL + mmol/L conversion, AGP summaries, additional narrative, and unmapped MedicationRequest", async () => {
    const mod = await loadCgmModule();
    const messyCgmBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:pat-cgm",
          resource: {
            resourceType: "Patient",
            name: [{ family: "Alvarez", given: ["Luis"] }],
            birthDate: "1991-03-22",
            gender: "male", // intentionally ignored by CgmPatient schema (no extra key!)
          },
        },
        {
          fullUrl: "urn:uuid:dev-cgm",
          resource: {
            resourceType: "Device",
            deviceName: [{ name: "Dexcom G7", type: "user-friendly-name" }],
            serialNumber: "DX7-88120",
          },
        },
        {
          fullUrl: "urn:uuid:agp-mean",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "97507-8", display: "Mean glucose" }] },
            effectivePeriod: { start: "2026-04-01T08:00:00Z", end: "2026-04-01T08:15:00Z" },
            valueQuantity: { value: 118, unit: "mg/dL" },
          },
        },
        {
          fullUrl: "urn:uuid:agp-gmi",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "97506-0", display: "GMI" }] },
            valueQuantity: { value: 6.1, unit: "%" },
          },
        },
        {
          fullUrl: "urn:uuid:g-3",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "14745-4" }] },
            effectiveDateTime: "2026-04-01T08:15:00Z",
            valueQuantity: { value: 7.0, unit: "mmol/L", code: "mmol/L" }, // 7.0 * 18.0182 = 126
          },
        },
        {
          fullUrl: "urn:uuid:g-1",
          resource: {
            resourceType: "Observation",
            status: "final",
            text: { status: "additional", div: "<div>Post-breakfast rise noted by patient.</div>" },
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            effectiveDateTime: "2026-04-01T08:00:00Z",
            device: { reference: "urn:uuid:dev-cgm" },
            valueQuantity: { value: 108, unit: "mg/dL", code: "mg/dL" },
          },
        },
        {
          fullUrl: "urn:uuid:g-2",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "15074-8" }] },
            effectiveDateTime: "2026-04-01T08:05:00Z",
            valueQuantity: { value: 6.2, unit: "mmol/L", code: "mmol/L" }, // 6.2 * 18.0182 = 112
          },
        },
        {
          fullUrl: "urn:uuid:g-4",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            effectiveDateTime: "2026-04-01T08:10:00Z",
            valueQuantity: { value: 119, unit: "mg/dL", code: "mg/dL" },
          },
        },
        {
          fullUrl: "urn:uuid:medreq-extra",
          resource: {
            resourceType: "MedicationRequest",
            status: "active",
            medicationCodeableConcept: { text: "Insulin lispro" },
          },
        },
      ],
    };

    const snapshot = JSON.stringify(messyCgmBundle);
    expect(CGM_AGP_FROM_BUNDLE.canProject(messyCgmBundle)).toBeGreaterThanOrEqual(80);

    const res = CGM_AGP_FROM_BUNDLE.fromBundle(messyCgmBundle);
    expect(JSON.stringify(messyCgmBundle)).toBe(snapshot);

    expect(res.model.utcOffset).toBe("+00:00");
    expect(res.model.timePrecision).toBe("minute");
    expect(res.model.nominalIntervalMin).toBe(5);
    expect(res.model.readings).toEqual([
      { time: "2026-04-01T08:00+00:00", mgdl: 108 },
      { time: "2026-04-01T08:05+00:00", mgdl: 112 },
      { time: "2026-04-01T08:10+00:00", mgdl: 119 },
      { time: "2026-04-01T08:15+00:00", mgdl: 126 },
    ]);

    // Both AGP summaries ignored structurally
    expect(res.structuralIgnored.filter((i) => i.reason.includes("Derived CGM/AGP summary")).length).toBe(2);
    // Additional narrative + MedicationRequest flagged in clinicalUnmapped
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "MedicationRequest")).toBe(true);
    expect(
      res.clinicalUnmapped.some(
        (u) => u.resourceType === "Observation" && u.path === "text" && u.summary?.includes("Post-breakfast"),
      ),
    ).toBe(true);

    const enc = encodeCgm(mod, JSON.stringify(res.model));
    expect(enc.status).toBe(CGM_ST.OK);
  });
});
