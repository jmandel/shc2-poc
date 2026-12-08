/**
 * test-helpers.ts — Reference closed FHIR R4 C4DIC Bundle builder (`buildInsuranceCardContents`)
 * for `insurance-card` tests, examples, and fixture generation, matching `insurance-card.wasm`
 * byte-for-byte.
 */

import type {
  AdministrativeGender,
  CoverageStatus,
  NetworkTier,
  Shc2InsuranceCardBundle,
  Shc2InsuranceCardBundleEntry,
  Shc2InsuranceCardCodeableConcept,
  Shc2InsuranceCardContents,
  Shc2InsuranceCardCostToBeneficiary,
  Shc2InsuranceCardGeneralCost,
  Shc2InsuranceCardOrgContact,
  Shc2InsuranceCardSpecificCost,
  ShlInput,
  SubscriberRelationship,
} from "./model.d.ts";

export const SHC2_BUNDLE_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle";
export const SHC2_PATIENT_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-patient";
export const SHC2_ORG_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-organization";
export const SHC2_COV_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-coverage";
export const SHC2_SUBSCRIBER_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-subscriber";
export const SHC2_PCP_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-pcp";
export const SHC2_PLAN_PROFILE =
  "https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-plan";

export const C4DIC_PATIENT_PROFILE =
  "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient";
export const C4DIC_ORG_PROFILE =
  "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Organization";
export const C4DIC_COV_PROFILE =
  "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Coverage";

export const EXT_C4DIC_ADDL_CARD_INFO =
  "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-AdditionalCardInformation-extension";
export const EXT_C4DIC_COST_STRING =
  "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BeneficiaryCostString-extension";

export const DEFAULT_MEMBER_ID_SYSTEM = "https://lab.smarthealth.cards/sid/member-id";

const CS_V2_0203 = "http://terminology.hl7.org/CodeSystem/v2-0203";
const CS_ORG_TYPE = "http://terminology.hl7.org/CodeSystem/organization-type";
const CS_C4DIC_ID_TYPE = "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType";
const CS_C4DIC_CONTACT_TYPE =
  "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedContactTypeCS";
const CS_C4DIC_COPAY_TYPE =
  "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICExtendedCopayTypeCS";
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
const CS_CONTACT_PURPOSE =
  "https://lab.smarthealth.cards/CodeSystem/shc2-insurance-contact-purpose";

export type BuiltinPlanType =
  | "ppo"
  | "hmo"
  | "epo"
  | "pos"
  | "hdhp"
  | "medicare-advantage"
  | "medicaid"
  | "tricare"
  | "dental"
  | "vision";

export type BuiltinBenefitType =
  | "pcp"
  | "specialist"
  | "urgent-care"
  | "er"
  | "inpatient"
  | "generic-rx"
  | "preferred-rx"
  | "specialty-rx"
  | "preventive"
  | "mental-health"
  | "deductible-ind"
  | "deductible-fam"
  | "oop-max-ind"
  | "oop-max-fam";

export type BuiltinCostKind =
  | "copay"
  | "coinsurance"
  | "amount"
  | "no-charge"
  | "deductible-then-coinsurance"
  | "text";

export interface CardSpecCostEntry {
  benefit: BuiltinBenefitType | Shc2InsuranceCardCodeableConcept;
  network: NetworkTier;
  kind: BuiltinCostKind;
  /** Exact USD dollars (e.g. 25, 12.5, 1500) for copay/amount, 0..=100 for coinsurance, 0 for no-charge/text. */
  value: number;
  note?: string;
}

export interface CardSpec {
  bundleIdentifier?: { system?: string; value: string };
  bundleTimestamp?: string;
  lastUpdated?: string;
  memberIdSystem?: string;
  member: {
    family: string;
    given: string[];
    birthDate: string;
    gender?: AdministrativeGender;
    memberId: string;
    subscriberId: string;
    relationship: SubscriberRelationship;
    subscriberName?: string;
  };
  payerName: string;
  payerId?: string;
  planName: string;
  planType: BuiltinPlanType | Shc2InsuranceCardCodeableConcept;
  groupNumber: string;
  groupName?: string;
  effectiveStart: string;
  effectiveEnd?: string;
  status: CoverageStatus;
  pharmacy?: {
    rxBin: string;
    rxPcn: string;
    rxGroup?: string;
    rxId?: string;
    pbmName?: string;
  };
  contacts?: {
    memberServicesPhone?: string;
    providerServicesPhone?: string;
    pharmacyHelpPhone?: string;
    behavioralHealthPhone?: string;
    nurseLinePhone?: string;
    claimsAddress?: string;
    payerWebsite?: string;
  };
  costSharing?: CardSpecCostEntry[];
  pcpName?: string;
  pcpPhone?: string;
  cardNote?: string;
  shlink?: ShlInput;
}

