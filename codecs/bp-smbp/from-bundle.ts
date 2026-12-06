// Sender-side HL7 FHIR R4 Blood Pressure / SMBP Bundle -> `BpSmbpRecord` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  analyzeTimestampOffsets,
  buildBundleRefMap,
  checkExactStatus,
  checkPatientSafetyFields,
  checkResourceNarrative,
  checkResourceSubject,
  codeableConceptLabel,
  extractCodeableConcept,
  extractHumanName,
  extractIsoDate,
  extractObservationTimestamp,
  formatLocalTimestamp,
  formatUtcOffset,
  hasCodecProvenanceTag,
  hasCoding,
  isFhirBundle,
  isRecord,
  isResourceSubjectValid,
  recordStructuralMeta,
  sanitizeText,
  summarizeResource,
  truncateUtf8,
  utf8ByteLength,
  validateQuantity,
  validateSinglePatientScope,
  type BundleRefMap,
  type FhirResource,
  type FromBundleIgnoredItem,
  type FromBundleProcessor,
  type FromBundleResult,
  type FromBundleUnmappedItem,
  type IndexedBundleEntry,
  type ParsedFhirTimestamp,
} from "../../src/from-bundle.ts";
import type {
  AdministrativeGender,
  BpArm,
  BpCuffSize,
  BpDevice,
  BpPatient,
  BpPosture,
  BpReading,
  BpSmbpRecord,
  BpTarget,
  CodeableConcept,
} from "./model.d.ts";

const SNOMED_SYSTEM = "http://snomed.info/sct";
const BP_SMBP_SYSTEM = "https://lab.smarthealth.cards/CodeSystem/bp-smbp";

const BP_PANEL_CODES = new Set(["85354-9", "55284-4", "85353-1"]);
const BP_SYSTOLIC_CODES = new Set(["8480-6"]);
const BP_DIASTOLIC_CODES = new Set(["8462-4"]);
const HR_CODES = new Set(["8867-4"]);
const POSTURE_COMP_CODES = new Set(["8361-8"]);
const CUFF_SIZE_COMP_CODES = new Set(["8358-4"]);
const IRREGULAR_PULSE_CODES = new Set(["irregular-pulse"]);

const DERIVED_BP_SUMMARY_CODES = new Set([
  "96607-7", // Blood pressure panel mean systolic and mean diastolic
  "96608-5", // Systolic blood pressure mean
  "96609-3", // Diastolic blood pressure mean
  "bp-category",
]);

const BP_PRESSURE_UNITS = new Set(["mm[hg]", "mmhg", "kpa"]);
const BP_GOAL_UNITS = new Set(["mm[hg]", "mmhg"]);
const BP_PRESSURE_UNIT_FAMILIES: Readonly<Record<string, string>> = {
  "mm[hg]": "mmhg",
  mmhg: "mmhg",
  kpa: "kpa",
  hpa: "hpa",
  mbar: "mbar",
  pa: "pa",
  "cm[h2o]": "cmh2o",
};
const KPA_TO_MMHG = 7.50061683;

const HR_UNITS = new Set(["/min", "bpm", "{beats}/min"]);
const HR_UNIT_FAMILIES: Readonly<Record<string, string>> = {
  "/min": "bpm",
  bpm: "bpm",
  "{beats}/min": "bpm",
  hz: "hz",
  "/s": "hz",
};

const GOAL_ALLOWED_COMPARATORS = new Set(["<", "<="]);

const VALID_GENDERS = new Set<AdministrativeGender>(["male", "female", "other", "unknown"]);
const MAX_READINGS = 512;

const BP_CC_OPTS = {
  maxCodings: 4,
  maxSystem: 128,
  maxCode: 64,
  maxDisplay: 128,
  maxText: 240,
  stripControlChars: true,
} as const;

const CUFF_CODE_TO_KW: Record<string, BpCuffSize> = {
  "cuff-pediatric": "pediatric",
  "cuff-small": "small",
  "cuff-standard": "standard",
  "cuff-large": "large",
  "cuff-xl": "xl",
};

function hasBpRelatedCoding(res: FhirResource): boolean {
  if (
    hasCoding(res.code, DERIVED_BP_SUMMARY_CODES) ||
    hasCoding(res.code, BP_PANEL_CODES) ||
    hasCoding(res.code, BP_SYSTOLIC_CODES) ||
    hasCoding(res.code, BP_DIASTOLIC_CODES)
  ) {
    return true;
  }
  if (
    Array.isArray(res.component) &&
    res.component.some(
      (c) =>
        isRecord(c) &&
        (hasCoding(c.code, ["96608-5", "96609-3"]) ||
          hasCoding(c.code, BP_SYSTOLIC_CODES) ||
          hasCoding(c.code, BP_DIASTOLIC_CODES)),
    )
  ) {
    return true;
  }
  return false;
}

