import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FromBundleSafetyError } from "../../src/from-bundle.ts";
import { callCodecExport, validateBundle } from "../../src/host.ts";
import {
  canProject,
  CIED_IMPLANT_FROM_BUNDLE,
  fromBundle,
  FromBundleStrictError,
  SHC2_CIED_IMPLANT_BUNDLE_PROFILE,
} from "./from-bundle.ts";

const DIR = fileURLToPath(new URL(".", import.meta.url));
const POS_DIR = join(DIR, "profiles", "fixtures", "positive");
const NEG_DIR = join(DIR, "profiles", "fixtures", "negative");

const wasmBytes = new Uint8Array(
  await Bun.file(new URL("./cied-implant.wasm", import.meta.url)).arrayBuffer(),
);
const wasmMod = await WebAssembly.compile(wasmBytes);

describe("cied-implant from-bundle", () => {
  test("exports conform to FromBundleProcessor contract", () => {
    expect(CIED_IMPLANT_FROM_BUNDLE.codecName).toBe("cied-implant");
    expect(CIED_IMPLANT_FROM_BUNDLE.canProject).toBe(canProject);
    expect(CIED_IMPLANT_FROM_BUNDLE.fromBundle).toBe(fromBundle);
    expect(SHC2_CIED_IMPLANT_BUNDLE_PROFILE).toBe(
      "https://lab.smarthealth.cards/StructureDefinition/shc2-cied-implant-bundle",
    );
  });

  const posFiles = readdirSync(POS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  for (const f of posFiles) {
    test(`positive fixture ${f}: strict projection (0 clinicalUnmapped) + WASM round-trip + wire parity + non-mutation`, async () => {
      const bundle = JSON.parse(readFileSync(join(POS_DIR, f), "utf8"));
      const snapshot = structuredClone(bundle);

      expect(canProject(bundle)).toBe(100);

      const res = fromBundle(bundle, { strict: true });
      expect(res.codecName).toBe("cied-implant");
      expect(res.clinicalUnmapped).toEqual([]);
      expect(res.mappedEntries).toBe(res.sourceEntries);
      expect(bundle).toEqual(snapshot);

      const encProjected = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(res.model));
      expect(encProjected.status).toBe(0);

      const encDirect = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle }));
      expect(encDirect.status).toBe(0);
      expect(encProjected.bytes).toEqual(encDirect.bytes);

      const dec = await callCodecExport(wasmMod, "shc_decode", encProjected.bytes);
      expect(dec.status).toBe(0);
      const reEnc = await callCodecExport(wasmMod, "shc_encode", new TextDecoder().decode(dec.bytes));
      expect(reEnc.status).toBe(0);
      expect(reEnc.bytes).toEqual(encProjected.bytes);
    });
  }

  const negFiles = readdirSync(NEG_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  for (const f of negFiles) {
    test(`negative fixture ${f}: rejected in strict mode`, () => {
      const bundle = JSON.parse(readFileSync(join(NEG_DIR, f), "utf8"));
      expect(() => fromBundle(bundle, { strict: true })).toThrow();
    });
  }

  test("detects CIED bundle without meta.profile and refuses non-CIED implantable devices (hip/knee)", () => {
    const bundleNoProfile = JSON.parse(readFileSync(join(POS_DIR, posFiles[0]!), "utf8"));
    delete bundleNoProfile.meta;
    for (const e of bundleNoProfile.entry) {
      delete e.resource.meta;
    }
    expect(canProject(bundleNoProfile)).toBeGreaterThanOrEqual(90);

    const hipProsthesisBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:pat-1",
          resource: {
            resourceType: "Patient",
            id: "pat-1",
            identifier: [{ system: "http://example.org", value: "P1" }],
            name: [{ family: "Shaw", given: ["Amy"] }],
            gender: "female",
            birthDate: "1980-01-01",
          },
        },
        {
          fullUrl: "urn:uuid:dev-hip",
          resource: {
            resourceType: "Device",
            id: "dev-hip",
            status: "active",
            manufacturer: "ACME",
            serialNumber: "HIP-1",
            modelNumber: "Stem-1",
            type: {
              coding: [{ system: "http://snomed.info/sct", code: "468063009", display: "Coated femoral stem prosthesis" }],
            },
            patient: { reference: "Patient/pat-1" },
          },
        },
      ],
    };
    expect(canProject(hipProsthesisBundle)).toBe(0);
  });

  test("refuses multi-patient Bundles cleanly", () => {
    const multiPat = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "Patient/1",
          resource: {
            resourceType: "Patient",
            id: "1",
            identifier: [{ system: "http://example.org", value: "P1" }],
            name: [{ family: "One", given: ["Pat"] }],
            gender: "male",
            birthDate: "1960-01-01",
          },
        },
        {
          fullUrl: "Patient/2",
          resource: {
            resourceType: "Patient",
            id: "2",
            identifier: [{ system: "http://example.org", value: "P2" }],
            name: [{ family: "Two", given: ["Pat"] }],
            gender: "female",
            birthDate: "1965-02-02",
          },
        },
      ],
    };
    expect(canProject(multiPat)).toBe(0);
    expect(() => fromBundle(multiPat)).toThrow(/Multi-patient/i);
  });

  test("projects upstream CardX CIED R5 IDCO Bundle honestly and encodes via real WASM", async () => {
    const cardxR5Bundle = {
      resourceType: "Bundle",
      type: "collection",
      timestamp: "2024-01-15T10:30:00-05:00",
      entry: [
        {
          resource: {
            resourceType: "Patient",
            id: "uc1ACMEPatient",
            identifier: [{ use: "official", system: "http://example.org", value: "ACME1111" }],
            name: [{ family: "Doe", given: ["Jim", "ACME"] }],
            telecom: [{ system: "phone", value: "111-555-4444", use: "mobile" }],
            gender: "male",
            birthDate: "1958-01-01",
          },
        },
        {
          resource: {
            resourceType: "Device",
            id: "uc1ACMEICD",
            manufacturer: "ACME Devices",
            serialNumber: "uc1ACMEICD",
            modelNumber: "ICDExample1",
            type: [{ coding: [{ system: "urn:iso:std:iso:11073:10101", code: "753666" }] }],
          },
        },
        {
          resource: {
            resourceType: "Device",
            id: "ACMELead",
            manufacturer: "ACME Devices",
            serialNumber: "ACMELead",
            modelNumber: "LeadExample1",
            parent: { reference: "Device/uc1ACMEICD" },
          },
        },
        {
          resource: {
            resourceType: "DeviceAssociation",
            id: "assoc-gen",
            device: { reference: "Device/uc1ACMEICD" },
            status: { coding: [{ system: "http://hl7.org/fhir/deviceassociation-status", code: "implanted" }] },
            subject: { reference: "Patient/uc1ACMEPatient" },
            period: { start: "2020-06-01" },
          },
        },
        {
          resource: {
            resourceType: "Observation",
            id: "IDCOExample",
            status: "final",
            code: {
              coding: [{ system: "http://hl7.org/fhir/uv/cardx-cied/CodeSystem/CardXCIED", code: "IDCO" }],
            },
            component: [
              {
                code: { coding: [{ system: "urn:iso:std:iso:11073:10101", code: "721216" }] },
                valueDateTime: "2024-01-15T10:00:00Z",
              },
              {
                code: { coding: [{ system: "urn:iso:std:iso:11073:10101", code: "721280" }] },
                valueCodeableConcept: {
                  coding: [{ system: "urn:iso:std:iso:11073:10101", code: "754113", display: "MDC_IDC_ENUM_BATTERY_STATUS_BOS" }],
                },
              },
              {
                code: { coding: [{ system: "urn:iso:std:iso:11073:10101", code: "721344", display: "MDC_IDC_MSMT_BATTERY_VOLTAGE" }] },
                valueQuantity: { value: 6.2, unit: "V", system: "http://unitsofmeasure.org", code: "V" },
              },
              {
                code: { coding: [{ system: "urn:iso:std:iso:11073:10101", code: "721472" }] },
                valueQuantity: { value: 38, unit: "mo", system: "http://unitsofmeasure.org", code: "mo" },
              },
              {
                code: { coding: [{ system: "urn:iso:std:iso:11073:10101", code: "721536" }] },
                valueQuantity: { value: 75, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
              },
              {
                code: { coding: [{ system: "urn:iso:std:iso:11073:10101", code: "722432" }] },
                valueQuantity: { value: 530, unit: "Ohm", system: "http://unitsofmeasure.org", code: "Ohm" },
              },
            ],
          },
        },
        {
          resource: {
            resourceType: "Organization",
            id: "ACMEOrg",
            name: "ACME Medical Center",
          },
        },
        {
          resource: {
            resourceType: "Practitioner",
            id: "DrSmith",
            name: [{ family: "Smith", given: ["Jane"], prefix: ["Dr."] }],
            telecom: [{ system: "phone", value: "555-867-5309", use: "work" }],
          },
        },
      ],
    };

    expect(canProject(cardxR5Bundle)).toBeGreaterThanOrEqual(80);
    const snapshot = structuredClone(cardxR5Bundle);
    const res = fromBundle(cardxR5Bundle);
    expect(cardxR5Bundle).toEqual(snapshot);

    // Honestly reports R5 DeviceAssociation, unmapped Patient.telecom, unmapped IDCO battery voltage, etc.
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "DeviceAssociation")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Patient" && u.path === "telecom")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.summary?.includes("BATTERY_VOLTAGE"))).toBe(true);
    expect(() => fromBundle(cardxR5Bundle, { strict: true })).toThrow(FromBundleStrictError);

    // Encodes & decodes cleanly through real WASM!
    const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(res.model));
    expect(enc.status).toBe(0);
    const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
    expect(dec.status).toBe(0);
    // Zero synthetic placeholders ("Unspecified implant site" / "Unspecified chamber") in decoded output
    expect(dec.text).not.toContain("Unspecified implant site");
    expect(dec.text).not.toContain("Unspecified chamber");
  });

  test("Rule A: omits Patient.gender, generator implantDate/site, and lead chamber/date with zero synthetic placeholders", async () => {
    const minimalCardx = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:p1",
          resource: {
            resourceType: "Patient",
            identifier: [{ system: "urn:oid:2.16.840.1.113883.19.5", value: "MRN-CARDX-1" }],
            name: [{ family: "Kowalski", given: ["Marek"] }],
            birthDate: "1964-07-22",
            // gender intentionally omitted
          },
        },
        {
          fullUrl: "urn:uuid:g1",
          resource: {
            resourceType: "Device",
            status: "active",
            manufacturer: "Abbott",
            serialNumber: "ABT-991002",
            modelNumber: "Gallant HF CDHFA500Q",
            type: {
              coding: [{ system: "http://snomed.info/sct", code: "704707009" }],
            },
            property: [
              {
                type: {
                  coding: [{ system: "https://lab.smarthealth.cards/CodeSystem/cied-implant", code: "mri-safety-status" }],
                },
                valueCode: [
                  {
                    coding: [{ system: "https://lab.smarthealth.cards/CodeSystem/cied-implant", code: "mr-conditional" }],
                  },
                ],
              },
            ],
            patient: { reference: "urn:uuid:p1" },
          },
        },
        {
          fullUrl: "urn:uuid:l1",
          resource: {
            resourceType: "Device",
            status: "active",
            manufacturer: "Abbott",
            serialNumber: "ABT-L1002",
            modelNumber: "Durata 7122Q",
            type: {
              coding: [{ system: "http://snomed.info/sct", code: "705939002" }],
            },
            property: [
              {
                type: {
                  coding: [{ system: "urn:iso:std:iso:11073:10101", code: "720970" }],
                },
                valueCode: [
                  {
                    coding: [{ system: "urn:iso:std:iso:11073:10101", code: "753985" }],
                  },
                ],
              },
            ],
            patient: { reference: "urn:uuid:p1" },
            parent: { reference: "urn:uuid:g1" },
          },
        },
        {
          fullUrl: "urn:uuid:m1",
          resource: {
            resourceType: "Observation",
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "procedure" }] }],
            code: { coding: [{ system: "https://lab.smarthealth.cards/CodeSystem/cied-implant", code: "mri-safety-status" }] },
            subject: { reference: "urn:uuid:p1" },
            valueCodeableConcept: {
              coding: [{ system: "https://lab.smarthealth.cards/CodeSystem/cied-implant", code: "mr-conditional" }],
            },
            device: { reference: "urn:uuid:g1" },
          },
        },
      ],
    };

    const res = fromBundle(minimalCardx);
    expect(res.clinicalUnmapped).toEqual([]);

    const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(res.model));
    expect(enc.status).toBe(0);
    const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
    expect(dec.status).toBe(0);

    const decoded = JSON.parse(dec.text) as { bundle: any };
    expect(() => validateBundle(decoded.bundle)).not.toThrow();
    expect(decoded.bundle.entry[0].resource.gender).toBeUndefined();
    expect(decoded.bundle.entry[1].resource.property.length).toBe(1); // mriSafety only
    expect(decoded.bundle.entry[2].resource.property.length).toBe(1); // leadStatus only
    expect(decoded.bundle.entry[3].resource.effectiveDateTime).toBeUndefined();

    // Bit-for-bit idempotence
    const reEnc = await callCodecExport(wasmMod, "shc_encode", dec.text);
    expect(reEnc.status).toBe(0);
    expect(reEnc.bytes).toEqual(enc.bytes);
  });

  test("checkSafetyExtensions fails closed with FromBundleSafetyError on modifierExtension", () => {
    const pos = JSON.parse(readFileSync(join(POS_DIR, "pos-leadless-minimal-uuid.json"), "utf8"));
    pos.entry[1].resource.modifierExtension = [
      { url: "https://example.org/fhir/StructureDefinition/device-explanted-negation", valueBoolean: true },
    ];
    expect(() => fromBundle(pos, { strict: false })).toThrow(FromBundleSafetyError);
  });
});
