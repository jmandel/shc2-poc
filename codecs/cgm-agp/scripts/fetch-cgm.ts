#!/usr/bin/env bun
/**
 * Fetches real FreeStyle Libre CGM data from the published HL7 CGM IG SHL bundle
 * and generates the 4 committed showcase CgmRecord examples under ../examples/.
 *
 * Usage:
 *   bun codecs/cgm-agp/scripts/fetch-cgm.ts [optional-local-bundle.json]
 */

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { CgmRecord } from "../model.d.ts";

const SOURCE_URL =
  "https://joshuamandel.com/cgm/shl/120day_agp_bundle_unguessable_shl_id0000000.decrypted.json";

const EXAMPLES_DIR = resolve(dirname(import.meta.path), "../examples");

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatLocalFromUtcMs(
  utcMs: number,
  offsetMin: number,
  precision: "minute" | "second",
): string {
  const localMs = utcMs + offsetMin * 60_000;
  const d = new Date(localMs);
  const yyyy = d.getUTCFullYear();
  const mm = pad2(d.getUTCMonth() + 1);
  const dd = pad2(d.getUTCDate());
  const hh = pad2(d.getUTCHours());
  const mi = pad2(d.getUTCMinutes());
  const ss = pad2(d.getUTCSeconds());
  const sign = offsetMin < 0 ? "-" : "+";
  const absOff = Math.abs(offsetMin);
  const offStr = `${sign}${pad2(Math.floor(absOff / 60))}:${pad2(absOff % 60)}`;
  return precision === "minute"
    ? `${yyyy}-${mm}-${dd}T${hh}:${mi}${offStr}`
    : `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}${offStr}`;
}

/** Deterministic PRNG (Mulberry32) for reproducible synthetic T1D showcase trace. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Generates a realistic 14-day Type 1 Diabetes CGM trace (5-minute grid) with:
 *  - Post-prandial glucose spikes (220-290 mg/dL)
 *  - Nocturnal hypoglycemia (<70 and <54 mg/dL)
 *  - Dawn phenomenon (04:00-08:00 rise)
 *  - Realistic sensor dropouts (~94% sensor active wear)
 *  - All 5 TIR bands represented, GMI ~7.3%, CV ~38%
 */
