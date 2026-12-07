// Sender-side HL7 FHIR R4 Blood Pressure / SMBP Bundle -> closed `Shc2BpSmbpCardContents` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  analyzeTimestampOffsets,
  buildBundleRefMap,
  checkExactStatus,
  checkPatientSafetyFields,
  checkResourceNarrative,
  checkResourceSubject,
  checkSafetyExtensions,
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
  parseFhirTimestamp,
  recordStructuralMeta,
  sanitizeText,
  summarizeResource,
  truncateUtf8,
  utf8ByteLength,
  validateQuantity,
  validateSinglePatientScope,
  verifyDerivedSummary,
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
  Shc2BpSmbpAverage,
  Shc2BpSmbpBundle,
  Shc2BpSmbpBundleEntry,
  Shc2BpSmbpCardContents,
  Shc2BpSmbpCodeableConcept,
  Shc2BpSmbpDevice,
  Shc2BpSmbpGoal,
  Shc2BpSmbpHumanName,
  Shc2BpSmbpIdentifier,
  Shc2BpSmbpPatient,
  Shc2BpSmbpQuantityComponent,
  Shc2BpSmbpReading,
  Shc2BpSmbpReadingComponent,
} from "./model.d.ts";

type BpArm = "left" | "right";
type BpPosture = "sitting" | "standing" | "supine";
type BpCuffSize = "pediatric" | "small" | "standard" | "large" | "xl";
type CodeableConcept = Shc2BpSmbpCodeableConcept;
type HumanName = Shc2BpSmbpHumanName;
type Identifier = Shc2BpSmbpIdentifier;
interface BpTarget {
  systolicMmHg: number;
  diastolicMmHg: number;
}
interface ExtractedPatient {
  name?: HumanName[];
  birthDate?: string;
  gender?: AdministrativeGender;
  identifier?: Identifier[];
}
interface ExtractedDevice {
  deviceName: Array<{ name: string }>;
  manufacturer?: string;
  modelNumber?: string;
  serialNumber?: string;
  udiCarrier?: Array<{ carrierHRF: string }>;
}

/** Canonical URL of the closed SHC2 BP-SMBP Bundle profile that enables strict zero-loss projection opt-in. */
export const SHC2_BP_SMBP_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle";
const SHC2_BP_SMBP_PATIENT_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-patient";
const SHC2_BP_SMBP_DEVICE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-device";
const SHC2_BP_SMBP_GOAL_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-goal";
const SHC2_BP_SMBP_AVERAGE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-average";
const SHC2_BP_SMBP_READING_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-reading";

const CARDX_NUM_MEAS_EXT_URL =
  "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt";
const MAX_SUMMARY_MEASUREMENTS = 65535;

/** Optional projection settings for `fromBundle`. */
export interface BpFromBundleOptions {
  /**
   * When `true` (or automatically when `Bundle.meta.profile` declares `SHC2_BP_SMBP_BUNDLE_PROFILE`),
   * refuse with `FromBundleStrictError` if any clinical field, entry, extension, or contained
   * resource would be dropped or unmapped.
   */
  strict?: boolean;
}

/** Structured error thrown by `fromBundle` in strict mode when unmapped/unsupported content is present. */
export class FromBundleStrictError extends Error {
  readonly codecName = "bp-smbp";
  readonly clinicalUnmapped: FromBundleUnmappedItem[];
  readonly sourceEntries: number;
  readonly mappedEntries: number;

  constructor(
    message: string,
    clinicalUnmapped: FromBundleUnmappedItem[],
    sourceEntries: number,
    mappedEntries: number,
  ) {
    super(message);
    this.name = "FromBundleStrictError";
    this.clinicalUnmapped = clinicalUnmapped;
    this.sourceEntries = sourceEntries;
    this.mappedEntries = mappedEntries;
  }
}

const SNOMED_SYSTEM = "http://snomed.info/sct";
const BP_SMBP_SYSTEM = "https://lab.smarthealth.cards/CodeSystem/bp-smbp";

const BP_PANEL_CODES = new Set(["85354-9", "55284-4", "85353-1"]);
const BP_SYSTOLIC_CODES = new Set(["8480-6"]);
const BP_DIASTOLIC_CODES = new Set(["8462-4"]);
const BP_AVG_SYSTOLIC_CODES = new Set(["8480-6", "96608-5"]);
const BP_AVG_DIASTOLIC_CODES = new Set(["8462-4", "96609-3"]);
const HR_CODES = new Set(["8867-4"]);
const POSTURE_COMP_CODES = new Set(["8361-8"]);
const CUFF_SIZE_COMP_CODES = new Set(["8358-4"]);
const IRREGULAR_PULSE_CODES = new Set(["irregular-pulse"]);

