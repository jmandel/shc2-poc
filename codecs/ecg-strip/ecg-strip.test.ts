import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { pack, parse } from "../../src/card.ts";
import { callCodecExport, CodecError, encodeCodec, hex, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { bytesToDigits, digitsToBytes, toQr, toViewerQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../web/site/shared/terms.ts";
import type {
  EcgStripBundleCard,
  EcgStripCardContents,
  Shc2EcgStripDerivedLeadObservation,
  Shc2EcgStripLeadObservation,
} from "./model.d.ts";
import {
  buildEcgStripCard,
  CODEC_DERIVED_TAG,
  DERIVED_LIMB_LEADS,
  deriveLimbLeadSamples,
  LEAD_MDC,
  LEAD_NAMES,
  periodMsFromSampleRate,
  sampleRateFromPeriodMs,
  SHC2_ECG_PROFILES,
  validateEcgStripCard,
  type LeadName,
} from "./test-helpers.ts";
import { BUDGET_STEPS } from "./budget.ts";

const WASM_BYTES = new Uint8Array(await Bun.file(new URL("./ecg-strip.wasm", import.meta.url)).arrayBuffer());
const WASM_MOD = await WebAssembly.compile(WASM_BYTES);
const WASM_SHA256 = await sha256(WASM_BYTES);
const WASM_SHA256_HEX = hex(WASM_SHA256);

const enc = new TextEncoder();

const callWasm = (fn: "shc_encode" | "shc_decode", input: Uint8Array | string, maxInputBytes?: number) =>
  callCodecExport(WASM_MOD, fn, input, maxInputBytes !== undefined ? { maxInputBytes } : undefined);

const encodeCard = async (card: EcgStripCardContents): Promise<Uint8Array> => (await encodeCodec(WASM_MOD, card)).bytes;

const EXAMPLE_IDS = [
  "nsr",
  "afib",
  "bigeminy",
  "lbbb",
  "paced",
  "vtach",
  "av-block",
  "stemi",
] as const;

async function loadExample(id: string): Promise<EcgStripBundleCard> {
  return JSON.parse(await Bun.file(new URL(`./examples/${id}.json`, import.meta.url)).text()) as EcgStripBundleCard;
}

describe("ecg-strip WASM static audit (CODEC-ABI v0.2)", () => {
  test("passes auditWasm with 0 violations, 0 imports, strict v0.2 exports", () => {
    const audit = auditWasm(WASM_BYTES);
    expect(audit.violations).toEqual([]);
    expect(WebAssembly.Module.imports(WASM_MOD)).toEqual([]);
    expect(WASM_BYTES.length).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(
      WebAssembly.Module.exports(WASM_MOD)
        .map((e) => e.name)
        .sort(),
    ).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
  });

  test("shc_info() returns exact CODEC-ABI v0.2 metadata from static .rodata", async () => {
    const info = await readCodecInfo(WASM_MOD);
    expect(info).toEqual({
      abi: "0.2",
      name: "ecg-strip",
      version: "3.0.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: false,
      preserveOriginalIds: true,
      profileHints: [
        "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-bundle",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-lead-observation",
        "https://lab.smarthealth.cards/StructureDefinition/shc2-ecg-strip-derived-lead-observation",
      ],
      hasEncode: true,
    });
  });

  test("shc_alloc(0) returns a valid non-zero pointer", async () => {
    const inst = new WebAssembly.Instance(WASM_MOD, {});
    const ex = inst.exports as { shc_alloc: (len: number) => number; shc_decode: (ptr: number, len: number) => number };
    const ptr = ex.shc_alloc(0) >>> 0;
    expect(ptr).toBeGreaterThan(0);
    const res = await callWasm("shc_decode", new Uint8Array(0));
    expect(res.status).toBe(1);
  });
});

describe("8 real open-access PhysioNet ECG rhythm strips (Full FHIR Lockdown lossless round-trip)", () => {
  const rows: string[] = [];

  for (const id of EXAMPLE_IDS) {
    test(`${id}: bit-exact lossless round-trip + idempotence through SHA-256 card + QR numeric transport`, async () => {
      const card = await loadExample(id);
      expect(validateEcgStripCard(card)).toEqual([]);

      // 1. Encode closed FHIR card contents -> codec bytes
      const codecBytes = await encodeCard(card);
      expect(codecBytes.length).toBeGreaterThan(0);
      expect(codecBytes.length).toBeLessThanOrEqual(4096);

      // 2. Pack content-addressed SHA-256 card (0x00 || sha256(wasm) || codecBytes || check2)
      const cardBytes = pack({ codec: { sha256: WASM_SHA256 }, input: codecBytes });
      expect(cardBytes[0]).toBe(0x00);
      expect(cardBytes.length).toBe(33 + codecBytes.length + 2);

      // 3. Round-trip through QR numeric digits and verify single-QR fit
      const digits = bytesToDigits(cardBytes);
      const fromDigits = digitsToBytes(digits);
      expect(fromDigits).toEqual(cardBytes);

      const qrBare = toQr(cardBytes, { ecLevel: "L", maxVersion: 40 });
      const qrViewer = toViewerQr(cardBytes, { ecLevel: "L", maxVersion: 40 });
      expect(qrBare.version).toBeLessThanOrEqual(40);
      expect(qrViewer.version).toBeLessThanOrEqual(40);

      // 4. Parse card envelope and verify SHA-256 hash matches ecg-strip.wasm
      const parsed = parse(fromDigits);
      expect("sha256" in parsed.codec).toBe(true);
      if ("sha256" in parsed.codec) {
        expect(hex(parsed.codec.sha256)).toBe(WASM_SHA256_HEX);
      }

      // 5. Run codec via official host runner -> always {"bundle":...} envelope
      const run = await runCodec(WASM_MOD, parsed.input);
      expect(run.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
      const bundle = run.bundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("collection");
      expect(bundle.meta).toEqual({ profile: [SHC2_ECG_PROFILES.bundle] });

      // Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reEnc = await callWasm("shc_encode", run.text);
      expect(reEnc.status).toBe(0);
      expect(reEnc.bytes).toEqual(codecBytes);

      // Exact bundle equality with input example
      expect(bundle).toEqual(card.bundle);

      const leadObs = bundle.entry[2].resource as Shc2EcgStripLeadObservation;
      const dev = bundle.entry[1].resource;
      const samples = leadObs.valueSampledData.data.split(" ").map(Number);
      const fs = sampleRateFromPeriodMs(leadObs.valueSampledData.period)!;
      const leadLabel = (leadObs.code.text ?? "").replace(/^ECG Lead /, "");

      // 6. Benchmark stats
      const fhirBytes = run.outputBytes;
      const deflateBytes = deflateRawSync(enc.encode(JSON.stringify(bundle)), { level: 9 }).length;
      const ratioFhir = (fhirBytes / cardBytes.length).toFixed(2);
      const ratioDefl = (deflateBytes / cardBytes.length).toFixed(2);
      const bpp = ((codecBytes.length * 8) / samples.length).toFixed(2);
      rows.push(
        `| ${id.padEnd(8)} | ${(dev.version?.[0]?.value ?? "").padEnd(11)} | ${leadLabel.padEnd(5)} | ${String(fs).padStart(3)}Hz | ${String(samples.length).padStart(4)} | ${String(fhirBytes).padStart(5)} | ${String(deflateBytes).padStart(4)} | ${String(codecBytes.length).padStart(4)} (${bpp} b/s) | ${String(cardBytes.length).padStart(4)} | V${String(qrBare.version).padStart(2)}-L / V${String(qrViewer.version).padStart(2)}-L | ${ratioFhir.padStart(5)}x | ${ratioDefl.padStart(4)}x | ${run.milliseconds.toFixed(1)}ms |`,
      );
    });
  }

  test("print benchmark summary table", () => {
    console.log(`\necg-strip.wasm: ${WASM_BYTES.length} bytes | sha256: ${WASM_SHA256_HEX}`);
    console.log("| Strip    | PhysioNet   | Lead  | Fs    | Smps | FHIR  | DEFL | Codec (bits/s)   | Card | QR (bare / view) | vsFHIR | vsDF  | Dec   |");
    console.log("|----------|-------------|-------|-------|------|-------|------|------------------|------|------------------|--------|-------|-------|");
    for (const r of rows) console.log(r);
    expect(rows.length).toBe(8);
  });
});

describe("multi-lead, edge cases, and metadata formatting", () => {
  test("multi-lead 2-channel simultaneous ECG round-trip (V4 + MLIII)", async () => {
    const stemi = await loadExample("stemi");
    const stemiObs = stemi.bundle.entry[2]!.resource as Shc2EcgStripLeadObservation;
    const samplesA = stemiObs.valueSampledData.data.split(" ").map(Number).slice(0, 1000);
    const samplesB = samplesA.map((v, i) => Math.max(-32768, Math.min(32767, Math.round(v * 2 - 400 + (i % 125 === 0 ? 500 : 0)))));
    const twoLead = buildEcgStripCard({
      patient: { family: "Conti", given: ["Marco"], birthDate: "1964-08-22" },
      source: { name: "PhysioNet European ST-T DB", version: "edb/e0103" },
      recordedAt: stemiObs.effectiveDateTime,
      sampleRateHz: 250,
      microvoltsPerUnit: 5,
      leads: [
        { lead: "V4", samples: samplesA },
        { lead: "MLIII", samples: samplesB },
      ],
    });
    const encoded = await encodeCard(twoLead);
    const run = await runCodec(WASM_MOD, encoded);
    expect(run.bundle.entry.length).toBe(4);
    expect(run.bundle.entry[2].resource.valueSampledData.data.split(" ").map(Number)).toEqual(samplesA);
    expect(run.bundle.entry[3].resource.valueSampledData.data.split(" ").map(Number)).toEqual(samplesB);
    expect((await callWasm("shc_encode", run.text)).bytes).toEqual(encoded);
  });

  test("12-lead ECG strip covers all 12 standard leads losslessly", async () => {
    const std12 = LEAD_NAMES.slice(0, 12);
    const leadSamples = std12.map((_, idx) =>
      Array.from({ length: 120 }, (__, i) => Math.round(Math.sin((i + idx * 7) / 8) * (100 + idx * 20))),
    );
    const card = buildEcgStripCard({
      recordedAt: "2026-05-01T12:00:00Z",
      sampleRateHz: 500,
      microvoltsPerUnit: 1,
      leads: std12.map((lead, idx) => ({ lead, samples: leadSamples[idx]! })),
    });
    const encoded = await encodeCard(card);
    const run = await runCodec(WASM_MOD, encoded);
    expect(run.bundle.entry.length).toBe(1 + 12);
    for (let k = 0; k < 12; k++) {
      const obs = run.bundle.entry[1 + k].resource;
      expect(obs.code.coding[0].code).toBe(LEAD_MDC[std12[k]!].code);
      expect(obs.valueSampledData.period).toBe(2);
      expect(obs.valueSampledData.factor).toBe(0.001);
      expect(obs.valueSampledData.data.split(" ").map(Number)).toEqual(leadSamples[k]);
    }
    expect((await callWasm("shc_encode", run.text)).bytes).toEqual(encoded);
  });

  test("minimal anonymous strip + non-UTC timestamp + i16 extremes + single-sample + UTF-8", async () => {
    const extremeSamples = [-32768, 32767, -32768, 0, 1, -1, 32767, -32768, 0, 0, 0];
    const extremes = buildEcgStripCard({
      patient: { family: "Álvarez-Łódź", given: ["José", "María"], birthDate: "1840-02-29" },
      source: { name: "CardioBox \"Pro\" \\ v2" },
      recordedAt: "2026-04-12T10:00:00.250-05:00",
      sampleRateHz: 400,
      microvoltsPerUnit: 25,
      interpretation: {
        system: "http://loinc.org",
        code: "8601-7",
        display: "EKG impression",
        text: "Extreme dynamic range test\nline2",
      },
      note: "Exact i16 extremes: -32768..32767",
      leads: [{ lead: "II", samples: extremeSamples }],
    });
    const enc1 = await encodeCard(extremes);
    const run1 = await runCodec(WASM_MOD, enc1);
    const b1 = run1.bundle;
    expect(b1.entry[0].resource.name[0].family).toBe("Álvarez-Łódź");
    expect(b1.entry[0].resource.birthDate).toBe("1840-02-29");
    expect(b1.entry[1].resource.deviceName[0].name).toBe("CardioBox \"Pro\" \\ v2");
    expect(b1.entry[1].resource.version).toBeUndefined();
    const obs1 = b1.entry[2].resource;
    expect(obs1.effectiveDateTime).toBe("2026-04-12T10:00:00.250-05:00");
    expect(obs1.valueSampledData.period).toBe(2.5);
    expect(obs1.valueSampledData.factor).toBe(0.025);
    expect(obs1.valueSampledData.data.split(" ").map(Number)).toEqual(extremeSamples);
    expect((await callWasm("shc_encode", run1.text)).bytes).toEqual(enc1);

    // Anonymous single-sample strip
    const minimal = buildEcgStripCard({
      recordedAt: "2026-04-12",
      sampleRateHz: 250,
      microvoltsPerUnit: 1000,
      leads: [{ lead: "I", samples: [42] }],
    });
    const enc2 = await encodeCard(minimal);
    const run2 = await runCodec(WASM_MOD, enc2);
    const b2 = run2.bundle;
    expect(b2.entry[0].resource).toEqual({
      resourceType: "Patient",
      id: "0",
      meta: { profile: [SHC2_ECG_PROFILES.patient] },
    });
    expect(b2.entry[1].resource.valueSampledData.period).toBe(4);
    expect(b2.entry[1].resource.valueSampledData.factor).toBe(1);
    expect(b2.entry[1].resource.valueSampledData.data).toBe("42");
    expect((await callWasm("shc_encode", run2.text)).bytes).toEqual(enc2);
  });

  test("custom Lead CodeableConcept escapes (coded V3R/V4R/V7 + text-only Frank X / wearable) round-trip losslessly", async () => {
    const customLeads = [
      { lead: "II" as const, samples: [0, 5, 18, 90, -25, 4, 1, 0] },
      {
        lead: {
          coding: [{ system: "urn:iso:std:iso:11073:10101", code: "131340", display: "MDC_ECG_ELEC_POTL_V4R" }],
          text: "Right-sided precordial V4R",
        },
        samples: [1, 4, 12, 60, -18, 3, 2, 1],
      },
      {
        lead: {
          coding: [{ system: "urn:iso:std:iso:11073:10101", code: "131341", display: "MDC_ECG_ELEC_POTL_V5R" }],
          text: "Right-sided precordial V5R",
        },
        samples: [-1, 3, 15, 72, -22, 5, 0, -1],
      },
      {
        lead: {
          coding: [{ system: "urn:iso:std:iso:11073:10101", code: "131346", display: "MDC_ECG_ELEC_POTL_V7" }],
        },
        samples: [2, 6, 14, 55, -16, 4, 2, 2],
      },
      {
        lead: { text: "Frank orthogonal lead X" },
        samples: [0, -2, -8, -40, 15, -3, 0, 0],
      },
      {
        lead: { text: "Wearable single-lead wrist-to-finger ECG" },
        samples: [3, 8, 22, 110, -35, 6, 2, 1],
      },
    ];
    const customCard = buildEcgStripCard({
      patient: { family: "Ndiaye", given: ["Amina"] },
      recordedAt: "2026-06-15T14:22:00Z",
      sampleRateHz: 500,
      microvoltsPerUnit: 5,
      leads: customLeads,
    });
    const wire = await encodeCard(customCard);
    const run = await runCodec(WASM_MOD, wire);
    expect(run.shlink).toBeUndefined();
    expect(run.bundle.entry.length).toBe(1 + 6);
    expect(run.bundle.entry[1].resource.code).toEqual({
      coding: [{ system: "urn:iso:std:iso:11073:10101", code: "131330", display: "MDC_ECG_ELEC_POTL_II" }],
      text: "ECG Lead II",
    });
    expect(run.bundle.entry[2].resource.code).toEqual(customLeads[1]!.lead);
    expect(run.bundle.entry[3].resource.code).toEqual(customLeads[2]!.lead);
    expect(run.bundle.entry[4].resource.code).toEqual(customLeads[3]!.lead);
    expect(run.bundle.entry[5].resource.code).toEqual({ text: "Frank orthogonal lead X" });
    expect(run.bundle.entry[6].resource.code).toEqual({ text: "Wearable single-lead wrist-to-finger ECG" });
    for (let k = 0; k < customLeads.length; k++) {
      const got = (run.bundle.entry[1 + k].resource.valueSampledData.data as string).split(" ").map(Number);
      expect(got).toEqual(customLeads[k]!.samples);
    }
    expect((await callWasm("shc_encode", run.text)).bytes).toEqual(wire);
  });

  test("universal embedded shlink: { bundle, shlink } and { shlink }-only round-trip bit-for-bit", async () => {
    const shlKey = "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA";
    const nsr = await loadExample("nsr");

    // 1. Clinical + full shlink -> { bundle, shlink }
    const withShlink: EcgStripBundleCard = {
      bundle: nsr.bundle,
      shlink: {
        url: "https://cardiology.example.org/shl/holter-nsr-2026",
        key: shlKey,
        exp: 1802000000,
        flag: "LP",
        label: "Full 24h Holter ECG PDF & 12-lead archive",
      },
    };
    const wireHybrid = await encodeCard(withShlink);
    expect(wireHybrid[0]! & 0x80).toBe(0x80);
    const runHybrid = await runCodec(WASM_MOD, wireHybrid);
    expect(runHybrid.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
    expect(runHybrid.bundle.entry.length).toBe(3);
    expect(runHybrid.shlink).toEqual({
      url: "https://cardiology.example.org/shl/holter-nsr-2026",
      key: shlKey,
      exp: 1802000000,
      flag: "LP",
      label: "Full 24h Holter ECG PDF & 12-lead archive",
    });
    expect((await callWasm("shc_encode", runHybrid.text)).bytes).toEqual(wireHybrid);

    // 2. { shlink }-only -> { shlink } (no bundle)
    const shlinkOnly: EcgStripCardContents = {
      shlink: {
        url: "https://cardiology.example.org/shl/ecg-only",
        key: shlKey,
        flag: "L",
        label: "12-Lead Diagnostic ECG PDF",
        v: 1,
      },
    };
    expect(validateEcgStripCard(shlinkOnly)).toEqual([]);
    const wireOnly = await encodeCard(shlinkOnly);
    expect(wireOnly[0]).toBe(0x80);
    const runOnly = await runCodec(WASM_MOD, wireOnly);
    expect(runOnly.text.startsWith('{"shlink":')).toBe(true);
    expect(runOnly.bundle).toBeUndefined();
    expect(runOnly.shlink).toEqual({
      url: "https://cardiology.example.org/shl/ecg-only",
      key: shlKey,
      flag: "L",
      label: "12-Lead Diagnostic ECG PDF",
    });
    expect((await callWasm("shc_encode", runOnly.text)).bytes).toEqual(wireOnly);

    // 3. { shlink }-only minimal non-https + custom flag + v: null
    const shlinkMinimal: EcgStripCardContents = {
      shlink: {
        url: "http://localhost:8080/shl/test",
        key: shlKey,
        flag: "LPX",
        v: null,
      },
    };
    const wireMin = await encodeCard(shlinkMinimal);
    const runMin = await runCodec(WASM_MOD, wireMin);
    expect(runMin.bundle).toBeUndefined();
    expect(runMin.shlink).toEqual({
      url: "http://localhost:8080/shl/test",
      key: shlKey,
      flag: "LPX",
    });
    expect((await callWasm("shc_encode", runMin.text)).bytes).toEqual(wireMin);
  });
});

describe("6-lead wearable limb ECG (codec-derived Einthoven/Goldberger verification & round-trip)", () => {
  test("wearable-6lead-limb.json: fits <= V25-L with bit-exact I/II + verified codec-derived III/aVR/aVL/aVF", async () => {
    const card = JSON.parse(
      await Bun.file(new URL("./examples/wearable-6lead-limb.json", import.meta.url)).text(),
    ) as EcgStripBundleCard;
    expect(card.bundle.entry.length).toBe(8);
    expect(validateEcgStripCard(card)).toEqual([]);

    const wire = await encodeCard(card);
    const packed = pack({ codec: { sha256: WASM_SHA256 }, input: wire });
    const qrBare = toQr(packed, { ecLevel: "L", maxVersion: 40 });
    const qrViewer = toViewerQr(packed, { ecLevel: "L", maxVersion: 40 });
    expect(qrBare.version).toBeLessThanOrEqual(25);
    expect(qrViewer.version).toBeLessThanOrEqual(25);

    const run = await runCodec(WASM_MOD, wire);
    const bundle = run.bundle;
    expect(bundle).toEqual(card.bundle);
    expect((await callWasm("shc_encode", run.text)).bytes).toEqual(wire);

    const sI = (bundle.entry[2].resource as Shc2EcgStripLeadObservation).valueSampledData.data.split(" ").map(Number);
    const sII = (bundle.entry[3].resource as Shc2EcgStripLeadObservation).valueSampledData.data.split(" ").map(Number);
    const expectedDerived = deriveLimbLeadSamples(sI, sII);

    const expectedLeads: { name: LeadName; samples: number[]; derived: boolean }[] = [
      { name: "I", samples: sI, derived: false },
      { name: "II", samples: sII, derived: false },
      { name: "III", samples: expectedDerived.III, derived: true },
      { name: "aVR", samples: expectedDerived.aVR, derived: true },
      { name: "aVL", samples: expectedDerived.aVL, derived: true },
      { name: "aVF", samples: expectedDerived.aVF, derived: true },
    ];

    for (let k = 0; k < expectedLeads.length; k++) {
      const exp = expectedLeads[k]!;
      const obs = bundle.entry[2 + k].resource;
      expect(obs.code.coding[0]).toEqual({
        system: "urn:iso:std:iso:11073:10101",
        code: LEAD_MDC[exp.name].code,
        display: LEAD_MDC[exp.name].display,
      });
      expect(obs.valueSampledData.data.split(" ").map(Number)).toEqual(exp.samples);
      if (exp.derived) {
        expect(obs.meta).toEqual({
          profile: [SHC2_ECG_PROFILES.derivedLeadObservation],
          tag: [CODEC_DERIVED_TAG],
        });
        expect(obs.derivedFrom).toEqual([{ reference: "resource:2" }, { reference: "resource:3" }]);
      } else {
        expect(obs.meta).toEqual({ profile: [SHC2_ECG_PROFILES.leadObservation] });
        expect(obs.derivedFrom).toBeUndefined();
      }
    }

    // Clinical sanity: frontal axis ~+45 deg -> I, II, III, aVL, aVF positive peaks; aVR inverted
    expect(Math.max(...expectedDerived.III)).toBeGreaterThan(20);
    expect(Math.min(...expectedDerived.aVR)).toBeLessThan(-90);
    expect(Math.max(...expectedDerived.aVL)).toBeGreaterThan(20);
    expect(Math.max(...expectedDerived.aVF)).toBeGreaterThan(60);

    // BUDGET_STEPS keep codec-derived limb leads synchronized, are idempotent, and re-encode cleanly
    let cur: EcgStripCardContents = card;
    for (const step of BUDGET_STEPS) {
      const r1 = step.apply(cur);
      const r2 = step.apply(r1.model);
      expect(r2.changed).toBe(false);
      expect(r2.model).toEqual(r1.model);
      const stepWire = await encodeCard(r1.model);
      const stepRun = await runCodec(WASM_MOD, stepWire);
      expect(stepRun.bundle.entry.length).toBe(8);
      cur = r1.model;
    }
  }, 180_000);

  test("exact integer Einthoven/Goldberger rounding (truncating toward zero) & i16 extremes + shlink", async () => {
    const leadI = [0, 1, -1, 3, -3, 10, -10, -32768, 32767, -32768, 32767];
    const leadII = [0, 0, 0, 2, -2, 3, -3, 32767, -32768, -32768, 32767];
    const card = buildEcgStripCard({
      recordedAt: "2026-04-14T10:00:00Z",
      sampleRateHz: 250,
      microvoltsPerUnit: 10,
      deriveLimbLeads: true,
      leads: [
        { lead: "I", samples: leadI },
        { lead: "II", samples: leadII },
      ],
      shlink: {
        url: "https://cardiology.example.org/shl/6lead-full",
        key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
        flag: "L",
      },
    });
    const wire = await encodeCard(card);
    const run = await runCodec(WASM_MOD, wire);
    expect(run.shlink?.url).toBe("https://cardiology.example.org/shl/6lead-full");
    expect(run.bundle.entry.length).toBe(7); // Patient (0) + 6 Observations (1..6)
    expect((await callWasm("shc_encode", run.text)).bytes).toEqual(wire);

    const exp = deriveLimbLeadSamples(leadI, leadII);
    expect(exp.III[7]).toBe(65535);
    expect(exp.III[8]).toBe(-65535);
    expect(exp.aVR[3]).toBe(-2);
    expect(exp.aVR[4]).toBe(2);
    expect(exp.aVL[5]).toBe(8);
    expect(exp.aVL[6]).toBe(-8);
    expect(exp.aVF[5]).toBe(-2);
    expect(exp.aVF[1]).toBe(0);

    for (let d = 0; d < DERIVED_LIMB_LEADS.length; d++) {
      const name = DERIVED_LIMB_LEADS[d]!;
      const obs = run.bundle.entry[3 + d].resource as Shc2EcgStripDerivedLeadObservation;
      expect(obs.meta.tag).toEqual([CODEC_DERIVED_TAG]);
      expect(obs.derivedFrom).toEqual([{ reference: "resource:1" }, { reference: "resource:2" }]);
      expect(obs.valueSampledData.data.split(" ").map(Number)).toEqual(exp[name]);
    }
  });

  test("strict refusal of tampered derived waveforms, invalid derived combos, and invalid wire flags", async () => {
    const valid6 = buildEcgStripCard({
      recordedAt: "2026-04-14T10:00:00Z",
      sampleRateHz: 250,
      microvoltsPerUnit: 10,
      deriveLimbLeads: true,
      leads: [
        { lead: "I", samples: [0, 5, 10, -4] },
        { lead: "II", samples: [0, 8, 15, -6] },
      ],
    });
    const valid2 = buildEcgStripCard({
      recordedAt: "2026-04-14T10:00:00Z",
      sampleRateHz: 250,
      microvoltsPerUnit: 10,
      leads: [
        { lead: "I", samples: [0, 5, 10, -4] },
        { lead: "II", samples: [0, 8, 15, -6] },
      ],
    });

    // 2-lead non-derived vs 6-lead derived produce distinct wire payloads and both round-trip bit-for-bit
    const wire2 = await encodeCard(valid2);
    const wire6 = await encodeCard(valid6);
    expect(wire2).not.toEqual(wire6);
    expect((await callWasm("shc_encode", (await runCodec(WASM_MOD, wire2)).text)).bytes).toEqual(wire2);
    expect((await callWasm("shc_encode", (await runCodec(WASM_MOD, wire6)).text)).bytes).toEqual(wire6);

    // Tamper each of the 4 derived leads (III, aVR, aVL, aVF) by +1 on a single sample -> MALFORMED (1)
    for (let d = 0; d < 4; d++) {
      const mut = structuredClone(valid6);
      const obs = mut.bundle.entry[3 + d]!.resource as Shc2EcgStripDerivedLeadObservation;
      const arr = obs.valueSampledData.data.split(" ").map(Number);
      arr[2] = arr[2]! + 1;
      obs.valueSampledData.data = arr.join(" ");
      expect((await callWasm("shc_encode", JSON.stringify(mut))).status).toBe(1);
    }

    // Wrong derivedFrom pointing to [I, I] instead of [I, II] -> MALFORMED
    const badDf = structuredClone(valid6);
    (badDf.bundle.entry[3]!.resource as Shc2EcgStripDerivedLeadObservation).derivedFrom = [
      { reference: "resource:1" },
      { reference: "resource:1" },
    ];
    expect((await callWasm("shc_encode", JSON.stringify(badDf))).status).toBe(1);

    // Direct leads swapped to [II, I] with derived leads -> MALFORMED
    const swappedDirect = structuredClone(valid6);
    const tmp = swappedDirect.bundle.entry[1]!;
    swappedDirect.bundle.entry[1] = swappedDirect.bundle.entry[2]!;
    swappedDirect.bundle.entry[2] = tmp;
    expect((await callWasm("shc_encode", JSON.stringify(swappedDirect))).status).toBe(1);

    // Missing 1 of 4 derived leads -> MALFORMED
    const partialDerived = structuredClone(valid6);
    partialDerived.bundle.entry.pop();
    expect((await callWasm("shc_encode", JSON.stringify(partialDerived))).status).toBe(1);

    // Non-derived [II, I] round-trips cleanly without deriving limb leads
    const flippedOrderCard = buildEcgStripCard({
      recordedAt: "2026-04-14T10:00:00Z",
      sampleRateHz: 250,
      microvoltsPerUnit: 10,
      leads: [
        { lead: "II", samples: [0, 8, 15, -6] },
        { lead: "I", samples: [0, 5, 10, -4] },
      ],
    });
    const flippedWire = await encodeCard(flippedOrderCard);
    const flippedRun = await runCodec(WASM_MOD, flippedWire);
    expect(flippedRun.bundle.entry.length).toBe(3);
    expect((await callWasm("shc_encode", flippedRun.text)).bytes).toEqual(flippedWire);
  }, 180_000);

  test("v3 Cohort-4 ECG size targets: wearable-6lead-limb <= 1,100 B, stemi <= 1,380 B, nsr/afib <= 1,860 B", async () => {
    const w6 = await encodeCard(await loadExample("wearable-6lead-limb"));
    const stemi = await encodeCard(await loadExample("stemi"));
    const nsr = await encodeCard(await loadExample("nsr"));
    const afib = await encodeCard(await loadExample("afib"));
    expect(w6.length).toBeLessThanOrEqual(1100);
    expect(stemi.length).toBeLessThanOrEqual(1380);
    expect(nsr.length).toBeLessThanOrEqual(1860);
    expect(afib.length).toBeLessThanOrEqual(1860);
  }, 180_000);

  test("v3 open-world 12-lead ECG (NO shc2-ecg-strip-bundle profile) round-trips 100% losslessly with EinthovenLeadHook", async () => {
    const w6 = await loadExample("wearable-6lead-limb");
    const sI = (w6.bundle.entry[2]!.resource as Shc2EcgStripLeadObservation).valueSampledData.data
      .split(" ")
      .map(Number)
      .slice(0, 500);
    const sII = (w6.bundle.entry[3]!.resource as Shc2EcgStripLeadObservation).valueSampledData.data
      .split(" ")
      .map(Number)
      .slice(0, 500);
    const derived = deriveLimbLeadSamples(sI, sII);
    // Add +/-1 ADC quantization noise to real measured III, aVR, aVL, aVF (NOT codec-derived!)
    const jitter = (arr: number[], phase: number) =>
      arr.map((v, i) => v + (i % 7 === phase ? 1 : i % 11 === phase ? -1 : 0));
    const leadData: Array<[LeadName, number[]]> = [
      ["I", sI],
      ["II", sII],
      ["III", jitter(derived.III, 1)],
      ["aVR", jitter(derived.aVR, 2)],
      ["aVL", jitter(derived.aVL, 3)],
      ["aVF", jitter(derived.aVF, 4)],
      ["V1", sI.map((v, i) => Math.round(-v * 0.6 + (i % 5) - 2))],
      ["V2", sI.map((v, i) => Math.round(-v * 0.3 + sII[i]! * 0.2))],
      ["V3", sII.map((v, i) => Math.round(v * 0.5 + sI[i]! * 0.3))],
      ["V4", sII.map((v) => Math.round(v * 0.9))],
      ["V5", sII.map((v) => Math.round(v * 0.8))],
      ["V6", sII.map((v) => Math.round(v * 0.65))],
    ];

    const openWorld12Lead = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "Patient/ecg-pat-12",
          resource: {
            resourceType: "Patient",
            id: "ecg-pat-12",
            name: [{ family: "Tanaka", given: ["Kenji"] }],
            telecom: [{ system: "phone", value: "555-0199" }],
          },
        },
        ...leadData.map(([name, samples], idx) => ({
          fullUrl: `Observation/lead-${idx}`,
          resource: {
            resourceType: "Observation",
            id: `lead-${idx}`,
            status: "final",
            code: {
              coding: [
                {
                  system: "urn:iso:std:iso:11073:10101",
                  code: LEAD_MDC[name].code,
                  display: LEAD_MDC[name].display,
                },
              ],
              text: `ECG Lead ${name}`,
            },
            subject: { reference: "Patient/ecg-pat-12" },
            effectiveDateTime: "2026-06-01T09:30:00Z",
            valueSampledData: {
              origin: { value: 0, unit: "mV", system: "http://unitsofmeasure.org", code: "mV" },
              period: 4,
              factor: 0.005,
              dimensions: 1,
              data: samples.join(" "),
            },
          },
        })),
        {
          fullUrl: "Condition/chest-pain",
          resource: {
            resourceType: "Condition",
            id: "chest-pain",
            subject: { reference: "Patient/ecg-pat-12" },
            code: { text: "Atypical chest pain" },
          },
        },
      ],
    };

    const enc = await callWasm("shc_encode", JSON.stringify({ bundle: openWorld12Lead }), Infinity);
    expect(enc.status, enc.text).toBe(0);
    const dec = await callWasm("shc_decode", enc.bytes, Infinity);
    expect(dec.status, dec.text).toBe(0);
    const decoded = JSON.parse(dec.text) as { bundle: typeof openWorld12Lead };

    // 100% lossless zero-coercion preservation of all 12 leads, telecom, and Condition!
    expect(decoded.bundle).toEqual(openWorld12Lead);
    // Bit-for-bit idempotent re-encode
    const reenc = await callWasm("shc_encode", dec.text, Infinity);
    expect(reenc.status).toBe(0);
    expect(reenc.bytes).toEqual(enc.bytes);
  }, 180_000);
});

describe("FHIR-native BUDGET_STEPS invariants (anti-aliasing, DC, odd-rate guard)", () => {
  test("500 Hz -> 250 Hz -> 125 Hz, Nyquist attenuation, DC preservation, and 333 Hz guard", async () => {
    const base = buildEcgStripCard({
      recordedAt: "2026-04-12T08:15:00Z",
      sampleRateHz: 500,
      microvoltsPerUnit: 5,
      note: "Test strip note",
      leads: [{ lead: "MLII", samples: Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 100 : -100)) }],
    });
    const ds250 = BUDGET_STEPS.find((s) => s.id === "downsample-to-250hz")!.apply(base);
    expect(ds250.changed).toBe(true);
    const obs250 = (ds250.model as EcgStripBundleCard).bundle.entry[1]!.resource as Shc2EcgStripLeadObservation;
    expect(obs250.valueSampledData.period).toBe(periodMsFromSampleRate(250));
    const nyqOut = obs250.valueSampledData.data.split(" ").map(Number);
    expect(nyqOut.slice(1, -1)).toEqual(Array(nyqOut.length - 2).fill(0));

    const ds125 = BUDGET_STEPS.find((s) => s.id === "downsample-half-rate")!.apply(ds250.model);
    expect(ds125.changed).toBe(true);
    const obs125 = (ds125.model as EcgStripBundleCard).bundle.entry[1]!.resource as Shc2EcgStripLeadObservation;
    expect(obs125.valueSampledData.period).toBe(periodMsFromSampleRate(125));

    // DC signal preserved exactly
    const dcCard = buildEcgStripCard({
      recordedAt: "2026-04-12T08:15:00Z",
      sampleRateHz: 500,
      microvoltsPerUnit: 5,
      leads: [{ lead: "MLII", samples: Array(20).fill(42) }],
    });
    const dcOut = BUDGET_STEPS.find((s) => s.id === "downsample-to-250hz")!.apply(dcCard);
    const dcSamples = ((dcOut.model as EcgStripBundleCard).bundle.entry[1]!.resource as Shc2EcgStripLeadObservation).valueSampledData.data
      .split(" ")
      .map(Number);
    expect(dcSamples).toEqual(Array(10).fill(42));

    // Odd sample rate (333 Hz) guarded
    const oddCard = buildEcgStripCard({
      recordedAt: "2026-04-12T08:15:00Z",
      sampleRateHz: 333,
      microvoltsPerUnit: 5,
      leads: [{ lead: "MLII", samples: Array(40).fill(10) }],
    });
    expect(BUDGET_STEPS.find((s) => s.id === "downsample-to-250hz")!.apply(oddCard).changed).toBe(false);
    expect(BUDGET_STEPS.find((s) => s.id === "downsample-half-rate")!.apply(oddCard).changed).toBe(false);
  });
});

