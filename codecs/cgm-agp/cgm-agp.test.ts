/**
 * cgm-agp.test.ts — Full verification & benchmark suite for the cgm-agp
 * content-addressed (0x00 || sha256(wasm)) dense QR codec.
 */

import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { pack, parse } from "../../src/card.ts";
import { callCodecExport, hex, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { bytesToDigits, digitsToBytes, toQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import type { CgmRecord } from "./model.d.ts";
import {
  CGM_PROVENANCE_TAG,
  CGM_SUMMARY_SYSTEM,
  computeSummaryMetrics,
  fromBundle,
  LOINC_SYSTEM,
  validateCgmRecord,
} from "./test-helpers.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const wasmBytes = new Uint8Array(await Bun.file(new URL("./cgm-agp.wasm", import.meta.url)).arrayBuffer());
const wasmMod = await WebAssembly.compile(wasmBytes);
const wasmSha = await sha256(wasmBytes);
const wasmShaHex = hex(wasmSha);

const encodeModel = (modelJson: string) => callCodecExport(wasmMod, "shc_encode", modelJson);
const decodeInput = (input: Uint8Array) => callCodecExport(wasmMod, "shc_decode", input);

const EXAMPLE_NAMES = [
  "libre-14d",
  "libre-7d-exact",
  "t1d-variable-14d",
  "clinic-3d-compact",
  "clinic-3d-hybrid-shl",
] as const;

async function loadExample(name: string): Promise<CgmRecord> {
  const url = new URL(`./examples/${name}.json`, import.meta.url);
  return JSON.parse(await Bun.file(url).text());
}

function getObs(bundle: any, id: string): any {
  const e = bundle.entry.find((x: any) => x.resource?.id === id);
  if (!e) throw new Error(`Missing resource with id=${id}`);
  return e.resource;
}

function assertSummaryMatches(bundle: any, rec: CgmRecord) {
  const want = computeSummaryMetrics(rec);

  // Every codec-computed AGP summary Observation MUST carry derived-artifact provenance meta.tag
  const summaryIds = [
    "cgm-summary",
    "mean-glucose-mass-per-volume",
    "times-in-ranges",
    "gmi",
    "cv",
    "days-of-wear",
    "sensor-active-percentage",
  ];
  for (const sid of summaryIds) {
    const sObs = getObs(bundle, sid);
    expect(sObs.meta?.tag).toEqual([CGM_PROVENANCE_TAG]);
  }

  const panel = getObs(bundle, "cgm-summary");
  expect(panel.status).toBe("final");
  expect(panel.code.coding[0]).toEqual({
    system: CGM_SUMMARY_SYSTEM,
    code: "cgm-summary",
    display: "CGM Summary Report",
  });
  expect(panel.subject).toEqual({ reference: "resource:0" });
  expect(panel.effectivePeriod).toEqual({
    start: want.periodStart,
    end: want.periodEnd,
  });
  const memberIds = [
    "mean-glucose-mass-per-volume",
    "times-in-ranges",
    "gmi",
    "cv",
    "days-of-wear",
    "sensor-active-percentage",
  ];
  const expectedMemberUrls = memberIds.map((id) => {
    const entry = bundle.entry.find((x: any) => x.resource?.id === id);
    expect(entry?.fullUrl).toMatch(/^resource:\d+$/);
    return entry.fullUrl;
  });
  expect(panel.hasMember.map((m: any) => m.reference)).toEqual(expectedMemberUrls);

  const meanObs = getObs(bundle, "mean-glucose-mass-per-volume");
  expect(meanObs.code.coding.some((c: any) => c.code === "97507-8")).toBe(true);
  expect(meanObs.valueQuantity.value).toBe(want.meanMgDlTenths / 10);
  expect(meanObs.valueQuantity.code).toBe("mg/dL");

  const tirObs = getObs(bundle, "times-in-ranges");
  expect(tirObs.component.length).toBe(5);
  const compVal = (code: string) =>
    tirObs.component.find((c: any) => c.code.coding.some((k: any) => k.code === code))
      ?.valueQuantity?.value;
  expect(compVal("time-in-very-low")).toBe(want.veryLowPctTenths / 10);
  expect(compVal("time-in-low")).toBe(want.lowPctTenths / 10);
  expect(compVal("time-in-target")).toBe(want.targetPctTenths / 10);
  expect(compVal("time-in-high")).toBe(want.highPctTenths / 10);
  expect(compVal("time-in-very-high")).toBe(want.veryHighPctTenths / 10);
  const tirSum =
    (want.veryLowPctTenths +
      want.lowPctTenths +
      want.targetPctTenths +
      want.highPctTenths +
      want.veryHighPctTenths) /
    10;
  expect(Math.abs(tirSum - 100)).toBeLessThanOrEqual(0.21);

  const gmiObs = getObs(bundle, "gmi");
  expect(gmiObs.code.coding.some((c: any) => c.code === "97506-0")).toBe(true);
  expect(gmiObs.valueQuantity.value).toBe(want.gmiPctTenths / 10);
  expect(gmiObs.valueQuantity.code).toBe("%");

  const cvObs = getObs(bundle, "cv");
  expect(cvObs.code.coding.some((c: any) => c.code === "104638-2")).toBe(true);
  expect(cvObs.valueQuantity.value).toBe(want.cvPctTenths / 10);
  expect(cvObs.valueQuantity.code).toBe("%");

  const wearObs = getObs(bundle, "days-of-wear");
  expect(wearObs.valueQuantity.value).toBe(want.daysOfWear);
  expect(wearObs.valueQuantity.code).toBe("d");

  const activeObs = getObs(bundle, "sensor-active-percentage");
  expect(activeObs.valueQuantity.value).toBe(want.sensorActivePctTenths / 10);
  expect(activeObs.valueQuantity.code).toBe("%");
  expect(activeObs.valueQuantity.value).toBeLessThanOrEqual(100);
}

describe("static audit (CODEC-ABI v0.2)", () => {
  test("cgm-agp.wasm passes auditWasm with 0 violations, 0 imports, strict v0.2 exports, 512 max pages", () => {
    const audit = auditWasm(wasmBytes);
    expect(audit.violations).toEqual([]);
    expect(wasmBytes.length).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(audit.memoryMaxPages).toBe(512);
    expect(WebAssembly.Module.imports(wasmMod)).toEqual([]);
    expect(
      WebAssembly.Module.exports(wasmMod)
        .map((e) => e.name)
        .sort(),
    ).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
  });

  test("shc_info() returns exact CODEC-ABI v0.2 metadata from static .rodata", async () => {
    const info = await readCodecInfo(wasmMod);
    expect(info).toEqual({
      abi: "0.2",
      name: "cgm-agp",
      version: "1.1.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: true,
      profileHints: ["http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-summary"],
      maxMemoryPages: 512,
      hasEncode: true,
    });
  });
});

describe("showcase samples: 100% lossless round-trip & benchmarks", () => {
  const rows: {
    name: string;
    readings: number;
    precision: string;
    fhirBytes: number;
    deflateBytes: number;
    codecBytes: number;
    cardBytes: number;
    qrVersion: number;
    decodeMs: number;
  }[] = [];

  for (const name of EXAMPLE_NAMES) {
    test(`${name}: exact SHA-256 card round-trip + FHIR CGM IG summary verification`, async () => {
      const rec = await loadExample(name);
      expect(validateCgmRecord(rec)).toEqual([]);

      // 1. Encode model -> compact codec bytes
      const encRes = await encodeModel(JSON.stringify(rec));
      expect(encRes.status).toBe(ST.OK);
      expect(encRes.bytes.length).toBeGreaterThan(0);
      expect(encRes.bytes.length).toBeLessThanOrEqual(4096);

      // 2. Pack content-addressed SHA-256 card (0x00 || sha256(wasm) || input || 2B check)
      const card = pack({ codec: { sha256: wasmSha }, input: encRes.bytes });
      expect(card.length).toBe(33 + encRes.bytes.length + 2);

      // 3. Transport round-trip via numeric QR digits & QR code generation
      const digits = bytesToDigits(card);
      const cardBack = digitsToBytes(digits);
      expect(cardBack).toEqual(card);
      const qr = toQr(card, { ecLevel: "L", maxVersion: 40 });
      expect(qr.version).toBeLessThanOrEqual(40);

      // 4. Parse card envelope & verify content-addressed SHA-256 match
      const parsed = parse(cardBack);
      expect("sha256" in parsed.codec).toBe(true);
      if ("sha256" in parsed.codec) {
        expect(hex(parsed.codec.sha256)).toBe(wasmShaHex);
      }

      // 5. Decode via official host runCodec()
      const run = await runCodec(wasmMod, parsed.input);
      const bundle = run.bundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("collection");
      if (rec.shlink) {
        expect(run.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
        expect(run.shlink).toEqual(rec.shlink);
      } else {
        expect(run.text.startsWith('{"resourceType":"Bundle"')).toBe(true);
        expect(run.shlink).toBeUndefined();
      }

      // Check Patient & Device
      const pat = bundle.entry[0].resource;
      expect(pat.resourceType).toBe("Patient");
      expect(pat.id).toBe("0");
      if (rec.patient?.family) expect(pat.name[0].family).toBe(rec.patient.family);
      if (rec.patient?.given) expect(pat.name[0].given).toEqual(rec.patient.given);
      if (rec.patient?.birthDate) expect(pat.birthDate).toBe(rec.patient.birthDate);

      if (rec.device) {
        const dev = bundle.entry[1].resource;
        expect(dev.resourceType).toBe("Device");
        expect(dev.id).toBe("1");
        expect(dev.deviceName[0].name).toBe(rec.device.name);
        if (rec.device.serialNumber) expect(dev.serialNumber).toBe(rec.device.serialNumber);
      }

      // 6. Verify all 7 deterministic HL7 CGM IG Summary Observations
      assertSummaryMatches(bundle, rec);

      // 7. Verify 100% bit-exact lossless recovery of EVERY reading's timestamp & mg/dL
      const gluObs = bundle.entry
        .map((e: any) => e.resource)
        .filter(
          (r: any) =>
            r.resourceType === "Observation" &&
            r.code?.coding?.some((c: any) => c.system === LOINC_SYSTEM && c.code === "99504-3"),
        );
      expect(gluObs.length).toBe(rec.readings.length);
      for (let i = 0; i < rec.readings.length; i++) {
        const o = gluObs[i];
        const want = rec.readings[i]!;
        expect(o.id).toBe(`g-${i}`);
        expect(o.meta).toBeUndefined(); // raw recorded 99504-3 glucose measurements must NOT be tagged codec-derived
        expect(o.effectiveDateTime).toBe(want.time);
        expect(o.valueQuantity.value).toBe(want.mgdl);
        expect(o.valueQuantity.code).toBe("mg/dL");
        expect(o.subject).toEqual({ reference: "resource:0" });
        if (rec.device) expect(o.device).toEqual({ reference: "resource:1" });
      }

      // 8. Verify canonicality: decoded output -> CgmRecord -> shc_encode gives identical bytes
      const extracted = fromBundle(JSON.parse(run.text), rec.nominalIntervalMin);
      expect(extracted).toEqual(rec);
      const reenc = await encodeModel(JSON.stringify(extracted));
      expect(reenc.status).toBe(ST.OK);
      expect(reenc.bytes).toEqual(encRes.bytes);

      // Record benchmark stats
      const fhirJsonBytes = run.outputBytes;
      const deflateBytes = deflateRawSync(new TextEncoder().encode(run.text), {
        level: 9,
      }).length;
      rows.push({
        name,
        readings: rec.readings.length,
        precision: rec.timePrecision,
        fhirBytes: fhirJsonBytes,
        deflateBytes,
        codecBytes: encRes.bytes.length,
        cardBytes: card.length,
        qrVersion: qr.version,
        decodeMs: run.milliseconds,
      });
    });
  }

  test("t1d-variable-14d exhibits all 5 TIR bands, elevated GMI and CV, and ~94% wear", async () => {
    const rec = await loadExample("t1d-variable-14d");
    const m = computeSummaryMetrics(rec);
    expect(m.veryLowPctTenths).toBeGreaterThan(0);
    expect(m.lowPctTenths).toBeGreaterThan(0);
    expect(m.targetPctTenths).toBeGreaterThan(0);
    expect(m.highPctTenths).toBeGreaterThan(0);
    expect(m.veryHighPctTenths).toBeGreaterThan(0);
    expect(m.gmiPctTenths).toBeGreaterThanOrEqual(70); // >= 7.0%
    expect(m.cvPctTenths).toBeGreaterThanOrEqual(360); // >= 36.0%
    expect(m.sensorActivePctTenths).toBeGreaterThanOrEqual(920);
    expect(m.sensorActivePctTenths).toBeLessThanOrEqual(960);
  });

  test("clinic-3d-compact fits a compact QR code (<= Version 16)", () => {
    const row = rows.find((r) => r.name === "clinic-3d-compact");
    expect(row).toBeDefined();
    expect(row!.qrVersion).toBeLessThanOrEqual(16);
  });

  test("clinic-3d-hybrid-shl fits comfortably in a crisp <= Version 18 QR code", () => {
    const row = rows.find((r) => r.name === "clinic-3d-hybrid-shl");
    expect(row).toBeDefined();
    expect(row!.qrVersion).toBeLessThanOrEqual(18);
  });

  test("print benchmark comparison table", () => {
    console.log(`\ncgm-agp.wasm: ${wasmBytes.length} bytes | SHA-256: ${wasmShaHex}`);
    console.log(
      "| Sample | Readings | Precision | FHIR JSON B | DEFLATE B | Codec B | SHA-256 Card B | QR Ver-L | vs FHIR | vs DEFLATE | Decode ms |",
    );
    console.log(
      "|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|",
    );
    for (const r of rows) {
      const vsFhir = `${Math.round(r.fhirBytes / r.cardBytes).toLocaleString()}x`;
      const vsDefl = `${(r.deflateBytes / r.cardBytes).toFixed(1)}x`;
      console.log(
        `| ${r.name} | ${r.readings} | ${r.precision} | ${r.fhirBytes} | ${r.deflateBytes} | ${r.codecBytes} | ${r.cardBytes} | V${r.qrVersion} | ${vsFhir} | ${vsDefl} | ${r.decodeMs.toFixed(1)} |`,
      );
    }
  });
});

describe("edge cases", () => {
  test("minimal 1-reading record with no patient and no device", async () => {
    const rec: CgmRecord = {
      utcOffset: "+00:00",
      timePrecision: "minute",
      nominalIntervalMin: 5,
      readings: [{ time: "2024-02-29T12:00+00:00", mgdl: 100 }],
    };
    const e = await encodeModel(JSON.stringify(rec));
    expect(e.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, e.bytes);
    expect(run.bundle.entry[0].resource).toEqual({ resourceType: "Patient", id: "0" });
    expect(run.bundle.entry.some((x: any) => x.resource.resourceType === "Device")).toBe(false);
    assertSummaryMatches(run.bundle, rec);
    expect(getObs(run.bundle, "cv").valueQuantity.value).toBe(0);
    expect(getObs(run.bundle, "days-of-wear").valueQuantity.value).toBe(1);
    expect(getObs(run.bundle, "sensor-active-percentage").valueQuantity.value).toBe(100);
  });

  test("leap day, year boundary, half-hour UTC offset, physiological extremes, multi-day gap, 15-min interval, unicode names", async () => {
    const rec: CgmRecord = {
      patient: { family: "O'Brien", given: ["José", "María"], birthDate: "1900-01-01" },
      device: { name: "Libre 3 \"Sensor\"", serialNumber: "SN-2024\\A" },
      utcOffset: "+05:30",
      timePrecision: "minute",
      nominalIntervalMin: 15,
      readings: [
        { time: "2024-02-28T23:45+05:30", mgdl: 20 },
        { time: "2024-02-29T00:00+05:30", mgdl: 600 },
        { time: "2024-03-01T00:00+05:30", mgdl: 110 },
        { time: "2024-12-31T23:45+05:30", mgdl: 115 },
        { time: "2025-01-01T00:00+05:30", mgdl: 120 },
      ],
    };
    // Also scramble JSON key order so readings comes first!
    const scrambledJson = JSON.stringify({
      readings: rec.readings,
      device: rec.device,
      nominalIntervalMin: rec.nominalIntervalMin,
      timePrecision: rec.timePrecision,
      patient: rec.patient,
      utcOffset: rec.utcOffset,
    });
    const e = await encodeModel(scrambledJson);
    expect(e.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, e.bytes);
    expect(fromBundle(run.bundle, 15)).toEqual(rec);
    assertSummaryMatches(run.bundle, rec);
  });

  test("extreme negative/positive UTC offsets (-12:00 and +14:00) in second precision", async () => {
    for (const utcOffset of ["-12:00", "+14:00"]) {
      const rec: CgmRecord = {
        utcOffset,
        timePrecision: "second",
        nominalIntervalMin: 5,
        readings: [
          { time: `2024-08-01T00:00:00${utcOffset}`, mgdl: 95 },
          { time: `2024-08-01T00:05:01${utcOffset}`, mgdl: 98 },
          { time: `2024-08-01T00:09:59${utcOffset}`, mgdl: 102 },
        ],
      };
      const e = await encodeModel(JSON.stringify(rec));
      expect(e.status).toBe(ST.OK);
      const run = await runCodec(wasmMod, e.bytes);
      expect(fromBundle(run.bundle, 5)).toEqual(rec);
    }
  });

  test("1-reading record with minimal 1A shlink & non-https/non-43-char fallback key round-trips cleanly", async () => {
    const rec: CgmRecord = {
      utcOffset: "+00:00",
      timePrecision: "minute",
      nominalIntervalMin: 5,
      readings: [{ time: "2026-04-12T08:00+00:00", mgdl: 112 }],
      shlink: {
        url: "http://localhost:8080/shl/cgm-trace",
        key: "short-test-key",
      },
    };
    const e = await encodeModel(JSON.stringify(rec));
    expect(e.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, e.bytes);
    expect(run.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
    expect(run.shlink).toEqual(rec.shlink);
    expect(fromBundle(JSON.parse(run.text), 5)).toEqual(rec);
    assertSummaryMatches(run.bundle, rec);
  });

  test("shlink rejects malformed JSON & non-canonical wire encodings cleanly", async () => {
    const base = {
      utcOffset: "+00:00",
      timePrecision: "minute",
      nominalIntervalMin: 5,
      readings: [{ time: "2026-04-12T08:00+00:00", mgdl: 112 }],
    };
    const badJson = [
      JSON.stringify({ ...base, shlink: {} }),
      JSON.stringify({ ...base, shlink: { url: "https://example.org/a" } }),
      JSON.stringify({ ...base, shlink: { key: "abc" } }),
      JSON.stringify({ ...base, shlink: { url: "https://example.org/a", key: "abc", exp: -1 } }),
      JSON.stringify({ ...base, shlink: { url: "https://example.org/a", key: "abc", exp: 1.5 } }),
      JSON.stringify({ ...base, shlink: { url: "https://example.org/a", key: "abc", extra: "x" } }),
    ];
    for (const s of badJson) {
      expect((await encodeModel(s)).status).toBe(ST.MALFORMED);
    }

    // Non-canonical wire: https:// without SHL_FLAG_HTTPS bit set
    // bare has [MAGIC_V1, 0x00 (empty pool), flags, ...rest]
    const bare = (await encodeModel(JSON.stringify(base))).bytes;
    const enc = new TextEncoder();
    const rawPool = (...strs: string[]) => {
      const parts: number[] = [];
      for (const s of strs) parts.push(...enc.encode(s), 0);
      return [parts.length, ...parts];
    };

    const nonCanonHttps = new Uint8Array([
      bare[0]!,
      ...rawPool("https://a.example"),
      bare[2]! | 0x20, // FLAG_HAS_SHLINK
      ...bare.subarray(3),
      0x00, // sflags without HTTPS bit
      3,
      ...enc.encode("key"),
    ]);
    expect((await decodeInput(nonCanonHttps)).status).toBe(ST.MALFORMED);

    // Non-canonical wire: 43-char canonical base64url key without SHL_FLAG_RAW_KEY32 bit
    const b64Key = "Y2dtLWFncC0yMDI2LWxpYnJlMTRkLW1sZHNhNjUtayE";
    const nonCanonKey = new Uint8Array([
      bare[0]!,
      ...rawPool("a.example"),
      bare[2]! | 0x20,
      ...bare.subarray(3),
      0x10, // HTTPS set, RAW_KEY32 clear
      43,
      ...enc.encode(b64Key),
    ]);
    expect((await decodeInput(nonCanonKey)).status).toBe(ST.MALFORMED);

    // Reserved sflags bit set
    const badSflags = new Uint8Array([
      bare[0]!,
      ...rawPool("a.example"),
      bare[2]! | 0x20,
      ...bare.subarray(3),
      0x80,
      3,
      ...enc.encode("key"),
    ]);
    expect((await decodeInput(badSflags)).status).toBe(ST.MALFORMED);

    // Extra unconsumed string in pool -> MALFORMED
    const extraPool = new Uint8Array([
      bare[0]!,
      ...rawPool("extra"),
      ...bare.subarray(2),
    ]);
    expect((await decodeInput(extraPool)).status).toBe(ST.MALFORMED);

    // Reserved pool mode 3 -> UNSUPPORTED
    const badPoolMode = new Uint8Array([
      bare[0]!,
      (3 << 6) | 2,
      0x61,
      0x00,
      ...bare.subarray(2),
    ]);
    expect((await decodeInput(badPoolMode)).status).toBe(ST.UNSUPPORTED);
  });
});

describe("malformed, corrupted, truncated, and fuzz inputs (0 WASM traps)", () => {
  test("header version & truncation checks", async () => {
    const rec = await loadExample("clinic-3d-compact");
    const valid = (await encodeModel(JSON.stringify(rec))).bytes;

    // Empty input
    expect((await decodeInput(new Uint8Array())).status).toBe(ST.MALFORMED);
    // Version 0 -> MALFORMED
    const v0 = valid.slice();
    v0[0] = 0x00;
    expect((await decodeInput(v0)).status).toBe(ST.MALFORMED);
    // Version 2 -> UNSUPPORTED
    const v2 = valid.slice();
    v2[0] = 0x02;
    expect((await decodeInput(v2)).status).toBe(ST.UNSUPPORTED);
    // Trailing zero byte -> non-canonical -> MALFORMED
    const padded = new Uint8Array(valid.length + 1);
    padded.set(valid);
    expect((await decodeInput(padded)).status).toBe(ST.MALFORMED);
    // Flip predictor bit in structured header flags -> non-canonical -> MALFORMED
    const poolHdr = valid[1]!;
    const poolLen = poolHdr === 0 ? 0 : (poolHdr & 0x3f);
    const flagsOff = 2 + poolLen; // valid for clinic-3d-compact whose poolLen < 63
    const badPred = valid.slice();
    badPred[flagsOff]! ^= 0x02;
    expect((await decodeInput(badPred)).status).toBe(ST.MALFORMED);

    // Every truncation of the packed SHA-256 card is rejected by the card's 2-byte SHA-256 check
    const packedCard = pack({ codec: { sha256: wasmSha }, input: valid });
    for (let len = 0; len < packedCard.length; len++) {
      expect(() => parse(packedCard.subarray(0, len))).toThrow();
    }

    // Every header truncation fails with MALFORMED, and every body truncation never traps
    // (any prefix that decodes as ST.OK is a valid canonical encoding of a different series)
    for (let len = 0; len < valid.length; len++) {
      const sub = valid.subarray(0, len);
      const res = await decodeInput(sub);
      if (len < 13) {
        expect(res.status).toBe(ST.MALFORMED);
      } else if (res.status === ST.OK) {
        const b = JSON.parse(res.text);
        const re = await encodeModel(JSON.stringify(fromBundle(b, rec.nominalIntervalMin)));
        expect(re.status).toBe(ST.OK);
        expect(re.bytes).toEqual(sub);
      } else {
        expect([ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
      }
    }
  }, 30000);

  test("single-byte mutations across a valid card: zero traps, any accepted card is canonical", async () => {
    const rec = await loadExample("clinic-3d-compact");
    const valid = (await encodeModel(JSON.stringify(rec))).bytes;
    for (let i = 0; i < valid.length; i += 7) {
      const mut = valid.slice();
      mut[i] ^= 0x5a;
      const d = await decodeInput(mut);
      if (d.status === ST.OK) {
        const b = JSON.parse(d.text);
        const re = await encodeModel(JSON.stringify(fromBundle(b, rec.nominalIntervalMin)));
        expect(re.status).toBe(ST.OK);
        expect(re.bytes).toEqual(mut);
      } else {
        expect([ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(d.status);
      }
    }
  }, 30000);

  test("500 deterministic random-byte fuzz inputs never trap", async () => {
    let seed = 0x12345678;
    const nextByte = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 24) & 0xff;
    };
    for (let k = 0; k < 500; k++) {
      const len = k % 256;
      const buf = new Uint8Array(len);
      for (let i = 0; i < len; i++) buf[i] = nextByte();
      const res = await decodeInput(buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
      // Also fuzz shc_encode with arbitrary bytes
      const eres = await encodeModel(new TextDecoder().decode(buf));
      expect([ST.MALFORMED, ST.LIMIT]).toContain(eres.status);
    }
  }, 30000);

  test("shc_encode rejects invalid CgmRecord JSON cleanly", async () => {
    const badInputs = [
      "{}",
      "[]",
      "not json",
      JSON.stringify({ utcOffset: "-00:00", timePrecision: "minute", nominalIntervalMin: 5, readings: [{ time: "2024-08-01T00:00-00:00", mgdl: 100 }] }),
      JSON.stringify({ utcOffset: "+00:00", timePrecision: "hour", nominalIntervalMin: 5, readings: [{ time: "2024-08-01T00:00+00:00", mgdl: 100 }] }),
      JSON.stringify({ utcOffset: "+00:00", timePrecision: "minute", nominalIntervalMin: 0, readings: [{ time: "2024-08-01T00:00+00:00", mgdl: 100 }] }),
      JSON.stringify({ utcOffset: "+00:00", timePrecision: "minute", nominalIntervalMin: 5, readings: [] }),
      JSON.stringify({ utcOffset: "+00:00", timePrecision: "minute", nominalIntervalMin: 5, readings: [{ time: "2024-08-01T00:00+00:00", mgdl: 19 }] }),
      JSON.stringify({ utcOffset: "+00:00", timePrecision: "minute", nominalIntervalMin: 5, readings: [{ time: "2024-08-01T00:00+00:00", mgdl: 601 }] }),
      JSON.stringify({ utcOffset: "+00:00", timePrecision: "minute", nominalIntervalMin: 5, readings: [{ time: "2024-08-01T00:00+00:00", mgdl: 100.5 }] }),
      JSON.stringify({ utcOffset: "+00:00", timePrecision: "minute", nominalIntervalMin: 5, readings: [{ time: "2024-08-01T00:05+00:00", mgdl: 100 }, { time: "2024-08-01T00:05+00:00", mgdl: 101 }] }),
      JSON.stringify({ utcOffset: "+00:00", timePrecision: "minute", nominalIntervalMin: 5, readings: [{ time: "2024-08-01T00:05+00:00", mgdl: 100 }, { time: "2024-08-01T00:00+00:00", mgdl: 101 }] }),
      JSON.stringify({ utcOffset: "-05:00", timePrecision: "minute", nominalIntervalMin: 5, readings: [{ time: "2024-08-01T00:00+00:00", mgdl: 100 }] }),
      JSON.stringify({ utcOffset: "+00:00", timePrecision: "minute", nominalIntervalMin: 5, readings: [{ time: "2023-02-29T00:00+00:00", mgdl: 100 }] }),
      JSON.stringify({ patient: {}, utcOffset: "+00:00", timePrecision: "minute", nominalIntervalMin: 5, readings: [{ time: "2024-08-01T00:00+00:00", mgdl: 100 }] }),
      JSON.stringify({ extra: 1, utcOffset: "+00:00", timePrecision: "minute", nominalIntervalMin: 5, readings: [{ time: "2024-08-01T00:00+00:00", mgdl: 100 }] }),
      JSON.stringify({ utcOffset: "+00:00", timePrecision: "minute", nominalIntervalMin: 5, readings: [{ time: "2024-08-01T00:00+00:00", mgdl: 100 }] }) + " trailing",
    ];
    for (const s of badInputs) {
      const res = await encodeModel(s);
      expect(res.status).toBe(ST.MALFORMED);
    }
  });
});
