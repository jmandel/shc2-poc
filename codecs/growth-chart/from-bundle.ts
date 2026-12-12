// Sender-side HL7 FHIR R4 Pediatric Growth Chart Bundle -> closed `Shc2GrowthChartCardContents` projector.
//
// Supports Hybrid strict opt-in:
// - Auto-strict when `Bundle.meta.profile` declares `SHC2_GROWTH_CHART_BUNDLE_PROFILE`,
//   or when the caller explicitly passes `{ strict: true }`.
// - Otherwise best-effort projection with honest `clinicalUnmapped[]` reporting.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  buildBundleRefMap,
  checkExactStatus,
  checkPatientSafetyFields,
  checkResourceNarrative,
  checkResourceSubject,
  CODEC_PROVENANCE_SYSTEM,
  codeableConceptLabel,
  extractHumanName,
  extractIsoDate,
  hasCoding,
  isFhirBundle,
  isRecord,
  isResourceSubjectValid,
  NARRATIVE_LINK_EXT_URL,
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
} from "../../src/from-bundle.ts";
import type {
  AdministrativeGender,
  Shc2GrowthChartBundle,
  Shc2GrowthChartBundleEntry,
  Shc2GrowthChartCardContents,
  Shc2GrowthChartObservation,
  Shc2GrowthChartOrganization,
  Shc2GrowthChartPatient,
  Shc2GrowthChartPatientName,
  Shc2GrowthChartPractitioner,
  Shc2GrowthChartReference,
} from "./types.ts";

/** Canonical URL of the closed SHC2 Growth Chart Bundle profile that enables strict zero-loss projection opt-in. */
export const SHC2_GROWTH_CHART_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bundle";
const SHC2_GROWTH_CHART_PATIENT_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-patient";
const SHC2_GROWTH_CHART_PRACTITIONER_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-practitioner";
const SHC2_GROWTH_CHART_ORGANIZATION_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-organization";
const SHC2_GROWTH_CHART_GA_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-gestational-age";
const SHC2_GROWTH_CHART_MPH_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-mid-parental-height";
const SHC2_GROWTH_CHART_HEIGHT_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-height";
const SHC2_GROWTH_CHART_WEIGHT_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-weight";
const SHC2_GROWTH_CHART_HC_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-head-circumference";
const SHC2_GROWTH_CHART_BONE_AGE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bone-age";
const SHC2_GROWTH_CHART_BMI_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bmi";

const LOINC_SYSTEM = "http://loinc.org";
const UCUM_SYSTEM = "http://unitsofmeasure.org";
const OBS_CAT_SYSTEM = "http://terminology.hl7.org/CodeSystem/observation-category";
const GROWTH_CS = "https://lab.smarthealth.cards/CodeSystem/growth-chart";

const IG_LABEL = "HL7 FHIR R4 Pediatric Growth Chart (US Core / FHIR R4 Vitals)";

/** Optional projection settings for `fromBundle`. */
export interface GrowthChartFromBundleOptions {
  /**
   * When `true` (or automatically when `Bundle.meta.profile` declares `SHC2_GROWTH_CHART_BUNDLE_PROFILE`),
   * refuse with `FromBundleStrictError` if any clinical field, entry, extension, dangling reference,
   * or contained resource would be dropped or unmapped.
   */
  strict?: boolean;
}

/** Structured error thrown by `fromBundle` in strict mode when unmapped/unsupported content is present. */
export class FromBundleStrictError extends Error {
  readonly codecName = "growth-chart";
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

const MAX_VISITS = 128;
const MAX_AGE_DAYS = 7670;
const AGE_24_MONTHS_DAYS = 730;
const MIN_GA_WEEKS = 22;
const MAX_GA_WEEKS = 44;
const MIN_GA_TOTAL_DAYS = 154;
const MAX_GA_TOTAL_DAYS = 314;
const MIN_MPH_MM = 1200;
const MAX_MPH_MM = 2100;
const MIN_HEIGHT_MM = 200;
const MAX_HEIGHT_MM = 2300;
const MIN_WEIGHT_DAG = 30;
const MAX_WEIGHT_DAG = 25000;
const MIN_HC_MM = 200;
const MAX_HC_MM = 700;
const MAX_BONE_AGE_MONTHS = 240;
const MAX_NOTE_BYTES = 160;
const MAX_PROVIDER_BYTES = 80;
const MAX_NAME_BYTES = 64;

// LOINC code families
const HEIGHT_STANDING_CODES = new Set(["8302-2", "3137-7", "8308-9"]);
const HEIGHT_RECUMBENT_CODES = new Set(["8306-3"]);
const HEIGHT_ALL_CODES = new Set(["8302-2", "8306-3", "3137-7", "8308-9"]);
const WEIGHT_CODES = new Set(["29463-7", "3141-9", "8339-4"]);
const HC_CODES = new Set(["9843-4", "8287-5"]);
const BONE_AGE_CODES = new Set(["85151-9", "37362-1"]);
const BMI_CODES = new Set(["39156-5"]);
const GA_CODES = new Set(["76516-4", "18185-9"]);
const PERCENTILE_CODES = new Set([
  "59576-9", // BMI [Percentile] Per age and sex
  "77606-2", // Weight-for-length Per age and sex
  "8289-1", // Head Occipital-frontal circumference Percentile
  "8277-6", // Body surface area
  "59574-4", // BMI [Percentile]
  "59575-1", // BMI [Percentile] Per age
  "77605-4", // Weight-for-stature Percentile
  "8303-0", // Body height Percentile
  "8336-0", // Body weight Percentile
]);

// Units & conversions
const LENGTH_UNITS = new Set(["cm", "m", "mm", "[in_i]", "[in_us]", "in", "inch", "inches"]);
const LENGTH_STRICT_UNITS = new Set(["cm"]);
const LENGTH_UNIT_FAMILIES: Readonly<Record<string, string>> = {
  cm: "cm",
  m: "m",
  mm: "mm",
  "[in_i]": "in",
  "[in_us]": "in",
  in: "in",
  inch: "in",
  inches: "in",
  "[ft_i]": "ft",
  ft: "ft",
};

const WEIGHT_UNITS = new Set(["kg", "g", "[lb_av]", "lb", "lbs", "pound", "pounds", "[oz_av]", "oz"]);
const WEIGHT_STRICT_UNITS = new Set(["kg"]);
const WEIGHT_UNIT_FAMILIES: Readonly<Record<string, string>> = {
  kg: "kg",
  g: "g",
  mg: "mg",
  "[lb_av]": "lb",
  lb: "lb",
  lbs: "lb",
  pound: "lb",
  pounds: "lb",
  "[oz_av]": "oz",
  oz: "oz",
};

const GA_UNITS = new Set(["wk", "week", "weeks", "d", "day", "days"]);
const GA_STRICT_UNITS = new Set(["wk", "d"]);
const GA_UNIT_FAMILIES: Readonly<Record<string, string>> = {
  wk: "wk",
  week: "wk",
  weeks: "wk",
  d: "d",
  day: "d",
  days: "d",
  mo: "mo",
  a: "a",
};

const BONE_AGE_UNITS = new Set(["mo", "month", "months", "a", "yr", "year", "years"]);
const BONE_AGE_STRICT_UNITS = new Set(["mo"]);
const BONE_AGE_UNIT_FAMILIES: Readonly<Record<string, string>> = {
  mo: "mo",
  month: "mo",
  months: "mo",
  a: "yr",
  yr: "yr",
  year: "yr",
  years: "yr",
  wk: "wk",
  d: "d",
};

const BMI_UNITS = new Set(["kg/m2"]);

const ISO_DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function declaresClosedGrowthChartProfile(bundle: FhirResource): boolean {
  if (!isRecord(bundle.meta) || !Array.isArray(bundle.meta.profile)) return false;
  return bundle.meta.profile.some((p) => p === SHC2_GROWTH_CHART_BUNDLE_PROFILE);
}

function parseCalendarEpochDays(isoDate: string): number | undefined {
  const m = ISO_DATE_ONLY_RE.exec(isoDate);
  if (!m) return undefined;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) {
    return undefined;
  }
  return Math.floor(dt.getTime() / 86_400_000);
}

function diffDays(birthDate: string, visitDate: string): number | undefined {
  const b = parseCalendarEpochDays(birthDate);
  const v = parseCalendarEpochDays(visitDate);
  if (b === undefined || v === undefined) return undefined;
  return v - b;
}

/** Checks whether a finite non-negative JS number has at most `scale` non-zero decimal digits. */
function fitsExactScale(value: number, scale: number): boolean {
  if (!Number.isFinite(value) || value < 0) return false;
  const factor = Math.pow(10, scale);
  const scaled = value * factor;
  return Math.abs(scaled - Math.round(scaled)) < 1e-9;
}

function roundToScale(intScaled: number, scale: number): number {
  const factor = Math.pow(10, scale);
  return Number((intScaled / factor).toFixed(scale));
}

