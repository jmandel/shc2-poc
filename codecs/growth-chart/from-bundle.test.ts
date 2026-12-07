import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { callCodecExport, encodeCodec, runCodec } from "../../src/host.ts";
import {
  canProject,
  fromBundle,
  FromBundleStrictError,
  GROWTH_CHART_FROM_BUNDLE,
  SHC2_GROWTH_CHART_BUNDLE_PROFILE,
} from "./from-bundle.ts";

const CODEC_DIR = new URL(".", import.meta.url).pathname;
const POS_DIR = join(CODEC_DIR, "profiles", "fixtures", "positive");
const NEG_DIR = join(CODEC_DIR, "profiles", "fixtures", "negative");
const WASM_BYTES = new Uint8Array(await Bun.file(new URL("./growth-chart.wasm", import.meta.url)).arrayBuffer());
const WASM_MOD = await WebAssembly.compile(WASM_BYTES);

function loadJson(path: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

describe("growth-chart from-bundle: closed positive fixtures & WASM round-trip", () => {
  const posFiles = readdirSync(POS_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  test("discovers positive fixtures", () => {
    expect(posFiles.length).toBeGreaterThanOrEqual(2);
  });

  for (const file of posFiles) {
    test(`strict fromBundle + growth-chart.wasm round-trip: ${file}`, async () => {
      const bundle = loadJson(join(POS_DIR, file));
      const before = JSON.stringify(bundle);

      expect(canProject(bundle)).toBe(100);
      const res = fromBundle(bundle, { strict: true });

      expect(res.codecName).toBe("growth-chart");
      expect(res.clinicalUnmapped).toEqual([]);
      expect(JSON.stringify(bundle)).toBe(before);

      // Encode with real growth-chart.wasm and verify decode + bit-for-bit idempotence
      const { bytes: wire1 } = await encodeCodec(WASM_MOD, res.model);
      expect(wire1.length).toBeGreaterThan(0);

      const decoded = await runCodec(WASM_MOD, wire1);
      expect(decoded.bundle?.resourceType).toBe("Bundle");
      expect(decoded.bundle?.meta?.profile).toContain(SHC2_GROWTH_CHART_BUNDLE_PROFILE);

      const enc2 = await callCodecExport(WASM_MOD, "shc_encode", JSON.stringify({ bundle: decoded.bundle }));
      expect(enc2.status).toBe(0);
      expect(Array.from(enc2.bytes)).toEqual(Array.from(wire1));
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

describe("growth-chart from-bundle: canProject without meta.profile & unit conversions", () => {
  const baseUpstreamBundle = () => ({
    resourceType: "Bundle",
    type: "searchset",
    entry: [
      {
        fullUrl: "urn:uuid:pat-1",
        resource: {
          resourceType: "Patient",
          id: "child-1",
          name: [{ family: "Chen", given: ["Leo"] }],
          gender: "male",
          birthDate: "2022-03-10",
        },
      },
      {
        fullUrl: "urn:uuid:obs-h1",
        resource: {
          resourceType: "Observation",
          id: "len-birth",
          status: "final",
          category: [
            { coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs" }] },
          ],
          code: { coding: [{ system: "http://loinc.org", code: "8306-3", display: "Body height --lying" }] },
          subject: { reference: "Patient/child-1" },
          effectiveDateTime: "2022-03-10T09:15:00-05:00",
          valueQuantity: { value: 19.7, unit: "in", system: "http://unitsofmeasure.org", code: "[in_i]" },
        },
      },
      {
        fullUrl: "urn:uuid:obs-w1",
        resource: {
          resourceType: "Observation",
          id: "wt-birth",
          status: "final",
          category: [
            { coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs" }] },
          ],
          code: { coding: [{ system: "http://loinc.org", code: "29463-7", display: "Body weight" }] },
          subject: { reference: "Patient/child-1" },
          effectiveDateTime: "2022-03-10T09:15:00-05:00",
          valueQuantity: { value: 3420, unit: "g", system: "http://unitsofmeasure.org", code: "g" },
        },
      },
      {
        fullUrl: "urn:uuid:obs-hc1",
        resource: {
          resourceType: "Observation",
          id: "hc-birth",
          status: "final",
          category: [
            { coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs" }] },
          ],
          code: { coding: [{ system: "http://loinc.org", code: "8287-5", display: "Head circumference by tape" }] },
          subject: { reference: "Patient/child-1" },
          effectiveDateTime: "2022-03-10",
          valueQuantity: { value: 345, unit: "mm", system: "http://unitsofmeasure.org", code: "mm" },
        },
      },
      {
        fullUrl: "urn:uuid:obs-h2",
        resource: {
          resourceType: "Observation",
          id: "ht-3y",
          status: "final",
          category: [
            { coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs" }] },
          ],
          code: { coding: [{ system: "http://loinc.org", code: "8302-2", display: "Body height" }] },
          subject: { reference: "Patient/child-1" },
          effectiveDateTime: "2025-03-12",
          valueQuantity: { value: 0.962, unit: "m", system: "http://unitsofmeasure.org", code: "m" },
        },
      },
      {
        fullUrl: "urn:uuid:obs-w2",
        resource: {
          resourceType: "Observation",
          id: "wt-3y",
          status: "final",
          category: [
            { coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs" }] },
          ],
          code: { coding: [{ system: "http://loinc.org", code: "29463-7", display: "Body weight" }] },
          subject: { reference: "Patient/child-1" },
          effectiveDateTime: "2025-03-12",
          valueQuantity: { value: 32.5, unit: "lb", system: "http://unitsofmeasure.org", code: "[lb_av]" },
        },
      },
    ],
  });

  test("detects pediatric bundle without meta.profile, converts units cleanly, and encodes via WASM", async () => {
    const bundle = baseUpstreamBundle();
    const snapshot = JSON.stringify(bundle);

    expect(GROWTH_CHART_FROM_BUNDLE.canProject(bundle)).toBe(95);

    const res = GROWTH_CHART_FROM_BUNDLE.fromBundle(bundle);
    expect(res.clinicalUnmapped).toEqual([]);
    expect(JSON.stringify(bundle)).toBe(snapshot);

    const { bytes } = await encodeCodec(WASM_MOD, res.model);
    const decoded = await runCodec(WASM_MOD, bytes);
    const obs = (decoded.bundle?.entry ?? [])
      .map((e: any) => e.resource)
      .filter((r: any) => r.resourceType === "Observation");

    // 19.7 in -> 50.0 cm (recumbent dual-coded [8302-2, 8306-3]), 3420 g -> 3.42 kg, 345 mm -> 34.5 cm
    // 0.962 m -> 96.2 cm, 32.5 lb -> 14.74 kg + codec-derived BMI!
    const h0 = obs.find((o: any) => o.id === "v-0-height");
    const w0 = obs.find((o: any) => o.id === "v-0-weight");
    const hc0 = obs.find((o: any) => o.id === "v-0-head-circ");
    const h1 = obs.find((o: any) => o.id === "v-1-height");
    const w1 = obs.find((o: any) => o.id === "v-1-weight");
    const bmi1 = obs.find((o: any) => o.id === "v-1-bmi");

    expect(h0.valueQuantity.value).toBe(50);
    expect(h0.code.coding.map((c: any) => c.code)).toEqual(["8302-2", "8306-3"]);
    expect(w0.valueQuantity.value).toBe(3.42);
    expect(hc0.valueQuantity.value).toBe(34.5);
    expect(h1.valueQuantity.value).toBe(96.2);
    expect(w1.valueQuantity.value).toBe(14.74);
    expect(bmi1.valueQuantity.value).toBe(15.9);
  });

  test("honestly records percentiles, unsupported units, unrelated vitals/conditions, and adult dates in clinicalUnmapped", async () => {
    const bundle = baseUpstreamBundle();
    bundle.entry.push(
      {
        fullUrl: "urn:uuid:obs-pct",
        resource: {
          resourceType: "Observation",
          id: "bmi-pct",
          status: "final",
          code: { coding: [{ system: "http://loinc.org", code: "59576-9", display: "BMI Percentile" }] },
          subject: { reference: "Patient/child-1" },
          effectiveDateTime: "2025-03-12",
          valueQuantity: { value: 65, unit: "%", system: "http://unitsofmeasure.org", code: "%" },
        },
      } as any,
      {
        fullUrl: "urn:uuid:obs-badunit",
        resource: {
          resourceType: "Observation",
          id: "ht-cubits",
          status: "final",
          code: { coding: [{ system: "http://loinc.org", code: "8302-2", display: "Body height" }] },
          subject: { reference: "Patient/child-1" },
          effectiveDateTime: "2024-03-10",
          valueQuantity: { value: 2, unit: "cubits", system: "http://example.org", code: "cubit" },
        },
      } as any,
      {
        fullUrl: "urn:uuid:obs-hr",
        resource: {
          resourceType: "Observation",
          id: "hr-1",
          status: "final",
          code: { coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }] },
          subject: { reference: "Patient/child-1" },
          effectiveDateTime: "2025-03-12",
          valueQuantity: { value: 98, unit: "/min", system: "http://unitsofmeasure.org", code: "/min" },
        },
      } as any,
      {
        fullUrl: "urn:uuid:cond-1",
        resource: {
          resourceType: "Condition",
          id: "asthma",
          code: { text: "Mild intermittent asthma" },
          subject: { reference: "Patient/child-1" },
        },
      } as any,
    );

    const res = fromBundle(bundle);
    expect(res.clinicalUnmapped.length).toBe(4);
    expect(res.clinicalUnmapped.some((u) => u.reason.includes("percentile"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.reason.includes("unsupported unit"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.summary?.includes("Heart rate"))).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Condition")).toBe(true);

    // Still encodes cleanly with WASM
    const { bytes } = await encodeCodec(WASM_MOD, res.model);
    expect(bytes.length).toBeGreaterThan(0);

    // Refuses in strict mode
    expect(() => fromBundle(bundle, { strict: true })).toThrow(FromBundleStrictError);
  });

  test("refuses multi-patient Bundles cleanly in both canProject and fromBundle", () => {
    const bundle = baseUpstreamBundle();
    bundle.entry.push({
      fullUrl: "urn:uuid:pat-2",
      resource: {
        resourceType: "Patient",
        id: "child-2",
        gender: "female",
        birthDate: "2021-01-01",
      },
    } as any);

    expect(canProject(bundle)).toBe(0);
    expect(() => fromBundle(bundle)).toThrow(/Multi-patient/i);
  });

  test("returns 0 for adult-only vitals (> 21 years old) and non-Bundle inputs", () => {
    expect(canProject(null)).toBe(0);
    expect(canProject({ resourceType: "Patient" })).toBe(0);

    const adultBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:p1",
          resource: { resourceType: "Patient", id: "adult", gender: "female", birthDate: "1980-01-01" },
        },
        {
          fullUrl: "urn:uuid:o1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "8302-2" }] },
            subject: { reference: "Patient/adult" },
            effectiveDateTime: "2024-05-01",
            valueQuantity: { value: 168, unit: "cm", system: "http://unitsofmeasure.org", code: "cm" },
          },
        },
      ],
    };
    expect(canProject(adultBundle)).toBe(0);
    expect(() => fromBundle(adultBundle)).toThrow();
  });
});
