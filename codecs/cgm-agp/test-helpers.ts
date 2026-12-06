/**
 * Reference pure-integer HL7 CGM IG 1.0.0 metrics, builders, and FHIR R4 Bundle
 * helpers for the Full FHIR Lockdown `cgm-agp` codec.
 */

import type {
  AdministrativeGender,
  CgmCardContents,
  CgmSummaryMetrics,
  Shc2CgmAgpBundle,
  Shc2CgmAgpBundleEntry,
  Shc2CgmAgpDevice,
  Shc2CgmAgpPatient,
  Shc2CgmAgpSensorReading,
  Shc2CgmIdentifier,
  Shc2CgmUdiCarrier,
  ShlInput,
} from "./model.d.ts";

export type {
  AdministrativeGender,
  CgmCardContents,
  CgmSummaryMetrics,
  Shc2CgmAgpBundle,
  Shc2CgmAgpBundleEntry,
  Shc2CgmAgpDevice,
  Shc2CgmAgpPatient,
  Shc2CgmAgpSensorReading,
  Shc2CgmIdentifier,
  Shc2CgmUdiCarrier,
  ShLink,
  ShlInput,
} from "./model.d.ts";

export const MAX_READINGS = 16_384;
export const MIN_MGDL = 20;
export const MAX_MGDL = 600;
export const MIN_INTERVAL_MIN = 1;
export const MAX_INTERVAL_MIN = 60;

export const LOINC_SYSTEM = "http://loinc.org";
export const UCUM_SYSTEM = "http://unitsofmeasure.org";
export const OBS_CAT_SYSTEM = "http://terminology.hl7.org/CodeSystem/observation-category";
export const CODEC_PROVENANCE_SYSTEM = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
export const CGM_PROVENANCE_TAG = {
  system: CODEC_PROVENANCE_SYSTEM,
  code: "codec-derived",
  display: "Computed deterministically by WASM codec from raw CGM readings",
} as const;

export const SHC2_CGM_PROFILES = {
  bundle: "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle",
  patient: "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-patient",
  device: "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-device",
  summary: "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-summary",
  meanGlucose: "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-mean-glucose",
  timesInRanges: "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-times-in-ranges",
  gmi: "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-gmi",
  cv: "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-cv",
  daysOfWear: "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-days-of-wear",
  sensorActivePercentage:
    "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-sensor-active-percentage",
  sensorReading: "https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-sensor-reading",
} as const;

/** Parse ±HH:MM UTC offset into signed minutes (-720..+840). Rejects -00:00. */
export function parseUtcOffset(off: string): number | null {
  if (off === "Z") return 0;
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(off);
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  const hh = Number(m[2]);
  const mm = Number(m[3]);
  if (mm >= 60) return null;
  const total = sign * (hh * 60 + mm);
  if (total === 0 && sign === -1) return null;
  if (total < -720 || total > 840) return null;
  return total;
}

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function daysInMonth(y: number, m: number): number {
  const md = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return m === 2 && isLeap(y) ? 29 : md[m] ?? 0;
}

/** Parse strict FHIR R4 dateTime (`YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)`) into local seconds since 1970, seconds, and offsetMin. */
export function parseFhirDateTimeSecs(
  s: string,
): { secs: number; sec: number; offsetMin: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(Z|[+-]\d{2}:\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const hh = Number(m[4]);
  const mi = Number(m[5]);
  const ss = Number(m[6]);
  const offsetMin = parseUtcOffset(m[7]!);
  if (offsetMin === null) return null;
  if (y < 1970 || y > 2099 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) return null;
  if (hh > 23 || mi > 59 || ss > 59) return null;
  const secs = Math.floor(Date.UTC(y, mo - 1, d, hh, mi, ss) / 1000);
  return { secs, sec: ss, offsetMin };
}

export function formatUtcOffset(offMin: number): string {
  const sign = offMin < 0 ? "-" : "+";
  const abs = Math.abs(offMin);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

export function canonicalFhirDateTime(ts: string): string {
  if (ts.endsWith("Z")) return `${ts.slice(0, -1)}+00:00`;
  return ts;
}

/** Integer square root of a non-negative BigInt (exact floor(sqrt(n))). */
export function isqrtBigInt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) >> 1n;
  while (y < x) {
    x = y;
    y = (x + n / x) >> 1n;
  }
  return x;
}

export function unwrapBundle(input: CgmCardContents | Shc2CgmAgpBundle): Shc2CgmAgpBundle {
  return "bundle" in input ? input.bundle : input;
}