const PLAN_TYPE_META: Record<
  BuiltinPlanType,
  { disp: string; actCode: string; actDisp: string }
> = {
  ppo: { disp: "PPO", actCode: "PPO", actDisp: "preferred provider organization policy" },
  hmo: { disp: "HMO", actCode: "HMO", actDisp: "health maintenance organization policy" },
  epo: { disp: "EPO", actCode: "EHCPOL", actDisp: "extended healthcare" },
  pos: { disp: "POS", actCode: "POS", actDisp: "point of service policy" },
  hdhp: { disp: "HDHP", actCode: "HIP", actDisp: "health insurance plan policy" },
  "medicare-advantage": {
    disp: "Medicare Advantage",
    actCode: "MCPOL",
    actDisp: "managed care policy",
  },
  medicaid: { disp: "Medicaid", actCode: "SUBSIDIZ", actDisp: "subsidized health program" },
  tricare: { disp: "TRICARE", actCode: "MILITARY", actDisp: "military health program" },
  dental: { disp: "Dental", actCode: "DENTAL", actDisp: "dental care policy" },
  vision: { disp: "Vision", actCode: "VISPOL", actDisp: "vision care policy" },
};

const BENEFIT_ORDER: BuiltinBenefitType[] = [
  "pcp",
  "specialist",
  "urgent-care",
  "er",
  "inpatient",
  "generic-rx",
  "preferred-rx",
  "specialty-rx",
  "preventive",
  "mental-health",
  "deductible-ind",
  "deductible-fam",
  "oop-max-ind",
  "oop-max-fam",
];

const BENEFIT_DISPLAY: Record<BuiltinBenefitType, string> = {
  pcp: "Primary Care Visit",
  specialist: "Specialist Visit",
  "urgent-care": "Urgent Care",
  er: "Emergency Room",
  inpatient: "Inpatient Hospital",
  "generic-rx": "Generic Rx",
  "preferred-rx": "Preferred Brand Rx",
  "specialty-rx": "Specialty Rx",
  preventive: "Preventive Care",
  "mental-health": "Mental Health",
  "deductible-ind": "Individual Deductible",
  "deductible-fam": "Family Deductible",
  "oop-max-ind": "Individual Out-of-Pocket Maximum",
  "oop-max-fam": "Family Out-of-Pocket Maximum",
};

const REL_DISPLAY: Record<SubscriberRelationship, string> = {
  self: "Self",
  spouse: "Spouse",
  child: "Child",
  parent: "Parent",
  common: "Common Law Spouse",
  injured: "Injured Party",
  other: "Other",
};

const NET_ORDER: Record<NetworkTier, number> = {
  "in-network": 0,
  "out-of-network": 1,
  other: 2,
};

const NET_DISPLAY: Record<NetworkTier, string> = {
  "in-network": "In Network",
  "out-of-network": "Out of Network",
  other: "Other",
};

const KIND_DISPLAY: Record<BuiltinCostKind, string> = {
  copay: "Copay",
  coinsurance: "Coinsurance",
  amount: "Amount",
  "no-charge": "No Charge",
  "deductible-then-coinsurance": "Deductible then Coinsurance",
  text: "Text",
};

function isPlanLimit(b: BuiltinBenefitType | Shc2InsuranceCardCodeableConcept): boolean {
  return (
    typeof b === "string" &&
    (b === "deductible-ind" ||
      b === "deductible-fam" ||
      b === "oop-max-ind" ||
      b === "oop-max-fam")
  );
}