function extractObsCalendarDate(
  res: FhirResource,
  strict: boolean,
): { date?: string; hadTimeOfDay: boolean; path: "effectiveDateTime" | "effectiveInstant"; error?: string } {
  if (res.effectiveDateTime !== undefined) {
    if (typeof res.effectiveDateTime !== "string") {
      return { hadTimeOfDay: false, path: "effectiveDateTime", error: "effectiveDateTime is not a string" };
    }
    const raw = res.effectiveDateTime.trim();
    if (strict && !ISO_DATE_ONLY_RE.test(raw)) {
      return {
        hadTimeOfDay: raw.includes("T"),
        path: "effectiveDateTime",
        error: `effectiveDateTime "${raw}" must be an exact YYYY-MM-DD calendar date in closed growth-chart profile`,
      };
    }
    const iso = extractIsoDate(raw, 1900, 2120);
    if (!iso) {
      return {
        hadTimeOfDay: false,
        path: "effectiveDateTime",
        error: `effectiveDateTime "${raw}" is not a valid ISO calendar date`,
      };
    }
    return { date: iso, hadTimeOfDay: raw.length > 10, path: "effectiveDateTime" };
  }
  if (res.effectiveInstant !== undefined) {
    if (strict) {
      return {
        hadTimeOfDay: true,
        path: "effectiveInstant",
        error: "effectiveInstant is not permitted in closed growth-chart profile (use effectiveDateTime YYYY-MM-DD)",
      };
    }
    const iso = extractIsoDate(res.effectiveInstant, 1900, 2120);
    if (!iso) {
      return {
        hadTimeOfDay: false,
        path: "effectiveInstant",
        error: "effectiveInstant is not a valid ISO calendar date",
      };
    }
    return { date: iso, hadTimeOfDay: true, path: "effectiveInstant" };
  }
  return { hadTimeOfDay: false, path: "effectiveDateTime", error: "Observation missing effectiveDateTime" };
}

type ObsKind =
  | "gestational-age"
  | "mid-parental-height"
  | "height-standing"
  | "height-recumbent"
  | "weight"
  | "head-circ"
  | "bone-age"
  | "bmi"
  | "percentile"
  | "other";

function classifyObservation(res: FhirResource): { kind: ObsKind; standalone8306?: boolean } {
  if (res.resourceType !== "Observation") return { kind: "other" };
  const code = res.code;
  if (hasCoding(code, ["mid-parental-height"], GROWTH_CS)) {
    return { kind: "mid-parental-height" };
  }
  if (hasCoding(code, GA_CODES, LOINC_SYSTEM) || hasCoding(code, GA_CODES)) {
    return { kind: "gestational-age" };
  }
  const has8306 = hasCoding(code, HEIGHT_RECUMBENT_CODES);
  const hasStanding = hasCoding(code, HEIGHT_STANDING_CODES);
  if (has8306) {
    return { kind: "height-recumbent", standalone8306: !hasStanding };
  }
  if (hasStanding) {
    return { kind: "height-standing" };
  }
  if (hasCoding(code, WEIGHT_CODES)) {
    return { kind: "weight" };
  }
  if (hasCoding(code, HC_CODES)) {
    return { kind: "head-circ" };
  }
  if (hasCoding(code, BONE_AGE_CODES)) {
    return { kind: "bone-age" };
  }
  if (hasCoding(code, BMI_CODES)) {
    return { kind: "bmi" };
  }
  if (hasCoding(code, PERCENTILE_CODES)) {
    return { kind: "percentile" };
  }
  return { kind: "other" };
}

function convertLengthToMm(
  vq: unknown,
  label: string,
  minMm: number,
  maxMm: number,
  strict: boolean,
): { mm?: number; convertedUnit?: string; precisionRounded?: boolean; error?: string } {
  const checked = validateQuantity(vq, {
    label,
    allowedUnits: strict ? LENGTH_STRICT_UNITS : LENGTH_UNITS,
    unitFamilies: LENGTH_UNIT_FAMILIES,
  });
  if (!checked.ok) return { error: checked.reason };
  if (strict && isRecord(vq)) {
    if (vq.system !== UCUM_SYSTEM || vq.unit !== "cm" || vq.code !== "cm") {
      return { error: `${label} must use UCUM unit="cm" and code="cm" in closed growth-chart profile` };
    }
    if (!fitsExactScale(checked.value, 1)) {
      return { error: `${label} value ${checked.value} exceeds 0.1 cm precision in closed growth-chart profile` };
    }
  }
  let cm: number;
  let convertedUnit: string | undefined;
  switch (checked.normalizedUnit) {
    case "cm":
      cm = checked.value;
      break;
    case "m":
      cm = checked.value * 100;
      convertedUnit = "m -> cm";
      break;
    case "mm":
      cm = checked.value * 0.1;
      convertedUnit = "mm -> cm";
      break;
    case "[in_i]":
    case "[in_us]":
    case "in":
    case "inch":
    case "inches":
      cm = checked.value * 2.54;
      convertedUnit = `${checked.unit} -> cm`;
      break;
    default:
      return { error: `${label} has unsupported length unit "${checked.unit}"` };
  }
  const mm = Math.round(cm * 10);
  const precisionRounded = !convertedUnit && !fitsExactScale(cm, 1);
  if (mm < minMm || mm > maxMm) {
    return {
      error: `${label} ${(mm / 10).toFixed(1)} cm is outside growth-chart bounds (${(minMm / 10).toFixed(1)}..${(maxMm / 10).toFixed(1)} cm)`,
    };
  }
  return { mm, convertedUnit, precisionRounded };
}

function convertWeightToDag(
  vq: unknown,
  label: string,
  strict: boolean,
): { dag?: number; convertedUnit?: string; precisionRounded?: boolean; error?: string } {
  const checked = validateQuantity(vq, {
    label,
    allowedUnits: strict ? WEIGHT_STRICT_UNITS : WEIGHT_UNITS,
    unitFamilies: WEIGHT_UNIT_FAMILIES,
  });
  if (!checked.ok) return { error: checked.reason };
  if (strict && isRecord(vq)) {
    if (vq.system !== UCUM_SYSTEM || vq.unit !== "kg" || vq.code !== "kg") {
      return { error: `${label} must use UCUM unit="kg" and code="kg" in closed growth-chart profile` };
    }
    if (!fitsExactScale(checked.value, 2)) {
      return { error: `${label} value ${checked.value} exceeds 0.01 kg precision in closed growth-chart profile` };
    }
  }
  let kg: number;
  let convertedUnit: string | undefined;
  switch (checked.normalizedUnit) {
    case "kg":
      kg = checked.value;
      break;
    case "g":
      kg = checked.value * 0.001;
      convertedUnit = "g -> kg";
      break;
    case "[lb_av]":
    case "lb":
    case "lbs":
    case "pound":
    case "pounds":
      kg = checked.value * 0.45359237;
      convertedUnit = `${checked.unit} -> kg`;
      break;
    case "[oz_av]":
    case "oz":
      kg = checked.value * 0.028349523125;
      convertedUnit = `${checked.unit} -> kg`;
      break;
    default:
      return { error: `${label} has unsupported weight unit "${checked.unit}"` };
  }
  const dag = Math.round(kg * 100);
  const precisionRounded = !convertedUnit && !fitsExactScale(kg, 2);
  if (dag < MIN_WEIGHT_DAG || dag > MAX_WEIGHT_DAG) {
    return {
      error: `${label} ${(dag / 100).toFixed(2)} kg is outside growth-chart bounds (0.30..250.00 kg)`,
    };
  }
  return { dag, convertedUnit, precisionRounded };
}

function convertBoneAgeToMonths(
  vq: unknown,
  strict: boolean,
): { months?: number; convertedUnit?: string; precisionRounded?: boolean; error?: string } {
  const checked = validateQuantity(vq, {
    label: "Bone age",
    allowedUnits: strict ? BONE_AGE_STRICT_UNITS : BONE_AGE_UNITS,
    unitFamilies: BONE_AGE_UNIT_FAMILIES,
  });
  if (!checked.ok) return { error: checked.reason };
  if (strict && isRecord(vq)) {
    if (vq.system !== UCUM_SYSTEM || vq.unit !== "mo" || vq.code !== "mo") {
      return { error: 'Bone age must use UCUM unit="mo" and code="mo" in closed growth-chart profile' };
    }
    if (!fitsExactScale(checked.value, 0)) {
      return { error: `Bone age ${checked.value} must be an exact integer in closed growth-chart profile` };
    }
  }
  let rawMonths: number;
  let convertedUnit: string | undefined;
  if (checked.normalizedUnit === "mo" || checked.normalizedUnit === "month" || checked.normalizedUnit === "months") {
    rawMonths = checked.value;
  } else {
    rawMonths = checked.value * 12;
    convertedUnit = `${checked.unit} -> mo`;
  }
  const months = Math.round(rawMonths);
  const precisionRounded = !convertedUnit && !fitsExactScale(rawMonths, 0);
  if (months < 0 || months > MAX_BONE_AGE_MONTHS) {
    return { error: `Bone age ${months} mo is outside growth-chart bounds (0..240 mo)` };
  }
  return { months, convertedUnit, precisionRounded };
}

