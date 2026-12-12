// Sender-side HL7 FHIR R4 Eye Care Exam & VisionPrescription Bundle -> closed `Shc2EyeExamCardContents` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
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
  type CompactCodeableConcept,
  type FhirResource,
  type FromBundleIgnoredItem,
  type FromBundleProcessor,
  type FromBundleResult,
  type FromBundleUnmappedItem,
  type IndexedBundleEntry,
  type SinglePatientScopeOk,
  type SinglePatientScopeResult,
} from "../../src/from-bundle.ts";
import type {
  AdministrativeGender,
  Shc2EyeExamBodySite,
  Shc2EyeExamBodyStructure,
  Shc2EyeExamBundle,
  Shc2EyeExamBundleEntry,
  Shc2EyeExamCardContents,
  Shc2EyeExamCodeableConcept,
  Shc2EyeExamCondition,
  Shc2EyeExamDurationUnit,
  Shc2EyeExamEyeSide,
  Shc2EyeExamLensSpec,
  Shc2EyeExamMedicationStatement,
  Shc2EyeExamObservation,
  Shc2EyeExamOrganization,
  Shc2EyeExamPatient,
  Shc2EyeExamPdComponent,
  Shc2EyeExamPractitioner,
  Shc2EyeExamPrism,
  Shc2EyeExamPrismBase,
  Shc2EyeExamRefractionComponent,
  Shc2EyeExamTargetIopGoal,
  Shc2EyeExamVisionPrescription,
} from "./types.ts";

/** Canonical URL of the closed SHC2 Eye-Exam Bundle profile that enables strict zero-loss projection opt-in. */
export const SHC2_EYE_EXAM_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-bundle";
const PROF_PATIENT = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-patient";
const PROF_PRACTITIONER = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-practitioner";
const PROF_ORGANIZATION = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-organization";
const PROF_BODY_STRUCTURE = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-body-structure";
const PROF_CONDITION = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-condition";
const PROF_MED_STMT = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-medication-statement";
const PROF_GOAL = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-target-iop-goal";
const PROF_PACHY = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-pachymetry-obs";
const PROF_IOP = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-iop-obs";
const PROF_VA = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-va-obs";
const PROF_CD = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-cup-disc-obs";
const PROF_VF = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-vf-obs";
const PROF_RNFL = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rnfl-obs";
const PROF_REFRACTION = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-refraction-obs";
const PROF_VISION_RX = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-vision-prescription";
const PROF_PD = "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-pd-obs";

const EXT_RX_EXPIRATION =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration";
const EXT_DAR = "http://hl7.org/fhir/StructureDefinition/data-absent-reason";
const EXT_BODY_SITE = "http://hl7.org/fhir/StructureDefinition/bodySite";

const LOINC = "http://loinc.org";
const SNOMED = "http://snomed.info/sct";
const UCUM = "http://unitsofmeasure.org";
const OBS_CAT = "http://terminology.hl7.org/CodeSystem/observation-category";
const COND_CLIN = "http://terminology.hl7.org/CodeSystem/condition-clinical";
const COND_VER = "http://terminology.hl7.org/CodeSystem/condition-ver-status";
const COND_CAT = "http://terminology.hl7.org/CodeSystem/condition-category";
const PRODUCT_SYSTEM = "http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct";
const US_NPI = "http://hl7.org/fhir/sid/us-npi";
const EYE_CS = "https://lab.smarthealth.cards/CodeSystem/eye-exam";

/** Optional projection settings for `fromBundle`. */
export interface EyeExamFromBundleOptions {
  /**
   * When `true` (or automatically when `Bundle.meta.profile` declares `SHC2_EYE_EXAM_BUNDLE_PROFILE`),
   * refuse with `FromBundleStrictError` if any clinical field, entry, extension, or contained
   * resource would be dropped or unmapped.
   */
  strict?: boolean;
}

/** Structured error thrown by `fromBundle` in strict mode when unmapped/unsupported content is present. */
export class FromBundleStrictError extends Error {
  readonly codecName = "eye-exam";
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

const VALID_GENDERS = new Set<AdministrativeGender>(["male", "female", "other", "unknown"]);
const VALID_PRISM_BASES = new Set<Shc2EyeExamPrismBase>(["up", "down", "in", "out"]);
const VALID_EYE_SIDES = new Set<Shc2EyeExamEyeSide>(["right", "left"]);
const VALID_DURATION_UNITS = new Set<Shc2EyeExamDurationUnit>(["d", "wk", "mo", "a"]);

const IOP_LOINC_OD = "79892-6";
const IOP_LOINC_OS = "79893-4";
const IOP_CODES = new Set([IOP_LOINC_OD, IOP_LOINC_OS, "56844-4", "41633-9", "41633001"]);

const PACHY_LOINC_OD = "79825-6";
const PACHY_LOINC_OS = "79826-4";
const PACHY_CODES = new Set([PACHY_LOINC_OD, PACHY_LOINC_OS, "422162007"]);

const VA_UNCORR_LOINC_OD = "79882-7";
const VA_UNCORR_LOINC_OS = "79883-5";
const VA_UNCORR_SNOMED = new Set(["386708005", "422673001", "251739003"]);

const VA_HABITUAL_SNOMED = "397536007";

const VA_CORR_LOINC_OD = "79880-1";
const VA_CORR_LOINC_OS = "79881-9";
const VA_CORR_SNOMED = new Set(["419775003"]);

const REFRACTION_SNOMED = "251794006";
const REFRACTION_SPHERE_SNOMED = "251795007";
const REFRACTION_CYL_SNOMED = "251797004";
const REFRACTION_AXIS_SNOMED = "251799001";

const CD_LOINC_OD = "71485-7";
const CD_LOINC_OS = "71484-0";
const CD_CODES = new Set([CD_LOINC_OD, CD_LOINC_OS, "251773006"]);

const VF_MD_CODES = new Set(["vf-mean-deviation", "422859007"]);
const VF_PSD_CODES = new Set(["vf-pattern-std-dev", "421362004"]);
const RNFL_CODES = new Set(["oct-rnfl-avg-thickness"]);
const PD_CODES = new Set(["8639-7"]);

const OD_SNOMED_CODES = new Set(["1290032005", "18944008", "362502000", "24028007"]);
const OS_SNOMED_CODES = new Set(["1290031003", "8966001", "362503005", "7771000"]);
const EYE_LOCATION_SNOMED_CODES = new Set([
  "244486005",
  "81745001",
  "1290032005",
  "1290031003",
  "18944008",
  "8966001",
  "362502000",
  "362503005",
]);

const BUILTIN_CONFIRMED_DX: Record<string, string> = {
  "77075001": "Primary open angle glaucoma",
  "392288006": "Primary angle-closure glaucoma",
  "50485007": "Low tension glaucoma",
  "95717004": "Secondary glaucoma",
  "4210003": "Ocular hypertension",
};

const BUILTIN_TONOMETRY: Record<string, { display: string; text?: string }> = {
  "389152008": { display: "Goldmann applanation tonometry" },
  "1286870002": { display: "Rebound tonometry", text: "iCare rebound tonometry" },
  "252803002": { display: "Applanation tonometry", text: "Tono-Pen applanation tonometry" },
  "389150000": { display: "Non-contact tonometry" },
  "252804008": { display: "Pneumatic tonometry" },
  "389151001": { display: "Perkins applanation tonometry" },
};

const EYE_CC_OPTS = {
  maxCodings: 4,
  maxSystem: 128,
  maxCode: 64,
  maxDisplay: 128,
  maxText: 160,
  stripControlChars: true,
} as const;

const POW10_X1000 = [
  1000, 1023, 1047, 1072, 1096, 1122, 1148, 1175, 1202, 1230, 1259, 1288, 1318, 1349, 1380,
  1413, 1445, 1479, 1514, 1549, 1585, 1622, 1660, 1698, 1738, 1778, 1820, 1862, 1905, 1950,
  1995, 2042, 2089, 2138, 2188, 2239, 2291, 2344, 2399, 2455, 2512, 2570, 2630, 2692, 2754,
  2818, 2884, 2951, 3020, 3090, 3162, 3236, 3311, 3388, 3467, 3548, 3631, 3715, 3802, 3890,
  3981, 4074, 4169, 4266, 4365, 4467, 4571, 4677, 4786, 4898, 5012, 5129, 5248, 5370, 5495,
  5623, 5754, 5888, 6026, 6166, 6310, 6457, 6607, 6761, 6918, 7079, 7244, 7413, 7586, 7762,
  7943, 8128, 8318, 8511, 8710, 8913, 9120, 9333, 9550, 9772,
] as const;

const SNELLEN_LANDMARKS: Record<number, string> = {
  [-30]: "20/10",
  [-20]: "20/12.5",
  [-10]: "20/16",
  0: "20/20",
  10: "20/25",
  18: "20/30",
  20: "20/32",
  30: "20/40",
  40: "20/50",
  48: "20/60",
  50: "20/63",
  54: "20/70",
  60: "20/80",
  70: "20/100",
  80: "20/125",
  88: "20/150",
  90: "20/160",
  100: "20/200",
  110: "20/250",
  120: "20/320",
  130: "20/400",
  140: "20/500",
  150: "20/630",
  160: "20/800",
  170: "20/1000",
};

function computeSnellen(logmarH: number): string {
  if (logmarH in SNELLEN_LANDMARKS) return SNELLEN_LANDMARKS[logmarH]!;
  if (logmarH >= 180 && logmarH <= 214) return "CF";
  if (logmarH >= 215 && logmarH <= 254) return "HM";
  if (logmarH >= 255 && logmarH <= 289) return "LP";
  if (logmarH >= 290 && logmarH <= 300) return "NLP";
  const shifted = logmarH + 100;
  const rem = shifted % 100;
  const mant = POW10_X1000[rem]!;
  const denom =
    logmarH < 0
      ? Math.floor((2 * mant + 500) / 1000)
      : logmarH < 100
        ? Math.floor((20 * mant + 500) / 1000)
        : Math.floor((200 * mant + 500) / 1000);
  return `20/${denom}`;
}

function declaresClosedEyeProfile(bundle: FhirResource): boolean {
  if (!isRecord(bundle.meta) || !Array.isArray(bundle.meta.profile)) return false;
  return bundle.meta.profile.some((p) => p === SHC2_EYE_EXAM_BUNDLE_PROFILE);
}

function daysSince1900(isoDate: string): number {
  const [y, m, d] = isoDate.split("-").map(Number);
  return Math.round((Date.UTC(y!, m! - 1, d!) - Date.UTC(1900, 0, 1)) / 86_400_000);
}

function formatScaled(units: number, scale: number): number {
  if (units === 0) return 0;
  if (scale === 1) return units;
  return Number((units / scale).toFixed(scale === 10 ? 1 : 2));
}

interface ParsedVisitTime {
  date: string;
  dateDays: number;
  hasTime: boolean;
  timeMin: number;
  tzQ15: number;
  canonical: string;
  secondsTruncated?: number;
}

function parseVisitEffective(raw: unknown, strict: boolean): { ok: true; value: ParsedVisitTime } | { ok: false; reason: string } {
  if (typeof raw !== "string") {
    return { ok: false, reason: "Missing or non-string effectiveDateTime" };
  }
  const s = raw.trim();
  const dateOnly = extractIsoDate(s, 1900, 2155);
  if (dateOnly && s.length === 10) {
    return {
      ok: true,
      value: {
        date: dateOnly,
        dateDays: daysSince1900(dateOnly),
        hasTime: false,
        timeMin: 0,
        tzQ15: 0,
        canonical: dateOnly,
      },
    };
  }

  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|([+-])(\d{2}):(\d{2}))?$/.exec(s);
  if (!m) {
    return { ok: false, reason: `Invalid effectiveDateTime "${s}"` };
  }
  const isoDate = extractIsoDate(m[1]!, 1900, 2155);
  if (!isoDate) {
    return { ok: false, reason: `Date "${m[1]}" outside eye-exam range (1900..2155)` };
  }
  const hh = Number(m[2]);
  const mm = Number(m[3]);
  const hasSec = m[4] !== undefined;
  const ss = hasSec ? Number(m[4]) : 0;
  const hasFrac = m[5] !== undefined;
  if (hh > 23 || mm > 59 || ss > 59) {
    return { ok: false, reason: `Invalid time component in "${s}"` };
  }

  const tzPart = m[6];
  if (!tzPart) {
    return {
      ok: false,
      reason: `Timed effectiveDateTime "${s}" lacks explicit timezone offset (eye-exam never fabricates UTC Z on local times)`,
    };
  }
  if (strict && (!hasSec || ss !== 0 || hasFrac)) {
    return {
      ok: false,
      reason: `Timed effectiveDateTime "${s}" must use exact :00 seconds in closed eye-exam profile`,
    };
  }

  let tzQ15 = 0;
  if (tzPart === "Z") {
    tzQ15 = 0;
  } else {
    const sign = m[7] === "-" ? -1 : 1;
    const oh = Number(m[8]);
    const om = Number(m[9]);
    if (sign < 0 && oh === 0 && om === 0) {
      return { ok: false, reason: `Negative zero timezone offset -00:00 is forbidden in "${s}"` };
    }
    if (oh > 14 || om >= 60 || om % 15 !== 0) {
      return {
        ok: false,
        reason: `Timezone offset in "${s}" must be a 15-minute increment in -12:00..=+14:00`,
      };
    }
    tzQ15 = sign * (oh * 4 + om / 15);
    if (tzQ15 < -48 || tzQ15 > 56) {
      return { ok: false, reason: `Timezone offset in "${s}" outside -12:00..=+14:00` };
    }
  }

  const absMin = Math.abs(tzQ15) * 15;
  const tzSign = tzQ15 < 0 ? "-" : "+";
  const tzStr = `${tzSign}${String(Math.floor(absMin / 60)).padStart(2, "0")}:${String(absMin % 60).padStart(2, "0")}`;
  const canonical = `${isoDate}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00${tzStr}`;

  return {
    ok: true,
    value: {
      date: isoDate,
      dateDays: daysSince1900(isoDate),
      hasTime: true,
      timeMin: hh * 60 + mm,
      tzQ15,
      canonical,
      ...(ss !== 0 || hasFrac ? { secondsTruncated: ss } : {}),
    },
  };
}

function compareVisits(a: ParsedVisitTime, b: ParsedVisitTime): number {
  if (a.dateDays !== b.dateDays) return a.dateDays - b.dateDays;
  if (a.hasTime !== b.hasTime) return a.hasTime ? 1 : -1;
  if (!a.hasTime) return 0;
  if (a.timeMin !== b.timeMin) return a.timeMin - b.timeMin;
  return a.tzQ15 - b.tzQ15;
}

/** Validates single-patient scope including `VisionPrescription.patient` and `BodyStructure.patient`. */
function validateEyeSinglePatientScope(refMap: BundleRefMap): SinglePatientScopeResult {
  const base = validateSinglePatientScope(refMap);
  if (!base.ok) return base;

  const extraSubjectTypes = new Set(["VisionPrescription", "BodyStructure", "DiagnosticReport"]);
  let primaryPatient = base.primaryPatient;
  let subjectKey = base.subjectKey;

  for (const e of refMap.entries) {
    if (!extraSubjectTypes.has(e.resourceType)) continue;
    const field = e.resourceType === "DiagnosticReport" ? "subject" : "patient";
    const ref = e.resource[field];
    if (ref === undefined || !isRecord(ref)) continue;

    if (typeof ref.type === "string" && ref.type.trim()) {
      const t = ref.type.trim();
      const shortT = t.includes("/") ? t.slice(t.lastIndexOf("/") + 1) : t;
      if (shortT !== "Patient") {
        return {
          ok: false,
          reason: `${e.resourceType}[${e.entryIndex}].${field} references non-Patient resource type "${shortT}"`,
        };
      }
    }

    const resolved = refMap.resolve(ref, e.resource);
    if (resolved) {
      if (resolved.resourceType !== "Patient") {
        return {
          ok: false,
          reason: `${e.resourceType}[${e.entryIndex}].${field} references non-Patient resource ${resolved.resourceType}`,
        };
      }
      if (primaryPatient && resolved.entryIndex !== primaryPatient.entryIndex) {
        return {
          ok: false,
          reason: `Multi-patient Bundle: ${e.resourceType}[${e.entryIndex}].${field} references a different Patient than primary Patient`,
        };
      }
      const key = `entry:${resolved.entryIndex}`;
      if (subjectKey && subjectKey !== key) {
        return {
          ok: false,
          reason: `Multi-patient Bundle: ${e.resourceType}[${e.entryIndex}].${field} conflicts with other subject references`,
        };
      }
      subjectKey = key;
      if (!primaryPatient) primaryPatient = resolved;
    } else if (typeof ref.reference === "string" && ref.reference.trim()) {
      const refStr = ref.reference.trim();
      const m = /(?:^|\/)([A-Z][A-Za-z0-9]+)\/[^/?#]+(?:[?#].*)?$/.exec(refStr.replace(/\/_history\/[^/?#]+$/, ""));
      if (m && m[1] !== "Patient") {
        return {
          ok: false,
          reason: `${e.resourceType}[${e.entryIndex}].${field} references non-Patient resource "${refStr}"`,
        };
      }
      if (primaryPatient) {
        return {
          ok: false,
          reason: `Multi-patient or mismatched subject reference: ${e.resourceType}[${e.entryIndex}].${field} references "${refStr}", which does not match bundled Patient`,
        };
      }
      const key = `ref:${refStr.replace(/\/_history\/[^/?#]+$/, "")}`;
      if (subjectKey && subjectKey !== key) {
        return {
          ok: false,
          reason: `Multi-patient Bundle: ${e.resourceType}[${e.entryIndex}].${field} references a distinct external subject "${refStr}"`,
        };
      }
      subjectKey = key;
    }
  }

  return {
    ok: true,
    ...(primaryPatient ? { primaryPatient } : {}),
    ...(subjectKey ? { subjectKey } : {}),
  };
}

function checkVisionPrescriptionPatient(
  res: FhirResource,
  entryIndex: number,
  refMap: BundleRefMap,
  scope: SinglePatientScopeOk,
  clinicalUnmapped: FromBundleUnmappedItem[],
): boolean {
  const ref = res.patient;
  if (!isRecord(ref)) {
    if (!scope.primaryPatient && !scope.subjectKey) return true;
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "VisionPrescription",
      path: "patient",
      reason: "Missing or unverifiable VisionPrescription.patient reference; excluded",
      summary: summarizeResource(res),
    });
    return false;
  }
  const resolved = refMap.resolve(ref, res);
  if (resolved) {
    if (resolved.resourceType !== "Patient") {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "VisionPrescription",
        path: "patient",
        reason: `VisionPrescription.patient resolves to ${resolved.resourceType}; excluded`,
        summary: summarizeResource(res),
      });
      return false;
    }
    if (scope.primaryPatient && resolved.entryIndex !== scope.primaryPatient.entryIndex) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "VisionPrescription",
        path: "patient",
        reason: "VisionPrescription.patient resolves to a different Patient; excluded",
        summary: summarizeResource(res),
      });
      return false;
    }
    return true;
  }
  if (typeof ref.reference === "string" && ref.reference.trim()) {
    if (scope.primaryPatient) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "VisionPrescription",
        path: "patient",
        reason: `VisionPrescription.patient reference "${ref.reference}" does not match bundled Patient; excluded`,
        summary: summarizeResource(res),
      });
      return false;
    }
    if (scope.subjectKey === `ref:${ref.reference.trim().replace(/\/_history\/[^/?#]+$/, "")}`) {
      return true;
    }
  }
  clinicalUnmapped.push({
    entryIndex,
    resourceType: "VisionPrescription",
    path: "patient",
    reason: "Missing or unverifiable VisionPrescription.patient reference; excluded",
    summary: summarizeResource(res),
  });
  return false;
}

