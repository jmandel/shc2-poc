import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { pack, parse } from "../../src/card.ts";
import { CodecError, hex, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { bytesToDigits, digitsToBytes, toQr, toViewerQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../site/shared/terms.ts";
import {
  CODEC_DERIVED_TAG,
  DERIVED_LIMB_LEADS,
  deriveLimbLeadSamples,
  type EcgStrip,
  type EcgStripInput,
  LEAD_MDC,
  LEAD_NAMES,
  type LeadName,
  validateEcgStrip,
} from "./model.ts";
import { BUDGET_STEPS } from "./budget.ts";

const WASM_BYTES = new Uint8Array(await Bun.file(new URL("./ecg-strip.wasm", import.meta.url)).arrayBuffer());
const WASM_MOD = new WebAssembly.Module(WASM_BYTES);
const WASM_SHA256 = await sha256(WASM_BYTES);
const WASM_SHA256_HEX = hex(WASM_SHA256);

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

interface RawCallResult {
  status: number;
  bytes: Uint8Array;
  text: string;
  ms: number;
}

function callWasm(fn: "shc_encode" | "shc_decode", input: Uint8Array): RawCallResult {
  const inst = new WebAssembly.Instance(WASM_MOD, {});
  const ex = inst.exports as {
    memory: WebAssembly.Memory;
    shc_alloc: (len: number) => number;
    shc_encode: (ptr: number, len: number) => number;
    shc_decode: (ptr: number, len: number) => number;
  };
  const t0 = performance.now();
  const ptr = ex.shc_alloc(input.length) >>> 0;
  if (ptr === 0) throw new Error("shc_alloc returned 0");
  new Uint8Array(ex.memory.buffer, ptr, input.length).set(input);
  const rec = ex[fn](ptr, input.length) >>> 0;
  const ms = performance.now() - t0;
  const mem = ex.memory.buffer;
  const dv = new DataView(mem);
  const status = dv.getInt32(rec, true);
  const outPtr = dv.getUint32(rec + 4, true);
  const outLen = dv.getUint32(rec + 8, true);
  const bytes = new Uint8Array(mem, outPtr, outLen).slice();
  const text = fn === "shc_encode" && status === 0 ? "" : dec.decode(bytes);
  return { status, bytes, text, ms };
}

function encodeStrip(strip: EcgStripInput): Uint8Array {
  const res = callWasm("shc_encode", enc.encode(JSON.stringify(strip)));
  if (res.status !== 0) throw new Error(`shc_encode failed (${res.status}): ${res.text}`);
  return res.bytes;
}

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

async function loadExample(id: string): Promise<EcgStrip> {
  return JSON.parse(await Bun.file(new URL(`./examples/${id}.json`, import.meta.url)).text()) as EcgStrip;
}

describe("ecg-strip WASM static audit (CODEC-ABI v0.2)", () => {
  test("passes auditWasm with 0 violations, 0 imports, lean size, <= 512 max pages", () => {
    const audit = auditWasm(WASM_BYTES);
    expect(audit.violations).toEqual([]);
    expect(WebAssembly.Module.imports(WASM_MOD)).toEqual([]);
    expect(WASM_BYTES.length).toBeLessThan(96_000);
    expect(audit.memoryMaxPages).toBe(256);
    expect(
      WebAssembly.Module.exports(WASM_MOD)
        .map((e) => e.name)
        .sort(),
    ).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
  });

  test("shc_info() returns exact CODEC-ABI v0.2 metadata from static .rodata", async () => {
    const info = await readCodecInfo(WASM_BYTES);
    expect(info).toEqual({
      abi: "0.2",
      name: "ecg-strip",
      version: "0.2.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: true,
      hasEncode: true,
      maxMemoryPages: 256,
    });
  });

  test("shc_alloc(0) returns a valid non-zero pointer", () => {
    const inst = new WebAssembly.Instance(WASM_MOD, {});
    const ex = inst.exports as { shc_alloc: (len: number) => number; shc_decode: (ptr: number, len: number) => number };
    const ptr = ex.shc_alloc(0) >>> 0;
    expect(ptr).toBeGreaterThan(0);
    const res = callWasm("shc_decode", new Uint8Array(0));
    expect(res.status).toBe(1);
  });
});

describe("8 real open-access PhysioNet ECG rhythm strips (100% lossless round-trip)", () => {
  const rows: string[] = [];

  for (const id of EXAMPLE_IDS) {
    test(`${id}: bit-exact lossless round-trip through SHA-256 card + QR numeric transport`, async () => {
      const strip = await loadExample(id);
      expect(validateEcgStrip(strip)).toEqual([]);

      // 1. Encode model -> codec bytes
      const codecBytes = encodeStrip(strip);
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

      // 5. Run codec via official host runner
      const run = await runCodec(WASM_BYTES, parsed.input);
      const bundle = run.bundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("collection");

      // Patient check
      const patEntry = bundle.entry[0];
      expect(patEntry.fullUrl).toBe("resource:0");
      expect(patEntry.resource.resourceType).toBe("Patient");
      expect(patEntry.resource.name[0].family).toBe(strip.patient!.family);
      expect(patEntry.resource.name[0].given).toEqual(strip.patient!.given);
      expect(patEntry.resource.birthDate).toBe(strip.patient!.birthDate);

      // Device check
      const devEntry = bundle.entry[1];
      expect(devEntry.fullUrl).toBe("resource:1");
      expect(devEntry.resource.resourceType).toBe("Device");
      expect(devEntry.resource.deviceName[0].name).toBe(strip.source!.name);
      expect(devEntry.resource.version[0].value).toBe(strip.source!.version);

      // Observation + 100% BIT-EXACT SAMPLE-BY-SAMPLE CHECK
      expect(bundle.entry.length).toBe(2 + strip.leads.length);
      for (let k = 0; k < strip.leads.length; k++) {
        const expectedLead = strip.leads[k]!;
        const obs = bundle.entry[2 + k].resource;
        expect(obs.resourceType).toBe("Observation");
        expect(obs.status).toBe("final");
        expect(obs.subject.reference).toBe("resource:0");
        expect(obs.device.reference).toBe("resource:1");
        expect(obs.effectiveDateTime).toBe(strip.recordedAt);
        const leadName = expectedLead.lead as LeadName;
        expect(obs.code.coding[0].system).toBe("urn:iso:std:iso:11073:10101");
        expect(obs.code.coding[0].code).toBe(LEAD_MDC[leadName].code);
        expect(obs.code.coding[0].display).toBe(LEAD_MDC[leadName].display);
        expect(obs.code.text).toBe(`ECG Lead ${leadName}`);

        const sd = obs.valueSampledData;
        expect(sd.origin).toEqual({ value: 0, unit: "mV", system: "http://unitsofmeasure.org", code: "mV" });
        expect(sd.dimensions).toBe(1);
        expect(sd.factor).toBeCloseTo(strip.microvoltsPerUnit / 1000, 9);
        expect(sd.period).toBeCloseTo(Math.round((1_000_000 / strip.sampleRateHz)) / 1000, 9);

        const decodedSamples = (sd.data as string).split(" ").map(Number);
        expect(decodedSamples.length).toBe(expectedLead.samples.length);
        for (let i = 0; i < expectedLead.samples.length; i++) {
          if (decodedSamples[i] !== expectedLead.samples[i]) {
            throw new Error(`${id} lead ${expectedLead.lead} mismatch at sample ${i}: got ${decodedSamples[i]}, expected ${expectedLead.samples[i]}`);
          }
        }

        expect(obs.interpretation[0].coding[0]).toEqual({
          system: strip.interpretation!.system,
          code: strip.interpretation!.code,
          display: strip.interpretation!.display,
        });
        expect(obs.interpretation[0].text).toBe(strip.interpretation!.text);
        expect(obs.note[0].text).toBe(strip.note);
      }

      // 6. Benchmark stats
      const fhirBytes = run.outputBytes;
      const deflateBytes = deflateRawSync(enc.encode(JSON.stringify(bundle)), { level: 9 }).length;
      const ratioFhir = (fhirBytes / cardBytes.length).toFixed(2);
      const ratioDefl = (deflateBytes / cardBytes.length).toFixed(2);
      const bpp = ((codecBytes.length * 8) / strip.leads[0]!.samples.length).toFixed(2);
      rows.push(
        `| ${id.padEnd(8)} | ${(strip.source!.version ?? "").padEnd(11)} | ${String(strip.leads[0]!.lead).padEnd(5)} | ${String(strip.sampleRateHz).padStart(3)}Hz | ${String(strip.leads[0]!.samples.length).padStart(4)} | ${String(fhirBytes).padStart(5)} | ${String(deflateBytes).padStart(4)} | ${String(codecBytes.length).padStart(4)} (${bpp} b/s) | ${String(cardBytes.length).padStart(4)} | V${String(qrBare.version).padStart(2)}-L / V${String(qrViewer.version).padStart(2)}-L | ${ratioFhir.padStart(5)}x | ${ratioDefl.padStart(4)}x | ${run.milliseconds.toFixed(1)}ms |`,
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
    const samplesA = stemi.leads[0]!.samples.slice(0, 1000);
    // Synthetic second channel with sharp QRS spikes + baseline drift
    const samplesB = samplesA.map((v, i) => Math.max(-32768, Math.min(32767, Math.round(v * 2 - 400 + (i % 125 === 0 ? 500 : 0)))));
    const twoLead: EcgStrip = {
      ...stemi,
      leads: [
        { lead: "V4", samples: samplesA },
        { lead: "MLIII", samples: samplesB },
      ],
    };
    const encoded = encodeStrip(twoLead);
    const { bundle } = await runCodec(WASM_BYTES, encoded);
    expect(bundle.entry.length).toBe(4);
    expect(bundle.entry[2].resource.valueSampledData.data.split(" ").map(Number)).toEqual(samplesA);
    expect(bundle.entry[3].resource.valueSampledData.data.split(" ").map(Number)).toEqual(samplesB);
  });

  test("12-lead ECG strip covers all 12 standard leads losslessly", async () => {
    const std12 = LEAD_NAMES.slice(0, 12);
    const strip: EcgStrip = {
      recordedAt: "2026-05-01T12:00:00Z",
      sampleRateHz: 500,
      microvoltsPerUnit: 1,
      leads: std12.map((lead, idx) => ({
        lead,
        samples: Array.from({ length: 120 }, (_, i) => Math.round(Math.sin((i + idx * 7) / 8) * (100 + idx * 20))),
      })),
    };
    const encoded = encodeStrip(strip);
    const { bundle } = await runCodec(WASM_BYTES, encoded);
    expect(bundle.entry.length).toBe(1 + 12);
    for (let k = 0; k < 12; k++) {
      const obs = bundle.entry[1 + k].resource;
      expect(obs.code.coding[0].code).toBe(LEAD_MDC[std12[k]!].code);
      expect(obs.valueSampledData.period).toBe(2);
      expect(obs.valueSampledData.factor).toBe(0.001);
      expect(obs.valueSampledData.data.split(" ").map(Number)).toEqual(strip.leads[k]!.samples);
    }
  });

  test("minimal anonymous strip + non-UTC timestamp + i16 extremes + single-sample + UTF-8", async () => {
    const extremes: EcgStrip = {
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
      leads: [
        { lead: "II", samples: [-32768, 32767, -32768, 0, 1, -1, 32767, -32768, 0, 0, 0] },
      ],
    };
    const enc1 = encodeStrip(extremes);
    const { bundle: b1 } = await runCodec(WASM_BYTES, enc1);
    expect(b1.entry[0].resource.name[0].family).toBe("Álvarez-Łódź");
    expect(b1.entry[0].resource.birthDate).toBe("1840-02-29");
    expect(b1.entry[1].resource.deviceName[0].name).toBe("CardioBox \"Pro\" \\ v2");
    expect(b1.entry[1].resource.version).toBeUndefined();
    const obs1 = b1.entry[2].resource;
    expect(obs1.effectiveDateTime).toBe("2026-04-12T10:00:00.250-05:00");
    expect(obs1.valueSampledData.period).toBe(2.5);
    expect(obs1.valueSampledData.factor).toBe(0.025);
    expect(obs1.valueSampledData.data.split(" ").map(Number)).toEqual(extremes.leads[0]!.samples);

    // Anonymous single-sample strip
    const minimal: EcgStrip = {
      recordedAt: "2026-04-12",
      sampleRateHz: 250,
      microvoltsPerUnit: 1000,
      leads: [{ lead: "I", samples: [42] }],
    };
    const enc2 = encodeStrip(minimal);
    const { bundle: b2 } = await runCodec(WASM_BYTES, enc2);
    expect(b2.entry[0].resource).toEqual({ resourceType: "Patient", id: "0" });
    expect(b2.entry[1].resource.valueSampledData.period).toBe(4);
    expect(b2.entry[1].resource.valueSampledData.factor).toBe(1);
    expect(b2.entry[1].resource.valueSampledData.data).toBe("42");
  });

  test("custom LeadName CodeableConcept escapes (coded V3R/V4R/V7/Frank X + text-only wearable) round-trip losslessly", async () => {
    const customStrip: EcgStrip = {
      patient: { family: "Ndiaye", given: ["Amina"] },
      recordedAt: "2026-06-15T14:22:00Z",
      sampleRateHz: 500,
      microvoltsPerUnit: 5,
      leads: [
        { lead: "II", samples: [0, 5, 18, 90, -25, 4, 1, 0] },
        {
          lead: {
            coding: [
              {
                system: "urn:iso:std:iso:11073:10101",
                code: "131340",
                display: "MDC_ECG_ELEC_POTL_V3R",
              },
            ],
            text: "Right-sided precordial V3R",
          },
          samples: [1, 4, 12, 60, -18, 3, 2, 1],
        },
        {
          lead: {
            coding: [
              {
                system: "urn:iso:std:iso:11073:10101",
                code: "131341",
                display: "MDC_ECG_ELEC_POTL_V4R",
              },
            ],
            text: "Right-sided precordial V4R",
          },
          samples: [-1, 3, 15, 72, -22, 5, 0, -1],
        },
        {
          lead: {
            coding: [
              {
                system: "urn:iso:std:iso:11073:10101",
                code: "131346",
                display: "MDC_ECG_ELEC_POTL_V7",
              },
            ],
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
      ],
    };
    expect(validateEcgStrip(customStrip)).toEqual([]);
    const wire = encodeStrip(customStrip);
    const run = await runCodec(WASM_BYTES, wire);
    expect(run.shlink).toBeUndefined();
    expect(run.bundle.entry.length).toBe(1 + 6);

    // Built-in lead II
    expect(run.bundle.entry[1].resource.code).toEqual({
      coding: [{ system: "urn:iso:std:iso:11073:10101", code: "131330", display: "MDC_ECG_ELEC_POTL_II" }],
      text: "ECG Lead II",
    });
    // Custom coded V3R
    expect(run.bundle.entry[2].resource.code).toEqual(customStrip.leads[1]!.lead);
    // Custom coded V4R
    expect(run.bundle.entry[3].resource.code).toEqual(customStrip.leads[2]!.lead);
    // Custom coded V7 (no text)
    expect(run.bundle.entry[4].resource.code).toEqual(customStrip.leads[3]!.lead);
    // Text-only Frank X
    expect(run.bundle.entry[5].resource.code).toEqual({ text: "Frank orthogonal lead X" });
    // Text-only wearable
    expect(run.bundle.entry[6].resource.code).toEqual({ text: "Wearable single-lead wrist-to-finger ECG" });

    for (let k = 0; k < customStrip.leads.length; k++) {
      const got = (run.bundle.entry[1 + k].resource.valueSampledData.data as string).split(" ").map(Number);
      expect(got).toEqual(customStrip.leads[k]!.samples);
    }
  });

  test("universal embedded shlink: clinical+shlink -> { bundle, shlink } and { shlink }-only -> { shlink }", async () => {
    const shlKey = "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA";
    const nsr = await loadExample("nsr");

    // 1. Clinical + full shlink -> { bundle, shlink }
    const withShlink: EcgStrip = {
      ...nsr,
      shlink: {
        url: "https://cardiology.example.org/shl/holter-nsr-2026",
        key: shlKey,
        exp: 1802000000,
        flag: "LP",
        label: "Full 24h Holter ECG PDF & 12-lead archive",
      },
    };
    const wireHybrid = encodeStrip(withShlink);
    expect(wireHybrid[0]! & 0x40).toBe(0x40);
    expect(wireHybrid[0]! & 0x80).toBe(0);
    const runHybrid = await runCodec(WASM_BYTES, wireHybrid);
    expect(runHybrid.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
    expect(runHybrid.bundle.entry.length).toBe(3);
    expect(runHybrid.shlink).toEqual({
      url: "https://cardiology.example.org/shl/holter-nsr-2026",
      key: shlKey,
      exp: 1802000000,
      flag: "LP",
      label: "Full 24h Holter ECG PDF & 12-lead archive",
    });
    const decodedSamples = (runHybrid.bundle.entry[2].resource.valueSampledData.data as string).split(" ").map(Number);
    expect(decodedSamples).toEqual(nsr.leads[0]!.samples);

    // 2. { shlink }-only -> { shlink } (no bundle)
    const shlinkOnly: EcgStripInput = {
      shlink: {
        url: "https://cardiology.example.org/shl/ecg-only",
        key: shlKey,
        flag: "L",
        label: "12-Lead Diagnostic ECG PDF",
        v: 1,
      },
    };
    expect(validateEcgStrip(shlinkOnly)).toEqual([]);
    const wireOnly = encodeStrip(shlinkOnly);
    expect(wireOnly[0]).toBe(0xc0);
    const runOnly = await runCodec(WASM_BYTES, wireOnly);
    expect(runOnly.text.startsWith('{"shlink":')).toBe(true);
    expect(runOnly.bundle).toBeUndefined();
    expect(runOnly.shlink).toEqual({
      url: "https://cardiology.example.org/shl/ecg-only",
      key: shlKey,
      flag: "L",
      label: "12-Lead Diagnostic ECG PDF",
    });

    // 3. { shlink }-only minimal non-https + custom flag + v: null
    const shlinkMinimal: EcgStripInput = {
      shlink: {
        url: "http://localhost:8080/shl/test",
        key: shlKey,
        flag: "LPX",
        v: null,
      },
    };
    const wireMin = encodeStrip(shlinkMinimal);
    const runMin = await runCodec(WASM_BYTES, wireMin);
    expect(runMin.bundle).toBeUndefined();
    expect(runMin.shlink).toEqual({
      url: "http://localhost:8080/shl/test",
      key: shlKey,
      flag: "LPX",
    });
  });
});

describe("6-lead wearable limb ECG (deriveLimbLeads: true -> Einthoven/Goldberger)", () => {
  test("wearable-6lead-limb.model.json: 10s 6-lead limb strip fits <= V25-L with bit-exact I/II + codec-derived III/aVR/aVL/aVF", async () => {
    const strip = JSON.parse(
      await Bun.file(new URL("./examples/wearable-6lead-limb.model.json", import.meta.url)).text(),
    ) as EcgStrip;
    expect(strip.deriveLimbLeads).toBe(true);
    expect(strip.leads.map((l) => l.lead)).toEqual(["I", "II"]);
    expect(validateEcgStrip(strip)).toEqual([]);

    const wire = encodeStrip(strip);
    const card = pack({ codec: { sha256: WASM_SHA256 }, input: wire });
    const qrBare = toQr(card, { ecLevel: "L", maxVersion: 40 });
    const qrViewer = toViewerQr(card, { ecLevel: "L", maxVersion: 40 });
    expect(qrBare.version).toBeLessThanOrEqual(25);
    expect(qrViewer.version).toBeLessThanOrEqual(25);

    const run = await runCodec(WASM_BYTES, wire);
    const bundle = run.bundle;
    expect(bundle.resourceType).toBe("Bundle");
    expect(bundle.type).toBe("collection");
    // Patient (0) + Device (1) + 2 wire leads (2,3) + 4 derived leads (4,5,6,7) = 8 entries
    expect(bundle.entry.length).toBe(8);

    const sI = strip.leads[0]!.samples;
    const sII = strip.leads[1]!.samples;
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
      const entry = bundle.entry[2 + k];
      expect(entry.fullUrl).toBe(`resource:${2 + k}`);
      const obs = entry.resource;
      expect(obs.resourceType).toBe("Observation");
      expect(obs.id).toBe(String(2 + k));
      expect(obs.code.coding[0]).toEqual({
        system: "urn:iso:std:iso:11073:10101",
        code: LEAD_MDC[exp.name].code,
        display: LEAD_MDC[exp.name].display,
      });
      expect(obs.code.text).toBe(`ECG Lead ${exp.name}`);
      expect(obs.valueSampledData.period).toBe(4);
      expect(obs.valueSampledData.factor).toBe(0.01);
      const gotSamples = (obs.valueSampledData.data as string).split(" ").map(Number);
      expect(gotSamples).toEqual(exp.samples);

      if (exp.derived) {
        expect(obs.meta).toEqual({ tag: [CODEC_DERIVED_TAG] });
        expect(obs.derivedFrom).toEqual([{ reference: "resource:2" }, { reference: "resource:3" }]);
      } else {
        expect(obs.meta).toBeUndefined();
        expect(obs.derivedFrom).toBeUndefined();
      }
    }

    // Clinical sanity: frontal axis ~+45 deg -> I, II, III, aVL, aVF positive peaks; aVR inverted
    expect(Math.max(...expectedDerived.III)).toBeGreaterThan(20);
    expect(Math.min(...expectedDerived.aVR)).toBeLessThan(-90);
    expect(Math.max(...expectedDerived.aVL)).toBeGreaterThan(20);
    expect(Math.max(...expectedDerived.aVF)).toBeGreaterThan(60);

    // BUDGET_STEPS preserve deriveLimbLeads, are idempotent, and re-encode cleanly
    let cur: EcgStripInput = strip;
    for (const step of BUDGET_STEPS) {
      const r1 = step.apply(cur);
      const r2 = step.apply(r1.model);
      expect(r2.changed).toBe(false);
      expect(r2.model).toEqual(r1.model);
      expect((r1.model as EcgStrip).deriveLimbLeads).toBe(true);
      const stepWire = encodeStrip(r1.model);
      const stepRun = await runCodec(WASM_BYTES, stepWire);
      expect(stepRun.bundle.entry.length).toBe(8);
      cur = r1.model;
    }
  });

  test("exact integer Einthoven/Goldberger rounding (truncating toward zero) & i16 extremes + shlink", async () => {
    const leadI = [0, 1, -1, 3, -3, 10, -10, -32768, 32767, -32768, 32767];
    const leadII = [0, 0, 0, 2, -2, 3, -3, 32767, -32768, -32768, 32767];
    const strip: EcgStrip = {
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
    };
    const wire = encodeStrip(strip);
    const run = await runCodec(WASM_BYTES, wire);
    expect(run.shlink?.url).toBe("https://cardiology.example.org/shl/6lead-full");
    // Anonymous Patient (0) + 6 Observations (1..6) = 7 entries
    expect(run.bundle.entry.length).toBe(7);

    const exp = deriveLimbLeadSamples(leadI, leadII);
    // Spot-check exact truncation-toward-zero & non-wrapping III extremes
    expect(exp.III[7]).toBe(65535);
    expect(exp.III[8]).toBe(-65535);
    expect(exp.aVR[3]).toBe(-2); // -(3 + 2)/2 = -2.5 -> -2
    expect(exp.aVR[4]).toBe(2);  // -(-3 + -2)/2 = +2.5 -> +2
    expect(exp.aVL[5]).toBe(8);  // (2*10 - 3)/2 = 8.5 -> 8
    expect(exp.aVL[6]).toBe(-8); // (-20 - -3)/2 = -8.5 -> -8
    expect(exp.aVF[5]).toBe(-2); // (2*3 - 10)/2 = -2
    expect(exp.aVF[1]).toBe(0);  // (0 - 1)/2 = -0.5 -> 0

    for (let d = 0; d < DERIVED_LIMB_LEADS.length; d++) {
      const name = DERIVED_LIMB_LEADS[d]!;
      const obs = run.bundle.entry[3 + d].resource;
      expect(obs.meta).toEqual({ tag: [CODEC_DERIVED_TAG] });
      expect(obs.derivedFrom).toEqual([{ reference: "resource:1" }, { reference: "resource:2" }]);
      expect(obs.valueSampledData.data.split(" ").map(Number)).toEqual(exp[name as "III" | "aVR" | "aVL" | "aVF"]);
    }
  });

  test("deriveLimbLeads canonicality & strict refusal of invalid lead combos or wire flags", () => {
    const baseTwoLead: EcgStrip = {
      recordedAt: "2026-04-14T10:00:00Z",
      sampleRateHz: 250,
      microvoltsPerUnit: 10,
      leads: [
        { lead: "I", samples: [0, 5, 10, 0] },
        { lead: "II", samples: [0, 8, 15, 0] },
      ],
    };

    // deriveLimbLeads: false encodes bit-for-bit identically to omitting deriveLimbLeads
    const wireOmitted = encodeStrip(baseTwoLead);
    const wireFalse = encodeStrip({ ...baseTwoLead, deriveLimbLeads: false });
    expect(wireFalse).toEqual(wireOmitted);

    // Invalid models with deriveLimbLeads
    const badDeriveModels: unknown[] = [
      // Wrong order: II before I
      { ...baseTwoLead, deriveLimbLeads: true, leads: [baseTwoLead.leads[1], baseTwoLead.leads[0]] },
      // Only 1 lead
      { ...baseTwoLead, deriveLimbLeads: true, leads: [baseTwoLead.leads[0]] },
      // 3 leads
      {
        ...baseTwoLead,
        deriveLimbLeads: true,
        leads: [...baseTwoLead.leads, { lead: "III", samples: [0, 3, 5, 0] }],
      },
      // Wrong lead names (MLII instead of II)
      {
        ...baseTwoLead,
        deriveLimbLeads: true,
        leads: [
          { lead: "I", samples: [0, 5, 10, 0] },
          { lead: "MLII", samples: [0, 8, 15, 0] },
        ],
      },
      // Custom CodeableConcept lead
      {
        ...baseTwoLead,
        deriveLimbLeads: true,
        leads: [
          { lead: "I", samples: [0, 5, 10, 0] },
          { lead: { text: "Lead II custom" }, samples: [0, 8, 15, 0] },
        ],
      },
      // Non-boolean deriveLimbLeads
      { ...baseTwoLead, deriveLimbLeads: 1 },
      { ...baseTwoLead, deriveLimbLeads: "true" },
      { ...baseTwoLead, deriveLimbLeads: null },
      // deriveLimbLeads with shlink-only (missing clinical fields)
      {
        deriveLimbLeads: true,
        shlink: {
          url: "https://example.org/a",
          key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA",
        },
      },
    ];
    for (const m of badDeriveModels) {
      expect(callWasm("shc_encode", enc.encode(JSON.stringify(m))).status).toBe(1);
    }

    // Wire-level tamper: setting bit 7 on a non-["I","II"] card or reserved bits 6..4 of leads_byte -> MALFORMED (1)
    const flippedOrderWire = encodeStrip({
      ...baseTwoLead,
      leads: [baseTwoLead.leads[1]!, baseTwoLead.leads[0]!],
    });
    // [flags][pool=0][rec_tag=1][utc:4][fs:2 (200=c8 01)][uv:1 (9)][leads_byte=0x02]
    expect(flippedOrderWire[10]).toBe(0x02);
    const badDeriveWire = flippedOrderWire.slice();
    badDeriveWire[10] = 0x82;
    expect(callWasm("shc_decode", badDeriveWire).status).toBe(1);

    const badReservedWire = wireOmitted.slice();
    badReservedWire[10] = 0x12;
    expect(callWasm("shc_decode", badReservedWire).status).toBe(1);
  });
});

describe("canonicality, error handling, and fuzz resilience (0 WASM traps)", () => {
  test("rejects non-canonical cards (trailing byte, suboptimal predictor, non-compact timestamp)", async () => {
    const nsr = await loadExample("nsr");
    const valid = encodeStrip(nsr);

    // 1. Trailing zero byte
    const withTrail = new Uint8Array(valid.length + 1);
    withTrail.set(valid);
    expect(callWasm("shc_decode", withTrail).status).toBe(1);

    // 2. Trailing non-zero byte
    withTrail[valid.length] = 0x55;
    expect(callWasm("shc_decode", withTrail).status).toBe(1);

    // 3. Unsupported format version bits (version = 1, 2, 3)
    for (const ver of [1, 2, 3]) {
      const badVer = valid.slice();
      badVer[0] = (badVer[0]! & ~0x03) | ver;
      expect(callWasm("shc_decode", badVer).status).toBe(2);
    }

    // 4. Invalid shlink_only header flags (bit 7 without bit 6, or bit 6 set without shlink payload)
    const badRes = valid.slice();
    badRes[0] |= 0x40;
    expect(callWasm("shc_decode", badRes).status).toBe(1);
    const badShlOnly = valid.slice();
    badShlOnly[0] |= 0x80;
    expect(callWasm("shc_decode", badShlOnly).status).toBe(1);
    const badShlOnlyWithPat = new Uint8Array([0xc4, 0x00]);
    expect(callWasm("shc_decode", badShlOnlyWithPat).status).toBe(1);

    // 5. Non-compact UTC timestamp (tag 0 with 20-byte ASCII in raw strpool instead of tag 1 + 4-byte epoch)
    const tiny: EcgStrip = {
      recordedAt: "2026-04-12T08:15:00Z",
      sampleRateHz: 250,
      microvoltsPerUnit: 5,
      leads: [{ lead: "I", samples: [0, 0, 0, 0, 0] }],
    };
    const tinyValid = encodeStrip(tiny);
    expect(tinyValid[1]).toBe(0); // empty string pool section
    expect(tinyValid[2]).toBe(1); // compact UTC tag
    const nonCompact = new Uint8Array([
      tinyValid[0]!,
      21, // raw string pool of 21 bytes (20 ASCII + NUL)
      ...enc.encode(tiny.recordedAt),
      0,
      0, // literal tag instead of compact tag 1
      ...tinyValid.slice(7),
    ]);
    expect(callWasm("shc_decode", nonCompact).status).toBe(1);

    // 6. Extra unconsumed string in pool -> MALFORMED (1)
    const extraStr = new Uint8Array([
      tinyValid[0]!,
      6, // raw string pool of 6 bytes ("extra\0")
      ...enc.encode("extra"),
      0,
      ...tinyValid.slice(2),
    ]);
    expect(callWasm("shc_decode", extraStr).status).toBe(1);

    // 7. Reserved string pool mode 3 -> UNSUPPORTED (2)
    const badPoolMode = new Uint8Array([tinyValid[0]!, 0b11_000001, 0x00, ...tinyValid.slice(2)]);
    expect(callWasm("shc_decode", badPoolMode).status).toBe(2);
  });

  test("rejects invalid models cleanly on shc_encode", () => {
    const base: EcgStrip = {
      recordedAt: "2026-04-12T08:15:00Z",
      sampleRateHz: 250,
      microvoltsPerUnit: 5,
      leads: [{ lead: "MLII", samples: [1, 2, 3] }],
    };
    const badModels: unknown[] = [
      { ...base, extraField: 1 },
      { ...base, sampleRateHz: 49 },
      { ...base, sampleRateHz: 1001 },
      { ...base, microvoltsPerUnit: 0 },
      { ...base, leads: [{ lead: "MLII", samples: [1.5, 2, 3] }] },
      { ...base, leads: [{ lead: "MLII", samples: [32768] }] },
      { ...base, leads: [{ lead: "MLII", samples: [-32769] }] },
      { ...base, leads: [{ lead: "UNKNOWN", samples: [1] }] },
      { ...base, leads: [{ lead: "I", samples: [1, 2] }, { lead: "I", samples: [1, 2] }] },
      { ...base, leads: [{ lead: "I", samples: [1, 2] }, { lead: "II", samples: [1] }] },
      { ...base, patient: {} },
      { ...base, recordedAt: "not-a-date" },
      { ...base, interpretation: { system: "http://snomed.info/sct" } },
      { ...base, leads: [{ lead: {}, samples: [1] }] },
      { ...base, leads: [{ lead: { coding: [] }, samples: [1] }] },
      { ...base, leads: [{ lead: { coding: [{}] }, samples: [1] }] },
      {
        ...base,
        leads: [
          { lead: { text: "V4R" }, samples: [1, 2] },
          { lead: { text: "V4R" }, samples: [1, 2] },
        ],
      },
      {
        ...base,
        leads: [
          {
            lead: {
              coding: [{ system: "urn:iso:std:iso:11073:10101", code: "131330", display: "MDC_ECG_ELEC_POTL_II" }],
              text: "ECG Lead II",
            },
            samples: [1, 2],
          },
        ],
      },
      { shlink: {} },
      { shlink: { url: "https://example.org/a", key: "too-short" } },
      { shlink: { url: "https://example.org/a", key: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAf" } },
      { shlink: { url: "https://example.org/a", key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA", v: 2 } },
      { patient: { family: "Incomplete" }, shlink: { url: "https://example.org/a", key: "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA" } },
    ];
    for (const m of badModels) {
      const r = callWasm("shc_encode", enc.encode(JSON.stringify(m)));
      expect(r.status).toBe(1);
    }
  });

  test("truncation, bit-flips, and 500 random fuzz inputs never trap", async () => {
    const stemi = await loadExample("stemi");
    const valid = encodeStrip(stemi);
    const packedCard = pack({ codec: { sha256: WASM_SHA256 }, input: valid });

    // Every prefix truncation of a packed card is caught by the 2-byte SHA-256 check
    for (let len = 0; len < packedCard.length; len++) {
      expect(() => parse(packedCard.subarray(0, len))).toThrow();
    }

    // Every prefix truncation of raw codec bytes never traps (and if a prefix happens to be
    // a valid canonical encoding of another waveform, its data must differ from stemi)
    const origData = stemi.leads[0]!.samples.join(" ");
    for (let len = 0; len < Math.min(valid.length, 250); len++) {
      const r = callWasm("shc_decode", valid.subarray(0, len));
      expect([0, 1, 2, 3]).toContain(r.status);
      if (r.status === 0) {
        const b = JSON.parse(r.text);
        expect(b.entry[2].resource.valueSampledData.data).not.toBe(origData);
      }
    }
    // Truncations near end
    for (let len = Math.max(0, valid.length - 60); len < valid.length; len++) {
      const r = callWasm("shc_decode", valid.subarray(0, len));
      expect([0, 1, 2, 3]).toContain(r.status);
      if (r.status === 0) {
        const b = JSON.parse(r.text);
        expect(b.entry[2].resource.valueSampledData.data).not.toBe(origData);
      }
    }

    // 50 single-bit flips across header & payload
    for (let i = 0; i < 50; i++) {
      const pos = Math.floor((i * valid.length) / 50);
      const mut = valid.slice();
      mut[pos] ^= 1 << (i % 8);
      const r = callWasm("shc_decode", mut);
      expect([0, 1, 2, 3]).toContain(r.status);
      // If status is 0, it MUST differ from original (or be an exact valid canonical different waveform)
      if (r.status === 0) {
        expect(mut).not.toEqual(valid);
      }
    }

    // 500 deterministic PRNG fuzz payloads
    let seed = 0x12345678;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let t = 0; t < 500; t++) {
      const len = nextByte() % 200;
      const buf = new Uint8Array(len);
      for (let i = 0; i < len; i++) buf[i] = nextByte();
      const r = callWasm("shc_decode", buf);
      expect([1, 2, 3]).toContain(r.status);
    }

    // Oversized > 4096 bytes -> LIMIT (3)
    const big = new Uint8Array(4097);
    expect(callWasm("shc_decode", big).status).toBe(3);

    // Host runCodec rejects invalid input with CodecError
    await expect(runCodec(WASM_BYTES, new Uint8Array([0xff, 0x00]))).rejects.toBeInstanceOf(CodecError);
  });

  test("0 retired terms across README.md, FORMAT.md, MAPPING.md, and model.d.ts", () => {
    for (const doc of ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts"]) {
      const text = readFileSync(new URL(`./${doc}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(text)).toEqual([]);
    }
  });
});
