// Sender-side HL7 FHIR R4 IPS (International Patient Summary) Bundle -> `IpsFullModel` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  buildBundleRefMap,
  checkExactStatus,
  checkNarrativeObject,
  checkPatientSafetyFields,
  checkResourceNarrative,
  checkResourceSubject,
  checkSafetyExtensions,
  codeableConceptLabel,
  extractHumanName,
  firstCoding,
  hasCoding,
  isFhirBundle,
  isRecord,
  isResourceSubjectValid,
  normalizeFhirDate,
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
  Address,
  AdministrativeGender,
  AllergyCategory,
  AllergyClinicalStatus,
  AllergyCriticality,
  AllergyReaction,
  AllergyType,
  AllergyVerificationStatus,
  Annotation,
  CodeableConcept,
  Coding,
  CompositionSection,
  ConditionClinicalStatus,
  ConditionVerificationStatus,
  ConsentPolicy,
  ConsentProvision,
  ConsentProvisionType,
  ConsentStatus,
  DeviceUseStatus,
  Dosage as ClosedDosage,
  HumanName,
  Identifier,
  ImmunizationStatus,
  IpsFullModel,
  MedicationRequestIntent,
  MedicationRequestStatus,
  MedicationStatementStatus,
  ObservationComponent as ClosedObservationComponent,
  ObservationReferenceRange as ClosedObservationReferenceRange,
  Period,
  ProcedureStatus,
  Quantity as ClosedQuantity,
  QuantityComparator,
  ReactionSeverity,
  ResultObservationStatus,
  SectionEmptyReason,
  Shc2IpsAllergyIntolerance,
  Shc2IpsBundle,
  Shc2IpsBundleEntry,
  Shc2IpsComposition,
  Shc2IpsCondition,
  Shc2IpsConsent,
  Shc2IpsDevice,
  Shc2IpsDeviceUseStatement,
  Shc2IpsFlag,
  Shc2IpsImmunization,
  Shc2IpsMedication,
  Shc2IpsMedicationRequest,
  Shc2IpsMedicationStatement,
  Shc2IpsObservation,
  Shc2IpsOrganization,
  Shc2IpsPatient,
  Shc2IpsProcedure,
  SimpleQuantity as ClosedSimpleQuantity,
} from "./model.d.ts";

/* ── Internal intermediate clinical summary representation projected into closed Shc2IpsBundle ── */

interface SimpleQuantity {
  value: number;
  unit: string;
}

interface Quantity {
  value: number;
  comparator?: QuantityComparator;
  unit: string;
}

interface Dosage {
  text?: string;
  route?: CodeableConcept;
  asNeededBoolean?: boolean;
  doseAndRate?: { doseQuantity: SimpleQuantity }[];
}

interface ObservationReferenceRange {
  low?: SimpleQuantity;
  high?: SimpleQuantity;
  text?: string;
}

interface ObservationComponent {
  code: CodeableConcept;
  valueQuantity?: Quantity;
  valueCodeableConcept?: CodeableConcept;
  valueString?: string;
  interpretation?: CodeableConcept[];
}

interface Patient {
  name: HumanName[];
  birthDate: string;
  gender: AdministrativeGender;
  identifier?: Identifier[];
}

interface Organization {
  name: string;
  address?: Address[];
}

interface Condition {
  code: CodeableConcept;
  clinicalStatus?: ConditionClinicalStatus;
  verificationStatus?: ConditionVerificationStatus;
  severity?: CodeableConcept;
  onsetDateTime?: string;
  abatementDateTime?: string;
  recordedDate?: string;
  note?: Annotation[];
}

interface AllergyIntolerance {
  code: CodeableConcept;
  type?: AllergyType;
  category?: AllergyCategory[];
  criticality?: AllergyCriticality;
  clinicalStatus?: AllergyClinicalStatus;
  verificationStatus?: AllergyVerificationStatus;
  onsetDateTime?: string;
  note?: Annotation[];
  reaction?: AllergyReaction[];
}

interface MedicationResource {
  code: CodeableConcept;
  form?: CodeableConcept;
}

interface MedicationStatementEntry {
  resourceType?: "MedicationStatement";
  status?: MedicationStatementStatus;
  medicationCodeableConcept?: CodeableConcept;
  medication?: MedicationResource;
  effectiveDateTime?: string;
  effectivePeriod?: Period;
  dosage?: Dosage[];
  note?: Annotation[];
}

interface MedicationRequestEntry {
  resourceType: "MedicationRequest";
  status?: MedicationRequestStatus;
  intent?: MedicationRequestIntent;
  medicationCodeableConcept?: CodeableConcept;
  medication?: MedicationResource;
  authoredOn?: string;
  dosageInstruction?: Dosage[];
  note?: Annotation[];
}

type MedicationEntry = MedicationStatementEntry | MedicationRequestEntry;

interface Immunization {
  vaccineCode: CodeableConcept;
  occurrenceDateTime: string;
  status?: ImmunizationStatus;
  lotNumber?: string;
  note?: Annotation[];
}

interface Procedure {
  code: CodeableConcept;
  performedDateTime?: string;
  status?: ProcedureStatus;
  note?: Annotation[];
}

type ResultCategory = "laboratory" | "imaging";

interface ObservationBase {
  code: CodeableConcept;
  effectiveDateTime: string;
  valueQuantity?: Quantity;
  valueCodeableConcept?: CodeableConcept;
  valueString?: string;
  interpretation?: CodeableConcept[];
  note?: Annotation[];
}

interface ResultObservation extends ObservationBase {
  status?: ResultObservationStatus;
  category?: ResultCategory;
  referenceRange?: ObservationReferenceRange[];
  component?: ObservationComponent[];
}

interface VitalSignObservation extends ObservationBase {
  component?: ObservationComponent[];
}

interface SocialHistoryObservation extends ObservationBase {}

interface PregnancyObservation extends ObservationBase {
  valueDateTime?: string;
}

interface MedicalDevice {
  device: { type: CodeableConcept };
  status?: DeviceUseStatus;
  timingDateTime?: string;
  timingPeriod?: Period;
  note?: Annotation[];
}

interface AdvanceDirective {
  category: CodeableConcept[];
  status?: ConsentStatus;
  dateTime?: string;
  policy?: ConsentPolicy[];
  policyRule?: CodeableConcept;
  provision?: ConsentProvision;
}

interface Alert {
  code: CodeableConcept;
  period?: Period;
}

interface SectionEmptyReasons {
  allergies?: SectionEmptyReason;
  medications?: SectionEmptyReason;
  problems?: SectionEmptyReason;
}

interface IpsClinicalModel {
  subsetted?: boolean;
  identifier?: Identifier;
  timestamp?: string;
  patient: Patient;
  author: Organization;
  custodian?: Organization;
  date: string;
  emptyReasons?: SectionEmptyReasons;
  problems?: Condition[];
  allergies?: AllergyIntolerance[];
  medications?: MedicationEntry[];
  immunizations?: Immunization[];
  procedures?: Procedure[];
  results?: ResultObservation[];
  vitalSigns?: VitalSignObservation[];
  devices?: MedicalDevice[];
  socialHistory?: SocialHistoryObservation[];
  pregnancy?: PregnancyObservation[];
  advanceDirectives?: AdvanceDirective[];
  alerts?: Alert[];
}

/** Canonical URL of the closed SHC2 IPS Bundle profile that enables strict zero-loss projection opt-in. */
export const SHC2_IPS_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle";

/** Optional projection settings for `fromBundle`. */
export interface IpsFromBundleOptions {
  /**
   * When `true` (or automatically when `Bundle.meta.profile` declares `SHC2_IPS_BUNDLE_PROFILE`),
   * refuse with `FromBundleStrictError` if any clinical field, entry, extension, or contained
   * resource would be dropped or unmapped.
   */
  strict?: boolean;
}

/** Structured error thrown by `fromBundle` in strict mode when unmapped/unsupported content is present. */
export class FromBundleStrictError extends Error {
  readonly codecName = "ips-full";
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

const DAR_EXT_URL = "http://hl7.org/fhir/StructureDefinition/data-absent-reason";
const LOINC_SYSTEM = "http://loinc.org";
const DEFAULT_ADVANCE_DIRECTIVE_POLICY_TEXT = "Advance directive on file";

/** CodeSystems embedded in `ips-full.wasm`'s `TPK1` terminology pack (hydrating official displays on decode). */
const TPK1_CODE_SYSTEMS = new Set([
  "http://snomed.info/sct",
  "http://loinc.org",
  "http://www.nlm.nih.gov/research/umls/rxnorm",
  "http://hl7.org/fhir/sid/icd-10-cm",
  "http://www.whocc.no/atc",
  "http://standardterms.edqm.eu",
  "http://hl7.org/fhir/sid/cvx",
  "http://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets",
  "https://www.cms.gov/Medicare/Coding/HCPCSReleaseCodeSets",
  "http://hl7.org/fhir/uv/ips/CodeSystem/absent-unknown-uv-ips",
]);

interface FieldLogCtx {
  entryIndex?: number;
  resourceType: string;
  path: string;
}

/** Shared mutable projection state threaded cleanly across per-section helpers. */
interface IpsProjectionContext {
  readonly refMap: BundleRefMap;
  readonly scope: SinglePatientScopeOk;
  readonly strict: boolean;
  readonly clinicalUnmapped: FromBundleUnmappedItem[];
  readonly structuralIgnored: FromBundleIgnoredItem[];
  readonly mappedEntries: Set<number>;
  readonly skippedEntries: Set<number>;
  readonly entrySectionLoinc: Map<number, string>;
  readonly sectionOrderedIndices: Map<string, number[]>;
  readonly emptyReasons: SectionEmptyReasons;
  summaryDate: string;
}

/** Replaces unpaired UTF-16 surrogates with U+FFFD so strict JSON/UTF-8 WASM parsers never reject dirty EHR text. */
function scrubUnpairedSurrogates(s: string): string {
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const cu = s.charCodeAt(i);
    if (cu >= 0xd800 && cu <= 0xdbff) {
      const next = i + 1 < s.length ? s.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        out += s[i]! + s[i + 1]!;
        i++;
      } else {
        out += "\ufffd";
      }
    } else if (cu >= 0xdc00 && cu <= 0xdfff) {
      out += "\ufffd";
    } else {
      out += s[i]!;
    }
  }
  return out;
}

/**
 * Sanitizes text for `ips-full`, truncating to `maxBytes` UTF-8 bytes ONLY while logging an explicit
 * entry in `clinicalUnmapped[]` whenever truncation occurs.
 */
function sanitizeLoggedText(
  value: unknown,
  maxBytes: number,
  ctx?: FieldLogCtx,
  clinicalUnmapped?: FromBundleUnmappedItem[],
  opts?: { stripControlChars?: boolean },
): string | undefined {
  if (typeof value !== "string") return undefined;
  let cleaned = scrubUnpairedSurrogates(value).replace(/\u0000/g, "");
  if (opts?.stripControlChars) {
    cleaned = cleaned.replace(/[\u0001-\u001f\u007f]+/g, " ");
  }
  cleaned = cleaned.trim();
  if (cleaned.length === 0) return undefined;

  const origBytes = utf8ByteLength(cleaned);
  if (origBytes > maxBytes) {
    const truncated = truncateUtf8(cleaned, maxBytes).trim();
    if (ctx && clinicalUnmapped) {
      clinicalUnmapped.push({
        ...(ctx.entryIndex !== undefined && ctx.entryIndex >= 0 ? { entryIndex: ctx.entryIndex } : {}),
        resourceType: ctx.resourceType,
        path: ctx.path,
        reason: `String exceeded ips-full maxLength (${maxBytes} UTF-8 bytes) and was truncated`,
        summary: `${truncateUtf8(cleaned, 100)}… (${origBytes} B -> ${utf8ByteLength(truncated)} B)`,
      });
    }
    return truncated.length > 0 ? truncated : undefined;
  }
  return cleaned;
}

/**
 * Extracts a `CodeableConcept` for `ips-full`:
 * - Deduplicates repeated `(system, code)` codings cleanly before enforcing the 8-coding wire cap
 * - Logs truncation if > 8 distinct codings or any field exceeds 512 UTF-8 bytes
 * - When `text` is already present alongside a coding in one of the `TPK1` embedded systems, omits
 *   redundant `coding.display` so in-pack codes avoid spilling FSN/case-variant strings into the
 *   string pool while `text` preserves the source wording verbatim even for inactive/out-of-pack codes.
 */
function extractIpsConcept(
  raw: unknown,
  ctx?: FieldLogCtx,
  clinicalUnmapped?: FromBundleUnmappedItem[],
): CodeableConcept | undefined {
  if (!isRecord(raw)) return undefined;
  const deduped: { system?: string; code?: string; display?: string }[] = [];
  const seenKeys = new Map<string, number>();

  if (Array.isArray(raw.coding)) {
    for (let i = 0; i < raw.coding.length; i++) {
      const item = raw.coding[i];
      if (!isRecord(item)) continue;
      const system = sanitizeLoggedText(
        item.system,
        512,
        ctx ? { ...ctx, path: `${ctx.path}.coding[${i}].system` } : undefined,
        clinicalUnmapped,
      );
      const code = sanitizeLoggedText(
        item.code,
        512,
        ctx ? { ...ctx, path: `${ctx.path}.coding[${i}].code` } : undefined,
        clinicalUnmapped,
      );
      const display = sanitizeLoggedText(
        item.display,
        512,
        ctx ? { ...ctx, path: `${ctx.path}.coding[${i}].display` } : undefined,
        clinicalUnmapped,
      );
      if (!system && !code && !display) continue;

      const dedupeKey =
        system || code
          ? `0\u0000${system ?? ""}\u0000${code ?? ""}`
          : `1\u0000${display ?? ""}`;
      const existingIdx = seenKeys.get(dedupeKey);
      if (existingIdx !== undefined) {
        if (!deduped[existingIdx]!.display && display) {
          deduped[existingIdx]!.display = display;
        }
        continue;
      }

      const entry: { system?: string; code?: string; display?: string } = {};
      if (system) entry.system = system;
      if (code) entry.code = code;
      if (display) entry.display = display;
      seenKeys.set(dedupeKey, deduped.length);
      deduped.push(entry);
    }
  }

  let codings = deduped;
  if (deduped.length > 8) {
    codings = deduped.slice(0, 8);
    if (ctx && clinicalUnmapped) {
      clinicalUnmapped.push({
        ...(ctx.entryIndex !== undefined && ctx.entryIndex >= 0 ? { entryIndex: ctx.entryIndex } : {}),
        resourceType: ctx.resourceType,
        path: `${ctx.path}.coding`,
        reason: `CodeableConcept had ${deduped.length} distinct codings; kept first 8 (ips-full maxItems)`,
        summary: deduped
          .slice(8)
          .map((c) => c.display ?? c.code ?? c.system ?? "")
          .filter(Boolean)
          .join(", "),
      });
    }
  }

  const text = sanitizeLoggedText(
    raw.text,
    512,
    ctx ? { ...ctx, path: `${ctx.path}.text` } : undefined,
    clinicalUnmapped,
  );
  if (codings.length === 0 && !text) return undefined;

  const cc: CodeableConcept = {};
  if (codings.length > 0) cc.coding = codings;
  if (text) cc.text = text;

  if (cc.text && cc.coding) {
    cc.coding = cc.coding.map((c) => {
      if (c.system && c.code && c.display && TPK1_CODE_SYSTEMS.has(c.system)) {
        return { system: c.system, code: c.code };
      }
      return c;
    });
  }
  return cc;
}

const IPS_DOC_LOINC = "60591-5";

const SECTION_LOINC = {
  allergies: "48765-2",
  medications: "10160-0",
  problems: "11450-4",
  immunizations: "11369-6",
  procedures: "47519-4",
  results: "30954-2",
  vitalSigns: "8716-3",
  devices: "46264-8",
  socialHistory: "29762-2",
  pregnancy: "10162-6",
  advanceDirectives: "42348-3",
  alerts: "104605-1",
} as const;

const SUPPORTED_SECTION_LOINCS = new Set<string>(Object.values(SECTION_LOINC));

const MANDATORY_SECTION_BY_LOINC: Record<string, keyof SectionEmptyReasons> = {
  [SECTION_LOINC.allergies]: "allergies",
  [SECTION_LOINC.medications]: "medications",
  [SECTION_LOINC.problems]: "problems",
};

const CAPS = {
  problems: 64,
  allergies: 64,
  medications: 64,
  immunizations: 64,
  procedures: 64,
  results: 128,
  vitalSigns: 64,
  devices: 32,
  socialHistory: 32,
  pregnancy: 32,
  advanceDirectives: 16,
  alerts: 32,
  provisionActions: 8,
  provisionPurposes: 24,
  provisionCodes: 8,
  noteMaxBytes: 1024,
} as const;

const IPS_CLINICAL_TYPES = new Set([
  "AllergyIntolerance",
  "Condition",
  "MedicationStatement",
  "MedicationRequest",
  "Immunization",
  "Procedure",
  "DeviceUseStatement",
  "Consent",
  "Flag",
]);

const SINGLE_DOMAIN_OBS_CODES = new Set([
  // Blood pressure panels & components
  "85354-9",
  "55284-4",
  "85353-1",
  "8480-6",
  "8462-4",
  "8867-4",
  "96607-7",
  "96608-5",
  "96609-3",
  "bp-category",
  // CGM / glucose & AGP summaries
  "99504-3",
  "15074-8",
  "14745-4",
  "2339-0",
  "97507-8",
  "97506-0",
  "97510-2",
  "104638-2",
  "cgm-summary",
  "mean-glucose-mass-per-volume",
  "times-in-ranges",
  "gmi",
  "cv",
  "days-of-wear",
  "sensor-active-percentage",
]);

const VALID_GENDERS = new Set<AdministrativeGender>(["male", "female", "other", "unknown"]);
const VALID_COMPARATORS = new Set<QuantityComparator>(["<", "<=", ">=", ">"]);
const VALID_EMPTY_REASONS = new Set<SectionEmptyReason>(["nilknown", "unavailable", "notasked", "closed"]);
const VALID_CONDITION_CLINICAL = new Set<ConditionClinicalStatus>([
  "active",
  "recurrence",
  "relapse",
  "inactive",
  "remission",
  "resolved",
]);
const ABATEMENT_ALLOWED_CLINICAL = new Set<ConditionClinicalStatus>(["inactive", "remission", "resolved"]);
const VALID_CONDITION_VERIFICATION = new Set<ConditionVerificationStatus>([
  "unconfirmed",
  "provisional",
  "differential",
  "confirmed",
  "refuted",
]);
const VALID_ALLERGY_TYPE = new Set<AllergyType>(["allergy", "intolerance"]);
const VALID_ALLERGY_CLINICAL = new Set<AllergyClinicalStatus>(["active", "inactive", "resolved"]);
const VALID_ALLERGY_VERIFICATION = new Set<AllergyVerificationStatus>(["unconfirmed", "confirmed", "refuted"]);
const VALID_ALLERGY_CAT = new Set<AllergyCategory>(["food", "medication", "environment", "biologic"]);
const VALID_CRITICALITY = new Set<AllergyCriticality>(["low", "high", "unable-to-assess"]);
const VALID_REACTION_SEVERITY = new Set<ReactionSeverity>(["mild", "moderate", "severe"]);
const VALID_MED_STMT_STATUS = new Set<MedicationStatementStatus>([
  "active",
  "completed",
  "intended",
  "stopped",
  "on-hold",
  "unknown",
  "not-taken",
]);
const VALID_MED_REQ_STATUS = new Set<MedicationRequestStatus>([
  "active",
  "on-hold",
  "completed",
  "stopped",
  "unknown",
]);
const VALID_MED_REQ_INTENT = new Set<MedicationRequestIntent>(["order", "plan", "instance-order"]);
const VALID_IMM_STATUS = new Set<ImmunizationStatus>(["completed", "not-done"]);
const VALID_PROC_STATUS = new Set<ProcedureStatus>([
  "preparation",
  "in-progress",
  "not-done",
  "on-hold",
  "stopped",
  "completed",
  "unknown",
]);
const VALID_RESULT_OBS_STATUS = new Set<ResultObservationStatus>([
  "final",
  "preliminary",
  "amended",
  "corrected",
]);
const VALID_DEVICE_STATUS = new Set<DeviceUseStatus>([
  "active",
  "completed",
  "intended",
  "stopped",
  "on-hold",
]);
const VALID_CONSENT_STATUS = new Set<ConsentStatus>([
  "draft",
  "proposed",
  "active",
  "rejected",
  "inactive",
]);

const SOCIAL_TOBACCO_LOINC = "72166-2";
const SOCIAL_ALCOHOL_LOINC = "74013-4";

const PREGNANCY_STATUS_LOINC = "82810-3";
const PREGNANCY_EDD_LOINC = new Set(["11778-8", "11779-6", "11780-4"]);
const PREGNANCY_OUTCOME_LOINC = new Set([
  "11636-8",
  "11637-6",
  "11638-4",
  "11639-2",
  "11640-0",
  "11612-9",
  "11613-7",
  "11614-5",
  "33065-4",
]);
const PREGNANCY_ALL_LOINC = new Set([
  PREGNANCY_STATUS_LOINC,
  ...PREGNANCY_EDD_LOINC,
  ...PREGNANCY_OUTCOME_LOINC,
]);

/** Allowed top-level keys per resource type in closed SHC2 IPS profiles (used in strict mode). */
const STRICT_ALLOWED_FIELDS: Readonly<Record<string, ReadonlySet<string>>> = {
  Composition: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "type",
    "subject",
    "date",
    "author",
    "title",
    "custodian",
    "section",
  ]),
  Patient: new Set(["resourceType", "id", "meta", "identifier", "name", "gender", "birthDate"]),
  Organization: new Set(["resourceType", "id", "meta", "name", "address"]),
  AllergyIntolerance: new Set([
    "resourceType",
    "id",
    "meta",
    "clinicalStatus",
    "verificationStatus",
    "type",
    "category",
    "criticality",
    "code",
    "patient",
    "onsetDateTime",
    "note",
    "reaction",
  ]),
  Condition: new Set([
    "resourceType",
    "id",
    "meta",
    "clinicalStatus",
    "verificationStatus",
    "category",
    "severity",
    "code",
    "subject",
    "onsetDateTime",
    "abatementDateTime",
    "recordedDate",
    "note",
  ]),
  MedicationStatement: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "medicationCodeableConcept",
    "medicationReference",
    "subject",
    "effectiveDateTime",
    "_effectiveDateTime",
    "effectivePeriod",
    "note",
    "dosage",
  ]),
  MedicationRequest: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "intent",
    "medicationCodeableConcept",
    "medicationReference",
    "subject",
    "authoredOn",
    "note",
    "dosageInstruction",
  ]),
  Medication: new Set(["resourceType", "id", "meta", "code", "form"]),
  Immunization: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "vaccineCode",
    "patient",
    "occurrenceDateTime",
    "lotNumber",
    "note",
  ]),
  Procedure: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "code",
    "subject",
    "performedDateTime",
    "_performedDateTime",
    "note",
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
    "valueCodeableConcept",
    "valueString",
    "valueDateTime",
    "interpretation",
    "note",
    "referenceRange",
    "hasMember",
    "component",
  ]),
  Device: new Set(["resourceType", "id", "meta", "type", "patient"]),
  DeviceUseStatement: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "subject",
    "timingDateTime",
    "_timingDateTime",
    "timingPeriod",
    "device",
    "note",
  ]),
  Consent: new Set([
    "resourceType",
    "id",
    "meta",
    "status",
    "scope",
    "category",
    "patient",
    "dateTime",
    "policy",
    "policyRule",
    "provision",
  ]),
  Flag: new Set(["resourceType", "id", "meta", "status", "code", "subject", "period"]),
};