function isDerivedBpSummary(res: FhirResource, refMap?: BundleRefMap): boolean {
  if (res.resourceType !== "Observation") return false;
  if (hasCodecProvenanceTag(res, "codec-derived") && hasBpRelatedCoding(res)) return true;
  if (hasCoding(res.code, DERIVED_BP_SUMMARY_CODES)) return true;

  // Detect external average/summary BP Observations using derivedFrom + mean BP components
  // or derivedFrom + effectivePeriod when the Observation or its derivedFrom target is BP-related.
  const hasDerivedFrom = Array.isArray(res.derivedFrom) && res.derivedFrom.length > 0;
  if (
    hasDerivedFrom &&
    Array.isArray(res.component) &&
    res.component.some((c) => isRecord(c) && hasCoding(c.code, ["96608-5", "96609-3"]))
  ) {
    return true;
  }
  if (hasDerivedFrom && !res.effectiveDateTime && !res.effectiveInstant && isRecord(res.effectivePeriod)) {
    if (hasBpRelatedCoding(res)) return true;
    if (refMap) {
      for (const ref of res.derivedFrom as unknown[]) {
        const target = refMap.resolve(ref, res);
        if (target && target.resourceType === "Observation" && hasBpRelatedCoding(target.resource)) {
          return true;
        }
      }
    }
  }
  return false;
}

function findComponent(res: FhirResource, codes: ReadonlySet<string>): FhirResource | undefined {
  if (!Array.isArray(res.component)) return undefined;
  for (const item of res.component) {
    if (isRecord(item) && hasCoding(item.code, codes)) {
      return item;
    }
  }
  return undefined;
}

function isRecognizedBpComponent(comp: FhirResource): boolean {
  return (
    hasCoding(comp.code, BP_SYSTOLIC_CODES) ||
    hasCoding(comp.code, BP_DIASTOLIC_CODES) ||
    hasCoding(comp.code, HR_CODES) ||
    hasCoding(comp.code, POSTURE_COMP_CODES) ||
    hasCoding(comp.code, CUFF_SIZE_COMP_CODES) ||
    hasCoding(comp.code, IRREGULAR_PULSE_CODES)
  );
}

function isRawBpReading(res: FhirResource, refMap?: BundleRefMap): boolean {
  if (res.resourceType !== "Observation") return false;
  if (isDerivedBpSummary(res, refMap)) return false;
  if (hasCoding(res.code, BP_PANEL_CODES)) {
    return findComponent(res, BP_SYSTOLIC_CODES) !== undefined && findComponent(res, BP_DIASTOLIC_CODES) !== undefined;
  }
  // Even without a standard panel code, recognize observations carrying both systolic (8480-6) and diastolic (8462-4).
  return findComponent(res, BP_SYSTOLIC_CODES) !== undefined && findComponent(res, BP_DIASTOLIC_CODES) !== undefined;
}

function isStandaloneHrObs(res: FhirResource, refMap?: BundleRefMap): boolean {
  if (res.resourceType !== "Observation") return false;
  if (isDerivedBpSummary(res, refMap) || isRawBpReading(res, refMap)) return false;
  return hasCoding(res.code, HR_CODES) && isRecord(res.valueQuantity) && typeof res.valueQuantity.value === "number";
}

function extractBpPressureMmHg(
  vq: unknown,
  label: string,
): { mmHg?: number; error?: string } {
  const checked = validateQuantity(vq, {
    label,
    allowedUnits: BP_PRESSURE_UNITS,
    unitFamilies: BP_PRESSURE_UNIT_FAMILIES,
  });
  if (!checked.ok) {
    return { error: checked.reason };
  }
  const mmHg =
    checked.normalizedUnit === "kpa"
      ? Math.round(checked.value * KPA_TO_MMHG)
      : Math.round(checked.value);
  return { mmHg };
}

function extractHeartRateBpm(
  vq: unknown,
  label: string,
): { bpm?: number; error?: string } {
  const checked = validateQuantity(vq, {
    label,
    allowedUnits: HR_UNITS,
    unitFamilies: HR_UNIT_FAMILIES,
  });
  if (!checked.ok) {
    return { error: checked.reason };
  }
  const bpm = Math.round(checked.value);
  if (bpm < 30 || bpm > 250) {
    return { error: `Heart rate ${bpm} bpm outside bp-smbp bounds (30..250)` };
  }
  return { bpm };
}

function extractArm(raw: unknown): BpArm | CodeableConcept | undefined {
  const cc = extractCodeableConcept(raw, BP_CC_OPTS);
  if (!cc) return undefined;
  if (cc.coding?.length === 1 && !cc.text) {
    const c0 = cc.coding[0]!;
    if (c0.system === SNOMED_SYSTEM || !c0.system) {
      if (c0.code === "368208006") return "left";
      if (c0.code === "368209003") return "right";
    }
  }
  // Also recognize unambiguous single-coding with matching text ("Left upper arm" / "Left arm")
  if (cc.coding?.some((c) => c.code === "368208006") && cc.coding.length === 1) {
    const t = cc.text?.toLowerCase();
    if (!t || t === "left upper arm" || t === "left upper arm structure" || t === "left arm" || t === "left") {
      return "left";
    }
  }
  if (cc.coding?.some((c) => c.code === "368209003") && cc.coding.length === 1) {
    const t = cc.text?.toLowerCase();
    if (!t || t === "right upper arm" || t === "right upper arm structure" || t === "right arm" || t === "right") {
      return "right";
    }
  }
  return cc;
}

