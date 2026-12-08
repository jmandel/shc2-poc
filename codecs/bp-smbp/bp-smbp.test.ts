/**
 * bp-smbp.test.ts — Comprehensive Full FHIR Lockdown verification suite for the hash-addressed
 * `bp-smbp` (Home Blood Pressure & SMBP) CODEC-ABI v0.2 WASM codec.
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { pack, parse, parseEnvelope } from "../../src/card.ts";
import { FromBundleSafetyError } from "../../src/from-bundle.ts";
import { callCodecExport, CodecError, hex, hexToBytes, readCodecInfo, runCodec, sha256, validateBundle } from "../../src/host.ts";
import { bytesToDigits, cardBytesFromText, digitsToBytes, toQr } from "../../src/transport.ts";
import { auditWasm } from "../../src/wasm-audit.ts";
import { checkSpecRetiredTerms } from "../../web/site/shared/terms.ts";
import { BUDGET_STEPS } from "./budget.ts";
import { canProjectBpBundle, fromBundle } from "./from-bundle.ts";
import type {
  BpCategory,
  Shc2BpSmbpBundle,
  Shc2BpSmbpBundleEntry,
  Shc2BpSmbpCardContents,
  Shc2BpSmbpCodeableConcept,
  Shc2BpSmbpReading,
  Shc2BpSmbpReadingComponent,
  ShlInput,
} from "./model.d.ts";

const ST = { OK: 0, MALFORMED: 1, UNSUPPORTED: 2, LIMIT: 3 };
const wasmBytes = new Uint8Array(await Bun.file(new URL("./bp-smbp.wasm", import.meta.url)).arrayBuffer());
const wasmMod = await WebAssembly.compile(wasmBytes);
const wasmSha = await sha256(wasmBytes);
const wasmShaHex = hex(wasmSha);

const encodeCard = (cardJson: string) => callCodecExport(wasmMod, "shc_encode", cardJson);
const decodeInput = (input: Uint8Array, maxInputBytes?: number) =>
  callCodecExport(wasmMod, "shc_decode", input, maxInputBytes !== undefined ? { maxInputBytes } : undefined);

const EXAMPLE_NAMES = [
  "minimal-7d",
  "controlled-30d",
  "stage2-90d",
  "pregnancy-preeclampsia-watch",
] as const;

const P_BUNDLE = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle";
const P_PATIENT = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-patient";
const P_READING = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-reading";
const P_HR = "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-heart-rate";

const CODEC_PROVENANCE_TAG = {
  system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance",
  code: "codec-derived",
  display: "Computed deterministically by WASM codec from raw home BP readings",
};

function loadExample(name: string): Shc2BpSmbpCardContents {
  return JSON.parse(readFileSync(new URL(`./examples/${name}.json`, import.meta.url), "utf8"));
}

function divRound(num: number, den: number): number {
  return Math.floor((num + Math.floor(den / 2)) / den);
}

function parseLocalMin(ts: string): { day: number; tod: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::00)?([+-]\d{2}:\d{2}|Z)$/.exec(ts);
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

function getRes(bundle: any, id: string): any {
  const e = bundle.entry.find((x: any) => x.resource?.id === id);
  if (!e) throw new Error(`missing resource id=${id}`);
  return e.resource;
}

function getComp(obs: any, code: string): any {
  return obs.component?.find((c: any) => c.code?.coding?.some((k: any) => k.code === code));
}

function getReadings(bundle: any): Shc2BpSmbpReading[] {
  return bundle.entry
    .map((e: any) => e.resource)
    .filter((r: any) => r.resourceType === "Observation" && r.code?.coding?.some((c: any) => c.code === "85354-9"));
}

function summarizeReadings(readings: Shc2BpSmbpReading[]) {
  const parsed = readings.map((r) => ({
    time: r.effectiveDateTime,
    sys: getComp(r, "8480-6").valueQuantity.value as number,
    dia: getComp(r, "8462-4").valueQuantity.value as number,
    hr: getComp(r, "8867-4")?.valueQuantity?.value as number | undefined,
    ...parseLocalMin(r.effectiveDateTime),
  }));
  const firstDay = parsed[0]!.day;
  const lastDay = parsed[parsed.length - 1]!.day;
  const spanDays = lastDay - firstDay + 1;
  const distinctDays = new Set(parsed.map((p) => p.day)).size;

  const avgOf = (arr: typeof parsed) => {
    const n = arr.length;
    const sumSys = arr.reduce((a, x) => a + x.sys, 0);
    const sumDia = arr.reduce((a, x) => a + x.dia, 0);
    const hrs = arr.filter((x) => x.hr !== undefined).map((x) => x.hr!);
    return {
      count: n,
      start: arr[0]!.time,
      end: arr[n - 1]!.time,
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

interface ReadingInit {
  time: string;
  sys: number;
  dia: number;
  hr?: number;
  bodySite?: Shc2BpSmbpCodeableConcept;
  posture?: Shc2BpSmbpCodeableConcept;
  cuff?: Shc2BpSmbpCodeableConcept;
  irregularPulse?: boolean;
  note?: string;
}

function makeReading(idx: number, init: ReadingInit, patRef = "resource:0"): Shc2BpSmbpReading {
  const comps: Shc2BpSmbpReadingComponent[] = [
    {
      code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] },
      valueQuantity: { value: init.sys, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
    },
    {
      code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] },
      valueQuantity: { value: init.dia, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
    },
  ];
  if (init.hr !== undefined) {
    comps.push({
      code: { coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }] },
      valueQuantity: { value: init.hr, unit: "/min", system: "http://unitsofmeasure.org", code: "/min" },
    });
  }
  if (init.posture) {
    comps.push({
      code: {
        coding: [{ system: "http://loinc.org", code: "8361-8", display: "Bdy position with respect to gravity" }],
      },
      valueCodeableConcept: init.posture,
    });
  }
  if (init.cuff) {
    comps.push({
      code: {
        coding: [{ system: "http://loinc.org", code: "8358-4", display: "Blood pressure device Cuff size" }],
      },
      valueCodeableConcept: init.cuff,
    });
  }
  if (init.irregularPulse) {
    comps.push({
      code: {
        coding: [
          {
            system: "https://lab.smarthealth.cards/CodeSystem/bp-smbp",
            code: "irregular-pulse",
            display: "Irregular pulse detected",
          },
        ],
      },
      valueBoolean: true,
    });
  }

  return {
    resourceType: "Observation",
    id: `bp-${idx}`,
    meta: { profile: [P_READING] },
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
    code: {
      coding: [
        {
          system: "http://loinc.org",
          code: "85354-9",
          display: "Blood pressure panel with all children optional",
        },
      ],
    },
    subject: { reference: patRef },
    effectiveDateTime: init.time,
    issued: init.time,
    performer: [{ reference: patRef }],
    ...(init.note !== undefined ? { note: [{ text: init.note }] } : {}),
    ...(init.bodySite !== undefined ? { bodySite: init.bodySite } : {}),
    component: comps,
  };
}

function makeCard(
  readings: ReadingInit[],
  opts?: {
    identifier?: { system?: string; value: string };
    timestamp?: string;
    patient?: Record<string, unknown>;
    extraEntries?: Shc2BpSmbpBundleEntry[];
    shlink?: ShlInput;
  },
): Shc2BpSmbpCardContents {
  const entries: Shc2BpSmbpBundleEntry[] = [
    {
      fullUrl: "resource:0",
      resource: {
        resourceType: "Patient",
        id: "0",
        meta: { profile: [P_PATIENT] },
        ...(opts?.patient ?? {}),
      } as any,
    },
  ];
  let idx = 1;
  if (opts?.extraEntries) {
    for (const e of opts.extraEntries) {
      entries.push(e);
      idx++;
    }
  }
  readings.forEach((r, i) => {
    entries.push({ fullUrl: `resource:${idx++}`, resource: makeReading(i, r) });
  });
  const bundle: Shc2BpSmbpBundle = {
    resourceType: "Bundle",
    meta: { profile: [P_BUNDLE] },
    ...(opts?.identifier ? { identifier: opts.identifier } : {}),
    type: "collection",
    ...(opts?.timestamp ? { timestamp: opts.timestamp } : {}),
    entry: entries,
  };
  return opts?.shlink ? { bundle, shlink: opts.shlink } : { bundle };
}

describe("static audit & CODEC-ABI v0.2 introspection", () => {
  test("bp-smbp.wasm passes auditWasm with 0 violations, 0 imports, host-policy bounded memory, and exact exports", () => {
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

  test("shc_info() returns exact CODEC-ABI v0.2 v3 metadata", async () => {
    const info = await readCodecInfo(wasmMod);
    expect(info).toEqual({
      abi: "0.2",
      name: "bp-smbp",
      version: "3.0.0",
      fhirVersion: "4.0.1",
      bundleType: "collection",
      canonical: false,
      preserveOriginalIds: true,
      profileHints: [
        "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle",
        "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/average-smbp",
        "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/self-measured-bp",
      ],
      hasEncode: true,
    });
  });

  test("codec.json declares hash-addressed bp-smbp metadata", () => {
    const manifest = JSON.parse(readFileSync(new URL("./codec.json", import.meta.url), "utf8"));
    expect(manifest.name).toBe("bp-smbp");
    expect(manifest.addressing).toBe("hash-addressed");
  });
});

describe("showcase samples: Full FHIR Lockdown lossless round-trip, bit-for-bit idempotence & derived summaries", () => {
  for (const name of EXAMPLE_NAMES) {
    test(`${name}: hash-addressed card + QR transport + runCodec + bit-for-bit shc_encode(shc_decode(wire)) === wire`, async () => {
      const cardInput = loadExample(name);

      // 1. Encode closed FHIR card-contents envelope -> compact binary payload
      const enc = await encodeCard(JSON.stringify(cardInput));
      expect(enc.status, `encode(${name}) failed: ${enc.text}`).toBe(ST.OK);
      expect(enc.bytes.length).toBeGreaterThan(0);
      expect(enc.bytes.length).toBeLessThanOrEqual(4096);

      // 2. Pack hash-addressed card & round-trip through QR numeric digits
      const card = pack({ codec: { sha256: wasmSha }, input: enc.bytes });
      expect(card.length).toBe(33 + enc.bytes.length + 2);
      const digits = bytesToDigits(card);
      expect(digitsToBytes(digits)).toEqual(card);
      const qr = toQr(card, { ecLevel: "L", maxVersion: 40 });
      expect(qr.version).toBeLessThanOrEqual(40);

      // 3. Parse card & decode via official host runCodec()
      const parsed = parse(card);
      expect("sha256" in parsed.codec).toBe(true);
      if ("sha256" in parsed.codec) {
        expect(hex(parsed.codec.sha256)).toBe(wasmShaHex);
      }
      const run = await runCodec(wasmMod, parsed.input);
      const bundle = run.bundle;
      expect(bundle.resourceType).toBe("Bundle");
      expect(bundle.type).toBe("collection");

      // ALWAYS emits { "bundle": ... } or { "bundle": ..., "shlink": ... } envelope
      expect(run.text.startsWith('{"bundle":{"resourceType":"Bundle"')).toBe(true);
      if (cardInput.shlink) {
        expect(run.shlink).toEqual(cardInput.shlink);
      } else {
        expect(run.shlink).toBeUndefined();
      }

      // Bit-for-bit idempotence: shc_encode(shc_decode(wire)) === wire
      const reEnc = await encodeCard(run.text);
      expect(reEnc.status, `re-encode(${name}) failed: ${reEnc.text}`).toBe(ST.OK);
      expect(reEnc.bytes).toEqual(enc.bytes);

      // Bundle structure matches input Bundle losslessly
      expect(bundle).toEqual(cardInput.bundle);

      // Independent verification of all codec-derived summary Observations
      const readings = getReadings(bundle);
      const want = summarizeReadings(readings);
      const checkAvg = (id: string, exp: { count: number; avgSys: number; avgDia: number; avgHr?: number; start: string; end: string }) => {
        const obs = getRes(bundle, id);
        expect(obs.meta?.tag).toEqual([CODEC_PROVENANCE_TAG]);
        expect(obs.extension).toEqual([
          {
            url: "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt",
            valueInteger: exp.count,
          },
        ]);
        expect(obs.effectivePeriod).toEqual({ start: exp.start, end: exp.end });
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
      expect(catObs.meta?.tag).toEqual([CODEC_PROVENANCE_TAG]);
      expect(catObs.valueCodeableConcept.text).toBe(want.category);
    });
  }
});

describe("ACC/AHA 2017 categories, standalone HR, escapes & edge cases", () => {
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
      const card = makeCard([{ time: "2026-05-01T08:00:00+00:00", sys, dia }]);
      const enc = await encodeCard(JSON.stringify(card));
      expect(enc.status).toBe(ST.OK);
      const run = await runCodec(wasmMod, enc.bytes);
      const cat = getRes(run.bundle, "bp-category");
      expect(cat.valueCodeableConcept.text).toBe(wantCat);
      expect(cat.interpretation[0].coding[0].code).toBe(wantInterp);
      expect(run.bundle.entry.some((e: any) => e.resource.id === "bp-average-7d")).toBe(false);
      expect(run.bundle.entry.some((e: any) => e.resource.id === "bp-average-pm")).toBe(false);
      expect(run.bundle.entry.some((e: any) => e.resource.id === "bp-average-am")).toBe(true);
      const enc2 = await encodeCard(run.text);
      expect(enc2.status).toBe(ST.OK);
      expect(enc2.bytes).toEqual(enc.bytes);
    });
  }

  test("nocturnal-only reading (02:30) omits both AM and PM averages", async () => {
    const card = makeCard([{ time: "2026-05-01T02:30:00+05:30", sys: 108, dia: 68 }]);
    const enc = await encodeCard(JSON.stringify(card));
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, enc.bytes);
    expect(run.bundle.entry.some((e: any) => e.resource.id === "bp-average-am")).toBe(false);
    expect(run.bundle.entry.some((e: any) => e.resource.id === "bp-average-pm")).toBe(false);
    expect(run.bundle.entry.some((e: any) => e.resource.id === "bp-average-overall")).toBe(true);
    expect((await encodeCard(run.text)).bytes).toEqual(enc.bytes);
  });

  test("max 512 readings + mixed HR + all cuff sizes + multi-day gap + 1-min duplicate round-trips bit-for-bit", async () => {
    const cuffs = [
      ["cuff-pediatric", "Pediatric"],
      ["cuff-small", "Small adult"],
      ["cuff-standard", "Standard adult"],
      ["cuff-large", "Large adult"],
      ["cuff-xl", "Extra-large adult"],
    ] as const;
    const readings: ReadingInit[] = [];
    let t = Date.UTC(2025, 0, 1, 7, 0);
    for (let i = 0; i < 512; i++) {
      const d = new Date(t);
      const pad = (n: number) => String(n).padStart(2, "0");
      const ts = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:00+00:00`;
      const rd: ReadingInit = {
        time: ts,
        sys: 118 + (i % 15),
        dia: 74 + (i % 9),
      };
      if (i % 3 !== 0) rd.hr = 64 + (i % 12);
      if (i < 5) {
        const [code, display] = cuffs[i]!;
        rd.cuff = {
          coding: [{ system: "https://lab.smarthealth.cards/CodeSystem/bp-smbp", code, display }],
        };
      }
      readings.push(rd);
      if (i % 50 === 1) t += 60_000;
      else if (i % 50 === 2) t += 3 * 86_400_000;
      else if (i % 50 === 3) t += 86_400_000;
      else t += 12 * 3_600_000;
    }
    const card = makeCard(readings);
    const enc = await encodeCard(JSON.stringify(card));
    expect(enc.status).toBe(ST.OK);
    expect(enc.bytes.length).toBeLessThanOrEqual(4096);
    const run = await runCodec(wasmMod, enc.bytes);
    const bpObs = getReadings(run.bundle);
    expect(bpObs.length).toBe(512);
    for (let i = 0; i < 5; i++) {
      expect(getComp(bpObs[i], "8358-4")?.valueCodeableConcept?.coding?.[0]?.code).toBe(cuffs[i]![0]);
    }
    const enc2 = await encodeCard(run.text);
    expect(enc2.status).toBe(ST.OK);
    expect(enc2.bytes).toEqual(enc.bytes);
  });

  test("custom shlink flag and non-HTTPS shlink URL round-trip canonically", async () => {
    const shlink: ShlInput = {
      url: "http://clinic.local/shl/bp",
      key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
      flag: "LPX",
      label: "Local clinic archive",
    };
    const card = makeCard([{ time: "2026-05-01T08:00:00+00:00", sys: 120, dia: 78 }], { shlink });
    const enc = await encodeCard(JSON.stringify(card));
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, enc.bytes);
    expect(run.shlink).toEqual(shlink);
    expect((await encodeCard(run.text)).bytes).toEqual(enc.bytes);
  });

  test("standalone HR Observation pairs by timestamp and rejects unpaired HR", async () => {
    const hrEntry: Shc2BpSmbpBundleEntry = {
      fullUrl: "resource:9",
      resource: {
        resourceType: "Observation",
        meta: { profile: [P_HR] },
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
        code: { coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }] },
        subject: { reference: "resource:0" },
        effectiveDateTime: "2026-05-01T08:00:00+00:00",
        performer: [{ reference: "resource:0" }],
        valueQuantity: { value: 66, unit: "/min", system: "http://unitsofmeasure.org", code: "/min" },
      },
    };
    const pairedCard = makeCard([{ time: "2026-05-01T08:00:00+00:00", sys: 120, dia: 78 }], {
      extraEntries: [hrEntry],
    });
    const enc = await encodeCard(JSON.stringify(pairedCard));
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, enc.bytes);
    expect(getComp(getRes(run.bundle, "bp-0"), "8867-4")?.valueQuantity?.value).toBe(66);
    expect((await encodeCard(run.text)).bytes).toEqual(enc.bytes);

    // Unpaired HR at different timestamp MUST be rejected
    const unpairedHr = structuredClone(hrEntry);
    (unpairedHr.resource as any).effectiveDateTime = "2026-05-01T09:00:00+00:00";
    const unpairedCard = makeCard([{ time: "2026-05-01T08:00:00+00:00", sys: 120, dia: 78 }], {
      extraEntries: [unpairedHr],
    });
    expect((await encodeCard(JSON.stringify(unpairedCard))).status).toBe(ST.MALFORMED);
  });

  test("CodeableConcept escapes on bodySite, posture, and cuffSize round-trip losslessly and bit-for-bit", async () => {
    const defaultArmCc: Shc2BpSmbpCodeableConcept = {
      coding: [{ system: "http://snomed.info/sct", code: "5951000", display: "Left wrist region" }],
      text: "Left wrist cuff site",
    };
    const defaultPostureCc: Shc2BpSmbpCodeableConcept = {
      coding: [{ system: "http://snomed.info/sct", code: "102536004", display: "Left lateral decubitus position" }],
      text: "Left-lateral recumbent (OB preeclampsia)",
    };
    const defaultCuffCc: Shc2BpSmbpCodeableConcept = {
      coding: [{ system: "http://snomed.info/sct", code: "706689003", display: "Thigh blood pressure cuff" }],
      text: "Thigh cuff (42-50 cm)",
    };
    const overrideArmText: Shc2BpSmbpCodeableConcept = { text: "Right forearm (AV fistula on left arm)" };
    const overridePostureText: Shc2BpSmbpCodeableConcept = { text: "Semi-recumbent 45 degrees (Fowler's)" };
    const overrideCuffText: Shc2BpSmbpCodeableConcept = { text: "Neonatal #2 cuff (4-8 cm)" };

    const card = makeCard([
      {
        time: "2026-05-10T08:00:00-05:00",
        sys: 138,
        dia: 86,
        bodySite: defaultArmCc,
        posture: defaultPostureCc,
        cuff: defaultCuffCc,
      },
      {
        time: "2026-05-10T12:00:00-05:00",
        sys: 134,
        dia: 84,
        bodySite: defaultArmCc,
        posture: defaultPostureCc,
        cuff: defaultCuffCc,
      },
      {
        time: "2026-05-10T20:00:00-05:00",
        sys: 142,
        dia: 88,
        bodySite: overrideArmText,
        posture: overridePostureText,
        cuff: overrideCuffText,
      },
      {
        time: "2026-05-11T08:00:00-05:00",
        sys: 130,
        dia: 82,
        bodySite: { coding: [{ system: "http://snomed.info/sct", code: "368209003", display: "Right upper arm structure" }] },
        posture: { coding: [{ system: "http://snomed.info/sct", code: "33586001", display: "Sitting position" }] },
        cuff: { coding: [{ system: "https://lab.smarthealth.cards/CodeSystem/bp-smbp", code: "cuff-large", display: "Large adult" }] },
      },
    ]);

    const enc = await encodeCard(JSON.stringify(card));
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, enc.bytes);
    const bpObs = getReadings(run.bundle);
    expect(bpObs.length).toBe(4);
    for (const idx of [0, 1]) {
      expect(bpObs[idx]!.bodySite).toEqual(defaultArmCc);
      expect(getComp(bpObs[idx], "8361-8")?.valueCodeableConcept).toEqual(defaultPostureCc);
      expect(getComp(bpObs[idx], "8358-4")?.valueCodeableConcept).toEqual(defaultCuffCc);
    }
    expect(bpObs[2]!.bodySite).toEqual(overrideArmText);
    expect(getComp(bpObs[2], "8361-8")?.valueCodeableConcept).toEqual(overridePostureText);
    expect(getComp(bpObs[2], "8358-4")?.valueCodeableConcept).toEqual(overrideCuffText);
    expect(bpObs[3]!.bodySite?.coding?.[0]?.code).toBe("368209003");
    expect(getComp(bpObs[3], "8361-8")?.valueCodeableConcept?.coding?.[0]?.code).toBe("33586001");
    expect(getComp(bpObs[3], "8358-4")?.valueCodeableConcept?.coding?.[0]?.code).toBe("cuff-large");
    expect((await encodeCard(run.text)).bytes).toEqual(enc.bytes);
  });

  test("round-trips optional Bundle identifier, timestamp, patient.identifier, and Z UTC timestamp", async () => {
    const card = makeCard([{ time: "2026-05-01T08:00:00Z", sys: 118, dia: 76 }], {
      identifier: { system: "urn:ietf:rfc:3986", value: "urn:uuid:12345678-1234-4123-8123-1234567890ab" },
      timestamp: "2026-05-01T08:05:00Z",
      patient: {
        name: [{ family: "Ng", given: ["Mei"] }],
        identifier: [{ system: "urn:oid:2.16.840.1.113883.19.5", value: "MRN-42" }],
      },
    });
    const enc = await encodeCard(JSON.stringify(card));
    expect(enc.status).toBe(ST.OK);
    const run = await runCodec(wasmMod, enc.bytes);
    expect(run.bundle.identifier).toEqual(card.bundle.identifier);
    expect(run.bundle.timestamp).toBe(card.bundle.timestamp);
    expect(run.bundle.entry[0].resource.identifier).toEqual((card.bundle.entry[0]!.resource as any).identifier);
    expect(getRes(run.bundle, "bp-0").effectiveDateTime).toBe("2026-05-01T08:00:00+00:00");
    expect((await encodeCard(run.text)).bytes).toEqual(enc.bytes);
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
          const enc = await encodeCard(JSON.stringify(vec.model));
          expect(enc.status).toBe(ST.OK);
          expect(hex(enc.bytes)).toBe(vec.inputHex);
          const run = await runCodec(wasmMod, rawInput);
          expect(run.bundle.entry.length).toBe(vec.expectedEntries);
          expect(run.bundle).toEqual(vec.expectedBundle);
          if (vec.expectedShlink) expect(run.shlink).toEqual(vec.expectedShlink);
          expect((await encodeCard(run.text)).bytes).toEqual(enc.bytes);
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

describe("Full FHIR Lockdown input validation, tamper rejections & v3 open-world zero-coercion", () => {
  test("rejects bare Bundle, empty {}, and unknown envelope keys; supports link-only { shlink } in v3", async () => {
    const valid = loadExample("minimal-7d");
    expect((await encodeCard(JSON.stringify(valid.bundle))).status).toBe(ST.MALFORMED);
    expect((await encodeCard("{}")).status).toBe(ST.MALFORMED);
    expect((await encodeCard(JSON.stringify({ ...valid, extra: 1 }))).status).toBe(ST.MALFORMED);

    const linkOnly = {
      shlink: {
        url: "https://ex.test/s",
        key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
      },
    };
    const encLink = await encodeCard(JSON.stringify(linkOnly));
    expect(encLink.status).toBe(ST.OK);
    const decLink = await decodeInput(encLink.bytes);
    expect(decLink.status).toBe(ST.OK);
    expect(JSON.parse(decLink.text)).toEqual(linkOnly);
  });

  test("v3 open-world zero-coercion lossless round-trip (sub-minute timestamps, decimal mmHg, MedicationStatement, extensions)", async () => {
    const openWorld = {
      bundle: {
        resourceType: "Bundle",
        type: "collection",
        entry: [
          {
            fullUrl: "urn:uuid:11111111-1111-4111-8111-111111111111",
            resource: {
              resourceType: "Patient",
              id: "pat-ow-bp",
              name: [{ family: "Reyes", given: ["Carlos"] }],
              telecom: [{ system: "phone", value: "555-0142" }],
            },
          },
          {
            fullUrl: "urn:uuid:22222222-2222-4222-8222-222222222222",
            resource: {
              resourceType: "Observation",
              id: "bp-clinic-1",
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
              code: {
                coding: [
                  {
                    system: "http://loinc.org",
                    code: "85354-9",
                    display: "Blood pressure panel with all children optional",
                  },
                ],
              },
              subject: { reference: "Patient/pat-ow-bp" },
              effectiveDateTime: "2026-05-01T08:15:42-04:00",
              component: [
                {
                  code: { coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }] },
                  valueQuantity: { value: 132.5, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
                },
                {
                  code: { coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }] },
                  valueQuantity: { value: 84, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
                },
              ],
              extension: [{ url: "http://example.org/ext/protocol", valueString: "clinic-3x-averaged" }],
            },
          },
          {
            fullUrl: "urn:uuid:33333333-3333-4333-8333-333333333333",
            resource: {
              resourceType: "MedicationStatement",
              id: "med-htn-1",
              status: "active",
              medicationCodeableConcept: { text: "Lisinopril 10 mg oral tablet daily" },
              subject: { reference: "Patient/pat-ow-bp" },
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
  });

  test("rejects tampered codec-derived summaries (systolic, count, category)", async () => {
    const valid = loadExample("minimal-7d");

    const badSys = structuredClone(valid);
    getRes(badSys.bundle, "bp-average-overall").component[0].valueQuantity.value = 150;
    expect((await encodeCard(JSON.stringify(badSys))).status).toBe(ST.MALFORMED);

    const badCount = structuredClone(valid);
    getRes(badCount.bundle, "bp-average-overall").extension[0].valueInteger = 99;
    expect((await encodeCard(JSON.stringify(badCount))).status).toBe(ST.MALFORMED);

    const badCat = structuredClone(valid);
    getRes(badCat.bundle, "bp-category").valueCodeableConcept.coding[0].code = "hypertensive-crisis";
    expect((await encodeCard(JSON.stringify(badCat))).status).toBe(ST.MALFORMED);
  });

  test("rejects clinical & structural violations", async () => {
    // Diastolic >= systolic
    expect((await encodeCard(JSON.stringify(makeCard([{ time: "2026-05-01T08:00:00+00:00", sys: 120, dia: 120 }])))).status).toBe(ST.MALFORMED);
    // Out-of-range systolic / diastolic / HR
    expect((await encodeCard(JSON.stringify(makeCard([{ time: "2026-05-01T08:00:00+00:00", sys: 49, dia: 35 }])))).status).toBe(ST.MALFORMED);
    expect((await encodeCard(JSON.stringify(makeCard([{ time: "2026-05-01T08:00:00+00:00", sys: 301, dia: 120 }])))).status).toBe(ST.MALFORMED);
    expect((await encodeCard(JSON.stringify(makeCard([{ time: "2026-05-01T08:00:00+00:00", sys: 90, dia: 29 }])))).status).toBe(ST.MALFORMED);
    expect((await encodeCard(JSON.stringify(makeCard([{ time: "2026-05-01T08:00:00+00:00", sys: 120, dia: 80, hr: 251 }])))).status).toBe(ST.MALFORMED);
    // Duplicate timestamps
    expect(
      (
        await encodeCard(
          JSON.stringify(
            makeCard([
              { time: "2026-05-01T08:00:00+00:00", sys: 120, dia: 80 },
              { time: "2026-05-01T08:00:00+00:00", sys: 122, dia: 81 },
            ]),
          ),
        )
      ).status,
    ).toBe(ST.MALFORMED);
    // Mismatched UTC offsets
    expect(
      (
        await encodeCard(
          JSON.stringify(
            makeCard([
              { time: "2026-05-01T08:00:00-05:00", sys: 120, dia: 80 },
              { time: "2026-05-01T19:00:00+00:00", sys: 122, dia: 81 },
            ]),
          ),
        )
      ).status,
    ).toBe(ST.MALFORMED);
    // Non-zero seconds & -00:00
    expect((await encodeCard(JSON.stringify(makeCard([{ time: "2026-05-01T08:00:30+00:00", sys: 120, dia: 80 }])))).status).toBe(ST.MALFORMED);
    expect((await encodeCard(JSON.stringify(makeCard([{ time: "2026-05-01T08:00:00-00:00", sys: 120, dia: 80 }])))).status).toBe(ST.MALFORMED);
    // Control char in note
    expect((await encodeCard(JSON.stringify(makeCard([{ time: "2026-05-01T08:00:00+00:00", sys: 120, dia: 80, note: "bad\nline" }])))).status).toBe(ST.MALFORMED);
    // Bad shlink key trailing bits
    expect(
      (
        await encodeCard(
          JSON.stringify(
            makeCard([{ time: "2026-05-01T08:00:00+00:00", sys: 120, dia: 80 }], {
              shlink: { url: "https://ex.test/s", key: "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh9" },
            }),
          ),
        )
      ).status,
    ).toBe(ST.MALFORMED);
    // Malformed CodeableConcept escapes (>4 codings -> LIMIT, empty -> MALFORMED)
    expect((await encodeCard(JSON.stringify(makeCard([{ time: "2026-05-01T08:00:00+00:00", sys: 120, dia: 78, bodySite: {} }])))).status).toBe(ST.MALFORMED);
    expect((await encodeCard(JSON.stringify(makeCard([{ time: "2026-05-01T08:00:00+00:00", sys: 120, dia: 78, bodySite: { coding: [] } }])))).status).toBe(ST.MALFORMED);
    expect(
      (
        await encodeCard(
          JSON.stringify(
            makeCard([
              {
                time: "2026-05-01T08:00:00+00:00",
                sys: 120,
                dia: 78,
                bodySite: { coding: [{ code: "a" }, { code: "b" }, { code: "c" }, { code: "d" }, { code: "e" }] },
              },
            ]),
          ),
        )
      ).status,
    ).toBe(ST.LIMIT);
    // Duplicate JSON keys
    expect((await encodeCard('{"bundle":{},"bundle":{}}')).status).toBe(ST.MALFORMED);
  });

  test("rejects > 512 readings with LIMIT", async () => {
    const readings: ReadingInit[] = [];
    for (let i = 0; i < 513; i++) {
      const d = new Date(Date.UTC(2026, 0, 1, 0, i));
      const p = (n: number) => String(n).padStart(2, "0");
      readings.push({
        time: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:00+00:00`,
        sys: 120,
        dia: 78,
      });
    }
    const res = await encodeCard(JSON.stringify(makeCard(readings)));
    expect(res.status).toBe(ST.LIMIT);
  });
});

describe("budget steps on closed Shc2BpSmbpCardContents", () => {
  test("stage2-90d drops notes and trims 30d/14d with clean re-encoding and idempotence", async () => {
    let cur = loadExample("stage2-90d");
    const baseEnc = await encodeCard(JSON.stringify(cur));
    expect(baseEnc.status).toBe(ST.OK);
    let prevBytes = baseEnc.bytes.length;

    for (const id of ["drop-reading-notes", "keep-last-30d", "keep-last-14d"]) {
      const step = BUDGET_STEPS.find((s) => s.id === id)!;
      const r1 = step.apply(cur);
      expect(r1.changed).toBe(true);
      const enc = await encodeCard(JSON.stringify(r1.model));
      expect(enc.status, `step ${id} failed encode: ${enc.text}`).toBe(ST.OK);
      expect(enc.bytes.length).toBeLessThan(prevBytes);
      prevBytes = enc.bytes.length;
      expect(step.apply(r1.model).changed).toBe(false);
      cur = r1.model;
    }
  });

  test("keep-one-am-pm-per-day preserves standing orthostatic and irregularPulse: true readings", async () => {
    const sitting = { coding: [{ system: "http://snomed.info/sct", code: "33586001", display: "Sitting position" }] };
    const standing = { coding: [{ system: "http://snomed.info/sct", code: "10904000", display: "Orthostatic body position" }] };
    const card = makeCard([
      { time: "2026-04-01T07:10:00-05:00", sys: 126, dia: 78, posture: sitting, irregularPulse: true },
      { time: "2026-04-01T07:15:00-05:00", sys: 142, dia: 86, posture: sitting },
      { time: "2026-04-01T07:20:00-05:00", sys: 134, dia: 82, posture: sitting },
      { time: "2026-04-01T07:25:00-05:00", sys: 120, dia: 76, posture: standing },
      { time: "2026-04-01T19:00:00-05:00", sys: 148, dia: 88, posture: sitting, irregularPulse: true },
      { time: "2026-04-01T19:05:00-05:00", sys: 136, dia: 84, posture: sitting },
    ]);
    const collapseStep = BUDGET_STEPS.find((s) => s.id === "keep-one-am-pm-per-day")!;
    const collapsed = collapseStep.apply(card);
    expect(collapsed.changed).toBe(true);
    const keptReadings = getReadings(collapsed.model.bundle);
    expect(keptReadings.map((r) => getComp(r, "8480-6").valueQuantity.value)).toEqual([126, 142, 120, 148, 136]);
    const enc = await encodeCard(JSON.stringify(collapsed.model));
    expect(enc.status).toBe(ST.OK);
    expect(collapseStep.apply(collapsed.model).changed).toBe(false);
  });
});

describe("fuzzing: truncation, bit-flips, and malformed payloads (0 WASM traps)", () => {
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

  test("all truncations and single-bit flips of minimal-7d and pregnancy-preeclampsia-watch never trap", async () => {
    const call = makeReusableCaller();
    for (const name of ["minimal-7d", "pregnancy-preeclampsia-watch"]) {
      const enc = await encodeCard(JSON.stringify(loadExample(name)));
      expect(enc.status).toBe(ST.OK);
      const orig = enc.bytes;

      for (let len = 0; len < orig.length; len++) {
        const res = call(orig.subarray(0, len));
        expect(res.status).not.toBe(ST.OK);
      }

      let rejected = 0;
      let totalFlips = 0;
      for (let i = 0; i < orig.length; i++) {
        for (const bit of [0, 3, 7]) {
          totalFlips++;
          const mut = orig.slice();
          mut[i] = mut[i]! ^ (1 << bit);
          const res = call(mut);
          expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
          if (res.status !== ST.OK) rejected++;
        }
      }
      expect(totalFlips).toBeGreaterThan(200);
      expect(rejected).toBeGreaterThan(0);
    }
  }, 180_000);

  test("random malformed byte sequences never trap", () => {
    const call = makeReusableCaller();
    let s = 0x1234_5678;
    const nextByte = () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return (s >>> 24) & 0xff;
    };
    for (let trial = 0; trial < 200; trial++) {
      const len = trial % 64;
      const buf = new Uint8Array(len);
      for (let i = 0; i < len; i++) buf[i] = nextByte();
      if (trial % 2 === 0 && len > 0) buf[0] = 0x05;
      const res = call(buf);
      expect([ST.OK, ST.MALFORMED, ST.UNSUPPORTED, ST.LIMIT]).toContain(res.status);
    }
  });
});

describe("pocket-cards-v2: summary-only wire mode, derived summary verification, :SS logging & safety gate", () => {
  test("summary-only AverageSMBP (0 raw readings) projects, encodes compactly, and round-trips bit-for-bit", async () => {
    const summaryOnlyBundle = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:pat-sum-1",
          resource: {
            resourceType: "Patient",
            name: [{ family: "Vega", given: ["Mateo"] }],
            gender: "male",
            birthDate: "1968-11-04",
          },
        },
        {
          fullUrl: "urn:uuid:avg-sum-1",
          resource: {
            resourceType: "Observation",
            extension: [
              {
                url: "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt",
                valueInteger: 28,
              },
            ],
            status: "final",
            category: [
              {
                coding: [
                  {
                    system: "http://terminology.hl7.org/CodeSystem/observation-category",
                    code: "vital-signs",
                  },
                ],
              },
            ],
            code: {
              coding: [{ system: "http://loinc.org", code: "96607-7" }],
            },
            subject: { reference: "urn:uuid:pat-sum-1" },
            effectivePeriod: {
              start: "2026-03-01T07:10:25-05:00",
              end: "2026-03-14T19:45:40-05:00",
            },
            issued: "2026-03-14T19:45:40-05:00",
            performer: [{ reference: "urn:uuid:pat-sum-1" }],
            component: [
              {
                code: { coding: [{ system: "http://loinc.org", code: "96608-5" }] },
                valueQuantity: { value: 136, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "96609-3" }] },
                valueQuantity: { value: 86, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" },
              },
              {
                code: { coding: [{ system: "http://loinc.org", code: "8867-4" }] },
                valueQuantity: { value: 70, unit: "/min", system: "http://unitsofmeasure.org", code: "/min" },
              },
            ],
          },
        },
      ],
    };

    expect(canProjectBpBundle(summaryOnlyBundle)).toBeGreaterThanOrEqual(90);
    const proj = fromBundle(summaryOnlyBundle);
    expect(proj.clinicalUnmapped).toEqual([]);
    // Non-zero seconds on effectivePeriod.start and end logged in structuralIgnored
    expect(proj.structuralIgnored.some((s) => s.path === "effectivePeriod.start" && s.reason.includes(":25"))).toBe(true);
    expect(proj.structuralIgnored.some((s) => s.path === "effectivePeriod.end" && s.reason.includes(":40"))).toBe(true);

    const enc = await encodeCard(JSON.stringify(proj.model));
    expect(enc.status).toBe(ST.OK);
    expect(enc.bytes.length).toBeLessThan(128);

    const dec = await decodeInput(enc.bytes);
    expect(dec.status).toBe(ST.OK);
    const decoded = JSON.parse(dec.text) as { bundle: Shc2BpSmbpBundle };
    expect(() => validateBundle(decoded.bundle)).not.toThrow();

    const readings = getReadings(decoded.bundle);
    expect(readings.length).toBe(0);
    const avg = getRes(decoded.bundle, "bp-average-overall");
    expect(avg.meta?.tag).toBeUndefined(); // primary wire data, NOT codec-derived
    expect(avg.extension[0].valueInteger).toBe(28);
    expect(getComp(avg, "8480-6").valueQuantity.value).toBe(136);
    expect(getComp(avg, "8462-4").valueQuantity.value).toBe(86);
    expect(getComp(avg, "8867-4").valueQuantity.value).toBe(70);

    const cat = getRes(decoded.bundle, "bp-category");
    expect(cat.meta?.tag?.[0]?.code).toBe("codec-derived");
    expect(cat.valueCodeableConcept.coding[0].code).toBe("stage-1-hypertension");

    // Bit-for-bit canonicality
    const reEnc = await encodeCard(dec.text);
    expect(reEnc.status).toBe(ST.OK);
    expect(reEnc.bytes).toEqual(enc.bytes);
  });

  test("verifyDerivedSummary catches CardX AverageSMBP discrepancy in clinicalUnmapped[] and logs :SS truncation in structuralIgnored", () => {
    const bundleWithDiscrepantSummary = {
      resourceType: "Bundle",
      type: "collection",
      entry: [
        {
          fullUrl: "urn:uuid:p1",
          resource: { resourceType: "Patient", name: [{ family: "Ng", given: ["Lin"] }] },
        },
        {
          fullUrl: "urn:uuid:r1",
          resource: {
            resourceType: "Observation",
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs" }] }],
            code: { coding: [{ system: "http://loinc.org", code: "85354-9" }] },
            subject: { reference: "urn:uuid:p1" },
            effectiveDateTime: "2026-04-01T08:00:37-05:00",
            issued: "2026-04-01T08:00:37-05:00",
            performer: [{ reference: "urn:uuid:p1" }],
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "8480-6" }] }, valueQuantity: { value: 120, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" } },
              { code: { coding: [{ system: "http://loinc.org", code: "8462-4" }] }, valueQuantity: { value: 78, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" } },
            ],
          },
        },
        {
          fullUrl: "urn:uuid:avg1",
          resource: {
            resourceType: "Observation",
            extension: [
              { url: "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt", valueInteger: 14 },
            ],
            status: "final",
            category: [{ coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category", code: "vital-signs" }] }],
            code: { coding: [{ system: "http://loinc.org", code: "96607-7" }] },
            subject: { reference: "urn:uuid:p1" },
            effectivePeriod: { start: "2026-03-19T08:00:00-05:00", end: "2026-04-01T08:00:00-05:00" },
            issued: "2026-04-01T08:00:00-05:00",
            performer: [{ reference: "urn:uuid:p1" }],
            component: [
              { code: { coding: [{ system: "http://loinc.org", code: "96608-5" }] }, valueQuantity: { value: 148, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" } },
              { code: { coding: [{ system: "http://loinc.org", code: "96609-3" }] }, valueQuantity: { value: 92, unit: "mmHg", system: "http://unitsofmeasure.org", code: "mm[Hg]" } },
            ],
          },
        },
      ],
    };

    const proj = fromBundle(bundleWithDiscrepantSummary);
    expect(proj.clinicalUnmapped.some((u) => u.path === "derivedSummary.systolic")).toBe(true);
    expect(proj.clinicalUnmapped.some((u) => u.path === "derivedSummary.diastolic")).toBe(true);
    expect(proj.clinicalUnmapped.some((u) => u.path === "derivedSummary.numberOfMeasurements")).toBe(true);
    // Discrepant summary must NOT be silently buried in structuralIgnored
    expect(proj.structuralIgnored.some((s) => s.entryIndex === 2 && !s.path)).toBe(false);
    // Sub-minute :37 truncation logged in structuralIgnored
    expect(proj.structuralIgnored.some((s) => s.entryIndex === 1 && s.path === "effectiveDateTime" && s.reason.includes(":37"))).toBe(true);
  });

  test("checkSafetyExtensions fails closed with FromBundleSafetyError on modifierExtension", () => {
    const example = structuredClone(loadExample("minimal-7d").bundle) as any;
    example.entry[0].resource.modifierExtension = [
      { url: "https://example.org/fhir/StructureDefinition/negated-record", valueBoolean: true },
    ];
    expect(() => fromBundle(example, { strict: false })).toThrow(FromBundleSafetyError);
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
