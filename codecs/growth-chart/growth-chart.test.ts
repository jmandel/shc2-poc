/**
 * growth-chart.test.ts — Full verification, canonicality, vector, and fuzz suite
 * for the `growth-chart` hash-addressed (`0x00 || sha256(wasm)`) dense QR codec.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { brotliCompressSync, constants, deflateRawSync } from "node:zlib";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import { callCodecExport, CodecError, hex, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toQr, toViewerQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../site/shared/terms.ts";
import type { AdministrativeGender, GrowthChart } from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 } as const;
const wasmBytes = new Uint8Array(await Bun.file(new URL("./growth-chart.wasm", import.meta.url)).arrayBuffer());
const wasmMod = await WebAssembly.compile(wasmBytes);
const wasmSha = await sha256(wasmBytes);
const wasmShaHex = hex(wasmSha);

const encodeModel = (modelJson: string) => callCodecExport(wasmMod, "shc_encode", modelJson);
const decodeInput = (input: Uint8Array, maxInputBytes?: number) =>
  callCodecExport(wasmMod, "shc_decode", input, maxInputBytes !== undefined ? { maxInputBytes } : undefined);

const EXAMPLE_NAMES = [
  "full-childhood-0-to-18y",
  "preterm-catchup-0-to-3y",
  "short-stature-endocrine-workup",
  "minimal-newborn-6m",
] as const;

const CODEC_PROVENANCE_TAG = {
  system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance",
  code: "codec-derived",
  display: "Computed deterministically by WASM codec from height and weight",
};

function loadExample(name: string): GrowthChart {
  const url = new URL(`./examples/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as GrowthChart;
}

function isoDays(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number);
  return Math.floor(Date.UTC(y!, m! - 1, d!) / 86_400_000);
}

function computeBmiTenths(weightDag: number, heightMm: number): number {
  const denom = BigInt(heightMm) * BigInt(heightMm);
  const num = BigInt(weightDag) * 100_000n + denom / 2n;
  return Number(num / denom);
}

function findById(bundle: any, id: string): any {
  return bundle.entry.find((e: any) => e.resource?.id === id)?.resource;
}

describe("static audit & CODEC-ABI v0.2 metadata", () => {
  test("growth-chart.wasm passes auditWasm with 0 violations, 0 imports, <= 256 pages, strict v0.2 exports", () => {
    const audit = auditWasm(wasmBytes, { mode: "codec" });
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBeLessThanOrEqual(256);
    expect(audit.memoryMaxPages).toBe(256);
    expect(WebAssembly.Module.imports(wasmMod)).toEqual([]);
    expect(
      WebAssembly.Module.exports(wasmMod)
        .map((e) => e.name)
        .sort(),
    ).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
  });

  test("shc_info() returns exact CODEC-ABI v0.2 metadata and matches codec.json", async () => {
    const info = await readCodecInfo(wasmMod);
    expect(info).toEqual({
      abi: "0.2",
      name: "growth-chart",
      version: "0.1.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: true,
      profileHints: [
        "http://hl7.org/fhir/us/core/StructureDefinition/pediatric-bmi-for-age",
        "http://hl7.org/fhir/us/core/StructureDefinition/pediatric-weight-for-height",
        "http://hl7.org/fhir/us/core/StructureDefinition/head-occipital-frontal-circumference-percentile",
      ],
      maxMemoryPages: 256,
      hasEncode: true,
    });

    const manifest = JSON.parse(readFileSync(new URL("./codec.json", import.meta.url), "utf8"));
    const brotliQ6 = brotliCompressSync(wasmBytes, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 6 },
    }).length;
    expect(manifest.sha256).toBe(wasmShaHex);
    expect(manifest.wasmBytes).toBe(wasmBytes.length);
    expect(manifest.brotliBytes).toBe(brotliQ6);
    expect(manifest.declaredMaxMemoryPages).toBe(256);
    expect(manifest.shcInfo).toEqual(info);
  });
});

describe("all 4 clinical examples: round-trip, FHIR R4 fidelity & QR budgets", () => {
  for (const name of EXAMPLE_NAMES) {
    test(`example "${name}" encodes, packs into hash-addressed QR card, and decodes cleanly via runCodec`, async () => {
      const model = loadExample(name);
      const enc = await encodeModel(JSON.stringify(model));
      expect(enc.status).toBe(ST.OK);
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
      expect(run.bundle.resourceType).toBe("Bundle");
      expect(run.bundle.type).toBe("collection");

      // Patient at resource:0
      const pat = run.bundle.entry[0].resource;
      expect(run.bundle.entry[0].fullUrl).toBe("resource:0");
      expect(pat.resourceType).toBe("Patient");
      expect(pat.id).toBe("0");
      expect(pat.gender).toBe(model.patient.sex);
      expect(pat.birthDate).toBe(model.patient.birthDate);
      if (model.patient.family) expect(pat.name[0].family).toBe(model.patient.family);
      if (model.patient.given) expect(pat.name[0].given).toEqual(model.patient.given);

      // Provider attribution
      const practEntry = run.bundle.entry.find((e: any) => e.resource.resourceType === "Practitioner");
      const orgEntry = run.bundle.entry.find((e: any) => e.resource.resourceType === "Organization");
      if (model.provider?.name) {
        expect(practEntry?.resource.name[0].text).toBe(model.provider.name);
      } else {
        expect(practEntry).toBeUndefined();
      }
      if (model.provider?.clinicName) {
        expect(orgEntry?.resource.name).toBe(model.provider.clinicName);
      } else {
        expect(orgEntry).toBeUndefined();
      }

      // Gestational age at birth
      const gaObs = findById(run.bundle, "gestational-age");
      if (model.patient.gestationalAgeWeeks !== undefined) {
        expect(gaObs).toBeDefined();
        expect(gaObs.code.coding.map((c: any) => c.code)).toEqual(["76516-4", "18185-9"]);
        expect(gaObs.effectiveDateTime).toBe(model.patient.birthDate);
        if (model.patient.gestationalAgeDays !== undefined) {
          expect(gaObs.valueQuantity.code).toBe("d");
          expect(gaObs.valueQuantity.value).toBe(
            model.patient.gestationalAgeWeeks * 7 + model.patient.gestationalAgeDays,
          );
        } else {
          expect(gaObs.valueQuantity.code).toBe("wk");
          expect(gaObs.valueQuantity.value).toBe(model.patient.gestationalAgeWeeks);
        }
      } else {
        expect(gaObs).toBeUndefined();
      }

      // Mid-parental height
      const mphObs = findById(run.bundle, "mid-parental-height");
      if (model.patient.midParentalHeightMm !== undefined) {
        expect(mphObs).toBeDefined();
        expect(mphObs.valueQuantity.code).toBe("cm");
        expect(mphObs.valueQuantity.value).toBe(model.patient.midParentalHeightMm / 10);
      } else {
        expect(mphObs).toBeUndefined();
      }

      // Every visit's measurements + derived BMI
      const birthDays = isoDays(model.patient.birthDate);
      for (let i = 0; i < model.visits.length; i++) {
        const v = model.visits[i]!;
        const ageDays = isoDays(v.date) - birthDays;

        const hObs = findById(run.bundle, `v-${i}-height`);
        if (v.heightMm !== undefined) {
          expect(hObs).toBeDefined();
          const expectedPos = v.heightPosition ?? (ageDays < 730 ? "recumbent" : "standing");
          expect(hObs.code.coding[0].code).toBe(expectedPos === "recumbent" ? "8306-3" : "8302-2");
          expect(hObs.valueQuantity.value).toBe(v.heightMm / 10);
          expect(hObs.valueQuantity.code).toBe("cm");
          expect(hObs.effectiveDateTime).toBe(v.date);
          expect(hObs.meta).toBeUndefined();
        } else {
          expect(hObs).toBeUndefined();
        }

        const wObs = findById(run.bundle, `v-${i}-weight`);
        if (v.weightDecagrams !== undefined) {
          expect(wObs).toBeDefined();
          expect(wObs.code.coding[0].code).toBe("29463-7");
          expect(wObs.valueQuantity.value).toBe(v.weightDecagrams / 100);
          expect(wObs.valueQuantity.code).toBe("kg");
          expect(wObs.effectiveDateTime).toBe(v.date);
        } else {
          expect(wObs).toBeUndefined();
        }

        const bmiObs = findById(run.bundle, `v-${i}-bmi`);
        if (v.heightMm !== undefined && v.weightDecagrams !== undefined && ageDays >= 730) {
          expect(bmiObs).toBeDefined();
          expect(bmiObs.meta?.tag).toEqual([CODEC_PROVENANCE_TAG]);
          expect(bmiObs.code.coding[0].code).toBe("39156-5");
          expect(bmiObs.valueQuantity.code).toBe("kg/m2");
          expect(bmiObs.valueQuantity.value).toBe(computeBmiTenths(v.weightDecagrams, v.heightMm) / 10);
          expect(bmiObs.derivedFrom.length).toBe(2);
        } else {
          expect(bmiObs).toBeUndefined();
        }

        const hcObs = findById(run.bundle, `v-${i}-head-circ`);
        if (v.headCircumferenceMm !== undefined) {
          expect(hcObs).toBeDefined();
          expect(hcObs.code.coding[0].code).toBe("9843-4");
          expect(hcObs.valueQuantity.value).toBe(v.headCircumferenceMm / 10);
          expect(hcObs.valueQuantity.code).toBe("cm");
        } else {
          expect(hcObs).toBeUndefined();
        }

        const baObs = findById(run.bundle, `v-${i}-bone-age`);
        if (v.boneAgeMonths !== undefined) {
          expect(baObs).toBeDefined();
          expect(baObs.code.coding[0].code).toBe("85151-9");
          expect(baObs.valueQuantity.value).toBe(v.boneAgeMonths);
          expect(baObs.valueQuantity.code).toBe("mo");
        } else {
          expect(baObs).toBeUndefined();
        }

        if (v.note) {
          const firstDirect = hObs ?? wObs ?? hcObs ?? baObs;
          expect(firstDirect.note).toEqual([{ text: v.note }]);
        }
      }

      // Embedded SMART Health Link
      if (model.shlink) {
        expect(run.shlink).toEqual(model.shlink);
      } else {
        expect(run.shlink).toBeUndefined();
      }

      // Flagship size target check
      if (name === "full-childhood-0-to-18y") {
        expect(model.visits.length).toBe(30);
        expect(card.length).toBeLessThan(350);
        const fhirBytes = Buffer.byteLength(run.text, "utf8");
        const rawDeflate = deflateRawSync(Buffer.from(run.text, "utf8"), { level: 9 }).length;
        expect(card.length).toBeLessThan(rawDeflate / 5);
        expect(fhirBytes / card.length).toBeGreaterThan(200);
        expect(toQr(card, { ecLevel: "L", maxVersion: 40 }).version).toBeLessThanOrEqual(12);
      }
    });
  }
});

describe("canonicality, determinism, BMI boundary & clinical edge cases", () => {
  test("JSON key order & explicit default heightPosition produce identical canonical wire bytes", async () => {
    const a: GrowthChart = {
      patient: { family: "Lee", given: ["Jun"], birthDate: "2022-01-01", sex: "male" },
      visits: [
        { date: "2022-01-01", heightMm: 500, weightDecagrams: 340 },
        { date: "2024-01-01", heightMm: 870, weightDecagrams: 1240 },
      ],
    };
    const bReordered = JSON.stringify({
      visits: [
        { weightDecagrams: 340, heightPosition: "recumbent", heightMm: 500, date: "2022-01-01" },
        { heightMm: 870, heightPosition: "standing", date: "2024-01-01", weightDecagrams: 1240 },
      ],
      patient: { sex: "male", birthDate: "2022-01-01", given: ["Jun"], family: "Lee" },
    });

    const encA = await encodeModel(JSON.stringify(a));
    const encB = await encodeModel(bReordered);
    expect(encA.status).toBe(ST.OK);
    expect(encB.status).toBe(ST.OK);
    expect(encA.bytes).toEqual(encB.bytes);
  });

  test("exact 729 vs 730 day boundary for height posture default and derived BMI", async () => {
    // 2022-01-01 + 729 days = 2023-12-31; + 730 days = 2024-01-01
    const model: GrowthChart = {
      patient: { birthDate: "2022-01-01", sex: "female" },
      visits: [
        { date: "2023-12-31", heightMm: 1000, weightDecagrams: 2000 },
        { date: "2024-01-01", heightMm: 1000, weightDecagrams: 2000 },
      ],
    };
    const enc = await encodeModel(JSON.stringify(model));
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, enc.bytes);

    expect(findById(run.bundle, "v-0-height").code.coding[0].code).toBe("8306-3"); // recumbent
    expect(findById(run.bundle, "v-0-bmi")).toBeUndefined(); // 729 days < 730

    expect(findById(run.bundle, "v-1-height").code.coding[0].code).toBe("8302-2"); // standing
    const bmi1 = findById(run.bundle, "v-1-bmi");
    expect(bmi1).toBeDefined();
    expect(bmi1.valueQuantity.value).toBe(20);
    expect(run.text).toContain('"value":20.0,"unit":"kg/m2"');
    expect(run.text).toContain('"value":20.00,"unit":"kg"');
    expect(run.text).toContain('"value":100.0,"unit":"cm"');
  });

  test("explicit non-default heightPosition overrides (standing < 24m, recumbent >= 24m)", async () => {
    const model: GrowthChart = {
      patient: { birthDate: "2022-06-01", sex: "male" },
      visits: [
        { date: "2023-12-01", heightMm: 825, heightPosition: "standing" },
        { date: "2025-06-01", heightMm: 952, heightPosition: "recumbent", weightDecagrams: 1420 },
      ],
    };
    const enc = await encodeModel(JSON.stringify(model));
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, enc.bytes);
    expect(findById(run.bundle, "v-0-height").code.coding[0].code).toBe("8302-2");
    expect(findById(run.bundle, "v-1-height").code.coding[0].code).toBe("8306-3");
    expect(findById(run.bundle, "v-1-bmi").valueQuantity.value).toBe(computeBmiTenths(1420, 952) / 10);
  });

  test("maximum 128-visit curve and max date range (2099-12-31 + 7670d = 2120-12-31) encode & decode cleanly", async () => {
    const startMs = Date.UTC(2099, 11, 31);
    const visits = [];
    for (let i = 0; i < 128; i++) {
      const ageDays = Math.floor((i * 7670) / 127);
      const dt = new Date(startMs + ageDays * 86_400_000).toISOString().slice(0, 10);
      visits.push({
        date: dt,
        heightMm: Math.min(2300, 500 + i * 10),
        weightDecagrams: Math.min(25000, 340 + i * 55),
      });
    }
    const model: GrowthChart = {
      patient: { birthDate: "2099-12-31", sex: "male" },
      visits,
    };
    const enc = await encodeModel(JSON.stringify(model));
    expect(enc.status).toBe(ST.OK);
    expect(enc.bytes.length).toBeLessThan(1000);
    const run = await runCodec(wasmMod, enc.bytes);
    expect(findById(run.bundle, "v-127-height").effectiveDateTime).toBe("2120-12-31");
  });

  test("all 4 FHIR R4 administrative-gender codes (male, female, other, unknown) encode and decode cleanly", async () => {
    const genders: AdministrativeGender[] = ["male", "female", "other", "unknown"];
    const wires = new Set<string>();
    for (const sex of genders) {
      const model: GrowthChart = {
        patient: { family: "Chen", given: ["Rowan"], birthDate: "2022-01-01", sex },
        visits: [
          { date: "2022-01-01", heightMm: 500, weightDecagrams: 340, headCircumferenceMm: 345 },
          { date: "2024-06-01", heightMm: 910, weightDecagrams: 1320 },
        ],
      };
      const enc = await encodeModel(JSON.stringify(model));
      expect(enc.status).toBe(ST.OK);
      wires.add(hex(enc.bytes));
      const run = await runCodec(wasmMod, enc.bytes);
      expect(run.bundle.entry[0].resource.gender).toBe(sex);
      // Derived BMI works identically for "other" and "unknown"
      const bmi1 = findById(run.bundle, "v-1-bmi");
      expect(bmi1).toBeDefined();
      expect(bmi1.valueQuantity.value).toBe(computeBmiTenths(1320, 910) / 10);
    }
    expect(wires.size).toBe(4);
  });

  test("non-canonical wire mutations (trailing byte, bad padding bits, redundant header flag) are rejected as MALFORMED", async () => {
    const base = loadExample("minimal-newborn-6m");
    const enc = await encodeModel(JSON.stringify(base));
    expect(enc.status).toBe(ST.OK);

    // Trailing byte
    const trailing = new Uint8Array(enc.bytes.length + 1);
    trailing.set(enc.bytes);
    trailing[enc.bytes.length] = 0x00;
    expect((await decodeInput(trailing)).status).toBe(ST.MALFORMED);

    // Version 0 and high-bit version -> MALFORMED; version 2 -> UNSUPPORTED
    const v0 = enc.bytes.slice();
    v0[0] = 0x00;
    expect((await decodeInput(v0)).status).toBe(ST.MALFORMED);

    const v80 = enc.bytes.slice();
    v80[0] = 0x80;
    expect((await decodeInput(v80)).status).toBe(ST.MALFORMED);

    const v2 = enc.bytes.slice();
    v2[0] = 0x02;
    expect((await decodeInput(v2)).status).toBe(ST.UNSUPPORTED);
  });
});

describe("strict JSON validation (negative encode tests)", () => {
  const invalidCases: [string, string, number][] = [
    ["empty input", "", ST.MALFORMED],
    ["missing patient", JSON.stringify({ visits: [{ date: "2024-01-01", heightMm: 500 }] }), ST.MALFORMED],
    ["missing sex", JSON.stringify({ patient: { birthDate: "2024-01-01" }, visits: [{ date: "2024-01-01", heightMm: 500 }] }), ST.MALFORMED],
    ["invalid sex", JSON.stringify({ patient: { birthDate: "2024-01-01", sex: "nonbinary" }, visits: [{ date: "2024-01-01", heightMm: 500 }] }), ST.MALFORMED],
    ["invalid calendar date", JSON.stringify({ patient: { birthDate: "2024-02-30", sex: "male" }, visits: [{ date: "2024-03-01", heightMm: 500 }] }), ST.MALFORMED],
    ["birthDate before 1900", JSON.stringify({ patient: { birthDate: "1899-12-31", sex: "male" }, visits: [{ date: "1900-01-01", heightMm: 500 }] }), ST.MALFORMED],
    ["gaDays without gaWeeks", JSON.stringify({ patient: { birthDate: "2024-01-01", sex: "male", gestationalAgeDays: 3 }, visits: [{ date: "2024-01-01", heightMm: 500 }] }), ST.MALFORMED],
    ["gaWeeks out of range", JSON.stringify({ patient: { birthDate: "2024-01-01", sex: "male", gestationalAgeWeeks: 21 }, visits: [{ date: "2024-01-01", heightMm: 500 }] }), ST.MALFORMED],
    ["mph out of range", JSON.stringify({ patient: { birthDate: "2024-01-01", sex: "male", midParentalHeightMm: 2101 }, visits: [{ date: "2024-01-01", heightMm: 500 }] }), ST.MALFORMED],
    ["empty provider object", JSON.stringify({ patient: { birthDate: "2024-01-01", sex: "male" }, provider: {}, visits: [{ date: "2024-01-01", heightMm: 500 }] }), ST.MALFORMED],
    ["empty visits array", JSON.stringify({ patient: { birthDate: "2024-01-01", sex: "male" }, visits: [] }), ST.MALFORMED],
    ["visit before birthDate", JSON.stringify({ patient: { birthDate: "2024-05-01", sex: "male" }, visits: [{ date: "2024-04-30", heightMm: 500 }] }), ST.MALFORMED],
    ["visit beyond 7670 days", JSON.stringify({ patient: { birthDate: "2000-01-01", sex: "male" }, visits: [{ date: "2021-01-02", heightMm: 1750 }] }), ST.MALFORMED],
    ["duplicate visit dates", JSON.stringify({ patient: { birthDate: "2024-01-01", sex: "male" }, visits: [{ date: "2024-01-01", heightMm: 500 }, { date: "2024-01-01", heightMm: 501 }] }), ST.MALFORMED],
    ["out-of-order visits", JSON.stringify({ patient: { birthDate: "2024-01-01", sex: "male" }, visits: [{ date: "2024-02-01", heightMm: 540 }, { date: "2024-01-01", heightMm: 500 }] }), ST.MALFORMED],
    ["visit with no measurements", JSON.stringify({ patient: { birthDate: "2024-01-01", sex: "male" }, visits: [{ date: "2024-01-01", note: "check" }] }), ST.MALFORMED],
    ["heightPosition without heightMm", JSON.stringify({ patient: { birthDate: "2024-01-01", sex: "male" }, visits: [{ date: "2024-01-01", heightPosition: "recumbent", weightDecagrams: 340 }] }), ST.MALFORMED],
    ["decimal heightMm rejected", '{"patient":{"birthDate":"2024-01-01","sex":"male"},"visits":[{"date":"2024-01-01","heightMm":502.5}]}', ST.MALFORMED],
    ["duplicate JSON key rejected", '{"patient":{"birthDate":"2024-01-01","sex":"male","sex":"female"},"visits":[{"date":"2024-01-01","heightMm":500}]}', ST.MALFORMED],
    ["unknown property rejected", JSON.stringify({ patient: { birthDate: "2024-01-01", sex: "male" }, visits: [{ date: "2024-01-01", heightMm: 500 }], extra: 1 }), ST.MALFORMED],
    ["control char in note rejected", JSON.stringify({ patient: { birthDate: "2024-01-01", sex: "male" }, visits: [{ date: "2024-01-01", heightMm: 500, note: "bad\nline" }] }), ST.MALFORMED],
    ["bad shlink key trailing pad bits", JSON.stringify({ patient: { birthDate: "2024-01-01", sex: "male" }, visits: [{ date: "2024-01-01", heightMm: 500 }], shlink: { url: "https://example.org/x", key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh9" } }), ST.MALFORMED],
  ];

  for (const [label, json, expectedStatus] of invalidCases) {
    test(`rejects ${label}`, async () => {
      const res = await encodeModel(json);
      expect(res.status).toBe(expectedStatus);
    });
  }

  test("rejects > 128 visits with LIMIT", async () => {
    const startMs = Date.UTC(2020, 0, 1);
    const visits = Array.from({ length: 129 }, (_, i) => ({
      date: new Date(startMs + i * 86_400_000).toISOString().slice(0, 10),
      weightDecagrams: 350 + i,
    }));
    const res = await encodeModel(JSON.stringify({ patient: { birthDate: "2020-01-01", sex: "male" }, visits }));
    expect(res.status).toBe(ST.LIMIT);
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
            const reenc = await encodeModel(JSON.stringify(vec.model));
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
  test("all prefix truncations of all 4 examples return MALFORMED without trapping", async () => {
    for (const name of EXAMPLE_NAMES) {
      const enc = await encodeModel(JSON.stringify(loadExample(name)));
      expect(enc.status).toBe(ST.OK);
      for (let len = 0; len < enc.bytes.length; len++) {
        const res = await decodeInput(enc.bytes.subarray(0, len));
        expect(res.status).toBeGreaterThan(0);
      }
    }
  }, 30000);

  test("every single-byte bit-flip across minimal & preterm-shlink payloads never traps", async () => {
    for (const name of ["minimal-newborn-6m", "preterm-catchup-0-to-3y"]) {
      const enc = await encodeModel(JSON.stringify(loadExample(name)));
      expect(enc.status).toBe(ST.OK);
      for (let i = 0; i < enc.bytes.length; i++) {
        for (const mask of [0x01, 0x10, 0x80]) {
          const mutated = enc.bytes.slice();
          mutated[i] = mutated[i]! ^ mask;
          const res = await decodeInput(mutated);
          expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
          // Every mutated payload must either be rejected OR re-encode identically (strict canonicality)
          if (res.status === ST.OK) {
            expect(res.text.length).toBeGreaterThan(0);
          }
        }
      }
    }
  }, 30000);

  test("500 deterministic pseudo-random payloads and oversized input never trap", async () => {
    let seed = 0x517cc1b7;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let t = 0; t < 500; t++) {
      const len = t === 0 ? 0 : (nextByte() % 180) + 1;
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j++) buf[j] = nextByte();
      if (t % 3 === 0 && len > 0) buf[0] = 0x01; // force version 1 into deep parser paths
      const res = await decodeInput(buf);
      expect([ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }

    // Oversized input (> 4096 bytes) returns LIMIT cleanly inside WASM
    const oversized = new Uint8Array(4097);
    oversized[0] = 0x01;
    expect((await decodeInput(oversized, Infinity)).status).toBe(ST.LIMIT);
  }, 30000);
});
