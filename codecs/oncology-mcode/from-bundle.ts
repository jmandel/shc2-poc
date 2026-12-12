// Sender-side HL7 FHIR R4 mCODE STU4 (`hl7.fhir.us.mcode#4.0.0`) Bundle -> closed
// `Shc2OncologyMcodeCardContents` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  buildBundleRefMap,
  checkPatientSafetyFields,
  checkResourceNarrative,
  checkResourceSubject,
  checkSafetyExtensions,
  codeableConceptLabel,
  extractCodeableConcept,
  extractHumanName,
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
  validateSinglePatientScope,
  type BundleRefMap,
  type FhirResource,
  type FromBundleIgnoredItem,
  type FromBundleProcessor,
  type FromBundleResult,
  type FromBundleUnmappedItem,
  type IndexedBundleEntry,
  type SinglePatientScopeOk,
} from "../../src/from-bundle.ts";
import type {
  AdministrativeGender,
  EcogScore,
  KarnofskyScore,
  QuantityComparator,
  RadiotherapyStatus,
  Shc2OncologyMcodeBundle,
  Shc2OncologyMcodeBundleEntry,
  Shc2OncologyMcodeCancerDiseaseStatus,
  Shc2OncologyMcodeCancerStage,
  Shc2OncologyMcodeCardContents,
  Shc2OncologyMcodeCodeableConcept,
  Shc2OncologyMcodeCoding,
  Shc2OncologyMcodeEcogPerformanceStatus,
  Shc2OncologyMcodeGenomicVariant,
  Shc2OncologyMcodeIdentifier,
  Shc2OncologyMcodeImmunotherapyFlag,
  Shc2OncologyMcodeKarnofskyPerformanceStatus,
  Shc2OncologyMcodeMedicationStatement,
  Shc2OncologyMcodeOrganization,
  Shc2OncologyMcodePatient,
  Shc2OncologyMcodePractitioner,
  Shc2OncologyMcodePrimaryBodySite,
  Shc2OncologyMcodePrimaryCancerCondition,
  Shc2OncologyMcodeQuantity,
  Shc2OncologyMcodeRadiotherapyCourseSummary,
  Shc2OncologyMcodeRadiotherapyVolume,
  Shc2OncologyMcodeSecondaryCancerCondition,
  Shc2OncologyMcodeSurgicalProcedure,
  Shc2OncologyMcodeTnmCategoryObservation,
  Shc2OncologyMcodeTnmStageGroup,
  Shc2OncologyMcodeTumorMarkerTest,
  TherapyStatus,
} from "./types.ts";

/** Canonical URL of the closed SHC2 Oncology mCODE Bundle profile that enables strict zero-loss projection opt-in. */
export const SHC2_ONCOLOGY_MCODE_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle";

const P_PATIENT = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-patient";
const P_PRACTITIONER = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-practitioner";
const P_ORGANIZATION = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-organization";
const P_PRIMARY = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-primary-cancer-condition";
const P_SECONDARY = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-secondary-cancer-condition";
const P_TNM_GROUP = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-stage-group";
const P_TNM_T = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-primary-tumor";
const P_TNM_N = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-regional-nodes";
const P_TNM_M = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tnm-distant-metastases";
const P_CANCER_STAGE = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-cancer-stage";
const P_DISEASE_STATUS = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-cancer-disease-status";
const P_ECOG = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-ecog-performance-status";
const P_KPS = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-karnofsky-performance-status";
const P_TUMOR_MARKER = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-tumor-marker-test";
const P_GENOMIC_VARIANT = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-genomic-variant";
const P_MED_STMT = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-medication-statement";
const P_FLAG = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-immunotherapy-flag";
const P_RT_VOL = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-radiotherapy-volume";
const P_RT_COURSE = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-radiotherapy-course-summary";
const P_SURGERY = "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-surgical-procedure";

const MCODE_PRIMARY_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-primary-cancer-condition";
const MCODE_SECONDARY_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-secondary-cancer-condition";
const MCODE_TNM_GROUP_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tnm-stage-group";
const MCODE_TNM_T_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tnm-primary-tumor-category";
const MCODE_TNM_N_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tnm-regional-nodes-category";
const MCODE_TNM_M_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tnm-distant-metastases-category";
const MCODE_CANCER_STAGE_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-stage";
const MCODE_DISEASE_STATUS_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-disease-status";
const MCODE_ECOG_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-ecog-performance-status";
const MCODE_KPS_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-karnofsky-performance-status";
const MCODE_TUMOR_MARKER_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-tumor-marker-test";
const MCODE_GENOMIC_VARIANT_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-genomic-variant";
const MCODE_RT_VOL_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-volume";
const MCODE_RT_COURSE_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-course-summary";
const MCODE_SURGERY_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-related-surgical-procedure";
const MCODE_MED_REQ_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-related-medication-request";
const MCODE_MED_ADM_PROFILE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-related-medication-administration";
const GX_MSI_PROFILE = "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/msi";
const GX_TMB_PROFILE = "http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/tmb";

const SNOMED = "http://snomed.info/sct";
const LOINC = "http://loinc.org";
const ICD10 = "http://hl7.org/fhir/sid/icd-10-cm";
const UCUM = "http://unitsofmeasure.org";
const COND_CLIN = "http://terminology.hl7.org/CodeSystem/condition-clinical";
const COND_VER = "http://terminology.hl7.org/CodeSystem/condition-ver-status";
const COND_CAT = "http://terminology.hl7.org/CodeSystem/condition-category";
const OBS_CAT = "http://terminology.hl7.org/CodeSystem/observation-category";
const FLAG_CAT = "http://terminology.hl7.org/CodeSystem/flag-category";
const CODEC_PROV_SYS = "https://lab.smarthealth.cards/CodeSystem/codec-provenance";

const EXT_LATERALITY = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier";
const EXT_HISTOLOGY_MORPH = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-histology-morphology-behavior";
const EXT_DISEASE_STATUS_EV = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-disease-status-evidence-type";
const EXT_COND_RELATED = "http://hl7.org/fhir/StructureDefinition/condition-related";
const EXT_PROC_INTENT = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent";
const EXT_RT_SESSIONS = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions";
const EXT_RT_DOSE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume";
const EXT_RT_MOD_TECH = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique";
const EXT_RT_MODALITY = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality";
const EXT_RT_TECHNIQUE = "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-technique";

const CLOSED_EXT_URLS = new Set([
  EXT_LATERALITY,
  EXT_HISTOLOGY_MORPH,
  EXT_DISEASE_STATUS_EV,
  EXT_COND_RELATED,
  EXT_PROC_INTENT,
  EXT_RT_SESSIONS,
  EXT_RT_DOSE,
  "volume",
  "totalDoseDelivered",
  "fractionsDelivered",
  EXT_RT_MOD_TECH,
  EXT_RT_MODALITY,
  EXT_RT_TECHNIQUE,
]);

const IG_LABEL = "HL7 FHIR R4 Oncology Summary (US mCODE STU4 4.0.0)";

/** Optional projection settings for `fromBundle`. */
export interface OncologyMcodeFromBundleOptions {
  /**
   * When `true` (or automatically when `Bundle.meta.profile` declares `SHC2_ONCOLOGY_MCODE_BUNDLE_PROFILE`),
   * refuse with `FromBundleStrictError` if any clinical field, entry, extension, or contained
   * resource would be dropped or unmapped.
   */
  strict?: boolean;
}

