// Sender-side HL7 FHIR R4 Family Health History / Genetic Pedigree Bundle -> closed
// `Shc2GeneticPedigreeCardContents` projector.
//
// Supports Hybrid strict opt-in:
// - Auto-strict when `Bundle.meta.profile` declares `SHC2_GENETIC_PEDIGREE_BUNDLE_PROFILE`,
//   or when the caller explicitly passes `{ strict: true }`.
// - Otherwise best-effort projection with honest `clinicalUnmapped[]` reporting.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  buildBundleRefMap,
  checkExactStatus,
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
  type SinglePatientScopeOk,
} from "../../src/from-bundle.ts";
import type {
  AdministrativeGender,
  ConditionClinicalStatus,
  FamilyHistoryStatus,
  Shc2GeneticPedigreeAge,
  Shc2GeneticPedigreeBundle,
  Shc2GeneticPedigreeBundleEntry,
  Shc2GeneticPedigreeCardContents,
  Shc2GeneticPedigreeCodeableConcept,
  Shc2GeneticPedigreeCondition,
  Shc2GeneticPedigreeFamilyMemberHistory,
  Shc2GeneticPedigreeFmhCondition,
  Shc2GeneticPedigreeFmhExtension,
  Shc2GeneticPedigreeGeneticVariantExtension,
  Shc2GeneticPedigreeGroup,
  Shc2GeneticPedigreeGroupExtension,
  Shc2GeneticPedigreeHumanName,
  Shc2GeneticPedigreeIdentifier,
  Shc2GeneticPedigreeOrganization,
  Shc2GeneticPedigreePatient,
  Shc2GeneticPedigreePatientExtension,
  Shc2GeneticPedigreePractitioner,
  Shc2GeneticPedigreeReference,
  Shc2GeneticPedigreeVariant,
  Shc2GeneticPedigreeVariantComponent,
  Shc2GeneticPedigreeVariantSubExtension,
  VariantStatusCode,
} from "./types.ts";

/** Canonical URL of the closed SHC2 Genetic Pedigree Bundle profile that enables strict zero-loss projection opt-in. */
export const SHC2_GENETIC_PEDIGREE_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-bundle";
const P_PATIENT = "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-patient";
const P_PRACTITIONER = "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-practitioner";
const P_ORGANIZATION = "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-organization";
const P_GROUP = "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-group";
const P_CONDITION = "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-condition";
const P_VARIANT = "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-variant";
const P_FMH = "https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-family-member-history";

const EXT_PREFIX = "https://lab.smarthealth.cards/StructureDefinition/";
const R4_GENETICS_PARENT_EXT = "http://hl7.org/fhir/StructureDefinition/family-member-history-genetics-parent";
const R4_GENETICS_SIBLING_EXT = "http://hl7.org/fhir/StructureDefinition/family-member-history-genetics-sibling";
const R4_GENETICS_OBS_EXT = "http://hl7.org/fhir/StructureDefinition/family-member-history-genetics-observation";

const LOINC_SYS = "http://loinc.org";
const HGNC_SYS = "http://www.genenames.org/geneId";
const ROLE_SYS = "http://terminology.hl7.org/CodeSystem/v3-RoleCode";
const GENDER_SYS = "http://hl7.org/fhir/administrative-gender";
const UCUM_SYS = "http://unitsofmeasure.org";
const COND_CLIN_SYS = "http://terminology.hl7.org/CodeSystem/condition-clinical";
const COND_VER_SYS = "http://terminology.hl7.org/CodeSystem/condition-ver-status";
const OBS_CAT_SYS = "http://terminology.hl7.org/CodeSystem/observation-category";
const V2_0074_SYS = "http://terminology.hl7.org/CodeSystem/v2-0074";
const PED_VAR_STATUS_SYS = "https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status";

const IG_LABEL = "HL7 FHIR R4 Family Health History & Genetic Pedigree (R4 / mCODE / Genomics Reporting)";

/** Optional projection settings for `fromBundle`. */
export interface GeneticPedigreeFromBundleOptions {
  /**
   * When `true` (or automatically when `Bundle.meta.profile` declares `SHC2_GENETIC_PEDIGREE_BUNDLE_PROFILE`),
   * refuse with `FromBundleStrictError` if any clinical field, entry, extension, dangling reference,
   * or contained resource would be dropped or unmapped.
   */
  strict?: boolean;
}

/** Structured error thrown by `fromBundle` in strict mode when unmapped/unsupported content is present. */
export class FromBundleStrictError extends Error {
  readonly codecName = "genetic-pedigree";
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

const MAX_MEMBERS = 48;
const MAX_RELATIVES = MAX_MEMBERS - 1; // 47
const MAX_CONDITIONS = 8;
const MAX_VARIANTS = 4;
const MIN_YEAR = 1850;
const MAX_YEAR = 2100;
const MIN_AGE = 1;
const MAX_AGE = 120;
const MAX_LIFE_SPAN = 130;

const VALID_GENDERS = new Set<AdministrativeGender>(["female", "male", "other", "unknown"]);
const GENDER_DISPLAY: Record<AdministrativeGender, string> = {
  female: "Female",
  male: "Male",
  other: "Other",
  unknown: "Unknown",
};
const VALID_FMH_STATUSES = new Set<FamilyHistoryStatus>(["completed", "partial", "health-unknown"]);

const CC_OPTS = {
  maxCodings: 4,
  maxSystem: 128,
  maxCode: 64,
  maxDisplay: 128,
  maxText: 240,
  stripControlChars: true,
} as const;

interface GeneSpec {
  symbol: string;
  hgnc: string;
}

const BUILTIN_GENES: readonly GeneSpec[] = [
  { symbol: "BRCA1", hgnc: "HGNC:1100" },
  { symbol: "BRCA2", hgnc: "HGNC:1101" },
  { symbol: "PALB2", hgnc: "HGNC:26144" },
  { symbol: "CHEK2", hgnc: "HGNC:16627" },
  { symbol: "ATM", hgnc: "HGNC:795" },
  { symbol: "TP53", hgnc: "HGNC:11998" },
  { symbol: "PTEN", hgnc: "HGNC:9588" },
  { symbol: "CDH1", hgnc: "HGNC:1748" },
  { symbol: "MLH1", hgnc: "HGNC:7127" },
  { symbol: "MSH2", hgnc: "HGNC:7325" },
  { symbol: "MSH6", hgnc: "HGNC:7329" },
  { symbol: "PMS2", hgnc: "HGNC:9122" },
  { symbol: "EPCAM", hgnc: "HGNC:11529" },
  { symbol: "APC", hgnc: "HGNC:583" },
  { symbol: "MUTYH", hgnc: "HGNC:7527" },
  { symbol: "MYBPC3", hgnc: "HGNC:7551" },
  { symbol: "MYH7", hgnc: "HGNC:7577" },
  { symbol: "TNNT2", hgnc: "HGNC:11949" },
  { symbol: "LMNA", hgnc: "HGNC:6636" },
  { symbol: "SCN5A", hgnc: "HGNC:10593" },
  { symbol: "KCNQ1", hgnc: "HGNC:6294" },
  { symbol: "KCNH2", hgnc: "HGNC:6251" },
  { symbol: "FBN1", hgnc: "HGNC:3603" },
  { symbol: "LDLR", hgnc: "HGNC:6547" },
  { symbol: "APOB", hgnc: "HGNC:603" },
  { symbol: "PCSK9", hgnc: "HGNC:20001" },
  { symbol: "HTT", hgnc: "HGNC:4851" },
  { symbol: "CFTR", hgnc: "HGNC:1884" },
  { symbol: "HBB", hgnc: "HGNC:4827" },
  { symbol: "APOE", hgnc: "HGNC:613" },
  { symbol: "STK11", hgnc: "HGNC:11389" },
];

const GENE_BY_SYMBOL = new Map<string, GeneSpec>(BUILTIN_GENES.map((g) => [g.symbol, g]));
const GENE_BY_HGNC = new Map<string, GeneSpec>(BUILTIN_GENES.map((g) => [g.hgnc, g]));

interface VariantStatusSpec {
  slug: VariantStatusCode;
  system: string;
  code: string;
  display: string;
  presentCode: "LA9633-4" | "LA9634-2";
  presentDisplay: "Present" | "Absent";
}

const BUILTIN_VARIANT_STATUSES: readonly VariantStatusSpec[] = [
  {
    slug: "pathogenic",
    system: LOINC_SYS,
    code: "LA6668-3",
    display: "Pathogenic",
    presentCode: "LA9633-4",
    presentDisplay: "Present",
  },
  {
    slug: "likely-pathogenic",
    system: LOINC_SYS,
    code: "LA26332-9",
    display: "Likely pathogenic",
    presentCode: "LA9633-4",
    presentDisplay: "Present",
  },
  {
    slug: "vus",
    system: LOINC_SYS,
    code: "LA26333-7",
    display: "Uncertain significance",
    presentCode: "LA9633-4",
    presentDisplay: "Present",
  },
  {
    slug: "obligate-carrier",
    system: PED_VAR_STATUS_SYS,
    code: "obligate-carrier",
    display: "Obligate carrier",
    presentCode: "LA9633-4",
    presentDisplay: "Present",
  },
  {
    slug: "negative-tested",
    system: PED_VAR_STATUS_SYS,
    code: "negative-tested",
    display: "Tested negative for familial variant",
    presentCode: "LA9634-2",
    presentDisplay: "Absent",
  },
  {
    slug: "benign",
    system: LOINC_SYS,
    code: "LA6675-8",
    display: "Benign",
    presentCode: "LA9633-4",
    presentDisplay: "Present",
  },
  {
    slug: "likely-benign",
    system: LOINC_SYS,
    code: "LA26334-5",
    display: "Likely benign",
    presentCode: "LA9633-4",
    presentDisplay: "Present",
  },
  {
    slug: "carrier",
    system: PED_VAR_STATUS_SYS,
    code: "carrier",
    display: "Carrier",
    presentCode: "LA9633-4",
    presentDisplay: "Present",
  },
];

const STATUS_BY_SLUG = new Map<string, VariantStatusSpec>(BUILTIN_VARIANT_STATUSES.map((s) => [s.slug, s]));
const STATUS_BY_KEY = new Map<string, VariantStatusSpec>(
  BUILTIN_VARIANT_STATUSES.map((s) => [`${s.system}|${s.code}`, s]),
);

const AGE_UNITS = new Set(["a", "yr", "year", "years"]);
const AGE_STRICT_UNITS = new Set(["a", "yr"]);
const AGE_UNIT_FAMILIES: Readonly<Record<string, string>> = {
  a: "yr",
  yr: "yr",
  year: "yr",
  years: "yr",
  mo: "mo",
  wk: "wk",
  d: "d",
  b: "barn",
};

const FHIR_INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;
const YEAR_ONLY_RE = /^\d{4}$/;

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

/** Checks if `isoDate` (`YYYY-MM-DD`) fits genetic-pedigree's `u16` days-since-1900 range (`1900-01-01..=2079-06-06`). */
function isValidPedigreeDate(isoDate: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1900 || y > 2079 || mo < 1 || mo > 12) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return false;
  const epoch1900 = Date.UTC(1900, 0, 1);
  const days = Math.floor((dt.getTime() - epoch1900) / 86_400_000);
  return days >= 0 && days <= 65535;
}

function declaresClosedPedigreeProfile(bundle: FhirResource): boolean {
  if (!isRecord(bundle.meta) || !Array.isArray(bundle.meta.profile)) return false;
  return bundle.meta.profile.some((p) => p === SHC2_GENETIC_PEDIGREE_BUNDLE_PROFILE);
}

function extractIdentifier(raw: unknown): Shc2GeneticPedigreeIdentifier | undefined {
  if (!isRecord(raw)) return undefined;
  const value = sanitizeText(raw.value, { maxBytes: 128, stripControlChars: true });
  if (!value) return undefined;
  const system = sanitizeText(raw.system, { maxBytes: 128, stripControlChars: true });
  return { ...(system ? { system } : {}), value };
}

function extractYearString(
  raw: unknown,
  strict: boolean,
): { year?: number; yearStr?: string; truncatedDate?: string; error?: string } {
  if (typeof raw !== "string") return { error: "year value is not a string" };
  const s = raw.trim();
  if (YEAR_ONLY_RE.test(s)) {
    const y = Number(s);
    if (y < MIN_YEAR || y > MAX_YEAR) {
      return { error: `year "${s}" is outside genetic-pedigree bounds (${MIN_YEAR}..${MAX_YEAR})` };
    }
    return { year: y, yearStr: s };
  }
  if (strict) {
    return { error: `date "${s}" must be a 4-digit YYYY year in closed genetic-pedigree profile` };
  }
  const m = /^(\d{4})(?:-\d{2}(?:-\d{2})?(?:T.*)?)?$/.exec(s);
  if (!m) {
    return { error: `date "${s}" does not start with a valid 4-digit year` };
  }
  const y = Number(m[1]);
  if (y < MIN_YEAR || y > MAX_YEAR) {
    return { error: `year ${y} is outside genetic-pedigree bounds (${MIN_YEAR}..${MAX_YEAR})` };
  }
  return { year: y, yearStr: m[1]!, truncatedDate: s };
}

function extractAgeYears(
  raw: unknown,
  label: string,
  strict: boolean,
): { age?: number; error?: string } {
  const checked = validateQuantity(raw, {
    label,
    allowedUnits: strict ? AGE_STRICT_UNITS : AGE_UNITS,
    unitFamilies: AGE_UNIT_FAMILIES,
  });
  if (!checked.ok) return { error: checked.reason };
  if (strict && isRecord(raw)) {
    if (raw.system !== UCUM_SYS || raw.code !== "a" || raw.unit !== "yr") {
      return { error: `${label} must use UCUM unit="yr" and code="a" in closed genetic-pedigree profile` };
    }
    if (!Number.isInteger(checked.value)) {
      return { error: `${label} value ${checked.value} must be a whole integer in closed genetic-pedigree profile` };
    }
  }
  const rounded = Math.round(checked.value);
  if (rounded < MIN_AGE || rounded > MAX_AGE) {
    return { error: `${label} ${rounded} yr is outside genetic-pedigree bounds (${MIN_AGE}..${MAX_AGE} yr)` };
  }
  return { age: rounded };
}

function makeAgeQty(years: number): Shc2GeneticPedigreeAge {
  return { value: years, unit: "yr", system: UCUM_SYS, code: "a" };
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
      const orig = utf8ByteLength(full);
      const clipped = truncateUtf8(full, 128).trim();
      if (clipped) return { name: clipped, truncated: orig > 128 };
    }
  }
  return {};
}

function extractOrganizationName(res: FhirResource): { name?: string; truncated?: boolean } {
  const full = sanitizeText(res.name, { stripControlChars: true });
  if (!full) return {};
  const orig = utf8ByteLength(full);
  const clipped = truncateUtf8(full, 128).trim();
  if (!clipped) return {};
  return { name: clipped, truncated: orig > 128 };
}

function isPedigreeGroup(res: FhirResource): boolean {
  if (res.resourceType !== "Group") return false;
  if (res.name === "Family Pedigree") return true;
  if (Array.isArray(res.extension)) {
    return res.extension.some(
      (ext) =>
        isRecord(ext) &&
        (ext.url === `${EXT_PREFIX}pedigree-recorded-date` || ext.url === `${EXT_PREFIX}pedigree-proband`),
    );
  }
  return false;
}

function isVariantObservation(res: FhirResource): boolean {
  return res.resourceType === "Observation" && hasCoding(res.code, ["69548-6"]);
}

function isDiagnosticImplicationObs(res: FhirResource): boolean {
  if (res.resourceType !== "Observation") return false;
  if (hasCoding(res.code, ["diagnostic-implication"])) return true;
  if (
    Array.isArray(res.component) &&
    res.component.some((c) => isRecord(c) && hasCoding(c.code, ["53037-8"])) &&
    Array.isArray(res.derivedFrom) &&
    res.derivedFrom.length > 0
  ) {
    return true;
  }
  return false;
}