function extractPosture(raw: unknown): BpPosture | CodeableConcept | undefined {
  const cc = extractCodeableConcept(raw, BP_CC_OPTS);
  if (!cc) return undefined;
  const matchSnomed = (code: string, aliases: string[]): boolean => {
    if (cc.coding?.length !== 1) return false;
    const c0 = cc.coding[0]!;
    if (c0.code !== code) return false;
    if (c0.system && c0.system !== SNOMED_SYSTEM) return false;
    if (!cc.text) return true;
    return aliases.includes(cc.text.toLowerCase());
  };
  if (matchSnomed("33586001", ["sitting", "sitting position", "seated"])) return "sitting";
  if (matchSnomed("10904000", ["standing", "standing position", "orthostatic body position"])) return "standing";
  if (matchSnomed("40199007", ["supine", "supine position", "supine body position", "lying"])) return "supine";
  return cc;
}

function extractCuffSize(raw: unknown): BpCuffSize | CodeableConcept | undefined {
  const cc = extractCodeableConcept(raw, BP_CC_OPTS);
  if (!cc) return undefined;
  if (cc.coding?.length === 1 && !cc.text) {
    const c0 = cc.coding[0]!;
    if ((c0.system === BP_SMBP_SYSTEM || !c0.system) && c0.code && c0.code in CUFF_CODE_TO_KW) {
      return CUFF_CODE_TO_KW[c0.code]!;
    }
  }
  return cc;
}

function conceptKey(val: string | CodeableConcept | undefined): string | undefined {
  if (val === undefined) return undefined;
  if (typeof val === "string") return `kw:${val}`;
  return `cc:${JSON.stringify(val)}`;
}

function extractDevice(res: FhirResource): BpDevice | undefined {
  let name: string | undefined;
  if (Array.isArray(res.deviceName)) {
    for (const dn of res.deviceName) {
      if (isRecord(dn)) {
        name = sanitizeText(dn.name, { maxBytes: 80, stripControlChars: true });
        if (name) break;
      }
    }
  }
  const manufacturer = sanitizeText(res.manufacturer, { maxBytes: 64, stripControlChars: true });
  const modelNumber = sanitizeText(res.modelNumber, { maxBytes: 64, stripControlChars: true });
  const serialNumber = sanitizeText(res.serialNumber, { maxBytes: 64, stripControlChars: true });
  let udiCarrier: string | undefined;
  if (Array.isArray(res.udiCarrier)) {
    for (const u of res.udiCarrier) {
      if (isRecord(u)) {
        udiCarrier = sanitizeText(u.carrierHRF, { maxBytes: 128, stripControlChars: true });
        if (udiCarrier) break;
      }
    }
  }
  if (!name) {
    name = sanitizeText(
      [manufacturer, modelNumber].filter(Boolean).join(" ") || codeableConceptLabel(res.type),
      { maxBytes: 80, stripControlChars: true },
    );
  }
  if (!name) return undefined;
  return {
    name,
    ...(manufacturer ? { manufacturer } : {}),
    ...(modelNumber ? { modelNumber } : {}),
    ...(serialNumber ? { serialNumber } : {}),
    ...(udiCarrier ? { udiCarrier } : {}),
  };
}

function extractGoalTarget(res: FhirResource): { target?: BpTarget; errorReason?: string } {
  if (!Array.isArray(res.target)) return {};
  let sys: number | undefined;
  let dia: number | undefined;
  let sawBpMeasure = false;

  for (const t of res.target) {
    if (!isRecord(t)) continue;
    const isSys = hasCoding(t.measure, BP_SYSTOLIC_CODES);
    const isDia = hasCoding(t.measure, BP_DIASTOLIC_CODES);
    if (!isSys && !isDia) continue;

    sawBpMeasure = true;
    const label = isSys ? "Goal systolic target" : "Goal diastolic target";

    let rawQty: unknown;
    if (isRecord(t.detailQuantity)) {
      rawQty = t.detailQuantity;
    } else if (isRecord(t.detailRange)) {
      if (t.detailRange.low !== undefined) {
        return {
          errorReason: `${label} specifies detailRange.low (bp-smbp encodes upper-bound '<' targets only and cannot represent floor bounds); excluded`,
        };
      }
      if (!isRecord(t.detailRange.high)) {
        return {
          errorReason: `${label} detailRange missing upper bound; excluded`,
        };
      }
      rawQty = t.detailRange.high;
    } else {
      return {
        errorReason: `${label} missing detailQuantity/detailRange; excluded`,
      };
    }

    const checked = validateQuantity(rawQty, {
      label,
      allowedUnits: BP_GOAL_UNITS,
      allowedComparators: GOAL_ALLOWED_COMPARATORS,
      unitFamilies: BP_PRESSURE_UNIT_FAMILIES,
    });
    if (!checked.ok) {
      return {
        errorReason: `${checked.reason} (bp-smbp Goal encodes upper-bound '<' mmHg targets only); excluded`,
      };
    }

    const rounded = Math.round(checked.value);
    if (isSys) sys = rounded;
    else dia = rounded;
  }

  if (!sawBpMeasure) return {};
  if (sys === undefined || dia === undefined) {
    return {
      errorReason: "Goal specifies incomplete BP target (both systolic and diastolic mmHg upper bounds required); excluded",
    };
  }
  if (sys < 80 || sys > 200 || dia < 40 || dia > 120 || dia >= sys) {
    return {
      errorReason: `Target BP ${sys}/${dia} mmHg is outside bp-smbp bounds (systolic 80..200, diastolic 40..120, dia < sys)`,
    };
  }
  return { target: { systolicMmHg: sys, diastolicMmHg: dia } };
}