function convertGestationalAge(
  vq: unknown,
  strict: boolean,
): { value?: number; unit?: "wk" | "d"; error?: string } {
  const checked = validateQuantity(vq, {
    label: "Gestational age",
    allowedUnits: strict ? GA_STRICT_UNITS : GA_UNITS,
    unitFamilies: GA_UNIT_FAMILIES,
  });
  if (!checked.ok) return { error: checked.reason };

  const isWk = checked.normalizedUnit === "wk" || checked.normalizedUnit === "week" || checked.normalizedUnit === "weeks";
  if (strict && isRecord(vq)) {
    const exp = isWk ? "wk" : "d";
    if (vq.system !== UCUM_SYSTEM || vq.unit !== exp || vq.code !== exp) {
      return { error: `Gestational age must use UCUM unit="${exp}" and code="${exp}" in closed growth-chart profile` };
    }
    if (!fitsExactScale(checked.value, 0)) {
      return { error: `Gestational age ${checked.value} must be an exact integer in closed growth-chart profile` };
    }
  }

  if (isWk) {
    if (fitsExactScale(checked.value, 0)) {
      const wk = Math.round(checked.value);
      if (wk < MIN_GA_WEEKS || wk > MAX_GA_WEEKS) {
        return { error: `Gestational age ${wk} wk is outside growth-chart bounds (22..44 wk)` };
      }
      return { value: wk, unit: "wk" };
    }
    // Fractional weeks in non-strict mode -> convert to total days
    const totalDays = Math.round(checked.value * 7);
    if (totalDays < MIN_GA_TOTAL_DAYS || totalDays > MAX_GA_TOTAL_DAYS) {
      return { error: `Gestational age ${totalDays} d is outside growth-chart bounds (154..314 d)` };
    }
    return { value: totalDays, unit: "d" };
  }

  const days = Math.round(checked.value);
  if (days < MIN_GA_TOTAL_DAYS || days > MAX_GA_TOTAL_DAYS) {
    return { error: `Gestational age ${days} d is outside growth-chart bounds (154..314 d)` };
  }
  return { value: days, unit: "d" };
}

function extractPractitionerName(res: FhirResource): { name?: string; truncated?: boolean } {
  if (!Array.isArray(res.name) || res.name.length === 0) return {};
  for (const raw of res.name) {
    if (!isRecord(raw)) continue;
    let full = sanitizeText(raw.text, { stripControlChars: true });
    if (!full) {
      const parts: string[] = [];
      if (Array.isArray(raw.prefix)) {
        for (const p of raw.prefix) {
          const s = sanitizeText(p, { stripControlChars: true });
          if (s) parts.push(s);
        }
      }
      if (Array.isArray(raw.given)) {
        for (const g of raw.given) {
          const s = sanitizeText(g, { stripControlChars: true });
          if (s) parts.push(s);
        }
      }
      const fam = sanitizeText(raw.family, { stripControlChars: true });
      if (fam) parts.push(fam);
      if (Array.isArray(raw.suffix)) {
        const sufs = raw.suffix
          .map((s) => sanitizeText(s, { stripControlChars: true }))
          .filter((s): s is string => Boolean(s));
        if (sufs.length > 0 && parts.length > 0) {
          full = `${parts.join(" ")}, ${sufs.join(", ")}`;
        } else if (sufs.length > 0) {
          full = sufs.join(" ");
        }
      }
      if (!full && parts.length > 0) full = parts.join(" ");
    }
    if (full) {
      const origBytes = utf8ByteLength(full);
      const clipped = truncateUtf8(full, MAX_PROVIDER_BYTES).trim();
      if (clipped) {
        return { name: clipped, truncated: origBytes > MAX_PROVIDER_BYTES };
      }
    }
  }
  return {};
}

function extractOrganizationName(res: FhirResource): { name?: string; truncated?: boolean } {
  const full = sanitizeText(res.name, { stripControlChars: true });
  if (!full) return {};
  const origBytes = utf8ByteLength(full);
  const clipped = truncateUtf8(full, MAX_PROVIDER_BYTES).trim();
  if (!clipped) return {};
  return { name: clipped, truncated: origBytes > MAX_PROVIDER_BYTES };
}

function extractNote(res: FhirResource): {
  note?: string;
  truncated?: { origBytes: number; keptBytes: number; preview: string };
  extraNotes: string[];
} {
  const extraNotes: string[] = [];
  if (!Array.isArray(res.note) || res.note.length === 0) {
    return { extraNotes };
  }
  let note: string | undefined;
  let truncated: { origBytes: number; keptBytes: number; preview: string } | undefined;
  const first = res.note[0];
  if (isRecord(first)) {
    const cleanedFull = sanitizeText(first.text, { stripControlChars: true });
    if (cleanedFull) {
      const origBytes = utf8ByteLength(cleanedFull);
      if (origBytes > MAX_NOTE_BYTES) {
        note = truncateUtf8(cleanedFull, MAX_NOTE_BYTES).trim() || undefined;
        truncated = {
          origBytes,
          keptBytes: note ? utf8ByteLength(note) : 0,
          preview: truncateUtf8(cleanedFull, 80),
        };
      } else {
        note = cleanedFull;
      }
    }
  }
  for (let i = 1; i < res.note.length; i++) {
    const n = res.note[i];
    if (isRecord(n) && typeof n.text === "string" && n.text.trim()) {
      extraNotes.push(n.text.trim());
    }
  }
  return { note, truncated, extraNotes };
}

/**
 * Returns 0 if `bundle` does not look like a pediatric growth-chart Bundle,
 * or 1..100 match confidence without relying solely on `meta.profile`.
 */
export function canProject(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok || !scope.primaryPatient) return 0;

  const birthDate = extractIsoDate(scope.primaryPatient.resource.birthDate, 1900, 2099);
  if (!birthDate) return 0;

  let directCount = 0;
  let pediatricSpecificSignals = 0;
  let otherClinical = 0;
  let hasIpsComp = false;
  const distinctDates = new Set<string>();

  for (const e of refMap.entries) {
    if (e.resourceType === "Composition" && hasCoding(e.resource.type, ["60591-5"])) {
      hasIpsComp = true;
      continue;
    }
    if (
      e.resourceType === "Patient" ||
      e.resourceType === "Practitioner" ||
      e.resourceType === "Organization"
    ) {
      continue;
    }
    if (e.resourceType !== "Observation") {
      otherClinical++;
      continue;
    }

    const res = e.resource;
    const { kind } = classifyObservation(res);
    if (kind === "other") {
      otherClinical++;
      continue;
    }
    if (kind === "percentile") {
      pediatricSpecificSignals++;
      continue;
    }
    if (kind === "gestational-age") {
      if (
        res.status === "final" &&
        isResourceSubjectValid(res, refMap, scope) &&
        convertGestationalAge(res.valueQuantity, false).value !== undefined
      ) {
        pediatricSpecificSignals++;
      }
      continue;
    }
    if (kind === "mid-parental-height") {
      if (
        res.status === "final" &&
        isResourceSubjectValid(res, refMap, scope) &&
        convertLengthToMm(res.valueQuantity, "Mid-parental height", MIN_MPH_MM, MAX_MPH_MM, false).mm !== undefined
      ) {
        pediatricSpecificSignals++;
      }
      continue;
    }
    if (kind === "bmi") {
      continue;
    }

    // Direct per-visit anthropometric observations
    if (res.status !== "final" || !isResourceSubjectValid(res, refMap, scope)) continue;
    const dateInfo = extractObsCalendarDate(res, false);
    if (!dateInfo.date) continue;
    const age = diffDays(birthDate, dateInfo.date);
    if (age === undefined || age < 0 || age > MAX_AGE_DAYS) continue;

    let validVal = false;
    if (kind === "height-standing" || kind === "height-recumbent") {
      validVal = convertLengthToMm(res.valueQuantity, "Height", MIN_HEIGHT_MM, MAX_HEIGHT_MM, false).mm !== undefined;
      if (validVal && kind === "height-recumbent") pediatricSpecificSignals++;
    } else if (kind === "weight") {
      validVal = convertWeightToDag(res.valueQuantity, "Weight", false).dag !== undefined;
    } else if (kind === "head-circ") {
      validVal = convertLengthToMm(res.valueQuantity, "Head circumference", MIN_HC_MM, MAX_HC_MM, false).mm !== undefined;
      if (validVal) pediatricSpecificSignals++;
    } else if (kind === "bone-age") {
      validVal = convertBoneAgeToMonths(res.valueQuantity, false).months !== undefined;
      if (validVal) pediatricSpecificSignals++;
    }

    if (validVal) {
      directCount++;
      distinctDates.add(dateInfo.date);
    }
  }

  if (directCount === 0) return 0;
  if (hasIpsComp) return 15;
  if (declaresClosedGrowthChartProfile(bundle) && otherClinical === 0) return 100;
  if (pediatricSpecificSignals > 0 || distinctDates.size >= 2) {
    return otherClinical === 0 ? 95 : 80;
  }
  return otherClinical === 0 ? 88 : 70;
}

const STRICT_BUNDLE_KEYS = new Set(["resourceType", "id", "meta", "type", "entry"]);
const STRICT_PATIENT_KEYS = new Set(["resourceType", "id", "meta", "name", "gender", "birthDate"]);
const STRICT_PRACTITIONER_KEYS = new Set(["resourceType", "id", "meta", "name"]);
const STRICT_ORGANIZATION_KEYS = new Set(["resourceType", "id", "meta", "name"]);
const STRICT_GA_KEYS = new Set([
  "resourceType",
  "id",
  "meta",
  "status",
  "category",
  "code",
  "subject",
  "effectiveDateTime",
  "valueQuantity",
]);
const STRICT_MPH_KEYS = new Set([
  "resourceType",
  "id",
  "meta",
  "status",
  "category",
  "code",
  "subject",
  "valueQuantity",
]);
const STRICT_VISIT_OBS_KEYS = new Set([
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
]);
const STRICT_BMI_KEYS = new Set([
  "resourceType",
  "id",
  "meta",
  "status",
  "category",
  "code",
  "subject",
  "effectiveDateTime",
  "valueQuantity",
  "derivedFrom",
]);

