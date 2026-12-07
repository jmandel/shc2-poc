import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { callCodecExport } from "../../src/host.ts";
import {
  canProject,
  fromBundle,
  FromBundleStrictError,
  INSURANCE_CARD_FROM_BUNDLE,
  SHC2_INSURANCE_CARD_BUNDLE_PROFILE,
} from "./from-bundle.ts";

const DIR = fileURLToPath(new URL(".", import.meta.url));
const POS_DIR = join(DIR, "profiles", "fixtures", "positive");
const NEG_DIR = join(DIR, "profiles", "fixtures", "negative");

const wasmBytes = new Uint8Array(
  await Bun.file(new URL("./insurance-card.wasm", import.meta.url)).arrayBuffer(),
);
const wasmMod = await WebAssembly.compile(wasmBytes);

describe("insurance-card from-bundle", () => {
  test("exports conform to FromBundleProcessor contract", () => {
    expect(INSURANCE_CARD_FROM_BUNDLE.codecName).toBe("insurance-card");
    expect(INSURANCE_CARD_FROM_BUNDLE.canProject).toBe(canProject);
    expect(INSURANCE_CARD_FROM_BUNDLE.fromBundle).toBe(fromBundle);
    expect(SHC2_INSURANCE_CARD_BUNDLE_PROFILE).toBe(
      "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle",
    );
  });

  const posFiles = readdirSync(POS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  for (const f of posFiles) {
    test(`positive fixture ${f}: strict projection (0 clinicalUnmapped) + WASM round-trip + non-mutation`, async () => {
      const raw = readFileSync(join(POS_DIR, f), "utf8");
      const bundle = JSON.parse(raw);
      const snapshot = structuredClone(bundle);

      expect(canProject(bundle)).toBe(100);

      const res = fromBundle(bundle, { strict: true });
      expect(res.codecName).toBe("insurance-card");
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

  test("projects upstream C4DIC Bundle (without InsurancePlan, with extra extensions/classes/contacts) honestly and encodes via WASM", async () => {
    const upstreamC4dic = {
      resourceType: "Bundle",
      type: "searchset",
      entry: [
        {
          fullUrl: "https://payer.example.org/fhir/Patient/pat-ben",
          resource: {
            resourceType: "Patient",
            id: "pat-ben",
            meta: {
              versionId: "1",
              lastUpdated: "2024-03-01T10:00:00Z",
              profile: ["http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient"],
            },
            text: { status: "generated", div: "<div xmlns=\"http://www.w3.org/1999/xhtml\">Jane Doe</div>" },
            identifier: [
              {
                type: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0203", code: "MB" }] },
                system: "https://payer.example.org/memberid",
                value: "MEM-999-02",
              },
            ],
            active: true,
            name: [{ family: "Doe", given: ["Jane"] }],
            telecom: [{ system: "phone", value: "555-0100" }],
            gender: "female",
            birthDate: "1990-11-12",
          },
        },
        {
          fullUrl: "https://payer.example.org/fhir/Patient/pat-sub",
          resource: {
            resourceType: "Patient",
            id: "pat-sub",
            meta: {
              lastUpdated: "2024-03-01T10:00:00Z",
              profile: ["http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient"],
            },
            name: [{ family: "Doe", given: ["John"] }],
            gender: "male",
            birthDate: "1986-01-01",
          },
        },
        {
          fullUrl: "https://payer.example.org/fhir/Organization/payer-1",
          resource: {
            resourceType: "Organization",
            id: "payer-1",
            meta: {
              lastUpdated: "2024-03-02T12:00:00Z",
              profile: ["http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Organization"],
            },
            identifier: [
              {
                type: {
                  coding: [
                    {
                      system: "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType",
                      code: "payerid",
                    },
                  ],
                },
                value: "45002",
              },
            ],
            active: true,
            name: "Acme Insurance Co",
            contact: [
              {
                purpose: {
                  coding: [{ system: "http://terminology.hl7.org/CodeSystem/contactentity-type", code: "PATINF" }],
                },
                telecom: [
                  { system: "phone", value: "1-800-465-2222" },
                  { system: "url", value: "https://acme.example.org" },
                ],
              },
              {
                purpose: {
                  coding: [
                    {
                      system: "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedContactTypeCS",
                      code: "rxmailorder",
                      display: "Mail Order Pharmacy",
                    },
                  ],
                },
                telecom: [{ system: "phone", value: "1-888-466-1234" }],
              },
            ],
          },
        },
        {
          fullUrl: "https://payer.example.org/fhir/Coverage/cov-1",
          resource: {
            resourceType: "Coverage",
            id: "cov-1",
            meta: {
              lastUpdated: "2024-03-05T08:00:00Z",
              profile: ["http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Coverage"],
            },
            extension: [
              {
                url: "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-CardIssueDate-extension",
                valueDate: "2024-01-01",
              },
              {
                url: "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-AdditionalCardInformation-extension",
                valueAnnotation: { text: "Bring photo ID.\nPresent at check-in." },
              },
            ],
            identifier: [
              {
                type: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0203", code: "MB" }] },
                system: "https://payer.example.org/memberid",
                value: "MEM-999-02",
                assigner: { reference: "Organization/payer-1" },
              },
            ],
            status: "active",
            type: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-ActCode", code: "HIP" }],
              text: "health insurance plan policy",
            },
            subscriber: { reference: "Patient/pat-sub", display: "John Doe" },
            subscriberId: "MEM-999-01",
            beneficiary: { reference: "Patient/pat-ben", display: "Jane Doe" },
            dependent: "02",
            relationship: {
              coding: [{ system: "http://terminology.hl7.org/CodeSystem/subscriber-relationship", code: "spouse" }],
            },
            period: { start: "2024-01-01" },
            payor: [{ reference: "Organization/payer-1" }],
            class: [
              {
                type: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/coverage-class", code: "group" }] },
                value: "993355",
                name: "Stars Inc",
              },
              {
                type: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/coverage-class", code: "plan" }] },
                value: "11461128",
                name: "Acme Gold Plus",
              },
              {
                type: {
                  coding: [
                    {
                      system: "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCoverageClassCS",
                      code: "division",
                    },
                  ],
                },
                value: "11",
              },
            ],
            costToBeneficiary: [
              {
                type: {
                  coding: [
                    {
                      system: "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCopayTypeCS",
                      code: "FamInDed",
                    },
                  ],
                },
                valueMoney: { value: 4000, currency: "USD" },
              },
              {
                type: {
                  coding: [
                    {
                      system: "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCopayTypeCS",
                      code: "FamRxInDed",
                    },
                  ],
                },
                valueMoney: { value: 1500, currency: "USD" },
              },
              {
                type: {
                  coding: [{ system: "http://terminology.hl7.org/CodeSystem/coverage-copay-type", code: "gpvisit" }],
                },
                valueMoney: {
                  extension: [
                    {
                      url: "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BeneficiaryCostString-extension",
                      valueString: "N/A",
                    },
                  ],
                },
              },
            ],
          },
        },
        {
          fullUrl: "https://payer.example.org/fhir/Observation/obs-extra",
          resource: {
            resourceType: "Observation",
            id: "obs-extra",
            status: "final",
            code: { text: "Blood pressure" },
            subject: { reference: "Patient/pat-ben" },
          },
        },
      ],
    };

    const snap = structuredClone(upstreamC4dic);
    expect(canProject(upstreamC4dic)).toBeGreaterThanOrEqual(70);

    const res = fromBundle(upstreamC4dic);
    expect(upstreamC4dic).toEqual(snap);

    // Synthesized InsurancePlan + RelatedPerson subscriber!
    const resourceTypes = res.model.bundle.entry.map((e) => e.resource.resourceType);
    expect(resourceTypes).toEqual(["Patient", "Organization", "Coverage", "RelatedPerson", "InsurancePlan"]);

    // Honest accounting of every dropped field/extension/resource
    const paths = res.clinicalUnmapped.map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}`);
    expect(paths).toContain("Patient.telecom");
    expect(paths).toContain("Organization.contact[1]");
    expect(paths).toContain("Coverage.dependent");
    expect(paths).toContain("Coverage.extension[0]");
    expect(paths).toContain("Coverage.class[1].value");
    expect(paths).toContain("Coverage.class[2]");
    expect(paths).toContain("Coverage.costToBeneficiary[1]");
    expect(paths).toContain("Coverage.costToBeneficiary[2].valueMoney");
    expect(paths).toContain("Observation");

    // Must round-trip cleanly through insurance-card.wasm!
    const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(res.model));
    expect(enc.status).toBe(0);
    const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
    expect(dec.status).toBe(0);

    // Strict mode must refuse this lossy upstream bundle
    expect(() => fromBundle(upstreamC4dic, { strict: true })).toThrow(FromBundleStrictError);
  });

  test("refuses multi-patient and non-insurance Bundles", () => {
    const twoUnrelatedPatients = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:1",
          resource: {
            resourceType: "Patient",
            id: "p1",
            name: [{ family: "A", given: ["One"] }],
            birthDate: "1980-01-01",
          },
        },
        {
          fullUrl: "urn:uuid:2",
          resource: {
            resourceType: "Patient",
            id: "p2",
            name: [{ family: "B", given: ["Two"] }],
            birthDate: "1981-01-01",
          },
        },
        {
          fullUrl: "urn:uuid:3",
          resource: {
            resourceType: "Coverage",
            status: "active",
            beneficiary: { reference: "Patient/p1" },
            subscriber: { reference: "Patient/p1" },
            period: { start: "2026-01-01" },
            payor: [{ display: "Acme" }],
          },
        },
      ],
    };

    expect(canProject(twoUnrelatedPatients)).toBe(0);
    expect(() => fromBundle(twoUnrelatedPatients)).toThrow();

    expect(canProject({ resourceType: "Bundle", type: "collection", entry: [] })).toBe(0);
    expect(canProject({ resourceType: "Patient" })).toBe(0);
    expect(canProject(null)).toBe(0);
  });
});
