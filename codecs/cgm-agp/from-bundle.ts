// Sender-side HL7 FHIR R4 CGM / AGP Bundle -> `CgmRecord` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  buildBundleRefMap,
  checkExactStatus,
  checkResourceNarrative,
  checkResourceSubject,
  chooseDominantOffsetMinutes,
  codeableConceptLabel,
  extractHumanName,
  extractIsoDate,
  formatLocalTimestamp,
  formatUtcOffset,
  hasCodecProvenanceTag,
  hasCoding,
  isFhirBundle,
  isRecord,
  isResourceSubjectValid,
  parseFhirTimestamp,
  recordStructuralMeta,
  sanitizeText,
  summarizeResource,
  validateSinglePatientScope,
  type FhirResource,
  type FromBundleIgnoredItem,
  type FromBundleProcessor,
  type FromBundleResult,
  type FromBundleUnmappedItem,
  type ParsedFhirTimestamp,
} from "../../src/from-bundle.ts";
import type { CgmDevice, CgmPatient, CgmReading, CgmRecord, CgmTimePrecision } from "./model.d.ts";

const GLUCOSE_RAW_LOINC = new Set([
  "99504-3", // Glucose [Mass/volume] in Interstitial fluid
  "15074-8", // Glucose [Moles/volume] in Blood
  "14745-4", // Glucose [Moles/volume] in Interstitial fluid
  "2339-0", // Glucose [Mass/volume] in Blood
  "2345-7", // Glucose [Mass/volume] in Serum or Plasma
  "41653-7", // Glucose [Mass/volume] in Capillary blood by Glucometer
]);

const CGM_INTERSTITIAL_LOINC = new Set(["99504-3", "14745-4"]);

const DERIVED_AGP_SUMMARY_CODES = new Set([
  // HL7 CGM IG temporary summary codes emitted by cgm-agp.wasm and HL7 CGM IG
  "cgm-summary",
  "mean-glucose-mass-per-volume",
  "mean-glucose-moles-per-volume",
  "times-in-ranges",
  "gmi",
  "cv",
  "days-of-wear",
  "sensor-active-percentage",
  // LOINC CGM / AGP summary metric codes
  "97507-8", // Mean glucose
  "97506-0", // Glucose management indicator (GMI)
  "97508-6", // Glucose time below range
  "97509-4", // Glucose time below very low range
  "97510-2", // Glucose time in target range
  "97511-0", // Glucose time above range
  "97512-8", // Glucose time above very high range
  "97513-6", // CGM wear duration / active time
  "104638-2", // Glucose coefficient of variation (CV)
  "104641-6",
  "104642-4",
  "104643-2",
  "104644-0",
]);

const MMOL_TO_MGDL = 18.0182;
const MAX_READINGS = 16384;

function isDerivedCgmSummary(res: FhirResource): boolean {
  if (res.resourceType !== "Observation") return false;
  if (hasCodecProvenanceTag(res, "codec-derived")) return true;
  if (hasCoding(res.code, DERIVED_AGP_SUMMARY_CODES)) return true;
  if (
    Array.isArray(res.hasMember) &&
    res.hasMember.length > 0 &&
    !isRecord(res.valueQuantity) &&
    isRecord(res.effectivePeriod)
  ) {
    return true;
  }
  return false;
}

function isRawGlucoseObs(res: FhirResource): boolean {
  if (res.resourceType !== "Observation") return false;
  if (isDerivedCgmSummary(res)) return false;
  return hasCoding(res.code, GLUCOSE_RAW_LOINC) && isRecord(res.valueQuantity) && typeof res.valueQuantity.value === "number";
}

