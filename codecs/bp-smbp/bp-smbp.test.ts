/**
 * bp-smbp.test.ts — Comprehensive verification suite for the hash-addressed
 * `bp-smbp` (Home Blood Pressure & SMBP) CODEC-ABI v0.2 WASM codec.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import { callCodecExport, CodecError, hex, hexToBytes, readCodecInfo, runCodec, sha256 } from "../../src/host.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../site/shared/terms.ts";
import type { BpCategory, BpReading, BpSmbpRecord } from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const wasmBytes = new Uint8Array(await Bun.file(new URL("./bp-smbp.wasm", import.meta.url)).arrayBuffer());
const wasmMod = await WebAssembly.compile(wasmBytes);
const wasmSha = await sha256(wasmBytes);
const wasmShaHex = hex(wasmSha);

const encodeModel = (modelJson: string) => callCodecExport(wasmMod, "shc_encode", modelJson);
const decodeInput = (input: Uint8Array, maxInputBytes?: number) =>
  callCodecExport(wasmMod, "shc_decode", input, maxInputBytes !== undefined ? { maxInputBytes } : undefined);

const EXAMPLE_NAMES = [
  "minimal-7d",
  "controlled-30d",
  "stage2-90d",
  "pregnancy-preeclampsia-watch",
] as const;

const CODEC_PROVENANCE_TAG = {
  system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance",
  code: "codec-derived",
  display: "Computed deterministically by WASM codec from raw home BP readings",
};

function loadExample(name: string): BpSmbpRecord {
  return JSON.parse(readFileSync(new URL(`./examples/${name}.json`, import.meta.url), "utf8"));
}

function divRound(num: number, den: number): number {
  return Math.floor((num + Math.floor(den / 2)) / den);
}

function toFhirTs(ts: string): string {
  return ts.length === 22 ? `${ts.slice(0, 16)}:00${ts.slice(16)}` : ts;
}

function parseLocalMin(ts: string): { day: number; tod: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::00)?([+-]\d{2}:\d{2})$/.exec(ts);
  if (!m) throw new Error(`bad ts: ${ts}`);
  const day = Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86_400_000);
  const tod = Number(m[4]) * 60 + Number(m[5]);
  return { day, tod };
}

function classifyExpected(avgSys: number, avgDia: number): BpCategory {
  if (avgSys >= 180 || avgDia >= 120) return "Hypertensive Crisis";
  if (avgSys >= 140 || avgDia >= 90) return "Stage 2 Hypertension";
  if (avgSys >= 130 || avgDia >= 80) return "Stage 1 Hypertension";
  if (avgSys >= 120) return "Elevated";
  return "Normal";
}

function summarizeExpected(readings: BpReading[]) {
  const parsed = readings.map((r) => ({ r, ...parseLocalMin(r.time) }));
  const firstDay = parsed[0]!.day;
  const lastDay = parsed[parsed.length - 1]!.day;
  const spanDays = lastDay - firstDay + 1;
  const distinctDays = new Set(parsed.map((p) => p.day)).size;

  const avgOf = (arr: typeof parsed) => {
    const n = arr.length;
    const sumSys = arr.reduce((a, x) => a + x.r.systolicMmHg, 0);
    const sumDia = arr.reduce((a, x) => a + x.r.diastolicMmHg, 0);
    const hrs = arr.filter((x) => x.r.heartRateBpm !== undefined).map((x) => x.r.heartRateBpm!);
    return {
      count: n,
      start: arr[0]!.r.time,
      end: arr[n - 1]!.r.time,
      avgSys: divRound(sumSys, n),
      avgDia: divRound(sumDia, n),
      avgHr: hrs.length > 0 ? divRound(hrs.reduce((a, b) => a + b, 0), hrs.length) : undefined,
    };
  };

  const overall = avgOf(parsed);
  const recentItems = spanDays >= 2 ? parsed.filter((p) => p.day >= lastDay - 6) : [];
  const amItems = parsed.filter((p) => p.tod >= 240 && p.tod < 720);
  const pmItems = parsed.filter((p) => p.tod >= 720);

  return {
    overall,
    distinctDays,
    spanDays,
    recent7d: recentItems.length > 0 ? avgOf(recentItems) : null,
    am: amItems.length > 0 ? avgOf(amItems) : null,
    pm: pmItems.length > 0 ? avgOf(pmItems) : null,
    category: classifyExpected(overall.avgSys, overall.avgDia),
  };
}

function getRes(bundle: any, id: string): any {
  const e = bundle.entry.find((x: any) => x.resource?.id === id);
  if (!e) throw new Error(`missing resource id=${id}`);
  return e.resource;
}

function getComp(obs: any, code: string): any {
  return obs.component?.find((c: any) => c.code?.coding?.some((k: any) => k.code === code));
}

describe("static audit & CODEC-ABI v0.2 introspection", () => {
  test("bp-smbp.wasm passes auditWasm with 0 violations, 0 imports, 512 max pages, and exact exports", () => {
    const audit = auditWasm(wasmBytes, { mode: "codec" });
    expect(audit.violations).toEqual([]);
    expect(audit.memoryMaxPages).toBe(512);
    expect(WebAssembly.Module.imports(wasmMod)).toEqual([]);
    expect(
      WebAssembly.Module.exports(wasmMod)
        .map((e) => e.name)
        .sort(),
    ).toEqual(["memory", "shc_alloc", "shc_decode", "shc_encode", "shc_info"]);
  });

  test("shc_info() returns exact CODEC-ABI v0.2 metadata", async () => {
    const info = await readCodecInfo(wasmMod);
    expect(info).toEqual({
      abi: "0.2",
      name: "bp-smbp",
      version: "0.1.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: true,
      profileHints: [
        "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle",
        "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/average-smbp",
        "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/self-measured-bp",
      ],
      maxMemoryPages: 512,
      hasEncode: true,
    });
  });

  test("codec.json matches compiled bp-smbp.wasm sha256 and byte length", () => {
    const manifest = JSON.parse(readFileSync(new URL("./codec.json", import.meta.url), "utf8"));
    expect(manifest.name).toBe("bp-smbp");
    expect(manifest.addressing).toBe("hash-addressed");
    expect(manifest.sha256).toBe(wasmShaHex);
    expect(manifest.wasmBytes).toBe(wasmBytes.length);
  });
});

describe("showcase samples: lossless round-trip, FHIR R4 mapping & derived summaries", () => {
  for (const name of EXAMPLE_NAMES) {
    test(`${name}: hash-addressed card + QR transport + runCodec + lossless FHIR verification`, async () => {
      const rec = loadExample(name);

      // 1. Encode model -> compact binary payload
      const enc = await encodeModel(JSON.stringify(rec));
      expect(enc.status).toBe(ST.OK);
      expect(enc.bytes.length).toBeGreaterThan(0);
      expect(enc.bytes.length).toBeLessThanOrEqual(4096);

      // Canonical determinism check (second encode produces identical bytes)
      const enc2 = await encodeModel(JSON.stringify(rec));
      expect(enc2.status).toBe(ST.OK);
      expect(enc2.bytes).toEqual(enc.bytes);

      // 2. Pack hash-addressed card & round-trip through QR numeric digits
      const card = pack({ codec: { sha256: wasmSha }, input: enc.bytes });
      expect(card.length).toBe(33 + enc.bytes.length + 2);
      const digits = bytesToDigits(card);
      expect(digitsToBytes(digits)).toEqual(card);
      const qr = toQr(card, { ecLevel: "L", maxVersion: 40 });
      expect(qr.version).toBeLessThanOrEqual(40);

      // 3. Parse card & decode via official host runCodec() (validates strict resource:N everywhere!)
      const parsed = parse(card);
      expect("sha256" in parsed.codec).toBe(true);
      if ("sha256" in parsed.codec) {
        expect(hex(parsed.codec.sha256)).toBe(wasmShaHex);
      }
      const run = await runCodec(wasmMod, parsed.input);
      const bundle = run.bundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("collection");

      // Check shlink vs bare Bundle envelope
      if (rec.shlink) {
        expect(run.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
        expect(run.shlink).toEqual(rec.shlink);
      } else {
        expect(run.text.startsWith('{"resourceType":"Bundle"')).toBe(true);
        expect(run.shlink).toBeUndefined();
      }

      // Check Bundle profile
      expect(bundle.meta?.profile).toEqual([
        "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle",
      ]);

      // Check Patient (resource:0)
      const pat = bundle.entry[0].resource;
      expect(bundle.entry[0].fullUrl).toBe("resource:0");
      expect(pat.resourceType).toBe("Patient");
      expect(pat.id).toBe("0");
      expect(pat.meta?.profile).toEqual([
        "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-patient",
      ]);
      if (rec.patient?.name?.[0]?.family) expect(pat.name[0].family).toBe(rec.patient.name[0].family);
      if (rec.patient?.name?.[0]?.given) expect(pat.name[0].given).toEqual(rec.patient.name[0].given);
      if (rec.patient?.identifier) expect(pat.identifier).toEqual(rec.patient.identifier);
      if (rec.patient?.gender) expect(pat.gender).toBe(rec.patient.gender);
      if (rec.patient?.birthDate) expect(pat.birthDate).toBe(rec.patient.birthDate);

      // Check Device (resource:1)
      if (rec.device) {
        const dev = bundle.entry[1].resource;
        expect(bundle.entry[1].fullUrl).toBe("resource:1");
        expect(dev.resourceType).toBe("Device");
        expect(dev.id).toBe("1");
        expect(dev.meta?.profile).toEqual([
          "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-device",
        ]);
        expect(dev.deviceName[0].name).toBe(rec.device.deviceName[0]!.name);
        expect(dev.type.coding[0].display).toBe("MDC_DEV_SPEC_PROFILE_BP");
        expect(dev.type.text).toBe("Blood pressure monitor");
        if (rec.device.manufacturer) expect(dev.manufacturer).toBe(rec.device.manufacturer);
        if (rec.device.modelNumber) expect(dev.modelNumber).toBe(rec.device.modelNumber);
        if (rec.device.serialNumber) expect(dev.serialNumber).toBe(rec.device.serialNumber);
        if (rec.device.udiCarrier?.[0]?.carrierHRF) {
          expect(dev.udiCarrier[0].carrierHRF).toBe(rec.device.udiCarrier[0].carrierHRF);
        }
      }

      // Check optional Goal
      if (rec.targetBp) {
        const goal = getRes(bundle, "bp-target");
        expect(goal.resourceType).toBe("Goal");
        expect(goal.meta?.profile).toEqual([
          "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-goal",
        ]);
        expect(goal.lifecycleStatus).toBe("active");
        expect(goal.subject).toEqual({ reference: "resource:0" });
        expect(goal.target[0].detailQuantity.value).toBe(rec.targetBp.systolicMmHg);
        expect(goal.target[1].detailQuantity.value).toBe(rec.targetBp.diastolicMmHg);
      }

      // Check all codec-derived summary Observations against independent integer computation
      const want = summarizeExpected(rec.readings);
      const checkAvg = (id: string, exp: { count: number; avgSys: number; avgDia: number; avgHr?: number; start: string; end: string }) => {
        const obs = getRes(bundle, id);
        expect(obs.meta?.profile).toEqual([
          "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-average",
        ]);
        expect(obs.meta?.tag).toEqual([CODEC_PROVENANCE_TAG]);
        expect(obs.extension).toEqual([
          {
            url: "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt",
            valueInteger: exp.count,
          },
        ]);
        expect(obs.code.coding[0].code).toBe("96607-7");
        expect(obs.effectivePeriod).toEqual({ start: toFhirTs(exp.start), end: toFhirTs(exp.end) });
        expect(obs.issued).toBe(toFhirTs(exp.end));
        expect(obs.performer).toEqual([{ reference: "resource:0" }]);
        expect(getComp(obs, "8480-6")?.valueQuantity?.value).toBe(exp.avgSys);
        expect(getComp(obs, "8462-4")?.valueQuantity?.value).toBe(exp.avgDia);
        if (exp.avgHr !== undefined) {
          expect(getComp(obs, "8867-4")?.valueQuantity?.value).toBe(exp.avgHr);
        } else {
          expect(getComp(obs, "8867-4")).toBeUndefined();
        }
      };

      checkAvg("bp-average-overall", want.overall);
      if (want.recent7d) checkAvg("bp-average-7d", want.recent7d);
      if (want.am) checkAvg("bp-average-am", want.am);
      if (want.pm) checkAvg("bp-average-pm", want.pm);

      const catObs = getRes(bundle, "bp-category");
      expect(catObs.meta?.profile).toEqual([
        "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-category",
      ]);
      expect(catObs.meta?.tag).toEqual([CODEC_PROVENANCE_TAG]);
      expect(catObs.performer).toEqual([{ reference: "resource:0" }]);
      expect(catObs.valueCodeableConcept.text).toBe(want.category);

      // Check EVERY individual BP Observation (100% lossless round-trip)
      const bpObs = bundle.entry
        .map((e: any) => e.resource)
        .filter((r: any) => r.resourceType === "Observation" && r.code?.coding?.[0]?.code === "85354-9");
      expect(bpObs.length).toBe(rec.readings.length);

      for (let i = 0; i < rec.readings.length; i++) {
        const src = rec.readings[i]!;
        const o = bpObs[i];
        expect(o.id).toBe(`bp-${i}`);
        expect(o.meta?.profile).toEqual([
          "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-reading",
        ]);
        expect(o.meta?.tag).toBeUndefined();
        expect(o.effectiveDateTime).toBe(toFhirTs(src.time));
        expect(o.issued).toBe(toFhirTs(src.time));
        expect(o.performer).toEqual([{ reference: "resource:0" }]);
        expect(o.subject).toEqual({ reference: "resource:0" });
        if (rec.device) expect(o.device).toEqual({ reference: "resource:1" });
        expect(getComp(o, "8480-6")?.valueQuantity?.value).toBe(src.systolicMmHg);
        expect(getComp(o, "8462-4")?.valueQuantity?.value).toBe(src.diastolicMmHg);

        if (src.heartRateBpm !== undefined) {
          expect(getComp(o, "8867-4")?.valueQuantity?.value).toBe(src.heartRateBpm);
        } else {
          expect(getComp(o, "8867-4")).toBeUndefined();
        }

        const effArm = src.arm ?? rec.defaultArm;
        if (effArm === "left") expect(o.bodySite?.coding?.[0]?.code).toBe("368208006");
        else if (effArm === "right") expect(o.bodySite?.coding?.[0]?.code).toBe("368209003");
        else expect(o.bodySite).toBeUndefined();

        const effPosture = src.posture ?? rec.defaultPosture;
        const posComp = getComp(o, "8361-8");
        if (effPosture === "sitting") expect(posComp?.valueCodeableConcept?.coding?.[0]?.code).toBe("33586001");
        else if (effPosture === "standing") expect(posComp?.valueCodeableConcept?.coding?.[0]?.code).toBe("10904000");
        else if (effPosture === "supine") expect(posComp?.valueCodeableConcept?.coding?.[0]?.code).toBe("40199007");
        else expect(posComp).toBeUndefined();

        const effCuff = src.cuffSize ?? rec.defaultCuffSize;
        const cuffComp = getComp(o, "8358-4");
        if (effCuff) expect(cuffComp?.valueCodeableConcept?.coding?.[0]?.code).toBe(`cuff-${effCuff}`);
        else expect(cuffComp).toBeUndefined();

        const irregComp = getComp(o, "irregular-pulse");
        if (src.irregularPulse) expect(irregComp?.valueBoolean).toBe(true);
        else expect(irregComp).toBeUndefined();

        if (src.note) expect(o.note).toEqual([{ text: src.note }]);
        else expect(o.note).toBeUndefined();
      }
    });
  }
});

describe("ACC/AHA 2017 categories & edge cases", () => {
  const cases: Array<[number, number, BpCategory, string]> = [
    [119, 79, "Normal", "N"],
    [120, 79, "Elevated", "A"],
    [129, 79, "Elevated", "A"],
    [130, 79, "Stage 1 Hypertension", "H"],
    [118, 80, "Stage 1 Hypertension", "H"],
    [139, 89, "Stage 1 Hypertension", "H"],
    [140, 75, "Stage 2 Hypertension", "H"],
    [125, 90, "Stage 2 Hypertension", "H"],
    [179, 119, "Stage 2 Hypertension", "H"],
    [180, 100, "Hypertensive Crisis", "HH"],
    [150, 120, "Hypertensive Crisis", "HH"],
  ];

  for (const [sys, dia, wantCat, wantInterp] of cases) {
    test(`ACC/AHA boundary ${sys}/${dia} -> ${wantCat} (${wantInterp})`, async () => {
      const rec: BpSmbpRecord = {
        utcOffset: "+00:00",
        readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: sys, diastolicMmHg: dia }],
      };
      const enc = await encodeModel(JSON.stringify(rec));
      expect(enc.status).toBe(ST.OK);
      const run = await runCodec(wasmMod, enc.bytes);
      const cat = getRes(run.bundle, "bp-category");
      expect(cat.valueCodeableConcept.text).toBe(wantCat);
      expect(cat.interpretation[0].coding[0].code).toBe(wantInterp);
      // Single reading: no 7-day recent average, no PM average
      expect(run.bundle.entry.some((e: any) => e.resource.id === "bp-average-7d")).toBe(false);
      expect(run.bundle.entry.some((e: any) => e.resource.id === "bp-average-pm")).toBe(false);
      expect(run.bundle.entry.some((e: any) => e.resource.id === "bp-average-am")).toBe(true);
    });
  }

  test("nocturnal-only reading (02:30) omits both AM and PM averages", async () => {
    const rec: BpSmbpRecord = {
      utcOffset: "+05:30",
      readings: [{ time: "2026-05-01T02:30+05:30", systolicMmHg: 108, diastolicMmHg: 68 }],
    };
    const enc = await encodeModel(JSON.stringify(rec));
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, enc.bytes);
    expect(run.bundle.entry.some((e: any) => e.resource.id === "bp-average-am")).toBe(false);
    expect(run.bundle.entry.some((e: any) => e.resource.id === "bp-average-pm")).toBe(false);
    expect(run.bundle.entry.some((e: any) => e.resource.id === "bp-average-overall")).toBe(true);
  });

  test("max 512 readings + mixed HR + all cuff sizes + multi-day gap + 1-min duplicate round-trips cleanly", async () => {
    const cuffs = ["pediatric", "small", "standard", "large", "xl"] as const;
    const readings: BpReading[] = [];
    let t = Date.UTC(2025, 0, 1, 7, 0);
    for (let i = 0; i < 512; i++) {
      const d = new Date(t);
      const pad = (n: number) => String(n).padStart(2, "0");
      const ts = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}+00:00`;
      const rd: BpReading = {
        time: ts,
        systolicMmHg: 118 + (i % 15),
        diastolicMmHg: 74 + (i % 9),
      };
      if (i % 3 !== 0) rd.heartRateBpm = 64 + (i % 12);
      if (i < 5) rd.cuffSize = cuffs[i];
      readings.push(rd);
      // Exercise all 4 dt branches: 1 min, 12h, 24h, and 3-day gap
      if (i % 50 === 1) t += 60_000;
      else if (i % 50 === 2) t += 3 * 86_400_000;
      else if (i % 50 === 3) t += 86_400_000;
      else t += 12 * 3_600_000;
    }
    const rec: BpSmbpRecord = { utcOffset: "+00:00", readings };
    const enc = await encodeModel(JSON.stringify(rec));
    expect(enc.status).toBe(ST.OK);
    expect(enc.bytes.length).toBeLessThanOrEqual(4096);
    const run = await runCodec(wasmMod, enc.bytes);
    const bpObs = run.bundle.entry.filter((e: any) => e.resource.code?.coding?.[0]?.code === "85354-9");
    expect(bpObs.length).toBe(512);
    for (let i = 0; i < 5; i++) {
      expect(getComp(bpObs[i].resource, "8358-4")?.valueCodeableConcept?.coding?.[0]?.code).toBe(`cuff-${cuffs[i]}`);
    }
  });

  test("custom shlink flag and non-HTTPS shlink URL round-trip canonically", async () => {
    const rec: BpSmbpRecord = {
      utcOffset: "+00:00",
      readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 120, diastolicMmHg: 78 }],
      shlink: {
        url: "http://clinic.local/shl/bp",
        key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
        flag: "LPX",
        label: "Local clinic archive",
      },
    };
    const enc = await encodeModel(JSON.stringify(rec));
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, enc.bytes);
    expect(run.shlink).toEqual(rec.shlink);
  });

  test("CodeableConcept escapes on arm, posture, and cuffSize (coded + text-only, defaults + overrides)", async () => {
    const defaultArmCc = {
      coding: [
        { system: "http://snomed.info/sct", code: "5951000", display: "Left wrist region" },
      ],
      text: "Left wrist cuff site",
    };
    const defaultPostureCc = {
      coding: [
        { system: "http://snomed.info/sct", code: "102536004", display: "Left lateral decubitus position" },
      ],
      text: "Left-lateral recumbent (OB preeclampsia)",
    };
    const defaultCuffCc = {
      coding: [
        { system: "http://snomed.info/sct", code: "706689003", display: "Thigh blood pressure cuff" },
      ],
      text: "Thigh cuff (42-50 cm)",
    };
    const overrideArmText = { text: "Right forearm (AV fistula on left arm)" };
    const overridePostureText = { text: "Semi-recumbent 45 degrees (Fowler's)" };
    const overrideCuffText = { text: "Neonatal #2 cuff (4-8 cm)" };

    const rec: BpSmbpRecord = {
      defaultArm: defaultArmCc,
      defaultPosture: defaultPostureCc,
      defaultCuffSize: defaultCuffCc,
      utcOffset: "-05:00",
      readings: [
        {
          // Inherits all 3 custom CodeableConcept defaults
          time: "2026-05-10T08:00-05:00",
          systolicMmHg: 138,
          diastolicMmHg: 86,
        },
        {
          // Explicitly repeats exact same custom defaults (must deduplicate canonically)
          time: "2026-05-10T12:00-05:00",
          systolicMmHg: 134,
          diastolicMmHg: 84,
          arm: defaultArmCc,
          posture: defaultPostureCc,
          cuffSize: defaultCuffCc,
        },
        {
          // Overrides all 3 with text-only CodeableConcepts
          time: "2026-05-10T20:00-05:00",
          systolicMmHg: 142,
          diastolicMmHg: 88,
          arm: overrideArmText,
          posture: overridePostureText,
          cuffSize: overrideCuffText,
        },
        {
          // Overrides back to built-in keywords
          time: "2026-05-11T08:00-05:00",
          systolicMmHg: 130,
          diastolicMmHg: 82,
          arm: "right",
          posture: "sitting",
          cuffSize: "large",
        },
      ],
    };

    const enc = await encodeModel(JSON.stringify(rec));
    expect(enc.status).toBe(ST.OK);
    const enc2 = await encodeModel(JSON.stringify(rec));
    expect(enc2.bytes).toEqual(enc.bytes);

    const run = await runCodec(wasmMod, enc.bytes);
    const bpObs = run.bundle.entry
      .map((e: any) => e.resource)
      .filter((r: any) => r.resourceType === "Observation" && r.code?.coding?.[0]?.code === "85354-9");
    expect(bpObs.length).toBe(4);

    // Readings 0 & 1 inherit custom defaults losslessly
    for (const idx of [0, 1]) {
      expect(bpObs[idx].bodySite).toEqual(defaultArmCc);
      expect(getComp(bpObs[idx], "8361-8")?.valueCodeableConcept).toEqual(defaultPostureCc);
      expect(getComp(bpObs[idx], "8358-4")?.valueCodeableConcept).toEqual(defaultCuffCc);
    }
    // Reading 2 carries text-only CodeableConcept overrides with zero fabricated URIs
    expect(bpObs[2].bodySite).toEqual(overrideArmText);
    expect(getComp(bpObs[2], "8361-8")?.valueCodeableConcept).toEqual(overridePostureText);
    expect(getComp(bpObs[2], "8358-4")?.valueCodeableConcept).toEqual(overrideCuffText);
    // Reading 3 overrides back to built-ins
    expect(bpObs[3].bodySite?.coding?.[0]?.code).toBe("368209003");
    expect(getComp(bpObs[3], "8361-8")?.valueCodeableConcept?.coding?.[0]?.code).toBe("33586001");
    expect(getComp(bpObs[3], "8358-4")?.valueCodeableConcept?.coding?.[0]?.code).toBe("cuff-large");
  });

  test("rejects malformed CodeableConcept escapes (empty object, empty coding, >4 codings, empty Coding)", async () => {
    const base = {
      utcOffset: "+00:00",
      readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 120, diastolicMmHg: 78 }],
    };
    expect((await encodeModel(JSON.stringify({ ...base, defaultArm: {} }))).status).toBe(ST.MALFORMED);
    expect((await encodeModel(JSON.stringify({ ...base, defaultPosture: { coding: [] } }))).status).toBe(ST.MALFORMED);
    expect((await encodeModel(JSON.stringify({ ...base, defaultCuffSize: { coding: [{}] } }))).status).toBe(ST.MALFORMED);
    expect(
      (await encodeModel(
        JSON.stringify({
          ...base,
          defaultArm: {
            coding: [{ code: "a" }, { code: "b" }, { code: "c" }, { code: "d" }, { code: "e" }],
          },
        }),
      )).status,
    ).toBe(ST.LIMIT);
  });
});

describe("checked test vectors (tools/docs-check.ts format)", () => {
  for (const file of ["minimal-and-controlled.json", "negative-and-shlink.json"]) {
    test(`vectors/${file} verifies end-to-end`, async () => {
      const doc = JSON.parse(readFileSync(new URL(`./vectors/${file}`, import.meta.url), "utf8"));
      expect(Array.isArray(doc.vectors)).toBe(true);
      for (const vec of doc.vectors) {
        if (vec.qrText) {
          const cardBytes = cardBytesFromText(vec.qrText);
          expect(hex(cardBytes)).toBe(vec.cardHex);
          const env = parseEnvelope(cardBytes);
          expect(env.auth.kind).toBe(vec.expectedAuthKind);
          expect(hex(env.inner.input)).toBe(vec.inputHex);
        }
        const rawInput = vec.inputHex ? hexToBytes(vec.inputHex) : new Uint8Array(0);
        if (vec.expectedStatus === "OK") {
          const enc = await encodeModel(JSON.stringify(vec.model));
          expect(enc.status).toBe(ST.OK);
          expect(hex(enc.bytes)).toBe(vec.inputHex);
          const run = await runCodec(wasmMod, rawInput);
          expect(run.bundle.entry.length).toBe(vec.expectedEntries);
          expect(run.bundle).toEqual(vec.expectedBundle);
          if (vec.expectedShlink) expect(run.shlink).toEqual(vec.expectedShlink);
        } else {
          let err: unknown = null;
          try {
            await runCodec(wasmMod, rawInput);
          } catch (e) {
            err = e;
          }
          expect(err).toBeInstanceOf(CodecError);
          expect((err as CodecError).status).toBe(vec.expectedStatus);
        }
      }
    });
  }
});

describe("input validation rejections", () => {
  const badModels: Array<[string, unknown, number]> = [
    ["empty readings", { utcOffset: "+00:00", readings: [] }, ST.MALFORMED],
    ["diastolic == systolic", { utcOffset: "+00:00", readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 120, diastolicMmHg: 120 }] }, ST.MALFORMED],
    ["diastolic > systolic", { utcOffset: "+00:00", readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 110, diastolicMmHg: 115 }] }, ST.MALFORMED],
    ["systolic too low", { utcOffset: "+00:00", readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 49, diastolicMmHg: 35 }] }, ST.MALFORMED],
    ["systolic too high", { utcOffset: "+00:00", readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 301, diastolicMmHg: 120 }] }, ST.MALFORMED],
    ["diastolic too low", { utcOffset: "+00:00", readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 90, diastolicMmHg: 29 }] }, ST.MALFORMED],
    ["heartRate out of range", { utcOffset: "+00:00", readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 120, diastolicMmHg: 80, heartRateBpm: 251 }] }, ST.MALFORMED],
    ["non-increasing timestamps", { utcOffset: "+00:00", readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 120, diastolicMmHg: 80 }, { time: "2026-05-01T08:00+00:00", systolicMmHg: 122, diastolicMmHg: 81 }] }, ST.MALFORMED],
    ["mismatched utcOffset", { utcOffset: "-05:00", readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 120, diastolicMmHg: 80 }] }, ST.MALFORMED],
    ["negative zero utcOffset", { utcOffset: "-00:00", readings: [{ time: "2026-05-01T08:00-00:00", systolicMmHg: 120, diastolicMmHg: 80 }] }, ST.MALFORMED],
    ["unknown top-level key", { utcOffset: "+00:00", extra: 1, readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 120, diastolicMmHg: 80 }] }, ST.MALFORMED],
    ["empty patient object", { patient: {}, utcOffset: "+00:00", readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 120, diastolicMmHg: 80 }] }, ST.MALFORMED],
    ["control char in note", { utcOffset: "+00:00", readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 120, diastolicMmHg: 80, note: "bad\nline" }] }, ST.MALFORMED],
    ["bad shlink key trailing bits", { utcOffset: "+00:00", readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 120, diastolicMmHg: 80 }], shlink: { url: "https://ex.test/s", key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh9" } }, ST.MALFORMED],
    ["targetBp dia >= sys", { utcOffset: "+00:00", targetBp: { systolicMmHg: 100, diastolicMmHg: 100 }, readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 120, diastolicMmHg: 80 }] }, ST.MALFORMED],
    ["non-zero seconds on reading.time", { utcOffset: "+00:00", readings: [{ time: "2026-05-01T08:00:30+00:00", systolicMmHg: 120, diastolicMmHg: 80 }] }, ST.MALFORMED],
    ["invalid Bundle timestamp", { timestamp: "2026-05-01", utcOffset: "+00:00", readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 120, diastolicMmHg: 80 }] }, ST.MALFORMED],
    ["empty patient.name array", { patient: { name: [] }, utcOffset: "+00:00", readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 120, diastolicMmHg: 80 }] }, ST.MALFORMED],
    ["empty device.deviceName array", { device: { deviceName: [] }, utcOffset: "+00:00", readings: [{ time: "2026-05-01T08:00+00:00", systolicMmHg: 120, diastolicMmHg: 80 }] }, ST.MALFORMED],
  ];

  test("round-trips optional Bundle identifier, timestamp, patient.identifier, and explicit :00 seconds input", async () => {
    const rec: BpSmbpRecord = {
      identifier: { system: "urn:ietf:rfc:3986", value: "urn:uuid:12345678-1234-4123-8123-1234567890ab" },
      timestamp: "2026-05-01T08:05:00Z",
      patient: {
        name: [{ family: "Ng", given: ["Mei"] }],
        identifier: [{ system: "urn:oid:2.16.840.1.113883.19.5", value: "MRN-42" }],
      },
      utcOffset: "+00:00",
      readings: [{ time: "2026-05-01T08:00:00+00:00", systolicMmHg: 118, diastolicMmHg: 76 }],
    };
    const enc = await encodeModel(JSON.stringify(rec));
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, enc.bytes);
    expect(run.bundle.identifier).toEqual(rec.identifier);
    expect(run.bundle.timestamp).toBe(rec.timestamp);
    expect(run.bundle.entry[0].resource.identifier).toEqual(rec.patient!.identifier);
    expect(getRes(run.bundle, "bp-0").effectiveDateTime).toBe("2026-05-01T08:00:00+00:00");
  });

  for (const [label, payload, expectedStatus] of badModels) {
    test(`rejects ${label}`, async () => {
      const res = await encodeModel(JSON.stringify(payload));
      expect(res.status).toBe(expectedStatus);
    });
  }

  test("rejects > 512 readings with LIMIT", async () => {
    const readings = [];
    for (let i = 0; i < 513; i++) {
      const d = new Date(Date.UTC(2026, 0, 1, 0, i));
      const p = (n: number) => String(n).padStart(2, "0");
      readings.push({
        time: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}+00:00`,
        systolicMmHg: 120,
        diastolicMmHg: 78,
      });
    }
    const res = await encodeModel(JSON.stringify({ utcOffset: "+00:00", readings }));
    expect(res.status).toBe(ST.LIMIT);
  });

  test("rejects duplicate JSON keys", async () => {
    const raw = '{"utcOffset":"+00:00","utcOffset":"+00:00","readings":[{"time":"2026-05-01T08:00+00:00","systolicMmHg":120,"diastolicMmHg":80}]}';
    const res = await encodeModel(raw);
    expect(res.status).toBe(ST.MALFORMED);
  });
});

describe("fuzzing: truncation, bit-flips, malformed & oversized payloads (0 WASM traps)", () => {
  test("all truncations and single-bit flips of minimal-7d and pregnancy-preeclampsia-watch never trap", async () => {
    for (const name of ["minimal-7d", "pregnancy-preeclampsia-watch"]) {
      const enc = await encodeModel(JSON.stringify(loadExample(name)));
      expect(enc.status).toBe(ST.OK);
      const orig = enc.bytes;

      // Every truncation 0..orig.length-1 must return MALFORMED/UNSUPPORTED/LIMIT, never OK or trap
      for (let len = 0; len < orig.length; len++) {
        const res = await decodeInput(orig.subarray(0, len));
        expect(res.status).not.toBe(ST.OK);
      }

      // Single-bit flips across every byte (stride over bits to keep test fast & thorough)
      let rejected = 0;
      let totalFlips = 0;
      for (let i = 0; i < orig.length; i++) {
        for (const bit of [0, 3, 7]) {
          totalFlips++;
          const mut = orig.slice();
          mut[i] = mut[i]! ^ (1 << bit);
          const res = await decodeInput(mut);
          expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
          if (res.status !== ST.OK) rejected++;
        }
      }
      expect(totalFlips).toBeGreaterThan(200);
      expect(rejected).toBeGreaterThan(0);
    }
  }, 30000);

  test("random malformed byte sequences and >4096 B inputs never trap", async () => {
    let s = 0x1234_5678;
    const nextByte = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return (s >>> 24) & 0xff;
    };
    for (let trial = 0; trial < 200; trial++) {
      const len = trial % 64;
      const buf = new Uint8Array(len);
      for (let i = 0; i < len; i++) buf[i] = nextByte();
      if (trial % 2 === 0 && len > 0) buf[0] = 0x01; // force v1 header to stress deeper parser
      const res = await decodeInput(buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }

    // Oversized > 4096 B must return LIMIT
    const big = new Uint8Array(4097);
    big[0] = 0x01;
    expect((await decodeInput(big, Infinity)).status).toBe(ST.LIMIT);
  });
});

describe("documentation & spec terminology checks", () => {
  test("README.md, FORMAT.md, MAPPING.md, and model.d.ts have 0 retired terms", () => {
    for (const rel of ["README.md", "FORMAT.md", "MAPPING.md", "model.d.ts"]) {
      const txt = readFileSync(new URL(`./${rel}`, import.meta.url), "utf8");
      expect(checkSpecRetiredTerms(txt)).toEqual([]);
    }
  });
});
