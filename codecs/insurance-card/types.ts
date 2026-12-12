/**
 * Internal TypeScript types for the insurance-card Pack's Compose helpers and tests (from-bundle.ts, budget.ts,
 * test helpers). Not a published contract: cards made with this Pack carry plain FHIR R4 Bundles,
 * and the closed FHIR profiles in profiles/ define what those Bundles may hold.
 */

export interface Shc2InsuranceCardContents {
  bundle: Shc2InsuranceCardBundle;
  shlink?: ShlInput;
}

export interface Shc2InsuranceCardBundle {
  resourceType: "Bundle";
  id?: FhirId;
  meta?: Shc2InsuranceCardBundleMeta;
  identifier?: Shc2InsuranceCardIdentifier;
  type: "collection";
  timestamp?: FhirInstant;
  entry: Shc2InsuranceCardBundleEntry[];
}

export interface Shc2InsuranceCardBundleEntry {
  fullUrl: string;
  resource: Shc2InsuranceCardResource;
}

export type Shc2InsuranceCardResource =
  | Shc2InsuranceCardPatient
  | Shc2InsuranceCardOrganization
  | Shc2InsuranceCardCoverage
  | Shc2InsuranceCardSubscriber
  | Shc2InsuranceCardPcp
  | Shc2InsuranceCardPlan;

export interface Shc2InsuranceCardPatient {
  resourceType: "Patient";
  id?: FhirId;
  meta: Shc2InsuranceCardC4dicMeta;
  identifier: [Shc2InsuranceCardMemberIdentifier];
  name: [Shc2InsuranceCardPatientName];
  gender?: AdministrativeGender;
  birthDate: IsoDate;
  generalPractitioner?: [Shc2InsuranceCardReference];
}

export interface Shc2InsuranceCardPatientName {
  family: string;
  given: string[];
}

export interface Shc2InsuranceCardMemberIdentifier {
  type: Shc2InsuranceCardCodeableConcept;
  system?: string;
  value: string;
}

export interface Shc2InsuranceCardOrganization {
  resourceType: "Organization";
  id?: FhirId;
  meta: Shc2InsuranceCardC4dicMeta;
  identifier?: [Shc2InsuranceCardPayerIdentifier];
  active: true;
  type: [Shc2InsuranceCardCodeableConcept];
  name: string;
  contact?: Shc2InsuranceCardOrgContact[];
}

export interface Shc2InsuranceCardPayerIdentifier {
  type: Shc2InsuranceCardCodeableConcept;
  value: string;
}

export interface Shc2InsuranceCardOrgContact {
  purpose: Shc2InsuranceCardCodeableConcept;
  telecom?: Shc2InsuranceCardContactPoint[];
  address?: Shc2InsuranceCardBillingAddress;
}

export interface Shc2InsuranceCardContactPoint {
  system: "phone" | "url";
  value: string;
  use?: "work";
}

export interface Shc2InsuranceCardBillingAddress {
  use?: "billing" | "work";
  type?: "postal" | "physical" | "both";
  text: string;
}

export interface Shc2InsuranceCardCoverage {
  resourceType: "Coverage";
  id?: FhirId;
  meta: Shc2InsuranceCardC4dicMeta;
  extension?: [C4dicAdditionalCardInfoExt];
  identifier: [Shc2InsuranceCardCoverageIdentifier];
  status: CoverageStatus;
  type: Shc2InsuranceCardCodeableConcept;
  subscriber: Shc2InsuranceCardReference;
  subscriberId: string;
  beneficiary: Shc2InsuranceCardReference;
  relationship: Shc2InsuranceCardRelationshipCC;
  period: Shc2InsuranceCardPeriod;
  payor: [Shc2InsuranceCardReference];
  class: Shc2InsuranceCardCoverageClass[];
  costToBeneficiary?: Shc2InsuranceCardCostToBeneficiary[];
}

export interface C4dicAdditionalCardInfoExt {
  url: "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-AdditionalCardInformation-extension";
  valueAnnotation: {
    text: string;
  };
}

export interface Shc2InsuranceCardCoverageIdentifier {
  type: Shc2InsuranceCardCodeableConcept;
  system: string;
  value: string;
  assigner: Shc2InsuranceCardReference;
}

export interface Shc2InsuranceCardRelationshipCC {
  coding: [
    {
      system: "http://terminology.hl7.org/CodeSystem/subscriber-relationship";
      code: SubscriberRelationship;
      display?: string;
    },
  ];
  text?: string;
}

export interface Shc2InsuranceCardCoverageClass {
  type: Shc2InsuranceCardCodeableConcept;
  value: string;
  name?: string;
}

export interface Shc2InsuranceCardCostToBeneficiary {
  type: Shc2InsuranceCardCodeableConcept;
  valueMoney: Shc2InsuranceCardUsdMoney | Shc2InsuranceCardCostStringMoney;
}

