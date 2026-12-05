/**
 * Validation, reference pure-integer CGM IG metrics, and FHIR R4 Bundle
 * extraction/helpers for the cgm-agp codec.
 */

import type { CgmRecord, CgmSummaryMetrics } from "./model.d.ts";

export type { CgmDevice, CgmPatient, CgmReading, CgmRecord, CgmSummaryMetrics, ShLink } from "./model.d.ts";

export const MAX_READINGS = 16_384;
export const MIN_MGDL = 20;
export const MAX_MGDL = 600;
export const MIN_INTERVAL_MIN = 1;
export const MAX_INTERVAL_MIN = 60;

export const CGM_SUMMARY_SYSTEM =
  "http://hl7.org/uv/cgm/CodeSystem/cgm-summary-codes-temporary";
export const LOINC_SYSTEM = "http://loinc.org";
export const UCUM_SYSTEM = "http://unitsofmeasure.org";
export const OBS_CAT_SYSTEM =
  "http://terminology.hl7.org/CodeSystem/observation-category";
export const CODEC_PROVENANCE_SYSTEM =
  "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
export const CGM_PROVENANCE_TAG = {
  system: CODEC_PROVENANCE_SYSTEM,
  code: "codec-derived",
  display: "Computed deterministically by WASM codec from raw CGM readings",
} as const;

/** Parse ±HH:MM UTC offset into signed minutes (-720..+840). Rejects -00:00. */
export function parseUtcOffset(off: string): number | null {
  const m = /^([+-])(\d{2}):(\d{2})$/.exec(off);
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  const hh = Number(m[2]);
  const mm = Number(m[3]);
  if (mm >= 60) return null;
  const total = sign * (hh * 60 + mm);
  if (total === 0 && sign === -1) return null; // canonical zero offset is +00:00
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

/** Parse YYYY-MM-DD (1900..2099) into days since 1900-01-01, or null. */
export function parseBirthDate(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (y < 1900 || y > 2099 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) {
    return null;
  }
  const ms = Date.UTC(y, mo - 1, d) - Date.UTC(1900, 0, 1);
  return Math.round(ms / 86_400_000);
}

/**
 * Parse local ISO timestamp matching `timePrecision` and `utcOffset` into
 * local integer ticks since 1970-01-01T00:00:00 (minutes or seconds).
 */
export function parseLocalTimestamp(
  s: string,
  precision: "minute" | "second",
  expectedOffset: string,
): number | null {
  const re =
    precision === "minute"
      ? /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})([+-]\d{2}:\d{2})$/
      : /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})([+-]\d{2}:\d{2})$/;
  const m = re.exec(s);
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const hh = Number(m[4]), mi = Number(m[5]);
  const ss = precision === "second" ? Number(m[6]) : 0;
  const off = precision === "second" ? m[7]! : m[6]!;
  if (off !== expectedOffset) return null;
  if (y < 1970 || y > 2099 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) {
    return null;
  }
  if (hh > 23 || mi > 59 || ss > 59) return null;
  const utcMs = Date.UTC(y, mo - 1, d, hh, mi, ss);
  return precision === "minute" ? Math.floor(utcMs / 60_000) : Math.floor(utcMs / 1000);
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