type EyeSide = "OD" | "OS";

function extractEyeLaterality(
  res: FhirResource,
  refMap: BundleRefMap,
  strict: boolean,
  usedBodyStructures?: Set<number>,
): { side?: EyeSide; fromBodySite: boolean; bodyStructureEntry?: IndexedBundleEntry; error?: string } {
  const bs = res.bodySite;
  if (isRecord(bs)) {
    // 1. Direct bodySite.coding (plus optional Eyes on FHIR BodyStructure extension)
    if (Array.isArray(bs.coding)) {
      let extSide: EyeSide | undefined;
      let bsEntry: IndexedBundleEntry | undefined;
      if (Array.isArray(bs.extension)) {
        for (const ext of bs.extension) {
          if (!isRecord(ext) || ext.url !== EXT_BODY_SITE) continue;
          const target = refMap.resolve(ext.valueReference, res);
          if (target && target.resourceType === "BodyStructure") {
            const bsr = target.resource;
            if (Array.isArray(bsr.locationQualifier)) {
              for (const lq of bsr.locationQualifier) {
                if (hasCoding(lq, OD_SNOMED_CODES)) {
                  extSide = "OD";
                  bsEntry = target;
                } else if (hasCoding(lq, OS_SNOMED_CODES)) {
                  extSide = "OS";
                  bsEntry = target;
                }
              }
            }
            if (target.entryIndex >= 0) usedBodyStructures?.add(target.entryIndex);
          }
        }
      }
      if (strict) {
        if (bs.coding.length !== 1 || bs.text !== undefined) {
          return { fromBodySite: true, error: "bodySite must carry exactly one SNOMED eye coding without text" };
        }
        const c0 = bs.coding[0];
        if (!isRecord(c0) || c0.system !== SNOMED) {
          return { fromBodySite: true, error: "bodySite.system must be SNOMED CT" };
        }
        const codingSide: EyeSide | undefined =
          c0.code === "1290032005" ? "OD" : c0.code === "1290031003" ? "OS" : undefined;
        if (!codingSide) {
          return {
            fromBodySite: true,
            error: "bodySite must be SNOMED 1290032005 (OD) or 1290031003 (OS) in closed eye-exam profile",
          };
        }
        if (extSide && extSide !== codingSide) {
          return { fromBodySite: true, error: "bodySite BodyStructure extension disagrees with bodySite coding" };
        }
        return { side: codingSide, fromBodySite: true, bodyStructureEntry: bsEntry };
      }
      for (const c of bs.coding) {
        if (!isRecord(c) || typeof c.code !== "string") continue;
        if (OD_SNOMED_CODES.has(c.code)) return { side: "OD", fromBodySite: true, bodyStructureEntry: bsEntry };
        if (OS_SNOMED_CODES.has(c.code)) return { side: "OS", fromBodySite: true, bodyStructureEntry: bsEntry };
      }
    }

    // 2. Eyes on FHIR R4 BodyStructure extension (`http://hl7.org/fhir/StructureDefinition/bodySite`)
    if (!strict && Array.isArray(bs.extension)) {
      for (const ext of bs.extension) {
        if (!isRecord(ext) || ext.url !== EXT_BODY_SITE) continue;
        const target = refMap.resolve(ext.valueReference, res);
        if (target && target.resourceType === "BodyStructure") {
          const bsr = target.resource;
          const isEyeLoc =
            !bsr.location || hasCoding(bsr.location, EYE_LOCATION_SNOMED_CODES);
          if (isEyeLoc) {
            // Check location directly first
            if (hasCoding(bsr.location, OD_SNOMED_CODES)) {
              if (target.entryIndex >= 0) usedBodyStructures?.add(target.entryIndex);
              return { side: "OD", fromBodySite: true, bodyStructureEntry: target };
            }
            if (hasCoding(bsr.location, OS_SNOMED_CODES)) {
              if (target.entryIndex >= 0) usedBodyStructures?.add(target.entryIndex);
              return { side: "OS", fromBodySite: true, bodyStructureEntry: target };
            }
            if (Array.isArray(bsr.locationQualifier)) {
              for (const lq of bsr.locationQualifier) {
                if (hasCoding(lq, OD_SNOMED_CODES)) {
                  if (target.entryIndex >= 0) usedBodyStructures?.add(target.entryIndex);
                  return { side: "OD", fromBodySite: true, bodyStructureEntry: target };
                }
                if (hasCoding(lq, OS_SNOMED_CODES)) {
                  if (target.entryIndex >= 0) usedBodyStructures?.add(target.entryIndex);
                  return { side: "OS", fromBodySite: true, bodyStructureEntry: target };
                }
              }
            }
          }
        }
      }
    }

    // 3. Text fallback in non-strict mode
    if (!strict && typeof bs.text === "string") {
      const t = bs.text.toLowerCase().trim();
      if (t === "right eye" || t === "od" || t === "right") return { side: "OD", fromBodySite: true };
      if (t === "left eye" || t === "os" || t === "left") return { side: "OS", fromBodySite: true };
    }
    return { fromBodySite: true, error: "Observation.bodySite does not identify right eye (OD) or left eye (OS)" };
  }

  return { fromBodySite: false };
}

type EyeMetricKind =
  | "pd"
  | "pachy"
  | "iop"
  | "va-uncorr"
  | "va-habitual"
  | "va-corr"
  | "cd"
  | "vf-md"
  | "vf-psd"
  | "rnfl"
  | "refraction";

function classifyObservation(
  res: FhirResource,
  strict: boolean,
): { kind?: EyeMetricKind; codeSide?: EyeSide; error?: string } {
  if (!isRecord(res.code)) return {};
  const codings = Array.isArray(res.code.coding) ? res.code.coding.filter(isRecord) : [];
  if (codings.length === 0) return {};

  // 1. Pupillary Distance (LOINC 8639-7)
  if (hasCoding(res.code, PD_CODES, LOINC)) {
    if (strict && (codings.length !== 1 || res.code.text !== undefined)) {
      return { kind: "pd", error: "PD Observation.code must carry only LOINC 8639-7 without text" };
    }
    return { kind: "pd" };
  }

  // 2. Pachymetry (LOINC 79825-6 / 79826-4, or SNOMED 422162007 in non-strict)
  if (hasCoding(res.code, [PACHY_LOINC_OD], LOINC)) {
    if (strict && (codings.length !== 1 || res.code.text !== undefined)) {
      return { kind: "pachy", codeSide: "OD", error: "Pachymetry code must carry single LOINC coding without text" };
    }
    return { kind: "pachy", codeSide: "OD" };
  }
  if (hasCoding(res.code, [PACHY_LOINC_OS], LOINC)) {
    if (strict && (codings.length !== 1 || res.code.text !== undefined)) {
      return { kind: "pachy", codeSide: "OS", error: "Pachymetry code must carry single LOINC coding without text" };
    }
    return { kind: "pachy", codeSide: "OS" };
  }
  if (!strict && hasCoding(res.code, ["422162007"], SNOMED)) {
    return { kind: "pachy" };
  }

  // 3. IOP (closed requires LOINC 79892-6/79893-4 + SNOMED 41633001; non-strict accepts either or 56844-4/41633-9)
  const hasIopOd = hasCoding(res.code, [IOP_LOINC_OD], LOINC);
  const hasIopOs = hasCoding(res.code, [IOP_LOINC_OS], LOINC);
  const hasIopSnomed = hasCoding(res.code, ["41633001"], SNOMED);
  const hasIopGenericLoinc = hasCoding(res.code, ["56844-4", "41633-9"], LOINC);
  if (hasIopOd || hasIopOs || hasIopSnomed || hasIopGenericLoinc) {
    if (hasIopOd && hasIopOs) {
      return { kind: "iop", error: "IOP Observation carries conflicting OD and OS LOINC codes" };
    }
    const codeSide: EyeSide | undefined = hasIopOd ? "OD" : hasIopOs ? "OS" : undefined;
    if (strict) {
      if (codings.length !== 2 || !hasIopSnomed || !codeSide || res.code.text !== undefined) {
        return {
          kind: "iop",
          codeSide,
          error: "Closed IOP Observation requires exact co-coding of LOINC 79892-6/79893-4 and SNOMED 41633001 without text",
        };
      }
    }
    return { kind: "iop", codeSide };
  }

  // 4. Visual Acuity — Uncorrected
  if (hasCoding(res.code, [VA_UNCORR_LOINC_OD], LOINC)) {
    if (strict && (codings.length !== 1 || (res.code.text !== undefined && res.code.text !== "Visual acuity uncorrected (LogMAR)"))) {
      return { kind: "va-uncorr", codeSide: "OD", error: "Unexpected coding count or text on uncorrected VA" };
    }
    return { kind: "va-uncorr", codeSide: "OD" };
  }
  if (hasCoding(res.code, [VA_UNCORR_LOINC_OS], LOINC)) {
    if (strict && (codings.length !== 1 || (res.code.text !== undefined && res.code.text !== "Visual acuity uncorrected (LogMAR)"))) {
      return { kind: "va-uncorr", codeSide: "OS", error: "Unexpected coding count or text on uncorrected VA" };
    }
    return { kind: "va-uncorr", codeSide: "OS" };
  }
  if (!strict && hasCoding(res.code, VA_UNCORR_SNOMED, SNOMED)) {
    return { kind: "va-uncorr" };
  }

  // 4b. Visual Acuity — Habitual / Corrected (Eyes on FHIR SNOMED 397536007)
  if (hasCoding(res.code, [VA_HABITUAL_SNOMED], SNOMED)) {
    if (
      strict &&
      (codings.length !== 1 ||
        (res.code.text !== undefined && res.code.text !== "Visual acuity habitual corrected (LogMAR)"))
    ) {
      return { kind: "va-habitual", error: "Unexpected coding count or text on habitual corrected VA" };
    }
    return { kind: "va-habitual" };
  }

  // 5. Visual Acuity — Best Corrected
  if (hasCoding(res.code, [VA_CORR_LOINC_OD], LOINC)) {
    if (strict && (codings.length !== 1 || (res.code.text !== undefined && res.code.text !== "Visual acuity best corrected (LogMAR)"))) {
      return { kind: "va-corr", codeSide: "OD", error: "Unexpected coding count or text on best-corrected VA" };
    }
    return { kind: "va-corr", codeSide: "OD" };
  }
  if (hasCoding(res.code, [VA_CORR_LOINC_OS], LOINC)) {
    if (strict && (codings.length !== 1 || (res.code.text !== undefined && res.code.text !== "Visual acuity best corrected (LogMAR)"))) {
      return { kind: "va-corr", codeSide: "OS", error: "Unexpected coding count or text on best-corrected VA" };
    }
    return { kind: "va-corr", codeSide: "OS" };
  }
  if (!strict && hasCoding(res.code, VA_CORR_SNOMED, SNOMED)) {
    return { kind: "va-corr" };
  }

  // 6. Cup-to-Disc Ratio
  if (hasCoding(res.code, [CD_LOINC_OD], LOINC)) {
    if (strict && (codings.length !== 1 || res.code.text !== undefined)) {
      return { kind: "cd", codeSide: "OD", error: "C/D Observation.code must carry single LOINC coding without text" };
    }
    return { kind: "cd", codeSide: "OD" };
  }
  if (hasCoding(res.code, [CD_LOINC_OS], LOINC)) {
    if (strict && (codings.length !== 1 || res.code.text !== undefined)) {
      return { kind: "cd", codeSide: "OS", error: "C/D Observation.code must carry single LOINC coding without text" };
    }
    return { kind: "cd", codeSide: "OS" };
  }
  if (!strict && hasCoding(res.code, ["251773006"], SNOMED)) {
    return { kind: "cd" };
  }

  // 7. Visual Field Mean Deviation
  if (hasCoding(res.code, ["vf-mean-deviation"], EYE_CS)) {
    if (strict && (codings.length !== 1 || res.code.text !== undefined)) {
      return { kind: "vf-md", error: "VF MD Observation.code must carry single eye-exam coding without text" };
    }
    return { kind: "vf-md" };
  }
  if (!strict && hasCoding(res.code, ["422859007"], SNOMED)) {
    return { kind: "vf-md" };
  }

  // 8. Visual Field Pattern Standard Deviation
  if (hasCoding(res.code, ["vf-pattern-std-dev"], EYE_CS)) {
    if (strict && (codings.length !== 1 || res.code.text !== undefined)) {
      return { kind: "vf-psd", error: "VF PSD Observation.code must carry single eye-exam coding without text" };
    }
    return { kind: "vf-psd" };
  }
  if (!strict && hasCoding(res.code, ["421362004"], SNOMED)) {
    return { kind: "vf-psd" };
  }

  // 9. OCT RNFL Average Thickness
  if (hasCoding(res.code, RNFL_CODES, EYE_CS)) {
    if (strict && (codings.length !== 1 || res.code.text !== undefined)) {
      return { kind: "rnfl", error: "OCT RNFL Observation.code must carry single eye-exam coding without text" };
    }
    return { kind: "rnfl" };
  }

  // 10. Clinical Refraction (Eyes on FHIR SNOMED 251794006)
  if (hasCoding(res.code, [REFRACTION_SNOMED], SNOMED)) {
    if (strict && (codings.length !== 1 || res.code.text !== undefined)) {
      return { kind: "refraction", error: "Clinical Refraction Observation.code must carry single SNOMED 251794006 coding without text" };
    }
    return { kind: "refraction" };
  }

  return {};
}

function parseExactOrRoundedStep(
  value: number,
  scale: number,
  stepUnits: number,
  minUnits: number,
  maxUnits: number,
  strict: boolean,
): { ok: true; units: number; rounded: boolean } | { ok: false; reason: string } {
  const exact = value * scale;
  const nearestInt = Math.round(exact);
  const isExactInt = Math.abs(exact - nearestInt) < 1e-6;
  const isExactStep = isExactInt && Math.abs(nearestInt % stepUnits) === 0;

  let chosenSteps: number;
  let rounded = false;
  if (isExactStep) {
    chosenSteps = Math.round(nearestInt / stepUnits);
  } else {
    if (strict) {
      return { ok: false, reason: `Value ${value} does not match required fixed-point step` };
    }
    chosenSteps = Math.round(exact / stepUnits);
    rounded = true;
  }

  if (chosenSteps < minUnits || chosenSteps > maxUnits) {
    return {
      ok: false,
      reason: `Value ${value} out of eye-exam bounds (${formatScaled(minUnits * stepUnits, scale)}..=${formatScaled(maxUnits * stepUnits, scale)})`,
    };
  }
  return { ok: true, units: chosenSteps, rounded };
}

function parseQuantityNumber(
  rawQty: unknown,
  opts: {
    label: string;
    expectedUcum: string;
    allowedUnits: ReadonlySet<string>;
    scale: number;
    stepUnits: number;
    minSteps: number;
    maxSteps: number;
    strict: boolean;
  },
): { ok: true; steps: number; rounded: boolean } | { ok: false; reason: string } {
  if (!isRecord(rawQty)) {
    return { ok: false, reason: `${opts.label} missing valueQuantity` };
  }
  if (opts.strict) {
    const keys = Object.keys(rawQty);
    if (!keys.every((k) => k === "value" || k === "unit" || k === "system" || k === "code")) {
      return { ok: false, reason: `${opts.label} Quantity has unsupported keys in closed eye-exam profile` };
    }
    if (rawQty.system !== UCUM || rawQty.code !== opts.expectedUcum) {
      return {
        ok: false,
        reason: `${opts.label} requires UCUM system and code "${opts.expectedUcum}"`,
      };
    }
  }
  const checked = validateQuantity(rawQty, {
    label: opts.label,
    allowedUnits: opts.allowedUnits,
  });
  if (!checked.ok) {
    return { ok: false, reason: checked.reason };
  }
  const parsed = parseExactOrRoundedStep(
    checked.value,
    opts.scale,
    opts.stepUnits,
    opts.minSteps,
    opts.maxSteps,
    opts.strict,
  );
  if (!parsed.ok) return parsed;
  return { ok: true, steps: parsed.units, rounded: parsed.rounded };
}

interface ExtractedPractitioner {
  entryIndex: number;
  resource: FhirResource;
  npi?: string;
  name?: string;
  phone?: string;
}

