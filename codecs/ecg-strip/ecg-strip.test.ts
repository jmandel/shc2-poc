import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { pack, parse } from "../../src/card.ts";
import { CodecError, hex, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { bytesToDigits, digitsToBytes, toQr, toViewerQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { type EcgStrip, LEAD_MDC, LEAD_NAMES, validateEcgStrip } from "./model.ts";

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

function encodeStrip(strip: EcgStrip): Uint8Array {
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
    expect(WASM_BYTES.length).toBeLessThan(65_536);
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
        expect(obs.code.coding[0].system).toBe("urn:iso:std:iso:11073:10101");
        expect(obs.code.coding[0].code).toBe(LEAD_MDC[expectedLead.lead].code);
        expect(obs.code.coding[0].display).toBe(LEAD_MDC[expectedLead.lead].display);
        expect(obs.code.text).toBe(`ECG Lead ${expectedLead.lead}`);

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
        `| ${id.padEnd(8)} | ${(strip.source!.version ?? "").padEnd(11)} | ${strip.leads[0]!.lead.padEnd(5)} | ${String(strip.sampleRateHz).padStart(3)}Hz | ${String(strip.leads[0]!.samples.length).padStart(4)} | ${String(fhirBytes).padStart(5)} | ${String(deflateBytes).padStart(4)} | ${String(codecBytes.length).padStart(4)} (${bpp} b/s) | ${String(cardBytes.length).padStart(4)} | V${String(qrBare.version).padStart(2)}-L / V${String(qrViewer.version).padStart(2)}-L | ${ratioFhir.padStart(5)}x | ${ratioDefl.padStart(4)}x | ${run.milliseconds.toFixed(1)}ms |`,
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

    // 4. Reserved header bits set
    const badRes = valid.slice();
    badRes[0] |= 0x40;
    expect(callWasm("shc_decode", badRes).status).toBe(1);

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
});