function declaresClosedIpsProfile(bundle: FhirResource): boolean {
  if (!isRecord(bundle.meta) || !Array.isArray(bundle.meta.profile)) return false;
  return bundle.meta.profile.some(
    (p) =>
      typeof p === "string" &&
      (p === SHC2_IPS_BUNDLE_PROFILE || p.startsWith(`${SHC2_IPS_BUNDLE_PROFILE}|`)),
  );
}

function isUnknownDataAbsentReasonExt(ext: unknown): boolean {
  if (!Array.isArray(ext) || ext.length !== 1) return false;
  const e0 = ext[0];
  if (!isRecord(e0)) return false;
  const keys = Object.keys(e0);
  return keys.length === 2 && e0.url === DAR_EXT_URL && e0.valueCode === "unknown";
}

function isUnknownDarPrimitive(shadow: unknown): boolean {
  if (!isRecord(shadow)) return false;
  const keys = Object.keys(shadow);
  return keys.length === 1 && keys[0] === "extension" && isUnknownDataAbsentReasonExt(shadow.extension);
}

function isUnknownDarPerformer(perf: unknown): boolean {
  if (!isRecord(perf)) return false;
  const keys = Object.keys(perf);
  return keys.length === 1 && keys[0] === "extension" && isUnknownDataAbsentReasonExt(perf.extension);
}

function dateHasDayPrecision(d: string): boolean {
  return /^\d{4}-\d{2}-\d{2}/.test(d);
}

function normalizeQuantityValue(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  if (Object.is(raw, -0) || Math.abs(raw) < 1e-12) return 0;
  // ips-full Decimal supports up to 18 significant digits and scale 0..=12.
  if (Math.abs(raw) >= 1e18) return undefined;
  const rounded = Math.abs(raw) >= 1e15 ? Math.round(raw) : Number(raw.toFixed(12));
  if (!Number.isFinite(rounded) || Math.abs(rounded) >= 1e18) return undefined;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function extractSimpleQuantity(
  raw: unknown,
  ctx?: FieldLogCtx,
  clinicalUnmapped?: FromBundleUnmappedItem[],
): SimpleQuantity | undefined {
  if (!isRecord(raw)) return undefined;
  const value = normalizeQuantityValue(raw.value);
  if (value === undefined) return undefined;
  if (typeof raw.comparator === "string" && raw.comparator.trim()) {
    if (ctx && clinicalUnmapped) {
      clinicalUnmapped.push({
        ...(ctx.entryIndex !== undefined && ctx.entryIndex >= 0 ? { entryIndex: ctx.entryIndex } : {}),
        resourceType: ctx.resourceType,
        path: `${ctx.path}.comparator`,
        reason: `SimpleQuantity comparator "${raw.comparator.trim()}" is not permitted by FHIR R4 SimpleQuantity; excluded`,
      });
    }
    return undefined;
  }
  const unit =
    sanitizeLoggedText(
      raw.code ?? raw.unit,
      64,
      ctx ? { ...ctx, path: `${ctx.path}.unit` } : undefined,
      clinicalUnmapped,
      { stripControlChars: true },
    ) ?? "1";
  return { value, unit };
}

function extractQuantity(
  raw: unknown,
  ctx?: FieldLogCtx,
  clinicalUnmapped?: FromBundleUnmappedItem[],
): Quantity | undefined {
  if (!isRecord(raw)) return undefined;
  const value = normalizeQuantityValue(raw.value);
  if (value === undefined) return undefined;
  const unit =
    sanitizeLoggedText(
      raw.code ?? raw.unit,
      64,
      ctx ? { ...ctx, path: `${ctx.path}.unit` } : undefined,
      clinicalUnmapped,
      { stripControlChars: true },
    ) ?? "1";
  let comparator: QuantityComparator | undefined;
  if (typeof raw.comparator === "string" && raw.comparator.trim()) {
    const c = raw.comparator.trim();
    if (VALID_COMPARATORS.has(c as QuantityComparator)) {
      comparator = c as QuantityComparator;
    } else {
      if (ctx && clinicalUnmapped) {
        clinicalUnmapped.push({
          ...(ctx.entryIndex !== undefined && ctx.entryIndex >= 0 ? { entryIndex: ctx.entryIndex } : {}),
          resourceType: ctx.resourceType,
          path: `${ctx.path}.comparator`,
          reason: `Unrecognized Quantity.comparator "${c}"; excluded`,
        });
      }
      return undefined;
    }
  }
  return { value, ...(comparator ? { comparator } : {}), unit };
}

function extractPeriod(raw: unknown): Period | undefined {
  if (!isRecord(raw)) return undefined;
  const start = normalizeFhirDate(raw.start, { stripMidnightUtc: true });
  const end = normalizeFhirDate(raw.end, { stripMidnightUtc: true });
  if (!start && !end) return undefined;
  return {
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
  };
}

function formatQuantityText(raw: unknown): string | undefined {
  if (!isRecord(raw)) return undefined;
  if (typeof raw.value !== "number" || !Number.isFinite(raw.value)) return undefined;
  const comp = typeof raw.comparator === "string" && raw.comparator.trim() ? raw.comparator.trim() : "";
  const rawUnit = sanitizeText(raw.unit ?? raw.code, { maxBytes: 32, stripControlChars: true });
  const unit = rawUnit === "mm[Hg]" ? "mmHg" : rawUnit;
  const numPart = comp ? `${comp} ${raw.value}` : String(raw.value);
  return unit ? `${numPart} ${unit}` : numPart;
}

function formatRatioText(raw: unknown): string | undefined {
  if (!isRecord(raw)) return undefined;
  const numStr = formatQuantityText(raw.numerator);
  const denStr = formatQuantityText(raw.denominator);
  if (numStr && denStr) return `${numStr} / ${denStr}`;
  return numStr ?? denStr;
}

function formatRangeText(raw: unknown): string | undefined {
  if (!isRecord(raw)) return undefined;
  const parts = [formatQuantityText(raw.low), formatQuantityText(raw.high)].filter(Boolean);
  return parts.length > 0 ? parts.join(" – ") : undefined;
}

function extractIpsCoding(
  raw: unknown,
  ctx?: FieldLogCtx,
  clinicalUnmapped?: FromBundleUnmappedItem[],
): Coding | undefined {
  if (!isRecord(raw)) return undefined;
  const system = sanitizeLoggedText(
    raw.system,
    512,
    ctx ? { ...ctx, path: `${ctx.path}.system` } : undefined,
    clinicalUnmapped,
  );
  const code = sanitizeLoggedText(
    raw.code,
    512,
    ctx ? { ...ctx, path: `${ctx.path}.code` } : undefined,
    clinicalUnmapped,
  );
  const display = sanitizeLoggedText(
    raw.display,
    512,
    ctx ? { ...ctx, path: `${ctx.path}.display` } : undefined,
    clinicalUnmapped,
  );
  if (!system && !code && !display) return undefined;
  const entry: Coding = {};
  if (system) entry.system = system;
  if (code) entry.code = code;
  if (display) entry.display = display;
  return entry;
}

function extractResourceNote(
  res: FhirResource,
  entryIndex: number,
  resourceType: string,
  strict: boolean,
  clinicalUnmapped: FromBundleUnmappedItem[],
): Annotation[] | undefined {
  if (!Array.isArray(res.note) || res.note.length === 0) return undefined;
  if (strict && res.note.length > 1) {
    clinicalUnmapped.push({
      ...(entryIndex >= 0 ? { entryIndex } : {}),
      resourceType,
      path: "note",
      reason: `${resourceType}.note had ${res.note.length} entries (closed SHC2 IPS profile allows at most 1)`,
    });
  }
  const parts: string[] = [];
  for (let i = 0; i < res.note.length; i++) {
    const n = res.note[i];
    if (!isRecord(n)) continue;
    if (strict) {
      for (const k of Object.keys(n)) {
        if (k !== "text") {
          clinicalUnmapped.push({
            ...(entryIndex >= 0 ? { entryIndex } : {}),
            resourceType,
            path: `note[${i}].${k}`,
            reason: `Unsupported ${resourceType}.note.${k} field in closed SHC2 IPS profile`,
          });
        }
      }
    }
    if (typeof n.text === "string" && n.text.trim()) {
      parts.push(n.text.trim());
    }
  }
  if (parts.length === 0) return undefined;
  const text = sanitizeLoggedText(
    parts.join("\n"),
    CAPS.noteMaxBytes,
    { entryIndex, resourceType, path: "note" },
    clinicalUnmapped,
  );
  return text ? [{ text }] : undefined;
}

function checkResourceNotes(
  res: FhirResource,
  entryIndex: number,
  resourceType: string,
  modelName: string,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (!Array.isArray(res.note)) return;
  const texts: string[] = [];
  for (const n of res.note) {
    if (isRecord(n) && typeof n.text === "string" && n.text.trim()) {
      texts.push(n.text.trim());
    }
  }
  if (texts.length === 0) return;
  clinicalUnmapped.push({
    ...(entryIndex >= 0 ? { entryIndex } : {}),
    resourceType,
    path: "note",
    reason: `${resourceType} free-text note not carried by ips-full ${modelName} model`,
    summary: truncateUtf8(texts.join("; "), 140),
  });
}

/** Validates a required status field against a wire-supported set without silently defaulting. */
function requireValidStatus<T extends string>(
  res: FhirResource,
  entryIndex: number,
  validSet: ReadonlySet<T>,
  clinicalUnmapped: FromBundleUnmappedItem[],
): T | undefined {
  const raw = typeof res.status === "string" ? res.status.trim() : "";
  if (raw && validSet.has(raw as T)) {
    return raw as T;
  }
  const resourceType = typeof res.resourceType === "string" ? res.resourceType : "Resource";
  const actual = raw ? `"${raw}"` : "missing";
  clinicalUnmapped.push({
    ...(entryIndex >= 0 ? { entryIndex } : {}),
    resourceType,
    path: "status",
    reason: `${resourceType}.status is ${actual} (cannot safely default or represent in ips-full without altering clinical meaning); excluded`,
    summary: summarizeResource(res),
  });
  return undefined;
}

function extractAuthorOrg(
  entry: IndexedBundleEntry | undefined,
  refMap: BundleRefMap,
  mapped: Set<number>,
  clinicalUnmapped: FromBundleUnmappedItem[],
  structuralIgnored: FromBundleIgnoredItem[],
): Organization | undefined {
  if (!entry) return undefined;
  const res = entry.resource;
  if (entry.entryIndex >= 0) {
    mapped.add(entry.entryIndex);
    checkResourceNarrative(res, entry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(res, entry.entryIndex, structuralIgnored);
  }

  if (entry.resourceType === "Organization") {
    const name = sanitizeLoggedText(
      res.name,
      512,
      { entryIndex: entry.entryIndex, resourceType: "Organization", path: "name" },
      clinicalUnmapped,
    );
    if (!name) return undefined;
    let country: string | undefined;
    if (Array.isArray(res.address)) {
      for (const addr of res.address) {
        if (isRecord(addr)) {
          country = sanitizeLoggedText(
            addr.country,
            64,
            { entryIndex: entry.entryIndex, resourceType: "Organization", path: "address.country" },
            clinicalUnmapped,
          );
          if (country) break;
        }
      }
    }
    return country ? { name, address: [{ country }] } : { name };
  }

  if (entry.resourceType === "Practitioner") {
    const hn = extractHumanName(res.name, { maxNameBytes: 256, maxGiven: 4 });
    const fullName = [hn.given?.join(" "), hn.family].filter(Boolean).join(" ").trim();
    const name = sanitizeLoggedText(
      fullName,
      512,
      { entryIndex: entry.entryIndex, resourceType: "Practitioner", path: "name" },
      clinicalUnmapped,
    );
    if (!name) return undefined;
    let country: string | undefined;
    if (Array.isArray(res.address)) {
      for (const addr of res.address) {
        if (isRecord(addr)) {
          country = sanitizeLoggedText(
            addr.country,
            64,
            { entryIndex: entry.entryIndex, resourceType: "Practitioner", path: "address.country" },
            clinicalUnmapped,
          );
          if (country) break;
        }
      }
    }
    const droppedFields: string[] = [];
    if (Array.isArray(res.identifier) && res.identifier.length > 0) droppedFields.push("identifier");
    if (Array.isArray(res.telecom) && res.telecom.length > 0) droppedFields.push("telecom");
    if (Array.isArray(res.qualification) && res.qualification.length > 0) droppedFields.push("qualification");
    if (
      Array.isArray(res.name) &&
      res.name.some((n) => isRecord(n) && ((Array.isArray(n.prefix) && n.prefix.length > 0) || (Array.isArray(n.suffix) && n.suffix.length > 0)))
    ) {
      droppedFields.push("name.prefix/suffix");
    }
    clinicalUnmapped.push({
      ...(entry.entryIndex >= 0 ? { entryIndex: entry.entryIndex } : {}),
      resourceType: "Practitioner",
      path: "author",
      reason:
        droppedFields.length > 0
          ? `Practitioner author flattened to Organization.name (dropped ${droppedFields.join(", ")})`
          : "Practitioner author flattened to Organization.name (closed IPS profile uses Organization)",
      summary: name,
    });
    return country ? { name, address: [{ country }] } : { name };
  }

  if (entry.resourceType === "PractitionerRole") {
    const orgEntry = refMap.resolve(res.organization, res);
    if (orgEntry) {
      const org = extractAuthorOrg(orgEntry, refMap, mapped, clinicalUnmapped, structuralIgnored);
      if (org) {
        const pracEntry = refMap.resolve(res.practitioner, res);
        if (pracEntry && pracEntry.entryIndex >= 0) {
          mapped.add(pracEntry.entryIndex);
          checkResourceNarrative(pracEntry.resource, pracEntry.entryIndex, clinicalUnmapped, structuralIgnored);
          recordStructuralMeta(pracEntry.resource, pracEntry.entryIndex, structuralIgnored);
        }
        return org;
      }
    }
    const pracEntry = refMap.resolve(res.practitioner, res);
    if (pracEntry) {
      return extractAuthorOrg(pracEntry, refMap, mapped, clinicalUnmapped, structuralIgnored);
    }
    const label = Array.isArray(res.code) ? codeableConceptLabel(res.code[0]) : undefined;
    const name = sanitizeLoggedText(
      label,
      512,
      { entryIndex: entry.entryIndex, resourceType: "PractitionerRole", path: "code" },
      clinicalUnmapped,
    );
    return name ? { name } : undefined;
  }

  if (entry.resourceType === "Device") {
    let name: string | undefined;
    if (Array.isArray(res.deviceName)) {
      for (const dn of res.deviceName) {
        if (isRecord(dn)) {
          name = sanitizeLoggedText(
            dn.name,
            512,
            { entryIndex: entry.entryIndex, resourceType: "Device", path: "deviceName.name" },
            clinicalUnmapped,
          );
          if (name) break;
        }
      }
    }
    if (!name) {
      name = sanitizeLoggedText(
        [res.manufacturer, res.modelNumber].filter((x) => typeof x === "string" && x.trim()).join(" ") ||
          codeableConceptLabel(res.type),
        512,
        { entryIndex: entry.entryIndex, resourceType: "Device", path: "type" },
        clinicalUnmapped,
      );
    }
    return name ? { name } : undefined;
  }

  return undefined;
}

function markSupportingRefs(
  res: FhirResource,
  refMap: BundleRefMap,
  mapped: Set<number>,
  clinicalUnmapped: FromBundleUnmappedItem[],
  structuralIgnored: FromBundleIgnoredItem[],
): void {
  const supportingTypes = new Set(["Organization", "Practitioner", "PractitionerRole", "Medication"]);
  const maybeMark = (ref: unknown) => {
    const target = refMap.resolve(ref, res);
    if (!target || target.entryIndex < 0 || mapped.has(target.entryIndex)) return;
    if (!supportingTypes.has(target.resourceType)) return;
    mapped.add(target.entryIndex);
    checkResourceNarrative(target.resource, target.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(target.resource, target.entryIndex, structuralIgnored);
    if (target.resourceType === "PractitionerRole") {
      maybeMark(target.resource.organization);
      maybeMark(target.resource.practitioner);
    }
  };

  for (const field of [
    "asserter",
    "recorder",
    "requester",
    "informationSource",
    "managingOrganization",
    "organization",
    "manufacturer",
    "custodian",
  ]) {
    maybeMark(res[field]);
  }
  for (const arrayField of ["author", "performer"]) {
    const arr = res[arrayField];
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (isUnknownDarPerformer(item)) continue;
      if (isRecord(item) && isRecord(item.actor)) {
        maybeMark(item.actor);
      } else {
        maybeMark(item);
      }
    }
  }
}

function extractInterpretationArray(
  raw: unknown,
  ctx?: FieldLogCtx,
  clinicalUnmapped?: FromBundleUnmappedItem[],
): CodeableConcept[] | undefined {
  const list = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
  if (list.length === 0) return undefined;
  if (list.length > 1 && ctx && clinicalUnmapped) {
    clinicalUnmapped.push({
      ...(ctx.entryIndex !== undefined && ctx.entryIndex >= 0 ? { entryIndex: ctx.entryIndex } : {}),
      resourceType: ctx.resourceType,
      path: ctx.path,
      reason: `Observation had ${list.length} interpretation entries; ips-full carries first only`,
    });
  }
  const cc = extractIpsConcept(list[0], ctx, clinicalUnmapped);
  return cc ? [cc] : undefined;
}

function extractResultCategory(
  raw: unknown,
  ctx: FieldLogCtx,
  clinicalUnmapped: FromBundleUnmappedItem[],
): ResultCategory | undefined {
  const list = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
  if (list.length === 0) return undefined;
  let sawLab = false;
  let sawImaging = false;
  let otherLabel: string | undefined;
  for (const item of list) {
    if (hasCoding(item, ["imaging"])) {
      sawImaging = true;
    } else if (hasCoding(item, ["laboratory"])) {
      sawLab = true;
    } else {
      const lbl = codeableConceptLabel(item);
      if (lbl && !otherLabel) otherLabel = lbl;
    }
  }
  if (sawImaging) return "imaging";
  if (sawLab) return undefined; // default laboratory
  if (otherLabel) {
    clinicalUnmapped.push({
      ...(ctx.entryIndex !== undefined && ctx.entryIndex >= 0 ? { entryIndex: ctx.entryIndex } : {}),
      resourceType: ctx.resourceType,
      path: ctx.path,
      reason: `Observation result category "${otherLabel}" is not laboratory or imaging; defaulted to laboratory`,
      summary: otherLabel,
    });
  }
  return undefined;
}

function classifySocialObs(cc: CodeableConcept): "tobacco" | "alcohol" | undefined {
  if (hasCoding(cc, [SOCIAL_TOBACCO_LOINC], LOINC_SYSTEM)) return "tobacco";
  if (hasCoding(cc, [SOCIAL_ALCOHOL_LOINC], LOINC_SYSTEM)) return "alcohol";
  return undefined;
}

function classifyPregnancyObs(cc: CodeableConcept): "status" | "edd" | "outcome" | undefined {
  if (hasCoding(cc, [PREGNANCY_STATUS_LOINC], LOINC_SYSTEM)) return "status";
  if (hasCoding(cc, PREGNANCY_EDD_LOINC, LOINC_SYSTEM)) return "edd";
  if (hasCoding(cc, PREGNANCY_OUTCOME_LOINC, LOINC_SYSTEM)) return "outcome";
  return undefined;
}

function classifyObservationSection(
  res: FhirResource,
  sectionLoinc: string | undefined,
): "results" | "vitalSigns" | "socialHistory" | "pregnancy" {
  if (sectionLoinc === SECTION_LOINC.vitalSigns) return "vitalSigns";
  if (sectionLoinc === SECTION_LOINC.socialHistory) return "socialHistory";
  if (sectionLoinc === SECTION_LOINC.pregnancy) return "pregnancy";
  if (sectionLoinc === SECTION_LOINC.results) return "results";

  if (Array.isArray(res.category)) {
    for (const cat of res.category) {
      if (hasCoding(cat, ["vital-signs"])) return "vitalSigns";
      if (hasCoding(cat, ["social-history"])) return "socialHistory";
    }
  }
  if (hasCoding(res.code, PREGNANCY_ALL_LOINC, LOINC_SYSTEM)) return "pregnancy";
  return "results";
}

function isIpsComposition(res: FhirResource): boolean {
  return res.resourceType === "Composition" && hasCoding(res.type, [IPS_DOC_LOINC]);
}

function orderedEntriesFor(
  ctx: IpsProjectionContext,
  sectionCode: string | undefined,
  predicate: (entry: IndexedBundleEntry) => boolean,
): IndexedBundleEntry[] {
  const out: IndexedBundleEntry[] = [];
  const seen = new Set<number>();
  if (sectionCode) {
    for (const idx of ctx.sectionOrderedIndices.get(sectionCode) ?? []) {
      const e = ctx.refMap.entries.find((x) => x.entryIndex === idx);
      if (e && predicate(e) && !seen.has(e.entryIndex)) {
        seen.add(e.entryIndex);
        out.push(e);
      }
    }
  }
  for (const e of ctx.refMap.entries) {
    if (predicate(e) && !seen.has(e.entryIndex)) {
      seen.add(e.entryIndex);
      out.push(e);
    }
  }
  return out;
}

function indexCompositionSections(ctx: IpsProjectionContext, compEntry: IndexedBundleEntry | undefined): void {
  if (!compEntry) return;
  ctx.mappedEntries.add(compEntry.entryIndex);
  checkResourceNarrative(compEntry.resource, compEntry.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
  recordStructuralMeta(compEntry.resource, compEntry.entryIndex, ctx.structuralIgnored);

  const recordSectionTarget = (
    target: IndexedBundleEntry,
    secCode: string,
    list: number[],
    visited: Set<number>,
  ) => {
    if (target.entryIndex < 0 || visited.has(target.entryIndex)) return;
    visited.add(target.entryIndex);
    if (!ctx.entrySectionLoinc.has(target.entryIndex)) {
      ctx.entrySectionLoinc.set(target.entryIndex, secCode);
    }
    if (!list.includes(target.entryIndex)) {
      list.push(target.entryIndex);
    }
    if (target.resourceType === "Observation" && Array.isArray(target.resource.hasMember)) {
      for (const mRef of target.resource.hasMember) {
        const member = ctx.refMap.resolve(mRef, target.resource);
        if (member && member.entryIndex >= 0) {
          recordSectionTarget(member, secCode, list, visited);
        }
      }
    }
  };

  if (!Array.isArray(compEntry.resource.section)) return;
  for (let sIdx = 0; sIdx < compEntry.resource.section.length; sIdx++) {
    const sec: unknown = compEntry.resource.section[sIdx];
    if (!isRecord(sec)) continue;
    checkNarrativeObject(
      sec.text,
      "Composition",
      compEntry.entryIndex,
      `section[${sIdx}].text`,
      ctx.clinicalUnmapped,
      ctx.structuralIgnored,
    );
    const secCode: string | undefined = firstCoding(sec.code)?.code;
    if (ctx.strict && (!secCode || !SUPPORTED_SECTION_LOINCS.has(secCode))) {
      ctx.clinicalUnmapped.push({
        entryIndex: compEntry.entryIndex,
        resourceType: "Composition",
        path: `section[${sIdx}].code`,
        reason: `Unsupported Composition section "${secCode ?? "missing"}" in closed SHC2 IPS profile`,
        summary: sanitizeText(sec.title, { maxBytes: 80 }) ?? secCode ?? `section[${sIdx}]`,
      });
    }
    if (secCode && Array.isArray(sec.entry) && sec.entry.length > 0) {
      const list = ctx.sectionOrderedIndices.get(secCode) ?? [];
      const visited = new Set<number>();
      for (let eIdx = 0; eIdx < sec.entry.length; eIdx++) {
        const ref = sec.entry[eIdx];
        const target = ctx.refMap.resolve(ref, compEntry.resource);
        if (target && target.entryIndex >= 0) {
          recordSectionTarget(target, secCode, list, visited);
        } else if (ctx.strict) {
          ctx.clinicalUnmapped.push({
            entryIndex: compEntry.entryIndex,
            resourceType: "Composition",
            path: `section[${sIdx}].entry[${eIdx}]`,
            reason: "Composition section entry reference could not be resolved in Bundle",
          });
        }
      }
      ctx.sectionOrderedIndices.set(secCode, list);
    } else if (isRecord(sec.emptyReason)) {
      const erCode = firstCoding(sec.emptyReason)?.code;
      const erLabel = codeableConceptLabel(sec.emptyReason) ?? erCode ?? "emptyReason";
      const mandatoryKey = secCode ? MANDATORY_SECTION_BY_LOINC[secCode] : undefined;
      if (mandatoryKey && erCode && VALID_EMPTY_REASONS.has(erCode as SectionEmptyReason)) {
        if (erCode === "nilknown") {
          ctx.structuralIgnored.push({
            entryIndex: compEntry.entryIndex,
            resourceType: "Composition",
            path: `section[${sIdx}].emptyReason`,
            reason: "Empty section emptyReason=nilknown (default for empty mandatory IPS section)",
          });
        } else {
          ctx.emptyReasons[mandatoryKey] = erCode as SectionEmptyReason;
        }
      } else {
        ctx.clinicalUnmapped.push({
          entryIndex: compEntry.entryIndex,
          resourceType: "Composition",
          path: `section[${sIdx}].emptyReason`,
          reason: `Section emptyReason (${erLabel}) not representable by ips-full`,
          summary: `${sanitizeText(sec.title, { maxBytes: 80 }) ?? secCode ?? `section[${sIdx}]`}: ${erLabel}`,
        });
      }
    }
  }
}

function expandToBundleInstant(d: string): string {
  if (/^\d{4}$/.test(d)) return `${d}-01-01T00:00:00Z`;
  if (/^\d{4}-\d{2}$/.test(d)) return `${d}-01T00:00:00Z`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return `${d}T00:00:00Z`;
  return d.includes("T") ? d : `${d}T00:00:00Z`;
}

function extractBundleIdentifier(
  ctx: IpsProjectionContext,
  bundle: FhirResource,
): Identifier | undefined {
  if (!isRecord(bundle.identifier)) return undefined;
  const value = sanitizeLoggedText(
    bundle.identifier.value,
    512,
    { resourceType: "Bundle", path: "identifier.value" },
    ctx.clinicalUnmapped,
  );
  if (!value) return undefined;
  const system = sanitizeLoggedText(
    bundle.identifier.system,
    512,
    { resourceType: "Bundle", path: "identifier.system" },
    ctx.clinicalUnmapped,
  );
  return system ? { system, value } : { value };
}

function extractBundleTimestamp(
  bundle: FhirResource,
  summaryDate: string,
): string | undefined {
  const rawTs = normalizeFhirDate(bundle.timestamp, { stripMidnightUtc: true });
  if (!rawTs) return undefined;
  if (expandToBundleInstant(rawTs) === expandToBundleInstant(summaryDate)) {
    return undefined;
  }
  return rawTs;
}

function extractSummaryDate(
  ctx: IpsProjectionContext,
  bundle: FhirResource,
  compEntry: IndexedBundleEntry | undefined,
): string {
  const rawDate = compEntry?.resource.date ?? bundle.timestamp;
  const summaryDate = normalizeFhirDate(rawDate, { stripMidnightUtc: true });
  if (summaryDate) return summaryDate;

  ctx.clinicalUnmapped.push({
    ...(compEntry ? { entryIndex: compEntry.entryIndex } : {}),
    resourceType: compEntry ? "Composition" : "Bundle",
    path: compEntry ? "date" : "timestamp",
    reason: "Summary date missing or unparseable; defaulted to 1970-01-01",
  });
  return "1970-01-01";
}

function extractIpsPatient(ctx: IpsProjectionContext): Patient {
  const patEntry = ctx.scope.primaryPatient;
  let family = "Unknown";
  let given: string[] = ["Unknown"];
  let birthDate = "1900-01-01";
  let gender: AdministrativeGender = "unknown";
  let identifier: Identifier | undefined;

  if (patEntry && patEntry.resourceType === "Patient") {
    const pRes = patEntry.resource;
    ctx.mappedEntries.add(patEntry.entryIndex);
    checkResourceNarrative(pRes, patEntry.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(pRes, patEntry.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(pRes, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);
    checkPatientSafetyFields(pRes, patEntry.entryIndex, "ips-full", ctx.clinicalUnmapped);

    if (Array.isArray(pRes.name)) {
      if (ctx.strict && pRes.name.length > 1) {
        ctx.clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "name",
          reason: `Patient had ${pRes.name.length} name entries; closed SHC2 IPS profile allows 1`,
        });
      }
      for (let nIdx = 0; nIdx < pRes.name.length; nIdx++) {
        const rawN = pRes.name[nIdx];
        if (!isRecord(rawN)) continue;
        if (typeof rawN.family === "string" && utf8ByteLength(rawN.family.trim()) > 512) {
          sanitizeLoggedText(
            rawN.family,
            512,
            { entryIndex: patEntry.entryIndex, resourceType: "Patient", path: `name[${nIdx}].family` },
            ctx.clinicalUnmapped,
          );
        }
        if (Array.isArray(rawN.given)) {
          if (rawN.given.length > 8) {
            ctx.clinicalUnmapped.push({
              entryIndex: patEntry.entryIndex,
              resourceType: "Patient",
              path: `name[${nIdx}].given`,
              reason: `Patient had ${rawN.given.length} given names; kept first 8 (ips-full maxItems)`,
            });
          }
          for (let gIdx = 0; gIdx < Math.min(rawN.given.length, 8); gIdx++) {
            const gVal = rawN.given[gIdx];
            if (typeof gVal === "string" && utf8ByteLength(gVal.trim()) > 512) {
              sanitizeLoggedText(
                gVal,
                512,
                { entryIndex: patEntry.entryIndex, resourceType: "Patient", path: `name[${nIdx}].given[${gIdx}]` },
                ctx.clinicalUnmapped,
              );
            }
          }
        }
      }
    }

    const hn = extractHumanName(pRes.name, { maxNameBytes: 512, maxGiven: 8 });
    if (hn.family) {
      family = scrubUnpairedSurrogates(hn.family);
    } else {
      ctx.clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "name.family",
        reason: "Patient family name missing; defaulted to 'Unknown'",
      });
    }
    if (hn.given && hn.given.length > 0) {
      given = hn.given.map((g) => scrubUnpairedSurrogates(g));
    } else {
      ctx.clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "name.given",
        reason: "Patient given name missing; defaulted to ['Unknown']",
      });
    }

    const parsedDob = normalizeFhirDate(pRes.birthDate, { stripMidnightUtc: true });
    if (parsedDob) {
      birthDate = parsedDob;
    } else {
      ctx.clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "birthDate",
        reason: "Patient birthDate missing; defaulted to '1900-01-01'",
      });
    }

    if (typeof pRes.gender === "string" && pRes.gender.trim()) {
      const rawGender = pRes.gender.trim();
      if (VALID_GENDERS.has(rawGender as AdministrativeGender)) {
        gender = rawGender as AdministrativeGender;
      } else {
        ctx.clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "gender",
          reason: `Unrecognized Patient.gender "${rawGender}" mapped to "unknown"`,
        });
      }
    } else if (ctx.strict) {
      ctx.clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "gender",
        reason: "Patient.gender is required in closed SHC2 IPS profile",
      });
    }

    if (Array.isArray(pRes.identifier)) {
      if (ctx.strict && pRes.identifier.length > 1) {
        ctx.clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "identifier",
          reason: `Patient had ${pRes.identifier.length} identifiers; closed SHC2 IPS profile allows at most 1`,
        });
      }
      let mrIdent: Identifier | undefined;
      let firstIdent: Identifier | undefined;
      for (let iIdx = 0; iIdx < pRes.identifier.length; iIdx++) {
        const rawIdent = pRes.identifier[iIdx];
        if (!isRecord(rawIdent)) continue;
        const val = sanitizeLoggedText(
          rawIdent.value,
          512,
          { entryIndex: patEntry.entryIndex, resourceType: "Patient", path: `identifier[${iIdx}].value` },
          ctx.clinicalUnmapped,
        );
        if (!val) continue;
        const sys = sanitizeLoggedText(
          rawIdent.system,
          512,
          { entryIndex: patEntry.entryIndex, resourceType: "Patient", path: `identifier[${iIdx}].system` },
          ctx.clinicalUnmapped,
        );
        const built: Identifier = sys ? { system: sys, value: val } : { value: val };
        if (!firstIdent) firstIdent = built;
        if (!mrIdent && hasCoding(rawIdent.type, ["MR"])) {
          mrIdent = built;
        }
      }
      identifier = mrIdent ?? firstIdent;
    }
  } else {
    ctx.clinicalUnmapped.push({
      resourceType: "Patient",
      reason: "No Patient resource found in Bundle; placeholder patient populated",
    });
  }

  return {
    name: [{ family, given }],
    birthDate,
    gender,
    ...(identifier ? { identifier: [identifier] } : {}),
  };
}

