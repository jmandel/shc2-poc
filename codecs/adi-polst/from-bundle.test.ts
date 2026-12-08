import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { callCodecExport, encodeCodec, runCodec } from "../../src/host.ts";
import {
  ADI_POLST_FROM_BUNDLE,
  canProject,
  fromBundle,
  FromBundleStrictError,
  SHC2_ADI_POLST_BUNDLE_PROFILE,
} from "./from-bundle.ts";

const CODEC_DIR = new URL(".", import.meta.url).pathname;
const POS_DIR = join(CODEC_DIR, "profiles", "fixtures", "positive");
const NEG_DIR = join(CODEC_DIR, "profiles", "fixtures", "negative");
const wasmBytes = new Uint8Array(readFileSync(join(CODEC_DIR, "adi-polst.wasm")));
const wasmMod = await WebAssembly.compile(wasmBytes);

function loadJson(path: string): any {
  return JSON.parse(readFileSync(path, "utf8"));
}

function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

describe("adi-polst fromBundle — positive closed fixtures (strict + WASM round-trip)", () => {
  const posFiles = readdirSync(POS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  test("discovers all positive fixtures", () => {
    expect(posFiles.length).toBeGreaterThanOrEqual(3);
  });

  for (const file of posFiles) {
    test(`strict projection & WASM round-trip: ${file}`, async () => {
      const raw = loadJson(join(POS_DIR, file));
      const snapshot = JSON.stringify(raw);

      expect(canProject(raw)).toBe(100);
      expect(ADI_POLST_FROM_BUNDLE.canProject(raw)).toBe(100);

      const res = fromBundle(raw, { strict: true });
      expect(res.codecName).toBe("adi-polst");
      expect(res.clinicalUnmapped).toEqual([]);
      expect(res.mappedEntries).toBe(res.sourceEntries);

      // Must never mutate input Bundle
      expect(JSON.stringify(raw)).toBe(snapshot);

      // Round-trip through real adi-polst.wasm shc_encode -> shc_decode -> shc_encode
      const enc1 = await encodeCodec(wasmMod, res.model);
      expect(enc1.bytes.length).toBeGreaterThan(0);

      const dec = await runCodec(wasmMod, enc1.bytes);
      expect(dec.bundle.resourceType).toBe("Bundle");
      expect(dec.bundle.type).toBe("document");
      expect(dec.bundle.meta?.profile).toContain(SHC2_ADI_POLST_BUNDLE_PROFILE);

      // Canonical idempotency: re-encoding decoded bundle matches wire bit-for-bit
      const enc2 = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle: dec.bundle }));
      expect(enc2.status).toBe(0);
      expect(enc2.bytes).toEqual(enc1.bytes);
    });
  }
});

describe("adi-polst fromBundle — canProject detection without meta.profile", () => {
  test("detects PACIO ADI & POLST bundles even with meta.profile stripped", () => {
    const raw = loadJson(join(POS_DIR, "01-dnr-comfort-polst-comprehensive.json"));
    delete raw.meta;
    for (const e of raw.entry) {
      delete e.resource.meta;
    }
    expect(canProject(raw)).toBeGreaterThanOrEqual(85);
  });

  test("detects collection Bundle with Consent (adr) + POLST orders without Composition", () => {
    const bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:pat-1",
          resource: {
            resourceType: "Patient",
            name: [{ family: "Doe", given: ["Jane"] }],
            birthDate: "1955-06-15",
          },
        },
        {
          fullUrl: "urn:uuid:con-1",
          resource: {
            resourceType: "Consent",
            status: "active",
            scope: {
              coding: [
                { system: "http://terminology.hl7.org/CodeSystem/consentscope", code: "adr" },
              ],
            },
            category: [{ coding: [{ system: "http://loinc.org", code: "42348-3" }] }],
            patient: { reference: "urn:uuid:pat-1" },
            dateTime: "2026-01-10",
          },
        },
        {
          fullUrl: "urn:uuid:sr-cpr",
          resource: {
            resourceType: "ServiceRequest",
            status: "active",
            intent: "order",
            category: [
              {
                coding: [
                  { system: "http://loinc.org", code: "93037-0" },
                  { system: "http://loinc.org", code: "100822-6" },
                ],
              },
            ],
            code: { coding: [{ system: "http://snomed.info/sct", code: "304253006" }] },
            doNotPerform: true,
            subject: { reference: "urn:uuid:pat-1" },
            authoredOn: "2026-01-10",
          },
        },
        {
          fullUrl: "urn:uuid:sr-med",
          resource: {
            resourceType: "ServiceRequest",
            status: "active",
            intent: "order",
            category: [
              {
                coding: [
                  { system: "http://loinc.org", code: "93037-0" },
                  { system: "http://loinc.org", code: "100823-4" },
                ],
              },
            ],
            code: {
              coding: [
                { system: "http://loinc.org", code: "LA33475-7" },
                { system: "http://snomed.info/sct", code: "133918004" },
              ],
            },
            subject: { reference: "urn:uuid:pat-1" },
            authoredOn: "2026-01-10",
          },
        },
      ],
    };

    expect(canProject(bundle)).toBeGreaterThanOrEqual(85);
    const res = fromBundle(bundle);
    expect(res.clinicalUnmapped).toEqual([]);
    expect(res.model.bundle.type).toBe("document");
  });

  test("rejects unrelated bundles, non-bundles, and multi-patient bundles", () => {
    expect(canProject(null)).toBe(0);
    expect(canProject({ resourceType: "Patient" })).toBe(0);
    expect(
      canProject({
        resourceType: "Bundle",
        type: "collection",
        entry: [
          {
            fullUrl: "urn:uuid:1",
            resource: {
              resourceType: "Patient",
              name: [{ family: "Smith", given: ["A"] }],
              birthDate: "1980-01-01",
            },
          },
          {
            fullUrl: "urn:uuid:2",
            resource: {
              resourceType: "Observation",
              status: "final",
              code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
              subject: { reference: "urn:uuid:1" },
            },
          },
        ],
      }),
    ).toBe(0);

    // Multi-patient bundle must return 0 and throw in fromBundle
    const multiPat = loadJson(join(POS_DIR, "02-minimal-proxy-urn-uuid.json"));
    multiPat.entry.push({
      fullUrl: "urn:uuid:pat-2",
      resource: {
        resourceType: "Patient",
        name: [{ family: "Other", given: ["Person"] }],
        birthDate: "1990-01-01",
      },
    });
    expect(canProject(multiPat)).toBe(0);
    expect(() => fromBundle(multiPat)).toThrow(/Multi-patient/i);
  });
});