function buildSyntheticT1d(): CgmRecord {
  const rng = mulberry32(20240901);
  const offsetMin = -300; // -05:00
  const startUtcMs = Date.UTC(2024, 8, 1, 5, 0, 0); // 2024-09-01T00:00-05:00
  const totalSlots = 14 * 288; // 4,032 5-minute slots

  // Realistic sensor gap windows (~6% missing => ~94% active wear):
  // e.g., sensor change warm-up (2h), overnight compression dropouts, brief BLE gaps
  const gaps: [number, number][] = [
    [185, 197],    // 1h brief signal loss (12 slots)
    [612, 636],    // 2h overnight compression/dropout (24 slots)
    [1180, 1192],  // 1h signal loss (12 slots)
    [1728, 1764],  // 3h sensor replacement + warm-up (36 slots)
    [2240, 2260],  // 1h40 dropout (20 slots)
    [2680, 2708],  // 2h20 dropout (28 slots)
    [3110, 3142],  // 2h40 dropout (32 slots)
    [3456, 3504],  // 4h sensor replacement + warm-up (48 slots)
    [3820, 3848],  // 2h20 dropout (28 slots)
  ]; // total dropped = 240 slots => 3,792 / 4,032 = 94.05% -> 94.0% active wear

  const inGap = (slot: number) => gaps.some(([a, b]) => slot >= a && slot < b);

  // Per-day meal schedules & nocturnal hypo nights (deterministic)
  const dayParams = Array.from({ length: 14 }, (_, d) => ({
    dawnAmp: 35 + Math.round(rng() * 35), // Dawn phenomenon rise 04:00-08:00
    bTime: 7.0 + rng() * 1.1,             // Breakfast hour
    bPeak: 145 + rng() * 115,             // Breakfast post-prandial excursion
    lTime: 12.0 + rng() * 1.3,            // Lunch hour
    lPeak: 160 + rng() * 120,             // Lunch post-prandial excursion
    dTime: 18.0 + rng() * 1.4,            // Dinner hour
    dPeak: 175 + rng() * 125,             // Dinner post-prandial excursion
    baseShift: (rng() - 0.5) * 76,        // Day-to-day insulin sensitivity swing
    hypoNight: d % 2 === 1 || d === 4 || d === 10,
    severeHypo: d === 1 || d === 4 || d === 8 || d === 11, // Dips <54 mg/dL
    hypoHour: 1.5 + rng() * 2.5,
    afternoonDip: d === 2 || d === 6 || d === 9 || d === 12,
  }));

  const readings: { time: string; mgdl: number }[] = [];
  let g = 148.0;
  let vel = 0.0;

  // Smooth asymmetric meal bump (rise fast, decay slower)
  const mealBump = (hour: number, t0: number, amp: number): number => {
    const dt = hour - t0;
    if (dt < 0 || dt > 5.2) return 0;
    const rise = 1 - Math.exp(-dt / 0.45);
    const decay = Math.exp(-Math.max(0, dt - 0.85) / 1.4);
    return amp * rise * decay;
  };

  for (let slot = 0; slot < totalSlots; slot++) {
    const day = Math.floor(slot / 288);
    const hour = ((slot % 288) * 5) / 60;
    const p = dayParams[day]!;

    // Physiological target glucose trajectory
    let target = 122 + p.baseShift;

    // Dawn phenomenon (04:00 - 08:30)
    if (hour >= 3.5 && hour <= 9.0) {
      const x = (hour - 6.5) / 1.4;
      target += p.dawnAmp * Math.exp(-0.5 * x * x);
    }

    // Meals (breakfast, lunch, dinner)
    target += mealBump(hour, p.bTime, p.bPeak);
    target += mealBump(hour, p.lTime, p.lPeak);
    target += mealBump(hour, p.dTime, p.dPeak);

    // Residual dinner tail from previous day
    if (day > 0 && hour < 3.0) {
      const prev = dayParams[day - 1]!;
      target += mealBump(hour + 24, prev.dTime, prev.dPeak);
    }

    // Afternoon exercise / bolus-stacking dip
    if (p.afternoonDip) {
      const x = (hour - 16.0) / 0.75;
      target -= 75 * Math.exp(-0.5 * x * x);
    }

    // Nocturnal hypoglycemia episodes
    if (p.hypoNight) {
      const x = (hour - p.hypoHour) / 1.05;
      const depth = p.severeHypo ? 95 : 68;
      target -= depth * Math.exp(-0.5 * x * x);
    }

    // Second-order damped physiological tracker (smooth interstitial fluid kinetics)
    const noise = (rng() + rng() - 1) * 1.1;
    const accel = (target - g) * 0.14 - vel * 0.45 + noise;
    vel += accel;
    if (vel > 16) vel = 16;
    if (vel < -16) vel = -16;
    g += vel;
    if (g < 41) {
      g = 41 + (41 - g) * 0.25;
      vel = Math.max(vel, 0);
    }
    if (g > 310) {
      g = 310;
      vel = Math.min(vel, 0);
    }

    if (!inGap(slot)) {
      const utcMs = startUtcMs + slot * 5 * 60_000;
      readings.push({
        time: formatLocalFromUtcMs(utcMs, offsetMin, "minute"),
        mgdl: Math.round(g),
      });
    }
  }

  return {
    patient: {
      name: [{ family: "Patel", given: ["Maya"] }],
      birthDate: "1996-03-22",
    },
    device: {
      identifier: [{ system: "https://dexcom.example/devices", value: "SYN-T1D-014D" }],
      serialNumber: "SYN-T1D-014D",
      deviceName: [{ name: "CGM Sensor G7-Demo" }],
    },
    utcOffset: "-05:00",
    timePrecision: "minute",
    nominalIntervalMin: 5,
    readings,
  };
}

function summarize(name: string, rec: CgmRecord) {
  const n = rec.readings.length;
  let sum = 0;
  let sumSq = 0;
  let vl = 0, lo = 0, targ = 0, hi = 0, vh = 0;
  for (const r of rec.readings) {
    sum += r.mgdl;
    sumSq += r.mgdl * r.mgdl;
    if (r.mgdl < 54) vl++;
    else if (r.mgdl < 70) lo++;
    else if (r.mgdl <= 180) targ++;
    else if (r.mgdl <= 250) hi++;
    else vh++;
  }
  const mean = sum / n;
  const sd = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  const cv = (100 * sd) / mean;
  const gmi = 3.31 + 0.02392 * mean;
  const t0 = Date.parse(rec.readings[0]!.time);
  const t1 = Date.parse(rec.readings[n - 1]!.time);
  const expected = Math.round((t1 - t0) / (rec.nominalIntervalMin * 60_000)) + 1;
  const active = Math.min(100, (100 * n) / expected);
  console.log(
    `${name.padEnd(18)} n=${String(n).padStart(4)}  prec=${rec.timePrecision.padEnd(6)}  ` +
      `mean=${mean.toFixed(1)}  GMI=${gmi.toFixed(1)}%  CV=${cv.toFixed(1)}%  ` +
      `active=${active.toFixed(1)}%  TIR=[<54:${((100 * vl) / n).toFixed(1)}%, ` +
      `54-69:${((100 * lo) / n).toFixed(1)}%, 70-180:${((100 * targ) / n).toFixed(1)}%, ` +
      `181-250:${((100 * hi) / n).toFixed(1)}%, >250:${((100 * vh) / n).toFixed(1)}%]`,
  );
}

