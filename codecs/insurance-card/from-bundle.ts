// Sender-side HL7 FHIR R4 CARIN Digital Insurance Card (C4DIC STU1.1) Bundle -> closed
// `Shc2InsuranceCardContents` projector.
//
// 100% browser-safe TypeScript: zero `node:*` imports, zero filesystem access, zero mutation of inputs.

import {
  buildBundleRefMap,
  checkPatientSafetyFields,
  checkResourceNarrative,
  checkSafetyExtensions,
  CLINICAL_SUBJECT_RESOURCE_TYPES,
  codeableConceptLabel,
  extractCodeableConcept,
  extractHumanName,
  extractIsoDate,
  hasCoding,
  isFhirBundle,
  isRecord,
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
} from "../../src/from-bundle.ts";
import type {
  AdministrativeGender,
  CoverageStatus,
  InsurancePlanStatus,
  NetworkTier,
  Shc2InsuranceCardBundle,
  Shc2InsuranceCardBundleEntry,
  Shc2InsuranceCardCodeableConcept,
  Shc2InsuranceCardCoding,
  Shc2InsuranceCardContents,
  Shc2InsuranceCardCostToBeneficiary,
  Shc2InsuranceCardCoverage,
  Shc2InsuranceCardCoverageClass,
  Shc2InsuranceCardGeneralCost,
  Shc2InsuranceCardIdentifier,
  Shc2InsuranceCardOrgContact,
  Shc2InsuranceCardOrganization,
  Shc2InsuranceCardPatient,
  Shc2InsuranceCardPcp,
  Shc2InsuranceCardPlan,
  Shc2InsuranceCardSpecificBenefit,
  Shc2InsuranceCardSpecificCost,
  Shc2InsuranceCardSubscriber,
  SubscriberRelationship,
} from "./types.ts";

/** Type alias matching `<Name>CardContents` naming convention across codecs. */
export type Shc2InsuranceCardCardContents = Shc2InsuranceCardContents;

/** Canonical URL of the closed SHC2 Insurance Card Bundle profile that enables strict zero-loss projection opt-in. */
export const SHC2_INSURANCE_CARD_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle";

const SHC2_PATIENT_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-patient";
const SHC2_ORG_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-organization";
const SHC2_COV_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-coverage";
const SHC2_SUBSCRIBER_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-subscriber";
const SHC2_PCP_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-pcp";
const SHC2_PLAN_PROFILE = "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-plan";

const C4DIC_PATIENT_PROFILE = "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient";
const C4DIC_ORG_PROFILE = "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Organization";
const C4DIC_COV_PROFILE = "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Coverage";

const EXT_C4DIC_ADDL_CARD_INFO =
  "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-AdditionalCardInformation-extension";
const EXT_C4DIC_COST_STRING =
  "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BeneficiaryCostString-extension";

const CS_V2_0203 = "http://terminology.hl7.org/CodeSystem/v2-0203";
const CS_ORG_TYPE = "http://terminology.hl7.org/CodeSystem/organization-type";
const CS_C4DIC_ID_TYPE = "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType";
const CS_C4DIC_CONTACT_TYPE = "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedContactTypeCS";
const CS_C4DIC_COPAY_TYPE = "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCopayTypeCS";
const CS_C4DIC_COPAY_TYPE_THO = "http://terminology.hl7.org/CodeSystem/C4DICExtendedCopayTypeCS";
const CS_USDF_DRUG_TIER =
  "http://hl7.org/fhir/us/davinci-drug-formulary/CodeSystem/usdf-DrugTierCS-TEMPORARY-TRIAL-USE";
const CS_CONTACT_ENTITY = "http://terminology.hl7.org/CodeSystem/contactentity-type";
const CS_V3_ACT = "http://terminology.hl7.org/CodeSystem/v3-ActCode";
const CS_SUB_REL = "http://terminology.hl7.org/CodeSystem/subscriber-relationship";
const CS_COV_CLASS = "http://terminology.hl7.org/CodeSystem/coverage-class";
const CS_COPAY_TYPE = "http://terminology.hl7.org/CodeSystem/coverage-copay-type";
const CS_APPLICABILITY = "http://terminology.hl7.org/CodeSystem/applicability";
const CS_UCUM = "http://unitsofmeasure.org";
const CS_ISO_4217 = "urn:iso:std:iso:4217";

const CS_PLAN_TYPE = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-plan-type";
const CS_BENEFIT_TYPE = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-benefit-type";
const CS_BENEFIT_CAT = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-benefit-category";
const CS_COST_KIND = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-cost-kind";
const CS_CONTACT_PURPOSE = "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-contact-purpose";

const DEFAULT_MEMBER_ID_SYSTEM = "https://lab.smarthealth.cards/sid/member-id";

const IG_LABEL = "HL7 FHIR R4 CARIN Digital Insurance Card (C4DIC STU1.1)";

/** Optional projection settings for `fromBundle`. */
export interface InsuranceCardFromBundleOptions {
  /**
   * When `true` (or automatically when `Bundle.meta.profile` declares `SHC2_INSURANCE_CARD_BUNDLE_PROFILE`),
   * refuse with `FromBundleStrictError` if any clinical/card field, entry, extension, or contained
   * resource would be dropped or unmapped.
   */
  strict?: boolean;
}

/** Structured error thrown by `fromBundle` in strict mode when unmapped/unsupported content is present. */
export class FromBundleStrictError extends Error {
  readonly codecName = "insurance-card";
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
const MAX_GIVEN = 4;
const MAX_COST_SHARING = 16;
const MAX_CC_CODINGS = 4;
const MAX_NAME_LEN = 64;
const MAX_ID_LEN = 48;
const MAX_SUBSCRIBER_NAME_LEN = 80;
const MAX_PAYER_NAME_LEN = 80;
const MAX_PAYER_ID_LEN = 32;
const MAX_PLAN_NAME_LEN = 96;
const MAX_GROUP_NUM_LEN = 48;
const MAX_GROUP_NAME_LEN = 80;
const MAX_RX_SHORT_LEN = 32;
const MAX_PBM_NAME_LEN = 64;
const MAX_PHONE_LEN = 32;
const MAX_ADDRESS_LEN = 160;
const MAX_WEBSITE_LEN = 160;
const MAX_COST_NOTE_LEN = 96;
const MAX_PCP_NAME_LEN = 80;
const MAX_CARD_NOTE_LEN = 200;
const MAX_CODING_SYSTEM_LEN = 160;
const MAX_CODING_CODE_LEN = 64;
const MAX_CODING_DISPLAY_LEN = 128;
const MAX_CC_TEXT_LEN = 128;
const MAX_IDENT_SYSTEM_LEN = 160;
const MAX_IDENT_VALUE_LEN = 128;
const MAX_INSTANT_LEN = 48;
const MAX_COPAY_CENTS = 10_000_000;
const MAX_AMOUNT_CENTS = 100_000_000;

const VALID_GENDERS = new Set<AdministrativeGender>(["male", "female", "other", "unknown"]);
const VALID_STATUSES = new Set<CoverageStatus>(["active", "cancelled", "draft"]);
const VALID_RELATIONSHIPS = new Set<SubscriberRelationship>([
  "self",
  "spouse",
  "child",
  "parent",
  "common",
  "injured",
  "other",
]);

const REL_DISPLAY: Record<SubscriberRelationship, string> = {
  self: "Self",
  spouse: "Spouse",
  child: "Child",
  parent: "Parent",
  common: "Common Law Spouse",
  injured: "Injured Party",
  other: "Other",
};

interface PlanTypeSpec {
  idx: number;
  slug: string;
  display: string;
  actCode: string;
  actDisplay: string;
}

const PLAN_TYPES: readonly PlanTypeSpec[] = [
  { idx: 0, slug: "ppo", display: "PPO", actCode: "PPO", actDisplay: "preferred provider organization policy" },
  { idx: 1, slug: "hmo", display: "HMO", actCode: "HMO", actDisplay: "health maintenance organization policy" },
  { idx: 2, slug: "epo", display: "EPO", actCode: "EHCPOL", actDisplay: "extended healthcare" },
  { idx: 3, slug: "pos", display: "POS", actCode: "POS", actDisplay: "point of service policy" },
  { idx: 4, slug: "hdhp", display: "HDHP", actCode: "HIP", actDisplay: "health insurance plan policy" },
  { idx: 5, slug: "medicare-advantage", display: "Medicare Advantage", actCode: "MCPOL", actDisplay: "managed care policy" },
  { idx: 6, slug: "medicaid", display: "Medicaid", actCode: "SUBSIDIZ", actDisplay: "subsidized health program" },
  { idx: 7, slug: "tricare", display: "TRICARE", actCode: "MILITARY", actDisplay: "military health program" },
  { idx: 8, slug: "dental", display: "Dental", actCode: "DENTAL", actDisplay: "dental care policy" },
  { idx: 9, slug: "vision", display: "Vision", actCode: "VISPOL", actDisplay: "vision care policy" },
];

const PLAN_TYPE_BY_SLUG = new Map(PLAN_TYPES.map((p) => [p.slug, p]));
const PLAN_TYPE_BY_ACT = new Map(PLAN_TYPES.map((p) => [p.actCode, p]));

interface BenefitSpec {
  idx: number;
  slug: string;
  display: string;
  category: "plan-limit" | "medical" | "pharmacy";
}

const BENEFITS: readonly BenefitSpec[] = [
  { idx: 0, slug: "pcp", display: "Primary Care Visit", category: "medical" },
  { idx: 1, slug: "specialist", display: "Specialist Visit", category: "medical" },
  { idx: 2, slug: "urgent-care", display: "Urgent Care", category: "medical" },
  { idx: 3, slug: "er", display: "Emergency Room", category: "medical" },
  { idx: 4, slug: "inpatient", display: "Inpatient Hospital", category: "medical" },
  { idx: 5, slug: "generic-rx", display: "Generic Rx", category: "pharmacy" },
  { idx: 6, slug: "preferred-rx", display: "Preferred Brand Rx", category: "pharmacy" },
  { idx: 7, slug: "specialty-rx", display: "Specialty Rx", category: "pharmacy" },
  { idx: 8, slug: "preventive", display: "Preventive Care", category: "medical" },
  { idx: 9, slug: "mental-health", display: "Mental Health", category: "medical" },
  { idx: 10, slug: "deductible-ind", display: "Individual Deductible", category: "plan-limit" },
  { idx: 11, slug: "deductible-fam", display: "Family Deductible", category: "plan-limit" },
  { idx: 12, slug: "oop-max-ind", display: "Individual Out-of-Pocket Maximum", category: "plan-limit" },
  { idx: 13, slug: "oop-max-fam", display: "Family Out-of-Pocket Maximum", category: "plan-limit" },
];

const BENEFIT_BY_SLUG = new Map(BENEFITS.map((b) => [b.slug, b]));

const C4DIC_EXTENDED_COPAY_MAP: Record<string, { benefit: number; network: NetworkTier }> = {
  IndInDed: { benefit: 10, network: "in-network" },
  IndOutDed: { benefit: 10, network: "out-of-network" },
  FamInDed: { benefit: 11, network: "in-network" },
  FamOutDed: { benefit: 11, network: "out-of-network" },
  IndInMax: { benefit: 12, network: "in-network" },
  IndOutMax: { benefit: 12, network: "out-of-network" },
  FamInMax: { benefit: 13, network: "in-network" },
  FamOutMax: { benefit: 13, network: "out-of-network" },
};

const C4DIC_EXTENDED_CUSTOM_META: Record<
  string,
  { network: NetworkTier; isLimitLike: boolean; display: string }
> = {
  IndRxInDed: { network: "in-network", isLimitLike: true, display: "Individual Pharmacy In Network Deductible" },
  IndRxOutDed: { network: "out-of-network", isLimitLike: true, display: "Individual Pharmacy Out of Network Deductible" },
  FamRxInDed: { network: "in-network", isLimitLike: true, display: "Family Pharmacy In Network Deductible" },
  FamRxOutDed: { network: "out-of-network", isLimitLike: true, display: "Family Pharmacy Out of Network Deductible" },
  IndRxInMax: { network: "in-network", isLimitLike: true, display: "Individual Pharmacy In Network Out of Pocket Maximum" },
  IndRxOutMax: { network: "out-of-network", isLimitLike: true, display: "Individual Pharmacy Out of Network Out of Pocket Maximum" },
  FamRxInMax: { network: "in-network", isLimitLike: true, display: "Family Pharmacy In Network Out of Pocket Maximum" },
  FamRxOutMax: { network: "out-of-network", isLimitLike: true, display: "Family Pharmacy Out of Network Out of Pocket Maximum" },
  rx: { network: "in-network", isLimitLike: false, display: "Prescription" },
};

const COPAY_TYPE_TO_BENEFIT: Record<string, number> = {
  gpvisit: 0,
  spvisit: 1,
  urgentcare: 2,
  emergency: 3,
  inpthosp: 4,
};

const DRUG_TIER_TO_BENEFIT: Record<string, number> = {
  generic: 5,
  "preferred-brand": 6,
  specialty: 7,
};

type CostKind = "copay" | "coinsurance" | "amount" | "no-charge" | "deductible-then-coinsurance" | "text";

const COST_KIND_DISPLAY: Record<CostKind, string> = {
  copay: "Copay",
  coinsurance: "Coinsurance",
  amount: "Amount",
  "no-charge": "No Charge",
  "deductible-then-coinsurance": "Deductible then Coinsurance",
  text: "Text",
};

const NETWORK_ORDER: Record<NetworkTier, number> = {
  "in-network": 0,
  "out-of-network": 1,
  other: 2,
};

const NETWORK_DISPLAY: Record<NetworkTier, string> = {
  "in-network": "In Network",
  "out-of-network": "Out of Network",
  other: "Other",
};

const BENEFIT_CUSTOM = 15;

interface NormalizedCostEntry {
  benefit: number; // 0..13 or BENEFIT_CUSTOM (15)
  benefitCc?: Shc2InsuranceCardCodeableConcept;
  network: NetworkTier;
  kind: CostKind;
  /** Cents for copay/amount, integer 0..100 for coinsurance/ded-then-coins, 0 for no-charge. */
  value: number;
  note?: string;
}

const FHIR_INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

function isValidFhirInstant(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length < 20 || raw.length > MAX_INSTANT_LEN) return false;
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

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}

function declaresClosedInsuranceProfile(bundle: FhirResource): boolean {
  if (!isRecord(bundle.meta) || !Array.isArray(bundle.meta.profile)) return false;
  return bundle.meta.profile.some((p) => p === SHC2_INSURANCE_CARD_BUNDLE_PROFILE);
}

function hasProfile(res: FhirResource, profileUrl: string): boolean {
  if (!isRecord(res.meta) || !Array.isArray(res.meta.profile)) return false;
  return res.meta.profile.some((p) => p === profileUrl);
}

function isPlanLimitBenefit(benefit: number): boolean {
  return benefit >= 10 && benefit <= 13;
}

function dollarsFromCents(cents: number): number {
  const whole = Math.floor(cents / 100);
  const rem = cents % 100;
  if (rem === 0) return whole;
  return Number(`${whole}.${String(rem).padStart(2, "0")}`);
}

function formatDollarText(cents: number): string {
  const whole = Math.floor(cents / 100);
  const rem = cents % 100;
  if (rem === 0) return `$${whole}`;
  return `$${whole}.${String(rem).padStart(2, "0")}`;
}

function formatC4dicCostString(e: NormalizedCostEntry): string {
  if (e.kind === "text") {
    return e.note ?? "";
  }
  let base: string;
  switch (e.kind) {
    case "copay":
      base = `${formatDollarText(e.value)} copay`;
      break;
    case "amount":
      base = formatDollarText(e.value);
      break;
    case "no-charge":
      base = "$0 (No charge)";
      break;
    case "coinsurance":
      base = `${e.value}% coinsurance`;
      break;
    case "deductible-then-coinsurance":
      base = `${e.value}% after deductible`;
      break;
  }
  return e.note ? `${base}; ${e.note}` : base;
}