/** Validates single-patient scope including `FamilyMemberHistory.patient` (which isn't in shared CLINICAL_SUBJECT_RESOURCE_TYPES). */
function validatePedigreePatientScope(
  refMap: BundleRefMap,
  allowContainedListFmh: boolean,
): { ok: true; scope: SinglePatientScopeOk } | { ok: false; reason: string } {
  const base = validateSinglePatientScope(refMap);
  if (!base.ok) return base;

  const extraSubjectKeys = new Set<string>();
  if (base.subjectKey) extraSubjectKeys.add(base.subjectKey);

  const checkFmhSubject = (fmh: FhirResource, label: string, container?: FhirResource): string | undefined => {
    const patRef = fmh.patient;
    if (patRef === undefined) return undefined;
    if (!isRecord(patRef)) {
      return `${label}.patient is not a valid Reference object`;
    }
    if (typeof patRef.type === "string" && patRef.type.trim() && patRef.type.trim().split("/").pop() !== "Patient") {
      return `${label}.patient references non-Patient type "${patRef.type}"`;
    }
    const resolved = refMap.resolve(patRef, container ?? fmh);
    if (resolved) {
      if (resolved.resourceType !== "Patient") {
        return `${label}.patient references non-Patient resource ${resolved.resourceType}`;
      }
      if (base.primaryPatient && resolved.entryIndex !== base.primaryPatient.entryIndex) {
        return `Multi-patient Bundle: ${label}.patient references a different Patient than primary Patient`;
      }
      extraSubjectKeys.add(`entry:${resolved.entryIndex}`);
      return undefined;
    }
    if (typeof patRef.reference === "string" && patRef.reference.trim()) {
      const refStr = patRef.reference.trim();
      const m = refStr.replace(/\/_history\/[^/?#]+$/, "").match(/(?:^|\/)([A-Z][A-Za-z0-9]+)\/[^/?#]+(?:[?#].*)?$/);
      if (m && m[1] !== "Patient") {
        return `${label}.patient references non-Patient resource "${refStr}"`;
      }
      if (base.primaryPatient) {
        return `Multi-patient or mismatched subject reference: ${label}.patient references "${refStr}", which does not match bundled Patient`;
      }
      extraSubjectKeys.add(`ref:${refStr.replace(/\/_history\/[^/?#]+$/, "")}`);
    }
    return undefined;
  };

  for (const e of refMap.entries) {
    if (e.resourceType === "FamilyMemberHistory") {
      const err = checkFmhSubject(e.resource, `FamilyMemberHistory[${e.entryIndex}]`);
      if (err) return { ok: false, reason: err };
    } else if (allowContainedListFmh && e.resourceType === "List" && Array.isArray(e.resource.contained)) {
      for (let ci = 0; ci < e.resource.contained.length; ci++) {
        const c = e.resource.contained[ci];
        if (isRecord(c) && c.resourceType === "FamilyMemberHistory") {
          const err = checkFmhSubject(c, `List[${e.entryIndex}].contained[${ci}]`, e.resource);
          if (err) return { ok: false, reason: err };
        }
      }
    }
  }

  if (extraSubjectKeys.size > 1) {
    return {
      ok: false,
      reason: `Multi-patient Bundle: FamilyMemberHistory resources reference multiple distinct patients (${[...extraSubjectKeys].join(", ")})`,
    };
  }

  const effectiveScope: SinglePatientScopeOk = {
    ...base,
    ...(!base.subjectKey && extraSubjectKeys.size === 1 ? { subjectKey: [...extraSubjectKeys][0] } : {}),
  };
  return { ok: true, scope: effectiveScope };
}

const VALID_CONDITION_CLINICAL_STATUSES = new Set<ConditionClinicalStatus>([
  "active",
  "recurrence",
  "relapse",
  "inactive",
  "remission",
  "resolved",
]);

interface ParsedVariantData {
  geneSymbol: string;
  builtinGene?: GeneSpec;
  customHgnc?: string;
  variantText?: string;
  builtinStatus?: VariantStatusSpec;
  customStatusCc?: Shc2GeneticPedigreeCodeableConcept;
}

function formatVariantNote(v: ParsedVariantData): string {
  const hgnc = v.builtinGene?.hgnc ?? v.customHgnc;
  const genePart = hgnc ? `${v.geneSymbol} (${hgnc})` : v.geneSymbol;
  const varPart = v.variantText ? ` ${v.variantText}` : "";
  let statusPart: string;
  if (v.builtinStatus) {
    statusPart = v.builtinStatus.slug;
  } else if (v.customStatusCc) {
    statusPart =
      v.customStatusCc.text ??
      v.customStatusCc.coding?.[0]?.display ??
      v.customStatusCc.coding?.[0]?.code ??
      v.customStatusCc.coding?.[0]?.system ??
      "Custom";
  } else {
    statusPart = "Custom";
  }
  return `Genetic finding: ${genePart}${varPart} - ${statusPart}`;
}

function classifyVariantStatusCc(
  raw: unknown,
  strict: boolean,
): { builtin?: VariantStatusSpec; custom?: Shc2GeneticPedigreeCodeableConcept; error?: string } {
  const cc = extractCodeableConcept(raw, CC_OPTS);
  if (!cc) return { error: "Missing clinical significance CodeableConcept" };

  if (cc.coding?.length === 1) {
    const c0 = cc.coding[0]!;
    if (c0.system && c0.code) {
      const hit = STATUS_BY_KEY.get(`${c0.system}|${c0.code}`);
      if (hit) {
        const dispExact = !c0.display || c0.display === hit.display;
        const dispCaseInsensitive = !c0.display || c0.display.toLowerCase() === hit.display.toLowerCase();
        const textOk =
          !cc.text ||
          cc.text === hit.slug ||
          cc.text === hit.display ||
          (!strict && (cc.text.toLowerCase() === hit.slug || cc.text.toLowerCase() === hit.display.toLowerCase()));
        if ((strict ? dispExact : dispCaseInsensitive) && textOk) {
          return { builtin: hit };
        }
      }
    }
  }
  // Check slug text-only in non-strict mode
  if (!strict && !cc.coding && cc.text) {
    const slugHit = STATUS_BY_SLUG.get(cc.text.toLowerCase().trim());
    if (slugHit) return { builtin: slugHit };
  }
  return { custom: cc };
}

function extractFmhVariantExtension(
  ext: FhirResource,
  strict: boolean,
): { data?: ParsedVariantData; error?: string } {
  if (!Array.isArray(ext.extension) || ext.extension.length < 2 || ext.extension.length > 4) {
    return { error: "pedigree-genetic-variant requires 2..4 sub-extensions (gene, optional hgnc, optional variant, status)" };
  }
  let geneRaw: string | undefined;
  let hgncRaw: string | undefined;
  let variantRaw: string | undefined;
  let builtinStatus: VariantStatusSpec | undefined;
  let customStatusCc: Shc2GeneticPedigreeCodeableConcept | undefined;
  let hasStatus = false;

  for (const sub of ext.extension) {
    if (!isRecord(sub) || typeof sub.url !== "string") {
      return { error: "Invalid sub-extension in pedigree-genetic-variant" };
    }
    if (sub.url === "gene") {
      if (geneRaw !== undefined) return { error: "Duplicate gene sub-extension in pedigree-genetic-variant" };
      geneRaw = sanitizeText(sub.valueString, { maxBytes: 24, stripControlChars: true });
      if (!geneRaw) return { error: "Empty gene sub-extension in pedigree-genetic-variant" };
    } else if (sub.url === "hgnc") {
      if (hgncRaw !== undefined) return { error: "Duplicate hgnc sub-extension in pedigree-genetic-variant" };
      hgncRaw = sanitizeText(sub.valueString, { maxBytes: 24, stripControlChars: true });
      if (!hgncRaw) return { error: "Empty hgnc sub-extension in pedigree-genetic-variant" };
    } else if (sub.url === "variant") {
      if (variantRaw !== undefined) return { error: "Duplicate variant sub-extension in pedigree-genetic-variant" };
      variantRaw = sanitizeText(sub.valueString, { maxBytes: 64, stripControlChars: true });
      if (!variantRaw) return { error: "Empty variant sub-extension in pedigree-genetic-variant" };
    } else if (sub.url === "status") {
      if (hasStatus) return { error: "Duplicate status sub-extension in pedigree-genetic-variant" };
      if (typeof sub.valueCode === "string") {
        const hit = STATUS_BY_SLUG.get(sub.valueCode);
        if (!hit) return { error: `Unknown pedigree-genetic-variant status valueCode "${sub.valueCode}"` };
        builtinStatus = hit;
        hasStatus = true;
      } else if (isRecord(sub.valueCodeableConcept)) {
        const st = classifyVariantStatusCc(sub.valueCodeableConcept, strict);
        if (st.error) return { error: st.error };
        builtinStatus = st.builtin;
        customStatusCc = st.custom;
        hasStatus = true;
      } else {
        return { error: "pedigree-genetic-variant status requires valueCode or valueCodeableConcept" };
      }
    } else {
      return { error: `Unknown sub-extension "${sub.url}" in pedigree-genetic-variant` };
    }
  }

  if (!geneRaw || !hasStatus) {
    return { error: "pedigree-genetic-variant requires gene and status sub-extensions" };
  }

  const builtinGene = GENE_BY_SYMBOL.get(geneRaw);
  let customHgnc: string | undefined;
  if (builtinGene) {
    if (hgncRaw && hgncRaw !== builtinGene.hgnc) {
      return { error: `pedigree-genetic-variant hgnc "${hgncRaw}" mismatches built-in gene ${builtinGene.symbol} (${builtinGene.hgnc})` };
    }
  } else if (hgncRaw) {
    if (GENE_BY_HGNC.has(hgncRaw)) {
      return { error: `pedigree-genetic-variant built-in hgnc "${hgncRaw}" must use its built-in gene symbol` };
    }
    customHgnc = hgncRaw;
  }

  return {
    data: {
      geneSymbol: builtinGene ? builtinGene.symbol : geneRaw,
      builtinGene,
      customHgnc,
      variantText: variantRaw,
      builtinStatus,
      customStatusCc,
    },
  };
}

function buildFmhVariantExtension(v: ParsedVariantData): Shc2GeneticPedigreeGeneticVariantExtension {
  const subs: Shc2GeneticPedigreeVariantSubExtension[] = [
    { url: "gene", valueString: v.geneSymbol },
  ];
  const hgnc = v.builtinGene?.hgnc ?? v.customHgnc;
  if (hgnc) {
    subs.push({ url: "hgnc", valueString: hgnc });
  }
  if (v.variantText) {
    subs.push({ url: "variant", valueString: v.variantText });
  }
  if (v.builtinStatus) {
    subs.push({ url: "status", valueCode: v.builtinStatus.slug });
  } else if (v.customStatusCc) {
    subs.push({ url: "status", valueCodeableConcept: v.customStatusCc });
  }
  return {
    url: `${EXT_PREFIX}pedigree-genetic-variant`,
    extension: subs,
  };
}

function detectCycle(members: readonly { motherIndex?: number; fatherIndex?: number }[]): boolean {
  const n = members.length;
  const color = new Uint8Array(n); // 0=unvisited, 1=visiting, 2=done
  for (let start = 0; start < n; start++) {
    if (color[start] !== 0) continue;
    const stackNode: number[] = [start];
    const stackPhase: number[] = [0];
    color[start] = 1;
    while (stackNode.length > 0) {
      const top = stackNode.length - 1;
      const u = stackNode[top]!;
      const phase = stackPhase[top]!;
      const m = members[u]!;
      let nextParent: number | undefined;
      if (phase === 0) {
        stackPhase[top] = 1;
        nextParent = m.motherIndex;
      } else if (phase === 1) {
        stackPhase[top] = 2;
        nextParent = m.fatherIndex;
      } else {
        color[u] = 2;
        stackNode.pop();
        stackPhase.pop();
        continue;
      }
      if (nextParent !== undefined && nextParent >= 0 && nextParent < n) {
        if (color[nextParent] === 1) return true;
        if (color[nextParent] === 0) {
          color[nextParent] = 1;
          stackNode.push(nextParent);
          stackPhase.push(0);
        }
      }
    }
  }
  return false;
}

/**
 * Returns 0 if `bundle` does not look like a family health history / genetic pedigree Bundle,
 * or 1..100 match confidence without relying solely on `meta.profile`.
 */
export function canProject(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const scopeCheck = validatePedigreePatientScope(refMap, true);
  if (!scopeCheck.ok) return 0;

  let validFmh = 0;
  let hasPedigreeGrp = false;
  let pedigreeVariants = 0;
  let hasIpsComp = false;
  let otherClinical = 0;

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
    if (e.resourceType === "Group" && isPedigreeGroup(e.resource)) {
      hasPedigreeGrp = true;
      continue;
    }
    if (e.resourceType === "FamilyMemberHistory") {
      if (
        typeof e.resource.status === "string" &&
        VALID_FMH_STATUSES.has(e.resource.status as FamilyHistoryStatus) &&
        !hasCoding(e.resource.relationship, ["ONESELF"]) &&
        extractCodeableConcept(e.resource.relationship, CC_OPTS) !== undefined
      ) {
        validFmh++;
      }
      continue;
    }
    if (e.resourceType === "List" && Array.isArray(e.resource.contained)) {
      let containedFmh = 0;
      for (const c of e.resource.contained) {
        if (
          isRecord(c) &&
          c.resourceType === "FamilyMemberHistory" &&
          typeof c.status === "string" &&
          VALID_FMH_STATUSES.has(c.status as FamilyHistoryStatus) &&
          !hasCoding(c.relationship, ["ONESELF"]) &&
          extractCodeableConcept(c.relationship, CC_OPTS) !== undefined
        ) {
          containedFmh++;
        }
      }
      if (containedFmh > 0) {
        validFmh += containedFmh;
        continue;
      }
    }
    if (e.resourceType === "Observation" && isVariantObservation(e.resource)) {
      pedigreeVariants++;
      continue;
    }
    if (e.resourceType === "Condition") {
      // Proband conditions are part of pedigree when FMH or pedigree Group is present
      continue;
    }
    otherClinical++;
  }

  if (validFmh === 0 && !hasPedigreeGrp) return 0;
  if (hasIpsComp) return 15;
  if (declaresClosedPedigreeProfile(bundle) && otherClinical === 0) return 100;
  if (hasPedigreeGrp && otherClinical === 0) return 98;
  if (validFmh > 0 && otherClinical === 0) return 95;
  if (validFmh > 0 && pedigreeVariants > 0) return 75;
  if (validFmh > 0) return otherClinical > validFmh * 3 ? 55 : 70;
  return 60;
}

const STRICT_ALLOWED_PEDIGREE_EXT_URLS = new Set([
  `${EXT_PREFIX}pedigree-recorded-date`,
  `${EXT_PREFIX}pedigree-proband`,
  `${EXT_PREFIX}pedigree-counselor`,
  `${EXT_PREFIX}pedigree-indication`,
  `${EXT_PREFIX}pedigree-ancestry-notes`,
  `${EXT_PREFIX}pedigree-member-index`,
  `${EXT_PREFIX}pedigree-mother-index`,
  `${EXT_PREFIX}pedigree-father-index`,
  `${EXT_PREFIX}pedigree-adopted`,
  `${EXT_PREFIX}pedigree-twin-group`,
  `${EXT_PREFIX}pedigree-monozygotic`,
  `${EXT_PREFIX}pedigree-consanguineous-partner-index`,
  `${EXT_PREFIX}pedigree-member-id`,
  `${EXT_PREFIX}pedigree-display-label`,
  `${EXT_PREFIX}pedigree-age-years`,
  `${EXT_PREFIX}pedigree-person-family`,
  `${EXT_PREFIX}pedigree-person-given`,
  `${EXT_PREFIX}pedigree-deceased-year`,
  `${EXT_PREFIX}pedigree-genetic-variant`,
  `${EXT_PREFIX}pedigree-contributed-to-death`,
]);

const STRICT_EXT_URLS_BY_TYPE: Record<string, ReadonlySet<string>> = {
  Group: new Set([
    `${EXT_PREFIX}pedigree-recorded-date`,
    `${EXT_PREFIX}pedigree-proband`,
    `${EXT_PREFIX}pedigree-counselor`,
    `${EXT_PREFIX}pedigree-indication`,
    `${EXT_PREFIX}pedigree-ancestry-notes`,
  ]),
  Patient: new Set([
    `${EXT_PREFIX}pedigree-member-index`,
    `${EXT_PREFIX}pedigree-mother-index`,
    `${EXT_PREFIX}pedigree-father-index`,
    `${EXT_PREFIX}pedigree-adopted`,
    `${EXT_PREFIX}pedigree-twin-group`,
    `${EXT_PREFIX}pedigree-monozygotic`,
    `${EXT_PREFIX}pedigree-consanguineous-partner-index`,
    `${EXT_PREFIX}pedigree-member-id`,
    `${EXT_PREFIX}pedigree-display-label`,
    `${EXT_PREFIX}pedigree-age-years`,
  ]),
  Condition: new Set([`${EXT_PREFIX}pedigree-contributed-to-death`]),
  FamilyMemberHistory: new Set([
    `${EXT_PREFIX}pedigree-member-index`,
    `${EXT_PREFIX}pedigree-mother-index`,
    `${EXT_PREFIX}pedigree-father-index`,
    `${EXT_PREFIX}pedigree-adopted`,
    `${EXT_PREFIX}pedigree-twin-group`,
    `${EXT_PREFIX}pedigree-monozygotic`,
    `${EXT_PREFIX}pedigree-consanguineous-partner-index`,
    `${EXT_PREFIX}pedigree-member-id`,
    `${EXT_PREFIX}pedigree-display-label`,
    `${EXT_PREFIX}pedigree-person-family`,
    `${EXT_PREFIX}pedigree-person-given`,
    `${EXT_PREFIX}pedigree-age-years`,
    `${EXT_PREFIX}pedigree-deceased-year`,
    `${EXT_PREFIX}pedigree-genetic-variant`,
  ]),
};

const STRICT_RESOURCE_KEYS: Record<string, ReadonlySet<string>> = {
  Patient: new Set([
    "resourceType",
    "id",
    "meta",
    "extension",
    "name",
    "gender",
    "birthDate",
    "deceasedBoolean",
    "deceasedDateTime",
  ]),
  Practitioner: new Set(["resourceType", "id", "meta", "name"]),
  Organization: new Set(["resourceType", "id", "meta", "name"]),
  Group: new Set([
    "resourceType",
    "id",
    "meta",
    "extension",
    "type",
    "actual",
    "name",
    "quantity",
    "managingEntity",
    "member",
  ]),
  Condition: new Set([
    "resourceType",
    "id",
    "meta",
    "extension",
    "clinicalStatus",
    "verificationStatus",
    "code",
    "subject",
    "onsetAge",
    "recordedDate",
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
    "valueCodeableConcept",
    "component",
  ]),
  FamilyMemberHistory: new Set([
    "resourceType",
    "id",
    "meta",
    "extension",
    "status",
    "patient",
    "date",
    "name",
    "relationship",
    "sex",
    "bornString",
    "ageAge",
    "deceasedBoolean",
    "deceasedAge",
    "deceasedDate",
    "note",
    "condition",
  ]),
};

const STRICT_BUNDLE_KEYS = new Set(["resourceType", "id", "meta", "identifier", "type", "timestamp", "entry"]);
const STRICT_VARIANT_SUB_EXTS = new Set(["gene", "hgnc", "variant", "status"]);

function auditStrictPedigreeBundle(
  bundle: FhirResource,
  refMap: BundleRefMap,
  patEntryIdx: number,
  groupEntryIdx: number | undefined,
  fmhCount: number,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (bundle.type !== "collection") {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "type",
      reason: `Bundle.type is "${String(bundle.type ?? "missing")}" (expected "collection" in closed SHC2 genetic-pedigree profile)`,
    });
  }
  for (const k of Object.keys(bundle)) {
    if (!STRICT_BUNDLE_KEYS.has(k)) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: k,
        reason: `Unsupported Bundle.${k} field in closed SHC2 genetic-pedigree profile`,
      });
    }
  }
  if (isRecord(bundle.meta)) {
    for (const mk of Object.keys(bundle.meta)) {
      if (mk !== "profile") {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: `meta.${mk}`,
          reason: `Unsupported Bundle.meta.${mk} field in closed SHC2 genetic-pedigree profile`,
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
  if (groupEntryIdx === undefined) {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "entry",
      reason: "Closed SHC2 genetic-pedigree Bundle requires exactly 1 pedigree Group entry",
    });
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
          reason: `Unsupported Bundle.entry.${ek} field in closed SHC2 genetic-pedigree profile`,
        });
      }
    }
    if (typeof ent.fullUrl !== "string" || !ent.fullUrl.trim()) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: "Bundle.entry.fullUrl is required in closed SHC2 genetic-pedigree profile",
      });
    } else if (seenFullUrls.has(ent.fullUrl)) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: `Duplicate Bundle.entry.fullUrl "${ent.fullUrl}" in closed SHC2 genetic-pedigree profile`,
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
    inVariantExt: boolean,
  ): void => {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walkNode(node[i], entryIndex, resourceType, `${path}[${i}]`, inVariantExt);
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
          reason: `Unresolved reference "${node.reference}" in closed SHC2 genetic-pedigree profile`,
        });
      }
      for (const rk of Object.keys(node)) {
        if (rk !== "reference") {
          clinicalUnmapped.push({
            entryIndex,
            resourceType,
            path: path ? `${path}.${rk}` : rk,
            reason: `Unsupported Reference.${rk} field in closed SHC2 genetic-pedigree profile`,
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
          reason: `modifierExtension at ${resourceType}.${childPath} is forbidden in closed SHC2 genetic-pedigree profile`,
        });
        continue;
      }
      if (k.startsWith("_")) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `Primitive extension at ${resourceType}.${childPath} is forbidden in closed SHC2 genetic-pedigree profile`,
        });
        continue;
      }
      if (k === "extension") {
        if (childPath === "extension") {
          const allowedForType = STRICT_EXT_URLS_BY_TYPE[resourceType];
          if (!allowedForType) {
            clinicalUnmapped.push({
              entryIndex,
              resourceType,
              path: childPath,
              reason: `Extensions are forbidden on ${resourceType} in closed SHC2 genetic-pedigree profile`,
            });
            continue;
          }
          if (Array.isArray(v)) {
            for (let ei = 0; ei < v.length; ei++) {
              const ex = v[ei];
              if (!isRecord(ex) || typeof ex.url !== "string" || !allowedForType.has(ex.url)) {
                clinicalUnmapped.push({
                  entryIndex,
                  resourceType,
                  path: `extension[${ei}]`,
                  reason: `Unauthorized extension "${isRecord(ex) ? String(ex.url ?? "") : ""}" on ${resourceType} in closed SHC2 genetic-pedigree profile`,
                });
              } else {
                const isVar = ex.url === `${EXT_PREFIX}pedigree-genetic-variant`;
                walkNode(ex, entryIndex, resourceType, `extension[${ei}]`, isVar);
              }
            }
          }
          continue;
        }
        if (inVariantExt && Array.isArray(v)) {
          for (let si = 0; si < v.length; si++) {
            const sub = v[si];
            if (!isRecord(sub) || typeof sub.url !== "string" || !STRICT_VARIANT_SUB_EXTS.has(sub.url)) {
              clinicalUnmapped.push({
                entryIndex,
                resourceType,
                path: `${childPath}[${si}]`,
                reason: `Unauthorized sub-extension in pedigree-genetic-variant`,
              });
            } else {
              walkNode(sub, entryIndex, resourceType, `${childPath}[${si}]`, false);
            }
          }
          continue;
        }
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `Unauthorized nested extension at ${resourceType}.${childPath} in closed SHC2 genetic-pedigree profile`,
        });
        continue;
      }
      walkNode(v, entryIndex, resourceType, childPath, inVariantExt);
    }
  };

  for (const e of refMap.entries) {
    const res = e.resource;
    if (Array.isArray(res.contained) && res.contained.length > 0) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "contained",
        reason: "Contained resources are forbidden in closed SHC2 genetic-pedigree profile",
      });
    }
    const allowed = STRICT_RESOURCE_KEYS[e.resourceType];
    if (allowed) {
      for (const k of Object.keys(res)) {
        if (!allowed.has(k) && k !== "contained") {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: k,
            reason: `Unsupported field ${e.resourceType}.${k} in closed SHC2 genetic-pedigree profile`,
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
            reason: `Unsupported meta.${mk} field in closed SHC2 genetic-pedigree profile`,
          });
        }
      }
    }

    if (e.resourceType === "Group") {
      if (res.type !== "person" || res.actual !== true || res.name !== "Family Pedigree") {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Group",
          reason: 'Group must have type="person", actual=true, and name="Family Pedigree" in closed profile',
        });
      }
      if (res.quantity !== 1 + fmhCount) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Group",
          path: "quantity",
          reason: `Group.quantity (${String(res.quantity)}) must equal total member count (${1 + fmhCount})`,
        });
      }
      const members = Array.isArray(res.member) ? res.member : [];
      if (members.length !== 1 || !isRecord(members[0])) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Group",
          path: "member",
          reason: "Group.member must contain exactly 1 entry referencing the proband Patient",
        });
      } else {
        const target = refMap.resolve(members[0].entity, res);
        if (!target || target.entryIndex !== patEntryIdx) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Group",
            path: "member[0].entity",
            reason: "Group.member[0].entity must reference the proband Patient (not FamilyMemberHistory)",
          });
        }
      }
    }

    if (e.resourceType === "FamilyMemberHistory") {
      if (res.bornString !== undefined && res.ageAge !== undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "FamilyMemberHistory",
          path: "ageAge",
          reason: "FHIR R4 fhs-1 violation: FamilyMemberHistory cannot have both bornString and ageAge",
        });
      }
      const hasAgeExt =
        Array.isArray(res.extension) &&
        res.extension.some((ex) => isRecord(ex) && ex.url === `${EXT_PREFIX}pedigree-age-years`);
      if (hasAgeExt && res.bornString === undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "FamilyMemberHistory",
          path: "extension[pedigree-age-years]",
          reason: "pedigree-age-years extension on FamilyMemberHistory is only permitted alongside bornString",
        });
      }
      const hasDecYearExt =
        Array.isArray(res.extension) &&
        res.extension.some((ex) => isRecord(ex) && ex.url === `${EXT_PREFIX}pedigree-deceased-year`);
      if (hasDecYearExt && res.deceasedAge === undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "FamilyMemberHistory",
          path: "extension[pedigree-deceased-year]",
          reason: "pedigree-deceased-year extension is only permitted alongside deceasedAge",
        });
      }
    }

    walkNode(res, e.entryIndex, e.resourceType, "", false);
  }
}