function extractAuthorAndCustodian(
  ctx: IpsProjectionContext,
  compEntry: IndexedBundleEntry | undefined,
): { author: Organization; custodian?: Organization } {
  let author: Organization | undefined;
  let authorEntryIndex: number | undefined;

  if (compEntry && Array.isArray(compEntry.resource.author) && compEntry.resource.author.length > 0) {
    for (let i = 0; i < compEntry.resource.author.length; i++) {
      const authorRef = compEntry.resource.author[i];
      const resolved = ctx.refMap.resolve(authorRef, compEntry.resource);
      if (resolved) {
        if (!author) {
          author = extractAuthorOrg(
            resolved,
            ctx.refMap,
            ctx.mappedEntries,
            ctx.clinicalUnmapped,
            ctx.structuralIgnored,
          );
          if (author) authorEntryIndex = resolved.entryIndex;
        } else if (resolved.entryIndex >= 0 && !ctx.mappedEntries.has(resolved.entryIndex)) {
          ctx.mappedEntries.add(resolved.entryIndex);
          checkResourceNarrative(resolved.resource, resolved.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
          recordStructuralMeta(resolved.resource, resolved.entryIndex, ctx.structuralIgnored);
          markSupportingRefs(
            resolved.resource,
            ctx.refMap,
            ctx.mappedEntries,
            ctx.clinicalUnmapped,
            ctx.structuralIgnored,
          );
        }
      } else if (!author && isRecord(authorRef)) {
        const disp = sanitizeLoggedText(
          authorRef.display,
          512,
          { entryIndex: compEntry.entryIndex, resourceType: "Composition", path: `author[${i}].display` },
          ctx.clinicalUnmapped,
        );
        if (disp) author = { name: disp };
      }
    }
  }
  if (!author) {
    const firstOrg = ctx.refMap.entries.find((e) => e.resourceType === "Organization");
    if (firstOrg) {
      author = extractAuthorOrg(
        firstOrg,
        ctx.refMap,
        ctx.mappedEntries,
        ctx.clinicalUnmapped,
        ctx.structuralIgnored,
      );
      authorEntryIndex = firstOrg.entryIndex;
    }
  }
  if (!author) {
    if (ctx.strict) {
      ctx.clinicalUnmapped.push({
        resourceType: "Organization",
        path: "author",
        reason: "Author Organization missing in closed SHC2 IPS profile",
      });
    }
    author = { name: "Unknown Author" };
  }

  let custodian: Organization | undefined;
  if (compEntry && compEntry.resource.custodian) {
    const custResolved = ctx.refMap.resolve(compEntry.resource.custodian, compEntry.resource);
    if (custResolved) {
      if (custResolved.entryIndex !== authorEntryIndex) {
        const custOrg = extractAuthorOrg(
          custResolved,
          ctx.refMap,
          ctx.mappedEntries,
          ctx.clinicalUnmapped,
          ctx.structuralIgnored,
        );
        const authorCountry = author.address?.[0]?.country;
        const custCountry = custOrg?.address?.[0]?.country;
        if (custOrg && (custOrg.name !== author.name || custCountry !== authorCountry)) {
          custodian = custOrg;
        }
      }
    } else if (isRecord(compEntry.resource.custodian)) {
      const disp = sanitizeLoggedText(
        compEntry.resource.custodian.display,
        512,
        { entryIndex: compEntry.entryIndex, resourceType: "Composition", path: "custodian.display" },
        ctx.clinicalUnmapped,
      );
      if (disp && disp !== author.name) {
        custodian = { name: disp };
      }
    }
  }

  return { author, custodian };
}

function projectAllergies(ctx: IpsProjectionContext): AllergyIntolerance[] {
  const allergies: AllergyIntolerance[] = [];
  for (const e of orderedEntriesFor(ctx, SECTION_LOINC.allergies, (x) => x.resourceType === "AllergyIntolerance")) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    // Validate verificationStatus: unconfirmed | confirmed | refuted are supported; entered-in-error or unknown MUST be excluded.
    let verificationStatus: AllergyVerificationStatus | undefined;
    if (res.verificationStatus !== undefined) {
      const vsCode = firstCoding(res.verificationStatus)?.code;
      if (vsCode && VALID_ALLERGY_VERIFICATION.has(vsCode as AllergyVerificationStatus)) {
        verificationStatus = vsCode as AllergyVerificationStatus;
      } else {
        const vsLabel = vsCode ?? codeableConceptLabel(res.verificationStatus) ?? "invalid";
        ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "verificationStatus",
          reason: `AllergyIntolerance.verificationStatus is "${vsLabel}" (cannot represent in ips-full without altering clinical meaning); excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
    }

    if (allergies.length >= CAPS.allergies) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.allergies} allergies`,
        summary: summarizeResource(res),
      });
      continue;
    }

    const code = extractIpsConcept(
      res.code,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "code" },
      ctx.clinicalUnmapped,
    );
    if (!code) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "code",
        reason: "AllergyIntolerance missing code; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    const item: AllergyIntolerance = { code };
    if (typeof res.type === "string" && VALID_ALLERGY_TYPE.has(res.type as AllergyType)) {
      item.type = res.type as AllergyType;
    } else if (res.type !== undefined) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "type",
        reason: `Unrecognized AllergyIntolerance.type "${String(res.type)}" omitted`,
      });
    }

    const cs = firstCoding(res.clinicalStatus)?.code;
    if (cs && VALID_ALLERGY_CLINICAL.has(cs as AllergyClinicalStatus)) {
      item.clinicalStatus = cs as AllergyClinicalStatus;
    } else if (res.clinicalStatus !== undefined) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "clinicalStatus",
        reason: `Unrecognized AllergyIntolerance.clinicalStatus "${cs ?? codeableConceptLabel(res.clinicalStatus) ?? "invalid"}" omitted`,
      });
    }

    if (verificationStatus) {
      item.verificationStatus = verificationStatus;
    }

    if (Array.isArray(res.category)) {
      const validCats: AllergyCategory[] = [];
      for (const cat of res.category) {
        if (typeof cat === "string" && VALID_ALLERGY_CAT.has(cat as AllergyCategory)) {
          validCats.push(cat as AllergyCategory);
        }
      }
      if (validCats.length > 0) {
        item.category = [validCats[0]!];
      }
      if (res.category.length > 1) {
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "category",
          reason: `AllergyIntolerance had ${res.category.length} categories; ips-full carries first only`,
        });
      }
    }

    if (typeof res.criticality === "string" && VALID_CRITICALITY.has(res.criticality as AllergyCriticality)) {
      item.criticality = res.criticality as AllergyCriticality;
    }

    if (Array.isArray(res.reaction) && isRecord(res.reaction[0])) {
      const r0 = res.reaction[0];
      let manif: CodeableConcept | undefined;
      if (Array.isArray(r0.manifestation) && r0.manifestation.length > 0) {
        manif = extractIpsConcept(
          r0.manifestation[0],
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "reaction[0].manifestation[0]" },
          ctx.clinicalUnmapped,
        );
        if (r0.manifestation.length > 1) {
          const extras = r0.manifestation
            .slice(1)
            .map((m) => codeableConceptLabel(m))
            .filter(Boolean)
            .join(", ");
          ctx.clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: "reaction[0].manifestation",
            reason: `AllergyIntolerance reaction had ${r0.manifestation.length} manifestations; ips-full carries first only`,
            ...(extras ? { summary: extras } : {}),
          });
        }
      } else if (typeof r0.description === "string") {
        const desc = sanitizeLoggedText(
          r0.description,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "reaction[0].description" },
          ctx.clinicalUnmapped,
        );
        if (desc) manif = { text: desc };
      }

      const sev =
        typeof r0.severity === "string" && VALID_REACTION_SEVERITY.has(r0.severity as ReactionSeverity)
          ? (r0.severity as ReactionSeverity)
          : undefined;

      if (manif) {
        const rx: AllergyReaction = {
          manifestation: [manif],
          ...(sev ? { severity: sev } : {}),
        };
        item.reaction = [rx];
      } else if (sev) {
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "reaction[0]",
          reason: "AllergyIntolerance reaction had severity without manifestation; omitted",
        });
      }

      if (res.reaction.length > 1) {
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "reaction",
          reason: `AllergyIntolerance had ${res.reaction.length} reaction entries; ips-full carries first only`,
          summary: summarizeResource(res),
        });
      }
    }

    const onset = normalizeFhirDate(
      res.onsetDateTime ??
        (isRecord(res.onsetPeriod) ? res.onsetPeriod.start : undefined) ??
        res.onsetString,
      { stripMidnightUtc: true },
    );
    if (onset) {
      item.onsetDateTime = onset;
    } else if (typeof res.onsetString === "string" && res.onsetString.trim()) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "onsetString",
        reason: "AllergyIntolerance non-date onsetString not carried by ips-full AllergyIntolerance model",
        summary: truncateUtf8(res.onsetString.trim(), 140),
      });
    } else if (isRecord(res.onsetAge)) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "onsetAge",
        reason: "AllergyIntolerance onsetAge not carried by ips-full AllergyIntolerance model",
        summary: formatQuantityText(res.onsetAge) ?? summarizeResource(res),
      });
    } else if (isRecord(res.onsetRange)) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "onsetRange",
        reason: "AllergyIntolerance onsetRange not carried by ips-full AllergyIntolerance model",
        summary: summarizeResource(res),
      });
    }

    if (Array.isArray(res.extension)) {
      for (let extIdx = 0; extIdx < res.extension.length; extIdx++) {
        const ext = res.extension[extIdx];
        if (!isRecord(ext)) continue;
        const url = typeof ext.url === "string" ? ext.url : "";
        if (url === DAR_EXT_URL) continue;
        const shortName = url.split("/").pop() || `extension[${extIdx}]`;
        const valSummary =
          (typeof ext.valueDateTime === "string" && ext.valueDateTime) ||
          (typeof ext.valueString === "string" && ext.valueString) ||
          (typeof ext.valueCode === "string" && ext.valueCode) ||
          (isRecord(ext.valueCodeableConcept) ? codeableConceptLabel(ext.valueCodeableConcept) : undefined) ||
          (isRecord(ext.valueQuantity) ? formatQuantityText(ext.valueQuantity) : undefined) ||
          url;
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: `extension[${shortName}]`,
          reason: `AllergyIntolerance extension "${url || shortName}" not carried by ips-full AllergyIntolerance model`,
          ...(valSummary ? { summary: truncateUtf8(valSummary, 140) } : {}),
        });
      }
    }

    const note = extractResourceNote(res, e.entryIndex, "AllergyIntolerance", ctx.strict, ctx.clinicalUnmapped);
    if (note) item.note = note;
    allergies.push(item);
  }
  return allergies;
}

function projectProblems(ctx: IpsProjectionContext): Condition[] {
  const problems: Condition[] = [];
  for (const e of orderedEntriesFor(ctx, SECTION_LOINC.problems, (x) => x.resourceType === "Condition")) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    // Reject entered-in-error verificationStatus (not representable in closed IPS summaries).
    let verificationStatus: ConditionVerificationStatus | undefined;
    if (res.verificationStatus !== undefined) {
      const vsCode = firstCoding(res.verificationStatus)?.code;
      if (vsCode && VALID_CONDITION_VERIFICATION.has(vsCode as ConditionVerificationStatus)) {
        verificationStatus = vsCode as ConditionVerificationStatus;
      } else {
        const vsLabel = vsCode ?? codeableConceptLabel(res.verificationStatus) ?? "invalid";
        ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "verificationStatus",
          reason: `Condition.verificationStatus is "${vsLabel}" (excluded by ips-full closed profile); excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
    }

    if (problems.length >= CAPS.problems) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.problems} problems`,
        summary: summarizeResource(res),
      });
      continue;
    }

    const code = extractIpsConcept(
      res.code,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "code" },
      ctx.clinicalUnmapped,
    );
    if (!code) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "code",
        reason: "Condition missing code; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    const item: Condition = { code };
    const cs = firstCoding(res.clinicalStatus)?.code;
    if (cs && VALID_CONDITION_CLINICAL.has(cs as ConditionClinicalStatus)) {
      item.clinicalStatus = cs as ConditionClinicalStatus;
    } else if (res.clinicalStatus !== undefined) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "clinicalStatus",
        reason: `Unrecognized Condition.clinicalStatus "${cs ?? codeableConceptLabel(res.clinicalStatus) ?? "invalid"}" omitted`,
      });
    }

    if (verificationStatus) {
      item.verificationStatus = verificationStatus;
    }

    const sev = extractIpsConcept(
      res.severity,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "severity" },
      ctx.clinicalUnmapped,
    );
    if (sev) item.severity = sev;

    const directOnset = normalizeFhirDate(
      res.onsetDateTime ?? (isRecord(res.onsetPeriod) ? res.onsetPeriod.start : undefined),
      { stripMidnightUtc: true },
    );
    if (directOnset) {
      item.onsetDateTime = directOnset;
    } else if (typeof res.onsetString === "string" && res.onsetString.trim()) {
      const parsedStr = normalizeFhirDate(res.onsetString, { stripMidnightUtc: true });
      if (parsedStr) {
        item.onsetDateTime = parsedStr;
      } else {
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "onsetString",
          reason: "Condition non-date onsetString not carried by ips-full Condition model",
          summary: truncateUtf8(res.onsetString.trim(), 140),
        });
      }
    } else if (isRecord(res.onsetAge)) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: "onsetAge",
        reason: "Condition onsetAge not carried by ips-full Condition model",
        summary: formatQuantityText(res.onsetAge) ?? summarizeResource(res),
      });
    } else if (isRecord(res.onsetRange)) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path: "onsetRange",
        reason: "Condition onsetRange not carried by ips-full Condition model",
        summary: summarizeResource(res),
      });
    }

    // Condition.recordedDate is now natively preserved (never promoted to onsetDateTime).
    if (res.recordedDate !== undefined) {
      const recDate = normalizeFhirDate(res.recordedDate, { stripMidnightUtc: true });
      if (recDate) {
        item.recordedDate = recDate;
      } else {
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: "recordedDate",
          reason: "Condition.recordedDate could not be parsed as a valid FHIR date/dateTime",
          summary: String(res.recordedDate).slice(0, 80),
        });
      }
    }

    // Condition.abatementDateTime is natively preserved when con-4 is satisfied (clinicalStatus in inactive|remission|resolved).
    const directAbatement = normalizeFhirDate(
      res.abatementDateTime ?? (isRecord(res.abatementPeriod) ? res.abatementPeriod.start ?? res.abatementPeriod.end : undefined),
      { stripMidnightUtc: true },
    );
    if (directAbatement) {
      if (item.clinicalStatus && ABATEMENT_ALLOWED_CLINICAL.has(item.clinicalStatus)) {
        item.abatementDateTime = directAbatement;
      } else {
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Condition",
          path: res.abatementDateTime ? "abatementDateTime" : "abatementPeriod",
          reason:
            "Condition abatement requires clinicalStatus inactive, remission, or resolved per FHIR R4 con-4; omitted",
          summary: summarizeResource(res),
        });
      }
    } else if (
      isRecord(res.abatementAge) ||
      isRecord(res.abatementRange) ||
      (typeof res.abatementString === "string" && res.abatementString.trim())
    ) {
      const path = isRecord(res.abatementAge)
        ? "abatementAge"
        : isRecord(res.abatementRange)
          ? "abatementRange"
          : "abatementString";
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Condition",
        path,
        reason: `Condition.${path} not carried by ips-full Condition model`,
        summary: summarizeResource(res),
      });
    }

    const note = extractResourceNote(res, e.entryIndex, "Condition", ctx.strict, ctx.clinicalUnmapped);
    if (note) item.note = note;
    problems.push(item);
  }
  return problems;
}

