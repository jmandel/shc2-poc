import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeMerkleTestCodec, roundTripLocalMerkle } from "../../src/merkle-local.ts";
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
const { wasmMod: WASM_MOD, callCodecExport, encodeCodec, runCodec } = makeMerkleTestCodec("growth-chart");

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
    // 0.962 m -> 96.2 cm, 32.5 lb -> 14.74 kg (lossless round-trip via shc2-merkle)
    const h0 = obs.find((o: any) => o.id === "v-0-height");
    const w0 = obs.find((o: any) => o.id === "v-0-weight");
    const hc0 = obs.find((o: any) => o.id === "v-0-head-circ");
    const h1 = obs.find((o: any) => o.id === "v-1-height");
    const w1 = obs.find((o: any) => o.id === "v-1-weight");

    expect(h0.valueQuantity.value).toBe(50);
    expect(h0.code.coding.map((c: any) => c.code)).toEqual(["8302-2", "8306-3"]);
    expect(w0.valueQuantity.value).toBe(3.42);
    expect(hc0.valueQuantity.value).toBe(34.5);
    expect(h1.valueQuantity.value).toBe(96.2);
    expect(w1.valueQuantity.value).toBe(14.74);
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

describe("growth-chart from-bundle: derived BMI Observations are carried", () => {
  const EXAMPLES_DIR = join(CODEC_DIR, "examples");
  const isBmi = (r: any) => r?.code?.coding?.some((c: any) => c.code === "39156-5");
  const deepClone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
  const exampleFiles = readdirSync(EXAMPLES_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();

  for (const file of exampleFiles) {
    test(`sample ${file}: fromBundle keeps every BMI and round-trips through the shared codec`, async () => {
      const sample = (loadJson(join(EXAMPLES_DIR, file)) as any).bundle;
      const res = fromBundle(sample);
      expect(res.clinicalUnmapped).toEqual([]);
      expect(res.mappedEntries).toBe(res.sourceEntries);

      const out = res.model.bundle;
      expect(out.entry.filter((e) => isBmi(e.resource)).length).toBe(
        sample.entry.filter((e: any) => isBmi(e.resource)).length,
      );
      expect(out).toEqual(sample);

      const strictRes = fromBundle(sample, { strict: true });
      expect(strictRes.mappedEntries).toBe(out.entry.length);

      const rt = await roundTripLocalMerkle(res.model, "growth-chart");
      expect(rt.doc).toEqual(res.model);
    });
  }

  const shortStature = () => deepClone((loadJson(join(EXAMPLES_DIR, "short-stature-endocrine-workup.json")) as any).bundle);

  test("upstream bundle: tagged BMI is re-linked to the carried height and weight; value carried, not recomputed", () => {
    const raw = shortStature();
    delete raw.meta;
    for (const e of raw.entry) {
      const u = `urn:uuid:${e.resource.id}`;
      for (const other of raw.entry) {
        for (const ref of [...(other.resource.derivedFrom ?? []), ...(other.resource.performer ?? [])]) {
          if (ref.reference === e.fullUrl) ref.reference = u;
        }
        if (other.resource.subject?.reference === e.fullUrl) other.resource.subject.reference = u;
      }
      e.fullUrl = u;
    }
    const bmi0 = raw.entry.find((e: any) => e.resource.id === "v-0-bmi").resource;
    bmi0.valueQuantity.value = 99.94; // discordant with height/weight: carried as given (rounded to 0.1)
    bmi0.effectiveDateTime = `${bmi0.effectiveDateTime}T10:00:00Z`;

    const res = fromBundle(raw);
    expect(res.clinicalUnmapped).toEqual([]);
    const out = res.model.bundle.entry;
    const outBmi = out.find((e) => e.resource.id === "v-0-bmi")!.resource as any;
    expect(outBmi.valueQuantity.value).toBe(99.9);
    const urls = out.map((e) => e.fullUrl);
    const h = out.find((e) => e.resource.id === "v-0-height")!.fullUrl;
    const w = out.find((e) => e.resource.id === "v-0-weight")!.fullUrl;
    expect(outBmi.derivedFrom).toEqual([{ reference: h }, { reference: w }]);
    expect(urls.indexOf(out.find((e) => e.resource.id === "v-0-bmi")!.fullUrl)).toBe(urls.indexOf(w) + 1);
    expect(res.structuralIgnored.some((i) => i.path === "valueQuantity" && /BMI rounded/.test(i.reason))).toBe(true);
  });

  test("BMI that does not fit the closed BMI profile is reported, not silently dropped", () => {
    const raw = shortStature();
    delete raw.meta;
    const byId = (id: string) => raw.entry.find((e: any) => e.resource.id === id).resource;
    delete byId("v-1-bmi").meta.tag; // issuer-recorded (untagged) BMI
    byId("v-2-bmi").derivedFrom = [{ reference: "resource:12" }]; // only height
    byId("v-3-bmi").derivedFrom = [{ reference: "resource:5" }, { reference: "resource:6" }]; // another visit

    const res = fromBundle(raw);
    const idxOf = (id: string) => raw.entry.findIndex((e: any) => e.resource.id === id);
    for (const id of ["v-1-bmi", "v-2-bmi", "v-3-bmi"]) {
      const u = res.clinicalUnmapped.find((x) => x.entryIndex === idxOf(id));
      expect(u?.reason).toMatch(/not carried/);
    }
    expect(res.clinicalUnmapped.length).toBe(3);
    const outIds = res.model.bundle.entry.map((e) => e.resource.id);
    expect(outIds).not.toContain("v-1-bmi");
    expect(outIds).toContain("v-4-bmi");

    // Strict: refused (nothing counted as handled unless it is in the output)
    raw.meta = { profile: [SHC2_GROWTH_CHART_BUNDLE_PROFILE] };
    expect(() => fromBundle(raw)).toThrow(FromBundleStrictError);
  });

  test("BMI under 24 months is reported as not fitting the closed BMI profile", () => {
    const raw = shortStature();
    delete raw.meta;
    const pat = raw.entry[0].resource;
    const bmi0 = raw.entry.find((e: any) => e.resource.id === "v-0-bmi").resource;
    // Move birthDate so visit 0 is at ~12 months of age
    const d = new Date(`${bmi0.effectiveDateTime}T00:00:00Z`);
    d.setUTCFullYear(d.getUTCFullYear() - 1);
    pat.birthDate = d.toISOString().slice(0, 10);
    const res = fromBundle(raw);
    const idx = raw.entry.findIndex((e: any) => e.resource.id === "v-0-bmi");
    expect(res.clinicalUnmapped.find((u) => u.entryIndex === idx)?.reason).toMatch(/730 days/);
  });
});