export interface Shc2InsuranceCardCostStringMoney {
  extension: [
    {
      url: "http://hl7.org/fhir/us/insurance-card/StructureDefinition/C4DIC-BeneficiaryCostString-extension";
      valueString: string;
    },
  ];
}

export interface Shc2InsuranceCardSubscriber {
  resourceType: "RelatedPerson";
  id?: FhirId;
  meta?: Shc2InsuranceCardBaseMeta;
  patient: Shc2InsuranceCardReference;
  name: [Shc2InsuranceCardTextName];
}

export interface Shc2InsuranceCardPcp {
  resourceType: "Practitioner";
  id?: FhirId;
  meta?: Shc2InsuranceCardBaseMeta;
  name?: [Shc2InsuranceCardTextName];
  telecom?: [Shc2InsuranceCardPhonePoint];
}

export interface Shc2InsuranceCardTextName {
  text: string;
}

export interface Shc2InsuranceCardPhonePoint {
  system: "phone";
  value: string;
  use?: "work";
}

export interface Shc2InsuranceCardPlan {
  resourceType: "InsurancePlan";
  id?: FhirId;
  meta?: Shc2InsuranceCardBaseMeta;
  status: InsurancePlanStatus;
  type: [Shc2InsuranceCardCodeableConcept];
  name: string;
  period: Shc2InsuranceCardPeriod;
  ownedBy: Shc2InsuranceCardReference;
  plan: [Shc2InsuranceCardPlanDetail];
}

export interface Shc2InsuranceCardPlanDetail {
  identifier: [Shc2InsuranceCardGroupIdentifier];
  type: Shc2InsuranceCardCodeableConcept;
  generalCost?: Shc2InsuranceCardGeneralCost[];
  specificCost?: Shc2InsuranceCardSpecificCost[];
}

export interface Shc2InsuranceCardGroupIdentifier {
  value: string;
}

export interface Shc2InsuranceCardGeneralCost {
  type: Shc2InsuranceCardCodeableConcept;
  cost: Shc2InsuranceCardUsdMoney;
  comment: string;
}

export interface Shc2InsuranceCardSpecificCost {
  category: Shc2InsuranceCardCodeableConcept;
  benefit: Shc2InsuranceCardSpecificBenefit[];
}

export interface Shc2InsuranceCardSpecificBenefit {
  type: Shc2InsuranceCardCodeableConcept;
  cost: Shc2InsuranceCardSpecificBenefitCost[];
}

export interface Shc2InsuranceCardSpecificBenefitCost {
  type: Shc2InsuranceCardCodeableConcept;
  applicability: Shc2InsuranceCardApplicabilityCC;
  qualifiers?: [Shc2InsuranceCardQualifier];
  value?: Shc2InsuranceCardCostQuantity;
}

export interface Shc2InsuranceCardApplicabilityCC {
  coding: [
    {
      system: "http://terminology.hl7.org/CodeSystem/applicability";
      code: NetworkTier;
      display?: string;
    },
  ];
  text?: string;
}

export interface Shc2InsuranceCardQualifier {
  text: string;
}

export interface Shc2InsuranceCardCostQuantity {
  value: number;
  unit: "USD" | "%";
  system: "urn:iso:std:iso:4217" | "http://unitsofmeasure.org";
  code: "USD" | "%";
}

export interface Shc2InsuranceCardBundleMeta {
  profile: ["https://lab.smarthealth.cards/StructureDefinition/shc2-insurance-card-bundle"];
}

export interface Shc2InsuranceCardC4dicMeta {
  lastUpdated: FhirInstant;
  profile: string[];
}

export interface Shc2InsuranceCardBaseMeta {
  profile: [string];
}

export interface Shc2InsuranceCardReference {
  reference: string;
}

export interface Shc2InsuranceCardIdentifier {
  system?: string;
  value: string;
}

export interface Shc2InsuranceCardPeriod {
  start: IsoDate;
  end?: IsoDate;
}

export interface Shc2InsuranceCardUsdMoney {
  value: number;
  currency: "USD";
}

export interface Shc2InsuranceCardCoding {
  system?: string;
  code?: string;
  display?: string;
}

export interface Shc2InsuranceCardCodeableConcept {
  coding?: Shc2InsuranceCardCoding[];
  text?: string;
}

export type AdministrativeGender =
  | "male"
  | "female"
  | "other"
  | "unknown";

export type SubscriberRelationship =
  | "self"
  | "spouse"
  | "child"
  | "parent"
  | "common"
  | "injured"
  | "other";

export type CoverageStatus =
  | "active"
  | "cancelled"
  | "draft";

export type InsurancePlanStatus =
  | "active"
  | "draft"
  | "retired";

export type NetworkTier =
  | "in-network"
  | "out-of-network"
  | "other";

export type FhirId = string;

export type IsoDate = string;

export type FhirInstant = string;

export interface ShlInput {
  url: string;
  key: string;
  exp?: number;
  flag?: string;
  label?: string;
  v?: 1;
}
