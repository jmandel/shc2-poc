/**
 * Validation, reference pure-integer HL7 CGM IG 1.0.0 metrics, and FHIR R4 Bundle
 * extraction/helpers for the cgm-agp codec.
 */

import type { AdministrativeGender, CgmRecord, CgmSummaryMetrics, Identifier } from "./model.d.ts";

export type {
  AdministrativeGender,
  CgmDevice,
  CgmPatient,
  CgmReading,
  CgmRecord,
  CgmSummaryMetrics,
  DeviceName,
  HumanName,
  Identifier,
  ShLink,
  UdiCarrier,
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

const VALID_GENDERS = new Set<AdministrativeGender>(["male", "female", "other", "unknown"]);
const TE = new TextEncoder();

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
  const y = Number(m[1]),
    mo = Number(m[2]),
    d = Number(m[3]);
  if (y < 1900 || y > 2099 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) {
    return null;
  }
  const ms = Date.UTC(y, mo - 1, d) - Date.UTC(1900, 0, 1);
  return Math.round(ms / 86_400_000);
}

/** Expand a reading timestamp to the canonical 25-byte FHIR R4 dateTime (`YYYY-MM-DDTHH:MM:SS±HH:MM`). */
export function toFhirDateTime(ts: string): string {
  if (ts.length === 22) {
    return `${ts.slice(0, 16)}:00${ts.slice(16)}`;
  }
  return ts;
}

/**
 * Parse local ISO timestamp matching `timePrecision` and `utcOffset` into
 * local integer ticks since 1970-01-01T00:00:00 (minutes or seconds).
 * In `"minute"` precision, accepts both `YYYY-MM-DDTHH:MM±HH:MM` and `YYYY-MM-DDTHH:MM:00±HH:MM`.
 */
export function parseLocalTimestamp(
  s: string,
  precision: "minute" | "second",
  expectedOffset: string,
): number | null {
  const m22 = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})([+-]\d{2}:\d{2})$/.exec(s);
  const m25 = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})([+-]\d{2}:\d{2})$/.exec(s);
  let y: number, mo: number, d: number, hh: number, mi: number, ss: number, off: string;
  if (precision === "second") {
    if (!m25) return null;
    y = Number(m25[1]);
    mo = Number(m25[2]);
    d = Number(m25[3]);
    hh = Number(m25[4]);
    mi = Number(m25[5]);
    ss = Number(m25[6]);
    off = m25[7]!;
  } else if (m22) {
    y = Number(m22[1]);
    mo = Number(m22[2]);
    d = Number(m22[3]);
    hh = Number(m22[4]);
    mi = Number(m22[5]);
    ss = 0;
    off = m22[6]!;
  } else if (m25) {
    y = Number(m25[1]);
    mo = Number(m25[2]);
    d = Number(m25[3]);
    hh = Number(m25[4]);
    mi = Number(m25[5]);
    ss = Number(m25[6]);
    if (ss !== 0) return null;
    off = m25[7]!;
  } else {
    return null;
  }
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

function validateIdentifier(id: Identifier, label: string, errs: string[]) {
  if (!id || typeof id !== "object") {
    errs.push(`${label} must be an object`);
    return;
  }
  const vlen = typeof id.value === "string" ? TE.encode(id.value).length : 0;
  if (vlen < 1 || vlen > 256) errs.push(`${label}.value must be 1..256 bytes`);
  if (id.system !== undefined) {
    const slen = typeof id.system === "string" ? TE.encode(id.system).length : 0;
    if (slen < 1 || slen > 256) errs.push(`${label}.system must be 1..256 bytes`);
  }
}