/** Structured error thrown by `fromBundle` in strict mode when unmapped/unsupported content is present. */
export class FromBundleStrictError extends Error {
  readonly codecName = "oncology-mcode";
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

/* ── Projection bounds (limits this projector applies; overflow is reported as unmapped) ── */
const MAX_GIVEN = 6;
const MAX_METASTATIC_SITES = 8;
const MAX_DISEASE_EVIDENCE = 4;
const MAX_BIOMARKERS = 24;
const MAX_REGIMENS = 12;
const MAX_RADIATION = 6;
const MAX_SURGERIES = 6;
const MAX_CC_CODINGS = 4;
const MAX_UNIT_LEN = 64;
const MAX_DECIMAL_SCALE = 9;
const VALID_QTY_COMPARATORS = new Set<QuantityComparator>(["<", "<=", ">=", ">"]);

const MAX_ID_SYSTEM_LEN = 128;
const MAX_ID_VALUE_LEN = 128;
const MAX_FAMILY_LEN = 128;
const MAX_GIVEN_LEN = 64;
const MAX_ONC_NAME_LEN = 128;
const MAX_CENTER_NAME_LEN = 160;
const MAX_PHONE_LEN = 40;
const MAX_HISTOLOGY_LEN = 160;
const MAX_MET_SITE_LEN = 64;
const MAX_VARIANT_NOTE_LEN = 256;
const MAX_REGIMEN_NAME_LEN = 160;
const MAX_TARGET_SITE_LEN = 128;
const MAX_PROCEDURE_LEN = 160;
const MAX_CODING_SYSTEM_LEN = 128;
const MAX_CODING_CODE_LEN = 64;
const MAX_CODING_DISPLAY_LEN = 160;
const MAX_CC_TEXT_LEN = 256;
const MAX_DOSE_CGY = 50_000;
const MAX_FRACTIONS = 100;
const MAX_CYCLES = 99;

const VALID_GENDERS = new Set<AdministrativeGender>(["male", "female", "other", "unknown"]);
const VALID_CLIN_STATUSES = new Set(["active", "recurrence", "relapse", "inactive", "remission", "resolved"]);
const CLIN_STATUS_DISPLAY: Record<string, string> = {
  active: "Active",
  recurrence: "Recurrence",
  relapse: "Relapse",
  inactive: "Inactive",
  remission: "Remission",
  resolved: "Resolved",
};
const VALID_THERAPY_STATUSES = new Set<TherapyStatus>([
  "active",
  "completed",
  "intended",
  "stopped",
  "on-hold",
  "unknown",
  "not-taken",
]);

const LATERALITY_DISPLAY: Record<string, string> = {
  "7771000": "Left",
  "24028007": "Right",
  "51440002": "Right and left",
  "399488007": "Midline",
};

const ECOG_INTERP: Record<number, { code: string; display: string }> = {
  0: { code: "LA9622-7", display: "Fully active, able to carry on all pre-disease performance without restriction" },
  1: {
    code: "LA9623-5",
    display:
      "Restricted in physically strenuous activity but ambulatory and able to carry out work of a light or sedentary nature, e.g., light house work, office work",
  },
  2: {
    code: "LA9624-3",
    display:
      "Ambulatory and capable of all selfcare but unable to carry out any work activities. Up and about more than 50% of waking hours",
  },
  3: {
    code: "LA9625-0",
    display: "Capable of only limited selfcare, confined to bed or chair more than 50% of waking hours",
  },
  4: {
    code: "LA9626-8",
    display: "Completely disabled. Cannot carry on any selfcare. Totally confined to bed or chair",
  },
};

const LL1971_STATUS_DISPLAY: Record<string, string> = {
  "LA9633-4": "Present",
  "LA9634-2": "Absent",
  "LA11884-6": "Indeterminate",
  "LA18198-4": "No call",
};

const BUILTIN_METASTATIC_SITES: ReadonlyArray<{
  slug: string;
  icd10: string;
  icd10Display: string;
  bodySnomed: string;
  bodyDisplay: string;
  keywords: readonly string[];
}> = [
  { slug: "bone", icd10: "C79.51", icd10Display: "Secondary malignant neoplasm of bone", bodySnomed: "272673000", bodyDisplay: "Bone structure", keywords: ["bone", "osseous", "skeletal", "vertebra", "spine"] },
  { slug: "liver", icd10: "C78.7", icd10Display: "Secondary malignant neoplasm of liver and intrahepatic bile duct", bodySnomed: "10200004", bodyDisplay: "Liver structure", keywords: ["liver", "hepatic"] },
  { slug: "brain", icd10: "C79.31", icd10Display: "Secondary malignant neoplasm of brain", bodySnomed: "12738006", bodyDisplay: "Brain structure", keywords: ["brain", "cerebral", "intracranial", "cns"] },
  { slug: "lung", icd10: "C78.00", icd10Display: "Secondary malignant neoplasm of unspecified lung", bodySnomed: "39607008", bodyDisplay: "Lung structure", keywords: ["lung", "pulmonary"] },
  { slug: "adrenal", icd10: "C79.70", icd10Display: "Secondary malignant neoplasm of unspecified adrenal gland", bodySnomed: "23451007", bodyDisplay: "Adrenal structure", keywords: ["adrenal"] },
  { slug: "lymph-node", icd10: "C77.9", icd10Display: "Secondary and unspecified malignant neoplasm of lymph node, unspecified", bodySnomed: "59441001", bodyDisplay: "Structure of lymph node", keywords: ["lymph node", "lymph-node", "nodal"] },
  { slug: "pleura", icd10: "C78.2", icd10Display: "Secondary malignant neoplasm of pleura", bodySnomed: "3120008", bodyDisplay: "Pleural structure", keywords: ["pleura", "pleural"] },
  { slug: "peritoneum", icd10: "C78.6", icd10Display: "Secondary malignant neoplasm of retroperitoneum and peritoneum", bodySnomed: "15425007", bodyDisplay: "Structure of serous membrane of peritoneum", keywords: ["peritoneum", "peritoneal"] },
  { slug: "skin", icd10: "C79.2", icd10Display: "Secondary malignant neoplasm of skin", bodySnomed: "39937001", bodyDisplay: "Skin structure", keywords: ["skin", "cutaneous"] },
];

const KNOWN_CANCER_SNOMED = new Set([
  "254837009", "254637007", "254632001", "363406005", "399068003", "372244006",
  "363418001", "363443007", "254878006", "399326009", "93849006", "363478007",
  "109979007", "118599009", "91861009", "51092000", "109989006", "393563007",
  "255056009", "363349007", "363402007", "109841003", "424413001", "363346000",
  "353431000119107", "363358000",
]);

const KNOWN_TUMOR_MARKER_LOINC = new Set([
  "85337-4", // ER
  "85339-0", // PR
  "48676-1", // HER2
  "85319-2", // HER2 by IHC
  "18474-7", // HER2 gene amplification
  "85147-7", // PD-L1 22C3
  "83052-1", // PD-L1
  "81695-9", // MSI
  "94076-7", // TMB
  "2857-1", // PSA
  "2039-6", // CEA
  "10334-1", // CA-125
  "24108-3", // CA 19-9
  "6875-9", // CA 15-3
  "1834-1", // AFP
  "39004-7", // EGFR Ag
  "509910", // Oncotype DX in mCODE examples
]);

const TNM_GROUP_SNOMED = new Set(["399537006", "399588009"]);
const TNM_GROUP_LOINC = new Set(["21908-9", "21902-2"]);
const TNM_T_SNOMED = new Set(["399504009", "384625004"]);
const TNM_T_LOINC = new Set(["21905-5", "21899-0"]);
const TNM_N_SNOMED = new Set(["399534004", "371494008"]);
const TNM_N_LOINC = new Set(["21906-3", "21900-6"]);
const TNM_M_SNOMED = new Set(["399387003", "371497001"]);
const TNM_M_LOINC = new Set(["21907-1", "21901-4"]);

const DEFAULT_TNM_METHOD: Shc2OncologyMcodeCodeableConcept = {
  coding: [
    {
      system: SNOMED,
      code: "897275008",
      display: "American Joint Committee on Cancer, Cancer Staging Manual, 8th edition neoplasm staging system",
    },
  ],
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
  if (y < 1900 || y > 2155 || mo < 1 || mo > 12 || hh > 23 || mm > 59 || ss > 59) return false;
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

function isLeap(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

function monthDays(y: number, m: number): number {
  const t = [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return t[m - 1] ?? 0;
}

/** Extracts `YYYY`, `YYYY-MM`, or `YYYY-MM-DD` in `1900..=2155` (truncating time if present in non-strict mode). */
function extractOncologyDate(
  raw: unknown,
  strict: boolean,
): { date?: string; timeTruncated?: boolean } {
  if (typeof raw !== "string") return {};
  const s = raw.trim();
  const m = s.match(/^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?(T.+)?$/);
  if (!m) return {};
  const hasTime = Boolean(m[4]);
  if (strict && hasTime) return {};
  const y = Number(m[1]);
  if (y < 1900 || y > 2155) return {};
  if (m[2] !== undefined) {
    const mo = Number(m[2]);
    if (mo < 1 || mo > 12) return {};
    if (m[3] !== undefined) {
      const d = Number(m[3]);
      if (d < 1 || d > monthDays(y, mo)) return {};
      return { date: `${m[1]}-${m[2]}-${m[3]}`, ...(hasTime ? { timeTruncated: true } : {}) };
    }
    if (hasTime) return {};
    return { date: `${m[1]}-${m[2]}` };
  }
  if (hasTime) return {};
  return { date: m[1]! };
}

function hasProfile(res: FhirResource, url: string): boolean {
  if (!isRecord(res.meta) || !Array.isArray(res.meta.profile)) return false;
  return res.meta.profile.some((p) => p === url);
}

function hasProfilePrefix(res: FhirResource, prefix: string): boolean {
  if (!isRecord(res.meta) || !Array.isArray(res.meta.profile)) return false;
  return res.meta.profile.some((p) => typeof p === "string" && p.startsWith(prefix));
}

function declaresClosedOncologyProfile(bundle: FhirResource): boolean {
  return hasProfile(bundle, SHC2_ONCOLOGY_MCODE_BUNDLE_PROFILE);
}

/**
 * Extracts a closed `Shc2OncologyMcodeCodeableConcept` enforcing the closed profile rules:
 * every `Coding` MUST have non-empty `system` (URI without spaces, <= 128B) AND `code` (<= 64B).
 */
function cleanOncCodeableConcept(raw: unknown, maxText = MAX_CC_TEXT_LEN): Shc2OncologyMcodeCodeableConcept | undefined {
  const extracted = extractCodeableConcept(raw, {
    maxCodings: MAX_CC_CODINGS,
    maxSystem: MAX_CODING_SYSTEM_LEN,
    maxCode: MAX_CODING_CODE_LEN,
    maxDisplay: MAX_CODING_DISPLAY_LEN,
    maxText,
    stripControlChars: true,
  });
  if (!extracted) return undefined;
  const codings: Shc2OncologyMcodeCoding[] = [];
  if (extracted.coding) {
    for (const c of extracted.coding) {
      if (c.system && !c.system.includes(" ") && c.code) {
        codings.push({
          system: c.system,
          code: c.code,
          ...(c.display ? { display: c.display } : {}),
        });
      }
    }
  }
  const text = extracted.text;
  if (codings.length === 0 && !text) return undefined;
  return {
    ...(codings.length > 0 ? { coding: codings } : {}),
    ...(text ? { text } : {}),
  };
}

/**
 * Extracts a closed exact-decimal `Shc2OncologyMcodeQuantity` for quantitative `TumorMarkerTest`
 * values (e.g., Oncotype DX recurrence score, TMB mut/Mb, PSA ng/mL).
 */
function cleanOncQuantity(raw: unknown, strict: boolean): Shc2OncologyMcodeQuantity | undefined {
  if (!isRecord(raw)) return undefined;
  const val = raw.value;
  if (typeof val !== "number" || !Number.isFinite(val)) return undefined;
  const normalized = Object.is(val, -0) ? 0 : val;
  const s = normalized.toString();
  // Reject scientific notation or > MAX_DECIMAL_SCALE fractional digits / mantissa > MAX_SAFE_INTEGER
  const m = /^-?(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return undefined;
  const frac = m[2] ?? "";
  if (frac.length > MAX_DECIMAL_SCALE) return undefined;
  const mantissa = Number(`${m[1]!}${frac}`);
  if (!Number.isSafeInteger(mantissa)) return undefined;

  let comparator: QuantityComparator | undefined;
  if (raw.comparator !== undefined) {
    if (typeof raw.comparator === "string" && VALID_QTY_COMPARATORS.has(raw.comparator as QuantityComparator)) {
      comparator = raw.comparator as QuantityComparator;
    } else if (strict) {
      return undefined;
    }
  }
  const unit = sanitizeText(raw.unit, { maxBytes: MAX_UNIT_LEN, stripControlChars: true });
  const sysRaw = sanitizeText(raw.system, { maxBytes: MAX_CODING_SYSTEM_LEN, stripControlChars: true });
  const system = sysRaw && !sysRaw.includes(" ") ? sysRaw : undefined;
  const codeRaw = sanitizeText(raw.code, { maxBytes: MAX_UNIT_LEN, stripControlChars: true });
  if (codeRaw && !system && strict) return undefined;
  const code = system ? codeRaw : undefined;

  return {
    value: normalized,
    ...(comparator ? { comparator } : {}),
    ...(unit ? { unit } : {}),
    ...(system ? { system } : {}),
    ...(code ? { code } : {}),
  };
}

function ccLabel(cc: Shc2OncologyMcodeCodeableConcept): string {
  if (cc.text) return cc.text;
  if (cc.coding?.[0]?.display) return cc.coding[0].display;
  if (cc.coding?.[0]?.code) return cc.coding[0].code;
  return "";
}

function formatPersonNameText(names: unknown, maxBytes: number): string | undefined {
  if (!Array.isArray(names)) return undefined;
  for (const n of names) {
    if (!isRecord(n)) continue;
    const text = sanitizeText(n.text, { maxBytes, stripControlChars: true });
    if (text) return text;
    const parts: string[] = [];
    if (Array.isArray(n.prefix)) {
      for (const p of n.prefix) {
        const s = sanitizeText(p, { stripControlChars: true });
        if (s) parts.push(s);
      }
    }
    if (Array.isArray(n.given)) {
      for (const g of n.given) {
        const s = sanitizeText(g, { stripControlChars: true });
        if (s) parts.push(s);
      }
    }
    const fam = sanitizeText(n.family, { stripControlChars: true });
    if (fam) parts.push(fam);
    if (Array.isArray(n.suffix)) {
      for (const sf of n.suffix) {
        const s = sanitizeText(sf, { stripControlChars: true });
        if (s) parts.push(s);
      }
    }
    if (parts.length > 0) return truncateUtf8(parts.join(" "), maxBytes).trim() || undefined;
  }
  return undefined;
}

function findExtension(res: FhirResource, url: string): FhirResource | undefined {
  if (!Array.isArray(res.extension)) return undefined;
  for (const ex of res.extension) {
    if (isRecord(ex) && ex.url === url) return ex;
  }
  return undefined;
}

function isSecondaryCancerCondition(res: FhirResource): boolean {
  if (res.resourceType !== "Condition") return false;
  if (hasProfile(res, P_SECONDARY) || hasProfile(res, MCODE_SECONDARY_PROFILE)) return true;
  if (findExtension(res, EXT_COND_RELATED)) return true;
  if (hasProfile(res, P_PRIMARY) || hasProfile(res, MCODE_PRIMARY_PROFILE)) return false;
  if (hasCoding(res.code, ["128462008"], SNOMED)) return true;
  if (isRecord(res.code) && Array.isArray(res.code.coding)) {
    for (const c of res.code.coding) {
      if (!isRecord(c)) continue;
      if (c.system === ICD10 && typeof c.code === "string" && /^C7[789]/.test(c.code)) return true;
      if (typeof c.display === "string" && /\b(secondary malignant neoplasm|metastatic)\b/i.test(c.display)) {
        return true;
      }
    }
  }
  return false;
}

function looksLikeCancerCondition(res: FhirResource): boolean {
  if (res.resourceType !== "Condition") return false;
  if (isSecondaryCancerCondition(res)) return false;
  if (hasProfile(res, P_PRIMARY) || hasProfile(res, MCODE_PRIMARY_PROFILE)) return true;
  if (isRecord(res.code)) {
    if (Array.isArray(res.code.coding)) {
      for (const c of res.code.coding) {
        if (!isRecord(c)) continue;
        if (c.system === SNOMED && typeof c.code === "string" && KNOWN_CANCER_SNOMED.has(c.code)) return true;
        if (c.system === ICD10 && typeof c.code === "string" && /^(?:C(?:[0-6]\d|7[0-6]|[89]\d)|D0\d)/.test(c.code)) {
          return true;
        }
        if (
          typeof c.display === "string" &&
          /\b(cancer|malignant neoplasm|carcinoma|adenocarcinoma|melanoma|lymphoma|leukemia|myeloma|sarcoma|glioblastoma|mesothelioma)\b/i.test(
            c.display,
          )
        ) {
          return true;
        }
      }
    }
    if (
      typeof res.code.text === "string" &&
      /\b(cancer|malignant neoplasm|carcinoma|adenocarcinoma|melanoma|lymphoma|leukemia|myeloma|sarcoma|glioblastoma|mesothelioma)\b/i.test(
        res.code.text,
      )
    ) {
      return true;
    }
  }
  return false;
}

type ObsKind =
  | "tnm-group"
  | "tnm-t"
  | "tnm-n"
  | "tnm-m"
  | "cancer-stage"
  | "disease-status"
  | "ecog"
  | "karnofsky"
  | "genomic-variant"
  | "tumor-marker"
  | "other";

function classifyObservation(res: FhirResource, strict: boolean): ObsKind {
  if (res.resourceType !== "Observation") return "other";
  if (
    hasProfile(res, P_TNM_GROUP) ||
    hasProfile(res, MCODE_TNM_GROUP_PROFILE) ||
    hasCoding(res.code, TNM_GROUP_SNOMED, SNOMED) ||
    hasCoding(res.code, TNM_GROUP_LOINC, LOINC)
  ) {
    return "tnm-group";
  }
  if (
    hasProfile(res, P_TNM_T) ||
    hasProfile(res, MCODE_TNM_T_PROFILE) ||
    hasCoding(res.code, TNM_T_SNOMED, SNOMED) ||
    hasCoding(res.code, TNM_T_LOINC, LOINC)
  ) {
    return "tnm-t";
  }
  if (
    hasProfile(res, P_TNM_N) ||
    hasProfile(res, MCODE_TNM_N_PROFILE) ||
    hasCoding(res.code, TNM_N_SNOMED, SNOMED) ||
    hasCoding(res.code, TNM_N_LOINC, LOINC)
  ) {
    return "tnm-n";
  }
  if (
    hasProfile(res, P_TNM_M) ||
    hasProfile(res, MCODE_TNM_M_PROFILE) ||
    hasCoding(res.code, TNM_M_SNOMED, SNOMED) ||
    hasCoding(res.code, TNM_M_LOINC, LOINC)
  ) {
    return "tnm-m";
  }
  if (
    hasProfile(res, P_DISEASE_STATUS) ||
    hasProfile(res, MCODE_DISEASE_STATUS_PROFILE) ||
    hasCoding(res.code, ["97509-4"], LOINC)
  ) {
    return "disease-status";
  }
  if (hasProfile(res, P_ECOG) || hasProfile(res, MCODE_ECOG_PROFILE) || hasCoding(res.code, ["89247-1"], LOINC)) {
    return "ecog";
  }
  if (hasProfile(res, P_KPS) || hasProfile(res, MCODE_KPS_PROFILE) || hasCoding(res.code, ["89243-0"], LOINC)) {
    return "karnofsky";
  }
  if (
    hasProfile(res, P_GENOMIC_VARIANT) ||
    hasProfile(res, MCODE_GENOMIC_VARIANT_PROFILE) ||
    hasCoding(res.code, ["69548-6"], LOINC)
  ) {
    return "genomic-variant";
  }
  if (hasProfile(res, P_CANCER_STAGE) || hasProfile(res, MCODE_CANCER_STAGE_PROFILE)) {
    return "cancer-stage";
  }
  if (
    hasProfile(res, P_TUMOR_MARKER) ||
    hasProfile(res, MCODE_TUMOR_MARKER_PROFILE) ||
    hasProfile(res, GX_MSI_PROFILE) ||
    hasProfile(res, GX_TMB_PROFILE) ||
    hasCoding(res.code, KNOWN_TUMOR_MARKER_LOINC)
  ) {
    return "tumor-marker";
  }
  // In strict closed profile mode, laboratory -> TumorMarkerTest, exam -> non-TNM CancerStage
  if (strict && Array.isArray(res.category)) {
    if (res.category.some((c) => hasCoding(c, ["laboratory"], OBS_CAT))) {
      return "tumor-marker";
    }
    if (res.category.some((c) => hasCoding(c, ["exam"], OBS_CAT))) {
      return "cancer-stage";
    }
  }
  return "other";
}

function isRadiotherapyProcedure(res: FhirResource): boolean {
  if (res.resourceType !== "Procedure") return false;
  if (hasProfile(res, P_RT_COURSE) || hasProfile(res, MCODE_RT_COURSE_PROFILE)) return true;
  if (hasCoding(res.code, ["1217123003"], SNOMED)) return true;
  if (findExtension(res, EXT_RT_DOSE) || findExtension(res, EXT_RT_SESSIONS) || findExtension(res, EXT_RT_MOD_TECH)) {
    return true;
  }
  return false;
}

function isSurgicalProcedure(res: FhirResource, strict: boolean): boolean {
  if (res.resourceType !== "Procedure") return false;
  if (isRadiotherapyProcedure(res)) return false;
  if (strict) return true;
  if (hasProfile(res, P_SURGERY) || hasProfile(res, MCODE_SURGERY_PROFILE)) return true;
  if (hasCoding(res.category, ["387713003"], SNOMED)) return true;
  return false;
}

function isRadiotherapyVolume(res: FhirResource, rtReferencedIds: ReadonlySet<number>, entryIndex: number): boolean {
  if (res.resourceType !== "BodyStructure") return false;
  if (hasProfile(res, P_RT_VOL) || hasProfile(res, MCODE_RT_VOL_PROFILE)) return true;
  return rtReferencedIds.has(entryIndex);
}

function isExcludedVerificationStatus(res: FhirResource): boolean {
  return hasCoding(res.verificationStatus, ["refuted", "entered-in-error", "provisional", "differential", "unconfirmed"]);
}

function selectPrimaryCancer(
  refMap: BundleRefMap,
  scope: SinglePatientScopeOk,
  strict: boolean,
): IndexedBundleEntry | undefined {
  const candidates: IndexedBundleEntry[] = [];
  for (const e of refMap.entries) {
    if (e.resourceType !== "Condition") continue;
    if (!isResourceSubjectValid(e.resource, refMap, scope)) continue;
    if (isSecondaryCancerCondition(e.resource)) continue;
    if (strict) {
      candidates.push(e);
    } else if (looksLikeCancerCondition(e.resource) && !isExcludedVerificationStatus(e.resource)) {
      candidates.push(e);
    }
  }
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0];

  // Prefer the Condition referenced by TNM staging, secondary cancer, radiotherapy, or therapy
  const refCounts = new Map<number, number>();
  for (const e of refMap.entries) {
    const r = e.resource;
    const refs: unknown[] = [];
    if (Array.isArray(r.focus)) refs.push(...r.focus);
    if (Array.isArray(r.reasonReference)) refs.push(...r.reasonReference);
    const cr = findExtension(r, EXT_COND_RELATED);
    if (cr?.valueReference) refs.push(cr.valueReference);
    for (const rf of refs) {
      const target = refMap.resolve(rf, r);
      if (target && target.resourceType === "Condition") {
        refCounts.set(target.entryIndex, (refCounts.get(target.entryIndex) ?? 0) + 1);
      }
    }
  }
  candidates.sort((a, b) => {
    const pA = hasProfile(a.resource, P_PRIMARY) || hasProfile(a.resource, MCODE_PRIMARY_PROFILE) ? 1 : 0;
    const pB = hasProfile(b.resource, P_PRIMARY) || hasProfile(b.resource, MCODE_PRIMARY_PROFILE) ? 1 : 0;
    if (pB !== pA) return pB - pA;
    const rcA = refCounts.get(a.entryIndex) ?? 0;
    const rcB = refCounts.get(b.entryIndex) ?? 0;
    if (rcB !== rcA) return rcB - rcA;
    return a.entryIndex - b.entryIndex;
  });
  return candidates[0];
}

/**
 * Returns `0` if `bundle` is not a single-patient oncology / mCODE Bundle with a primary cancer Condition,
 * or `1..100` match confidence. Never relies solely on `meta.profile`.
 */
export function canProject(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length < 2) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok || !scope.primaryPatient) return 0;

  const pat = scope.primaryPatient.resource;
  const hn = extractHumanName(pat.name, { maxNameBytes: MAX_FAMILY_LEN, maxGiven: MAX_GIVEN, stripControlChars: true });
  if (!hn.family || !hn.given || hn.given.length === 0) return 0;
  if (!extractOncologyDate(pat.birthDate, false).date) return 0;

  const isClosed = declaresClosedOncologyProfile(bundle);
  const primary = selectPrimaryCancer(refMap, scope, isClosed);
  if (!primary) return 0;

  let hasIpsComp = false;
  let oncCues = 0;
  let extraNonOnc = 0;

  for (const e of refMap.entries) {
    if (e.resourceType === "Composition" && hasCoding(e.resource.type, ["60591-5"])) {
      hasIpsComp = true;
    }
    if (
      hasProfilePrefix(e.resource, "http://hl7.org/fhir/us/mcode/StructureDefinition/") ||
      hasProfilePrefix(e.resource, "https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-")
    ) {
      oncCues++;
    }
    if (e.resourceType === "Observation") {
      const k = classifyObservation(e.resource, isClosed);
      if (k !== "other") oncCues++;
      else extraNonOnc++;
    } else if (e.resourceType === "Procedure") {
      if (isRadiotherapyProcedure(e.resource) || isSurgicalProcedure(e.resource, isClosed)) oncCues++;
      else extraNonOnc++;
    } else if (e.resourceType === "Condition") {
      if (isSecondaryCancerCondition(e.resource)) oncCues++;
      else if (e.entryIndex !== primary.entryIndex) extraNonOnc++;
    } else if (
      e.resourceType === "MedicationStatement" ||
      e.resourceType === "MedicationRequest" ||
      e.resourceType === "MedicationAdministration"
    ) {
      if (findExtension(e.resource, EXT_PROC_INTENT)) oncCues++;
    } else if (
      e.resourceType !== "Patient" &&
      e.resourceType !== "Practitioner" &&
      e.resourceType !== "Organization" &&
      e.resourceType !== "BodyStructure" &&
      e.resourceType !== "Flag"
    ) {
      extraNonOnc++;
    }
  }

  if (hasIpsComp) return 15;
  if (isClosed && extraNonOnc === 0) return 100;
  if (oncCues > 0 && extraNonOnc === 0) return 95;
  if (oncCues > 0) return 85;
  return extraNonOnc === 0 ? 70 : 55;
}

function checkExtraKeys(
  obj: FhirResource,
  allowed: ReadonlySet<string>,
  resourceType: string,
  entryIndex: number | undefined,
  pathPrefix: string,
  clinicalUnmapped: FromBundleUnmappedItem[],
  structuralIgnored: FromBundleIgnoredItem[],
  strict: boolean,
  structuralKeys?: ReadonlySet<string>,
): void {
  for (const k of Object.keys(obj)) {
    if (allowed.has(k)) continue;
    const p = pathPrefix ? `${pathPrefix}.${k}` : k;
    if (!strict && structuralKeys?.has(k)) {
      structuralIgnored.push({
        ...(entryIndex !== undefined ? { entryIndex } : {}),
        resourceType,
        path: p,
        reason: `Non-clinical field ${p} ignored`,
      });
    } else {
      clinicalUnmapped.push({
        ...(entryIndex !== undefined ? { entryIndex } : {}),
        resourceType,
        path: p,
        reason: `Field ${resourceType}.${p} is not supported by oncology-mcode compact model`,
      });
    }
  }
}

function auditTreeForForbiddenConstructs(
  obj: unknown,
  resourceType: string,
  entryIndex: number | undefined,
  pathPrefix: string,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      auditTreeForForbiddenConstructs(obj[i], resourceType, entryIndex, `${pathPrefix}[${i}]`, clinicalUnmapped);
    }
    return;
  }
  if (!isRecord(obj)) return;
  for (const [k, v] of Object.entries(obj)) {
    const p = pathPrefix ? `${pathPrefix}.${k}` : k;
    if (k.startsWith("_")) {
      clinicalUnmapped.push({
        ...(entryIndex !== undefined ? { entryIndex } : {}),
        resourceType,
        path: p,
        reason: `Primitive extension ${p} is forbidden in closed SHC2 Oncology mCODE profile`,
      });
    } else if (k === "modifierExtension") {
      clinicalUnmapped.push({
        ...(entryIndex !== undefined ? { entryIndex } : {}),
        resourceType,
        path: p,
        reason: `modifierExtension at ${p} is forbidden in closed SHC2 Oncology mCODE profile`,
      });
    } else if (k === "contained" && Array.isArray(v) && v.length > 0) {
      clinicalUnmapped.push({
        ...(entryIndex !== undefined ? { entryIndex } : {}),
        resourceType,
        path: p,
        reason: `Contained resources at ${p} are forbidden in closed SHC2 Oncology mCODE profile`,
      });
    } else if (k === "extension" && Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const ext = v[i];
        const url = isRecord(ext) && typeof ext.url === "string" ? ext.url : "(missing)";
        if (!CLOSED_EXT_URLS.has(url)) {
          clinicalUnmapped.push({
            ...(entryIndex !== undefined ? { entryIndex } : {}),
            resourceType,
            path: `${p}[${i}]`,
            reason: `Unauthorized extension "${url}" in closed SHC2 Oncology mCODE profile`,
          });
        } else {
          auditTreeForForbiddenConstructs(ext, resourceType, entryIndex, `${p}[${i}]`, clinicalUnmapped);
        }
      }
    } else {
      auditTreeForForbiddenConstructs(v, resourceType, entryIndex, p, clinicalUnmapped);
    }
  }
}

function auditStrictClosedOncologyBundle(
  bundle: FhirResource,
  refMap: BundleRefMap,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  auditTreeForForbiddenConstructs(bundle, "Bundle", undefined, "", clinicalUnmapped);

  if (bundle.type !== "collection") {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "type",
      reason: `Bundle.type is "${String(bundle.type ?? "missing")}" (expected "collection")`,
    });
  }
  if (isRecord(bundle.meta)) {
    for (const mk of Object.keys(bundle.meta)) {
      if (mk !== "profile") {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: `meta.${mk}`,
          reason: `Unsupported Bundle.meta.${mk} in closed SHC2 Oncology mCODE profile`,
        });
      }
    }
  }
  if (bundle.timestamp !== undefined && !isValidFhirInstant(bundle.timestamp)) {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "timestamp",
      reason: "Bundle.timestamp is not a valid FHIR R4 instant",
    });
  }

  const rawEntries = Array.isArray(bundle.entry) ? bundle.entry : [];
  const seenFullUrls = new Set<string>();
  for (let i = 0; i < rawEntries.length; i++) {
    const ent = rawEntries[i];
    if (!isRecord(ent)) continue;
    for (const ek of Object.keys(ent)) {
      if (ek !== "fullUrl" && ek !== "resource") {
        clinicalUnmapped.push({
          entryIndex: i,
          resourceType: "Bundle",
          path: `entry[${i}].${ek}`,
          reason: `Unsupported Bundle.entry.${ek} field in closed SHC2 Oncology mCODE profile`,
        });
      }
    }
    const fu = typeof ent.fullUrl === "string" ? ent.fullUrl.trim() : "";
    if (!fu) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: "Bundle.entry.fullUrl is required",
      });
    } else if (seenFullUrls.has(fu)) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: `Duplicate Bundle.entry.fullUrl "${fu}"`,
      });
    } else {
      seenFullUrls.add(fu);
    }
  }

  // Verify meta fields & internal references resolve on every resource
  const checkRefsInNode = (node: unknown, rt: string, idx: number, path: string): void => {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) checkRefsInNode(node[i], rt, idx, `${path}[${i}]`);
      return;
    }
    if (!isRecord(node)) return;
    if (typeof node.reference === "string") {
      if (!refMap.resolve(node)) {
        clinicalUnmapped.push({
          entryIndex: idx,
          resourceType: rt,
          path,
          reason: `Dangling internal reference "${node.reference}" in closed SHC2 Oncology mCODE profile`,
        });
      }
      for (const rk of Object.keys(node)) {
        if (rk !== "reference") {
          clinicalUnmapped.push({
            entryIndex: idx,
            resourceType: rt,
            path: `${path}.${rk}`,
            reason: `Reference.${rk} is forbidden in closed SHC2 Oncology mCODE profile`,
          });
        }
      }
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === "meta") continue;
      checkRefsInNode(v, rt, idx, path ? `${path}.${k}` : k);
    }
  };

  for (const e of refMap.entries) {
    if (isRecord(e.resource.meta)) {
      const allowTag = e.resourceType === "Flag";
      for (const mk of Object.keys(e.resource.meta)) {
        if (mk === "profile") continue;
        if (mk === "tag" && allowTag) continue;
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: `meta.${mk}`,
          reason: `${e.resourceType}.meta.${mk} is forbidden in closed SHC2 Oncology mCODE profile`,
        });
      }
    }
    checkRefsInNode(e.resource, e.resourceType, e.entryIndex, "");
  }
}

