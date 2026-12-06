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
