// Sender-side HL7 FHIR R4 Menstrual Cycle & Symptom Log Bundle -> closed `Shc2CycleLogCardContents` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import { localAddressIssue } from "../../src/local-address.ts";
import {
  buildBundleRefMap,
  checkExactStatus,
  checkPatientSafetyFields,
  checkResourceNarrative,
  checkResourceSubject,
  codeableConceptLabel,
  hasCoding,
  isFhirBundle,
  isRecord,
  isResourceSubjectValid,
  recordStructuralMeta,
  sanitizeText,
  summarizeResource,
  truncateUtf8,
  validateSinglePatientScope,
  type BundleRefMap,
  type FhirResource,
  type FromBundleIgnoredItem,
  type FromBundleProcessor,
  type FromBundleResult,
  type FromBundleUnmappedItem,
} from "../../src/from-bundle.ts";
import {
  BBT_RANGE,
  BLEEDING,
  BUILTIN_CONDITIONS,
  BUILTIN_MEDICATIONS,
  BUILTIN_SYMPTOMS,
  CODED_SERIES,
  CONDITION_KEY_BY_KIND,
  CONDITION_KIND_BY_KEY,
  CONDITION_STATUS,
  CONDITION_STATUS_DISPLAY,
  CYCLE_LOG_CS,
  EXCLUDE_REASON_BY_KEY,
  EXCLUDE_REASON_COMP,
  EXCLUDED_COMP,
  FLOW_VALUE,
  INTERVAL_CODE,
  LEVEL_NAMES,
  LEVELS,
  LIMITS,
  MAX_DAYS,
  MAX_FACTS,
  MEDICATION_KIND_BY_KEY,
  OBS,
  PROCEDURE,
  PROCEDURE_CODE,
  QUESTION_NAMES,
  QUESTIONS,
  R4_VITAL_SIGN_CODES,
  SKIN_TEMP_RANGE,
  SLEEP_MAX_MIN,
  SYMPTOM_KIND_BY_KEY,
  SYS,
  UCUM_VITALS_COMMON,
  VITAL_SIGN_PROFILES,
  VITAL_SIGNS,
  VOLUME_MAX_ML,
  answerKey,
  answerNames,
  builtinDisplay,
  calendarDateProblem,
  canonInstant,
  ccToKey,
  codeProblem,
  codingToKey,
  conceptKey,
  datePart,
  dateTimeProblem,
  dayDiff,
  decimalParts,
  emptyModel,
  errors as validateCycleLogModel,
  fhirDateProblem,
  fhirDateTimeProblem,
  instantProblem,
  isBuiltinDisplayKey,
  isCodedQuestion,
  isTextOnlyKey,
  labelProblem,
  normalize as normalizeCycleLogModel,
  systemProblem,
  type Bbt,
  type Bleeding,
  type Code,
  type CodeableConcept,
  type ConceptKey,
  type CustomComponent,
  type CustomComponentsEntry,
  type CustomComponentValue,
  type CycleLog,
  type DateTime,
  type ExcludeReason,
  type FhirDateTime,
  type Interval,
  type MedDose,
  type Question,
  type SkinTemp,
  type TempEntry,
} from "./model-lib.ts";
import { PROFILE_URL, SUBSETTED, profileNameOf, toBundle } from "./to-bundle.ts";
import type { Shc2CycleLogBundle, Shc2CycleLogCardContents } from "./types.ts";

/** Canonical URL of the closed SHC2 Cycle-Log Bundle profile that enables strict zero-loss projection opt-in. */
export const SHC2_CYCLE_LOG_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle";
const SHORT_CYCLE_LOG_BUNDLE_PROFILE = PROFILE_URL("bundle");

/** Optional projection settings for `fromBundle`. */
export interface CycleLogFromBundleOptions {
  /**
   * When `true` (or automatically when `Bundle.meta.profile` declares `SHC2_CYCLE_LOG_BUNDLE_PROFILE`
   * or `https://lab.smarthealth.cards/StructureDefinition/cycle-log-bundle`), refuse with
   * `FromBundleStrictError` if any clinical field, entry, extension, or contained resource would
   * be dropped or unmapped.
   */
  strict?: boolean;
}

/** Structured error thrown by `fromBundle` in strict mode when unmapped/unsupported content is present. */
export class FromBundleStrictError extends Error {
  readonly codecName = "cycle-log";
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

const keyOf = (c: Code): ConceptKey => conceptKey(c.system, c.code);
const BUILTIN_OBS_BY_KEY = new Map<ConceptKey, string>(
  Object.entries(OBS).map(([name, c]) => [keyOf(c), name]),
);
const QUESTION_BY_CODE = new Map<ConceptKey, Question>(
  QUESTION_NAMES.map((q) => [QUESTIONS[q].code, q]),
);
const PROC_BY_CODE = new Map<ConceptKey, (typeof PROCEDURE)[number]>(
  PROCEDURE.map((k) => [PROCEDURE_CODE[k], k]),
);
const IV_BY_PAIR = new Map<string, keyof typeof INTERVAL_CODE>(
  Object.entries(INTERVAL_CODE).map(([k, v]) => [`${v.code} ${v.value}`, k as keyof typeof INTERVAL_CODE]),
);
const FLOW_NAME_BY_KEY = new Map<ConceptKey, string>(
  Object.entries(FLOW_VALUE).map(([name, ck]) => [ck, name]),
);

// Menstrual/reproductive codes used for IG detection in `canProject` (never relying solely on meta.profile)
const CYCLE_SPECIFIC_LOINC_CODES = new Set([
  "8665-2", // Last menstrual period start date
  "92656-8", // Periods per year
  "64700-8", // Usual cycle length
  "65930-0", // Missed periods in last 3 months
  "63889-0", // Period in last year
  "64701-6", // Have periods stopped
  "64702-4", // Age periods stopped
  "63888-2", // Age at menarche
  "8659-5", // Birth control method
  "82810-3", // Pregnancy status
  "63895-7", // Breastfeeding status
  "2106-3", // Urine hCG pregnancy test
  "49033-4", // Menstrual bleeding
]);
const CYCLE_SPECIFIC_SNOMED_CODES = new Set([
  "364316005", // Sexual intercourse observable
  "431416001", // Menstrual cramp
  "43548008", // Mittelschmerz
  "289532003", // Passing clots vaginally
  ...BUILTIN_CONDITIONS.map((c) => c.id),
  ...Object.values(PROCEDURE_CODE),
]);

const UCUM_VITALS_SET = new Set(UCUM_VITALS_COMMON);

function declaresClosedCycleProfile(bundle: FhirResource): boolean {
  if (!isRecord(bundle.meta) || !Array.isArray(bundle.meta.profile)) return false;
  return bundle.meta.profile.some(
    (p) => p === SHC2_CYCLE_LOG_BUNDLE_PROFILE || p === SHORT_CYCLE_LOG_BUNDLE_PROFILE,
  );
}

function isCodedOnly(cc: CodeableConcept): cc is { coding: [{ system: string; code: string; display?: string }] } {
  return "coding" in cc && Array.isArray(cc.coding) && cc.coding.length === 1 && (cc as { text?: string }).text === undefined;
}

function unstampStrict(s: string): { ok: true; dt: DateTime } | { ok: false; reason: string } {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const p = calendarDateProblem(s);
    return p ? { ok: false, reason: p } : { ok: true, dt: s };
  }
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):(\d{2})(Z|[+-]\d{2}:\d{2})$/.exec(s);
  if (!m) {
    return { ok: false, reason: `DateTime "${s}" must be YYYY-MM-DD or YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)` };
  }
  const tz = m[4] === "Z" ? "+00:00" : m[4]!;
  const dt = m[3] === "00" ? `${m[1]}T${m[2]}${tz}` : `${m[1]}T${m[2]}:${m[3]}${tz}`;
  const p = dateTimeProblem(dt);
  return p ? { ok: false, reason: p } : { ok: true, dt };
}

function normalizeDateTimeLoose(
  raw: unknown,
  strict: boolean,
): { ok: true; dt: DateTime; note?: string } | { ok: false; reason: string } {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, reason: "Missing effectiveDateTime" };
  }
  const s = raw.trim();
  if (strict) return unstampStrict(s);

  const exact = unstampStrict(s);
  if (exact.ok) return exact;

  // Handle fractional seconds or missing seconds in non-strict mode
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})?$/.exec(s);
  if (m) {
    const dateStr = m[1]!;
    const dp = calendarDateProblem(dateStr);
    if (dp) return { ok: false, reason: dp };
    const hhmm = m[2]!;
    const ss = m[3] ?? "00";
    const tzRaw = m[5];
    if (!tzRaw) {
      return {
        ok: true,
        dt: dateStr,
        note: `Naive time-of-day without UTC offset in "${s}" dropped to calendar date ${dateStr}`,
      };
    }
    const tz = tzRaw === "Z" ? "+00:00" : tzRaw;
    const candidate = ss === "00" ? `${dateStr}T${hhmm}${tz}` : `${dateStr}T${hhmm}:${ss}${tz}`;
    const p = dateTimeProblem(candidate);
    if (!p) {
      return {
        ok: true,
        dt: candidate,
        ...(m[4] ? { note: `Fractional seconds in "${s}" truncated` } : {}),
      };
    }
    // Non-quarter-hour offset -> fall back to calendar date with honest note
    return {
      ok: true,
      dt: dateStr,
      note: `Timestamp "${s}" (${p}) reduced to calendar date ${dateStr}`,
    };
  }
  return { ok: false, reason: `Unsupported dateTime "${s}" (expected YYYY-MM-DD[THH:MM:SS±HH:MM] in 2000..2099)` };
}