function extractMetastaticSite(res: FhirResource): {
  slug?: string;
  custom?: string;
  bodySnomed?: string;
  bodyDisplay?: string;
  icd10?: string;
  icd10Display?: string;
} {
  const candidates: string[] = [];
  if (Array.isArray(res.bodySite) && isRecord(res.bodySite[0])) {
    const bs0 = res.bodySite[0];
    if (typeof bs0.text === "string" && bs0.text.trim()) candidates.push(bs0.text.trim());
    if (Array.isArray(bs0.coding)) {
      for (const c of bs0.coding) {
        if (isRecord(c) && typeof c.display === "string" && c.display.trim()) candidates.push(c.display.trim());
      }
    }
  }
  const codeLabel = codeableConceptLabel(res.code);
  if (codeLabel) candidates.push(codeLabel);

  // Match built-in slug directly first
  for (const cand of candidates) {
    const lower = cand.toLowerCase();
    for (const spec of BUILTIN_METASTATIC_SITES) {
      if (lower === spec.slug) {
        return {
          slug: spec.slug,
          bodySnomed: spec.bodySnomed,
          bodyDisplay: spec.bodyDisplay,
          icd10: spec.icd10,
          icd10Display: spec.icd10Display,
        };
      }
    }
  }
  // Match keyword (e.g., "Secondary malignant neoplasm of brain" -> "brain")
  for (const cand of candidates) {
    const lower = cand.toLowerCase();
    for (const spec of BUILTIN_METASTATIC_SITES) {
      if (spec.keywords.some((kw) => lower.includes(kw))) {
        return {
          slug: spec.slug,
          bodySnomed: spec.bodySnomed,
          bodyDisplay: spec.bodyDisplay,
          icd10: spec.icd10,
          icd10Display: spec.icd10Display,
        };
      }
    }
  }

  // Fallback custom text
  const fromBody =
    Array.isArray(res.bodySite) && isRecord(res.bodySite[0])
      ? sanitizeText(codeableConceptLabel(res.bodySite[0]), { maxBytes: MAX_MET_SITE_LEN, stripControlChars: true })
      : undefined;
  if (fromBody) return { custom: fromBody };
  if (codeLabel) {
    const ofMatch = codeLabel.match(/\bof\s+(.+)$/i);
    const cleaned = sanitizeText(ofMatch ? ofMatch[1] : codeLabel, { maxBytes: MAX_MET_SITE_LEN, stripControlChars: true });
    if (cleaned) return { custom: cleaned };
  }
  return {};
}

function formatGyFromCgy(cgy: number): string {
  const whole = Math.floor(cgy / 100);
  const rem = cgy % 100;
  if (rem === 0) return String(whole);
  if (rem % 10 === 0) return `${whole}.${Math.floor(rem / 10)}`;
  return `${whole}.${String(rem).padStart(2, "0")}`;
}

function mapMedicationRequestStatus(raw: unknown): TherapyStatus | undefined {
  switch (raw) {
    case "active":
      return "active";
    case "completed":
      return "completed";
    case "stopped":
      return "stopped";
    case "on-hold":
      return "on-hold";
    case "draft":
      return "intended";
    case "cancelled":
      return "not-taken";
    case "unknown":
      return "unknown";
    default:
      return undefined;
  }
}

function mapMedicationAdminStatus(raw: unknown): TherapyStatus | undefined {
  switch (raw) {
    case "completed":
      return "completed";
    case "in-progress":
      return "active";
    case "stopped":
      return "stopped";
    case "on-hold":
      return "on-hold";
    case "not-done":
      return "not-taken";
    case "unknown":
      return "unknown";
    default:
      return undefined;
  }
}

function isValidMedStmtNote(text: string): boolean {
  if (text.startsWith("Cycles: ")) {
    const m = text.slice("Cycles: ".length).match(/^(\d{1,2})\/(\d{1,2})$/);
    if (!m) return false;
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a <= MAX_CYCLES && b <= MAX_CYCLES && !/^0\d/.test(m[1]!) && !/^0\d/.test(m[2]!);
  }
  if (text.startsWith("Cycles completed: ")) {
    const s = text.slice("Cycles completed: ".length);
    return /^\d{1,2}$/.test(s) && !/^0\d/.test(s) && Number(s) <= MAX_CYCLES;
  }
  if (text.startsWith("Cycles planned: ")) {
    const s = text.slice("Cycles planned: ".length);
    return /^\d{1,2}$/.test(s) && !/^0\d/.test(s) && Number(s) <= MAX_CYCLES;
  }
  if (text.startsWith("Cardiotoxic cumulative dose: ")) {
    const rest = text.slice("Cardiotoxic cumulative dose: ".length);
    return rest.length > 0 && utf8ByteLength(rest) <= 160;
  }
  return false;
}

/**
 * Projects a FHIR R4 US mCODE STU4 (`hl7.fhir.us.mcode#4.0.0`) or closed
 * `shc2-oncology-mcode-bundle` Bundle into `Shc2OncologyMcodeCardContents` accepted directly by
 * the closed oncology-mcode profiles.
 */
