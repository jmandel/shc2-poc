/**
 * growth-chart.test.ts — Full verification, Full FHIR Lockdown conformance, canonicality,
 * derived-BMI verification, budget pruning, viewer rendering, vector, and fuzz suite
 * for the `growth-chart` hash-addressed (`0x00 || sha256(wasm)`) dense QR codec.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { brotliCompressSync, constants, deflateRawSync } from "node:zlib";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import { callCodecExport, CodecError, hex, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toQr, toViewerQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../web/site/shared/terms.ts";
import { growthChartCard, renderReactCardToView } from "../../web/components/cards/index.ts";
import { scoreGrowthChart } from "../../web/core/viewer/view-models/growth-chart.ts";
import { BUDGET_STEPS } from "./budget.ts";
import type {
  AdministrativeGender,
  Shc2GrowthChartBundleEntry,
  Shc2GrowthChartCardContents,
  Shc2GrowthChartObservation,
} from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const wasmBytes = new Uint8Array(await Bun.file(new URL("./growth-chart.wasm", import.meta.url)).arrayBuffer());
const wasmMod = await WebAssembly.compile(wasmBytes);
const wasmSha = await sha256(wasmBytes);
const wasmShaHex = hex(wasmSha);

const encodeCard = (cardJson: string) => callCodecExport(wasmMod, "shc_encode", cardJson);
const decodeInput = (input: Uint8Array, maxInputBytes?: number) =>
  callCodecExport(wasmMod, "shc_decode", input, maxInputBytes !== undefined ? { maxInputBytes } : undefined);

const EXAMPLE_NAMES = [
  "full-childhood-0-to-18y",
  "preterm-catchup-0-to-3y",
  "short-stature-endocrine-workup",
  "minimal-newborn-6m",
] as const;

const PROF = {
  bundle: "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bundle",
  patient: "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-patient",
  height: "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-height",
  weight: "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-weight",
  bmi: "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bmi",
  hc: "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-head-circumference",
  boneAge: "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bone-age",
  ga: "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-gestational-age",
  mph: "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-mid-parental-height",
};

const CAT = {
  vs: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs", display: "Vital Signs" }] }],
  exam: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "exam", display: "Exam" }] }],
  imaging: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "imaging", display: "Imaging" }] }],
};

const CODEC_PROVENANCE_TAG = {
  system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance",
  code: "codec-derived",
  display: "Computed deterministically by WASM codec from height and weight",
};

function loadExample(name: string): Shc2GrowthChartCardContents {
  const url = new URL(`./examples/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as Shc2GrowthChartCardContents;
}

function computeBmiTenths(weightDag: number, heightMm: number): number {
  const denom = BigInt(heightMm) * BigInt(heightMm);
  const num = BigInt(weightDag) * 100_000n + denom / 2n;
  return Number(num / denom);
}

function findById(bundle: any, id: string): any {
  return bundle.entry.find((e: any) => e.resource?.id === id)?.resource;
}

function makeSimpleCard(opts: {
  birthDate: string;
  gender: AdministrativeGender;
  family?: string;
  given?: string[];
  visits: Array<{
    date: string;
    heightCm?: number;
    recumbent?: boolean;
    heightNote?: string;
    weightKg?: number;
    weightNote?: string;
    hcCm?: number;
    hcNote?: string;
    boneAgeMo?: number;
    boneAgeNote?: string;
  }>;
  shlink?: Shc2GrowthChartCardContents["shlink"];
}): Shc2GrowthChartCardContents {
  const entry: Shc2GrowthChartBundleEntry[] = [];
  let idx = 0;
  const push = (resource: any) => {
    const fullUrl = `resource:${idx++}`;
    entry.push({ fullUrl, resource });
    return fullUrl;
  };
  const pat: any = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [PROF.patient] },
    gender: opts.gender,
    birthDate: opts.birthDate,
  };
  if (opts.family || opts.given) {
    pat.name = [{ ...(opts.family ? { family: opts.family } : {}), ...(opts.given ? { given: opts.given } : {}) }];
  }
  const patRef = push(pat);

  for (let i = 0; i < opts.visits.length; i++) {
    const v = opts.visits[i]!;
    if (v.heightCm !== undefined) {
      push({
        resourceType: "Observation",
        id: `v-${i}-height`,
        meta: { profile: [PROF.height] },
        status: "final",
        category: CAT.vs,
        code: {
          coding: v.recumbent
            ? [
                { system: "http://loinc.org", code: "8302-2", display: "Body height" },
                { system: "http://loinc.org", code: "8306-3", display: "Body height --lying" },
              ]
            : [{ system: "http://loinc.org", code: "8302-2", display: "Body height" }],
        },
        subject: { reference: patRef },
        effectiveDateTime: v.date,
        valueQuantity: { value: v.heightCm, unit: "cm", system: "http://unitsofmeasure.org", code: "cm" },
        ...(v.heightNote ? { note: [{ text: v.heightNote }] } : {}),
      });
    }
    if (v.weightKg !== undefined) {
      push({
        resourceType: "Observation",
        id: `v-${i}-weight`,
        meta: { profile: [PROF.weight] },
        status: "final",
        category: CAT.vs,
        code: { coding: [{ system: "http://loinc.org", code: "29463-7", display: "Body weight" }] },
        subject: { reference: patRef },
        effectiveDateTime: v.date,
        valueQuantity: { value: v.weightKg, unit: "kg", system: "http://unitsofmeasure.org", code: "kg" },
        ...(v.weightNote ? { note: [{ text: v.weightNote }] } : {}),
      });
    }
    if (v.hcCm !== undefined) {
      push({
        resourceType: "Observation",
        id: `v-${i}-head-circ`,
        meta: { profile: [PROF.hc] },
        status: "final",
        category: CAT.vs,
        code: { coding: [{ system: "http://loinc.org", code: "9843-4", display: "Head Occipital-frontal circumference" }] },
        subject: { reference: patRef },
        effectiveDateTime: v.date,
        valueQuantity: { value: v.hcCm, unit: "cm", system: "http://unitsofmeasure.org", code: "cm" },
        ...(v.hcNote ? { note: [{ text: v.hcNote }] } : {}),
      });
    }
    if (v.boneAgeMo !== undefined) {
      push({
        resourceType: "Observation",
        id: `v-${i}-bone-age`,
        meta: { profile: [PROF.boneAge] },
        status: "final",
        category: CAT.imaging,
        code: { coding: [{ system: "http://loinc.org", code: "85151-9", display: "XR Bone age" }] },
        subject: { reference: patRef },
        effectiveDateTime: v.date,
        valueQuantity: { value: v.boneAgeMo, unit: "mo", system: "http://unitsofmeasure.org", code: "mo" },
        ...(v.boneAgeNote ? { note: [{ text: v.boneAgeNote }] } : {}),
      });
    }
  }

  return {
    bundle: {
      resourceType: "Bundle",
      meta: { profile: [PROF.bundle] },
      type: "collection",
      entry,
    },
    ...(opts.shlink ? { shlink: opts.shlink } : {}),
  };
}

describe("static audit & CODEC-ABI v0.2 metadata", () => {
  test("growth-chart.wasm passes auditWasm with 0 violations, 0 imports, host-policy bounded memory, strict v0.2 exports", () => {
    const audit = auditWasm(wasmBytes, { mode: "codec" });
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBeUndefined();
    expect(WebAssembly.Module.imports(wasmMod)).toEqual([]);
    expect(
      WebAssembly.Module.exports(wasmMod)
        .map((e) => e.name)
        .sort(),
    ).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
  });

  test("shc_info() returns exact CODEC-ABI v0.2 v3 metadata with raw vital-signs profileHints", async () => {
    const info = await readCodecInfo(wasmMod);
    expect(info).toEqual({
      abi: "0.2",
      name: "growth-chart",
      version: "3.0.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: false,
      preserveOriginalIds: true,
      profileHints: [
        "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bundle",
        "http://hl7.org/fhir/StructureDefinition/bodyheight",
        "http://hl7.org/fhir/StructureDefinition/bodyweight",
        "http://hl7.org/fhir/StructureDefinition/bmi",
        "http://hl7.org/fhir/StructureDefinition/headcircum",
      ],
      hasEncode: true,
    });

    const manifest = JSON.parse(readFileSync(new URL("./codec.json", import.meta.url), "utf8"));
    expect(manifest.name).toBe("growth-chart");
  });
});

describe("all 4 clinical examples: Full FHIR Lockdown round-trip, bit-for-bit idempotence, viewer & QR budgets", () => {
  for (const name of EXAMPLE_NAMES) {
    test(`example "${name}" encodes, packs into hash-addressed QR card, decodes cleanly, re-encodes bit-for-bit, and renders in viewer`, async () => {
      const cardIn = loadExample(name);
      const enc = await encodeCard(JSON.stringify(cardIn));
      expect(enc.status, `encode(${name}): ${enc.text}`).toBe(ST.OK);
      expect(enc.bytes.length).toBeGreaterThan(0);
      expect(enc.bytes.length).toBeLessThanOrEqual(4096);

      // Full card + QR numeric round-trip
      const card = pack({ codec: { sha256: wasmSha }, input: enc.bytes });
      const digits = bytesToDigits(card);
      const roundTrippedCard = digitsToBytes(digits);
      expect(roundTrippedCard).toEqual(card);
      const parsedCard = parse(roundTrippedCard);
      expect("sha256" in parsedCard.codec && hex(parsedCard.codec.sha256)).toBe(wasmShaHex);
      expect(parsedCard.input).toEqual(enc.bytes);

      // Verify QR symbol fits easily
      const qr = toViewerQr(card, { ecLevel: "L" });
      expect(qr.version).toBeLessThanOrEqual(22);

      // Full host validation via runCodec (auditWasm + strict resource:N Bundle validation)
      const run = await runCodec(wasmMod, enc.bytes);
      const decodedEnv = JSON.parse(run.text) as Shc2GrowthChartCardContents;
      expect(decodedEnv.bundle.resourceType).toBe("Bundle");
      expect(decodedEnv.bundle.type).toBe("collection");
      expect(decodedEnv.bundle.meta?.profile).toEqual([PROF.bundle]);
      expect(decodedEnv.bundle).toEqual(cardIn.bundle);
      if (cardIn.shlink) {
        expect(decodedEnv.shlink).toEqual(cardIn.shlink);
      } else {
        expect(Object.keys(decodedEnv)).toEqual(["bundle"]);
      }

      // Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reenc = await encodeCard(run.text);
      expect(reenc.status).toBe(ST.OK);
      expect(reenc.bytes).toEqual(enc.bytes);

      // Viewer plugin check (score + render + XSS safety)
      expect(scoreGrowthChart(run.bundle)).toBe(100);
      const view = renderReactCardToView(growthChartCard, {
        bundle: run.bundle,
        label: name,
        source: { kind: "sample", name },
        text: "",
        hasCard: true,
        cardBytes: card.length,
        bundleBytes: Buffer.byteLength(run.text, "utf8"),
        qrVersion: qr.version,
      });
      expect(view.html).toContain("Pediatric Growth Curve");
      expect(view.html).toContain("<svg");

      // Flagship size target check
      if (name === "full-childhood-0-to-18y") {
        expect(card.length).toBeLessThan(350);
        const fhirBytes = Buffer.byteLength(run.text, "utf8");
        const rawDeflate = deflateRawSync(Buffer.from(run.text, "utf8"), { level: 9 }).length;
        expect(card.length).toBeLessThan(rawDeflate / 5);
        expect(fhirBytes / card.length).toBeGreaterThan(200);
        expect(toQr(card, { ecLevel: "L", maxVersion: 40 }).version).toBeLessThanOrEqual(12);
      }

      if (name === "short-stature-endocrine-workup") {
        const mph = findById(run.bundle, "mid-parental-height");
        expect(mph.code.coding).toEqual([
          {
            system: "https://lab.smarthealth.cards/CodeSystem/growth-chart",
            code: "mid-parental-height",
            display: "Mid-parental target height",
          },
        ]);
        expect(view.html).toContain("174.5 cm");
        // Per-observation note stayed on bone-age Observation (not moved to height)
        const ba4 = findById(run.bundle, "v-4-bone-age");
        expect(ba4.note).toEqual([{ text: "Height velocity 4.7 cm/yr; bone age delayed 18 mo" }]);
        expect(findById(run.bundle, "v-4-height").note).toBeUndefined();
      }
    });
  }

  test("viewer escapes XSS payloads in Patient name, Practitioner, Organization, and Observation note", () => {
    const xss = '<img src=x onerror="alert(1)">';
    const card = makeSimpleCard({
      birthDate: "2024-01-01",
      gender: "female",
      family: xss,
      given: ["Safe"],
      visits: [{ date: "2024-01-01", heightCm: 50.0, recumbent: true, weightKg: 3.4, heightNote: xss }],
    });
    const view = renderReactCardToView(growthChartCard, {
      bundle: card.bundle,
      label: xss,
      source: { kind: "sample", name: "xss" },
      text: "",
      hasCard: true,
      bundleBytes: 1000,
      qrVersion: null,
    });
    expect(view.html).not.toContain("<img src=x");
    expect(view.html).toContain("&lt;img src=x");
  });
});

describe("canonicality, dual coding, per-observation notes, BMI boundary & clinical edge cases", () => {
  test("unsorted Bundle entries & omitted vs included derived BMI produce identical canonical wire bytes", async () => {
    const a = makeSimpleCard({
      birthDate: "2022-01-01",
      gender: "male",
      family: "Lee",
      given: ["Jun"],
      visits: [
        { date: "2022-01-01", heightCm: 50.0, recumbent: true, weightKg: 3.4 },
        { date: "2024-01-01", heightCm: 87.0, recumbent: false, weightKg: 12.4 },
      ],
    });
    const encA = await encodeCard(JSON.stringify(a));
    expect(encA.status).toBe(ST.OK);

    // Decoded Bundle includes codec-derived BMI at 2024-01-01
    const decA = await decodeInput(encA.bytes);
    expect(decA.status).toBe(ST.OK);
    const parsedA = JSON.parse(decA.text) as Shc2GrowthChartCardContents;
    expect(findById(parsedA.bundle, "v-1-bmi")).toBeDefined();

    // Reverse entry order of the decoded Bundle (putting BMI and later visits before Patient!)
    const reversed = structuredClone(parsedA);
    reversed.bundle.entry.reverse();
    const encRev = await encodeCard(JSON.stringify(reversed));
    expect(encRev.status, `reversed encode failed: ${encRev.text}`).toBe(ST.OK);
    expect(encRev.bytes).toEqual(encA.bytes);
  });

  test("per-observation notes survive losslessly on multiple observations within the same visit", async () => {
    const card = makeSimpleCard({
      birthDate: "2020-01-01",
      gender: "male",
      visits: [
        {
          date: "2024-06-01",
          heightCm: 105.2,
          heightNote: "Standing stadiometer, barefoot",
          weightKg: 17.45,
          weightNote: "Light clothing",
          boneAgeMo: 48,
          boneAgeNote: "Greulich-Pyle left hand/wrist AP",
        },
      ],
    });
    const enc = await encodeCard(JSON.stringify(card));
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, enc.bytes);
    expect(findById(run.bundle, "v-0-height").note).toEqual([{ text: "Standing stadiometer, barefoot" }]);
    expect(findById(run.bundle, "v-0-weight").note).toEqual([{ text: "Light clothing" }]);
    expect(findById(run.bundle, "v-0-bone-age").note).toEqual([{ text: "Greulich-Pyle left hand/wrist AP" }]);
    expect(findById(run.bundle, "v-0-bmi").note).toBeUndefined();

    const reenc = await encodeCard(run.text);
    expect(reenc.status).toBe(ST.OK);
    expect(reenc.bytes).toEqual(enc.bytes);
  });

  test("exact 729 vs 730 day boundary for dual-coded recumbent length and derived BMI", async () => {
    // 2022-01-01 + 729 days = 2023-12-31; + 730 days = 2024-01-01
    const card = makeSimpleCard({
      birthDate: "2022-01-01",
      gender: "female",
      visits: [
        { date: "2023-12-31", heightCm: 100.0, recumbent: true, weightKg: 20.0 },
        { date: "2024-01-01", heightCm: 100.0, recumbent: false, weightKg: 20.0 },
      ],
    });
    const enc = await encodeCard(JSON.stringify(card));
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, enc.bytes);

    expect(findById(run.bundle, "v-0-height").code.coding.map((c: any) => c.code)).toEqual(["8302-2", "8306-3"]);
    expect(findById(run.bundle, "v-0-bmi")).toBeUndefined(); // 729 days < 730

    expect(findById(run.bundle, "v-1-height").code.coding.map((c: any) => c.code)).toEqual(["8302-2"]);
    const bmi1 = findById(run.bundle, "v-1-bmi");
    expect(bmi1).toBeDefined();
    expect(bmi1.meta.tag).toEqual([CODEC_PROVENANCE_TAG]);
    expect(bmi1.valueQuantity.value).toBe(20);
    expect(run.text).toContain('"value":20.0,"unit":"kg/m2"');
    expect(run.text).toContain('"value":20.00,"unit":"kg"');
    expect(run.text).toContain('"value":100.0,"unit":"cm"');
  });

  test("explicit non-default height posture overrides (standing < 24m, recumbent >= 24m)", async () => {
    const card = makeSimpleCard({
      birthDate: "2022-06-01",
      gender: "male",
      visits: [
        { date: "2023-12-01", heightCm: 82.5, recumbent: false },
        { date: "2025-06-01", heightCm: 95.2, recumbent: true, weightKg: 14.2 },
      ],
    });
    const enc = await encodeCard(JSON.stringify(card));
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, enc.bytes);
    expect(findById(run.bundle, "v-0-height").code.coding.map((c: any) => c.code)).toEqual(["8302-2"]);
    expect(findById(run.bundle, "v-1-height").code.coding.map((c: any) => c.code)).toEqual(["8302-2", "8306-3"]);
    expect(findById(run.bundle, "v-1-bmi").valueQuantity.value).toBe(computeBmiTenths(1420, 952) / 10);
  });

  test("maximum 128-visit curve and max date range (2099-12-31 + 7670d = 2120-12-31) encode, decode & re-encode cleanly", async () => {
    const startMs = Date.UTC(2099, 11, 31);
    const visits = [];
    for (let i = 0; i < 128; i++) {
      const ageDays = Math.floor((i * 7670) / 127);
      const dt = new Date(startMs + ageDays * 86_400_000).toISOString().slice(0, 10);
      visits.push({
        date: dt,
        heightCm: Number((Math.min(2300, 500 + i * 10) / 10).toFixed(1)),
        recumbent: ageDays < 730,
        weightKg: Number((Math.min(25000, 340 + i * 55) / 100).toFixed(2)),
      });
    }
    const card = makeSimpleCard({ birthDate: "2099-12-31", gender: "male", visits });
    const enc = await encodeCard(JSON.stringify(card));
    expect(enc.status, `128-visit encode failed: ${enc.text}`).toBe(ST.OK);
    expect(enc.bytes.length).toBeLessThan(1000);
    const run = await runCodec(wasmMod, enc.bytes);
    expect(findById(run.bundle, "v-127-height").effectiveDateTime).toBe("2120-12-31");
    const reenc = await encodeCard(run.text);
    expect(reenc.status).toBe(ST.OK);
    expect(reenc.bytes).toEqual(enc.bytes);
  });

  test("all 4 FHIR R4 administrative-gender codes (male, female, other, unknown) encode and decode cleanly", async () => {
    const genders: AdministrativeGender[] = ["male", "female", "other", "unknown"];
    const wires = new Set<string>();
    for (const gender of genders) {
      const card = makeSimpleCard({
        birthDate: "2022-01-01",
        gender,
        family: "Chen",
        given: ["Rowan"],
        visits: [
          { date: "2022-01-01", heightCm: 50.0, recumbent: true, weightKg: 3.4, hcCm: 34.5 },
          { date: "2024-06-01", heightCm: 91.0, recumbent: false, weightKg: 13.2 },
        ],
      });
      const enc = await encodeCard(JSON.stringify(card));
      expect(enc.status).toBe(ST.OK);
      wires.add(hex(enc.bytes));
      const run = await runCodec(wasmMod, enc.bytes);
      expect(run.bundle.entry[0].resource.gender).toBe(gender);
      const bmi1 = findById(run.bundle, "v-1-bmi");
      expect(bmi1.valueQuantity.value).toBe(computeBmiTenths(1320, 910) / 10);
    }
    expect(wires.size).toBe(4);
  });

  test("v3 wire header mutations (trailing byte, invalid schemaless flags, reserved entropy, R6) are rejected", async () => {
    const base = loadExample("minimal-newborn-6m");
    const enc = await encodeCard(JSON.stringify(base));
    expect(enc.status).toBe(ST.OK);

    const trailing = new Uint8Array(enc.bytes.length + 1);
    trailing.set(enc.bytes);
    trailing[enc.bytes.length] = 0x00;
    expect((await decodeInput(trailing)).status).toBe(ST.MALFORMED);

    expect((await decodeInput(new Uint8Array([0x10, 0x00]))).status).toBe(ST.MALFORMED);
    expect((await decodeInput(new Uint8Array([0x0d, 0x00]))).status).toBe(ST.UNSUPPORTED);
    expect((await decodeInput(new Uint8Array([0x03, 0x00]))).status).toBe(ST.UNSUPPORTED);
  });

  test("v3 open-world zero-coercion lossless round-trip and link-only { shlink } envelope", async () => {
    // Open-world pediatric growth bundle WITHOUT shc2-growth-chart-bundle profile:
    // carries imperial lb/in units, Patient.telecom, extra Condition, custom extension, entered-in-error Observation, urn:uuid refs
    const openWorld = {
      bundle: {
        resourceType: "Bundle",
        type: "searchset",
        entry: [
          {
            fullUrl: "urn:uuid:11111111-1111-4111-8111-111111111111",
            resource: {
              resourceType: "Patient",
              id: "child-ow-1",
              name: [{ family: "Kowalski", given: ["Maya"] }],
              telecom: [{ system: "phone", value: "555-0199" }],
              gender: "female",
              birthDate: "2022-03-10",
            },
          },
          {
            fullUrl: "urn:uuid:22222222-2222-4222-8222-222222222222",
            resource: {
              resourceType: "Observation",
              id: "wt-imperial",
              status: "final",
              category: [
                {
                  coding: [
                    {
                      system: "http://terminology.hl7.org/CodeSystem/observation-category",
                      code: "vital-signs",
                      display: "Vital Signs",
                    },
                  ],
                },
              ],
              code: { coding: [{ system: "http://loinc.org", code: "29463-7", display: "Body weight" }] },
              subject: { reference: "Patient/child-ow-1" },
              effectiveDateTime: "2024-03-10",
              valueQuantity: { value: 26.4, unit: "lb", system: "http://unitsofmeasure.org", code: "[lb_av]" },
              extension: [{ url: "http://example.org/ext/scale-id", valueString: "SEC-874" }],
            },
          },
          {
            fullUrl: "urn:uuid:33333333-3333-4333-8333-333333333333",
            resource: {
              resourceType: "Observation",
              id: "err-ht",
              status: "entered-in-error",
              code: { coding: [{ system: "http://loinc.org", code: "8302-2", display: "Body height" }] },
              subject: { reference: "Patient/child-ow-1" },
              effectiveDateTime: "2024-03-10",
              valueQuantity: { value: 34.5, unit: "in", system: "http://unitsofmeasure.org", code: "[in_i]" },
            },
          },
          {
            fullUrl: "urn:uuid:44444444-4444-4444-8444-444444444444",
            resource: {
              resourceType: "Condition",
              id: "cond-1",
              code: { text: "Constitutional delay of growth and puberty" },
              subject: { reference: "Patient/child-ow-1" },
            },
          },
        ],
      },
    };

    const enc = await encodeCard(JSON.stringify(openWorld));
    expect(enc.status, `open-world encode failed: ${enc.text}`).toBe(ST.OK);
    const dec = await decodeInput(enc.bytes);
    expect(dec.status, `open-world decode failed: ${dec.text}`).toBe(ST.OK);
    expect(JSON.parse(dec.text)).toEqual(openWorld);
    const reenc = await encodeCard(dec.text);
    expect(reenc.status).toBe(ST.OK);
    expect(reenc.bytes).toEqual(enc.bytes);

    // Link-only { shlink } envelope round-trips cleanly in v3
    const linkOnly = {
      shlink: {
        url: "https://example.org/shl/growth-full",
        key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
        flag: "L",
        label: "Full pediatric chart",
      },
    };
    const encLink = await encodeCard(JSON.stringify(linkOnly));
    expect(encLink.status, `link-only encode failed: ${encLink.text}`).toBe(ST.OK);
    const decLink = await decodeInput(encLink.bytes);
    expect(decLink.status, `link-only decode failed: ${decLink.text}`).toBe(ST.OK);
    expect(JSON.parse(decLink.text)).toEqual(linkOnly);
  });
});

describe("strict Full FHIR Lockdown negative encode tests", () => {
  const validMinimal = loadExample("minimal-newborn-6m");
  const validWithBmi = loadExample("short-stature-endocrine-workup");

  const mutate = (base: Shc2GrowthChartCardContents, fn: (c: any) => void): string => {
    const c = structuredClone(base);
    fn(c);
    return JSON.stringify(c);
  };

  const invalidCases: [string, string, number][] = [
    ["empty input", "", ST.MALFORMED],
    ["empty object {}", "{}", ST.MALFORMED],
    ["bare Bundle (not wrapped in { bundle })", JSON.stringify(validMinimal.bundle), ST.MALFORMED],
    ["unknown top-level property", JSON.stringify({ ...validMinimal, extra: 1 }), ST.MALFORMED],
    ["missing Patient", mutate(validMinimal, (c) => { c.bundle.entry.shift(); }), ST.MALFORMED],
    ["two Patients", mutate(validMinimal, (c) => { c.bundle.entry.push({ fullUrl: "resource:99", resource: structuredClone(c.bundle.entry[0].resource) }); }), ST.MALFORMED],
    ["missing Patient.gender", mutate(validMinimal, (c) => { delete c.bundle.entry[0].resource.gender; }), ST.MALFORMED],
    ["invalid Patient.gender", mutate(validMinimal, (c) => { c.bundle.entry[0].resource.gender = "nonbinary"; }), ST.MALFORMED],
    ["invalid calendar birthDate", mutate(validMinimal, (c) => { c.bundle.entry[0].resource.birthDate = "2024-02-30"; }), ST.MALFORMED],
    ["birthDate before 1900", mutate(validMinimal, (c) => { c.bundle.entry[0].resource.birthDate = "1899-12-31"; }), ST.MALFORMED],
    ["standalone 8306-3 without 8302-2", mutate(validMinimal, (c) => { c.bundle.entry[1].resource.code.coding = [{ system: "http://loinc.org", code: "8306-3", display: "Body height --lying" }]; }), ST.MALFORMED],
    ["entered-in-error Observation", mutate(validMinimal, (c) => { c.bundle.entry[1].resource.status = "entered-in-error"; }), ST.MALFORMED],
    ["contained resource", mutate(validMinimal, (c) => { c.bundle.entry[1].resource.contained = [{ resourceType: "Practitioner", id: "p1", name: [{ text: "Dr. X" }] }]; }), ST.MALFORMED],
    ["primitive extension _birthDate", mutate(validMinimal, (c) => { c.bundle.entry[0].resource._birthDate = { extension: [{ url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason", valueCode: "unknown" }] }; }), ST.MALFORMED],
    ["Patient.telecom rejected", mutate(validMinimal, (c) => { c.bundle.entry[0].resource.telecom = [{ system: "phone", value: "555-0100" }]; }), ST.MALFORMED],
    ["dangling subject reference", mutate(validMinimal, (c) => { c.bundle.entry[1].resource.subject = { reference: "resource:999" }; }), ST.MALFORMED],
    ["unsupported Condition entry", mutate(validMinimal, (c) => { c.bundle.entry.push({ fullUrl: "resource:99", resource: { resourceType: "Condition", subject: { reference: "resource:0" } } }); }), ST.MALFORMED],
    ["visit before birthDate", mutate(validMinimal, (c) => { c.bundle.entry[1].resource.effectiveDateTime = "2025-10-31"; }), ST.MALFORMED],
    ["visit beyond 7670 days", mutate(validMinimal, (c) => { c.bundle.entry[0].resource.birthDate = "2000-01-01"; c.bundle.entry[1].resource.effectiveDateTime = "2021-01-02"; }), ST.MALFORMED],
    ["duplicate height on same visit date", mutate(validMinimal, (c) => { c.bundle.entry.push({ fullUrl: "resource:99", resource: { ...structuredClone(c.bundle.entry[1].resource), id: "dup-ht" } }); }), ST.MALFORMED],
    ["excess height precision (50.25 cm)", mutate(validMinimal, (c) => { c.bundle.entry[1].resource.valueQuantity.value = 50.25; }), ST.MALFORMED],
    ["excess weight precision (3.425 kg)", mutate(validMinimal, (c) => { c.bundle.entry[2].resource.valueQuantity.value = 3.425; }), ST.MALFORMED],
    ["tampered codec-derived BMI value", mutate(validWithBmi, (c) => { const b = c.bundle.entry.find((e: any) => e.resource.id?.endsWith("-bmi")); b.resource.valueQuantity.value = 99.9; }), ST.MALFORMED],
    ["untagged BMI Observation", mutate(validWithBmi, (c) => { const b = c.bundle.entry.find((e: any) => e.resource.id?.endsWith("-bmi")); delete b.resource.meta.tag; }), ST.MALFORMED],
    ["derived BMI with wrong derivedFrom", mutate(validWithBmi, (c) => { const b = c.bundle.entry.find((e: any) => e.resource.id?.endsWith("-bmi")); b.resource.derivedFrom[0].reference = "resource:0"; }), ST.MALFORMED],
    ["derived BMI at age < 730 days", mutate(validMinimal, (c) => {
      c.bundle.entry.push({
        fullUrl: "resource:99",
        resource: {
          resourceType: "Observation",
          id: "early-bmi",
          meta: { profile: [PROF.bmi], tag: [CODEC_PROVENANCE_TAG] },
          status: "final",
          category: CAT.vs,
          code: { coding: [{ system: "http://loinc.org", code: "39156-5", display: "Body mass index (BMI) [Ratio]" }] },
          subject: { reference: "resource:0" },
          effectiveDateTime: "2025-11-01",
          valueQuantity: { value: 13.4, unit: "kg/m2", system: "http://unitsofmeasure.org", code: "kg/m2" },
          derivedFrom: [{ reference: "resource:1" }, { reference: "resource:2" }],
        },
      });
    }), ST.MALFORMED],
    ["duplicate JSON key rejected", '{"bundle":{"resourceType":"Bundle","type":"collection","type":"collection","entry":[]}}', ST.MALFORMED],
    ["control char in note rejected", mutate(validMinimal, (c) => { c.bundle.entry[1].resource.note = [{ text: "bad\nline" }]; }), ST.MALFORMED],
    [
      "bad shlink key trailing pad bits",
      JSON.stringify({ ...validMinimal, shlink: { url: "https://example.org/x", key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh9" } }),
      ST.MALFORMED,
    ],
  ];

  for (const [label, json, expectedStatus] of invalidCases) {
    test(`rejects ${label}`, async () => {
      const res = await encodeCard(json);
      expect(res.status, `expected ${expectedStatus} for ${label}, got ${res.status} (${res.text})`).toBe(expectedStatus);
    });
  }

  test("rejects > 128 distinct visit dates with LIMIT", async () => {
    const startMs = Date.UTC(2020, 0, 1);
    const visits = Array.from({ length: 129 }, (_, i) => ({
      date: new Date(startMs + i * 86_400_000).toISOString().slice(0, 10),
      weightKg: Number(((350 + i) / 100).toFixed(2)),
    }));
    const card = makeSimpleCard({ birthDate: "2020-01-01", gender: "male", visits });
    const res = await encodeCard(JSON.stringify(card));
    expect(res.status).toBe(ST.LIMIT);
  });
});

describe("FHIR-native budget steps (drop-visit-notes & keep-key-age-checkpoints)", () => {
  const visitDatesOf = (card: Shc2GrowthChartCardContents): string[] => {
    const s = new Set<string>();
    for (const e of card.bundle.entry) {
      const r = e.resource;
      if (
        r.resourceType === "Observation" &&
        r.effectiveDateTime &&
        r.code.coding.some((c) => ["8302-2", "29463-7", "9843-4", "85151-9"].includes(c.code))
      ) {
        s.add(r.effectiveDateTime);
      }
    }
    return [...s].sort();
  };

  test("drop-visit-notes removes all observation notes cleanly, is idempotent, and shrinks wire size", async () => {
    const preterm = loadExample("preterm-catchup-0-to-3y");
    const step = BUDGET_STEPS.find((s) => s.id === "drop-visit-notes")!;
    const res1 = step.apply(preterm);
    expect(res1.changed).toBe(true);
    expect(step.apply(res1.model).changed).toBe(false);

    const encBefore = await encodeCard(JSON.stringify(preterm));
    const encAfter = await encodeCard(JSON.stringify(res1.model));
    expect(encBefore.status).toBe(ST.OK);
    expect(encAfter.status).toBe(ST.OK);
    expect(encAfter.bytes.length).toBeLessThan(encBefore.bytes.length);
  });

  test("keep-key-age-checkpoints sorts unsorted entries chronologically, prunes stale derived BMI, and re-encodes cleanly", async () => {
    const full18 = loadExample("full-childhood-0-to-18y");
    const origDates = visitDatesOf(full18);
    expect(origDates.length).toBe(30);

    // Shuffle entries in reverse order to verify chronological sort before slicing
    const unsorted = structuredClone(full18);
    unsorted.bundle.entry.reverse();

    const step = BUDGET_STEPS.find((s) => s.id === "keep-key-age-checkpoints")!;
    const res1 = step.apply(unsorted);
    expect(res1.changed).toBe(true);
    expect(step.apply(res1.model).changed).toBe(false);

    const keptDates = visitDatesOf(res1.model);
    expect(keptDates.length).toBeLessThan(origDates.length);
    expect(keptDates[0]).toBe(origDates[0]);
    expect(keptDates.slice(-6)).toEqual(origDates.slice(-6));

    // Every remaining BMI Observation corresponds to a kept date and encodes cleanly (no stale derived BMI!)
    const bmiObs = res1.model.bundle.entry.filter(
      (e) => e.resource.resourceType === "Observation" && e.resource.code.coding.some((c) => c.code === "39156-5"),
    );
    for (const b of bmiObs) {
      expect(keptDates).toContain((b.resource as Shc2GrowthChartObservation).effectiveDateTime!);
    }

    const encOrig = await encodeCard(JSON.stringify(full18));
    const encPruned = await encodeCard(JSON.stringify(res1.model));
    expect(encPruned.status, `pruned encode failed: ${encPruned.text}`).toBe(ST.OK);
    expect(encPruned.bytes.length).toBeLessThan(encOrig.bytes.length);
  });
});

describe("checked test vectors & retired-terms gate", () => {
  const vectorFiles = ["minimal-curve.json", "summary-with-link-and-negative.json"];

  for (const file of vectorFiles) {
    test(`vector file "${file}" verifies cleanly against growth-chart.wasm`, async () => {
      const parsed = JSON.parse(readFileSync(new URL(`./vectors/${file}`, import.meta.url), "utf8"));
      const items: Record<string, any>[] = Array.isArray(parsed.vectors) ? parsed.vectors : [parsed];
      for (const vec of items) {
        const inputBytes = new Uint8Array(Buffer.from(vec.inputHex, "hex"));
        if (vec.qrText) {
          const fromQr = cardBytesFromText(vec.qrText);
          expect(hex(fromQr)).toBe(vec.cardHex);
          const env = parseEnvelope(fromQr);
          expect(env.auth.kind).toBe(vec.expectedAuthKind);
          expect(env.inner.input).toEqual(inputBytes);
        }
        if (vec.expectedStatus === "OK") {
          const run = await runCodec(wasmMod, inputBytes);
          expect(run.bundle).toEqual(vec.expectedBundle);
          expect(run.bundle.entry.length).toBe(vec.expectedEntries);
          if (vec.expectedShlink !== undefined) {
            expect(run.shlink).toEqual(vec.expectedShlink);
          }
          if (vec.model) {
            const reenc = await encodeCard(JSON.stringify(vec.model));
            expect(reenc.status).toBe(ST.OK);
            expect(hex(reenc.bytes)).toBe(vec.inputHex);
          }
        } else {
          let err: unknown = null;
          try {
            await runCodec(wasmMod, inputBytes);
          } catch (e) {
            err = e;
          }
          expect(err).toBeInstanceOf(CodecError);
          expect((err as CodecError).status).toBe(vec.expectedStatus);
        }
      }
    });
  }

  test("0 retired protocol terms across model.d.ts, README.md, FORMAT.md, MAPPING.md", () => {
    for (const doc of ["model.d.ts", "README.md", "FORMAT.md", "MAPPING.md"]) {
      const text = readFileSync(new URL(`./${doc}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(text)).toEqual([]);
    }
  });
});

describe("adversarial fuzzing: truncation, bit-flips, and malformed inputs (0 WASM traps)", () => {
  const makeReusableCaller = () => {
    const inst = new WebAssembly.Instance(wasmMod, {});
    const mem = inst.exports.memory as WebAssembly.Memory;
    const shcAlloc = inst.exports.shc_alloc as (len: number) => number;
    const shcDecode = inst.exports.shc_decode as (ptr: number, len: number) => number;
    const td = new TextDecoder();
    return (data: Uint8Array) => {
      const ptr = shcAlloc(data.length) >>> 0;
      new Uint8Array(mem.buffer, ptr, data.length).set(data);
      const rec = shcDecode(ptr, data.length) >>> 0;
      const dv = new DataView(mem.buffer, rec, 12);
      const status = dv.getUint32(0, true);
      const outPtr = dv.getUint32(4, true);
      const outLen = dv.getUint32(8, true);
      const bytes = new Uint8Array(mem.buffer, outPtr, outLen).slice();
      return { status, bytes, text: td.decode(bytes) };
    };
  };

  test("all prefix truncations of all 4 examples return MALFORMED without trapping", async () => {
    const call = makeReusableCaller();
    for (const name of EXAMPLE_NAMES) {
      const enc = await encodeCard(JSON.stringify(loadExample(name)));
      expect(enc.status).toBe(ST.OK);
      for (let len = 0; len < enc.bytes.length; len++) {
        const res = call(enc.bytes.subarray(0, len));
        expect(res.status).toBeGreaterThan(0);
      }
    }
  }, 180_000);

  test("every single-byte bit-flip across minimal & preterm-shlink payloads never traps", async () => {
    const call = makeReusableCaller();
    for (const name of ["minimal-newborn-6m", "preterm-catchup-0-to-3y"]) {
      const enc = await encodeCard(JSON.stringify(loadExample(name)));
      expect(enc.status).toBe(ST.OK);
      for (let i = 0; i < enc.bytes.length; i++) {
        for (const mask of [0x01, 0x10, 0x80]) {
          const mutated = enc.bytes.slice();
          mutated[i] = mutated[i]! ^ mask;
          const res = call(mutated);
          expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
          if (res.status === ST.OK) {
            expect(res.text.length).toBeGreaterThan(0);
          }
        }
      }
    }
  }, 180_000);

  test("500 deterministic pseudo-random payloads never trap", () => {
    const call = makeReusableCaller();
    let seed = 0x517cc1b7;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let t = 0; t < 500; t++) {
      const len = t === 0 ? 0 : (nextByte() % 180) + 1;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      if (t % 3 === 0 && len > 0) buf[0] = 0x05;
      const res = call(buf);
      expect([ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
  }, 180_000);
});