function normalizeProcedureDateTime(
  raw: unknown,
  strict: boolean,
): { ok: true; dt: FhirDateTime; note?: string } | { ok: false; reason: string } {
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, reason: "Missing performedDateTime" };
  }
  const s = raw.trim();
  if (!s.includes("T")) {
    const p = fhirDateProblem(s, "Procedure.performedDateTime");
    return p ? { ok: false, reason: p } : { ok: true, dt: s };
  }
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})?$/.exec(s);
  if (!m) return { ok: false, reason: `Invalid Procedure.performedDateTime "${s}"` };
  if (strict && (!m[3] || m[4] !== undefined || !m[5])) {
    return { ok: false, reason: `Procedure.performedDateTime "${s}" must use HH:MM:SS(Z|±HH:MM) in closed cycle-log profile` };
  }
  if (!m[5]) {
    const p = fhirDateProblem(m[1]!, "Procedure.performedDateTime");
    return p
      ? { ok: false, reason: p }
      : { ok: true, dt: m[1]!, note: `Naive time in Procedure.performedDateTime "${s}" reduced to date ${m[1]}` };
  }
  const ss = m[3] ?? "00";
  const tz = m[5] === "Z" ? "+00:00" : m[5];
  const candidate = ss === "00" ? `${m[1]}T${m[2]}${tz}` : `${m[1]}T${m[2]}:${ss}${tz}`;
  const p = fhirDateTimeProblem(candidate, "Procedure.performedDateTime");
  if (!p) {
    return { ok: true, dt: candidate, ...(m[4] ? { note: `Fractional seconds in "${s}" truncated` } : {}) };
  }
  if (strict) return { ok: false, reason: p };
  const dp = fhirDateProblem(m[1]!, "Procedure.performedDateTime");
  return dp
    ? { ok: false, reason: dp }
    : { ok: true, dt: m[1]!, note: `Procedure.performedDateTime "${s}" reduced to date ${m[1]}` };
}

function normalizeUcumCode(rawQty: Record<string, unknown>, strict: boolean): { ok: true; unit: string } | { ok: false; reason: string } {
  const sys = typeof rawQty.system === "string" ? rawQty.system.trim() : "";
  const code = typeof rawQty.code === "string" ? rawQty.code.trim() : "";
  const unit = typeof rawQty.unit === "string" ? rawQty.unit.trim() : "";

  if (strict) {
    if (sys !== SYS.ucum) return { ok: false, reason: `Quantity.system must be ${SYS.ucum}` };
    if (!code || unit !== code) return { ok: false, reason: `Quantity.unit ("${unit}") must equal Quantity.code ("${code}")` };
    if (code.length > LIMITS.unitMaxChars || !/^[\x20-\x7e]+$/.test(code)) {
      return { ok: false, reason: `Quantity.code "${code}" is invalid` };
    }
    return { ok: true, unit: code };
  }

  if (sys && sys !== SYS.ucum) {
    return { ok: false, reason: `Quantity.system "${sys}" is not UCUM (${SYS.ucum})` };
  }
  if (code) {
    const normCode =
      code === "°C" || code === "C" || code === "degC"
        ? "Cel"
        : code === "°F" || code === "F" || code === "degF"
          ? "[degF]"
          : code;
    if (normCode.length <= LIMITS.unitMaxChars && /^[\x20-\x7e]+$/.test(normCode)) {
      return { ok: true, unit: normCode };
    }
  }
  if (unit) {
    const low = unit.toLowerCase();
    const mapped =
      low === "°c" || low === "c" || low === "cel" || low === "degc"
        ? "Cel"
        : low === "°f" || low === "f" || low === "[degf]" || low === "degf"
          ? "[degF]"
          : low === "mmhg" || low === "mm[hg]"
            ? "mm[Hg]"
            : low === "bpm" || low === "/min" || low === "beats/minute"
              ? "/min"
              : low === "ml"
                ? "mL"
                : low === "min" || low === "minutes"
                  ? "min"
                  : unit;
    if (mapped.length <= LIMITS.unitMaxChars && /^[\x20-\x7e]+$/.test(mapped)) {
      return { ok: true, unit: mapped };
    }
  }
  return { ok: false, reason: "Quantity missing valid UCUM unit/code" };
}

function validateNumericValue(rawVal: unknown, maxDec: number): { ok: true; value: number } | { ok: false; reason: string } {
  if (typeof rawVal !== "number" || !Number.isFinite(rawVal)) {
    return { ok: false, reason: "Quantity.value is not a finite number" };
  }
  if (Object.is(rawVal, -0)) {
    return { ok: false, reason: "Negative zero (-0) is forbidden" };
  }
  const parts = decimalParts(rawVal, maxDec);
  if (!parts) {
    return { ok: false, reason: `Quantity.value ${rawVal} exceeds ${maxDec} decimal places or uses scientific notation` };
  }
  if (Math.abs(rawVal) >= LIMITS.quantityLimit) {
    return { ok: false, reason: `Quantity.value ${rawVal} exceeds cycle-log magnitude limit` };
  }
  return { ok: true, value: rawVal };
}

const STRICT_ALLOWED_RESOURCE_KEYS: Record<string, ReadonlySet<string>> = {
  Patient: new Set(["resourceType", "id", "meta", "name", "birthDate"]),
  Device: new Set(["resourceType", "id", "meta", "deviceName", "version"]),
  Condition: new Set(["resourceType", "id", "meta", "clinicalStatus", "code", "subject", "onsetDateTime", "asserter"]),
  Procedure: new Set(["resourceType", "id", "meta", "status", "code", "subject", "performedDateTime"]),
  MedicationStatement: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "medicationCodeableConcept",
    "subject",
    "effectiveDateTime",
    "dosage",
  ]),
  Observation: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "category",
    "code",
    "subject",
    "effectiveDateTime",
    "effectivePeriod",
    "valueBoolean",
    "valueCodeableConcept",
    "valueQuantity",
    "device",
    "component",
  ]),
};

function auditStrictClosedProfile(
  bundle: FhirResource,
  refMap: BundleRefMap,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (bundle.type !== "collection") {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "type",
      reason: `Bundle.type is "${String(bundle.type ?? "missing")}" (expected "collection" in closed SHC2 cycle-log profile)`,
    });
  }
  const allowedBundleKeys = new Set(["resourceType", "id", "meta", "type", "timestamp", "entry"]);
  for (const k of Object.keys(bundle)) {
    if (!allowedBundleKeys.has(k)) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: k,
        reason: `Unsupported Bundle.${k} field in closed SHC2 cycle-log profile`,
      });
    }
  }
  if (isRecord(bundle.meta)) {
    for (const mk of Object.keys(bundle.meta)) {
      if (mk !== "profile" && mk !== "tag") {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: `meta.${mk}`,
          reason: `Unsupported Bundle.meta.${mk} field in closed SHC2 cycle-log profile`,
        });
      }
    }
    if (bundle.meta.profile !== undefined) {
      const okProf =
        Array.isArray(bundle.meta.profile) &&
        bundle.meta.profile.length >= 1 &&
        bundle.meta.profile.length <= 2 &&
        bundle.meta.profile.every(
          (u) => u === SHC2_CYCLE_LOG_BUNDLE_PROFILE || u === SHORT_CYCLE_LOG_BUNDLE_PROFILE,
        );
      if (!okProf) {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: "meta.profile",
          reason: "Bundle.meta.profile names a profile outside closed cycle-log profiles",
        });
      }
    }
    if (bundle.meta.tag !== undefined) {
      const tags = Array.isArray(bundle.meta.tag) ? bundle.meta.tag : [];
      const t0 = tags[0];
      const okTag =
        tags.length === 1 &&
        isRecord(t0) &&
        t0.system === SUBSETTED.system &&
        t0.code === SUBSETTED.code &&
        (t0.display === undefined || t0.display === SUBSETTED.display) &&
        Object.keys(t0).every((k) => k === "system" || k === "code" || k === "display");
      if (!okTag) {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: "meta.tag",
          reason: "Bundle.meta.tag other than v3-ObservationValue#SUBSETTED is forbidden in closed cycle-log profile",
        });
      }
    }
  }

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
          reason: `Unsupported Bundle.entry.${ek} field in closed SHC2 cycle-log profile`,
        });
      }
    }
    if (typeof ent.fullUrl !== "string" || !ent.fullUrl.trim() || ent.fullUrl.length > 512) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: "Bundle.entry.fullUrl is required (1..512 chars) in closed SHC2 cycle-log profile",
      });
    } else if (seenFullUrls.has(ent.fullUrl)) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: `Duplicate Bundle.entry.fullUrl "${ent.fullUrl}" in closed SHC2 cycle-log profile`,
      });
    } else {
      seenFullUrls.add(ent.fullUrl);
      const issue = localAddressIssue(ent.fullUrl, isRecord(ent.resource) ? ent.resource.id : undefined);
      if (issue) clinicalUnmapped.push({
        entryIndex: i, resourceType: "Bundle", path: `entry[${i}]`, reason: issue,
      });
    }
  }

  const walkNode = (node: unknown, entryIndex: number, resourceType: string, path: string): void => {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walkNode(node[i], entryIndex, resourceType, `${path}[${i}]`);
      }
      return;
    }
    if (!isRecord(node)) return;

    if (typeof node.reference === "string" && node.reference.trim()) {
      const resolved = refMap.resolve(node);
      if (!resolved || resolved.entryIndex < 0) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: path || "reference",
          reason: `Unresolved reference "${node.reference}" in closed SHC2 cycle-log profile`,
        });
      }
      for (const rk of Object.keys(node)) {
        if (rk !== "reference") {
          clinicalUnmapped.push({
            entryIndex,
            resourceType,
            path: path ? `${path}.${rk}` : rk,
            reason: `Unsupported Reference.${rk} field in closed SHC2 cycle-log profile`,
          });
        }
      }
    }

    for (const [k, v] of Object.entries(node)) {
      const childPath = path ? `${path}.${k}` : k;
      if (k === "extension" || k === "modifierExtension") {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `${k} at ${resourceType}.${childPath} is forbidden in closed SHC2 cycle-log profile`,
        });
        continue;
      }
      if (k.startsWith("_")) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `Primitive extension ${resourceType}.${childPath} is forbidden in closed SHC2 cycle-log profile`,
        });
        continue;
      }
      walkNode(v, entryIndex, resourceType, childPath);
    }
  };

  for (const e of refMap.entries) {
    const res = e.resource;
    if (Array.isArray(res.contained) && res.contained.length > 0) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "contained",
        reason: "Contained resources are forbidden in closed SHC2 cycle-log profile",
      });
    }
    const allowed = STRICT_ALLOWED_RESOURCE_KEYS[e.resourceType];
    if (allowed) {
      for (const k of Object.keys(res)) {
        if (!allowed.has(k) && k !== "contained") {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: k,
            reason: `Unsupported field ${e.resourceType}.${k} in closed SHC2 cycle-log profile`,
          });
        }
      }
    }
    if (isRecord(res.meta)) {
      const shc2Map: Record<string, string> = {
        Patient: "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-patient",
        Device: "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-device",
        Condition: "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-condition",
        Procedure: "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-procedure",
        MedicationStatement: "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-medication-statement",
        Observation: "https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-observation",
      };
      const expectedShc2 = shc2Map[e.resourceType];
      const expectedShort = PROFILE_URL(profileNameOf(res) ?? "?");
      const keys = Object.keys(res.meta);
      const profs = Array.isArray(res.meta.profile) ? res.meta.profile : null;
      const okMeta =
        keys.length === 1 &&
        keys[0] === "profile" &&
        profs !== null &&
        profs.length >= 1 &&
        profs.length <= 2 &&
        profs.every((u) => u === expectedShort || (expectedShc2 !== undefined && u === expectedShc2));
      if (!okMeta) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "meta",
          reason: `${e.resourceType}.meta carries unsupported fields or profile URLs in closed SHC2 cycle-log profile`,
        });
      }
    }
    if (res.id !== undefined && (typeof res.id !== "string" || !/^[A-Za-z0-9\-.]{1,64}$/.test(res.id))) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "id",
        reason: `${e.resourceType}.id is not a valid FHIR id`,
      });
    }
    if (e.resourceType === "Patient" && res.id === undefined && !res.name && !res.birthDate) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Patient",
        path: "id",
        reason: "Identity-free Patient must carry id in closed SHC2 cycle-log profile (FHIR bdl-5)",
      });
    }
    walkNode(res, e.entryIndex, e.resourceType, "");
  }
}