interface RawMemberExtInfo {
  memberIndex?: number;
  motherIndex?: number;
  fatherIndex?: number;
  adopted?: boolean;
  twinGroup?: number;
  monozygotic?: boolean;
  consangPartnerIndex?: number;
  memberId?: string;
  displayLabel?: string;
  personFamily?: string;
  personGiven: string[];
  ageYearsExt?: number;
  deceasedYearExt?: number;
  variants: ParsedVariantData[];
  r4ParentRefs: Array<{ role: "mother" | "father"; ref: unknown }>;
}

function parseMemberExtensions(
  res: FhirResource,
  entryIndex: number | undefined,
  resourceType: "Patient" | "FamilyMemberHistory",
  strict: boolean,
  clinicalUnmapped: FromBundleUnmappedItem[],
): RawMemberExtInfo {
  const info: RawMemberExtInfo = { personGiven: [], variants: [], r4ParentRefs: [] };
  if (!Array.isArray(res.extension)) return info;

  const isFmh = resourceType === "FamilyMemberHistory";
  for (let i = 0; i < res.extension.length; i++) {
    const ex = res.extension[i];
    if (!isRecord(ex) || typeof ex.url !== "string") continue;
    const url = ex.url;

    if (url === NARRATIVE_LINK_EXT_URL) continue;

    if (url.startsWith(EXT_PREFIX) && STRICT_ALLOWED_PEDIGREE_EXT_URLS.has(url)) {
      const suffix = url.slice(EXT_PREFIX.length);
      if (suffix === "pedigree-member-index" && typeof ex.valueInteger === "number" && Number.isInteger(ex.valueInteger)) {
        info.memberIndex = ex.valueInteger;
      } else if (suffix === "pedigree-mother-index" && typeof ex.valueInteger === "number" && Number.isInteger(ex.valueInteger)) {
        info.motherIndex = ex.valueInteger;
      } else if (suffix === "pedigree-father-index" && typeof ex.valueInteger === "number" && Number.isInteger(ex.valueInteger)) {
        info.fatherIndex = ex.valueInteger;
      } else if (suffix === "pedigree-adopted" && typeof ex.valueBoolean === "boolean") {
        info.adopted = ex.valueBoolean;
      } else if (
        suffix === "pedigree-twin-group" &&
        typeof ex.valueInteger === "number" &&
        Number.isInteger(ex.valueInteger) &&
        ex.valueInteger >= 1 &&
        ex.valueInteger <= 7
      ) {
        info.twinGroup = ex.valueInteger;
      } else if (suffix === "pedigree-monozygotic" && typeof ex.valueBoolean === "boolean") {
        info.monozygotic = ex.valueBoolean;
      } else if (
        suffix === "pedigree-consanguineous-partner-index" &&
        typeof ex.valueInteger === "number" &&
        Number.isInteger(ex.valueInteger)
      ) {
        info.consangPartnerIndex = ex.valueInteger;
      } else if (suffix === "pedigree-member-id") {
        const s = sanitizeText(ex.valueString, { maxBytes: 16, stripControlChars: true });
        if (s) info.memberId = s;
      } else if (suffix === "pedigree-display-label") {
        const s = sanitizeText(ex.valueString, { maxBytes: 64, stripControlChars: true });
        if (s) info.displayLabel = s;
      } else if (suffix === "pedigree-age-years") {
        const a = extractAgeYears(ex.valueQuantity, `${resourceType}.extension[pedigree-age-years]`, strict);
        if (a.age !== undefined) {
          info.ageYearsExt = a.age;
        } else {
          clinicalUnmapped.push({
            ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
            resourceType,
            path: "extension[pedigree-age-years]",
            reason: a.error ?? "Invalid pedigree-age-years valueQuantity",
          });
        }
      } else if (isFmh && suffix === "pedigree-person-family") {
        const s = sanitizeText(ex.valueString, { maxBytes: 64, stripControlChars: true });
        if (s) info.personFamily = s;
      } else if (isFmh && suffix === "pedigree-person-given") {
        const s = sanitizeText(ex.valueString, { maxBytes: 48, stripControlChars: true });
        if (s && info.personGiven.length < 4) info.personGiven.push(s);
      } else if (
        isFmh &&
        suffix === "pedigree-deceased-year" &&
        typeof ex.valueInteger === "number" &&
        Number.isInteger(ex.valueInteger) &&
        ex.valueInteger >= MIN_YEAR &&
        ex.valueInteger <= MAX_YEAR
      ) {
        info.deceasedYearExt = ex.valueInteger;
      } else if (isFmh && suffix === "pedigree-genetic-variant") {
        if (info.variants.length >= MAX_VARIANTS) {
          clinicalUnmapped.push({
            ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
            resourceType,
            path: "extension[pedigree-genetic-variant]",
            reason: `Relative has more than ${MAX_VARIANTS} genetic variants; extra variant excluded`,
          });
        } else {
          const parsed = extractFmhVariantExtension(ex, strict);
          if (parsed.data) {
            info.variants.push(parsed.data);
          } else {
            clinicalUnmapped.push({
              ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
              resourceType,
              path: "extension[pedigree-genetic-variant]",
              reason: parsed.error ?? "Invalid pedigree-genetic-variant extension",
            });
          }
        }
      }
      continue;
    }

    // Standard FHIR R4 family-member-history-genetics-parent extension (non-strict)
    if (!strict && isFmh && url === R4_GENETICS_PARENT_EXT && Array.isArray(ex.extension)) {
      let role: "mother" | "father" | undefined;
      let ref: unknown;
      for (const sub of ex.extension) {
        if (!isRecord(sub)) continue;
        if (sub.url === "type") {
          if (hasCoding(sub.valueCodeableConcept, ["MTH", "NMTH", "ADOPTM"])) role = "mother";
          else if (hasCoding(sub.valueCodeableConcept, ["FTH", "NFTH", "ADOPTF"])) role = "father";
        } else if (sub.url === "reference") {
          ref = sub.valueReference;
        }
      }
      if (role && ref) {
        info.r4ParentRefs.push({ role, ref });
      } else {
        clinicalUnmapped.push({
          ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
          resourceType,
          path: "extension[family-member-history-genetics-parent]",
          reason: "Unrecognized or incomplete family-member-history-genetics-parent extension",
        });
      }
      continue;
    }

    if (!strict) {
      if (url === R4_GENETICS_SIBLING_EXT) {
        clinicalUnmapped.push({
          ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
          resourceType,
          path: "extension[family-member-history-genetics-sibling]",
          reason: "FHIR R4 family-member-history-genetics-sibling extension cannot be represented directly without shared parent nodes",
        });
      } else if (url === R4_GENETICS_OBS_EXT) {
        clinicalUnmapped.push({
          ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
          resourceType,
          path: "extension[family-member-history-genetics-observation]",
          reason: "FHIR R4 family-member-history-genetics-observation extension not mapped by genetic-pedigree",
        });
      } else {
        clinicalUnmapped.push({
          ...(entryIndex !== undefined && entryIndex >= 0 ? { entryIndex } : {}),
          resourceType,
          path: `extension[${i}]`,
          reason: `Extension "${url}" not carried by genetic-pedigree compact model`,
        });
      }
    }
  }

  return info;
}

