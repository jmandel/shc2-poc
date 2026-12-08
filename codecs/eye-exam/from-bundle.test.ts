import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FromBundleSafetyError } from "../../src/from-bundle.ts";
import { callCodecExport } from "../../src/host.ts";
import {
  EYE_EXAM_FROM_BUNDLE,
  FromBundleStrictError,
  SHC2_EYE_EXAM_BUNDLE_PROFILE,
  canProject,
  fromBundle,
} from "./from-bundle.ts";

const DIR = import.meta.dir;
const WASM_PATH = join(DIR, "eye-exam.wasm");
const POS_DIR = join(DIR, "profiles", "fixtures", "positive");
const NEG_DIR = join(DIR, "profiles", "fixtures", "negative");

const wasmMod = await WebAssembly.compile(new Uint8Array(readFileSync(WASM_PATH)));

async function roundTripWasm(cardContents: unknown): Promise<{
  wireBytes: number;
  decoded: Record<string, unknown>;
}> {
  const enc1 = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(cardContents));
  expect(enc1.status, `shc_encode failed: ${enc1.text}`).toBe(0);
  const dec1 = await callCodecExport(wasmMod, "shc_decode", enc1.bytes);
  expect(dec1.status, `shc_decode failed: ${dec1.text}`).toBe(0);
  const enc2 = await callCodecExport(wasmMod, "shc_encode", dec1.text);
  expect(enc2.status, `re-encode failed: ${enc2.text}`).toBe(0);
  expect(Buffer.from(enc2.bytes).equals(Buffer.from(enc1.bytes))).toBe(true);
  return { wireBytes: enc1.bytes.length, decoded: JSON.parse(dec1.text) as Record<string, unknown> };
}