function extractPractitionerData(
  entry: IndexedBundleEntry,
  strict: boolean,
  clinicalUnmapped: FromBundleUnmappedItem[],
): ExtractedPractitioner | undefined {
  const res = entry.resource;
  let npi: string | undefined;
  let name: string | undefined;
  let phone: string | undefined;

  if (Array.isArray(res.identifier)) {
    if (strict && res.identifier.length > 1) {
      clinicalUnmapped.push({
        entryIndex: entry.entryIndex,
        resourceType: "Practitioner",
        path: "identifier",
        reason: "Practitioner.identifier allows at most 1 US NPI in closed eye-exam profile",
      });
    }
    for (const rawId of res.identifier) {
      if (!isRecord(rawId)) continue;
      if (
        rawId.system === US_NPI &&
        typeof rawId.value === "string" &&
        /^[0-9]{10}$/.test(rawId.value)
      ) {
        if (!npi) {
          npi = rawId.value;
          if (strict && Object.keys(rawId).some((k) => k !== "system" && k !== "value")) {
            clinicalUnmapped.push({
              entryIndex: entry.entryIndex,
              resourceType: "Practitioner",
              path: "identifier",
              reason: "Practitioner.identifier carries unsupported fields in closed eye-exam profile",
            });
          }
        } else {
          clinicalUnmapped.push({
            entryIndex: entry.entryIndex,
            resourceType: "Practitioner",
            path: "identifier",
            reason: "Additional Practitioner NPI identifier not carried by eye-exam compact model",
            summary: rawId.value,
          });
        }
      } else {
        clinicalUnmapped.push({
          entryIndex: entry.entryIndex,
          resourceType: "Practitioner",
          path: "identifier",
          reason: `Practitioner identifier (${String(rawId.system ?? "no system")}) is not a valid 10-digit US NPI (${US_NPI})`,
          summary: typeof rawId.value === "string" ? rawId.value : undefined,
        });
      }
    }
  }

  if (Array.isArray(res.name) && res.name.length > 0) {
    if (res.name.length > 1) {
      clinicalUnmapped.push({
        entryIndex: entry.entryIndex,
        resourceType: "Practitioner",
        path: "name",
        reason: `Practitioner has ${res.name.length} names; eye-exam carries first name only`,
      });
    }
    const n0 = res.name[0];
    if (isRecord(n0)) {
      if (strict) {
        if (Object.keys(n0).some((k) => k !== "text") || typeof n0.text !== "string") {
          clinicalUnmapped.push({
            entryIndex: entry.entryIndex,
            resourceType: "Practitioner",
            path: "name",
            reason: "Practitioner.name must carry text only in closed eye-exam profile",
          });
        }
      }
      const rawText = sanitizeText(n0.text, { stripControlChars: true });
      let formatted = rawText;
      if (!formatted && !strict) {
        const parts: string[] = [];
        if (Array.isArray(n0.prefix)) {
          for (const p of n0.prefix) {
            const c = sanitizeText(p, { stripControlChars: true });
            if (c) parts.push(c);
          }
        }
        if (Array.isArray(n0.given)) {
          for (const g of n0.given) {
            const c = sanitizeText(g, { stripControlChars: true });
            if (c) parts.push(c);
          }
        }
        const fam = sanitizeText(n0.family, { stripControlChars: true });
        if (fam) parts.push(fam);
        if (Array.isArray(n0.suffix)) {
          for (const sx of n0.suffix) {
            const c = sanitizeText(sx, { stripControlChars: true });
            if (c) parts.push(c);
          }
        }
        if (parts.length > 0) formatted = parts.join(" ");
      }
      if (formatted) {
        const origBytes = utf8ByteLength(formatted);
        if (origBytes > 80) {
          name = truncateUtf8(formatted, 80).trim() || undefined;
          clinicalUnmapped.push({
            entryIndex: entry.entryIndex,
            resourceType: "Practitioner",
            path: "name",
            reason: "Practitioner name exceeded eye-exam maxLength (80 UTF-8 bytes) and was truncated",
            summary: `${truncateUtf8(formatted, 60)}… (${origBytes} B -> ${name ? utf8ByteLength(name) : 0} B)`,
          });
        } else {
          name = formatted;
        }
      }
    }
  }

  if (Array.isArray(res.telecom)) {
    for (const cp of res.telecom) {
      if (!isRecord(cp)) continue;
      if (cp.system === "phone" && typeof cp.value === "string") {
        const cleaned = sanitizeText(cp.value, { stripControlChars: true });
        if (!cleaned) continue;
        if (strict && Object.keys(cp).some((k) => k !== "system" && k !== "value")) {
          clinicalUnmapped.push({
            entryIndex: entry.entryIndex,
            resourceType: "Practitioner",
            path: "telecom",
            reason: "Practitioner.telecom carries unsupported fields in closed eye-exam profile",
          });
        }
        if (!phone) {
          if (utf8ByteLength(cleaned) > 32) {
            phone = truncateUtf8(cleaned, 32).trim() || undefined;
            clinicalUnmapped.push({
              entryIndex: entry.entryIndex,
              resourceType: "Practitioner",
              path: "telecom",
              reason: "Practitioner phone exceeded 32 UTF-8 bytes and was truncated",
              summary: cleaned,
            });
          } else {
            phone = cleaned;
          }
        } else {
          clinicalUnmapped.push({
            entryIndex: entry.entryIndex,
            resourceType: "Practitioner",
            path: "telecom",
            reason: "Additional Practitioner phone telecom not carried by eye-exam compact model",
            summary: cleaned,
          });
        }
      } else {
        clinicalUnmapped.push({
          entryIndex: entry.entryIndex,
          resourceType: "Practitioner",
          path: "telecom",
          reason: `Practitioner telecom system "${String(cp.system ?? "missing")}" not carried (phone only)`,
          summary: typeof cp.value === "string" ? cp.value : undefined,
        });
      }
    }
  }

  for (const extraKey of ["address", "gender", "birthDate", "photo", "qualification", "communication"]) {
    if (res[extraKey] !== undefined) {
      clinicalUnmapped.push({
        entryIndex: entry.entryIndex,
        resourceType: "Practitioner",
        path: extraKey,
        reason: `Practitioner.${extraKey} not carried by eye-exam compact model`,
      });
    }
  }
  if (res.active === false) {
    clinicalUnmapped.push({
      entryIndex: entry.entryIndex,
      resourceType: "Practitioner",
      path: "active",
      reason: "Practitioner.active is false (not carried by eye-exam compact model)",
    });
  }

  if (!npi && !name && !phone) return undefined;
  return { entryIndex: entry.entryIndex, resource: res, npi, name, phone };
}

interface ExtractedOrganization {
  entryIndex: number;
  resource: FhirResource;
  name: string;
  phone?: string;
}

function extractOrganizationData(
  entry: IndexedBundleEntry,
  strict: boolean,
  clinicalUnmapped: FromBundleUnmappedItem[],
): ExtractedOrganization | undefined {
  const res = entry.resource;
  const rawName = sanitizeText(res.name, { stripControlChars: true });
  if (!rawName) return undefined;
  let name = rawName;
  if (utf8ByteLength(rawName) > 96) {
    name = truncateUtf8(rawName, 96).trim();
    clinicalUnmapped.push({
      entryIndex: entry.entryIndex,
      resourceType: "Organization",
      path: "name",
      reason: "Organization.name exceeded eye-exam maxLength (96 UTF-8 bytes) and was truncated",
      summary: rawName,
    });
  }
  let phone: string | undefined;
  if (Array.isArray(res.telecom)) {
    for (const cp of res.telecom) {
      if (!isRecord(cp)) continue;
      if (cp.system === "phone" && typeof cp.value === "string") {
        const cleaned = sanitizeText(cp.value, { stripControlChars: true });
        if (!cleaned) continue;
        if (strict && Object.keys(cp).some((k) => k !== "system" && k !== "value")) {
          clinicalUnmapped.push({
            entryIndex: entry.entryIndex,
            resourceType: "Organization",
            path: "telecom",
            reason: "Organization.telecom carries unsupported fields in closed eye-exam profile",
          });
        }
        if (!phone) {
          if (utf8ByteLength(cleaned) > 32) {
            phone = truncateUtf8(cleaned, 32).trim() || undefined;
            clinicalUnmapped.push({
              entryIndex: entry.entryIndex,
              resourceType: "Organization",
              path: "telecom",
              reason: "Organization phone exceeded 32 UTF-8 bytes and was truncated",
              summary: cleaned,
            });
          } else {
            phone = cleaned;
          }
        } else {
          clinicalUnmapped.push({
            entryIndex: entry.entryIndex,
            resourceType: "Organization",
            path: "telecom",
            reason: "Additional Organization phone telecom not carried by eye-exam compact model",
            summary: cleaned,
          });
        }
      } else {
        clinicalUnmapped.push({
          entryIndex: entry.entryIndex,
          resourceType: "Organization",
          path: "telecom",
          reason: `Organization telecom system "${String(cp.system ?? "missing")}" not carried (phone only)`,
          summary: typeof cp.value === "string" ? cp.value : undefined,
        });
      }
    }
  }
  for (const extraKey of ["identifier", "type", "alias", "address", "partOf", "contact", "endpoint"]) {
    if (res[extraKey] !== undefined) {
      clinicalUnmapped.push({
        entryIndex: entry.entryIndex,
        resourceType: "Organization",
        path: extraKey,
        reason: `Organization.${extraKey} not carried by eye-exam compact model`,
      });
    }
  }
  if (res.active === false) {
    clinicalUnmapped.push({
      entryIndex: entry.entryIndex,
      resourceType: "Organization",
      path: "active",
      reason: "Organization.active is false (not carried by eye-exam compact model)",
    });
  }
  return { entryIndex: entry.entryIndex, resource: res, name, phone };
}

function normalizeTonometryMethod(
  raw: unknown,
  strict: boolean,
): { ok: true; method: Shc2EyeExamCodeableConcept } | { ok: false; reason: string } {
  const cc = extractCodeableConcept(raw, {
    maxCodings: 4,
    maxSystem: 128,
    maxCode: 64,
    maxDisplay: 80,
    maxText: 80,
    stripControlChars: true,
  });
  if (!cc) return { ok: false, reason: "Empty IOP Observation.method" };
  const rawCodings = isRecord(raw) && Array.isArray(raw.coding) ? raw.coding : [];
  if (rawCodings.length > 1) {
    return { ok: false, reason: "IOP Observation.method supports at most 1 coding" };
  }
  if (cc.coding && cc.coding.length === 1) {
    const c0 = cc.coding[0]!;
    if (c0.system === EYE_CS && c0.code === "other-tonometry") {
      const dispOk = !c0.display || c0.display === "Other tonometry method";
      const textOk = !cc.text || cc.text === "Other tonometry method";
      if (strict && (!dispOk || !textOk)) {
        return {
          ok: false,
          reason: "Non-canonical display/text on built-in other-tonometry method",
        };
      }
      return {
        ok: true,
        method: {
          coding: [{ system: EYE_CS, code: "other-tonometry", display: "Other tonometry method" }],
          text: "Other tonometry method",
        },
      };
    }
    if (c0.system === SNOMED && c0.code && c0.code in BUILTIN_TONOMETRY) {
      const bi = BUILTIN_TONOMETRY[c0.code]!;
      const dispOk = !c0.display || c0.display === bi.display;
      const textOk = !cc.text || (bi.text !== undefined && cc.text === bi.text);
      if (strict && (!dispOk || !textOk)) {
        return {
          ok: false,
          reason: `Non-canonical display/text on built-in SNOMED tonometry method ${c0.code}`,
        };
      }
      return {
        ok: true,
        method: {
          coding: [{ system: SNOMED, code: c0.code, display: bi.display }],
          ...(bi.text ? { text: bi.text } : {}),
        },
      };
    }
    if (!c0.system || !c0.code) {
      return { ok: false, reason: "Custom IOP Observation.method coding requires both system and code" };
    }
    return {
      ok: true,
      method: {
        coding: [
          {
            system: c0.system,
            code: c0.code,
            ...(c0.display ? { display: c0.display } : {}),
          },
        ],
        ...(cc.text ? { text: cc.text } : {}),
      },
    };
  }
  if (!strict && cc.text) {
    return {
      ok: true,
      method: {
        coding: [{ system: EYE_CS, code: "other-tonometry", display: "Other tonometry method" }],
        text: "Other tonometry method",
      },
    };
  }
  return { ok: false, reason: "IOP Observation.method requires 1 coding (Eyes on FHIR observation-iop)" };
}

function normalizeDurationUnit(
  rawUnit: string,
  rawCode: string,
  strict: boolean,
): Shc2EyeExamDurationUnit | undefined {
  if (strict) {
    if (rawUnit === rawCode && VALID_DURATION_UNITS.has(rawCode as Shc2EyeExamDurationUnit)) {
      return rawCode as Shc2EyeExamDurationUnit;
    }
    return undefined;
  }
  const norm = (rawCode || rawUnit).toLowerCase().trim();
  if (norm === "d" || norm === "day" || norm === "days") return "d";
  if (norm === "wk" || norm === "week" || norm === "weeks") return "wk";
  if (norm === "mo" || norm === "month" || norm === "months") return "mo";
  if (norm === "a" || norm === "yr" || norm === "year" || norm === "years") return "a";
  return undefined;
}

const STRICT_ALLOWED_KEYS: Record<string, ReadonlySet<string>> = {
  Patient: new Set(["resourceType", "id", "meta", "name", "gender", "birthDate"]),
  Practitioner: new Set(["resourceType", "id", "meta", "identifier", "name", "telecom"]),
  Organization: new Set(["resourceType", "id", "meta", "name", "telecom"]),
  BodyStructure: new Set(["resourceType", "id", "meta", "location", "locationQualifier", "patient"]),
  Condition: new Set([
    "resourceType",
    "id",
    "meta",
    "clinicalStatus",
    "verificationStatus",
    "category",
    "code",
    "subject",
  ]),
  MedicationStatement: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "medicationCodeableConcept",
    "subject",
    "dosage",
  ]),
  Goal: new Set([
    "resourceType",
    "id",
    "meta",
    "lifecycleStatus",
    "description",
    "subject",
    "target",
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
    "performer",
    "valueQuantity",
    "note",
    "bodySite",
    "method",
    "component",
  ]),
  VisionPrescription: new Set([
    "resourceType",
    "id",
    "meta",
    "extension",
    "status",
    "created",
    "patient",
    "dateWritten",
    "prescriber",
    "lensSpecification",
  ]),
};

function isAllowedRxExpExt(val: unknown): boolean {
  if (!Array.isArray(val) || val.length !== 1) return false;
  const e0 = val[0];
  return (
    isRecord(e0) &&
    e0.url === EXT_RX_EXPIRATION &&
    typeof e0.valueDate === "string" &&
    Object.keys(e0).every((k) => k === "url" || k === "valueDate")
  );
}

function isAllowedDarUnknownExt(val: unknown): boolean {
  if (!Array.isArray(val) || val.length !== 1) return false;
  const e0 = val[0];
  return (
    isRecord(e0) &&
    e0.url === EXT_DAR &&
    e0.valueCode === "unknown" &&
    Object.keys(e0).every((k) => k === "url" || k === "valueCode")
  );
}

function isAllowedBodySiteExt(val: unknown, refMap: BundleRefMap): boolean {
  if (!Array.isArray(val) || val.length !== 1) return false;
  const e0 = val[0];
  if (
    !isRecord(e0) ||
    e0.url !== EXT_BODY_SITE ||
    !isRecord(e0.valueReference) ||
    typeof e0.valueReference.reference !== "string" ||
    !Object.keys(e0).every((k) => k === "url" || k === "valueReference") ||
    !Object.keys(e0.valueReference).every((k) => k === "reference")
  ) {
    return false;
  }
  const target = refMap.resolve(e0.valueReference);
  return Boolean(target && target.resourceType === "BodyStructure" && target.entryIndex >= 0);
}

function auditStrictClosedProfile(
  bundle: FhirResource,
  refMap: BundleRefMap,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (bundle.type !== "collection") {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "type",
      reason: `Bundle.type is "${String(bundle.type ?? "missing")}" (expected "collection" in closed SHC2 eye-exam profile)`,
    });
  }
  const allowedBundleKeys = new Set(["resourceType", "id", "meta", "type", "entry"]);
  for (const k of Object.keys(bundle)) {
    if (!allowedBundleKeys.has(k)) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: k,
        reason: `Unsupported Bundle.${k} field in closed SHC2 eye-exam profile`,
      });
    }
  }
  if (isRecord(bundle.meta)) {
    for (const mk of Object.keys(bundle.meta)) {
      if (mk !== "profile") {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: `meta.${mk}`,
          reason: `Unsupported Bundle.meta.${mk} field in closed SHC2 eye-exam profile`,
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
          reason: `Unsupported Bundle.entry.${ek} field in closed SHC2 eye-exam profile`,
        });
      }
    }
    if (typeof ent.fullUrl !== "string" || !ent.fullUrl.trim() || utf8ByteLength(ent.fullUrl) > 512) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: "Bundle.entry.fullUrl is required (1..512 bytes) in closed SHC2 eye-exam profile",
      });
    } else if (seenFullUrls.has(ent.fullUrl)) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: `Duplicate Bundle.entry.fullUrl "${ent.fullUrl}" in closed SHC2 eye-exam profile`,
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
  ): void => {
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
          reason: `Unresolved reference "${node.reference}" in closed SHC2 eye-exam profile`,
        });
      }
      for (const rk of Object.keys(node)) {
        if (rk !== "reference") {
          clinicalUnmapped.push({
            entryIndex,
            resourceType,
            path: path ? `${path}.${rk}` : rk,
            reason: `Unsupported Reference.${rk} field in closed SHC2 eye-exam profile`,
          });
        }
      }
    }

    for (const [k, v] of Object.entries(node)) {
      const childPath = path ? `${path}.${k}` : k;
      if (k === "modifierExtension") {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `modifierExtension at ${resourceType}.${childPath} is forbidden in closed SHC2 eye-exam profile`,
        });
        continue;
      }
      if (k === "extension") {
        const isRxExp = resourceType === "VisionPrescription" && childPath === "extension" && isAllowedRxExpExt(v);
        const isDar =
          resourceType === "VisionPrescription" &&
          childPath === "prescriber.extension" &&
          isAllowedDarUnknownExt(v);
        const isBodySite =
          resourceType === "Observation" &&
          childPath === "bodySite.extension" &&
          isAllowedBodySiteExt(v, refMap);
        if (!isRxExp && !isDar && !isBodySite) {
          clinicalUnmapped.push({
            entryIndex,
            resourceType,
            path: childPath,
            reason: `Unauthorized extension at ${resourceType}.${childPath} in closed SHC2 eye-exam profile`,
          });
        }
        continue;
      }
      if (k.startsWith("_")) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `Primitive extension ${resourceType}.${childPath} is forbidden in closed SHC2 eye-exam profile`,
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
        reason: "Contained resources are forbidden in closed SHC2 eye-exam profile",
      });
    }
    const allowed = STRICT_ALLOWED_KEYS[e.resourceType];
    if (allowed) {
      for (const k of Object.keys(res)) {
        if (!allowed.has(k) && k !== "contained") {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: k,
            reason: `Unsupported field ${e.resourceType}.${k} in closed SHC2 eye-exam profile`,
          });
        }
      }
    }
    if (isRecord(res.meta)) {
      for (const mk of Object.keys(res.meta)) {
        if (mk !== "profile") {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: `meta.${mk}`,
            reason: `Unsupported ${e.resourceType}.meta.${mk} in closed SHC2 eye-exam profile`,
          });
        }
      }
    }
    if (e.resourceType === "Patient" && Array.isArray(res.name)) {
      if (res.name.length > 1) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Patient",
          path: "name",
          reason: "Patient.name allows at most 1 entry in closed SHC2 eye-exam profile",
        });
      }
      const n0 = res.name[0];
      if (isRecord(n0) && Object.keys(n0).some((k) => k !== "family" && k !== "given")) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Patient",
          path: "name[0]",
          reason: "Patient.name[0] allows only family and given in closed SHC2 eye-exam profile",
        });
      }
    }
    walkNode(res, e.entryIndex, e.resourceType, "");
  }
}

