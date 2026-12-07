/**
 * cgm-agp.test.ts — Full verification & benchmark suite for the Full FHIR Lockdown
 * cgm-agp content-addressed (0x00 || sha256(wasm)) dense QR codec.
 */

import { describe, expect, test } from "bun:test";
import { deflateRawSync } from "node:zlib";
import { pack, parse } from "../../src/card.ts";
import { callCodecExport, hex, readCodecInfo, runCodec, sha256, validateBundle } from "../../src/host.ts";
import { bytesToDigits, digitsToBytes, toQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { BUDGET_STEPS } from "./budget.ts";
import { canProjectCgmBundle, fromBundle } from "./from-bundle.ts";
import { fitToBudget, orderBudgetStepsByRisk } from "../../src/budget.ts";
import { FromBundleSafetyError } from "../../src/from-bundle.ts";
import { qrVersionForBytes } from "../../src/transport.ts";
import type { CgmCardContents, Shc2CgmAgpDevice, Shc2CgmAgpPatient } from "./model.d.ts";
import {
  buildCgmCardContents,
  CGM_PROVENANCE_TAG,
  computeSummaryMetrics,
  extractReadings,
  inferPrecisionAndInterval,
  LOINC_SYSTEM,
  SHC2_CGM_PROFILES,
} from "./test-helpers.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const wasmBytes = new Uint8Array(await Bun.file(new URL("./cgm-agp.wasm", import.meta.url)).arrayBuffer());
const wasmMod = await WebAssembly.compile(wasmBytes);
const wasmSha = await sha256(wasmBytes);
const wasmShaHex = hex(wasmSha);

const encodeCard = (cardJson: string) => callCodecExport(wasmMod, "shc_encode", cardJson);
const decodeInput = (input: Uint8Array) => callCodecExport(wasmMod, "shc_decode", input);

const EXAMPLE_NAMES = [
  "libre-14d",
  "libre-7d-exact",
  "t1d-variable-14d",
  "clinic-3d-compact",
  "clinic-3d-hybrid-shl",
] as const;

async function loadExampleText(name: string): Promise<string> {
  const url = new URL(`./examples/${name}.json`, import.meta.url);
  return Bun.file(url).text();
}

async function loadExample(name: string): Promise<CgmCardContents> {
  return JSON.parse(await loadExampleText(name)) as CgmCardContents;
}

function getObs(bundle: any, id: string): any {
  const e = bundle.entry.find((x: any) => x.resource?.id === id);
  if (!e) throw new Error(`Missing resource with id=${id}`);
  return e.resource;
}

function assertSummaryMatches(bundle: any, input: CgmCardContents) {
  const want = computeSummaryMetrics(input);

  // Every codec-computed AGP summary Observation MUST carry closed meta.profile AND codec-derived meta.tag
  const summaryMeta: [string, string][] = [
    ["cgm-summary", SHC2_CGM_PROFILES.summary],
    ["mean-glucose-mass-per-volume", SHC2_CGM_PROFILES.meanGlucose],
    ["times-in-ranges", SHC2_CGM_PROFILES.timesInRanges],
    ["gmi", SHC2_CGM_PROFILES.gmi],
    ["cv", SHC2_CGM_PROFILES.cv],
    ["days-of-wear", SHC2_CGM_PROFILES.daysOfWear],
    ["sensor-active-percentage", SHC2_CGM_PROFILES.sensorActivePercentage],
  ];
  for (const [sid, prof] of summaryMeta) {
    const sObs = getObs(bundle, sid);
    expect(sObs.meta?.profile).toEqual([prof]);
    expect(sObs.meta?.tag).toEqual([CGM_PROVENANCE_TAG]);
  }

  const panel = getObs(bundle, "cgm-summary");
  expect(panel.status).toBe("final");
  expect(panel.code.coding[0]).toEqual({
    system: LOINC_SYSTEM,
    code: "107931-8",
    display: "Continuous glucose monitoring summary panel - Reporting Period",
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
  expect(meanObs.code.coding.some((c: any) => c.system === LOINC_SYSTEM && c.code === "97507-8")).toBe(true);
  expect(meanObs.valueQuantity.value).toBe(want.meanMgDlTenths / 10);
  expect(meanObs.valueQuantity.unit).toBe("mg/dl");
  expect(meanObs.valueQuantity.code).toBe("mg/dL");

  const tirObs = getObs(bundle, "times-in-ranges");
  expect(tirObs.code.coding.some((c: any) => c.system === LOINC_SYSTEM && c.code === "106793-3")).toBe(true);
  expect(tirObs.component.length).toBe(5);
  const compVal = (code: string) =>
    tirObs.component.find((c: any) =>
      c.code.coding.some((k: any) => k.system === LOINC_SYSTEM && k.code === code),
    )?.valueQuantity?.value;
  expect(compVal("104642-4")).toBe(want.veryLowPctTenths / 10);
  expect(compVal("104641-6")).toBe(want.lowPctTenths / 10);
  expect(compVal("97510-2")).toBe(want.targetPctTenths / 10);
  expect(compVal("104640-8")).toBe(want.highPctTenths / 10);
  expect(compVal("104639-0")).toBe(want.veryHighPctTenths / 10);
  const tirSum =
    (want.veryLowPctTenths +
      want.lowPctTenths +
      want.targetPctTenths +
      want.highPctTenths +
      want.veryHighPctTenths) /
    10;
  expect(Math.abs(tirSum - 100)).toBeLessThanOrEqual(0.21);

  const gmiObs = getObs(bundle, "gmi");
  expect(gmiObs.code.coding.some((c: any) => c.system === LOINC_SYSTEM && c.code === "97506-0")).toBe(true);
  expect(gmiObs.valueQuantity.value).toBe(want.gmiPctTenths / 10);
  expect(gmiObs.valueQuantity.code).toBe("%");

  const cvObs = getObs(bundle, "cv");
  expect(cvObs.code.coding.some((c: any) => c.system === LOINC_SYSTEM && c.code === "104638-2")).toBe(true);
  expect(cvObs.valueQuantity.value).toBe(want.cvPctTenths / 10);
  expect(cvObs.valueQuantity.code).toBe("%");

  const wearObs = getObs(bundle, "days-of-wear");
  expect(wearObs.code.coding.some((c: any) => c.system === LOINC_SYSTEM && c.code === "104636-6")).toBe(true);
  expect(wearObs.valueQuantity.value).toBe(want.daysOfWear);
  expect(wearObs.valueQuantity.unit).toBe("days");
  expect(wearObs.valueQuantity.code).toBe("d");

  const activeObs = getObs(bundle, "sensor-active-percentage");
  expect(activeObs.code.coding.some((c: any) => c.system === LOINC_SYSTEM && c.code === "104637-4")).toBe(true);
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
      profileHints: [
        SHC2_CGM_PROFILES.bundle,
        "http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-summary",
      ],
      maxMemoryPages: 512,
      hasEncode: true,
    });
  });
});