describe("adi-polst fromBundle — honest clinicalUnmapped accounting & strict refusal", () => {
  test("honestly records unmapped PACIO resources (CarePlan, DocumentReference, email-only proxy, proposed Goal, extra Observations) and still encodes valid WASM", async () => {
    const pacioBundle = {
      resourceType: "Bundle",
      type: "document",
      timestamp: "2025-06-01T12:00:00Z",
      entry: [
        {
          fullUrl: "urn:uuid:comp",
          resource: {
            resourceType: "Composition",
            status: "final",
            extension: [
              {
                url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-jurisdiction-extension",
                valueCodeableConcept: { coding: [{ system: "urn:iso:std:iso:3166:-2", code: "US-MI" }] },
              },
            ],
            type: {
              coding: [{ system: "http://loinc.org", code: "81334-5", display: "Patient Personal advance care plan" }],
            },
            category: [{ coding: [{ system: "http://loinc.org", code: "42348-3" }] }],
            subject: { reference: "urn:uuid:pat" },
            date: "2025-06-01T12:00:00Z",
            author: [{ reference: "urn:uuid:pat" }],
            title: "Personal Advance Care Plan",
          },
        },
        {
          fullUrl: "urn:uuid:pat",
          resource: {
            resourceType: "Patient",
            name: [{ family: "Sample", given: ["Pat"] }],
            gender: "female",
            birthDate: "1950-11-15",
            address: [{ line: ["111 Maple Ct"], city: "Ann Arbor", state: "MI", postalCode: "48104" }],
          },
        },
        {
          fullUrl: "urn:uuid:consent",
          resource: {
            resourceType: "Consent",
            status: "active",
            scope: { coding: [{ system: "http://loinc.org", code: "75786-4" }] },
            category: [
              {
                coding: [
                  { system: "http://terminology.hl7.org/CodeSystem/consentcategorycodes", code: "acd" },
                ],
              },
            ],
            patient: { reference: "urn:uuid:pat" },
            dateTime: "2025-06-01",
            provision: {
              type: "permit",
              actor: [
                {
                  role: { coding: [{ system: "http://loinc.org", code: "75783-1", display: "Primary healthcare agent" }] },
                  reference: { reference: "urn:uuid:rp-email-only" },
                },
              ],
            },
          },
        },
        {
          fullUrl: "urn:uuid:rp-email-only",
          resource: {
            resourceType: "RelatedPerson",
            patient: { reference: "urn:uuid:pat" },
            name: [{ text: "No Phone Agent" }],
            telecom: [{ system: "email", value: "nophone@example.org" }],
          },
        },
        {
          fullUrl: "urn:uuid:obs-organ",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "75781-5" }] },
            subject: { reference: "urn:uuid:pat" },
            effectiveDateTime: "2025-06-01",
            valueString: "I consent to donate all organs and tissues.",
          },
        },
        {
          fullUrl: "urn:uuid:obs-likes",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "81360-0", display: "My likes and joys" }] },
            subject: { reference: "urn:uuid:pat" },
            effectiveDateTime: "2025-06-01",
            valueString: "Lavender and sunshine.",
          },
        },
        {
          fullUrl: "urn:uuid:goal-proposed",
          resource: {
            resourceType: "Goal",
            lifecycleStatus: "proposed",
            category: [{ coding: [{ system: "http://loinc.org", code: "87528-6" }] }],
            description: { text: "Stay comfortable at home" },
            subject: { reference: "urn:uuid:pat" },
          },
        },
        {
          fullUrl: "urn:uuid:docref",
          resource: {
            resourceType: "DocumentReference",
            status: "current",
            subject: { reference: "urn:uuid:pat" },
            content: [{ attachment: { contentType: "application/pdf", url: "Binary/wet-signed-pdf" } }],
          },
        },
        {
          fullUrl: "urn:uuid:careplan",
          resource: {
            resourceType: "CarePlan",
            status: "active",
            intent: "plan",
            subject: { reference: "urn:uuid:pat" },
          },
        },
      ],
    };

    const snapshot = JSON.stringify(pacioBundle);
    expect(canProject(pacioBundle)).toBeGreaterThanOrEqual(80);

    const res = fromBundle(pacioBundle);
    expect(JSON.stringify(pacioBundle)).toBe(snapshot);

    // Rules A & B rescue email-only proxy & proposed Goal; remaining unrepresentable resources are accounted for
    const unmappedTypes = res.clinicalUnmapped.map((u) => u.resourceType);
    expect(unmappedTypes).not.toContain("RelatedPerson"); // Rule A: email-only proxy rescued!
    expect(unmappedTypes).not.toContain("Goal"); // Rule B: proposed Goal rescued!
    expect(unmappedTypes).toContain("Observation"); // 81360-0 likes/joys
    expect(unmappedTypes).toContain("DocumentReference"); // wet-signed PDF
    expect(unmappedTypes).toContain("CarePlan"); // PACIO CarePlan

    // Strict mode MUST refuse
    expect(() => fromBundle(pacioBundle, { strict: true })).toThrow(FromBundleStrictError);

    // Projected model MUST encode and decode cleanly via real adi-polst.wasm
    const enc = await encodeCodec(wasmMod, res.model);
    const dec = await runCodec(wasmMod, enc.bytes);
    expect(dec.bundle.resourceType).toBe("Bundle");
    const consent = dec.bundle.entry.find((e: any) => e.resource.resourceType === "Consent")?.resource;
    expect(consent?.policyRule?.text).toBe("US-MI");
    const proxy = dec.bundle.entry.find((e: any) => e.resource.resourceType === "RelatedPerson")?.resource;
    expect(proxy?.telecom).toEqual([{ system: "email", value: "nophone@example.org" }]);
    const goal = dec.bundle.entry.find((e: any) => e.resource.resourceType === "Goal")?.resource;
    expect(goal?.lifecycleStatus).toBe("proposed");
    expect(goal?.description?.text).toBe("Stay comfortable at home");
  });

  test("PACIO ADI 2.0 PMO (Rule C): CPR-only directive ServiceRequest + deprecated revoke status + precondition round-trips via WASM", async () => {
    const pmoBundle = {
      resourceType: "Bundle",
      type: "document",
      timestamp: "2026-04-10T00:00:00Z",
      entry: [
        {
          fullUrl: "urn:uuid:comp",
          resource: {
            resourceType: "Composition",
            extension: [
              {
                url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status",
                valueCode: "deprecated",
              },
            ],
            status: "final",
            type: { coding: [{ system: "http://loinc.org", code: "93037-0" }] },
            subject: { reference: "urn:uuid:pat" },
            date: "2026-04-10T00:00:00Z",
            author: [{ reference: "urn:uuid:pat" }],
            title: "Portable Medical Order",
          },
        },
        {
          fullUrl: "urn:uuid:pat",
          resource: {
            resourceType: "Patient",
            identifier: [{ system: "http://example.org/mrn", value: "1032702" }],
            name: [{ family: "Smith-Johnson", given: ["Betsy"] }],
            gender: "female",
            birthDate: "1950-11-15",
          },
        },
        {
          fullUrl: "urn:uuid:sr-cpr",
          resource: {
            resourceType: "ServiceRequest",
            status: "active",
            intent: "directive",
            category: [{ coding: [{ system: "http://loinc.org", code: "100822-6" }] }],
            doNotPerform: true,
            code: { coding: [{ system: "http://loinc.org", code: "LA33470-8" }] },
            subject: { reference: "urn:uuid:pat" },
          },
        },
        {
          fullUrl: "urn:uuid:rp-email",
          resource: {
            resourceType: "RelatedPerson",
            active: true,
            patient: { reference: "urn:uuid:pat" },
            relationship: [
              { coding: [{ system: "http://loinc.org", code: "75783-1", display: "Primary healthcare agent [Reported]" }] },
              { coding: [{ system: "http://terminology.hl7.org/CodeSystem/v3-RoleCode", code: "CHILD" }] },
            ],
            name: [{ family: "Johnson", given: ["Charles"] }],
            telecom: [{ system: "email", value: "CharlesSJ@example.com" }],
          },
        },
        {
          fullUrl: "urn:uuid:obs-rel",
          resource: {
            resourceType: "Observation",
            extension: [
              {
                url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension",
                valueCodeableConcept: { text: "If I appear to be approaching the end of my life" },
              },
            ],
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "81364-2" }] },
            subject: { reference: "urn:uuid:pat" },
            effectiveDateTime: "2026-04-10",
            valueString: "Invite a chaplain to pray with my family.",
          },
        },
      ],
    };

    const res = fromBundle(pmoBundle);
    const enc = await encodeCodec(wasmMod, res.model);
    const dec = await runCodec(wasmMod, enc.bytes);
    const comp = dec.bundle.entry[0]!.resource as any;
    expect(comp.extension).toEqual([
      {
        url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status",
        valueCode: "deprecated",
      },
    ]);
    const sr = dec.bundle.entry.find((e: any) => e.resource.resourceType === "ServiceRequest")?.resource as any;
    expect(sr?.intent).toBe("directive");
    expect(sr?.doNotPerform).toBe(true);
    expect(sr?.code?.coding?.[0]?.code).toBe("LA33470-8");
    expect(sr?.code?.coding?.[0]?.display).toBe("Yes CPR");
    const obs = dec.bundle.entry.find((e: any) => e.resource.resourceType === "Observation")?.resource as any;
    expect(obs?.extension?.[0]?.valueCodeableConcept?.text).toBe(
      "If I appear to be approaching the end of my life",
    );
  });

  test("Stage 1 safety gate: fails closed with FromBundleSafetyError on unrepresented modifierExtension or unsupported safety extension", () => {
    const base = loadJson(join(POS_DIR, "02-minimal-proxy-urn-uuid.json"));
    const withModExt = deepClone(base);
    withModExt.entry[3].resource.modifierExtension = [
      { url: "http://example.org/fhir/StructureDefinition/revoked-override", valueBoolean: true },
    ];
    expect(() => fromBundle(withModExt, { strict: false })).toThrow(/Safety-blocked/);

    const withBadRevoke = deepClone(base);
    withBadRevoke.entry[0].resource.extension = [
      {
        url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status",
        valueCode: "unknown-revoke-code",
      },
    ];
    expect(() => fromBundle(withBadRevoke, { strict: false })).toThrow(/Safety-blocked/);

    const withSrPrecond = deepClone(loadJson(join(POS_DIR, "04-pacio-2.0-pmo-and-email-proxy.json")));
    const sr = withSrPrecond.entry.find((e: any) => e.resource.resourceType === "ServiceRequest")!.resource;
    sr.extension = [
      {
        url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension",
        valueCodeableConcept: { text: "Only after terminal diagnosis" },
      },
    ];
    expect(() => fromBundle(withSrPrecond, { strict: false })).toThrow(/Safety-blocked/);
  });

  test("strict mode refuses closed fixture tampered with extension, additional narrative, or extra resource", () => {
    const base = loadJson(join(POS_DIR, "02-minimal-proxy-urn-uuid.json"));

    // Extension on Patient
    const withExt = deepClone(base);
    withExt.entry[1].resource.extension = [{ url: "http://example.org/ext", valueString: "x" }];
    expect(() => fromBundle(withExt, { strict: true })).toThrow(FromBundleStrictError);

    // Auto-strict via Bundle.meta.profile also refuses
    expect(() => fromBundle(withExt)).toThrow(FromBundleStrictError);

    // Explicit strict: false allows projection while reporting unmapped extension
    const nonStrict = fromBundle(withExt, { strict: false });
    expect(nonStrict.clinicalUnmapped.length).toBeGreaterThan(0);

    // Non-generated narrative on Consent
    const withAddlNarrative = deepClone(base);
    withAddlNarrative.entry[3].resource.text = {
      status: "additional",
      div: '<div xmlns="http://www.w3.org/1999/xhtml">Extra legal clause not in structured data</div>',
    };
    expect(() => fromBundle(withAddlNarrative, { strict: true })).toThrow(FromBundleStrictError);
  });

  test("strict mode rejects negative fixtures in profiles/fixtures/negative/", () => {
    const negFiles = readdirSync(NEG_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(negFiles.length).toBeGreaterThan(0);
    for (const f of negFiles) {
      const raw = loadJson(join(NEG_DIR, f));
      expect(() => fromBundle(raw, { strict: true })).toThrow();
    }
  });
});
