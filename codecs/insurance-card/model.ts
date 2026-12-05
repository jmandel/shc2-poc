/**
 * model.ts — Reference FHIR R4 Bundle builder (`toBundle`, `toDecodedOutput`) and lossless
 * lifter (`fromBundle`) for `insurance-card`, matching `insurance-card.wasm` byte-for-byte.
 */

import type {
  AdministrativeGender,
  BenefitType,
  CostSharingEntry,
  CostSharingKind,
  CoverageStatus,
  DecodedInsuranceCardOutput,
  FhirBundle,
  InsuranceCard,
  NetworkTier,
  PayerContacts,
  PharmacyRouting,
  PlanType,
  ShLink,
  SubscriberRelationship,
} from "./model.d.ts";

const C4DIC_PATIENT_PROFILE =
  "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Patient";
const C4DIC_ORG_PROFILE =
  "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Organization";
const C4DIC_COV_PROFILE =
  "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-Coverage";

const CS_V2_0203 = "http://terminology.hl7.org/CodeSystem/v2-0203";
const CS_ORG_TYPE = "http://terminology.hl7.org/CodeSystem/organization-type";
const CS_C4DIC_ID_TYPE = "http://hl7.org/fhir/us/insurance-card/CodeSystem/C4DICIdentifierType";
const CS_V3_ACT = "http://terminology.hl7.org/CodeSystem/v3-ActCode";
const CS_SUB_REL = "http://terminology.hl7.org/CodeSystem/subscriber-relationship";
const CS_COV_CLASS = "http://terminology.hl7.org/CodeSystem/coverage-class";
const CS_COPAY_TYPE = "http://terminology.hl7.org/CodeSystem/coverage-copay-type";
const CS_APPLICABILITY = "http://terminology.hl7.org/CodeSystem/applicability";
const CS_UCUM = "http://unitsofmeasure.org";
const CS_ISO_4217 = "urn:iso:std:iso:4217";

const CS_PLAN_TYPE = "https://lab.smarthealth.cards/CodeSystem/insurance-plan-type";
const CS_BENEFIT_TYPE = "https://lab.smarthealth.cards/CodeSystem/insurance-benefit-type";
const CS_BENEFIT_CAT = "https://lab.smarthealth.cards/CodeSystem/insurance-benefit-category";
const CS_COST_KIND = "https://lab.smarthealth.cards/CodeSystem/insurance-cost-kind";

const EXT_CONTACT_ROLE =
  "https://lab.smarthealth.cards/StructureDefinition/insurance-contact-role";
const EXT_SUBSCRIBER_NAME =
  "https://lab.smarthealth.cards/StructureDefinition/insurance-subscriber-name";
const EXT_PBM_NAME = "https://lab.smarthealth.cards/StructureDefinition/insurance-pbm-name";
const EXT_PCP = "https://lab.smarthealth.cards/StructureDefinition/insurance-pcp";
const EXT_CARD_NOTE = "https://lab.smarthealth.cards/StructureDefinition/insurance-card-note";
const EXT_COST_NETWORK =
  "https://lab.smarthealth.cards/StructureDefinition/insurance-cost-network";
const EXT_COST_KIND = "https://lab.smarthealth.cards/StructureDefinition/insurance-cost-kind";
const EXT_COST_NOTE = "https://lab.smarthealth.cards/StructureDefinition/insurance-cost-note";

const PLAN_TYPE_META: Record<
  PlanType,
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
  vision: { disp: "Vision", actCode: "VISIONPOL", actDisp: "vision care policy" },
};