function costUsesDirectMoney(e: NormalizedCostEntry): boolean {
  return (e.kind === "copay" || e.kind === "amount") && !e.note;
}

function parseUsdCentsNumber(raw: unknown, maxCents: number): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) return undefined;
  const s = raw.toString();
  if (s.includes("e") || s.includes("E")) {
    const fixed = raw.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
    return parseUsdCentsString(fixed, maxCents);
  }
  return parseUsdCentsString(s, maxCents);
}

function parseUsdCentsString(raw: string, maxCents: number): number | undefined {
  const m = raw.trim().match(/^(\d+)(?:\.(\d+))?$/);
  if (!m) return undefined;
  const whole = Number(m[1]);
  const fracRaw = m[2] ?? "";
  if (fracRaw.length > 2) {
    for (let i = 2; i < fracRaw.length; i++) {
      if (fracRaw[i] !== "0") return undefined;
    }
  }
  const frac2 = fracRaw.slice(0, 2).padEnd(2, "0");
  const cents = whole * 100 + Number(frac2);
  if (!Number.isSafeInteger(cents) || cents > maxCents) return undefined;
  return cents;
}

function cleanCardCodeableConcept(raw: unknown): Shc2InsuranceCardCodeableConcept | undefined {
  return extractCodeableConcept(raw, {
    maxCodings: MAX_CC_CODINGS,
    maxSystem: MAX_CODING_SYSTEM_LEN,
    maxCode: MAX_CODING_CODE_LEN,
    maxDisplay: MAX_CODING_DISPLAY_LEN,
    maxText: MAX_CC_TEXT_LEN,
    stripControlChars: true,
  });
}

function cmpOptStr(a?: string, b?: string): number {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpCc(a?: Shc2InsuranceCardCodeableConcept, b?: Shc2InsuranceCardCodeableConcept): number {
  const ac = a?.coding ?? [];
  const bc = b?.coding ?? [];
  const minLen = Math.min(ac.length, bc.length);
  for (let i = 0; i < minLen; i++) {
    const ca = ac[i]!;
    const cb = bc[i]!;
    const s = cmpOptStr(ca.system, cb.system);
    if (s !== 0) return s;
    const c = cmpOptStr(ca.code, cb.code);
    if (c !== 0) return c;
    const d = cmpOptStr(ca.display, cb.display);
    if (d !== 0) return d;
  }
  if (ac.length !== bc.length) return ac.length - bc.length;
  return cmpOptStr(a?.text, b?.text);
}

function cmpCostEntry(a: NormalizedCostEntry, b: NormalizedCostEntry): number {
  if (a.benefit !== b.benefit) return a.benefit - b.benefit;
  if (a.benefit === BENEFIT_CUSTOM) {
    const c = cmpCc(a.benefitCc, b.benefitCc);
    if (c !== 0) return c;
  }
  return NETWORK_ORDER[a.network] - NETWORK_ORDER[b.network];
}

function sameCostBenefit(a: NormalizedCostEntry, b: NormalizedCostEntry): boolean {
  if (a.benefit !== b.benefit) return false;
  if (a.benefit === BENEFIT_CUSTOM) return cmpCc(a.benefitCc, b.benefitCc) === 0;
  return true;
}

function buildPlanTypeCc(
  planTypeIdx: number | undefined,
  customCc?: Shc2InsuranceCardCodeableConcept,
): Shc2InsuranceCardCodeableConcept {
  if (planTypeIdx === undefined) {
    return customCc ?? { text: "Health Insurance" };
  }
  const spec = PLAN_TYPES[planTypeIdx]!;
  return {
    coding: [
      { system: CS_V3_ACT, code: spec.actCode, display: spec.actDisplay },
      { system: CS_PLAN_TYPE, code: spec.slug, display: spec.display },
    ],
    text: spec.display,
  };
}

function c4dicPrimaryBenefitCoding(
  benefit: number,
  network: NetworkTier,
): Shc2InsuranceCardCoding | undefined {
  switch (benefit) {
    case 0:
      return { system: CS_COPAY_TYPE, code: "gpvisit", display: "GP Office Visit" };
    case 1:
      return { system: CS_COPAY_TYPE, code: "spvisit", display: "Specialist Office Visit" };
    case 2:
      return { system: CS_COPAY_TYPE, code: "urgentcare", display: "Urgent Care" };
    case 3:
      return { system: CS_COPAY_TYPE, code: "emergency", display: "Emergency" };
    case 4:
      return { system: CS_COPAY_TYPE, code: "inpthosp", display: "Inpatient Hospital" };
    case 5:
      return { system: CS_USDF_DRUG_TIER, code: "generic", display: "Generic" };
    case 6:
      return { system: CS_USDF_DRUG_TIER, code: "preferred-brand", display: "Preferred Brand" };
    case 7:
      return { system: CS_USDF_DRUG_TIER, code: "specialty", display: "Specialty" };
    case 10:
      if (network === "in-network") {
        return { system: CS_C4DIC_COPAY_TYPE, code: "IndInDed", display: "Individual In Network Deductible" };
      }
      if (network === "out-of-network") {
        // C4DIC 1.1.0 CodeSystem defines display with literal spelling "Invidual".
        return {
          system: CS_C4DIC_COPAY_TYPE,
          code: "IndOutDed",
          display: "Invidual Out of Network Deductible",
        };
      }
      return { system: CS_COPAY_TYPE, code: "deductible", display: "Deductible" };
    case 11:
      if (network === "in-network") {
        return { system: CS_C4DIC_COPAY_TYPE, code: "FamInDed", display: "Family In Network Deductible" };
      }
      if (network === "out-of-network") {
        return { system: CS_C4DIC_COPAY_TYPE, code: "FamOutDed", display: "Family Out of Network Deductible" };
      }
      return { system: CS_COPAY_TYPE, code: "deductible", display: "Deductible" };
    case 12:
      if (network === "in-network") {
        return {
          system: CS_C4DIC_COPAY_TYPE,
          code: "IndInMax",
          display: "Individual In Network Out of Pocket Maximum",
        };
      }
      if (network === "out-of-network") {
        return {
          system: CS_C4DIC_COPAY_TYPE,
          code: "IndOutMax",
          display: "Individual Out of Network Out of Pocket Maximum",
        };
      }
      return { system: CS_COPAY_TYPE, code: "maxoutofpocket", display: "Maximum out of pocket" };
    case 13:
      if (network === "in-network") {
        return {
          system: CS_C4DIC_COPAY_TYPE,
          code: "FamInMax",
          display: "Family In Network Out of Pocket Maximum",
        };
      }
      if (network === "out-of-network") {
        return {
          system: CS_C4DIC_COPAY_TYPE,
          code: "FamOutMax",
          display: "Family Out of Network Out of Pocket Maximum",
        };
      }
      return { system: CS_COPAY_TYPE, code: "maxoutofpocket", display: "Maximum out of pocket" };
    default:
      return undefined;
  }
}

function buildBenefitTypeCc(
  e: NormalizedCostEntry,
  includeNetworkInText: boolean,
): Shc2InsuranceCardCodeableConcept {
  if (e.benefit === BENEFIT_CUSTOM) {
    return e.benefitCc!;
  }
  const spec = BENEFITS[e.benefit]!;
  const codings: Shc2InsuranceCardCoding[] = [];
  const primary = c4dicPrimaryBenefitCoding(e.benefit, e.network);
  if (primary) codings.push(primary);
  codings.push({ system: CS_BENEFIT_TYPE, code: spec.slug, display: spec.display });
  return {
    coding: codings,
    text: includeNetworkInText ? `${spec.display} (${NETWORK_DISPLAY[e.network]})` : spec.display,
  };
}

function classifyPlanType(raw: unknown): {
  planTypeIdx?: number;
  customCc?: Shc2InsuranceCardCodeableConcept;
  error?: string;
} {
  const cc = cleanCardCodeableConcept(raw);
  if (!cc) return { error: "Coverage.type is missing or empty" };
  const codings = cc.coding ?? [];

  for (const c of codings) {
    if (c.system === CS_PLAN_TYPE && c.code) {
      const spec = PLAN_TYPE_BY_SLUG.get(c.code);
      if (!spec) return { error: `Unknown shc2-insurance-plan-type code "${c.code}"` };
      // Verify no conflicting extra codings or mismatched text
      let compatible = true;
      for (const cj of codings) {
        if (cj.system === CS_PLAN_TYPE) {
          if (cj.code !== spec.slug) compatible = false;
        } else if (cj.system === CS_V3_ACT) {
          if (cj.code !== spec.actCode) compatible = false;
        } else {
          compatible = false;
        }
      }
      if (cc.text && cc.text !== spec.display) compatible = false;
      if (compatible) return { planTypeIdx: spec.idx };
      return { customCc: cc };
    }
  }

  if (codings.length === 1 && codings[0]!.system === CS_V3_ACT && codings[0]!.code) {
    const spec = PLAN_TYPE_BY_ACT.get(codings[0]!.code);
    if (spec && (!cc.text || cc.text === spec.display)) {
      return { planTypeIdx: spec.idx };
    }
  }

  return { customCc: cc };
}

function classifyBenefitCc(
  raw: unknown,
  strict = false,
): {
  benefit?: number;
  benefitCc?: Shc2InsuranceCardCodeableConcept;
  c4dicNet?: NetworkTier;
  isLimitLike?: boolean;
  error?: string;
} {
  const cc = cleanCardCodeableConcept(raw);
  if (!cc) return { error: "Benefit type CodeableConcept is missing or empty" };
  const codings = cc.coding ?? [];

  let shc2Benefit: number | undefined;
  let c4dicBenefit: number | undefined;
  let c4dicNet: NetworkTier | undefined;
  let customC4dicNet: NetworkTier | undefined;
  let customIsLimitLike = false;

  for (const c of codings) {
    if (c.system === CS_BENEFIT_TYPE && c.code) {
      const spec = BENEFIT_BY_SLUG.get(c.code);
      if (!spec) return { error: `Unsupported shc2-insurance-benefit-type code "${c.code}"` };
      if (shc2Benefit !== undefined) return { error: "Duplicate shc2-insurance-benefit-type coding" };
      shc2Benefit = spec.idx;
    } else if (
      (c.system === CS_C4DIC_COPAY_TYPE || (!strict && c.system === CS_C4DIC_COPAY_TYPE_THO)) &&
      c.code
    ) {
      const hit = C4DIC_EXTENDED_COPAY_MAP[c.code];
      if (hit) {
        c4dicBenefit = hit.benefit;
        c4dicNet = hit.network;
      } else {
        const meta = C4DIC_EXTENDED_CUSTOM_META[c.code];
        if (meta) {
          customC4dicNet = meta.network;
          customIsLimitLike = meta.isLimitLike;
        }
      }
    }
  }

  if (shc2Benefit !== undefined) {
    if (c4dicBenefit !== undefined && c4dicBenefit !== shc2Benefit) {
      return { error: "Mismatched C4DIC and SHC2 benefit codings" };
    }
    return { benefit: shc2Benefit, c4dicNet };
  }

  if (c4dicBenefit !== undefined) {
    return { benefit: c4dicBenefit, c4dicNet };
  }

  if (codings.length === 1) {
    const c0 = codings[0]!;
    if (c0.system === CS_COPAY_TYPE && c0.code) {
      const b = COPAY_TYPE_TO_BENEFIT[c0.code];
      if (b !== undefined) return { benefit: b };
    } else if (c0.system === CS_USDF_DRUG_TIER && c0.code) {
      const b = DRUG_TIER_TO_BENEFIT[c0.code];
      if (b !== undefined) return { benefit: b };
    }
  }

  // Normalize C4DIC 2.0-ballot THO URI to C4DIC 1.1.0 URI in non-strict mode so decoded bundles
  // validate cleanly against hl7.fhir.us.insurance-card#1.1.0.
  const normalizedCc: Shc2InsuranceCardCodeableConcept =
    !strict && cc.coding?.some((c) => c.system === CS_C4DIC_COPAY_TYPE_THO)
      ? {
          ...cc,
          coding: cc.coding.map((c) =>
            c.system === CS_C4DIC_COPAY_TYPE_THO ? { ...c, system: CS_C4DIC_COPAY_TYPE } : c,
          ),
        }
      : cc;

  return {
    benefit: BENEFIT_CUSTOM,
    benefitCc: normalizedCc,
    ...(customC4dicNet ? { c4dicNet: customC4dicNet } : {}),
    ...(customIsLimitLike ? { isLimitLike: true } : {}),
  };
}

function parseGeneralCostComment(comment: string): { network: NetworkTier; note?: string } | undefined {
  if (comment === "In Network") return { network: "in-network" };
  if (comment === "Out of Network") return { network: "out-of-network" };
  if (comment === "Other") return { network: "other" };
  if (comment.startsWith("In Network; ")) {
    const rest = comment.slice("In Network; ".length);
    return rest ? { network: "in-network", note: rest } : undefined;
  }
  if (comment.startsWith("Out of Network; ")) {
    const rest = comment.slice("Out of Network; ".length);
    return rest ? { network: "out-of-network", note: rest } : undefined;
  }
  if (comment.startsWith("Other; ")) {
    const rest = comment.slice("Other; ".length);
    return rest ? { network: "other", note: rest } : undefined;
  }
  return undefined;
}

function parseCostStringToStructured(
  rawStr: string,
  isPlanLimit: boolean,
): { kind: CostKind; value: number; note?: string } | undefined {
  const s = rawStr.trim();
  const semiIdx = s.indexOf("; ");
  const main = semiIdx >= 0 ? s.slice(0, semiIdx).trim() : s;
  const note = semiIdx >= 0 ? sanitizeText(s.slice(semiIdx + 2), { maxBytes: MAX_COST_NOTE_LEN, stripControlChars: true }) : undefined;

  if (main === "$0 (No charge)" || main.toLowerCase() === "no charge") {
    return { kind: "no-charge", value: 0, ...(note ? { note } : {}) };
  }

  const coinsMatch = main.match(/^(\d{1,3})%\s+coinsurance$/i);
  if (coinsMatch && !isPlanLimit) {
    const pct = Number(coinsMatch[1]);
    if (Number.isInteger(pct) && pct >= 0 && pct <= 100) {
      return { kind: "coinsurance", value: pct, ...(note ? { note } : {}) };
    }
  }

  const dedCoinsMatch = main.match(/^(\d{1,3})%\s+after\s+deductible$/i);
  if (dedCoinsMatch && !isPlanLimit) {
    const pct = Number(dedCoinsMatch[1]);
    if (Number.isInteger(pct) && pct >= 0 && pct <= 100) {
      return { kind: "deductible-then-coinsurance", value: pct, ...(note ? { note } : {}) };
    }
  }

  const copayMatch = main.match(/^\$(\d+(?:\.\d{1,2})?)\s+copay$/i);
  if (copayMatch && !isPlanLimit) {
    const cents = parseUsdCentsString(copayMatch[1]!, MAX_COPAY_CENTS);
    if (cents !== undefined) {
      return { kind: "copay", value: cents, ...(note ? { note } : {}) };
    }
  }

  const amtMatch = main.match(/^\$(\d+(?:\.\d{1,2})?)$/);
  if (amtMatch) {
    const cents = parseUsdCentsString(amtMatch[1]!, MAX_AMOUNT_CENTS);
    if (cents !== undefined) {
      return { kind: isPlanLimit ? "amount" : "copay", value: cents, ...(note ? { note } : {}) };
    }
  }

  return undefined;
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
    if (parts.length > 0) {
      return truncateUtf8(parts.join(" "), maxBytes).trim() || undefined;
    }
  }
  return undefined;
}