/** Validate a CgmRecord and return an array of error strings (empty = valid). */
export function validateCgmRecord(rec: CgmRecord): string[] {
  const errs: string[] = [];
  if (!rec || typeof rec !== "object") return ["record must be an object"];
  if (rec.identifier !== undefined) {
    validateIdentifier(rec.identifier, "identifier", errs);
  }
  if (rec.timestamp !== undefined) {
    const okDate = parseBirthDate(rec.timestamp) !== null;
    const okInst =
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(rec.timestamp) &&
      rec.timestamp.length <= 64;
    if (!okDate && !okInst) errs.push(`invalid timestamp: ${rec.timestamp}`);
  }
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
      p.identifier !== undefined ||
      p.name !== undefined ||
      p.gender !== undefined ||
      p.birthDate !== undefined;
    if (!hasAny) errs.push("patient object must have at least one field");
    if (p.identifier !== undefined) {
      if (!Array.isArray(p.identifier) || p.identifier.length !== 1) {
        errs.push("patient.identifier must have exactly 1 item");
      } else {
        validateIdentifier(p.identifier[0]!, "patient.identifier[0]", errs);
      }
    }
    if (p.name !== undefined) {
      if (!Array.isArray(p.name) || p.name.length !== 1) {
        errs.push("patient.name must have exactly 1 item");
      } else {
        const hn = p.name[0]!;
        if (!hn.family && (!hn.given || hn.given.length === 0)) {
          errs.push("patient.name[0] must have family or given");
        }
        if (hn.family !== undefined && (TE.encode(hn.family).length === 0 || TE.encode(hn.family).length > 64)) {
          errs.push("patient.name[0].family must be 1..64 bytes");
        }
        if (hn.given !== undefined) {
          if (!Array.isArray(hn.given) || hn.given.length < 1 || hn.given.length > 4) {
            errs.push("patient.name[0].given must have 1..4 items");
          } else {
            for (const g of hn.given) {
              const gl = typeof g === "string" ? TE.encode(g).length : 0;
              if (gl < 1 || gl > 64) errs.push("each patient.name[0].given must be 1..64 bytes");
            }
          }
        }
      }
    }
    if (p.gender !== undefined && !VALID_GENDERS.has(p.gender)) {
      errs.push(`invalid patient.gender: ${String(p.gender)}`);
    }
    if (p.birthDate !== undefined && parseBirthDate(p.birthDate) === null) {
      errs.push(`invalid patient.birthDate: ${p.birthDate}`);
    }
  }
  if (rec.device !== undefined) {
    const d = rec.device;
    if (!Array.isArray(d.identifier) || d.identifier.length !== 1) {
      errs.push("device.identifier must have exactly 1 item");
    } else {
      validateIdentifier(d.identifier[0]!, "device.identifier[0]", errs);
    }
    if (!Array.isArray(d.deviceName) || d.deviceName.length !== 1) {
      errs.push("device.deviceName must have exactly 1 item");
    } else {
      const nl = typeof d.deviceName[0]?.name === "string" ? TE.encode(d.deviceName[0].name).length : 0;
      if (nl < 1 || nl > 80) errs.push("device.deviceName[0].name must be 1..80 bytes");
    }
    if (d.udiCarrier !== undefined) {
      if (!Array.isArray(d.udiCarrier) || d.udiCarrier.length !== 1) {
        errs.push("device.udiCarrier must have exactly 1 item");
      } else {
        const u = d.udiCarrier[0]!;
        if (!u.deviceIdentifier && !u.carrierHRF) {
          errs.push("device.udiCarrier[0] must have deviceIdentifier or carrierHRF");
        }
      }
    }
    for (const [field, val] of [
      ["manufacturer", d.manufacturer],
      ["serialNumber", d.serialNumber],
      ["modelNumber", d.modelNumber],
    ] as const) {
      if (val !== undefined) {
        const l = TE.encode(val).length;
        if (l < 1 || l > 64) errs.push(`device.${field} must be 1..64 bytes`);
      }
    }
  }
  if (rec.shlink !== undefined) {
    const s = rec.shlink;
    const urlLen = typeof s.url === "string" ? TE.encode(s.url).length : 0;
    const keyLen = typeof s.key === "string" ? TE.encode(s.key).length : 0;
    if (urlLen < 1 || urlLen > 512) errs.push("shlink.url must be 1..512 bytes");
    if (keyLen < 1 || keyLen > 64) errs.push("shlink.key must be 1..64 bytes");
    if (s.exp !== undefined && (!Number.isInteger(s.exp) || s.exp < 0 || s.exp > Number.MAX_SAFE_INTEGER)) {
      errs.push("shlink.exp must be a non-negative safe integer");
    }
    if (s.flag !== undefined) {
      const fl = TE.encode(s.flag).length;
      if (fl < 1 || fl > 16) errs.push("shlink.flag must be 1..16 bytes");
    }
    if (s.label !== undefined) {
      const ll = TE.encode(s.label).length;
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
 * Pure-integer reference computation of all HL7 CGM IG 1.0.0 summary metrics,
 * matching the zero-float Rust WASM codec bit-for-bit.
 */
export function computeSummaryMetrics(rec: CgmRecord): CgmSummaryMetrics {
  const n = BigInt(rec.readings.length);
  let sum = 0n;
  let sumSq = 0n;
  let cVlow = 0n,
    cLow = 0n,
    cTarg = 0n,
    cHigh = 0n,
    cVhigh = 0n;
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
  const gmiPctTenths = Number((331_000n * n + 2_392n * sum + 5_000n * n) / (10_000n * n));

  let cvPctTenths = 0;
  const varNum = n * sumSq - sum * sum;
  if (varNum > 0n && sum > 0n) {
    const s = isqrtBigInt(4_000_000n * varNum);
    cvPctTenths = Number((s + sum) / (2n * sum));
  }

  const nominal =
    rec.timePrecision === "minute" ? rec.nominalIntervalMin : rec.nominalIntervalMin * 60;
  const span = BigInt(lastTick - firstTick);
  const nomB = BigInt(nominal);
  const expectedSlots = (span + nomB / 2n) / nomB + 1n;
  const rawActive = Number((n * 1000n + expectedSlots / 2n) / expectedSlots);
  const sensorActivePctTenths = Math.min(1000, rawActive);

  return {
    periodStart: toFhirDateTime(rec.readings[0]!.time),
    periodEnd: toFhirDateTime(rec.readings[rec.readings.length - 1]!.time),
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

/** Extract a CgmRecord back out of a decoded FHIR R4 Bundle OR `{ bundle, shlink }` envelope. */
export function fromBundle(
  output: any,
  nominalIntervalMin = 5,
  precisionOverride?: "minute" | "second",
): CgmRecord {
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
  const hasNonZeroSeconds = gluObs.some((o: any) => {
    const t: string = o.effectiveDateTime;
    return t.length === 25 && t.slice(17, 19) !== "00";
  });
  const timePrecision: "minute" | "second" =
    precisionOverride ?? (hasNonZeroSeconds ? "second" : "minute");

  const rec: CgmRecord = {
    ...(bundle.identifier
      ? {
          identifier: {
            ...(bundle.identifier.system ? { system: bundle.identifier.system } : {}),
            value: bundle.identifier.value,
          },
        }
      : {}),
    ...(bundle.timestamp ? { timestamp: bundle.timestamp } : {}),
    utcOffset,
    timePrecision,
    nominalIntervalMin,
    readings: gluObs.map((o: any) => ({
      time:
        timePrecision === "minute" && o.effectiveDateTime.length === 25
          ? `${o.effectiveDateTime.slice(0, 16)}${o.effectiveDateTime.slice(19)}`
          : o.effectiveDateTime,
      mgdl: o.valueQuantity.value,
    })),
  };

  if (
    patRes &&
    (patRes.identifier?.length || patRes.name?.length || patRes.gender || patRes.birthDate)
  ) {
    rec.patient = {};
    if (patRes.identifier?.length) {
      rec.patient.identifier = [
        {
          ...(patRes.identifier[0].system ? { system: patRes.identifier[0].system } : {}),
          value: patRes.identifier[0].value,
        },
      ];
    }
    if (patRes.name?.length) {
      const n0 = patRes.name[0];
      rec.patient.name = [
        {
          ...(n0.family ? { family: n0.family } : {}),
          ...(n0.given?.length ? { given: n0.given } : {}),
        },
      ];
    }
    if (patRes.gender) rec.patient.gender = patRes.gender;
    if (patRes.birthDate) rec.patient.birthDate = patRes.birthDate;
  }

  if (devRes && devRes.identifier?.length && devRes.deviceName?.[0]?.name) {
    rec.device = {
      identifier: [
        {
          ...(devRes.identifier[0].system ? { system: devRes.identifier[0].system } : {}),
          value: devRes.identifier[0].value,
        },
      ],
      ...(devRes.udiCarrier?.length
        ? {
            udiCarrier: [
              {
                ...(devRes.udiCarrier[0].deviceIdentifier
                  ? { deviceIdentifier: devRes.udiCarrier[0].deviceIdentifier }
                  : {}),
                ...(devRes.udiCarrier[0].carrierHRF
                  ? { carrierHRF: devRes.udiCarrier[0].carrierHRF }
                  : {}),
              },
            ],
          }
        : {}),
      ...(devRes.manufacturer ? { manufacturer: devRes.manufacturer } : {}),
      ...(devRes.serialNumber ? { serialNumber: devRes.serialNumber } : {}),
      ...(devRes.modelNumber ? { modelNumber: devRes.modelNumber } : {}),
      deviceName: [{ name: devRes.deviceName[0].name }],
    };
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