function formatTimingRepeat(repeat: Record<string, unknown>): string | undefined {
  const parts: string[] = [];
  const freq = typeof repeat.frequency === "number" && Number.isFinite(repeat.frequency) ? repeat.frequency : undefined;
  const freqMax =
    typeof repeat.frequencyMax === "number" && Number.isFinite(repeat.frequencyMax) ? repeat.frequencyMax : undefined;
  const count = typeof repeat.count === "number" && Number.isFinite(repeat.count) ? repeat.count : undefined;
  const period = typeof repeat.period === "number" && Number.isFinite(repeat.period) ? repeat.period : undefined;
  const periodMax =
    typeof repeat.periodMax === "number" && Number.isFinite(repeat.periodMax) ? repeat.periodMax : undefined;
  const periodUnit = typeof repeat.periodUnit === "string" && repeat.periodUnit.trim() ? repeat.periodUnit.trim() : undefined;

  if (freq !== undefined || period !== undefined || periodUnit !== undefined) {
    const fStr =
      freq !== undefined ? (freqMax !== undefined ? `${freq}-${freqMax}x` : `${freq}x`) : count !== undefined ? `${count}x` : "";
    const pStr =
      period !== undefined
        ? `${periodMax !== undefined ? `${period}-${periodMax}` : period}${periodUnit ? ` ${periodUnit}` : ""}`
        : periodUnit ?? "";
    if (fStr && pStr) parts.push(`${fStr} per ${pStr}`);
    else if (fStr) parts.push(fStr);
    else if (pStr) parts.push(`every ${pStr}`);
  } else if (count !== undefined) {
    parts.push(`${count}x`);
  }

  if (Array.isArray(repeat.when) && repeat.when.length > 0) {
    const w = repeat.when.filter((x): x is string => typeof x === "string" && x.trim().length > 0).join(", ");
    if (w) parts.push(w);
  }
  if (Array.isArray(repeat.dayOfWeek) && repeat.dayOfWeek.length > 0) {
    const d = repeat.dayOfWeek.filter((x): x is string => typeof x === "string" && x.trim().length > 0).join(", ");
    if (d) parts.push(d);
  }
  if (Array.isArray(repeat.timeOfDay) && repeat.timeOfDay.length > 0) {
    const t = repeat.timeOfDay.filter((x): x is string => typeof x === "string" && x.trim().length > 0).join(", ");
    if (t) parts.push(`at ${t}`);
  }
  if (typeof repeat.duration === "number" && Number.isFinite(repeat.duration)) {
    const du = typeof repeat.durationUnit === "string" && repeat.durationUnit.trim() ? ` ${repeat.durationUnit.trim()}` : "";
    parts.push(`for ${repeat.duration}${du}`);
  }
  if (isRecord(repeat.boundsDuration)) {
    const bd = formatQuantityText(repeat.boundsDuration);
    if (bd) parts.push(`duration ${bd}`);
  } else if (isRecord(repeat.boundsPeriod)) {
    const bp = [repeat.boundsPeriod.start, repeat.boundsPeriod.end]
      .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
      .join(" – ");
    if (bp) parts.push(bp);
  }
  return parts.length > 0 ? parts.join("; ") : undefined;
}

function extractDosageEntry(
  res: FhirResource,
  entryIndex: number,
  dosageField: "dosage" | "dosageInstruction",
  dosageList: unknown[],
  clinicalUnmapped: FromBundleUnmappedItem[],
): Dosage | undefined {
  if (dosageList.length > 1) {
    clinicalUnmapped.push({
      entryIndex,
      resourceType: String(res.resourceType ?? "MedicationStatement"),
      path: dosageField,
      reason: `${String(res.resourceType)} had ${dosageList.length} ${dosageField} entries; ips-full carries first only`,
      summary: summarizeResource(res),
    });
  }
  const d0 = isRecord(dosageList[0]) ? dosageList[0] : undefined;
  if (!d0) return undefined;

  const resourceType = String(res.resourceType ?? "MedicationStatement");
  const dosage: Dosage = {};
  let hasAny = false;

  if (typeof d0.text === "string" && d0.text.trim()) {
    const txt = sanitizeLoggedText(
      d0.text,
      512,
      { entryIndex, resourceType, path: `${dosageField}[0].text` },
      clinicalUnmapped,
    );
    if (txt) {
      dosage.text = txt;
      hasAny = true;
    }
  } else if (isRecord(d0.timing) && isRecord(d0.timing.code)) {
    const timingLabel = codeableConceptLabel(d0.timing.code);
    const txt = sanitizeLoggedText(
      timingLabel,
      512,
      { entryIndex, resourceType, path: `${dosageField}[0].timing.code` },
      clinicalUnmapped,
    );
    if (txt) {
      dosage.text = txt;
      hasAny = true;
    }
  }

  if (isRecord(d0.timing)) {
    if (isRecord(d0.timing.repeat)) {
      const repeatText = formatTimingRepeat(d0.timing.repeat);
      if (!dosage.text && repeatText) {
        const txt = sanitizeLoggedText(
          repeatText,
          512,
          { entryIndex, resourceType, path: `${dosageField}[0].timing.repeat` },
          clinicalUnmapped,
        );
        if (txt) {
          dosage.text = txt;
          hasAny = true;
        }
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: `${dosageField}[0].timing.repeat`,
          reason: `${resourceType} structured timing.repeat projected to ${dosageField}[0].text (closed ips-full Dosage omits structured timing)`,
          summary: repeatText,
        });
      } else {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: `${dosageField}[0].timing.repeat`,
          reason: `${resourceType} structured timing.repeat not carried separately from ${dosageField}[0].text`,
          ...(repeatText ? { summary: repeatText } : {}),
        });
      }
    }
    if (Array.isArray(d0.timing.event) && d0.timing.event.length > 0) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType,
        path: `${dosageField}[0].timing.event`,
        reason: `${resourceType} timing.event not carried by ips-full Dosage model`,
      });
    }
  }

  if (typeof d0.asNeededBoolean === "boolean") {
    dosage.asNeededBoolean = d0.asNeededBoolean;
    hasAny = true;
  } else if (isRecord(d0.asNeededCodeableConcept)) {
    const prnLabel = codeableConceptLabel(d0.asNeededCodeableConcept);
    dosage.asNeededBoolean = true;
    hasAny = true;
    if (prnLabel) {
      if (!dosage.text) {
        dosage.text = sanitizeLoggedText(
          prnLabel,
          512,
          { entryIndex, resourceType, path: `${dosageField}[0].asNeededCodeableConcept` },
          clinicalUnmapped,
        );
      } else {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: `${dosageField}[0].asNeededCodeableConcept`,
          reason: `${resourceType} asNeededCodeableConcept reason not carried separately from asNeededBoolean`,
          summary: prnLabel,
        });
      }
    }
  }

  const route = extractIpsConcept(
    d0.route,
    { entryIndex, resourceType, path: `${dosageField}[0].route` },
    clinicalUnmapped,
  );
  if (route) {
    dosage.route = route;
    hasAny = true;
  }

  if (Array.isArray(d0.doseAndRate)) {
    if (isRecord(d0.doseAndRate[0])) {
      const dr0 = d0.doseAndRate[0];
      const dq = extractSimpleQuantity(
        dr0.doseQuantity,
        { entryIndex, resourceType, path: `${dosageField}[0].doseAndRate[0].doseQuantity` },
        clinicalUnmapped,
      );
      if (dq) {
        dosage.doseAndRate = [{ doseQuantity: dq }];
        hasAny = true;
      }

      if (isRecord(dr0.doseRange)) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: `${dosageField}[0].doseAndRate[0].doseRange`,
          reason: `${resourceType} doseRange not carried by ips-full Dosage model`,
          ...(formatRangeText(dr0.doseRange) ? { summary: formatRangeText(dr0.doseRange) } : {}),
        });
      }
      if (isRecord(dr0.rateQuantity)) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: `${dosageField}[0].doseAndRate[0].rateQuantity`,
          reason: `${resourceType} rateQuantity not carried by ips-full Dosage model`,
          ...(formatQuantityText(dr0.rateQuantity) ? { summary: formatQuantityText(dr0.rateQuantity) } : {}),
        });
      }
      if (isRecord(dr0.rateRange)) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: `${dosageField}[0].doseAndRate[0].rateRange`,
          reason: `${resourceType} rateRange not carried by ips-full Dosage model`,
          ...(formatRangeText(dr0.rateRange) ? { summary: formatRangeText(dr0.rateRange) } : {}),
        });
      }
      if (isRecord(dr0.rateRatio)) {
        clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: `${dosageField}[0].doseAndRate[0].rateRatio`,
          reason: `${resourceType} rateRatio not carried by ips-full Dosage model`,
          ...(formatRatioText(dr0.rateRatio) ? { summary: formatRatioText(dr0.rateRatio) } : {}),
        });
      }
    }
    if (d0.doseAndRate.length > 1) {
      clinicalUnmapped.push({
        entryIndex,
        resourceType,
        path: `${dosageField}[0].doseAndRate`,
        reason: `${resourceType} had ${d0.doseAndRate.length} doseAndRate entries; ips-full carries first only`,
        summary: summarizeResource(res),
      });
    }
  }

  return hasAny ? dosage : undefined;
}

function projectMedications(ctx: IpsProjectionContext): MedicationEntry[] {
  const medications: MedicationEntry[] = [];
  const loggedMedStrength = new WeakSet<FhirResource>();

  for (const e of orderedEntriesFor(
    ctx,
    SECTION_LOINC.medications,
    (x) => x.resourceType === "MedicationStatement" || x.resourceType === "MedicationRequest",
  )) {
    const res = e.resource;
    const isRequest = res.resourceType === "MedicationRequest";
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    // [C3] Never project MedicationRequest.doNotPerform === true as an active/ordinary medication.
    if (isRequest && res.doNotPerform === true) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "doNotPerform",
        reason:
          "MedicationRequest.doNotPerform is true (ips-full MedicationRequest cannot represent do-not-perform orders without inverting clinical meaning); excluded",
        summary: summarizeResource(res),
      });
      continue;
    }

    // Validate status cleanly per resourceType.
    const rawStatus = typeof res.status === "string" ? res.status.trim() : "";
    let stmtStatus: MedicationStatementStatus | undefined;
    let reqStatus: MedicationRequestStatus | undefined;
    let reqIntent: MedicationRequestIntent | undefined;

    if (isRequest) {
      if (!rawStatus) {
        if (ctx.strict) {
          ctx.skippedEntries.add(e.entryIndex);
          ctx.clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: "status",
            reason: "MedicationRequest.status is missing in strict mode; excluded",
            summary: summarizeResource(res),
          });
          continue;
        }
        reqStatus = "unknown";
      } else if (VALID_MED_REQ_STATUS.has(rawStatus as MedicationRequestStatus)) {
        reqStatus = rawStatus as MedicationRequestStatus;
      } else {
        ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationRequest",
          path: "status",
          reason: `MedicationRequest.status is "${rawStatus}" (cannot safely represent in ips-full closed profile without altering clinical meaning); excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }

      const rawIntent = typeof res.intent === "string" ? res.intent.trim() : "";
      if (rawIntent) {
        if (VALID_MED_REQ_INTENT.has(rawIntent as MedicationRequestIntent)) {
          reqIntent = rawIntent as MedicationRequestIntent;
        } else {
          ctx.skippedEntries.add(e.entryIndex);
          ctx.clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: "MedicationRequest",
            path: "intent",
            reason: `MedicationRequest.intent is "${rawIntent}" (only "order", "plan", and "instance-order" are representable in ips-full); excluded`,
            summary: summarizeResource(res),
          });
          continue;
        }
      } else if (ctx.strict) {
        ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationRequest",
          path: "intent",
          reason: "MedicationRequest.intent is missing in strict mode; excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
    } else {
      if (!rawStatus) {
        if (ctx.strict) {
          ctx.skippedEntries.add(e.entryIndex);
          ctx.clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: "status",
            reason: "MedicationStatement.status is missing in strict mode; excluded",
            summary: summarizeResource(res),
          });
          continue;
        }
        stmtStatus = "unknown";
      } else if (VALID_MED_STMT_STATUS.has(rawStatus as MedicationStatementStatus)) {
        stmtStatus = rawStatus as MedicationStatementStatus;
      } else {
        ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationStatement",
          path: "status",
          reason: `MedicationStatement.status is "${rawStatus}" (cannot represent in ips-full without altering clinical meaning); excluded`,
          summary: summarizeResource(res),
        });
        continue;
      }
    }

    if (medications.length >= CAPS.medications) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.medications} medications`,
        summary: summarizeResource(res),
      });
      continue;
    }

    let medicationCodeableConcept = extractIpsConcept(
      res.medicationCodeableConcept,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "medicationCodeableConcept" },
      ctx.clinicalUnmapped,
    );
    let medicationResource: MedicationResource | undefined;

    if (!medicationCodeableConcept && res.medicationReference) {
      const medEntry = ctx.refMap.resolve(res.medicationReference, res);
      if (medEntry && medEntry.resourceType === "Medication") {
        if (medEntry.entryIndex >= 0) {
          ctx.mappedEntries.add(medEntry.entryIndex);
          checkResourceNarrative(medEntry.resource, medEntry.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
          recordStructuralMeta(medEntry.resource, medEntry.entryIndex, ctx.structuralIgnored);
          markSupportingRefs(
            medEntry.resource,
            ctx.refMap,
            ctx.mappedEntries,
            ctx.clinicalUnmapped,
            ctx.structuralIgnored,
          );
        }
        let medCode = extractIpsConcept(
          medEntry.resource.code,
          { entryIndex: medEntry.entryIndex, resourceType: "Medication", path: "code" },
          ctx.clinicalUnmapped,
        );
        if (Array.isArray(medEntry.resource.ingredient)) {
          const shouldLogStrength = !loggedMedStrength.has(medEntry.resource);
          if (shouldLogStrength) loggedMedStrength.add(medEntry.resource);
          for (let iIdx = 0; iIdx < medEntry.resource.ingredient.length; iIdx++) {
            const ing = medEntry.resource.ingredient[iIdx];
            if (!isRecord(ing)) continue;
            if (!medCode && ing.itemCodeableConcept) {
              medCode = extractIpsConcept(
                ing.itemCodeableConcept,
                { entryIndex: medEntry.entryIndex, resourceType: "Medication", path: "ingredient.itemCodeableConcept" },
                ctx.clinicalUnmapped,
              );
            }
            if (shouldLogStrength && isRecord(ing.strength)) {
              const strText = formatRatioText(ing.strength);
              ctx.clinicalUnmapped.push({
                ...(medEntry.entryIndex >= 0 ? { entryIndex: medEntry.entryIndex } : {}),
                resourceType: "Medication",
                path: `ingredient[${iIdx}].strength`,
                reason: "Medication.ingredient.strength not carried by ips-full Medication model",
                ...(strText ? { summary: strText } : {}),
              });
            }
          }
        }
        const form = extractIpsConcept(
          medEntry.resource.form,
          { entryIndex: medEntry.entryIndex, resourceType: "Medication", path: "form" },
          ctx.clinicalUnmapped,
        );
        if (medCode) {
          medicationResource = { code: medCode, ...(form ? { form } : {}) };
        }
      }
      if (!medicationResource && isRecord(res.medicationReference)) {
        const disp = sanitizeLoggedText(
          res.medicationReference.display,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "medicationReference.display" },
          ctx.clinicalUnmapped,
        );
        if (disp) medicationCodeableConcept = { text: disp };
      }
    }

    if (!medicationCodeableConcept && !medicationResource) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "medication[x]",
        reason: `${e.resourceType} missing medication code/reference; skipped`,
        summary: summarizeResource(res),
      });
      continue;
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    if (isRequest) {
      const item: MedicationRequestEntry = {
        resourceType: "MedicationRequest",
        ...(reqStatus ? { status: reqStatus } : {}),
        ...(reqIntent ? { intent: reqIntent } : {}),
        ...(medicationResource
          ? { medication: medicationResource }
          : { medicationCodeableConcept: medicationCodeableConcept! }),
      };
      const authoredOn = normalizeFhirDate(res.authoredOn, { stripMidnightUtc: true });
      if (authoredOn) item.authoredOn = authoredOn;

      if (Array.isArray(res.dosageInstruction) && res.dosageInstruction.length > 0) {
        const dosage = extractDosageEntry(
          res,
          e.entryIndex,
          "dosageInstruction",
          res.dosageInstruction,
          ctx.clinicalUnmapped,
        );
        if (dosage) item.dosageInstruction = [dosage];
      }

      const reqNote = extractResourceNote(res, e.entryIndex, "MedicationRequest", ctx.strict, ctx.clinicalUnmapped);
      if (reqNote) item.note = reqNote;
      if (Array.isArray(res.reasonCode) && res.reasonCode.length > 0) {
        const reasons = res.reasonCode.map((rc) => codeableConceptLabel(rc)).filter(Boolean).join(", ");
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationRequest",
          path: "reasonCode",
          reason: "MedicationRequest.reasonCode not carried by ips-full MedicationRequestEntry model",
          ...(reasons ? { summary: truncateUtf8(reasons, 140) } : {}),
        });
      }

      medications.push(item);
    } else {
      const item: MedicationStatementEntry = {
        ...(stmtStatus ? { status: stmtStatus } : {}),
        ...(medicationResource
          ? { medication: medicationResource }
          : { medicationCodeableConcept: medicationCodeableConcept! }),
      };

      const effDt = normalizeFhirDate(res.effectiveDateTime, { stripMidnightUtc: true });
      const effPeriod = extractPeriod(res.effectivePeriod);
      if (effDt) {
        item.effectiveDateTime = effDt;
      } else if (effPeriod) {
        item.effectivePeriod = effPeriod;
      } else if (res._effectiveDateTime !== undefined && !isUnknownDarPrimitive(res._effectiveDateTime)) {
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "MedicationStatement",
          path: "_effectiveDateTime",
          reason: "Unsupported primitive extension on MedicationStatement._effectiveDateTime",
        });
      }

      if (Array.isArray(res.dosage) && res.dosage.length > 0) {
        const dosage = extractDosageEntry(res, e.entryIndex, "dosage", res.dosage, ctx.clinicalUnmapped);
        if (dosage) item.dosage = [dosage];
      }

      let note = extractResourceNote(res, e.entryIndex, "MedicationStatement", ctx.strict, ctx.clinicalUnmapped);
      if (!note && !ctx.strict && Array.isArray(res.reasonCode)) {
        const reasons: string[] = [];
        for (const rc of res.reasonCode) {
          const label = codeableConceptLabel(rc);
          if (label) reasons.push(label);
        }
        if (reasons.length > 0) {
          const reasonNoteText = sanitizeLoggedText(
            `Indication: ${reasons.join(", ")}`,
            CAPS.noteMaxBytes,
            { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "reasonCode" },
            ctx.clinicalUnmapped,
          );
          if (reasonNoteText) note = [{ text: reasonNoteText }];
        }
      }
      if (note) item.note = note;

      medications.push(item);
    }
  }
  return medications;
}