function validateRawBpPressures(res: FhirResource): {
  systolicMmHg?: number;
  diastolicMmHg?: number;
  error?: string;
} {
  const sysComp = findComponent(res, BP_SYSTOLIC_CODES);
  const diaComp = findComponent(res, BP_DIASTOLIC_CODES);
  const sysRes = extractBpPressureMmHg(sysComp?.valueQuantity, "Systolic BP component");
  if (sysRes.mmHg === undefined) {
    return { error: sysRes.error ?? "Blood pressure observation missing valid systolic value" };
  }
  const diaRes = extractBpPressureMmHg(diaComp?.valueQuantity, "Diastolic BP component");
  if (diaRes.mmHg === undefined) {
    return { error: diaRes.error ?? "Blood pressure observation missing valid diastolic value" };
  }
  const systolicMmHg = sysRes.mmHg;
  const diastolicMmHg = diaRes.mmHg;
  if (systolicMmHg < 50 || systolicMmHg > 300 || diastolicMmHg < 30 || diastolicMmHg > 200 || diastolicMmHg >= systolicMmHg) {
    return {
      error: `BP reading ${systolicMmHg}/${diastolicMmHg} mmHg outside bp-smbp bounds (sys 50..300, dia 30..200, dia < sys)`,
    };
  }
  return { systolicMmHg, diastolicMmHg };
}

export function canProjectBpBundle(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) return 0;

  let bpReadings = 0;
  let derivedBp = 0;
  let hasIpsComp = false;
  let otherClinical = 0;

  for (const e of refMap.entries) {
    if (e.resourceType === "Composition" && hasCoding(e.resource.type, ["60591-5"])) {
      hasIpsComp = true;
    } else if (e.resourceType === "Observation") {
      if (isRawBpReading(e.resource, refMap)) {
        if (
          e.resource.status === "final" &&
          isResourceSubjectValid(e.resource, refMap, scope) &&
          extractObservationTimestamp(e.resource).parsed !== undefined &&
          validateRawBpPressures(e.resource).systolicMmHg !== undefined
        ) {
          bpReadings++;
        }
      } else if (isDerivedBpSummary(e.resource, refMap)) derivedBp++;
      else if (!isStandaloneHrObs(e.resource, refMap)) otherClinical++;
    } else if (
      e.resourceType !== "Patient" &&
      e.resourceType !== "Device" &&
      e.resourceType !== "Goal" &&
      e.resourceType !== "Organization" &&
      e.resourceType !== "Practitioner"
    ) {
      otherClinical++;
    }
  }

  if (bpReadings === 0) return 0;
  if (hasIpsComp) return 15;
  if (derivedBp > 0 && otherClinical === 0) return 95;
  if (otherClinical === 0) return 90;
  return 75;
}

interface ExtractedReading {
  entryIndex: number;
  resource: FhirResource;
  parsedTs: ParsedFhirTimestamp;
  tsPath: "effectiveDateTime" | "effectiveInstant";
  minuteUtc: number;
  systolicMmHg: number;
  diastolicMmHg: number;
  heartRateBpm?: number;
  pairedHrEntry?: IndexedBundleEntry;
  deviceEntryIndex?: number;
  deviceRefKey?: string;
  arm?: BpArm | CodeableConcept;
  posture?: BpPosture | CodeableConcept;
  cuffSize?: BpCuffSize | CodeableConcept;
  irregularPulse?: boolean;
  note?: string;
  noteTruncated?: { origBytes: number; keptBytes: number; preview: string };
}

function extractDeviceRef(
  res: FhirResource,
  refMap: BundleRefMap,
): { deviceEntryIndex?: number; deviceRefKey?: string } {
  if (!res.device) return {};
  const devTarget = refMap.resolve(res.device, res);
  if (devTarget && devTarget.resourceType === "Device") {
    if (devTarget.entryIndex >= 0) {
      return { deviceEntryIndex: devTarget.entryIndex, deviceRefKey: `entry:${devTarget.entryIndex}` };
    }
    return { deviceRefKey: `contained:${devTarget.id ?? ""}` };
  }
  if (isRecord(res.device) && typeof res.device.reference === "string" && res.device.reference.trim()) {
    return { deviceRefKey: `ref:${res.device.reference.trim()}` };
  }
  if (isRecord(res.device) && typeof res.device.display === "string" && res.device.display.trim()) {
    return { deviceRefKey: `display:${res.device.display.trim()}` };
  }
  return {};
}