function extractMgdl(vq: FhirResource): { mgdl?: number; error?: string } {
  const rawVal = vq.value;
  if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) {
    return { error: "Glucose valueQuantity.value is not a finite number" };
  }
  const unitRaw = typeof vq.code === "string" && vq.code.trim()
    ? vq.code.trim()
    : typeof vq.unit === "string" && vq.unit.trim()
      ? vq.unit.trim()
      : "mg/dL";
  const normUnit = unitRaw.toLowerCase().replace(/\s+/g, "");

  let mgdl: number;
  if (normUnit === "mg/dl") {
    mgdl = Math.round(rawVal);
  } else if (normUnit === "mmol/l") {
    mgdl = Math.round(rawVal * MMOL_TO_MGDL);
  } else {
    return { error: `Unsupported glucose unit "${unitRaw}" (expected mg/dL or mmol/L)` };
  }

  if (mgdl < 20 || mgdl > 600) {
    return { error: `Glucose value ${mgdl} mg/dL outside cgm-agp bounds (20..600 mg/dL)` };
  }
  return { mgdl };
}

function extractDevice(res: FhirResource): CgmDevice | undefined {
  let name: string | undefined;
  if (Array.isArray(res.deviceName)) {
    for (const dn of res.deviceName) {
      if (isRecord(dn)) {
        name = sanitizeText(dn.name, { maxBytes: 80, stripControlChars: true });
        if (name) break;
      }
    }
  }
  const serialNumber = sanitizeText(res.serialNumber, { maxBytes: 64, stripControlChars: true });
  if (!name) {
    name = sanitizeText(
      [res.manufacturer, res.modelNumber].filter((x) => typeof x === "string" && x.trim()).join(" ") ||
        codeableConceptLabel(res.type),
      { maxBytes: 80, stripControlChars: true },
    );
  }
  if (!name) return undefined;
  return serialNumber ? { name, serialNumber } : { name };
}

function computeNominalIntervalMin(sortedUtcSeconds: readonly number[]): number {
  if (sortedUtcSeconds.length < 2) return 5;
  const deltasMin: number[] = [];
  for (let i = 1; i < sortedUtcSeconds.length; i++) {
    const diffSec = sortedUtcSeconds[i]! - sortedUtcSeconds[i - 1]!;
    if (diffSec > 0) {
      const roundedMin = Math.round(diffSec / 60);
      if (roundedMin >= 1) deltasMin.push(roundedMin);
    }
  }
  if (deltasMin.length === 0) return 5;
  deltasMin.sort((a, b) => a - b);
  const median = deltasMin[Math.floor(deltasMin.length / 2)]!;
  return Math.max(1, Math.min(60, median));
}

export function canProjectCgmBundle(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) return 0;

  let glucoseCount = 0;
  let interstitialCount = 0;
  let summaryCount = 0;
  let hasIpsComp = false;
  let otherClinical = 0;

  for (const e of refMap.entries) {
    if (e.resourceType === "Composition" && hasCoding(e.resource.type, ["60591-5"])) {
      hasIpsComp = true;
    } else if (e.resourceType === "Observation") {
      if (isRawGlucoseObs(e.resource)) {
        if (e.resource.status === "final" && isResourceSubjectValid(e.resource, refMap, scope)) {
          glucoseCount++;
          if (hasCoding(e.resource.code, CGM_INTERSTITIAL_LOINC)) interstitialCount++;
        }
      } else if (isDerivedCgmSummary(e.resource)) {
        summaryCount++;
      } else {
        otherClinical++;
      }
    } else if (
      e.resourceType !== "Patient" &&
      e.resourceType !== "Device" &&
      e.resourceType !== "Organization" &&
      e.resourceType !== "Practitioner"
    ) {
      otherClinical++;
    }
  }

  if (glucoseCount === 0) return 0;
  if (hasIpsComp) return 15;
  if ((interstitialCount > 0 || summaryCount > 0) && otherClinical === 0) return 95;
  if (interstitialCount > 0 || summaryCount > 0) return 85;
  if (otherClinical === 0) return 85;
  return 70;
}

interface ExtractedGlucose {
  entryIndex: number;
  resource: FhirResource;
  parsedTs: ParsedFhirTimestamp;
  mgdl: number;
}