const DERIVED_BP_SUMMARY_CODES = new Set([
  "96607-7", // Blood pressure panel mean systolic and mean diastolic
  "96608-5", // Systolic blood pressure mean
  "96609-3", // Diastolic blood pressure mean
  "acc-aha-2017-bp-category",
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

const FHIR_INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

function isValidFhirInstant(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length < 20 || raw.length > 64) return false;
  const m = FHIR_INSTANT_RE.exec(raw);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const hh = Number(m[4]);
  const mm = Number(m[5]);
  const ss = Number(m[6]);
  if (y < 1900 || y > 2099 || mo < 1 || mo > 12 || hh > 23 || mm > 59 || ss > 59) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return false;
  const tz = m[8]!;
  if (tz !== "Z") {
    if (tz === "-00:00") return false;
    const sign = tz[0] === "-" ? -1 : 1;
    const oh = Number(tz.slice(1, 3));
    const om = Number(tz.slice(4, 6));
    const tot = sign * (oh * 60 + om);
    if (oh > 14 || om > 59 || tot < -720 || tot > 840) return false;
  }
  return true;
}

function declaresClosedBpProfile(bundle: FhirResource): boolean {
  if (!isRecord(bundle.meta) || !Array.isArray(bundle.meta.profile)) return false;
  return bundle.meta.profile.some((p) => p === SHC2_BP_SMBP_BUNDLE_PROFILE);
}

function extractIdentifier(raw: unknown): Identifier | undefined {
  if (!isRecord(raw)) return undefined;
  const value = sanitizeText(raw.value, { maxBytes: 128, stripControlChars: true });
  if (!value) return undefined;
  const system = sanitizeText(raw.system, { maxBytes: 128, stripControlChars: true });
  return { ...(system ? { system } : {}), value };
}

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
  strict?: boolean,
): { mmHg?: number; error?: string } {
  const checked = validateQuantity(vq, {
    label,
    allowedUnits: strict ? BP_GOAL_UNITS : BP_PRESSURE_UNITS,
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

function extractDevice(res: FhirResource): ExtractedDevice | undefined {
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
  let carrierHRF: string | undefined;
  if (Array.isArray(res.udiCarrier)) {
    for (const u of res.udiCarrier) {
      if (isRecord(u)) {
        carrierHRF = sanitizeText(u.carrierHRF, { maxBytes: 128, stripControlChars: true });
        if (carrierHRF) break;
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
    deviceName: [{ name }],
    ...(manufacturer ? { manufacturer } : {}),
    ...(modelNumber ? { modelNumber } : {}),
    ...(serialNumber ? { serialNumber } : {}),
    ...(carrierHRF ? { udiCarrier: [{ carrierHRF }] } : {}),
  };
}

function extractGoalTarget(
  res: FhirResource,
  strict?: boolean,
): { target?: BpTarget; errorReason?: string } {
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
    } else if (!strict && isRecord(t.detailRange)) {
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
        errorReason: `${label} missing detailQuantity${strict ? "" : "/detailRange"}; excluded`,
      };
    }

    const checked = validateQuantity(rawQty, {
      label,
      allowedUnits: BP_GOAL_UNITS,
      allowedComparators: strict ? new Set(["<"]) : GOAL_ALLOWED_COMPARATORS,
      unitFamilies: BP_PRESSURE_UNIT_FAMILIES,
    });
    if (!checked.ok) {
      return {
        errorReason: `${checked.reason} (bp-smbp Goal encodes upper-bound '<' mmHg targets only); excluded`,
      };
    }
    if (strict && isRecord(rawQty) && rawQty.comparator !== "<") {
      return {
        errorReason: `${label} requires explicit comparator '<' in closed SHC2 BP-SMBP profile`,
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

function validateRawBpPressures(
  res: FhirResource,
  strict?: boolean,
): {
  systolicMmHg?: number;
  diastolicMmHg?: number;
  error?: string;
} {
  const sysComp = findComponent(res, BP_SYSTOLIC_CODES);
  const diaComp = findComponent(res, BP_DIASTOLIC_CODES);
  const sysRes = extractBpPressureMmHg(sysComp?.valueQuantity, "Systolic BP component", strict);
  if (sysRes.mmHg === undefined) {
    return { error: sysRes.error ?? "Blood pressure observation missing valid systolic value" };
  }
  const diaRes = extractBpPressureMmHg(diaComp?.valueQuantity, "Diastolic BP component", strict);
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

function divRound(num: number, den: number): number {
  if (den <= 0) return 0;
  return Math.floor((num + Math.floor(den / 2)) / den);
}

interface BpCategoryInfo {
  code: string;
  display: string;
  interpCode: "N" | "A" | "H" | "HH";
  interpDisplay: string;
}

function classifyAccAha2017(avgSys: number, avgDia: number): BpCategoryInfo {
  if (avgSys >= 180 || avgDia >= 120) {
    return {
      code: "hypertensive-crisis",
      display: "Hypertensive Crisis",
      interpCode: "HH",
      interpDisplay: "Critical high",
    };
  }
  if (avgSys >= 140 || avgDia >= 90) {
    return {
      code: "stage-2-hypertension",
      display: "Stage 2 Hypertension",
      interpCode: "H",
      interpDisplay: "High",
    };
  }
  if (avgSys >= 130 || avgDia >= 80) {
    return {
      code: "stage-1-hypertension",
      display: "Stage 1 Hypertension",
      interpCode: "H",
      interpDisplay: "High",
    };
  }
  if (avgSys >= 120) {
    return {
      code: "elevated",
      display: "Elevated",
      interpCode: "A",
      interpDisplay: "Abnormal",
    };
  }
  return {
    code: "normal",
    display: "Normal",
    interpCode: "N",
    interpDisplay: "Normal",
  };
}

interface ExtractedAverageBp {
  startTs?: ParsedFhirTimestamp;
  endTs?: ParsedFhirTimestamp;
  numMeasurements?: number;
  avgSys?: number;
  avgDia?: number;
  avgHr?: number;
  error?: string;
}

function extractNumberOfMeasurements(res: FhirResource): number | undefined {
  if (!Array.isArray(res.extension)) return undefined;
  for (const ext of res.extension) {
    if (
      isRecord(ext) &&
      ext.url === CARDX_NUM_MEAS_EXT_URL &&
      typeof ext.valueInteger === "number" &&
      Number.isInteger(ext.valueInteger)
    ) {
      return ext.valueInteger;
    }
  }
  return undefined;
}

function extractAverageBpMetrics(res: FhirResource, strict?: boolean): ExtractedAverageBp {
  let startTs: ParsedFhirTimestamp | undefined;
  let endTs: ParsedFhirTimestamp | undefined;
  if (isRecord(res.effectivePeriod)) {
    if (typeof res.effectivePeriod.start === "string") {
      startTs = parseFhirTimestamp(res.effectivePeriod.start);
    }
    if (typeof res.effectivePeriod.end === "string") {
      endTs = parseFhirTimestamp(res.effectivePeriod.end);
    }
  }
  const numMeasurements = extractNumberOfMeasurements(res);

  const sysComp = findComponent(res, BP_AVG_SYSTOLIC_CODES);
  const diaComp = findComponent(res, BP_AVG_DIASTOLIC_CODES);
  const sysRes = sysComp
    ? extractBpPressureMmHg(sysComp.valueQuantity, "Average systolic BP component", strict)
    : { error: "AverageSMBP missing systolic component (8480-6 / 96608-5)" };
  const diaRes = diaComp
    ? extractBpPressureMmHg(diaComp.valueQuantity, "Average diastolic BP component", strict)
    : { error: "AverageSMBP missing diastolic component (8462-4 / 96609-3)" };

  let avgHr: number | undefined;
  const hrComp = findComponent(res, HR_CODES);
  if (hrComp && hrComp.valueQuantity !== undefined) {
    const hrRes = extractHeartRateBpm(hrComp.valueQuantity, "Average heart rate component");
    if (hrRes.bpm !== undefined) {
      avgHr = hrRes.bpm;
    }
  }

  let error: string | undefined;
  if (sysRes.mmHg === undefined) {
    error = sysRes.error;
  } else if (diaRes.mmHg === undefined) {
    error = diaRes.error;
  } else if (
    sysRes.mmHg < 50 ||
    sysRes.mmHg > 300 ||
    diaRes.mmHg < 30 ||
    diaRes.mmHg > 200 ||
    diaRes.mmHg >= sysRes.mmHg
  ) {
    error = `Average BP ${sysRes.mmHg}/${diaRes.mmHg} mmHg outside bp-smbp bounds (sys 50..300, dia 30..200, dia < sys)`;
  }

  return {
    startTs,
    endTs,
    numMeasurements,
    avgSys: sysRes.mmHg,
    avgDia: diaRes.mmHg,
    avgHr,
    error,
  };
}

function isValidPrimaryAverageBp(res: FhirResource): boolean {
  if (!hasCoding(res.code, ["96607-7"])) return false;
  if (hasCodecProvenanceTag(res, "codec-derived")) return false;
  const m = extractAverageBpMetrics(res);
  if (m.error || m.avgSys === undefined || m.avgDia === undefined) return false;
  if (!m.startTs || !m.endTs) return false;
  if (Math.floor(m.startTs.utcSeconds / 60) > Math.floor(m.endTs.utcSeconds / 60)) return false;
  if (
    m.numMeasurements === undefined ||
    m.numMeasurements < 1 ||
    m.numMeasurements > MAX_SUMMARY_MEASUREMENTS
  ) {
    return false;
  }
  return true;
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
  let primaryAvgSummaries = 0;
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
      } else if (isDerivedBpSummary(e.resource, refMap)) {
        derivedBp++;
        if (
          e.resource.status === "final" &&
          isResourceSubjectValid(e.resource, refMap, scope) &&
          isValidPrimaryAverageBp(e.resource)
        ) {
          primaryAvgSummaries++;
        }
      } else if (!isStandaloneHrObs(e.resource, refMap)) {
        otherClinical++;
      }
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

  if (bpReadings === 0) {
    if (primaryAvgSummaries === 0) return 0;
    if (hasIpsComp) return 15;
    if (declaresClosedBpProfile(bundle) && otherClinical === 0) return 100;
    if (otherClinical === 0) return 92;
    return 70;
  }
  if (hasIpsComp) return 15;
  if (declaresClosedBpProfile(bundle) && otherClinical === 0) return 100;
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

const STRICT_ALLOWED_FIELDS: Record<string, ReadonlySet<string>> = {
  Patient: new Set(["resourceType", "id", "meta", "identifier", "name", "gender", "birthDate"]),
  Device: new Set([
    "resourceType",
    "id",
    "meta",
    "udiCarrier",
    "manufacturer",
    "serialNumber",
    "deviceName",
    "modelNumber",
    "type",
  ]),
  Goal: new Set(["resourceType", "id", "meta", "lifecycleStatus", "description", "subject", "target"]),
};

const STRICT_READING_FIELDS = new Set([
  "resourceType",
  "id",
  "meta",
  "status",
  "category",
  "code",
  "subject",
  "effectiveDateTime",
  "issued",
  "performer",
  "note",
  "bodySite",
  "device",
  "component",
]);

const STRICT_AVERAGE_FIELDS = new Set([
  "resourceType",
  "id",
  "meta",
  "extension",
  "status",
  "category",
  "code",
  "subject",
  "effectivePeriod",
  "issued",
  "performer",
  "interpretation",
  "note",
  "device",
  "derivedFrom",
  "component",
]);

const STRICT_CATEGORY_FIELDS = new Set([
  "resourceType",
  "id",
  "meta",
  "status",
  "category",
  "code",
  "subject",
  "effectivePeriod",
  "performer",
  "valueCodeableConcept",
  "interpretation",
  "derivedFrom",
]);

const STRICT_HR_FIELDS = new Set([
  "resourceType",
  "id",
  "meta",
  "status",
  "category",
  "code",
  "subject",
  "effectiveDateTime",
  "issued",
  "performer",
  "valueQuantity",
  "device",
]);

function isAllowedNumberOfMeasurementsExt(val: unknown): boolean {
  if (!Array.isArray(val) || val.length === 0) return false;
  return val.every(
    (item) =>
      isRecord(item) &&
      item.url === CARDX_NUM_MEAS_EXT_URL &&
      typeof item.valueInteger === "number" &&
      Number.isInteger(item.valueInteger) &&
      Object.keys(item).every((k) => k === "url" || k === "valueInteger"),
  );
}

function auditStrictClosedProfile(
  bundle: FhirResource,
  refMap: BundleRefMap,
  clinicalUnmapped: FromBundleUnmappedItem[],
  summaryOnlyMode: boolean,
): void {
  if (bundle.type !== "collection") {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "type",
      reason: `Bundle.type is "${String(bundle.type ?? "missing")}" (expected "collection" in closed SHC2 BP-SMBP profile)`,
    });
  }

  const allowedBundleKeys = new Set([
    "resourceType",
    "id",
    "meta",
    "identifier",
    "type",
    "timestamp",
    "entry",
  ]);
  for (const k of Object.keys(bundle)) {
    if (!allowedBundleKeys.has(k)) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: k,
        reason: `Unsupported Bundle.${k} field in closed SHC2 BP-SMBP profile`,
      });
    }
  }
  if (isRecord(bundle.meta)) {
    for (const mk of Object.keys(bundle.meta)) {
      if (mk !== "profile") {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: `meta.${mk}`,
          reason: `Unsupported Bundle.meta.${mk} field in closed SHC2 BP-SMBP profile`,
        });
      }
    }
  }
  if (bundle.timestamp !== undefined && !isValidFhirInstant(bundle.timestamp)) {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "timestamp",
      reason: "Bundle.timestamp is not a valid FHIR R4 instant in closed SHC2 BP-SMBP profile",
    });
  }

  // Entry-level envelope & unique fullUrl checks
  const seenFullUrls = new Set<string>();
  const rawEntries = Array.isArray(bundle.entry) ? bundle.entry : [];
  for (let i = 0; i < rawEntries.length; i++) {
    const ent = rawEntries[i];
    if (!isRecord(ent)) continue;
    for (const ek of Object.keys(ent)) {
      if (ek !== "fullUrl" && ek !== "resource") {
        clinicalUnmapped.push({
          entryIndex: i,
          resourceType: "Bundle",
          path: `entry[${i}].${ek}`,
          reason: `Unsupported Bundle.entry.${ek} field in closed SHC2 BP-SMBP profile`,
        });
      }
    }
    if (typeof ent.fullUrl !== "string" || !ent.fullUrl.trim()) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: "Bundle.entry.fullUrl is required in closed SHC2 BP-SMBP profile",
      });
    } else if (seenFullUrls.has(ent.fullUrl)) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: `Duplicate Bundle.entry.fullUrl "${ent.fullUrl}" in closed SHC2 BP-SMBP profile`,
      });
    } else {
      seenFullUrls.add(ent.fullUrl);
    }
  }

  const walkNode = (
    node: unknown,
    entryIndex: number,
    resourceType: string,
    path: string,
    isAverageObs: boolean,
  ): void => {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walkNode(node[i], entryIndex, resourceType, `${path}[${i}]`, isAverageObs);
      }
      return;
    }
    if (!isRecord(node)) return;

    // Check internal Reference resolution (no dangling references)
    if (typeof node.reference === "string" && node.reference.trim()) {
      const resolved = refMap.resolve(node);
      if (!resolved || resolved.entryIndex < 0) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: path || "reference",
          reason: `Unresolved reference "${node.reference}" in closed SHC2 BP-SMBP profile`,
        });
      }
    }

    for (const [k, v] of Object.entries(node)) {
      const childPath = path ? `${path}.${k}` : k;
      if (k === "modifierExtension") {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `modifierExtension at ${resourceType}.${childPath} is forbidden in closed SHC2 BP-SMBP profile`,
        });
        continue;
      }
      if (k === "extension") {
        const isAllowedNumMeas =
          isAverageObs && childPath === "extension" && isAllowedNumberOfMeasurementsExt(v);
        if (!isAllowedNumMeas) {
          clinicalUnmapped.push({
            entryIndex,
            resourceType,
            path: childPath,
            reason: `Unsupported extension at ${resourceType}.${childPath} in closed SHC2 BP-SMBP profile`,
          });
        }
        continue;
      }
      if (k.startsWith("_")) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `Unsupported primitive extension at ${resourceType}.${childPath} in closed SHC2 BP-SMBP profile`,
        });
        continue;
      }
      walkNode(v, entryIndex, resourceType, childPath, isAverageObs);
    }
  };

  for (const e of refMap.entries) {
    const res = e.resource;
    if (Array.isArray(res.contained) && res.contained.length > 0) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "contained",
        reason: "Contained resources are forbidden in closed SHC2 BP-SMBP profile",
      });
    }

    const isAvg = e.resourceType === "Observation" && hasCoding(res.code, ["96607-7"]);
    const isCat =
      e.resourceType === "Observation" &&
      hasCoding(res.code, ["acc-aha-2017-bp-category", "bp-category"]);
    const isReading = isRawBpReading(res, refMap);
    const isHr = isStandaloneHrObs(res, refMap);
    const isDerived = isCat || (isAvg && !summaryOnlyMode);

    let allowedFields = STRICT_ALLOWED_FIELDS[e.resourceType];
    if (e.resourceType === "Observation") {
      if (isReading) allowedFields = STRICT_READING_FIELDS;
      else if (isAvg) allowedFields = STRICT_AVERAGE_FIELDS;
      else if (isCat) allowedFields = STRICT_CATEGORY_FIELDS;
      else if (isHr) allowedFields = STRICT_HR_FIELDS;
    }

    if (summaryOnlyMode && isAvg) {
      if (res.note !== undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "note",
          reason: "Summary-only AverageSMBP Observation.note is not supported in closed SHC2 BP-SMBP summary-only mode",
        });
      }
      if (res.derivedFrom !== undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "derivedFrom",
          reason: "Summary-only AverageSMBP Observation.derivedFrom is not supported in closed SHC2 BP-SMBP summary-only mode",
        });
      }
    }

    if (allowedFields) {
      for (const k of Object.keys(res)) {
        if (!allowedFields.has(k) && k !== "contained") {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: k,
            reason: `Unsupported field ${e.resourceType}.${k} in closed SHC2 BP-SMBP profile`,
          });
        }
      }
    }

    if (isRecord(res.meta)) {
      for (const mk of Object.keys(res.meta)) {
        if (mk !== "profile" && !(isDerived && mk === "tag")) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: `meta.${mk}`,
            reason: `Unsupported meta.${mk} field in closed SHC2 BP-SMBP profile`,
          });
        }
      }
    }

    if (e.resourceType === "Patient") {
      if (Array.isArray(res.name) && res.name.length > 1) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Patient",
          path: "name",
          reason: "Patient.name exceeds max 1 entry in closed SHC2 BP-SMBP profile",
        });
      }
      if (Array.isArray(res.identifier) && res.identifier.length > 1) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Patient",
          path: "identifier",
          reason: "Patient.identifier exceeds max 1 entry in closed SHC2 BP-SMBP profile",
        });
      }
    }

    walkNode(res, e.entryIndex, e.resourceType, "", isAvg);
  }
}