describe("showcase samples: Full FHIR Lockdown lossless round-trip & benchmarks", () => {
  const rows: {
    name: string;
    readings: number;
    precision: string;
    fhirBytes: number;
    deflateBytes: number;
    codecBytes: number;
    cardBytes: number;
    qrVersion: number;
    encodeMs: number;
    decodeMs: number;
  }[] = [];

  for (const name of EXAMPLE_NAMES) {
    test(`${name}: exact SHA-256 card round-trip, bit-for-bit idempotence & HL7 CGM IG 1.0.0 summary verification`, async () => {
      const jsonText = await loadExampleText(name);
      const cardIn = JSON.parse(jsonText) as CgmCardContents;
      const origReadings = extractReadings(cardIn);
      const inferred = inferPrecisionAndInterval(origReadings.map((r) => r.time));
      const origPat = cardIn.bundle.entry.find((e) => e.resource.resourceType === "Patient")?.resource as
        | Shc2CgmAgpPatient
        | undefined;
      const origDev = cardIn.bundle.entry.find((e) => e.resource.resourceType === "Device")?.resource as
        | Shc2CgmAgpDevice
        | undefined;

      // 1. Encode closed FHIR card contents -> compact codec bytes
      const encRes = await encodeCard(jsonText);
      expect(encRes.status, encRes.text).toBe(ST.OK);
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

      // 5. Decode via official host runCodec() — ALWAYS emits canonical { bundle, shlink? } envelope
      const run = await runCodec(wasmMod, parsed.input);
      expect(run.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
      const bundle = run.bundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.meta?.profile).toEqual([SHC2_CGM_PROFILES.bundle]);
      expect(bundle.type).toBe("collection");
      if (cardIn.shlink) {
        expect(run.shlink).toEqual(cardIn.shlink);
      } else {
        expect(run.shlink).toBeUndefined();
      }

      // Check Patient & Device
      const pat = bundle.entry[0].resource;
      expect(pat.resourceType).toBe("Patient");
      expect(pat.id).toBe("0");
      expect(pat.meta?.profile).toEqual([SHC2_CGM_PROFILES.patient]);
      if (origPat?.name) expect(pat.name).toEqual(origPat.name);
      if (origPat?.birthDate) expect(pat.birthDate).toBe(origPat.birthDate);
      if (origPat?.gender) expect(pat.gender).toBe(origPat.gender);
      if (origPat?.identifier) expect(pat.identifier).toEqual(origPat.identifier);

      if (origDev) {
        const dev = bundle.entry[1].resource;
        expect(dev.resourceType).toBe("Device");
        expect(dev.id).toBe("1");
        expect(dev.meta?.profile).toEqual([SHC2_CGM_PROFILES.device]);
        expect(dev.identifier).toEqual(origDev.identifier);
        expect(dev.deviceName).toEqual(origDev.deviceName);
        if (origDev.serialNumber) expect(dev.serialNumber).toBe(origDev.serialNumber);
      }

      // 6. Verify all 7 deterministic HL7 CGM IG 1.0.0 Summary Observations
      assertSummaryMatches(bundle, cardIn);

      // 7. Verify 100% bit-exact lossless recovery of EVERY reading's timestamp & mg/dL
      const gluObs = bundle.entry
        .map((e: any) => e.resource)
        .filter(
          (r: any) =>
            r.resourceType === "Observation" &&
            r.code?.coding?.some((c: any) => c.system === LOINC_SYSTEM && c.code === "99504-3"),
        );
      expect(gluObs.length).toBe(origReadings.length);
      for (let i = 0; i < origReadings.length; i++) {
        const o = gluObs[i];
        const want = origReadings[i]!;
        expect(o.id).toBe(`g-${i}`);
        expect(o.meta).toEqual({ profile: [SHC2_CGM_PROFILES.sensorReading] });
        expect(o.effectiveDateTime).toBe(want.time);
        expect(o.effectiveDateTime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
        expect(o.valueQuantity.value).toBe(want.mgdl);
        expect(o.valueQuantity.unit).toBe("mg/dl");
        expect(o.valueQuantity.code).toBe("mg/dL");
        expect(o.subject).toEqual({ reference: "resource:0" });
        if (origDev) expect(o.device).toEqual({ reference: "resource:1" });
      }

      // 8. Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire directly!
      const reenc = await encodeCard(run.text);
      expect(reenc.status, reenc.text).toBe(ST.OK);
      expect(reenc.bytes).toEqual(encRes.bytes);

      // Record benchmark stats
      const fhirJsonBytes = run.outputBytes;
      const deflateBytes = deflateRawSync(new TextEncoder().encode(run.text), {
        level: 9,
      }).length;
      rows.push({
        name,
        readings: origReadings.length,
        precision: inferred.timePrecision,
        fhirBytes: fhirJsonBytes,
        deflateBytes,
        codecBytes: encRes.bytes.length,
        cardBytes: card.length,
        qrVersion: qr.version,
        encodeMs: encRes.milliseconds,
        decodeMs: run.milliseconds,
      });
    });
  }

  test("t1d-variable-14d exhibits all 5 TIR bands, elevated GMI and CV, and ~94% wear", async () => {
    const card = await loadExample("t1d-variable-14d");
    const m = computeSummaryMetrics(card);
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

  test("libre-14d (4,019 readings FHIR Bundle) encodes in < 250 ms", async () => {
    const text = await loadExampleText("libre-14d");
    const enc = await encodeCard(text);
    expect(enc.status).toBe(ST.OK);
    expect(enc.milliseconds).toBeLessThan(250);
  });

  test("clinic-3d-compact fits a compact QR code (<= Version 16)", () => {
    const row = rows.find((r) => r.name === "clinic-3d-compact");
    expect(row).toBeDefined();
    expect(row!.qrVersion).toBeLessThanOrEqual(16);
  });

  test("clinic-3d-hybrid-shl fits comfortably in a crisp <= Version 19 QR code", () => {
    const row = rows.find((r) => r.name === "clinic-3d-hybrid-shl");
    expect(row).toBeDefined();
    expect(row!.qrVersion).toBeLessThanOrEqual(19);
  });

  test("print benchmark comparison table", () => {
    console.log(`\ncgm-agp.wasm: ${wasmBytes.length} bytes | SHA-256: ${wasmShaHex}`);
    console.log(
      "| Sample | Readings | Precision | FHIR JSON B | DEFLATE B | Codec B | SHA-256 Card B | QR Ver-L | vs FHIR | vs DEFLATE | Encode ms | Decode ms |",
    );
    console.log("|---|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
    for (const r of rows) {
      const vsFhir = `${Math.round(r.fhirBytes / r.cardBytes).toLocaleString()}x`;
      const vsDefl = `${(r.deflateBytes / r.cardBytes).toFixed(1)}x`;
      console.log(
        `| ${r.name} | ${r.readings} | ${r.precision} | ${r.fhirBytes} | ${r.deflateBytes} | ${r.codecBytes} | ${r.cardBytes} | V${r.qrVersion} | ${vsFhir} | ${vsDefl} | ${r.encodeMs.toFixed(1)} | ${r.decodeMs.toFixed(1)} |`,
      );
    }
  });
});

describe("edge cases & budget steps", () => {
  test("minimal 1-reading Bundle with bare Patient, no Device, and Z offset normalizes to +00:00", async () => {
    const card = buildCgmCardContents({
      readings: [{ time: "2024-02-29T12:00:00Z", mgdl: 100 }],
    });
    const e = await encodeCard(JSON.stringify(card));
    expect(e.status, e.text).toBe(ST.OK);
    const run = await runCodec(wasmMod, e.bytes);
    expect(run.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
    expect(run.bundle.entry[0].resource).toEqual({
      resourceType: "Patient",
      id: "0",
      meta: { profile: [SHC2_CGM_PROFILES.patient] },
    });
    expect(run.bundle.entry.some((x: any) => x.resource.resourceType === "Device")).toBe(false);
    assertSummaryMatches(run.bundle, card);
    expect(getObs(run.bundle, "g-0").effectiveDateTime).toBe("2024-02-29T12:00:00+00:00");
    expect(getObs(run.bundle, "cv").valueQuantity.value).toBe(0);
    expect(getObs(run.bundle, "days-of-wear").valueQuantity.value).toBe(1);
    expect(getObs(run.bundle, "sensor-active-percentage").valueQuantity.value).toBe(100);

    // Bit-for-bit idempotent
    const re = await encodeCard(run.text);
    expect(re.status).toBe(ST.OK);
    expect(re.bytes).toEqual(e.bytes);
  });

  test("full metadata, leap day, unicode names, +05:30 offset, scrambled key order, and relative Patient/id + Device/id refs", async () => {
    const card = buildCgmCardContents({
      identifier: { system: "urn:ietf:rfc:3986", value: "urn:uuid:11111111-2222-4333-8444-555555555555" },
      timestamp: "2025-01-01T00:05:00+05:30",
      patient: {
        identifier: [{ system: "https://hospital.example/mrn", value: "MRN-4242" }],
        name: [{ family: "O'Brien", given: ["José", "María"] }],
        gender: "female",
        birthDate: "1900-01-01",
      },
      device: {
        identifier: [{ system: "https://abbott.example/devices", value: "SN-2024\\A" }],
        udiCarrier: [{ deviceIdentifier: "00357599818015", carrierHRF: "(01)00357599818015(21)SN-2024" }],
        manufacturer: "Abbott Diabetes Care",
        serialNumber: "SN-2024\\A",
        modelNumber: "Libre 3",
        deviceName: [{ name: 'Libre 3 "Sensor"' }],
      },
      readings: [
        { time: "2024-02-28T23:45:00+05:30", mgdl: 20 },
        { time: "2024-02-29T00:00:00+05:30", mgdl: 600 },
        { time: "2024-03-01T00:00:00+05:30", mgdl: 110 },
        { time: "2024-12-31T23:45:00+05:30", mgdl: 115 },
        { time: "2025-01-01T00:00:00+05:30", mgdl: 120 },
      ],
    });

    // Put readings BEFORE Patient and Device, use relative refs, and put resourceType LAST in objects!
    const patEntry = card.bundle.entry[0]!;
    const devEntry = card.bundle.entry[1]!;
    const readingEntries = card.bundle.entry.slice(2).map((e) => {
      const r: any = e.resource;
      return {
        resource: {
          valueQuantity: r.valueQuantity,
          effectiveDateTime: r.effectiveDateTime,
          device: { reference: "Device/1" },
          subject: { reference: "Patient/0" },
          code: r.code,
          category: r.category,
          status: r.status,
          id: r.id,
          resourceType: "Observation",
        },
        fullUrl: e.fullUrl,
      };
    });
    const scrambled = {
      bundle: {
        entry: [...readingEntries, devEntry, patEntry],
        timestamp: card.bundle.timestamp,
        type: "collection",
        identifier: card.bundle.identifier,
        resourceType: "Bundle",
      },
    };

    const e = await encodeCard(JSON.stringify(scrambled));
    expect(e.status, e.text).toBe(ST.OK);
    const run = await runCodec(wasmMod, e.bytes);
    expect(run.bundle.identifier).toEqual(card.bundle.identifier);
    expect(run.bundle.timestamp).toBe(card.bundle.timestamp);
    assertSummaryMatches(run.bundle, card);

    const re = await encodeCard(run.text);
    expect(re.status).toBe(ST.OK);
    expect(re.bytes).toEqual(e.bytes);
  });

  test("extreme negative/positive UTC offsets (-12:00 and +14:00) in second precision", async () => {
    for (const utcOffset of ["-12:00", "+14:00"]) {
      const card = buildCgmCardContents({
        readings: [
          { time: `2024-08-01T00:00:00${utcOffset}`, mgdl: 95 },
          { time: `2024-08-01T00:05:01${utcOffset}`, mgdl: 98 },
          { time: `2024-08-01T00:09:59${utcOffset}`, mgdl: 102 },
        ],
      });
      const e = await encodeCard(JSON.stringify(card));
      expect(e.status, e.text).toBe(ST.OK);
      const run = await runCodec(wasmMod, e.bytes);
      assertSummaryMatches(run.bundle, card);
      const re = await encodeCard(run.text);
      expect(re.status).toBe(ST.OK);
      expect(re.bytes).toEqual(e.bytes);
    }
  });

  test("1-reading record with minimal shlink & non-https/non-43-char fallback key round-trips cleanly", async () => {
    const card = buildCgmCardContents({
      readings: [{ time: "2026-04-12T08:00:00+00:00", mgdl: 112 }],
      shlink: {
        url: "http://localhost:8080/shl/cgm-trace",
        key: "short-test-key",
      },
    });
    const e = await encodeCard(JSON.stringify(card));
    expect(e.status, e.text).toBe(ST.OK);
    const run = await runCodec(wasmMod, e.bytes);
    expect(run.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
    expect(run.shlink).toEqual(card.shlink);
    assertSummaryMatches(run.bundle, card);
    const re = await encodeCard(run.text);
    expect(re.status).toBe(ST.OK);
    expect(re.bytes).toEqual(e.bytes);
  });

  test("tampered codec-derived AGP summary Observations are rejected cleanly", async () => {
    const card = buildCgmCardContents({
      readings: [
        { time: "2026-05-01T08:00:00-05:00", mgdl: 100 },
        { time: "2026-05-01T08:05:00-05:00", mgdl: 110 },
      ],
    });
    const enc = await encodeCard(JSON.stringify(card));
    expect(enc.status).toBe(ST.OK);
    const dec = await decodeInput(enc.bytes);
    expect(dec.status).toBe(ST.OK);

    // 1. Tamper mean glucose value
    const badMean = JSON.parse(dec.text);
    getObs(badMean.bundle, "mean-glucose-mass-per-volume").valueQuantity.value = 150.0;
    expect((await encodeCard(JSON.stringify(badMean))).status).toBe(ST.MALFORMED);

    // 2. Tamper effectivePeriod.end
    const badPeriod = JSON.parse(dec.text);
    getObs(badPeriod.bundle, "cgm-summary").effectivePeriod.end = "2026-05-01T08:10:00-05:00";
    expect((await encodeCard(JSON.stringify(badPeriod))).status).toBe(ST.MALFORMED);

    // 3. Tamper TIR component
    const badTir = JSON.parse(dec.text);
    getObs(badTir.bundle, "times-in-ranges").component[2].valueQuantity.value = 99.0;
    expect((await encodeCard(JSON.stringify(badTir))).status).toBe(ST.MALFORMED);

    // 4. Tamper GMI
    const badGmi = JSON.parse(dec.text);
    getObs(badGmi.bundle, "gmi").valueQuantity.value = 9.9;
    expect((await encodeCard(JSON.stringify(badGmi))).status).toBe(ST.MALFORMED);

    // 5. Tamper days-of-wear
    const badDays = JSON.parse(dec.text);
    getObs(badDays.bundle, "days-of-wear").valueQuantity.value = 7;
    expect((await encodeCard(JSON.stringify(badDays))).status).toBe(ST.MALFORMED);
  });

  test("budget steps operate directly on closed FHIR CgmCardContents and strip stale derived summaries", async () => {
    const t1d = await loadExample("t1d-variable-14d");
    // Decode first so the bundle carries all 7 codec-derived summaries
    const enc0 = await encodeCard(JSON.stringify(t1d));
    const dec0 = await decodeInput(enc0.bytes);
    const withSummaries = JSON.parse(dec0.text) as CgmCardContents;

    for (const step of BUDGET_STEPS) {
      const res = step.apply(withSummaries);
      if (res.changed) {
        const enc = await encodeCard(JSON.stringify(res.model));
        expect(enc.status, `step ${step.id} output must encode cleanly: ${enc.text}`).toBe(ST.OK);
        expect(enc.bytes.length).toBeLessThan(enc0.bytes.length);
        // Idempotent
        const res2 = step.apply(res.model);
        expect(res2.changed).toBe(false);
      }
    }
  });

  test("16,384-reading FHIR Bundle fits inside 512 WASM pages without OOM; 16,385 returns LIMIT", async () => {
    const startUtc = Date.UTC(2026, 0, 1, 0, 0, 0);
    const makeBundleJson = (count: number) => {
      const readings: string[] = [];
      for (let i = 0; i < count; i++) {
        const d = new Date(startUtc + i * 5 * 60_000);
        const ts = `${d.toISOString().slice(0, 19)}+00:00`;
        const v = 100 + (i % 2); // constant-ish so wire <= 4096 B!
        readings.push(
          `{"fullUrl":"resource:${i + 1}","resource":{"resourceType":"Observation","id":"g-${i}","status":"final","category":[{"coding":[{"system":"http://terminology.hl7.org/CodeSystem/observation-category","code":"laboratory"}]}],"code":{"coding":[{"system":"http://loinc.org","code":"99504-3"}]},"subject":{"reference":"resource:0"},"effectiveDateTime":"${ts}","valueQuantity":{"value":${v},"unit":"mg/dl","system":"http://unitsofmeasure.org","code":"mg/dL"}}}`,
        );
      }
      return `{"bundle":{"resourceType":"Bundle","type":"collection","entry":[{"fullUrl":"resource:0","resource":{"resourceType":"Patient","id":"0"}},${readings.join(",")}]}}`;
    };

    const json16384 = makeBundleJson(16_384);
    const encOk = await encodeCard(json16384);
    expect(encOk.status, encOk.text).toBe(ST.OK);
    expect(encOk.memoryBytes).toBeLessThanOrEqual(512 * 65536);

    const json16385 = makeBundleJson(16_385);
    const encLim = await encodeCard(json16385);
    expect(encLim.status).toBe(ST.LIMIT);
  }, 15000);

  test("shlink rejects malformed JSON & non-canonical wire encodings cleanly", async () => {
    const base = buildCgmCardContents({
      readings: [{ time: "2026-04-12T08:00:00+00:00", mgdl: 112 }],
    });
    const badJson = [
      JSON.stringify({ ...base, shlink: {} }),
      JSON.stringify({ ...base, shlink: { url: "https://example.org/a" } }),
      JSON.stringify({ ...base, shlink: { key: "abc" } }),
      JSON.stringify({ ...base, shlink: { url: "https://example.org/a", key: "abc", exp: -1 } }),
      JSON.stringify({ ...base, shlink: { url: "https://example.org/a", key: "abc", exp: 1.5 } }),
      JSON.stringify({ ...base, shlink: { url: "https://example.org/a", key: "abc", extra: "x" } }),
    ];
    for (const s of badJson) {
      expect((await encodeCard(s)).status).toBe(ST.MALFORMED);
    }

    const bare = (await encodeCard(JSON.stringify(base))).bytes;
    const enc = new TextEncoder();
    const rawPool = (...strs: string[]) => {
      const parts: number[] = [];
      for (const s of strs) parts.push(...enc.encode(s), 0);
      return [parts.length, ...parts];
    };

    const nonCanonHttps = new Uint8Array([
      bare[0]!,
      ...rawPool("https://a.example"),
      bare[2]! | 0x20,
      ...bare.subarray(3),
      0x00,
      3,
      ...enc.encode("key"),
    ]);
    expect((await decodeInput(nonCanonHttps)).status).toBe(ST.MALFORMED);

    const b64Key = "Y2dtLWFncC0yMDI2LWxpYnJlMTRkLW1sZHNhNjUtayE";
    const nonCanonKey = new Uint8Array([
      bare[0]!,
      ...rawPool("a.example"),
      bare[2]! | 0x20,
      ...bare.subarray(3),
      0x10,
      43,
      ...enc.encode(b64Key),
    ]);
    expect((await decodeInput(nonCanonKey)).status).toBe(ST.MALFORMED);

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

    const extraPool = new Uint8Array([bare[0]!, ...rawPool("extra"), ...bare.subarray(2)]);
    expect((await decodeInput(extraPool)).status).toBe(ST.MALFORMED);

    const badPoolMode = new Uint8Array([bare[0]!, (3 << 6) | 2, 0x61, 0x00, ...bare.subarray(2)]);
    expect((await decodeInput(badPoolMode)).status).toBe(ST.UNSUPPORTED);
  });
});

describe("malformed, corrupted, truncated, and fuzz inputs (0 WASM traps)", () => {
  test("header version & truncation checks", async () => {
    const text = await loadExampleText("clinic-3d-compact");
    const valid = (await encodeCard(text)).bytes;

    expect((await decodeInput(new Uint8Array())).status).toBe(ST.MALFORMED);
    const v0 = valid.slice();
    v0[0] = 0x00;
    expect((await decodeInput(v0)).status).toBe(ST.MALFORMED);
    const v2 = valid.slice();
    v2[0] = 0x02;
    expect((await decodeInput(v2)).status).toBe(ST.UNSUPPORTED);
    const padded = new Uint8Array(valid.length + 1);
    padded.set(valid);
    expect((await decodeInput(padded)).status).toBe(ST.MALFORMED);

    // Flip predictor bit in structured header flags -> non-canonical -> MALFORMED
    const poolHdr = valid[1]!;
    const low6 = poolHdr & 0x3f;
    let poolOff = 2;
    let poolLen = low6;
    if (poolHdr === 0) {
      poolLen = 0;
    } else if (low6 === 63) {
      let extra = 0;
      let shift = 0;
      while (true) {
        const b = valid[poolOff++]!;
        extra |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) break;
        shift += 7;
      }
      poolLen = 63 + extra;
    }
    const flagsOff = poolOff + poolLen;
    const badPred = valid.slice();
    badPred[flagsOff]! ^= 0x02;
    expect((await decodeInput(badPred)).status).toBe(ST.MALFORMED);

    // Every truncation of the packed SHA-256 card is rejected by the card's 2-byte SHA-256 check
    const packedCard = pack({ codec: { sha256: wasmSha }, input: valid });
    for (let len = 0; len < packedCard.length; len++) {
      expect(() => parse(packedCard.subarray(0, len))).toThrow();
    }

    // Every header truncation fails with MALFORMED, and every accepted truncation is directly bit-idempotent
    for (let len = 0; len < valid.length; len++) {
      const sub = valid.subarray(0, len);
      const res = await decodeInput(sub);
      if (len < 13) {
        expect(res.status).toBe(ST.MALFORMED);
      } else if (res.status === ST.OK) {
        const re = await encodeCard(res.text);
        expect(re.status).toBe(ST.OK);
        expect(re.bytes).toEqual(sub);
      } else {
        expect([ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
      }
    }
  }, 30000);

  test("single-byte mutations across a valid card: zero traps, any accepted card is directly bit-idempotent", async () => {
    const text = await loadExampleText("clinic-3d-compact");
    const valid = (await encodeCard(text)).bytes;
    for (let i = 0; i < valid.length; i += 7) {
      const mut = valid.slice();
      mut[i] ^= 0x5a;
      const d = await decodeInput(mut);
      if (d.status === ST.OK) {
        const re = await encodeCard(d.text);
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
      const eres = await encodeCard(new TextDecoder().decode(buf));
      expect([ST.MALFORMED, ST.LIMIT]).toContain(eres.status);
    }
  }, 30000);

  test("shc_encode rejects bare Bundle, empty envelope, link-only, and invalid FHIR card contents cleanly", async () => {
    const valid = buildCgmCardContents({
      readings: [{ time: "2024-08-01T00:00:00+00:00", mgdl: 100 }],
    });

    const badInputs: string[] = [
      "{}",
      "[]",
      "not json",
      // Bare FHIR Bundle without { bundle } envelope
      JSON.stringify(valid.bundle),
      // Link-only without bundle
      JSON.stringify({ shlink: { url: "https://a.example/shl", key: "k" } }),
      // Extra top-level key
      JSON.stringify({ ...valid, extra: 1 }),
      // Trailing bytes
      `${JSON.stringify(valid)} trailing`,
      // Wrong Bundle.type
      JSON.stringify({ bundle: { ...valid.bundle, type: "document" } }),
      // Missing Patient
      JSON.stringify({ bundle: { ...valid.bundle, entry: valid.bundle.entry.slice(1) } }),
      // Zero readings
      JSON.stringify({ bundle: { ...valid.bundle, entry: valid.bundle.entry.slice(0, 1) } }),
      // -00:00 offset
      JSON.stringify(buildCgmCardContents({ readings: [{ time: "2024-08-01T00:00:00-00:00", mgdl: 100 }] })),
      // Naive timestamp (no UTC offset)
      JSON.stringify(buildCgmCardContents({ readings: [{ time: "2024-08-01T00:00:00", mgdl: 100 }] })),
      // Mixed UTC offsets
      JSON.stringify(
        buildCgmCardContents({
          readings: [
            { time: "2024-08-01T00:00:00-05:00", mgdl: 100 },
            { time: "2024-08-01T00:05:00+00:00", mgdl: 105 },
          ],
        }),
      ),
      // Out of bounds / fractional mg/dL
      JSON.stringify(buildCgmCardContents({ readings: [{ time: "2024-08-01T00:00:00+00:00", mgdl: 19 }] })),
      JSON.stringify(buildCgmCardContents({ readings: [{ time: "2024-08-01T00:00:00+00:00", mgdl: 601 }] })),
      JSON.stringify(buildCgmCardContents({ readings: [{ time: "2024-08-01T00:00:00+00:00", mgdl: 100.5 }] })),
      // Duplicate / decreasing timestamps
      JSON.stringify(
        buildCgmCardContents({
          readings: [
            { time: "2024-08-01T00:05:00+00:00", mgdl: 100 },
            { time: "2024-08-01T00:05:00+00:00", mgdl: 101 },
          ],
        }),
      ),
      JSON.stringify(
        buildCgmCardContents({
          readings: [
            { time: "2024-08-01T00:05:00+00:00", mgdl: 100 },
            { time: "2024-08-01T00:00:00+00:00", mgdl: 101 },
          ],
        }),
      ),
      // Invalid leap day
      JSON.stringify(buildCgmCardContents({ readings: [{ time: "2023-02-29T00:00:00+00:00", mgdl: 100 }] })),
      // Invalid Patient.gender
      JSON.stringify(
        buildCgmCardContents({
          patient: { gender: "invalid" as any },
          readings: [{ time: "2024-08-01T00:00:00+00:00", mgdl: 100 }],
        }),
      ),
      // Invalid Bundle.timestamp
      JSON.stringify(
        buildCgmCardContents({
          timestamp: "not-a-date",
          readings: [{ time: "2024-08-01T00:00:00+00:00", mgdl: 100 }],
        }),
      ),
    ];

    for (const s of badInputs) {
      const res = await encodeCard(s);
      expect(res.status, `expected MALFORMED for ${s.slice(0, 120)}`).toBe(ST.MALFORMED);
    }
  });
});

describe("pocket-cards-v2: summary-only wire mode, molar LOINCs, verifyDerivedSummary, safety gate, risk-ordered thinning", () => {
  test("summary-only wire mode: 0-reading ATTD 7-metric summary encodes to V11-L, round-trips bit-for-bit, and projects cleanly via fromBundle", async () => {
    const libre = JSON.parse(await loadExampleText("libre-14d")) as CgmCardContents;
    const summaryStep = BUDGET_STEPS.find((s) => s.id === "thin-summary-only")!;
    expect(summaryStep).toBeDefined();
    expect(summaryStep.clinicalRisk).toBe("high");

    const thinned = summaryStep.apply(libre);
    expect(thinned.changed).toBe(true);
    // Idempotent when applied again
    expect(summaryStep.apply(thinned.model).changed).toBe(false);

    const enc = await encodeCard(JSON.stringify(thinned.model));
    expect(enc.status).toBe(0);
    const card = pack({ codec: { sha256: wasmSha }, input: enc.bytes });
    const qrVer = qrVersionForBytes(card.length, { ecLevel: "L", prefix: "https://lab.smarthealth.cards/view/#shc2:/" });
    expect(card.length).toBeLessThanOrEqual(160);
    expect(qrVer).toBeLessThanOrEqual(11);

    const dec = await decodeInput(enc.bytes);
    expect(dec.status).toBe(0);
    const decoded = JSON.parse(dec.text) as CgmCardContents;
    validateBundle(decoded.bundle);
    // 1 Patient + 1 Device + 7 summary Observations = 9 entries, 0 raw readings, 0 codec-derived tags
    expect(decoded.bundle.entry.length).toBe(9);
    const rawReadings = decoded.bundle.entry.filter(
      (e: any) => e.resource?.code?.coding?.[0]?.code === "99504-3",
    );
    expect(rawReadings.length).toBe(0);
    for (const e of decoded.bundle.entry) {
      if (e.resource.resourceType === "Observation") {
        expect((e.resource.meta as any)?.tag).toBeUndefined();
      }
    }

    // Bit-for-bit idempotence
    const reEnc = await encodeCard(dec.text);
    expect(reEnc.status).toBe(0);
    expect(reEnc.bytes).toEqual(enc.bytes);

    // fromBundle recognizes and projects 0-reading summary Bundle with 0 clinicalUnmapped
    expect(canProjectCgmBundle(decoded.bundle)).toBe(95);
    const proj = fromBundle(decoded.bundle, { strict: true });
    expect(proj.clinicalUnmapped).toEqual([]);
    const projEnc = await encodeCard(JSON.stringify(proj.model));
    expect(projEnc.status).toBe(0);
    expect(projEnc.bytes).toEqual(enc.bytes);

    // Reject summary-only Bundle carrying codec-derived tag
    const badTag = structuredClone(decoded);
    const sumObs = badTag.bundle.entry.find((e: any) => e.resource?.id === "cgm-summary")!.resource as any;
    sumObs.meta.tag = [CGM_PROVENANCE_TAG];
    expect((await encodeCard(JSON.stringify(badTag))).status).toBe(ST.MALFORMED);
  });

  test("from-bundle accepts HL7 CGM 1.0.0 molar LOINC 105272-9 (readings) and 105273-7 (mean glucose summary)", async () => {
    const molarReadingsBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "Patient/p1", resource: { resourceType: "Patient", id: "p1", name: [{ family: "Vance", given: ["Ada"] }] } },
        {
          fullUrl: "Observation/r1",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "105272-9", display: "Glucose [Moles/volume] in Interstitial fluid" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-05-01T08:00:00+00:00",
            valueQuantity: { value: 6.0, unit: "mmol/L", system: "http://unitsofmeasure.org", code: "mmol/L" },
          },
        },
        {
          fullUrl: "Observation/r2",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "105272-9" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2026-05-01T08:05:00+00:00",
            valueQuantity: { value: 7.5, unit: "mmol/L", system: "http://unitsofmeasure.org", code: "mmol/L" },
          },
        },
      ],
    };
    expect(canProjectCgmBundle(molarReadingsBundle)).toBe(95);
    const res = fromBundle(molarReadingsBundle);
    expect(res.clinicalUnmapped).toEqual([]);
    const readings = extractReadings(res.model);
    expect(readings.map((r) => r.mgdl)).toEqual([108, 135]);
    expect((await encodeCard(JSON.stringify(res.model))).status).toBe(0);

    // 0-reading summary with molar mean glucose LOINC 105273-7 (7.8 mmol/L -> 140.5 mg/dL)
    const molarSummaryBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        { fullUrl: "Patient/p1", resource: { resourceType: "Patient", id: "p1" } },
        {
          fullUrl: "Observation/mean",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "105273-7" }] },
            subject: { reference: "Patient/p1" },
            effectivePeriod: { start: "2026-05-01T00:00:00+00:00", end: "2026-05-14T23:55:00+00:00" },
            valueQuantity: { value: 7.8, unit: "mmol/L", system: "http://unitsofmeasure.org", code: "mmol/L" },
          },
        },
        {
          fullUrl: "Observation/tir",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "106793-3" }] },
            subject: { reference: "Patient/p1" },
            effectivePeriod: { start: "2026-05-01T00:00:00+00:00", end: "2026-05-14T23:55:00+00:00" },
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "104642-4" }] }, valueQuantity: { value: 1.0, unit: "%", code: "%" } },
              { code: { coding: [{ system: "http://loinc.org", code: "104641-6" }] }, valueQuantity: { value: 3.0, unit: "%", code: "%" } },
              { code: { coding: [{ system: "http://loinc.org", code: "97510-2" }] }, valueQuantity: { value: 74.0, unit: "%", code: "%" } },
              { code: { coding: [{ system: "http://loinc.org", code: "104640-8" }] }, valueQuantity: { value: 18.0, unit: "%", code: "%" } },
              { code: { coding: [{ system: "http://loinc.org", code: "104639-0" }] }, valueQuantity: { value: 4.0, unit: "%", code: "%" } },
            ],
          },
        },
        {
          fullUrl: "Observation/gmi",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "97506-0" }] },
            subject: { reference: "Patient/p1" },
            effectivePeriod: { start: "2026-05-01T00:00:00+00:00", end: "2026-05-14T23:55:00+00:00" },
            valueQuantity: { value: 6.7, unit: "%", code: "%" },
          },
        },
        {
          fullUrl: "Observation/cv",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "104638-2" }] },
            subject: { reference: "Patient/p1" },
            effectivePeriod: { start: "2026-05-01T00:00:00+00:00", end: "2026-05-14T23:55:00+00:00" },
            valueQuantity: { value: 31.2, unit: "%", code: "%" },
          },
        },
        {
          fullUrl: "Observation/days",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "104636-6" }] },
            subject: { reference: "Patient/p1" },
            effectivePeriod: { start: "2026-05-01T00:00:00+00:00", end: "2026-05-14T23:55:00+00:00" },
            valueQuantity: { value: 14, unit: "days", code: "d" },
          },
        },
        {
          fullUrl: "Observation/active",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "104637-4" }] },
            subject: { reference: "Patient/p1" },
            effectivePeriod: { start: "2026-05-01T00:00:00+00:00", end: "2026-05-14T23:55:00+00:00" },
            valueQuantity: { value: 96.5, unit: "%", code: "%" },
          },
        },
      ],
    };
    expect(canProjectCgmBundle(molarSummaryBundle)).toBe(95);
    const sumProj = fromBundle(molarSummaryBundle);
    expect(sumProj.clinicalUnmapped).toEqual([]);
    const encSum = await encodeCard(JSON.stringify(sumProj.model));
    expect(encSum.status).toBe(0);
    const decSum = JSON.parse((await decodeInput(encSum.bytes)).text) as CgmCardContents;
    expect(getObs(decSum.bundle, "mean-glucose-mass-per-volume").valueQuantity.value).toBe(140.5);
  });

  test("verifyDerivedSummary catches 31-day summary + 1-reading discrepancy (never silently overwrites) and safety gate fails closed", () => {
    const submissionBundle = {
      resourceType: "Bundle",
      type: "transaction",
      entry: [
        { fullUrl: "Patient/p1", resource: { resourceType: "Patient", id: "p1", name: [{ family: "Doe", given: ["Amy"] }] } },
        {
          fullUrl: "Observation/mean31",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "97507-8" }] },
            subject: { reference: "Patient/p1" },
            effectivePeriod: { start: "2024-05-01", end: "2024-05-31" },
            valueQuantity: { value: 142.0, unit: "mg/dL", code: "mg/dL" },
          },
        },
        {
          fullUrl: "Observation/gmi31",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "97506-0" }] },
            subject: { reference: "Patient/p1" },
            effectivePeriod: { start: "2024-05-01", end: "2024-05-31" },
            valueQuantity: { value: 6.7, unit: "%", code: "%" },
          },
        },
        {
          fullUrl: "Observation/days31",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "104636-6" }] },
            subject: { reference: "Patient/p1" },
            effectivePeriod: { start: "2024-05-01", end: "2024-05-31" },
            valueQuantity: { value: 31, unit: "days", code: "d" },
          },
        },
        {
          fullUrl: "Observation/one-reading",
          resource: {
            resourceType: "Observation",
            status: "final",
            code: { coding: [{ system: "http://loinc.org", code: "99504-3" }] },
            subject: { reference: "Patient/p1" },
            effectiveDateTime: "2024-05-31T12:00:00Z",
            valueQuantity: { value: 120, unit: "mg/dL", code: "mg/dL" },
          },
        },
      ],
    };

    const res = fromBundle(submissionBundle);
    // Discrepancies MUST appear in clinicalUnmapped (and NOT silently buried in structuralIgnored)
    expect(res.clinicalUnmapped.some((u) => u.path === "cgmSummary.mean")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.path === "cgmSummary.gmi")).toBe(true);
    expect(res.clinicalUnmapped.some((u) => u.path === "cgmSummary.daysOfWear")).toBe(true);
    expect(res.structuralIgnored.filter((i) => i.reason.includes("Derived CGM/AGP summary")).length).toBe(0);

    // Fail-closed safety gate
    const withMod = structuredClone(submissionBundle) as any;
    withMod.entry[4].resource.modifierExtension = [
      { url: "https://example.org/fhir/StructureDefinition/cgm-sensor-fault", valueBoolean: true },
    ];
    expect(() => fromBundle(withMod)).toThrow(FromBundleSafetyError);
  });

  test("risk-ordered thinning on libre-14d tries low-risk TIR-preserving steps (keeping all 14 days) before cutting to 7 days", async () => {
    expect(orderBudgetStepsByRisk(BUDGET_STEPS).map((s) => s.id)).toEqual([
      "thin-14d-window",
      "thin-tir-exact-step3",
      "thin-15m-uniform",
      "thin-7d-window",
      "thin-summary-only",
    ]);

    const libre = JSON.parse(await loadExampleText("libre-14d")) as CgmCardContents;
    const encodeCardBytes = async (m: CgmCardContents) => {
      const enc = await encodeCard(JSON.stringify(m));
      if (enc.status !== 0) throw new Error(enc.text);
      return pack({ codec: { sha256: wasmSha }, input: enc.bytes });
    };

    const riskFit = await fitToBudget(libre, BUDGET_STEPS, encodeCardBytes, {
      targetQrVersion: 25,
      orderByRisk: true,
    });
    expect(riskFit.fits).toBe(true);
    expect(riskFit.appliedStepIds).not.toContain("thin-7d-window");
    expect(riskFit.appliedStepIds).toContain("thin-15m-uniform");
    // Full 14-day window preserved!
    const keptReadings = extractReadings(riskFit.model);
    const spanDays =
      (Date.parse(keptReadings[keptReadings.length - 1]!.time) - Date.parse(keptReadings[0]!.time)) /
      86_400_000;
    expect(spanDays).toBeGreaterThan(13);
  });
});
