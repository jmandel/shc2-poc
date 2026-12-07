import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { callCodecExport } from "../../src/host.ts";
import { SAMPLES } from "./sample.ts";
import { stringify, toBundle } from "./to-bundle.ts";
import {
  CYCLE_LOG_FROM_BUNDLE,
  FromBundleStrictError,
  SHC2_CYCLE_LOG_BUNDLE_PROFILE,
  canProject,
  fromBundle,
} from "./from-bundle.ts";

const DIR = import.meta.dir;
const WASM_PATH = join(DIR, "cycle-log.wasm");
const POS_DIR = join(DIR, "profiles", "fixtures", "positive");
const NEG_DIR = join(DIR, "profiles", "fixtures", "negative");

const wasmMod = await WebAssembly.compile(new Uint8Array(readFileSync(WASM_PATH)));

async function roundTripWasm(cardContents: unknown): Promise<{
  wireBytes: number;
  decodedText: string;
  decoded: Record<string, unknown>;
}> {
  const enc1 = await callCodecExport(wasmMod, "shc_encode", JSON.stringify(cardContents));
  expect(enc1.status, `shc_encode failed: ${enc1.text}`).toBe(0);
  const dec1 = await callCodecExport(wasmMod, "shc_decode", enc1.bytes);
  expect(dec1.status, `shc_decode failed: ${dec1.text}`).toBe(0);
  const enc2 = await callCodecExport(wasmMod, "shc_encode", dec1.text);
  expect(enc2.status, `re-encode failed: ${enc2.text}`).toBe(0);
  expect(Buffer.from(enc2.bytes).equals(Buffer.from(enc1.bytes))).toBe(true);
  return {
    wireBytes: enc1.bytes.length,
    decodedText: dec1.text,
    decoded: JSON.parse(dec1.text) as Record<string, unknown>,
  };
}

describe("cycle-log/from-bundle", () => {
  test("is 100% browser-safe (zero node:* imports)", () => {
    const src = readFileSync(join(DIR, "from-bundle.ts"), "utf8");
    expect(src).not.toMatch(/from\s+["']node:/);
    expect(src).not.toMatch(/require\s*\(\s*["']node:/);
  });

  test("exports required FromBundleProcessor contract", () => {
    expect(CYCLE_LOG_FROM_BUNDLE.codecName).toBe("cycle-log");
    expect(CYCLE_LOG_FROM_BUNDLE.canProject).toBe(canProject);
    expect(CYCLE_LOG_FROM_BUNDLE.fromBundle).toBe(fromBundle);
    expect(SHC2_CYCLE_LOG_BUNDLE_PROFILE).toBe(
      "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle",
    );
  });

  test("all positive fixtures project strictly with 0 clinicalUnmapped and round-trip through cycle-log.wasm", async () => {
    const files = readdirSync(POS_DIR)
      .filter((f) => f.endsWith(".json"))
      .sort();
    expect(files.length).toBeGreaterThanOrEqual(4);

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
  });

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

  test("all 20 SAMPLES round-trip losslessly through fromBundle(strict) and cycle-log.wasm", async () => {
    expect(SAMPLES.length).toBeGreaterThanOrEqual(20);

    for (const s of SAMPLES) {
      const canonicalBundle = toBundle(s.model);
      const canonicalJson = stringify(canonicalBundle);

      const res = fromBundle(canonicalBundle, { strict: true });
      expect(res.clinicalUnmapped, `${s.name} clinicalUnmapped`).toEqual([]);
      expect(res.mappedEntries, `${s.name} mappedEntries`).toBe(res.sourceEntries);
      expect(stringify(res.model.bundle), `${s.name} bundle parity`).toBe(canonicalJson);

      const rt = await roundTripWasm(res.model);
      expect(rt.decodedText, `${s.name} wasm decode parity`).toBe(`{"bundle":${canonicalJson}}`);
    }
  });

  test("canProject detects menstrual cycle Bundles without meta.profile and rejects unrelated Bundles", () => {
    const loincMenstrualBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "urn:uuid:p1", resource: { resourceType: "Patient", id: "p1" } },
        {
          fullUrl: "urn:uuid:o1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "92656-8", display: "Periods per year" }] },
            subject: { reference: "urn:uuid:p1" },
            effectiveDateTime: "2026-03-01",
            valueQuantity: { value: 12, unit: "/a", system: "http://unitsofmeasure.org", code: "/a" },
          },
        },
      ],
    };
    expect(canProject(loincMenstrualBundle)).toBeGreaterThanOrEqual(90);

    const genericBpBundle = {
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
            effectiveDateTime: "2026-03-01",
          },
        },
      ],
    };
    expect(canProject(genericBpBundle)).toBe(0);
  });

  test("refuses multi-patient Bundles", () => {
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
  });

  test("projects general R4 menstrual-cycle Bundle with honest clinicalUnmapped and valid WASM round-trip", async () => {
    const r4Bundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "http://example.org/Patient/p1",
          resource: {
            resourceType: "Patient",
            id: "p1",
            name: [{ family: "Lopez", given: ["Elena"] }],
            gender: "female",
            birthDate: "1992-08-14",
            telecom: [{ system: "email", value: "elena@example.org" }],
          },
        },
        {
          fullUrl: "http://example.org/Observation/flow1",
          resource: {
            resourceType: "Observation",
            id: "flow1",
            status: "final",
            code: {
              coding: [{ system: "https://lab.smarthealth.cards/CodeSystem/cycle-log", code: "menstrual-flow" }],
            },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-02-01",
            valueCodeableConcept: {
              coding: [{ system: "https://lab.smarthealth.cards/CodeSystem/cycle-log", code: "flow-moderate", display: "Moderate flow" }],
            },
            note: [{ text: "Started in morning" }],
          },
        },
        {
          fullUrl: "http://example.org/Observation/temp1",
          resource: {
            resourceType: "Observation",
            id: "temp1",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "8310-5", display: "Body temperature" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-02-02",
            valueQuantity: { value: 36.7, unit: "°C", system: "http://unitsofmeasure.org", code: "Cel" },
          },
        },
        {
          fullUrl: "http://example.org/Observation/lmp1",
          resource: {
            resourceType: "Observation",
            id: "lmp1",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "8665-2", display: "Last menstrual period start date" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-02-10",
            valueDateTime: "2026-02-01",
          },
        },
        {
          fullUrl: "http://example.org/MedicationStatement/m1",
          resource: {
            resourceType: "MedicationStatement",
            id: "m1",
            status: "active",
            medicationCodeableConcept: { coding: [{ system: "http://snomed.info/sct", code: "38268001" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-02-01",
          },
        },
        {
          fullUrl: "http://example.org/CarePlan/cp1",
          resource: {
            resourceType: "CarePlan",
            id: "cp1",
            status: "active",
            intent: "plan",
            subject: { reference: "Patient/p1" },
          },
        },
      ],
    };

    const snapshot = JSON.stringify(r4Bundle);
    expect(canProject(r4Bundle)).toBeGreaterThanOrEqual(75);
    expect(() => fromBundle(r4Bundle, { strict: true })).toThrow(FromBundleStrictError);

    const res = fromBundle(r4Bundle);
    expect(JSON.stringify(r4Bundle)).toBe(snapshot);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Patient" && u.path === "gender")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Patient" && u.path === "telecom")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Observation" && u.path === "note")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "Observation" && u.path === "value[x]")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "MedicationStatement" && u.path === "status")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.resourceType === "CarePlan")).toBe(true);

    const rt = await roundTripWasm(res.model);
    expect(rt.wireBytes).toBeGreaterThan(0);
  });
});
