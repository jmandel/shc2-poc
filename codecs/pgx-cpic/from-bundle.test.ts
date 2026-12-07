import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { callCodecExport, encodeCodec, runCodec } from "../../src/host.ts";
import {
  canProject,
  fromBundle,
  FromBundleStrictError,
  PGX_CPIC_FROM_BUNDLE,
  SHC2_PGX_CPIC_BUNDLE_PROFILE,
} from "./from-bundle.ts";

const CODEC_DIR = new URL(".", import.meta.url).pathname;
const POS_DIR = join(CODEC_DIR, "profiles", "fixtures", "positive");
const NEG_DIR = join(CODEC_DIR, "profiles", "fixtures", "negative");
const wasmBytes = new Uint8Array(readFileSync(join(CODEC_DIR, "pgx-cpic.wasm")));
const wasmMod = await WebAssembly.compile(wasmBytes);

function loadJson(path: string): any {
  return JSON.parse(readFileSync(path, "utf8"));
}

function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v));
}

describe("pgx-cpic fromBundle — positive closed fixtures (strict + WASM round-trip)", () => {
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
      expect(PGX_CPIC_FROM_BUNDLE.canProject(raw)).toBe(100);

      const res = fromBundle(raw, { strict: true });
      expect(res.codecName).toBe("pgx-cpic");
      expect(res.clinicalUnmapped).toEqual([]);

      // Must never mutate input Bundle
      expect(JSON.stringify(raw)).toBe(snapshot);

      // Round-trip through real pgx-cpic.wasm shc_encode -> shc_decode -> shc_encode
      const enc1 = await encodeCodec(wasmMod, res.model);
      expect(enc1.bytes.length).toBeGreaterThan(0);

      const dec = await runCodec(wasmMod, enc1.bytes);
      expect(dec.bundle.resourceType).toBe("Bundle");
      expect(dec.bundle.type).toBe("collection");
      expect(dec.bundle.meta?.profile).toContain(SHC2_PGX_CPIC_BUNDLE_PROFILE);

      // Canonical idempotency: re-encoding decoded bundle matches wire bit-for-bit
      const enc2 = await callCodecExport(wasmMod, "shc_encode", JSON.stringify({ bundle: dec.bundle }));
      expect(enc2.status).toBe(0);
      expect(enc2.bytes).toEqual(enc1.bytes);
    });
  }
});