function checkStrictClosedProfile(
  bundle: FhirResource,
  refMap: BundleRefMap,
  practEntryIdx: number | undefined,
  orgEntryIdx: number | undefined,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (bundle.type !== "collection") {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "type",
      reason: `Bundle.type is "${String(bundle.type ?? "missing")}" (expected "collection" in closed SHC2 growth-chart profile)`,
    });
  }
  for (const k of Object.keys(bundle)) {
    if (!STRICT_BUNDLE_KEYS.has(k)) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: k,
        reason: `Unsupported Bundle.${k} field in closed SHC2 growth-chart profile`,
      });
    }
  }
  if (isRecord(bundle.meta)) {
    for (const mk of Object.keys(bundle.meta)) {
      if (mk !== "profile") {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: `meta.${mk}`,
          reason: `Unsupported Bundle.meta.${mk} field in closed SHC2 growth-chart profile`,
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
          reason: `Unsupported Bundle.entry.${ek} field in closed SHC2 growth-chart profile`,
        });
      }
    }
    if (typeof ent.fullUrl !== "string" || !ent.fullUrl.trim()) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: "Bundle.entry.fullUrl is required in closed SHC2 growth-chart profile",
      });
    } else if (seenFullUrls.has(ent.fullUrl)) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: `Duplicate Bundle.entry.fullUrl "${ent.fullUrl}" in closed SHC2 growth-chart profile`,
      });
    } else {
      seenFullUrls.add(ent.fullUrl);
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
          reason: `Unresolved reference "${node.reference}" in closed SHC2 growth-chart profile`,
        });
      }
      for (const rk of Object.keys(node)) {
        if (rk !== "reference") {
          clinicalUnmapped.push({
            entryIndex,
            resourceType,
            path: path ? `${path}.${rk}` : rk,
            reason: `Unsupported Reference.${rk} field in closed SHC2 growth-chart profile`,
          });
        }
      }
    }

    for (const [k, v] of Object.entries(node)) {
      const childPath = path ? `${path}.${k}` : k;
      if (k === "modifierExtension" || k === "extension" || k.startsWith("_")) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `Forbidden ${k} at ${resourceType}.${childPath} in closed SHC2 growth-chart profile`,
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
        reason: "Contained resources are forbidden in closed SHC2 growth-chart profile",
      });
    }

    let allowedKeys: ReadonlySet<string> | undefined;
    let isDerivedBmi = false;
    let isDirectVisitObs = false;
    let expectedCategory: string | undefined;

    if (e.resourceType === "Patient") {
      allowedKeys = STRICT_PATIENT_KEYS;
      if (Array.isArray(res.name)) {
        if (res.name.length !== 1) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Patient",
            path: "name",
            reason: "Patient.name must have exactly 1 entry when present in closed growth-chart profile",
          });
        } else if (isRecord(res.name[0])) {
          for (const nk of Object.keys(res.name[0])) {
            if (nk !== "family" && nk !== "given") {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "Patient",
                path: `name[0].${nk}`,
                reason: `Unsupported Patient.name.${nk} in closed SHC2 growth-chart profile`,
              });
            }
          }
        }
      }
    } else if (e.resourceType === "Practitioner") {
      allowedKeys = STRICT_PRACTITIONER_KEYS;
      if (!Array.isArray(res.name) || res.name.length !== 1 || !isRecord(res.name[0])) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Practitioner",
          path: "name",
          reason: "Practitioner.name must have exactly 1 entry carrying text in closed growth-chart profile",
        });
      } else {
        for (const nk of Object.keys(res.name[0])) {
          if (nk !== "text") {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Practitioner",
              path: `name[0].${nk}`,
              reason: `Unsupported Practitioner.name.${nk} in closed SHC2 growth-chart profile`,
            });
          }
        }
      }
    } else if (e.resourceType === "Organization") {
      allowedKeys = STRICT_ORGANIZATION_KEYS;
    } else if (e.resourceType === "Observation") {
      const { kind, standalone8306 } = classifyObservation(res);
      if (kind === "gestational-age") {
        allowedKeys = STRICT_GA_KEYS;
        expectedCategory = "exam";
        if (!hasCoding(res.code, ["76516-4"], LOINC_SYSTEM)) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "code",
            reason: "Gestational age Observation must carry LOINC 76516-4 in closed SHC2 growth-chart profile",
          });
        }
      } else if (kind === "mid-parental-height") {
        allowedKeys = STRICT_MPH_KEYS;
        expectedCategory = "exam";
      } else if (kind === "height-standing" || kind === "height-recumbent") {
        allowedKeys = STRICT_VISIT_OBS_KEYS;
        expectedCategory = "vital-signs";
        isDirectVisitObs = true;
        if (standalone8306 || !hasCoding(res.code, ["8302-2"], LOINC_SYSTEM)) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "code",
            reason: "Height Observation must carry LOINC 8302-2 (recumbent length requires dual [8302-2, 8306-3]) in closed growth-chart profile",
          });
        }
      } else if (kind === "weight") {
        allowedKeys = STRICT_VISIT_OBS_KEYS;
        expectedCategory = "vital-signs";
        isDirectVisitObs = true;
        if (!hasCoding(res.code, ["29463-7"], LOINC_SYSTEM)) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "code",
            reason: "Weight Observation must carry LOINC 29463-7 in closed SHC2 growth-chart profile",
          });
        }
      } else if (kind === "head-circ") {
        allowedKeys = STRICT_VISIT_OBS_KEYS;
        expectedCategory = "vital-signs";
        isDirectVisitObs = true;
        if (!hasCoding(res.code, ["9843-4"], LOINC_SYSTEM)) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "code",
            reason: "Head circumference Observation must carry LOINC 9843-4 in closed SHC2 growth-chart profile",
          });
        }
      } else if (kind === "bone-age") {
        allowedKeys = STRICT_VISIT_OBS_KEYS;
        expectedCategory = "imaging";
        isDirectVisitObs = true;
        if (!hasCoding(res.code, ["85151-9"], LOINC_SYSTEM)) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "code",
            reason: "Bone age Observation must carry LOINC 85151-9 in closed SHC2 growth-chart profile",
          });
        }
      } else if (kind === "bmi") {
        allowedKeys = STRICT_BMI_KEYS;
        expectedCategory = "vital-signs";
        isDerivedBmi = true;
        const codings = isRecord(res.code) && Array.isArray(res.code.coding) ? res.code.coding : [];
        if (codings.length !== 1 || !hasCoding(res.code, ["39156-5"], LOINC_SYSTEM)) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "code",
            reason: "BMI Observation must carry only LOINC 39156-5 in closed SHC2 growth-chart profile",
          });
        }
        const tags = isRecord(res.meta) && Array.isArray(res.meta.tag) ? res.meta.tag : [];
        if (tags.length !== 1) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "meta.tag",
            reason: "BMI Observation must carry exactly one meta.tag (codec-provenance#codec-derived) in closed SHC2 growth-chart profile",
          });
        }
      }

      if (expectedCategory) {
        if (
          !Array.isArray(res.category) ||
          res.category.length !== 1 ||
          !hasCoding(res.category[0], [expectedCategory], OBS_CAT_SYSTEM)
        ) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "category",
            reason: `Observation.category must be a single coding ${OBS_CAT_SYSTEM}#${expectedCategory} in closed growth-chart profile`,
          });
        }
      }

      if (isDirectVisitObs) {
        const expectedPerfCount = (practEntryIdx !== undefined ? 1 : 0) + (orgEntryIdx !== undefined ? 1 : 0);
        const perfs = Array.isArray(res.performer) ? res.performer : [];
        if (expectedPerfCount === 0 && perfs.length > 0) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "performer",
            reason: "Observation.performer is not permitted when Bundle has no Practitioner/Organization",
          });
        } else if (expectedPerfCount > 0) {
          const resolvedIdxs = new Set<number>();
          for (const p of perfs) {
            const target = refMap.resolve(p, res);
            if (target && target.entryIndex >= 0) resolvedIdxs.add(target.entryIndex);
          }
          const matchesPract = practEntryIdx === undefined || resolvedIdxs.has(practEntryIdx);
          const matchesOrg = orgEntryIdx === undefined || resolvedIdxs.has(orgEntryIdx);
          if (perfs.length !== expectedPerfCount || !matchesPract || !matchesOrg) {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "performer",
              reason: "Observation.performer must reference the Bundle Practitioner and/or Organization exactly once in closed growth-chart profile",
            });
          }
        }
      }
    }

    if (allowedKeys) {
      for (const k of Object.keys(res)) {
        if (!allowedKeys.has(k) && k !== "contained") {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: k,
            reason: `Unsupported field ${e.resourceType}.${k} in closed SHC2 growth-chart profile`,
          });
        }
      }
    }

    if (isRecord(res.meta)) {
      for (const mk of Object.keys(res.meta)) {
        if (mk !== "profile" && !(isDerivedBmi && mk === "tag")) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: `meta.${mk}`,
            reason: `Unsupported meta.${mk} field in closed SHC2 growth-chart profile`,
          });
        }
      }
    }

    walkNode(res, e.entryIndex, e.resourceType, "");
  }
}