export function canProject(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) return 0;

  let cycleSignals = 0;
  let bbtTextSignals = 0;
  let hasIpsComp = false;
  let unsupportedTypes = 0;

  const hasCycleCodeSystem = (cc: unknown): boolean => {
    if (!isRecord(cc) || !Array.isArray(cc.coding)) return false;
    return cc.coding.some((c) => isRecord(c) && c.system === CYCLE_LOG_CS);
  };

  for (const e of refMap.entries) {
    const res = e.resource;
    if (e.resourceType === "Composition" && hasCoding(res.type, ["60591-5"])) {
      hasIpsComp = true;
    } else if (e.resourceType === "Observation") {
      if (hasCycleCodeSystem(res.code) || hasCycleCodeSystem(res.valueCodeableConcept)) {
        cycleSignals += 2;
      } else if (
        hasCoding(res.code, CYCLE_SPECIFIC_LOINC_CODES, SYS.loinc) ||
        hasCoding(res.code, CYCLE_SPECIFIC_SNOMED_CODES, SYS.sct) ||
        hasCoding(res.valueCodeableConcept, CYCLE_SPECIFIC_SNOMED_CODES, SYS.sct)
      ) {
        cycleSignals += 2;
      } else if (hasCoding(res.code, ["8310-5"], SYS.loinc)) {
        const lbl = codeableConceptLabel(res.code)?.toLowerCase() ?? "";
        if (lbl.includes("basal") || lbl.includes("bbt")) {
          bbtTextSignals++;
        }
      }
    } else if (e.resourceType === "Condition") {
      if (hasCoding(res.code, CYCLE_SPECIFIC_SNOMED_CODES, SYS.sct)) {
        cycleSignals++;
      }
    } else if (e.resourceType === "Procedure") {
      if (hasCoding(res.code, CYCLE_SPECIFIC_SNOMED_CODES, SYS.sct)) {
        cycleSignals++;
      }
    } else if (e.resourceType !== "Patient" && e.resourceType !== "Device" && e.resourceType !== "MedicationStatement") {
      unsupportedTypes++;
    }
  }

  const totalSignals = cycleSignals + bbtTextSignals;
  if (totalSignals === 0 && !declaresClosedCycleProfile(bundle)) return 0;
  if (hasIpsComp) return 15;
  if (declaresClosedCycleProfile(bundle) && unsupportedTypes === 0) return 100;
  if (totalSignals > 0 && unsupportedTypes === 0) return 92;
  if (totalSignals > 0) return 75;
  return 60;
}