interface ParsedFmhCondition {
  code: Shc2GeneticPedigreeCodeableConcept;
  contributedToDeath?: boolean;
  onsetAge?: number;
}

interface ExtractedRelative {
  sourceEntryIndex: number; // >=0 for top-level entry, or List entryIndex if contained
  isContained: boolean;
  containedId?: string;
  containerResource?: FhirResource;
  resource: FhirResource;
  originalIndex?: number;
  assignedIndex: number;
  status: FamilyHistoryStatus;
  relationship: Shc2GeneticPedigreeCodeableConcept;
  sex: AdministrativeGender;
  birthYear?: number;
  birthYearStr?: string;
  vitalStatus: "living" | "deceased" | "unknown";
  ageYears?: number;
  deceasedYear?: number;
  deceasedYearStr?: string;
  motherIndex?: number;
  fatherIndex?: number;
  adopted?: boolean;
  twinGroup?: number;
  monozygotic?: boolean;
  consangPartnerIndex?: number;
  memberId?: string;
  displayLabel?: string;
  personFamily?: string;
  personGiven: string[];
  variants: ParsedVariantData[];
  conditions: ParsedFmhCondition[];
  r4ParentRefs: Array<{ role: "mother" | "father"; ref: unknown }>;
  originalDate?: string;
}

/**
 * Projects a FHIR R4 Bundle (closed `shc2-genetic-pedigree-bundle` or upstream FHIR R4 / mCODE /
 * Genomics Reporting Bundle) into closed `Shc2GeneticPedigreeCardContents` conforming to the closed genetic-pedigree profiles.
 */