const BENEFIT_ORDER: BenefitType[] = [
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

const BENEFIT_META: Record<
  BenefitType,
  { idx: number; disp: string; stdCode?: string; stdDisp?: string }
> = {
  pcp: { idx: 0, disp: "Primary Care Visit", stdCode: "gpvisit", stdDisp: "GP Office Visit" },
  specialist: {
    idx: 1,
    disp: "Specialist Visit",
    stdCode: "spvisit",
    stdDisp: "Specialist Office Visit",
  },
  "urgent-care": { idx: 2, disp: "Urgent Care", stdCode: "urgentcare", stdDisp: "Urgent Care" },
  er: { idx: 3, disp: "Emergency Room", stdCode: "emergency", stdDisp: "Emergency" },
  inpatient: {
    idx: 4,
    disp: "Inpatient Hospital",
    stdCode: "inpthosp",
    stdDisp: "Inpatient Hospital",
  },
  "generic-rx": { idx: 5, disp: "Generic Rx" },
  "preferred-rx": { idx: 6, disp: "Preferred Brand Rx" },
  "specialty-rx": { idx: 7, disp: "Specialty Rx" },
  preventive: { idx: 8, disp: "Preventive Care" },
  "mental-health": { idx: 9, disp: "Mental Health" },
  "deductible-ind": {
    idx: 10,
    disp: "Individual Deductible",
    stdCode: "deductible",
    stdDisp: "Deductible",
  },
  "deductible-fam": {
    idx: 11,
    disp: "Family Deductible",
    stdCode: "deductible",
    stdDisp: "Deductible",
  },
  "oop-max-ind": {
    idx: 12,
    disp: "Individual Out-of-Pocket Maximum",
    stdCode: "maxoutofpocket",
    stdDisp: "Maximum out of pocket",
  },
  "oop-max-fam": {
    idx: 13,
    disp: "Family Out-of-Pocket Maximum",
    stdCode: "maxoutofpocket",
    stdDisp: "Maximum out of pocket",
  },
};

const REL_DISP: Record<SubscriberRelationship, string> = {
  self: "Self",
  spouse: "Spouse",
  child: "Child",
  other: "Other",
};

const COST_KIND_DISP: Record<CostSharingKind, string> = {
  "copay-cents": "Copay",
  "coinsurance-pct": "Coinsurance",
  "amount-dollars": "Amount",
  "no-charge": "No Charge",
  "deductible-then-coinsurance": "Deductible then Coinsurance",
};

function centsToNumber(cents: number): number {
  return Number((cents / 100).toFixed(2));
}

function planTypeCC(planType: PlanType) {
  const m = PLAN_TYPE_META[planType];
  return {
    coding: [
      { system: CS_V3_ACT, code: m.actCode, display: m.actDisp },
      { system: CS_PLAN_TYPE, code: planType, display: m.disp },
    ],
    text: m.disp,
  };
}

function sortCostSharing(entries: CostSharingEntry[] | undefined): CostSharingEntry[] {
  if (!entries || entries.length === 0) return [];
  return [...entries].sort((a, b) => {
    const ka = (BENEFIT_META[a.benefit].idx << 1) | (a.network === "out-of-network" ? 1 : 0);
    const kb = (BENEFIT_META[b.benefit].idx << 1) | (b.network === "out-of-network" ? 1 : 0);
    return ka - kb;
  });
}

function emitsInsurancePlan(sorted: CostSharingEntry[]): boolean {
  return sorted.some((e) => BENEFIT_META[e.benefit].idx >= 4 || e.network === "out-of-network");
}

function costValueQuantity(e: CostSharingEntry) {
  if (e.kind === "copay-cents") {
    return { value: centsToNumber(e.value), unit: "USD", system: CS_ISO_4217, code: "USD" };
  }
  if (e.kind === "amount-dollars") {
    return { value: e.value, unit: "USD", system: CS_ISO_4217, code: "USD" };
  }
  if (e.kind === "no-charge") {
    return { value: 0, unit: "USD", system: CS_ISO_4217, code: "USD" };
  }
  return { value: e.value, unit: "%", system: CS_UCUM, code: "%" };
}

/** Deterministically maps an `InsuranceCard` to its exact FHIR R4 `Bundle` (byte-for-byte parity with WASM). */
export function toBundle(card: InsuranceCard): FhirBundle {
  const entry: FhirBundle["entry"] = [];

  // resource:0 — Patient
  const patient: Record<string, unknown> = {
    resourceType: "Patient",
    id: "0",
    meta: { profile: [C4DIC_PATIENT_PROFILE] },
    identifier: [
      {
        type: {
          coding: [{ system: CS_V2_0203, code: "MB", display: "Member Number" }],
        },
        value: card.member.memberId,
      },
    ],
    name: [{ family: card.member.family, given: [...card.member.given] }],
  };
  if (card.member.gender !== undefined) {
    patient.gender = card.member.gender;
  }
  patient.birthDate = card.member.birthDate;
  entry.push({ fullUrl: "resource:0", resource: patient });

  // resource:1 — Organization (Payer)
  const org: Record<string, unknown> = {
    resourceType: "Organization",
    id: "1",
    meta: { profile: [C4DIC_ORG_PROFILE] },
  };
  if (card.payerId !== undefined) {
    org.identifier = [
      {
        type: {
          coding: [{ system: CS_C4DIC_ID_TYPE, code: "payerid", display: "Payer ID" }],
        },
        value: card.payerId,
      },
    ];
  }
  org.active = true;
  org.type = [{ coding: [{ system: CS_ORG_TYPE, code: "pay", display: "Payer" }] }];
  org.name = card.payerName;

  if (card.contacts) {
    const c = card.contacts;
    const telecom: Record<string, unknown>[] = [];
    const addTel = (role: string, system: "phone" | "url", value?: string) => {
      if (value !== undefined) {
        telecom.push({
          extension: [{ url: EXT_CONTACT_ROLE, valueCode: role }],
          system,
          value,
          use: "work",
        });
      }
    };
    addTel("member-services", "phone", c.memberServicesPhone);
    addTel("provider-services", "phone", c.providerServicesPhone);
    addTel("pharmacy-help", "phone", c.pharmacyHelpPhone);
    addTel("behavioral-health", "phone", c.behavioralHealthPhone);
    addTel("nurse-line", "phone", c.nurseLinePhone);
    addTel("payer-website", "url", c.payerWebsite);
    if (telecom.length > 0) org.telecom = telecom;
    if (c.claimsAddress !== undefined) {
      org.address = [{ use: "billing", text: c.claimsAddress }];
    }
  }
  entry.push({ fullUrl: "resource:1", resource: org });

  // resource:2 — Coverage (C4DIC-Coverage)
  const cov: Record<string, unknown> = {
    resourceType: "Coverage",
    id: "2",
    meta: { profile: [C4DIC_COV_PROFILE] },
  };
  const covExt: Record<string, unknown>[] = [];
  if (card.member.subscriberName !== undefined) {
    covExt.push({ url: EXT_SUBSCRIBER_NAME, valueString: card.member.subscriberName });
  }
  if (card.pharmacy?.pbmName !== undefined) {
    covExt.push({ url: EXT_PBM_NAME, valueString: card.pharmacy.pbmName });
  }
  if (card.pcpName !== undefined || card.pcpPhone !== undefined) {
    const sub: Record<string, unknown>[] = [];
    if (card.pcpName !== undefined) sub.push({ url: "name", valueString: card.pcpName });
    if (card.pcpPhone !== undefined) sub.push({ url: "phone", valueString: card.pcpPhone });
    covExt.push({ url: EXT_PCP, extension: sub });
  }
  if (card.cardNote !== undefined) {
    covExt.push({ url: EXT_CARD_NOTE, valueString: card.cardNote });
  }
  if (covExt.length > 0) cov.extension = covExt;

  cov.status = card.status;
  cov.type = planTypeCC(card.planType);
  cov.subscriberId = card.member.subscriberId;
  cov.beneficiary = { reference: "resource:0" };
  cov.relationship = {
    coding: [
      {
        system: CS_SUB_REL,
        code: card.member.relationship,
        display: REL_DISP[card.member.relationship],
      },
    ],
  };
  const period: Record<string, unknown> = { start: card.effectiveStart };
  if (card.effectiveEnd !== undefined) period.end = card.effectiveEnd;
  cov.period = period;
  cov.payor = [{ reference: "resource:1" }];

  const classes: Record<string, unknown>[] = [];
  const addCls = (code: string, display: string, value: string, name?: string) => {
    const item: Record<string, unknown> = {
      type: { coding: [{ system: CS_COV_CLASS, code, display }] },
      value,
    };
    if (name !== undefined) item.name = name;
    classes.push(item);
  };
  addCls("group", "Group", card.groupNumber, card.groupName);
  addCls("plan", "Plan", card.planName);
  if (card.pharmacy) {
    addCls("rxbin", "RX BIN", card.pharmacy.rxBin);
    addCls("rxpcn", "RX PCN", card.pharmacy.rxPcn);
    addCls("rxgroup", "RX Group", card.pharmacy.rxGroup);
    if (card.pharmacy.rxId !== undefined) {
      addCls("rxid", "RX Id", card.pharmacy.rxId);
    }
  }
  cov.class = classes;

  const sortedCost = sortCostSharing(card.costSharing);
  if (sortedCost.length > 0) {
    cov.costToBeneficiary = sortedCost.map((e) => {
      const bm = BENEFIT_META[e.benefit];
      const exts: Record<string, unknown>[] = [
        { url: EXT_COST_NETWORK, valueCode: e.network },
        { url: EXT_COST_KIND, valueCode: e.kind },
      ];
      if (e.note !== undefined) exts.push({ url: EXT_COST_NOTE, valueString: e.note });
      const coding: Record<string, unknown>[] = [];
      if (bm.stdCode && bm.stdDisp) {
        coding.push({ system: CS_COPAY_TYPE, code: bm.stdCode, display: bm.stdDisp });
      }
      coding.push({ system: CS_BENEFIT_TYPE, code: e.benefit, display: bm.disp });

      const item: Record<string, unknown> = {
        extension: exts,
        type: { coding, text: bm.disp },
      };
      if (e.kind === "copay-cents") {
        item.valueMoney = { value: centsToNumber(e.value), currency: "USD" };
      } else if (e.kind === "amount-dollars") {
        item.valueMoney = { value: e.value, currency: "USD" };
      } else if (e.kind === "no-charge") {
        item.valueMoney = { value: 0, currency: "USD" };
      } else {
        item.valueQuantity = { value: e.value, unit: "%", system: CS_UCUM, code: "%" };
      }
      return item;
    });
  }
  entry.push({ fullUrl: "resource:2", resource: cov });

  // resource:3 — Optional InsurancePlan (SBC Benefit Cost-Sharing Summary)
  if (emitsInsurancePlan(sortedCost)) {
    const planObj: Record<string, unknown> = {
      identifier: [{ value: card.groupNumber }],
      type: planTypeCC(card.planType),
    };

    const generalEntries = sortedCost.filter((e) => BENEFIT_META[e.benefit].idx >= 10);
    if (generalEntries.length > 0) {
      planObj.generalCost = generalEntries.map((e) => {
        const bm = BENEFIT_META[e.benefit];
        const nDisp = e.network === "in-network" ? "In Network" : "Out of Network";
        const g: Record<string, unknown> = {
          type: {
            coding: [{ system: CS_BENEFIT_TYPE, code: e.benefit, display: bm.disp }],
            text: `${bm.disp} (${nDisp})`,
          },
        };
        if (e.kind === "copay-cents" || e.kind === "amount-dollars" || e.kind === "no-charge") {
          g.cost = {
            value:
              e.kind === "copay-cents"
                ? centsToNumber(e.value)
                : e.kind === "amount-dollars"
                  ? e.value
                  : 0,
            currency: "USD",
          };
        }
        g.comment = e.note !== undefined ? `${nDisp}; ${e.note}` : nDisp;
        return g;
      });
    }

    const specificEntries = sortedCost.filter((e) => BENEFIT_META[e.benefit].idx < 10);
    if (specificEntries.length > 0) {
      const specificCost: Record<string, unknown>[] = [];
      for (const isPharm of [false, true]) {
        const catEntries = specificEntries.filter((e) => {
          const idx = BENEFIT_META[e.benefit].idx;
          return isPharm ? idx >= 5 && idx <= 7 : idx <= 4 || idx === 8 || idx === 9;
        });
        if (catEntries.length === 0) continue;
        const benefits: Record<string, unknown>[] = [];
        let i = 0;
        while (i < catEntries.length) {
          const ben = catEntries[i]!.benefit;
          const bm = BENEFIT_META[ben];
          const costs: Record<string, unknown>[] = [];
          while (i < catEntries.length && catEntries[i]!.benefit === ben) {
            const ce = catEntries[i]!;
            const nDisp = ce.network === "in-network" ? "In Network" : "Out of Network";
            const cItem: Record<string, unknown> = {
              type: {
                coding: [
                  { system: CS_COST_KIND, code: ce.kind, display: COST_KIND_DISP[ce.kind] },
                ],
              },
              applicability: {
                coding: [{ system: CS_APPLICABILITY, code: ce.network, display: nDisp }],
              },
            };
            if (ce.note !== undefined) {
              cItem.qualifiers = [{ text: ce.note }];
            }
            cItem.value = costValueQuantity(ce);
            costs.push(cItem);
            i++;
          }
          benefits.push({
            type: { coding: [{ system: CS_BENEFIT_TYPE, code: ben, display: bm.disp }] },
            cost: costs,
          });
        }
        specificCost.push({
          category: {
            coding: [
              {
                system: CS_BENEFIT_CAT,
                code: isPharm ? "pharmacy" : "medical",
                display: isPharm ? "Pharmacy" : "Medical",
              },
            ],
            text: isPharm ? "Pharmacy" : "Medical",
          },
          benefit: benefits,
        });
      }
      planObj.specificCost = specificCost;
    }

    const planPeriod: Record<string, unknown> = { start: card.effectiveStart };
    if (card.effectiveEnd !== undefined) planPeriod.end = card.effectiveEnd;

    const insPlan: Record<string, unknown> = {
      resourceType: "InsurancePlan",
      id: "3",
      status: card.status === "active" ? "active" : "retired",
      type: [planTypeCC(card.planType)],
      name: card.planName,
      period: planPeriod,
      ownedBy: { reference: "resource:1" },
      plan: [planObj],
    };
    entry.push({ fullUrl: "resource:3", resource: insPlan });
  }

  return { resourceType: "Bundle", type: "collection", entry };
}

/** Produces the exact top-level decoded JSON structure (`Bundle` or `{ bundle, shlink }`). */
export function toDecodedOutput(card: InsuranceCard): DecodedInsuranceCardOutput {
  const bundle = toBundle(card);
  if (!card.shlink) return bundle;
  const shlink: ShLink = { url: card.shlink.url, key: card.shlink.key };
  if (card.shlink.exp !== undefined) shlink.exp = card.shlink.exp;
  if (card.shlink.flag !== undefined) shlink.flag = card.shlink.flag;
  if (card.shlink.label !== undefined) shlink.label = card.shlink.label;
  return { bundle, shlink };
}

/** Losslessly lifts a decoded FHIR R4 `Bundle` (and optional `shlink`) back into a canonical `InsuranceCard`. */
export function fromBundle(bundle: FhirBundle, shlink?: ShLink): InsuranceCard {
  const patient = bundle.entry.find((e) => e.resource.resourceType === "Patient")?.resource as any;
  const org = bundle.entry.find((e) => e.resource.resourceType === "Organization")?.resource as any;
  const cov = bundle.entry.find((e) => e.resource.resourceType === "Coverage")?.resource as any;
  if (!patient || !org || !cov) {
    throw new Error("Bundle missing required Patient, Organization, or Coverage resource");
  }

  const findExt = (exts: any[] | undefined, url: string) =>
    exts?.find((x: any) => x.url === url);

  const member: InsuranceCard["member"] = {
    family: patient.name[0].family,
    given: [...patient.name[0].given],
    birthDate: patient.birthDate,
    memberId: patient.identifier[0].value,
    subscriberId: cov.subscriberId,
    relationship: cov.relationship.coding[0].code as SubscriberRelationship,
  };
  if (patient.gender !== undefined) {
    member.gender = patient.gender as AdministrativeGender;
  }
  const subNameExt = findExt(cov.extension, EXT_SUBSCRIBER_NAME);
  if (subNameExt?.valueString !== undefined) {
    member.subscriberName = subNameExt.valueString;
  }

  const planCoding = cov.type.coding.find((c: any) => c.system === CS_PLAN_TYPE);
  const planType = planCoding.code as PlanType;

  const findClass = (code: string) =>
    (cov.class as any[]).find((c) => c.type?.coding?.[0]?.code === code);
  const groupCls = findClass("group");
  const planCls = findClass("plan");

  const card: InsuranceCard = {
    member,
    payerName: org.name,
    planName: planCls.value,
    planType,
    groupNumber: groupCls.value,
    effectiveStart: cov.period.start,
    status: cov.status as CoverageStatus,
  };

  if (org.identifier?.[0]?.value !== undefined) {
    card.payerId = org.identifier[0].value;
  }
  if (groupCls.name !== undefined) {
    card.groupName = groupCls.name;
  }
  if (cov.period.end !== undefined) {
    card.effectiveEnd = cov.period.end;
  }

  // Pharmacy
  const rxbinCls = findClass("rxbin");
  if (rxbinCls) {
    const pharmacy: PharmacyRouting = {
      rxBin: rxbinCls.value,
      rxPcn: findClass("rxpcn").value,
      rxGroup: findClass("rxgroup").value,
    };
    const rxidCls = findClass("rxid");
    if (rxidCls) pharmacy.rxId = rxidCls.value;
    const pbmExt = findExt(cov.extension, EXT_PBM_NAME);
    if (pbmExt?.valueString !== undefined) pharmacy.pbmName = pbmExt.valueString;
    card.pharmacy = pharmacy;
  }

  // Contacts
  const contacts: PayerContacts = {};
  let hasContacts = false;
  if (Array.isArray(org.telecom)) {
    for (const t of org.telecom) {
      const role = findExt(t.extension, EXT_CONTACT_ROLE)?.valueCode;
      if (role === "member-services") contacts.memberServicesPhone = t.value;
      else if (role === "provider-services") contacts.providerServicesPhone = t.value;
      else if (role === "pharmacy-help") contacts.pharmacyHelpPhone = t.value;
      else if (role === "behavioral-health") contacts.behavioralHealthPhone = t.value;
      else if (role === "nurse-line") contacts.nurseLinePhone = t.value;
      else if (role === "payer-website") contacts.payerWebsite = t.value;
      hasContacts = true;
    }
  }
  if (org.address?.[0]?.text !== undefined) {
    contacts.claimsAddress = org.address[0].text;
    hasContacts = true;
  }
  if (hasContacts) card.contacts = contacts;

  // Cost-Sharing
  if (Array.isArray(cov.costToBeneficiary) && cov.costToBeneficiary.length > 0) {
    card.costSharing = cov.costToBeneficiary.map((c: any): CostSharingEntry => {
      const bCoding = c.type.coding.find((x: any) => x.system === CS_BENEFIT_TYPE);
      const benefit = bCoding.code as BenefitType;
      const network = findExt(c.extension, EXT_COST_NETWORK).valueCode as NetworkTier;
      const kind = findExt(c.extension, EXT_COST_KIND).valueCode as CostSharingKind;
      const note = findExt(c.extension, EXT_COST_NOTE)?.valueString as string | undefined;
      let value = 0;
      if (kind === "copay-cents") {
        value = Math.round(c.valueMoney.value * 100);
      } else if (kind === "amount-dollars") {
        value = c.valueMoney.value;
      } else if (kind === "no-charge") {
        value = 0;
      } else {
        value = c.valueQuantity.value;
      }
      const entry: CostSharingEntry = { benefit, network, kind, value };
      if (note !== undefined) entry.note = note;
      return entry;
    });
  }

  // PCP & Card note
  const pcpExt = findExt(cov.extension, EXT_PCP);
  if (pcpExt?.extension) {
    const nm = findExt(pcpExt.extension, "name")?.valueString;
    const ph = findExt(pcpExt.extension, "phone")?.valueString;
    if (nm !== undefined) card.pcpName = nm;
    if (ph !== undefined) card.pcpPhone = ph;
  }
  const noteExt = findExt(cov.extension, EXT_CARD_NOTE);
  if (noteExt?.valueString !== undefined) {
    card.cardNote = noteExt.valueString;
  }

  if (shlink) {
    const copy: ShLink = { url: shlink.url, key: shlink.key };
    if (shlink.exp !== undefined) copy.exp = shlink.exp;
    if (shlink.flag !== undefined) copy.flag = shlink.flag;
    if (shlink.label !== undefined) copy.label = shlink.label;
    card.shlink = copy;
  }

  return card;
}

export { BENEFIT_ORDER };