function projectImmunizations(ctx: IpsProjectionContext): Immunization[] {
  const immunizations: Immunization[] = [];
  for (const e of orderedEntriesFor(ctx, SECTION_LOINC.immunizations, (x) => x.resourceType === "Immunization")) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    const status = requireValidStatus(res, e.entryIndex, VALID_IMM_STATUS, ctx.clinicalUnmapped);
    if (!status) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    if (res.isSubpotent === true) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "isSubpotent",
        reason:
          "Immunization.isSubpotent is true (ips-full Immunization model cannot represent subpotent vaccine doses without presenting them as valid full-potency vaccinations); excluded",
        summary: summarizeResource(res),
      });
      continue;
    }

    if (immunizations.length >= CAPS.immunizations) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.immunizations} immunizations`,
        summary: summarizeResource(res),
      });
      continue;
    }

    const vaccineCode = extractIpsConcept(
      res.vaccineCode,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "vaccineCode" },
      ctx.clinicalUnmapped,
    );
    const occurrenceDateTime = normalizeFhirDate(res.occurrenceDateTime ?? res.occurrenceString, {
      stripMidnightUtc: true,
    });
    if (!vaccineCode || !occurrenceDateTime) {
      ctx.skippedEntries.add(e.entryIndex);
      const datePath =
        typeof res.occurrenceString === "string" && !res.occurrenceDateTime
          ? "occurrenceString"
          : "occurrenceDateTime";
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: !vaccineCode ? "vaccineCode" : datePath,
        reason: !vaccineCode
          ? "Immunization missing vaccineCode; skipped"
          : "Immunization missing valid occurrence date; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    if (isRecord(res.statusReason)) {
      const srLabel = codeableConceptLabel(res.statusReason);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "statusReason",
        reason: "Immunization.statusReason not carried by ips-full Immunization model",
        ...(srLabel ? { summary: srLabel } : {}),
      });
    }

    const lotNumber = sanitizeLoggedText(
      res.lotNumber,
      64,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "lotNumber" },
      ctx.clinicalUnmapped,
    );
    const note = extractResourceNote(res, e.entryIndex, "Immunization", ctx.strict, ctx.clinicalUnmapped);
    immunizations.push({
      vaccineCode,
      occurrenceDateTime,
      status,
      ...(lotNumber ? { lotNumber } : {}),
      ...(note ? { note } : {}),
    });
  }
  return immunizations;
}

function projectProcedures(ctx: IpsProjectionContext): Procedure[] {
  const procedures: Procedure[] = [];
  for (const e of orderedEntriesFor(ctx, SECTION_LOINC.procedures, (x) => x.resourceType === "Procedure")) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    const status = requireValidStatus(res, e.entryIndex, VALID_PROC_STATUS, ctx.clinicalUnmapped);
    if (!status) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    if (procedures.length >= CAPS.procedures) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.procedures} procedures`,
        summary: summarizeResource(res),
      });
      continue;
    }

    const code = extractIpsConcept(
      res.code,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "code" },
      ctx.clinicalUnmapped,
    );
    if (!code) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "code",
        reason: "Procedure missing code; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    const performedDateTime = normalizeFhirDate(
      res.performedDateTime ??
        (isRecord(res.performedPeriod) ? res.performedPeriod.start ?? res.performedPeriod.end : undefined) ??
        res.performedString,
      { stripMidnightUtc: true },
    );

    if (!performedDateTime) {
      if (res._performedDateTime !== undefined && isUnknownDarPrimitive(res._performedDateTime)) {
        // Native data-absent-reason: unknown — zero clinicalUnmapped!
      } else if (res._performedDateTime !== undefined) {
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: "Procedure",
          path: "_performedDateTime",
          reason: "Unsupported primitive extension on Procedure._performedDateTime (projected as data-absent-reason: unknown)",
          summary: summarizeResource(res),
        });
        if (ctx.strict) {
          ctx.skippedEntries.add(e.entryIndex);
          continue;
        }
      } else if (ctx.strict) {
        ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "performedDateTime",
          reason: "Procedure requires performedDateTime or _performedDateTime (data-absent-reason: unknown) in closed SHC2 IPS profile",
          summary: summarizeResource(res),
        });
        continue;
      } else {
        // Non-strict rescue: encode Procedure with _performedDateTime data-absent-reason: unknown while logging unrepresented timing
        const datePath = isRecord(res.performedAge)
          ? "performedAge"
          : isRecord(res.performedRange)
            ? "performedRange"
            : typeof res.performedString === "string"
              ? "performedString"
              : isRecord(res.performedPeriod)
                ? "performedPeriod"
                : "performedDateTime";
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: datePath,
          reason:
            datePath === "performedDateTime"
              ? "Procedure missing performed[x]; encoded with data-absent-reason: unknown"
              : `Procedure.${datePath} cannot be represented as a FHIR dateTime; encoded with data-absent-reason: unknown`,
          summary: summarizeResource(res),
        });
      }
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    const note = extractResourceNote(res, e.entryIndex, "Procedure", ctx.strict, ctx.clinicalUnmapped);
    procedures.push({
      code,
      ...(performedDateTime ? { performedDateTime } : {}),
      status,
      ...(note ? { note } : {}),
    });
  }
  return procedures;
}

function extractComponents(
  rawComponents: unknown[],
  entryIndex: number,
  quantityOnly: boolean,
  clinicalUnmapped: FromBundleUnmappedItem[],
): ObservationComponent[] {
  const out: ObservationComponent[] = [];
  for (let i = 0; i < rawComponents.length; i++) {
    const raw = rawComponents[i];
    if (!isRecord(raw)) continue;
    if (out.length >= 8) {
      clinicalUnmapped.push({
        ...(entryIndex >= 0 ? { entryIndex } : {}),
        resourceType: "Observation",
        path: "component",
        reason: `Observation had ${rawComponents.length} components; kept first 8 (ips-full maxItems)`,
      });
      break;
    }
    const code = extractIpsConcept(
      raw.code,
      { entryIndex, resourceType: "Observation", path: `component[${i}].code` },
      clinicalUnmapped,
    );
    if (!code) {
      clinicalUnmapped.push({
        ...(entryIndex >= 0 ? { entryIndex } : {}),
        resourceType: "Observation",
        path: `component[${i}].code`,
        reason: "Observation component missing code; skipped",
      });
      continue;
    }

    const comp: ObservationComponent = { code };
    let hasValue = false;

    const vq = extractQuantity(
      raw.valueQuantity,
      { entryIndex, resourceType: "Observation", path: `component[${i}].valueQuantity` },
      clinicalUnmapped,
    );
    if (vq) {
      comp.valueQuantity = vq;
      hasValue = true;
    } else if (!quantityOnly) {
      if (raw.valueCodeableConcept !== undefined) {
        const vcc = extractIpsConcept(
          raw.valueCodeableConcept,
          { entryIndex, resourceType: "Observation", path: `component[${i}].valueCodeableConcept` },
          clinicalUnmapped,
        );
        if (vcc) {
          comp.valueCodeableConcept = vcc;
          hasValue = true;
        }
      } else if (typeof raw.valueString === "string") {
        const vs = sanitizeLoggedText(
          raw.valueString,
          512,
          { entryIndex, resourceType: "Observation", path: `component[${i}].valueString` },
          clinicalUnmapped,
        );
        if (vs) {
          comp.valueString = vs;
          hasValue = true;
        }
      } else if (typeof raw.valueBoolean === "boolean") {
        comp.valueString = String(raw.valueBoolean);
        hasValue = true;
      } else if (typeof raw.valueInteger === "number" && Number.isFinite(raw.valueInteger)) {
        comp.valueString = String(raw.valueInteger);
        hasValue = true;
      } else if (typeof raw.valueDateTime === "string") {
        const vs = sanitizeLoggedText(
          raw.valueDateTime,
          512,
          { entryIndex, resourceType: "Observation", path: `component[${i}].valueDateTime` },
          clinicalUnmapped,
        );
        if (vs) {
          comp.valueString = vs;
          hasValue = true;
        }
      }
    }

    if (!hasValue) {
      clinicalUnmapped.push({
        ...(entryIndex >= 0 ? { entryIndex } : {}),
        resourceType: "Observation",
        path: `component[${i}]`,
        reason: quantityOnly
          ? "VitalSignObservation component missing valid valueQuantity; skipped"
          : "Observation component missing representable value; skipped",
      });
      continue;
    }

    const interp = extractInterpretationArray(
      raw.interpretation,
      { entryIndex, resourceType: "Observation", path: `component[${i}].interpretation` },
      clinicalUnmapped,
    );
    if (interp) comp.interpretation = interp;

    out.push(comp);
  }
  return out;
}

function extractReferenceRange(
  raw: unknown,
  entryIndex: number,
  clinicalUnmapped: FromBundleUnmappedItem[],
): ObservationReferenceRange[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  if (raw.length > 1) {
    clinicalUnmapped.push({
      ...(entryIndex >= 0 ? { entryIndex } : {}),
      resourceType: "Observation",
      path: "referenceRange",
      reason: `Observation had ${raw.length} referenceRange entries; ips-full carries first only`,
    });
  }
  const r0 = raw[0];
  if (!isRecord(r0)) return undefined;
  const low = extractSimpleQuantity(
    r0.low,
    { entryIndex, resourceType: "Observation", path: "referenceRange[0].low" },
    clinicalUnmapped,
  );
  const high = extractSimpleQuantity(
    r0.high,
    { entryIndex, resourceType: "Observation", path: "referenceRange[0].high" },
    clinicalUnmapped,
  );
  const text = sanitizeLoggedText(
    r0.text,
    128,
    { entryIndex, resourceType: "Observation", path: "referenceRange[0].text" },
    clinicalUnmapped,
  );
  if (!low && !high && !text) return undefined;
  const rr: ObservationReferenceRange = {
    ...(low ? { low } : {}),
    ...(high ? { high } : {}),
    ...(text ? { text } : {}),
  };
  return [rr];
}