function formatAddressText(addr: FhirResource): { text?: string; structuredOnly?: boolean } {
  const existing = sanitizeText(addr.text, { maxBytes: MAX_ADDRESS_LEN, stripControlChars: true });
  if (existing) return { text: existing };
  const parts: string[] = [];
  if (Array.isArray(addr.line)) {
    for (const l of addr.line) {
      const s = sanitizeText(l, { stripControlChars: true });
      if (s) parts.push(s);
    }
  }
  const cityStateZip = [
    sanitizeText(addr.city, { stripControlChars: true }),
    sanitizeText(addr.state, { stripControlChars: true }),
    sanitizeText(addr.postalCode, { stripControlChars: true }),
  ]
    .filter(Boolean)
    .join(" ");
  if (cityStateZip) parts.push(cityStateZip);
  const country = sanitizeText(addr.country, { stripControlChars: true });
  if (country && country !== "US" && country !== "USA") parts.push(country);
  if (parts.length === 0) return {};
  return { text: truncateUtf8(parts.join(", "), MAX_ADDRESS_LEN).trim() || undefined, structuredOnly: true };
}

function auditTreeForForbiddenConstructs(
  obj: unknown,
  resourceType: string,
  entryIndex: number | undefined,
  pathPrefix: string,
  allowedExtensionUrls: ReadonlySet<string>,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i++) {
      auditTreeForForbiddenConstructs(
        obj[i],
        resourceType,
        entryIndex,
        `${pathPrefix}[${i}]`,
        allowedExtensionUrls,
        clinicalUnmapped,
      );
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
        reason: `Primitive extension ${p} is forbidden in closed SHC2 Insurance Card profile`,
      });
    } else if (k === "modifierExtension") {
      clinicalUnmapped.push({
        ...(entryIndex !== undefined ? { entryIndex } : {}),
        resourceType,
        path: p,
        reason: `modifierExtension at ${p} is forbidden in closed SHC2 Insurance Card profile`,
      });
    } else if (k === "contained" && Array.isArray(v) && v.length > 0) {
      clinicalUnmapped.push({
        ...(entryIndex !== undefined ? { entryIndex } : {}),
        resourceType,
        path: p,
        reason: `Contained resources at ${p} are forbidden in closed SHC2 Insurance Card profile`,
      });
    } else if (k === "extension" && Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) {
        const ext = v[i];
        const url = isRecord(ext) && typeof ext.url === "string" ? ext.url : "(missing)";
        if (!allowedExtensionUrls.has(url)) {
          clinicalUnmapped.push({
            ...(entryIndex !== undefined ? { entryIndex } : {}),
            resourceType,
            path: `${p}[${i}]`,
            reason: `Unauthorized extension "${url}" in closed SHC2 Insurance Card profile`,
          });
        }
      }
    } else {
      auditTreeForForbiddenConstructs(v, resourceType, entryIndex, p, allowedExtensionUrls, clinicalUnmapped);
    }
  }
}

interface PatientScopeForCard {
  ok: true;
  beneficiaryPatient?: IndexedBundleEntry;
  subscriberPatient?: IndexedBundleEntry;
}

/**
 * Resolves single-beneficiary scope for insurance-card Bundles.
 * Allows a second `Patient` resource ONLY in non-strict mode when it is exclusively
 * referenced as `Coverage.subscriber` (standard C4DIC pattern for dependent cards) and has
 * no other clinical resources referencing it.
 */
function resolveInsurancePatientScope(
  refMap: BundleRefMap,
  primaryCov: IndexedBundleEntry | undefined,
  strict: boolean,
): PatientScopeForCard | { ok: false; reason: string } {
  const patients = refMap.entries.filter((e) => e.resourceType === "Patient");
  if (patients.length === 0) {
    const scope = validateSinglePatientScope(refMap);
    if (!scope.ok) return scope;
    return { ok: true };
  }
  if (patients.length === 1) {
    const scope = validateSinglePatientScope(refMap, patients[0]);
    if (!scope.ok) return scope;
    return { ok: true, beneficiaryPatient: patients[0] };
  }
  if (strict || patients.length > 2 || !primaryCov) {
    return {
      ok: false,
      reason: `Multi-patient Bundle (found ${patients.length} Patient resources); insurance-card only supports a single beneficiary`,
    };
  }
  // Check C4DIC 2-Patient pattern: one Patient is Coverage.beneficiary, the other is exclusively Coverage.subscriber.
  const benResolved = refMap.resolve(primaryCov.resource.beneficiary, primaryCov.resource);
  const subResolved = refMap.resolve(primaryCov.resource.subscriber, primaryCov.resource);
  if (
    !benResolved ||
    benResolved.resourceType !== "Patient" ||
    !subResolved ||
    subResolved.resourceType !== "Patient" ||
    benResolved.entryIndex === subResolved.entryIndex
  ) {
    return {
      ok: false,
      reason: `Multi-patient Bundle (found ${patients.length} Patient resources not cleanly partitioned into Coverage.beneficiary and Coverage.subscriber)`,
    };
  }
  // Ensure no clinical resource references the subscriber Patient
  for (const e of refMap.entries) {
    if (!CLINICAL_SUBJECT_RESOURCE_TYPES.has(e.resourceType)) continue;
    const ref = e.resource.subject ?? e.resource.patient;
    const target = refMap.resolve(ref, e.resource);
    if (target && target.entryIndex === subResolved.entryIndex) {
      return {
        ok: false,
        reason: `Multi-patient Bundle: ${e.resourceType}[${e.entryIndex}] references subscriber Patient as clinical subject`,
      };
    }
  }
  return {
    ok: true,
    beneficiaryPatient: benResolved,
    subscriberPatient: subResolved,
  };
}

function selectPrimaryCoverage(refMap: BundleRefMap): IndexedBundleEntry | undefined {
  const coverages = refMap.entries.filter((e) => e.resourceType === "Coverage");
  if (coverages.length === 0) return undefined;
  const rank = (status: unknown): number => {
    if (status === "active") return 3;
    if (status === "draft") return 2;
    if (status === "cancelled") return 1;
    return 0;
  };
  const valid = coverages.filter((c) => VALID_STATUSES.has(c.resource.status as CoverageStatus));
  if (valid.length === 0) return undefined;
  valid.sort((a, b) => rank(b.resource.status) - rank(a.resource.status));
  return valid[0];
}

/**
 * Returns `0` if `bundle` is not a single-beneficiary health insurance card / C4DIC Bundle,
 * or `1..100` match confidence. Never relies solely on `meta.profile`.
 */
export function canProject(bundle: unknown): number {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry) || bundle.entry.length === 0) {
    return 0;
  }
  const refMap = buildBundleRefMap(bundle);
  const cov = selectPrimaryCoverage(refMap);
  if (!cov) return 0;

  const isClosed = declaresClosedInsuranceProfile(bundle);
  const patScope = resolveInsurancePatientScope(refMap, cov, isClosed);
  if (!patScope.ok) return 0;
  if (!patScope.beneficiaryPatient) return 0;

  // Verify minimal required member name + birthDate exist
  const pat = patScope.beneficiaryPatient.resource;
  const hn = extractHumanName(pat.name, { maxNameBytes: MAX_NAME_LEN, maxGiven: MAX_GIVEN, stripControlChars: true });
  if (!hn.family || !hn.given || hn.given.length === 0) return 0;
  if (!extractIsoDate(pat.birthDate, 1900, 2155)) return 0;

  // Verify payer (bundled Organization or payor[0].display)
  const payorRef = Array.isArray(cov.resource.payor) ? cov.resource.payor[0] : undefined;
  const orgResolved = refMap.resolve(payorRef, cov.resource);
  const hasOrg =
    (orgResolved && orgResolved.resourceType === "Organization") ||
    refMap.entries.some((e) => e.resourceType === "Organization") ||
    (isRecord(payorRef) && typeof payorRef.display === "string" && payorRef.display.trim().length > 0);
  if (!hasOrg) return 0;

  // Verify Coverage has period.start
  if (!isRecord(cov.resource.period) || !extractIsoDate(cov.resource.period.start, 1900, 2155)) {
    return 0;
  }

  let hasIpsComp = false;
  let hasC4dicCue = false;
  let hasInsurancePlan = false;
  let otherClinical = 0;

  for (const e of refMap.entries) {
    if (e.resourceType === "Composition" && hasCoding(e.resource.type, ["60591-5"])) {
      hasIpsComp = true;
    } else if (e.resourceType === "InsurancePlan") {
      hasInsurancePlan = true;
    } else if (
      e.resourceType === "Coverage" ||
      e.resourceType === "Patient" ||
      e.resourceType === "Organization" ||
      e.resourceType === "RelatedPerson" ||
      e.resourceType === "Practitioner"
    ) {
      if (
        hasProfile(e.resource, C4DIC_COV_PROFILE) ||
        hasProfile(e.resource, C4DIC_PATIENT_PROFILE) ||
        hasProfile(e.resource, C4DIC_ORG_PROFILE)
      ) {
        hasC4dicCue = true;
      }
    } else {
      otherClinical++;
    }
  }

  if (
    Array.isArray(cov.resource.class) && cov.resource.class.length > 0 ||
    Array.isArray(cov.resource.costToBeneficiary) && cov.resource.costToBeneficiary.length > 0
  ) {
    hasC4dicCue = true;
  }

  if (hasIpsComp) return 15;
  if (isClosed && otherClinical === 0) return 100;
  if ((hasC4dicCue || hasInsurancePlan) && otherClinical === 0) return 95;
  if (otherClinical === 0) return 90;
  return 70;
}

function auditStrictClosedInsuranceBundle(
  bundle: FhirResource,
  refMap: BundleRefMap,
  clinicalUnmapped: FromBundleUnmappedItem[],
): void {
  const allowedExts = new Set([EXT_C4DIC_ADDL_CARD_INFO, EXT_C4DIC_COST_STRING]);
  auditTreeForForbiddenConstructs(bundle, "Bundle", undefined, "", allowedExts, clinicalUnmapped);

  if (bundle.type !== "collection") {
    clinicalUnmapped.push({
      resourceType: "Bundle",
      path: "type",
      reason: `Bundle.type is "${String(bundle.type ?? "missing")}" (expected "collection" in closed SHC2 Insurance Card profile)`,
    });
  }

  const allowedBundleKeys = new Set(["resourceType", "id", "meta", "identifier", "type", "timestamp", "entry"]);
  for (const k of Object.keys(bundle)) {
    if (!allowedBundleKeys.has(k)) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: k,
        reason: `Unsupported Bundle.${k} field in closed SHC2 Insurance Card profile`,
      });
    }
  }
  if (isRecord(bundle.meta)) {
    for (const mk of Object.keys(bundle.meta)) {
      if (mk !== "profile") {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: `meta.${mk}`,
          reason: `Unsupported Bundle.meta.${mk} field in closed SHC2 Insurance Card profile`,
        });
      }
    }
    if (
      !Array.isArray(bundle.meta.profile) ||
      bundle.meta.profile.length !== 1 ||
      bundle.meta.profile[0] !== SHC2_INSURANCE_CARD_BUNDLE_PROFILE
    ) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: "meta.profile",
        reason: "Bundle.meta.profile must contain only shc2-insurance-card-bundle",
      });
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
          reason: `Unsupported Bundle.entry.${ek} field in closed SHC2 Insurance Card profile`,
        });
      }
    }
    const fu = typeof ent.fullUrl === "string" ? ent.fullUrl.trim() : "";
    if (!fu) {
      clinicalUnmapped.push({
        entryIndex: i,
        resourceType: "Bundle",
        path: `entry[${i}].fullUrl`,
        reason: "Bundle.entry.fullUrl is required in closed SHC2 Insurance Card profile",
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

  // Verify C4DIC meta.lastUpdated presence & uniformity across Patient, Organization, Coverage
  const c4dicExpected: Record<string, { shc2: string; c4dic: string }> = {
    Patient: { shc2: SHC2_PATIENT_PROFILE, c4dic: C4DIC_PATIENT_PROFILE },
    Organization: { shc2: SHC2_ORG_PROFILE, c4dic: C4DIC_ORG_PROFILE },
    Coverage: { shc2: SHC2_COV_PROFILE, c4dic: C4DIC_COV_PROFILE },
  };
  const baseExpected: Record<string, string> = {
    RelatedPerson: SHC2_SUBSCRIBER_PROFILE,
    Practitioner: SHC2_PCP_PROFILE,
    InsurancePlan: SHC2_PLAN_PROFILE,
  };

  let firstLastUpdated: string | undefined;
  for (const e of refMap.entries) {
    const c4 = c4dicExpected[e.resourceType];
    if (c4) {
      const meta = e.resource.meta;
      if (!isRecord(meta)) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "meta",
          reason: `${e.resourceType}.meta is required in closed SHC2 Insurance Card profile`,
        });
        continue;
      }
      for (const mk of Object.keys(meta)) {
        if (mk !== "lastUpdated" && mk !== "profile") {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: `meta.${mk}`,
            reason: `Unsupported ${e.resourceType}.meta.${mk} in closed SHC2 Insurance Card profile`,
          });
        }
      }
      if (!isValidFhirInstant(meta.lastUpdated)) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "meta.lastUpdated",
          reason: `${e.resourceType}.meta.lastUpdated must be a valid FHIR instant`,
        });
      } else if (firstLastUpdated === undefined) {
        firstLastUpdated = meta.lastUpdated;
      } else if (meta.lastUpdated !== firstLastUpdated) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "meta.lastUpdated",
          reason: `${e.resourceType}.meta.lastUpdated ("${meta.lastUpdated}") does not match "${firstLastUpdated}"`,
        });
      }
      const profs = Array.isArray(meta.profile) ? meta.profile : [];
      if (!profs.includes(c4.c4dic) || profs.some((p) => p !== c4.c4dic && p !== c4.shc2)) {
        clinicalUnmapped.push({
          entryIndex: e.entryIndex,
          resourceType: e.resourceType,
          path: "meta.profile",
          reason: `${e.resourceType}.meta.profile must contain ${c4.c4dic} (and optionally ${c4.shc2})`,
        });
      }
    } else if (baseExpected[e.resourceType]) {
      const meta = e.resource.meta;
      if (isRecord(meta)) {
        for (const mk of Object.keys(meta)) {
          if (mk !== "profile") {
            clinicalUnmapped.push({
              entryIndex: e.entryIndex,
              resourceType: e.resourceType,
              path: `meta.${mk}`,
              reason: `Unsupported ${e.resourceType}.meta.${mk} in closed SHC2 Insurance Card profile`,
            });
          }
        }
        const profs = Array.isArray(meta.profile) ? meta.profile : [];
        if (profs.length !== 1 || profs[0] !== baseExpected[e.resourceType]) {
          clinicalUnmapped.push({
            entryIndex: e.entryIndex,
            resourceType: e.resourceType,
            path: "meta.profile",
            reason: `${e.resourceType}.meta.profile must contain only ${baseExpected[e.resourceType]}`,
          });
        }
      }
    }
  }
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
        reason: `Field ${resourceType}.${p} is not supported by insurance-card compact model`,
      });
    }
  }
}

/**
 * Projects a FHIR R4 CARIN Digital Insurance Card (`hl7.fhir.us.insurance-card#1.1.0`) or closed
 * `shc2-insurance-card-bundle` Bundle into `Shc2InsuranceCardContents` accepted directly by
 * the closed insurance-card profiles.
 */