async function main() {
  const localPath = process.argv[2];
  let bundle: any;
  if (localPath) {
    console.log(`Reading local FHIR Bundle: ${localPath}`);
    bundle = await Bun.file(localPath).json();
  } else {
    console.log(`Fetching real FreeStyle Libre CGM bundle from ${SOURCE_URL} ...`);
    const res = await fetch(SOURCE_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${SOURCE_URL}`);
    bundle = await res.json();
  }

  // Extract Device info from real bundle
  const devEntry = bundle.entry?.find((e: any) => e.resource?.resourceType === "Device");
  const serial = devEntry?.resource?.serialNumber ?? "0G24Y2AUU";
  const realDevice = {
    identifier: [{ system: "https://abbott.example/devices", value: serial }],
    serialNumber: serial,
    deviceName: [{ name: devEntry?.resource?.deviceName?.[0]?.name ?? "FreeStyle Libre Sensor" }],
  };

  // Extract all LOINC 99504-3 interstitial glucose Observations sorted chronologically
  const rawReadings: { utcMs: number; mgdl: number }[] = bundle.entry
    .filter((e: any) => e.resource?.code?.coding?.some((c: any) => c.code === "99504-3"))
    .map((e: any) => ({
      utcMs: Date.parse(e.resource.effectiveDateTime),
      mgdl: Math.round(e.resource.valueQuantity.value),
    }))
    .sort((a: { utcMs: number }, b: { utcMs: number }) => a.utcMs - b.utcMs);

  console.log(`Extracted ${rawReadings.length} real FreeStyle Libre readings.`);

  const offsetMin = -300; // -05:00 in source bundle

  // 1. libre-14d: All 4,019 real readings rounded to minute grid
  const libre14d: CgmRecord = {
    patient: {
      name: [{ family: "Vance", given: ["Elena"] }],
      birthDate: "1984-06-15",
    },
    device: realDevice,
    utcOffset: "-05:00",
    timePrecision: "minute",
    nominalIntervalMin: 5,
    readings: rawReadings.map((r) => ({
      time: formatLocalFromUtcMs(Math.round(r.utcMs / 60_000) * 60_000, offsetMin, "minute"),
      mgdl: r.mgdl,
    })),
  };

  // 2. libre-7d-exact: Last 7 days (2,016 readings) preserving exact 1-second timestamps
  const last7d = rawReadings.slice(-2016);
  const libre7dExact: CgmRecord = {
    patient: {
      name: [{ family: "Chen", given: ["Marcus"] }],
      birthDate: "1978-11-03",
    },
    device: realDevice,
    utcOffset: "-05:00",
    timePrecision: "second",
    nominalIntervalMin: 5,
    readings: last7d.map((r) => ({
      time: formatLocalFromUtcMs(Math.round(r.utcMs / 1000) * 1000, offsetMin, "second"),
      mgdl: r.mgdl,
    })),
  };

  // 3. t1d-variable-14d: Synthetic realistic 14-day Type 1 Diabetes trace
  const t1dVariable14d = buildSyntheticT1d();

  // 4. clinic-3d-compact: Last 3 days (864 readings) from real Libre data on minute grid
  const last3d = rawReadings.slice(-864);
  const clinic3dCompact: CgmRecord = {
    patient: {
      name: [{ family: "Okafor", given: ["David"] }],
      birthDate: "1969-09-12",
    },
    device: realDevice,
    utcOffset: "-05:00",
    timePrecision: "minute",
    nominalIntervalMin: 5,
    readings: last3d.map((r) => ({
      time: formatLocalFromUtcMs(Math.round(r.utcMs / 60_000) * 60_000, offsetMin, "minute"),
      mgdl: r.mgdl,
    })),
  };

  mkdirSync(EXAMPLES_DIR, { recursive: true });
  const examples: [string, CgmRecord][] = [
    ["libre-14d", libre14d],
    ["libre-7d-exact", libre7dExact],
    ["t1d-variable-14d", t1dVariable14d],
    ["clinic-3d-compact", clinic3dCompact],
  ];

  for (const [name, rec] of examples) {
    const outPath = resolve(EXAMPLES_DIR, `${name}.json`);
    await Bun.write(outPath, JSON.stringify(rec, null, 2) + "\n");
    summarize(name, rec);
  }
  console.log(`Wrote ${examples.length} showcase examples to ${EXAMPLES_DIR}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