/** Extract raw LOINC 99504-3 glucose readings from a `CgmCardContents` or `Shc2CgmAgpBundle`. */
export function extractReadings(
  input: CgmCardContents | Shc2CgmAgpBundle,
): Array<{ time: string; mgdl: number }> {
  const bundle = unwrapBundle(input);
  const out: Array<{ time: string; mgdl: number }> = [];
  for (const e of bundle.entry) {
    const r = e.resource;
    if (
      r.resourceType === "Observation" &&
      r.code?.coding?.[0]?.system === LOINC_SYSTEM &&
      r.code?.coding?.[0]?.code === "99504-3"
    ) {
      const reading = r as Shc2CgmAgpSensorReading;
      out.push({ time: reading.effectiveDateTime, mgdl: reading.valueQuantity.value });
    }
  }
  return out;
}

/** Deterministic precision & nominalIntervalMin inference matching Rust `cgm_agp_core::util`. */
export function inferPrecisionAndInterval(times: readonly string[]): {
  timePrecision: "minute" | "second";
  nominalIntervalMin: number;
  utcOffset: string;
} {
  const parsed = times.map((t) => {
    const p = parseFhirDateTimeSecs(t);
    if (!p) throw new Error(`Invalid FHIR dateTime: ${t}`);
    return p;
  });
  const secondPrec = parsed.some((p) => p.sec !== 0);
  const ticks = parsed.map((p) => (secondPrec ? p.secs : Math.floor(p.secs / 60)));
  let nominalIntervalMin = 5;
  if (ticks.length >= 2) {
    const counts = new Uint32Array(61);
    for (let i = 1; i < ticks.length; i++) {
      const dt = ticks[i]! - ticks[i - 1]!;
      const mins = secondPrec ? Math.floor((dt + 30) / 60) : dt;
      if (mins === 0) counts[1]! += 1;
      else if (mins <= 60) counts[mins]! += 1;
    }
    let bestM = 0;
    let bestC = 0;
    for (let m = 1; m <= 60; m++) {
      if (counts[m]! > bestC) {
        bestC = counts[m]!;
        bestM = m;
      }
    }
    nominalIntervalMin = bestC === 0 ? 60 : bestM;
  }
  return {
    timePrecision: secondPrec ? "second" : "minute",
    nominalIntervalMin,
    utcOffset: formatUtcOffset(parsed[0]!.offsetMin),
  };
}

/**
 * Pure-integer reference computation of all HL7 CGM IG 1.0.0 summary metrics,
 * matching the zero-float Rust WASM codec bit-for-bit.
 */
export function computeSummaryMetrics(
  input: CgmCardContents | Shc2CgmAgpBundle,
): CgmSummaryMetrics {
  const readings = extractReadings(input);
  if (readings.length === 0) throw new Error("Bundle contains no raw CGM readings");
  const { timePrecision, nominalIntervalMin } = inferPrecisionAndInterval(
    readings.map((r) => r.time),
  );

  const n = BigInt(readings.length);
  let sum = 0n;
  let sumSq = 0n;
  let cVlow = 0n;
  let cLow = 0n;
  let cTarg = 0n;
  let cHigh = 0n;
  let cVhigh = 0n;
  const dayUnits = timePrecision === "minute" ? 1440 : 86_400;
  let daysOfWear = 0;
  let prevDay = -1;
  let firstTick = 0;
  let lastTick = 0;

  for (let i = 0; i < readings.length; i++) {
    const r = readings[i]!;
    const g = BigInt(r.mgdl);
    sum += g;
    sumSq += g * g;
    if (r.mgdl < 54) cVlow++;
    else if (r.mgdl < 70) cLow++;
    else if (r.mgdl <= 180) cTarg++;
    else if (r.mgdl <= 250) cHigh++;
    else cVhigh++;

    const p = parseFhirDateTimeSecs(r.time)!;
    const tick = timePrecision === "minute" ? Math.floor(p.secs / 60) : p.secs;
    if (i === 0) firstTick = tick;
    lastTick = tick;
    const day = Math.floor(tick / dayUnits);
    if (day !== prevDay) {
      daysOfWear++;
      prevDay = day;
    }
  }

  const pctTenths = (c: bigint) => Number((c * 1000n + n / 2n) / n);
  const meanMgDlTenths = Number((sum * 10n + n / 2n) / n);
  const gmiPctTenths = Number((331_000n * n + 2_392n * sum + 5_000n * n) / (10_000n * n));

  let cvPctTenths = 0;
  const varNum = n * sumSq - sum * sum;
  if (varNum > 0n && sum > 0n) {
    const s = isqrtBigInt(4_000_000n * varNum);
    cvPctTenths = Number((s + sum) / (2n * sum));
  }

  const nominal = timePrecision === "minute" ? nominalIntervalMin : nominalIntervalMin * 60;
  const span = BigInt(lastTick - firstTick);
  const nomB = BigInt(nominal);
  const expectedSlots = (span + nomB / 2n) / nomB + 1n;
  const rawActive = Number((n * 1000n + expectedSlots / 2n) / expectedSlots);
  const sensorActivePctTenths = Math.min(1000, rawActive);

  return {
    periodStart: canonicalFhirDateTime(readings[0]!.time),
    periodEnd: canonicalFhirDateTime(readings[readings.length - 1]!.time),
    meanMgDlTenths,
    veryLowPctTenths: pctTenths(cVlow),
    lowPctTenths: pctTenths(cLow),
    targetPctTenths: pctTenths(cTarg),
    highPctTenths: pctTenths(cHigh),
    veryHighPctTenths: pctTenths(cVhigh),
    gmiPctTenths,
    cvPctTenths,
    daysOfWear,
    sensorActivePctTenths,
  };
}