export function fromBundle(
  bundle: unknown,
  opts?: OncologyMcodeFromBundleOptions,
): FromBundleResult<Shc2OncologyMcodeCardContents> {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry)) {
    throw new Error("Input must be a FHIR R4 Bundle with an entry array");
  }

  // Stage 1 safety gate: fail closed on unmapped modifierExtension / data-absent-reason / negation
  checkSafetyExtensions(bundle, {
    codecName: "oncology-mcode",
    supportedExtensionUrls: CLOSED_EXT_URLS,
  });

  const strict = opts?.strict === true || declaresClosedOncologyProfile(bundle);
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const refMap = buildBundleRefMap(bundle);
  const sourceEntries = refMap.entries.length;

  // Single-patient scope validation
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) {
    if (strict) {
      clinicalUnmapped.push({ resourceType: "Bundle", reason: scope.reason });
      throw new FromBundleStrictError(
        `Strict SHC2 Oncology mCODE projection refused: ${scope.reason}`,
        clinicalUnmapped,
        sourceEntries,
        0,
      );
    }
    throw new Error(scope.reason);
  }
  const patEntry = scope.primaryPatient;
  if (!patEntry) {
    if (strict) {
      clinicalUnmapped.push({ resourceType: "Bundle", reason: "Bundle requires a Patient resource" });
      throw new FromBundleStrictError(
        "Strict SHC2 Oncology mCODE projection refused: missing Patient resource",
        clinicalUnmapped,
        sourceEntries,
        0,
      );
    }
    throw new Error("Bundle does not contain a Patient resource");
  }

  // Bundle-level structural metadata
  if (typeof bundle.id === "string" && bundle.id.trim()) {
    structuralIgnored.push({ resourceType: "Bundle", path: "id", reason: "Bundle.id ignored" });
  }
  recordStructuralMeta(bundle, undefined, structuralIgnored);
  if (bundle.type !== undefined && bundle.type !== "collection") {
    structuralIgnored.push({
      resourceType: "Bundle",
      path: "type",
      reason: `Bundle.type "${String(bundle.type)}" normalized to "collection"`,
    });
  }

  let bundleIdentifier: Shc2OncologyMcodeIdentifier | undefined;
  if (bundle.identifier !== undefined) {
    if (isRecord(bundle.identifier)) {
      const val = sanitizeText(bundle.identifier.value, { maxBytes: MAX_ID_VALUE_LEN, stripControlChars: true });
      const sys = sanitizeText(bundle.identifier.system, { maxBytes: MAX_ID_SYSTEM_LEN, stripControlChars: true });
      if (val) {
        bundleIdentifier = { ...(sys && !sys.includes(" ") ? { system: sys } : {}), value: val };
      } else {
        clinicalUnmapped.push({ resourceType: "Bundle", path: "identifier", reason: "Bundle.identifier missing value" });
      }
      checkExtraKeys(
        bundle.identifier,
        new Set(["system", "value"]),
        "Bundle",
        undefined,
        "identifier",
        clinicalUnmapped,
        structuralIgnored,
        strict,
      );
    }
  }

  let bundleTimestamp: string | undefined;
  if (bundle.timestamp !== undefined) {
    if (isValidFhirInstant(bundle.timestamp)) {
      bundleTimestamp = bundle.timestamp;
    } else {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: "timestamp",
        reason: `Bundle.timestamp "${String(bundle.timestamp)}" is not a valid FHIR instant`,
      });
    }
  }

  checkExtraKeys(
    bundle,
    new Set(["resourceType", "id", "meta", "identifier", "type", "timestamp", "entry"]),
    "Bundle",
    undefined,
    "",
    clinicalUnmapped,
    structuralIgnored,
    strict,
    new Set(["total", "link"]),
  );

  const mappedEntries = new Set<number>();

  // Locate primary cancer Condition
  const primaryCondEntry = selectPrimaryCancer(refMap, scope, strict);
  if (!primaryCondEntry) {
    if (strict) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        reason: "Bundle requires a primary cancer Condition",
      });
      throw new FromBundleStrictError(
        "Strict SHC2 Oncology mCODE projection refused: missing primary cancer Condition",
        clinicalUnmapped,
        sourceEntries,
        0,
      );
    }
    throw new Error("Bundle does not contain a primary cancer Condition");
  }

  // ── 1. Extract Patient ──
  const patRes = patEntry.resource;
  mappedEntries.add(patEntry.entryIndex);
  checkResourceNarrative(patRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
  recordStructuralMeta(patRes, patEntry.entryIndex, structuralIgnored);
  checkPatientSafetyFields(patRes, patEntry.entryIndex, "oncology-mcode", clinicalUnmapped);
  if (typeof patRes.id === "string") {
    structuralIgnored.push({ entryIndex: patEntry.entryIndex, resourceType: "Patient", path: "id", reason: "Patient.id ignored" });
  }
  checkExtraKeys(
    patRes,
    new Set(["resourceType", "id", "meta", "text", "identifier", "name", "gender", "birthDate", "managingOrganization"]),
    "Patient",
    patEntry.entryIndex,
    "",
    clinicalUnmapped,
    structuralIgnored,
    strict,
    new Set(["language", "active"]),
  );

  // Patient.identifier (1..1 requiring both system and value)
  let patIdSystem: string | undefined;
  let patIdValue: string | undefined;
  if (Array.isArray(patRes.identifier) && patRes.identifier.length > 0) {
    const id0 = patRes.identifier[0];
    if (isRecord(id0)) {
      const sys = sanitizeText(id0.system, { maxBytes: MAX_ID_SYSTEM_LEN, stripControlChars: true });
      const val = sanitizeText(id0.value, { maxBytes: MAX_ID_VALUE_LEN, stripControlChars: true });
      if (sys && !sys.includes(" ")) patIdSystem = sys;
      if (val) patIdValue = val;
      checkExtraKeys(
        id0,
        new Set(["system", "value"]),
        "Patient",
        patEntry.entryIndex,
        "identifier[0]",
        clinicalUnmapped,
        structuralIgnored,
        strict,
        new Set(["use"]),
      );
    }
    for (let i = 1; i < patRes.identifier.length; i++) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: `identifier[${i}]`,
        reason: "Additional Patient.identifier not supported by oncology-mcode (carries 1 identifier)",
      });
    }
  }
  if (!patIdValue) {
    if (strict) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "identifier",
        reason: "Patient.identifier with system and value is required",
      });
    } else {
      patIdValue = sanitizeText(patRes.id, { maxBytes: MAX_ID_VALUE_LEN, stripControlChars: true }) ?? "unknown";
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "identifier",
        reason: "Patient.identifier missing; fell back to Patient.id",
      });
    }
  }
  if (!patIdSystem) {
    if (strict) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "identifier[0].system",
        reason: "Patient.identifier.system URI is required",
      });
    } else {
      patIdSystem = "https://lab.smarthealth.cards/sid/patient-id";
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "identifier[0].system",
        reason: "Patient.identifier.system absent; defaulted to https://lab.smarthealth.cards/sid/patient-id",
      });
    }
  }

  // Patient.name
  const patName = extractHumanName(patRes.name, {
    maxNameBytes: MAX_FAMILY_LEN,
    maxGiven: MAX_GIVEN,
    stripControlChars: true,
  });
  if (!patName.family || !patName.given || patName.given.length === 0) {
    throw new Error("Patient.name requires both family and at least one given name");
  }
  const patGiven = patName.given.map((g) => truncateUtf8(g, MAX_GIVEN_LEN));
  if (Array.isArray(patRes.name)) {
    if (patRes.name.length > 1) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "name",
        reason: `Patient has ${patRes.name.length} names; oncology-mcode carries only 1 structured name`,
      });
    }
    const n0 = patRes.name[0];
    if (isRecord(n0)) {
      checkExtraKeys(
        n0,
        new Set(["family", "given"]),
        "Patient",
        patEntry.entryIndex,
        "name[0]",
        clinicalUnmapped,
        structuralIgnored,
        strict,
        new Set(["use"]),
      );
    }
  }

  // Patient.gender
  let gender: AdministrativeGender = "unknown";
  if (typeof patRes.gender === "string" && VALID_GENDERS.has(patRes.gender as AdministrativeGender)) {
    gender = patRes.gender as AdministrativeGender;
  } else {
    clinicalUnmapped.push({
      entryIndex: patEntry.entryIndex,
      resourceType: "Patient",
      path: "gender",
      reason: `Patient.gender "${String(patRes.gender ?? "missing")}" invalid or absent; defaulted to "unknown"`,
    });
  }

  // Patient.birthDate
  const dobParsed = extractOncologyDate(patRes.birthDate, strict);
  if (!dobParsed.date) {
    throw new Error("Patient.birthDate is required (YYYY, YYYY-MM, or YYYY-MM-DD in 1900..=2155)");
  }

  // ── 2. Optional Practitioner (0..1) & Organization (0..1) ──
  const pracEntries = refMap.entries.filter((e) => e.resourceType === "Practitioner");
  const orgEntries = refMap.entries.filter((e) => e.resourceType === "Organization");

  const preferredPrac =
    refMap.resolve(primaryCondEntry.resource.recorder, primaryCondEntry.resource) ??
    refMap.resolve(primaryCondEntry.resource.asserter, primaryCondEntry.resource);
  const chosenPrac =
    preferredPrac && preferredPrac.resourceType === "Practitioner" ? preferredPrac : pracEntries[0];

  let pracInfo: { name: string; phone?: string } | undefined;
  if (chosenPrac) {
    const pr = chosenPrac.resource;
    const pname = formatPersonNameText(pr.name, MAX_ONC_NAME_LEN);
    if (pname) {
      mappedEntries.add(chosenPrac.entryIndex);
      checkResourceNarrative(pr, chosenPrac.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(pr, chosenPrac.entryIndex, structuralIgnored);
      if (typeof pr.id === "string") {
        structuralIgnored.push({ entryIndex: chosenPrac.entryIndex, resourceType: "Practitioner", path: "id", reason: "Practitioner.id ignored" });
      }
      checkExtraKeys(
        pr,
        new Set(["resourceType", "id", "meta", "text", "name", "telecom"]),
        "Practitioner",
        chosenPrac.entryIndex,
        "",
        clinicalUnmapped,
        structuralIgnored,
        strict,
        new Set(["language", "active"]),
      );
      if (strict && (!Array.isArray(pr.name) || pr.name.length !== 1 || !isRecord(pr.name[0]) || Object.keys(pr.name[0]).some((k) => k !== "text"))) {
        clinicalUnmapped.push({
          entryIndex: chosenPrac.entryIndex,
          resourceType: "Practitioner",
          path: "name",
          reason: "Practitioner.name must be a single text-only HumanName in closed profile",
        });
      }
      let phone: string | undefined;
      if (Array.isArray(pr.telecom)) {
        for (let ti = 0; ti < pr.telecom.length; ti++) {
          const t = pr.telecom[ti];
          if (!isRecord(t)) continue;
          checkExtraKeys(
            t,
            new Set(["system", "value"]),
            "Practitioner",
            chosenPrac.entryIndex,
            `telecom[${ti}]`,
            clinicalUnmapped,
            structuralIgnored,
            strict,
            new Set(["use"]),
          );
          if (t.system === "phone" && !phone) {
            phone = sanitizeText(t.value, { maxBytes: MAX_PHONE_LEN, stripControlChars: true });
          } else {
            clinicalUnmapped.push({
              entryIndex: chosenPrac.entryIndex,
              resourceType: "Practitioner",
              path: `telecom[${ti}]`,
              reason: `Additional or non-phone Practitioner.telecom (${String(t.system ?? "unknown")})`,
            });
          }
        }
      }
      pracInfo = { name: pname, ...(phone ? { phone } : {}) };
    } else {
      clinicalUnmapped.push({
        entryIndex: chosenPrac.entryIndex,
        resourceType: "Practitioner",
        path: "name",
        reason: "Practitioner missing extractable name",
      });
    }
  }
  for (const pe of pracEntries) {
    if (!chosenPrac || pe.entryIndex !== chosenPrac.entryIndex) {
      clinicalUnmapped.push({
        entryIndex: pe.entryIndex,
        resourceType: "Practitioner",
        reason: "Additional Practitioner not supported (oncology-mcode carries 0..1 primary oncologist)",
        summary: formatPersonNameText(pe.resource.name, 80) ?? summarizeResource(pe.resource),
      });
    }
  }

  const preferredOrg = refMap.resolve(patRes.managingOrganization, patRes);
  const chosenOrg =
    preferredOrg && preferredOrg.resourceType === "Organization" ? preferredOrg : orgEntries[0];

  let orgInfo: { name: string; phone?: string } | undefined;
  if (chosenOrg) {
    const or = chosenOrg.resource;
    const oname = sanitizeText(or.name, { maxBytes: MAX_CENTER_NAME_LEN, stripControlChars: true });
    if (oname) {
      mappedEntries.add(chosenOrg.entryIndex);
      checkResourceNarrative(or, chosenOrg.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(or, chosenOrg.entryIndex, structuralIgnored);
      if (typeof or.id === "string") {
        structuralIgnored.push({ entryIndex: chosenOrg.entryIndex, resourceType: "Organization", path: "id", reason: "Organization.id ignored" });
      }
      checkExtraKeys(
        or,
        new Set(["resourceType", "id", "meta", "text", "name", "telecom"]),
        "Organization",
        chosenOrg.entryIndex,
        "",
        clinicalUnmapped,
        structuralIgnored,
        strict,
        new Set(["language", "active"]),
      );
      let phone: string | undefined;
      if (Array.isArray(or.telecom)) {
        for (let ti = 0; ti < or.telecom.length; ti++) {
          const t = or.telecom[ti];
          if (!isRecord(t)) continue;
          checkExtraKeys(
            t,
            new Set(["system", "value"]),
            "Organization",
            chosenOrg.entryIndex,
            `telecom[${ti}]`,
            clinicalUnmapped,
            structuralIgnored,
            strict,
            new Set(["use"]),
          );
          if (t.system === "phone" && !phone) {
            phone = sanitizeText(t.value, { maxBytes: MAX_PHONE_LEN, stripControlChars: true });
          } else {
            clinicalUnmapped.push({
              entryIndex: chosenOrg.entryIndex,
              resourceType: "Organization",
              path: `telecom[${ti}]`,
              reason: `Additional or non-phone Organization.telecom (${String(t.system ?? "unknown")})`,
            });
          }
        }
      }
      orgInfo = { name: oname, ...(phone ? { phone } : {}) };
    } else {
      clinicalUnmapped.push({
        entryIndex: chosenOrg.entryIndex,
        resourceType: "Organization",
        path: "name",
        reason: "Organization missing name",
      });
    }
  }
  for (const oe of orgEntries) {
    if (!chosenOrg || oe.entryIndex !== chosenOrg.entryIndex) {
      clinicalUnmapped.push({
        entryIndex: oe.entryIndex,
        resourceType: "Organization",
        reason: "Additional Organization not supported (oncology-mcode carries 0..1 cancer center)",
        summary: String(oe.resource.name ?? summarizeResource(oe.resource)),
      });
    }
  }

  // ── 3. Extract Primary Cancer Condition ──
  const pcRes = primaryCondEntry.resource;
  mappedEntries.add(primaryCondEntry.entryIndex);
  checkResourceNarrative(pcRes, primaryCondEntry.entryIndex, clinicalUnmapped, structuralIgnored);
  recordStructuralMeta(pcRes, primaryCondEntry.entryIndex, structuralIgnored);
  if (typeof pcRes.id === "string") {
    structuralIgnored.push({ entryIndex: primaryCondEntry.entryIndex, resourceType: "Condition", path: "id", reason: "Condition.id ignored" });
  }
  checkExtraKeys(
    pcRes,
    new Set([
      "resourceType",
      "id",
      "meta",
      "text",
      "extension",
      "clinicalStatus",
      "verificationStatus",
      "category",
      "code",
      "bodySite",
      "subject",
      "onsetDateTime",
      "recorder",
      "stage",
    ]),
    "Condition",
    primaryCondEntry.entryIndex,
    "",
    clinicalUnmapped,
    structuralIgnored,
    strict,
    new Set(["language"]),
  );

  // Optional mcode-histology-morphology-behavior extension (0..1)
  let primaryHistologyMorph: Shc2OncologyMcodeCodeableConcept | undefined;
  if (Array.isArray(pcRes.extension)) {
    for (let ei = 0; ei < pcRes.extension.length; ei++) {
      const ex = pcRes.extension[ei];
      if (!isRecord(ex)) continue;
      if (ex.url === EXT_HISTOLOGY_MORPH && !primaryHistologyMorph) {
        const hmCc = cleanOncCodeableConcept(ex.valueCodeableConcept);
        if (hmCc) {
          primaryHistologyMorph = hmCc;
          checkExtraKeys(
            ex,
            new Set(["url", "valueCodeableConcept"]),
            "Condition",
            primaryCondEntry.entryIndex,
            `extension[${ei}]`,
            clinicalUnmapped,
            structuralIgnored,
            strict,
          );
        } else {
          clinicalUnmapped.push({
            entryIndex: primaryCondEntry.entryIndex,
            resourceType: "Condition",
            path: `extension[${ei}]`,
            reason: "mcode-histology-morphology-behavior extension missing valid valueCodeableConcept",
          });
        }
      } else {
        clinicalUnmapped.push({
          entryIndex: primaryCondEntry.entryIndex,
          resourceType: "Condition",
          path: `extension[${ei}]`,
          reason: `Unsupported Condition.extension "${String(ex.url ?? "missing")}"`,
        });
      }
    }
  }

  // Clinical status
  let clinStatus = "active";
  if (isRecord(pcRes.clinicalStatus) && Array.isArray(pcRes.clinicalStatus.coding)) {
    const c = pcRes.clinicalStatus.coding.find(
      (x) => isRecord(x) && (x.system === COND_CLIN || !x.system) && typeof x.code === "string",
    ) as FhirResource | undefined;
    if (c && typeof c.code === "string" && VALID_CLIN_STATUSES.has(c.code)) {
      clinStatus = c.code;
    } else {
      clinicalUnmapped.push({
        entryIndex: primaryCondEntry.entryIndex,
        resourceType: "Condition",
        path: "clinicalStatus",
        reason: `Unsupported Condition.clinicalStatus; defaulted to "active"`,
      });
    }
  } else {
    clinicalUnmapped.push({
      entryIndex: primaryCondEntry.entryIndex,
      resourceType: "Condition",
      path: "clinicalStatus",
      reason: `Condition.clinicalStatus absent; defaulted to "active"`,
    });
  }

  // Verification status must be confirmed (or omitted in non-strict with audit log)
  if (pcRes.verificationStatus !== undefined) {
    if (!hasCoding(pcRes.verificationStatus, ["confirmed"], COND_VER)) {
      clinicalUnmapped.push({
        entryIndex: primaryCondEntry.entryIndex,
        resourceType: "Condition",
        path: "verificationStatus",
        reason: `Primary cancer Condition.verificationStatus is not "confirmed" (${codeableConceptLabel(pcRes.verificationStatus) ?? "unknown"})`,
      });
    }
  } else if (strict) {
    clinicalUnmapped.push({
      entryIndex: primaryCondEntry.entryIndex,
      resourceType: "Condition",
      path: "verificationStatus",
      reason: "Primary cancer Condition.verificationStatus is required in closed profile",
    });
  }

  const primaryCode = cleanOncCodeableConcept(pcRes.code);
  if (!primaryCode) {
    throw new Error("Primary cancer Condition.code is required");
  }

  // Primary Condition.bodySite[0] + optional mcode-laterality-qualifier
  let primaryBodySite: Shc2OncologyMcodePrimaryBodySite | undefined;
  if (Array.isArray(pcRes.bodySite) && pcRes.bodySite.length > 0) {
    if (pcRes.bodySite.length > 1) {
      clinicalUnmapped.push({
        entryIndex: primaryCondEntry.entryIndex,
        resourceType: "Condition",
        path: "bodySite",
        reason: `Condition.bodySite has ${pcRes.bodySite.length} entries; oncology-mcode carries only 1`,
      });
    }
    const bs0 = pcRes.bodySite[0];
    if (isRecord(bs0)) {
      const bsCc = cleanOncCodeableConcept(bs0, MAX_HISTOLOGY_LEN);
      let latCode: string | undefined;
      if (Array.isArray(bs0.extension)) {
        for (let ei = 0; ei < bs0.extension.length; ei++) {
          const ex = bs0.extension[ei];
          if (!isRecord(ex)) continue;
          if (ex.url === EXT_LATERALITY && !latCode && isRecord(ex.valueCodeableConcept)) {
            const lc = Array.isArray(ex.valueCodeableConcept.coding)
              ? (ex.valueCodeableConcept.coding.find((c) => isRecord(c) && c.system === SNOMED) as FhirResource | undefined)
              : undefined;
            if (lc && typeof lc.code === "string" && lc.code in LATERALITY_DISPLAY) {
              latCode = lc.code;
            } else {
              clinicalUnmapped.push({
                entryIndex: primaryCondEntry.entryIndex,
                resourceType: "Condition",
                path: `bodySite[0].extension[${ei}]`,
                reason: "Unsupported mcode-laterality-qualifier code",
              });
            }
          } else {
            clinicalUnmapped.push({
              entryIndex: primaryCondEntry.entryIndex,
              resourceType: "Condition",
              path: `bodySite[0].extension[${ei}]`,
              reason: `Unsupported bodySite extension "${String(ex.url ?? "missing")}"`,
            });
          }
        }
      }
      if (bsCc) {
        primaryBodySite = {
          ...(latCode
            ? {
                extension: [
                  {
                    url: EXT_LATERALITY,
                    valueCodeableConcept: {
                      coding: [{ system: SNOMED, code: latCode, display: LATERALITY_DISPLAY[latCode] }],
                    },
                  },
                ],
              }
            : {}),
          ...(bsCc.coding ? { coding: bsCc.coding } : {}),
          ...(bsCc.text ? { text: bsCc.text } : {}),
        };
      }
    }
  }

  // Primary Condition.onsetDateTime
  let diagDateRes = extractOncologyDate(pcRes.onsetDateTime, strict);
  if (diagDateRes.timeTruncated) {
    clinicalUnmapped.push({
      entryIndex: primaryCondEntry.entryIndex,
      resourceType: "Condition",
      path: "onsetDateTime",
      reason: `Condition.onsetDateTime time component truncated to "${diagDateRes.date}"`,
    });
  }
  if (!diagDateRes.date && !strict) {
    const recDate = extractOncologyDate(pcRes.recordedDate, false);
    if (recDate.date) {
      diagDateRes = recDate;
      clinicalUnmapped.push({
        entryIndex: primaryCondEntry.entryIndex,
        resourceType: "Condition",
        path: "onsetDateTime",
        reason: `Condition.onsetDateTime absent; used recordedDate "${recDate.date}"`,
      });
    } else if (dobParsed.date) {
      // Fallback to date of clinical staging / first event if available, else refuse
      const anyDate = refMap.entries
        .map((e) => extractOncologyDate(e.resource.effectiveDateTime ?? e.resource.performedDateTime, false).date)
        .find(Boolean);
      if (anyDate) {
        diagDateRes = { date: anyDate };
        clinicalUnmapped.push({
          entryIndex: primaryCondEntry.entryIndex,
          resourceType: "Condition",
          path: "onsetDateTime",
          reason: `Condition.onsetDateTime absent; fell back to bundle clinical event date "${anyDate}"`,
        });
      }
    }
  }
  if (!diagDateRes.date) {
    if (strict) {
      clinicalUnmapped.push({
        entryIndex: primaryCondEntry.entryIndex,
        resourceType: "Condition",
        path: "onsetDateTime",
        reason: "Primary cancer Condition.onsetDateTime is required (YYYY, YYYY-MM, or YYYY-MM-DD)",
      });
    } else {
      throw new Error("Primary cancer Condition.onsetDateTime is required");
    }
  }
  const diagnosisDate = diagDateRes.date ?? "1900";

  // ── 4. Staging (TNM Stage Group + T/N/M, OR non-TNM CancerStage) + Disease Status ──
  const obsEntries = refMap.entries.filter((e) => e.resourceType === "Observation");
  const primaryStageAssessRefs = new Set<number>();
  if (Array.isArray(pcRes.stage)) {
    for (const st of pcRes.stage) {
      if (isRecord(st) && Array.isArray(st.assessment)) {
        for (const aref of st.assessment) {
          const target = refMap.resolve(aref, pcRes);
          if (target && target.resourceType === "Observation") {
            primaryStageAssessRefs.add(target.entryIndex);
          }
        }
      }
    }
  }
  const tnmGroupCandidates: IndexedBundleEntry[] = [];
  const tnmTCandidates: IndexedBundleEntry[] = [];
  const tnmNCandidates: IndexedBundleEntry[] = [];
  const tnmMCandidates: IndexedBundleEntry[] = [];
  const cancerStageCandidates: IndexedBundleEntry[] = [];
  const diseaseStatusCandidates: IndexedBundleEntry[] = [];
  const ecogCandidates: IndexedBundleEntry[] = [];
  const kpsCandidates: IndexedBundleEntry[] = [];
  const variantCandidates: IndexedBundleEntry[] = [];
  const markerCandidates: IndexedBundleEntry[] = [];

  for (const e of obsEntries) {
    let kind = classifyObservation(e.resource, strict);
    if (kind === "other" && !strict && primaryStageAssessRefs.has(e.entryIndex)) {
      kind = "cancer-stage";
    }
    if (kind === "other") continue;
    if (!checkResourceSubject(e.resource, e.entryIndex, refMap, scope, clinicalUnmapped)) continue;
    if (e.resource.status !== "final") {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "status",
        reason: `Observation.status is "${String(e.resource.status ?? "missing")}" (oncology-mcode requires "final"); excluded`,
        summary: summarizeResource(e.resource),
      });
      continue;
    }
    switch (kind) {
      case "tnm-group":
        tnmGroupCandidates.push(e);
        break;
      case "tnm-t":
        tnmTCandidates.push(e);
        break;
      case "tnm-n":
        tnmNCandidates.push(e);
        break;
      case "tnm-m":
        tnmMCandidates.push(e);
        break;
      case "cancer-stage":
        cancerStageCandidates.push(e);
        break;
      case "disease-status":
        diseaseStatusCandidates.push(e);
        break;
      case "ecog":
        ecogCandidates.push(e);
        break;
      case "karnofsky":
        kpsCandidates.push(e);
        break;
      case "genomic-variant":
        variantCandidates.push(e);
        break;
      case "tumor-marker":
        markerCandidates.push(e);
        break;
    }
  }

  interface ExtractedTnm {
    isPath: boolean;
    date?: string;
    valueCc: Shc2OncologyMcodeCodeableConcept;
    methodCc: Shc2OncologyMcodeCodeableConcept;
    tCc?: Shc2OncologyMcodeCodeableConcept;
    nCc?: Shc2OncologyMcodeCodeableConcept;
    mCc?: Shc2OncologyMcodeCodeableConcept;
  }

  let extractedTnm: ExtractedTnm | undefined;
  if (tnmGroupCandidates.length > 0) {
    // Pick best TNM stage group (prefer latest date, then pathologic over clinical)
    const isPathGroup = (r: FhirResource): boolean =>
      hasCoding(r.code, ["399588009"], SNOMED) || hasCoding(r.code, ["21902-2"], LOINC);
    tnmGroupCandidates.sort((a, b) => {
      const da = extractOncologyDate(a.resource.effectiveDateTime, false).date ?? "";
      const db = extractOncologyDate(b.resource.effectiveDateTime, false).date ?? "";
      if (db !== da) return db.localeCompare(da);
      const pa = isPathGroup(a.resource) ? 1 : 0;
      const pb = isPathGroup(b.resource) ? 1 : 0;
      return pb - pa;
    });

    const chosenSg = tnmGroupCandidates[0]!;
    for (let i = 1; i < tnmGroupCandidates.length; i++) {
      clinicalUnmapped.push({
        entryIndex: tnmGroupCandidates[i]!.entryIndex,
        resourceType: "Observation",
        reason: "Additional TNM Stage Group Observation not supported (oncology-mcode carries 0..1 staging summary)",
        summary: summarizeResource(tnmGroupCandidates[i]!.resource),
      });
    }

    const sgr = chosenSg.resource;
    const valCc = cleanOncCodeableConcept(sgr.valueCodeableConcept);
    if (!valCc) {
      clinicalUnmapped.push({
        entryIndex: chosenSg.entryIndex,
        resourceType: "Observation",
        path: "valueCodeableConcept",
        reason: "TNM Stage Group Observation missing valid valueCodeableConcept",
      });
    } else if (strict && sgr.component !== undefined) {
      clinicalUnmapped.push({
        entryIndex: chosenSg.entryIndex,
        resourceType: "Observation",
        path: "component",
        reason: "Observation.component is forbidden on TNM Stage Group (use hasMember[] T/N/M Observations)",
      });
    } else {
      mappedEntries.add(chosenSg.entryIndex);
      checkResourceNarrative(sgr, chosenSg.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(sgr, chosenSg.entryIndex, structuralIgnored);
      if (typeof sgr.id === "string") {
        structuralIgnored.push({ entryIndex: chosenSg.entryIndex, resourceType: "Observation", path: "id", reason: "Observation.id ignored" });
      }
      checkExtraKeys(
        sgr,
        new Set([
          "resourceType",
          "id",
          "meta",
          "text",
          "status",
          "category",
          "code",
          "subject",
          "focus",
          "effectiveDateTime",
          "valueCodeableConcept",
          "method",
          "hasMember",
        ]),
        "Observation",
        chosenSg.entryIndex,
        "",
        clinicalUnmapped,
        structuralIgnored,
        strict,
        new Set(["language"]),
      );

      const isPath = isPathGroup(sgr);
      const sgDateRes = extractOncologyDate(sgr.effectiveDateTime, strict);
      if (sgDateRes.timeTruncated) {
        clinicalUnmapped.push({
          entryIndex: chosenSg.entryIndex,
          resourceType: "Observation",
          path: "effectiveDateTime",
          reason: `TNM effectiveDateTime time truncated to "${sgDateRes.date}"`,
        });
      }
      let methodCc = cleanOncCodeableConcept(sgr.method);
      if (!methodCc) {
        methodCc = DEFAULT_TNM_METHOD;
        clinicalUnmapped.push({
          entryIndex: chosenSg.entryIndex,
          resourceType: "Observation",
          path: "method",
          reason: "TNM Stage Group missing method; defaulted to AJCC 8th edition",
        });
      }

      // Resolve T, N, M member Observations via hasMember[] (or matching kind in non-strict)
      const memberSet = new Set<number>();
      if (Array.isArray(sgr.hasMember)) {
        for (const href of sgr.hasMember) {
          const target = refMap.resolve(href, sgr);
          if (target) memberSet.add(target.entryIndex);
        }
      }

      const pickMember = (
        cands: IndexedBundleEntry[],
        pathSnomed: string,
        pathLoinc: string,
        clinSnomed: string,
        clinLoinc: string,
        label: string,
      ): Shc2OncologyMcodeCodeableConcept | undefined => {
        const matchesKind = (r: FhirResource): boolean =>
          isPath
            ? hasCoding(r.code, [pathSnomed], SNOMED) || hasCoding(r.code, [pathLoinc], LOINC)
            : hasCoding(r.code, [clinSnomed], SNOMED) || hasCoding(r.code, [clinLoinc], LOINC);

        const chosen =
          cands.find((c) => memberSet.has(c.entryIndex) && matchesKind(c.resource)) ??
          (!strict && memberSet.size === 0 ? cands.find((c) => matchesKind(c.resource)) : undefined);

        for (const c of cands) {
          if (chosen && c.entryIndex === chosen.entryIndex) continue;
          clinicalUnmapped.push({
            entryIndex: c.entryIndex,
            resourceType: "Observation",
            reason: `Unlinked or additional TNM ${label} category Observation`,
            summary: summarizeResource(c.resource),
          });
        }
        if (!chosen) return undefined;

        const mr = chosen.resource;
        const mVal = cleanOncCodeableConcept(mr.valueCodeableConcept);
        if (!mVal) {
          clinicalUnmapped.push({
            entryIndex: chosen.entryIndex,
            resourceType: "Observation",
            path: "valueCodeableConcept",
            reason: `TNM ${label} category Observation missing valid valueCodeableConcept`,
          });
          return undefined;
        }
        mappedEntries.add(chosen.entryIndex);
        checkResourceNarrative(mr, chosen.entryIndex, clinicalUnmapped, structuralIgnored);
        recordStructuralMeta(mr, chosen.entryIndex, structuralIgnored);
        if (typeof mr.id === "string") {
          structuralIgnored.push({ entryIndex: chosen.entryIndex, resourceType: "Observation", path: "id", reason: "Observation.id ignored" });
        }
        checkExtraKeys(
          mr,
          new Set([
            "resourceType",
            "id",
            "meta",
            "text",
            "status",
            "category",
            "code",
            "subject",
            "focus",
            "effectiveDateTime",
            "valueCodeableConcept",
            "method",
          ]),
          "Observation",
          chosen.entryIndex,
          "",
          clinicalUnmapped,
          structuralIgnored,
          strict,
          new Set(["language"]),
        );
        return mVal;
      };

      const tCc = pickMember(tnmTCandidates, "384625004", "21899-0", "399504009", "21905-5", "T");
      const nCc = pickMember(tnmNCandidates, "371494008", "21900-6", "399534004", "21906-3", "N");
      const mCc = pickMember(tnmMCandidates, "371497001", "21901-4", "399387003", "21907-1", "M");

      extractedTnm = {
        isPath,
        ...(sgDateRes.date ? { date: sgDateRes.date } : {}),
        valueCc: valCc,
        methodCc,
        ...(tCc ? { tCc } : {}),
        ...(nCc ? { nCc } : {}),
        ...(mCc ? { mCc } : {}),
      };
    }

    if (strict && (!Array.isArray(pcRes.stage) || pcRes.stage.length !== 1)) {
      clinicalUnmapped.push({
        entryIndex: primaryCondEntry.entryIndex,
        resourceType: "Condition",
        path: "stage",
        reason: "Primary cancer Condition.stage must reference TNM Stage Group Observation in closed profile",
      });
    }
  } else {
    for (const c of [...tnmTCandidates, ...tnmNCandidates, ...tnmMCandidates]) {
      clinicalUnmapped.push({
        entryIndex: c.entryIndex,
        resourceType: "Observation",
        reason: "TNM category Observation without a parent TNM Stage Group Observation",
        summary: summarizeResource(c.resource),
      });
    }
  }

  interface ExtractedCancerStage {
    codeCc: Shc2OncologyMcodeCodeableConcept;
    valueCc: Shc2OncologyMcodeCodeableConcept;
    methodCc?: Shc2OncologyMcodeCodeableConcept;
    date?: string;
  }

  let extractedCancerStage: ExtractedCancerStage | undefined;
  if (extractedTnm && cancerStageCandidates.length > 0) {
    for (const c of cancerStageCandidates) {
      clinicalUnmapped.push({
        entryIndex: c.entryIndex,
        resourceType: "Observation",
        reason: "Non-TNM CancerStage Observation omitted because TNM Stage Group is already present (oncology-mcode carries 0..1 staging summary)",
        summary: summarizeResource(c.resource),
      });
    }
  } else if (!extractedTnm && cancerStageCandidates.length > 0) {
    cancerStageCandidates.sort((a, b) =>
      (extractOncologyDate(b.resource.effectiveDateTime, false).date ?? "").localeCompare(
        extractOncologyDate(a.resource.effectiveDateTime, false).date ?? "",
      ),
    );
    const chosenCs = cancerStageCandidates[0]!;
    for (let i = 1; i < cancerStageCandidates.length; i++) {
      clinicalUnmapped.push({
        entryIndex: cancerStageCandidates[i]!.entryIndex,
        resourceType: "Observation",
        reason: "Additional non-TNM CancerStage Observation not supported (oncology-mcode carries 0..1 staging summary)",
        summary: summarizeResource(cancerStageCandidates[i]!.resource),
      });
    }
    const csr = chosenCs.resource;
    const codeCc = cleanOncCodeableConcept(csr.code);
    const valCc = cleanOncCodeableConcept(csr.valueCodeableConcept);
    if (!codeCc || !valCc) {
      clinicalUnmapped.push({
        entryIndex: chosenCs.entryIndex,
        resourceType: "Observation",
        path: !codeCc ? "code" : "valueCodeableConcept",
        reason: "Non-TNM CancerStage Observation missing valid code or valueCodeableConcept",
      });
    } else {
      mappedEntries.add(chosenCs.entryIndex);
      checkResourceNarrative(csr, chosenCs.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(csr, chosenCs.entryIndex, structuralIgnored);
      if (typeof csr.id === "string") {
        structuralIgnored.push({ entryIndex: chosenCs.entryIndex, resourceType: "Observation", path: "id", reason: "Observation.id ignored" });
      }
      if (strict && !(Array.isArray(csr.category) && csr.category.length === 1 && hasCoding(csr.category[0], ["exam"], OBS_CAT))) {
        clinicalUnmapped.push({
          entryIndex: chosenCs.entryIndex,
          resourceType: "Observation",
          path: "category",
          reason: "Non-TNM CancerStage Observation.category must be observation-category#exam in closed profile",
        });
      }
      checkExtraKeys(
        csr,
        new Set([
          "resourceType",
          "id",
          "meta",
          "text",
          "status",
          "category",
          "code",
          "subject",
          "focus",
          "effectiveDateTime",
          "valueCodeableConcept",
          "method",
        ]),
        "Observation",
        chosenCs.entryIndex,
        "",
        clinicalUnmapped,
        structuralIgnored,
        strict,
        new Set(["language"]),
      );
      const csd = extractOncologyDate(csr.effectiveDateTime, strict);
      if (csd.timeTruncated) {
        clinicalUnmapped.push({
          entryIndex: chosenCs.entryIndex,
          resourceType: "Observation",
          path: "effectiveDateTime",
          reason: `CancerStage effectiveDateTime time truncated to "${csd.date}"`,
        });
      }
      const methodCc = csr.method !== undefined ? cleanOncCodeableConcept(csr.method) : undefined;
      if (csr.method !== undefined && !methodCc) {
        clinicalUnmapped.push({
          entryIndex: chosenCs.entryIndex,
          resourceType: "Observation",
          path: "method",
          reason: "Non-TNM CancerStage method is not a valid CodeableConcept",
        });
      }
      extractedCancerStage = {
        codeCc,
        valueCc: valCc,
        ...(methodCc ? { methodCc } : {}),
        ...(csd.date ? { date: csd.date } : {}),
      };
      if (strict && (!Array.isArray(pcRes.stage) || pcRes.stage.length !== 1)) {
        clinicalUnmapped.push({
          entryIndex: primaryCondEntry.entryIndex,
          resourceType: "Condition",
          path: "stage",
          reason: "Primary cancer Condition.stage must reference CancerStage Observation in closed profile",
        });
      }
    }
  }

  // ── 5. Secondary / Metastatic Cancer Conditions (0..8) ──
  const secondarySites: Array<{
    slug?: string;
    custom?: string;
    bodySnomed?: string;
    bodyDisplay?: string;
    icd10?: string;
    icd10Display?: string;
    clinicalStatus: string;
  }> = [];
  const seenSecondaryKeys = new Set<string>();

  for (const e of refMap.entries) {
    if (e.resourceType !== "Condition" || e.entryIndex === primaryCondEntry.entryIndex) continue;
    if (!isSecondaryCancerCondition(e.resource)) {
      // Comorbidity or additional primary cancer Condition
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        reason: looksLikeCancerCondition(e.resource)
          ? "Additional primary cancer Condition not supported (oncology-mcode encodes 1 primary cancer)"
          : "Non-cancer comorbidity Condition not supported by oncology-mcode compact model",
        summary: summarizeResource(e.resource),
      });
      continue;
    }
    if (!checkResourceSubject(e.resource, e.entryIndex, refMap, scope, clinicalUnmapped)) continue;
    const sr = e.resource;
    let secClinStatus = "active";
    if (isRecord(sr.clinicalStatus) && Array.isArray(sr.clinicalStatus.coding)) {
      const c = sr.clinicalStatus.coding.find(
        (x) => isRecord(x) && (x.system === COND_CLIN || !x.system) && typeof x.code === "string",
      ) as FhirResource | undefined;
      if (c && typeof c.code === "string" && VALID_CLIN_STATUSES.has(c.code)) {
        secClinStatus = c.code;
      } else {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "clinicalStatus",
          reason: `Unsupported secondary cancer clinicalStatus; defaulted to "active"`,
        });
      }
    } else if (strict) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: "clinicalStatus",
        reason: "Secondary cancer Condition.clinicalStatus is required in closed profile",
      });
    }
    if (sr.verificationStatus !== undefined && !hasCoding(sr.verificationStatus, ["confirmed"], COND_VER)) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: "verificationStatus",
        reason: `Secondary cancer verificationStatus is not "confirmed"; excluded`,
        summary: summarizeResource(sr),
      });
      continue;
    }
    const site = extractMetastaticSite(sr);
    const key = site.slug ?? site.custom;
    if (!key) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: "bodySite",
        reason: "Secondary cancer Condition missing extractable metastatic site",
        summary: summarizeResource(sr),
      });
      continue;
    }
    if (seenSecondaryKeys.has(key)) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        reason: `Duplicate metastatic site "${key}" dropped`,
        summary: summarizeResource(sr),
      });
      continue;
    }
    if (secondarySites.length >= MAX_METASTATIC_SITES) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        reason: `Exceeded maximum of ${MAX_METASTATIC_SITES} secondary metastatic sites`,
        summary: summarizeResource(sr),
      });
      continue;
    }
    seenSecondaryKeys.add(key);
    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(sr, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(sr, e.entryIndex, structuralIgnored);
    if (typeof sr.id === "string") {
      structuralIgnored.push({ entryIndex: e.entryIndex, resourceType: "Condition", path: "id", reason: "Condition.id ignored" });
    }
    checkExtraKeys(
      sr,
      new Set(["resourceType", "id", "meta", "text", "extension", "clinicalStatus", "verificationStatus", "category", "code", "bodySite", "subject"]),
      "Condition",
      e.entryIndex,
      "",
      clinicalUnmapped,
      structuralIgnored,
      strict,
      new Set(["language"]),
    );
    secondarySites.push({ ...site, clinicalStatus: secClinStatus });
  }

  // ── 5b. Cancer Disease Status Observation (mcode-cancer-disease-status, LOINC 97509-4) ──
  interface ExtractedDiseaseStatus {
    valueCc: Shc2OncologyMcodeCodeableConcept;
    date?: string;
    evidenceTypes: Shc2OncologyMcodeCodeableConcept[];
  }
  let extractedDiseaseStatus: ExtractedDiseaseStatus | undefined;
  if (diseaseStatusCandidates.length > 0) {
    diseaseStatusCandidates.sort((a, b) =>
      (extractOncologyDate(b.resource.effectiveDateTime, false).date ?? "").localeCompare(
        extractOncologyDate(a.resource.effectiveDateTime, false).date ?? "",
      ),
    );
    const chosen = diseaseStatusCandidates[0]!;
    for (let i = 1; i < diseaseStatusCandidates.length; i++) {
      clinicalUnmapped.push({
        entryIndex: diseaseStatusCandidates[i]!.entryIndex,
        resourceType: "Observation",
        reason: "Additional Cancer Disease Status Observation (oncology-mcode carries latest 1)",
        summary: summarizeResource(diseaseStatusCandidates[i]!.resource),
      });
    }
    const dr = chosen.resource;
    const valCc = cleanOncCodeableConcept(dr.valueCodeableConcept);
    if (!valCc) {
      clinicalUnmapped.push({
        entryIndex: chosen.entryIndex,
        resourceType: "Observation",
        path: "valueCodeableConcept",
        reason: "Cancer Disease Status Observation missing valid valueCodeableConcept",
      });
    } else {
      mappedEntries.add(chosen.entryIndex);
      checkResourceNarrative(dr, chosen.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(dr, chosen.entryIndex, structuralIgnored);
      if (typeof dr.id === "string") {
        structuralIgnored.push({ entryIndex: chosen.entryIndex, resourceType: "Observation", path: "id", reason: "Observation.id ignored" });
      }
      checkExtraKeys(
        dr,
        new Set([
          "resourceType",
          "id",
          "meta",
          "text",
          "extension",
          "status",
          "code",
          "subject",
          "focus",
          "effectiveDateTime",
          "valueCodeableConcept",
        ]),
        "Observation",
        chosen.entryIndex,
        "",
        clinicalUnmapped,
        structuralIgnored,
        strict,
        new Set(["language"]),
      );
      const evidenceTypes: Shc2OncologyMcodeCodeableConcept[] = [];
      if (Array.isArray(dr.extension)) {
        for (let ei = 0; ei < dr.extension.length; ei++) {
          const ex = dr.extension[ei];
          if (!isRecord(ex)) continue;
          if (ex.url === EXT_DISEASE_STATUS_EV) {
            if (evidenceTypes.length >= MAX_DISEASE_EVIDENCE) {
              clinicalUnmapped.push({
                entryIndex: chosen.entryIndex,
                resourceType: "Observation",
                path: `extension[${ei}]`,
                reason: `Exceeded maximum of ${MAX_DISEASE_EVIDENCE} CancerDiseaseStatus evidenceType extensions`,
              });
              continue;
            }
            const evCc = cleanOncCodeableConcept(ex.valueCodeableConcept);
            if (evCc) {
              evidenceTypes.push(evCc);
              checkExtraKeys(
                ex,
                new Set(["url", "valueCodeableConcept"]),
                "Observation",
                chosen.entryIndex,
                `extension[${ei}]`,
                clinicalUnmapped,
                structuralIgnored,
                strict,
              );
            } else {
              clinicalUnmapped.push({
                entryIndex: chosen.entryIndex,
                resourceType: "Observation",
                path: `extension[${ei}]`,
                reason: "evidenceType extension missing valid valueCodeableConcept",
              });
            }
          } else {
            clinicalUnmapped.push({
              entryIndex: chosen.entryIndex,
              resourceType: "Observation",
              path: `extension[${ei}]`,
              reason: `Unsupported CancerDiseaseStatus extension "${String(ex.url ?? "missing")}"`,
            });
          }
        }
      }
      const dsd = extractOncologyDate(dr.effectiveDateTime, strict);
      if (dsd.timeTruncated) {
        clinicalUnmapped.push({
          entryIndex: chosen.entryIndex,
          resourceType: "Observation",
          path: "effectiveDateTime",
          reason: `CancerDiseaseStatus effectiveDateTime time truncated to "${dsd.date}"`,
        });
      }
      extractedDiseaseStatus = {
        valueCc: valCc,
        ...(dsd.date ? { date: dsd.date } : {}),
        evidenceTypes,
      };
    }
  }

  // ── 6. Performance Status: ECOG (0..1) & Karnofsky (0..1) ──
  let extractedEcog: { score: EcogScore; date?: string } | undefined;
  if (ecogCandidates.length > 0) {
    ecogCandidates.sort((a, b) =>
      (extractOncologyDate(b.resource.effectiveDateTime, false).date ?? "").localeCompare(
        extractOncologyDate(a.resource.effectiveDateTime, false).date ?? "",
      ),
    );
    const chosen = ecogCandidates[0]!;
    for (let i = 1; i < ecogCandidates.length; i++) {
      clinicalUnmapped.push({
        entryIndex: ecogCandidates[i]!.entryIndex,
        resourceType: "Observation",
        reason: "Additional ECOG Performance Status Observation (oncology-mcode carries latest 1)",
        summary: summarizeResource(ecogCandidates[i]!.resource),
      });
    }
    const er = chosen.resource;
    const val = er.valueInteger;
    if (typeof val === "number" && Number.isInteger(val) && val >= 0 && val <= 4) {
      mappedEntries.add(chosen.entryIndex);
      checkResourceNarrative(er, chosen.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(er, chosen.entryIndex, structuralIgnored);
      if (typeof er.id === "string") {
        structuralIgnored.push({ entryIndex: chosen.entryIndex, resourceType: "Observation", path: "id", reason: "Observation.id ignored" });
      }
      if (strict && !(Array.isArray(er.category) && er.category.length === 1 && hasCoding(er.category[0], ["exam"], OBS_CAT))) {
        clinicalUnmapped.push({
          entryIndex: chosen.entryIndex,
          resourceType: "Observation",
          path: "category",
          reason: "ECOG Observation.category must be observation-category#exam in closed profile",
        });
      }
      checkExtraKeys(
        er,
        new Set(["resourceType", "id", "meta", "text", "status", "category", "code", "subject", "effectiveDateTime", "valueInteger", "interpretation"]),
        "Observation",
        chosen.entryIndex,
        "",
        clinicalUnmapped,
        structuralIgnored,
        strict,
        new Set(["language"]),
      );
      const ed = extractOncologyDate(er.effectiveDateTime, strict);
      if (ed.timeTruncated) {
        clinicalUnmapped.push({
          entryIndex: chosen.entryIndex,
          resourceType: "Observation",
          path: "effectiveDateTime",
          reason: `ECOG effectiveDateTime time truncated to "${ed.date}"`,
        });
      }
      extractedEcog = { score: val as EcogScore, ...(ed.date ? { date: ed.date } : {}) };
    } else {
      clinicalUnmapped.push({
        entryIndex: chosen.entryIndex,
        resourceType: "Observation",
        path: "valueInteger",
        reason: `ECOG valueInteger "${String(val)}" must be integer 0..=4`,
      });
    }
  }

  let extractedKps: { score: KarnofskyScore; date?: string } | undefined;
  if (kpsCandidates.length > 0) {
    kpsCandidates.sort((a, b) =>
      (extractOncologyDate(b.resource.effectiveDateTime, false).date ?? "").localeCompare(
        extractOncologyDate(a.resource.effectiveDateTime, false).date ?? "",
      ),
    );
    const chosen = kpsCandidates[0]!;
    for (let i = 1; i < kpsCandidates.length; i++) {
      clinicalUnmapped.push({
        entryIndex: kpsCandidates[i]!.entryIndex,
        resourceType: "Observation",
        reason: "Additional Karnofsky Performance Status Observation (oncology-mcode carries latest 1)",
        summary: summarizeResource(kpsCandidates[i]!.resource),
      });
    }
    const kr = chosen.resource;
    const val = kr.valueInteger;
    if (typeof val === "number" && Number.isInteger(val) && val >= 10 && val <= 100 && val % 10 === 0) {
      mappedEntries.add(chosen.entryIndex);
      checkResourceNarrative(kr, chosen.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(kr, chosen.entryIndex, structuralIgnored);
      if (typeof kr.id === "string") {
        structuralIgnored.push({ entryIndex: chosen.entryIndex, resourceType: "Observation", path: "id", reason: "Observation.id ignored" });
      }
      if (strict && !(Array.isArray(kr.category) && kr.category.length === 1 && hasCoding(kr.category[0], ["exam"], OBS_CAT))) {
        clinicalUnmapped.push({
          entryIndex: chosen.entryIndex,
          resourceType: "Observation",
          path: "category",
          reason: "Karnofsky Observation.category must be observation-category#exam in closed profile",
        });
      }
      checkExtraKeys(
        kr,
        new Set(["resourceType", "id", "meta", "text", "status", "category", "code", "subject", "effectiveDateTime", "valueInteger"]),
        "Observation",
        chosen.entryIndex,
        "",
        clinicalUnmapped,
        structuralIgnored,
        strict,
        new Set(["language"]),
      );
      const kd = extractOncologyDate(kr.effectiveDateTime, strict);
      if (kd.timeTruncated) {
        clinicalUnmapped.push({
          entryIndex: chosen.entryIndex,
          resourceType: "Observation",
          path: "effectiveDateTime",
          reason: `Karnofsky effectiveDateTime time truncated to "${kd.date}"`,
        });
      }
      extractedKps = { score: val as KarnofskyScore, ...(kd.date ? { date: kd.date } : {}) };
    } else {
      clinicalUnmapped.push({
        entryIndex: chosen.entryIndex,
        resourceType: "Observation",
        path: "valueInteger",
        reason: `Karnofsky valueInteger "${String(val)}" must be 10..=100 in steps of 10`,
      });
    }
  }

  // ── 7. Biomarkers: GenomicVariant & TumorMarkerTest (0..24 combined, preserving Bundle order) ──
  type ExtractedBio =
    | {
        kind: "variant";
        date?: string;
        llCode: string;
        statusText?: string;
        geneCc: Shc2OncologyMcodeCodeableConcept;
        note?: string;
      }
    | {
        kind: "marker";
        date?: string;
        codeCc: Shc2OncologyMcodeCodeableConcept;
        valueCc?: Shc2OncologyMcodeCodeableConcept;
        valueQty?: Shc2OncologyMcodeQuantity;
        interpretationCc?: Shc2OncologyMcodeCodeableConcept;
        note?: string;
      };

  const bioOrder = [
    ...variantCandidates.map((e) => ({ entry: e, isVariant: true })),
    ...markerCandidates.map((e) => ({ entry: e, isVariant: false })),
  ].sort((a, b) => a.entry.entryIndex - b.entry.entryIndex);

  const extractedBios: ExtractedBio[] = [];

  for (const { entry, isVariant } of bioOrder) {
    if (extractedBios.length >= MAX_BIOMARKERS) {
      clinicalUnmapped.push({
        entryIndex: entry.entryIndex,
        resourceType: "Observation",
        reason: `Exceeded maximum of ${MAX_BIOMARKERS} biomarker/variant Observations`,
        summary: summarizeResource(entry.resource),
      });
      continue;
    }
    const br = entry.resource;
    if (isVariant) {
      // Must carry LL1971-2 LOINC valueCodeableConcept & at least 1 gene-studied (48018-6) component
      const valCc = cleanOncCodeableConcept(br.valueCodeableConcept);
      const llCoding = valCc?.coding?.find((c) => c.system === LOINC && c.code in LL1971_STATUS_DISPLAY);
      if (!llCoding) {
        clinicalUnmapped.push({
          entryIndex: entry.entryIndex,
          resourceType: "Observation",
          path: "valueCodeableConcept",
          reason: "GenomicVariant missing required LOINC LL1971-2 presence code (LA9633-4/LA9634-2/LA11884-6/LA18198-4)",
          summary: summarizeResource(br),
        });
        continue;
      }
      const comps = Array.isArray(br.component) ? br.component : [];
      const geneComps: Array<{ idx: number; cc: Shc2OncologyMcodeCodeableConcept }> = [];
      const extraCompSummaries: string[] = [];

      for (let ci = 0; ci < comps.length; ci++) {
        const comp = comps[ci];
        if (!isRecord(comp)) continue;
        if (hasCoding(comp.code, ["48018-6"], LOINC)) {
          const gcc = cleanOncCodeableConcept(comp.valueCodeableConcept);
          if (gcc) geneComps.push({ idx: ci, cc: gcc });
        } else {
          const cLabel = codeableConceptLabel(comp.code) ?? `component[${ci}]`;
          const vLabel =
            codeableConceptLabel(comp.valueCodeableConcept) ??
            (typeof comp.valueString === "string" ? comp.valueString : undefined) ??
            (isRecord(comp.valueQuantity) && typeof comp.valueQuantity.value === "number"
              ? `${comp.valueQuantity.value}${comp.valueQuantity.unit ? ` ${comp.valueQuantity.unit}` : ""}`
              : undefined);
          if (vLabel) extraCompSummaries.push(`${cLabel}: ${vLabel}`);
          clinicalUnmapped.push({
            entryIndex: entry.entryIndex,
            resourceType: "Observation",
            path: `component[${ci}]`,
            reason: `GenomicVariant component "${cLabel}" not carried as structured component in oncology-mcode`,
            summary: vLabel,
          });
        }
      }

      if (geneComps.length === 0) {
        clinicalUnmapped.push({
          entryIndex: entry.entryIndex,
          resourceType: "Observation",
          path: "component",
          reason: "GenomicVariant missing required LOINC#48018-6 (gene-studied) component",
          summary: summarizeResource(br),
        });
        continue;
      }
      if (geneComps.length > 1) {
        for (let gi = 1; gi < geneComps.length; gi++) {
          const g = geneComps[gi]!;
          extraCompSummaries.unshift(`Partner gene: ${ccLabel(g.cc)}`);
          clinicalUnmapped.push({
            entryIndex: entry.entryIndex,
            resourceType: "Observation",
            path: `component[${g.idx}]`,
            reason: "Additional gene-studied component not carried as structured component (oncology-mcode carries 1 gene-studied)",
            summary: ccLabel(g.cc),
          });
        }
      }

      mappedEntries.add(entry.entryIndex);
      checkResourceNarrative(br, entry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(br, entry.entryIndex, structuralIgnored);
      if (typeof br.id === "string") {
        structuralIgnored.push({ entryIndex: entry.entryIndex, resourceType: "Observation", path: "id", reason: "Observation.id ignored" });
      }
      checkExtraKeys(
        br,
        new Set([
          "resourceType",
          "id",
          "meta",
          "text",
          "status",
          "category",
          "code",
          "subject",
          "focus",
          "effectiveDateTime",
          "valueCodeableConcept",
          "note",
          "component",
        ]),
        "Observation",
        entry.entryIndex,
        "",
        clinicalUnmapped,
        structuralIgnored,
        strict,
        new Set(["language"]),
      );

      let note: string | undefined;
      if (Array.isArray(br.note) && br.note.length > 0) {
        if (br.note.length > 1) {
          clinicalUnmapped.push({
            entryIndex: entry.entryIndex,
            resourceType: "Observation",
            path: "note",
            reason: `GenomicVariant has ${br.note.length} notes; oncology-mcode carries only 1`,
          });
        }
        const n0 = br.note[0];
        if (isRecord(n0)) {
          note = sanitizeText(n0.text, { maxBytes: MAX_VARIANT_NOTE_LEN, stripControlChars: true });
        }
      } else if (!strict && extraCompSummaries.length > 0) {
        note = truncateUtf8(extraCompSummaries.join("; "), MAX_VARIANT_NOTE_LEN);
      }

      const bd = extractOncologyDate(br.effectiveDateTime, strict);
      if (bd.timeTruncated) {
        clinicalUnmapped.push({
          entryIndex: entry.entryIndex,
          resourceType: "Observation",
          path: "effectiveDateTime",
          reason: `GenomicVariant effectiveDateTime time truncated to "${bd.date}"`,
        });
      }

      extractedBios.push({
        kind: "variant",
        ...(bd.date ? { date: bd.date } : {}),
        llCode: llCoding.code,
        ...(valCc?.text ? { statusText: valCc.text } : {}),
        geneCc: geneComps[0]!.cc,
        ...(note ? { note } : {}),
      });
    } else {
      // TumorMarkerTest
      const codeCc = cleanOncCodeableConcept(br.code);
      if (!codeCc) {
        clinicalUnmapped.push({
          entryIndex: entry.entryIndex,
          resourceType: "Observation",
          path: "code",
          reason: "TumorMarkerTest missing valid code",
        });
        continue;
      }

      let valueCc = cleanOncCodeableConcept(br.valueCodeableConcept);
      let valueQty = br.valueQuantity !== undefined ? cleanOncQuantity(br.valueQuantity, strict) : undefined;
      let note: string | undefined;
      if (Array.isArray(br.note) && br.note.length > 0) {
        if (br.note.length > 1) {
          clinicalUnmapped.push({
            entryIndex: entry.entryIndex,
            resourceType: "Observation",
            path: "note",
            reason: `TumorMarkerTest has ${br.note.length} notes; oncology-mcode carries only 1`,
          });
        }
        const n0 = br.note[0];
        if (isRecord(n0)) {
          note = sanitizeText(n0.text, { maxBytes: MAX_VARIANT_NOTE_LEN, stripControlChars: true });
        }
      }

      let interpretationCc: Shc2OncologyMcodeCodeableConcept | undefined;
      if (Array.isArray(br.interpretation) && br.interpretation.length > 0) {
        if (br.interpretation.length > 1) {
          clinicalUnmapped.push({
            entryIndex: entry.entryIndex,
            resourceType: "Observation",
            path: "interpretation",
            reason: `TumorMarkerTest has ${br.interpretation.length} interpretations; oncology-mcode carries only 1`,
          });
        }
        const icc = cleanOncCodeableConcept(br.interpretation[0]);
        if (icc) {
          interpretationCc = icc;
        } else {
          clinicalUnmapped.push({
            entryIndex: entry.entryIndex,
            resourceType: "Observation",
            path: "interpretation[0]",
            reason: "TumorMarkerTest interpretation is not a valid CodeableConcept",
          });
        }
      }

      if (valueCc && valueQty) {
        clinicalUnmapped.push({
          entryIndex: entry.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: "TumorMarkerTest cannot carry both valueCodeableConcept and valueQuantity",
        });
        valueQty = undefined;
      }

      if (!valueCc && !valueQty && !strict) {
        if (typeof br.valueString === "string" && br.valueString.trim()) {
          const vs = sanitizeText(br.valueString, { maxBytes: MAX_CC_TEXT_LEN, stripControlChars: true });
          if (vs) {
            valueCc = { text: vs };
            clinicalUnmapped.push({
              entryIndex: entry.entryIndex,
              resourceType: "Observation",
              path: "valueString",
              reason: "TumorMarkerTest valueString flattened into valueCodeableConcept.text",
              summary: vs,
            });
          }
        }
      }

      if (!valueCc && !valueQty) {
        clinicalUnmapped.push({
          entryIndex: entry.entryIndex,
          resourceType: "Observation",
          path: br.valueQuantity !== undefined ? "valueQuantity" : "valueCodeableConcept",
          reason: "TumorMarkerTest missing representable valueCodeableConcept or valueQuantity",
          summary: summarizeResource(br),
        });
        continue;
      }

      mappedEntries.add(entry.entryIndex);
      checkResourceNarrative(br, entry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(br, entry.entryIndex, structuralIgnored);
      if (typeof br.id === "string") {
        structuralIgnored.push({ entryIndex: entry.entryIndex, resourceType: "Observation", path: "id", reason: "Observation.id ignored" });
      }
      if (valueQty && isRecord(br.valueQuantity)) {
        checkExtraKeys(
          br.valueQuantity,
          new Set(["value", "comparator", "unit", "system", "code"]),
          "Observation",
          entry.entryIndex,
          "valueQuantity",
          clinicalUnmapped,
          structuralIgnored,
          strict,
        );
      }
      checkExtraKeys(
        br,
        new Set([
          "resourceType",
          "id",
          "meta",
          "text",
          "status",
          "category",
          "code",
          "subject",
          "focus",
          "effectiveDateTime",
          "valueCodeableConcept",
          "valueQuantity",
          "valueString",
          "interpretation",
          "note",
        ]),
        "Observation",
        entry.entryIndex,
        "",
        clinicalUnmapped,
        structuralIgnored,
        strict,
        new Set(["language"]),
      );
      if (strict && br.valueString !== undefined) {
        clinicalUnmapped.push({
          entryIndex: entry.entryIndex,
          resourceType: "Observation",
          path: "valueString",
          reason: "TumorMarkerTest requires valueCodeableConcept or valueQuantity in closed profile",
        });
      }

      const bd = extractOncologyDate(br.effectiveDateTime, strict);
      if (bd.timeTruncated) {
        clinicalUnmapped.push({
          entryIndex: entry.entryIndex,
          resourceType: "Observation",
          path: "effectiveDateTime",
          reason: `TumorMarkerTest effectiveDateTime time truncated to "${bd.date}"`,
        });
      }

      extractedBios.push({
        kind: "marker",
        ...(bd.date ? { date: bd.date } : {}),
        codeCc,
        ...(valueCc ? { valueCc } : {}),
        ...(valueQty ? { valueQty } : {}),
        ...(interpretationCc ? { interpretationCc } : {}),
        ...(note ? { note } : {}),
      });
    }
  }

  // ── 8. Systemic Therapy Regimens (MedicationStatement + upstream MedicationRequest/MedicationAdministration) ──
  interface ExtractedRegimen {
    sourceEntryIndex: number;
    intentCc: Shc2OncologyMcodeCodeableConcept;
    status: TherapyStatus;
    statusReasonCc?: Shc2OncologyMcodeCodeableConcept;
    medCc: Shc2OncologyMcodeCodeableConcept;
    startDate: string;
    endDate?: string;
    notes: string[];
    immunotherapyAlert: boolean;
  }

  const regimens: ExtractedRegimen[] = [];
  const reqIdxToRegimenIdx = new Map<number, number>();

  // 8a. MedicationStatement entries (both strict & non-strict)
  for (const e of refMap.entries) {
    if (e.resourceType !== "MedicationStatement") continue;
    if (!checkResourceSubject(e.resource, e.entryIndex, refMap, scope, clinicalUnmapped)) continue;
    const mr = e.resource;
    const rawStatus = mr.status;
    if (typeof rawStatus !== "string" || !VALID_THERAPY_STATUSES.has(rawStatus as TherapyStatus)) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "MedicationStatement",
        path: "status",
        reason: `MedicationStatement.status "${String(rawStatus ?? "missing")}" is disallowed (entered-in-error excluded)`,
        summary: summarizeResource(mr),
      });
      continue;
    }
    if (regimens.length >= MAX_REGIMENS) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "MedicationStatement",
        reason: `Exceeded maximum of ${MAX_REGIMENS} systemic therapy regimens`,
        summary: summarizeResource(mr),
      });
      continue;
    }

    const medCc = cleanOncCodeableConcept(mr.medicationCodeableConcept, MAX_REGIMEN_NAME_LEN);
    if (!medCc) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "MedicationStatement",
        path: "medicationCodeableConcept",
        reason: "MedicationStatement missing medicationCodeableConcept",
      });
      continue;
    }

    const intentExt = findExtension(mr, EXT_PROC_INTENT);
    let intentCc = intentExt ? cleanOncCodeableConcept(intentExt.valueCodeableConcept) : undefined;
    if (!intentCc) {
      if (strict) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationStatement",
          path: "extension",
          reason: "MedicationStatement requires mcode-procedure-intent extension",
        });
        continue;
      }
      intentCc = { text: "Unknown intent" };
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "MedicationStatement",
        path: "extension",
        reason: "MedicationStatement missing mcode-procedure-intent extension; defaulted to Unknown intent",
      });
    }

    let startDate: string | undefined;
    let endDate: string | undefined;
    if (isRecord(mr.effectivePeriod)) {
      startDate = extractOncologyDate(mr.effectivePeriod.start, strict).date;
      if (mr.effectivePeriod.end !== undefined) {
        endDate = extractOncologyDate(mr.effectivePeriod.end, strict).date;
      }
    } else if (!strict && mr.effectiveDateTime !== undefined) {
      startDate = extractOncologyDate(mr.effectiveDateTime, false).date;
    }
    if (!startDate) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "MedicationStatement",
        path: "effectivePeriod",
        reason: "MedicationStatement missing valid start date",
      });
      continue;
    }

    let statusReasonCc: Shc2OncologyMcodeCodeableConcept | undefined;
    if (Array.isArray(mr.statusReason) && mr.statusReason.length > 0) {
      statusReasonCc = cleanOncCodeableConcept(mr.statusReason[0]);
      if (mr.statusReason.length > 1) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationStatement",
          path: "statusReason",
          reason: "Only 1 statusReason is supported per MedicationStatement",
        });
      }
    }

    const notes: string[] = [];
    if (Array.isArray(mr.note)) {
      for (let ni = 0; ni < mr.note.length; ni++) {
        const n = mr.note[ni];
        const nt = isRecord(n) ? sanitizeText(n.text, { maxBytes: MAX_CC_TEXT_LEN, stripControlChars: true }) : undefined;
        if (nt && isValidMedStmtNote(nt) && notes.length < 2) {
          notes.push(nt);
        } else {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "MedicationStatement",
            path: `note[${ni}]`,
            reason: `MedicationStatement.note does not match closed Cycles/Cardiotoxic grammar`,
            summary: nt,
          });
        }
      }
    }

    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(mr, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(mr, e.entryIndex, structuralIgnored);
    if (typeof mr.id === "string") {
      structuralIgnored.push({ entryIndex: e.entryIndex, resourceType: "MedicationStatement", path: "id", reason: "MedicationStatement.id ignored" });
    }
    checkExtraKeys(
      mr,
      new Set([
        "resourceType",
        "id",
        "meta",
        "text",
        "extension",
        "status",
        "statusReason",
        "medicationCodeableConcept",
        "subject",
        "effectivePeriod",
        "reasonReference",
        "note",
      ]),
      "MedicationStatement",
      e.entryIndex,
      "",
      clinicalUnmapped,
      structuralIgnored,
      strict,
      new Set(["language"]),
    );

    regimens.push({
      sourceEntryIndex: e.entryIndex,
      intentCc,
      status: rawStatus as TherapyStatus,
      ...(statusReasonCc ? { statusReasonCc } : {}),
      medCc,
      startDate,
      ...(endDate ? { endDate } : {}),
      notes,
      immunotherapyAlert: false,
    });
  }

  // 8b. Upstream mCODE MedicationRequest & MedicationAdministration (non-strict mode ONLY)
  if (!strict) {
    // First pass: cancer-related MedicationRequest
    for (const e of refMap.entries) {
      if (e.resourceType !== "MedicationRequest") continue;
      if (!checkResourceSubject(e.resource, e.entryIndex, refMap, scope, clinicalUnmapped)) continue;
      const mr = e.resource;
      const isCancerMed =
        hasProfile(mr, MCODE_MED_REQ_PROFILE) ||
        Boolean(findExtension(mr, EXT_PROC_INTENT)) ||
        (Array.isArray(mr.reasonReference) &&
          mr.reasonReference.some((rr) => refMap.resolve(rr, mr)?.entryIndex === primaryCondEntry.entryIndex));
      if (!isCancerMed) continue;

      const mappedStatus = mapMedicationRequestStatus(mr.status);
      if (!mappedStatus) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationRequest",
          path: "status",
          reason: `MedicationRequest.status "${String(mr.status ?? "missing")}" excluded`,
          summary: summarizeResource(mr),
        });
        continue;
      }
      if (regimens.length >= MAX_REGIMENS) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationRequest",
          reason: `Exceeded maximum of ${MAX_REGIMENS} systemic therapy regimens`,
          summary: summarizeResource(mr),
        });
        continue;
      }

      const medCc = cleanOncCodeableConcept(mr.medicationCodeableConcept, MAX_REGIMEN_NAME_LEN);
      if (!medCc) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationRequest",
          path: "medicationCodeableConcept",
          reason: "MedicationRequest missing medicationCodeableConcept",
        });
        continue;
      }

      const intentExt = findExtension(mr, EXT_PROC_INTENT);
      let intentCc = intentExt ? cleanOncCodeableConcept(intentExt.valueCodeableConcept) : undefined;
      if (!intentCc) {
        intentCc = { text: "Unknown intent" };
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationRequest",
          path: "extension",
          reason: "MedicationRequest missing mcode-procedure-intent; defaulted to Unknown intent",
        });
      }

      const di0 = Array.isArray(mr.dosageInstruction) && isRecord(mr.dosageInstruction[0]) ? mr.dosageInstruction[0] : undefined;
      const boundsPeriod =
        di0 && isRecord(di0.timing) && isRecord(di0.timing.repeat) && isRecord(di0.timing.repeat.boundsPeriod)
          ? di0.timing.repeat.boundsPeriod
          : undefined;
      const startDate =
        extractOncologyDate(boundsPeriod?.start, false).date ??
        extractOncologyDate(mr.authoredOn, false).date;
      const endDate = extractOncologyDate(boundsPeriod?.end, false).date;
      if (!startDate) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationRequest",
          path: "authoredOn",
          reason: "MedicationRequest missing authoredOn / boundsPeriod.start",
        });
        continue;
      }

      const statusReasonCc = cleanOncCodeableConcept(mr.statusReason);
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(mr, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(mr, e.entryIndex, structuralIgnored);
      checkExtraKeys(
        mr,
        new Set([
          "resourceType",
          "id",
          "meta",
          "text",
          "extension",
          "status",
          "statusReason",
          "medicationCodeableConcept",
          "subject",
          "authoredOn",
          "reasonReference",
        ]),
        "MedicationRequest",
        e.entryIndex,
        "",
        clinicalUnmapped,
        structuralIgnored,
        false,
        new Set(["language", "intent"]),
      );

      reqIdxToRegimenIdx.set(e.entryIndex, regimens.length);
      regimens.push({
        sourceEntryIndex: e.entryIndex,
        intentCc,
        status: mappedStatus,
        ...(statusReasonCc ? { statusReasonCc } : {}),
        medCc,
        startDate,
        ...(endDate ? { endDate } : {}),
        notes: [],
        immunotherapyAlert: false,
      });
    }

    // Second pass: cancer-related MedicationAdministration (merge with parent MedicationRequest if bundled, else project)
    for (const e of refMap.entries) {
      if (e.resourceType !== "MedicationAdministration") continue;
      if (!checkResourceSubject(e.resource, e.entryIndex, refMap, scope, clinicalUnmapped)) continue;
      const ma = e.resource;
      const isCancerMed =
        hasProfile(ma, MCODE_MED_ADM_PROFILE) ||
        Boolean(findExtension(ma, EXT_PROC_INTENT)) ||
        (Array.isArray(ma.reasonReference) &&
          ma.reasonReference.some((rr) => refMap.resolve(rr, ma)?.entryIndex === primaryCondEntry.entryIndex));
      if (!isCancerMed) continue;

      const parentReq = ma.request ? refMap.resolve(ma.request, ma) : undefined;
      if (parentReq && reqIdxToRegimenIdx.has(parentReq.entryIndex)) {
        // Fold date into existing MedicationRequest regimen and honestly log administration-specific details
        const reg = regimens[reqIdxToRegimenIdx.get(parentReq.entryIndex)!]!;
        const adminDate =
          extractOncologyDate(isRecord(ma.effectivePeriod) ? ma.effectivePeriod.start : ma.effectiveDateTime, false).date;
        if (adminDate && adminDate < reg.startDate) reg.startDate = adminDate;
        mappedEntries.add(e.entryIndex);
        checkResourceNarrative(ma, e.entryIndex, clinicalUnmapped, structuralIgnored);
        recordStructuralMeta(ma, e.entryIndex, structuralIgnored);
        checkExtraKeys(
          ma,
          new Set([
            "resourceType",
            "id",
            "meta",
            "text",
            "status",
            "medicationCodeableConcept",
            "subject",
            "effectiveDateTime",
            "effectivePeriod",
            "reasonReference",
            "request",
          ]),
          "MedicationAdministration",
          e.entryIndex,
          "",
          clinicalUnmapped,
          structuralIgnored,
          false,
          new Set(["language"]),
        );
        continue;
      }

      const mappedStatus = mapMedicationAdminStatus(ma.status);
      if (!mappedStatus) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationAdministration",
          path: "status",
          reason: `MedicationAdministration.status "${String(ma.status ?? "missing")}" excluded`,
          summary: summarizeResource(ma),
        });
        continue;
      }
      if (regimens.length >= MAX_REGIMENS) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationAdministration",
          reason: `Exceeded maximum of ${MAX_REGIMENS} systemic therapy regimens`,
          summary: summarizeResource(ma),
        });
        continue;
      }
      const medCc = cleanOncCodeableConcept(ma.medicationCodeableConcept, MAX_REGIMEN_NAME_LEN);
      if (!medCc) continue;

      const intentExt = findExtension(ma, EXT_PROC_INTENT);
      let intentCc = intentExt ? cleanOncCodeableConcept(intentExt.valueCodeableConcept) : undefined;
      if (!intentCc) {
        intentCc = { text: "Unknown intent" };
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationAdministration",
          path: "extension",
          reason: "MedicationAdministration missing mcode-procedure-intent; defaulted to Unknown intent",
        });
      }
      const startDate = isRecord(ma.effectivePeriod)
        ? extractOncologyDate(ma.effectivePeriod.start, false).date
        : extractOncologyDate(ma.effectiveDateTime, false).date;
      const endDate = isRecord(ma.effectivePeriod) ? extractOncologyDate(ma.effectivePeriod.end, false).date : undefined;
      if (!startDate) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationAdministration",
          path: "effectiveDateTime",
          reason: "MedicationAdministration missing effectiveDateTime/effectivePeriod.start",
        });
        continue;
      }
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(ma, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(ma, e.entryIndex, structuralIgnored);
      checkExtraKeys(
        ma,
        new Set([
          "resourceType",
          "id",
          "meta",
          "text",
          "extension",
          "status",
          "statusReason",
          "medicationCodeableConcept",
          "subject",
          "effectiveDateTime",
          "effectivePeriod",
          "reasonReference",
        ]),
        "MedicationAdministration",
        e.entryIndex,
        "",
        clinicalUnmapped,
        structuralIgnored,
        false,
        new Set(["language"]),
      );
      regimens.push({
        sourceEntryIndex: e.entryIndex,
        intentCc,
        status: mappedStatus,
        medCc,
        startDate,
        ...(endDate ? { endDate } : {}),
        notes: [],
        immunotherapyAlert: false,
      });
    }
  }

  // 8c. Emergency Immunotherapy Flags
  for (const e of refMap.entries) {
    if (e.resourceType !== "Flag") continue;
    if (!checkResourceSubject(e.resource, e.entryIndex, refMap, scope, clinicalUnmapped)) continue;
    const fr = e.resource;
    const ftext = isRecord(fr.code) && typeof fr.code.text === "string" ? fr.code.text : "";
    const prefix = "IMMUNOTHERAPY ALERT (irAE risk): ";
    const sepIdx = ftext.startsWith(prefix) ? ftext.indexOf(" - ", prefix.length) : -1;
    const flagRegName = sepIdx > 0 ? ftext.slice(prefix.length, sepIdx) : "";
    const fStart = isRecord(fr.period) ? extractOncologyDate(fr.period.start, strict).date : undefined;
    const fEnd = isRecord(fr.period) && fr.period.end !== undefined ? extractOncologyDate(fr.period.end, strict).date : undefined;

    const matched = regimens.find(
      (r) =>
        !r.immunotherapyAlert &&
        ccLabel(r.medCc) === flagRegName &&
        r.startDate === fStart &&
        (r.endDate ?? undefined) === fEnd,
    );
    if (
      matched &&
      fr.status === "active" &&
      hasCoding(fr.code, ["76334006"], SNOMED) &&
      Array.isArray(fr.category) &&
      fr.category.some((c) => hasCoding(c, ["drug"], FLAG_CAT))
    ) {
      matched.immunotherapyAlert = true;
      mappedEntries.add(e.entryIndex);
      if (hasCodecProvenanceTag(fr, "codec-derived")) {
        structuralIgnored.push({
          entryIndex: e.entryIndex,
          resourceType: "Flag",
          path: "meta.tag",
          reason: "Codec-derived immunotherapy alert Flag matched to regimen",
        });
      }
      checkExtraKeys(
        fr,
        new Set(["resourceType", "id", "meta", "text", "status", "category", "code", "subject", "period", "author"]),
        "Flag",
        e.entryIndex,
        "",
        clinicalUnmapped,
        structuralIgnored,
        strict,
        new Set(["language"]),
      );
    } else {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Flag",
        reason: "Flag does not match a closed immunotherapy irAE alert for a mapped regimen",
        summary: summarizeResource(fr),
      });
    }
  }

  // ── 9. Radiotherapy Volumes (BodyStructure) & Course Summaries (Procedure) (0..6) ──
  const rtProcEntries = refMap.entries.filter((e) => isRadiotherapyProcedure(e.resource));
  const rtVolRefIndices = new Set<number>();
  for (const e of rtProcEntries) {
    const exts = Array.isArray(e.resource.extension) ? e.resource.extension : [];
    for (const ex of exts) {
      if (isRecord(ex) && ex.url === EXT_RT_DOSE && Array.isArray(ex.extension)) {
        for (const sub of ex.extension) {
          if (isRecord(sub) && sub.url === "volume") {
            const target = refMap.resolve(sub.valueReference, e.resource);
            if (target && target.resourceType === "BodyStructure") {
              rtVolRefIndices.add(target.entryIndex);
            }
          }
        }
      }
    }
  }

  const rtVolEntries = refMap.entries.filter((e) => isRadiotherapyVolume(e.resource, rtVolRefIndices, e.entryIndex));
  const usedVolEntries = new Set<number>();

  interface ExtractedRadiation {
    targetSite: string;
    modalityCc: Shc2OncologyMcodeCodeableConcept;
    techniqueCc?: Shc2OncologyMcodeCodeableConcept;
    totalDoseCgy: number;
    fractions: number;
    startDate: string;
    endDate?: string;
  }

  const radiations: ExtractedRadiation[] = [];

  for (const e of rtProcEntries) {
    if (!checkResourceSubject(e.resource, e.entryIndex, refMap, scope, clinicalUnmapped)) continue;
    const rr = e.resource;
    const pp = isRecord(rr.performedPeriod) ? rr.performedPeriod : undefined;
    const startDate = extractOncologyDate(pp?.start, strict).date;
    const endDate = pp?.end !== undefined ? extractOncologyDate(pp.end, strict).date : undefined;
    const status = rr.status;

    if (!startDate) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Procedure",
        path: "performedPeriod.start",
        reason: "Radiotherapy Procedure missing valid performedPeriod.start",
      });
      continue;
    }
    if (status !== "completed" && status !== "in-progress") {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Procedure",
        path: "status",
        reason: `Radiotherapy Procedure status "${String(status ?? "missing")}" not supported (only completed / in-progress)`,
        summary: summarizeResource(rr),
      });
      continue;
    }
    if ((endDate !== undefined && status !== "completed") || (endDate === undefined && status !== "in-progress")) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Procedure",
        path: "status",
        reason: `Radiotherapy status "${status}" disagrees with performedPeriod.end presence`,
      });
      if (strict) continue;
    }

    const exts = Array.isArray(rr.extension) ? rr.extension : [];
    let courseSessions: number | undefined;
    const doseExts: FhirResource[] = [];
    const modTechExts: FhirResource[] = [];

    for (let ei = 0; ei < exts.length; ei++) {
      const ex = exts[ei];
      if (!isRecord(ex)) continue;
      if (ex.url === EXT_RT_SESSIONS) {
        if (typeof ex.valueUnsignedInt === "number" && Number.isInteger(ex.valueUnsignedInt)) {
          courseSessions = ex.valueUnsignedInt;
        }
      } else if (ex.url === EXT_RT_DOSE) {
        doseExts.push(ex);
      } else if (ex.url === EXT_RT_MOD_TECH) {
        modTechExts.push(ex);
      } else {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Procedure",
          path: `extension[${ei}]`,
          reason: `Radiotherapy extension "${String(ex.url ?? "missing")}" not supported by oncology-mcode`,
        });
      }
    }

    if (modTechExts.length === 0 || doseExts.length === 0) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Procedure",
        path: "extension",
        reason: "Radiotherapy Procedure missing required modalityAndTechnique or doseDeliveredToVolume extension",
      });
      continue;
    }

    if (modTechExts.length > 1) {
      for (let mi = 1; mi < modTechExts.length; mi++) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Procedure",
          path: "extension[modalityAndTechnique]",
          reason: `Additional radiotherapy modalityAndTechnique #${mi + 1} not supported (oncology-mcode carries 1 modality+technique per course)`,
        });
      }
    }

    // Parse primary modality & optional technique
    const mtSubs = Array.isArray(modTechExts[0]!.extension) ? modTechExts[0]!.extension : [];
    let modalityCc: Shc2OncologyMcodeCodeableConcept | undefined;
    let techniqueCc: Shc2OncologyMcodeCodeableConcept | undefined;
    for (const sub of mtSubs) {
      if (!isRecord(sub)) continue;
      if (sub.url === EXT_RT_MODALITY && !modalityCc) {
        modalityCc = cleanOncCodeableConcept(sub.valueCodeableConcept);
      } else if (sub.url === EXT_RT_TECHNIQUE && !techniqueCc) {
        techniqueCc = cleanOncCodeableConcept(sub.valueCodeableConcept);
      } else {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Procedure",
          path: "extension[modalityAndTechnique]",
          reason: `Additional/unknown modalityAndTechnique sub-extension "${String(sub.url ?? "")}"`,
        });
      }
    }
    if (!modalityCc) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Procedure",
        path: "extension[modalityAndTechnique]",
        reason: "Radiotherapy modality sub-extension missing valid valueCodeableConcept",
      });
      continue;
    }

    if (strict && doseExts.length !== 1) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Procedure",
        path: "extension[doseDeliveredToVolume]",
        reason: `Closed profile requires exactly 1 doseDeliveredToVolume extension (found ${doseExts.length})`,
      });
      continue;
    }

    let mappedAnyDose = false;
    for (let di = 0; di < doseExts.length; di++) {
      if (radiations.length >= MAX_RADIATION) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Procedure",
          path: `extension[doseDeliveredToVolume][${di}]`,
          reason: `Exceeded maximum of ${MAX_RADIATION} radiotherapy course volumes`,
        });
        continue;
      }
      const doseExt = doseExts[di]!;
      const dSubs: unknown[] = Array.isArray(doseExt.extension) ? doseExt.extension : [];
      let volRefObj: unknown;
      let doseCgy: number | undefined;
      let fracDeliv: number | undefined;
      for (const sub of dSubs) {
        if (!isRecord(sub)) continue;
        if (sub.url === "volume") {
          volRefObj = sub.valueReference;
        } else if (sub.url === "totalDoseDelivered" && isRecord(sub.valueQuantity)) {
          const vq = sub.valueQuantity;
          const v = vq.value;
          const code = typeof vq.code === "string" ? vq.code : typeof vq.unit === "string" ? vq.unit : "";
          if (typeof v === "number" && Number.isFinite(v) && v > 0) {
            if (code === "cGy" && Number.isInteger(v) && v <= MAX_DOSE_CGY) {
              doseCgy = v;
            } else if (!strict && code === "Gy") {
              const converted = Math.round(v * 100);
              if (converted >= 1 && converted <= MAX_DOSE_CGY) doseCgy = converted;
            }
          }
        } else if (sub.url === "fractionsDelivered" && typeof sub.valueUnsignedInt === "number") {
          fracDeliv = sub.valueUnsignedInt;
        }
      }

      const fractions = fracDeliv ?? courseSessions;
      if (!doseCgy || !fractions || fractions < 1 || fractions > MAX_FRACTIONS) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Procedure",
          path: `extension[doseDeliveredToVolume][${di}]`,
          reason: "Radiotherapy dose (1..=50000 cGy) or fractions (1..=100) missing or out of bounds",
        });
        continue;
      }
      if (courseSessions !== undefined && fracDeliv !== undefined && courseSessions !== fracDeliv) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Procedure",
          path: "extension[mcode-radiotherapy-sessions]",
          reason: `Course sessions (${courseSessions}) differs from volume fractionsDelivered (${fracDeliv}); closed profile requires equality`,
        });
      }

      // Resolve BodyStructure volume
      const volEntry = volRefObj ? refMap.resolve(volRefObj, rr) : undefined;
      let targetSite: string | undefined;
      if (volEntry && volEntry.resourceType === "BodyStructure" && !usedVolEntries.has(volEntry.entryIndex)) {
        const vr = volEntry.resource;
        targetSite =
          sanitizeText(vr.description, { maxBytes: MAX_TARGET_SITE_LEN, stripControlChars: true }) ??
          (!strict ? sanitizeText(codeableConceptLabel(vr.location), { maxBytes: MAX_TARGET_SITE_LEN, stripControlChars: true }) : undefined);
        if (targetSite) {
          usedVolEntries.add(volEntry.entryIndex);
          mappedEntries.add(volEntry.entryIndex);
          checkResourceNarrative(vr, volEntry.entryIndex, clinicalUnmapped, structuralIgnored);
          recordStructuralMeta(vr, volEntry.entryIndex, structuralIgnored);
          if (typeof vr.id === "string") {
            structuralIgnored.push({ entryIndex: volEntry.entryIndex, resourceType: "BodyStructure", path: "id", reason: "BodyStructure.id ignored" });
          }
          checkExtraKeys(
            vr,
            new Set(["resourceType", "id", "meta", "text", "description", "patient"]),
            "BodyStructure",
            volEntry.entryIndex,
            "",
            clinicalUnmapped,
            structuralIgnored,
            strict,
            new Set(["language"]),
          );
        }
      } else if (!strict) {
        // Fallback when upstream bundle references an unbundled BodyStructure (e.g., Jenny M official Bundle!)
        const bsLabel =
          Array.isArray(rr.bodySite) && isRecord(rr.bodySite[0])
            ? sanitizeText(codeableConceptLabel(rr.bodySite[0]), { maxBytes: MAX_TARGET_SITE_LEN, stripControlChars: true })
            : undefined;
        const refTail =
          isRecord(volRefObj) && typeof volRefObj.reference === "string"
            ? sanitizeText(volRefObj.reference.split("/").pop()?.replace(/-/g, " "), {
                maxBytes: MAX_TARGET_SITE_LEN,
                stripControlChars: true,
              })
            : undefined;
        targetSite = (doseExts.length === 1 ? bsLabel : undefined) ?? refTail ?? bsLabel;
        if (targetSite) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Procedure",
            path: `extension[doseDeliveredToVolume][${di}].volume`,
            reason: `Referenced BodyStructure volume not bundled; synthesized RadiotherapyVolume description "${targetSite}"`,
          });
        }
      }

      if (!targetSite) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Procedure",
          path: `extension[doseDeliveredToVolume][${di}].volume`,
          reason: "Radiotherapy doseDeliveredToVolume.volume could not resolve to a bundled BodyStructure",
        });
        continue;
      }

      mappedAnyDose = true;
      radiations.push({
        targetSite,
        modalityCc,
        ...(techniqueCc ? { techniqueCc } : {}),
        totalDoseCgy: doseCgy,
        fractions,
        startDate,
        ...(endDate ? { endDate } : {}),
      });
    }

    if (mappedAnyDose) {
      mappedEntries.add(e.entryIndex);
      checkResourceNarrative(rr, e.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(rr, e.entryIndex, structuralIgnored);
      if (typeof rr.id === "string") {
        structuralIgnored.push({ entryIndex: e.entryIndex, resourceType: "Procedure", path: "id", reason: "Procedure.id ignored" });
      }
      checkExtraKeys(
        rr,
        new Set([
          "resourceType",
          "id",
          "meta",
          "text",
          "extension",
          "status",
          "category",
          "code",
          "subject",
          "performedPeriod",
          "reasonReference",
          "bodySite",
          "note",
        ]),
        "Procedure",
        e.entryIndex,
        "",
        clinicalUnmapped,
        structuralIgnored,
        strict,
        new Set(["language"]),
      );
    }
  }

  for (const ve of rtVolEntries) {
    if (!usedVolEntries.has(ve.entryIndex)) {
      clinicalUnmapped.push({
        entryIndex: ve.entryIndex,
        resourceType: "BodyStructure",
        reason: "Unpaired RadiotherapyVolume BodyStructure (must pair 1-to-1 with a radiotherapy course Procedure)",
        summary: summarizeResource(ve.resource),
      });
    }
  }

  // ── 10. Cancer-Related Surgical Procedures (0..6) ──
  interface ExtractedSurgery {
    codeCc: Shc2OncologyMcodeCodeableConcept;
    date: string;
    outcomeCc?: Shc2OncologyMcodeCodeableConcept;
  }
  const surgeries: ExtractedSurgery[] = [];

  for (const e of refMap.entries) {
    if (!isSurgicalProcedure(e.resource, strict)) continue;
    if (!checkResourceSubject(e.resource, e.entryIndex, refMap, scope, clinicalUnmapped)) continue;
    const sr = e.resource;
    if (sr.status !== "completed") {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Procedure",
        path: "status",
        reason: `Surgical Procedure.status is "${String(sr.status ?? "missing")}" (oncology-mcode requires "completed"); excluded`,
        summary: summarizeResource(sr),
      });
      continue;
    }
    if (surgeries.length >= MAX_SURGERIES) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Procedure",
        reason: `Exceeded maximum of ${MAX_SURGERIES} surgical Procedures`,
        summary: summarizeResource(sr),
      });
      continue;
    }
    const codeCc = cleanOncCodeableConcept(sr.code, MAX_PROCEDURE_LEN);
    if (!codeCc) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Procedure",
        path: "code",
        reason: "Surgical Procedure missing code",
      });
      continue;
    }
    let dateRes = extractOncologyDate(sr.performedDateTime, strict);
    if (!dateRes.date && !strict && isRecord(sr.performedPeriod)) {
      dateRes = extractOncologyDate(sr.performedPeriod.start, false);
      if (sr.performedPeriod.end !== undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Procedure",
          path: "performedPeriod.end",
          reason: "Surgical Procedure performedPeriod.end not supported (uses single date)",
        });
      }
    }
    if (!dateRes.date) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Procedure",
        path: "performedDateTime",
        reason: "Surgical Procedure missing valid performedDateTime",
      });
      continue;
    }
    const outcomeCc = cleanOncCodeableConcept(sr.outcome);

    mappedEntries.add(e.entryIndex);
    checkResourceNarrative(sr, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(sr, e.entryIndex, structuralIgnored);
    if (typeof sr.id === "string") {
      structuralIgnored.push({ entryIndex: e.entryIndex, resourceType: "Procedure", path: "id", reason: "Procedure.id ignored" });
    }
    checkExtraKeys(
      sr,
      new Set(["resourceType", "id", "meta", "text", "status", "category", "code", "subject", "performedDateTime", "reasonReference", "outcome"]),
      "Procedure",
      e.entryIndex,
      "",
      clinicalUnmapped,
      structuralIgnored,
      strict,
      new Set(["language"]),
    );
    surgeries.push({
      codeCc,
      date: dateRes.date,
      ...(outcomeCc ? { outcomeCc } : {}),
    });
  }

  // Record every remaining unmapped entry in the Bundle
  const reportedIndices = new Set(
    clinicalUnmapped.filter((u) => u.entryIndex !== undefined).map((u) => u.entryIndex!),
  );
  for (const e of refMap.entries) {
    if (mappedEntries.has(e.entryIndex) || reportedIndices.has(e.entryIndex)) continue;
    checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
    clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: e.resourceType,
      reason: `Resource ${e.resourceType} is not supported by oncology-mcode compact model`,
      summary: summarizeResource(e.resource),
    });
  }

  // Strict closed-profile audit
  if (strict) {
    auditStrictClosedOncologyBundle(bundle, refMap, clinicalUnmapped);
    if (clinicalUnmapped.length > 0 || mappedEntries.size < sourceEntries) {
      const preview = clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      throw new FromBundleStrictError(
        `Strict SHC2 Oncology mCODE projection refused (${clinicalUnmapped.length} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${preview}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
  }

  // ── 11. Assemble Canonical Closed Shc2OncologyMcodeBundle ──
  const entries: Shc2OncologyMcodeBundleEntry[] = [];
  let nextIdx = 0;

  const pracIdx = pracInfo ? 1 : undefined;
  const orgIdx = orgInfo ? 1 + (pracInfo ? 1 : 0) : undefined;
  const flagAuthorIdx = pracIdx ?? orgIdx;

  // 1. resource:0 — Patient
  const closedPatient: Shc2OncologyMcodePatient = {
    resourceType: "Patient",
    id: String(nextIdx),
    meta: { profile: [P_PATIENT] },
    identifier: [{ system: patIdSystem!, value: patIdValue! }],
    name: [{ family: patName.family, given: patGiven }],
    gender,
    birthDate: dobParsed.date,
    ...(orgIdx !== undefined ? { managingOrganization: { reference: `resource:${orgIdx}` } } : {}),
  };
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: closedPatient });

  // 2. Optional Practitioner
  if (pracInfo) {
    const closedPrac: Shc2OncologyMcodePractitioner = {
      resourceType: "Practitioner",
      id: String(nextIdx),
      meta: { profile: [P_PRACTITIONER] },
      name: [{ text: pracInfo.name }],
      ...(pracInfo.phone ? { telecom: [{ system: "phone", value: pracInfo.phone }] } : {}),
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: closedPrac });
  }

  // 3. Optional Organization
  if (orgInfo) {
    const closedOrg: Shc2OncologyMcodeOrganization = {
      resourceType: "Organization",
      id: String(nextIdx),
      meta: { profile: [P_ORGANIZATION] },
      name: orgInfo.name,
      ...(orgInfo.phone ? { telecom: [{ system: "phone", value: orgInfo.phone }] } : {}),
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: closedOrg });
  }

  // 4. Primary Cancer Condition
  const primaryIdx = nextIdx;
  const stageObsIdx = extractedTnm || extractedCancerStage ? primaryIdx + 1 : undefined;

  const tnmSuffixParts = extractedTnm
    ? [
        extractedTnm.tCc ? ccLabel(extractedTnm.tCc) : "",
        extractedTnm.nCc ? ccLabel(extractedTnm.nCc) : "",
        extractedTnm.mCc ? ccLabel(extractedTnm.mCc) : "",
      ].filter(Boolean)
    : [];
  const tnmSummaryText = extractedTnm
    ? truncateUtf8(
        tnmSuffixParts.length > 0
          ? `${ccLabel(extractedTnm.valueCc)} (${tnmSuffixParts.join(" ")})`
          : ccLabel(extractedTnm.valueCc),
        MAX_CC_TEXT_LEN,
      )
    : undefined;

  const closedPrimary: Shc2OncologyMcodePrimaryCancerCondition = {
    resourceType: "Condition",
    id: String(nextIdx),
    meta: { profile: [P_PRIMARY] },
    ...(primaryHistologyMorph
      ? { extension: [{ url: EXT_HISTOLOGY_MORPH, valueCodeableConcept: primaryHistologyMorph }] }
      : {}),
    clinicalStatus: {
      coding: [{ system: COND_CLIN, code: clinStatus, display: CLIN_STATUS_DISPLAY[clinStatus] }],
    },
    verificationStatus: {
      coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }],
    },
    category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
    code: primaryCode,
    ...(primaryBodySite ? { bodySite: [primaryBodySite] } : {}),
    subject: { reference: "resource:0" },
    onsetDateTime: diagnosisDate,
    ...(pracIdx !== undefined ? { recorder: { reference: `resource:${pracIdx}` } } : {}),
    ...(extractedTnm && stageObsIdx !== undefined
      ? {
          stage: [
            {
              summary: {
                ...(extractedTnm.valueCc.coding ? { coding: extractedTnm.valueCc.coding } : {}),
                ...(tnmSummaryText ? { text: tnmSummaryText } : {}),
              },
              assessment: [{ reference: `resource:${stageObsIdx}` }],
            },
          ],
        }
      : extractedCancerStage && stageObsIdx !== undefined
        ? {
            stage: [
              {
                summary: extractedCancerStage.valueCc,
                assessment: [{ reference: `resource:${stageObsIdx}` }],
              },
            ],
          }
        : {}),
  };
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: closedPrimary });

  // 5. Optional Staging Observation (TNM Stage Group + hasMember[] T/N/M, OR non-TNM CancerStage)
  if (extractedCancerStage && !extractedTnm) {
    const csIdx = nextIdx++;
    const closedCs: Shc2OncologyMcodeCancerStage = {
      resourceType: "Observation",
      id: String(csIdx),
      meta: { profile: [P_CANCER_STAGE] },
      status: "final",
      category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
      code: extractedCancerStage.codeCc,
      subject: { reference: "resource:0" },
      focus: [{ reference: `resource:${primaryIdx}` }],
      ...(extractedCancerStage.date ? { effectiveDateTime: extractedCancerStage.date } : {}),
      valueCodeableConcept: extractedCancerStage.valueCc,
      ...(extractedCancerStage.methodCc ? { method: extractedCancerStage.methodCc } : {}),
    };
    entries.push({ fullUrl: `resource:${csIdx}`, resource: closedCs });
  } else if (extractedTnm) {
    const sgIdx = nextIdx++;
    const isPath = extractedTnm.isPath;
    let memberCursor = nextIdx;
    const tIdx = extractedTnm.tCc ? memberCursor++ : undefined;
    const nIdx = extractedTnm.nCc ? memberCursor++ : undefined;
    const mIdx = extractedTnm.mCc ? memberCursor++ : undefined;
    const hasMemberRefs = [tIdx, nIdx, mIdx]
      .filter((x): x is number => x !== undefined)
      .map((x) => ({ reference: `resource:${x}` }));

    const closedSg: Shc2OncologyMcodeTnmStageGroup = {
      resourceType: "Observation",
      id: String(sgIdx),
      meta: { profile: [P_TNM_GROUP] },
      status: "final",
      category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
      code: {
        coding: [
          {
            system: SNOMED,
            code: isPath ? "399588009" : "399537006",
            display: isPath ? "Pathologic TNM stage grouping" : "Clinical TNM stage grouping",
          },
        ],
      },
      subject: { reference: "resource:0" },
      focus: [{ reference: `resource:${primaryIdx}` }],
      ...(extractedTnm.date ? { effectiveDateTime: extractedTnm.date } : {}),
      valueCodeableConcept: extractedTnm.valueCc,
      method: extractedTnm.methodCc,
      ...(hasMemberRefs.length > 0 ? { hasMember: hasMemberRefs } : {}),
    };
    entries.push({ fullUrl: `resource:${sgIdx}`, resource: closedSg });

    const emitMember = (
      profile: string,
      code: string,
      display: string,
      valCc: Shc2OncologyMcodeCodeableConcept,
    ) => {
      const mObs: Shc2OncologyMcodeTnmCategoryObservation = {
        resourceType: "Observation",
        id: String(nextIdx),
        meta: { profile: [profile] },
        status: "final",
        category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
        code: { coding: [{ system: SNOMED, code, display }] },
        subject: { reference: "resource:0" },
        focus: [{ reference: `resource:${primaryIdx}` }],
        ...(extractedTnm.date ? { effectiveDateTime: extractedTnm.date } : {}),
        valueCodeableConcept: valCc,
        method: extractedTnm.methodCc,
      };
      entries.push({ fullUrl: `resource:${nextIdx++}`, resource: mObs });
    };

    if (extractedTnm.tCc) {
      emitMember(P_TNM_T, isPath ? "384625004" : "399504009", isPath ? "pT category" : "cT category", extractedTnm.tCc);
    }
    if (extractedTnm.nCc) {
      emitMember(P_TNM_N, isPath ? "371494008" : "399534004", isPath ? "pN category" : "cN category", extractedTnm.nCc);
    }
    if (extractedTnm.mCc) {
      emitMember(P_TNM_M, isPath ? "371497001" : "399387003", isPath ? "pM category" : "cM category", extractedTnm.mCc);
    }
  }

  // 6. Secondary / Metastatic Cancer Conditions
  for (const ms of secondarySites) {
    const label = ms.slug ?? ms.custom!;
    const codings: Shc2OncologyMcodeCoding[] = [
      { system: SNOMED, code: "128462008", display: "Metastatic malignant neoplasm" },
    ];
    if (ms.icd10) {
      codings.push({
        system: ICD10,
        code: ms.icd10,
        ...(ms.icd10Display ? { display: ms.icd10Display } : {}),
      });
    }
    const closedSec: Shc2OncologyMcodeSecondaryCancerCondition = {
      resourceType: "Condition",
      id: String(nextIdx),
      meta: { profile: [P_SECONDARY] },
      extension: [{ url: EXT_COND_RELATED, valueReference: { reference: `resource:${primaryIdx}` } }],
      clinicalStatus: {
        coding: [
          {
            system: COND_CLIN,
            code: ms.clinicalStatus,
            display: CLIN_STATUS_DISPLAY[ms.clinicalStatus],
          },
        ],
      },
      verificationStatus: { coding: [{ system: COND_VER, code: "confirmed", display: "Confirmed" }] },
      category: [{ coding: [{ system: COND_CAT, code: "problem-list-item", display: "Problem List Item" }] }],
      code: { coding: codings, text: `Metastatic neoplasm of ${label}` },
      bodySite: [
        {
          ...(ms.bodySnomed && ms.bodyDisplay
            ? { coding: [{ system: SNOMED, code: ms.bodySnomed, display: ms.bodyDisplay }] }
            : {}),
          text: label,
        },
      ],
      subject: { reference: "resource:0" },
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: closedSec });
  }

  // 6b. Cancer Disease Status Observation (mcode-cancer-disease-status)
  if (extractedDiseaseStatus) {
    const closedDs: Shc2OncologyMcodeCancerDiseaseStatus = {
      resourceType: "Observation",
      id: String(nextIdx),
      meta: { profile: [P_DISEASE_STATUS] },
      ...(extractedDiseaseStatus.evidenceTypes.length > 0
        ? {
            extension: extractedDiseaseStatus.evidenceTypes.map((ev) => ({
              url: EXT_DISEASE_STATUS_EV,
              valueCodeableConcept: ev,
            })),
          }
        : {}),
      status: "final",
      code: { coding: [{ system: LOINC, code: "97509-4", display: "Cancer Disease Progression" }] },
      subject: { reference: "resource:0" },
      focus: [{ reference: `resource:${primaryIdx}` }],
      ...(extractedDiseaseStatus.date ? { effectiveDateTime: extractedDiseaseStatus.date } : {}),
      valueCodeableConcept: extractedDiseaseStatus.valueCc,
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: closedDs });
  }

  // 7. Performance Status Observations (ECOG & Karnofsky)
  if (extractedEcog) {
    const interp = ECOG_INTERP[extractedEcog.score]!;
    const closedEcog: Shc2OncologyMcodeEcogPerformanceStatus = {
      resourceType: "Observation",
      id: String(nextIdx),
      meta: { profile: [P_ECOG] },
      status: "final",
      category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
      code: { coding: [{ system: LOINC, code: "89247-1", display: "ECOG Performance Status score" }] },
      subject: { reference: "resource:0" },
      ...(extractedEcog.date ? { effectiveDateTime: extractedEcog.date } : {}),
      valueInteger: extractedEcog.score,
      interpretation: [{ coding: [{ system: LOINC, code: interp.code, display: interp.display }] }],
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: closedEcog });
  }

  if (extractedKps) {
    const closedKps: Shc2OncologyMcodeKarnofskyPerformanceStatus = {
      resourceType: "Observation",
      id: String(nextIdx),
      meta: { profile: [P_KPS] },
      status: "final",
      category: [{ coding: [{ system: OBS_CAT, code: "exam", display: "Exam" }] }],
      code: { coding: [{ system: LOINC, code: "89243-0", display: "Karnofsky Performance Status score" }] },
      subject: { reference: "resource:0" },
      ...(extractedKps.date ? { effectiveDateTime: extractedKps.date } : {}),
      valueInteger: extractedKps.score,
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: closedKps });
  }

  // 8. Biomarkers (GenomicVariant & TumorMarkerTest)
  for (const bio of extractedBios) {
    if (bio.kind === "variant") {
      const geneLabel = ccLabel(bio.geneCc);
      const closedVar: Shc2OncologyMcodeGenomicVariant = {
        resourceType: "Observation",
        id: String(nextIdx),
        meta: { profile: [P_GENOMIC_VARIANT] },
        status: "final",
        category: [{ coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }] }],
        code: {
          coding: [{ system: LOINC, code: "69548-6", display: "Genetic variant assessment" }],
          ...(geneLabel ? { text: geneLabel } : {}),
        },
        subject: { reference: "resource:0" },
        focus: [{ reference: `resource:${primaryIdx}` }],
        ...(bio.date ? { effectiveDateTime: bio.date } : {}),
        valueCodeableConcept: {
          coding: [{ system: LOINC, code: bio.llCode, display: LL1971_STATUS_DISPLAY[bio.llCode] }],
          ...(bio.statusText ? { text: bio.statusText } : {}),
        },
        ...(bio.note ? { note: [{ text: bio.note }] } : {}),
        component: [
          {
            code: { coding: [{ system: LOINC, code: "48018-6", display: "Gene studied [ID]" }] },
            valueCodeableConcept: bio.geneCc,
          },
        ],
      };
      entries.push({ fullUrl: `resource:${nextIdx++}`, resource: closedVar });
    } else {
      const closedTm: Shc2OncologyMcodeTumorMarkerTest = {
        resourceType: "Observation",
        id: String(nextIdx),
        meta: { profile: [P_TUMOR_MARKER] },
        status: "final",
        category: [{ coding: [{ system: OBS_CAT, code: "laboratory", display: "Laboratory" }] }],
        code: bio.codeCc,
        subject: { reference: "resource:0" },
        focus: [{ reference: `resource:${primaryIdx}` }],
        ...(bio.date ? { effectiveDateTime: bio.date } : {}),
        ...(bio.valueCc ? { valueCodeableConcept: bio.valueCc } : {}),
        ...(bio.valueQty ? { valueQuantity: bio.valueQty } : {}),
        ...(bio.interpretationCc ? { interpretation: [bio.interpretationCc] } : {}),
        ...(bio.note ? { note: [{ text: bio.note }] } : {}),
      };
      entries.push({ fullUrl: `resource:${nextIdx++}`, resource: closedTm });
    }
  }

  // 9. Systemic Therapy Regimens + Derived Emergency Immunotherapy Flags
  for (const reg of regimens) {
    const closedMed: Shc2OncologyMcodeMedicationStatement = {
      resourceType: "MedicationStatement",
      id: String(nextIdx),
      meta: { profile: [P_MED_STMT] },
      extension: [{ url: EXT_PROC_INTENT, valueCodeableConcept: reg.intentCc }],
      status: reg.status,
      ...(reg.statusReasonCc ? { statusReason: [reg.statusReasonCc] } : {}),
      medicationCodeableConcept: reg.medCc,
      subject: { reference: "resource:0" },
      effectivePeriod: {
        start: reg.startDate,
        ...(reg.endDate ? { end: reg.endDate } : {}),
      },
      reasonReference: [{ reference: `resource:${primaryIdx}` }],
      ...(reg.notes.length > 0 ? { note: reg.notes.map((text) => ({ text })) } : {}),
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: closedMed });

    if (reg.immunotherapyAlert) {
      const regLabel = ccLabel(reg.medCc);
      const closedFlag: Shc2OncologyMcodeImmunotherapyFlag = {
        resourceType: "Flag",
        id: String(nextIdx),
        meta: {
          profile: [P_FLAG],
          tag: [
            {
              system: CODEC_PROV_SYS,
              code: "codec-derived",
              display: "Synthesized by deterministic WASM codec for immune checkpoint inhibitor safety",
            },
          ],
        },
        status: "active",
        category: [{ coding: [{ system: FLAG_CAT, code: "drug", display: "Drug" }] }],
        code: {
          coding: [{ system: SNOMED, code: "76334006", display: "Immunological therapy" }],
          text: `IMMUNOTHERAPY ALERT (irAE risk): ${regLabel} - Evaluate for immune-related adverse events (colitis, pneumonitis, myocarditis, hepatitis, endocrinopathy); consult oncology urgently.`,
        },
        subject: { reference: "resource:0" },
        period: {
          start: reg.startDate,
          ...(reg.endDate ? { end: reg.endDate } : {}),
        },
        ...(flagAuthorIdx !== undefined ? { author: { reference: `resource:${flagAuthorIdx}` } } : {}),
      };
      entries.push({ fullUrl: `resource:${nextIdx++}`, resource: closedFlag });
    }
  }

  // 10. Radiotherapy Volumes (BodyStructure) & Course Summaries (Procedure)
  for (const rad of radiations) {
    const volIdx = nextIdx++;
    const closedVol: Shc2OncologyMcodeRadiotherapyVolume = {
      resourceType: "BodyStructure",
      id: String(volIdx),
      meta: { profile: [P_RT_VOL] },
      description: rad.targetSite,
      patient: { reference: "resource:0" },
    };
    entries.push({ fullUrl: `resource:${volIdx}`, resource: closedVol });

    const modDisplay = rad.techniqueCc ? ccLabel(rad.techniqueCc) : ccLabel(rad.modalityCc);
    const rtStatus: RadiotherapyStatus = rad.endDate ? "completed" : "in-progress";
    const rtCodeText = truncateUtf8(`${modDisplay} to ${rad.targetSite}`, MAX_CC_TEXT_LEN);
    const rtNoteText = truncateUtf8(
      `Total dose: ${formatGyFromCgy(rad.totalDoseCgy)} Gy (${rad.totalDoseCgy} cGy) in ${rad.fractions} fractions (${modDisplay}).`,
      MAX_CC_TEXT_LEN,
    );

    const closedRt: Shc2OncologyMcodeRadiotherapyCourseSummary = {
      resourceType: "Procedure",
      id: String(nextIdx),
      meta: { profile: [P_RT_COURSE] },
      extension: [
        { url: EXT_RT_SESSIONS, valueUnsignedInt: rad.fractions },
        {
          url: EXT_RT_DOSE,
          extension: [
            { url: "volume", valueReference: { reference: `resource:${volIdx}` } },
            {
              url: "totalDoseDelivered",
              valueQuantity: { value: rad.totalDoseCgy, unit: "cGy", system: UCUM, code: "cGy" },
            },
            { url: "fractionsDelivered", valueUnsignedInt: rad.fractions },
          ],
        },
        {
          url: EXT_RT_MOD_TECH,
          extension: [
            { url: EXT_RT_MODALITY, valueCodeableConcept: rad.modalityCc },
            ...(rad.techniqueCc ? [{ url: EXT_RT_TECHNIQUE as typeof EXT_RT_TECHNIQUE, valueCodeableConcept: rad.techniqueCc }] : []),
          ],
        },
      ],
      status: rtStatus,
      category: { coding: [{ system: SNOMED, code: "108290001", display: "Radiation oncology AND/OR radiotherapy" }] },
      code: {
        coding: [{ system: SNOMED, code: "1217123003", display: "Radiotherapy course of treatment" }],
        text: rtCodeText,
      },
      subject: { reference: "resource:0" },
      performedPeriod: {
        start: rad.startDate,
        ...(rad.endDate ? { end: rad.endDate } : {}),
      },
      reasonReference: [{ reference: `resource:${primaryIdx}` }],
      bodySite: [{ text: rad.targetSite }],
      note: [{ text: rtNoteText }],
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: closedRt });
  }

  // 11. Cancer Surgeries (Procedure)
  for (const surg of surgeries) {
    const closedSurg: Shc2OncologyMcodeSurgicalProcedure = {
      resourceType: "Procedure",
      id: String(nextIdx),
      meta: { profile: [P_SURGERY] },
      status: "completed",
      category: { coding: [{ system: SNOMED, code: "387713003", display: "Surgical procedure" }] },
      code: surg.codeCc,
      subject: { reference: "resource:0" },
      performedDateTime: surg.date,
      reasonReference: [{ reference: `resource:${primaryIdx}` }],
      ...(surg.outcomeCc ? { outcome: surg.outcomeCc } : {}),
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: closedSurg });
  }

  const closedBundle: Shc2OncologyMcodeBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_ONCOLOGY_MCODE_BUNDLE_PROFILE] },
    ...(bundleIdentifier ? { identifier: bundleIdentifier } : {}),
    type: "collection",
    ...(bundleTimestamp ? { timestamp: bundleTimestamp } : {}),
    entry: entries,
  };

  return {
    codecName: "oncology-mcode",
    igLabel: IG_LABEL,
    model: { bundle: closedBundle },
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const ONCOLOGY_MCODE_FROM_BUNDLE: FromBundleProcessor<Shc2OncologyMcodeCardContents> = {
  codecName: "oncology-mcode",
  igLabel: IG_LABEL,
  canProject,
  fromBundle,
};