describe("v3 wire framing, strict closed FHIR refusal, and fuzz resilience (0 WASM traps)", () => {
  test("rejects malformed/unsupported v3 wire headers and trailing garbage cleanly", async () => {
    const nsr = await loadExample("nsr");
    const valid = await encodeCard(nsr);

    // 1. Trailing byte -> MALFORMED
    const withTrail = new Uint8Array(valid.length + 1);
    withTrail.set(valid);
    withTrail[valid.length] = 0x55;
    expect((await callWasm("shc_decode", withTrail)).status).toBe(1);

    // 2. Reserved entropy bits (0x0c) -> UNSUPPORTED (2)
    const badEnt = valid.slice();
    badEnt[0] = (badEnt[0]! & ~0x0c) | 0x0c;
    expect((await callWasm("shc_decode", badEnt)).status).toBe(2);

    // 3. Unsupported R6 schema version bits (0x03) -> UNSUPPORTED (2)
    const badR6 = valid.slice();
    badR6[0] = (badR6[0]! & ~0x03) | 0x03;
    expect((await callWasm("shc_decode", badR6)).status).toBe(2);

    // 4. Schemaless with schema-only flags (has_templates) -> MALFORMED (1)
    expect((await callWasm("shc_decode", new Uint8Array([0x10, 0x00]))).status).toBe(1);

    // 5. Invalid shlink header without valid shlink body -> MALFORMED (1)
    const badShl = valid.slice();
    badShl[0] |= 0x80;
    expect((await callWasm("shc_decode", badShl)).status).toBe(1);
  });

  test("strictly refuses bare Bundle, empty {}, unknown/duplicate keys, invalid SampledData, and closed-FHIR violations", async () => {
    const base = buildEcgStripCard({
      recordedAt: "2026-04-12T08:15:00Z",
      sampleRateHz: 250,
      microvoltsPerUnit: 5,
      leads: [{ lead: "MLII", samples: [1, 2, 3] }],
    });

    const mutate = (fn: (c: any) => void): unknown => {
      const copy = structuredClone(base);
      fn(copy);
      return copy;
    };

    const badInputs: unknown[] = [
      {},
      base.bundle, // bare Bundle without { bundle } envelope
      { recordedAt: "2026-04-12T08:15:00Z", sampleRateHz: 250, microvoltsPerUnit: 5, leads: [{ lead: "MLII", samples: [1, 2, 3] }] },
      { ...base, extra: 1 },
      mutate((c) => { c.bundle.type = "document"; }),
      mutate((c) => { c.bundle.timestamp = "2026-04-12T08:15:00Z"; }),
      mutate((c) => { c.bundle.entry[0].resource.telecom = [{ system: "phone", value: "555-0100" }]; }),
      mutate((c) => { c.bundle.entry[0].resource._birthDate = { extension: [{ url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason", valueCode: "unknown" }] }; }),
      mutate((c) => { c.bundle.entry[1].resource.status = "entered-in-error"; }),
      mutate((c) => { c.bundle.entry[1].resource.contained = [{ resourceType: "Patient", id: "c0" }]; }),
      mutate((c) => { c.bundle.entry[1].resource.extension = [{ url: "https://example.org/ext", valueString: "x" }]; }),
      mutate((c) => { c.bundle.entry[1].resource.subject = { reference: "resource:999" }; }),
      mutate((c) => { c.bundle.entry[1].resource.valueSampledData.period = 2.777; }), // non-integer Hz
      mutate((c) => { c.bundle.entry[1].resource.valueSampledData.period = 0.5; }),   // > 1000 Hz
      mutate((c) => { c.bundle.entry[1].resource.valueSampledData.period = 25; }),    // < 50 Hz
      mutate((c) => { c.bundle.entry[1].resource.valueSampledData.factor = 0; }),
      mutate((c) => { c.bundle.entry[1].resource.valueSampledData.factor = 0.0005; }),
      mutate((c) => { c.bundle.entry[1].resource.valueSampledData.dimensions = 2; }),
      mutate((c) => { c.bundle.entry[1].resource.valueSampledData.origin.value = 1; }),
      mutate((c) => { c.bundle.entry[1].resource.valueSampledData.data = "1.5 2 3"; }),
      mutate((c) => { c.bundle.entry[1].resource.valueSampledData.data = "32768"; }),
      mutate((c) => { c.bundle.entry[1].resource.valueSampledData.data = "-32769"; }),
      mutate((c) => { c.bundle.entry[1].resource.valueSampledData.data = "01 2"; }),
      mutate((c) => { c.bundle.entry[1].resource.valueSampledData.data = "1  2"; }),
      mutate((c) => { c.bundle.entry[1].resource.effectiveDateTime = "not-a-date"; }),
      mutate((c) => { c.bundle.entry[1].resource.interpretation = [{ coding: [{ system: "http://snomed.info/sct" }] }]; }),
      { shlink: {} },
      { shlink: { url: "https://example.org/a", key: "too-short" } },
      { shlink: { url: "https://example.org/a", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAf" } },
      { shlink: { url: "https://example.org/a", key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA", v: 2 } },
    ];
    for (const m of badInputs) {
      const r = await callWasm("shc_encode", JSON.stringify(m));
      expect(r.status).toBe(1);
    }

    // Duplicate JSON keys rejected
    const dupJson = '{"bundle":' + JSON.stringify(base.bundle) + ',"bundle":' + JSON.stringify(base.bundle) + "}";
    expect((await callWasm("shc_encode", dupJson)).status).toBe(1);
  });

  test("truncation, bit-flips, and 500 random fuzz inputs never trap", async () => {
    const stemi = await loadExample("stemi");
    const valid = await encodeCard(stemi);
    const packedCard = pack({ codec: { sha256: WASM_SHA256 }, input: valid });

    for (let len = 0; len < packedCard.length; len++) {
      expect(() => parse(packedCard.subarray(0, len))).toThrow();
    }

    const origData = (stemi.bundle.entry[2]!.resource as Shc2EcgStripLeadObservation).valueSampledData.data;
    for (let len = 0; len < Math.min(valid.length, 250); len++) {
      const r = await callWasm("shc_decode", valid.subarray(0, len));
      expect([0, 1, 2, 3]).toContain(r.status);
      if (r.status === 0) {
        const env = JSON.parse(r.text);
        expect(env.bundle?.entry?.[2]?.resource?.valueSampledData?.data).not.toBe(origData);
      }
    }
    for (let len = Math.max(0, valid.length - 60); len < valid.length; len++) {
      const r = await callWasm("shc_decode", valid.subarray(0, len));
      expect([0, 1, 2, 3]).toContain(r.status);
      if (r.status === 0) {
        const env = JSON.parse(r.text);
        expect(env.bundle?.entry?.[2]?.resource?.valueSampledData?.data).not.toBe(origData);
      }
    }

    for (let i = 0; i < 50; i++) {
      const pos = Math.floor((i * valid.length) / 50);
      const mut = valid.slice();
      mut[pos] ^= 1 << (i % 8);
      const r = await callWasm("shc_decode", mut);
      expect([0, 1, 2, 3]).toContain(r.status);
      if (r.status === 0) {
        expect(mut).not.toEqual(valid);
      }
    }

    let seed = 0x12345678;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let t = 0; t < 250; t++) {
      const len = nextByte() % 200;
      const buf = new Uint8Array(len);
      for (let i = 0; i < len; i++) buf[i] = nextByte();
      const r = await callWasm("shc_decode", buf);
      expect([1, 2, 3]).toContain(r.status);
    }

    await expect(runCodec(WASM_MOD, new Uint8Array([0xff, 0x00]))).rejects.toBeInstanceOf(CodecError);
  }, 180_000);

  test("0 retired terms across README.md, FORMAT.md, MAPPING.md, and model.d.ts", () => {
    for (const doc of ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts"]) {
      const text = readFileSync(new URL(`./${doc}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(text)).toEqual([]);
    }
  });
});