export interface BuildCgmCardOptions {
  identifier?: Shc2CgmIdentifier;
  timestamp?: string;
  patient?: {
    identifier?: Shc2CgmIdentifier[];
    name?: Array<{ family?: string; given?: string[] }>;
    gender?: AdministrativeGender;
    birthDate?: string;
  };
  device?: {
    identifier: Shc2CgmIdentifier[];
    udiCarrier?: Shc2CgmUdiCarrier[];
    manufacturer?: string;
    serialNumber?: string;
    modelNumber?: string;
    deviceName: Array<{ name: string; type?: "user-friendly-name" }>;
  };
  readings: Array<{ time: string; mgdl: number }>;
  shlink?: ShlInput;
}

/** Construct a valid closed `CgmCardContents` (`{ bundle, shlink? }`) for tests. */
export function buildCgmCardContents(opts: BuildCgmCardOptions): CgmCardContents {
  const entries: Shc2CgmAgpBundleEntry[] = [];
  let idx = 0;

  const pat: Shc2CgmAgpPatient = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [SHC2_CGM_PROFILES.patient] },
    ...(opts.patient?.identifier ? { identifier: opts.patient.identifier } : {}),
    ...(opts.patient?.name ? { name: opts.patient.name } : {}),
    ...(opts.patient?.gender ? { gender: opts.patient.gender } : {}),
    ...(opts.patient?.birthDate ? { birthDate: opts.patient.birthDate } : {}),
  };
  entries.push({ fullUrl: `resource:${idx++}`, resource: pat });

  const hasDev = opts.device !== undefined;
  if (opts.device) {
    const dev: Shc2CgmAgpDevice = {
      resourceType: "Device",
      id: "1",
      meta: { profile: [SHC2_CGM_PROFILES.device] },
      identifier: opts.device.identifier,
      ...(opts.device.udiCarrier ? { udiCarrier: opts.device.udiCarrier } : {}),
      ...(opts.device.manufacturer ? { manufacturer: opts.device.manufacturer } : {}),
      ...(opts.device.serialNumber ? { serialNumber: opts.device.serialNumber } : {}),
      deviceName: [{ name: opts.device.deviceName[0]!.name, type: "user-friendly-name" }],
      ...(opts.device.modelNumber ? { modelNumber: opts.device.modelNumber } : {}),
    };
    entries.push({ fullUrl: `resource:${idx++}`, resource: dev });
  }

  for (let i = 0; i < opts.readings.length; i++) {
    const r = opts.readings[i]!;
    const obs: Shc2CgmAgpSensorReading = {
      resourceType: "Observation",
      id: `g-${i}`,
      meta: { profile: [SHC2_CGM_PROFILES.sensorReading] },
      status: "final",
      category: [
        {
          coding: [
            {
              system: OBS_CAT_SYSTEM,
              code: "laboratory",
              display: "Laboratory",
            },
          ],
        },
      ],
      code: {
        coding: [
          {
            system: LOINC_SYSTEM,
            code: "99504-3",
            display: "Glucose [Mass/volume] in Interstitial fluid",
          },
        ],
      },
      subject: { reference: "resource:0" },
      ...(hasDev ? { device: { reference: "resource:1" } } : {}),
      effectiveDateTime: r.time,
      valueQuantity: {
        value: r.mgdl,
        unit: "mg/dl",
        system: UCUM_SYSTEM,
        code: "mg/dL",
      },
    };
    entries.push({ fullUrl: `resource:${idx++}`, resource: obs });
  }

  const bundle: Shc2CgmAgpBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_CGM_PROFILES.bundle] },
    ...(opts.identifier ? { identifier: opts.identifier } : {}),
    type: "collection",
    ...(opts.timestamp ? { timestamp: opts.timestamp } : {}),
    entry: entries,
  };

  return opts.shlink ? { bundle, shlink: opts.shlink } : { bundle };
}