function projectObservations(ctx: IpsProjectionContext): {
  results: ResultObservation[];
  vitalSigns: VitalSignObservation[];
  socialHistory: SocialHistoryObservation[];
  pregnancy: PregnancyObservation[];
} {
  const results: ResultObservation[] = [];
  const vitalSigns: VitalSignObservation[] = [];
  const socialHistory: SocialHistoryObservation[] = [];
  const pregnancy: PregnancyObservation[] = [];

  // Preserve section ordering across the 4 Observation sections, then remaining Observations
  const seenObs = new Set<number>();
  const seenContainedObs = new WeakSet<FhirResource>();
  const orderedObs: Array<{ entry: IndexedBundleEntry; containerResource?: FhirResource }> = [];
  const pushObsAndMembers = (
    e: IndexedBundleEntry,
    inheritedSecCode?: string,
    containerResource?: FhirResource,
  ) => {
    if (e.resourceType !== "Observation") return;
    if (e.entryIndex >= 0) {
      if (seenObs.has(e.entryIndex)) return;
      seenObs.add(e.entryIndex);
      if (inheritedSecCode && !ctx.entrySectionLoinc.has(e.entryIndex)) {
        ctx.entrySectionLoinc.set(e.entryIndex, inheritedSecCode);
      }
    } else {
      if (seenContainedObs.has(e.resource)) return;
      seenContainedObs.add(e.resource);
    }
    orderedObs.push({ entry: e, containerResource });
    const secForChildren =
      (e.entryIndex >= 0 ? ctx.entrySectionLoinc.get(e.entryIndex) : undefined) ?? inheritedSecCode;
    if (Array.isArray(e.resource.hasMember)) {
      for (const mRef of e.resource.hasMember) {
        const member = ctx.refMap.resolve(mRef, e.resource);
        if (member && member.resourceType === "Observation") {
          pushObsAndMembers(member, secForChildren, member.entryIndex < 0 ? e.resource : undefined);
        }
      }
    }
  };

  for (const secCode of [
    SECTION_LOINC.results,
    SECTION_LOINC.vitalSigns,
    SECTION_LOINC.socialHistory,
    SECTION_LOINC.pregnancy,
  ]) {
    for (const idx of ctx.sectionOrderedIndices.get(secCode) ?? []) {
      const e = ctx.refMap.entries.find((x) => x.entryIndex === idx);
      if (e && e.resourceType === "Observation") {
        pushObsAndMembers(e, secCode);
      }
    }
  }
  for (const e of ctx.refMap.entries) {
    if (e.resourceType === "Observation") {
      pushObsAndMembers(e);
    }
  }

  // Suppress transitive members of any invalid hasMember grouper panel
  const suppressedByInvalidPanel = new WeakMap<FhirResource, { path: string; reason: string }>();
  const markSuppressedMembers = (
    panelRes: FhirResource,
    path: string,
    reason: string,
    visited = new WeakSet<FhirResource>(),
  ) => {
    if (!Array.isArray(panelRes.hasMember)) return;
    for (const mRef of panelRes.hasMember) {
      const member = ctx.refMap.resolve(mRef, panelRes);
      if (!member || member.resourceType !== "Observation") continue;
      if (visited.has(member.resource)) continue;
      visited.add(member.resource);
      if (!suppressedByInvalidPanel.has(member.resource)) {
        suppressedByInvalidPanel.set(member.resource, { path, reason });
      }
      markSuppressedMembers(member.resource, path, reason, visited);
    }
  };
  for (const { entry: obsEntry, containerResource } of orderedObs) {
    const res = obsEntry.resource;
    if (!Array.isArray(res.hasMember) || res.hasMember.length === 0) continue;
    const panelBucket = classifyObservationSection(
      res,
      obsEntry.entryIndex >= 0 ? ctx.entrySectionLoinc.get(obsEntry.entryIndex) : undefined,
    );
    const rawSt = typeof res.status === "string" ? res.status.trim() : "";
    const statusOk =
      panelBucket === "results"
        ? VALID_RESULT_OBS_STATUS.has(rawSt as ResultObservationStatus)
        : rawSt === "final";
    const subjectOk = isResourceSubjectValid(res, ctx.refMap, ctx.scope, containerResource);
    if (!statusOk || !subjectOk) {
      const actualStatus = rawSt ? `"${rawSt}"` : "missing";
      const path = !statusOk ? "status" : "subject";
      const reason = !statusOk
        ? `Member of excluded grouper Observation (parent Observation.status is ${actualStatus}); excluded rather than emitting member`
        : "Member of excluded grouper Observation with missing or unverifiable subject; excluded";
      markSuppressedMembers(res, path, reason);
    }
  }

  for (const { entry: e, containerResource } of orderedObs) {
    const res = e.resource;

    const panelSuppression = suppressedByInvalidPanel.get(res);
    if (panelSuppression) {
      if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: e.resourceType,
        path: panelSuppression.path,
        reason: panelSuppression.reason,
        summary: summarizeResource(res),
      });
      continue;
    }

    const bucketKey = classifyObservationSection(
      res,
      e.entryIndex >= 0 ? ctx.entrySectionLoinc.get(e.entryIndex) : undefined,
    );

    const subjectOk = checkResourceSubject(
      res,
      e.entryIndex,
      ctx.refMap,
      ctx.scope,
      ctx.clinicalUnmapped,
      containerResource,
    );

    let resultStatus: ResultObservationStatus | undefined;
    let statusOk: boolean;
    if (bucketKey === "results") {
      resultStatus = requireValidStatus(res, e.entryIndex, VALID_RESULT_OBS_STATUS, ctx.clinicalUnmapped);
      statusOk = resultStatus !== undefined;
    } else {
      statusOk = checkExactStatus(res, e.entryIndex, "status", "final", "ips-full", ctx.clinicalUnmapped);
    }

    if (!subjectOk || !statusOk) {
      if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    // Check whether this Observation is a pure `hasMember` panel grouper
    const hasMemberArr = Array.isArray(res.hasMember) ? res.hasMember : [];
    let resolvedMemberCount = 0;
    let unresolvedMemberCount = 0;
    for (const mRef of hasMemberArr) {
      const member = ctx.refMap.resolve(mRef, res);
      if (member && member.resourceType === "Observation") {
        resolvedMemberCount++;
      } else {
        unresolvedMemberCount++;
      }
    }
    if (unresolvedMemberCount > 0) {
      ctx.clinicalUnmapped.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: e.resourceType,
        path: "hasMember",
        reason: `${unresolvedMemberCount} Observation.hasMember reference(s) could not be resolved in Bundle`,
        summary: summarizeResource(res),
      });
    }

    const hasRepresentableValue =
      res.valueQuantity !== undefined ||
      res.valueCodeableConcept !== undefined ||
      res.valueString !== undefined ||
      res.valueBoolean !== undefined ||
      res.valueInteger !== undefined ||
      res.valueDateTime !== undefined ||
      res.valueTime !== undefined ||
      res.valuePeriod !== undefined ||
      res.valueRange !== undefined ||
      res.valueRatio !== undefined ||
      (Array.isArray(res.component) && res.component.length > 0);

    const hasDirectValue =
      hasRepresentableValue ||
      res.dataAbsentReason !== undefined ||
      res.valueSampledData !== undefined ||
      res.valueAttachment !== undefined;

    if (
      resolvedMemberCount > 0 &&
      unresolvedMemberCount === 0 &&
      !hasDirectValue &&
      res.interpretation === undefined
    ) {
      if (e.entryIndex >= 0) {
        ctx.mappedEntries.add(e.entryIndex);
        checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
        recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
        markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);
      }
      checkResourceNotes(res, e.entryIndex, "Observation", "Observation", ctx.clinicalUnmapped);
      ctx.structuralIgnored.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: "Observation",
        path: "hasMember",
        reason: "Panel grouper Observation flattened to its hasMember observations",
      });
      continue;
    }

    // Never silently emit dataAbsentReason as valueCodeableConcept; exclude unrepresentable value-only Observations.
    if (!hasRepresentableValue) {
      if (isRecord(res.dataAbsentReason)) {
        if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
        const darLabel = codeableConceptLabel(res.dataAbsentReason);
        ctx.clinicalUnmapped.push({
          ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
          resourceType: e.resourceType,
          path: "dataAbsentReason",
          reason:
            "Observation carries dataAbsentReason instead of a result value (ips-full cannot represent dataAbsentReason without coercing it to valueCodeableConcept); excluded",
          summary: darLabel ? `${codeableConceptLabel(res.code) ?? "Observation"}: ${darLabel}` : summarizeResource(res),
        });
        continue;
      }
      if (isRecord(res.valueSampledData)) {
        if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
          resourceType: e.resourceType,
          path: "valueSampledData",
          reason: "Observation.valueSampledData not carried by ips-full Observation model; excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
      if (isRecord(res.valueAttachment)) {
        if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
          resourceType: e.resourceType,
          path: "valueAttachment",
          reason: "Observation.valueAttachment not carried by ips-full Observation model; excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
      if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: e.resourceType,
        path: "value[x]",
        reason: "Observation has neither value[x] nor component (violates ips-2/vs-2); excluded",
        summary: summarizeResource(res),
      });
      continue;
    }

    const cap = CAPS[bucketKey];
    const targetArr =
      bucketKey === "results"
        ? results
        : bucketKey === "vitalSigns"
          ? vitalSigns
          : bucketKey === "socialHistory"
            ? socialHistory
            : pregnancy;
    if (targetArr.length >= cap) {
      if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${cap} entries in ${bucketKey}`,
        summary: summarizeResource(res),
      });
      continue;
    }

    const code = extractIpsConcept(
      res.code,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "code" },
      ctx.clinicalUnmapped,
    );
    if (!code) {
      if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: e.resourceType,
        path: "code",
        reason: "Observation missing code; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    let effectiveDateTime = normalizeFhirDate(
      res.effectiveDateTime ??
        (isRecord(res.effectivePeriod) ? res.effectivePeriod.start ?? res.effectivePeriod.end : undefined) ??
        res.effectiveInstant ??
        res.issued,
      { stripMidnightUtc: true },
    );
    if (!effectiveDateTime) {
      effectiveDateTime = ctx.summaryDate;
      ctx.clinicalUnmapped.push({
        ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
        resourceType: e.resourceType,
        path: "effectiveDateTime",
        reason: "Observation missing effective date; defaulted to summary date",
        summary: summarizeResource(res),
      });
    }

    const interp = extractInterpretationArray(
      res.interpretation,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "interpretation" },
      ctx.clinicalUnmapped,
    );

    if (bucketKey === "results") {
      const obs: ResultObservation = { code, effectiveDateTime };
      if (resultStatus && resultStatus !== "final") {
        obs.status = resultStatus;
      }

      const cat = extractResultCategory(
        res.category,
        { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "category" },
        ctx.clinicalUnmapped,
      );
      if (cat === "imaging") {
        if (dateHasDayPrecision(effectiveDateTime)) {
          obs.category = "imaging";
        } else {
          ctx.clinicalUnmapped.push({
            ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
            resourceType: e.resourceType,
            path: "effectiveDateTime",
            reason:
              "Radiology Observation requires day-precision effectiveDateTime (YYYY-MM-DD, ips-1); projected as laboratory",
            summary: effectiveDateTime,
          });
        }
      }

      let hasValue = false;
      const vq = extractQuantity(
        res.valueQuantity,
        { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueQuantity" },
        ctx.clinicalUnmapped,
      );
      if (vq) {
        obs.valueQuantity = vq;
        hasValue = true;
      } else if (res.valueCodeableConcept !== undefined) {
        const vcc = extractIpsConcept(
          res.valueCodeableConcept,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueCodeableConcept" },
          ctx.clinicalUnmapped,
        );
        if (vcc) {
          obs.valueCodeableConcept = vcc;
          hasValue = true;
        }
      } else if (typeof res.valueString === "string") {
        const vs = sanitizeLoggedText(
          res.valueString,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueString" },
          ctx.clinicalUnmapped,
        );
        if (vs) {
          obs.valueString = vs;
          hasValue = true;
        }
      } else if (typeof res.valueBoolean === "boolean") {
        obs.valueString = String(res.valueBoolean);
        hasValue = true;
      } else if (typeof res.valueInteger === "number" && Number.isFinite(res.valueInteger)) {
        obs.valueString = String(res.valueInteger);
        hasValue = true;
      } else if (typeof res.valueDateTime === "string") {
        const vs = sanitizeLoggedText(
          res.valueDateTime,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueDateTime" },
          ctx.clinicalUnmapped,
        );
        if (vs) {
          obs.valueString = vs;
          hasValue = true;
        }
      } else if (typeof res.valueTime === "string") {
        const vs = sanitizeLoggedText(
          res.valueTime,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueTime" },
          ctx.clinicalUnmapped,
        );
        if (vs) {
          obs.valueString = vs;
          hasValue = true;
        }
      } else if (isRecord(res.valuePeriod)) {
        const pStr = [res.valuePeriod.start, res.valuePeriod.end]
          .filter((x) => typeof x === "string" && x.trim())
          .join(" – ");
        const vs = sanitizeLoggedText(
          pStr,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valuePeriod" },
          ctx.clinicalUnmapped,
        );
        if (vs) {
          obs.valueString = vs;
          hasValue = true;
        }
      } else if (isRecord(res.valueRange)) {
        const vs = sanitizeLoggedText(
          formatRangeText(res.valueRange),
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueRange" },
          ctx.clinicalUnmapped,
        );
        if (vs) {
          obs.valueString = vs;
          hasValue = true;
        }
      } else if (isRecord(res.valueRatio)) {
        const vs = sanitizeLoggedText(
          formatRatioText(res.valueRatio),
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueRatio" },
          ctx.clinicalUnmapped,
        );
        if (vs) {
          obs.valueString = vs;
          hasValue = true;
        }
      }

      if (Array.isArray(res.component) && res.component.length > 0) {
        const comps = extractComponents(res.component, e.entryIndex, false, ctx.clinicalUnmapped);
        if (comps.length > 0) {
          obs.component = comps;
          hasValue = true;
        }
      }

      if (!hasValue) {
        if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
          resourceType: e.resourceType,
          path: "value[x]",
          reason: "ResultObservation produced no representable value or component; excluded",
          summary: summarizeResource(res),
        });
        continue;
      }

      if (interp) obs.interpretation = interp;
      const rr = extractReferenceRange(res.referenceRange, e.entryIndex, ctx.clinicalUnmapped);
      if (rr) obs.referenceRange = rr;

      if (isRecord(res.dataAbsentReason)) {
        ctx.clinicalUnmapped.push({
          ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
          resourceType: e.resourceType,
          path: "dataAbsentReason",
          reason: "Observation.dataAbsentReason not carried by ips-full ResultObservation model",
          ...(codeableConceptLabel(res.dataAbsentReason) ? { summary: codeableConceptLabel(res.dataAbsentReason) } : {}),
        });
      }
      if (e.entryIndex >= 0) {
        ctx.mappedEntries.add(e.entryIndex);
        checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
        recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
        markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);
      }
      const note = extractResourceNote(res, e.entryIndex, "Observation", ctx.strict, ctx.clinicalUnmapped);
      if (note) obs.note = note;
      results.push(obs);
    } else if (bucketKey === "vitalSigns") {
      const obs: VitalSignObservation = { code, effectiveDateTime };
      let hasValue = false;

      const vq = extractQuantity(
        res.valueQuantity,
        { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueQuantity" },
        ctx.clinicalUnmapped,
      );
      if (vq) {
        obs.valueQuantity = vq;
        hasValue = true;
      }
      if (Array.isArray(res.component) && res.component.length > 0) {
        const comps = extractComponents(res.component, e.entryIndex, true, ctx.clinicalUnmapped);
        if (comps.length > 0) {
          obs.component = comps;
          hasValue = true;
        }
      }

      if (!hasValue) {
        if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
          resourceType: e.resourceType,
          path: "value[x]",
          reason: "VitalSignObservation requires valueQuantity or quantity components (vs-2); excluded",
          summary: summarizeResource(res),
        });
        continue;
      }

      if (interp) obs.interpretation = interp;
      if (Array.isArray(res.referenceRange) && res.referenceRange.length > 0) {
        ctx.clinicalUnmapped.push({
          ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
          resourceType: e.resourceType,
          path: "referenceRange",
          reason: "VitalSignObservation does not carry referenceRange",
        });
      }
      if (e.entryIndex >= 0) {
        ctx.mappedEntries.add(e.entryIndex);
        checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
        recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
        markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);
      }
      const note = extractResourceNote(res, e.entryIndex, "Observation", ctx.strict, ctx.clinicalUnmapped);
      if (note) obs.note = note;
      vitalSigns.push(obs);
    } else if (bucketKey === "socialHistory") {
      const kind = classifySocialObs(code);
      if (!kind) {
        if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
          resourceType: e.resourceType,
          path: "code",
          reason: "SocialHistoryObservation code must be LOINC 72166-2 (tobacco) or 74013-4 (alcohol); excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
      const obs: SocialHistoryObservation = { code, effectiveDateTime };
      if (kind === "tobacco") {
        const vcc = extractIpsConcept(
          res.valueCodeableConcept,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueCodeableConcept" },
          ctx.clinicalUnmapped,
        );
        if (!vcc) {
          if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
          ctx.clinicalUnmapped.push({
            ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
            resourceType: e.resourceType,
            path: "valueCodeableConcept",
            reason: "Tobacco use Observation (72166-2) requires valueCodeableConcept; excluded",
            summary: summarizeResource(res),
          });
          continue;
        }
        obs.valueCodeableConcept = vcc;
      } else {
        const vq = extractQuantity(
          res.valueQuantity,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueQuantity" },
          ctx.clinicalUnmapped,
        );
        if (!vq) {
          if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
          ctx.clinicalUnmapped.push({
            ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
            resourceType: e.resourceType,
            path: "valueQuantity",
            reason: "Alcohol use Observation (74013-4) requires valueQuantity; excluded",
            summary: summarizeResource(res),
          });
          continue;
        }
        obs.valueQuantity = vq;
      }

      if (interp) obs.interpretation = interp;
      if (e.entryIndex >= 0) {
        ctx.mappedEntries.add(e.entryIndex);
        checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
        recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
        markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);
      }
      const note = extractResourceNote(res, e.entryIndex, "Observation", ctx.strict, ctx.clinicalUnmapped);
      if (note) obs.note = note;
      socialHistory.push(obs);
    } else {
      // pregnancy
      const kind = classifyPregnancyObs(code);
      if (!kind) {
        if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
        ctx.clinicalUnmapped.push({
          ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
          resourceType: e.resourceType,
          path: "code",
          reason: "PregnancyObservation code must be an IPS pregnancy status, EDD, or outcome LOINC code; excluded",
          summary: summarizeResource(res),
        });
        continue;
      }
      const obs: PregnancyObservation = { code, effectiveDateTime };
      if (kind === "status") {
        const vcc = extractIpsConcept(
          res.valueCodeableConcept,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueCodeableConcept" },
          ctx.clinicalUnmapped,
        );
        if (!vcc) {
          if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
          ctx.clinicalUnmapped.push({
            ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
            resourceType: e.resourceType,
            path: "valueCodeableConcept",
            reason: "Pregnancy status Observation (82810-3) requires valueCodeableConcept; excluded",
            summary: summarizeResource(res),
          });
          continue;
        }
        obs.valueCodeableConcept = vcc;
      } else if (kind === "edd") {
        const vdt = normalizeFhirDate(res.valueDateTime, { stripMidnightUtc: true });
        if (!vdt) {
          if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
          ctx.clinicalUnmapped.push({
            ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
            resourceType: e.resourceType,
            path: "valueDateTime",
            reason: "Pregnancy EDD Observation requires valid valueDateTime; excluded",
            summary: summarizeResource(res),
          });
          continue;
        }
        obs.valueDateTime = vdt;
      } else {
        const vq = extractQuantity(
          res.valueQuantity,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "valueQuantity" },
          ctx.clinicalUnmapped,
        );
        if (!vq) {
          if (e.entryIndex >= 0) ctx.skippedEntries.add(e.entryIndex);
          ctx.clinicalUnmapped.push({
            ...(e.entryIndex >= 0 ? { entryIndex: e.entryIndex } : {}),
            resourceType: e.resourceType,
            path: "valueQuantity",
            reason: "Pregnancy outcome Observation requires valueQuantity; excluded",
            summary: summarizeResource(res),
          });
          continue;
        }
        obs.valueQuantity = vq;
      }

      if (interp) obs.interpretation = interp;
      if (e.entryIndex >= 0) {
        ctx.mappedEntries.add(e.entryIndex);
        checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
        recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
        markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);
      }
      const note = extractResourceNote(res, e.entryIndex, "Observation", ctx.strict, ctx.clinicalUnmapped);
      if (note) obs.note = note;
      pregnancy.push(obs);
    }
  }

  return { results, vitalSigns, socialHistory, pregnancy };
}

function projectDevices(ctx: IpsProjectionContext): MedicalDevice[] {
  const checkDeviceIdentifiers = (devRes: FhirResource, devEntryIndex: number) => {
    if (Array.isArray(devRes.udiCarrier) && devRes.udiCarrier.length > 0) {
      const udis = devRes.udiCarrier
        .map((u) =>
          isRecord(u)
            ? sanitizeText(u.carrierHRF ?? u.deviceIdentifier ?? u.carrierAIDC, { maxBytes: 120 })
            : undefined,
        )
        .filter(Boolean)
        .join("; ");
      ctx.clinicalUnmapped.push({
        ...(devEntryIndex >= 0 ? { entryIndex: devEntryIndex } : {}),
        resourceType: "Device",
        path: "udiCarrier",
        reason: "Device UDI carrier not carried by ips-full MedicalDevice model",
        ...(udis ? { summary: udis } : {}),
      });
    }
    if (typeof devRes.serialNumber === "string" && devRes.serialNumber.trim()) {
      ctx.clinicalUnmapped.push({
        ...(devEntryIndex >= 0 ? { entryIndex: devEntryIndex } : {}),
        resourceType: "Device",
        path: "serialNumber",
        reason: "Device serialNumber not carried by ips-full MedicalDevice model",
        summary: truncateUtf8(devRes.serialNumber.trim(), 80),
      });
    }
  };

  const extractDeviceConcept = (devRes: FhirResource, devEntryIndex: number): CodeableConcept | undefined => {
    let type = extractIpsConcept(
      devRes.type,
      { entryIndex: devEntryIndex, resourceType: "Device", path: "type" },
      ctx.clinicalUnmapped,
    );
    if (!type && Array.isArray(devRes.deviceName) && isRecord(devRes.deviceName[0])) {
      const dn = sanitizeLoggedText(
        devRes.deviceName[0].name,
        512,
        { entryIndex: devEntryIndex, resourceType: "Device", path: "deviceName[0].name" },
        ctx.clinicalUnmapped,
      );
      if (dn) type = { text: dn };
    }
    if (!type) {
      const mfgModel = [devRes.manufacturer, devRes.modelNumber]
        .filter((x) => typeof x === "string" && x.trim())
        .join(" ");
      const fallback = sanitizeLoggedText(
        mfgModel || undefined,
        512,
        { entryIndex: devEntryIndex, resourceType: "Device", path: "manufacturer" },
        ctx.clinicalUnmapped,
      );
      if (fallback) type = { text: fallback };
    }
    return type;
  };

  const devices: MedicalDevice[] = [];
  for (const e of orderedEntriesFor(ctx, SECTION_LOINC.devices, (x) => x.resourceType === "DeviceUseStatement")) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    const status = requireValidStatus(res, e.entryIndex, VALID_DEVICE_STATUS, ctx.clinicalUnmapped);
    if (!status) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    if (devices.length >= CAPS.devices) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.devices} devices`,
        summary: summarizeResource(res),
      });
      continue;
    }

    const devEntry = ctx.refMap.resolve(res.device, res);
    let type: CodeableConcept | undefined;
    if (devEntry && devEntry.resourceType === "Device") {
      if (devEntry.entryIndex >= 0) {
        ctx.mappedEntries.add(devEntry.entryIndex);
        checkResourceNarrative(devEntry.resource, devEntry.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
        recordStructuralMeta(devEntry.resource, devEntry.entryIndex, ctx.structuralIgnored);
        markSupportingRefs(
          devEntry.resource,
          ctx.refMap,
          ctx.mappedEntries,
          ctx.clinicalUnmapped,
          ctx.structuralIgnored,
        );
      }
      type = extractDeviceConcept(devEntry.resource, devEntry.entryIndex);
      checkDeviceIdentifiers(devEntry.resource, devEntry.entryIndex);
    } else if (isRecord(res.device)) {
      const disp = sanitizeLoggedText(
        res.device.display,
        512,
        { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "device.display" },
        ctx.clinicalUnmapped,
      );
      if (disp) type = { text: disp };
    }

    if (!type) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "device",
        reason: "DeviceUseStatement missing resolvable Device.type; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    const item: MedicalDevice = { device: { type }, status };
    const timingDt = normalizeFhirDate(res.timingDateTime, { stripMidnightUtc: true });
    const timingPeriod = extractPeriod(res.timingPeriod);
    if (timingDt) {
      item.timingDateTime = timingDt;
    } else if (timingPeriod) {
      item.timingPeriod = timingPeriod;
    } else if (res._timingDateTime !== undefined && !isUnknownDarPrimitive(res._timingDateTime)) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "DeviceUseStatement",
        path: "_timingDateTime",
        reason: "Unsupported primitive extension on DeviceUseStatement._timingDateTime",
      });
    } else if (!ctx.strict) {
      const recOn = normalizeFhirDate(res.recordedOn, { stripMidnightUtc: true });
      if (recOn) item.timingDateTime = recOn;
    }

    const note = extractResourceNote(res, e.entryIndex, "DeviceUseStatement", ctx.strict, ctx.clinicalUnmapped);
    if (note) item.note = note;
    devices.push(item);
  }

  // Standalone Device resources (not already referenced by a DeviceUseStatement or Composition.author)
  for (const e of ctx.refMap.entries) {
    if (e.resourceType !== "Device" || ctx.mappedEntries.has(e.entryIndex)) continue;

    if (ctx.strict) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: "Device",
        reason: "Standalone Device without DeviceUseStatement is not allowed in closed SHC2 IPS profile",
        summary: summarizeResource(e.resource),
      });
      continue;
    }

    const subjectOk = checkResourceSubject(e.resource, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped);
    const statusOk = checkExactStatus(e.resource, e.entryIndex, "status", "active", "ips-full", ctx.clinicalUnmapped);
    if (!subjectOk || !statusOk) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    if (devices.length >= CAPS.devices) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.devices} devices`,
        summary: summarizeResource(e.resource),
      });
      continue;
    }
    const type = extractDeviceConcept(e.resource, e.entryIndex);
    if (!type) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "type",
        reason: "Device missing type/deviceName; skipped",
        summary: summarizeResource(e.resource),
      });
      continue;
    }
    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(e.resource, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(e.resource, e.entryIndex, ctx.structuralIgnored);
    checkDeviceIdentifiers(e.resource, e.entryIndex);
    devices.push({ device: { type }, status: "active" });
  }

  return devices;
}

function isDefaultAdvanceDirectivePolicyRule(cc: CodeableConcept): boolean {
  return (!cc.coding || cc.coding.length === 0) && cc.text === DEFAULT_ADVANCE_DIRECTIVE_POLICY_TEXT;
}

function projectAdvanceDirectives(ctx: IpsProjectionContext): AdvanceDirective[] {
  const advanceDirectives: AdvanceDirective[] = [];
  for (const e of orderedEntriesFor(ctx, SECTION_LOINC.advanceDirectives, (x) => x.resourceType === "Consent")) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    const status = requireValidStatus(res, e.entryIndex, VALID_CONSENT_STATUS, ctx.clinicalUnmapped);
    if (!status) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    if (advanceDirectives.length >= CAPS.advanceDirectives) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.advanceDirectives} advance directives`,
        summary: summarizeResource(res),
      });
      continue;
    }

    const cat0 =
      (Array.isArray(res.category)
        ? extractIpsConcept(
            res.category[0],
            { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "category[0]" },
            ctx.clinicalUnmapped,
          )
        : undefined) ??
      extractIpsConcept(
        res.scope,
        { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "scope" },
        ctx.clinicalUnmapped,
      ) ?? { text: "Advance Directive" };

    if (Array.isArray(res.category) && res.category.length > 1) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "category",
        reason: `Consent had ${res.category.length} category entries; ips-full carries first only`,
      });
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    // Project Consent.policy[0].uri
    let policy: ConsentPolicy[] | undefined;
    if (Array.isArray(res.policy) && res.policy.length > 0) {
      if (res.policy.length > 1) {
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "policy",
          reason: `Consent had ${res.policy.length} policy entries; ips-full carries first only`,
        });
      }
      const p0 = res.policy[0];
      if (isRecord(p0)) {
        if (typeof p0.authority === "string" && p0.authority.trim()) {
          ctx.clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: "policy[0].authority",
            reason: "Consent.policy.authority not carried by ips-full AdvanceDirective model",
          });
        }
        const uri = sanitizeLoggedText(
          p0.uri,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "policy[0].uri" },
          ctx.clinicalUnmapped,
        );
        if (uri) {
          policy = [{ uri }];
        } else if (ctx.strict) {
          ctx.clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: "policy[0].uri",
            reason: "Consent.policy[0].uri is required in closed SHC2 IPS profile",
          });
        }
      }
    }

    const dateTime = normalizeFhirDate(res.dateTime, { stripMidnightUtc: true });
    let policyRule = extractIpsConcept(
      res.policyRule,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "policyRule" },
      ctx.clinicalUnmapped,
    );
    if (!policy && !policyRule) {
      if (ctx.strict) {
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "policyRule",
          reason: "Consent requires policy.uri or policyRule (FHIR R4 ppc-1)",
        });
      } else if (isRecord(res.provision) && typeof res.provision.text === "string") {
        const pTxt = sanitizeLoggedText(
          res.provision.text,
          512,
          { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "provision.text" },
          ctx.clinicalUnmapped,
        );
        if (pTxt) policyRule = { text: pTxt };
      }
    }
    if (!policy && policyRule && isDefaultAdvanceDirectivePolicyRule(policyRule)) {
      policyRule = undefined;
    }

    // Project Consent.provision (optional type: permit|deny, action: 0..8, purpose: 0..24, code: 0..8)
    let provision: ConsentProvision | undefined;
    if (isRecord(res.provision)) {
      const provOut: ConsentProvision = {};
      if (res.provision.type !== undefined) {
        const rawType = typeof res.provision.type === "string" ? res.provision.type.trim().toLowerCase() : "";
        if (rawType === "permit" || rawType === "deny") {
          provOut.type = rawType as ConsentProvisionType;
        } else {
          ctx.clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: "provision.type",
            reason: `Consent.provision.type "${rawType || String(res.provision.type)}" is invalid (must be "permit" or "deny")`,
            summary: summarizeResource(res),
          });
        }
      }
      if (Array.isArray(res.provision.action) && res.provision.action.length > 0) {
        const actions: CodeableConcept[] = [];
        for (let ai = 0; ai < res.provision.action.length; ai++) {
          if (actions.length >= CAPS.provisionActions) {
            ctx.clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: e.resourceType,
              path: "provision.action",
              reason: `Consent.provision.action had ${res.provision.action.length} entries; kept first ${CAPS.provisionActions}`,
            });
            break;
          }
          const cc = extractIpsConcept(
            res.provision.action[ai],
            { entryIndex: e.entryIndex, resourceType: e.resourceType, path: `provision.action[${ai}]` },
            ctx.clinicalUnmapped,
          );
          if (cc) actions.push(cc);
        }
        if (actions.length > 0) provOut.action = actions;
      }
      if (Array.isArray(res.provision.purpose) && res.provision.purpose.length > 0) {
        const purposes: Coding[] = [];
        for (let pi = 0; pi < res.provision.purpose.length; pi++) {
          if (purposes.length >= CAPS.provisionPurposes) {
            ctx.clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: e.resourceType,
              path: "provision.purpose",
              reason: `Consent.provision.purpose had ${res.provision.purpose.length} entries; kept first ${CAPS.provisionPurposes}`,
            });
            break;
          }
          const c = extractIpsCoding(
            res.provision.purpose[pi],
            { entryIndex: e.entryIndex, resourceType: e.resourceType, path: `provision.purpose[${pi}]` },
            ctx.clinicalUnmapped,
          );
          if (c) purposes.push(c);
        }
        if (purposes.length > 0) provOut.purpose = purposes;
      }
      if (Array.isArray(res.provision.code) && res.provision.code.length > 0) {
        const codes: CodeableConcept[] = [];
        for (let ci = 0; ci < res.provision.code.length; ci++) {
          if (codes.length >= CAPS.provisionCodes) {
            ctx.clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: e.resourceType,
              path: "provision.code",
              reason: `Consent.provision.code had ${res.provision.code.length} entries; kept first ${CAPS.provisionCodes}`,
            });
            break;
          }
          const cc = extractIpsConcept(
            res.provision.code[ci],
            { entryIndex: e.entryIndex, resourceType: e.resourceType, path: `provision.code[${ci}]` },
            ctx.clinicalUnmapped,
          );
          if (cc) codes.push(cc);
        }
        if (codes.length > 0) provOut.code = codes;
      }

      if (provOut.type || provOut.action || provOut.purpose || provOut.code) {
        provision = provOut;
      } else if (ctx.strict) {
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "provision",
          reason: "Consent.provision must carry at least one of type, action, purpose, or code",
          summary: summarizeResource(res),
        });
      }

      // Report unmapped sub-fields on Consent.provision cleanly
      for (const unmappedKey of [
        "period",
        "actor",
        "securityLabel",
        "class",
        "dataPeriod",
        "data",
        "provision",
      ] as const) {
        const val = res.provision[unmappedKey];
        const present = Array.isArray(val) ? val.length > 0 : isRecord(val) ? Object.keys(val).length > 0 : val !== undefined;
        if (present) {
          ctx.clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: `provision.${unmappedKey}`,
            reason: `Consent.provision.${unmappedKey} not carried by ips-full AdvanceDirective model`,
          });
        }
      }
    }

    advanceDirectives.push({
      category: [cat0],
      status,
      ...(dateTime ? { dateTime } : {}),
      ...(policy ? { policy } : {}),
      ...(policyRule ? { policyRule } : {}),
      ...(provision ? { provision } : {}),
    });
  }
  return advanceDirectives;
}

function projectAlerts(ctx: IpsProjectionContext): Alert[] {
  const alerts: Alert[] = [];
  for (const e of orderedEntriesFor(ctx, SECTION_LOINC.alerts, (x) => x.resourceType === "Flag")) {
    const res = e.resource;
    if (!checkResourceSubject(res, e.entryIndex, ctx.refMap, ctx.scope, ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    // Closed IPS profile fixes Flag.status = "active".
    if (!checkExactStatus(res, e.entryIndex, "status", "active", "ips-full", ctx.clinicalUnmapped)) {
      ctx.skippedEntries.add(e.entryIndex);
      continue;
    }

    if (alerts.length >= CAPS.alerts) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        reason: `Exceeded ips-full maximum of ${CAPS.alerts} alerts`,
        summary: summarizeResource(res),
      });
      continue;
    }

    const code = extractIpsConcept(
      res.code,
      { entryIndex: e.entryIndex, resourceType: e.resourceType, path: "code" },
      ctx.clinicalUnmapped,
    );
    if (!code) {
      ctx.skippedEntries.add(e.entryIndex);
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "code",
        reason: "Flag missing code; skipped",
        summary: summarizeResource(res),
      });
      continue;
    }

    ctx.mappedEntries.add(e.entryIndex);
    checkResourceNarrative(res, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    recordStructuralMeta(res, e.entryIndex, ctx.structuralIgnored);
    markSupportingRefs(res, ctx.refMap, ctx.mappedEntries, ctx.clinicalUnmapped, ctx.structuralIgnored);

    if (Array.isArray(res.extension)) {
      for (let extIdx = 0; extIdx < res.extension.length; extIdx++) {
        const ext = res.extension[extIdx];
        if (!isRecord(ext)) continue;
        const url = typeof ext.url === "string" ? ext.url : "";
        if (url === DAR_EXT_URL) continue;
        const shortName = url.split("/").pop() || `extension[${extIdx}]`;
        const valSummary =
          (isRecord(ext.valueCodeableConcept) ? codeableConceptLabel(ext.valueCodeableConcept) : undefined) ||
          (typeof ext.valueCode === "string" && ext.valueCode) ||
          (typeof ext.valueString === "string" && ext.valueString) ||
          url;
        ctx.clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: `extension[${shortName}]`,
          reason: `Flag extension "${url || shortName}" not carried by ips-full Alert model`,
          ...(valSummary ? { summary: truncateUtf8(valSummary, 140) } : {}),
        });
      }
    }
    if (Array.isArray(res.category) && res.category.length > 0) {
      const catLabels = res.category.map((c) => codeableConceptLabel(c)).filter(Boolean).join(", ");
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "category",
        reason: "Flag.category not carried by ips-full Alert model",
        ...(catLabels ? { summary: truncateUtf8(catLabels, 140) } : {}),
      });
    }

    const period = extractPeriod(res.period);
    alerts.push({ code, ...(period ? { period } : {}) });
  }
  return alerts;
}

function sweepUnmappedEntries(ctx: IpsProjectionContext): void {
  for (const e of ctx.refMap.entries) {
    if (ctx.mappedEntries.has(e.entryIndex) || ctx.skippedEntries.has(e.entryIndex)) continue;
    checkResourceNarrative(e.resource, e.entryIndex, ctx.clinicalUnmapped, ctx.structuralIgnored);
    ctx.clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: e.resourceType,
      reason: `Resource type ${e.resourceType} is not supported by ips-full compact model`,
      summary: summarizeResource(e.resource),
    });
  }
}

/**
 * Strict closed-profile audit executed when `opts.strict === true` OR when `Bundle.meta.profile`
 * declares `SHC2_IPS_BUNDLE_PROFILE`. Catches contained resources, unsupported fields, and
 * unauthorized extensions/primitive extensions that best-effort mode would otherwise ignore.
 */