export function fromBundle(
  bundle: unknown,
  opts?: BpFromBundleOptions,
): FromBundleResult<Shc2BpSmbpCardContents> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  const strict = opts?.strict === true || (opts?.strict !== false && declaresClosedBpProfile(bundle));
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) {
    throw new Error(scope.reason);
  }
  checkSafetyExtensions(bundle, { codecName: "bp-smbp" });

  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const mappedEntries = new Set<number>();
  const skippedEntries = new Set<number>();
  const derivedEntries = new Set<number>();

  // 0. Optional Bundle.identifier and Bundle.timestamp
  const identifier = extractIdentifier(bundle.identifier);
  const timestamp = isValidFhirInstant(bundle.timestamp) ? bundle.timestamp : undefined;

  // 1. Patient (optional demographics; always emitted as closed Patient at resource:0)
  let patient: ExtractedPatient | undefined;
  const patEntry = scope.primaryPatient;
  if (patEntry) {
    const pRes = patEntry.resource;
    mappedEntries.add(patEntry.entryIndex);
    checkResourceNarrative(pRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(pRes, patEntry.entryIndex, structuralIgnored);
    checkPatientSafetyFields(pRes, patEntry.entryIndex, "bp-smbp", clinicalUnmapped);

    const hn = extractHumanName(pRes.name, { maxNameBytes: 64, maxGiven: 4, stripControlChars: true });
    const nameObj: HumanName | undefined =
      hn.family || (hn.given && hn.given.length > 0)
        ? {
            ...(hn.family ? { family: hn.family } : {}),
            ...(hn.given && hn.given.length > 0 ? { given: hn.given } : {}),
          }
        : undefined;
    const birthDate = extractIsoDate(pRes.birthDate, 1900, 2099);
    const gender =
      typeof pRes.gender === "string" && VALID_GENDERS.has(pRes.gender as AdministrativeGender)
        ? (pRes.gender as AdministrativeGender)
        : undefined;
    let patIdent: Identifier | undefined;
    if (Array.isArray(pRes.identifier)) {
      for (const rawId of pRes.identifier) {
        patIdent = extractIdentifier(rawId);
        if (patIdent) break;
      }
    }

    if (nameObj || birthDate || gender || patIdent) {
      patient = {
        ...(nameObj ? { name: [nameObj] } : {}),
        ...(birthDate ? { birthDate } : {}),
        ...(gender ? { gender } : {}),
        ...(patIdent ? { identifier: [patIdent] } : {}),
      };
    }
  }

  // 2. Scan Observations: separate BP summary observations, raw BP readings, standalone HR observations
  const rawReadings: ExtractedReading[] = [];
  const summaryObsEntries: IndexedBundleEntry[] = [];
  const hrObsByMinute = new Map<number, { bpm: number; entry: IndexedBundleEntry }[]>();

  for (const e of refMap.entries) {
    if (e.resourceType !== "Observation") continue;
    const res = e.resource;

    if (isDerivedBpSummary(res, refMap)) {
      summaryObsEntries.push(e);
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

    const bpVals = validateRawBpPressures(res, strict);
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

  // 3. Target BP Goal (optional; shared by readings mode and summary-only mode)
  let targetBp: BpTarget | undefined;
  for (const e of refMap.entries) {
    if (e.resourceType !== "Goal") continue;
    const subjectOk = checkResourceSubject(e.resource, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statusOk = checkExactStatus(e.resource, e.entryIndex, "lifecycleStatus", "active", "bp-smbp", clinicalUnmapped);
    if (!subjectOk || !statusOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }
    const extracted = extractGoalTarget(e.resource, strict);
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

  const toFhirTs = (minuteTs: string): string =>
    minuteTs.length === 22 ? `${minuteTs.slice(0, 16)}:00${minuteTs.slice(16)}` : minuteTs;

  // Summary-only wire mode: 0 raw readings -> project primary CardX AverageSMBP (LOINC 96607-7)
  if (rawReadings.length === 0) {
    interface ExtractedPrimaryAvg {
      entry: IndexedBundleEntry;
      startTs: ParsedFhirTimestamp;
      endTs: ParsedFhirTimestamp;
      numMeasurements: number;
      avgSys: number;
      avgDia: number;
      avgHr?: number;
      deviceEntryIndex?: number;
    }

    let primaryAvg: ExtractedPrimaryAvg | undefined;
    const categoryEntries: IndexedBundleEntry[] = [];

    for (const e of summaryObsEntries) {
      const res = e.resource;
      if (hasCoding(res.code, ["acc-aha-2017-bp-category", "bp-category"])) {
        categoryEntries.push(e);
        continue;
      }
      if (!hasCoding(res.code, ["96607-7"])) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Standalone BP summary observation without LOINC 96607-7 panel cannot be encoded in bp-smbp summary-only mode",
          summary: summarizeResource(res),
        });
        continue;
      }
      if (hasCodecProvenanceTag(res, "codec-derived")) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "meta.tag",
          reason: "Summary-only AverageSMBP Observation must not be tagged codec-derived when no primary BP readings are present",
          summary: summarizeResource(res),
        });
        continue;
      }
      const subjectOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
      const statusOk = checkExactStatus(res, e.entryIndex, "status", "final", "bp-smbp", clinicalUnmapped);
      if (!subjectOk || !statusOk) {
        skippedEntries.add(e.entryIndex);
        continue;
      }
      const m = extractAverageBpMetrics(res, strict);
      if (m.error || m.avgSys === undefined || m.avgDia === undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "component",
          reason: `${m.error ?? "Invalid AverageSMBP component values"}; skipped`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (!m.startTs || !m.endTs) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "effectivePeriod",
          reason: "AverageSMBP Observation missing valid effectivePeriod.start and effectivePeriod.end; skipped",
          summary: summarizeResource(res),
        });
        continue;
      }
      if (Math.floor(m.startTs.utcSeconds / 60) > Math.floor(m.endTs.utcSeconds / 60)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "effectivePeriod",
          reason: "AverageSMBP effectivePeriod.start is after effectivePeriod.end; skipped",
          summary: summarizeResource(res),
        });
        continue;
      }
      if (
        m.numMeasurements === undefined ||
        m.numMeasurements < 1 ||
        m.numMeasurements > MAX_SUMMARY_MEASUREMENTS
      ) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "extension",
          reason: `AverageSMBP missing valid CardX NumberOfMeasurementsExt (1..${MAX_SUMMARY_MEASUREMENTS}); skipped`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (primaryAvg) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Additional AverageSMBP Observation ignored (bp-smbp summary-only mode carries one primary AverageSMBP)",
          summary: summarizeResource(res),
        });
        continue;
      }
      const { deviceEntryIndex } = extractDeviceRef(res, refMap);
      primaryAvg = {
        entry: e,
        startTs: m.startTs,
        endTs: m.endTs,
        numMeasurements: m.numMeasurements,
        avgSys: m.avgSys,
        avgDia: m.avgDia,
        avgHr: m.avgHr,
        deviceEntryIndex,
      };
    }

    if (!primaryAvg) {
      throw new Error(
        "Bundle contains no valid finalized blood pressure readings or AverageSMBP summary for bp-smbp",
      );
    }

    mappedEntries.add(primaryAvg.entry.entryIndex);
    checkResourceNarrative(primaryAvg.entry.resource, primaryAvg.entry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(primaryAvg.entry.resource, primaryAvg.entry.entryIndex, structuralIgnored);

    if (Array.isArray(primaryAvg.entry.resource.note) && primaryAvg.entry.resource.note.length > 0) {
      clinicalUnmapped.push({
        entryIndex: primaryAvg.entry.entryIndex,
        resourceType: "Observation",
        path: "note",
        reason: "Summary-only AverageSMBP Observation.note is not carried by bp-smbp compact wire format",
      });
    }

    // Offset & sub-minute truncation audit for effectivePeriod.start/end
    const offsetSummary = analyzeTimestampOffsets([primaryAvg.startTs, primaryAvg.endTs]);
    const offsetMinutes = offsetSummary.dominantOffsetMinutes;
    if (offsetSummary.hasMixedNaiveAndExplicit) {
      clinicalUnmapped.push({
        entryIndex: primaryAvg.entry.entryIndex,
        resourceType: "Observation",
        path: "effectivePeriod",
        reason: "AverageSMBP effectivePeriod mixes naive and explicit-offset timestamps",
      });
    } else if (offsetSummary.explicitCount === 0 && offsetSummary.naiveCount > 0) {
      clinicalUnmapped.push({
        entryIndex: primaryAvg.entry.entryIndex,
        resourceType: "Observation",
        path: "effectivePeriod",
        reason: "AverageSMBP effectivePeriod timestamps lacked explicit UTC offsets; emitted with +00:00",
      });
    } else if (
      primaryAvg.startTs.hasExplicitOffset &&
      primaryAvg.endTs.hasExplicitOffset &&
      primaryAvg.startTs.offsetMinutes !== primaryAvg.endTs.offsetMinutes
    ) {
      if (strict) {
        clinicalUnmapped.push({
          entryIndex: primaryAvg.entry.entryIndex,
          resourceType: "Observation",
          path: "effectivePeriod",
          reason: "AverageSMBP effectivePeriod.start and end have differing UTC offsets in closed profile",
        });
      } else {
        structuralIgnored.push({
          entryIndex: primaryAvg.entry.entryIndex,
          resourceType: "Observation",
          path: "effectivePeriod",
          reason: `Normalized differing effectivePeriod UTC offsets to ${formatUtcOffset(offsetMinutes)}`,
        });
      }
    }

    for (const [label, ts] of [
      ["effectivePeriod.start", primaryAvg.startTs],
      ["effectivePeriod.end", primaryAvg.endTs],
    ] as const) {
      if (ts.hasSeconds && ts.second !== 0) {
        const ss = String(ts.second).padStart(2, "0");
        if (strict) {
          clinicalUnmapped.push({
            entryIndex: primaryAvg.entry.entryIndex,
            resourceType: "Observation",
            path: label,
            reason: `Sub-minute seconds (:${ss}) are not permitted in closed SHC2 BP-SMBP profile`,
          });
        } else {
          structuralIgnored.push({
            entryIndex: primaryAvg.entry.entryIndex,
            resourceType: "Observation",
            path: label,
            reason: `Sub-minute seconds (:${ss}) truncated to minute precision (:00) by bp-smbp`,
          });
        }
      }
    }

    const startMinFmt = formatLocalTimestamp(
      Math.floor(primaryAvg.startTs.utcSeconds / 60) * 60,
      offsetMinutes,
      "minute",
    );
    const endMinFmt = formatLocalTimestamp(
      Math.floor(primaryAvg.endTs.utcSeconds / 60) * 60,
      offsetMinutes,
      "minute",
    );
    if (!startMinFmt || !endMinFmt) {
      throw new Error("AverageSMBP effectivePeriod falls outside bp-smbp range (1970..2099)");
    }

    const catInfo = classifyAccAha2017(primaryAvg.avgSys, primaryAvg.avgDia);

    // Verify any upstream bp-category Observation against the summary's ACC/AHA 2017 category
    for (const ce of categoryEntries) {
      checkResourceNarrative(ce.resource, ce.entryIndex, clinicalUnmapped, structuralIgnored);
      if (hasCoding(ce.resource.valueCodeableConcept, [catInfo.code])) {
        derivedEntries.add(ce.entryIndex);
        structuralIgnored.push({
          entryIndex: ce.entryIndex,
          resourceType: "Observation",
          reason: "Derived BP category observation verified against primary AverageSMBP and re-synthesized by bp-smbp codec",
        });
      } else {
        clinicalUnmapped.push({
          entryIndex: ce.entryIndex,
          resourceType: "Observation",
          path: "valueCodeableConcept",
          reason: `Upstream BP category (${codeableConceptLabel(ce.resource.valueCodeableConcept) ?? "unknown"}) disagrees with computed ACC/AHA 2017 category "${catInfo.display}"`,
          summary: summarizeResource(ce.resource),
        });
      }
    }

    // Optional Device
    let device: ExtractedDevice | undefined;
    const devEntry =
      (primaryAvg.deviceEntryIndex !== undefined
        ? refMap.entries.find((e) => e.resourceType === "Device" && e.entryIndex === primaryAvg.deviceEntryIndex)
        : undefined) ?? refMap.entries.find((e) => e.resourceType === "Device");
    if (devEntry) {
      const extracted = extractDevice(devEntry.resource);
      if (extracted) {
        device = extracted;
        mappedEntries.add(devEntry.entryIndex);
        checkResourceNarrative(devEntry.resource, devEntry.entryIndex, clinicalUnmapped, structuralIgnored);
        recordStructuralMeta(devEntry.resource, devEntry.entryIndex, structuralIgnored);
      }
    }

    // Sweep remaining unmapped entries (including any unpaired standalone HR)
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
        reason: `Resource type ${e.resourceType} is not supported in bp-smbp summary-only mode`,
        summary: summarizeResource(e.resource),
      });
    }

    if (strict) {
      auditStrictClosedProfile(bundle, refMap, clinicalUnmapped, true);
      if (
        clinicalUnmapped.length > 0 ||
        skippedEntries.size > 0 ||
        mappedEntries.size + derivedEntries.size < sourceEntries
      ) {
        const preview = clinicalUnmapped
          .slice(0, 5)
          .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
          .join("; ");
        const count = clinicalUnmapped.length;
        const reason =
          preview ||
          `${sourceEntries - mappedEntries.size - derivedEntries.size} of ${sourceEntries} Bundle entries could not be mapped`;
        throw new FromBundleStrictError(
          `Strict SHC2 BP-SMBP projection refused (${count} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${reason}`,
          clinicalUnmapped,
          sourceEntries,
          mappedEntries.size,
        );
      }
    }

    const entries: Shc2BpSmbpBundleEntry[] = [];
    let nextIdx = 0;
    const patRes: Shc2BpSmbpPatient = {
      resourceType: "Patient",
      id: "0",
      meta: { profile: [SHC2_BP_SMBP_PATIENT_PROFILE] },
      ...(patient?.identifier ? { identifier: patient.identifier } : {}),
      ...(patient?.name ? { name: patient.name } : {}),
      ...(patient?.gender ? { gender: patient.gender } : {}),
      ...(patient?.birthDate ? { birthDate: patient.birthDate } : {}),
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: patRes });

    if (device) {
      const devRes: Shc2BpSmbpDevice = {
        resourceType: "Device",
        id: "1",
        meta: { profile: [SHC2_BP_SMBP_DEVICE_PROFILE] },
        ...(device.udiCarrier ? { udiCarrier: device.udiCarrier } : {}),
        ...(device.manufacturer ? { manufacturer: device.manufacturer } : {}),
        ...(device.serialNumber ? { serialNumber: device.serialNumber } : {}),
        deviceName: [{ name: device.deviceName[0]!.name, type: "user-friendly-name" }],
        ...(device.modelNumber ? { modelNumber: device.modelNumber } : {}),
        type: {
          coding: [
            {
              system: "urn:iso:std:iso:11073:10101",
              code: "528391",
              display: "MDC_DEV_SPEC_PROFILE_BP",
            },
          ],
          text: "Blood pressure monitor",
        },
      };
      entries.push({ fullUrl: `resource:${nextIdx++}`, resource: devRes });
    }

    if (targetBp) {
      const goalRes: Shc2BpSmbpGoal = {
        resourceType: "Goal",
        id: "bp-target",
        meta: { profile: [SHC2_BP_SMBP_GOAL_PROFILE] },
        lifecycleStatus: "active",
        description: { text: "Target home blood pressure" },
        subject: { reference: "resource:0" },
        target: [
          {
            measure: {
              coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }],
            },
            detailQuantity: {
              value: targetBp.systolicMmHg,
              comparator: "<",
              unit: "mmHg",
              system: "http://unitsofmeasure.org",
              code: "mm[Hg]",
            },
          },
          {
            measure: {
              coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }],
            },
            detailQuantity: {
              value: targetBp.diastolicMmHg,
              comparator: "<",
              unit: "mmHg",
              system: "http://unitsofmeasure.org",
              code: "mm[Hg]",
            },
          },
        ],
      };
      entries.push({ fullUrl: `resource:${nextIdx++}`, resource: goalRes });
    }

    const avgComponents: Shc2BpSmbpQuantityComponent[] = [
      {
        code: {
          coding: [
            { system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" },
            { system: "http://loinc.org", code: "96608-5", display: "Systolic blood pressure mean" },
          ],
        },
        valueQuantity: {
          value: primaryAvg.avgSys,
          unit: "mmHg",
          system: "http://unitsofmeasure.org",
          code: "mm[Hg]",
        },
      },
      {
        code: {
          coding: [
            { system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" },
            { system: "http://loinc.org", code: "96609-3", display: "Diastolic blood pressure mean" },
          ],
        },
        valueQuantity: {
          value: primaryAvg.avgDia,
          unit: "mmHg",
          system: "http://unitsofmeasure.org",
          code: "mm[Hg]",
        },
      },
    ];
    if (primaryAvg.avgHr !== undefined) {
      avgComponents.push({
        code: { coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }] },
        valueQuantity: {
          value: primaryAvg.avgHr,
          unit: "/min",
          system: "http://unitsofmeasure.org",
          code: "/min",
        },
      });
    }

    const startFhirTs = toFhirTs(startMinFmt);
    const endFhirTs = toFhirTs(endMinFmt);
    const avgRes: Shc2BpSmbpAverage = {
      resourceType: "Observation",
      id: "bp-average-overall",
      meta: { profile: [SHC2_BP_SMBP_AVERAGE_PROFILE] },
      extension: [
        {
          url: CARDX_NUM_MEAS_EXT_URL,
          valueInteger: primaryAvg.numMeasurements,
        },
      ],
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
            code: "96607-7",
            display: "Blood pressure panel mean systolic and mean diastolic",
          },
        ],
        text: "Overall Average Blood Pressure",
      },
      subject: { reference: "resource:0" },
      effectivePeriod: { start: startFhirTs, end: endFhirTs },
      issued: endFhirTs,
      performer: [{ reference: "resource:0" }],
      interpretation: [
        {
          coding: [
            {
              system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation",
              code: catInfo.interpCode,
              display: catInfo.interpDisplay,
            },
          ],
          text: catInfo.display,
        },
      ],
      ...(device ? { device: { reference: "resource:1" } } : {}),
      component: avgComponents,
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: avgRes });

    const closedBundle: Shc2BpSmbpBundle = {
      resourceType: "Bundle",
      meta: { profile: [SHC2_BP_SMBP_BUNDLE_PROFILE] },
      ...(identifier ? { identifier } : {}),
      type: "collection",
      ...(timestamp ? { timestamp } : {}),
      entry: entries,
    };
    return {
      codecName: "bp-smbp",
      igLabel: "HL7 FHIR R4 Home / Self-Measured Blood Pressure (CardX HTN 1.0.0)",
      model: { bundle: closedBundle },
      clinicalUnmapped,
      structuralIgnored,
      sourceEntries,
      mappedEntries: mappedEntries.size,
    };
  }

  // 4. Attach matching-timestamp standalone HR Observations to BP readings lacking an HR component
  for (const r of rawReadings) {
    if (r.heartRateBpm !== undefined) continue;
    const matches = hrObsByMinute.get(r.minuteUtc);
    if (matches && matches.length > 0) {
      const match = matches.shift()!;
      r.heartRateBpm = match.bpm;
      r.pairedHrEntry = match.entry;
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

    if (r.parsedTs.hasSeconds && r.parsedTs.second !== 0) {
      const ss = String(r.parsedTs.second).padStart(2, "0");
      if (strict) {
        clinicalUnmapped.push({
          entryIndex: r.entryIndex,
          resourceType: "Observation",
          path: r.tsPath,
          reason: `Sub-minute seconds (:${ss}) are not permitted in closed SHC2 BP-SMBP profile`,
        });
      } else {
        structuralIgnored.push({
          entryIndex: r.entryIndex,
          resourceType: "Observation",
          path: r.tsPath,
          reason: `Sub-minute seconds (:${ss}) truncated to minute precision (:00) by bp-smbp`,
        });
      }
    }

    if (r.pairedHrEntry) {
      mappedEntries.add(r.pairedHrEntry.entryIndex);
      checkResourceNarrative(r.pairedHrEntry.resource, r.pairedHrEntry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(r.pairedHrEntry.resource, r.pairedHrEntry.entryIndex, structuralIgnored);
      const { parsed: hrTs, path: hrTsPath } = extractObservationTimestamp(r.pairedHrEntry.resource);
      if (hrTs && hrTs.hasSeconds && hrTs.second !== 0) {
        const ss = String(hrTs.second).padStart(2, "0");
        if (strict) {
          clinicalUnmapped.push({
            entryIndex: r.pairedHrEntry.entryIndex,
            resourceType: "Observation",
            path: hrTsPath,
            reason: `Sub-minute seconds (:${ss}) are not permitted in closed SHC2 BP-SMBP profile`,
          });
        } else {
          structuralIgnored.push({
            entryIndex: r.pairedHrEntry.entryIndex,
            resourceType: "Observation",
            path: hrTsPath,
            reason: `Sub-minute seconds (:${ss}) truncated to minute precision (:00) by bp-smbp`,
          });
        }
      }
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
  let device: ExtractedDevice | undefined;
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

  // 6b. Verify upstream derived BP summary Observations against deterministic readings-mode math
  if (summaryObsEntries.length > 0) {
    interface ComputedWindow {
      count: number;
      firstMinUtc: number;
      lastMinUtc: number;
      avgSys: number;
      avgDia: number;
      avgHr?: number;
    }

    const computeWindow = (items: typeof kept): ComputedWindow => {
      const n = items.length;
      let sumSys = 0;
      let sumDia = 0;
      let sumHr = 0;
      let hrCount = 0;
      for (const it of items) {
        sumSys += it.systolicMmHg;
        sumDia += it.diastolicMmHg;
        if (it.heartRateBpm !== undefined) {
          sumHr += it.heartRateBpm;
          hrCount++;
        }
      }
      return {
        count: n,
        firstMinUtc: items[0]!.minuteUtc,
        lastMinUtc: items[n - 1]!.minuteUtc,
        avgSys: divRound(sumSys, n),
        avgDia: divRound(sumDia, n),
        avgHr: hrCount > 0 ? divRound(sumHr, hrCount) : undefined,
      };
    };

    const localDay = (minuteUtc: number): number => Math.floor((minuteUtc + offsetMinutes) / 1440);
    const localTod = (minuteUtc: number): number => {
      const m = (minuteUtc + offsetMinutes) % 1440;
      return m < 0 ? m + 1440 : m;
    };

    const firstDay = localDay(kept[0]!.minuteUtc);
    const lastDay = localDay(kept[kept.length - 1]!.minuteUtc);
    const spanDays = lastDay - firstDay + 1;
    const cutoff7dDay = lastDay - 6;

    const overallWin = computeWindow(kept);
    const recentItems = spanDays >= 2 ? kept.filter((r) => localDay(r.minuteUtc) >= cutoff7dDay) : [];
    const recent7dWin = recentItems.length > 0 ? computeWindow(recentItems) : undefined;
    const amItems = kept.filter((r) => {
      const tod = localTod(r.minuteUtc);
      return tod >= 240 && tod < 720;
    });
    const amWin = amItems.length > 0 ? computeWindow(amItems) : undefined;
    const pmItems = kept.filter((r) => localTod(r.minuteUtc) >= 720);
    const pmWin = pmItems.length > 0 ? computeWindow(pmItems) : undefined;
    const overallCat = classifyAccAha2017(overallWin.avgSys, overallWin.avgDia);

    for (const se of summaryObsEntries) {
      const sRes = se.resource;
      checkResourceNarrative(sRes, se.entryIndex, clinicalUnmapped, structuralIgnored);

      if (hasCoding(sRes.code, ["acc-aha-2017-bp-category", "bp-category"])) {
        if (hasCoding(sRes.valueCodeableConcept, [overallCat.code])) {
          derivedEntries.add(se.entryIndex);
          structuralIgnored.push({
            entryIndex: se.entryIndex,
            resourceType: "Observation",
            reason: "Derived BP category observation verified against primary readings and re-synthesized by bp-smbp codec",
          });
        } else {
          clinicalUnmapped.push({
            entryIndex: se.entryIndex,
            resourceType: "Observation",
            path: "valueCodeableConcept",
            reason: `Upstream BP category (${codeableConceptLabel(sRes.valueCodeableConcept) ?? "unknown"}) disagrees with re-synthesized ACC/AHA 2017 category "${overallCat.display}"`,
            summary: summarizeResource(sRes),
          });
        }
        continue;
      }

      if (hasCoding(sRes.code, ["96607-7"]) || (Array.isArray(sRes.component) && sRes.component.some((c) => isRecord(c) && hasCoding(c.code, ["96608-5", "96609-3"])))) {
        const m = extractAverageBpMetrics(sRes, false);
        const startMin = m.startTs ? Math.floor(m.startTs.utcSeconds / 60) : undefined;
        const endMin = m.endTs ? Math.floor(m.endTs.utcSeconds / 60) : undefined;

        let targetWin: ComputedWindow = overallWin;
        let windowLabel = "overall";
        if (sRes.id === "bp-average-7d" && recent7dWin) {
          targetWin = recent7dWin;
          windowLabel = "7-day";
        } else if (sRes.id === "bp-average-am" && amWin) {
          targetWin = amWin;
          windowLabel = "AM";
        } else if (sRes.id === "bp-average-pm" && pmWin) {
          targetWin = pmWin;
          windowLabel = "PM";
        } else if (sRes.id !== "bp-average-overall") {
          const candidates: Array<[string, ComputedWindow | undefined]> = [
            ["overall", overallWin],
            ["7-day", recent7dWin],
            ["AM", amWin],
            ["PM", pmWin],
          ];
          for (const [lbl, cw] of candidates) {
            if (!cw) continue;
            if (
              (m.numMeasurements === undefined || m.numMeasurements === cw.count) &&
              (startMin === undefined || startMin === cw.firstMinUtc) &&
              (endMin === undefined || endMin === cw.lastMinUtc)
            ) {
              targetWin = cw;
              windowLabel = lbl;
              break;
            }
          }
        }

        const verification = verifyDerivedSummary({
          sourceMetrics: {
            systolic: m.avgSys,
            diastolic: m.avgDia,
            heartRate: m.avgHr,
            numberOfMeasurements: m.numMeasurements,
          },
          computedMetrics: {
            systolic: targetWin.avgSys,
            diastolic: targetWin.avgDia,
            heartRate: targetWin.avgHr,
            numberOfMeasurements: targetWin.count,
          },
          tolerance: 0,
          resourceType: "Observation",
          entryIndex: se.entryIndex,
          labels: {
            systolic: `AverageSMBP (${windowLabel}) systolic`,
            diastolic: `AverageSMBP (${windowLabel}) diastolic`,
            heartRate: `AverageSMBP (${windowLabel}) heart rate`,
            numberOfMeasurements: `AverageSMBP (${windowLabel}) measurement count`,
          },
          units: {
            systolic: "mmHg",
            diastolic: "mmHg",
            heartRate: "bpm",
          },
          pathPrefix: "derivedSummary",
          clinicalUnmapped,
        });

        let periodConsistent = true;
        if (
          (startMin !== undefined && startMin !== targetWin.firstMinUtc) ||
          (endMin !== undefined && endMin !== targetWin.lastMinUtc)
        ) {
          periodConsistent = false;
          clinicalUnmapped.push({
            entryIndex: se.entryIndex,
            resourceType: "Observation",
            path: "effectivePeriod",
            reason: `Upstream AverageSMBP (${windowLabel}) effectivePeriod differs from projected primary BP readings window`,
            summary: summarizeResource(sRes),
          });
        }

        if (verification.consistent && periodConsistent) {
          derivedEntries.add(se.entryIndex);
          structuralIgnored.push({
            entryIndex: se.entryIndex,
            resourceType: "Observation",
            reason: "Derived BP summary observation verified against primary readings and re-synthesized by bp-smbp codec",
          });
        }
        continue;
      }

      if (hasCoding(sRes.code, ["96608-5", "96609-3"]) && isRecord(sRes.valueQuantity)) {
        const isSysMean = hasCoding(sRes.code, ["96608-5"]);
        const extracted = extractBpPressureMmHg(
          sRes.valueQuantity,
          isSysMean ? "Mean systolic BP" : "Mean diastolic BP",
          false,
        );
        const verification = verifyDerivedSummary({
          sourceMetrics: isSysMean ? { systolic: extracted.mmHg } : { diastolic: extracted.mmHg },
          computedMetrics: isSysMean ? { systolic: overallWin.avgSys } : { diastolic: overallWin.avgDia },
          tolerance: 0,
          resourceType: "Observation",
          entryIndex: se.entryIndex,
          labels: isSysMean ? { systolic: "Mean systolic BP" } : { diastolic: "Mean diastolic BP" },
          units: isSysMean ? { systolic: "mmHg" } : { diastolic: "mmHg" },
          pathPrefix: "derivedSummary",
          clinicalUnmapped,
        });
        if (verification.consistent) {
          derivedEntries.add(se.entryIndex);
          structuralIgnored.push({
            entryIndex: se.entryIndex,
            resourceType: "Observation",
            reason: "Derived BP mean observation verified against primary readings and re-synthesized by bp-smbp codec",
          });
        }
        continue;
      }

      derivedEntries.add(se.entryIndex);
      structuralIgnored.push({
        entryIndex: se.entryIndex,
        resourceType: "Observation",
        reason: "Derived BP summary observation ignored (re-synthesized by bp-smbp codec)",
      });
    }
  }

  // 7. Build canonical closed FHIR R4 Shc2BpSmbpBundle entries
  const armToCc = (val: BpArm | CodeableConcept): Shc2BpSmbpCodeableConcept => {
    if (val === "left") {
      return {
        coding: [{ system: SNOMED_SYSTEM, code: "368208006", display: "Left upper arm structure" }],
      };
    }
    if (val === "right") {
      return {
        coding: [{ system: SNOMED_SYSTEM, code: "368209003", display: "Right upper arm structure" }],
      };
    }
    return val;
  };

  const postureToCc = (val: BpPosture | CodeableConcept): Shc2BpSmbpCodeableConcept => {
    if (val === "sitting") {
      return { coding: [{ system: SNOMED_SYSTEM, code: "33586001", display: "Sitting position" }] };
    }
    if (val === "standing") {
      return {
        coding: [{ system: SNOMED_SYSTEM, code: "10904000", display: "Orthostatic body position" }],
      };
    }
    if (val === "supine") {
      return { coding: [{ system: SNOMED_SYSTEM, code: "40199007", display: "Supine body position" }] };
    }
    return val;
  };

  const CUFF_DISPLAY: Record<BpCuffSize, string> = {
    pediatric: "Pediatric",
    small: "Small adult",
    standard: "Standard adult",
    large: "Large adult",
    xl: "Extra-large adult",
  };
  const cuffToCc = (val: BpCuffSize | CodeableConcept): Shc2BpSmbpCodeableConcept => {
    if (typeof val === "string") {
      return {
        coding: [{ system: BP_SMBP_SYSTEM, code: `cuff-${val}`, display: CUFF_DISPLAY[val] }],
      };
    }
    return val;
  };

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

  // 9. Strict closed-profile audit (auto-enabled via Bundle.meta.profile or explicit `{ strict: true }`)
  if (strict) {
    auditStrictClosedProfile(bundle, refMap, clinicalUnmapped, false);
    if (
      clinicalUnmapped.length > 0 ||
      skippedEntries.size > 0 ||
      mappedEntries.size + derivedEntries.size < sourceEntries
    ) {
      const preview = clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      const count = clinicalUnmapped.length;
      const reason =
        preview ||
        `${sourceEntries - mappedEntries.size - derivedEntries.size} of ${sourceEntries} Bundle entries could not be mapped`;
      throw new FromBundleStrictError(
        `Strict SHC2 BP-SMBP projection refused (${count} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${reason}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
  }

  const entries: Shc2BpSmbpBundleEntry[] = [];
  let nextIdx = 0;

  // Patient at resource:0
  const patRes: Shc2BpSmbpPatient = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [SHC2_BP_SMBP_PATIENT_PROFILE] },
    ...(patient?.identifier ? { identifier: patient.identifier } : {}),
    ...(patient?.name ? { name: patient.name } : {}),
    ...(patient?.gender ? { gender: patient.gender } : {}),
    ...(patient?.birthDate ? { birthDate: patient.birthDate } : {}),
  };
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: patRes });

  // Optional Device at resource:1
  if (device) {
    const devRes: Shc2BpSmbpDevice = {
      resourceType: "Device",
      id: "1",
      meta: { profile: [SHC2_BP_SMBP_DEVICE_PROFILE] },
      ...(device.udiCarrier ? { udiCarrier: device.udiCarrier } : {}),
      ...(device.manufacturer ? { manufacturer: device.manufacturer } : {}),
      ...(device.serialNumber ? { serialNumber: device.serialNumber } : {}),
      deviceName: [{ name: device.deviceName[0]!.name, type: "user-friendly-name" }],
      ...(device.modelNumber ? { modelNumber: device.modelNumber } : {}),
      type: {
        coding: [
          {
            system: "urn:iso:std:iso:11073:10101",
            code: "528391",
            display: "MDC_DEV_SPEC_PROFILE_BP",
          },
        ],
        text: "Blood pressure monitor",
      },
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: devRes });
  }

  // Optional Target BP Goal
  if (targetBp) {
    const goalRes: Shc2BpSmbpGoal = {
      resourceType: "Goal",
      id: "bp-target",
      meta: { profile: [SHC2_BP_SMBP_GOAL_PROFILE] },
      lifecycleStatus: "active",
      description: { text: "Target home blood pressure" },
      subject: { reference: "resource:0" },
      target: [
        {
          measure: {
            coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }],
          },
          detailQuantity: {
            value: targetBp.systolicMmHg,
            comparator: "<",
            unit: "mmHg",
            system: "http://unitsofmeasure.org",
            code: "mm[Hg]",
          },
        },
        {
          measure: {
            coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }],
          },
          detailQuantity: {
            value: targetBp.diastolicMmHg,
            comparator: "<",
            unit: "mmHg",
            system: "http://unitsofmeasure.org",
            code: "mm[Hg]",
          },
        },
      ],
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: goalRes });
  }

  // Individual BP reading Observations
  for (let i = 0; i < kept.length; i++) {
    const r = kept[i]!;
    const ts = toFhirTs(r.formattedTime);
    const components: Shc2BpSmbpReadingComponent[] = [
      {
        code: {
          coding: [{ system: "http://loinc.org", code: "8480-6", display: "Systolic blood pressure" }],
        },
        valueQuantity: {
          value: r.systolicMmHg,
          unit: "mmHg",
          system: "http://unitsofmeasure.org",
          code: "mm[Hg]",
        },
      },
      {
        code: {
          coding: [{ system: "http://loinc.org", code: "8462-4", display: "Diastolic blood pressure" }],
        },
        valueQuantity: {
          value: r.diastolicMmHg,
          unit: "mmHg",
          system: "http://unitsofmeasure.org",
          code: "mm[Hg]",
        },
      },
    ];
    if (r.heartRateBpm !== undefined) {
      components.push({
        code: { coding: [{ system: "http://loinc.org", code: "8867-4", display: "Heart rate" }] },
        valueQuantity: {
          value: r.heartRateBpm,
          unit: "/min",
          system: "http://unitsofmeasure.org",
          code: "/min",
        },
      });
    }
    if (r.posture !== undefined) {
      components.push({
        code: {
          coding: [
            {
              system: "http://loinc.org",
              code: "8361-8",
              display: "Bdy position with respect to gravity",
            },
          ],
        },
        valueCodeableConcept: postureToCc(r.posture),
      });
    }
    if (r.cuffSize !== undefined) {
      components.push({
        code: {
          coding: [
            {
              system: "http://loinc.org",
              code: "8358-4",
              display: "Blood pressure device Cuff size",
            },
          ],
        },
        valueCodeableConcept: cuffToCc(r.cuffSize),
      });
    }
    if (r.irregularPulse === true) {
      components.push({
        code: {
          coding: [
            {
              system: BP_SMBP_SYSTEM,
              code: "irregular-pulse",
              display: "Irregular pulse detected",
            },
          ],
        },
        valueBoolean: true,
      });
    }

    const readingRes: Shc2BpSmbpReading = {
      resourceType: "Observation",
      id: `bp-${i}`,
      meta: { profile: [SHC2_BP_SMBP_READING_PROFILE] },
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
      subject: { reference: "resource:0" },
      effectiveDateTime: ts,
      issued: ts,
      performer: [{ reference: "resource:0" }],
      ...(r.note !== undefined ? { note: [{ text: r.note }] } : {}),
      ...(r.arm !== undefined ? { bodySite: armToCc(r.arm) } : {}),
      ...(device ? { device: { reference: "resource:1" } } : {}),
      component: components,
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: readingRes });
  }

  const closedBundle: Shc2BpSmbpBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_BP_SMBP_BUNDLE_PROFILE] },
    ...(identifier ? { identifier } : {}),
    type: "collection",
    ...(timestamp ? { timestamp } : {}),
    entry: entries,
  };

  const model: Shc2BpSmbpCardContents = { bundle: closedBundle };

  return {
    codecName: "bp-smbp",
    igLabel: "HL7 FHIR R4 Home / Self-Measured Blood Pressure (CardX HTN 1.0.0)",
    model,
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const BP_SMBP_FROM_BUNDLE: FromBundleProcessor<Shc2BpSmbpCardContents> = {
  codecName: "bp-smbp",
  igLabel: "HL7 FHIR R4 Home / Self-Measured Blood Pressure (CardX HTN 1.0.0)",
  canProject: canProjectBpBundle,
  fromBundle,
};