/** Validate a CgmRecord and return an array of error strings (empty = valid). */
export function validateCgmRecord(rec: CgmRecord): string[] {
  const errs: string[] = [];
  if (!rec || typeof rec !== "object") return ["record must be an object"];
  if (parseUtcOffset(rec.utcOffset) === null) {
    errs.push(`invalid utcOffset: ${rec.utcOffset}`);
  }
  if (rec.timePrecision !== "minute" && rec.timePrecision !== "second") {
    errs.push(`invalid timePrecision: ${String(rec.timePrecision)}`);
  }
  if (
    !Number.isInteger(rec.nominalIntervalMin) ||
    rec.nominalIntervalMin < MIN_INTERVAL_MIN ||
    rec.nominalIntervalMin > MAX_INTERVAL_MIN
  ) {
    errs.push(`nominalIntervalMin must be integer ${MIN_INTERVAL_MIN}..${MAX_INTERVAL_MIN}`);
  }
  if (!Array.isArray(rec.readings) || rec.readings.length < 1 || rec.readings.length > MAX_READINGS) {
    errs.push(`readings must have 1..${MAX_READINGS} items`);
    return errs;
  }
  if (rec.patient !== undefined) {
    const p = rec.patient;
    const hasAny =
      p.family !== undefined ||
      (p.given !== undefined && p.given.length > 0) ||
      p.birthDate !== undefined;
    if (!hasAny) errs.push("patient object must have at least one field");
    if (p.family !== undefined && (p.family.length === 0 || p.family.length > 64)) {
      errs.push("patient.family must be 1..64 bytes");
    }
    if (p.given !== undefined) {
      if (!Array.isArray(p.given) || p.given.length > 4) {
        errs.push("patient.given must have at most 4 items");
      } else {
        for (const g of p.given) {
          if (typeof g !== "string" || g.length === 0 || g.length > 64) {
            errs.push("each patient.given must be 1..64 bytes");
          }
        }
      }
    }
    if (p.birthDate !== undefined && parseBirthDate(p.birthDate) === null) {
      errs.push(`invalid patient.birthDate: ${p.birthDate}`);
    }
  }
  if (rec.device !== undefined) {
    if (!rec.device.name || rec.device.name.length > 80) {
      errs.push("device.name must be 1..80 bytes");
    }
    if (
      rec.device.serialNumber !== undefined &&
      (rec.device.serialNumber.length === 0 || rec.device.serialNumber.length > 64)
    ) {
      errs.push("device.serialNumber must be 1..64 bytes");
    }
  }
  if (rec.shlink !== undefined) {
    const s = rec.shlink;
    const te = new TextEncoder();
    const urlLen = typeof s.url === "string" ? te.encode(s.url).length : 0;
    const keyLen = typeof s.key === "string" ? te.encode(s.key).length : 0;
    if (urlLen < 1 || urlLen > 512) errs.push("shlink.url must be 1..512 bytes");
    if (keyLen < 1 || keyLen > 64) errs.push("shlink.key must be 1..64 bytes");
    if (s.exp !== undefined && (!Number.isInteger(s.exp) || s.exp < 0 || s.exp > Number.MAX_SAFE_INTEGER)) {
      errs.push("shlink.exp must be a non-negative safe integer");
    }
    if (s.flag !== undefined) {
      const fl = te.encode(s.flag).length;
      if (fl < 1 || fl > 16) errs.push("shlink.flag must be 1..16 bytes");
    }
    if (s.label !== undefined) {
      const ll = te.encode(s.label).length;
      if (ll < 1 || ll > 80) errs.push("shlink.label must be 1..80 bytes");
    }
  }
  let prevTick = -1;
  for (let i = 0; i < rec.readings.length; i++) {
    const r = rec.readings[i]!;
    const tick = parseLocalTimestamp(r.time, rec.timePrecision, rec.utcOffset);
    if (tick === null) {
      errs.push(`readings[${i}].time invalid: ${r.time}`);
      break;
    }
    if (i > 0 && tick <= prevTick) {
      errs.push(`readings[${i}].time not strictly increasing`);
      break;
    }
    prevTick = tick;
    if (!Number.isInteger(r.mgdl) || r.mgdl < MIN_MGDL || r.mgdl > MAX_MGDL) {
      errs.push(`readings[${i}].mgdl out of range ${MIN_MGDL}..${MAX_MGDL}: ${r.mgdl}`);
      break;
    }
  }
  return errs;
}

/**
 * Pure-integer reference computation of all HL7 CGM IG summary metrics,
 * matching the zero-float Rust WASM codec bit-for-bit.
 */