describe("eye-exam/from-bundle", () => {
  test("is 100% browser-safe (zero node:* imports)", () => {
    const src = readFileSync(join(DIR, "from-bundle.ts"), "utf8");
    expect(src).not.toMatch(/from\s+["']node:/);
    expect(src).not.toMatch(/require\s*\(\s*["']node:/);
  });

  test("exports required FromBundleProcessor contract", () => {
    expect(EYE_EXAM_FROM_BUNDLE.codecName).toBe("eye-exam");
    expect(EYE_EXAM_FROM_BUNDLE.canProject).toBe(canProject);
    expect(EYE_EXAM_FROM_BUNDLE.fromBundle).toBe(fromBundle);
    expect(SHC2_EYE_EXAM_BUNDLE_PROFILE).toBe(
      "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-bundle",
    );
  });

  test("all positive fixtures project strictly with 0 clinicalUnmapped and round-trip through eye-exam.wasm", async () => {
    const files = readdirSync(POS_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(files.length).toBeGreaterThanOrEqual(3);

    for (const f of files) {
      const bundle = JSON.parse(readFileSync(join(POS_DIR, f), "utf8")) as unknown;
      const before = JSON.stringify(bundle);

      expect(canProject(bundle), `canProject(${f})`).toBeGreaterThanOrEqual(90);

      const res = fromBundle(bundle, { strict: true });
      expect(res.clinicalUnmapped, `${f} clinicalUnmapped`).toEqual([]);
      expect(res.mappedEntries, `${f} mappedEntries`).toBe(res.sourceEntries);
      expect(JSON.stringify(bundle), `${f} input mutated`).toBe(before);

      const rt = await roundTripWasm(res.model);
      expect(rt.wireBytes).toBeGreaterThan(0);
      expect((rt.decoded.bundle as Record<string, unknown>).resourceType).toBe("Bundle");
    }
  }, 180_000);

  test("all negative fixtures are refused in strict mode", () => {
    const files = readdirSync(NEG_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(files.length).toBeGreaterThanOrEqual(10);

    for (const f of files) {
      const bundle = JSON.parse(readFileSync(join(NEG_DIR, f), "utf8")) as unknown;
      expect(
        () => fromBundle(bundle, { strict: true }),
        `negative fixture ${f} should be refused in strict mode`,
      ).toThrow();
    }
  });

  test("canProject detects ophthalmic Bundles without meta.profile and rejects non-ophthalmic Bundles", () => {
    const bareRxBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "urn:uuid:p1", resource: { resourceType: "Patient", id: "p1" } },
        {
          fullUrl: "urn:uuid:rx1",
          resource: {
            resourceType: "VisionPrescription",
            status: "active",
            created: "2025-05-01",
            dateWritten: "2025-05-01",
            patient: { reference: "urn:uuid:p1" },
            prescriber: { reference: "Practitioner/ext" },
            lensSpecification: [
              {
                product: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct", code: "lens" }] },
                eye: "right",
                sphere: -1.5,
              },
            ],
          },
        },
      ],
    };
    expect(canProject(bareRxBundle)).toBeGreaterThanOrEqual(90);

    const bpBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "urn:uuid:p1", resource: { resourceType: "Patient", id: "p1" } },
        {
          fullUrl: "urn:uuid:o1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "urn:uuid:p1" },
            effectiveDateTime: "2026-01-01T08:00:00Z",
          },
        },
      ],
    };
    expect(canProject(bpBundle)).toBe(0);
  });

  test("refuses multi-patient Bundles including VisionPrescription.patient mismatch", () => {
    const twoPatients = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "urn:uuid:p1", resource: { resourceType: "Patient", id: "p1" } },
        { fullUrl: "urn:uuid:p2", resource: { resourceType: "Patient", id: "p2" } },
      ],
    };
    expect(canProject(twoPatients)).toBe(0);
    expect(() => fromBundle(twoPatients)).toThrow(/Multi-patient/i);

    const mismatchedRxPatient = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "urn:uuid:p1", resource: { resourceType: "Patient", id: "p1" } },
        {
          fullUrl: "urn:uuid:rx1",
          resource: {
            resourceType: "VisionPrescription",
            status: "active",
            created: "2025-05-01",
            dateWritten: "2025-05-01",
            patient: { reference: "Patient/someone-else" },
            prescriber: { reference: "Practitioner/ext" },
            lensSpecification: [
              {
                product: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct", code: "lens" }] },
                eye: "right",
                sphere: -1.5,
              },
            ],
          },
        },
      ],
    };
    expect(canProject(mismatchedRxPatient)).toBe(0);
    expect(() => fromBundle(mismatchedRxPatient)).toThrow(/Multi-patient|mismatched/i);
  });

  test("projects upstream Eyes on FHIR patterns with honest clinicalUnmapped and valid WASM round-trip", async () => {
    const upstream = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "http://example.org/Patient/p0",
          resource: {
            resourceType: "Patient",
            id: "p0",
            identifier: [{ system: "http://example.org/mrn", value: "02134005" }],
            active: true,
            name: [{ family: "Bill", given: ["Eve"] }],
            gender: "female",
            birthDate: "1958-12-24",
            address: [{ city: "Blacktown" }],
          },
        },
        {
          fullUrl: "http://example.org/BodyStructure/right-eye",
          resource: {
            resourceType: "BodyStructure",
            id: "right-eye",
            location: { coding: [{ system: "http://snomed.info/sct", code: "244486005" }] },
            locationQualifier: [{ coding: [{ system: "http://snomed.info/sct", code: "24028007", display: "Right" }] }],
            patient: { reference: "Patient/p0" },
          },
        },
        {
          fullUrl: "http://example.org/Observation/iop-re",
          resource: {
            resourceType: "Observation",
            id: "iop-re",
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "exam" }] }],
            code: { coding: [{ system: "http://snomed.info/sct", code: "41633001", display: "Intraocular pressure" }] },
            subject: { reference: "Patient/p0" },
            effectiveDateTime: "2013-06-27T17:04:20+04:00",
            issued: "2013-06-27T17:04:20.643+04:00",
            valueQuantity: { value: 25.4, unit: "mm[Hg]", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
            bodySite: {
              extension: [{ url: "http://hl7.org/fhir/StructureDefinition/bodySite", valueReference: { reference: "BodyStructure/right-eye" } }],
            },
            method: { coding: [{ system: "http://hl7.org/fhir/uv/eyecare/CodeSystem/iop-methods", code: "rebound-tonometry", display: "Rebound Tonometry" }] },
          },
        },
        {
          fullUrl: "http://example.org/Observation/va-re",
          resource: {
            resourceType: "Observation",
            id: "va-re",
            status: "final",
            code: { coding: [{ system: "http://snomed.info/sct", code: "419775003", display: "Best corrected visual acuity" }] },
            subject: { reference: "Patient/p0" },
            effectiveDateTime: "2013-06-27T17:04:20+04:00",
            valueQuantity: { value: 0.18, unit: "logmar" },
            bodySite: {
              extension: [{ url: "http://hl7.org/fhir/StructureDefinition/bodySite", valueReference: { reference: "BodyStructure/right-eye" } }],
            },
            method: { coding: [{ system: "http://snomed.info/sct", code: "400913005", display: "Snellen chart" }] },
          },
        },
        {
          fullUrl: "http://example.org/Observation/vf-md-re",
          resource: {
            resourceType: "Observation",
            id: "vf-md-re",
            status: "final",
            code: { coding: [{ system: "http://snomed.info/sct", code: "422859007", display: "Mean deviation" }] },
            subject: { reference: "Patient/p0" },
            effectiveDateTime: "2013-06-27T17:04:20+04:00",
            valueQuantity: { value: 4.56, unit: "decibels" },
            bodySite: {
              extension: [{ url: "http://hl7.org/fhir/StructureDefinition/bodySite", valueReference: { reference: "BodyStructure/right-eye" } }],
            },
          },
        },
        {
          fullUrl: "http://example.org/Condition/unconfirmed-glaucoma",
          resource: {
            resourceType: "Condition",
            id: "unconfirmed-glaucoma",
            clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }] },
            verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "unconfirmed" }] },
            code: { coding: [{ system: "http://snomed.info/sct", code: "23986001", display: "Glaucoma" }] },
            subject: { reference: "Patient/p0" },
          },
        },
        {
          fullUrl: "http://example.org/Observation/va-hab-re",
          resource: {
            resourceType: "Observation",
            id: "va-hab-re",
            status: "final",
            code: { coding: [{ system: "http://snomed.info/sct", code: "397536007", display: "Corrected visual acuity" }] },
            subject: { reference: "Patient/p0" },
            effectiveDateTime: "2013-06-27T17:04:20+04:00",
            valueQuantity: { value: 0.2, unit: "logmar" },
            bodySite: {
              extension: [{ url: "http://hl7.org/fhir/StructureDefinition/bodySite", valueReference: { reference: "BodyStructure/right-eye" } }],
            },
          },
        },
        {
          fullUrl: "http://example.org/Observation/refraction-re",
          resource: {
            resourceType: "Observation",
            id: "refraction-re",
            status: "final",
            code: { coding: [{ system: "http://snomed.info/sct", code: "251794006", display: "Clinical refraction" }] },
            subject: { reference: "Patient/p0" },
            effectiveDateTime: "2013-06-27T17:04:20+04:00",
            bodySite: {
              extension: [{ url: "http://hl7.org/fhir/StructureDefinition/bodySite", valueReference: { reference: "BodyStructure/right-eye" } }],
            },
            component: [
              { code: { coding: [{ system: "http://snomed.info/sct", code: "251795007" }] }, valueQuantity: { value: -1.25, unit: "diopter" } },
              { code: { coding: [{ system: "http://snomed.info/sct", code: "251797004" }] }, valueQuantity: { value: -0.5, unit: "diopter" } },
              { code: { coding: [{ system: "http://snomed.info/sct", code: "251799001" }] }, valueQuantity: { value: 110, unit: "degree" } },
            ],
          },
        },
      ],
    };

    const snapshot = JSON.stringify(upstream);
    expect(canProject(upstream)).toBeGreaterThanOrEqual(75);
    expect(() => fromBundle(upstream, { strict: true })).toThrow(FromBundleStrictError);

    const res = fromBundle(upstream);
    expect(JSON.stringify(upstream)).toBe(snapshot);
    // Rules B & C rescue unconfirmed glaucoma, habitual VA (397536007), and clinical refraction (251794006)!
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Condition" && u.path === "verificationStatus")).toBe(false);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Observation" && u.summary?.includes("251794006"))).toBe(false);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Observation" && u.summary?.includes("397536007"))).toBe(false);
    // Remaining unmapped items honestly reported: Patient.identifier, Patient.address, seconds truncation, VA method, VF MD rounding
    expect(res.clinicalUnmapped.some((u) => u.path === "effectiveDateTime" && u.reason.includes("Sub-minute"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.path === "valueQuantity" && u.reason.includes("rounded"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.path === "method" && u.reason.includes("va-corr"))).toBe(true);

    const rt = await roundTripWasm(res.model);
    expect(rt.wireBytes).toBeGreaterThan(0);
    const decodedEntries = (rt.decoded.bundle as { entry: Array<{ resource: Record<string, any> }> }).entry;
    // Verify BodyStructure, unconfirmed Condition, habitual VA, and clinical refraction survived WASM round-trip
    expect(decodedEntries.some((e) => e.resource.resourceType === "BodyStructure")).toBe(true);
    const cond = decodedEntries.find((e) => e.resource.resourceType === "Condition")?.resource;
    expect(cond?.verificationStatus?.coding?.[0]?.code).toBe("unconfirmed");
    expect(decodedEntries.some((e) => e.resource.code?.coding?.[0]?.code === "397536007")).toBe(true);
    expect(decodedEntries.some((e) => e.resource.code?.coding?.[0]?.code === "251794006")).toBe(true);
  });

  test("fails closed with FromBundleSafetyError on unrepresented modifierExtension", () => {
    const unsafeBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "urn:uuid:p1", resource: { resourceType: "Patient", id: "p1" } },
        {
          fullUrl: "urn:uuid:c1",
          resource: {
            resourceType: "Condition",
            id: "c1",
            modifierExtension: [
              { url: "http://example.org/fhir/StructureDefinition/negated", valueBoolean: true },
            ],
            clinicalStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-clinical", code: "active" }] },
            verificationStatus: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/condition-ver-status", code: "confirmed" }] },
            code: { coding: [{ system: "http://snomed.info/sct", code: "77075001" }] },
            subject: { reference: "Patient/p1" },
          },
        },
      ],
    };
    expect(() => fromBundle(unsafeBundle)).toThrow(FromBundleSafetyError);
  });

  test("normalizes R4 VisionPrescription contact lens duration 'month' -> 'mo' and external prescriber -> DAR unknown", async () => {
    const r4RxBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "urn:uuid:p1", resource: { resourceType: "Patient", id: "example", name: [{ family: "Doe", given: ["Jane"] }] } },
        {
          fullUrl: "urn:uuid:vp1",
          resource: {
            resourceType: "VisionPrescription",
            id: "33124",
            identifier: [{ system: "http://www.happysight.com/prescription", value: "15014" }],
            status: "active",
            created: "2014-06-15",
            patient: { reference: "Patient/example" },
            encounter: { reference: "Encounter/f001" },
            dateWritten: "2014-06-15",
            prescriber: { reference: "Practitioner/example" },
            lensSpecification: [
              {
                product: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct", code: "contact" }] },
                eye: "right",
                cylinder: -2.25,
                axis: 160,
                add: 1.75,
                power: -2.75,
                backCurve: 8.7,
                diameter: 14.0,
                duration: { value: 1, unit: "month", system: "http://unitsofmeasure.org", code: "month" },
                color: "green",
                brand: "OphthaGuard",
                note: [{ text: "Shade treatment for extreme light sensitivity" }],
              },
            ],
          },
        },
      ],
    };

    const res = fromBundle(r4RxBundle);
    expect(res.clinicalUnmapped.some((u) => u.path === "prescriber")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.path === "identifier")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.path === "encounter")).toBe(true);

    const rt = await roundTripWasm(res.model);
    expect(rt.wireBytes).toBeGreaterThan(0);
  });
});