export function canProject(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const scope = validateEyeSinglePatientScope(refMap);
  if (!scope.ok) return 0;

  let projectableClinical = 0;
  let eyeSignals = 0;
  let hasIpsComp = false;
  let otherClinical = 0;

  for (const e of refMap.entries) {
    const res = e.resource;
    if (e.resourceType === "Composition" && hasCoding(res.type, ["60591-5"])) {
      hasIpsComp = true;
    } else if (e.resourceType === "VisionPrescription") {
      if (res.status === "active" && Array.isArray(res.lensSpecification) && res.lensSpecification.length > 0) {
        projectableClinical++;
        eyeSignals += 2;
      }
    } else if (e.resourceType === "Observation") {
      const cls = classifyObservation(res, false);
      if (cls.kind) {
        eyeSignals++;
        if (
          cls.kind !== "pd" &&
          cls.kind !== "pachy" &&
          res.status === "final" &&
          isResourceSubjectValid(res, refMap, scope)
        ) {
          const lat = extractEyeLaterality(res, refMap, false);
          const side = lat.side ?? cls.codeSide;
          const ts = parseVisitEffective(res.effectiveDateTime, false);
          if (side && ts.ok) {
            projectableClinical++;
          }
        }
      } else if (
        hasCoding(res.code, ["251794006", "397536007", "251739003", "400205", "400204", "252129004"])
      ) {
        // Ophthalmic observation outside the closed profile (e.g., Eyes on FHIR refraction/VF reliability)
        eyeSignals++;
        otherClinical++;
      } else {
        otherClinical++;
      }
    } else if (e.resourceType === "Goal") {
      if (Array.isArray(res.target) && res.target.some((t) => isRecord(t) && hasCoding(t.measure, IOP_CODES))) {
        eyeSignals++;
      } else {
        otherClinical++;
      }
    } else if (e.resourceType === "Condition") {
      if (
        hasCoding(res.code, [
          "23986001",
          "833278008",
          "77075001",
          "392288006",
          "50485007",
          "95717004",
          "4210003",
        ])
      ) {
        eyeSignals++;
      } else {
        otherClinical++;
      }
    } else if (e.resourceType === "MedicationStatement") {
      if (Array.isArray(res.dosage) && res.dosage.some((d) => isRecord(d) && hasCoding(d.route, ["54485002"]))) {
        eyeSignals++;
      } else {
        otherClinical++;
      }
    } else if (
      e.resourceType !== "Patient" &&
      e.resourceType !== "Practitioner" &&
      e.resourceType !== "Organization" &&
      e.resourceType !== "BodyStructure"
    ) {
      otherClinical++;
    }
  }

  if (projectableClinical === 0) return 0;
  if (hasIpsComp) return 15;
  if (declaresClosedEyeProfile(bundle) && otherClinical === 0) return 100;
  if (otherClinical === 0) return eyeSignals >= 2 ? 95 : 90;
  return eyeSignals >= otherClinical ? 80 : 65;
}

interface EyeRefractionData {
  sphereQ?: number;
  cylQ?: number;
  axis?: number;
}

interface EyeData {
  iopTenths?: number;
  iopMethod?: Shc2EyeExamCodeableConcept;
  vaUncorrH?: number;
  vaHabitualH?: number;
  vaCorrH?: number;
  cdTenths?: number;
  vfMdTenths?: number;
  vfPsdTenths?: number;
  rnflUm?: number;
  refraction?: EyeRefractionData;
}

interface VisitBucket {
  time: ParsedVisitTime;
  od: EyeData;
  os: EyeData;
  note?: string;
}

interface ExtractedPd {
  entryIndex: number;
  prevRxIdx: number; // -1 if none
  dateWritten: string;
  binocH?: number;
  rightH?: number;
  leftH?: number;
  perfKey?: string; // "prac:<entryIndex>" | "org"
  paired: boolean;
}

interface ExtractedRx {
  entryIndex: number;
  dateWritten: string;
  expiresDate?: string;
  prescriberEntryIdx?: number; // undefined -> DAR unknown
  specs: Shc2EyeExamLensSpec[];
  pd?: { binocH?: number; rightH?: number; leftH?: number };
}