describe("pgx-cpic fromBundle — canProject detection & non-PGx rejection", () => {
  test("detects PGx bundles without meta.profile", () => {
    const raw = loadJson(join(POS_DIR, "02-minimal-primary-urn-uuid.json"));
    delete raw.meta;
    for (const e of raw.entry) {
      delete e.resource.meta;
    }
    expect(canProject(raw)).toBeGreaterThanOrEqual(90);
  });

  test("returns 0 for somatic oncology bundle even when it carries therapeutic-implication Observations", () => {
    const somaticBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "urn:uuid:pat", resource: { resourceType: "Patient", name: [{ family: "Onco", given: ["Test"] }] } },
        {
          fullUrl: "urn:uuid:rep",
          resource: {
            resourceType: "DiagnosticReport",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "51969-4" }] },
            subject: { reference: "urn:uuid:pat" },
            effectiveDateTime: "2025-01-01",
          },
        },
        {
          fullUrl: "urn:uuid:var",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "69548-6" }] },
            subject: { reference: "urn:uuid:pat" },
            component: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "48018-6" }] },
                valueCodeableConcept: { coding: [{ system: "http://www.genenames.org", code: "HGNC:1097", display: "BRAF" }] },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:tximp",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: {
              coding: [
                {
                  system: "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs",
                  code: "therapeutic-implication",
                },
              ],
            },
            subject: { reference: "urn:uuid:pat" },
          },
        },
      ],
    };
    expect(canProject(somaticBundle)).toBe(0);
  });

  test("returns 0 for transplant HLA histocompatibility GL-string bundle and germline-only compound het", () => {
    const hlaTransplant = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "urn:uuid:pat", resource: { resourceType: "Patient" } },
        {
          fullUrl: "urn:uuid:rep",
          resource: {
            resourceType: "DiagnosticReport",
            status: "final",
            code: {
              coding: [
                { system: "http://loinc.org", code: "51969-4" },
                { system: "http://www.genenames.org", code: "HGNC:588", display: "Histocompatibility complex (HLA)" },
              ],
            },
            subject: { reference: "urn:uuid:pat" },
          },
        },
        {
          fullUrl: "urn:uuid:hla",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "84413-4" }] },
            subject: { reference: "urn:uuid:pat" },
            valueCodeableConcept: {
              coding: [{ system: "http://glstring.org", code: "hla#3.23.0#HLA-B*15:01:01G+HLA-B*57:01:01G" }],
            },
            component: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "48018-6" }] },
                valueCodeableConcept: { coding: [{ system: "http://www.genenames.org", code: "HGNC:4932", display: "HLA-B" }] },
              },
            ],
          },
        },
      ],
    };
    expect(canProject(hlaTransplant)).toBe(0);

    const germlineCompoundHet = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "urn:uuid:pat", resource: { resourceType: "Patient" } },
        {
          fullUrl: "urn:uuid:geno",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "84413-4" }] },
            subject: { reference: "urn:uuid:pat" },
            valueCodeableConcept: {
              coding: [{ system: "http://www.ncbi.nlm.nih.gov/clinvar", code: "RCV000664188.1", display: "NMNAT1 Cone-rod dystrophy" }],
            },
          },
        },
      ],
    };
    expect(canProject(germlineCompoundHet)).toBe(0);
  });

  test("rejects multi-patient bundles and non-bundles", () => {
    expect(canProject(null)).toBe(0);
    expect(canProject({ resourceType: "Observation" })).toBe(0);

    const multi = loadJson(join(POS_DIR, "02-minimal-primary-urn-uuid.json"));
    multi.entry.push({
      fullUrl: "urn:uuid:pat-2",
      resource: { resourceType: "Patient", name: [{ family: "Other", given: ["P"] }] },
    });
    expect(canProject(multi)).toBe(0);
    expect(() => fromBundle(multi)).toThrow(/Multi-patient/i);
  });
});