export function fromBundle(
  bundle: unknown,
  opts?: GeneticPedigreeFromBundleOptions,
): FromBundleResult<Shc2GeneticPedigreeCardContents> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  const strict = opts?.strict === true || (opts?.strict !== false && declaresClosedPedigreeProfile(bundle));
  const refMap = buildBundleRefMap(bundle);
  const scopeCheck = validatePedigreePatientScope(refMap, !strict);
  if (!scopeCheck.ok) {
    throw new Error(scopeCheck.reason);
  }
  checkSafetyExtensions(bundle, { codecName: "genetic-pedigree" });
  const scope = scopeCheck.scope;

  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const mappedEntries = new Set<number>();
  const skippedEntries = new Set<number>();

  // 0. Optional Bundle.identifier and Bundle.timestamp
  const bundleIdentifier = extractIdentifier(bundle.identifier);
  const bundleTimestamp = isValidFhirInstant(bundle.timestamp) ? bundle.timestamp : undefined;

  // 1. Locate proband Patient (optional in minimal upstream FMH-only bundles -> synthesize unknown proband if absent in non-strict)
  const patEntry = scope.primaryPatient;
  if (strict && !patEntry) {
    throw new Error("Closed SHC2 genetic-pedigree Bundle requires a proband Patient entry");
  }

  let probandName: Shc2GeneticPedigreeHumanName | undefined;
  let probandGender: AdministrativeGender = "unknown";
  let probandBirthYear: number | undefined;
  let probandBirthYearStr: string | undefined;
  let probandVital: "living" | "deceased" | "unknown" = "unknown";
  let probandDeceasedYear: number | undefined;
  let probandDeceasedYearStr: string | undefined;
  let probandExt: RawMemberExtInfo = { personGiven: [], variants: [], r4ParentRefs: [] };

  if (patEntry) {
    const pRes = patEntry.resource;
    mappedEntries.add(patEntry.entryIndex);
    checkResourceNarrative(pRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(pRes, patEntry.entryIndex, structuralIgnored);

    probandExt = parseMemberExtensions(pRes, patEntry.entryIndex, "Patient", strict, clinicalUnmapped);
    if (strict && probandExt.memberIndex !== 0) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "extension[pedigree-member-index]",
        reason: "Proband Patient must have pedigree-member-index = 0 in closed genetic-pedigree profile",
      });
    }

    const hn = extractHumanName(pRes.name, { maxNameBytes: 48, maxGiven: 4, stripControlChars: true });
    // Allow family up to 64 B (extractHumanName used 48 for given)
    const family64 = Array.isArray(pRes.name) && isRecord(pRes.name[0])
      ? sanitizeText(pRes.name[0].family, { maxBytes: 64, stripControlChars: true })
      : hn.family;
    const finalFamily = family64 ?? hn.family;
    if (finalFamily || (hn.given && hn.given.length > 0)) {
      probandName = {
        ...(finalFamily ? { family: finalFamily } : {}),
        ...(hn.given && hn.given.length > 0 ? { given: hn.given } : {}),
      };
    }

    if (typeof pRes.gender === "string" && VALID_GENDERS.has(pRes.gender as AdministrativeGender)) {
      probandGender = pRes.gender as AdministrativeGender;
    } else {
      probandGender = "unknown";
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "gender",
        reason: `Patient.gender is ${typeof pRes.gender === "string" ? `"${pRes.gender}"` : "missing"}; defaulted to "unknown"`,
      });
    }

    if (pRes.birthDate !== undefined) {
      const yr = extractYearString(pRes.birthDate, strict);
      if (yr.year !== undefined && yr.yearStr) {
        probandBirthYear = yr.year;
        probandBirthYearStr = yr.yearStr;
        if (yr.truncatedDate) {
          clinicalUnmapped.push({
            entryIndex: patEntry.entryIndex,
            resourceType: "Patient",
            path: "birthDate",
            reason: `Patient.birthDate "${yr.truncatedDate}" truncated to 4-digit birth year "${yr.yearStr}" (genetic-pedigree stores birth years only)`,
          });
        }
      } else {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "birthDate",
          reason: yr.error ?? "Invalid Patient.birthDate",
        });
      }
    }

    if (pRes.deceasedBoolean !== undefined && pRes.deceasedDateTime !== undefined) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "deceased[x]",
        reason: "Patient has both deceasedBoolean and deceasedDateTime",
      });
    } else if (typeof pRes.deceasedBoolean === "boolean") {
      probandVital = pRes.deceasedBoolean ? "deceased" : "living";
    } else if (pRes.deceasedDateTime !== undefined) {
      probandVital = "deceased";
      const yr = extractYearString(pRes.deceasedDateTime, strict);
      if (yr.year !== undefined && yr.yearStr) {
        if (
          probandBirthYear !== undefined &&
          (yr.year < probandBirthYear || yr.year - probandBirthYear > MAX_LIFE_SPAN)
        ) {
          clinicalUnmapped.push({
            entryIndex: patEntry.entryIndex,
            resourceType: "Patient",
            path: "deceasedDateTime",
            reason: `Patient deceased year ${yr.year} incompatible with birth year ${probandBirthYear}; recorded as deceasedBoolean=true`,
          });
        } else {
          probandDeceasedYear = yr.year;
          probandDeceasedYearStr = yr.yearStr;
          if (yr.truncatedDate) {
            clinicalUnmapped.push({
              entryIndex: patEntry.entryIndex,
              resourceType: "Patient",
              path: "deceasedDateTime",
              reason: `Patient.deceasedDateTime "${yr.truncatedDate}" truncated to 4-digit year "${yr.yearStr}"`,
            });
          }
        }
      } else {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "deceasedDateTime",
          reason: yr.error ?? "Invalid Patient.deceasedDateTime",
        });
      }
    }

    if (!strict) {
      if (Array.isArray(pRes.identifier) && pRes.identifier.length > 0) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "identifier",
          reason: "Patient.identifier not carried by genetic-pedigree compact model",
        });
      }
      if (Array.isArray(pRes.telecom) && pRes.telecom.length > 0) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "telecom",
          reason: "Patient.telecom not carried by genetic-pedigree compact model",
        });
      }
      if (Array.isArray(pRes.address) && pRes.address.length > 0) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "address",
          reason: "Patient.address not carried by genetic-pedigree compact model",
        });
      }
      if (Array.isArray(pRes.contact) && pRes.contact.length > 0) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "contact",
          reason: "Patient.contact not carried by genetic-pedigree compact model",
        });
      }
      if (Array.isArray(pRes.communication) && pRes.communication.length > 0) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "communication",
          reason: "Patient.communication not carried by genetic-pedigree compact model",
        });
      }
      if (pRes.active === false) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "active",
          reason: "Patient.active is false (not carried by genetic-pedigree compact model)",
        });
      }
    }
  }

  // 2. Locate optional Pedigree Group
  const groupEntry = refMap.entries.find((e) => e.resourceType === "Group" && isPedigreeGroup(e.resource));
  let groupRecordedDate: string | undefined;
  let groupIndication: string | undefined;
  let groupAncestryNotes: string | undefined;
  let groupCounselorEntryIdx: number | undefined;
  let groupOrgEntryIdx: number | undefined;

  if (groupEntry) {
    const gRes = groupEntry.resource;
    mappedEntries.add(groupEntry.entryIndex);
    checkResourceNarrative(gRes, groupEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(gRes, groupEntry.entryIndex, structuralIgnored);

    if (Array.isArray(gRes.extension)) {
      for (const ex of gRes.extension) {
        if (!isRecord(ex) || typeof ex.url !== "string") continue;
        if (ex.url === `${EXT_PREFIX}pedigree-recorded-date`) {
          const d = extractIsoDate(ex.valueDate, 1900, 2079);
          if (d && isValidPedigreeDate(d)) {
            groupRecordedDate = d;
          } else {
            clinicalUnmapped.push({
              entryIndex: groupEntry.entryIndex,
              resourceType: "Group",
              path: "extension[pedigree-recorded-date]",
              reason: "Invalid pedigree-recorded-date (must be YYYY-MM-DD in 1900-01-01..2079-06-06)",
            });
          }
        } else if (ex.url === `${EXT_PREFIX}pedigree-indication`) {
          const full = sanitizeText(ex.valueString, { stripControlChars: true });
          if (full) {
            if (utf8ByteLength(full) > 240) {
              groupIndication = truncateUtf8(full, 240).trim() || undefined;
              clinicalUnmapped.push({
                entryIndex: groupEntry.entryIndex,
                resourceType: "Group",
                path: "extension[pedigree-indication]",
                reason: "pedigree-indication exceeded 240 UTF-8 bytes and was truncated",
              });
            } else {
              groupIndication = full;
            }
          }
        } else if (ex.url === `${EXT_PREFIX}pedigree-ancestry-notes`) {
          const full = sanitizeText(ex.valueString, { stripControlChars: true });
          if (full) {
            if (utf8ByteLength(full) > 240) {
              groupAncestryNotes = truncateUtf8(full, 240).trim() || undefined;
              clinicalUnmapped.push({
                entryIndex: groupEntry.entryIndex,
                resourceType: "Group",
                path: "extension[pedigree-ancestry-notes]",
                reason: "pedigree-ancestry-notes exceeded 240 UTF-8 bytes and was truncated",
              });
            } else {
              groupAncestryNotes = full;
            }
          }
        } else if (ex.url === `${EXT_PREFIX}pedigree-counselor`) {
          const target = refMap.resolve(ex.valueReference, gRes);
          if (target && target.resourceType === "Practitioner" && target.entryIndex >= 0) {
            groupCounselorEntryIdx = target.entryIndex;
          }
        }
      }
    }

    if (gRes.managingEntity) {
      const me = refMap.resolve(gRes.managingEntity, gRes);
      if (me && me.entryIndex >= 0) {
        if (me.resourceType === "Organization") groupOrgEntryIdx = me.entryIndex;
        else if (me.resourceType === "Practitioner" && groupCounselorEntryIdx === undefined) {
          groupCounselorEntryIdx = me.entryIndex;
        }
      }
    }
  }

  // 3. Collect all FamilyMemberHistory resources (top-level + contained in List when non-strict)
  interface RawFmhItem {
    entryIndex: number;
    isContained: boolean;
    containedId?: string;
    containerResource?: FhirResource;
    resource: FhirResource;
  }
  const rawFmhs: RawFmhItem[] = [];
  const handledListEntries = new Set<number>();

  for (const e of refMap.entries) {
    if (e.resourceType === "FamilyMemberHistory") {
      rawFmhs.push({ entryIndex: e.entryIndex, isContained: false, resource: e.resource });
    } else if (!strict && e.resourceType === "List" && Array.isArray(e.resource.contained)) {
      const listFmhs = e.resource.contained.filter(
        (c): c is FhirResource => isRecord(c) && c.resourceType === "FamilyMemberHistory",
      );
      if (listFmhs.length > 0) {
        handledListEntries.add(e.entryIndex);
        mappedEntries.add(e.entryIndex);
        checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
        recordStructuralMeta(e.resource, e.entryIndex, structuralIgnored);
        // Log any non-FMH List.entry items (e.g. external Condition/family-history references)
        const containedIds = new Set(
          listFmhs.map((f) => (typeof f.id === "string" ? `#${f.id}` : "")).filter(Boolean),
        );
        if (Array.isArray(e.resource.entry)) {
          for (let li = 0; li < e.resource.entry.length; li++) {
            const le = e.resource.entry[li];
            const ref = isRecord(le) && isRecord(le.item) && typeof le.item.reference === "string" ? le.item.reference : "";
            if (ref && !containedIds.has(ref)) {
              clinicalUnmapped.push({
                entryIndex: e.entryIndex,
                resourceType: "List",
                path: `entry[${li}].item`,
                reason: `Non-FamilyMemberHistory List item "${ref}" not carried by genetic-pedigree compact model`,
                ...(isRecord(le) && isRecord(le.item) && typeof le.item.display === "string"
                  ? { summary: le.item.display }
                  : {}),
              });
            }
          }
        }
        for (const f of listFmhs) {
          rawFmhs.push({
            entryIndex: e.entryIndex,
            isContained: true,
            containedId: typeof f.id === "string" ? f.id : undefined,
            containerResource: e.resource,
            resource: f,
          });
        }
      }
    }
  }

  // 4. Parse FamilyMemberHistory items
  const extractedRelatives: ExtractedRelative[] = [];
  const seenDates: string[] = [];
  if (groupRecordedDate) seenDates.push(groupRecordedDate);
  if (bundleTimestamp) {
    const bd = extractIsoDate(bundleTimestamp, 1900, 2079);
    if (bd && isValidPedigreeDate(bd)) seenDates.push(bd);
  }

  for (const item of rawFmhs) {
    const res = item.resource;
    const eIdx = item.entryIndex;

    if (!item.isContained) {
      checkResourceNarrative(res, eIdx, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(res, eIdx, structuralIgnored);
    }

    // Status check (entered-in-error excluded!)
    if (typeof res.status !== "string" || !VALID_FMH_STATUSES.has(res.status as FamilyHistoryStatus)) {
      if (!item.isContained) skippedEntries.add(eIdx);
      clinicalUnmapped.push({
        entryIndex: eIdx,
        resourceType: "FamilyMemberHistory",
        path: "status",
        reason: `FamilyMemberHistory.status "${String(res.status ?? "missing")}" is disallowed (must be completed, partial, or health-unknown); excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const fmhStatus = res.status as FamilyHistoryStatus;

    // Relationship check
    const relCc = extractCodeableConcept(res.relationship, CC_OPTS);
    if (!relCc) {
      if (!item.isContained) skippedEntries.add(eIdx);
      clinicalUnmapped.push({
        entryIndex: eIdx,
        resourceType: "FamilyMemberHistory",
        path: "relationship",
        reason: "FamilyMemberHistory missing valid relationship; excluded",
        summary: summarizeResource(res),
      });
      continue;
    }
    if (hasCoding(relCc, ["ONESELF"], ROLE_SYS) || hasCoding(relCc, ["ONESELF"])) {
      if (!item.isContained) skippedEntries.add(eIdx);
      clinicalUnmapped.push({
        entryIndex: eIdx,
        resourceType: "FamilyMemberHistory",
        path: "relationship",
        reason: "FamilyMemberHistory cannot have relationship ONESELF (proband is Patient); excluded",
        summary: summarizeResource(res),
      });
      continue;
    }

    // Cap at 47 relatives
    if (extractedRelatives.length >= MAX_RELATIVES) {
      if (!item.isContained) skippedEntries.add(eIdx);
      clinicalUnmapped.push({
        entryIndex: eIdx,
        resourceType: "FamilyMemberHistory",
        reason: `Exceeded genetic-pedigree maximum of ${MAX_RELATIVES} non-proband relatives; excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }

    // Sex check
    let sex: AdministrativeGender = "unknown";
    const sexCc = extractCodeableConcept(res.sex, CC_OPTS);
    const sexCode = sexCc?.coding?.find((c) => !c.system || c.system === GENDER_SYS)?.code;
    if (sexCode && VALID_GENDERS.has(sexCode as AdministrativeGender)) {
      sex = sexCode as AdministrativeGender;
    } else if (strict) {
      if (!item.isContained) skippedEntries.add(eIdx);
      clinicalUnmapped.push({
        entryIndex: eIdx,
        resourceType: "FamilyMemberHistory",
        path: "sex",
        reason: "FamilyMemberHistory.sex is required (administrative-gender coding) in closed genetic-pedigree profile",
        summary: summarizeResource(res),
      });
      continue;
    } else if (res.sex !== undefined) {
      clinicalUnmapped.push({
        entryIndex: eIdx,
        resourceType: "FamilyMemberHistory",
        path: "sex",
        reason: `Unrecognized FamilyMemberHistory.sex "${codeableConceptLabel(res.sex) ?? ""}"; defaulted to "unknown"`,
      });
    }

    // Date (optional in closed profile; must match Group pedigree-recorded-date presence & value)
    let originalDate: string | undefined;
    if (res.date !== undefined) {
      const d = extractIsoDate(res.date, 1900, 2079);
      if (d && isValidPedigreeDate(d)) {
        originalDate = d;
        seenDates.push(d);
      } else if (strict) {
        clinicalUnmapped.push({
          entryIndex: eIdx,
          resourceType: "FamilyMemberHistory",
          path: "date",
          reason: `Invalid FamilyMemberHistory.date "${String(res.date)}" in closed genetic-pedigree profile`,
        });
      }
    }

    // Extensions
    const extInfo = parseMemberExtensions(res, eIdx, "FamilyMemberHistory", strict, clinicalUnmapped);

    // Birth year (bornString or bornDate)
    let birthYear: number | undefined;
    let birthYearStr: string | undefined;
    const rawBorn = res.bornString ?? (!strict ? res.bornDate : undefined);
    if (rawBorn !== undefined) {
      const yr = extractYearString(rawBorn, strict);
      if (yr.year !== undefined && yr.yearStr) {
        birthYear = yr.year;
        birthYearStr = yr.yearStr;
        if (yr.truncatedDate) {
          clinicalUnmapped.push({
            entryIndex: eIdx,
            resourceType: "FamilyMemberHistory",
            path: res.bornString !== undefined ? "bornString" : "bornDate",
            reason: `Relative birth date "${yr.truncatedDate}" truncated to 4-digit birth year "${yr.yearStr}"`,
          });
        }
      } else {
        clinicalUnmapped.push({
          entryIndex: eIdx,
          resourceType: "FamilyMemberHistory",
          path: res.bornString !== undefined ? "bornString" : "bornDate",
          reason: yr.error ?? "Invalid birth year",
        });
      }
    } else if (!strict && res.bornPeriod !== undefined) {
      clinicalUnmapped.push({
        entryIndex: eIdx,
        resourceType: "FamilyMemberHistory",
        path: "bornPeriod",
        reason: "FamilyMemberHistory.bornPeriod not carried by genetic-pedigree compact model",
      });
    }

    // Age & vital status
    let vitalStatus: "living" | "deceased" | "unknown" = "unknown";
    let ageYears: number | undefined;
    let deceasedYear: number | undefined;
    let deceasedYearStr: string | undefined;

    if (res.ageAge !== undefined) {
      const a = extractAgeYears(res.ageAge, "FamilyMemberHistory.ageAge", strict);
      if (a.age !== undefined) {
        ageYears = a.age;
      } else {
        clinicalUnmapped.push({
          entryIndex: eIdx,
          resourceType: "FamilyMemberHistory",
          path: "ageAge",
          reason: a.error ?? "Invalid FamilyMemberHistory.ageAge",
        });
      }
    } else if (extInfo.ageYearsExt !== undefined) {
      ageYears = extInfo.ageYearsExt;
    } else if (!strict && (res.ageRange !== undefined || res.ageString !== undefined)) {
      clinicalUnmapped.push({
        entryIndex: eIdx,
        resourceType: "FamilyMemberHistory",
        path: res.ageRange !== undefined ? "ageRange" : "ageString",
        reason: "Non-Age FamilyMemberHistory.age[x] not carried by genetic-pedigree compact model",
      });
    }

    if (typeof res.deceasedBoolean === "boolean") {
      vitalStatus = res.deceasedBoolean ? "deceased" : "living";
      if (res.deceasedBoolean) ageYears = undefined;
    } else if (res.deceasedAge !== undefined) {
      vitalStatus = "deceased";
      const da = extractAgeYears(res.deceasedAge, "FamilyMemberHistory.deceasedAge", strict);
      if (da.age !== undefined) {
        ageYears = da.age;
      } else {
        ageYears = undefined;
        clinicalUnmapped.push({
          entryIndex: eIdx,
          resourceType: "FamilyMemberHistory",
          path: "deceasedAge",
          reason: da.error ?? "Invalid FamilyMemberHistory.deceasedAge",
        });
      }
      if (extInfo.deceasedYearExt !== undefined) {
        deceasedYear = extInfo.deceasedYearExt;
        deceasedYearStr = String(extInfo.deceasedYearExt);
      }
    } else if (res.deceasedDate !== undefined) {
      vitalStatus = "deceased";
      ageYears = undefined;
      const dy = extractYearString(res.deceasedDate, strict);
      if (dy.year !== undefined && dy.yearStr) {
        deceasedYear = dy.year;
        deceasedYearStr = dy.yearStr;
        if (dy.truncatedDate) {
          clinicalUnmapped.push({
            entryIndex: eIdx,
            resourceType: "FamilyMemberHistory",
            path: "deceasedDate",
            reason: `FamilyMemberHistory.deceasedDate "${dy.truncatedDate}" truncated to 4-digit year "${dy.yearStr}"`,
          });
        }
      } else {
        clinicalUnmapped.push({
          entryIndex: eIdx,
          resourceType: "FamilyMemberHistory",
          path: "deceasedDate",
          reason: dy.error ?? "Invalid FamilyMemberHistory.deceasedDate",
        });
      }
    } else if (!strict && (res.deceasedRange !== undefined || res.deceasedString !== undefined)) {
      vitalStatus = "deceased";
      ageYears = undefined;
      clinicalUnmapped.push({
        entryIndex: eIdx,
        resourceType: "FamilyMemberHistory",
        path: res.deceasedRange !== undefined ? "deceasedRange" : "deceasedString",
        reason: "Non-Age/Date FamilyMemberHistory.deceased[x] mapped to deceasedBoolean=true",
      });
    }

    // Validate deceasedYear vs birthYear
    if (
      deceasedYear !== undefined &&
      birthYear !== undefined &&
      (deceasedYear < birthYear || deceasedYear - birthYear > MAX_LIFE_SPAN)
    ) {
      clinicalUnmapped.push({
        entryIndex: eIdx,
        resourceType: "FamilyMemberHistory",
        path: "deceasedDate",
        reason: `Deceased year ${deceasedYear} incompatible with birth year ${birthYear}; deceased year omitted`,
      });
      deceasedYear = undefined;
      deceasedYearStr = undefined;
    }

    // Conditions (0..8)
    const conditions: ParsedFmhCondition[] = [];
    if (Array.isArray(res.condition)) {
      // If any condition has contributedToDeath: true and vitalStatus is unknown (e.g. R4 Father example), infer deceased!
      const anyContributed = res.condition.some((c) => isRecord(c) && c.contributedToDeath === true);
      if (!strict && anyContributed && vitalStatus === "unknown") {
        vitalStatus = "deceased";
        ageYears = undefined;
      }

      for (let ci = 0; ci < res.condition.length; ci++) {
        const rawC = res.condition[ci];
        if (!isRecord(rawC)) continue;
        if (conditions.length >= MAX_CONDITIONS) {
          clinicalUnmapped.push({
            entryIndex: eIdx,
            resourceType: "FamilyMemberHistory",
            path: `condition[${ci}]`,
            reason: `Relative has more than ${MAX_CONDITIONS} conditions; extra condition excluded`,
            summary: codeableConceptLabel(rawC.code),
          });
          continue;
        }
        const cCode = extractCodeableConcept(rawC.code, CC_OPTS);
        if (!cCode) {
          clinicalUnmapped.push({
            entryIndex: eIdx,
            resourceType: "FamilyMemberHistory",
            path: `condition[${ci}].code`,
            reason: "FamilyMemberHistory.condition missing valid code; excluded",
          });
          continue;
        }

        let onsetAge: number | undefined;
        if (rawC.onsetAge !== undefined) {
          const oa = extractAgeYears(rawC.onsetAge, `FamilyMemberHistory.condition[${ci}].onsetAge`, strict);
          if (oa.age !== undefined) {
            if (ageYears !== undefined && oa.age > ageYears) {
              clinicalUnmapped.push({
                entryIndex: eIdx,
                resourceType: "FamilyMemberHistory",
                path: `condition[${ci}].onsetAge`,
                reason: `Condition onsetAge (${oa.age} yr) exceeds relative age (${ageYears} yr); onsetAge omitted`,
              });
            } else {
              onsetAge = oa.age;
            }
          } else {
            clinicalUnmapped.push({
              entryIndex: eIdx,
              resourceType: "FamilyMemberHistory",
              path: `condition[${ci}].onsetAge`,
              reason: oa.error ?? "Invalid condition onsetAge",
            });
          }
        } else if (
          !strict &&
          (rawC.onsetRange !== undefined || rawC.onsetPeriod !== undefined || rawC.onsetString !== undefined)
        ) {
          clinicalUnmapped.push({
            entryIndex: eIdx,
            resourceType: "FamilyMemberHistory",
            path: `condition[${ci}].onset[x]`,
            reason: "Non-Age condition onset[x] not carried by genetic-pedigree compact model",
          });
        }

        let contributedToDeath: boolean | undefined;
        if (rawC.contributedToDeath === true) {
          if (vitalStatus === "deceased") {
            contributedToDeath = true;
          } else {
            clinicalUnmapped.push({
              entryIndex: eIdx,
              resourceType: "FamilyMemberHistory",
              path: `condition[${ci}].contributedToDeath`,
              reason: "contributedToDeath=true conflicts with non-deceased vital status; omitted",
            });
          }
        }

        if (!strict) {
          if (rawC.outcome !== undefined) {
            clinicalUnmapped.push({
              entryIndex: eIdx,
              resourceType: "FamilyMemberHistory",
              path: `condition[${ci}].outcome`,
              reason: "FamilyMemberHistory.condition.outcome not carried by genetic-pedigree compact model",
              summary: codeableConceptLabel(rawC.outcome),
            });
          }
          if (Array.isArray(rawC.note) && rawC.note.length > 0) {
            const preview = rawC.note
              .map((n) => (isRecord(n) && typeof n.text === "string" ? n.text.trim() : ""))
              .filter(Boolean)
              .join("; ");
            clinicalUnmapped.push({
              entryIndex: eIdx,
              resourceType: "FamilyMemberHistory",
              path: `condition[${ci}].note`,
              reason: "FamilyMemberHistory.condition.note not carried by genetic-pedigree compact model",
              ...(preview ? { summary: truncateUtf8(preview, 140) } : {}),
            });
          }
        }

        conditions.push({
          code: cCode,
          ...(contributedToDeath ? { contributedToDeath: true } : {}),
          ...(onsetAge !== undefined ? { onsetAge } : {}),
        });
      }
    }

    // Name & displayLabel consistency
    let displayLabel = extInfo.displayLabel;
    if (typeof res.name === "string" && res.name.trim()) {
      const cleanName = sanitizeText(res.name, { stripControlChars: true });
      if (cleanName && !displayLabel && !extInfo.personFamily && extInfo.personGiven.length === 0) {
        if (utf8ByteLength(cleanName) > 64) {
          displayLabel = truncateUtf8(cleanName, 64).trim() || undefined;
          clinicalUnmapped.push({
            entryIndex: eIdx,
            resourceType: "FamilyMemberHistory",
            path: "name",
            reason: "FamilyMemberHistory.name exceeded 64 UTF-8 bytes and was truncated",
          });
        } else {
          displayLabel = cleanName;
        }
      }
    }

    // Check FMH.note[] against deterministic variant finding notes
    if (Array.isArray(res.note) && res.note.length > 0) {
      const expectedNotes = extInfo.variants.map(formatVariantNote);
      const exactMatch =
        res.note.length === expectedNotes.length &&
        res.note.every(
          (n, ni) => isRecord(n) && typeof n.text === "string" && n.text === expectedNotes[ni],
        );
      if (!exactMatch) {
        const preview = res.note
          .map((n) => (isRecord(n) && typeof n.text === "string" ? n.text.trim() : ""))
          .filter(Boolean)
          .join("; ");
        clinicalUnmapped.push({
          entryIndex: eIdx,
          resourceType: "FamilyMemberHistory",
          path: "note",
          reason:
            "FamilyMemberHistory.note carries non-variant free text (genetic-pedigree reserves FMH.note for deterministic genetic variant summaries)",
          ...(preview ? { summary: truncateUtf8(preview, 140) } : {}),
        });
      }
    }

    // Log other unmapped FMH fields in non-strict mode
    if (!strict) {
      if (res.estimatedAge !== undefined) {
        clinicalUnmapped.push({
          entryIndex: eIdx,
          resourceType: "FamilyMemberHistory",
          path: "estimatedAge",
          reason: "FamilyMemberHistory.estimatedAge not carried by genetic-pedigree compact model",
        });
      }
      if (res.dataAbsentReason !== undefined) {
        clinicalUnmapped.push({
          entryIndex: eIdx,
          resourceType: "FamilyMemberHistory",
          path: "dataAbsentReason",
          reason: "FamilyMemberHistory.dataAbsentReason not carried by genetic-pedigree compact model",
          summary: codeableConceptLabel(res.dataAbsentReason),
        });
      }
      if (Array.isArray(res.reasonCode) && res.reasonCode.length > 0) {
        clinicalUnmapped.push({
          entryIndex: eIdx,
          resourceType: "FamilyMemberHistory",
          path: "reasonCode",
          reason: "FamilyMemberHistory.reasonCode not carried by genetic-pedigree compact model",
        });
      }
      if (Array.isArray(res.reasonReference) && res.reasonReference.length > 0) {
        clinicalUnmapped.push({
          entryIndex: eIdx,
          resourceType: "FamilyMemberHistory",
          path: "reasonReference",
          reason: "FamilyMemberHistory.reasonReference not carried by genetic-pedigree compact model",
        });
      }
      if (Array.isArray(res.identifier) && res.identifier.length > 0) {
        structuralIgnored.push({
          entryIndex: eIdx,
          resourceType: "FamilyMemberHistory",
          path: "identifier",
          reason: "FamilyMemberHistory.identifier ignored (not carried by genetic-pedigree compact model)",
        });
      }
      if (Array.isArray(res.instantiatesUri) || Array.isArray(res.instantiatesCanonical)) {
        structuralIgnored.push({
          entryIndex: eIdx,
          resourceType: "FamilyMemberHistory",
          path: res.instantiatesUri ? "instantiatesUri" : "instantiatesCanonical",
          reason: "Questionnaire/protocol instantiation URI ignored",
        });
      }
    }

    if (!item.isContained) {
      mappedEntries.add(eIdx);
    }

    extractedRelatives.push({
      sourceEntryIndex: eIdx,
      isContained: item.isContained,
      containedId: item.containedId,
      containerResource: item.containerResource,
      resource: res,
      originalIndex: extInfo.memberIndex,
      assignedIndex: 0, // assigned below
      status: fmhStatus,
      relationship: relCc,
      sex,
      birthYear,
      birthYearStr,
      vitalStatus,
      ageYears,
      deceasedYear,
      deceasedYearStr,
      motherIndex: extInfo.motherIndex,
      fatherIndex: extInfo.fatherIndex,
      adopted: extInfo.adopted,
      twinGroup: extInfo.twinGroup,
      monozygotic: extInfo.monozygotic,
      consangPartnerIndex: extInfo.consangPartnerIndex,
      memberId: extInfo.memberId,
      displayLabel,
      personFamily: extInfo.personFamily,
      personGiven: extInfo.personGiven,
      variants: extInfo.variants,
      conditions,
      r4ParentRefs: extInfo.r4ParentRefs,
      originalDate,
    });
  }

  if (extractedRelatives.length === 0 && !groupEntry) {
    if (strict && clinicalUnmapped.length > 0) {
      const preview = clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      throw new FromBundleStrictError(
        `Strict SHC2 genetic-pedigree projection refused (${clinicalUnmapped.length} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${preview}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
    throw new Error("Bundle contains no valid FamilyMemberHistory or pedigree Group resources for genetic-pedigree");
  }

  // 5. Assign contiguous pedigree-member-index 1..N-1 (preserving exact input indices if valid & contiguous)
  const totalMembers = 1 + extractedRelatives.length;
  const origIndicesValid =
    extractedRelatives.every(
      (r) =>
        r.originalIndex !== undefined &&
        r.originalIndex >= 1 &&
        r.originalIndex < totalMembers,
    ) && new Set(extractedRelatives.map((r) => r.originalIndex)).size === extractedRelatives.length;

  if (origIndicesValid) {
    extractedRelatives.sort((a, b) => a.originalIndex! - b.originalIndex!);
    for (const r of extractedRelatives) {
      r.assignedIndex = r.originalIndex!;
    }
  } else {
    if (strict && extractedRelatives.length > 0) {
      clinicalUnmapped.push({
        resourceType: "FamilyMemberHistory",
        path: "extension[pedigree-member-index]",
        reason: "Non-contiguous or missing pedigree-member-index values in closed SHC2 genetic-pedigree profile",
      });
    }
    // Build old->new remapping if any partial original indices existed
    const oldToNew = new Map<number, number>([[0, 0]]);
    for (let i = 0; i < extractedRelatives.length; i++) {
      const r = extractedRelatives[i]!;
      r.assignedIndex = i + 1;
      if (r.originalIndex !== undefined) oldToNew.set(r.originalIndex, r.assignedIndex);
    }
    const remapIdx = (idx: number | undefined): number | undefined =>
      idx === undefined ? undefined : oldToNew.get(idx);
    probandExt.motherIndex = remapIdx(probandExt.motherIndex);
    probandExt.fatherIndex = remapIdx(probandExt.fatherIndex);
    probandExt.consangPartnerIndex = remapIdx(probandExt.consangPartnerIndex);
    for (const r of extractedRelatives) {
      r.motherIndex = remapIdx(r.motherIndex);
      r.fatherIndex = remapIdx(r.fatherIndex);
      r.consangPartnerIndex = remapIdx(r.consangPartnerIndex);
    }
  }

  // Resolve FHIR R4 family-member-history-genetics-parent references (non-strict)
  if (!strict) {
    const relativeByEntry = new Map<number, ExtractedRelative>();
    const relativeByContained = new Map<string, ExtractedRelative>();
    for (const r of extractedRelatives) {
      if (!r.isContained) {
        relativeByEntry.set(r.sourceEntryIndex, r);
      } else if (r.containedId) {
        relativeByContained.set(`${r.sourceEntryIndex}:#${r.containedId}`, r);
      }
    }
    for (const r of extractedRelatives) {
      for (const pr of r.r4ParentRefs) {
        let targetRel: ExtractedRelative | undefined;
        if (r.isContained && isRecord(pr.ref) && typeof pr.ref.reference === "string" && pr.ref.reference.startsWith("#")) {
          targetRel = relativeByContained.get(`${r.sourceEntryIndex}:${pr.ref.reference}`);
        }
        if (!targetRel) {
          const resolved = refMap.resolve(pr.ref, r.containerResource ?? r.resource);
          if (resolved && resolved.resourceType === "FamilyMemberHistory") {
            if (resolved.entryIndex >= 0) {
              targetRel = relativeByEntry.get(resolved.entryIndex);
            } else if (resolved.id) {
              targetRel = relativeByContained.get(`${r.sourceEntryIndex}:#${resolved.id}`);
            }
          }
        }
        if (!targetRel) {
          clinicalUnmapped.push({
            entryIndex: r.sourceEntryIndex,
            resourceType: "FamilyMemberHistory",
            path: "extension[family-member-history-genetics-parent]",
            reason: `Unresolved parent reference "${isRecord(pr.ref) ? String(pr.ref.reference ?? "") : ""}" in genetics-parent extension`,
          });
          continue;
        }
        if (targetRel.assignedIndex === r.assignedIndex) continue;
        if (pr.role === "mother") {
          if (r.motherIndex === undefined && r.fatherIndex !== targetRel.assignedIndex) {
            r.motherIndex = targetRel.assignedIndex;
          }
        } else {
          if (r.fatherIndex === undefined && r.motherIndex !== targetRel.assignedIndex) {
            r.fatherIndex = targetRel.assignedIndex;
          }
        }
      }
    }
  }

  // Validate graph invariants (bounds, distinct parents, acyclic DAG, twinGroup/monozygotic, unique memberId)
  const graphNodes: Array<{
    entryIndex?: number;
    resourceType: "Patient" | "FamilyMemberHistory";
    motherIndex?: number;
    fatherIndex?: number;
    consangPartnerIndex?: number;
    twinGroup?: number;
    monozygotic?: boolean;
    memberId?: string;
    setMother: (v: number | undefined) => void;
    setFather: (v: number | undefined) => void;
    setConsang: (v: number | undefined) => void;
    setMono: (v: boolean | undefined) => void;
    setMemberId: (v: string | undefined) => void;
  }> = [
    {
      entryIndex: patEntry?.entryIndex,
      resourceType: "Patient",
      motherIndex: probandExt.motherIndex,
      fatherIndex: probandExt.fatherIndex,
      consangPartnerIndex: probandExt.consangPartnerIndex,
      twinGroup: probandExt.twinGroup,
      monozygotic: probandExt.monozygotic,
      memberId: probandExt.memberId,
      setMother: (v) => {
        probandExt.motherIndex = v;
      },
      setFather: (v) => {
        probandExt.fatherIndex = v;
      },
      setConsang: (v) => {
        probandExt.consangPartnerIndex = v;
      },
      setMono: (v) => {
        probandExt.monozygotic = v;
      },
      setMemberId: (v) => {
        probandExt.memberId = v;
      },
    },
    ...extractedRelatives.map((r) => ({
      entryIndex: r.sourceEntryIndex,
      resourceType: "FamilyMemberHistory" as const,
      motherIndex: r.motherIndex,
      fatherIndex: r.fatherIndex,
      consangPartnerIndex: r.consangPartnerIndex,
      twinGroup: r.twinGroup,
      monozygotic: r.monozygotic,
      memberId: r.memberId,
      setMother: (v: number | undefined) => {
        r.motherIndex = v;
      },
      setFather: (v: number | undefined) => {
        r.fatherIndex = v;
      },
      setConsang: (v: number | undefined) => {
        r.consangPartnerIndex = v;
      },
      setMono: (v: boolean | undefined) => {
        r.monozygotic = v;
      },
      setMemberId: (v: string | undefined) => {
        r.memberId = v;
      },
    })),
  ];

  const seenMemberIds = new Set<string>();
  for (let i = 0; i < graphNodes.length; i++) {
    const g = graphNodes[i]!;
    if (g.motherIndex !== undefined && (g.motherIndex < 0 || g.motherIndex >= totalMembers || g.motherIndex === i)) {
      clinicalUnmapped.push({
        ...(g.entryIndex !== undefined ? { entryIndex: g.entryIndex } : {}),
        resourceType: g.resourceType,
        path: "extension[pedigree-mother-index]",
        reason: `Invalid pedigree-mother-index ${g.motherIndex}; omitted`,
      });
      g.motherIndex = undefined;
      g.setMother(undefined);
    }
    if (g.fatherIndex !== undefined && (g.fatherIndex < 0 || g.fatherIndex >= totalMembers || g.fatherIndex === i)) {
      clinicalUnmapped.push({
        ...(g.entryIndex !== undefined ? { entryIndex: g.entryIndex } : {}),
        resourceType: g.resourceType,
        path: "extension[pedigree-father-index]",
        reason: `Invalid pedigree-father-index ${g.fatherIndex}; omitted`,
      });
      g.fatherIndex = undefined;
      g.setFather(undefined);
    }
    if (g.motherIndex !== undefined && g.fatherIndex !== undefined && g.motherIndex === g.fatherIndex) {
      clinicalUnmapped.push({
        ...(g.entryIndex !== undefined ? { entryIndex: g.entryIndex } : {}),
        resourceType: g.resourceType,
        path: "extension[pedigree-father-index]",
        reason: "motherIndex and fatherIndex must be distinct; fatherIndex omitted",
      });
      g.fatherIndex = undefined;
      g.setFather(undefined);
    }
    if (
      g.consangPartnerIndex !== undefined &&
      (g.consangPartnerIndex < 0 || g.consangPartnerIndex >= totalMembers || g.consangPartnerIndex === i)
    ) {
      clinicalUnmapped.push({
        ...(g.entryIndex !== undefined ? { entryIndex: g.entryIndex } : {}),
        resourceType: g.resourceType,
        path: "extension[pedigree-consanguineous-partner-index]",
        reason: `Invalid consanguineous partner index ${g.consangPartnerIndex}; omitted`,
      });
      g.consangPartnerIndex = undefined;
      g.setConsang(undefined);
    }
    if (g.monozygotic && !g.twinGroup) {
      clinicalUnmapped.push({
        ...(g.entryIndex !== undefined ? { entryIndex: g.entryIndex } : {}),
        resourceType: g.resourceType,
        path: "extension[pedigree-monozygotic]",
        reason: "pedigree-monozygotic requires pedigree-twin-group; omitted",
      });
      g.monozygotic = undefined;
      g.setMono(undefined);
    }
    if (g.memberId) {
      if (seenMemberIds.has(g.memberId)) {
        clinicalUnmapped.push({
          ...(g.entryIndex !== undefined ? { entryIndex: g.entryIndex } : {}),
          resourceType: g.resourceType,
          path: "extension[pedigree-member-id]",
          reason: `Duplicate pedigree-member-id "${g.memberId}"; omitted`,
        });
        g.memberId = undefined;
        g.setMemberId(undefined);
      } else {
        seenMemberIds.add(g.memberId);
      }
    }
  }

  if (detectCycle(graphNodes)) {
    if (strict) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: "entry",
        reason: "Pedigree parent graph contains a cycle",
      });
    } else {
      // Break cycles greedily from the end while reporting honestly
      for (let i = graphNodes.length - 1; i >= 0 && detectCycle(graphNodes); i--) {
        const g = graphNodes[i]!;
        if (g.fatherIndex !== undefined) {
          const saved = g.fatherIndex;
          g.fatherIndex = undefined;
          g.setFather(undefined);
          clinicalUnmapped.push({
            ...(g.entryIndex !== undefined ? { entryIndex: g.entryIndex } : {}),
            resourceType: g.resourceType,
            path: "extension[pedigree-father-index]",
            reason: `Removed cyclic parent edge (fatherIndex=${saved}) to preserve acyclic pedigree DAG`,
          });
          if (!detectCycle(graphNodes)) break;
        }
        if (g.motherIndex !== undefined) {
          const saved = g.motherIndex;
          g.motherIndex = undefined;
          g.setMother(undefined);
          clinicalUnmapped.push({
            ...(g.entryIndex !== undefined ? { entryIndex: g.entryIndex } : {}),
            resourceType: g.resourceType,
            path: "extension[pedigree-mother-index]",
            reason: `Removed cyclic parent edge (motherIndex=${saved}) to preserve acyclic pedigree DAG`,
          });
        }
      }
    }
  }

  // 6. Proband Conditions (0..8)
  interface ExtractedProbandCondition {
    entryIndex: number;
    clinicalStatus: ConditionClinicalStatus;
    code: Shc2GeneticPedigreeCodeableConcept;
    onsetAge?: number;
    contributedToDeath?: boolean;
    originalRecordedDate?: string;
  }
  const probandConditions: ExtractedProbandCondition[] = [];

  for (const e of refMap.entries) {
    if (e.resourceType !== "Condition") continue;
    const res = e.resource;
    const subjectOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
    if (!subjectOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }

    // clinicalStatus supports full FHIR R4 condition-clinical enum; verificationStatus must be confirmed
    const clinCc = extractCodeableConcept(res.clinicalStatus, CC_OPTS);
    const clinCoding =
      clinCc?.coding?.find((c) => c.system === COND_CLIN_SYS) ??
      (!strict ? clinCc?.coding?.[0] : undefined);
    const clinCode = clinCoding?.code;
    const verCode = extractCodeableConcept(res.verificationStatus, CC_OPTS)?.coding?.[0]?.code;
    if (!clinCode || !VALID_CONDITION_CLINICAL_STATUSES.has(clinCode as ConditionClinicalStatus)) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: "clinicalStatus",
        reason: `Condition.clinicalStatus is "${clinCode ?? "missing"}" (expected FHIR R4 condition-clinical: active|recurrence|relapse|inactive|remission|resolved); excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }
    const clinicalStatus = clinCode as ConditionClinicalStatus;
    if (verCode !== "confirmed") {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: "verificationStatus",
        reason: `Condition.verificationStatus is "${verCode ?? "missing"}" (genetic-pedigree hardcodes verificationStatus: 'confirmed' and cannot represent unconfirmed/refuted conditions); excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }

    if (probandConditions.length >= MAX_CONDITIONS) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        reason: `Proband exceeds genetic-pedigree maximum of ${MAX_CONDITIONS} Conditions; excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }

    const codeCc = extractCodeableConcept(res.code, CC_OPTS);
    if (!codeCc) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: "code",
        reason: "Proband Condition missing valid code; excluded",
      });
      continue;
    }

    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);

    let onsetAge: number | undefined;
    if (res.onsetAge !== undefined) {
      const oa = extractAgeYears(res.onsetAge, "Condition.onsetAge", strict);
      if (oa.age !== undefined) {
        if (probandExt.ageYearsExt !== undefined && oa.age > probandExt.ageYearsExt) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Condition",
            path: "onsetAge",
            reason: `Condition.onsetAge (${oa.age} yr) exceeds proband age (${probandExt.ageYearsExt} yr); onsetAge omitted`,
          });
        } else {
          onsetAge = oa.age;
        }
      } else {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "onsetAge",
          reason: oa.error ?? "Invalid Condition.onsetAge",
        });
      }
    } else if (!strict && (res.onsetDateTime !== undefined || res.onsetPeriod !== undefined || res.onsetString !== undefined)) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: res.onsetDateTime !== undefined ? "onsetDateTime" : res.onsetPeriod !== undefined ? "onsetPeriod" : "onsetString",
        reason: "Non-Age Condition.onset[x] not carried by genetic-pedigree compact model",
      });
    }

    let contributedToDeath: boolean | undefined;
    if (Array.isArray(res.extension)) {
      for (const ex of res.extension) {
        if (isRecord(ex) && ex.url === `${EXT_PREFIX}pedigree-contributed-to-death` && ex.valueBoolean === true) {
          if (probandVital === "deceased") {
            contributedToDeath = true;
          } else {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Condition",
              path: "extension[pedigree-contributed-to-death]",
              reason: "pedigree-contributed-to-death=true requires deceased proband; omitted",
            });
          }
        }
      }
    }

    let origRecDate: string | undefined;
    if (res.recordedDate !== undefined) {
      const rd = extractIsoDate(res.recordedDate, 1900, 2079);
      if (rd && isValidPedigreeDate(rd)) {
        origRecDate = rd;
        seenDates.push(rd);
      } else if (strict) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "recordedDate",
          reason: `Invalid Condition.recordedDate "${String(res.recordedDate)}" in closed genetic-pedigree profile`,
        });
      }
    }

    if (!strict) {
      for (const extraField of ["severity", "bodySite", "stage", "evidence", "note", "abatementDateTime"]) {
        if (res[extraField] !== undefined) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "Condition",
            path: extraField,
            reason: `Condition.${extraField} not carried by genetic-pedigree compact model`,
          });
        }
      }
    }

    mappedEntries.add(e.entryIndex);
    probandConditions.push({
      entryIndex: e.entryIndex,
      clinicalStatus,
      code: codeCc,
      onsetAge,
      contributedToDeath,
      originalRecordedDate: origRecDate,
    });
  }

  // 7. Index linked DiagnosticImplication Observations (for upstream Genomics Reporting 3.0.0)
  const diagImpByVariantEntry = new Map<number, { entry: IndexedBundleEntry; sigComp: FhirResource }>();
  if (!strict) {
    for (const e of refMap.entries) {
      if (!isDiagnosticImplicationObs(e.resource)) continue;
      if (e.resource.status !== "final" || !isResourceSubjectValid(e.resource, refMap, scope)) continue;
      const sigComp = Array.isArray(e.resource.component)
        ? e.resource.component.find((c): c is FhirResource => isRecord(c) && hasCoding(c.code, ["53037-8"]))
        : undefined;
      if (!sigComp || !Array.isArray(e.resource.derivedFrom)) continue;
      for (const df of e.resource.derivedFrom) {
        const target = refMap.resolve(df, e.resource);
        if (target && target.entryIndex >= 0 && isVariantObservation(target.resource)) {
          if (!diagImpByVariantEntry.has(target.entryIndex)) {
            diagImpByVariantEntry.set(target.entryIndex, { entry: e, sigComp });
          }
        }
      }
    }
  }

  // 8. Proband Genetic Variant Observations (LOINC 69548-6, 0..4)
  interface ExtractedProbandVariant {
    entryIndex: number;
    data: ParsedVariantData;
    originalDate?: string;
    performerPractEntryIdx?: number;
  }
  const probandVariants: ExtractedProbandVariant[] = [];
  const referencedPractEntries = new Set<number>();
  if (groupCounselorEntryIdx !== undefined) referencedPractEntries.add(groupCounselorEntryIdx);

  for (const e of refMap.entries) {
    if (!isVariantObservation(e.resource)) continue;
    const res = e.resource;
    const subjectOk = checkResourceSubject(res, e.entryIndex, refMap, scope, clinicalUnmapped);
    const statusOk = checkExactStatus(res, e.entryIndex, "status", "final", "genetic-pedigree", clinicalUnmapped);
    if (!subjectOk || !statusOk) {
      skippedEntries.add(e.entryIndex);
      continue;
    }

    const comps = Array.isArray(res.component) ? res.component.filter(isRecord) : [];
    const geneComp = comps.find((c) => hasCoding(c.code, ["48018-6"]));
    let sigComp = comps.find((c) => hasCoding(c.code, ["53037-8"]));
    const linkedImp = !sigComp ? diagImpByVariantEntry.get(e.entryIndex) : undefined;
    if (!sigComp && linkedImp) {
      sigComp = linkedImp.sigComp;
    }

    if (!geneComp || !sigComp) {
      skippedEntries.add(e.entryIndex);
      const missing: string[] = [];
      if (!geneComp) missing.push("gene studied (LOINC 48018-6)");
      if (!sigComp) missing.push("clinical significance (LOINC 53037-8)");
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "component",
        reason: `Variant Observation missing required ${missing.join(" and ")} component(s) for genetic-pedigree; excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }

    if (probandVariants.length >= MAX_VARIANTS) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        reason: `Proband exceeds genetic-pedigree maximum of ${MAX_VARIANTS} genetic variants; excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }

    // Parse gene (48018-6) — supports 31 built-in ACMG HGNC genes + lossless custom HGNC escape + text-only escape
    const geneCc = extractCodeableConcept(geneComp.valueCodeableConcept, CC_OPTS);
    let builtinGene: GeneSpec | undefined;
    let geneSymbol: string | undefined;
    let customHgnc: string | undefined;

    if (geneCc?.coding && geneCc.coding.length > 0) {
      const isHgncSystem = (s?: string) =>
        s === HGNC_SYS || (!strict && (s === "http://www.genenames.org" || s === "http://www.genenames.org/geneId"));
      const hgncCoding = geneCc.coding.find((c) => isHgncSystem(c.system)) ?? geneCc.coding[0]!;
      if (isHgncSystem(hgncCoding.system) && hgncCoding.code) {
        builtinGene = GENE_BY_HGNC.get(hgncCoding.code);
        if (builtinGene) {
          geneSymbol = builtinGene.symbol;
        } else {
          const cleanHgnc = sanitizeText(hgncCoding.code, {
            maxBytes: 24,
            stripControlChars: true,
          });
          const candSym = sanitizeText(hgncCoding.display ?? geneCc.text ?? hgncCoding.code, {
            maxBytes: 24,
            stripControlChars: true,
          });
          if (cleanHgnc && candSym) {
            if (GENE_BY_SYMBOL.has(candSym)) {
              if (!strict) {
                builtinGene = GENE_BY_SYMBOL.get(candSym);
                geneSymbol = builtinGene?.symbol;
              }
            } else {
              geneSymbol = candSym;
              customHgnc = cleanHgnc;
            }
          }
        }
      } else if (!strict) {
        const cand = sanitizeText(hgncCoding.display ?? geneCc.text ?? hgncCoding.code, {
          maxBytes: 24,
          stripControlChars: true,
        });
        if (cand) {
          builtinGene = GENE_BY_SYMBOL.get(cand);
          geneSymbol = builtinGene ? builtinGene.symbol : cand;
        }
      }
    } else if (geneCc?.text) {
      const clean = sanitizeText(geneCc.text, { maxBytes: 24, stripControlChars: true });
      if (clean) {
        builtinGene = GENE_BY_SYMBOL.get(clean);
        geneSymbol = builtinGene ? builtinGene.symbol : clean;
      }
    }

    if (!geneSymbol) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "component[48018-6]",
        reason: "Variant Observation gene component (48018-6) could not be mapped to a valid gene symbol; excluded",
        summary: summarizeResource(res),
      });
      continue;
    }

    // Parse clinical significance (53037-8)
    const statusRes = classifyVariantStatusCc(sigComp.valueCodeableConcept, strict);
    if (statusRes.error || (!statusRes.builtin && !statusRes.custom)) {
      skippedEntries.add(e.entryIndex);
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "component[53037-8]",
        reason: `${statusRes.error ?? "Invalid clinical significance component"}; excluded`,
        summary: summarizeResource(res),
      });
      continue;
    }

    // Parse optional discrete variant (81252-9, or fallback HGVS cDNA 48004-6 / protein 48005-3 in non-strict)
    let variantText: string | undefined;
    const discComp = comps.find((c) => hasCoding(c.code, ["81252-9"]));
    const hgvsComp = !strict && !discComp ? comps.find((c) => hasCoding(c.code, ["48004-6", "48005-3"])) : undefined;
    const varSrcComp = discComp ?? hgvsComp;
    if (varSrcComp) {
      const vcc = extractCodeableConcept(varSrcComp.valueCodeableConcept, CC_OPTS);
      const rawVar = vcc?.text ?? (!strict ? vcc?.coding?.[0]?.display ?? vcc?.coding?.[0]?.code : undefined);
      if (rawVar) {
        const cleaned = sanitizeText(rawVar, { stripControlChars: true });
        if (cleaned) {
          if (utf8ByteLength(cleaned) > 64) {
            variantText = truncateUtf8(cleaned, 64).trim() || undefined;
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: "Observation",
              path: "component[81252-9]",
              reason: "Discrete variant description exceeded 64 UTF-8 bytes and was truncated",
            });
          } else {
            variantText = cleaned;
          }
        }
      }
      if (strict && vcc?.coding && vcc.coding.length > 0) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "component[81252-9]",
          reason: "Discrete variant component (81252-9) must be text-only in closed genetic-pedigree profile",
        });
      }
    }

    // Check valueCodeableConcept consistency in strict mode
    if (strict && res.valueCodeableConcept !== undefined && !statusRes.builtin) {
      clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Observation",
        path: "valueCodeableConcept",
        reason: "Observation.valueCodeableConcept must be omitted for custom variant status escape in closed profile",
      });
    }

    checkResourceNarrative(res, e.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, structuralIgnored);

    // Log extra components & method on upstream variant Observation
    if (!strict) {
      for (const c of comps) {
        if (c === geneComp || c === sigComp || c === varSrcComp) continue;
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "component",
          reason: "Additional variant Observation component not carried by genetic-pedigree compact model",
          summary: codeableConceptLabel(c.code),
        });
      }
      if (res.method !== undefined) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "method",
          reason: "Observation.method not carried by genetic-pedigree compact model",
          summary: codeableConceptLabel(res.method),
        });
      }
    }

    if (linkedImp) {
      mappedEntries.add(linkedImp.entry.entryIndex);
      checkResourceNarrative(linkedImp.entry.resource, linkedImp.entry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(linkedImp.entry.resource, linkedImp.entry.entryIndex, structuralIgnored);
      const impComps = Array.isArray(linkedImp.entry.resource.component)
        ? linkedImp.entry.resource.component.filter(isRecord)
        : [];
      for (const ic of impComps) {
        if (ic === linkedImp.sigComp) continue;
        clinicalUnmapped.push({
          entryIndex: linkedImp.entry.entryIndex,
          resourceType: "Observation",
          path: "component",
          reason: "Additional DiagnosticImplication component not carried by genetic-pedigree compact model",
          summary: codeableConceptLabel(ic.code),
        });
      }
    }

    let origDate: string | undefined;
    if (res.effectiveDateTime !== undefined) {
      const d = extractIsoDate(res.effectiveDateTime, 1900, 2079);
      if (d && isValidPedigreeDate(d)) {
        origDate = d;
        seenDates.push(d);
      } else if (strict) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Observation",
          path: "effectiveDateTime",
          reason: `Invalid Variant Observation.effectiveDateTime "${String(res.effectiveDateTime)}" in closed genetic-pedigree profile`,
        });
      }
    }

    let perfPractIdx: number | undefined;
    if (Array.isArray(res.performer)) {
      for (const p of res.performer) {
        const target = refMap.resolve(p, res);
        if (target && target.resourceType === "Practitioner" && target.entryIndex >= 0) {
          perfPractIdx = target.entryIndex;
          referencedPractEntries.add(target.entryIndex);
        }
      }
    }

    mappedEntries.add(e.entryIndex);
    probandVariants.push({
      entryIndex: e.entryIndex,
      data: {
        geneSymbol,
        builtinGene,
        customHgnc,
        variantText,
        builtinStatus: statusRes.builtin,
        customStatusCc: statusRes.custom,
      },
      originalDate: origDate,
      performerPractEntryIdx: perfPractIdx,
    });
  }

  // 9. Determine optional canonical pedigree recordedDate (`1900-01-01..=2079-06-06`; never synthesized!)
  let recordedDate: string | undefined;
  if (groupRecordedDate) {
    recordedDate = groupRecordedDate;
  } else if (!strict && seenDates.length > 0) {
    seenDates.sort();
    recordedDate = seenDates[seenDates.length - 1]!;
  }

  // Check date consistency across FMHs, Conditions, Variants
  for (const r of extractedRelatives) {
    if (r.originalDate && (!recordedDate || r.originalDate !== recordedDate)) {
      clinicalUnmapped.push({
        entryIndex: r.sourceEntryIndex,
        resourceType: "FamilyMemberHistory",
        path: "date",
        reason: recordedDate
          ? `FamilyMemberHistory.date (${r.originalDate}) differed from pedigree recordedDate (${recordedDate}); normalized to ${recordedDate}`
          : `FamilyMemberHistory.date (${r.originalDate}) present without Group pedigree-recorded-date in closed profile`,
      });
    } else if (strict && recordedDate && !r.originalDate) {
      clinicalUnmapped.push({
        entryIndex: r.sourceEntryIndex,
        resourceType: "FamilyMemberHistory",
        path: "date",
        reason: "FamilyMemberHistory.date is required when Group has pedigree-recorded-date",
      });
    }
  }
  for (const c of probandConditions) {
    if (c.originalRecordedDate && (!recordedDate || c.originalRecordedDate !== recordedDate)) {
      clinicalUnmapped.push({
        entryIndex: c.entryIndex,
        resourceType: "Condition",
        path: "recordedDate",
        reason: recordedDate
          ? `Condition.recordedDate (${c.originalRecordedDate}) differed from pedigree recordedDate (${recordedDate}); normalized to ${recordedDate}`
          : `Condition.recordedDate (${c.originalRecordedDate}) present without Group pedigree-recorded-date in closed profile`,
      });
    } else if (strict && recordedDate && !c.originalRecordedDate) {
      clinicalUnmapped.push({
        entryIndex: c.entryIndex,
        resourceType: "Condition",
        path: "recordedDate",
        reason: "Condition.recordedDate is required when Group has pedigree-recorded-date",
      });
    }
  }
  for (const v of probandVariants) {
    if (v.originalDate && (!recordedDate || v.originalDate !== recordedDate)) {
      clinicalUnmapped.push({
        entryIndex: v.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: recordedDate
          ? `Variant Observation.effectiveDateTime (${v.originalDate}) differed from pedigree recordedDate (${recordedDate}); normalized to ${recordedDate}`
          : `Variant Observation.effectiveDateTime (${v.originalDate}) present without Group pedigree-recorded-date in closed profile`,
      });
    } else if (strict && recordedDate && !v.originalDate) {
      clinicalUnmapped.push({
        entryIndex: v.entryIndex,
        resourceType: "Observation",
        path: "effectiveDateTime",
        reason: "Variant Observation.effectiveDateTime is required when Group has pedigree-recorded-date",
      });
    }
  }

  // 10. Optional Practitioner (0..1) and Organization (0..1)
  const practEntries = refMap.entries.filter((e) => e.resourceType === "Practitioner");
  const orgEntries = refMap.entries.filter((e) => e.resourceType === "Organization");

  const chosenPractEntry =
    practEntries.find((e) => referencedPractEntries.has(e.entryIndex)) ?? practEntries[0];
  let counselorName: string | undefined;
  if (chosenPractEntry) {
    const ex = extractPractitionerName(chosenPractEntry.resource);
    if (ex.name) {
      counselorName = ex.name;
      mappedEntries.add(chosenPractEntry.entryIndex);
      checkResourceNarrative(chosenPractEntry.resource, chosenPractEntry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(chosenPractEntry.resource, chosenPractEntry.entryIndex, structuralIgnored);
      if (ex.truncated) {
        clinicalUnmapped.push({
          entryIndex: chosenPractEntry.entryIndex,
          resourceType: "Practitioner",
          path: "name",
          reason: "Practitioner name exceeded 128 UTF-8 bytes and was truncated",
        });
      }
    }
  }

  const chosenOrgEntry =
    (groupOrgEntryIdx !== undefined ? orgEntries.find((e) => e.entryIndex === groupOrgEntryIdx) : undefined) ??
    orgEntries[0];
  let clinicName: string | undefined;
  if (chosenOrgEntry) {
    const ex = extractOrganizationName(chosenOrgEntry.resource);
    if (ex.name) {
      clinicName = ex.name;
      mappedEntries.add(chosenOrgEntry.entryIndex);
      checkResourceNarrative(chosenOrgEntry.resource, chosenOrgEntry.entryIndex, clinicalUnmapped, structuralIgnored);
      recordStructuralMeta(chosenOrgEntry.resource, chosenOrgEntry.entryIndex, structuralIgnored);
      if (ex.truncated) {
        clinicalUnmapped.push({
          entryIndex: chosenOrgEntry.entryIndex,
          resourceType: "Organization",
          path: "name",
          reason: "Organization name exceeded 128 UTF-8 bytes and was truncated",
        });
      }
    }
  }

  // 11. Sweep remaining unmapped entries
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
      handledListEntries.has(e.entryIndex) ||
      ignoredEntryIndices.has(e.entryIndex) ||
      reportedUnmappedIndices.has(e.entryIndex)
    ) {
      continue;
    }
    checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
    clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: e.resourceType,
      reason: `Resource ${e.resourceType} is not supported by genetic-pedigree compact model`,
      summary: summarizeResource(e.resource),
    });
  }

  // 12. Strict closed-profile audit
  if (strict) {
    auditStrictPedigreeBundle(
      bundle,
      refMap,
      patEntry!.entryIndex,
      groupEntry?.entryIndex,
      extractedRelatives.length,
      clinicalUnmapped,
    );
    if (clinicalUnmapped.length > 0 || skippedEntries.size > 0 || mappedEntries.size < sourceEntries) {
      const preview = clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      const reason =
        preview || `${sourceEntries - mappedEntries.size} of ${sourceEntries} Bundle entries could not be mapped`;
      throw new FromBundleStrictError(
        `Strict SHC2 genetic-pedigree projection refused (${clinicalUnmapped.length} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${reason}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
  }

  // 13. Build canonical closed FHIR R4 Shc2GeneticPedigreeBundle
  const entries: Shc2GeneticPedigreeBundleEntry[] = [];
  let nextIdx = 0;

  // resource:0 -> Proband Patient
  const patExts: Shc2GeneticPedigreePatientExtension[] = [
    { url: `${EXT_PREFIX}pedigree-member-index`, valueInteger: 0 },
  ];
  if (probandExt.motherIndex !== undefined) {
    patExts.push({ url: `${EXT_PREFIX}pedigree-mother-index`, valueInteger: probandExt.motherIndex });
  }
  if (probandExt.fatherIndex !== undefined) {
    patExts.push({ url: `${EXT_PREFIX}pedigree-father-index`, valueInteger: probandExt.fatherIndex });
  }
  if (probandExt.adopted) {
    patExts.push({ url: `${EXT_PREFIX}pedigree-adopted`, valueBoolean: true });
  }
  if (probandExt.twinGroup !== undefined) {
    patExts.push({ url: `${EXT_PREFIX}pedigree-twin-group`, valueInteger: probandExt.twinGroup });
    if (probandExt.monozygotic) {
      patExts.push({ url: `${EXT_PREFIX}pedigree-monozygotic`, valueBoolean: true });
    }
  }
  if (probandExt.consangPartnerIndex !== undefined) {
    patExts.push({
      url: `${EXT_PREFIX}pedigree-consanguineous-partner-index`,
      valueInteger: probandExt.consangPartnerIndex,
    });
  }
  if (probandExt.memberId) {
    patExts.push({ url: `${EXT_PREFIX}pedigree-member-id`, valueString: probandExt.memberId });
  }
  if (probandExt.displayLabel) {
    patExts.push({ url: `${EXT_PREFIX}pedigree-display-label`, valueString: probandExt.displayLabel });
  }
  if (probandExt.ageYearsExt !== undefined) {
    patExts.push({ url: `${EXT_PREFIX}pedigree-age-years`, valueQuantity: makeAgeQty(probandExt.ageYearsExt) });
  }

  const patOut: Shc2GeneticPedigreePatient = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [P_PATIENT] },
    extension: patExts,
    ...(probandName ? { name: [probandName] } : {}),
    gender: probandGender,
    ...(probandBirthYearStr ? { birthDate: probandBirthYearStr } : {}),
    ...(probandVital === "living"
      ? { deceasedBoolean: false }
      : probandVital === "deceased"
        ? probandDeceasedYearStr
          ? { deceasedDateTime: probandDeceasedYearStr }
          : { deceasedBoolean: true }
        : {}),
  };
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: patOut });

  // Optional Practitioner
  let practRef: Shc2GeneticPedigreeReference | undefined;
  if (counselorName) {
    const idx = nextIdx++;
    const pracOut: Shc2GeneticPedigreePractitioner = {
      resourceType: "Practitioner",
      id: "counselor",
      meta: { profile: [P_PRACTITIONER] },
      name: [{ text: counselorName }],
    };
    entries.push({ fullUrl: `resource:${idx}`, resource: pracOut });
    practRef = { reference: `resource:${idx}` };
  }

  // Optional Organization
  let orgRef: Shc2GeneticPedigreeReference | undefined;
  if (clinicName) {
    const idx = nextIdx++;
    const orgOut: Shc2GeneticPedigreeOrganization = {
      resourceType: "Organization",
      id: "clinic",
      meta: { profile: [P_ORGANIZATION] },
      name: clinicName,
    };
    entries.push({ fullUrl: `resource:${idx}`, resource: orgOut });
    orgRef = { reference: `resource:${idx}` };
  }

  // Family Pedigree Group
  const groupExts: Shc2GeneticPedigreeGroupExtension[] = [];
  if (recordedDate) {
    groupExts.push({ url: `${EXT_PREFIX}pedigree-recorded-date`, valueDate: recordedDate });
  }
  groupExts.push({ url: `${EXT_PREFIX}pedigree-proband`, valueReference: { reference: "resource:0" } });
  if (practRef) {
    groupExts.push({ url: `${EXT_PREFIX}pedigree-counselor`, valueReference: practRef });
  }
  if (groupIndication) {
    groupExts.push({ url: `${EXT_PREFIX}pedigree-indication`, valueString: groupIndication });
  }
  if (groupAncestryNotes) {
    groupExts.push({ url: `${EXT_PREFIX}pedigree-ancestry-notes`, valueString: groupAncestryNotes });
  }

  const groupOut: Shc2GeneticPedigreeGroup = {
    resourceType: "Group",
    id: "pedigree",
    meta: { profile: [P_GROUP] },
    extension: groupExts,
    type: "person",
    actual: true,
    name: "Family Pedigree",
    quantity: totalMembers,
    ...(orgRef ? { managingEntity: orgRef } : practRef ? { managingEntity: practRef } : {}),
    member: [{ entity: { reference: "resource:0" } }],
  };
  entries.push({ fullUrl: `resource:${nextIdx++}`, resource: groupOut });

  // Proband Conditions
  const COND_CLIN_DISPLAY: Record<ConditionClinicalStatus, string> = {
    active: "Active",
    recurrence: "Recurrence",
    relapse: "Relapse",
    inactive: "Inactive",
    remission: "Remission",
    resolved: "Resolved",
  };

  for (let i = 0; i < probandConditions.length; i++) {
    const c = probandConditions[i]!;
    const condOut: Shc2GeneticPedigreeCondition = {
      resourceType: "Condition",
      id: `proband-cond-${i + 1}`,
      meta: { profile: [P_CONDITION] },
      ...(c.contributedToDeath
        ? {
            extension: [{ url: `${EXT_PREFIX}pedigree-contributed-to-death`, valueBoolean: true }],
          }
        : {}),
      clinicalStatus: {
        coding: [{ system: COND_CLIN_SYS, code: c.clinicalStatus, display: COND_CLIN_DISPLAY[c.clinicalStatus] }],
      },
      verificationStatus: { coding: [{ system: COND_VER_SYS, code: "confirmed", display: "Confirmed" }] },
      code: c.code,
      subject: { reference: "resource:0" },
      ...(c.onsetAge !== undefined ? { onsetAge: makeAgeQty(c.onsetAge) } : {}),
      ...(recordedDate ? { recordedDate } : {}),
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: condOut });
  }

  // Proband Genetic Variant Observations
  for (let i = 0; i < probandVariants.length; i++) {
    const v = probandVariants[i]!.data;
    const geneVal: Shc2GeneticPedigreeCodeableConcept = v.builtinGene
      ? {
          coding: [{ system: HGNC_SYS, code: v.builtinGene.hgnc, display: v.builtinGene.symbol }],
          text: v.builtinGene.symbol,
        }
      : v.customHgnc
        ? {
            coding: [{ system: HGNC_SYS, code: v.customHgnc, display: v.geneSymbol }],
            text: v.geneSymbol,
          }
        : { text: v.geneSymbol };

    const sigVal: Shc2GeneticPedigreeCodeableConcept = v.builtinStatus
      ? {
          coding: [
            {
              system: v.builtinStatus.system,
              code: v.builtinStatus.code,
              display: v.builtinStatus.display,
            },
          ],
          text: v.builtinStatus.slug,
        }
      : v.customStatusCc!;

    const comps: Shc2GeneticPedigreeVariantComponent[] = [
      {
        code: { coding: [{ system: LOINC_SYS, code: "48018-6", display: "Gene studied [ID]" }] },
        valueCodeableConcept: geneVal,
      },
      {
        code: {
          coding: [
            {
              system: LOINC_SYS,
              code: "53037-8",
              display: "Genetic variation clinical significance [Imp]",
            },
          ],
        },
        valueCodeableConcept: sigVal,
      },
    ];
    if (v.variantText) {
      comps.push({
        code: { coding: [{ system: LOINC_SYS, code: "81252-9", display: "Discrete genetic variant" }] },
        valueCodeableConcept: { text: v.variantText },
      });
    }

    const varOut: Shc2GeneticPedigreeVariant = {
      resourceType: "Observation",
      id: `proband-var-${i + 1}`,
      meta: { profile: [P_VARIANT] },
      status: "final",
      category: [
        { coding: [{ system: OBS_CAT_SYS, code: "laboratory", display: "Laboratory" }] },
        { coding: [{ system: V2_0074_SYS, code: "GE", display: "Genetics" }] },
      ],
      code: { coding: [{ system: LOINC_SYS, code: "69548-6", display: "Genetic variant assessment" }] },
      subject: { reference: "resource:0" },
      ...(recordedDate ? { effectiveDateTime: recordedDate } : {}),
      ...(practRef ? { performer: [practRef] } : {}),
      ...(v.builtinStatus
        ? {
            valueCodeableConcept: {
              coding: [
                {
                  system: LOINC_SYS,
                  code: v.builtinStatus.presentCode,
                  display: v.builtinStatus.presentDisplay,
                },
              ],
            },
          }
        : {}),
      component: comps,
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: varOut });
  }

  // Non-proband FamilyMemberHistory entries (1..N-1)
  for (const r of extractedRelatives) {
    const fmhExts: Shc2GeneticPedigreeFmhExtension[] = [
      { url: `${EXT_PREFIX}pedigree-member-index`, valueInteger: r.assignedIndex },
    ];
    if (r.motherIndex !== undefined) {
      fmhExts.push({ url: `${EXT_PREFIX}pedigree-mother-index`, valueInteger: r.motherIndex });
    }
    if (r.fatherIndex !== undefined) {
      fmhExts.push({ url: `${EXT_PREFIX}pedigree-father-index`, valueInteger: r.fatherIndex });
    }
    if (r.adopted) {
      fmhExts.push({ url: `${EXT_PREFIX}pedigree-adopted`, valueBoolean: true });
    }
    if (r.twinGroup !== undefined) {
      fmhExts.push({ url: `${EXT_PREFIX}pedigree-twin-group`, valueInteger: r.twinGroup });
      if (r.monozygotic) {
        fmhExts.push({ url: `${EXT_PREFIX}pedigree-monozygotic`, valueBoolean: true });
      }
    }
    if (r.consangPartnerIndex !== undefined) {
      fmhExts.push({
        url: `${EXT_PREFIX}pedigree-consanguineous-partner-index`,
        valueInteger: r.consangPartnerIndex,
      });
    }
    if (r.memberId) {
      fmhExts.push({ url: `${EXT_PREFIX}pedigree-member-id`, valueString: r.memberId });
    }
    if (r.displayLabel) {
      fmhExts.push({ url: `${EXT_PREFIX}pedigree-display-label`, valueString: r.displayLabel });
    }
    if (r.personFamily) {
      fmhExts.push({ url: `${EXT_PREFIX}pedigree-person-family`, valueString: r.personFamily });
    }
    for (const g of r.personGiven) {
      fmhExts.push({ url: `${EXT_PREFIX}pedigree-person-given`, valueString: g });
    }

    // Age & vital status obeying fhs-1 (`bornString` + `ageAge` mutually exclusive)
    let emitAgeAge: Shc2GeneticPedigreeAge | undefined;
    let emitDeceasedBoolean: boolean | undefined;
    let emitDeceasedAge: Shc2GeneticPedigreeAge | undefined;
    let emitDeceasedDate: string | undefined;

    if (r.vitalStatus === "living") {
      emitDeceasedBoolean = false;
      if (r.ageYears !== undefined) {
        if (r.birthYearStr) {
          fmhExts.push({ url: `${EXT_PREFIX}pedigree-age-years`, valueQuantity: makeAgeQty(r.ageYears) });
        } else {
          emitAgeAge = makeAgeQty(r.ageYears);
        }
      }
    } else if (r.vitalStatus === "deceased") {
      if (r.ageYears !== undefined) {
        emitDeceasedAge = makeAgeQty(r.ageYears);
        if (r.deceasedYear !== undefined) {
          fmhExts.push({ url: `${EXT_PREFIX}pedigree-deceased-year`, valueInteger: r.deceasedYear });
        }
      } else if (r.deceasedYearStr) {
        emitDeceasedDate = r.deceasedYearStr;
      } else {
        emitDeceasedBoolean = true;
      }
    } else {
      // Unknown vital status
      if (r.ageYears !== undefined) {
        if (r.birthYearStr) {
          fmhExts.push({ url: `${EXT_PREFIX}pedigree-age-years`, valueQuantity: makeAgeQty(r.ageYears) });
        } else {
          emitAgeAge = makeAgeQty(r.ageYears);
        }
      }
    }

    for (const v of r.variants) {
      fmhExts.push(buildFmhVariantExtension(v));
    }

    // Name must match displayLabel or formatted given+family
    const formattedStructuredName = [...r.personGiven, ...(r.personFamily ? [r.personFamily] : [])].join(" ");
    const emitName = r.displayLabel ?? (formattedStructuredName || undefined);

    const fmhConds: Shc2GeneticPedigreeFmhCondition[] | undefined =
      r.conditions.length > 0
        ? r.conditions.map((c) => ({
            code: c.code,
            ...(c.contributedToDeath ? { contributedToDeath: true } : {}),
            ...(c.onsetAge !== undefined ? { onsetAge: makeAgeQty(c.onsetAge) } : {}),
          }))
        : undefined;

    const fmhNotes =
      r.variants.length > 0 ? r.variants.map((v) => ({ text: formatVariantNote(v) })) : undefined;

    const fmhOut: Shc2GeneticPedigreeFamilyMemberHistory = {
      resourceType: "FamilyMemberHistory",
      id: `member-${r.assignedIndex}`,
      meta: { profile: [P_FMH] },
      extension: fmhExts,
      status: r.status,
      patient: { reference: "resource:0" },
      ...(recordedDate ? { date: recordedDate } : {}),
      ...(emitName ? { name: emitName } : {}),
      relationship: r.relationship,
      sex: {
        coding: [{ system: GENDER_SYS, code: r.sex, display: GENDER_DISPLAY[r.sex] }],
      },
      ...(r.birthYearStr ? { bornString: r.birthYearStr } : {}),
      ...(emitAgeAge ? { ageAge: emitAgeAge } : {}),
      ...(emitDeceasedBoolean !== undefined ? { deceasedBoolean: emitDeceasedBoolean } : {}),
      ...(emitDeceasedAge ? { deceasedAge: emitDeceasedAge } : {}),
      ...(emitDeceasedDate ? { deceasedDate: emitDeceasedDate } : {}),
      ...(fmhNotes ? { note: fmhNotes } : {}),
      ...(fmhConds ? { condition: fmhConds } : {}),
    };
    entries.push({ fullUrl: `resource:${nextIdx++}`, resource: fmhOut });
  }

  const closedBundle: Shc2GeneticPedigreeBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_GENETIC_PEDIGREE_BUNDLE_PROFILE] },
    ...(bundleIdentifier ? { identifier: bundleIdentifier } : {}),
    type: "collection",
    ...(bundleTimestamp ? { timestamp: bundleTimestamp } : {}),
    entry: entries,
  };

  return {
    codecName: "genetic-pedigree",
    igLabel: IG_LABEL,
    model: { bundle: closedBundle },
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const GENETIC_PEDIGREE_FROM_BUNDLE: FromBundleProcessor<Shc2GeneticPedigreeCardContents> = {
  codecName: "genetic-pedigree",
  igLabel: IG_LABEL,
  canProject,
  fromBundle,
};
