import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { callCodecExport } from "../../src/host.ts";
import {
  canProject,
  DENTAL_CHART_FROM_BUNDLE,
  fromBundle,
  FromBundleStrictError,
  SHC2_DENTAL_CHART_BUNDLE_PROFILE,
} from "./from-bundle.ts";

const DIR = fileURLToPath(new URL(".", import.meta.url));
const POS_DIR = join(DIR, "profiles", "fixtures", "positive");
const NEG_DIR = join(DIR, "profiles", "fixtures", "negative");

const wasmBytes = new Uint8Array(
  await Bun.file(new URL("./dental-chart.wasm", import.meta.url)).arrayBuffer(),
);
const wasmMod = await WebAssembly.compile(wasmBytes);

describe("dental-chart from-bundle", () => {
  test("exports conform to FromBundleProcessor contract", () => {
    expect(DENTAL_CHART_FROM_BUNDLE.codecName).toBe("dental-chart");
    expect(DENTAL_CHART_FROM_BUNDLE.canProject).toBe(canProject);
    expect(DENTAL_CHART_FROM_BUNDLE.fromBundle).toBe(fromBundle);
    expect(SHC2_DENTAL_CHART_BUNDLE_PROFILE).toBe(
      "https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle",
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
      expect(res.codecName).toBe("dental-chart");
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

  test("detects dental chart without meta.profile and refuses non-dental bundles", () => {
    const bundleNoProfile = JSON.parse(readFileSync(join(POS_DIR, posFiles[0]!), "utf8"));
    delete bundleNoProfile.meta;
    for (const e of bundleNoProfile.entry) {
      delete e.resource.meta;
    }
    expect(canProject(bundleNoProfile)).toBeGreaterThanOrEqual(90);

    const bpBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "Patient/1", resource: { resourceType: "Patient", id: "1" } },
        {
          fullUrl: "Observation/1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "Patient/1" },
          },
        },
      ],
    };
    expect(canProject(bpBundle)).toBe(0);
  });

  test("refuses multi-patient Bundles cleanly", () => {
    const multiPat = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "Patient/1", resource: { resourceType: "Patient", id: "1" } },
        { fullUrl: "Patient/2", resource: { resourceType: "Patient", id: "2" } },
      ],
    };
    expect(canProject(multiPat)).toBe(0);
    expect(() => fromBundle(multiPat)).toThrow(/Multi-patient/i);
  });

  test("projects upstream dental referral/treatment Bundle (OHIA-style tooth caries + CDT restorations + unmapped claim/referral) and encodes via WASM", async () => {
    const upstreamBundle = {
      resourceType: "Bundle",
      type: "transaction",
      entry: [
        {
          fullUrl: "Patient/joe",
          resource: {
            resourceType: "Patient",
            id: "joe",
            name: [{ family: "Castle", given: ["Joe"] }],
            gender: "male",
            birthDate: "1985-03-10",
          },
        },
        {
          fullUrl: "Practitioner/mary",
          resource: {
            resourceType: "Practitioner",
            id: "mary",
            name: [{ prefix: ["Dr."], given: ["Mary"], family: "Parker" }],
          },
        },
        {
          fullUrl: "Observation/mob-decay",
          resource: {
            resourceType: "Observation",
            id: "mob-decay",
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "exam" }] }],
            code: { text: "Mesial-occlusal-buccal (MOB) decay, tooth #4" },
            subject: { reference: "Patient/joe" },
            effectiveDateTime: "2026-07-08T09:30:00-05:00",
            bodySite: {
              coding: [
                {
                  system: "http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem",
                  code: "4",
                },
              ],
              text: "Tooth #4",
            },
            valueCodeableConcept: { text: "Decay extending to the pulp" },
          },
        },
        {
          fullUrl: "Procedure/rct",
          resource: {
            resourceType: "Procedure",
            id: "rct",
            status: "completed",
            code: { coding: [{ system: "http://www.ada.org/cdt", code: "D3320", display: "Endodontic therapy, premolar tooth" }] },
            subject: { reference: "Patient/joe" },
            performedDateTime: "2026-07-08",
            bodySite: [
              {
                coding: [
                  {
                    system: "http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem",
                    code: "4",
                  },
                ],
              },
            ],
          },
        },
        {
          fullUrl: "ServiceRequest/referral",
          resource: {
            resourceType: "ServiceRequest",
            id: "referral",
            status: "active",
            intent: "order",
            subject: { reference: "Patient/joe" },
            code: { coding: [{ system: "http://www.ada.org/cdt", code: "D3320" }] },
          },
        },
        {
          fullUrl: "Claim/pa-1",
          resource: {
            resourceType: "Claim",
            id: "pa-1",
            status: "active",
            use: "preauthorization",
            patient: { reference: "Patient/joe" },
          },
        },
      ],
    };

    expect(canProject(upstreamBundle)).toBeGreaterThanOrEqual(60);
    const snapshot = structuredClone(upstreamBundle);
    const res = fromBundle(upstreamBundle);
    expect(upstreamBundle).toEqual(snapshot);

    expect(res.clinicalUnmapped.some((u) => u.resourceType === "ServiceRequest")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Claim")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Patient" && u.path === "gender")).toBe(true);
    expect(() => fromBundle(upstreamBundle, { strict: true })).toThrow(FromBundleStrictError);

    const enc = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(res.model));
    expect(enc.status).toBe(0);
    const dec = await callCodecExport(wasmMod, "shc_decode", enc.bytes);
    expect(dec.status).toBe(0);
  });
});