export function fromBundle(bundle: unknown): FromBundleResult<BpSmbpRecord> {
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

  // 1. Patient (optional; omit when empty)
  let patient: BpPatient | undefined;
  const patEntry = scope.primaryPatient;
  if (patEntry) {
    const pRes = patEntry.resource;
    mappedEntries.add(patEntry.entryIndex);
    checkResourceNarrative(pRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(pRes, patEntry.entryIndex, structuralIgnored);
    checkPatientSafetyFields(pRes, patEntry.entryIndex, "bp-smbp", clinicalUnmapped);

    const hn = extractHumanName(pRes.name, { maxNameBytes: 64, maxGiven: 4, stripControlChars: true });
    const birthDate = extractIsoDate(pRes.birthDate, 1900, 2099);
    const gender =
      typeof pRes.gender === "string" && VALID_GENDERS.has(pRes.gender as AdministrativeGender)
        ? (pRes.gender as AdministrativeGender)
        : undefined;

    if (hn.family || (hn.given && hn.given.length > 0) || birthDate || gender) {
      patient = {
        ...(hn.family ? { family: hn.family } : {}),
        ...(hn.given && hn.given.length > 0 ? { given: hn.given } : {}),
        ...(birthDate ? { birthDate } : {}),
        ...(gender ? { gender } : {}),
      };
    }
  }

  // 2. Scan Observations: separate derived BP summaries, raw BP readings, standalone HR observations
  const rawReadings: ExtractedReading[] = [];
  const hrObsByMinute = new Map<number, { bpm: number; entry: IndexedBundleEntry }[]>();

  for (const e of refMap.entries) {
    if (e.resourceType !== "Observation") continue;
    const res = e.resource;

    if (isDerivedBpSummary(res, refMap)) {
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      structuralIgnored.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        reason: "Derived BP summary observation ignored (re-synthesized by bp-smbp codec)",
      });
      continue;
    }

    if (isStandaloneHrObs(res, refMap)) {
      const subjectOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
      const statusOk = checkExactStatus(res, e.entryIndex, "status", "final", "bp-smbp", clinicalUnmapped);
      if (!subjectOk || !statusOk) {
        skippedEntries.add(e.entryIndex);
        continue;
      }
      const { parsed: parsedTs, path: tsPath } = extractObservationTimestamp(res);
      if (!parsedTs) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: tsPath,
          reason: "Standalone heart rate observation missing valid ISO timestamp (1970..2099); skipped",
          summary: summarizeResource(res),
        });
        continue;
      }
      const hrRes = extractHeartRateBpm(res.valueQuantity, "Standalone heart rate");
      if (hrRes.bpm === undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `${hrRes.error ?? "Invalid heart rate value"}; skipped`,
          summary: summarizeResource(res),
        });
        continue;
      }
      const minuteUtc = Math.floor(parsedTs.utcSeconds / 60);
      const list = hrObsByMinute.get(minuteUtc) ?? [];
      list.push({ bpm: hrRes.bpm, entry: e });
      hrObsByMinute.set(minuteUtc, list);
      continue;
    }

    if (!isRawBpReading(res, refMap)) continue;

    const subjectOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statusOk = checkExactStatus(res, e.entryIndex, "status", "final", "bp-smbp", clinicalUnmapped);
    if (!subjectOk || !statusOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }

    const { parsed: parsedTs, path: tsPath } = extractObservationTimestamp(res);
    if (!parsedTs) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: tsPath,
        reason: "Blood pressure observation missing valid ISO timestamp (1970..2099); skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    const bpVals = validateRawBpPressures(res);
    if (bpVals.systolicMmHg === undefined || bpVals.diastolicMmHg === undefined) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "component",
        reason: `${bpVals.error ?? "Invalid blood pressure component values"}; skipped`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const { systolicMmHg, diastolicMmHg } = bpVals;

    // Track referenced device
    const { deviceEntryIndex, deviceRefKey } = extractDeviceRef(res, refMap);

    // Optional HR component
    let heartRateBpm: number | undefined;
    const hrComp = findComponent(res, HR_CODES);
    if (hrComp && hrComp.valueQuantity !== undefined) {
      const hrRes = extractHeartRateBpm(hrComp.valueQuantity, "Heart rate component");
      if (hrRes.bpm !== undefined) {
        heartRateBpm = hrRes.bpm;
      } else {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "component[8867-4]",
          reason: `${hrRes.error ?? "Invalid heart rate component"}; omitted`,
        });
      }
    }

    const arm = extractArm(res.bodySite);
    const postureComp = findComponent(res, POSTURE_COMP_CODES);
    const posture = postureComp ? extractPosture(postureComp.valueCodeableConcept) : undefined;
    const cuffComp = findComponent(res, CUFF_SIZE_COMP_CODES);
    const cuffSize = cuffComp ? extractCuffSize(cuffComp.valueCodeableConcept) : undefined;
    const irregComp = findComponent(res, IRREGULAR_PULSE_CODES);
    const irregularPulse = irregComp && irregComp.valueBoolean === true ? true : undefined;

    let note: string | undefined;
    let noteTruncated: ExtractedReading["noteTruncated"];
    if (Array.isArray(res.note) && isRecord(res.note[0])) {
      const cleanedFull = sanitizeText(res.note[0].text, { stripControlChars: true });
      if (cleanedFull) {
        const origBytes = utf8ByteLength(cleanedFull);
        if (origBytes > 160) {
          note = truncateUtf8(cleanedFull, 160).trim() || undefined;
          noteTruncated = {
            origBytes,
            keptBytes: note ? utf8ByteLength(note) : 0,
            preview: truncateUtf8(cleanedFull, 80),
          };
        } else {
          note = cleanedFull;
        }
      }
    }

    rawReadings.push({
      entryIndex: e.entryIndex,
      resource: res,
      parsedTs,
      tsPath,
      minuteUtc: Math.floor(parsedTs.utcSeconds / 60),
      systolicMmHg,
      diastolicMmHg,
      heartRateBpm,
      deviceEntryIndex,
      deviceRefKey,
      arm,
      posture,
      cuffSize,
      irregularPulse,
      note,
      noteTruncated,
    });
  }

  if (rawReadings.length === 0) {
    throw new Error("Bundle contains no valid finalized blood pressure readings for bp-smbp");
  }

  // 3. Attach matching-timestamp standalone HR Observations to BP readings lacking an HR component
  //    (defer marking paired HR in mappedEntries until after dedupe/cap/naive-offset filtering!)
  for (const r of rawReadings) {
    if (r.heartRateBpm !== undefined) continue;
    const matches = hrObsByMinute.get(r.minuteUtc);
    if (matches && matches.length > 0) {
      const match = matches.shift()!;
      r.heartRateBpm = match.bpm;
      r.pairedHrEntry = match.entry;
    }
  }

  // 4. Target BP Goal (optional)
  let targetBp: BpTarget | undefined;
  for (const e of refMap.entries) {
    if (e.resourceType !== "Goal") continue;
    const subjectOk = checkResourceSubject(e.resource, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statusOk = checkExactStatus(e.resource, e.entryIndex, "lifecycleStatus", "active", "bp-smbp", clinicalUnmapped);
    if (!subjectOk || !statusOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }
    const extracted = extractGoalTarget(e.resource);
    if (extracted.target) {
      if (!targetBp) {
        targetBp = extracted.target;
        mappedEntries.add(e.entryIndex);
        checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
        recordStructuralMeta(e.resource, e.entryIndex, structuralIgnored);
      } else {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Goal",
          reason: "Additional BP target Goal ignored (bp-smbp carries one targetBp)",
          summary: summarizeResource(e.resource),
        });
      }
    } else if (extracted.errorReason) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Goal",
        path: "target",
        reason: extracted.errorReason,
        summary: summarizeResource(e.resource),
      });
    }
  }

  // 5. Analyze UTC offsets, guard against mixed naive/explicit timestamps, sort, deduplicate, cap to 512
  const dropPairedHr = (r: ExtractedReading, dropContext: string) => {
    if (!r.pairedHrEntry) return;
    skippedEntries.add(r.pairedHrEntry.entryIndex);
    clinicalUnmapped.push({
      entryIndex: r.pairedHrEntry.entryIndex,
      resourceType: "Observation",
      reason: `Paired standalone heart rate Observation dropped because its matching BP reading was excluded (${dropContext})`,
      summary: summarizeResource(r.pairedHrEntry.resource),
    });
  };

  const offsetSummary = analyzeTimestampOffsets(rawReadings.map((r) => r.parsedTs));
  const offsetMinutes = offsetSummary.dominantOffsetMinutes;
  const utcOffset = formatUtcOffset(offsetMinutes);

  let offsetEligible = rawReadings;
  if (offsetSummary.hasMixedNaiveAndExplicit) {
    offsetEligible = [];
    for (const r of rawReadings) {
      if (!r.parsedTs.hasExplicitOffset) {
        skippedEntries.add(r.entryIndex);
        clinicalUnmapped.push({
          entryIndex: r.entryIndex,
          resourceType: "Observation",
          path: r.tsPath,
          reason: `Naive (no-offset) timestamp cannot be unambiguously aligned with explicit UTC offset ${utcOffset} without silently shifting time; excluded`,
          summary: summarizeResource(r.resource),
        });
        dropPairedHr(r, "mixed naive and explicit-offset timestamps");
      } else {
        offsetEligible.push(r);
      }
    }
  } else if (offsetSummary.explicitCount === 0 && offsetSummary.naiveCount > 0) {
    clinicalUnmapped.push({
      resourceType: "Observation",
      path: "effectiveDateTime",
      reason: "BP reading timestamps lacked explicit UTC offsets; emitted with +00:00",
    });
  }

  offsetEligible.sort((a, b) => a.minuteUtc - b.minuteUtc || a.entryIndex - b.entryIndex);

  const deduped: Array<ExtractedReading & { formattedTime: string }> = [];
  for (const r of offsetEligible) {
    const formattedTime = formatLocalTimestamp(r.minuteUtc * 60, offsetMinutes, "minute");
    if (!formattedTime) {
      skippedEntries.add(r.entryIndex);
      clinicalUnmapped.push({
        entryIndex: r.entryIndex,
        resourceType: "Observation",
        path: r.tsPath,
        reason: "Timestamp falls outside bp-smbp range (1970..2099) after UTC offset conversion; skipped",
        summary: summarizeResource(r.resource),
      });
      dropPairedHr(r, "timestamp out of range");
      continue;
    }
    const prev = deduped[deduped.length - 1];
    if (prev && prev.formattedTime === formattedTime) {
      skippedEntries.add(r.entryIndex);
      clinicalUnmapped.push({
        entryIndex: r.entryIndex,
        resourceType: "Observation",
        path: r.tsPath,
        reason: `Duplicate minute timestamp ${formattedTime} dropped (bp-smbp requires strictly increasing minute timestamps)`,
        summary: `${r.systolicMmHg}/${r.diastolicMmHg} mmHg at ${formattedTime}`,
      });
      dropPairedHr(r, `duplicate minute timestamp ${formattedTime}`);
      continue;
    }
    deduped.push({ ...r, formattedTime });
  }

  let kept = deduped;
  if (deduped.length > MAX_READINGS) {
    const overflow = deduped.slice(0, deduped.length - MAX_READINGS);
    for (const o of overflow) {
      skippedEntries.add(o.entryIndex);
      clinicalUnmapped.push({
        entryIndex: o.entryIndex,
        resourceType: "Observation",
        reason: `Oldest reading trimmed to satisfy bp-smbp maximum of ${MAX_READINGS} readings`,
        summary: `${o.systolicMmHg}/${o.diastolicMmHg} mmHg at ${o.formattedTime}`,
      });
      dropPairedHr(o, `exceeded ${MAX_READINGS}-reading cap`);
    }
    kept = deduped.slice(deduped.length - MAX_READINGS);
  }

  if (kept.length === 0) {
    throw new Error("Bundle contains no valid finalized blood pressure readings for bp-smbp");
  }

  const keptReferencedDeviceEntries = new Set<number>();
  const keptDeviceRefKeys = new Set<string>();

  for (const r of kept) {
    mappedEntries.add(r.entryIndex);
    checkResourceNarrative(r.resource, r.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(r.resource, r.entryIndex, structuralIgnored);

    if (r.pairedHrEntry) {
      mappedEntries.add(r.pairedHrEntry.entryIndex);
      checkResourceNarrative(r.pairedHrEntry.resource, r.pairedHrEntry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(r.pairedHrEntry.resource, r.pairedHrEntry.entryIndex, structuralIgnored);
    }

    if (r.deviceEntryIndex !== undefined) keptReferencedDeviceEntries.add(r.deviceEntryIndex);
    if (r.deviceRefKey) keptDeviceRefKeys.add(r.deviceRefKey);

    // Log extra components beyond systolic/diastolic/HR/posture/cuff/irregular-pulse (e.g. MAP)
    if (Array.isArray(r.resource.component)) {
      for (const comp of r.resource.component) {
        if (!isRecord(comp) || isRecognizedBpComponent(comp)) continue;
        clinicalUnmapped.push({
          entryIndex: r.entryIndex,
          resourceType: "Observation",
          path: "component",
          reason: "Additional BP Observation component not carried by bp-smbp compact model",
          summary: codeableConceptLabel(comp.code) ?? summarizeResource(r.resource),
        });
      }
    }

    // Log note truncation >160 B and additional notes note[1+]
    if (r.noteTruncated) {
      clinicalUnmapped.push({
        entryIndex: r.entryIndex,
        resourceType: "Observation",
        path: "note",
        reason: "BP reading note exceeded bp-smbp maxLength (160 UTF-8 bytes) and was truncated",
        summary: `${r.noteTruncated.preview}… (${r.noteTruncated.origBytes} B -> ${r.noteTruncated.keptBytes} B)`,
      });
    }
    if (Array.isArray(r.resource.note) && r.resource.note.length > 1) {
      const extraNotes = r.resource.note
        .slice(1)
        .map((n) => (isRecord(n) && typeof n.text === "string" ? n.text.trim() : ""))
        .filter(Boolean);
      if (extraNotes.length > 0) {
        clinicalUnmapped.push({
          entryIndex: r.entryIndex,
          resourceType: "Observation",
          path: "note",
          reason: `BP reading had ${r.resource.note.length} notes; bp-smbp carries first note only`,
          summary: truncateUtf8(extraNotes.join("; "), 140),
        });
      }
    }

    // Log interpretation and method if present
    if (
      (Array.isArray(r.resource.interpretation) && r.resource.interpretation.length > 0) ||
      isRecord(r.resource.interpretation)
    ) {
      const firstInterp = Array.isArray(r.resource.interpretation)
        ? r.resource.interpretation[0]
        : r.resource.interpretation;
      clinicalUnmapped.push({
        entryIndex: r.entryIndex,
        resourceType: "Observation",
        path: "interpretation",
        reason: "Observation.interpretation not carried by bp-smbp compact model",
        ...(codeableConceptLabel(firstInterp) ? { summary: codeableConceptLabel(firstInterp) } : {}),
      });
    }
    if (isRecord(r.resource.method) && (Array.isArray(r.resource.method.coding) || typeof r.resource.method.text === "string")) {
      const methodLabel = codeableConceptLabel(r.resource.method);
      if (methodLabel) {
        clinicalUnmapped.push({
          entryIndex: r.entryIndex,
          resourceType: "Observation",
          path: "method",
          reason: "Observation.method not carried by bp-smbp compact model",
          summary: methodLabel,
        });
      }
    }
  }

  // 6. Device (optional; prefer one referenced by kept readings; log multi-device re-attribution)
  let device: BpDevice | undefined;
  const devEntry =
    refMap.entries.find((e) => e.resourceType === "Device" && keptReferencedDeviceEntries.has(e.entryIndex)) ??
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
  if (keptDeviceRefKeys.size > 1) {
    clinicalUnmapped.push({
      resourceType: "Observation",
      path: "device",
      reason: `Multiple distinct devices (${keptDeviceRefKeys.size}) referenced across BP readings; bp-smbp assigns a single Device to all readings`,
    });
  }

  // 7. Hoist defaultArm / defaultPosture / defaultCuffSize safely ONLY when every reading specifies that field
  const pickUniformDefault = <T extends string | CodeableConcept>(
    values: Array<T | undefined>,
  ): T | undefined => {
    if (values.length === 0 || values.some((v) => v === undefined)) return undefined;
    const counts = new Map<string, { val: T; count: number }>();
    for (const v of values) {
      const key = conceptKey(v)!;
      const cur = counts.get(key);
      if (cur) cur.count++;
      else counts.set(key, { val: v!, count: 1 });
    }
    let best: { val: T; count: number } | undefined;
    for (const entry of counts.values()) {
      if (!best || entry.count > best.count) best = entry;
    }
    return best?.val;
  };

  const defaultArm = pickUniformDefault(kept.map((r) => r.arm));
  const defaultPosture = pickUniformDefault(kept.map((r) => r.posture));
  const defaultCuffSize = pickUniformDefault(kept.map((r) => r.cuffSize));

  const defaultArmKey = conceptKey(defaultArm);
  const defaultPostureKey = conceptKey(defaultPosture);
  const defaultCuffKey = conceptKey(defaultCuffSize);

  const readings: BpReading[] = kept.map((r) => {
    const out: BpReading = {
      time: r.formattedTime,
      systolicMmHg: r.systolicMmHg,
      diastolicMmHg: r.diastolicMmHg,
    };
    if (r.heartRateBpm !== undefined) out.heartRateBpm = r.heartRateBpm;
    if (r.arm !== undefined && conceptKey(r.arm) !== defaultArmKey) out.arm = r.arm;
    if (r.posture !== undefined && conceptKey(r.posture) !== defaultPostureKey) out.posture = r.posture;
    if (r.cuffSize !== undefined && conceptKey(r.cuffSize) !== defaultCuffKey) out.cuffSize = r.cuffSize;
    if (r.irregularPulse === true) out.irregularPulse = true;
    if (r.note !== undefined) out.note = r.note;
    return out;
  });

  // 8. Sweep remaining unmapped entries (ignoring already-recorded derived summaries or skipped readings)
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
      reason: `Resource type ${e.resourceType} is not supported by bp-smbp compact model`,
      summary: summarizeResource(e.resource),
    });
  }

  const model: BpSmbpRecord = {
    ...(patient ? { patient } : {}),
    ...(device ? { device } : {}),
    ...(targetBp ? { targetBp } : {}),
    ...(defaultArm !== undefined ? { defaultArm } : {}),
    ...(defaultPosture !== undefined ? { defaultPosture } : {}),
    ...(defaultCuffSize !== undefined ? { defaultCuffSize } : {}),
    utcOffset,
    readings,
  };

  return {
    codecName: "bp-smbp",
    igLabel: "HL7 FHIR R4 Home / Self-Measured Blood Pressure (US Core / CardX HTN)",
    model,
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const BP_SMBP_FROM_BUNDLE: FromBundleProcessor<BpSmbpRecord> = {
  codecName: "bp-smbp",
  igLabel: "HL7 FHIR R4 Home / Self-Measured Blood Pressure (US Core / CardX HTN)",
  canProject: canProjectBpBundle,
  fromBundle,
};