interface VisitBucket {
  date: string;
  ageDays: number;
  height?: { entryIndex: number; resource: FhirResource; mm: number; recumbent: boolean; note?: string };
  weight?: { entryIndex: number; resource: FhirResource; dag: number; note?: string };
  hc?: { entryIndex: number; resource: FhirResource; mm: number; note?: string };
  boneAge?: { entryIndex: number; resource: FhirResource; months: number; note?: string };
}

interface ProvenanceTag {
  system: string;
  code: string;
  display?: string;
}

interface PendingBmiObs {
  entry: IndexedBundleEntry;
  date: string;
  ageDays: number;
  bmiTenths: number;
  rounded: boolean;
  hadTimeOfDay: boolean;
  tag?: ProvenanceTag;
}

interface KeptBmi {
  entryIndex: number;
  bmiTenths: number;
  tag: ProvenanceTag;
}

/** Returns the input's `codec-provenance#codec-derived` tag (system, code, display), if present. */
function extractCodecDerivedTag(res: FhirResource): ProvenanceTag | undefined {
  if (!isRecord(res.meta) || !Array.isArray(res.meta.tag)) return undefined;
  const t = res.meta.tag.find(
    (x) => isRecord(x) && x.system === CODEC_PROVENANCE_SYSTEM && x.code === "codec-derived",
  );
  if (!isRecord(t)) return undefined;
  const display = sanitizeText(t.display, { maxBytes: 256, stripControlChars: true });
  return { system: CODEC_PROVENANCE_SYSTEM, code: "codec-derived", ...(display ? { display } : {}) };
}

/**
 * Projects a FHIR R4 Bundle (closed `shc2-growth-chart-bundle` or upstream US Core / FHIR R4 pediatric
 * anthropometry Bundle) into closed `Shc2GrowthChartCardContents` that fit the growth-chart profiles.
 * Derived BMI Observations in the input are carried when they fit the closed BMI profile; nothing is computed here.
 */