function cmpOptStr(a?: string, b?: string): number {
  if (!a && !b) return 0;
  if (!a) return -1;
  if (!b) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function cmpCC(a: Shc2InsuranceCardCodeableConcept, b: Shc2InsuranceCardCodeableConcept): number {
  const ca = a.coding ?? [];
  const cb = b.coding ?? [];
  const minN = Math.min(ca.length, cb.length);
  for (let i = 0; i < minN; i++) {
    const o =
      cmpOptStr(ca[i]!.system, cb[i]!.system) ||
      cmpOptStr(ca[i]!.code, cb[i]!.code) ||
      cmpOptStr(ca[i]!.display, cb[i]!.display);
    if (o !== 0) return o;
  }
  return ca.length - cb.length || cmpOptStr(a.text, b.text);
}

function cmpCostEntry(a: CardSpecCostEntry, b: CardSpecCostEntry): number {
  const ai = typeof a.benefit === "string" ? BENEFIT_ORDER.indexOf(a.benefit) : 15;
  const bi = typeof b.benefit === "string" ? BENEFIT_ORDER.indexOf(b.benefit) : 15;
  if (ai !== bi) return ai - bi;
  if (ai === 15) {
    const o = cmpCC(
      a.benefit as Shc2InsuranceCardCodeableConcept,
      b.benefit as Shc2InsuranceCardCodeableConcept,
    );
    if (o !== 0) return o;
  }
  return NET_ORDER[a.network] - NET_ORDER[b.network];
}

function sameBenefit(
  a: BuiltinBenefitType | Shc2InsuranceCardCodeableConcept,
  b: BuiltinBenefitType | Shc2InsuranceCardCodeableConcept,
): boolean {
  if (typeof a === "string" && typeof b === "string") return a === b;
  if (typeof a !== "string" && typeof b !== "string") return cmpCC(a, b) === 0;
  return false;
}

function formatDollarText(val: number): string {
  const cents = Math.round(val * 100);
  const dollars = Math.floor(cents / 100);
  const rem = cents % 100;
  return rem === 0 ? `$${dollars}` : `$${dollars}.${String(rem).padStart(2, "0")}`;
}

function normalizeMoneyValue(val: number): number {
  return Math.round(val * 100) / 100;
}

function formatC4dicCostString(e: CardSpecCostEntry): string {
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

function planTypeCC(
  pt: BuiltinPlanType | Shc2InsuranceCardCodeableConcept,
): Shc2InsuranceCardCodeableConcept {
  if (typeof pt !== "string") return structuredClone(pt);
  const m = PLAN_TYPE_META[pt];
  return {
    coding: [
      { system: CS_V3_ACT, code: m.actCode, display: m.actDisp },
      { system: CS_PLAN_TYPE, code: pt, display: m.disp },
    ],
    text: m.disp,
  };
}

function primaryBenefitCoding(
  b: BuiltinBenefitType,
  net: NetworkTier,
): { system: string; code: string; display?: string } | null {
  switch (b) {
    case "pcp":
      return { system: CS_COPAY_TYPE, code: "gpvisit", display: "GP Office Visit" };
    case "specialist":
      return { system: CS_COPAY_TYPE, code: "spvisit", display: "Specialist Office Visit" };
    case "urgent-care":
      return { system: CS_COPAY_TYPE, code: "urgentcare", display: "Urgent Care" };
    case "er":
      return { system: CS_COPAY_TYPE, code: "emergency", display: "Emergency" };
    case "inpatient":
      return { system: CS_COPAY_TYPE, code: "inpthosp", display: "Inpatient Hospital" };
    case "generic-rx":
      return { system: CS_USDF_DRUG_TIER, code: "generic", display: "Generic" };
    case "preferred-rx":
      return { system: CS_USDF_DRUG_TIER, code: "preferred-brand", display: "Preferred Brand" };
    case "specialty-rx":
      return { system: CS_USDF_DRUG_TIER, code: "specialty", display: "Specialty" };
    case "deductible-ind":
      if (net === "in-network")
        return {
          system: CS_C4DIC_COPAY_TYPE,
          code: "IndInDed",
          display: "Individual In Network Deductible",
        };
      if (net === "out-of-network")
        return {
          system: CS_C4DIC_COPAY_TYPE,
          code: "IndOutDed",
          display: "Invidual Out of Network Deductible",
        };
      return { system: CS_COPAY_TYPE, code: "deductible", display: "Deductible" };
    case "deductible-fam":
      if (net === "in-network")
        return {
          system: CS_C4DIC_COPAY_TYPE,
          code: "FamInDed",
          display: "Family In Network Deductible",
        };
      if (net === "out-of-network")
        return {
          system: CS_C4DIC_COPAY_TYPE,
          code: "FamOutDed",
          display: "Family Out of Network Deductible",
        };
      return { system: CS_COPAY_TYPE, code: "deductible", display: "Deductible" };
    case "oop-max-ind":
      if (net === "in-network")
        return {
          system: CS_C4DIC_COPAY_TYPE,
          code: "IndInMax",
          display: "Individual In Network Out of Pocket Maximum",
        };
      if (net === "out-of-network")
        return {
          system: CS_C4DIC_COPAY_TYPE,
          code: "IndOutMax",
          display: "Individual Out of Network Out of Pocket Maximum",
        };
      return { system: CS_COPAY_TYPE, code: "maxoutofpocket", display: "Maximum out of pocket" };
    case "oop-max-fam":
      if (net === "in-network")
        return {
          system: CS_C4DIC_COPAY_TYPE,
          code: "FamInMax",
          display: "Family In Network Out of Pocket Maximum",
        };
      if (net === "out-of-network")
        return {
          system: CS_C4DIC_COPAY_TYPE,
          code: "FamOutMax",
          display: "Family Out of Network Out of Pocket Maximum",
        };
      return { system: CS_COPAY_TYPE, code: "maxoutofpocket", display: "Maximum out of pocket" };
    default:
      return null;
  }
}

function benefitTypeCC(
  e: CardSpecCostEntry,
  includeNetInText: boolean,
): Shc2InsuranceCardCodeableConcept {
  if (typeof e.benefit !== "string") return structuredClone(e.benefit);
  const disp = BENEFIT_DISPLAY[e.benefit];
  const coding: { system: string; code: string; display?: string }[] = [];
  const prim = primaryBenefitCoding(e.benefit, e.network);
  if (prim) coding.push(prim);
  coding.push({ system: CS_BENEFIT_TYPE, code: e.benefit, display: disp });
  return {
    coding,
    text: includeNetInText ? `${disp} (${NET_DISPLAY[e.network]})` : disp,
  };
}

/**
 * Builds the canonical closed FHIR R4 `{ bundle, shlink? }` card-contents envelope matching
 * `insurance-card.wasm`'s `shc_decode` output byte-for-byte.
 */
export function buildInsuranceCardContents(spec: CardSpec): Shc2InsuranceCardContents {
  const lastUpdated = spec.lastUpdated ?? `${spec.effectiveStart}T00:00:00Z`;
  const memberIdSystem = spec.memberIdSystem ?? DEFAULT_MEMBER_ID_SYSTEM;
  const costs = [...(spec.costSharing ?? [])].sort(cmpCostEntry);

  let nextIdx = 3;
  const subIdx = spec.member.subscriberName ? nextIdx++ : null;
  const pcpIdx = spec.pcpName || spec.pcpPhone ? nextIdx++ : null;
  const planIdx = costs.length > 0 ? nextIdx++ : null;

  const entry: Shc2InsuranceCardBundleEntry[] = [];

  // 0: Patient
  const patient: any = {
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
        value: spec.member.memberId,
      },
    ],
    name: [{ family: spec.member.family, given: [...spec.member.given] }],
  };
  if (spec.member.gender) patient.gender = spec.member.gender;
  patient.birthDate = spec.member.birthDate;
  if (pcpIdx !== null) {
    patient.generalPractitioner = [{ reference: `resource:${pcpIdx}` }];
  }
  entry.push({ fullUrl: "resource:0", resource: patient });

  // 1: Organization
  const org: any = {
    resourceType: "Organization",
    id: "1",
    meta: {
      lastUpdated,
      profile: [SHC2_ORG_PROFILE, C4DIC_ORG_PROFILE],
    },
  };
  if (spec.payerId) {
    org.identifier = [
      {
        type: {
          coding: [{ system: CS_C4DIC_ID_TYPE, code: "payerid", display: "Payer ID" }],
        },
        value: spec.payerId,
      },
    ];
  }
  org.active = true;
  org.type = [{ coding: [{ system: CS_ORG_TYPE, code: "pay", display: "Payer" }] }];
  org.name = spec.payerName;

  const contacts: Shc2InsuranceCardOrgContact[] = [];
  const c = spec.contacts;
  if (c) {
    if (c.memberServicesPhone || c.payerWebsite) {
      const telecom: { system: "phone" | "url"; value: string; use: "work" }[] = [];
      if (c.memberServicesPhone) {
        telecom.push({ system: "phone", value: c.memberServicesPhone, use: "work" });
      }
      if (c.payerWebsite) {
        telecom.push({ system: "url", value: c.payerWebsite, use: "work" });
      }
      contacts.push({
        purpose: {
          coding: [{ system: CS_CONTACT_ENTITY, code: "PATINF", display: "Patient" }],
        },
        telecom,
      });
    }
    if (c.providerServicesPhone) {
      contacts.push({
        purpose: {
          coding: [
            { system: CS_C4DIC_CONTACT_TYPE, code: "provider", display: "Provider Service" },
          ],
        },
        telecom: [{ system: "phone", value: c.providerServicesPhone, use: "work" }],
      });
    }
    if (c.pharmacyHelpPhone) {
      contacts.push({
        purpose: {
          coding: [{ system: CS_C4DIC_CONTACT_TYPE, code: "pharma", display: "Pharmacists" }],
        },
        telecom: [{ system: "phone", value: c.pharmacyHelpPhone, use: "work" }],
      });
    }
    if (c.behavioralHealthPhone) {
      contacts.push({
        purpose: {
          coding: [
            {
              system: CS_CONTACT_PURPOSE,
              code: "behavioral-health",
              display: "Behavioral Health",
            },
          ],
        },
        telecom: [{ system: "phone", value: c.behavioralHealthPhone, use: "work" }],
      });
    }
    if (c.nurseLinePhone) {
      contacts.push({
        purpose: {
          coding: [
            { system: CS_C4DIC_CONTACT_TYPE, code: "virtual", display: "Virtual Care Services" },
          ],
        },
        telecom: [{ system: "phone", value: c.nurseLinePhone, use: "work" }],
      });
    }
    if (c.claimsAddress) {
      contacts.push({
        purpose: {
          coding: [{ system: CS_CONTACT_ENTITY, code: "PAYOR", display: "Payor" }],
        },
        address: { use: "billing", type: "postal", text: c.claimsAddress },
      });
    }
  }
  if (contacts.length > 0) org.contact = contacts;
  entry.push({ fullUrl: "resource:1", resource: org });

  // 2: Coverage
  const cov: any = {
    resourceType: "Coverage",
    id: "2",
    meta: {
      lastUpdated,
      profile: [SHC2_COV_PROFILE, C4DIC_COV_PROFILE],
    },
  };
  if (spec.cardNote) {
    cov.extension = [
      {
        url: EXT_C4DIC_ADDL_CARD_INFO,
        valueAnnotation: { text: spec.cardNote },
      },
    ];
  }
  cov.identifier = [
    {
      type: {
        coding: [{ system: CS_V2_0203, code: "MB", display: "Member Number" }],
      },
      system: memberIdSystem,
      value: spec.member.memberId,
      assigner: { reference: "resource:1" },
    },
  ];
  cov.status = spec.status;
  cov.type = planTypeCC(spec.planType);
  cov.subscriber = { reference: `resource:${subIdx ?? 0}` };
  cov.subscriberId = spec.member.subscriberId;
  cov.beneficiary = { reference: "resource:0" };
  cov.relationship = {
    coding: [
      {
        system: CS_SUB_REL,
        code: spec.member.relationship,
        display: REL_DISPLAY[spec.member.relationship],
      },
    ],
  };
  cov.period = spec.effectiveEnd
    ? { start: spec.effectiveStart, end: spec.effectiveEnd }
    : { start: spec.effectiveStart };
  cov.payor = [{ reference: "resource:1" }];

  const classes: any[] = [
    {
      type: { coding: [{ system: CS_COV_CLASS, code: "group", display: "Group" }] },
      value: spec.groupNumber,
      ...(spec.groupName ? { name: spec.groupName } : {}),
    },
    {
      type: { coding: [{ system: CS_COV_CLASS, code: "plan", display: "Plan" }] },
      value: spec.planName,
    },
  ];
  if (spec.pharmacy) {
    classes.push({
      type: { coding: [{ system: CS_COV_CLASS, code: "rxbin", display: "RX BIN" }] },
      value: spec.pharmacy.rxBin,
      ...(spec.pharmacy.pbmName ? { name: spec.pharmacy.pbmName } : {}),
    });
    classes.push({
      type: { coding: [{ system: CS_COV_CLASS, code: "rxpcn", display: "RX PCN" }] },
      value: spec.pharmacy.rxPcn,
    });
    if (spec.pharmacy.rxGroup) {
      classes.push({
        type: { coding: [{ system: CS_COV_CLASS, code: "rxgroup", display: "RX Group" }] },
        value: spec.pharmacy.rxGroup,
      });
    }
    if (spec.pharmacy.rxId) {
      classes.push({
        type: { coding: [{ system: CS_COV_CLASS, code: "rxid", display: "RX Id" }] },
        value: spec.pharmacy.rxId,
      });
    }
  }
  cov.class = classes;

  if (costs.length > 0) {
    const ctb: Shc2InsuranceCardCostToBeneficiary[] = costs.map((e) => {
      const directMoney = (e.kind === "copay" || e.kind === "amount") && !e.note;
      return {
        type: benefitTypeCC(e, isPlanLimit(e.benefit)),
        valueMoney: directMoney
          ? { value: normalizeMoneyValue(e.value), currency: "USD" }
          : {
              extension: [
                {
                  url: EXT_C4DIC_COST_STRING,
                  valueString: formatC4dicCostString(e),
                },
              ],
            },
      };
    });
    cov.costToBeneficiary = ctb;
  }
  entry.push({ fullUrl: "resource:2", resource: cov });

  // Optional RelatedPerson
  if (subIdx !== null && spec.member.subscriberName) {
    entry.push({
      fullUrl: `resource:${subIdx}`,
      resource: {
        resourceType: "RelatedPerson",
        id: String(subIdx),
        meta: { profile: [SHC2_SUBSCRIBER_PROFILE] },
        patient: { reference: "resource:0" },
        name: [{ text: spec.member.subscriberName }],
      },
    });
  }

  // Optional Practitioner (PCP)
  if (pcpIdx !== null) {
    const pcp: any = {
      resourceType: "Practitioner",
      id: String(pcpIdx),
      meta: { profile: [SHC2_PCP_PROFILE] },
    };
    if (spec.pcpName) pcp.name = [{ text: spec.pcpName }];
    if (spec.pcpPhone) {
      pcp.telecom = [{ system: "phone", value: spec.pcpPhone, use: "work" }];
    }
    entry.push({ fullUrl: `resource:${pcpIdx}`, resource: pcp });
  }

  // Optional InsurancePlan
  if (planIdx !== null) {
    const generalCost: Shc2InsuranceCardGeneralCost[] = [];
    for (const e of costs) {
      if (!isPlanLimit(e.benefit)) continue;
      const nDisp = NET_DISPLAY[e.network];
      generalCost.push({
        type: benefitTypeCC(e, true),
        cost: {
          value: e.kind === "no-charge" ? 0 : normalizeMoneyValue(e.value),
          currency: "USD",
        },
        comment: e.note ? `${nDisp}; ${e.note}` : nDisp,
      });
    }

    const specificCost: Shc2InsuranceCardSpecificCost[] = [];
    const catDefs: { code: "medical" | "pharmacy" | "other"; disp: string; match: (e: CardSpecCostEntry) => boolean }[] = [
      {
        code: "medical",
        disp: "Medical",
        match: (e) =>
          typeof e.benefit === "string" &&
          ["pcp", "specialist", "urgent-care", "er", "inpatient", "preventive", "mental-health"].includes(
            e.benefit,
          ),
      },
      {
        code: "pharmacy",
        disp: "Pharmacy",
        match: (e) =>
          typeof e.benefit === "string" &&
          ["generic-rx", "preferred-rx", "specialty-rx"].includes(e.benefit),
      },
      {
        code: "other",
        disp: "Other",
        match: (e) => typeof e.benefit !== "string",
      },
    ];

    for (const cat of catDefs) {
      const catEntries = costs.filter(cat.match);
      if (catEntries.length === 0) continue;
      const benefits: Shc2InsuranceCardSpecificCost["benefit"] = [];
      let i = 0;
      while (i < catEntries.length) {
        const first = catEntries[i]!;
        const group: CardSpecCostEntry[] = [first];
        i++;
        while (i < catEntries.length && sameBenefit(first.benefit, catEntries[i]!.benefit)) {
          group.push(catEntries[i]!);
          i++;
        }
        benefits.push({
          type:
            typeof first.benefit === "string"
              ? {
                  coding: [
                    {
                      system: CS_BENEFIT_TYPE,
                      code: first.benefit,
                      display: BENEFIT_DISPLAY[first.benefit],
                    },
                  ],
                }
              : structuredClone(first.benefit),
          cost: group.map((ce) => {
            const isPct = ce.kind === "coinsurance" || ce.kind === "deductible-then-coinsurance";
            return {
              type: {
                coding: [
                  {
                    system: CS_COST_KIND,
                    code: ce.kind,
                    display: KIND_DISPLAY[ce.kind],
                  },
                ],
              },
              applicability: {
                coding: [
                  {
                    system: CS_APPLICABILITY,
                    code: ce.network,
                    display: NET_DISPLAY[ce.network],
                  },
                ],
              },
              ...(ce.note ? { qualifiers: [{ text: ce.note }] } : {}),
              ...(ce.kind !== "text"
                ? {
                    value: isPct
                      ? { value: ce.value, unit: "%", system: CS_UCUM, code: "%" }
                      : {
                          value: ce.kind === "no-charge" ? 0 : normalizeMoneyValue(ce.value),
                          unit: "USD",
                          system: CS_ISO_4217,
                          code: "USD",
                        },
                  }
                : {}),
            };
          }),
        });
      }
      specificCost.push({
        category: {
          coding: [{ system: CS_BENEFIT_CAT, code: cat.code, display: cat.disp }],
          text: cat.disp,
        },
        benefit: benefits,
      });
    }

    const planDetail: any = {
      identifier: [{ value: spec.groupNumber }],
      type: planTypeCC(spec.planType),
    };
    if (generalCost.length > 0) planDetail.generalCost = generalCost;
    if (specificCost.length > 0) planDetail.specificCost = specificCost;

    entry.push({
      fullUrl: `resource:${planIdx}`,
      resource: {
        resourceType: "InsurancePlan",
        id: String(planIdx),
        meta: { profile: [SHC2_PLAN_PROFILE] },
        status:
          spec.status === "active" ? "active" : spec.status === "draft" ? "draft" : "retired",
        type: [planTypeCC(spec.planType)],
        name: spec.planName,
        period: spec.effectiveEnd
          ? { start: spec.effectiveStart, end: spec.effectiveEnd }
          : { start: spec.effectiveStart },
        ownedBy: { reference: "resource:1" },
        plan: [planDetail],
      },
    });
  }

  const bundle: Shc2InsuranceCardBundle = {
    resourceType: "Bundle",
    meta: { profile: [SHC2_BUNDLE_PROFILE] },
    ...(spec.bundleIdentifier ? { identifier: spec.bundleIdentifier } : {}),
    type: "collection",
    ...(spec.bundleTimestamp ? { timestamp: spec.bundleTimestamp } : {}),
    entry,
  };

  if (spec.shlink) {
    const shl: ShlInput = { url: spec.shlink.url, key: spec.shlink.key };
    if (spec.shlink.exp !== undefined) shl.exp = spec.shlink.exp;
    if (spec.shlink.flag !== undefined) shl.flag = spec.shlink.flag;
    if (spec.shlink.label !== undefined) shl.label = spec.shlink.label;
    if (spec.shlink.v !== undefined) shl.v = spec.shlink.v;
    return { bundle, shlink: shl };
  }
  return { bundle };
}