export function fromBundle(bundle: unknown): FromBundleResult<CgmRecord> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) {
    throw new Error(scope.reason);
  }

  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const mappedEntries = new Set<number>();
  const skippedEntries = new Set<number>();

  // 1. Patient (optional; omit when empty; note CgmPatient has family/given/birthDate only)
  let patient: CgmPatient | undefined;
  const patEntry = scope.primaryPatient;
  if (patEntry) {
    const pRes = patEntry.resource;
    mappedEntries.add(patEntry.entryIndex);
    checkResourceNarrative(pRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(pRes, patEntry.entryIndex, structuralIgnored);

    const hn = extractHumanName(pRes.name, { maxNameBytes: 64, maxGiven: 4, stripControlChars: true });
    const birthDate = extractIsoDate(pRes.birthDate, 1900, 2099);

    if (hn.family || (hn.given && hn.given.length > 0) || birthDate) {
      patient = {
        ...(hn.family ? { family: hn.family } : {}),
        ...(hn.given && hn.given.length > 0 ? { given: hn.given } : {}),
        ...(birthDate ? { birthDate } : {}),
      };
    }
  }

  // 2. Scan Observations: separate derived AGP summaries and raw glucose readings
  const rawReadings: ExtractedGlucose[] = [];
  const referencedDeviceEntries = new Set<number>();

  for (const e of refMap.entries) {
    if (e.resourceType !== "Observation") continue;
    const res = e.resource;

    if (isDerivedCgmSummary(res)) {
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      structuralIgnored.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        reason: "Derived CGM/AGP summary observation ignored (re-synthesized by cgm-agp codec)",
      });
      continue;
    }

    if (!isRawGlucoseObs(res)) continue;

    const subjectOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statusOk = checkExactStatus(res, e.entryIndex, "status", "final", "cgm-agp", clinicalUnmapped);
    if (!subjectOk || !statusOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }

    const parsedTs = parseFhirTimestamp(res.effectiveDateTime);
    if (!parsedTs) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: "Glucose observation missing valid ISO timestamp (1970..2099); skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    const { mgdl, error } = extractMgdl(res.valueQuantity as FhirResource);
    if (mgdl === undefined) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "valueQuantity",
        reason: `${error ?? "Invalid glucose value"}; skipped`,
        summary: summarizeResource(res),
      });
      continue;
    }

    if (res.device) {
      const devTarget = refMap.resolve(res.device, res);
      if (devTarget && devTarget.resourceType === "Device" && devTarget.entryIndex >= 0) {
        referencedDeviceEntries.add(devTarget.entryIndex);
      }
    }

    rawReadings.push({
      entryIndex: e.entryIndex,
      resource: res,
      parsedTs,
      mgdl,
    });
  }

  if (rawReadings.length === 0) {
    throw new Error("Bundle contains no valid finalized glucose readings for cgm-agp");
  }

  // 3. Device (optional; prefer one referenced by glucose observations)
  let device: CgmDevice | undefined;
  const devEntry =
    refMap.entries.find((e) => e.resourceType === "Device" && referencedDeviceEntries.has(e.entryIndex)) ??
    refMap.entries.find((e) => e.resourceType === "Device");
  if (devEntry) {
    const extracted = extractDevice(devEntry.resource);
    if (extracted) {
      device = extracted;
      mappedEntries.add(devEntry.entryIndex);
      checkResourceNarrative(devEntry.resource, devEntry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(devEntry.resource, devEntry.entryIndex, structuralIgnored);
    }
  }

  // 4. Sort chronologically, pick dominant UTC offset and timePrecision, deduplicate, cap to 16384
  rawReadings.sort((a, b) => a.parsedTs.utcSeconds - b.parsedTs.utcSeconds || a.entryIndex - b.entryIndex);

  const offsetMinutes = chooseDominantOffsetMinutes(rawReadings.map((r) => r.parsedTs));
  const utcOffset = formatUtcOffset(offsetMinutes);

  // Use second precision if any reading carries non-zero seconds or two distinct readings share the same minute.
  let needsSecondPrecision = rawReadings.some((r) => r.parsedTs.hasSeconds && r.parsedTs.second !== 0);
  if (!needsSecondPrecision) {
    for (let i = 1; i < rawReadings.length; i++) {
      const prev = rawReadings[i - 1]!.parsedTs.utcSeconds;
      const cur = rawReadings[i]!.parsedTs.utcSeconds;
      if (cur !== prev && Math.floor(cur / 60) === Math.floor(prev / 60)) {
        needsSecondPrecision = true;
        break;
      }
    }
  }
  const timePrecision: CgmTimePrecision = needsSecondPrecision ? "second" : "minute";

  const deduped: Array<ExtractedGlucose & { formattedTime: string; tickSec: number }> = [];
  for (const r of rawReadings) {
    const tickSec =
      timePrecision === "minute" ? Math.floor(r.parsedTs.utcSeconds / 60) * 60 : r.parsedTs.utcSeconds;
    const formattedTime = formatLocalTimestamp(tickSec, offsetMinutes, timePrecision);
    if (!formattedTime) {
      clinicalUnmapped.push({
        entryIndex: r.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: "Timestamp falls outside cgm-agp range (1970..2099) after UTC offset conversion; skipped",
        summary: summarizeResource(r.resource),
      });
      continue;
    }
    const prev = deduped[deduped.length - 1];
    if (prev && prev.formattedTime === formattedTime) {
      clinicalUnmapped.push({
        entryIndex: r.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: `Duplicate timestamp ${formattedTime} dropped (cgm-agp requires strictly increasing timestamps)`,
        summary: `${r.mgdl} mg/dL at ${formattedTime}`,
      });
      continue;
    }
    deduped.push({ ...r, formattedTime, tickSec });
  }

  let kept = deduped;
  if (deduped.length > MAX_READINGS) {
    const overflow = deduped.slice(0, deduped.length - MAX_READINGS);
    for (const o of overflow) {
      clinicalUnmapped.push({
        entryIndex: o.entryIndex,
        resourceType: "Observation",
        reason: `Oldest reading trimmed to satisfy cgm-agp maximum of ${MAX_READINGS} readings`,
        summary: `${o.mgdl} mg/dL at ${o.formattedTime}`,
      });
    }
    kept = deduped.slice(deduped.length - MAX_READINGS);
  }

  for (const r of kept) {
    mappedEntries.add(r.entryIndex);
    checkResourceNarrative(r.resource, r.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(r.resource, r.entryIndex, structuralIgnored);
  }

  const nominalIntervalMin = computeNominalIntervalMin(kept.map((r) => r.tickSec));
  const readings: CgmReading[] = kept.map((r) => ({
    time: r.formattedTime,
    mgdl: r.mgdl,
  }));

  // 5. Sweep remaining unmapped entries
  const ignoredEntryIndices = new Set(
    structuralIgnored.filter((i) => i.entryIndex !== undefined && !i.path).map((i) => i.entryIndex!),
  );
  const reportedUnmappedIndices = new Set(
    clinicalUnmapped.filter((u) => u.entryIndex !== undefined).map((u) => u.entryIndex!),
  );

  for (const e of refMap.entries) {
    if (
      mappedEntries.has(e.entryIndex) ||
      skippedEntries.has(e.entryIndex) ||
      ignoredEntryIndices.has(e.entryIndex) ||
      reportedUnmappedIndices.has(e.entryIndex)
    ) {
      continue;
    }
    checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
    clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: e.resourceType,
      reason: `Resource type ${e.resourceType} is not supported by cgm-agp compact model`,
      summary: summarizeResource(e.resource),
    });
  }

  const model: CgmRecord = {
    ...(patient ? { patient } : {}),
    ...(device ? { device } : {}),
    utcOffset,
    timePrecision,
    nominalIntervalMin,
    readings,
  };

  return {
    codecName: "cgm-agp",
    igLabel: "HL7 FHIR R4 Continuous Glucose Monitoring (CGM IG / AGP)",
    model,
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const CGM_AGP_FROM_BUNDLE: FromBundleProcessor<CgmRecord> = {
  codecName: "cgm-agp",
  igLabel: "HL7 FHIR R4 Continuous Glucose Monitoring (CGM IG / AGP)",
  canProject: canProjectCgmBundle,
  fromBundle,
};