export function fromBundle(
  bundle: unknown,
  opts?: EyeExamFromBundleOptions,
): FromBundleResult<Shc2EyeExamCardContents> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  // Stage 1 fail-closed safety gate: reject any unrepresented modifierExtension or safety-critical extension.
  checkSafetyExtensions(bundle, { codecName: "eye-exam" });

  const strict = opts?.strict === true || (opts?.strict !== false && declaresClosedEyeProfile(bundle));
  const refMap = buildBundleRefMap(bundle);
  const scope = validateEyeSinglePatientScope(refMap);
  if (!scope.ok) {
    throw new Error(scope.reason);
  }

  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const mappedEntries = new Set<number>();
  const skippedEntries = new Set<number>();
  const usedBodyStructures = new Set<number>();

  if (!strict) {
    recordStructuralMeta(bundle, undefined, structuralIgnored);
    if (bundle.timestamp !== undefined) {
      structuralIgnored.push({
        resourceType: "Bundle",
        path: "timestamp",
        reason: "Bundle.timestamp ignored (eye-exam Bundle carries no top-level timestamp)",
      });
    }
    if (bundle.identifier !== undefined) {
      structuralIgnored.push({
        resourceType: "Bundle",
        path: "identifier",
        reason: "Bundle.identifier ignored (eye-exam Bundle carries no top-level identifier)",
      });
    }
  }

  // 1. Patient
  let patientName: { family?: string; given?: string[] } | undefined;
  let patientGender: AdministrativeGender | undefined;
  let patientBirthDate: string | undefined;
  const patEntry = scope.primaryPatient;
  if (patEntry) {
    const pRes = patEntry.resource;
    mappedEntries.add(patEntry.entryIndex);
    checkResourceNarrative(pRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(pRes, patEntry.entryIndex, structuralIgnored);
    checkPatientSafetyFields(pRes, patEntry.entryIndex, "eye-exam", clinicalUnmapped);

    if (Array.isArray(pRes.name) && pRes.name.length > 0) {
      if (pRes.name.length > 1) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "name",
          reason: `Patient has ${pRes.name.length} names; eye-exam carries first HumanName only`,
        });
      }
      const hn = extractHumanName(pRes.name, { maxNameBytes: 64, maxGiven: 4, stripControlChars: true });
      if (hn.family || (hn.given && hn.given.length > 0)) {
        patientName = hn;
      }
      const n0 = pRes.name[0];
      if (isRecord(n0)) {
        if (Array.isArray(n0.given) && n0.given.length > 4) {
          clinicalUnmapped.push({
            entryIndex: patEntry.entryIndex,
            resourceType: "Patient",
            path: "name[0].given",
            reason: `Patient.name[0].given has ${n0.given.length} entries; eye-exam supports max 4`,
          });
        }
        for (const extraNameField of ["prefix", "suffix", "period"]) {
          if (n0[extraNameField] !== undefined) {
            clinicalUnmapped.push({
              entryIndex: patEntry.entryIndex,
              resourceType: "Patient",
              path: `name[0].${extraNameField}`,
              reason: `Patient.name.${extraNameField} not carried by eye-exam compact model`,
            });
          }
        }
      }
    }
    if (typeof pRes.gender === "string") {
      if (VALID_GENDERS.has(pRes.gender as AdministrativeGender)) {
        patientGender = pRes.gender as AdministrativeGender;
      } else {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "gender",
          reason: `Unsupported Patient.gender "${pRes.gender}"`,
        });
      }
    }
    if (pRes.birthDate !== undefined) {
      const bd = extractIsoDate(pRes.birthDate, 1900, 2155);
      if (bd && typeof pRes.birthDate === "string" && pRes.birthDate.trim().length === 10) {
        patientBirthDate = bd;
      } else {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "birthDate",
          reason: `Patient.birthDate "${String(pRes.birthDate)}" is not a full YYYY-MM-DD date in 1900..2155`,
        });
      }
    }

    for (const extraPatKey of [
      "identifier",
      "telecom",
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
          reason: `Patient.${extraPatKey} not carried by eye-exam compact model`,
        });
      }
    }
    if (!strict && pRes.active === true) {
      structuralIgnored.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "active",
        reason: "Patient.active=true ignored (default active state)",
      });
    }
  } else if (strict) {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "entry",
      reason: "Closed SHC2 eye-exam Bundle requires exactly 1 Patient entry",
    });
  }

  // 2. Index candidate Practitioners and Organization
  const pracByEntry = new Map<number, ExtractedPractitioner>();
  let orgData: ExtractedOrganization | undefined;

  for (const e of refMap.entries) {
    if (e.resourceType === "Practitioner") {
      checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(e.resource, e.entryIndex, structuralIgnored);
      const extracted = extractPractitionerData(e, strict, clinicalUnmapped);
      if (extracted) {
        pracByEntry.set(e.entryIndex, extracted);
      } else {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Practitioner",
          reason: "Practitioner lacks NPI, name, and phone (empty Practitioner forbidden by eye-exam)",
          summary: summarizeResource(e.resource),
        });
      }
    } else if (e.resourceType === "Organization") {
      checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(e.resource, e.entryIndex, structuralIgnored);
      if (!orgData) {
        const extracted = extractOrganizationData(e, strict, clinicalUnmapped);
        if (extracted) {
          orgData = extracted;
          mappedEntries.add(e.entryIndex);
        } else {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Organization",
            reason: "Organization missing required name",
            summary: summarizeResource(e.resource),
          });
        }
      } else {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Organization",
          reason: "Additional Organization ignored (eye-exam carries at most 1 Organization)",
          summary: summarizeResource(e.resource),
        });
      }
    }
  }

  // 3. Condition (0..1)
  let conditionOut: {
    clinicalStatus?: Shc2EyeExamCodeableConcept;
    verificationStatus: Shc2EyeExamCodeableConcept;
    code: Shc2EyeExamCodeableConcept;
  } | undefined;

  for (const e of refMap.entries) {
    if (e.resourceType !== "Condition") continue;
    const res = e.resource;
    const subjOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
    if (!subjOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }
    if (conditionOut) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        reason: "Additional Condition ignored (eye-exam carries at most 1 ophthalmic diagnosis)",
        summary: summarizeResource(res),
      });
      continue;
    }

    const verCoding =
      isRecord(res.verificationStatus) && Array.isArray(res.verificationStatus.coding)
        ? res.verificationStatus.coding.find(isRecord)
        : undefined;
    const verCode = typeof verCoding?.code === "string" ? verCoding.code : undefined;

    if (
      verCode !== "confirmed" &&
      verCode !== "provisional" &&
      verCode !== "unconfirmed" &&
      verCode !== "refuted"
    ) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: "verificationStatus",
        reason: `Condition.verificationStatus is "${verCode ?? "missing"}" (eye-exam only supports confirmed, provisional, unconfirmed, or refuted without altering clinical certainty); excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }

    const clinCoding =
      isRecord(res.clinicalStatus) && Array.isArray(res.clinicalStatus.coding)
        ? res.clinicalStatus.coding.find(isRecord)
        : undefined;
    const clinCode = typeof clinCoding?.code === "string" ? clinCoding.code : undefined;

    if (verCode === "refuted") {
      if (res.clinicalStatus !== undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "clinicalStatus",
          reason: "Refuted Condition must omit clinicalStatus (FHIR R4 con-3); excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
      if (!hasCoding(res.code, ["23986001"], SNOMED)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "code",
          reason: "Refuted Condition in eye-exam only represents SNOMED 23986001 (No glaucoma); excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
      if (strict) {
        const cc = extractCodeableConcept(res.code, EYE_CC_OPTS);
        const c0 = cc?.coding?.[0];
        if (
          !cc ||
          cc.coding?.length !== 1 ||
          c0?.system !== SNOMED ||
          c0.code !== "23986001" ||
          (c0.display && c0.display !== "Glaucoma") ||
          (cc.text && cc.text !== "No glaucoma")
        ) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Condition",
            path: "code",
            reason: "Refuted Condition code must be SNOMED 23986001 Glaucoma in closed eye-exam profile",
            summary: summarizeResource(res),
          });
          continue;
        }
      }
      conditionOut = {
        verificationStatus: { coding: [{ system: COND_VER, code: "refuted", display: "Refuted" }] },
        code: {
          coding: [{ system: SNOMED, code: "23986001", display: "Glaucoma" }],
          text: "No glaucoma",
        },
      };
    } else if (verCode === "provisional") {
      if (clinCode !== "active") {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "clinicalStatus",
          reason: `Provisional Condition has clinicalStatus "${clinCode ?? "missing"}" (eye-exam requires active); excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (!hasCoding(res.code, ["833278008"], SNOMED)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "code",
          reason: "Provisional Condition in eye-exam only represents SNOMED 833278008 (Glaucoma suspect); excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
      conditionOut = {
        clinicalStatus: { coding: [{ system: COND_CLIN, code: "active", display: "Active" }] },
        verificationStatus: { coding: [{ system: COND_VER, code: "provisional", display: "Provisional" }] },
        code: { coding: [{ system: SNOMED, code: "833278008", display: "Glaucoma suspect" }] },
      };
    } else {
      // confirmed or unconfirmed (Rule B: preserves real unconfirmed status without altering clinical certainty)
      if (clinCode !== "active") {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "clinicalStatus",
          reason: `${verCode === "unconfirmed" ? "Unconfirmed" : "Confirmed"} Condition has clinicalStatus "${clinCode ?? "missing"}" (eye-exam requires active); excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      const cc = extractCodeableConcept(res.code, EYE_CC_OPTS);
      if (!cc) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "code",
          reason: "Condition missing valid CodeableConcept code; excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
      let canonicalCode: Shc2EyeExamCodeableConcept = cc;
      if (cc.coding?.length === 1 && !cc.text) {
        const c0 = cc.coding[0]!;
        if (c0.system === SNOMED && c0.code && c0.code in BUILTIN_CONFIRMED_DX) {
          const disp = BUILTIN_CONFIRMED_DX[c0.code]!;
          if (!c0.display || c0.display === disp) {
            canonicalCode = { coding: [{ system: SNOMED, code: c0.code, display: disp }] };
          }
        }
      }
      conditionOut = {
        clinicalStatus: { coding: [{ system: COND_CLIN, code: "active", display: "Active" }] },
        verificationStatus: {
          coding: [
            {
              system: COND_VER,
              code: verCode,
              display: verCode === "unconfirmed" ? "Unconfirmed" : "Confirmed",
            },
          ],
        },
        code: canonicalCode,
      };
    }

    // Check category & extra fields on mapped Condition
    const hasProblemListCat =
      Array.isArray(res.category) &&
      res.category.length === 1 &&
      hasCoding(res.category[0], ["problem-list-item"], COND_CAT);
    if (!hasProblemListCat) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: "category",
        reason: "Condition.category normalized to problem-list-item in eye-exam compact model",
      });
    }
    for (const extraKey of [
      "identifier",
      "severity",
      "bodySite",
      "encounter",
      "onsetDateTime",
      "onsetAge",
      "onsetPeriod",
      "onsetRange",
      "onsetString",
      "abatementDateTime",
      "abatementAge",
      "abatementPeriod",
      "abatementRange",
      "abatementString",
      "recordedDate",
      "recorder",
      "asserter",
      "stage",
      "evidence",
      "note",
    ]) {
      if (res[extraKey] !== undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: extraKey,
          reason: `Condition.${extraKey} not carried by eye-exam compact model`,
        });
      }
    }
    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);
  }

  // 4. MedicationStatement (0..1 ophthalmic drop regimen)
  let dropRegimenText: string | undefined;
  for (const e of refMap.entries) {
    if (e.resourceType !== "MedicationStatement") continue;
    const res = e.resource;
    const subjOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statusOk = checkExactStatus(res, e.entryIndex, "status", "active", "eye-exam", clinicalUnmapped);
    if (!subjOk || !statusOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }
    if (dropRegimenText !== undefined) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "MedicationStatement",
        reason: "Additional MedicationStatement ignored (eye-exam carries 1 ophthalmic drop regimen)",
        summary: summarizeResource(res),
      });
      continue;
    }

    const dosageArr = Array.isArray(res.dosage) ? res.dosage.filter(isRecord) : [];
    const hasOphthRoute = dosageArr.some((d) => hasCoding(d.route, ["54485002"], SNOMED));
    const hasOtherRoute = dosageArr.some((d) => d.route !== undefined && !hasCoding(d.route, ["54485002"], SNOMED));
    if (strict) {
      if (
        dosageArr.length !== 1 ||
        !hasOphthRoute ||
        Object.keys(dosageArr[0]!).some((k) => k !== "route")
      ) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationStatement",
          path: "dosage",
          reason: "Closed eye-exam MedicationStatement requires single dosage with SNOMED 54485002 route only",
          summary: summarizeResource(res),
        });
        continue;
      }
    } else if (hasOtherRoute || (!hasOphthRoute && dosageArr.length > 0)) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "MedicationStatement",
        path: "dosage.route",
        reason: "Non-ophthalmic MedicationStatement cannot be mapped to eye-exam topical drop regimen; excluded",
        summary: summarizeResource(res),
      });
      continue;
    }

    const medCc = res.medicationCodeableConcept;
    if (strict && (!isRecord(medCc) || Object.keys(medCc).some((k) => k !== "text") || typeof medCc.text !== "string")) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "MedicationStatement",
        path: "medicationCodeableConcept",
        reason: "Closed eye-exam MedicationStatement requires text-only medicationCodeableConcept",
        summary: summarizeResource(res),
      });
      continue;
    }
    const rawMedLabel = isRecord(medCc) ? sanitizeText(codeableConceptLabel(medCc), { stripControlChars: true }) : undefined;
    if (!rawMedLabel) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "MedicationStatement",
        path: "medicationCodeableConcept",
        reason: "MedicationStatement missing medication text/label; excluded",
        summary: summarizeResource(res),
      });
      continue;
    }

    if (utf8ByteLength(rawMedLabel) > 160) {
      dropRegimenText = truncateUtf8(rawMedLabel, 160).trim();
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "MedicationStatement",
        path: "medicationCodeableConcept.text",
        reason: "Drop regimen text exceeded eye-exam maxLength (160 UTF-8 bytes) and was truncated",
        summary: rawMedLabel,
      });
    } else {
      dropRegimenText = rawMedLabel;
    }
    if (!strict && isRecord(medCc) && Array.isArray(medCc.coding) && medCc.coding.length > 0) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "MedicationStatement",
        path: "medicationCodeableConcept.coding",
        reason: "Structured medication coding flattened to text-only drop regimen in eye-exam compact model",
      });
    }
    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);
  }

  // 5. Target IOP Goals (0..2: OD, OS)
  let targetIopOd: { mmHg: number; description: string } | undefined;
  let targetIopOs: { mmHg: number; description: string } | undefined;

  for (const e of refMap.entries) {
    if (e.resourceType !== "Goal") continue;
    const res = e.resource;
    const subjOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statusOk = checkExactStatus(res, e.entryIndex, "lifecycleStatus", "active", "eye-exam", clinicalUnmapped);
    if (!subjOk || !statusOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }

    const targets = Array.isArray(res.target) ? res.target.filter(isRecord) : [];
    if (targets.length !== 1) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Goal",
        path: "target",
        reason: "Goal must carry a single target IOP measure (LOINC 79892-6 or 79893-4); excluded",
        summary: summarizeResource(res),
      });
      continue;
    }
    const t0 = targets[0]!;
    const isOd = hasCoding(t0.measure, [IOP_LOINC_OD], LOINC);
    const isOs = hasCoding(t0.measure, [IOP_LOINC_OS], LOINC);
    if (!isOd && !isOs) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Goal",
        path: "target[0].measure",
        reason: "Non-IOP Goal measure not carried by eye-exam compact model",
        summary: summarizeResource(res),
      });
      continue;
    }
    if (strict && isRecord(t0.measure) && (t0.measure.text !== undefined || !Array.isArray(t0.measure.coding) || t0.measure.coding.length !== 1)) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Goal",
        path: "target[0].measure",
        reason: "Closed eye-exam Goal.target.measure must have 1 LOINC coding without text",
      });
      continue;
    }

    let rawQty: unknown;
    if (isRecord(t0.detailRange)) {
      if (t0.detailRange.low !== undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Goal",
          path: "target[0].detailRange.low",
          reason: "Target IOP Goal specifies detailRange.low (eye-exam carries upper-bound high only); excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
      rawQty = t0.detailRange.high;
    } else if (!strict && isRecord(t0.detailQuantity)) {
      const comp = typeof t0.detailQuantity.comparator === "string" ? t0.detailQuantity.comparator.trim() : "";
      if (comp && comp !== "<=" && comp !== "<") {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Goal",
          path: "target[0].detailQuantity.comparator",
          reason: `Target IOP comparator "${comp}" cannot be represented as upper-bound detailRange.high; excluded`,
        });
        continue;
      }
      rawQty = { ...t0.detailQuantity, comparator: undefined };
    }

    const qtyRes = parseQuantityNumber(rawQty, {
      label: "Target IOP Goal",
      expectedUcum: "mm[Hg]",
      allowedUnits: new Set(["mm[hg]", "mmhg"]),
      scale: 1,
      stepUnits: 1,
      minSteps: 5,
      maxSteps: 40,
      strict,
    });
    if (!qtyRes.ok) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Goal",
        path: "target[0].detailRange.high",
        reason: `${qtyRes.reason}; excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }
    if (qtyRes.rounded) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Goal",
        path: "target[0].detailRange.high",
        reason: "Target IOP rounded to whole mmHg (eye-exam carries integer 5..=40 mmHg)",
      });
    }

    const defaultDesc = isOd
      ? "Target intraocular pressure (OD - Right eye)"
      : "Target intraocular pressure (OS - Left eye)";
    let descText = defaultDesc;
    if (isRecord(res.description)) {
      if (strict && (Object.keys(res.description).some((k) => k !== "text") || typeof res.description.text !== "string")) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Goal",
          path: "description",
          reason: "Closed eye-exam Goal.description requires text-only CodeableConcept",
        });
        continue;
      }
      const cleanedDesc = sanitizeText(res.description.text, { maxBytes: 80, stripControlChars: true });
      if (cleanedDesc) descText = cleanedDesc;
    }

    if (isOd) {
      if (targetIopOd) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Goal",
          reason: "Duplicate OD target IOP Goal ignored",
          summary: summarizeResource(res),
        });
        continue;
      }
      targetIopOd = { mmHg: qtyRes.steps, description: descText };
    } else {
      if (targetIopOs) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Goal",
          reason: "Duplicate OS target IOP Goal ignored",
          summary: summarizeResource(res),
        });
        continue;
      }
      targetIopOs = { mmHg: qtyRes.steps, description: descText };
    }
    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);
  }

  // 6. Observations & VisionPrescriptions (pass preserving adjacency for PD pairing)
  let pachyOd: number | undefined;
  let pachyOs: number | undefined;
  const visitsByKey = new Map<string, VisitBucket>();
  const prescriptions: ExtractedRx[] = [];
  const parsedPds: ExtractedPd[] = [];

  // Track exam Observation performer consistency
  let hasExamObs = false;
  let examPerfKey: string | undefined; // undefined | "prac:<entryIndex>" | "org"
  let examPerfMixedReported = false;

  const resolveObsPerformer = (res: FhirResource, entryIndex: number): { ok: boolean; key?: string } => {
    if (res.performer === undefined) return { ok: true, key: undefined };
    if (!Array.isArray(res.performer) || res.performer.length === 0) return { ok: true, key: undefined };
    if (res.performer.length > 1) {
      if (strict) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType: "Observation",
          path: "performer",
          reason: "Observation.performer allows at most 1 reference in closed eye-exam profile",
        });
        return { ok: false };
      }
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "performer",
        reason: `Observation has ${res.performer.length} performers; eye-exam carries 1 performer only`,
      });
    }
    const target = refMap.resolve(res.performer[0], res);
    if (!target) {
      if (strict) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType: "Observation",
          path: "performer",
          reason: "Dangling Observation.performer reference in closed eye-exam profile",
        });
        return { ok: false };
      }
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "performer",
        reason: "Unresolved Observation.performer reference ignored",
      });
      return { ok: true, key: undefined };
    }
    if (target.resourceType === "Practitioner" && pracByEntry.has(target.entryIndex)) {
      return { ok: true, key: `prac:${target.entryIndex}` };
    }
    if (target.resourceType === "Organization" && orgData && target.entryIndex === orgData.entryIndex) {
      return { ok: true, key: "org" };
    }
    if (strict) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "performer",
        reason: `Observation.performer references unsupported ${target.resourceType} in closed eye-exam profile`,
      });
      return { ok: false };
    }
    clinicalUnmapped.push({
      entryIndex,
      resourceType: "Observation",
      path: "performer",
      reason: `Observation.performer (${target.resourceType}) not carried by eye-exam compact model`,
    });
    return { ok: true, key: undefined };
  };

  const recordExamPerformer = (perfKey: string | undefined, entryIndex: number): boolean => {
    if (!hasExamObs) {
      hasExamObs = true;
      examPerfKey = perfKey;
      return true;
    }
    if (examPerfKey === perfKey) return true;
    if (strict) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "performer",
        reason: "All exam Observations must share the same performer in closed eye-exam profile",
      });
      return false;
    }
    if (!examPerfMixedReported) {
      examPerfMixedReported = true;
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "performer",
        reason: "Multiple distinct performers across exam Observations; eye-exam assigns a single performer to all exam Observations",
      });
    }
    return true;
  };

  let lastRxIdx = -1;

  for (const e of refMap.entries) {
    const prevRxIdx = lastRxIdx;
    lastRxIdx = -1;

    if (e.resourceType === "VisionPrescription") {
      const res = e.resource;
      const patOk = checkVisionPrescriptionPatient(res, e.entryIndex, refMap, scope, clinicalUnmapped);
      const statusOk = checkExactStatus(res, e.entryIndex, "status", "active", "eye-exam", clinicalUnmapped);
      if (!patOk || !statusOk) {
        skippedEntries.add(e.entryIndex);
        continue;
      }
      if (prescriptions.length >= 4) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "VisionPrescription",
          reason: "Additional VisionPrescription ignored (eye-exam supports max 4 prescriptions)",
          summary: summarizeResource(res),
        });
        continue;
      }

      const rawWritten = typeof res.dateWritten === "string" ? res.dateWritten.trim() : "";
      const dateWritten = extractIsoDate(rawWritten, 1900, 2155);
      if (!dateWritten || (strict && rawWritten.length !== 10)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "VisionPrescription",
          path: "dateWritten",
          reason: `VisionPrescription.dateWritten "${rawWritten}" is not a valid YYYY-MM-DD date in 1900..2155; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (!strict && rawWritten.length > 10) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "VisionPrescription",
          path: "dateWritten",
          reason: "Time-of-day on VisionPrescription.dateWritten truncated to calendar date",
          summary: rawWritten,
        });
      }

      const rawCreated = typeof res.created === "string" ? res.created.trim() : "";
      if (strict && rawCreated !== dateWritten) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "VisionPrescription",
          path: "created",
          reason: `VisionPrescription.created ("${rawCreated}") must equal dateWritten ("${dateWritten}") in closed eye-exam profile`,
        });
        continue;
      } else if (!strict && rawCreated && extractIsoDate(rawCreated, 1900, 2155) !== dateWritten) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "VisionPrescription",
          path: "created",
          reason: `VisionPrescription.created ("${rawCreated}") differs from dateWritten ("${dateWritten}"); eye-exam sets created = dateWritten`,
        });
      }

      // Expiration extension
      let expiresDate: string | undefined;
      if (Array.isArray(res.extension)) {
        for (const ext of res.extension) {
          if (!isRecord(ext)) continue;
          if (ext.url === EXT_RX_EXPIRATION) {
            const expIso = extractIsoDate(ext.valueDate, 1900, 2155);
            if (!expIso || typeof ext.valueDate !== "string" || ext.valueDate.trim().length !== 10) {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "VisionPrescription",
                path: "extension",
                reason: "Invalid valueDate on shc2-eye-exam-rx-expiration extension",
              });
            } else {
              const diff = daysSince1900(expIso) - daysSince1900(dateWritten);
              if (diff < 1 || diff > 4095) {
                clinicalUnmapped.push({
                  entryIndex: e.entryIndex,
                  resourceType: "VisionPrescription",
                  path: "extension",
                  reason: `Prescription expiration offset (${diff} days) outside eye-exam bounds (1..=4095 days after dateWritten)`,
                });
              } else {
                expiresDate = expIso;
              }
            }
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "VisionPrescription",
              path: "extension",
              reason: `Unsupported VisionPrescription extension "${String(ext.url ?? "")}" not carried by eye-exam`,
            });
          }
        }
      }

      // Prescriber (1..1 Practitioner reference OR DAR unknown)
      let prescriberEntryIdx: number | undefined;
      if (!isRecord(res.prescriber)) {
        if (strict) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "VisionPrescription",
            path: "prescriber",
            reason: "VisionPrescription.prescriber is required (1..1) in closed eye-exam profile",
          });
          continue;
        }
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "VisionPrescription",
          path: "prescriber",
          reason: "Missing VisionPrescription.prescriber; emitted with data-absent-reason: unknown",
        });
      } else if (isAllowedDarUnknownExt(res.prescriber.extension) && res.prescriber.reference === undefined) {
        prescriberEntryIdx = undefined;
      } else {
        const target = refMap.resolve(res.prescriber, res);
        if (target && target.resourceType === "Practitioner" && pracByEntry.has(target.entryIndex)) {
          prescriberEntryIdx = target.entryIndex;
        } else {
          if (strict) {
            skippedEntries.add(e.entryIndex);
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "VisionPrescription",
              path: "prescriber",
              reason: "VisionPrescription.prescriber must resolve to a bundled Practitioner or carry data-absent-reason: unknown",
            });
            continue;
          }
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "VisionPrescription",
            path: "prescriber",
            reason: `VisionPrescription.prescriber (${String(res.prescriber.reference ?? res.prescriber.display ?? "unresolved")}) does not resolve to a bundled Practitioner; emitted with data-absent-reason: unknown`,
          });
        }
      }

      // Lens specifications (1..=4)
      const rawSpecs = Array.isArray(res.lensSpecification) ? res.lensSpecification.filter(isRecord) : [];
      if (rawSpecs.length === 0) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "VisionPrescription",
          path: "lensSpecification",
          reason: "VisionPrescription missing lensSpecification entries; excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
      if (rawSpecs.length > 4) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "VisionPrescription",
          path: "lensSpecification",
          reason: `VisionPrescription has ${rawSpecs.length} lensSpecification entries; eye-exam carries first 4 only`,
        });
      }

      const allowedSpecKeys = new Set([
        "product",
        "eye",
        "sphere",
        "cylinder",
        "axis",
        "prism",
        "add",
        "power",
        "backCurve",
        "diameter",
        "duration",
        "color",
        "brand",
        "note",
      ]);

      const specs: Shc2EyeExamLensSpec[] = [];
      let specFatalStrict = false;
      for (let j = 0; j < Math.min(rawSpecs.length, 4); j++) {
        const rs = rawSpecs[j]!;
        for (const sk of Object.keys(rs)) {
          if (!allowedSpecKeys.has(sk)) {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "VisionPrescription",
              path: `lensSpecification[${j}].${sk}`,
              reason: `Unsupported lensSpecification.${sk} not carried by eye-exam compact model`,
            });
          }
        }

        const prodCc = extractCodeableConcept(rs.product, EYE_CC_OPTS);
        const eyeSide = typeof rs.eye === "string" && VALID_EYE_SIDES.has(rs.eye as Shc2EyeExamEyeSide)
          ? (rs.eye as Shc2EyeExamEyeSide)
          : undefined;
        if (!prodCc || !eyeSide) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "VisionPrescription",
            path: `lensSpecification[${j}]`,
            reason: "lensSpecification missing valid product or eye (right|left); skipped",
          });
          if (strict) specFatalStrict = true;
          continue;
        }

        // Canonicalize built-in lens / contact product
        let product: Shc2EyeExamCodeableConcept = prodCc;
        if (prodCc.coding?.length === 1 && !prodCc.text) {
          const pc0 = prodCc.coding[0]!;
          if (pc0.system === PRODUCT_SYSTEM && pc0.code === "lens" && (!pc0.display || pc0.display === "Lens")) {
            product = { coding: [{ system: PRODUCT_SYSTEM, code: "lens", display: "Lens" }] };
          } else if (
            pc0.system === PRODUCT_SYSTEM &&
            pc0.code === "contact" &&
            (!pc0.display || pc0.display === "Contact Lens")
          ) {
            product = { coding: [{ system: PRODUCT_SYSTEM, code: "contact", display: "Contact Lens" }] };
          }
        }

        const outSpec: Shc2EyeExamLensSpec = { product, eye: eyeSide };

        if (typeof rs.sphere === "number") {
          const r = parseExactOrRoundedStep(rs.sphere, 100, 25, -100, 100, strict);
          if (r.ok) {
            outSpec.sphere = formatScaled(r.units * 25, 100);
            if (r.rounded) {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "VisionPrescription",
                path: `lensSpecification[${j}].sphere`,
                reason: `Sphere ${rs.sphere} D rounded to nearest 0.25 D step (${outSpec.sphere})`,
              });
            }
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "VisionPrescription",
              path: `lensSpecification[${j}].sphere`,
              reason: r.reason,
            });
          }
        }

        if (typeof rs.cylinder === "number") {
          const r = parseExactOrRoundedStep(rs.cylinder, 100, 25, -48, 48, strict);
          if (r.ok) {
            outSpec.cylinder = formatScaled(r.units * 25, 100);
            if (r.rounded) {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "VisionPrescription",
                path: `lensSpecification[${j}].cylinder`,
                reason: `Cylinder ${rs.cylinder} D rounded to nearest 0.25 D step (${outSpec.cylinder})`,
              });
            }
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "VisionPrescription",
              path: `lensSpecification[${j}].cylinder`,
              reason: r.reason,
            });
          }
        }

        if (typeof rs.axis === "number") {
          const r = parseExactOrRoundedStep(rs.axis, 1, 1, 1, 180, strict);
          if (r.ok) {
            outSpec.axis = r.units;
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "VisionPrescription",
              path: `lensSpecification[${j}].axis`,
              reason: `Axis ${rs.axis} outside 1..=180 integer degrees`,
            });
          }
        }

        if (Array.isArray(rs.prism) && rs.prism.length > 0) {
          if (rs.prism.length > 2) {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "VisionPrescription",
              path: `lensSpecification[${j}].prism`,
              reason: `lensSpecification has ${rs.prism.length} prism entries; eye-exam carries max 2`,
            });
          }
          const prisms: Shc2EyeExamPrism[] = [];
          for (let k = 0; k < Math.min(rs.prism.length, 2); k++) {
            const pr = rs.prism[k];
            if (!isRecord(pr)) continue;
            const base =
              typeof pr.base === "string" && VALID_PRISM_BASES.has(pr.base as Shc2EyeExamPrismBase)
                ? (pr.base as Shc2EyeExamPrismBase)
                : undefined;
            if (typeof pr.amount !== "number" || !base) {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "VisionPrescription",
                path: `lensSpecification[${j}].prism[${k}]`,
                reason: "Invalid prism amount or base",
              });
              continue;
            }
            const r = parseExactOrRoundedStep(pr.amount, 100, 25, 1, 80, strict);
            if (r.ok) {
              prisms.push({ amount: formatScaled(r.units * 25, 100), base });
              if (r.rounded) {
                clinicalUnmapped.push({
                  entryIndex: e.entryIndex,
                  resourceType: "VisionPrescription",
                  path: `lensSpecification[${j}].prism[${k}].amount`,
                  reason: `Prism amount ${pr.amount} rounded to nearest 0.25 step`,
                });
              }
            } else {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "VisionPrescription",
                path: `lensSpecification[${j}].prism[${k}].amount`,
                reason: r.reason,
              });
            }
          }
          if (prisms.length > 0) outSpec.prism = prisms;
        }

        if (typeof rs.add === "number") {
          const r = parseExactOrRoundedStep(rs.add, 100, 25, 1, 20, strict);
          if (r.ok) {
            outSpec.add = formatScaled(r.units * 25, 100);
            if (r.rounded) {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "VisionPrescription",
                path: `lensSpecification[${j}].add`,
                reason: `Add ${rs.add} D rounded to nearest 0.25 D step`,
              });
            }
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "VisionPrescription",
              path: `lensSpecification[${j}].add`,
              reason: r.reason,
            });
          }
        }

        if (typeof rs.power === "number") {
          const r = parseExactOrRoundedStep(rs.power, 100, 25, -100, 100, strict);
          if (r.ok) {
            outSpec.power = formatScaled(r.units * 25, 100);
            if (r.rounded) {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "VisionPrescription",
                path: `lensSpecification[${j}].power`,
                reason: `Contact power ${rs.power} D rounded to nearest 0.25 D step`,
              });
            }
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "VisionPrescription",
              path: `lensSpecification[${j}].power`,
              reason: r.reason,
            });
          }
        }

        if (typeof rs.backCurve === "number") {
          const r = parseExactOrRoundedStep(rs.backCurve, 100, 1, 600, 1100, strict);
          if (r.ok) {
            outSpec.backCurve = formatScaled(r.units, 100);
            if (r.rounded) {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "VisionPrescription",
                path: `lensSpecification[${j}].backCurve`,
                reason: `backCurve ${rs.backCurve} mm rounded to 0.01 mm`,
              });
            }
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "VisionPrescription",
              path: `lensSpecification[${j}].backCurve`,
              reason: r.reason,
            });
          }
        }

        if (typeof rs.diameter === "number") {
          const r = parseExactOrRoundedStep(rs.diameter, 10, 1, 80, 180, strict);
          if (r.ok) {
            outSpec.diameter = formatScaled(r.units, 10);
            if (r.rounded) {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "VisionPrescription",
                path: `lensSpecification[${j}].diameter`,
                reason: `diameter ${rs.diameter} mm rounded to 0.1 mm`,
              });
            }
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "VisionPrescription",
              path: `lensSpecification[${j}].diameter`,
              reason: r.reason,
            });
          }
        }

        if (isRecord(rs.duration)) {
          const durVal =
            typeof rs.duration.value === "number"
              ? parseExactOrRoundedStep(rs.duration.value, 1, 1, 1, 365, strict)
              : { ok: false as const, reason: "duration.value missing or non-numeric" };
          const rawUnit = typeof rs.duration.unit === "string" ? rs.duration.unit : "";
          const rawCode = typeof rs.duration.code === "string" ? rs.duration.code : "";
          const durUnit = normalizeDurationUnit(rawUnit, rawCode, strict);
          const sysOk = !strict || rs.duration.system === UCUM;
          if (durVal.ok && durUnit && sysOk) {
            outSpec.duration = { value: durVal.units, unit: durUnit, system: UCUM, code: durUnit };
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "VisionPrescription",
              path: `lensSpecification[${j}].duration`,
              reason: !durVal.ok
                ? durVal.reason
                : `Unsupported contact lens duration unit "${rawCode || rawUnit}" (expected UCUM d/wk/mo/a)`,
            });
          }
        }

        if (typeof rs.color === "string") {
          const c = sanitizeText(rs.color, { stripControlChars: true });
          if (c) {
            if (utf8ByteLength(c) > 32) {
              outSpec.color = truncateUtf8(c, 32).trim();
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "VisionPrescription",
                path: `lensSpecification[${j}].color`,
                reason: "lensSpecification.color exceeded 32 bytes and was truncated",
              });
            } else {
              outSpec.color = c;
            }
          }
        }

        if (typeof rs.brand === "string") {
          const br = sanitizeText(rs.brand, { stripControlChars: true });
          if (br) {
            if (utf8ByteLength(br) > 64) {
              outSpec.brand = truncateUtf8(br, 64).trim();
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "VisionPrescription",
                path: `lensSpecification[${j}].brand`,
                reason: "lensSpecification.brand exceeded 64 bytes and was truncated",
              });
            } else {
              outSpec.brand = br;
            }
          }
        }

        if (Array.isArray(rs.note) && rs.note.length > 0) {
          if (rs.note.length > 1) {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "VisionPrescription",
              path: `lensSpecification[${j}].note`,
              reason: `lensSpecification has ${rs.note.length} notes; eye-exam carries first note only`,
            });
          }
          const n0 = rs.note[0];
          if (isRecord(n0) && typeof n0.text === "string") {
            const nt = sanitizeText(n0.text, { stripControlChars: true });
            if (nt) {
              if (utf8ByteLength(nt) > 128) {
                outSpec.note = [{ text: truncateUtf8(nt, 128).trim() }];
                clinicalUnmapped.push({
                  entryIndex: e.entryIndex,
                  resourceType: "VisionPrescription",
                  path: `lensSpecification[${j}].note`,
                  reason: "lensSpecification.note exceeded 128 bytes and was truncated",
                });
              } else {
                outSpec.note = [{ text: nt }];
              }
            }
          }
        }

        specs.push(outSpec);
      }

      if (specs.length === 0 || specFatalStrict) {
        skippedEntries.add(e.entryIndex);
        continue;
      }

      for (const extraRxKey of ["identifier", "encounter"]) {
        if (res[extraRxKey] !== undefined) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "VisionPrescription",
            path: extraRxKey,
            reason: `VisionPrescription.${extraRxKey} not carried by eye-exam compact model`,
          });
        }
      }

      const rxIdx = prescriptions.length;
      prescriptions.push({
        entryIndex: e.entryIndex,
        dateWritten,
        expiresDate,
        prescriberEntryIdx,
        specs,
      });
      lastRxIdx = rxIdx;
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      continue;
    }

    if (e.resourceType !== "Observation") continue;
    const res = e.resource;
    const cls = classifyObservation(res, strict);
    if (!cls.kind) continue;

    const subjOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statusOk = checkExactStatus(res, e.entryIndex, "status", "final", "eye-exam", clinicalUnmapped);
    if (!subjOk || !statusOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }

    if (cls.error) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "code",
        reason: cls.error,
        summary: summarizeResource(res),
      });
      continue;
    }

    if (strict) {
      const catOk =
        Array.isArray(res.category) &&
        res.category.length === 1 &&
        hasCoding(res.category[0], ["exam"], OBS_CAT);
      if (!catOk) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "category",
          reason: "Closed eye-exam Observation requires single observation-category#exam coding",
        });
        continue;
      }
    }

    const perfRes = resolveObsPerformer(res, e.entryIndex);
    if (!perfRes.ok) {
      skippedEntries.add(e.entryIndex);
      continue;
    }

    // 6a. Pupillary Distance Observation (LOINC 8639-7)
    if (cls.kind === "pd") {
      if (strict && (res.bodySite !== undefined || res.method !== undefined || res.note !== undefined)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Unexpected bodySite, method, or note on Pupillary Distance Observation",
        });
        continue;
      }
      const rawEff = typeof res.effectiveDateTime === "string" ? res.effectiveDateTime.trim() : "";
      const effDate = extractIsoDate(rawEff, 1900, 2155);
      if (!effDate || (strict && rawEff.length !== 10)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "effectiveDateTime",
          reason: "Pupillary Distance Observation requires YYYY-MM-DD effectiveDateTime",
          summary: summarizeResource(res),
        });
        continue;
      }

      let binocH: number | undefined;
      let rightH: number | undefined;
      let leftH: number | undefined;
      let pdErr = false;

      if (res.valueQuantity !== undefined) {
        const q = parseQuantityNumber(res.valueQuantity, {
          label: "Binocular PD",
          expectedUcum: "mm",
          allowedUnits: new Set(["mm"]),
          scale: 10,
          stepUnits: 5,
          minSteps: 90,
          maxSteps: 160,
          strict,
        });
        if (q.ok) {
          binocH = q.steps;
          if (q.rounded) {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "valueQuantity",
              reason: "Binocular PD rounded to nearest 0.5 mm step",
            });
          }
        } else {
          pdErr = true;
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "valueQuantity",
            reason: q.reason,
          });
        }
      }

      if (Array.isArray(res.component)) {
        if (res.component.length === 0 || res.component.length > 2) {
          pdErr = true;
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "component",
            reason: "PD Observation component must have 1..2 entries",
          });
        } else {
          for (const comp of res.component) {
            if (!isRecord(comp)) continue;
            const cText = isRecord(comp.code) && typeof comp.code.text === "string" ? comp.code.text.trim() : "";
            const q = parseQuantityNumber(comp.valueQuantity, {
              label: "Monocular PD",
              expectedUcum: "mm",
              allowedUnits: new Set(["mm"]),
              scale: 10,
              stepUnits: 5,
              minSteps: 40,
              maxSteps: 90,
              strict,
            });
            if (!q.ok) {
              pdErr = true;
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "Observation",
                path: "component.valueQuantity",
                reason: q.reason,
              });
              continue;
            }
            if (cText === "Right monocular pupillary distance" || (!strict && /right/i.test(cText))) {
              if (rightH !== undefined) {
                pdErr = true;
                clinicalUnmapped.push({
                  entryIndex: e.entryIndex,
                  resourceType: "Observation",
                  path: "component",
                  reason: "Duplicate right monocular PD component",
                });
              } else {
                rightH = q.steps;
              }
            } else if (cText === "Left monocular pupillary distance" || (!strict && /left/i.test(cText))) {
              if (leftH !== undefined) {
                pdErr = true;
                clinicalUnmapped.push({
                  entryIndex: e.entryIndex,
                  resourceType: "Observation",
                  path: "component",
                  reason: "Duplicate left monocular PD component",
                });
              } else {
                leftH = q.steps;
              }
            } else {
              pdErr = true;
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "Observation",
                path: "component.code.text",
                reason: `Unexpected PD component label "${cText}"`,
              });
            }
          }
        }
      }

      if (pdErr || (binocH === undefined && rightH === undefined && leftH === undefined)) {
        skippedEntries.add(e.entryIndex);
        continue;
      }

      parsedPds.push({
        entryIndex: e.entryIndex,
        prevRxIdx,
        dateWritten: effDate,
        binocH,
        rightH,
        leftH,
        perfKey: perfRes.key,
        paired: false,
      });
      continue;
    }

    // All remaining ophthalmic Observations require eye laterality (OD/OS)
    const lat = extractEyeLaterality(res, refMap, strict, usedBodyStructures);
    if (lat.error) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "bodySite",
        reason: lat.error,
        summary: summarizeResource(res),
      });
      continue;
    }
    if (strict && !lat.fromBodySite) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "bodySite",
        reason: "Exam Observation requires bodySite in closed eye-exam profile",
        summary: summarizeResource(res),
      });
      continue;
    }
    if (lat.side && cls.codeSide && lat.side !== cls.codeSide) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "bodySite",
        reason: `Observation LOINC laterality (${cls.codeSide}) disagrees with bodySite (${lat.side}); excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const side = lat.side ?? cls.codeSide;
    if (!side) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "bodySite",
        reason: "Ophthalmic Observation lacks OD/OS laterality; excluded",
        summary: summarizeResource(res),
      });
      continue;
    }

    if (!recordExamPerformer(perfRes.key, e.entryIndex)) {
      skippedEntries.add(e.entryIndex);
      continue;
    }

    // 6b. Pachymetry (baseline CCT)
    if (cls.kind === "pachy") {
      if (res.effectiveDateTime !== undefined) {
        if (strict) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "effectiveDateTime",
            reason: "Pachymetry Observation must omit effectiveDateTime in closed eye-exam profile",
          });
          continue;
        }
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "effectiveDateTime",
          reason: "Pachymetry effectiveDateTime dropped (eye-exam stores baseline CCT without date)",
        });
      }
      const q = parseQuantityNumber(res.valueQuantity, {
        label: "Pachymetry CCT",
        expectedUcum: "um",
        allowedUnits: new Set(["um", "µm", "μm"]),
        scale: 1,
        stepUnits: 1,
        minSteps: 350,
        maxSteps: 750,
        strict,
      });
      if (!q.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `${q.reason}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (side === "OD") {
        if (pachyOd !== undefined) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            reason: "Duplicate OD Pachymetry Observation ignored",
            summary: summarizeResource(res),
          });
          continue;
        }
        pachyOd = q.steps;
      } else {
        if (pachyOs !== undefined) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            reason: "Duplicate OS Pachymetry Observation ignored",
            summary: summarizeResource(res),
          });
          continue;
        }
        pachyOs = q.steps;
      }
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, e.entryIndex, structuralIgnored);
      continue;
    }

    // 6c. Visit Observations (IOP, VA, C/D, VF MD/PSD, OCT RNFL)
    const tsRes = parseVisitEffective(res.effectiveDateTime, strict);
    if (!tsRes.ok) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: `${tsRes.reason}; excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }

    const vKey = tsRes.value.canonical;
    let bucket = visitsByKey.get(vKey);
    if (!bucket) {
      if (visitsByKey.size >= 64) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Visit exceeds eye-exam maximum of 64 distinct visits; excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
      bucket = { time: tsRes.value, od: {}, os: {} };
      visitsByKey.set(vKey, bucket);
    }

    const eyeData = side === "OD" ? bucket.od : bucket.os;
    let mappedThisObs = false;

    if (cls.kind === "iop") {
      if (eyeData.iopTenths !== undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Duplicate ${side} IOP observation at visit ${vKey} (eye-exam stores one IOP per eye per visit); excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      const q = parseQuantityNumber(res.valueQuantity, {
        label: "IOP",
        expectedUcum: "mm[Hg]",
        allowedUnits: new Set(["mm[hg]", "mmhg"]),
        scale: 10,
        stepUnits: 1,
        minSteps: 30,
        maxSteps: 800,
        strict,
      });
      if (!q.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `${q.reason}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (q.rounded) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: "IOP rounded to 0.1 mmHg precision",
        });
      }
      if (res.method !== undefined) {
        const mRes = normalizeTonometryMethod(res.method, strict);
        if (mRes.ok) {
          eyeData.iopMethod = mRes.method;
        } else {
          if (strict) {
            skippedEntries.add(e.entryIndex);
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "method",
              reason: mRes.reason,
            });
            continue;
          }
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "method",
            reason: `${mRes.reason}; method omitted`,
          });
        }
      }
      eyeData.iopTenths = q.steps;
      mappedThisObs = true;
    } else if (cls.kind === "va-uncorr" || cls.kind === "va-habitual" || cls.kind === "va-corr") {
      const isUncorr = cls.kind === "va-uncorr";
      const isHabitual = cls.kind === "va-habitual";
      if (
        (isUncorr && eyeData.vaUncorrH !== undefined) ||
        (isHabitual && eyeData.vaHabitualH !== undefined) ||
        (!isUncorr && !isHabitual && eyeData.vaCorrH !== undefined)
      ) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Duplicate ${side} ${isUncorr ? "uncorrected" : isHabitual ? "habitual corrected" : "best-corrected"} VA at visit ${vKey}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      const q = parseQuantityNumber(res.valueQuantity, {
        label: "Visual Acuity",
        expectedUcum: "{LogMAR}",
        allowedUnits: new Set(["{logmar}", "logmar"]),
        scale: 100,
        stepUnits: 1,
        minSteps: -30,
        maxSteps: 300,
        strict,
      });
      if (!q.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `${q.reason}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (q.rounded) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: "Visual acuity LogMAR rounded to 0.01 precision",
        });
      }
      if (res.component !== undefined) {
        const expectedSnellen = computeSnellen(q.steps);
        const comps = Array.isArray(res.component) ? res.component : [];
        const validDerived =
          comps.length === 1 &&
          isRecord(comps[0]) &&
          isRecord(comps[0].code) &&
          comps[0].code.text === "Snellen equivalent (derived)" &&
          comps[0].valueString === expectedSnellen &&
          Object.keys(comps[0]).every((k) => k === "code" || k === "valueString");
        if (!validDerived) {
          if (strict) {
            skippedEntries.add(e.entryIndex);
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component",
              reason: `VA derived Snellen component does not match expected "${expectedSnellen}"`,
            });
            continue;
          }
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "component",
            reason: "Additional or non-matching VA component replaced with derived Snellen equivalent",
          });
        }
      }
      if (isUncorr) eyeData.vaUncorrH = q.steps;
      else if (isHabitual) eyeData.vaHabitualH = q.steps;
      else eyeData.vaCorrH = q.steps;
      mappedThisObs = true;
    } else if (cls.kind === "cd") {
      if (eyeData.cdTenths !== undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Duplicate ${side} C/D ratio at visit ${vKey}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      const q = parseQuantityNumber(res.valueQuantity, {
        label: "Cup-to-Disc Ratio",
        expectedUcum: "{ratio}",
        allowedUnits: new Set(["{ratio}", "ratio", "1"]),
        scale: 10,
        stepUnits: 1,
        minSteps: 1,
        maxSteps: 10,
        strict,
      });
      if (!q.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `${q.reason}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (q.rounded) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: "Cup-to-disc ratio rounded to 0.1 precision",
        });
      }
      eyeData.cdTenths = q.steps;
      mappedThisObs = true;
    } else if (cls.kind === "vf-md" || cls.kind === "vf-psd") {
      const isMd = cls.kind === "vf-md";
      if ((isMd && eyeData.vfMdTenths !== undefined) || (!isMd && eyeData.vfPsdTenths !== undefined)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Duplicate ${side} visual field ${isMd ? "MD" : "PSD"} at visit ${vKey}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      const q = parseQuantityNumber(res.valueQuantity, {
        label: isMd ? "Visual Field MD" : "Visual Field PSD",
        expectedUcum: "dB",
        allowedUnits: new Set(["db", "decibels", "decibel"]),
        scale: 10,
        stepUnits: 1,
        minSteps: isMd ? -350 : 0,
        maxSteps: isMd ? 100 : 200,
        strict,
      });
      if (!q.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `${q.reason}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (q.rounded) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `Visual field ${isMd ? "MD" : "PSD"} rounded to 0.1 dB precision`,
        });
      }
      if (isMd) eyeData.vfMdTenths = q.steps;
      else eyeData.vfPsdTenths = q.steps;
      mappedThisObs = true;
    } else if (cls.kind === "rnfl") {
      if (eyeData.rnflUm !== undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Duplicate ${side} OCT RNFL at visit ${vKey}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      const q = parseQuantityNumber(res.valueQuantity, {
        label: "OCT RNFL",
        expectedUcum: "um",
        allowedUnits: new Set(["um", "µm", "μm"]),
        scale: 1,
        stepUnits: 1,
        minSteps: 30,
        maxSteps: 150,
        strict,
      });
      if (!q.ok) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `${q.reason}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (q.rounded) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: "OCT RNFL thickness rounded to whole um",
        });
      }
      eyeData.rnflUm = q.steps;
      mappedThisObs = true;
    } else if (cls.kind === "refraction") {
      if (eyeData.refraction !== undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Duplicate ${side} Clinical Refraction at visit ${vKey}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (strict && res.valueQuantity !== undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: "Clinical Refraction Observation must use component[] without valueQuantity",
        });
        continue;
      }
      const comps = Array.isArray(res.component) ? res.component.filter(isRecord) : [];
      if (comps.length === 0 || (strict && comps.length > 3)) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "component",
          reason: "Clinical Refraction Observation requires 1..=3 sphere/cylinder/axis components; excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
      const refData: EyeRefractionData = {};
      let refFatal = false;
      for (let ci = 0; ci < comps.length; ci++) {
        const comp = comps[ci]!;
        if (hasCoding(comp.code, [REFRACTION_SPHERE_SNOMED], SNOMED)) {
          if (refData.sphereQ !== undefined) {
            refFatal = true;
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: `component[${ci}]`,
              reason: "Duplicate refraction sphere component",
            });
            continue;
          }
          const q = parseQuantityNumber(comp.valueQuantity, {
            label: "Refraction sphere",
            expectedUcum: "[diop]",
            allowedUnits: new Set(["[diop]", "d", "diopter", "diopters"]),
            scale: 100,
            stepUnits: 25,
            minSteps: -100,
            maxSteps: 100,
            strict,
          });
          if (!q.ok) {
            refFatal = true;
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: `component[${ci}].valueQuantity`,
              reason: q.reason,
            });
            continue;
          }
          if (q.rounded) {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: `component[${ci}].valueQuantity`,
              reason: "Refraction sphere rounded to nearest 0.25 D step",
            });
          }
          refData.sphereQ = q.steps;
        } else if (hasCoding(comp.code, [REFRACTION_CYL_SNOMED], SNOMED)) {
          if (refData.cylQ !== undefined) {
            refFatal = true;
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: `component[${ci}]`,
              reason: "Duplicate refraction cylinder component",
            });
            continue;
          }
          const q = parseQuantityNumber(comp.valueQuantity, {
            label: "Refraction cylinder",
            expectedUcum: "[diop]",
            allowedUnits: new Set(["[diop]", "d", "diopter", "diopters"]),
            scale: 100,
            stepUnits: 25,
            minSteps: -48,
            maxSteps: 48,
            strict,
          });
          if (!q.ok) {
            refFatal = true;
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: `component[${ci}].valueQuantity`,
              reason: q.reason,
            });
            continue;
          }
          if (q.rounded) {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: `component[${ci}].valueQuantity`,
              reason: "Refraction cylinder rounded to nearest 0.25 D step",
            });
          }
          refData.cylQ = q.steps;
        } else if (hasCoding(comp.code, [REFRACTION_AXIS_SNOMED], SNOMED)) {
          if (refData.axis !== undefined) {
            refFatal = true;
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: `component[${ci}]`,
              reason: "Duplicate refraction axis component",
            });
            continue;
          }
          const q = parseQuantityNumber(comp.valueQuantity, {
            label: "Refraction axis",
            expectedUcum: "deg",
            allowedUnits: new Set(["deg", "degree", "degrees", "°"]),
            scale: 1,
            stepUnits: 1,
            minSteps: 1,
            maxSteps: 180,
            strict,
          });
          if (!q.ok) {
            refFatal = true;
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: `component[${ci}].valueQuantity`,
              reason: q.reason,
            });
            continue;
          }
          refData.axis = q.steps;
        } else {
          if (strict) refFatal = true;
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: `component[${ci}]`,
            reason: `Unsupported refraction component (${codeableConceptLabel(comp.code) ?? "unknown"})`,
          });
        }
      }
      const hasAnyComp =
        refData.sphereQ !== undefined || refData.cylQ !== undefined || refData.axis !== undefined;
      if (!hasAnyComp || (strict && refFatal)) {
        skippedEntries.add(e.entryIndex);
        continue;
      }
      eyeData.refraction = refData;
      mappedThisObs = true;
    }

    if (!mappedThisObs) continue;

    // Visit note handling
    if (Array.isArray(res.note) && res.note.length > 0) {
      if (res.note.length > 1) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "note",
          reason: `Observation has ${res.note.length} notes; eye-exam carries 1 visit note only`,
        });
      }
      const n0 = res.note[0];
      if (isRecord(n0) && typeof n0.text === "string") {
        const cleaned = sanitizeText(n0.text, { stripControlChars: true });
        if (cleaned) {
          let keptNote = cleaned;
          if (utf8ByteLength(cleaned) > 160) {
            keptNote = truncateUtf8(cleaned, 160).trim();
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "note",
              reason: "Visit note exceeded eye-exam maxLength (160 UTF-8 bytes) and was truncated",
              summary: truncateUtf8(cleaned, 80),
            });
          }
          if (bucket.note && bucket.note !== keptNote) {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "note",
              reason: `Conflicting notes within same eye-exam visit ${vKey}; kept first note`,
              summary: keptNote,
            });
          } else {
            bucket.note = keptNote;
          }
        }
      }
    }

    // Honestly record seconds truncation & unsupported fields on mapped visit observations
    if (tsRes.value.secondsTruncated !== undefined) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: `Sub-minute seconds (:${String(tsRes.value.secondsTruncated).padStart(2, "0")}) truncated to :00 in eye-exam visit timestamp`,
        summary: String(res.effectiveDateTime),
      });
    }
    if (cls.kind !== "iop" && res.method !== undefined) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "method",
        reason: `Observation.method not carried on ${cls.kind} Observation by eye-exam compact model`,
        summary: codeableConceptLabel(res.method),
      });
    }
    for (const extraObsKey of [
      "identifier",
      "basedOn",
      "partOf",
      "focus",
      "encounter",
      "dataAbsentReason",
      "interpretation",
      "specimen",
      "device",
      "referenceRange",
      "hasMember",
      "derivedFrom",
    ]) {
      if (res[extraObsKey] !== undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: extraObsKey,
          reason: `Observation.${extraObsKey} not carried by eye-exam compact model`,
        });
      }
    }
    if (!strict && res.issued !== undefined) {
      structuralIgnored.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "issued",
        reason: "Observation.issued administrative timestamp ignored",
      });
    }

    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);
  }

  // Pair Pupillary Distance Observations with VisionPrescriptions (adjacent first, then date+performer fallback)
  const expectedPdPerfForRx = (rx: ExtractedRx): string | undefined =>
    rx.prescriberEntryIdx !== undefined ? `prac:${rx.prescriberEntryIdx}` : examPerfKey;

  for (const pd of parsedPds) {
    if (pd.prevRxIdx >= 0 && pd.prevRxIdx < prescriptions.length) {
      const rx = prescriptions[pd.prevRxIdx]!;
      const perfOk = !strict ? true : pd.perfKey === expectedPdPerfForRx(rx);
      if (!rx.pd && pd.dateWritten === rx.dateWritten && perfOk) {
        rx.pd = { binocH: pd.binocH, rightH: pd.rightH, leftH: pd.leftH };
        pd.paired = true;
        mappedEntries.add(pd.entryIndex);
        const pdEntry = refMap.entries.find((x) => x.entryIndex === pd.entryIndex);
        if (pdEntry) {
          checkResourceNarrative(pdEntry.resource, pdEntry.entryIndex, clinicalUnmapped, structuralIgnored);
          recordStructuralMeta(pdEntry.resource, pdEntry.entryIndex, structuralIgnored);
        }
      }
    }
  }
  for (const pd of parsedPds) {
    if (pd.paired) continue;
    let matched = false;
    for (const rx of prescriptions) {
      const perfOk = !strict ? true : pd.perfKey === expectedPdPerfForRx(rx);
      if (!rx.pd && pd.dateWritten === rx.dateWritten && perfOk) {
        rx.pd = { binocH: pd.binocH, rightH: pd.rightH, leftH: pd.leftH };
        pd.paired = true;
        mappedEntries.add(pd.entryIndex);
        const pdEntry = refMap.entries.find((x) => x.entryIndex === pd.entryIndex);
        if (pdEntry) {
          checkResourceNarrative(pdEntry.resource, pdEntry.entryIndex, clinicalUnmapped, structuralIgnored);
          recordStructuralMeta(pdEntry.resource, pdEntry.entryIndex, structuralIgnored);
        }
        matched = true;
        break;
      }
    }
    if (!matched) {
      skippedEntries.add(pd.entryIndex);
      clinicalUnmapped.push({
        entryIndex: pd.entryIndex,
        resourceType: "Observation",
        reason: "Pupillary Distance Observation does not match any VisionPrescription (dateWritten/performer); excluded",
      });
    }
  }

  // Mark BodyStructure entries that were resolved for laterality as mapped
  for (const bsIdx of usedBodyStructures) {
    mappedEntries.add(bsIdx);
    const bsEntry = refMap.entries.find((x) => x.entryIndex === bsIdx);
    if (bsEntry) {
      checkResourceNarrative(bsEntry.resource, bsIdx, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(bsEntry.resource, bsIdx, structuralIgnored);
    }
  }

  // Build canonical Practitioner table in strict first-use order (exam performer first, then Rx prescribers)
  const orderedPracs: ExtractedPractitioner[] = [];
  const pracEntryToSlot = new Map<number, number>();
  const registerPrac = (entryIdx: number): number | undefined => {
    const existing = pracEntryToSlot.get(entryIdx);
    if (existing !== undefined) return existing;
    const p = pracByEntry.get(entryIdx);
    if (!p) return undefined;
    if (orderedPracs.length >= 5) {
      clinicalUnmapped.push({
        entryIndex: entryIdx,
        resourceType: "Practitioner",
        reason: "Practitioner exceeds eye-exam maximum of 5 referenced Practitioners; excluded",
      });
      return undefined;
    }
    const slot = orderedPracs.length;
    orderedPracs.push(p);
    pracEntryToSlot.set(entryIdx, slot);
    mappedEntries.add(entryIdx);
    return slot;
  };

  let examPerfPracSlot: number | undefined;
  let examPerfIsOrg = false;
  if (examPerfKey?.startsWith("prac:")) {
    examPerfPracSlot = registerPrac(Number(examPerfKey.slice(5)));
  } else if (examPerfKey === "org") {
    examPerfIsOrg = true;
  }

  for (const rx of prescriptions) {
    if (rx.prescriberEntryIdx !== undefined) {
      const slot = registerPrac(rx.prescriberEntryIdx);
      if (slot === undefined) {
        rx.prescriberEntryIdx = undefined;
      }
    }
  }

  // Report any unreferenced Practitioner entries (the closed profiles forbid orphan Practitioners)
  for (const [entryIdx, prac] of pracByEntry) {
    if (!pracEntryToSlot.has(entryIdx)) {
      skippedEntries.add(entryIdx);
      clinicalUnmapped.push({
        entryIndex: entryIdx,
        resourceType: "Practitioner",
        reason: "Unreferenced Practitioner resource excluded (eye-exam forbids orphan Practitioners)",
        summary: summarizeResource(prac.resource),
      });
    }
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
      reason: `Resource ${e.resourceType} is not supported by eye-exam compact model`,
      summary: summarizeResource(e.resource),
    });
  }

  // Verify minimum clinical content required by the closed eye-exam profiles
  const sortedVisits = [...visitsByKey.values()].sort((a, b) => compareVisits(a.time, b.time));
  if (sortedVisits.length === 0 && prescriptions.length === 0) {
    if (strict) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        reason: "Bundle contains no valid eye-exam visit Observations or VisionPrescriptions",
      });
    } else {
      throw new Error("Bundle contains no valid eye-exam visit Observations or VisionPrescriptions");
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
        `Strict SHC2 eye-exam projection refused (${clinicalUnmapped.length} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${preview || "unmapped entries present"}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
  }

  // Assemble Shc2EyeExamBundle entries in the order the Pack's samples and view piece use
  const entries: Shc2EyeExamBundleEntry[] = [];
  let nextIdx = 0;

  // 1. Patient at resource:0
  const patRes: Shc2EyeExamPatient = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [PROF_PATIENT] },
    ...(patientName ? { name: [patientName] } : {}),
    ...(patientGender ? { gender: patientGender } : {}),
    ...(patientBirthDate ? { birthDate: patientBirthDate } : {}),
  };
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: patRes });

  // 2. Practitioners (resource:1 .. resource:orderedPracs.length)
  for (const prac of orderedPracs) {
    const idStr = String(nextIdx);
    const pracRes: Shc2EyeExamPractitioner = {
      resourceType: "Practitioner",
      id: idStr,
      meta: { profile: [PROF_PRACTITIONER] },
      ...(prac.npi ? { identifier: [{ system: US_NPI, value: prac.npi }] } : {}),
      ...(prac.name ? { name: [{ text: prac.name }] } : {}),
      ...(prac.phone ? { telecom: [{ system: "phone", value: prac.phone }] } : {}),
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: pracRes });
  }

  // 3. Organization (0..1)
  let orgResourceIdx: number | undefined;
  if (orgData) {
    orgResourceIdx = nextIdx;
    const orgRes: Shc2EyeExamOrganization = {
      resourceType: "Organization",
      id: String(nextIdx),
      meta: { profile: [PROF_ORGANIZATION] },
      name: orgData.name,
      ...(orgData.phone ? { telecom: [{ system: "phone", value: orgData.phone }] } : {}),
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: orgRes });
  }

  const examPerfRef =
    examPerfPracSlot !== undefined
      ? [{ reference: `resource:${1 + examPerfPracSlot}` }]
      : examPerfIsOrg && orgResourceIdx !== undefined
        ? [{ reference: `resource:${orgResourceIdx}` }]
        : undefined;

  // 3b. Deterministic Eyes on FHIR BodyStructure OD/OS stubs
  const hasAnyEyeField = (eye: EyeData): boolean =>
    eye.iopTenths !== undefined ||
    eye.vaUncorrH !== undefined ||
    eye.vaHabitualH !== undefined ||
    eye.vaCorrH !== undefined ||
    eye.cdTenths !== undefined ||
    eye.vfMdTenths !== undefined ||
    eye.vfPsdTenths !== undefined ||
    eye.rnflUm !== undefined ||
    eye.refraction !== undefined;

  const needBsOd = pachyOd !== undefined || sortedVisits.some((v) => hasAnyEyeField(v.od));
  const needBsOs = pachyOs !== undefined || sortedVisits.some((v) => hasAnyEyeField(v.os));

  let bsOdResourceIdx: number | undefined;
  let bsOsResourceIdx: number | undefined;
  const pushBodyStructure = (isOd: boolean): number => {
    const idNum = nextIdx;
    const bsRes: Shc2EyeExamBodyStructure = {
      resourceType: "BodyStructure",
      id: String(idNum),
      meta: { profile: [PROF_BODY_STRUCTURE] },
      location: { coding: [{ system: SNOMED, code: "244486005", display: "Entire eye" }] },
      locationQualifier: [
        {
          coding: [
            {
              system: SNOMED,
              code: isOd ? "24028007" : "7771000",
              display: isOd ? "Right" : "Left",
            },
          ],
        },
      ],
      patient: { reference: "resource:0" },
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: bsRes });
    return idNum;
  };
  if (needBsOd) bsOdResourceIdx = pushBodyStructure(true);
  if (needBsOs) bsOsResourceIdx = pushBodyStructure(false);

  // 4. Condition (0..1)
  if (conditionOut) {
    const condRes: Shc2EyeExamCondition = {
      resourceType: "Condition",
      id: String(nextIdx),
      meta: { profile: [PROF_CONDITION] },
      ...(conditionOut.clinicalStatus ? { clinicalStatus: conditionOut.clinicalStatus } : {}),
      verificationStatus: conditionOut.verificationStatus,
      category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
      code: conditionOut.code,
      subject: { reference: "resource:0" },
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: condRes });
  }

  // 5. MedicationStatement (0..1)
  if (dropRegimenText !== undefined) {
    const medRes: Shc2EyeExamMedicationStatement = {
      resourceType: "MedicationStatement",
      id: String(nextIdx),
      meta: { profile: [PROF_MED_STMT] },
      status: "active",
      medicationCodeableConcept: { text: dropRegimenText },
      subject: { reference: "resource:0" },
      dosage: [{ route: { coding: [{ system: SNOMED, code: "54485002", display: "Ophthalmic route" }] } }],
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: medRes });
  }

  // 6. Target IOP Goals (OD then OS)
  const pushGoal = (isOd: boolean, g: { mmHg: number; description: string }) => {
    const goalRes: Shc2EyeExamTargetIopGoal = {
      resourceType: "Goal",
      id: String(nextIdx),
      meta: { profile: [PROF_GOAL] },
      lifecycleStatus: "active",
      description: { text: g.description },
      subject: { reference: "resource:0" },
      target: [
        {
          measure: {
            coding: [
              {
                system: LOINC,
                code: isOd ? IOP_LOINC_OD : IOP_LOINC_OS,
                display: isOd ? "Right eye Intraocular pressure" : "Left eye Intraocular pressure",
              },
            ],
          },
          detailRange: {
            high: { value: g.mmHg, unit: "mmHg", system: UCUM, code: "mm[Hg]" },
          },
        },
      ],
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: goalRes });
  };
  if (targetIopOd) pushGoal(true, targetIopOd);
  if (targetIopOs) pushGoal(false, targetIopOs);

  const examCat = [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }];
  const bodySiteOd: Shc2EyeExamBodySite = {
    ...(bsOdResourceIdx !== undefined
      ? { extension: [{ url: EXT_BODY_SITE, valueReference: { reference: `resource:${bsOdResourceIdx}` } }] }
      : {}),
    coding: [{ system: SNOMED, code: "1290032005", display: "Structure of right eye proper" }],
  };
  const bodySiteOs: Shc2EyeExamBodySite = {
    ...(bsOsResourceIdx !== undefined
      ? { extension: [{ url: EXT_BODY_SITE, valueReference: { reference: `resource:${bsOsResourceIdx}` } }] }
      : {}),
    coding: [{ system: SNOMED, code: "1290031003", display: "Structure of left eye proper" }],
  };

  // 7. Pachymetry Observations (OD then OS)
  const pushPachy = (isOd: boolean, um: number) => {
    const obs: Shc2EyeExamObservation = {
      resourceType: "Observation",
      id: String(nextIdx),
      meta: { profile: [PROF_PACHY] },
      status: "final",
      category: examCat,
      code: {
        coding: [
          {
            system: LOINC,
            code: isOd ? PACHY_LOINC_OD : PACHY_LOINC_OS,
            display: isOd
              ? "Right cornea Central corneal thickness Pachymetry"
              : "Left cornea Central corneal thickness Pachymetry",
          },
        ],
      },
      subject: { reference: "resource:0" },
      ...(examPerfRef ? { performer: examPerfRef } : {}),
      valueQuantity: { value: um, unit: "um", system: UCUM, code: "um" },
      bodySite: isOd ? bodySiteOd : bodySiteOs,
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: obs });
  };
  if (pachyOd !== undefined) pushPachy(true, pachyOd);
  if (pachyOs !== undefined) pushPachy(false, pachyOs);

  // 8. Per-Visit, Per-Eye Observations (OD then OS)
  for (const v of sortedVisits) {
    let pendingNote = v.note;
    const takeNote = (): [{ text: string }] | undefined => {
      if (!pendingNote) return undefined;
      const n = pendingNote;
      pendingNote = undefined;
      return [{ text: n }];
    };

    const emitEye = (isOd: boolean, eye: EyeData) => {
      const bs = isOd ? bodySiteOd : bodySiteOs;
      if (eye.iopTenths !== undefined) {
        const note = takeNote();
        const obs: Shc2EyeExamObservation = {
          resourceType: "Observation",
          id: String(nextIdx),
          meta: { profile: [PROF_IOP] },
          status: "final",
          category: examCat,
          code: {
            coding: [
              {
                system: LOINC,
                code: isOd ? IOP_LOINC_OD : IOP_LOINC_OS,
                display: isOd ? "Right eye Intraocular pressure" : "Left eye Intraocular pressure",
              },
              { system: SNOMED, code: "41633001", display: "Intraocular pressure" },
            ],
          },
          subject: { reference: "resource:0" },
          effectiveDateTime: v.time.canonical,
          ...(examPerfRef ? { performer: examPerfRef } : {}),
          valueQuantity: { value: formatScaled(eye.iopTenths, 10), unit: "mmHg", system: UCUM, code: "mm[Hg]" },
          ...(note ? { note } : {}),
          bodySite: bs,
          ...(eye.iopMethod ? { method: eye.iopMethod } : {}),
        };
        entries.push({ fullUrl: `resource:${nextIdx++}`, resource: obs });
      }
      if (eye.vaUncorrH !== undefined) {
        const note = takeNote();
        const obs: Shc2EyeExamObservation = {
          resourceType: "Observation",
          id: String(nextIdx),
          meta: { profile: [PROF_VA] },
          status: "final",
          category: examCat,
          code: {
            coding: [
              {
                system: LOINC,
                code: isOd ? VA_UNCORR_LOINC_OD : VA_UNCORR_LOINC_OS,
                display: isOd
                  ? "Visual acuity uncorrected Right eye by Snellen eye chart"
                  : "Visual acuity uncorrected Left eye by Snellen eye chart",
              },
            ],
            text: "Visual acuity uncorrected (LogMAR)",
          },
          subject: { reference: "resource:0" },
          effectiveDateTime: v.time.canonical,
          ...(examPerfRef ? { performer: examPerfRef } : {}),
          valueQuantity: { value: formatScaled(eye.vaUncorrH, 100), unit: "LogMAR", system: UCUM, code: "{LogMAR}" },
          ...(note ? { note } : {}),
          bodySite: bs,
          component: [
            { code: { text: "Snellen equivalent (derived)" }, valueString: computeSnellen(eye.vaUncorrH) },
          ],
        };
        entries.push({ fullUrl: `resource:${nextIdx++}`, resource: obs });
      }
      if (eye.vaHabitualH !== undefined) {
        const note = takeNote();
        const obs: Shc2EyeExamObservation = {
          resourceType: "Observation",
          id: String(nextIdx),
          meta: { profile: [PROF_VA] },
          status: "final",
          category: examCat,
          code: {
            coding: [{ system: SNOMED, code: VA_HABITUAL_SNOMED, display: "Corrected visual acuity" }],
            text: "Visual acuity habitual corrected (LogMAR)",
          },
          subject: { reference: "resource:0" },
          effectiveDateTime: v.time.canonical,
          ...(examPerfRef ? { performer: examPerfRef } : {}),
          valueQuantity: { value: formatScaled(eye.vaHabitualH, 100), unit: "LogMAR", system: UCUM, code: "{LogMAR}" },
          ...(note ? { note } : {}),
          bodySite: bs,
          component: [
            { code: { text: "Snellen equivalent (derived)" }, valueString: computeSnellen(eye.vaHabitualH) },
          ],
        };
        entries.push({ fullUrl: `resource:${nextIdx++}`, resource: obs });
      }
      if (eye.vaCorrH !== undefined) {
        const note = takeNote();
        const obs: Shc2EyeExamObservation = {
          resourceType: "Observation",
          id: String(nextIdx),
          meta: { profile: [PROF_VA] },
          status: "final",
          category: examCat,
          code: {
            coding: [
              {
                system: LOINC,
                code: isOd ? VA_CORR_LOINC_OD : VA_CORR_LOINC_OS,
                display: isOd
                  ? "Visual acuity best corrected Right eye by Snellen eye chart"
                  : "Visual acuity best corrected Left eye by Snellen eye chart",
              },
            ],
            text: "Visual acuity best corrected (LogMAR)",
          },
          subject: { reference: "resource:0" },
          effectiveDateTime: v.time.canonical,
          ...(examPerfRef ? { performer: examPerfRef } : {}),
          valueQuantity: { value: formatScaled(eye.vaCorrH, 100), unit: "LogMAR", system: UCUM, code: "{LogMAR}" },
          ...(note ? { note } : {}),
          bodySite: bs,
          component: [
            { code: { text: "Snellen equivalent (derived)" }, valueString: computeSnellen(eye.vaCorrH) },
          ],
        };
        entries.push({ fullUrl: `resource:${nextIdx++}`, resource: obs });
      }
      if (eye.cdTenths !== undefined) {
        const note = takeNote();
        const obs: Shc2EyeExamObservation = {
          resourceType: "Observation",
          id: String(nextIdx),
          meta: { profile: [PROF_CD] },
          status: "final",
          category: examCat,
          code: {
            coding: [
              {
                system: LOINC,
                code: isOd ? CD_LOINC_OD : CD_LOINC_OS,
                display: isOd
                  ? "Right optic nerve Cup-disc ratio by Ophthalmoscopy"
                  : "Left optic nerve Cup-disc ratio by Ophthalmoscopy",
              },
            ],
          },
          subject: { reference: "resource:0" },
          effectiveDateTime: v.time.canonical,
          ...(examPerfRef ? { performer: examPerfRef } : {}),
          valueQuantity: { value: formatScaled(eye.cdTenths, 10), unit: "{ratio}", system: UCUM, code: "{ratio}" },
          ...(note ? { note } : {}),
          bodySite: bs,
        };
        entries.push({ fullUrl: `resource:${nextIdx++}`, resource: obs });
      }
      if (eye.vfMdTenths !== undefined) {
        const note = takeNote();
        const obs: Shc2EyeExamObservation = {
          resourceType: "Observation",
          id: String(nextIdx),
          meta: { profile: [PROF_VF] },
          status: "final",
          category: examCat,
          code: {
            coding: [{ system: EYE_CS, code: "vf-mean-deviation", display: "Visual field mean deviation" }],
          },
          subject: { reference: "resource:0" },
          effectiveDateTime: v.time.canonical,
          ...(examPerfRef ? { performer: examPerfRef } : {}),
          valueQuantity: { value: formatScaled(eye.vfMdTenths, 10), unit: "dB", system: UCUM, code: "dB" },
          ...(note ? { note } : {}),
          bodySite: bs,
        };
        entries.push({ fullUrl: `resource:${nextIdx++}`, resource: obs });
      }
      if (eye.vfPsdTenths !== undefined) {
        const note = takeNote();
        const obs: Shc2EyeExamObservation = {
          resourceType: "Observation",
          id: String(nextIdx),
          meta: { profile: [PROF_VF] },
          status: "final",
          category: examCat,
          code: {
            coding: [
              { system: EYE_CS, code: "vf-pattern-std-dev", display: "Visual field pattern standard deviation" },
            ],
          },
          subject: { reference: "resource:0" },
          effectiveDateTime: v.time.canonical,
          ...(examPerfRef ? { performer: examPerfRef } : {}),
          valueQuantity: { value: formatScaled(eye.vfPsdTenths, 10), unit: "dB", system: UCUM, code: "dB" },
          ...(note ? { note } : {}),
          bodySite: bs,
        };
        entries.push({ fullUrl: `resource:${nextIdx++}`, resource: obs });
      }
      if (eye.rnflUm !== undefined) {
        const note = takeNote();
        const obs: Shc2EyeExamObservation = {
          resourceType: "Observation",
          id: String(nextIdx),
          meta: { profile: [PROF_RNFL] },
          status: "final",
          category: examCat,
          code: {
            coding: [
              {
                system: EYE_CS,
                code: "oct-rnfl-avg-thickness",
                display: "Peripapillary retinal nerve fiber layer average thickness by OCT",
              },
            ],
          },
          subject: { reference: "resource:0" },
          effectiveDateTime: v.time.canonical,
          ...(examPerfRef ? { performer: examPerfRef } : {}),
          valueQuantity: { value: eye.rnflUm, unit: "um", system: UCUM, code: "um" },
          ...(note ? { note } : {}),
          bodySite: bs,
        };
        entries.push({ fullUrl: `resource:${nextIdx++}`, resource: obs });
      }
      if (eye.refraction !== undefined) {
        const note = takeNote();
        const refComps: Shc2EyeExamRefractionComponent[] = [];
        if (eye.refraction.sphereQ !== undefined) {
          refComps.push({
            code: { coding: [{ system: SNOMED, code: REFRACTION_SPHERE_SNOMED, display: "Spherical lens power" }] },
            valueQuantity: {
              value: formatScaled(eye.refraction.sphereQ * 25, 100),
              unit: "D",
              system: UCUM,
              code: "[diop]",
            },
          });
        }
        if (eye.refraction.cylQ !== undefined) {
          refComps.push({
            code: { coding: [{ system: SNOMED, code: REFRACTION_CYL_SNOMED, display: "Cylindrical lens power" }] },
            valueQuantity: {
              value: formatScaled(eye.refraction.cylQ * 25, 100),
              unit: "D",
              system: UCUM,
              code: "[diop]",
            },
          });
        }
        if (eye.refraction.axis !== undefined) {
          refComps.push({
            code: { coding: [{ system: SNOMED, code: REFRACTION_AXIS_SNOMED, display: "Axis of cylinder" }] },
            valueQuantity: {
              value: eye.refraction.axis,
              unit: "deg",
              system: UCUM,
              code: "deg",
            },
          });
        }
        const obs: Shc2EyeExamObservation = {
          resourceType: "Observation",
          id: String(nextIdx),
          meta: { profile: [PROF_REFRACTION] },
          status: "final",
          category: examCat,
          code: { coding: [{ system: SNOMED, code: REFRACTION_SNOMED, display: "Clinical refraction" }] },
          subject: { reference: "resource:0" },
          effectiveDateTime: v.time.canonical,
          ...(examPerfRef ? { performer: examPerfRef } : {}),
          ...(note ? { note } : {}),
          bodySite: bs,
          component: refComps,
        };
        entries.push({ fullUrl: `resource:${nextIdx++}`, resource: obs });
      }
    };

    emitEye(true, v.od);
    emitEye(false, v.os);
  }

  // 9. Prescriptions + Paired Pupillary Distance Observations
  for (const rx of prescriptions) {
    const prescSlot = rx.prescriberEntryIdx !== undefined ? pracEntryToSlot.get(rx.prescriberEntryIdx) : undefined;
    const prescriberField: Shc2EyeExamVisionPrescription["prescriber"] =
      prescSlot !== undefined
        ? { reference: `resource:${1 + prescSlot}` }
        : { extension: [{ url: EXT_DAR, valueCode: "unknown" }] };

    const vpRes: Shc2EyeExamVisionPrescription = {
      resourceType: "VisionPrescription",
      id: String(nextIdx),
      meta: { profile: [PROF_VISION_RX] },
      ...(rx.expiresDate ? { extension: [{ url: EXT_RX_EXPIRATION, valueDate: rx.expiresDate }] } : {}),
      status: "active",
      created: rx.dateWritten,
      patient: { reference: "resource:0" },
      dateWritten: rx.dateWritten,
      prescriber: prescriberField,
      lensSpecification: rx.specs,
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: vpRes });

    if (rx.pd) {
      const pdPerfRef =
        prescSlot !== undefined ? [{ reference: `resource:${1 + prescSlot}` }] : examPerfRef;
      const comps: Shc2EyeExamPdComponent[] = [];
      if (rx.pd.rightH !== undefined) {
        comps.push({
          code: { text: "Right monocular pupillary distance" },
          valueQuantity: { value: formatScaled(rx.pd.rightH * 5, 10), unit: "mm", system: UCUM, code: "mm" },
        });
      }
      if (rx.pd.leftH !== undefined) {
        comps.push({
          code: { text: "Left monocular pupillary distance" },
          valueQuantity: { value: formatScaled(rx.pd.leftH * 5, 10), unit: "mm", system: UCUM, code: "mm" },
        });
      }
      const pdObs: Shc2EyeExamObservation = {
        resourceType: "Observation",
        id: String(nextIdx),
        meta: { profile: [PROF_PD] },
        status: "final",
        category: examCat,
        code: {
          coding: [{ system: LOINC, code: "8639-7", display: "Eye Pupillary distance.binocular" }],
        },
        subject: { reference: "resource:0" },
        effectiveDateTime: rx.dateWritten,
        ...(pdPerfRef ? { performer: pdPerfRef } : {}),
        ...(rx.pd.binocH !== undefined
          ? {
              valueQuantity: {
                value: formatScaled(rx.pd.binocH * 5, 10),
                unit: "mm",
                system: UCUM,
                code: "mm",
              },
            }
          : {}),
        ...(comps.length > 0 ? { component: comps } : {}),
      };
      entries.push({ fullUrl: `resource:${nextIdx++}`, resource: pdObs });
    }
  }

  const closedBundle: Shc2EyeExamBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_EYE_EXAM_BUNDLE_PROFILE] },
    type: "collection",
    entry: entries,
  };

  return {
    codecName: "eye-exam",
    igLabel: "HL7 FHIR R4 Eye Care Exam & Vision Prescription (Eyes on FHIR / R4)",
    model: { bundle: closedBundle },
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const EYE_EXAM_FROM_BUNDLE: FromBundleProcessor<Shc2EyeExamCardContents> = {
  codecName: "eye-exam",
  igLabel: "HL7 FHIR R4 Eye Care Exam & Vision Prescription (Eyes on FHIR / R4)",
  canProject,
  fromBundle,
};