export function computeSummaryMetrics(rec: CgmRecord): CgmSummaryMetrics {
  const n = BigInt(rec.readings.length);
  let sum = 0n;
  let sumSq = 0n;
  let cVlow = 0n, cLow = 0n, cTarg = 0n, cHigh = 0n, cVhigh = 0n;
  const dayUnits = rec.timePrecision === "minute" ? 1440 : 86_400;
  let daysOfWear = 0;
  let prevDay = -1;
  let firstTick = 0;
  let lastTick = 0;

  for (let i = 0; i < rec.readings.length; i++) {
    const r = rec.readings[i]!;
    const g = BigInt(r.mgdl);
    sum += g;
    sumSq += g * g;
    if (r.mgdl < 54) cVlow++;
    else if (r.mgdl < 70) cLow++;
    else if (r.mgdl <= 180) cTarg++;
    else if (r.mgdl <= 250) cHigh++;
    else cVhigh++;

    const tick = parseLocalTimestamp(r.time, rec.timePrecision, rec.utcOffset)!;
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
  const gmiPctTenths = Number(
    (331_000n * n + 2_392n * sum + 5_000n * n) / (10_000n * n),
  );

  let cvPctTenths = 0;
  const varNum = n * sumSq - sum * sum;
  if (varNum > 0n && sum > 0n) {
    const s = isqrtBigInt(4_000_000n * varNum);
    cvPctTenths = Number((s + sum) / (2n * sum));
  }

  const nominal =
    rec.timePrecision === "minute"
      ? rec.nominalIntervalMin
      : rec.nominalIntervalMin * 60;
  const span = BigInt(lastTick - firstTick);
  const nomB = BigInt(nominal);
  const expectedSlots = (span + nomB / 2n) / nomB + 1n;
  const rawActive = Number((n * 1000n + expectedSlots / 2n) / expectedSlots);
  const sensorActivePctTenths = Math.min(1000, rawActive);

  return {
    periodStart: rec.readings[0]!.time,
    periodEnd: rec.readings[rec.readings.length - 1]!.time,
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

/** Extract a CgmRecord back out of a decoded FHIR R4 Bundle OR 1A `{ bundle, shlink }` envelope. */
export function fromBundle(output: any, nominalIntervalMin = 5): CgmRecord {
  const isEnvelope =
    output && typeof output === "object" && !("resourceType" in output) && "bundle" in output;
  const bundle = isEnvelope ? output.bundle : output;
  const entries: any[] = bundle.entry ?? [];
  const patRes = entries.find((e) => e.resource?.resourceType === "Patient")?.resource;
  const devRes = entries.find((e) => e.resource?.resourceType === "Device")?.resource;
  const gluObs = entries
    .map((e) => e.resource)
    .filter(
      (r) =>
        r?.resourceType === "Observation" &&
        r?.code?.coding?.some((c: any) => c.system === LOINC_SYSTEM && c.code === "99504-3"),
    );
  if (gluObs.length === 0) throw new Error("Bundle contains no LOINC 99504-3 glucose Observations");

  const firstTime: string = gluObs[0].effectiveDateTime;
  const utcOffset = firstTime.slice(-6);
  const timePrecision: "minute" | "second" = firstTime.length === 22 ? "minute" : "second";

  const rec: CgmRecord = {
    utcOffset,
    timePrecision,
    nominalIntervalMin,
    readings: gluObs.map((o: any) => ({
      time: o.effectiveDateTime,
      mgdl: o.valueQuantity.value,
    })),
  };

  if (patRes && (patRes.name?.length || patRes.birthDate)) {
    rec.patient = {};
    if (patRes.name?.[0]?.family) rec.patient.family = patRes.name[0].family;
    if (patRes.name?.[0]?.given?.length) rec.patient.given = patRes.name[0].given;
    if (patRes.birthDate) rec.patient.birthDate = patRes.birthDate;
  }

  if (devRes && devRes.deviceName?.[0]?.name) {
    rec.device = { name: devRes.deviceName[0].name };
    if (devRes.serialNumber) rec.device.serialNumber = devRes.serialNumber;
  }

  if (isEnvelope && output.shlink) {
    rec.shlink = {
      url: output.shlink.url,
      key: output.shlink.key,
      ...(output.shlink.exp !== undefined ? { exp: output.shlink.exp } : {}),
      ...(output.shlink.flag !== undefined ? { flag: output.shlink.flag } : {}),
      ...(output.shlink.label !== undefined ? { label: output.shlink.label } : {}),
    };
  }

  return rec;
}