describe("pgx-cpic fromBundle — upstream Genomics Reporting 3.0.0 & honest clinicalUnmapped", () => {
  test("projects upstream eMERGE-style PGx bundle, reports lab-authored implications/Tasks/variants honestly, and encodes via WASM", async () => {
    const upstreamBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:pat",
          resource: {
            resourceType: "Patient",
            name: [{ family: "Vance", given: ["Elena"] }],
            birthDate: "1982-04-19",
          },
        },
        {
          fullUrl: "urn:uuid:org",
          resource: {
            resourceType: "Organization",
            name: "eMERGE Clinical Genomics Lab",
          },
        },
        {
          fullUrl: "urn:uuid:rep",
          resource: {
            resourceType: "DiagnosticReport",
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0074", code: "GE" }] }],
            code: { coding: [{ system: "http://loinc.org", code: "51969-4" }] },
            subject: { reference: "urn:uuid:pat" },
            effectiveDateTime: "2020-01-01T00:00:00-05:00",
            performer: [{ reference: "urn:uuid:org" }],
            result: [{ reference: "urn:uuid:g1" }, { reference: "urn:uuid:g2" }, { reference: "urn:uuid:tximp" }],
          },
        },
        {
          fullUrl: "urn:uuid:g1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "84413-4" }] },
            subject: { reference: "urn:uuid:pat" },
            effectiveDateTime: "2019-04-01",
            valueCodeableConcept: {
              coding: [{ system: "http://www.ncbi.nlm.nih.gov/clinvar", code: "638797", display: "CYP2C19*2/*2" }],
            },
            component: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "48018-6" }] },
                valueCodeableConcept: {
                  coding: [{ system: "http://www.genenames.org", code: "HGNC:2621", display: "CYP2C19" }],
                },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:g2",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "84413-4" }] },
            subject: { reference: "urn:uuid:pat" },
            effectiveDateTime: "2019-04-01",
            valueCodeableConcept: { text: "VKORC1 rs9923231 C/T" },
            component: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "48018-6" }] },
                valueCodeableConcept: {
                  coding: [{ system: "http://www.genenames.org", code: "HGNC:23663", display: "VKORC1" }],
                },
              },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:tximp",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: {
              coding: [
                {
                  system: "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs",
                  code: "therapeutic-implication",
                },
              ],
            },
            subject: { reference: "urn:uuid:pat" },
            derivedFrom: [{ reference: "urn:uuid:g1" }],
          },
        },
        {
          fullUrl: "urn:uuid:var1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "69548-6", display: "Genetic variant assessment" }] },
            subject: { reference: "urn:uuid:pat" },
          },
        },
        {
          fullUrl: "urn:uuid:task1",
          resource: {
            resourceType: "Task",
            status: "requested",
            intent: "proposal",
            code: { coding: [{ system: "http://loinc.org", code: "LA26421-0", display: "Consider alternative medication" }] },
          },
        },
        {
          fullUrl: "urn:uuid:di1",
          resource: {
            resourceType: "DetectedIssue",
            status: "final",
            detail: "Avoid clopidogrel due to CYP2C19 *2/*2",
          },
        },
      ],
    };

    const snapshot = JSON.stringify(upstreamBundle);
    expect(canProject(upstreamBundle)).toBeGreaterThanOrEqual(75);

    const res = fromBundle(upstreamBundle);
    expect(JSON.stringify(upstreamBundle)).toBe(snapshot);

    // Honest accounting: lab-authored therapeutic-implication, variant, Task, DetectedIssue all reported!
    const unmappedTypes = res.clinicalUnmapped.map((u) => u.resourceType);
    expect(unmappedTypes).toContain("Observation"); // lab-authored tx-imp + 69548-6 variant + date/coding notes
    expect(unmappedTypes).toContain("Task");
    expect(unmappedTypes).toContain("DetectedIssue");

    // Strict mode MUST refuse
    expect(() => fromBundle(upstreamBundle, { strict: true })).toThrow(FromBundleStrictError);

    // Real WASM encode/decode round-trip: CYP2C19 *2/*2 expands to Poor Metabolizer + clopidogrel CPIC implication!
    const enc = await encodeCodec(wasmMod, res.model);
    const dec = await runCodec(wasmMod, enc.bytes);
    const pheno = dec.bundle.entry.find(
      (e: any) =>
        e.resource.resourceType === "Observation" &&
        e.resource.code?.coding?.[0]?.code === "53040-2" &&
        e.resource.component?.[0]?.valueCodeableConcept?.text === "CYP2C19",
    )?.resource;
    expect(pheno?.valueCodeableConcept?.text).toBe("Poor Metabolizer");

    const vkorc1Geno = dec.bundle.entry.find(
      (e: any) =>
        e.resource.resourceType === "Observation" &&
        e.resource.code?.coding?.[0]?.code === "84413-4" &&
        e.resource.component?.[0]?.valueCodeableConcept?.text === "VKORC1",
    )?.resource;
    expect(vkorc1Geno?.valueCodeableConcept?.text).toBe("rs9923231 C/T");
  });

  test("strict mode rejects all negative fixtures in profiles/fixtures/negative/", () => {
    const negFiles = readdirSync(NEG_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(negFiles.length).toBeGreaterThanOrEqual(10);
    for (const f of negFiles) {
      const raw = loadJson(join(NEG_DIR, f));
      expect(() => fromBundle(raw, { strict: true })).toThrow();
    }
  });

  test("strict mode refuses tampered closed fixture with extension or non-generated narrative", () => {
    const base = loadJson(join(POS_DIR, "02-minimal-primary-urn-uuid.json"));
    const withExt = deepClone(base);
    withExt.entry[0].resource.extension = [{ url: "http://example.org/ext", valueString: "x" }];
    expect(() => fromBundle(withExt, { strict: true })).toThrow(FromBundleStrictError);
    expect(() => fromBundle(withExt)).toThrow(FromBundleStrictError);

    const nonStrict = fromBundle(withExt, { strict: false });
    expect(nonStrict.clinicalUnmapped.length).toBeGreaterThan(0);
  });
});