export function fromBundle(
  bundle: unknown,
  opts?: GrowthChartFromBundleOptions,
): FromBundleResult<Shc2GrowthChartCardContents> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  const strict = opts?.strict === true || (opts?.strict !== false && declaresClosedGrowthChartProfile(bundle));
  const refMap = buildBundleRefMap(bundle);
  const scope = validateSinglePatientScope(refMap);
  if (!scope.ok) {
    throw new Error(scope.reason);
  }

  const patEntry = scope.primaryPatient;
  if (!patEntry) {
    throw new Error("Bundle is missing a Patient resource (growth-chart requires Patient.birthDate and gender)");
  }

  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const mappedEntries = new Set<number>();
  const skippedEntries = new Set<number>();

  // 1. Patient (required 1..1 with birthDate and gender)
  const pRes = patEntry.resource;
  mappedEntries.add(patEntry.entryIndex);
  checkResourceNarrative(pRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
  recordStructuralMeta(pRes, patEntry.entryIndex, structuralIgnored);
  checkPatientSafetyFields(pRes, patEntry.entryIndex, "growth-chart", clinicalUnmapped);

  const birthDate = extractIsoDate(pRes.birthDate, 1900, 2099);
  if (!birthDate) {
    throw new Error("Patient.birthDate is missing or invalid (growth-chart requires YYYY-MM-DD in 1900..2099)");
  }
  if (strict && typeof pRes.birthDate === "string" && !ISO_DATE_ONLY_RE.test(pRes.birthDate.trim())) {
    clinicalUnmapped.push({
      entryIndex: patEntry.entryIndex,
      resourceType: "Patient",
      path: "birthDate",
      reason: "Patient.birthDate must be exact YYYY-MM-DD in closed growth-chart profile",
    });
  }

  let gender: AdministrativeGender;
  if (typeof pRes.gender === "string" && VALID_GENDERS.has(pRes.gender as AdministrativeGender)) {
    gender = pRes.gender as AdministrativeGender;
  } else {
    gender = "unknown";
    clinicalUnmapped.push({
      entryIndex: patEntry.entryIndex,
      resourceType: "Patient",
      path: "gender",
      reason: `Patient.gender is ${typeof pRes.gender === "string" ? `"${pRes.gender}"` : "missing"} (growth-chart requires administrative gender; defaulted to "unknown")`,
    });
  }

  const hn = extractHumanName(pRes.name, { maxNameBytes: MAX_NAME_BYTES, maxGiven: 4, stripControlChars: true });
  const patName: Shc2GrowthChartPatientName | undefined =
    hn.family || (hn.given && hn.given.length > 0)
      ? {
          ...(hn.family ? { family: hn.family } : {}),
          ...(hn.given && hn.given.length > 0 ? { given: hn.given } : {}),
        }
      : undefined;

  // Honest accounting for unmapped clinical/identifying Patient fields in non-strict mode
  if (!strict) {
    if (Array.isArray(pRes.name) && pRes.name.length > 1) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "name",
        reason: `Patient has ${pRes.name.length} names; growth-chart carries primary name only`,
      });
    }
    if (Array.isArray(pRes.identifier) && pRes.identifier.length > 0) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "identifier",
        reason: "Patient.identifier not carried by growth-chart compact model",
      });
    }
    if (pRes.multipleBirthBoolean !== undefined || pRes.multipleBirthInteger !== undefined) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: pRes.multipleBirthBoolean !== undefined ? "multipleBirthBoolean" : "multipleBirthInteger",
        reason: "Patient.multipleBirth[x] not carried by growth-chart compact model",
      });
    }
    if (Array.isArray(pRes.telecom) && pRes.telecom.length > 0) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "telecom",
        reason: "Patient.telecom not carried by growth-chart compact model",
      });
    }
    if (Array.isArray(pRes.address) && pRes.address.length > 0) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "address",
        reason: "Patient.address not carried by growth-chart compact model",
      });
    }
    if (Array.isArray(pRes.extension)) {
      const nonStructuralExts = pRes.extension.filter(
        (ext) => isRecord(ext) && ext.url !== NARRATIVE_LINK_EXT_URL,
      );
      if (nonStructuralExts.length > 0) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "extension",
          reason: `${nonStructuralExts.length} Patient extension(s) not carried by growth-chart compact model`,
          summary: nonStructuralExts
            .map((ext) => (isRecord(ext) && typeof ext.url === "string" ? ext.url.split("/").pop() : "ext"))
            .join(", "),
        });
      }
    }
  }

  // 2. Scan Observations
  let gestationalAge: { entry: IndexedBundleEntry; value: number; unit: "wk" | "d" } | undefined;
  let midParentalHeight: { entry: IndexedBundleEntry; mm: number } | undefined;
  const visitsByDate = new Map<string, VisitBucket>();
  const pendingBmis: PendingBmiObs[] = [];

  const getOrCreateVisit = (date: string, ageDays: number): VisitBucket => {
    let bucket = visitsByDate.get(date);
    if (!bucket) {
      bucket = { date, ageDays };
      visitsByDate.set(date, bucket);
    }
    return bucket;
  };

  const auditMappedObsExtras = (
    res: FhirResource,
    entryIndex: number,
    allowNote: boolean,
    noteInfo?: ReturnType<typeof extractNote>,
  ) => {
    checkResourceNarrative(res, entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, entryIndex, structuralIgnored);

    if (strict) return;

    if (!allowNote && Array.isArray(res.note) && res.note.length > 0) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "note",
        reason: "Observation.note is not permitted on this growth-chart observation type",
        summary: summarizeResource(res),
      });
    }
    if (allowNote && noteInfo) {
      if (noteInfo.truncated) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType: "Observation",
          path: "note",
          reason: `Observation.note exceeded growth-chart maxLength (${MAX_NOTE_BYTES} UTF-8 bytes) and was truncated`,
          summary: `${noteInfo.truncated.preview}… (${noteInfo.truncated.origBytes} B -> ${noteInfo.truncated.keptBytes} B)`,
        });
      }
      if (noteInfo.extraNotes.length > 0) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType: "Observation",
          path: "note",
          reason: `Observation had ${1 + noteInfo.extraNotes.length} notes; growth-chart carries first note only`,
          summary: truncateUtf8(noteInfo.extraNotes.join("; "), 140),
        });
      }
    }
    if (Array.isArray(res.interpretation) && res.interpretation.length > 0) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "interpretation",
        reason: "Observation.interpretation not carried by growth-chart compact model",
        summary: codeableConceptLabel(res.interpretation[0]),
      });
    }
    if (isRecord(res.method)) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "method",
        reason: "Observation.method not carried by growth-chart compact model",
        summary: codeableConceptLabel(res.method),
      });
    }
    if (isRecord(res.bodySite)) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "bodySite",
        reason: "Observation.bodySite not carried by growth-chart compact model",
        summary: codeableConceptLabel(res.bodySite),
      });
    }
    if (isRecord(res.device)) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "device",
        reason: "Observation.device not carried by growth-chart compact model",
      });
    }
    if (Array.isArray(res.referenceRange) && res.referenceRange.length > 0) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "referenceRange",
        reason: "Observation.referenceRange not carried by growth-chart compact model",
      });
    }
    if (Array.isArray(res.component) && res.component.length > 0) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "component",
        reason: `${res.component.length} Observation.component item(s) not carried by growth-chart compact model`,
      });
    }
    if (res.encounter !== undefined) {
      structuralIgnored.push({
        entryIndex,
        resourceType: "Observation",
        path: "encounter",
        reason: "Observation.encounter context ignored (not carried by growth-chart compact model)",
      });
    }
    if (Array.isArray(res.extension)) {
      const nonStructural = res.extension.filter((ext) => isRecord(ext) && ext.url !== NARRATIVE_LINK_EXT_URL);
      if (nonStructural.length > 0) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType: "Observation",
          path: "extension",
          reason: `${nonStructural.length} Observation extension(s) not carried by growth-chart compact model`,
        });
      }
    }
    if (Array.isArray(res.modifierExtension) && res.modifierExtension.length > 0) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType: "Observation",
        path: "modifierExtension",
        reason: "Observation.modifierExtension not carried by growth-chart compact model",
      });
    }
  };

  for (const e of refMap.entries) {
    if (e.resourceType !== "Observation") continue;
    const res = e.resource;
    const { kind } = classifyObservation(res);

    if (kind === "other") continue;

    if (kind === "percentile") {
      skippedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        reason: "Pediatric percentile Observation not carried by the closed growth-chart profile (the viewer computes WHO/CDC percentiles from raw measurements)",
        summary: summarizeResource(res),
      });
      continue;
    }

    const subjectOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statusOk = checkExactStatus(res, e.entryIndex, "status", "final", "growth-chart", clinicalUnmapped);
    if (!subjectOk || !statusOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }

    if (kind === "gestational-age") {
      const ga = convertGestationalAge(res.valueQuantity, strict);
      if (ga.value === undefined || !ga.unit) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `${ga.error ?? "Invalid gestational age value"}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (res.effectiveDateTime !== undefined) {
        const dInfo = extractObsCalendarDate(res, strict);
        if (strict && (!dInfo.date || dInfo.date !== birthDate)) {
          skippedEntries.add(e.entryIndex);
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "effectiveDateTime",
            reason: dInfo.error ?? `Gestational age effectiveDateTime must equal Patient.birthDate (${birthDate})`,
            summary: summarizeResource(res),
          });
          continue;
        }
        if (!strict && dInfo.date && dInfo.date !== birthDate) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Observation",
            path: "effectiveDateTime",
            reason: `Gestational age effectiveDateTime (${dInfo.date}) differed from Patient.birthDate (${birthDate}); normalized to birthDate`,
          });
        }
      } else if (strict) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "effectiveDateTime",
          reason: "Gestational age effectiveDateTime is required in closed growth-chart profile",
        });
        continue;
      }
      if (gestationalAge) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Duplicate gestational age Observation excluded (growth-chart carries at most one)",
          summary: summarizeResource(res),
        });
        continue;
      }
      gestationalAge = { entry: e, value: ga.value, unit: ga.unit };
      mappedEntries.add(e.entryIndex);
      auditMappedObsExtras(res, e.entryIndex, false);
      continue;
    }

    if (kind === "mid-parental-height") {
      const mph = convertLengthToMm(res.valueQuantity, "Mid-parental height", MIN_MPH_MM, MAX_MPH_MM, strict);
      if (mph.mm === undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `${mph.error ?? "Invalid mid-parental height"}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (midParentalHeight) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: "Duplicate mid-parental height Observation excluded (growth-chart carries at most one)",
          summary: summarizeResource(res),
        });
        continue;
      }
      midParentalHeight = { entry: e, mm: mph.mm };
      mappedEntries.add(e.entryIndex);
      if (mph.convertedUnit) {
        structuralIgnored.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `Mid-parental height converted (${mph.convertedUnit})`,
        });
      }
      auditMappedObsExtras(res, e.entryIndex, false);
      continue;
    }

    // Per-visit Observations (height, weight, hc, bone-age, bmi)
    const dateInfo = extractObsCalendarDate(res, strict);
    if (!dateInfo.date) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: dateInfo.path,
        reason: `${dateInfo.error ?? "Missing valid calendar date"}; excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const ageDays = diffDays(birthDate, dateInfo.date);
    if (ageDays === undefined || ageDays < 0 || ageDays > MAX_AGE_DAYS) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: dateInfo.path,
        reason: `Observation date ${dateInfo.date} is outside pediatric growth-chart range (0..${MAX_AGE_DAYS} days / ~21 yr after birthDate ${birthDate}); excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }

    if (kind === "bmi") {
      const checked = validateQuantity(res.valueQuantity, {
        label: "BMI",
        allowedUnits: BMI_UNITS,
      });
      if (!checked.ok || (strict && isRecord(res.valueQuantity) && (res.valueQuantity.system !== UCUM_SYSTEM || res.valueQuantity.unit !== "kg/m2" || res.valueQuantity.code !== "kg/m2" || !fitsExactScale(checked.value, 1)))) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: !checked.ok
            ? `${checked.reason}; excluded`
            : "BMI valueQuantity must be UCUM kg/m2 with at most 1 decimal place in closed growth-chart profile",
          summary: summarizeResource(res),
        });
        continue;
      }
      const tag = extractCodecDerivedTag(res);
      pendingBmis.push({
        entry: e,
        date: dateInfo.date,
        ageDays,
        bmiTenths: Math.round(checked.value * 10),
        rounded: !fitsExactScale(checked.value, 1),
        hadTimeOfDay: dateInfo.hadTimeOfDay,
        ...(tag ? { tag } : {}),
      });
      continue;
    }

    if (dateInfo.hadTimeOfDay && !strict) {
      structuralIgnored.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: dateInfo.path,
        reason: `Timestamp normalized to calendar date ${dateInfo.date} (growth-chart encodes calendar dates)`,
      });
    }

    const noteInfo = extractNote(res);
    const bucket = getOrCreateVisit(dateInfo.date, ageDays);

    if (kind === "height-standing" || kind === "height-recumbent") {
      const h = convertLengthToMm(res.valueQuantity, "Height", MIN_HEIGHT_MM, MAX_HEIGHT_MM, strict);
      if (h.mm === undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `${h.error ?? "Invalid height value"}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (bucket.height) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Duplicate height Observation on ${dateInfo.date} excluded (growth-chart allows at most one height per calendar date)`,
          summary: summarizeResource(res),
        });
        continue;
      }
      bucket.height = {
        entryIndex: e.entryIndex,
        resource: res,
        mm: h.mm,
        recumbent: kind === "height-recumbent",
        note: noteInfo.note,
      };
      if (h.convertedUnit) {
        structuralIgnored.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `Height unit converted (${h.convertedUnit})`,
        });
      } else if (h.precisionRounded) {
        structuralIgnored.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `Height rounded to 0.1 cm precision (${roundToScale(h.mm, 1)} cm)`,
        });
      }
      auditMappedObsExtras(res, e.entryIndex, true, noteInfo);
    } else if (kind === "weight") {
      const w = convertWeightToDag(res.valueQuantity, "Weight", strict);
      if (w.dag === undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `${w.error ?? "Invalid weight value"}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (bucket.weight) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Duplicate weight Observation on ${dateInfo.date} excluded (growth-chart allows at most one weight per calendar date)`,
          summary: summarizeResource(res),
        });
        continue;
      }
      bucket.weight = {
        entryIndex: e.entryIndex,
        resource: res,
        dag: w.dag,
        note: noteInfo.note,
      };
      if (w.convertedUnit) {
        structuralIgnored.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `Weight unit converted (${w.convertedUnit})`,
        });
      } else if (w.precisionRounded) {
        structuralIgnored.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `Weight rounded to 0.01 kg precision (${roundToScale(w.dag, 2)} kg)`,
        });
      }
      auditMappedObsExtras(res, e.entryIndex, true, noteInfo);
    } else if (kind === "head-circ") {
      const hc = convertLengthToMm(res.valueQuantity, "Head circumference", MIN_HC_MM, MAX_HC_MM, strict);
      if (hc.mm === undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `${hc.error ?? "Invalid head circumference value"}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (bucket.hc) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Duplicate head circumference Observation on ${dateInfo.date} excluded (growth-chart allows at most one per calendar date)`,
          summary: summarizeResource(res),
        });
        continue;
      }
      bucket.hc = {
        entryIndex: e.entryIndex,
        resource: res,
        mm: hc.mm,
        note: noteInfo.note,
      };
      if (hc.convertedUnit) {
        structuralIgnored.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `Head circumference unit converted (${hc.convertedUnit})`,
        });
      } else if (hc.precisionRounded) {
        structuralIgnored.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `Head circumference rounded to 0.1 cm precision (${roundToScale(hc.mm, 1)} cm)`,
        });
      }
      auditMappedObsExtras(res, e.entryIndex, true, noteInfo);
    } else if (kind === "bone-age") {
      const ba = convertBoneAgeToMonths(res.valueQuantity, strict);
      if (ba.months === undefined) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `${ba.error ?? "Invalid bone age value"}; excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
      if (bucket.boneAge) {
        skippedEntries.add(e.entryIndex);
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          reason: `Duplicate bone age Observation on ${dateInfo.date} excluded (growth-chart allows at most one per calendar date)`,
          summary: summarizeResource(res),
        });
        continue;
      }
      bucket.boneAge = {
        entryIndex: e.entryIndex,
        resource: res,
        months: ba.months,
        note: noteInfo.note,
      };
      if (ba.convertedUnit) {
        structuralIgnored.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `Bone age unit converted (${ba.convertedUnit})`,
        });
      } else if (ba.precisionRounded) {
        structuralIgnored.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "valueQuantity",
          reason: `Bone age rounded to whole months (${ba.months} mo)`,
        });
      }
      auditMappedObsExtras(res, e.entryIndex, true, noteInfo);
    }
  }

  // 3. Sort visits chronologically and cap to MAX_VISITS (keep most recent 128)
  const allVisits = [...visitsByDate.values()].filter(
    (v) => v.height || v.weight || v.hc || v.boneAge,
  );
  allVisits.sort((a, b) => a.ageDays - b.ageDays);

  let keptVisits = allVisits;
  if (allVisits.length > MAX_VISITS) {
    const trimmed = allVisits.slice(0, allVisits.length - MAX_VISITS);
    for (const tv of trimmed) {
      for (const obs of [tv.height, tv.weight, tv.hc, tv.boneAge]) {
        if (!obs) continue;
        skippedEntries.add(obs.entryIndex);
        clinicalUnmapped.push({
          entryIndex: obs.entryIndex,
          resourceType: "Observation",
          reason: `Oldest visit (${tv.date}) trimmed to satisfy growth-chart maximum of ${MAX_VISITS} distinct visit dates`,
          summary: summarizeResource(obs.resource),
        });
      }
    }
    keptVisits = allVisits.slice(allVisits.length - MAX_VISITS);
  }

  if (keptVisits.length === 0) {
    if (strict && clinicalUnmapped.length > 0) {
      const preview = clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      throw new FromBundleStrictError(
        `Strict SHC2 growth-chart projection refused (${clinicalUnmapped.length} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${preview}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
    throw new Error("Bundle contains no valid finalized pediatric anthropometric visit Observations for growth-chart");
  }

  const keptVisitsByDate = new Map<string, VisitBucket>();
  const referencedPractEntries = new Set<number>();
  const referencedOrgEntries = new Set<number>();
  const distinctPerfKeys = new Set<string>();

  for (const v of keptVisits) {
    keptVisitsByDate.set(v.date, v);
    for (const obs of [v.height, v.weight, v.hc, v.boneAge]) {
      if (!obs) continue;
      mappedEntries.add(obs.entryIndex);
      if (Array.isArray(obs.resource.performer)) {
        for (const p of obs.resource.performer) {
          const target = refMap.resolve(p, obs.resource);
          if (target && target.entryIndex >= 0) {
            if (target.resourceType === "Practitioner") {
              referencedPractEntries.add(target.entryIndex);
              distinctPerfKeys.add(`Practitioner:${target.entryIndex}`);
            } else if (target.resourceType === "Organization") {
              referencedOrgEntries.add(target.entryIndex);
              distinctPerfKeys.add(`Organization:${target.entryIndex}`);
            } else {
              distinctPerfKeys.add(`Other:${target.resourceType}:${target.entryIndex}`);
            }
          } else if (isRecord(p) && typeof p.reference === "string" && p.reference.trim()) {
            distinctPerfKeys.add(`ref:${p.reference.trim()}`);
          }
        }
      }
    }
  }

  // 4. Carry derived BMI Observations that fit the closed BMI profile (codec-derived tag, age >= 24 months,
  //    derivedFrom exactly that visit's kept height and weight). The value is carried as given (rounded to
  //    0.1 kg/m2 if finer); nothing is recomputed. Anything else is reported as unmapped.
  const keptBmiByDate = new Map<string, KeptBmi>();
  for (const bmi of pendingBmis) {
    const e = bmi.entry;
    const res = e.resource;
    const visit = keptVisitsByDate.get(bmi.date);

    let why: string | undefined;
    if (!bmi.tag) {
      why =
        "BMI Observation without the codec-derived meta.tag does not fit the closed growth-chart BMI profile (which holds only derived BMI linked to height and weight); not carried";
    } else if (bmi.ageDays < AGE_24_MONTHS_DAYS) {
      why = `Derived BMI Observation at age ${bmi.ageDays} days is below the closed growth-chart BMI profile minimum of 730 days (24 months); not carried`;
    } else if (!visit || !visit.height || !visit.weight) {
      why = `Derived BMI Observation on ${bmi.date} has no carried same-visit height and weight Observations to derive from; not carried`;
    } else if (keptBmiByDate.has(bmi.date)) {
      why = `Duplicate derived BMI Observation on ${bmi.date}; not carried`;
    } else {
      const df = Array.isArray(res.derivedFrom) ? res.derivedFrom : [];
      const targets = df.map((ref) => refMap.resolve(ref, res)?.entryIndex);
      const hIdx = visit.height.entryIndex;
      const wIdx = visit.weight.entryIndex;
      if (df.length !== 2 || !targets.includes(hIdx) || !targets.includes(wIdx)) {
        why =
          "Derived BMI Observation.derivedFrom must reference exactly that visit's height and weight Observations; not carried";
      }
    }

    if (why) {
      skippedEntries.add(e.entryIndex);
      checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        reason: why,
        summary: summarizeResource(res),
      });
      continue;
    }

    mappedEntries.add(e.entryIndex);
    keptBmiByDate.set(bmi.date, { entryIndex: e.entryIndex, bmiTenths: bmi.bmiTenths, tag: bmi.tag! });
    auditMappedObsExtras(res, e.entryIndex, false);
    if (bmi.rounded) {
      structuralIgnored.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "valueQuantity",
        reason: `BMI rounded to 0.1 kg/m2 precision (${roundToScale(bmi.bmiTenths, 1)} kg/m2)`,
      });
    }
    if (bmi.hadTimeOfDay && !strict) {
      structuralIgnored.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: `Timestamp normalized to calendar date ${bmi.date} (growth-chart encodes calendar dates)`,
      });
    }
    if (!strict && Array.isArray(res.performer) && res.performer.length > 0) {
      structuralIgnored.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "performer",
        reason: "Derived BMI performer dropped (closed BMI profile has no performer; the visit's height and weight carry it)",
      });
    }
  }

  // 5. Optional Practitioner (0..1) and Organization (0..1)
  const practEntries = refMap.entries.filter((e) => e.resourceType === "Practitioner");
  const orgEntries = refMap.entries.filter((e) => e.resourceType === "Organization");

  const chosenPractEntry =
    practEntries.find((e) => referencedPractEntries.has(e.entryIndex)) ?? practEntries[0];
  let practitionerName: string | undefined;
  let chosenPractIdx: number | undefined;
  if (chosenPractEntry) {
    const extracted = extractPractitionerName(chosenPractEntry.resource);
    if (extracted.name) {
      practitionerName = extracted.name;
      chosenPractIdx = chosenPractEntry.entryIndex;
      mappedEntries.add(chosenPractEntry.entryIndex);
      checkResourceNarrative(chosenPractEntry.resource, chosenPractEntry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(chosenPractEntry.resource, chosenPractEntry.entryIndex, structuralIgnored);
      if (extracted.truncated) {
        clinicalUnmapped.push({
          entryIndex: chosenPractEntry.entryIndex,
          resourceType: "Practitioner",
          path: "name",
          reason: `Practitioner name exceeded growth-chart maxLength (${MAX_PROVIDER_BYTES} UTF-8 bytes) and was truncated`,
        });
      }
    }
  }

  const chosenOrgEntry =
    orgEntries.find((e) => referencedOrgEntries.has(e.entryIndex)) ?? orgEntries[0];
  let orgName: string | undefined;
  let chosenOrgIdx: number | undefined;
  if (chosenOrgEntry) {
    const extracted = extractOrganizationName(chosenOrgEntry.resource);
    if (extracted.name) {
      orgName = extracted.name;
      chosenOrgIdx = chosenOrgEntry.entryIndex;
      mappedEntries.add(chosenOrgEntry.entryIndex);
      checkResourceNarrative(chosenOrgEntry.resource, chosenOrgEntry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(chosenOrgEntry.resource, chosenOrgEntry.entryIndex, structuralIgnored);
      if (extracted.truncated) {
        clinicalUnmapped.push({
          entryIndex: chosenOrgEntry.entryIndex,
          resourceType: "Organization",
          path: "name",
          reason: `Organization name exceeded growth-chart maxLength (${MAX_PROVIDER_BYTES} UTF-8 bytes) and was truncated`,
        });
      }
    }
  }

  if (!strict && (referencedPractEntries.size > 1 || referencedOrgEntries.size > 1)) {
    clinicalUnmapped.push({
      resourceType: "Observation",
      path: "performer",
      reason: "Multiple distinct Practitioners or Organizations referenced across visits; growth-chart assigns at most one Practitioner and one Organization card-wide",
    });
  }

  // 6. Sweep remaining unmapped entries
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
      reason: `Resource ${e.resourceType} is not supported by growth-chart compact model`,
      summary: summarizeResource(e.resource),
    });
  }

  // 7. Strict closed-profile audit
  if (strict) {
    checkStrictClosedProfile(bundle, refMap, chosenPractIdx, chosenOrgIdx, clinicalUnmapped);
    if (
      clinicalUnmapped.length > 0 ||
      skippedEntries.size > 0 ||
      mappedEntries.size < sourceEntries
    ) {
      const preview = clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      const reason =
        preview ||
        `${sourceEntries - mappedEntries.size} of ${sourceEntries} Bundle entries could not be mapped`;
      throw new FromBundleStrictError(
        `Strict SHC2 growth-chart projection refused (${clinicalUnmapped.length} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${reason}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
  }

  // 8. Build canonical closed FHIR R4 Shc2GrowthChartBundle
  const entries: Shc2GrowthChartBundleEntry[] = [];
  let nextIdx = 0;

  // resource:0 -> Patient
  const patOut: Shc2GrowthChartPatient = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [SHC2_GROWTH_CHART_PATIENT_PROFILE] },
    ...(patName ? { name: [patName] } : {}),
    gender,
    birthDate,
  };
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: patOut });

  // Optional Practitioner
  let practRef: Shc2GrowthChartReference | undefined;
  if (practitionerName) {
    const idx = nextIdx++;
    const pracOut: Shc2GrowthChartPractitioner = {
      resourceType: "Practitioner",
      id: String(idx),
      meta: { profile: [SHC2_GROWTH_CHART_PRACTITIONER_PROFILE] },
      name: [{ text: practitionerName }],
    };
    entries.push({ fullUrl: `resource:${idx}`, resource: pracOut });
    practRef = { reference: `resource:${idx}` };
  }

  // Optional Organization
  let orgRef: Shc2GrowthChartReference | undefined;
  if (orgName) {
    const idx = nextIdx++;
    const orgOut: Shc2GrowthChartOrganization = {
      resourceType: "Organization",
      id: String(idx),
      meta: { profile: [SHC2_GROWTH_CHART_ORGANIZATION_PROFILE] },
      name: orgName,
    };
    entries.push({ fullUrl: `resource:${idx}`, resource: orgOut });
    orgRef = { reference: `resource:${idx}` };
  }

  const visitPerformers: Shc2GrowthChartReference[] | undefined =
    practRef || orgRef
      ? [...(practRef ? [practRef] : []), ...(orgRef ? [orgRef] : [])]
      : undefined;

  // Optional Gestational Age at Birth
  if (gestationalAge) {
    const gaOut: Shc2GrowthChartObservation = {
      resourceType: "Observation",
      id: "gestational-age",
      meta: { profile: [SHC2_GROWTH_CHART_GA_PROFILE] },
      status: "final",
      category: [{ coding: [{ system: OBS_CAT_SYSTEM, code: "exam", display: "Exam" }] }],
      code: {
        coding: [
          { system: LOINC_SYSTEM, code: "76516-4", display: "Gestational age--at birth" },
          { system: LOINC_SYSTEM, code: "18185-9", display: "Gestational age" },
        ],
      },
      subject: { reference: "resource:0" },
      effectiveDateTime: birthDate,
      valueQuantity: {
        value: gestationalAge.value,
        unit: gestationalAge.unit,
        system: UCUM_SYSTEM,
        code: gestationalAge.unit,
      },
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: gaOut });
  }

  // Optional Mid-Parental Target Height
  if (midParentalHeight) {
    const mphOut: Shc2GrowthChartObservation = {
      resourceType: "Observation",
      id: "mid-parental-height",
      meta: { profile: [SHC2_GROWTH_CHART_MPH_PROFILE] },
      status: "final",
      category: [{ coding: [{ system: OBS_CAT_SYSTEM, code: "exam", display: "Exam" }] }],
      code: {
        coding: [
          {
            system: GROWTH_CS,
            code: "mid-parental-height",
            display: "Mid-parental target height",
          },
        ],
        text: "Mid-parental target height",
      },
      subject: { reference: "resource:0" },
      valueQuantity: {
        value: roundToScale(midParentalHeight.mm, 1),
        unit: "cm",
        system: UCUM_SYSTEM,
        code: "cm",
      },
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: mphOut });
  }

  const vitalSignsCat = [{ coding: [{ system: OBS_CAT_SYSTEM, code: "vital-signs", display: "Vital Signs" }] }];
  const imagingCat = [{ coding: [{ system: OBS_CAT_SYSTEM, code: "imaging", display: "Imaging" }] }];

  // Per-visit Observations in chronological order
  for (let i = 0; i < keptVisits.length; i++) {
    const v = keptVisits[i]!;
    let heightUrl: string | undefined;
    let weightUrl: string | undefined;

    if (v.height) {
      const hOut: Shc2GrowthChartObservation = {
        resourceType: "Observation",
        id: `v-${i}-height`,
        meta: { profile: [SHC2_GROWTH_CHART_HEIGHT_PROFILE] },
        status: "final",
        category: vitalSignsCat,
        code: v.height.recumbent
          ? {
              coding: [
                { system: LOINC_SYSTEM, code: "8302-2", display: "Body height" },
                { system: LOINC_SYSTEM, code: "8306-3", display: "Body height --lying" },
              ],
            }
          : {
              coding: [{ system: LOINC_SYSTEM, code: "8302-2", display: "Body height" }],
            },
        subject: { reference: "resource:0" },
        effectiveDateTime: v.date,
        ...(visitPerformers ? { performer: visitPerformers } : {}),
        valueQuantity: {
          value: roundToScale(v.height.mm, 1),
          unit: "cm",
          system: UCUM_SYSTEM,
          code: "cm",
        },
        ...(v.height.note ? { note: [{ text: v.height.note }] } : {}),
      };
      heightUrl = `resource:${nextIdx++}`;
      entries.push({ fullUrl: heightUrl, resource: hOut });
    }

    if (v.weight) {
      const wOut: Shc2GrowthChartObservation = {
        resourceType: "Observation",
        id: `v-${i}-weight`,
        meta: { profile: [SHC2_GROWTH_CHART_WEIGHT_PROFILE] },
        status: "final",
        category: vitalSignsCat,
        code: {
          coding: [{ system: LOINC_SYSTEM, code: "29463-7", display: "Body weight" }],
        },
        subject: { reference: "resource:0" },
        effectiveDateTime: v.date,
        ...(visitPerformers ? { performer: visitPerformers } : {}),
        valueQuantity: {
          value: roundToScale(v.weight.dag, 2),
          unit: "kg",
          system: UCUM_SYSTEM,
          code: "kg",
        },
        ...(v.weight.note ? { note: [{ text: v.weight.note }] } : {}),
      };
      weightUrl = `resource:${nextIdx++}`;
      entries.push({ fullUrl: weightUrl, resource: wOut });
    }

    const bmi = keptBmiByDate.get(v.date);
    if (bmi && heightUrl && weightUrl) {
      const bmiOut: Shc2GrowthChartObservation = {
        resourceType: "Observation",
        id: `v-${i}-bmi`,
        meta: { profile: [SHC2_GROWTH_CHART_BMI_PROFILE], tag: [bmi.tag] },
        status: "final",
        category: vitalSignsCat,
        code: {
          coding: [{ system: LOINC_SYSTEM, code: "39156-5", display: "Body mass index (BMI) [Ratio]" }],
        },
        subject: { reference: "resource:0" },
        effectiveDateTime: v.date,
        valueQuantity: {
          value: roundToScale(bmi.bmiTenths, 1),
          unit: "kg/m2",
          system: UCUM_SYSTEM,
          code: "kg/m2",
        },
        derivedFrom: [{ reference: heightUrl }, { reference: weightUrl }],
      };
      entries.push({ fullUrl: `resource:${nextIdx++}`, resource: bmiOut });
    }

    if (v.hc) {
      const hcOut: Shc2GrowthChartObservation = {
        resourceType: "Observation",
        id: `v-${i}-head-circ`,
        meta: { profile: [SHC2_GROWTH_CHART_HC_PROFILE] },
        status: "final",
        category: vitalSignsCat,
        code: {
          coding: [
            {
              system: LOINC_SYSTEM,
              code: "9843-4",
              display: "Head Occipital-frontal circumference",
            },
          ],
        },
        subject: { reference: "resource:0" },
        effectiveDateTime: v.date,
        ...(visitPerformers ? { performer: visitPerformers } : {}),
        valueQuantity: {
          value: roundToScale(v.hc.mm, 1),
          unit: "cm",
          system: UCUM_SYSTEM,
          code: "cm",
        },
        ...(v.hc.note ? { note: [{ text: v.hc.note }] } : {}),
      };
      entries.push({ fullUrl: `resource:${nextIdx++}`, resource: hcOut });
    }

    if (v.boneAge) {
      const baOut: Shc2GrowthChartObservation = {
        resourceType: "Observation",
        id: `v-${i}-bone-age`,
        meta: { profile: [SHC2_GROWTH_CHART_BONE_AGE_PROFILE] },
        status: "final",
        category: imagingCat,
        code: {
          coding: [{ system: LOINC_SYSTEM, code: "85151-9", display: "XR Bone age" }],
        },
        subject: { reference: "resource:0" },
        effectiveDateTime: v.date,
        ...(visitPerformers ? { performer: visitPerformers } : {}),
        valueQuantity: {
          value: v.boneAge.months,
          unit: "mo",
          system: UCUM_SYSTEM,
          code: "mo",
        },
        ...(v.boneAge.note ? { note: [{ text: v.boneAge.note }] } : {}),
      };
      entries.push({ fullUrl: `resource:${nextIdx++}`, resource: baOut });
    }
  }

  const closedBundle: Shc2GrowthChartBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_GROWTH_CHART_BUNDLE_PROFILE] },
    type: "collection",
    entry: entries,
  };

  return {
    codecName: "growth-chart",
    igLabel: IG_LABEL,
    model: { bundle: closedBundle },
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const GROWTH_CHART_FROM_BUNDLE: FromBundleProcessor<Shc2GrowthChartCardContents> = {
  codecName: "growth-chart",
  igLabel: IG_LABEL,
  canProject,
  fromBundle,
};