export function fromBundle(
  bundle: unknown,
  opts?: CycleLogFromBundleOptions,
): FromBundleResult<Shc2CycleLogCardContents> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  const strict = opts?.strict === true || (opts?.strict !== false && declaresClosedCycleProfile(bundle));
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

  if (!strict) {
    recordStructuralMeta(bundle, undefined, structuralIgnored);
  }

  const model: CycleLog = emptyModel();

  // 0. Bundle.meta.tag (SUBSETTED) & Bundle.timestamp (exportedAt)
  if (isRecord(bundle.meta) && Array.isArray(bundle.meta.tag)) {
    for (const t of bundle.meta.tag) {
      if (isRecord(t) && t.system === SUBSETTED.system && t.code === SUBSETTED.code) {
        model.reduced = true;
      } else if (!strict) {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: "meta.tag",
          reason: `Bundle.meta.tag "${String(isRecord(t) ? t.code ?? "" : "")}" not carried by cycle-log compact model`,
        });
      }
    }
  }

  if (bundle.timestamp !== undefined) {
    if (typeof bundle.timestamp === "string" && bundle.timestamp.includes("T")) {
      const normalizedTs = bundle.timestamp.endsWith("Z")
        ? `${bundle.timestamp.slice(0, -1)}+00:00`
        : bundle.timestamp;
      const strictUnstamp = unstampStrict(normalizedTs);
      const ip = strictUnstamp.ok ? instantProblem(normalizedTs) : strictUnstamp.reason;
      if (!ip) {
        model.exportedAt = canonInstant(normalizedTs);
      } else {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: "timestamp",
          reason: `Bundle.timestamp "${bundle.timestamp}" invalid for cycle-log (${ip})`,
        });
      }
    } else {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: "timestamp",
        reason: "Bundle.timestamp must be a full FHIR instant with seconds and offset",
      });
    }
  }

  // 1. Patient
  const patEntry = scope.primaryPatient;
  if (patEntry) {
    const pRes = patEntry.resource;
    mappedEntries.add(patEntry.entryIndex);
    checkResourceNarrative(pRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(pRes, patEntry.entryIndex, structuralIgnored);
    checkPatientSafetyFields(pRes, patEntry.entryIndex, "cycle-log", clinicalUnmapped);

    let family: string | undefined;
    let given: string[] | undefined;
    let birthDate: string | undefined;

    if (Array.isArray(pRes.name) && pRes.name.length > 0) {
      if (pRes.name.length > 1) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "name",
          reason: `Patient has ${pRes.name.length} names; cycle-log carries first HumanName only`,
        });
      }
      const n0 = pRes.name[0];
      if (isRecord(n0)) {
        if (strict && Object.keys(n0).some((k) => k !== "family" && k !== "given")) {
          clinicalUnmapped.push({
            entryIndex: patEntry.entryIndex,
            resourceType: "Patient",
            path: "name[0]",
            reason: "Patient.name[0] allows only family and given in closed SHC2 cycle-log profile",
          });
        }
        const f = sanitizeText(n0.family, { stripControlChars: true });
        if (f) {
          if ([...f].length > LIMITS.patientNameMaxChars) {
            family = [...f].slice(0, LIMITS.patientNameMaxChars).join("").trim();
            clinicalUnmapped.push({
              entryIndex: patEntry.entryIndex,
              resourceType: "Patient",
              path: "name[0].family",
              reason: "Patient.name.family exceeded 64 chars and was truncated",
            });
          } else {
            family = f;
          }
        }
        if (Array.isArray(n0.given) && n0.given.length > 0) {
          if (n0.given.length > LIMITS.patientGivenMax) {
            clinicalUnmapped.push({
              entryIndex: patEntry.entryIndex,
              resourceType: "Patient",
              path: "name[0].given",
              reason: `Patient.name.given has ${n0.given.length} entries; cycle-log carries max 3`,
            });
          }
          const cleanedGiven: string[] = [];
          for (const g of n0.given.slice(0, LIMITS.patientGivenMax)) {
            const cg = sanitizeText(g, { stripControlChars: true });
            if (cg) {
              if ([...cg].length > LIMITS.patientNameMaxChars) {
                cleanedGiven.push([...cg].slice(0, LIMITS.patientNameMaxChars).join("").trim());
                clinicalUnmapped.push({
                  entryIndex: patEntry.entryIndex,
                  resourceType: "Patient",
                  path: "name[0].given",
                  reason: "Patient.name.given entry exceeded 64 chars and was truncated",
                });
              } else {
                cleanedGiven.push(cg);
              }
            }
          }
          if (cleanedGiven.length > 0) given = cleanedGiven;
        }
        if (!family && !given && !strict) {
          const textName = sanitizeText(n0.text, { stripControlChars: true });
          if (textName) {
            const parts = textName.split(/\s+/).filter(Boolean);
            if (parts.length === 1) family = parts[0]!.slice(0, LIMITS.patientNameMaxChars);
            else if (parts.length >= 2) {
              family = parts[parts.length - 1]!.slice(0, LIMITS.patientNameMaxChars);
              given = parts.slice(0, Math.min(parts.length - 1, LIMITS.patientGivenMax));
            }
          }
        }
        for (const extraNameField of ["prefix", "suffix", "period"]) {
          if (n0[extraNameField] !== undefined) {
            clinicalUnmapped.push({
              entryIndex: patEntry.entryIndex,
              resourceType: "Patient",
              path: `name[0].${extraNameField}`,
              reason: `Patient.name.${extraNameField} not carried by cycle-log compact model`,
            });
          }
        }
      }
    }

    if (pRes.birthDate !== undefined) {
      const bp = fhirDateProblem(pRes.birthDate, "Patient.birthDate");
      if (!bp && typeof pRes.birthDate === "string") {
        birthDate = pRes.birthDate;
      } else {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "birthDate",
          reason: bp ?? "Invalid Patient.birthDate",
        });
      }
    }

    if (family || given || birthDate) {
      model.patient = {
        ...(family ? { family } : {}),
        ...(given ? { given } : {}),
        ...(birthDate ? { birthDate } : {}),
      };
    }

    for (const extraPatKey of [
      "identifier",
      "telecom",
      "gender",
      "address",
      "maritalStatus",
      "multipleBirthBoolean",
      "multipleBirthInteger",
      "photo",
      "contact",
      "communication",
      "generalPractitioner",
      "managingOrganization",
      "link",
    ]) {
      if (pRes[extraPatKey] !== undefined) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: extraPatKey,
          reason: `Patient.${extraPatKey} not carried by cycle-log compact model`,
        });
      }
    }
    if (!strict && pRes.active === true) {
      structuralIgnored.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "active",
        reason: "Patient.active=true ignored",
      });
    }
  } else if (strict) {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "entry",
      reason: "Closed SHC2 cycle-log Bundle requires exactly 1 Patient entry",
    });
  }

  // 2. Device (0..1 source application)
  const devEntries = refMap.entries.filter((e) => e.resourceType === "Device");
  let primaryDevEntry: (typeof devEntries)[number] | undefined = devEntries[0];
  if (devEntries.length > 1) {
    for (const extraDev of devEntries.slice(1)) {
      skippedEntries.add(extraDev.entryIndex);
      clinicalUnmapped.push({
        entryIndex: extraDev.entryIndex,
        resourceType: "Device",
        reason: "Additional Device ignored (cycle-log carries at most 1 source Device)",
        summary: summarizeResource(extraDev.resource),
      });
    }
  }
  if (primaryDevEntry) {
    const dRes = primaryDevEntry.resource;
    checkResourceNarrative(dRes, primaryDevEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(dRes, primaryDevEntry.entryIndex, structuralIgnored);
    let appName: string | undefined;
    let appVersion: string | undefined;
    let devInvalidStrict = false;

    if (Array.isArray(dRes.deviceName) && dRes.deviceName.length > 0) {
      const dn0 = dRes.deviceName[0];
      if (
        strict &&
        (dRes.deviceName.length !== 1 ||
          !isRecord(dn0) ||
          dn0.type !== "user-friendly-name" ||
          typeof dn0.name !== "string" ||
          Object.keys(dn0).some((k) => k !== "name" && k !== "type"))
      ) {
        devInvalidStrict = true;
        clinicalUnmapped.push({
          entryIndex: primaryDevEntry.entryIndex,
          resourceType: "Device",
          path: "deviceName",
          reason: "Closed cycle-log Device requires single user-friendly-name deviceName",
        });
      }
      if (isRecord(dn0) && typeof dn0.name === "string") {
        const cleaned = sanitizeText(dn0.name, { stripControlChars: true });
        if (cleaned) {
          appName = [...cleaned].slice(0, 64).join("").trim();
          if ([...cleaned].length > 64) {
            clinicalUnmapped.push({
              entryIndex: primaryDevEntry.entryIndex,
              resourceType: "Device",
              path: "deviceName[0].name",
              reason: "Device name exceeded 64 chars and was truncated",
            });
          }
        }
      }
    } else if (!strict) {
      const fallback = sanitizeText(
        [dRes.manufacturer, dRes.modelNumber].filter((x) => typeof x === "string" && x.trim()).join(" ") ||
          codeableConceptLabel(dRes.type),
        { stripControlChars: true },
      );
      if (fallback) appName = [...fallback].slice(0, 64).join("").trim();
    }

    if (Array.isArray(dRes.version) && dRes.version.length > 0) {
      const v0 = dRes.version[0];
      if (
        strict &&
        (dRes.version.length !== 1 ||
          !isRecord(v0) ||
          typeof v0.value !== "string" ||
          Object.keys(v0).some((k) => k !== "value"))
      ) {
        devInvalidStrict = true;
        clinicalUnmapped.push({
          entryIndex: primaryDevEntry.entryIndex,
          resourceType: "Device",
          path: "version",
          reason: "Closed cycle-log Device.version must carry 1 value entry",
        });
      }
      if (isRecord(v0) && typeof v0.value === "string") {
        const cleaned = sanitizeText(v0.value, { stripControlChars: true });
        if (cleaned) {
          appVersion = [...cleaned].slice(0, 32).join("").trim();
          if ([...cleaned].length > 32) {
            clinicalUnmapped.push({
              entryIndex: primaryDevEntry.entryIndex,
              resourceType: "Device",
              path: "version[0].value",
              reason: "Device version exceeded 32 chars and was truncated",
            });
          }
        }
      }
    }

    if (appName && !devInvalidStrict) {
      model.source = { name: appName, ...(appVersion ? { version: appVersion } : {}) };
      mappedEntries.add(primaryDevEntry.entryIndex);
    } else {
      skippedEntries.add(primaryDevEntry.entryIndex);
      primaryDevEntry = undefined;
      if (!devInvalidStrict) {
        clinicalUnmapped.push({
          entryIndex: devEntries[0]!.entryIndex,
          resourceType: "Device",
          reason: "Device lacks usable name for cycle-log source",
          summary: summarizeResource(dRes),
        });
      }
    }
  }

  // Concept extraction helper enforcing cycle-log display/text consistency rules
  const seenDisplays = new Map<ConceptKey, string>();
  const seenTexts = new Map<ConceptKey, string>();

  const extractCycleConcept = (
    raw: unknown,
    entryIndex: number,
    resourceType: string,
    path: string,
    asObservationCode = false,
  ): { ok: true; cc: CodeableConcept } | { ok: false; reason: string } => {
    if (!isRecord(raw)) return { ok: false, reason: `${path} is not a CodeableConcept object` };
    if (strict && Object.keys(raw).some((k) => k !== "coding" && k !== "text")) {
      return { ok: false, reason: `${path} carries unsupported keys in closed cycle-log profile` };
    }
    const rawCodings = Array.isArray(raw.coding) ? raw.coding.filter(isRecord) : [];
    const rawText = typeof raw.text === "string" ? sanitizeText(raw.text, { stripControlChars: true }) : undefined;

    if (strict && raw.coding !== undefined && rawCodings.length !== 1) {
      return { ok: false, reason: `${path}.coding must carry exactly 1 Coding in closed cycle-log profile` };
    }
    if (rawCodings.length === 0) {
      if (!rawText) return { ok: false, reason: `${path} has neither coding nor text` };
      const tp = labelProblem(rawText);
      if (tp) {
        if (strict) return { ok: false, reason: `${path}.text ${tp}` };
        const trimmed = [...rawText].slice(0, LIMITS.labelMaxChars).join("").trim();
        if (!trimmed) return { ok: false, reason: `${path}.text invalid` };
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: `${path}.text`,
          reason: `${path}.text exceeded 128 chars and was truncated`,
        });
        return { ok: true, cc: { text: trimmed } };
      }
      return { ok: true, cc: { text: rawText } };
    }

    // Choose best single coding if multiple in non-strict mode
    let chosen = rawCodings[0]!;
    if (rawCodings.length > 1) {
      const preferred =
        rawCodings.find((c) => c.system === CYCLE_LOG_CS) ??
        rawCodings.find((c) => typeof c.system === "string" && typeof c.code === "string" && isBuiltinDisplayKey(conceptKey(c.system, c.code))) ??
        rawCodings.find((c) => c.system === SYS.loinc || c.system === SYS.sct) ??
        rawCodings[0]!;
      chosen = preferred;
      clinicalUnmapped.push({
        entryIndex,
        resourceType,
        path: `${path}.coding`,
        reason: `${path} carried ${rawCodings.length} codings; cycle-log preserves 1 primary coding only`,
      });
    }

    if (strict && Object.keys(chosen).some((k) => k !== "system" && k !== "code" && k !== "display")) {
      return { ok: false, reason: `${path}.coding[0] carries unsupported keys in closed cycle-log profile` };
    }
    const system = typeof chosen.system === "string" ? chosen.system.trim() : "";
    const code = typeof chosen.code === "string" ? chosen.code.trim() : "";
    const sp = systemProblem(system);
    if (sp) return { ok: false, reason: `${path}.coding[0].system ${sp}` };
    const cp = codeProblem(system, code);
    if (cp) return { ok: false, reason: `${path}.coding[0].code ${cp}` };

    const ck = conceptKey(system, code);
    const rawDisplay = typeof chosen.display === "string" ? sanitizeText(chosen.display, { stripControlChars: true }) : undefined;
    const official = builtinDisplay(ck);

    if (official !== undefined) {
      if (strict) {
        if (chosen.display !== undefined && chosen.display !== official) {
          return { ok: false, reason: `Built-in concept ${ck} carries wrong display "${String(chosen.display)}" (expected "${official}")` };
        }
        if (raw.text !== undefined) {
          return { ok: false, reason: `Built-in concept ${ck} cannot carry text in closed cycle-log profile` };
        }
      }
      return { ok: true, cc: { coding: [{ system, code }] } };
    }

    if (isBuiltinDisplayKey(ck)) {
      if (strict) {
        if (chosen.display !== undefined) {
          return { ok: false, reason: `Built-in concept ${ck} must omit display in closed cycle-log profile` };
        }
        if (raw.text !== undefined) {
          return { ok: false, reason: `Built-in concept ${ck} must omit text in closed cycle-log profile` };
        }
      }
      return { ok: true, cc: { coding: [{ system, code }] } };
    }

    // Non-built-in escape concept: preserve display & text consistently per (system, code)
    let display = rawDisplay;
    if (display !== undefined && labelProblem(display)) {
      if (strict) return { ok: false, reason: `${path}.coding[0].display ${labelProblem(display)}` };
      display = [...display].slice(0, LIMITS.labelMaxChars).join("").trim() || undefined;
    }
    let text = rawText;
    if (text !== undefined && labelProblem(text)) {
      if (strict) return { ok: false, reason: `${path}.text ${labelProblem(text)}` };
      text = [...text].slice(0, LIMITS.labelMaxChars).join("").trim() || undefined;
    }

    if (display !== undefined) {
      const prev = seenDisplays.get(ck);
      if (prev !== undefined && prev !== display) {
        if (strict) return { ok: false, reason: `Concept ${ck} carries conflicting displays ("${prev}" vs "${display}")` };
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: `${path}.coding[0].display`,
          reason: `Conflicting display "${display}" for ${ck}; unified to "${prev}"`,
        });
        display = prev;
      } else {
        seenDisplays.set(ck, display);
      }
    }
    if (text !== undefined) {
      const prev = seenTexts.get(ck);
      if (prev !== undefined && prev !== text) {
        if (strict) return { ok: false, reason: `Concept ${ck} carries conflicting text ("${prev}" vs "${text}")` };
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: `${path}.text`,
          reason: `Conflicting text "${text}" for ${ck}; unified to "${prev}"`,
        });
        text = prev;
      } else {
        seenTexts.set(ck, text);
      }
    }

    const coding: [{ system: string; code: string; display?: string }] = [
      display !== undefined ? { system, code, display } : { system, code },
    ];
    return { ok: true, cc: text !== undefined ? { coding, text } : { coding } };
  };

  // Accumulators for series
  const bleedSeen: { dt: DateTime; b: boolean; entryIndex: number }[] = [];
  const flowSeen: { dt: DateTime; f: string; entryIndex: number }[] = [];
  let bbt: Bbt | null = null;
  let skinTemp: SkinTemp | null = null;
  const custom = new Map<
    ConceptKey,
    {
      code: CodeableConcept;
      valueType: "boolean" | "coded" | "quantity" | "components";
      unit?: string;
      entries: Array<Record<string, unknown>>;
      comps?: Map<ConceptKey, CustomComponent>;
    }
  >();

  let totalFacts = 0;

  const pushSeriesEntry = (series: string, date: DateTime, value: unknown) => {
    const arr = ((model as Record<string, unknown>)[series] ??= []) as Array<Record<string, unknown>>;
    arr.push({ date, value });
    totalFacts++;
  };

  // 3. Scan clinical entries
  for (const e of refMap.entries) {
    const res = e.resource;
    if (e.resourceType === "Patient" || e.resourceType === "Device") continue;

    // 3a. Condition
    if (e.resourceType === "Condition") {
      const subjOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
      if (!subjOk) {
        skippedEntries.add(e.entryIndex);
        continue;
      }
      // Check asserter
      if (res.asserter !== undefined) {
        const asTarget = refMap.resolve(res.asserter, res);
        const isPatAsserter =
          asTarget !== undefined &&
          asTarget.resourceType === "Patient" &&
          (!patEntry || asTarget.entryIndex === patEntry.entryIndex);
        if (!isPatAsserter) {
          if (strict) {
            skippedEntries.add(e.entryIndex);
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Condition",
              path: "asserter",
              reason: "Condition.asserter must resolve to the Bundle Patient in closed cycle-log profile",
            });
            continue;
          }
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Condition",
            path: "asserter",
            reason: "Non-patient Condition.asserter normalized to self-reported Patient asserter in cycle-log",
          });
        }
      } else if (strict) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "asserter",
          reason: "Condition.asserter is required in closed cycle-log profile",
        });
        continue;
      }

      // clinicalStatus (optional, 6 R4 codes)
      let status: (typeof CONDITION_STATUS)[number] | undefined;
      if (res.clinicalStatus !== undefined) {
        const cs = res.clinicalStatus;
        const c0 = isRecord(cs) && Array.isArray(cs.coding) ? cs.coding[0] : undefined;
        const codeStr = isRecord(c0) && typeof c0.code === "string" ? c0.code : undefined;
        const strictStatusOk =
          isRecord(cs) &&
          Object.keys(cs).every((k) => k === "coding") &&
          Array.isArray(cs.coding) &&
          cs.coding.length === 1 &&
          isRecord(c0) &&
          Object.keys(c0).every((k) => k === "system" || k === "code" || k === "display") &&
          c0.system === SYS.conditionClinical &&
          codeStr !== undefined &&
          (CONDITION_STATUS as readonly string[]).includes(codeStr) &&
          (c0.display === undefined ||
            c0.display === CONDITION_STATUS_DISPLAY[codeStr as (typeof CONDITION_STATUS)[number]]);
        if (strict && !strictStatusOk) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Condition",
            path: "clinicalStatus",
            reason: "Unsupported Condition.clinicalStatus in closed cycle-log profile",
          });
          continue;
        }
        if (codeStr && (CONDITION_STATUS as readonly string[]).includes(codeStr)) {
          status = codeStr as (typeof CONDITION_STATUS)[number];
        } else {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Condition",
            path: "clinicalStatus",
            reason: `Unsupported Condition.clinicalStatus "${String(codeStr ?? "")}" omitted`,
          });
        }
      }

      // verificationStatus guard (never accept entered-in-error / refuted silently)
      if (res.verificationStatus !== undefined) {
        const vCode =
          isRecord(res.verificationStatus) &&
          Array.isArray(res.verificationStatus.coding) &&
          isRecord(res.verificationStatus.coding[0]) &&
          typeof res.verificationStatus.coding[0].code === "string"
            ? res.verificationStatus.coding[0].code
            : undefined;
        if (vCode === "entered-in-error" || vCode === "refuted") {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Condition",
            path: "verificationStatus",
            reason: `Condition.verificationStatus is "${vCode}"; excluded`,
            summary: summarizeResource(res),
          });
          continue;
        }
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "verificationStatus",
          reason: "Condition.verificationStatus not carried by cycle-log compact model",
          summary: vCode,
        });
      }

      const codeRes = extractCycleConcept(res.code, e.entryIndex, "Condition", "code");
      if (!codeRes.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "code",
          reason: `${codeRes.reason}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }

      let onset: string | undefined;
      if (res.onsetDateTime !== undefined) {
        const rawOnset = typeof res.onsetDateTime === "string" ? res.onsetDateTime.trim() : "";
        const dateOnly = !strict && rawOnset.includes("T") ? rawOnset.slice(0, 10) : rawOnset;
        const op = fhirDateProblem(dateOnly, "Condition.onsetDateTime");
        if (!op) {
          onset = dateOnly;
          if (dateOnly !== rawOnset) {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Condition",
              path: "onsetDateTime",
              reason: "Condition.onsetDateTime time-of-day truncated to calendar date",
            });
          }
        } else {
          if (strict) {
            skippedEntries.add(e.entryIndex);
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Condition",
              path: "onsetDateTime",
              reason: op,
            });
            continue;
          }
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Condition",
            path: "onsetDateTime",
            reason: `${op}; onset omitted`,
          });
        }
      }

      const kind = isCodedOnly(codeRes.cc) ? CONDITION_KIND_BY_KEY.get(codingToKey(codeRes.cc.coding[0])) : undefined;
      (model.conditions ??= []).push({
        code: kind ?? codeRes.cc,
        ...(status ? { status } : {}),
        ...(onset ? { onset } : {}),
      });
      totalFacts++;

      for (const extraKey of ["identifier", "category", "severity", "bodySite", "encounter", "abatementDateTime", "recordedDate", "recorder", "stage", "evidence", "note"]) {
        if (res[extraKey] !== undefined) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Condition",
            path: extraKey,
            reason: `Condition.${extraKey} not carried by cycle-log compact model`,
          });
        }
      }

      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      continue;
    }

    // 3b. Procedure
    if (e.resourceType === "Procedure") {
      const subjOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
      const statusOk = checkExactStatus(res, e.entryIndex, "status", "completed", "cycle-log", clinicalUnmapped);
      if (!subjOk || !statusOk) {
        skippedEntries.add(e.entryIndex);
        continue;
      }
      if ((model.procedures?.length ?? 0) >= LIMITS.maxProcedures) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Procedure",
          reason: `Procedure exceeds cycle-log maximum of ${LIMITS.maxProcedures}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }

      let rawPerf = res.performedDateTime;
      if (rawPerf === undefined && !strict && isRecord(res.performedPeriod) && typeof res.performedPeriod.start === "string") {
        rawPerf = res.performedPeriod.start;
        if (res.performedPeriod.end !== undefined) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Procedure",
            path: "performedPeriod.end",
            reason: "Procedure.performedPeriod.end not carried (mapped performedPeriod.start to performedDateTime)",
          });
        }
      }

      const dtRes = normalizeProcedureDateTime(rawPerf, strict);
      if (!dtRes.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Procedure",
          path: "performedDateTime",
          reason: `${dtRes.reason}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (dtRes.note) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Procedure",
          path: "performedDateTime",
          reason: dtRes.note,
        });
      }

      const codeRes = extractCycleConcept(res.code, e.entryIndex, "Procedure", "code");
      if (!codeRes.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Procedure",
          path: "code",
          reason: `${codeRes.reason}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }

      const kind = isCodedOnly(codeRes.cc) ? PROC_BY_CODE.get(codingToKey(codeRes.cc.coding[0])) : undefined;
      (model.procedures ??= []).push({ date: dtRes.dt, code: kind ?? codeRes.cc });
      totalFacts++;

      for (const extraKey of ["identifier", "category", "encounter", "recorder", "asserter", "performer", "location", "reasonCode", "reasonReference", "bodySite", "outcome", "note"]) {
        if (res[extraKey] !== undefined) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Procedure",
            path: extraKey,
            reason: `Procedure.${extraKey} not carried by cycle-log compact model`,
          });
        }
      }

      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      continue;
    }

    // 3c. MedicationStatement
    if (e.resourceType === "MedicationStatement") {
      const subjOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
      if (!subjOk) {
        skippedEntries.add(e.entryIndex);
        continue;
      }
      const medStatus =
        res.status === "completed" ? "taken" : res.status === "not-taken" ? "not-taken" : undefined;
      if (!medStatus) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationStatement",
          path: "status",
          reason: `MedicationStatement.status is "${String(res.status ?? "missing")}" (cycle-log only supports taken='completed' or missed='not-taken'); excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }

      const dtRes = normalizeDateTimeLoose(res.effectiveDateTime, strict);
      if (!dtRes.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationStatement",
          path: "effectiveDateTime",
          reason: `${dtRes.reason}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (dtRes.note) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationStatement",
          path: "effectiveDateTime",
          reason: dtRes.note,
        });
      }

      const medRes = extractCycleConcept(res.medicationCodeableConcept, e.entryIndex, "MedicationStatement", "medicationCodeableConcept");
      if (!medRes.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationStatement",
          path: "medicationCodeableConcept",
          reason: `${medRes.reason}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }

      let dose: MedDose | undefined;
      if (res.dosage !== undefined) {
        const dArr = Array.isArray(res.dosage) ? res.dosage : [];
        const d0 = dArr[0];
        const dr = isRecord(d0) && Array.isArray(d0.doseAndRate) ? d0.doseAndRate : [];
        const dr0 = dr[0];
        const dq = isRecord(dr0) && isRecord(dr0.doseQuantity) ? dr0.doseQuantity : undefined;
        if (strict) {
          if (
            dArr.length !== 1 ||
            !isRecord(d0) ||
            Object.keys(d0).some((k) => k !== "doseAndRate") ||
            dr.length !== 1 ||
            !isRecord(dr0) ||
            Object.keys(dr0).some((k) => k !== "doseQuantity") ||
            !dq ||
            Object.keys(dq).some((k) => k !== "value" && k !== "unit" && k !== "system" && k !== "code")
          ) {
            skippedEntries.add(e.entryIndex);
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "MedicationStatement",
              path: "dosage",
              reason: "MedicationStatement.dosage must carry 1 doseAndRate with 1 UCUM doseQuantity in closed cycle-log profile",
            });
            continue;
          }
        }
        if (dq) {
          const valRes = validateNumericValue(dq.value, LIMITS.quantityMaxScale);
          const unitRes = normalizeUcumCode(dq, strict);
          if (valRes.ok && valRes.value > 0 && unitRes.ok) {
            dose = { value: valRes.value, unit: unitRes.unit };
          } else {
            if (strict) {
              skippedEntries.add(e.entryIndex);
              const errReason = !valRes.ok
                ? valRes.reason
                : !unitRes.ok
                  ? unitRes.reason
                  : "doseQuantity must be > 0";
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "MedicationStatement",
                path: "dosage[0].doseAndRate[0].doseQuantity",
                reason: errReason,
              });
              continue;
            }
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "MedicationStatement",
              path: "dosage",
              reason: "MedicationStatement doseQuantity could not be mapped cleanly; dose omitted",
            });
          }
        } else {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "MedicationStatement",
            path: "dosage",
            reason: "MedicationStatement.dosage without doseQuantity not carried by cycle-log compact model",
          });
        }
      }

      const kind = isCodedOnly(medRes.cc) ? MEDICATION_KIND_BY_KEY.get(codingToKey(medRes.cc.coding[0])) : undefined;
      (model.medications ??= []).push({
        date: dtRes.dt,
        code: kind ?? medRes.cc,
        status: medStatus,
        ...(dose ? { dose } : {}),
      });
      totalFacts++;

      for (const extraKey of ["identifier", "basedOn", "partOf", "statusReason", "category", "context", "dateAsserted", "informationSource", "derivedFrom", "reasonCode", "reasonReference", "note"]) {
        if (res[extraKey] !== undefined) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "MedicationStatement",
            path: extraKey,
            reason: `MedicationStatement.${extraKey} not carried by cycle-log compact model`,
          });
        }
      }

      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      continue;
    }

    // 3d. Observation
    if (e.resourceType !== "Observation") continue;

    const subjOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statusOk = checkExactStatus(res, e.entryIndex, "status", "final", "cycle-log", clinicalUnmapped);
    if (!subjOk || !statusOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }

    // Check Observation.device consistency in strict mode
    if (strict) {
      const hasDevRef = res.device !== undefined;
      if (hasDevRef !== (primaryDevEntry !== undefined)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "device",
          reason: "Observation.device must reference the Bundle Device exactly when a Device entry is present",
        });
        continue;
      }
      if (hasDevRef && primaryDevEntry) {
        const resolvedDev = refMap.resolve(res.device, res);
        if (!resolvedDev || resolvedDev.entryIndex !== primaryDevEntry.entryIndex) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "device",
            reason: "Observation.device does not resolve to the Bundle Device",
          });
          continue;
        }
      }
    }

    const codeRes = extractCycleConcept(res.code, e.entryIndex, "Observation", "code", true);
    if (!codeRes.ok) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "code",
        reason: `${codeRes.reason}; excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const codeCC = codeRes.cc;
    const codeKey = ccToKey(codeCC);
    const builtinName = !isTextOnlyKey(codeKey) ? BUILTIN_OBS_BY_KEY.get(codeKey) : undefined;
    const isVitalCustom = !builtinName && !isTextOnlyKey(codeKey) && R4_VITAL_SIGN_CODES.has(codeKey);

    if (strict) {
      const expectedCat = isVitalCustom
        ? [{ coding: [{ system: VITAL_SIGNS.system, code: VITAL_SIGNS.code, display: VITAL_SIGNS.display }] }]
        : undefined;
      const catMatches =
        (expectedCat === undefined && res.category === undefined) ||
        (expectedCat !== undefined &&
          Array.isArray(res.category) &&
          res.category.length === 1 &&
          isRecord(res.category[0]) &&
          Object.keys(res.category[0]).every((k) => k === "coding") &&
          Array.isArray(res.category[0].coding) &&
          res.category[0].coding.length === 1 &&
          isRecord(res.category[0].coding[0]) &&
          res.category[0].coding[0].system === VITAL_SIGNS.system &&
          res.category[0].coding[0].code === VITAL_SIGNS.code &&
          (res.category[0].coding[0].display === undefined ||
            res.category[0].coding[0].display === VITAL_SIGNS.display));
      if (!catMatches) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "category",
          reason: `Observation.category must be vital-signs if and only if code (${codeKey}) is an R4 vital-sign custom series`,
        });
        continue;
      }
    }

    const logExtraObsFields = () => {
      for (const extraKey of [
        "identifier",
        "basedOn",
        "partOf",
        "focus",
        "encounter",
        "issued",
        "performer",
        "dataAbsentReason",
        "interpretation",
        "note",
        "bodySite",
        "method",
        "specimen",
        "referenceRange",
        "hasMember",
        "derivedFrom",
      ]) {
        if (res[extraKey] !== undefined) {
          if (!strict && extraKey === "issued") {
            structuralIgnored.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "issued",
              reason: "Observation.issued administrative timestamp ignored",
            });
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: extraKey,
              reason: `Observation.${extraKey} not carried by cycle-log compact model`,
            });
          }
        }
      }
    };

    // Interval Observations (effectivePeriod)
    if (isRecord(res.effectivePeriod)) {
      if (res.effectiveDateTime !== undefined || res.component !== undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "effectivePeriod",
          reason: "Interval Observation cannot carry effectiveDateTime or component",
        });
        continue;
      }
      if ((model.intervals?.length ?? 0) >= LIMITS.maxIntervals) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Interval exceeds cycle-log maximum of ${LIMITS.maxIntervals}; excluded`,
        });
        continue;
      }
      const rawStart = typeof res.effectivePeriod.start === "string" ? res.effectivePeriod.start.trim() : "";
      const rawEnd = typeof res.effectivePeriod.end === "string" ? res.effectivePeriod.end.trim() : "";
      const start = !strict && rawStart.length > 10 ? rawStart.slice(0, 10) : rawStart;
      const end = !strict && rawEnd.length > 10 ? rawEnd.slice(0, 10) : rawEnd;
      const sp = calendarDateProblem(start);
      const ep = calendarDateProblem(end);
      if (sp || ep || end < start) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "effectivePeriod",
          reason: sp ?? ep ?? `effectivePeriod.end (${end}) precedes start (${start})`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (!strict && (start !== rawStart || end !== rawEnd)) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "effectivePeriod",
          reason: "Time-of-day on effectivePeriod truncated to calendar dates",
        });
      }
      const valRes = extractCycleConcept(res.valueCodeableConcept, e.entryIndex, "Observation", "valueCodeableConcept");
      if (!valRes.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueCodeableConcept",
          reason: `${valRes.reason}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (R4_VITAL_SIGN_CODES.has(codeKey)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "code",
          reason: "Vital-sign LOINC codes cannot be used as cycle-log intervals",
        });
        continue;
      }
      const valKey = ccToKey(valRes.cc);
      const ivKind = isCodedOnly(codeCC) && isCodedOnly(valRes.cc) ? IV_BY_PAIR.get(`${codeKey} ${valKey}`) : undefined;
      const iv: Interval = ivKind
        ? { kind: ivKind, start, end }
        : { code: codeCC, value: valRes.cc, start, end };
      (model.intervals ??= []).push(iv);
      totalFacts++;
      logExtraObsFields();
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      continue;
    }

    // Dated Observations (effectiveDateTime)
    const dtRes = normalizeDateTimeLoose(res.effectiveDateTime, strict);
    if (!dtRes.ok) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: `${dtRes.reason}; excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const dt = dtRes.dt;
    if (dtRes.note) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: dtRes.note,
      });
    }

    // Check screening questions (LOINC)
    const question = !isTextOnlyKey(codeKey) ? QUESTION_BY_CODE.get(codeKey) : undefined;
    if (question) {
      if (res.component !== undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "component",
          reason: "Screening answer Observation cannot carry component",
        });
        continue;
      }
      if (isCodedQuestion(question)) {
        const valRes = extractCycleConcept(res.valueCodeableConcept, e.entryIndex, "Observation", "valueCodeableConcept");
        if (!valRes.ok) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "valueCodeableConcept",
            reason: `${valRes.reason}; excluded`,
            summary: summarizeResource(res),
          });
          continue;
        }
        const vk = ccToKey(valRes.cc);
        const ans = isCodedOnly(valRes.cc) ? answerNames(question).find((a) => answerKey(question, a) === vk) : undefined;
        (model.answers ??= []).push({ date: dt, question, value: (ans ?? valRes.cc) as never });
        totalFacts++;
      } else {
        const qDef = QUESTIONS[question] as { code: ConceptKey; unit: string; range: readonly [number, number] };
        if (!isRecord(res.valueQuantity)) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "valueQuantity",
            reason: `Numeric question ${question} missing valueQuantity`,
          });
          continue;
        }
        const unitRes = normalizeUcumCode(res.valueQuantity, strict);
        const valRes = validateNumericValue(res.valueQuantity.value, 0);
        if (
          !unitRes.ok ||
          unitRes.unit !== qDef.unit ||
          !valRes.ok ||
          valRes.value < qDef.range[0] ||
          valRes.value > qDef.range[1]
        ) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "valueQuantity",
            reason: `Numeric answer for ${question} must be integer ${qDef.range[0]}..${qDef.range[1]} in "${qDef.unit}"`,
            summary: summarizeResource(res),
          });
          continue;
        }
        (model.answers ??= []).push({ date: dt, question, value: valRes.value as never });
        totalFacts++;
      }
      logExtraObsFields();
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      continue;
    }

    // Built-in series Observations
    const isTempObs =
      builtinName === "bbt" || builtinName === "skinTempDeviation" || builtinName === "skinTempAbsolute";
    if (res.component !== undefined && builtinName && !isTempObs) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "component",
        reason: `Component not allowed on built-in ${builtinName} Observation`,
      });
      continue;
    }

    if (builtinName === "bleeding") {
      if (typeof res.valueBoolean !== "boolean") {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueBoolean",
          reason: "menstrual-bleeding Observation missing valueBoolean",
        });
        continue;
      }
      bleedSeen.push({ dt, b: res.valueBoolean, entryIndex: e.entryIndex });
    } else if (builtinName === "flow") {
      const valRes = extractCycleConcept(res.valueCodeableConcept, e.entryIndex, "Observation", "valueCodeableConcept");
      if (!valRes.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueCodeableConcept",
          reason: `${valRes.reason}; excluded`,
        });
        continue;
      }
      const vk = ccToKey(valRes.cc);
      const flowName = isCodedOnly(valRes.cc) ? FLOW_NAME_BY_KEY.get(vk) : undefined;
      if (flowName) {
        flowSeen.push({ dt, f: flowName, entryIndex: e.entryIndex });
      } else {
        pushSeriesEntry("bleeding", dt, valRes.cc);
      }
    } else if (builtinName === "pain") {
      if (!isRecord(res.valueQuantity)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueQuantity", reason: "Pain Observation missing valueQuantity" });
        continue;
      }
      const u = normalizeUcumCode(res.valueQuantity, strict);
      const v = validateNumericValue(res.valueQuantity.value, 0);
      if (!u.ok || u.unit !== "{score}" || !v.ok || v.value < 0 || v.value > 10) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueQuantity", reason: "Pain must be integer 0..10 in '{score}'" });
        continue;
      }
      pushSeriesEntry("pain", dt, v.value);
    } else if (builtinName === "volume") {
      if (!isRecord(res.valueQuantity)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueQuantity", reason: "Volume Observation missing valueQuantity" });
        continue;
      }
      const u = normalizeUcumCode(res.valueQuantity, strict);
      const v = validateNumericValue(res.valueQuantity.value, 0);
      if (!u.ok || u.unit !== "mL" || !v.ok || v.value < 0 || v.value > VOLUME_MAX_ML) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueQuantity", reason: `Menstrual fluid volume must be integer 0..${VOLUME_MAX_ML} mL` });
        continue;
      }
      pushSeriesEntry("volume", dt, v.value);
    } else if (builtinName === "sleep") {
      if (!isRecord(res.valueQuantity)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueQuantity", reason: "Sleep Observation missing valueQuantity" });
        continue;
      }
      const u = normalizeUcumCode(res.valueQuantity, strict);
      const v = validateNumericValue(res.valueQuantity.value, 0);
      if (!u.ok || u.unit !== "min" || !v.ok || v.value < 0 || v.value > SLEEP_MAX_MIN) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueQuantity", reason: `Sleep duration must be integer 0..${SLEEP_MAX_MIN} min` });
        continue;
      }
      pushSeriesEntry("sleep", dt, v.value);
    } else if (builtinName === "symptom") {
      const valRes = extractCycleConcept(res.valueCodeableConcept, e.entryIndex, "Observation", "valueCodeableConcept");
      if (!valRes.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueCodeableConcept", reason: `${valRes.reason}; excluded` });
        continue;
      }
      const kind = isCodedOnly(valRes.cc) ? SYMPTOM_KIND_BY_KEY.get(codingToKey(valRes.cc.coding[0])) : undefined;
      pushSeriesEntry("symptoms", dt, kind ?? valRes.cc);
    } else if (builtinName === "pill") {
      if (typeof res.valueBoolean !== "boolean") {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueBoolean", reason: "Pill Observation missing valueBoolean" });
        continue;
      }
      pushSeriesEntry("pill", dt, res.valueBoolean ? "taken" : "missed");
    } else if (isTempObs) {
      if (!isRecord(res.valueQuantity)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueQuantity", reason: `${builtinName} missing valueQuantity` });
        continue;
      }
      const u = normalizeUcumCode(res.valueQuantity, strict);
      const v = validateNumericValue(res.valueQuantity.value, 2);
      if (!u.ok || (u.unit !== "Cel" && u.unit !== "[degF]") || !v.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueQuantity", reason: `${builtinName} requires Cel or [degF] with <= 2 decimals` });
        continue;
      }
      const tempUnit = u.unit as "Cel" | "[degF]";
      const bounds =
        builtinName === "bbt"
          ? BBT_RANGE[tempUnit]
          : SKIN_TEMP_RANGE[builtinName === "skinTempDeviation" ? "deviation" : "absolute"][tempUnit];
      if (v.value < bounds[0] || v.value > bounds[1]) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueQuantity", reason: `${builtinName} ${v.value} ${tempUnit} outside bounds ${bounds[0]}..${bounds[1]}` });
        continue;
      }

      let excluded = false;
      let excludeReason: ExcludeReason | CodeableConcept | undefined;
      let compErr = false;
      if (res.component !== undefined) {
        const comps = Array.isArray(res.component) ? res.component : [];
        if (comps.length < 1 || comps.length > 2) {
          compErr = true;
          clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "component", reason: "Temperature exclusion component must have 1..2 entries" });
        } else {
          for (const cp of comps) {
            if (!isRecord(cp)) { compErr = true; continue; }
            const cRes = extractCycleConcept(cp.code, e.entryIndex, "Observation", "component.code");
            if (!cRes.ok) { compErr = true; clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "component.code", reason: cRes.reason }); continue; }
            const ck = ccToKey(cRes.cc);
            if (ck === keyOf(EXCLUDED_COMP) && cp.valueBoolean === true) {
              excluded = true;
            } else if (ck === keyOf(EXCLUDE_REASON_COMP) && cp.valueCodeableConcept !== undefined) {
              const rRes = extractCycleConcept(cp.valueCodeableConcept, e.entryIndex, "Observation", "component.valueCodeableConcept");
              if (!rRes.ok) { compErr = true; clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "component.valueCodeableConcept", reason: rRes.reason }); continue; }
              excludeReason = (isCodedOnly(rRes.cc) ? EXCLUDE_REASON_BY_KEY.get(codingToKey(rRes.cc.coding[0])) : undefined) ?? rRes.cc;
            } else {
              compErr = true;
              clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "component", reason: `Unexpected temperature component ${ck}` });
            }
          }
          if (!excluded) {
            compErr = true;
            clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "component", reason: "Temperature exclusion component missing reading-excluded=true" });
          }
        }
      }
      if (compErr) {
        skippedEntries.add(e.entryIndex);
        continue;
      }

      const entryObj: TempEntry = {
        date: dt,
        value: v.value,
        ...(excluded ? { excluded: true, ...(excludeReason !== undefined ? { excludeReason } : {}) } : {}),
      };
      if (builtinName === "bbt") {
        if (!bbt) bbt = { unit: tempUnit, entries: [] };
        else if (bbt.unit !== tempUnit) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueQuantity", reason: `BBT unit "${tempUnit}" disagrees with earlier BBT unit "${bbt.unit}"; excluded` });
          continue;
        }
        bbt.entries.push(entryObj);
        totalFacts++;
      } else {
        const kind = builtinName === "skinTempDeviation" ? "deviation" : "absolute";
        if (!skinTemp) skinTemp = { kind, unit: tempUnit, entries: [] };
        else if (skinTemp.kind !== kind || skinTemp.unit !== tempUnit) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueQuantity", reason: "Skin temperature readings disagree on kind or unit; excluded" });
          continue;
        }
        skinTemp.entries.push(entryObj);
        totalFacts++;
      }
    } else if (builtinName && (CODED_SERIES as readonly string[]).includes(builtinName)) {
      const valRes = extractCycleConcept(res.valueCodeableConcept, e.entryIndex, "Observation", "valueCodeableConcept");
      if (!valRes.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueCodeableConcept", reason: `${valRes.reason}; excluded` });
        continue;
      }
      const vk = ccToKey(valRes.cc);
      const s = builtinName as (typeof CODED_SERIES)[number];
      const li = isCodedOnly(valRes.cc) ? (LEVELS[s] as readonly string[]).indexOf(vk) : -1;
      pushSeriesEntry(s, dt, li >= 0 ? LEVEL_NAMES[s][li] : valRes.cc);
    } else if (builtinName) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: `Built-in interval code ${codeKey} requires effectivePeriod rather than effectiveDateTime`,
      });
      continue;
    } else {
      // Custom series (boolean / coded / quantity / components)
      const valKindOf = (x: Record<string, unknown>): "boolean" | "coded" | "quantity" | null =>
        typeof x.valueBoolean === "boolean"
          ? "boolean"
          : x.valueCodeableConcept !== undefined
            ? "coded"
            : x.valueQuantity !== undefined
              ? "quantity"
              : null;

      if (res.component !== undefined) {
        const comps = Array.isArray(res.component) ? res.component : [];
        if (valKindOf(res) !== null || comps.length === 0 || comps.length > LIMITS.maxComponents) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "component",
            reason: "Custom multi-component Observation must carry 1..16 components and no top-level value",
          });
          continue;
        }
        let series = custom.get(codeKey);
        if (!series) {
          if (custom.size >= LIMITS.maxCustomSeries) {
            skippedEntries.add(e.entryIndex);
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              reason: `Custom series exceeds cycle-log maximum of ${LIMITS.maxCustomSeries}; excluded`,
              summary: summarizeResource(res),
            });
            continue;
          }
          series = { code: codeCC, valueType: "components", entries: [], comps: new Map() };
          custom.set(codeKey, series);
        }
        if (series.valueType !== "components") {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            reason: `Custom series ${codeKey} mixes value types; excluded`,
          });
          continue;
        }

        const seenCompKeys = new Set<ConceptKey>();
        const compVals: CustomComponentValue[] = [];
        let compBad = false;
        const vsProf = VITAL_SIGN_PROFILES[codeKey];

        for (const rawComp of comps) {
          if (!isRecord(rawComp)) { compBad = true; continue; }
          const kcRes = extractCycleConcept(rawComp.code, e.entryIndex, "Observation", "component.code");
          const vt = valKindOf(rawComp);
          if (!kcRes.ok || !vt) {
            compBad = true;
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component",
              reason: !kcRes.ok ? kcRes.reason : "Component missing supported value (boolean/CodeableConcept/Quantity)",
            });
            continue;
          }
          const kc = ccToKey(kcRes.cc);
          if (seenCompKeys.has(kc)) {
            compBad = true;
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component",
              reason: `Duplicate component code ${kc} in single Observation`,
            });
            continue;
          }
          let val: boolean | CodeableConcept | number;
          let unit: string | undefined;
          if (vt === "boolean") {
            val = rawComp.valueBoolean as boolean;
          } else if (vt === "coded") {
            const vcRes = extractCycleConcept(rawComp.valueCodeableConcept, e.entryIndex, "Observation", "component.valueCodeableConcept");
            if (!vcRes.ok) { compBad = true; clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "component.valueCodeableConcept", reason: vcRes.reason }); continue; }
            val = vcRes.cc;
          } else {
            if (!isRecord(rawComp.valueQuantity)) { compBad = true; continue; }
            const uRes = normalizeUcumCode(rawComp.valueQuantity, strict);
            const vRes = validateNumericValue(rawComp.valueQuantity.value, LIMITS.quantityMaxScale);
            if (!uRes.ok || !vRes.ok) {
              compBad = true;
              const errReason = !uRes.ok ? uRes.reason : (!vRes.ok ? vRes.reason : "Invalid quantity");
              clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "component.valueQuantity", reason: errReason });
              continue;
            }
            if (isVitalCustom && !UCUM_VITALS_SET.has(uRes.unit)) {
              compBad = true;
              clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "component.valueQuantity", reason: `Vital-sign component unit "${uRes.unit}" not in ucum-vitals-common` });
              continue;
            }
            const reqUnits = vsProf?.components?.[kc];
            if (reqUnits && !reqUnits.includes(uRes.unit)) {
              compBad = true;
              clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "component.valueQuantity", reason: `Vital-sign component ${kc} requires unit ${reqUnits.join("/")}` });
              continue;
            }
            val = vRes.value;
            unit = uRes.unit;
          }

          const existingDef = series.comps!.get(kc);
          if (!existingDef) {
            if (series.comps!.size >= LIMITS.maxComponents) {
              compBad = true;
              clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "component", reason: `Custom series ${codeKey} exceeds max ${LIMITS.maxComponents} components` });
              continue;
            }
            const newDef: CustomComponent =
              vt === "quantity"
                ? { code: kcRes.cc, valueType: "quantity", unit: unit! }
                : { code: kcRes.cc, valueType: vt };
            series.comps!.set(kc, newDef);
          } else if (
            existingDef.valueType !== vt ||
            (existingDef.valueType === "quantity" && existingDef.unit !== unit)
          ) {
            compBad = true;
            clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "component", reason: `Component ${kc} mixes value types or units` });
            continue;
          }
          seenCompKeys.add(kc);
          compVals.push({ code: kcRes.cc, value: val } as CustomComponentValue);
        }

        if (compBad || compVals.length === 0) {
          skippedEntries.add(e.entryIndex);
          continue;
        }
        series.entries.push({ date: dt, components: compVals } as unknown as Record<string, unknown>);
        totalFacts++;
      } else {
        const vt = valKindOf(res);
        if (!vt) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "value[x]",
            reason: `Observation (${codeKey}) carries unsupported or missing value[x] (cycle-log supports valueBoolean, valueCodeableConcept, valueQuantity, or component[]); excluded`,
            summary: summarizeResource(res),
          });
          continue;
        }

        const vsProf = VITAL_SIGN_PROFILES[codeKey];
        if (vsProf?.components) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "component",
            reason: `R4 vital sign ${codeKey} requires component[] readings`,
          });
          continue;
        }

        let val: boolean | CodeableConcept | number;
        let unit: string | undefined;
        if (vt === "boolean") {
          if (vsProf?.units) {
            skippedEntries.add(e.entryIndex);
            clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueBoolean", reason: `Vital sign ${codeKey} requires valueQuantity` });
            continue;
          }
          val = res.valueBoolean as boolean;
        } else if (vt === "coded") {
          if (vsProf?.units) {
            skippedEntries.add(e.entryIndex);
            clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueCodeableConcept", reason: `Vital sign ${codeKey} requires valueQuantity` });
            continue;
          }
          const vcRes = extractCycleConcept(res.valueCodeableConcept, e.entryIndex, "Observation", "valueCodeableConcept");
          if (!vcRes.ok) {
            skippedEntries.add(e.entryIndex);
            clinicalUnmapped.push({ entryIndex: e.entryIndex, resourceType: "Observation", path: "valueCodeableConcept", reason: vcRes.reason });
            continue;
          }
          val = vcRes.cc;
        } else {
          if (!isRecord(res.valueQuantity)) {
            skippedEntries.add(e.entryIndex);
            continue;
          }
          const uRes = normalizeUcumCode(res.valueQuantity, strict);
          const vRes = validateNumericValue(res.valueQuantity.value, LIMITS.quantityMaxScale);
          if (!uRes.ok || !vRes.ok) {
            skippedEntries.add(e.entryIndex);
            const errReason = !uRes.ok ? uRes.reason : (!vRes.ok ? vRes.reason : "Invalid quantity");
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "valueQuantity",
              reason: errReason,
              summary: summarizeResource(res),
            });
            continue;
          }
          if (vsProf?.units && !vsProf.units.includes(uRes.unit)) {
            skippedEntries.add(e.entryIndex);
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "valueQuantity",
              reason: `Vital sign ${codeKey} requires unit ${vsProf.units.join("/")} (got "${uRes.unit}")`,
            });
            continue;
          }
          val = vRes.value;
          unit = uRes.unit;
        }

        let series = custom.get(codeKey);
        if (!series) {
          if (custom.size >= LIMITS.maxCustomSeries) {
            skippedEntries.add(e.entryIndex);
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              reason: `Custom series exceeds cycle-log maximum of ${LIMITS.maxCustomSeries}; excluded`,
              summary: summarizeResource(res),
            });
            continue;
          }
          series = { code: codeCC, valueType: vt, unit, entries: [] };
          custom.set(codeKey, series);
        }
        if (series.valueType !== vt || (vt === "quantity" && series.unit !== unit)) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            reason: `Custom series ${codeKey} mixes value types or units; excluded`,
          });
          continue;
        }
        series.entries.push({ date: dt, value: val });
        totalFacts++;
      }
    }

    logExtraObsFields();
    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);
  }

  // 4. Pair bleeding & flow facts at each exact DateTime
  const bleedGroups = new Map<
    DateTime,
    { dt: DateTime; f: number; t: number; none: number; levels: { f: string; entryIndex: number }[] }
  >();
  const getBleedGroup = (dt: DateTime) => {
    let g = bleedGroups.get(dt);
    if (!g) {
      g = { dt, f: 0, t: 0, none: 0, levels: [] };
      bleedGroups.set(dt, g);
    }
    return g;
  };
  for (const x of bleedSeen) {
    const g = getBleedGroup(x.dt);
    if (x.b) g.t++;
    else g.f++;
  }
  for (const x of flowSeen) {
    const g = getBleedGroup(x.dt);
    if (x.f === "flow-none") g.none++;
    else g.levels.push({ f: x.f, entryIndex: x.entryIndex });
  }
  for (const g of bleedGroups.values()) {
    let fCount = g.f;
    let tCount = g.t;
    let noneCount = g.none;
    const keptLevels = [...g.levels];

    if (noneCount > fCount) {
      if (strict) {
        clinicalUnmapped.push({
          resourceType: "Observation",
          path: "valueCodeableConcept",
          reason: `flow-none Observation without matching menstrual-bleeding=false on ${datePart(g.dt)}`,
        });
        noneCount = fCount;
      } else {
        // In non-strict mode, flow-none logically implies no bleeding
        fCount = noneCount;
      }
    }
    if (keptLevels.length > tCount) {
      if (strict) {
        clinicalUnmapped.push({
          resourceType: "Observation",
          path: "valueCodeableConcept",
          reason: `menstrual-flow Observation without matching menstrual-bleeding=true on ${datePart(g.dt)}`,
        });
        keptLevels.length = tCount;
      } else {
        // In non-strict mode, a flow level (spotting/light/moderate/heavy) logically implies bleeding=true
        // unless menstrual-bleeding=false explicitly contradicts it with zero true facts
        if (fCount > 0 && tCount === 0) {
          for (const lvl of keptLevels) {
            clinicalUnmapped.push({
              entryIndex: lvl.entryIndex,
              resourceType: "Observation",
              path: "valueCodeableConcept",
              reason: `Contradictory menstrual-flow (${lvl.f}) with menstrual-bleeding=false on ${datePart(g.dt)}; excluded`,
            });
          }
          keptLevels.length = 0;
        } else {
          tCount = keptLevels.length;
        }
      }
    }
    const states: Bleeding[] = [
      ...Array(noneCount).fill("flow-none"),
      ...Array(Math.max(0, fCount - noneCount)).fill("no-bleeding"),
      ...(keptLevels.map((l) => l.f) as Bleeding[]),
      ...Array(Math.max(0, tCount - keptLevels.length)).fill("bleeding"),
    ];
    for (const st of states) {
      if ((BLEEDING as readonly string[]).includes(st)) {
        pushSeriesEntry("bleeding", g.dt, st);
      }
    }
  }

  if (bbt) model.bbt = bbt;
  if (skinTemp) model.skinTemp = skinTemp;
  if (custom.size > 0) {
    model.custom = [...custom.values()]
      .filter((c) => c.entries.length > 0)
      .map((c) => {
        if (c.valueType === "components") {
          return {
            code: c.code,
            valueType: "components" as const,
            components: [...c.comps!.values()],
            entries: c.entries as unknown as CustomComponentsEntry[],
          };
        }
        if (c.valueType === "boolean") {
          return {
            code: c.code,
            valueType: "boolean" as const,
            entries: c.entries as { date: DateTime; value: boolean }[],
          };
        }
        if (c.valueType === "coded") {
          return {
            code: c.code,
            valueType: "coded" as const,
            entries: c.entries as { date: DateTime; value: CodeableConcept }[],
          };
        }
        return {
          code: c.code,
          valueType: "quantity" as const,
          unit: c.unit!,
          entries: c.entries as { date: DateTime; value: number }[],
        };
      });
  }

  // Sweep remaining unmapped entries
  const reportedUnmappedIndices = new Set(
    clinicalUnmapped.filter((u) => u.entryIndex !== undefined).map((u) => u.entryIndex!),
  );
  for (const e of refMap.entries) {
    if (mappedEntries.has(e.entryIndex) || skippedEntries.has(e.entryIndex) || reportedUnmappedIndices.has(e.entryIndex)) {
      continue;
    }
    checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
    clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: e.resourceType,
      reason: `Resource ${e.resourceType} is not supported by cycle-log compact model`,
      summary: summarizeResource(e.resource),
    });
  }

  // Validate projected CycleLog model against exact domain rules (date span <= 10,000 days, facts <= 20,000, etc.)
  const modelErrs = validateCycleLogModel(model);
  if (modelErrs.length > 0) {
    for (const err of modelErrs.slice(0, 10)) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: err.path,
        reason: `Cycle-log domain constraint: ${err.message}`,
      });
    }
  }

  // Strict closed-profile audit
  if (strict) {
    auditStrictClosedProfile(bundle, refMap, clinicalUnmapped);
    if (clinicalUnmapped.length > 0 || skippedEntries.size > 0 || mappedEntries.size < sourceEntries) {
      const preview = clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      throw new FromBundleStrictError(
        `Strict SHC2 cycle-log projection refused (${clinicalUnmapped.length} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${preview || "unmapped entries present"}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
  }

  if (modelErrs.length > 0) {
    throw new Error(
      `Projected cycle-log model failed validation: ${modelErrs.slice(0, 5).map((e) => `${e.path}: ${e.message}`).join("; ")}`,
    );
  }

  const normalized = normalizeCycleLogModel(model);
  const closedBundle = toBundle(normalized) as Shc2CycleLogBundle;

  return {
    codecName: "cycle-log",
    igLabel: "HL7 FHIR R4 Menstrual Cycle & Symptom Log (SHC2 Cycle-Log)",
    model: { bundle: closedBundle },
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const CYCLE_LOG_FROM_BUNDLE: FromBundleProcessor<Shc2CycleLogCardContents> = {
  codecName: "cycle-log",
  igLabel: "HL7 FHIR R4 Menstrual Cycle & Symptom Log (SHC2 Cycle-Log)",
  canProject,
  fromBundle,
};