function auditStrictClosedProfile(bundle: FhirResource, ctx: IpsProjectionContext): void {
  if (bundle.type !== "document") {
    ctx.clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "type",
      reason: `Bundle.type is "${String(bundle.type ?? "missing")}" (expected "document" in closed SHC2 IPS profile)`,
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
      ctx.clinicalUnmapped.push({
        resourceType: "Bundle",
        path: k,
        reason: `Unsupported Bundle.${k} field in closed SHC2 IPS profile`,
      });
    }
  }
  if (isRecord(bundle.meta)) {
    for (const mk of Object.keys(bundle.meta)) {
      if (mk !== "profile" && mk !== "tag") {
        ctx.clinicalUnmapped.push({
          resourceType: "Bundle",
          path: `meta.${mk}`,
          reason: `Unsupported Bundle.meta.${mk} field in closed SHC2 IPS profile`,
        });
      }
    }
    if (bundle.meta.tag !== undefined) {
      const tags = Array.isArray(bundle.meta.tag) ? bundle.meta.tag : [];
      const validSubsetted =
        tags.length === 1 &&
        isRecord(tags[0]) &&
        tags[0].system === OBS_VAL_SYS &&
        tags[0].code === "SUBSETTED" &&
        (tags[0].display === undefined || tags[0].display === "subsetted") &&
        Object.keys(tags[0]).every((k) => k === "system" || k === "code" || k === "display");
      if (!validSubsetted) {
        ctx.clinicalUnmapped.push({
          resourceType: "Bundle",
          path: "meta.tag",
          reason: "Bundle.meta.tag only permits a single v3-ObservationValue#SUBSETTED Coding in closed SHC2 IPS profile",
        });
      }
    }
  }

  const walkExtensions = (
    node: unknown,
    entryIndex: number,
    resourceType: string,
    path: string,
  ): void => {
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walkExtensions(node[i], entryIndex, resourceType, `${path}[${i}]`);
      }
      return;
    }
    if (!isRecord(node)) return;

    for (const [k, v] of Object.entries(node)) {
      const childPath = path ? `${path}.${k}` : k;
      if (k === "modifierExtension") {
        ctx.clinicalUnmapped.push({
          entryIndex,
          resourceType,
          path: childPath,
          reason: `modifierExtension at ${resourceType}.${childPath} is forbidden in closed SHC2 IPS profile`,
        });
        continue;
      }
      if (k === "extension") {
        const isAllowedDar =
          (resourceType === "MedicationStatement" &&
            childPath === "_effectiveDateTime.extension" &&
            isUnknownDataAbsentReasonExt(v)) ||
          (resourceType === "Procedure" &&
            childPath === "_performedDateTime.extension" &&
            isUnknownDataAbsentReasonExt(v)) ||
          (resourceType === "DeviceUseStatement" &&
            childPath === "_timingDateTime.extension" &&
            isUnknownDataAbsentReasonExt(v)) ||
          (resourceType === "Observation" &&
            /^performer\[\d+\]\.extension$/.test(childPath) &&
            isUnknownDataAbsentReasonExt(v));
        if (!isAllowedDar) {
          ctx.clinicalUnmapped.push({
            entryIndex,
            resourceType,
            path: childPath,
            reason: `Unsupported extension at ${resourceType}.${childPath} in closed SHC2 IPS profile`,
          });
        }
        continue;
      }
      if (k.startsWith("_")) {
        const isAllowedShadow =
          (resourceType === "MedicationStatement" &&
            childPath === "_effectiveDateTime" &&
            isUnknownDarPrimitive(v)) ||
          (resourceType === "Procedure" &&
            childPath === "_performedDateTime" &&
            isUnknownDarPrimitive(v)) ||
          (resourceType === "DeviceUseStatement" &&
            childPath === "_timingDateTime" &&
            isUnknownDarPrimitive(v));
        if (!isAllowedShadow) {
          ctx.clinicalUnmapped.push({
            entryIndex,
            resourceType,
            path: childPath,
            reason: `Unsupported primitive extension at ${resourceType}.${childPath} in closed SHC2 IPS profile`,
          });
        }
        continue;
      }
      walkExtensions(v, entryIndex, resourceType, childPath);
    }
  };

  for (const e of ctx.refMap.entries) {
    const res = e.resource;
    if (Array.isArray(res.contained) && res.contained.length > 0) {
      ctx.clinicalUnmapped.push({
        entryIndex: e.entryIndex,
        resourceType: e.resourceType,
        path: "contained",
        reason: "Contained resources are forbidden in closed SHC2 IPS profile (hoist to top-level Bundle.entry)",
      });
    }

    const allowedFields = STRICT_ALLOWED_FIELDS[e.resourceType];
    if (allowedFields) {
      for (const k of Object.keys(res)) {
        if (!allowedFields.has(k) && k !== "contained") {
          ctx.clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: k,
            reason: `Unsupported field ${e.resourceType}.${k} in closed SHC2 IPS profile`,
          });
        }
      }
    }

    if (isRecord(res.meta)) {
      for (const mk of Object.keys(res.meta)) {
        if (mk !== "profile") {
          ctx.clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: `meta.${mk}`,
            reason: `Unsupported meta.${mk} field in closed SHC2 IPS profile`,
          });
        }
      }
    }

    walkExtensions(res, e.entryIndex, e.resourceType, "");
  }
}

function isNonR4FhirBundle(bundle: FhirResource, refMap: BundleRefMap): boolean {
  if (isRecord(bundle.meta) && Array.isArray(bundle.meta.tag)) {
    for (const tag of bundle.meta.tag) {
      if (
        isRecord(tag) &&
        tag.system === "http://hl7.org/fhir/FHIR-version" &&
        typeof tag.code === "string" &&
        !tag.code.startsWith("4.")
      ) {
        return true;
      }
    }
  }
  for (const e of refMap.entries) {
    if (e.resourceType === "MedicationUsage" || e.resourceType === "DeviceUsage") {
      return true;
    }
    if (
      (e.resourceType === "MedicationRequest" || e.resourceType === "MedicationStatement") &&
      isRecord(e.resource.medication)
    ) {
      return true;
    }
  }
  return false;
}

function declaresAnyIpsProfile(bundle: FhirResource, refMap: BundleRefMap): boolean {
  if (declaresClosedIpsProfile(bundle)) return true;
  const matchesIpsUrl = (p: unknown): boolean =>
    typeof p === "string" &&
    (p.includes("/StructureDefinition/Bundle-uv-ips") ||
      p.includes("/StructureDefinition/Composition-uv-ips") ||
      p.includes("/StructureDefinition/shc2-ips-"));
  if (isRecord(bundle.meta) && Array.isArray(bundle.meta.profile) && bundle.meta.profile.some(matchesIpsUrl)) {
    return true;
  }
  for (const e of refMap.entries) {
    if (
      e.resourceType === "Composition" &&
      isRecord(e.resource.meta) &&
      Array.isArray(e.resource.meta.profile) &&
      e.resource.meta.profile.some(matchesIpsUrl)
    ) {
      return true;
    }
  }
  return false;
}

export function canProjectIpsBundle(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }

  const refMap = buildBundleRefMap(bundle);
  if (refMap.entries.length === 0) return 0;
  if (isNonR4FhirBundle(bundle, refMap)) return 0;

  const compEntry =
    refMap.entries.find((e) => isIpsComposition(e.resource)) ??
    refMap.entries.find((e) => e.resourceType === "Composition");
  const compSubject = compEntry ? refMap.resolve(compEntry.resource.subject, compEntry.resource) : undefined;
  const primaryPatient = compSubject ?? refMap.entries.find((e) => e.resourceType === "Patient");

  const scope = validateSinglePatientScope(refMap, primaryPatient);
  if (!scope.ok) return 0;

  if (compEntry) {
    if (compEntry.resource.status !== "final") return 0;
    if (!isResourceSubjectValid(compEntry.resource, refMap, scope)) return 0;
  }

  let hasIpsComp = false;
  let hasAnyComp = false;
  let hasPatient = false;
  const clinicalTypes = new Set<string>();
  let obsCount = 0;
  let singleDomainObsCount = 0;
  const hasIpsProfile = declaresAnyIpsProfile(bundle, refMap);

  for (const e of refMap.entries) {
    if (isIpsComposition(e.resource)) {
      hasIpsComp = true;
      hasAnyComp = true;
    } else if (e.resourceType === "Composition") {
      hasAnyComp = true;
    } else if (e.resourceType === "Patient") {
      hasPatient = true;
    } else if (IPS_CLINICAL_TYPES.has(e.resourceType)) {
      clinicalTypes.add(e.resourceType);
    } else if (e.resourceType === "Observation") {
      obsCount++;
      const isSingleDomain =
        hasCoding(e.resource.code, SINGLE_DOMAIN_OBS_CODES) ||
        (Array.isArray(e.resource.component) &&
          e.resource.component.some((c) => isRecord(c) && hasCoding(c.code, ["8480-6", "8462-4"])));
      if (isSingleDomain) singleDomainObsCount++;
    }
  }

  if (hasIpsComp) {
    return bundle.type === "document" && hasPatient ? 95 : 90;
  }
  if (hasIpsProfile && hasPatient) {
    return bundle.type === "document" ? 92 : 90;
  }
  if (hasAnyComp && bundle.type === "document" && hasPatient && clinicalTypes.size >= 1) {
    return 85;
  }
  if (hasAnyComp && hasPatient && clinicalTypes.size >= 1) {
    return 75;
  }

  // Reject single-domain CGM or BP-only collection bundles (no Composition, no non-Observation clinical IPS types).
  if (!hasAnyComp && clinicalTypes.size === 0 && obsCount > 0 && singleDomainObsCount === obsCount) {
    return 0;
  }

  // Without an IPS Composition or IPS profile declaration, require multi-section clinical summary
  // content (>= 2 distinct IPS clinical resource types) — never misclassify a plain single-domain
  // collection (e.g. Patient + Immunization[]) as an International Patient Summary.
  if (hasPatient && clinicalTypes.size >= 2) {
    return bundle.type === "document" ? 75 : 65;
  }
  return 0;
}

export function fromBundle(
  bundle: unknown,
  opts?: IpsFromBundleOptions,
): FromBundleResult<IpsFullModel> {
  if (!isFhirBundle(bundle)) {
    throw new Error("Input is not a FHIR Bundle");
  }

  checkSafetyExtensions(bundle, {
    codecName: "ips-full",
    supportedExtensionUrls: [DAR_EXT_URL],
  });

  const strict = opts?.strict === true || declaresClosedIpsProfile(bundle);
  const refMap = buildBundleRefMap(bundle);
  const sourceEntries = Array.isArray(bundle.entry) ? bundle.entry.length : 0;

  // 1. Composition & single-patient / status safety checks
  const compEntry =
    refMap.entries.find((e) => isIpsComposition(e.resource)) ??
    refMap.entries.find((e) => e.resourceType === "Composition");
  const compSubject = compEntry ? refMap.resolve(compEntry.resource.subject, compEntry.resource) : undefined;
  const primaryPatient = compSubject ?? refMap.entries.find((e) => e.resourceType === "Patient");

  const scope = validateSinglePatientScope(refMap, primaryPatient);
  if (!scope.ok) {
    throw new Error(scope.reason);
  }

  if (compEntry) {
    if (compEntry.resource.status !== "final") {
      const actual =
        typeof compEntry.resource.status === "string" && compEntry.resource.status.trim()
          ? `"${compEntry.resource.status.trim()}"`
          : "missing";
      throw new Error(
        `Composition.status is ${actual} (ips-full hardcodes Composition.status: 'final' and cannot represent non-final summaries without altering clinical meaning)`,
      );
    }
    if (!isResourceSubjectValid(compEntry.resource, refMap, scope)) {
      throw new Error(
        "Composition.subject is missing or unverifiable in a single-patient Bundle; cannot safely attribute Composition to Patient",
      );
    }
  } else if (strict) {
    throw new FromBundleStrictError(
      "Strict SHC2 IPS projection refused: Bundle is missing an IPS Composition entry",
      [
        {
          resourceType: "Composition",
          reason: "IPS Composition (LOINC 60591-5) is required in closed SHC2 IPS profile",
        },
      ],
      sourceEntries,
      0,
    );
  }

  const ctx: IpsProjectionContext = {
    refMap,
    scope,
    strict,
    clinicalUnmapped: [],
    structuralIgnored: [],
    mappedEntries: new Set<number>(),
    skippedEntries: new Set<number>(),
    entrySectionLoinc: new Map<number, string>(),
    sectionOrderedIndices: new Map<string, number[]>(),
    emptyReasons: {},
    summaryDate: "1970-01-01",
  };

  indexCompositionSections(ctx, compEntry);
  ctx.summaryDate = extractSummaryDate(ctx, bundle, compEntry);
  const bundleIdentifier = extractBundleIdentifier(ctx, bundle);
  const bundleTimestamp = extractBundleTimestamp(bundle, ctx.summaryDate);

  const patient = extractIpsPatient(ctx);
  const { author, custodian } = extractAuthorAndCustodian(ctx, compEntry);
  const allergies = projectAllergies(ctx);
  const problems = projectProblems(ctx);
  const medications = projectMedications(ctx);
  const immunizations = projectImmunizations(ctx);
  const procedures = projectProcedures(ctx);
  const { results, vitalSigns, socialHistory, pregnancy } = projectObservations(ctx);
  const devices = projectDevices(ctx);
  const advanceDirectives = projectAdvanceDirectives(ctx);
  const alerts = projectAlerts(ctx);

  sweepUnmappedEntries(ctx);

  if (strict) {
    auditStrictClosedProfile(bundle, ctx);
    if (
      ctx.clinicalUnmapped.length > 0 ||
      ctx.skippedEntries.size > 0 ||
      ctx.mappedEntries.size < sourceEntries
    ) {
      const preview = ctx.clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      const count = ctx.clinicalUnmapped.length;
      const reason =
        preview ||
        `${sourceEntries - ctx.mappedEntries.size} of ${sourceEntries} Bundle entries could not be mapped`;
      throw new FromBundleStrictError(
        `Strict SHC2 IPS projection refused (${count} unmapped item(s), ${ctx.mappedEntries.size}/${sourceEntries} entries mapped): ${reason}`,
        ctx.clinicalUnmapped,
        sourceEntries,
        ctx.mappedEntries.size,
      );
    }
  }

  // Only emit emptyReasons for mandatory sections that are actually empty (required by ips-full.wasm).
  const finalEmptyReasons: SectionEmptyReasons = {};
  if (allergies.length === 0 && ctx.emptyReasons.allergies) {
    finalEmptyReasons.allergies = ctx.emptyReasons.allergies;
  }
  if (medications.length === 0 && ctx.emptyReasons.medications) {
    finalEmptyReasons.medications = ctx.emptyReasons.medications;
  }
  if (problems.length === 0 && ctx.emptyReasons.problems) {
    finalEmptyReasons.problems = ctx.emptyReasons.problems;
  }
  const hasEmptyReasons = Object.keys(finalEmptyReasons).length > 0;

  const subsetted =
    isRecord(bundle.meta) &&
    Array.isArray(bundle.meta.tag) &&
    bundle.meta.tag.some(
      (t) => isRecord(t) && t.system === OBS_VAL_SYS && t.code === "SUBSETTED",
    );

  const clinical: IpsClinicalModel = {
    ...(subsetted ? { subsetted: true } : {}),
    ...(bundleIdentifier ? { identifier: bundleIdentifier } : {}),
    ...(bundleTimestamp ? { timestamp: bundleTimestamp } : {}),
    patient,
    author,
    ...(custodian ? { custodian } : {}),
    date: ctx.summaryDate,
    ...(hasEmptyReasons ? { emptyReasons: finalEmptyReasons } : {}),
    ...(problems.length > 0 ? { problems } : {}),
    ...(allergies.length > 0 ? { allergies } : {}),
    ...(medications.length > 0 ? { medications } : {}),
    ...(immunizations.length > 0 ? { immunizations } : {}),
    ...(procedures.length > 0 ? { procedures } : {}),
    ...(results.length > 0 ? { results } : {}),
    ...(vitalSigns.length > 0 ? { vitalSigns } : {}),
    ...(devices.length > 0 ? { devices } : {}),
    ...(socialHistory.length > 0 ? { socialHistory } : {}),
    ...(pregnancy.length > 0 ? { pregnancy } : {}),
    ...(advanceDirectives.length > 0 ? { advanceDirectives } : {}),
    ...(alerts.length > 0 ? { alerts } : {}),
  };

  return {
    codecName: "ips-full",
    igLabel: "HL7 FHIR R4 International Patient Summary (IPS 2.0.1)",
    model: { bundle: buildClosedIpsBundle(clinical) },
    clinicalUnmapped: ctx.clinicalUnmapped,
    structuralIgnored: ctx.structuralIgnored,
    sourceEntries,
    mappedEntries: ctx.mappedEntries.size,
  };
}

/* ── Deterministic closed Shc2IpsBundle builder (mirrors rust/core/src/bundle.rs 1:1) ── */

const SHC2_PROFILE_BASE = "https://lab.smarthealth.cards/StructureDefinition";
const UCUM_SYS = "http://unitsofmeasure.org";
const OBS_CAT_SYS = "http://terminology.hl7.org/CodeSystem/observation-category";
const OBS_VAL_SYS = "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";
const COND_CAT_SYS = "http://terminology.hl7.org/CodeSystem/condition-category";
const COND_CLIN_SYS = "http://terminology.hl7.org/CodeSystem/condition-clinical";
const COND_VER_SYS = "http://terminology.hl7.org/CodeSystem/condition-ver-status";
const ALLERGY_CLIN_SYS = "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical";
const ALLERGY_VER_SYS = "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification";
const LIST_EMPTY_SYS = "http://terminology.hl7.org/CodeSystem/list-empty-reason";
const CONSENT_SCOPE_SYS = "http://terminology.hl7.org/CodeSystem/consentscope";

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function expandToInstant(d: string): string {
  if (d.includes("T")) return d;
  if (/^\d{4}$/.test(d)) return `${d}-01-01T00:00:00Z`;
  if (/^\d{4}-\d{2}$/.test(d)) return `${d}-01T00:00:00Z`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return `${d}T00:00:00Z`;
  return `${d}T00:00:00Z`;
}

function ccDisplayLabel(cc: CodeableConcept): string {
  if (cc.text && cc.text.length > 0) return cc.text;
  const c0 = cc.coding?.[0];
  if (c0?.display && c0.display.length > 0) return c0.display;
  if (c0?.code && c0.code.length > 0) return c0.code;
  return "Unspecified";
}

function toClosedSimpleQuantity(q: SimpleQuantity): ClosedSimpleQuantity {
  return { value: q.value, unit: q.unit, system: UCUM_SYS, code: q.unit };
}

function toClosedQuantity(q: Quantity): ClosedQuantity {
  return {
    value: q.value,
    ...(q.comparator ? { comparator: q.comparator } : {}),
    unit: q.unit,
    system: UCUM_SYS,
    code: q.unit,
  };
}

function toClosedDosage(d: Dosage): ClosedDosage {
  return {
    ...(d.text !== undefined ? { text: d.text } : {}),
    ...(d.asNeededBoolean !== undefined ? { asNeededBoolean: d.asNeededBoolean } : {}),
    ...(d.route ? { route: d.route } : {}),
    ...(d.doseAndRate && d.doseAndRate.length > 0
      ? { doseAndRate: [{ doseQuantity: toClosedSimpleQuantity(d.doseAndRate[0]!.doseQuantity) }] }
      : {}),
  };
}

function toClosedRefRange(rr: ObservationReferenceRange): ClosedObservationReferenceRange {
  return {
    ...(rr.low ? { low: toClosedSimpleQuantity(rr.low) } : {}),
    ...(rr.high ? { high: toClosedSimpleQuantity(rr.high) } : {}),
    ...(rr.text !== undefined ? { text: rr.text } : {}),
  };
}

function toClosedComponent(c: ObservationComponent): ClosedObservationComponent {
  return {
    code: c.code,
    ...(c.valueQuantity ? { valueQuantity: toClosedQuantity(c.valueQuantity) } : {}),
    ...(c.valueCodeableConcept ? { valueCodeableConcept: c.valueCodeableConcept } : {}),
    ...(c.valueString !== undefined ? { valueString: c.valueString } : {}),
    ...(c.interpretation && c.interpretation.length > 0 ? { interpretation: c.interpretation } : {}),
  };
}

function makeEmptySection(
  title: string,
  loincCode: string,
  loincDisp: string,
  reason: SectionEmptyReason | undefined,
  kindPlural: string,
): CompositionSection {
  const code: SectionEmptyReason = reason ?? "nilknown";
  const meta: Record<SectionEmptyReason, { disp: string; prefix: string }> = {
    nilknown: { disp: "Nil Known", prefix: "No known " },
    unavailable: { disp: "Unavailable", prefix: "Information unavailable: " },
    notasked: { disp: "Not Asked", prefix: "Not asked: " },
    closed: { disp: "Closed", prefix: "List closed: " },
  };
  const info = meta[code];
  return {
    title,
    code: { coding: [{ system: LOINC_SYSTEM, code: loincCode, display: loincDisp }] },
    text: {
      status: "generated",
      div: `<div xmlns="http://www.w3.org/1999/xhtml">${escapeXml(info.prefix)}${escapeXml(kindPlural)}</div>`,
    },
    emptyReason: {
      coding: [{ system: LIST_EMPTY_SYS, code, display: info.disp }],
    },
  };
}

function makePopulatedSection(
  title: string,
  loincCode: string,
  loincDisp: string,
  labels: string[],
  refs: string[],
): CompositionSection {
  const lis = labels.map((l) => `<li>${escapeXml(l)}</li>`).join("");
  return {
    title,
    code: { coding: [{ system: LOINC_SYSTEM, code: loincCode, display: loincDisp }] },
    text: {
      status: "generated",
      div: `<div xmlns="http://www.w3.org/1999/xhtml"><ul>${lis}</ul></div>`,
    },
    entry: refs.map((reference) => ({ reference })),
  };
}

function classifyPregnancyCode(cc: CodeableConcept): "status" | "edd" | "outcome" | undefined {
  for (const c of cc.coding ?? []) {
    if (c.system === LOINC_SYSTEM && c.code) {
      if (c.code === PREGNANCY_STATUS_LOINC) return "status";
      if (PREGNANCY_EDD_LOINC.has(c.code)) return "edd";
      if (PREGNANCY_OUTCOME_LOINC.has(c.code)) return "outcome";
    }
  }
  return undefined;
}

function classifySocialCode(cc: CodeableConcept): "tobacco" | "alcohol" | undefined {
  for (const c of cc.coding ?? []) {
    if (c.system === LOINC_SYSTEM && c.code) {
      if (c.code === SOCIAL_TOBACCO_LOINC) return "tobacco";
      if (c.code === SOCIAL_ALCOHOL_LOINC) return "alcohol";
    }
  }
  return undefined;
}