export function fromBundle(
  bundle: unknown,
  opts?: InsuranceCardFromBundleOptions,
): FromBundleResult<Shc2InsuranceCardContents> {
  if (!isFhirBundle(bundle) || !Array.isArray(bundle.entry)) {
    throw new Error("Input must be a FHIR R4 Bundle with an entry array");
  }

  // Fail-closed safety gate: refuse any unrepresented modifierExtension or safety-critical extension.
  checkSafetyExtensions(bundle, {
    codecName: "insurance-card",
    supportedExtensionUrls: [EXT_C4DIC_ADDL_CARD_INFO, EXT_C4DIC_COST_STRING],
  });

  const strict = opts?.strict === true || declaresClosedInsuranceProfile(bundle);
  const clinicalUnmapped: FromBundleUnmappedItem[] = [];
  const structuralIgnored: FromBundleIgnoredItem[] = [];
  const refMap = buildBundleRefMap(bundle);
  const sourceEntries = refMap.entries.length;

  // Record Bundle-level structural metadata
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

  // Optional Bundle.identifier
  let bundleIdentifier: Shc2InsuranceCardIdentifier | undefined;
  if (bundle.identifier !== undefined) {
    if (isRecord(bundle.identifier)) {
      const val = sanitizeText(bundle.identifier.value, { maxBytes: MAX_IDENT_VALUE_LEN, stripControlChars: true });
      const sys = sanitizeText(bundle.identifier.system, { maxBytes: MAX_IDENT_SYSTEM_LEN, stripControlChars: true });
      if (val) {
        bundleIdentifier = { ...(sys ? { system: sys } : {}), value: val };
      } else {
        clinicalUnmapped.push({
          resourceType: "Bundle",
          path: "identifier",
          reason: "Bundle.identifier missing valid value",
        });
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
    } else {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: "identifier",
        reason: "Bundle.identifier is not an object",
      });
    }
  }

  // Optional Bundle.timestamp
  let bundleTimestamp: string | undefined;
  if (bundle.timestamp !== undefined) {
    if (isValidFhirInstant(bundle.timestamp)) {
      bundleTimestamp = bundle.timestamp;
    } else {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        path: "timestamp",
        reason: `Bundle.timestamp "${String(bundle.timestamp)}" is not a valid FHIR instant (<= 48 bytes)`,
      });
    }
  }

  // Extra Bundle keys in non-strict mode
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

  // Locate primary Coverage
  const coverages = refMap.entries.filter((e) => e.resourceType === "Coverage");
  if (coverages.length === 0) {
    throw new Error("Bundle does not contain a Coverage resource");
  }
  const primaryCov = selectPrimaryCoverage(refMap);
  if (!primaryCov) {
    const statuses = coverages.map((c) => String(c.resource.status ?? "missing")).join(", ");
    if (strict) {
      clinicalUnmapped.push({
        entryIndex: coverages[0]!.entryIndex,
        resourceType: "Coverage",
        path: "status",
        reason: `Coverage.status (${statuses}) is not allowed (must be active, cancelled, or draft; entered-in-error forbidden)`,
      });
      throw new FromBundleStrictError(
        `Strict SHC2 Insurance Card projection refused: invalid Coverage.status (${statuses})`,
        clinicalUnmapped,
        sourceEntries,
        0,
      );
    }
    throw new Error(`No valid Coverage resource found (statuses: ${statuses})`);
  }

  // Validate single-beneficiary scope
  const patScope = resolveInsurancePatientScope(refMap, primaryCov, strict);
  if (!patScope.ok) {
    if (strict) {
      clinicalUnmapped.push({
        resourceType: "Bundle",
        reason: patScope.reason,
      });
      throw new FromBundleStrictError(
        `Strict SHC2 Insurance Card projection refused: ${patScope.reason}`,
        clinicalUnmapped,
        sourceEntries,
        0,
      );
    }
    throw new Error(patScope.reason);
  }

  const patEntry = patScope.beneficiaryPatient;
  if (!patEntry) {
    throw new Error("Bundle does not contain a beneficiary Patient resource");
  }

  const mappedEntries = new Set<number>();

  // Record any secondary Coverage resources as unmapped
  for (const cov of coverages) {
    if (cov.entryIndex !== primaryCov.entryIndex) {
      clinicalUnmapped.push({
        entryIndex: cov.entryIndex,
        resourceType: "Coverage",
        reason: "Additional Coverage resource not supported (insurance-card encodes 1 Coverage per card)",
        summary: summarizeResource(cov.resource),
      });
    }
  }

  // ── 1. Extract Patient ──
  const patRes = patEntry.resource;
  mappedEntries.add(patEntry.entryIndex);
  checkResourceNarrative(patRes, patEntry.entryIndex, clinicalUnmapped, structuralIgnored);
  recordStructuralMeta(patRes, patEntry.entryIndex, structuralIgnored);
  checkPatientSafetyFields(patRes, patEntry.entryIndex, "insurance-card", clinicalUnmapped);
  if (typeof patRes.id === "string") {
    structuralIgnored.push({ entryIndex: patEntry.entryIndex, resourceType: "Patient", path: "id", reason: "Patient.id ignored" });
  }
  checkExtraKeys(
    patRes,
    new Set(["resourceType", "id", "meta", "text", "identifier", "name", "gender", "birthDate", "generalPractitioner"]),
    "Patient",
    patEntry.entryIndex,
    "",
    clinicalUnmapped,
    structuralIgnored,
    strict,
    new Set(["language", "active"]),
  );

  // Patient.name
  const patName = extractHumanName(patRes.name, {
    maxNameBytes: MAX_NAME_LEN,
    maxGiven: MAX_GIVEN,
    stripControlChars: true,
  });
  if (!patName.family || !patName.given || patName.given.length === 0) {
    throw new Error("Patient.name requires both family and at least one given name");
  }
  if (Array.isArray(patRes.name)) {
    if (patRes.name.length > 1) {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "name",
        reason: `Patient has ${patRes.name.length} names; insurance-card carries only 1 structured name`,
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
      if (Array.isArray(n0.given) && n0.given.length > MAX_GIVEN) {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: "name[0].given",
          reason: `Patient has ${n0.given.length} given names; truncated to ${MAX_GIVEN}`,
        });
      }
    }
  }

  // Patient.birthDate & gender
  const birthDate = extractIsoDate(patRes.birthDate, 1900, 2155);
  if (!birthDate) {
    throw new Error("Patient.birthDate is required (YYYY-MM-DD in 1900..=2155)");
  }
  let gender: AdministrativeGender | undefined;
  if (patRes.gender !== undefined) {
    if (typeof patRes.gender === "string" && VALID_GENDERS.has(patRes.gender as AdministrativeGender)) {
      gender = patRes.gender as AdministrativeGender;
    } else {
      clinicalUnmapped.push({
        entryIndex: patEntry.entryIndex,
        resourceType: "Patient",
        path: "gender",
        reason: `Unsupported Patient.gender "${String(patRes.gender)}"`,
      });
    }
  }

  // ── 2. Extract Organization (Payer) ──
  const covRes = primaryCov.resource;
  const payorArr = Array.isArray(covRes.payor) ? covRes.payor : [];
  if (payorArr.length > 1) {
    clinicalUnmapped.push({
      entryIndex: primaryCov.entryIndex,
      resourceType: "Coverage",
      path: "payor",
      reason: `Coverage.payor has ${payorArr.length} entries; insurance-card carries only 1 payer`,
    });
  }
  const orgEntries = refMap.entries.filter((e) => e.resourceType === "Organization");
  const resolvedPayor = payorArr[0] ? refMap.resolve(payorArr[0], covRes) : undefined;
  const orgEntry =
    resolvedPayor && resolvedPayor.resourceType === "Organization"
      ? resolvedPayor
      : !strict && orgEntries.length === 1
        ? orgEntries[0]
        : undefined;

  for (const oe of orgEntries) {
    if (!orgEntry || oe.entryIndex !== orgEntry.entryIndex) {
      clinicalUnmapped.push({
        entryIndex: oe.entryIndex,
        resourceType: "Organization",
        reason: "Additional Organization not referenced as primary Coverage.payor",
        summary: summarizeResource(oe.resource),
      });
    }
  }

  let payerName: string | undefined;
  let payerId: string | undefined;
  const contacts: {
    memberPhone?: string;
    payerWebsite?: string;
    providerPhone?: string;
    pharmaPhone?: string;
    behavioralPhone?: string;
    nursePhone?: string;
    claimsAddress?: string;
  } = {};

  if (orgEntry) {
    mappedEntries.add(orgEntry.entryIndex);
    const orgRes = orgEntry.resource;
    checkResourceNarrative(orgRes, orgEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(orgRes, orgEntry.entryIndex, structuralIgnored);
    if (typeof orgRes.id === "string") {
      structuralIgnored.push({ entryIndex: orgEntry.entryIndex, resourceType: "Organization", path: "id", reason: "Organization.id ignored" });
    }
    checkExtraKeys(
      orgRes,
      new Set(["resourceType", "id", "meta", "text", "identifier", "active", "type", "name", "contact"]),
      "Organization",
      orgEntry.entryIndex,
      "",
      clinicalUnmapped,
      structuralIgnored,
      strict,
      new Set(["language"]),
    );

    if (orgRes.active === false) {
      clinicalUnmapped.push({
        entryIndex: orgEntry.entryIndex,
        resourceType: "Organization",
        path: "active",
        reason: "Organization.active is false (insurance-card hardcodes active: true)",
      });
    }

    const rawOrgName = typeof orgRes.name === "string" ? orgRes.name : undefined;
    payerName = sanitizeText(rawOrgName, { maxBytes: MAX_PAYER_NAME_LEN, stripControlChars: true });
    if (rawOrgName && payerName && utf8ByteLength(rawOrgName.trim()) > MAX_PAYER_NAME_LEN) {
      clinicalUnmapped.push({
        entryIndex: orgEntry.entryIndex,
        resourceType: "Organization",
        path: "name",
        reason: `Organization.name truncated to ${MAX_PAYER_NAME_LEN} bytes`,
        summary: rawOrgName.trim(),
      });
    }

    // Organization.type check in strict mode
    if (strict) {
      const ot = Array.isArray(orgRes.type) ? orgRes.type : [];
      if (ot.length !== 1 || !hasCoding(ot[0], ["pay"], CS_ORG_TYPE)) {
        clinicalUnmapped.push({
          entryIndex: orgEntry.entryIndex,
          resourceType: "Organization",
          path: "type",
          reason: "Organization.type must be organization-type#pay in closed SHC2 Insurance Card profile",
        });
      }
    }

    // Organization.identifier (C4DICIdentifierType#payerid)
    if (Array.isArray(orgRes.identifier)) {
      for (let i = 0; i < orgRes.identifier.length; i++) {
        const oid = orgRes.identifier[i];
        if (!isRecord(oid)) continue;
        const isPayerId = hasCoding(oid.type, ["payerid"], CS_C4DIC_ID_TYPE);
        if (isPayerId && !payerId) {
          const val = sanitizeText(oid.value, { maxBytes: MAX_PAYER_ID_LEN, stripControlChars: true });
          if (val) {
            payerId = val;
            checkExtraKeys(
              oid,
              new Set(["type", "value"]),
              "Organization",
              orgEntry.entryIndex,
              `identifier[${i}]`,
              clinicalUnmapped,
              structuralIgnored,
              strict,
            );
          } else {
            clinicalUnmapped.push({
              entryIndex: orgEntry.entryIndex,
              resourceType: "Organization",
              path: `identifier[${i}].value`,
              reason: "Organization payerid identifier missing valid value",
            });
          }
        } else {
          clinicalUnmapped.push({
            entryIndex: orgEntry.entryIndex,
            resourceType: "Organization",
            path: `identifier[${i}]`,
            reason: `Organization identifier not representable (only single C4DICIdentifierType#payerid supported)`,
            summary: `${codeableConceptLabel(oid.type) ?? "id"}: ${String(oid.value ?? "")}`,
          });
        }
      }
    }

    // Organization.contact[]
    if (Array.isArray(orgRes.contact)) {
      for (let ci = 0; ci < orgRes.contact.length; ci++) {
        const ct = orgRes.contact[ci];
        if (!isRecord(ct)) continue;
        checkExtraKeys(
          ct,
          new Set(["purpose", "telecom", "address"]),
          "Organization",
          orgEntry.entryIndex,
          `contact[${ci}]`,
          clinicalUnmapped,
          structuralIgnored,
          strict,
        );
        const purpose = ct.purpose;
        const isPatinf = hasCoding(purpose, ["PATINF"], CS_CONTACT_ENTITY);
        const isPayor = hasCoding(purpose, ["PAYOR"], CS_CONTACT_ENTITY);
        const isProvider = hasCoding(purpose, ["provider"], CS_C4DIC_CONTACT_TYPE);
        const isPharma = hasCoding(purpose, ["pharma"], CS_C4DIC_CONTACT_TYPE);
        const isVirtual = hasCoding(purpose, ["virtual"], CS_C4DIC_CONTACT_TYPE);
        const isBehavioral = hasCoding(purpose, ["behavioral-health"], CS_CONTACT_PURPOSE);

        if (isPatinf) {
          if (ct.address !== undefined) {
            clinicalUnmapped.push({
              entryIndex: orgEntry.entryIndex,
              resourceType: "Organization",
              path: `contact[${ci}].address`,
              reason: "PATINF contact address not supported by insurance-card compact model",
            });
          }
          const tarr = Array.isArray(ct.telecom) ? ct.telecom : [];
          for (let ti = 0; ti < tarr.length; ti++) {
            const t = tarr[ti];
            if (!isRecord(t)) continue;
            checkExtraKeys(
              t,
              new Set(["system", "value", "use"]),
              "Organization",
              orgEntry.entryIndex,
              `contact[${ci}].telecom[${ti}]`,
              clinicalUnmapped,
              structuralIgnored,
              strict,
            );
            if (strict && t.use !== undefined && t.use !== "work") {
              clinicalUnmapped.push({
                entryIndex: orgEntry.entryIndex,
                resourceType: "Organization",
                path: `contact[${ci}].telecom[${ti}].use`,
                reason: `ContactPoint.use "${String(t.use)}" must be "work" in closed profile`,
              });
            }
            if (t.system === "phone" && !contacts.memberPhone) {
              const v = sanitizeText(t.value, { maxBytes: MAX_PHONE_LEN, stripControlChars: true });
              if (v) contacts.memberPhone = v;
            } else if (t.system === "url" && !contacts.payerWebsite) {
              const v = sanitizeText(t.value, { maxBytes: MAX_WEBSITE_LEN, stripControlChars: true });
              if (v) contacts.payerWebsite = v;
            } else {
              clinicalUnmapped.push({
                entryIndex: orgEntry.entryIndex,
                resourceType: "Organization",
                path: `contact[${ci}].telecom[${ti}]`,
                reason: `Additional or unsupported PATINF telecom (${String(t.system ?? "unknown")})`,
                summary: String(t.value ?? ""),
              });
            }
          }
        } else if (isPayor) {
          if (ct.telecom !== undefined) {
            clinicalUnmapped.push({
              entryIndex: orgEntry.entryIndex,
              resourceType: "Organization",
              path: `contact[${ci}].telecom`,
              reason: "PAYOR contact telecom not supported (only claims postal address)",
            });
          }
          if (isRecord(ct.address) && !contacts.claimsAddress) {
            const formatted = formatAddressText(ct.address);
            if (formatted.text) {
              contacts.claimsAddress = formatted.text;
              checkExtraKeys(
                ct.address,
                new Set(["use", "type", "text"]),
                "Organization",
                orgEntry.entryIndex,
                `contact[${ci}].address`,
                clinicalUnmapped,
                structuralIgnored,
                strict,
                new Set(["line", "city", "state", "postalCode", "country"]),
              );
            } else {
              clinicalUnmapped.push({
                entryIndex: orgEntry.entryIndex,
                resourceType: "Organization",
                path: `contact[${ci}].address`,
                reason: "PAYOR contact address has no text",
              });
            }
          } else if (ct.address !== undefined) {
            clinicalUnmapped.push({
              entryIndex: orgEntry.entryIndex,
              resourceType: "Organization",
              path: `contact[${ci}].address`,
              reason: "Duplicate PAYOR claims address",
            });
          }
        } else if (isProvider || isPharma || isVirtual || isBehavioral) {
          if (ct.address !== undefined) {
            clinicalUnmapped.push({
              entryIndex: orgEntry.entryIndex,
              resourceType: "Organization",
              path: `contact[${ci}].address`,
              reason: `Address on ${codeableConceptLabel(purpose) ?? "phone"} contact not supported`,
            });
          }
          const tarr = Array.isArray(ct.telecom) ? ct.telecom : [];
          let assigned = false;
          for (let ti = 0; ti < tarr.length; ti++) {
            const t = tarr[ti];
            if (!isRecord(t)) continue;
            checkExtraKeys(
              t,
              new Set(["system", "value", "use"]),
              "Organization",
              orgEntry.entryIndex,
              `contact[${ci}].telecom[${ti}]`,
              clinicalUnmapped,
              structuralIgnored,
              strict,
            );
            const v = t.system === "phone" ? sanitizeText(t.value, { maxBytes: MAX_PHONE_LEN, stripControlChars: true }) : undefined;
            if (v && !assigned) {
              if (isProvider && !contacts.providerPhone) {
                contacts.providerPhone = v;
                assigned = true;
                continue;
              }
              if (isPharma && !contacts.pharmaPhone) {
                contacts.pharmaPhone = v;
                assigned = true;
                continue;
              }
              if (isVirtual && !contacts.nursePhone) {
                contacts.nursePhone = v;
                assigned = true;
                continue;
              }
              if (isBehavioral && !contacts.behavioralPhone) {
                contacts.behavioralPhone = v;
                assigned = true;
                continue;
              }
            }
            clinicalUnmapped.push({
              entryIndex: orgEntry.entryIndex,
              resourceType: "Organization",
              path: `contact[${ci}].telecom[${ti}]`,
              reason: `Contact telecom (${String(t.system ?? "unknown")}) for purpose "${codeableConceptLabel(purpose) ?? "unknown"}" not supported (only single phone allowed)`,
              summary: String(t.value ?? ""),
            });
          }
        } else {
          const firstTel = Array.isArray(ct.telecom) ? ct.telecom[0] : undefined;
          clinicalUnmapped.push({
            entryIndex: orgEntry.entryIndex,
            resourceType: "Organization",
            path: `contact[${ci}]`,
            reason: `Organization.contact purpose "${codeableConceptLabel(purpose) ?? "unknown"}" not supported by insurance-card`,
            summary: isRecord(firstTel) ? String(firstTel.value ?? "") : undefined,
          });
        }
      }
    }
  } else if (!strict && isRecord(payorArr[0]) && typeof payorArr[0].display === "string") {
    payerName = sanitizeText(payorArr[0].display, { maxBytes: MAX_PAYER_NAME_LEN, stripControlChars: true });
  }

  if (!payerName) {
    if (strict) {
      clinicalUnmapped.push({
        entryIndex: primaryCov.entryIndex,
        resourceType: "Coverage",
        path: "payor[0]",
        reason: "Coverage.payor[0] does not resolve to a bundled payer Organization with a valid name",
      });
      throw new FromBundleStrictError(
        "Strict SHC2 Insurance Card projection refused: Coverage.payor[0] does not resolve to a bundled payer Organization",
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
    throw new Error("Payer Organization.name is required");
  }

  // ── 3. Optional Subscriber (RelatedPerson or non-self Patient or Coverage.subscriber.display) ──
  let subscriberName: string | undefined;
  const subRef = covRes.subscriber;
  const subResolved = subRef ? refMap.resolve(subRef, covRes) : undefined;
  const relatedEntries = refMap.entries.filter((e) => e.resourceType === "RelatedPerson");
  let usedRelatedIdx: number | undefined;

  if (subResolved && subResolved.resourceType === "RelatedPerson") {
    usedRelatedIdx = subResolved.entryIndex;
    mappedEntries.add(subResolved.entryIndex);
    const sr = subResolved.resource;
    checkResourceNarrative(sr, subResolved.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(sr, subResolved.entryIndex, structuralIgnored);
    if (typeof sr.id === "string") {
      structuralIgnored.push({ entryIndex: subResolved.entryIndex, resourceType: "RelatedPerson", path: "id", reason: "RelatedPerson.id ignored" });
    }
    checkExtraKeys(
      sr,
      new Set(["resourceType", "id", "meta", "text", "patient", "name"]),
      "RelatedPerson",
      subResolved.entryIndex,
      "",
      clinicalUnmapped,
      structuralIgnored,
      strict,
      new Set(["language"]),
    );
    subscriberName = formatPersonNameText(sr.name, MAX_SUBSCRIBER_NAME_LEN);
    if (!subscriberName) {
      clinicalUnmapped.push({
        entryIndex: subResolved.entryIndex,
        resourceType: "RelatedPerson",
        path: "name",
        reason: "RelatedPerson.name could not be extracted",
      });
    }
    if (strict) {
      const rpPat = refMap.resolve(sr.patient, sr);
      if (!rpPat || rpPat.entryIndex !== patEntry.entryIndex) {
        clinicalUnmapped.push({
          entryIndex: subResolved.entryIndex,
          resourceType: "RelatedPerson",
          path: "patient",
          reason: "RelatedPerson.patient must reference the beneficiary Patient",
        });
      }
      if (!Array.isArray(sr.name) || sr.name.length !== 1 || !isRecord(sr.name[0]) || Object.keys(sr.name[0]).some((k) => k !== "text")) {
        clinicalUnmapped.push({
          entryIndex: subResolved.entryIndex,
          resourceType: "RelatedPerson",
          path: "name",
          reason: "RelatedPerson.name must be a single text-only HumanName in closed profile",
        });
      }
    }
  } else if (!strict && patScope.subscriberPatient) {
    // Upstream C4DIC 2-Patient pattern (subscriber is a separate Patient resource)
    const sp = patScope.subscriberPatient;
    mappedEntries.add(sp.entryIndex);
    checkResourceNarrative(sp.resource, sp.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(sp.resource, sp.entryIndex, structuralIgnored);
    subscriberName = formatPersonNameText(sp.resource.name, MAX_SUBSCRIBER_NAME_LEN);
    // Honestly report all non-name subscriber Patient fields that RelatedPerson cannot carry
    for (const k of Object.keys(sp.resource)) {
      if (k === "resourceType" || k === "id" || k === "meta" || k === "text" || k === "name") continue;
      if (k === "language" || (k === "active" && sp.resource.active === true)) {
        structuralIgnored.push({ entryIndex: sp.entryIndex, resourceType: "Patient", path: k, reason: `Subscriber Patient.${k} ignored` });
      } else {
        clinicalUnmapped.push({
          entryIndex: sp.entryIndex,
          resourceType: "Patient",
          path: k,
          reason: `Subscriber Patient.${k} not carried by shc2-insurance-card-subscriber (RelatedPerson carries display name only)`,
        });
      }
    }
  } else if (!strict && isRecord(subRef)) {
    const isSelfRef = subResolved && subResolved.entryIndex === patEntry.entryIndex;
    if (!isSelfRef && typeof subRef.display === "string") {
      subscriberName = sanitizeText(subRef.display, { maxBytes: MAX_SUBSCRIBER_NAME_LEN, stripControlChars: true });
    }
  }

  for (const re of relatedEntries) {
    if (re.entryIndex !== usedRelatedIdx) {
      clinicalUnmapped.push({
        entryIndex: re.entryIndex,
        resourceType: "RelatedPerson",
        reason: "Unreferenced RelatedPerson entry",
        summary: summarizeResource(re.resource),
      });
    }
  }

  // ── 4. Optional PCP (Practitioner) ──
  const gpArr = Array.isArray(patRes.generalPractitioner) ? patRes.generalPractitioner : [];
  if (gpArr.length > 1) {
    clinicalUnmapped.push({
      entryIndex: patEntry.entryIndex,
      resourceType: "Patient",
      path: "generalPractitioner",
      reason: `Patient.generalPractitioner has ${gpArr.length} entries; insurance-card carries only 1 PCP`,
    });
  }
  const pracEntries = refMap.entries.filter((e) => e.resourceType === "Practitioner");
  const resolvedPcp = gpArr[0] ? refMap.resolve(gpArr[0], patRes) : undefined;
  const pcpEntry = resolvedPcp && resolvedPcp.resourceType === "Practitioner" ? resolvedPcp : undefined;

  let pcpName: string | undefined;
  let pcpPhone: string | undefined;

  if (pcpEntry) {
    mappedEntries.add(pcpEntry.entryIndex);
    const pr = pcpEntry.resource;
    checkResourceNarrative(pr, pcpEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(pr, pcpEntry.entryIndex, structuralIgnored);
    if (typeof pr.id === "string") {
      structuralIgnored.push({ entryIndex: pcpEntry.entryIndex, resourceType: "Practitioner", path: "id", reason: "Practitioner.id ignored" });
    }
    checkExtraKeys(
      pr,
      new Set(["resourceType", "id", "meta", "text", "name", "telecom"]),
      "Practitioner",
      pcpEntry.entryIndex,
      "",
      clinicalUnmapped,
      structuralIgnored,
      strict,
      new Set(["language"]),
    );
    pcpName = formatPersonNameText(pr.name, MAX_PCP_NAME_LEN);
    if (strict && pr.name !== undefined) {
      if (!Array.isArray(pr.name) || pr.name.length !== 1 || !isRecord(pr.name[0]) || Object.keys(pr.name[0]).some((k) => k !== "text")) {
        clinicalUnmapped.push({
          entryIndex: pcpEntry.entryIndex,
          resourceType: "Practitioner",
          path: "name",
          reason: "Practitioner.name must be a single text-only HumanName in closed profile",
        });
      }
    }
    if (Array.isArray(pr.telecom)) {
      for (let ti = 0; ti < pr.telecom.length; ti++) {
        const t = pr.telecom[ti];
        if (!isRecord(t)) continue;
        checkExtraKeys(
          t,
          new Set(["system", "value", "use"]),
          "Practitioner",
          pcpEntry.entryIndex,
          `telecom[${ti}]`,
          clinicalUnmapped,
          structuralIgnored,
          strict,
        );
        if (t.system === "phone" && !pcpPhone) {
          pcpPhone = sanitizeText(t.value, { maxBytes: MAX_PHONE_LEN, stripControlChars: true });
        } else {
          clinicalUnmapped.push({
            entryIndex: pcpEntry.entryIndex,
            resourceType: "Practitioner",
            path: `telecom[${ti}]`,
            reason: `Additional or non-phone Practitioner.telecom (${String(t.system ?? "unknown")})`,
          });
        }
      }
    }
    if (!pcpName && !pcpPhone) {
      clinicalUnmapped.push({
        entryIndex: pcpEntry.entryIndex,
        resourceType: "Practitioner",
        reason: "Practitioner carries neither name nor phone",
      });
    }
  } else if (!strict && isRecord(gpArr[0]) && typeof gpArr[0].display === "string") {
    pcpName = sanitizeText(gpArr[0].display, { maxBytes: MAX_PCP_NAME_LEN, stripControlChars: true });
  } else if (strict && gpArr.length > 0) {
    clinicalUnmapped.push({
      entryIndex: patEntry.entryIndex,
      resourceType: "Patient",
      path: "generalPractitioner[0]",
      reason: "Patient.generalPractitioner does not resolve to a bundled Practitioner",
    });
  }

  for (const pe of pracEntries) {
    if (!pcpEntry || pe.entryIndex !== pcpEntry.entryIndex) {
      clinicalUnmapped.push({
        entryIndex: pe.entryIndex,
        resourceType: "Practitioner",
        reason: "Practitioner not referenced by Patient.generalPractitioner",
        summary: summarizeResource(pe.resource),
      });
    }
  }

  // ── 5. Extract Coverage ──
  mappedEntries.add(primaryCov.entryIndex);
  checkResourceNarrative(covRes, primaryCov.entryIndex, clinicalUnmapped, structuralIgnored);
  recordStructuralMeta(covRes, primaryCov.entryIndex, structuralIgnored);
  if (typeof covRes.id === "string") {
    structuralIgnored.push({ entryIndex: primaryCov.entryIndex, resourceType: "Coverage", path: "id", reason: "Coverage.id ignored" });
  }
  checkExtraKeys(
    covRes,
    new Set([
      "resourceType",
      "id",
      "meta",
      "text",
      "extension",
      "identifier",
      "status",
      "type",
      "subscriber",
      "subscriberId",
      "beneficiary",
      "relationship",
      "period",
      "payor",
      "class",
      "costToBeneficiary",
    ]),
    "Coverage",
    primaryCov.entryIndex,
    "",
    clinicalUnmapped,
    structuralIgnored,
    strict,
    new Set(["language"]),
  );

  // Coverage.extension[] (C4DIC-AdditionalCardInformation-extension + audit all other C4DIC extensions)
  let cardNote: string | undefined;
  if (Array.isArray(covRes.extension)) {
    for (let ei = 0; ei < covRes.extension.length; ei++) {
      const ext = covRes.extension[ei];
      if (!isRecord(ext)) continue;
      const url = typeof ext.url === "string" ? ext.url : "(missing)";
      if (url === EXT_C4DIC_ADDL_CARD_INFO && !cardNote) {
        const rawText = isRecord(ext.valueAnnotation) && typeof ext.valueAnnotation.text === "string"
          ? ext.valueAnnotation.text
          : undefined;
        if (rawText) {
          if (strict && (hasControlChars(rawText) || utf8ByteLength(rawText) > MAX_CARD_NOTE_LEN)) {
            clinicalUnmapped.push({
              entryIndex: primaryCov.entryIndex,
              resourceType: "Coverage",
              path: `extension[${ei}].valueAnnotation.text`,
              reason: "Card note contains control characters or exceeds 200 UTF-8 bytes",
            });
          }
          const cleaned = sanitizeText(rawText, { maxBytes: MAX_CARD_NOTE_LEN, stripControlChars: true });
          if (cleaned) {
            cardNote = cleaned;
            const collapsed = rawText.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
            if (utf8ByteLength(collapsed) > MAX_CARD_NOTE_LEN) {
              clinicalUnmapped.push({
                entryIndex: primaryCov.entryIndex,
                resourceType: "Coverage",
                path: `extension[${ei}].valueAnnotation.text`,
                reason: `Additional card note truncated from ${utf8ByteLength(collapsed)} to ${MAX_CARD_NOTE_LEN} UTF-8 bytes`,
                summary: truncateUtf8(collapsed, 120),
              });
            }
          }
        } else {
          clinicalUnmapped.push({
            entryIndex: primaryCov.entryIndex,
            resourceType: "Coverage",
            path: `extension[${ei}]`,
            reason: "C4DIC-AdditionalCardInformation-extension missing valueAnnotation.text",
          });
        }
      } else {
        const shortName = url.split("/").pop() ?? url;
        clinicalUnmapped.push({
          entryIndex: primaryCov.entryIndex,
          resourceType: "Coverage",
          path: `extension[${ei}]`,
          reason: `Coverage extension "${shortName}" is not supported by insurance-card compact model`,
          summary: url,
        });
      }
    }
  }

  // Member ID & system (reconciling Coverage.identifier & Patient.identifier)
  let covMemberId: string | undefined;
  let covMemberSystem: string | undefined;
  if (Array.isArray(covRes.identifier)) {
    const mbIdx = covRes.identifier.findIndex((x) => isRecord(x) && hasCoding(x.type, ["MB"], CS_V2_0203));
    const chosenIdx = mbIdx >= 0 ? mbIdx : 0;
    for (let i = 0; i < covRes.identifier.length; i++) {
      const cid = covRes.identifier[i];
      if (!isRecord(cid)) continue;
      if (i === chosenIdx) {
        covMemberId = sanitizeText(cid.value, { maxBytes: MAX_ID_LEN, stripControlChars: true });
        covMemberSystem = sanitizeText(cid.system, { maxBytes: MAX_IDENT_SYSTEM_LEN, stripControlChars: true });
        if (strict) {
          checkExtraKeys(
            cid,
            new Set(["type", "system", "value", "assigner"]),
            "Coverage",
            primaryCov.entryIndex,
            `identifier[${i}]`,
            clinicalUnmapped,
            structuralIgnored,
            strict,
          );
          if (!hasCoding(cid.type, ["MB"], CS_V2_0203)) {
            clinicalUnmapped.push({
              entryIndex: primaryCov.entryIndex,
              resourceType: "Coverage",
              path: `identifier[${i}].type`,
              reason: "Coverage.identifier.type must be v2-0203#MB",
            });
          }
          const asg = refMap.resolve(cid.assigner, covRes);
          if (!asg || !orgEntry || asg.entryIndex !== orgEntry.entryIndex) {
            clinicalUnmapped.push({
              entryIndex: primaryCov.entryIndex,
              resourceType: "Coverage",
              path: `identifier[${i}].assigner`,
              reason: "Coverage.identifier.assigner must resolve to payer Organization",
            });
          }
        }
      } else {
        clinicalUnmapped.push({
          entryIndex: primaryCov.entryIndex,
          resourceType: "Coverage",
          path: `identifier[${i}]`,
          reason: "Additional Coverage.identifier not supported by insurance-card",
          summary: String(cid.value ?? ""),
        });
      }
    }
  }

  let patMemberId: string | undefined;
  let patMemberSystem: string | undefined;
  if (Array.isArray(patRes.identifier)) {
    const mbIdx = patRes.identifier.findIndex((x) => isRecord(x) && hasCoding(x.type, ["MB"], CS_V2_0203));
    const chosenIdx = mbIdx >= 0 ? mbIdx : 0;
    for (let i = 0; i < patRes.identifier.length; i++) {
      const pid = patRes.identifier[i];
      if (!isRecord(pid)) continue;
      if (i === chosenIdx) {
        patMemberId = sanitizeText(pid.value, { maxBytes: MAX_ID_LEN, stripControlChars: true });
        patMemberSystem = sanitizeText(pid.system, { maxBytes: MAX_IDENT_SYSTEM_LEN, stripControlChars: true });
        if (strict) {
          checkExtraKeys(
            pid,
            new Set(["type", "system", "value"]),
            "Patient",
            patEntry.entryIndex,
            `identifier[${i}]`,
            clinicalUnmapped,
            structuralIgnored,
            strict,
          );
          if (!hasCoding(pid.type, ["MB"], CS_V2_0203)) {
            clinicalUnmapped.push({
              entryIndex: patEntry.entryIndex,
              resourceType: "Patient",
              path: `identifier[${i}].type`,
              reason: "Patient.identifier.type must be v2-0203#MB",
            });
          }
        }
      } else {
        clinicalUnmapped.push({
          entryIndex: patEntry.entryIndex,
          resourceType: "Patient",
          path: `identifier[${i}]`,
          reason: "Additional Patient.identifier not supported by insurance-card",
          summary: String(pid.value ?? ""),
        });
      }
    }
  }

  const rawSubId = sanitizeText(covRes.subscriberId, { maxBytes: MAX_ID_LEN, stripControlChars: true });
  const memberId = covMemberId ?? patMemberId ?? rawSubId;
  if (!memberId) {
    throw new Error("Member ID is required (in Coverage.identifier, Patient.identifier, or Coverage.subscriberId)");
  }
  const memberIdSystem = covMemberSystem ?? patMemberSystem ?? DEFAULT_MEMBER_ID_SYSTEM;

  if (patMemberId && covMemberId && patMemberId !== covMemberId) {
    clinicalUnmapped.push({
      entryIndex: patEntry.entryIndex,
      resourceType: "Patient",
      path: "identifier[0].value",
      reason: `Patient.identifier.value ("${patMemberId}") differs from Coverage.identifier.value ("${covMemberId}"); compact card requires unified member ID`,
      summary: patMemberId,
    });
  }
  if (patMemberSystem && covMemberSystem && patMemberSystem !== covMemberSystem) {
    clinicalUnmapped.push({
      entryIndex: patEntry.entryIndex,
      resourceType: "Patient",
      path: "identifier[0].system",
      reason: `Patient.identifier.system ("${patMemberSystem}") differs from Coverage.identifier.system ("${covMemberSystem}")`,
      summary: patMemberSystem,
    });
  }

  const subscriberId = rawSubId ?? memberId;
  if (!rawSubId) {
    clinicalUnmapped.push({
      entryIndex: primaryCov.entryIndex,
      resourceType: "Coverage",
      path: "subscriberId",
      reason: "Coverage.subscriberId absent; defaulted to memberId",
    });
  }

  // Coverage.status
  const status = covRes.status as CoverageStatus;

  // Coverage.type
  const planTypeParsed = classifyPlanType(covRes.type);
  let planTypeIdx = planTypeParsed.planTypeIdx;
  let planTypeCustomCc = planTypeParsed.customCc;
  if (planTypeParsed.error) {
    clinicalUnmapped.push({
      entryIndex: primaryCov.entryIndex,
      resourceType: "Coverage",
      path: "type",
      reason: planTypeParsed.error,
    });
    planTypeIdx = undefined;
    planTypeCustomCc = { text: "Health Insurance" };
  }
  const planTypeCc = buildPlanTypeCc(planTypeIdx, planTypeCustomCc);

  // Coverage.relationship
  let relationship: SubscriberRelationship = subscriberName ? "other" : "self";
  let foundRel = false;
  if (isRecord(covRes.relationship) && Array.isArray(covRes.relationship.coding)) {
    for (const c of covRes.relationship.coding) {
      if (isRecord(c) && (c.system === CS_SUB_REL || !c.system) && typeof c.code === "string") {
        if (VALID_RELATIONSHIPS.has(c.code as SubscriberRelationship)) {
          relationship = c.code as SubscriberRelationship;
          foundRel = true;
          break;
        }
      }
    }
  }
  if (!foundRel) {
    clinicalUnmapped.push({
      entryIndex: primaryCov.entryIndex,
      resourceType: "Coverage",
      path: "relationship",
      reason: `Coverage.relationship missing valid subscriber-relationship code; defaulted to "${relationship}"`,
    });
  }

  // Coverage.period
  const rawPeriod = isRecord(covRes.period) ? covRes.period : undefined;
  const periodStart = extractIsoDate(rawPeriod?.start, 1900, 2155);
  if (!periodStart) {
    throw new Error("Coverage.period.start is required (YYYY-MM-DD in 1900..=2155)");
  }
  if (typeof rawPeriod?.start === "string" && rawPeriod.start.trim().length > 10) {
    clinicalUnmapped.push({
      entryIndex: primaryCov.entryIndex,
      resourceType: "Coverage",
      path: "period.start",
      reason: `Coverage.period.start time component truncated ("${rawPeriod.start}" -> "${periodStart}")`,
    });
  }
  let periodEnd: string | undefined;
  if (rawPeriod?.end !== undefined) {
    const pe = extractIsoDate(rawPeriod.end, 1900, 2155);
    if (!pe || pe < periodStart) {
      clinicalUnmapped.push({
        entryIndex: primaryCov.entryIndex,
        resourceType: "Coverage",
        path: "period.end",
        reason: `Coverage.period.end ("${String(rawPeriod.end)}") is invalid or precedes start`,
      });
    } else {
      periodEnd = pe;
      if (typeof rawPeriod.end === "string" && rawPeriod.end.trim().length > 10) {
        clinicalUnmapped.push({
          entryIndex: primaryCov.entryIndex,
          resourceType: "Coverage",
          path: "period.end",
          reason: `Coverage.period.end time component truncated ("${rawPeriod.end}" -> "${pe}")`,
        });
      }
    }
  }

  // Uniform C4DIC meta.lastUpdated
  const covLu = isRecord(covRes.meta) && isValidFhirInstant(covRes.meta.lastUpdated) ? covRes.meta.lastUpdated : undefined;
  const orgLu = orgEntry && isRecord(orgEntry.resource.meta) && isValidFhirInstant(orgEntry.resource.meta.lastUpdated)
    ? orgEntry.resource.meta.lastUpdated
    : undefined;
  const patLu = isRecord(patRes.meta) && isValidFhirInstant(patRes.meta.lastUpdated) ? patRes.meta.lastUpdated : undefined;
  const lastUpdated = covLu ?? orgLu ?? patLu ?? `${periodStart}T00:00:00Z`;
  if (!strict && ((orgLu && orgLu !== lastUpdated) || (patLu && patLu !== lastUpdated))) {
    structuralIgnored.push({
      resourceType: "Bundle",
      path: "meta.lastUpdated",
      reason: `Normalized differing resource meta.lastUpdated values to uniform "${lastUpdated}"`,
    });
  }

  // Coverage.class[]
  let groupNumber: string | undefined;
  let groupName: string | undefined;
  let planName: string | undefined;
  let rxBin: string | undefined;
  let pbmName: string | undefined;
  let rxPcn: string | undefined;
  let rxGroup: string | undefined;
  let rxId: string | undefined;
  const rxClassIndices: { slice: string; idx: number; value: string }[] = [];

  if (Array.isArray(covRes.class)) {
    for (let i = 0; i < covRes.class.length; i++) {
      const cl = covRes.class[i];
      if (!isRecord(cl)) continue;
      checkExtraKeys(
        cl,
        new Set(["type", "value", "name"]),
        "Coverage",
        primaryCov.entryIndex,
        `class[${i}]`,
        clinicalUnmapped,
        structuralIgnored,
        strict,
      );
      const isCovClassSys =
        isRecord(cl.type) &&
        Array.isArray(cl.type.coding) &&
        cl.type.coding.some((c) => isRecord(c) && c.system === CS_COV_CLASS);
      const code =
        isRecord(cl.type) && Array.isArray(cl.type.coding)
          ? (cl.type.coding.find((c) => isRecord(c) && c.system === CS_COV_CLASS) as FhirResource | undefined)?.code
          : undefined;

      if (isCovClassSys && code === "group" && !groupNumber) {
        groupNumber = sanitizeText(cl.value, { maxBytes: MAX_GROUP_NUM_LEN, stripControlChars: true });
        groupName = sanitizeText(cl.name, { maxBytes: MAX_GROUP_NAME_LEN, stripControlChars: true });
      } else if (isCovClassSys && code === "plan" && !planName) {
        const val = sanitizeText(cl.value, { maxBytes: MAX_PLAN_NAME_LEN, stripControlChars: true });
        const nm = sanitizeText(cl.name, { maxBytes: MAX_PLAN_NAME_LEN, stripControlChars: true });
        if (nm && strict) {
          clinicalUnmapped.push({
            entryIndex: primaryCov.entryIndex,
            resourceType: "Coverage",
            path: `class[${i}].name`,
            reason: "Coverage.class[plan].name is disallowed in closed SHC2 Insurance Card profile",
          });
        }
        if (nm && val && !strict) {
          // Upstream C4DIC puts numeric plan ID in `value` and display name in `name`; put human plan name on card and report numeric plan ID as unmapped
          planName = nm;
          clinicalUnmapped.push({
            entryIndex: primaryCov.entryIndex,
            resourceType: "Coverage",
            path: `class[${i}].value`,
            reason: `Coverage.class[plan] carries both plan ID ("${val}") and plan name ("${nm}"); compact model stores single plan name string only`,
            summary: val,
          });
        } else {
          planName = nm ?? val;
        }
      } else if (isCovClassSys && code === "rxbin" && !rxBin) {
        const raw = sanitizeText(cl.value, { maxBytes: 16, stripControlChars: true });
        if (raw && /^\d{6}$/.test(raw)) {
          rxBin = raw;
          pbmName = sanitizeText(cl.name, { maxBytes: MAX_PBM_NAME_LEN, stripControlChars: true });
          rxClassIndices.push({ slice: "rxbin", idx: i, value: raw });
        } else {
          clinicalUnmapped.push({
            entryIndex: primaryCov.entryIndex,
            resourceType: "Coverage",
            path: `class[${i}]`,
            reason: `Coverage.class[rxbin] value "${String(cl.value ?? "")}" must be exactly 6 ASCII digits`,
          });
        }
      } else if (isCovClassSys && code === "rxpcn" && !rxPcn) {
        const raw = sanitizeText(cl.value, { maxBytes: MAX_RX_SHORT_LEN, stripControlChars: true });
        if (raw) {
          rxPcn = raw;
          rxClassIndices.push({ slice: "rxpcn", idx: i, value: raw });
          if (cl.name !== undefined) {
            clinicalUnmapped.push({
              entryIndex: primaryCov.entryIndex,
              resourceType: "Coverage",
              path: `class[${i}].name`,
              reason: "Coverage.class[rxpcn].name is not supported by insurance-card",
            });
          }
        }
      } else if (isCovClassSys && code === "rxgroup" && !rxGroup) {
        const raw = sanitizeText(cl.value, { maxBytes: MAX_RX_SHORT_LEN, stripControlChars: true });
        if (raw) {
          rxGroup = raw;
          rxClassIndices.push({ slice: "rxgroup", idx: i, value: raw });
          if (cl.name !== undefined) {
            clinicalUnmapped.push({
              entryIndex: primaryCov.entryIndex,
              resourceType: "Coverage",
              path: `class[${i}].name`,
              reason: "Coverage.class[rxgroup].name is not supported by insurance-card",
            });
          }
        }
      } else if (isCovClassSys && code === "rxid" && !rxId) {
        const raw = sanitizeText(cl.value, { maxBytes: MAX_ID_LEN, stripControlChars: true });
        if (raw) {
          rxId = raw;
          rxClassIndices.push({ slice: "rxid", idx: i, value: raw });
          if (cl.name !== undefined) {
            clinicalUnmapped.push({
              entryIndex: primaryCov.entryIndex,
              resourceType: "Coverage",
              path: `class[${i}].name`,
              reason: "Coverage.class[rxid].name is not supported by insurance-card",
            });
          }
        }
      } else {
        clinicalUnmapped.push({
          entryIndex: primaryCov.entryIndex,
          resourceType: "Coverage",
          path: `class[${i}]`,
          reason: `Coverage.class slice "${codeableConceptLabel(cl.type) ?? String(code ?? "unknown")}" is not supported by insurance-card`,
          summary: [cl.value, cl.name].filter(Boolean).join(" / ") || undefined,
        });
      }
    }
  }

  // Enforce pharmacy routing minimum tuple (rxbin + rxpcn; rxgroup and rxid are optional)
  const hasCompleteRx = Boolean(rxBin && rxPcn);
  if (!hasCompleteRx && rxClassIndices.length > 0) {
    const missing = [
      !rxBin ? "rxbin" : null,
      !rxPcn ? "rxpcn" : null,
    ]
      .filter(Boolean)
      .join(", ");
    for (const item of rxClassIndices) {
      clinicalUnmapped.push({
        entryIndex: primaryCov.entryIndex,
        resourceType: "Coverage",
        path: `class[${item.idx}]`,
        reason: `Incomplete pharmacy routing set (missing ${missing}; closed profile requires rxbin and rxpcn together)`,
        summary: `${item.slice}=${item.value}`,
      });
    }
    rxBin = undefined;
    pbmName = undefined;
    rxPcn = undefined;
    rxGroup = undefined;
    rxId = undefined;
  }

  if (!groupNumber) {
    if (strict) {
      clinicalUnmapped.push({
        entryIndex: primaryCov.entryIndex,
        resourceType: "Coverage",
        path: "class",
        reason: "Coverage.class[group] is required in closed SHC2 Insurance Card profile",
      });
    } else {
      throw new Error("Coverage.class[group] is required by the closed insurance-card profile");
    }
  }
  if (!planName) {
    if (strict) {
      clinicalUnmapped.push({
        entryIndex: primaryCov.entryIndex,
        resourceType: "Coverage",
        path: "class",
        reason: "Coverage.class[plan] is required in closed SHC2 Insurance Card profile",
      });
    } else {
      throw new Error("Coverage.class[plan] is required by the closed insurance-card profile");
    }
  }

  // ── 6. Extract Cost-Sharing (Coverage.costToBeneficiary + optional InsurancePlan) ──
  const planEntries = refMap.entries.filter((e) => e.resourceType === "InsurancePlan");
  const primaryPlanEntry = planEntries[0];
  for (let i = 1; i < planEntries.length; i++) {
    clinicalUnmapped.push({
      entryIndex: planEntries[i]!.entryIndex,
      resourceType: "InsurancePlan",
      reason: "Additional InsurancePlan not supported (insurance-card allows at most 1 InsurancePlan)",
      summary: summarizeResource(planEntries[i]!.resource),
    });
  }

  const rawCtb = Array.isArray(covRes.costToBeneficiary) ? covRes.costToBeneficiary : [];
  if (strict && (rawCtb.length > 0) !== Boolean(primaryPlanEntry)) {
    clinicalUnmapped.push({
      entryIndex: primaryCov.entryIndex,
      resourceType: "Coverage",
      path: "costToBeneficiary",
      reason: "Coverage.costToBeneficiary and InsurancePlan must be present or absent together in closed profile",
    });
  }

  const costEntries: NormalizedCostEntry[] = [];

  if (primaryPlanEntry) {
    mappedEntries.add(primaryPlanEntry.entryIndex);
    const ipRes = primaryPlanEntry.resource;
    checkResourceNarrative(ipRes, primaryPlanEntry.entryIndex, clinicalUnmapped, structuralIgnored);
    recordStructuralMeta(ipRes, primaryPlanEntry.entryIndex, structuralIgnored);
    if (typeof ipRes.id === "string") {
      structuralIgnored.push({ entryIndex: primaryPlanEntry.entryIndex, resourceType: "InsurancePlan", path: "id", reason: "InsurancePlan.id ignored" });
    }
    checkExtraKeys(
      ipRes,
      new Set(["resourceType", "id", "meta", "text", "status", "type", "name", "period", "ownedBy", "plan"]),
      "InsurancePlan",
      primaryPlanEntry.entryIndex,
      "",
      clinicalUnmapped,
      structuralIgnored,
      strict,
      new Set(["language"]),
    );

    const plans = Array.isArray(ipRes.plan) ? ipRes.plan : [];
    if (plans.length > 1) {
      clinicalUnmapped.push({
        entryIndex: primaryPlanEntry.entryIndex,
        resourceType: "InsurancePlan",
        path: "plan",
        reason: `InsurancePlan.plan has ${plans.length} entries; insurance-card carries only 1 plan schedule`,
      });
    }
    const p0 = isRecord(plans[0]) ? plans[0] : undefined;
    if (p0) {
      checkExtraKeys(
        p0,
        new Set(["identifier", "type", "generalCost", "specificCost"]),
        "InsurancePlan",
        primaryPlanEntry.entryIndex,
        "plan[0]",
        clinicalUnmapped,
        structuralIgnored,
        strict,
      );

      // Parse generalCost[]
      if (Array.isArray(p0.generalCost)) {
        for (let gi = 0; gi < p0.generalCost.length; gi++) {
          const gc = p0.generalCost[gi];
          if (!isRecord(gc)) continue;
          checkExtraKeys(
            gc,
            new Set(["type", "cost", "comment"]),
            "InsurancePlan",
            primaryPlanEntry.entryIndex,
            `plan[0].generalCost[${gi}]`,
            clinicalUnmapped,
            structuralIgnored,
            strict,
          );
          const ben = classifyBenefitCc(gc.type, strict);
          if (ben.error || ben.benefit === undefined || !isPlanLimitBenefit(ben.benefit)) {
            clinicalUnmapped.push({
              entryIndex: primaryPlanEntry.entryIndex,
              resourceType: "InsurancePlan",
              path: `plan[0].generalCost[${gi}]`,
              reason: ben.error ?? "generalCost only supports deductible/oop-max plan limit benefits",
            });
            continue;
          }
          const cents =
            isRecord(gc.cost) && gc.cost.currency === "USD"
              ? parseUsdCentsNumber(gc.cost.value, MAX_AMOUNT_CENTS)
              : undefined;
          const commentStr = typeof gc.comment === "string" ? gc.comment : "";
          const parsedComment = parseGeneralCostComment(commentStr);
          if (cents === undefined || !parsedComment) {
            clinicalUnmapped.push({
              entryIndex: primaryPlanEntry.entryIndex,
              resourceType: "InsurancePlan",
              path: `plan[0].generalCost[${gi}]`,
              reason: "generalCost requires valid USD cost and network comment ('In Network' / 'Out of Network' / 'Other')",
            });
            continue;
          }
          if (ben.c4dicNet && ben.c4dicNet !== parsedComment.network) {
            clinicalUnmapped.push({
              entryIndex: primaryPlanEntry.entryIndex,
              resourceType: "InsurancePlan",
              path: `plan[0].generalCost[${gi}]`,
              reason: "generalCost C4DIC network coding disagrees with comment",
            });
            continue;
          }
          costEntries.push({
            benefit: ben.benefit,
            network: parsedComment.network,
            kind: "amount",
            value: cents,
            ...(parsedComment.note ? { note: parsedComment.note } : {}),
          });
        }
      }

      // Parse specificCost[]
      if (Array.isArray(p0.specificCost)) {
        for (let sci = 0; sci < p0.specificCost.length; sci++) {
          const sc = p0.specificCost[sci];
          if (!isRecord(sc)) continue;
          checkExtraKeys(
            sc,
            new Set(["category", "benefit"]),
            "InsurancePlan",
            primaryPlanEntry.entryIndex,
            `plan[0].specificCost[${sci}]`,
            clinicalUnmapped,
            structuralIgnored,
            strict,
          );
          const bens = Array.isArray(sc.benefit) ? sc.benefit : [];
          for (let bi = 0; bi < bens.length; bi++) {
            const bn = bens[bi];
            if (!isRecord(bn)) continue;
            checkExtraKeys(
              bn,
              new Set(["type", "cost"]),
              "InsurancePlan",
              primaryPlanEntry.entryIndex,
              `plan[0].specificCost[${sci}].benefit[${bi}]`,
              clinicalUnmapped,
              structuralIgnored,
              strict,
            );
            const ben = classifyBenefitCc(bn.type, strict);
            if (ben.error || ben.benefit === undefined || isPlanLimitBenefit(ben.benefit)) {
              clinicalUnmapped.push({
                entryIndex: primaryPlanEntry.entryIndex,
                resourceType: "InsurancePlan",
                path: `plan[0].specificCost[${sci}].benefit[${bi}]`,
                reason: ben.error ?? "Unsupported benefit in specificCost",
              });
              continue;
            }
            const costs = Array.isArray(bn.cost) ? bn.cost : [];
            for (let ci = 0; ci < costs.length; ci++) {
              const cn = costs[ci];
              if (!isRecord(cn)) continue;
              checkExtraKeys(
                cn,
                new Set(["type", "applicability", "qualifiers", "value"]),
                "InsurancePlan",
                primaryPlanEntry.entryIndex,
                `plan[0].specificCost[${sci}].benefit[${bi}].cost[${ci}]`,
                clinicalUnmapped,
                structuralIgnored,
                strict,
              );
              const kindCode =
                isRecord(cn.type) && Array.isArray(cn.type.coding)
                  ? (cn.type.coding.find((c) => isRecord(c) && c.system === CS_COST_KIND) as FhirResource | undefined)?.code
                  : undefined;
              const appCode =
                isRecord(cn.applicability) && Array.isArray(cn.applicability.coding)
                  ? (cn.applicability.coding.find((c) => isRecord(c) && c.system === CS_APPLICABILITY) as FhirResource | undefined)?.code
                  : undefined;

              if (
                typeof kindCode !== "string" ||
                !(kindCode in COST_KIND_DISPLAY) ||
                typeof appCode !== "string" ||
                !(appCode in NETWORK_DISPLAY)
              ) {
                clinicalUnmapped.push({
                  entryIndex: primaryPlanEntry.entryIndex,
                  resourceType: "InsurancePlan",
                  path: `plan[0].specificCost[${sci}].benefit[${bi}].cost[${ci}]`,
                  reason: "specificCost cost row requires valid shc2-insurance-cost-kind and applicability coding",
                });
                continue;
              }
              const kind = kindCode as CostKind;
              const network = appCode as NetworkTier;
              let note: string | undefined;
              if (Array.isArray(cn.qualifiers) && cn.qualifiers.length > 0) {
                if (cn.qualifiers.length > 1) {
                  clinicalUnmapped.push({
                    entryIndex: primaryPlanEntry.entryIndex,
                    resourceType: "InsurancePlan",
                    path: `plan[0].specificCost[${sci}].benefit[${bi}].cost[${ci}].qualifiers`,
                    reason: "Only 1 qualifier note is supported per cost entry",
                  });
                }
                const q0 = cn.qualifiers[0];
                if (isRecord(q0)) {
                  note = sanitizeText(q0.text, { maxBytes: MAX_COST_NOTE_LEN, stripControlChars: true });
                }
              }

              let parsedVal: number | undefined;
              if (kind === "text") {
                if (!note || cn.value !== undefined) {
                  clinicalUnmapped.push({
                    entryIndex: primaryPlanEntry.entryIndex,
                    resourceType: "InsurancePlan",
                    path: `plan[0].specificCost[${sci}].benefit[${bi}].cost[${ci}]`,
                    reason: 'Cost kind "text" requires qualifiers[0].text and must omit value',
                  });
                  continue;
                }
                parsedVal = 0;
              } else if (isRecord(cn.value)) {
                if (kind === "copay" && cn.value.code === "USD" && cn.value.system === CS_ISO_4217) {
                  parsedVal = parseUsdCentsNumber(cn.value.value, MAX_COPAY_CENTS);
                } else if (kind === "amount" && cn.value.code === "USD" && cn.value.system === CS_ISO_4217) {
                  parsedVal = parseUsdCentsNumber(cn.value.value, MAX_AMOUNT_CENTS);
                } else if (kind === "no-charge" && cn.value.code === "USD" && cn.value.system === CS_ISO_4217) {
                  parsedVal = parseUsdCentsNumber(cn.value.value, 0);
                } else if (
                  (kind === "coinsurance" || kind === "deductible-then-coinsurance") &&
                  cn.value.code === "%" &&
                  cn.value.system === CS_UCUM &&
                  typeof cn.value.value === "number" &&
                  Number.isInteger(cn.value.value) &&
                  cn.value.value >= 0 &&
                  cn.value.value <= 100
                ) {
                  parsedVal = cn.value.value;
                }
              }
              if (parsedVal === undefined) {
                clinicalUnmapped.push({
                  entryIndex: primaryPlanEntry.entryIndex,
                  resourceType: "InsurancePlan",
                  path: `plan[0].specificCost[${sci}].benefit[${bi}].cost[${ci}].value`,
                  reason: `Invalid cost value for kind "${kind}"`,
                });
                continue;
              }
              costEntries.push({
                benefit: ben.benefit,
                ...(ben.benefitCc ? { benefitCc: ben.benefitCc } : {}),
                network,
                kind,
                value: parsedVal,
                ...(note ? { note } : {}),
              });
            }
          }
        }
      }
    }

    // Check $0 plan limit upgrade to "no-charge" via Coverage.costToBeneficiary & strict 1-to-1 verification
    if (rawCtb.length > 0) {
      for (const ce of costEntries) {
        if (isPlanLimitBenefit(ce.benefit) && ce.value === 0) {
          const matchingNoCharge = rawCtb.some((item) => {
            if (!isRecord(item)) return false;
            const b = classifyBenefitCc(item.type, strict);
            if (b.benefit !== ce.benefit) return false;
            if (b.c4dicNet && b.c4dicNet !== ce.network) return false;
            const vm = item.valueMoney;
            if (!isRecord(vm) || !Array.isArray(vm.extension)) return false;
            const ext = vm.extension[0];
            return (
              isRecord(ext) &&
              ext.url === EXT_C4DIC_COST_STRING &&
              typeof ext.valueString === "string" &&
              ext.valueString.startsWith("$0 (No charge)")
            );
          });
          if (matchingNoCharge) ce.kind = "no-charge";
        }
      }

      if (strict && rawCtb.length !== costEntries.length) {
        clinicalUnmapped.push({
          entryIndex: primaryCov.entryIndex,
          resourceType: "Coverage",
          path: "costToBeneficiary",
          reason: `Coverage.costToBeneficiary count (${rawCtb.length}) does not match InsurancePlan cost schedule (${costEntries.length})`,
        });
      }
    }
  }

  if ((!primaryPlanEntry || (!strict && costEntries.length === 0)) && rawCtb.length > 0) {
    // Upstream C4DIC Coverage with costToBeneficiary[] (and no closed-profile InsurancePlan cost schedule) — project & synthesize matching InsurancePlan!
    for (let i = 0; i < rawCtb.length; i++) {
      const item = rawCtb[i];
      if (!isRecord(item)) continue;
      checkExtraKeys(
        item,
        new Set(["type", "valueMoney", "valueQuantity"]),
        "Coverage",
        primaryCov.entryIndex,
        `costToBeneficiary[${i}]`,
        clinicalUnmapped,
        structuralIgnored,
        strict,
      );
      const ben = classifyBenefitCc(item.type, strict);
      if (ben.error || ben.benefit === undefined) {
        clinicalUnmapped.push({
          entryIndex: primaryCov.entryIndex,
          resourceType: "Coverage",
          path: `costToBeneficiary[${i}]`,
          reason: ben.error ?? "Unsupported Coverage.costToBeneficiary.type",
          summary: codeableConceptLabel(item.type),
        });
        continue;
      }

      const network: NetworkTier = ben.c4dicNet ?? "in-network";
      const isLimit = isPlanLimitBenefit(ben.benefit);
      const isAmountLike = isLimit || ben.isLimitLike === true;
      let entry: NormalizedCostEntry | undefined;

      if (isRecord(item.valueMoney)) {
        const vm = item.valueMoney;
        if (typeof vm.value === "number" && vm.currency === "USD") {
          const maxC = isAmountLike ? MAX_AMOUNT_CENTS : MAX_COPAY_CENTS;
          const cents = parseUsdCentsNumber(vm.value, maxC);
          if (cents !== undefined) {
            entry = {
              benefit: ben.benefit,
              ...(ben.benefitCc ? { benefitCc: ben.benefitCc } : {}),
              network,
              kind: isAmountLike ? "amount" : "copay",
              value: cents,
            };
          }
        } else if (Array.isArray(vm.extension)) {
          const csExt = vm.extension.find((ex) => isRecord(ex) && ex.url === EXT_C4DIC_COST_STRING);
          const vs = isRecord(csExt) && typeof csExt.valueString === "string" ? csExt.valueString : undefined;
          if (vs) {
            const parsed = parseCostStringToStructured(vs, isLimit);
            if (parsed) {
              entry = {
                benefit: ben.benefit,
                ...(ben.benefitCc ? { benefitCc: ben.benefitCc } : {}),
                network,
                kind: parsed.kind,
                value: parsed.value,
                ...(parsed.note ? { note: parsed.note } : {}),
              };
            } else if (!isLimit) {
              const cleaned = sanitizeText(vs, { maxBytes: MAX_COST_NOTE_LEN, stripControlChars: true });
              if (cleaned) {
                const collapsed = vs.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
                if (utf8ByteLength(collapsed) > MAX_COST_NOTE_LEN) {
                  clinicalUnmapped.push({
                    entryIndex: primaryCov.entryIndex,
                    resourceType: "Coverage",
                    path: `costToBeneficiary[${i}].valueMoney`,
                    reason: `C4DIC BeneficiaryCostString truncated from ${utf8ByteLength(collapsed)} to ${MAX_COST_NOTE_LEN} UTF-8 bytes`,
                    summary: collapsed,
                  });
                }
                entry = {
                  benefit: ben.benefit,
                  ...(ben.benefitCc ? { benefitCc: ben.benefitCc } : {}),
                  network,
                  kind: "text",
                  value: 0,
                  note: cleaned,
                };
              }
            } else {
              clinicalUnmapped.push({
                entryIndex: primaryCov.entryIndex,
                resourceType: "Coverage",
                path: `costToBeneficiary[${i}].valueMoney`,
                reason: `Free-form C4DIC BeneficiaryCostString "${vs}" cannot be mapped into generalCost USD plan-limit amount`,
                summary: `${codeableConceptLabel(item.type) ?? "benefit"}: ${vs}`,
              });
              continue;
            }
          }
        }
      } else if (isRecord(item.valueQuantity) && !isLimit) {
        const vq = item.valueQuantity;
        if (
          (vq.code === "%" || vq.unit === "%") &&
          typeof vq.value === "number" &&
          Number.isInteger(vq.value) &&
          vq.value >= 0 &&
          vq.value <= 100
        ) {
          entry = {
            benefit: ben.benefit,
            ...(ben.benefitCc ? { benefitCc: ben.benefitCc } : {}),
            network,
            kind: "coinsurance",
            value: vq.value,
          };
        }
      }

      if (!entry) {
        clinicalUnmapped.push({
          entryIndex: primaryCov.entryIndex,
          resourceType: "Coverage",
          path: `costToBeneficiary[${i}]`,
          reason: "Coverage.costToBeneficiary value could not be mapped to USD Money or structured percentage",
          summary: codeableConceptLabel(item.type),
        });
        continue;
      }

      costEntries.push(entry);
    }
  }

  // Sort canonically, deduplicate (benefit, network), and cap at MAX_COST_SHARING (16)
  costEntries.sort(cmpCostEntry);
  const finalCosts: NormalizedCostEntry[] = [];
  for (const ce of costEntries) {
    const prev = finalCosts[finalCosts.length - 1];
    if (prev && cmpCostEntry(prev, ce) === 0) {
      clinicalUnmapped.push({
        entryIndex: primaryCov.entryIndex,
        resourceType: "Coverage",
        path: "costToBeneficiary",
        reason: "Duplicate (benefit, network) cost-sharing entry dropped",
        summary: ce.benefit === BENEFIT_CUSTOM ? codeableConceptLabel(ce.benefitCc) : BENEFITS[ce.benefit]?.display,
      });
      continue;
    }
    if (finalCosts.length >= MAX_COST_SHARING) {
      clinicalUnmapped.push({
        entryIndex: primaryCov.entryIndex,
        resourceType: "Coverage",
        path: "costToBeneficiary",
        reason: `Exceeded maximum of ${MAX_COST_SHARING} cost-sharing entries`,
        summary: ce.benefit === BENEFIT_CUSTOM ? codeableConceptLabel(ce.benefitCc) : BENEFITS[ce.benefit]?.display,
      });
      continue;
    }
    finalCosts.push(ce);
  }

  // Record any unmapped top-level resources in Bundle
  const reportedIndices = new Set(
    clinicalUnmapped.filter((u) => u.entryIndex !== undefined).map((u) => u.entryIndex!),
  );
  for (const e of refMap.entries) {
    if (mappedEntries.has(e.entryIndex) || reportedIndices.has(e.entryIndex)) continue;
    checkResourceNarrative(e.resource, e.entryIndex, clinicalUnmapped, structuralIgnored);
    clinicalUnmapped.push({
      entryIndex: e.entryIndex,
      resourceType: e.resourceType,
      reason: `Resource type ${e.resourceType} is not supported by insurance-card compact model`,
      summary: summarizeResource(e.resource),
    });
  }

  // Strict closed-profile audit
  if (strict) {
    auditStrictClosedInsuranceBundle(bundle, refMap, clinicalUnmapped);
    if (clinicalUnmapped.length > 0 || mappedEntries.size < sourceEntries) {
      const preview = clinicalUnmapped
        .slice(0, 5)
        .map((u) => `${u.resourceType}${u.path ? `.${u.path}` : ""}: ${u.reason}`)
        .join("; ");
      throw new FromBundleStrictError(
        `Strict SHC2 Insurance Card projection refused (${clinicalUnmapped.length} unmapped item(s), ${mappedEntries.size}/${sourceEntries} entries mapped): ${preview}`,
        clinicalUnmapped,
        sourceEntries,
        mappedEntries.size,
      );
    }
  }

  // ── 7. Assemble canonical closed Shc2InsuranceCardBundle ──
  const entries: Shc2InsuranceCardBundleEntry[] = [];
  let nextIdx = 3;
  const subscriberIdx = subscriberName ? nextIdx++ : undefined;
  const pcpIdx = pcpName || pcpPhone ? nextIdx++ : undefined;
  const planIdx = finalCosts.length > 0 ? nextIdx++ : undefined;

  // resource:0 — Patient
  const closedPatient: Shc2InsuranceCardPatient = {
    resourceType: "Patient",
    id: "0",
    meta: {
      lastUpdated,
      profile: [SHC2_PATIENT_PROFILE, C4DIC_PATIENT_PROFILE],
    },
    identifier: [
      {
        type: {
          coding: [{ system: CS_V2_0203, code: "MB", display: "Member Number" }],
        },
        system: memberIdSystem,
        value: memberId,
      },
    ],
    name: [
      {
        family: patName.family,
        given: patName.given,
      },
    ],
    ...(gender ? { gender } : {}),
    birthDate,
    ...(pcpIdx !== undefined ? { generalPractitioner: [{ reference: `resource:${pcpIdx}` }] } : {}),
  };
  entries.push({ fullUrl: "resource:0", resource: closedPatient });

  // resource:1 — Organization
  const orgContacts: Shc2InsuranceCardOrgContact[] = [];
  if (contacts.memberPhone || contacts.payerWebsite) {
    const telecoms: NonNullable<Shc2InsuranceCardOrgContact["telecom"]> = [];
    if (contacts.memberPhone) telecoms.push({ system: "phone", value: contacts.memberPhone, use: "work" });
    if (contacts.payerWebsite) telecoms.push({ system: "url", value: contacts.payerWebsite, use: "work" });
    orgContacts.push({
      purpose: { coding: [{ system: CS_CONTACT_ENTITY, code: "PATINF", display: "Patient" }] },
      telecom: telecoms,
    });
  }
  if (contacts.providerPhone) {
    orgContacts.push({
      purpose: { coding: [{ system: CS_C4DIC_CONTACT_TYPE, code: "provider", display: "Provider Service" }] },
      telecom: [{ system: "phone", value: contacts.providerPhone, use: "work" }],
    });
  }
  if (contacts.pharmaPhone) {
    orgContacts.push({
      purpose: { coding: [{ system: CS_C4DIC_CONTACT_TYPE, code: "pharma", display: "Pharmacists" }] },
      telecom: [{ system: "phone", value: contacts.pharmaPhone, use: "work" }],
    });
  }
  if (contacts.behavioralPhone) {
    orgContacts.push({
      purpose: { coding: [{ system: CS_CONTACT_PURPOSE, code: "behavioral-health", display: "Behavioral Health" }] },
      telecom: [{ system: "phone", value: contacts.behavioralPhone, use: "work" }],
    });
  }
  if (contacts.nursePhone) {
    orgContacts.push({
      purpose: { coding: [{ system: CS_C4DIC_CONTACT_TYPE, code: "virtual", display: "Virtual Care Services" }] },
      telecom: [{ system: "phone", value: contacts.nursePhone, use: "work" }],
    });
  }
  if (contacts.claimsAddress) {
    orgContacts.push({
      purpose: { coding: [{ system: CS_CONTACT_ENTITY, code: "PAYOR", display: "Payor" }] },
      address: { use: "billing", type: "postal", text: contacts.claimsAddress },
    });
  }

  const closedOrg: Shc2InsuranceCardOrganization = {
    resourceType: "Organization",
    id: "1",
    meta: {
      lastUpdated,
      profile: [SHC2_ORG_PROFILE, C4DIC_ORG_PROFILE],
    },
    ...(payerId
      ? {
          identifier: [
            {
              type: { coding: [{ system: CS_C4DIC_ID_TYPE, code: "payerid", display: "Payer ID" }] },
              value: payerId,
            },
          ],
        }
      : {}),
    active: true,
    type: [{ coding: [{ system: CS_ORG_TYPE, code: "pay", display: "Payer" }] }],
    name: payerName,
    ...(orgContacts.length > 0 ? { contact: orgContacts } : {}),
  };
  entries.push({ fullUrl: "resource:1", resource: closedOrg });

  // resource:2 — Coverage
  const covClasses: Shc2InsuranceCardCoverageClass[] = [
    {
      type: { coding: [{ system: CS_COV_CLASS, code: "group", display: "Group" }] },
      value: groupNumber!,
      ...(groupName ? { name: groupName } : {}),
    },
    {
      type: { coding: [{ system: CS_COV_CLASS, code: "plan", display: "Plan" }] },
      value: planName!,
    },
  ];
  if (rxBin && rxPcn) {
    covClasses.push({
      type: { coding: [{ system: CS_COV_CLASS, code: "rxbin", display: "RX BIN" }] },
      value: rxBin,
      ...(pbmName ? { name: pbmName } : {}),
    });
    covClasses.push({
      type: { coding: [{ system: CS_COV_CLASS, code: "rxpcn", display: "RX PCN" }] },
      value: rxPcn,
    });
    if (rxGroup) {
      covClasses.push({
        type: { coding: [{ system: CS_COV_CLASS, code: "rxgroup", display: "RX Group" }] },
        value: rxGroup,
      });
    }
    if (rxId) {
      covClasses.push({
        type: { coding: [{ system: CS_COV_CLASS, code: "rxid", display: "RX Id" }] },
        value: rxId,
      });
    }
  }

  const covCtb: Shc2InsuranceCardCostToBeneficiary[] = finalCosts.map((ce) => ({
    type: buildBenefitTypeCc(ce, isPlanLimitBenefit(ce.benefit)),
    valueMoney: costUsesDirectMoney(ce)
      ? { value: dollarsFromCents(ce.value), currency: "USD" }
      : {
          extension: [
            {
              url: EXT_C4DIC_COST_STRING,
              valueString: formatC4dicCostString(ce),
            },
          ],
        },
  }));

  const closedCov: Shc2InsuranceCardCoverage = {
    resourceType: "Coverage",
    id: "2",
    meta: {
      lastUpdated,
      profile: [SHC2_COV_PROFILE, C4DIC_COV_PROFILE],
    },
    ...(cardNote
      ? {
          extension: [
            {
              url: EXT_C4DIC_ADDL_CARD_INFO,
              valueAnnotation: { text: cardNote },
            },
          ],
        }
      : {}),
    identifier: [
      {
        type: { coding: [{ system: CS_V2_0203, code: "MB", display: "Member Number" }] },
        system: memberIdSystem,
        value: memberId,
        assigner: { reference: "resource:1" },
      },
    ],
    status,
    type: planTypeCc,
    subscriber: { reference: `resource:${subscriberIdx ?? 0}` },
    subscriberId,
    beneficiary: { reference: "resource:0" },
    relationship: {
      coding: [{ system: CS_SUB_REL, code: relationship, display: REL_DISPLAY[relationship] }],
    },
    period: {
      start: periodStart,
      ...(periodEnd ? { end: periodEnd } : {}),
    },
    payor: [{ reference: "resource:1" }],
    class: covClasses,
    ...(covCtb.length > 0 ? { costToBeneficiary: covCtb } : {}),
  };
  entries.push({ fullUrl: "resource:2", resource: closedCov });

  // Optional RelatedPerson (non-self subscriber)
  if (subscriberIdx !== undefined && subscriberName) {
    const closedSub: Shc2InsuranceCardSubscriber = {
      resourceType: "RelatedPerson",
      id: String(subscriberIdx),
      meta: { profile: [SHC2_SUBSCRIBER_PROFILE] },
      patient: { reference: "resource:0" },
      name: [{ text: subscriberName }],
    };
    entries.push({ fullUrl: `resource:${subscriberIdx}`, resource: closedSub });
  }

  // Optional Practitioner (PCP)
  if (pcpIdx !== undefined) {
    const closedPcp: Shc2InsuranceCardPcp = {
      resourceType: "Practitioner",
      id: String(pcpIdx),
      meta: { profile: [SHC2_PCP_PROFILE] },
      ...(pcpName ? { name: [{ text: pcpName }] } : {}),
      ...(pcpPhone ? { telecom: [{ system: "phone", value: pcpPhone, use: "work" }] } : {}),
    };
    entries.push({ fullUrl: `resource:${pcpIdx}`, resource: closedPcp });
  }

  // Optional InsurancePlan (1-to-1 with Coverage.costToBeneficiary)
  if (planIdx !== undefined) {
    const planStatus: InsurancePlanStatus =
      status === "active" ? "active" : status === "draft" ? "draft" : "retired";

    const generalCosts: Shc2InsuranceCardGeneralCost[] = finalCosts
      .filter((ce) => isPlanLimitBenefit(ce.benefit))
      .map((ce) => ({
        type: buildBenefitTypeCc(ce, true),
        cost: {
          value: ce.kind === "no-charge" ? 0 : dollarsFromCents(ce.value),
          currency: "USD",
        },
        comment: ce.note ? `${NETWORK_DISPLAY[ce.network]}; ${ce.note}` : NETWORK_DISPLAY[ce.network],
      }));

    const specificCosts: Shc2InsuranceCardSpecificCost[] = [];
    const catDefs: Array<{ code: "medical" | "pharmacy" | "other"; display: string; match: (b: number) => boolean }> = [
      { code: "medical", display: "Medical", match: (b) => b <= 4 || b === 8 || b === 9 },
      { code: "pharmacy", display: "Pharmacy", match: (b) => b >= 5 && b <= 7 },
      { code: "other", display: "Other", match: (b) => b === BENEFIT_CUSTOM },
    ];
    for (const cat of catDefs) {
      const items = finalCosts.filter((ce) => cat.match(ce.benefit));
      if (items.length === 0) continue;
      const benefits: Shc2InsuranceCardSpecificBenefit[] = [];
      let i = 0;
      while (i < items.length) {
        const first = items[i]!;
        const group: NormalizedCostEntry[] = [];
        while (i < items.length && sameCostBenefit(first, items[i]!)) {
          group.push(items[i]!);
          i++;
        }
        benefits.push({
          type:
            first.benefit === BENEFIT_CUSTOM
              ? first.benefitCc!
              : {
                  coding: [
                    {
                      system: CS_BENEFIT_TYPE,
                      code: BENEFITS[first.benefit]!.slug,
                      display: BENEFITS[first.benefit]!.display,
                    },
                  ],
                },
          cost: group.map((ce) => ({
            type: { coding: [{ system: CS_COST_KIND, code: ce.kind, display: COST_KIND_DISPLAY[ce.kind] }] },
            applicability: {
              coding: [{ system: CS_APPLICABILITY, code: ce.network, display: NETWORK_DISPLAY[ce.network] }],
            },
            ...(ce.note ? { qualifiers: [{ text: ce.note }] } : {}),
            ...(ce.kind !== "text"
              ? {
                  value:
                    ce.kind === "coinsurance" || ce.kind === "deductible-then-coinsurance"
                      ? { value: ce.value, unit: "%", system: CS_UCUM, code: "%" }
                      : {
                          value: ce.kind === "no-charge" ? 0 : dollarsFromCents(ce.value),
                          unit: "USD",
                          system: CS_ISO_4217,
                          code: "USD",
                        },
                }
              : {}),
          })),
        });
      }
      specificCosts.push({
        category: {
          coding: [{ system: CS_BENEFIT_CAT, code: cat.code, display: cat.display }],
          text: cat.display,
        },
        benefit: benefits,
      });
    }

    const closedPlan: Shc2InsuranceCardPlan = {
      resourceType: "InsurancePlan",
      id: String(planIdx),
      meta: { profile: [SHC2_PLAN_PROFILE] },
      status: planStatus,
      type: [planTypeCc],
      name: planName!,
      period: {
        start: periodStart,
        ...(periodEnd ? { end: periodEnd } : {}),
      },
      ownedBy: { reference: "resource:1" },
      plan: [
        {
          identifier: [{ value: groupNumber! }],
          type: planTypeCc,
          ...(generalCosts.length > 0 ? { generalCost: generalCosts } : {}),
          ...(specificCosts.length > 0 ? { specificCost: specificCosts } : {}),
        },
      ],
    };
    entries.push({ fullUrl: `resource:${planIdx}`, resource: closedPlan });
  }

  const closedBundle: Shc2InsuranceCardBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_INSURANCE_CARD_BUNDLE_PROFILE] },
    ...(bundleIdentifier ? { identifier: bundleIdentifier } : {}),
    type: "collection",
    ...(bundleTimestamp ? { timestamp: bundleTimestamp } : {}),
    entry: entries,
  };

  return {
    codecName: "insurance-card",
    igLabel: IG_LABEL,
    model: { bundle: closedBundle },
    clinicalUnmapped,
    structuralIgnored,
    sourceEntries,
    mappedEntries: mappedEntries.size,
  };
}

export const INSURANCE_CARD_FROM_BUNDLE: FromBundleProcessor<Shc2InsuranceCardContents> = {
  codecName: "insurance-card",
  igLabel: IG_LABEL,
  canProject,
  fromBundle,
};