function buildClosedIpsBundle(clinical: IpsClinicalModel): Shc2IpsBundle {
  const allergies = clinical.allergies ?? [];
  const medications = clinical.medications ?? [];
  const problems = clinical.problems ?? [];
  const immunizations = clinical.immunizations ?? [];
  const procedures = clinical.procedures ?? [];
  const results = clinical.results ?? [];
  const vitalSigns = clinical.vitalSigns ?? [];
  const devices = clinical.devices ?? [];
  const socialHistory = clinical.socialHistory ?? [];
  const pregnancy = clinical.pregnancy ?? [];
  const advanceDirectives = clinical.advanceDirectives ?? [];
  const alerts = clinical.alerts ?? [];

  const hasCustodian = Boolean(clinical.custodian);
  const custodianId = hasCustodian ? 3 : 2;
  let curId = hasCustodian ? 4 : 3;

  const allergyId0 = curId;
  curId += allergies.length;

  const medIds: number[] = [];
  for (const med of medications) {
    medIds.push(curId);
    curId += med.medication ? 2 : 1;
  }

  const probId0 = curId;
  curId += problems.length;
  const immId0 = curId;
  curId += immunizations.length;
  const procId0 = curId;
  curId += procedures.length;
  const resId0 = curId;
  curId += results.length;
  const vitalId0 = curId;
  curId += vitalSigns.length;
  const devId0 = curId;
  curId += devices.length * 2;
  const socId0 = curId;
  curId += socialHistory.length;
  const pregId0 = curId;
  curId += pregnancy.length;
  const adId0 = curId;
  curId += advanceDirectives.length;
  const alertId0 = curId;

  const sections: CompositionSection[] = [];

  // 1. Allergies (mandatory 48765-2)
  if (allergies.length === 0) {
    sections.push(
      makeEmptySection(
        "Allergies and Intolerances",
        "48765-2",
        "Allergies and adverse reactions Document",
        clinical.emptyReasons?.allergies,
        "allergies",
      ),
    );
  } else {
    sections.push(
      makePopulatedSection(
        "Allergies and Intolerances",
        "48765-2",
        "Allergies and adverse reactions Document",
        allergies.map((a) => ccDisplayLabel(a.code)),
        allergies.map((_, i) => `resource:${allergyId0 + i}`),
      ),
    );
  }

  // 2. Medications (mandatory 10160-0)
  if (medications.length === 0) {
    sections.push(
      makeEmptySection(
        "Medication List",
        "10160-0",
        "History of Medication use Narrative",
        clinical.emptyReasons?.medications,
        "medications",
      ),
    );
  } else {
    sections.push(
      makePopulatedSection(
        "Medication List",
        "10160-0",
        "History of Medication use Narrative",
        medications.map((m) => ccDisplayLabel(m.medication ? m.medication.code : m.medicationCodeableConcept!)),
        medIds.map((id) => `resource:${id}`),
      ),
    );
  }

  // 3. Problems (mandatory 11450-4)
  if (problems.length === 0) {
    sections.push(
      makeEmptySection(
        "Problem List",
        "11450-4",
        "Problem list - Reported",
        clinical.emptyReasons?.problems,
        "problems",
      ),
    );
  } else {
    sections.push(
      makePopulatedSection(
        "Problem List",
        "11450-4",
        "Problem list - Reported",
        problems.map((p) => ccDisplayLabel(p.code)),
        problems.map((_, i) => `resource:${probId0 + i}`),
      ),
    );
  }

  // 4. Immunizations (11369-6)
  if (immunizations.length > 0) {
    sections.push(
      makePopulatedSection(
        "Immunizations",
        "11369-6",
        "History of Immunization note",
        immunizations.map((im) => ccDisplayLabel(im.vaccineCode)),
        immunizations.map((_, i) => `resource:${immId0 + i}`),
      ),
    );
  }

  // 5. Procedures (47519-4)
  if (procedures.length > 0) {
    sections.push(
      makePopulatedSection(
        "History of Procedures",
        "47519-4",
        "History of Procedures Document",
        procedures.map((pr) => ccDisplayLabel(pr.code)),
        procedures.map((_, i) => `resource:${procId0 + i}`),
      ),
    );
  }

  // 6. Diagnostic Results (30954-2)
  if (results.length > 0) {
    sections.push(
      makePopulatedSection(
        "Diagnostic Results",
        "30954-2",
        "Relevant diagnostic tests/laboratory data note",
        results.map((r) => ccDisplayLabel(r.code)),
        results.map((_, i) => `resource:${resId0 + i}`),
      ),
    );
  }

  // 7. Vital Signs (8716-3)
  if (vitalSigns.length > 0) {
    sections.push(
      makePopulatedSection(
        "Vital Signs",
        "8716-3",
        "Vital signs note",
        vitalSigns.map((v) => ccDisplayLabel(v.code)),
        vitalSigns.map((_, i) => `resource:${vitalId0 + i}`),
      ),
    );
  }

  // 8. Medical Devices (46264-8)
  if (devices.length > 0) {
    sections.push(
      makePopulatedSection(
        "Medical Devices",
        "46264-8",
        "History of medical device use",
        devices.map((d) => ccDisplayLabel(d.device.type)),
        devices.map((_, i) => `resource:${devId0 + i * 2 + 1}`),
      ),
    );
  }

  // 9. Social History (29762-2)
  if (socialHistory.length > 0) {
    sections.push(
      makePopulatedSection(
        "Social History",
        "29762-2",
        "Social history note",
        socialHistory.map((s) => ccDisplayLabel(s.code)),
        socialHistory.map((_, i) => `resource:${socId0 + i}`),
      ),
    );
  }

  // 10. Pregnancy (10162-6)
  const hasPregStatus = pregnancy.some((p) => classifyPregnancyCode(p.code) === "status");
  if (pregnancy.length > 0) {
    const pregRefs: string[] = [];
    for (let i = 0; i < pregnancy.length; i++) {
      const kind = classifyPregnancyCode(pregnancy[i]!.code);
      if (hasPregStatus && kind === "edd") continue;
      pregRefs.push(`resource:${pregId0 + i}`);
    }
    sections.push(
      makePopulatedSection(
        "History of Pregnancy",
        "10162-6",
        "History of pregnancies Narrative",
        pregnancy.map((p) => ccDisplayLabel(p.code)),
        pregRefs,
      ),
    );
  }

  // 11. Advance Directives (42348-3)
  if (advanceDirectives.length > 0) {
    sections.push(
      makePopulatedSection(
        "Advance Directives",
        "42348-3",
        "Advance Healthcare Directives",
        advanceDirectives.map((ad) => ccDisplayLabel(ad.category[0]!)),
        advanceDirectives.map((_, i) => `resource:${adId0 + i}`),
      ),
    );
  }

  // 12. Alerts (104605-1)
  if (alerts.length > 0) {
    sections.push(
      makePopulatedSection(
        "Alerts",
        "104605-1",
        "Alert",
        alerts.map((al) => ccDisplayLabel(al.code)),
        alerts.map((_, i) => `resource:${alertId0 + i}`),
      ),
    );
  }

  const entries: Shc2IpsBundleEntry[] = [];

  // Entry 0: Composition
  const compResource: Shc2IpsComposition = {
    resourceType: "Composition",
    id: "0",
    meta: { profile: [`${SHC2_PROFILE_BASE}/shc2-ips-composition`] },
    status: "final",
    type: { coding: [{ system: LOINC_SYSTEM, code: "60591-5", display: "Patient summary Document" }] },
    subject: { reference: "resource:1" },
    date: expandToInstant(clinical.date),
    author: [{ reference: "resource:2" }],
    title: "International Patient Summary",
    custodian: { reference: `resource:${custodianId}` },
    section: sections,
  };
  entries.push({ fullUrl: "resource:0", resource: compResource });

  // Entry 1: Patient
  const patResource: Shc2IpsPatient = {
    resourceType: "Patient",
    id: "1",
    meta: { profile: [`${SHC2_PROFILE_BASE}/shc2-ips-patient`] },
    ...(clinical.patient.identifier && clinical.patient.identifier.length > 0
      ? { identifier: clinical.patient.identifier }
      : {}),
    name: clinical.patient.name,
    gender: clinical.patient.gender,
    birthDate: clinical.patient.birthDate,
  };
  entries.push({ fullUrl: "resource:1", resource: patResource });

  // Entry 2: Author Organization (+ optional Entry 3: Custodian Organization)
  const makeOrgEntry = (id: number, org: Organization): Shc2IpsBundleEntry => {
    const resource: Shc2IpsOrganization = {
      resourceType: "Organization",
      id: String(id),
      meta: { profile: [`${SHC2_PROFILE_BASE}/shc2-ips-organization`] },
      name: org.name,
      ...(org.address && org.address.length > 0 ? { address: org.address } : {}),
    };
    return { fullUrl: `resource:${id}`, resource };
  };
  entries.push(makeOrgEntry(2, clinical.author));
  if (clinical.custodian) {
    entries.push(makeOrgEntry(3, clinical.custodian));
  }

  // Allergies
  const allergyClinDisp: Record<AllergyClinicalStatus, string> = {
    active: "Active",
    inactive: "Inactive",
    resolved: "Resolved",
  };
  const allergyVerDisp: Record<AllergyVerificationStatus, string> = {
    unconfirmed: "Unconfirmed",
    confirmed: "Confirmed",
    refuted: "Refuted",
  };
  for (let i = 0; i < allergies.length; i++) {
    const a = allergies[i]!;
    const id = allergyId0 + i;
    const cs: AllergyClinicalStatus = a.clinicalStatus ?? "active";
    const res: Shc2IpsAllergyIntolerance = {
      resourceType: "AllergyIntolerance",
      id: String(id),
      meta: { profile: [`${SHC2_PROFILE_BASE}/shc2-ips-allergy-intolerance`] },
      clinicalStatus: { coding: [{ system: ALLERGY_CLIN_SYS, code: cs, display: allergyClinDisp[cs] }] },
      ...(a.verificationStatus
        ? {
            verificationStatus: {
              coding: [
                { system: ALLERGY_VER_SYS, code: a.verificationStatus, display: allergyVerDisp[a.verificationStatus] },
              ],
            },
          }
        : {}),
      ...(a.type ? { type: a.type } : {}),
      ...(a.category && a.category.length > 0 ? { category: a.category } : {}),
      ...(a.criticality ? { criticality: a.criticality } : {}),
      code: a.code,
      patient: { reference: "resource:1" },
      ...(a.onsetDateTime ? { onsetDateTime: a.onsetDateTime } : {}),
      ...(a.note && a.note.length > 0 ? { note: a.note } : {}),
      ...(a.reaction && a.reaction.length > 0 ? { reaction: a.reaction } : {}),
    };
    entries.push({ fullUrl: `resource:${id}`, resource: res });
  }

  // Medications (MedicationStatement / MedicationRequest + top-level Medication)
  for (let i = 0; i < medications.length; i++) {
    const med = medications[i]!;
    const id = medIds[i]!;
    const needsMedRes = Boolean(med.medication);
    const medResId = id + 1;

    if (med.resourceType === "MedicationRequest") {
      const res: Shc2IpsMedicationRequest = {
        resourceType: "MedicationRequest",
        id: String(id),
        meta: { profile: [`${SHC2_PROFILE_BASE}/shc2-ips-medication-request`] },
        status: med.status ?? "active",
        intent: med.intent ?? "order",
        ...(needsMedRes
          ? { medicationReference: { reference: `resource:${medResId}` } }
          : { medicationCodeableConcept: med.medicationCodeableConcept! }),
        subject: { reference: "resource:1" },
        ...(med.authoredOn ? { authoredOn: med.authoredOn } : {}),
        ...(med.note && med.note.length > 0 ? { note: med.note } : {}),
        ...(med.dosageInstruction && med.dosageInstruction.length > 0
          ? { dosageInstruction: [toClosedDosage(med.dosageInstruction[0]!)] }
          : {}),
      };
      entries.push({ fullUrl: `resource:${id}`, resource: res });
    } else {
      const res: Shc2IpsMedicationStatement = {
        resourceType: "MedicationStatement",
        id: String(id),
        meta: { profile: [`${SHC2_PROFILE_BASE}/shc2-ips-medication-statement`] },
        status: med.status ?? "active",
        ...(needsMedRes
          ? { medicationReference: { reference: `resource:${medResId}` } }
          : { medicationCodeableConcept: med.medicationCodeableConcept! }),
        subject: { reference: "resource:1" },
        ...(med.effectiveDateTime
          ? { effectiveDateTime: med.effectiveDateTime }
          : med.effectivePeriod
            ? { effectivePeriod: med.effectivePeriod }
            : { _effectiveDateTime: { extension: [{ url: DAR_EXT_URL, valueCode: "unknown" }] } }),
        ...(med.note && med.note.length > 0 ? { note: med.note } : {}),
        ...(med.dosage && med.dosage.length > 0 ? { dosage: [toClosedDosage(med.dosage[0]!)] } : {}),
      };
      entries.push({ fullUrl: `resource:${id}`, resource: res });
    }

    if (needsMedRes && med.medication) {
      const medRes: Shc2IpsMedication = {
        resourceType: "Medication",
        id: String(medResId),
        meta: { profile: [`${SHC2_PROFILE_BASE}/shc2-ips-medication`] },
        code: med.medication.code,
        ...(med.medication.form ? { form: med.medication.form } : {}),
      };
      entries.push({ fullUrl: `resource:${medResId}`, resource: medRes });
    }
  }

  // Conditions
  const condClinDisp: Record<ConditionClinicalStatus, string> = {
    active: "Active",
    recurrence: "Recurrence",
    relapse: "Relapse",
    inactive: "Inactive",
    remission: "Remission",
    resolved: "Resolved",
  };
  const condVerDisp: Record<ConditionVerificationStatus, string> = {
    unconfirmed: "Unconfirmed",
    provisional: "Provisional",
    differential: "Differential",
    confirmed: "Confirmed",
    refuted: "Refuted",
  };
  for (let i = 0; i < problems.length; i++) {
    const p = problems[i]!;
    const id = probId0 + i;
    const res: Shc2IpsCondition = {
      resourceType: "Condition",
      id: String(id),
      meta: { profile: [`${SHC2_PROFILE_BASE}/shc2-ips-condition`] },
      ...(p.clinicalStatus
        ? {
            clinicalStatus: {
              coding: [{ system: COND_CLIN_SYS, code: p.clinicalStatus, display: condClinDisp[p.clinicalStatus] }],
            },
          }
        : {}),
      ...(p.verificationStatus
        ? {
            verificationStatus: {
              coding: [
                { system: COND_VER_SYS, code: p.verificationStatus, display: condVerDisp[p.verificationStatus] },
              ],
            },
          }
        : {}),
      category: [{ coding: [{ system: COND_CAT_SYS, code: "problem-list-item", display: "Problem List Item" }] }],
      ...(p.severity ? { severity: p.severity } : {}),
      code: p.code,
      subject: { reference: "resource:1" },
      ...(p.onsetDateTime ? { onsetDateTime: p.onsetDateTime } : {}),
      ...(p.abatementDateTime ? { abatementDateTime: p.abatementDateTime } : {}),
      ...(p.recordedDate ? { recordedDate: p.recordedDate } : {}),
      ...(p.note && p.note.length > 0 ? { note: p.note } : {}),
    };
    entries.push({ fullUrl: `resource:${id}`, resource: res });
  }

  // Immunizations
  for (let i = 0; i < immunizations.length; i++) {
    const im = immunizations[i]!;
    const id = immId0 + i;
    const res: Shc2IpsImmunization = {
      resourceType: "Immunization",
      id: String(id),
      meta: { profile: [`${SHC2_PROFILE_BASE}/shc2-ips-immunization`] },
      status: im.status ?? "completed",
      vaccineCode: im.vaccineCode,
      patient: { reference: "resource:1" },
      occurrenceDateTime: im.occurrenceDateTime,
      ...(im.lotNumber ? { lotNumber: im.lotNumber } : {}),
      ...(im.note && im.note.length > 0 ? { note: im.note } : {}),
    };
    entries.push({ fullUrl: `resource:${id}`, resource: res });
  }

  // Procedures
  for (let i = 0; i < procedures.length; i++) {
    const pr = procedures[i]!;
    const id = procId0 + i;
    const res: Shc2IpsProcedure = {
      resourceType: "Procedure",
      id: String(id),
      meta: { profile: [`${SHC2_PROFILE_BASE}/shc2-ips-procedure`] },
      status: pr.status ?? "completed",
      code: pr.code,
      subject: { reference: "resource:1" },
      ...(pr.performedDateTime
        ? { performedDateTime: pr.performedDateTime }
        : { _performedDateTime: { extension: [{ url: DAR_EXT_URL, valueCode: "unknown" }] } }),
      ...(pr.note && pr.note.length > 0 ? { note: pr.note } : {}),
    };
    entries.push({ fullUrl: `resource:${id}`, resource: res });
  }

  // Helper for Observations
  const pushObs = (
    id: number,
    obs: ObservationBase & {
      status?: ResultObservationStatus;
      valueDateTime?: string;
      referenceRange?: ObservationReferenceRange[];
      component?: ObservationComponent[];
    },
    catCode: string,
    catDisp: string,
    profileId: string,
    emitUnknownPerformer: boolean,
    hasMemberId?: number,
  ) => {
    const res: Shc2IpsObservation = {
      resourceType: "Observation",
      id: String(id),
      meta: { profile: [`${SHC2_PROFILE_BASE}/${profileId}`] },
      status: obs.status ?? "final",
      category: [{ coding: [{ system: OBS_CAT_SYS, code: catCode, display: catDisp }] }],
      code: obs.code,
      subject: { reference: "resource:1" },
      effectiveDateTime: obs.effectiveDateTime,
      ...(emitUnknownPerformer
        ? { performer: [{ extension: [{ url: DAR_EXT_URL, valueCode: "unknown" }] }] }
        : {}),
      ...(obs.valueQuantity ? { valueQuantity: toClosedQuantity(obs.valueQuantity) } : {}),
      ...(obs.valueCodeableConcept ? { valueCodeableConcept: obs.valueCodeableConcept } : {}),
      ...(obs.valueString !== undefined ? { valueString: obs.valueString } : {}),
      ...(obs.valueDateTime ? { valueDateTime: obs.valueDateTime } : {}),
      ...(obs.interpretation && obs.interpretation.length > 0 ? { interpretation: obs.interpretation } : {}),
      ...(obs.note && obs.note.length > 0 ? { note: obs.note } : {}),
      ...(obs.referenceRange && obs.referenceRange.length > 0
        ? { referenceRange: [toClosedRefRange(obs.referenceRange[0]!)] }
        : {}),
      ...(hasMemberId !== undefined ? { hasMember: [{ reference: `resource:${hasMemberId}` }] } : {}),
      ...(obs.component && obs.component.length > 0
        ? { component: obs.component.map(toClosedComponent) }
        : {}),
    };
    entries.push({ fullUrl: `resource:${id}`, resource: res });
  };

  // Results (Lab / Radiology)
  for (let i = 0; i < results.length; i++) {
    const r = results[i]!;
    const isRad = r.category === "imaging";
    pushObs(
      resId0 + i,
      r,
      isRad ? "imaging" : "laboratory",
      isRad ? "Imaging" : "Laboratory",
      isRad ? "shc2-ips-observation-radiology" : "shc2-ips-observation-lab",
      true,
    );
  }

  // Vital Signs
  for (let i = 0; i < vitalSigns.length; i++) {
    pushObs(
      vitalId0 + i,
      vitalSigns[i]!,
      "vital-signs",
      "Vital Signs",
      "shc2-ips-observation-vital-sign",
      false,
    );
  }

  // Medical Devices (Device + DeviceUseStatement)
  for (let i = 0; i < devices.length; i++) {
    const d = devices[i]!;
    const did = devId0 + i * 2;
    const dusId = did + 1;
    const devRes: Shc2IpsDevice = {
      resourceType: "Device",
      id: String(did),
      meta: { profile: [`${SHC2_PROFILE_BASE}/shc2-ips-device`] },
      type: d.device.type,
      patient: { reference: "resource:1" },
    };
    entries.push({ fullUrl: `resource:${did}`, resource: devRes });

    const dusRes: Shc2IpsDeviceUseStatement = {
      resourceType: "DeviceUseStatement",
      id: String(dusId),
      meta: { profile: [`${SHC2_PROFILE_BASE}/shc2-ips-device-use-statement`] },
      status: d.status ?? "active",
      subject: { reference: "resource:1" },
      ...(d.timingDateTime
        ? { timingDateTime: d.timingDateTime }
        : d.timingPeriod
          ? { timingPeriod: d.timingPeriod }
          : { _timingDateTime: { extension: [{ url: DAR_EXT_URL, valueCode: "unknown" }] } }),
      device: { reference: `resource:${did}` },
      ...(d.note && d.note.length > 0 ? { note: d.note } : {}),
    };
    entries.push({ fullUrl: `resource:${dusId}`, resource: dusRes });
  }

  // Social History
  for (let i = 0; i < socialHistory.length; i++) {
    const s = socialHistory[i]!;
    const prof =
      classifySocialCode(s.code) === "alcohol"
        ? "shc2-ips-observation-alcohol-use"
        : "shc2-ips-observation-tobacco-use";
    pushObs(socId0 + i, s, "social-history", "Social History", prof, false);
  }

  // Pregnancy (Status + EDD + Outcome)
  let statusOrd = 0;
  for (let i = 0; i < pregnancy.length; i++) {
    const p = pregnancy[i]!;
    const kind = classifyPregnancyCode(p.code);
    let prof = "shc2-ips-observation-pregnancy-status";
    let linkedEdd: number | undefined;
    if (kind === "edd") {
      prof = "shc2-ips-observation-pregnancy-edd";
    } else if (kind === "outcome") {
      prof = "shc2-ips-observation-pregnancy-outcome";
    } else {
      const targetK = statusOrd++;
      let eddOrd = 0;
      for (let j = 0; j < pregnancy.length; j++) {
        if (classifyPregnancyCode(pregnancy[j]!.code) === "edd") {
          if (eddOrd === targetK) {
            linkedEdd = pregId0 + j;
            break;
          }
          eddOrd++;
        }
      }
    }
    pushObs(pregId0 + i, p, "exam", "Exam", prof, false, linkedEdd);
  }

  // Advance Directives (Consent)
  for (let i = 0; i < advanceDirectives.length; i++) {
    const ad = advanceDirectives[i]!;
    const id = adId0 + i;
    const res: Shc2IpsConsent = {
      resourceType: "Consent",
      id: String(id),
      meta: { profile: [`${SHC2_PROFILE_BASE}/shc2-ips-consent`] },
      status: ad.status ?? "active",
      scope: {
        coding: [{ system: CONSENT_SCOPE_SYS, code: "adr", display: "Advanced Care Directive" }],
      },
      category: ad.category,
      patient: { reference: "resource:1" },
      ...(ad.dateTime ? { dateTime: ad.dateTime } : {}),
      ...(ad.policy && ad.policy.length > 0 ? { policy: ad.policy } : {}),
      ...(ad.policyRule
        ? { policyRule: ad.policyRule }
        : !ad.policy || ad.policy.length === 0
          ? { policyRule: { text: DEFAULT_ADVANCE_DIRECTIVE_POLICY_TEXT } }
          : {}),
      ...(ad.provision ? { provision: ad.provision } : {}),
    };
    entries.push({ fullUrl: `resource:${id}`, resource: res });
  }

  // Alerts (Flag)
  for (let i = 0; i < alerts.length; i++) {
    const fl = alerts[i]!;
    const id = alertId0 + i;
    const res: Shc2IpsFlag = {
      resourceType: "Flag",
      id: String(id),
      meta: { profile: [`${SHC2_PROFILE_BASE}/shc2-ips-flag`] },
      status: "active",
      code: fl.code,
      subject: { reference: "resource:1" },
      ...(fl.period ? { period: fl.period } : {}),
    };
    entries.push({ fullUrl: `resource:${id}`, resource: res });
  }

  return {
    resourceType: "Bundle",
    meta: {
      profile: [SHC2_IPS_BUNDLE_PROFILE],
      ...(clinical.subsetted
        ? { tag: [{ system: OBS_VAL_SYS, code: "SUBSETTED", display: "subsetted" }] }
        : {}),
    },
    ...(clinical.identifier ? { identifier: clinical.identifier } : {}),
    type: "document",
    timestamp: expandToInstant(clinical.timestamp ?? clinical.date),
    entry: entries,
  };
}

export const IPS_FROM_BUNDLE: FromBundleProcessor<IpsFullModel> = {
  codecName: "ips-full",
  igLabel: "HL7 FHIR R4 International Patient Summary (IPS 2.0.1)",
  canProject: canProjectIpsBundle,
  fromBundle,
};
