/**
 * Internal TypeScript types for the ips-full Pack's Compose helpers and tests (from-bundle.ts, budget.ts,
 * test helpers). Not a published contract: cards made with this Pack carry plain FHIR R4 Bundles,
 * and the closed FHIR profiles in profiles/ define what those Bundles may hold.
 */

export type IpsFullModel =
  | {
      bundle: Shc2IpsBundle;
      shlink?: ShlInput;
    }
  | {
      shlink: ShlInput;
    };

export interface Shc2IpsBundle {
  resourceType: "Bundle";
  id?: FhirId;
  meta?: Shc2IpsBundleMeta;
  identifier?: Identifier;
  type: "document";
  timestamp?: FhirInstant;
  entry: Shc2IpsBundleEntry[];
}

export interface Shc2IpsBundleEntry {
  fullUrl: string;
  resource: Shc2IpsResource;
}

export type Shc2IpsResource =
  | Shc2IpsComposition
  | Shc2IpsPatient
  | Shc2IpsOrganization
  | Shc2IpsAllergyIntolerance
  | Shc2IpsCondition
  | Shc2IpsMedicationStatement
  | Shc2IpsMedicationRequest
  | Shc2IpsMedication
  | Shc2IpsImmunization
  | Shc2IpsProcedure
  | Shc2IpsObservation
  | Shc2IpsDevice
  | Shc2IpsDeviceUseStatement
  | Shc2IpsConsent
  | Shc2IpsFlag;

export interface Shc2IpsSubsettedTag {
  system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";
  code: "SUBSETTED";
  display?: "subsetted";
}

export interface Shc2IpsBundleMeta {
  profile?: string[];
  tag?: Shc2IpsSubsettedTag[];
}

export interface Shc2IpsMeta {
  profile: string[];
}

export interface Narrative {
  status: "generated";
  div: string;
}

export interface Reference {
  reference: string;
}

export interface DataAbsentReasonExtension {
  url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason";
  valueCode: "unknown";
}

export interface DataAbsentReasonUnknown {
  extension: DataAbsentReasonExtension[];
}

export interface Identifier {
  system?: string;
  value: string;
}

export interface HumanName {
  family: string;
  given: string[];
}

export interface Address {
  country: string;
}

export interface Period {
  start?: FhirDate;
  end?: FhirDate;
}

export interface Annotation {
  text: string;
}

export interface Coding {
  system?: string;
  code?: string;
  display?: string;
}

export interface CodeableConcept {
  coding?: Coding[];
  text?: string;
}

export interface SimpleQuantity {
  value: number;
  unit: UcumUnit;
  system: "http://unitsofmeasure.org";
  code: UcumUnit;
}

export interface Quantity {
  value: number;
  comparator?: QuantityComparator;
  unit: UcumUnit;
  system: "http://unitsofmeasure.org";
  code: UcumUnit;
}

export interface DosageDoseAndRate {
  doseQuantity: SimpleQuantity;
}

export interface Dosage {
  text?: string;
  asNeededBoolean?: boolean;
  route?: CodeableConcept;
  doseAndRate?: DosageDoseAndRate[];
}

export interface ObservationReferenceRange {
  low?: SimpleQuantity;
  high?: SimpleQuantity;
  text?: string;
}

export interface ObservationComponent {
  code: CodeableConcept;
  valueQuantity?: Quantity;
  valueCodeableConcept?: CodeableConcept;
  valueString?: string;
  interpretation?: CodeableConcept[];
}

export interface AllergyReaction {
  manifestation: CodeableConcept[];
  severity?: ReactionSeverity;
}

export interface EmptyReasonCoding {
  system: "http://terminology.hl7.org/CodeSystem/list-empty-reason";
  code: SectionEmptyReason;
  display?: string;
}

export interface EmptyReasonCodeableConcept {
  coding: EmptyReasonCoding[];
}

export interface ConditionClinicalStatusCoding {
  system: "http://terminology.hl7.org/CodeSystem/condition-clinical";
  code: ConditionClinicalStatus;
  display?: string;
}

export interface ConditionClinicalStatusCC {
  coding: ConditionClinicalStatusCoding[];
}

export interface ConditionVerificationStatusCoding {
  system: "http://terminology.hl7.org/CodeSystem/condition-ver-status";
  code: ConditionVerificationStatus;
  display?: string;
}

export interface ConditionVerificationStatusCC {
  coding: ConditionVerificationStatusCoding[];
}

export interface ConditionCategoryCoding {
  system: "http://terminology.hl7.org/CodeSystem/condition-category";
  code: "problem-list-item";
  display?: string;
}

export interface ConditionCategoryCC {
  coding: ConditionCategoryCoding[];
}

export interface AllergyClinicalStatusCoding {
  system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical";
  code: AllergyClinicalStatus;
  display?: string;
}

export interface AllergyClinicalStatusCC {
  coding: AllergyClinicalStatusCoding[];
}

export interface AllergyVerificationStatusCoding {
  system: "http://terminology.hl7.org/CodeSystem/allergyintolerance-verification";
  code: AllergyVerificationStatus;
  display?: string;
}

export interface AllergyVerificationStatusCC {
  coding: AllergyVerificationStatusCoding[];
}

export interface ConsentScopeCoding {
  system: "http://terminology.hl7.org/CodeSystem/consentscope";
  code: "adr";
  display?: string;
}

export interface ConsentScopeCC {
  coding: ConsentScopeCoding[];
}

export interface CompositionSection {
  title: string;
  code: CodeableConcept;
  text: Narrative;
  entry?: Reference[];
  emptyReason?: EmptyReasonCodeableConcept;
}

export interface Shc2IpsComposition {
  resourceType: "Composition";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  status: "final";
  type: CodeableConcept;
  subject: Reference;
  date: FhirDate;
  author: Reference[];
  title: string;
  custodian: Reference;
  section: CompositionSection[];
}

export interface Shc2IpsPatient {
  resourceType: "Patient";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  identifier?: Identifier[];
  name: HumanName[];
  gender: AdministrativeGender;
  birthDate: FhirDate;
}

export interface Shc2IpsOrganization {
  resourceType: "Organization";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  name: string;
  address?: Address[];
}

export interface Shc2IpsAllergyIntolerance {
  resourceType: "AllergyIntolerance";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  clinicalStatus?: AllergyClinicalStatusCC;
  verificationStatus?: AllergyVerificationStatusCC;
  type?: AllergyType;
  category?: AllergyCategory[];
  criticality?: AllergyCriticality;
  code: CodeableConcept;
  patient: Reference;
  onsetDateTime?: FhirDate;
  note?: Annotation[];
  reaction?: AllergyReaction[];
}

export interface Shc2IpsCondition {
  resourceType: "Condition";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  clinicalStatus?: ConditionClinicalStatusCC;
  verificationStatus?: ConditionVerificationStatusCC;
  category: ConditionCategoryCC[];
  severity?: CodeableConcept;
  code: CodeableConcept;
  subject: Reference;
  onsetDateTime?: FhirDate;
  abatementDateTime?: FhirDate;
  recordedDate?: FhirDate;
  note?: Annotation[];
}

export interface Shc2IpsMedication {
  resourceType: "Medication";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  code: CodeableConcept;
  form?: CodeableConcept;
}

export interface Shc2IpsMedicationStatement {
  resourceType: "MedicationStatement";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  status: MedicationStatementStatus;
  medicationCodeableConcept?: CodeableConcept;
  medicationReference?: Reference;
  subject: Reference;
  effectiveDateTime?: FhirDate;
  _effectiveDateTime?: DataAbsentReasonUnknown;
  effectivePeriod?: Period;
  note?: Annotation[];
  dosage?: Dosage[];
}

export interface Shc2IpsMedicationRequest {
  resourceType: "MedicationRequest";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  status: MedicationRequestStatus;
  intent: MedicationRequestIntent;
  medicationCodeableConcept?: CodeableConcept;
  medicationReference?: Reference;
  subject: Reference;
  authoredOn?: FhirDate;
  note?: Annotation[];
  dosageInstruction?: Dosage[];
}

export interface Shc2IpsImmunization {
  resourceType: "Immunization";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  status: ImmunizationStatus;
  vaccineCode: CodeableConcept;
  patient: Reference;
  occurrenceDateTime: FhirDate;
  lotNumber?: string;
  note?: Annotation[];
}

export interface Shc2IpsProcedure {
  resourceType: "Procedure";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  status: ProcedureStatus;
  code: CodeableConcept;
  subject: Reference;
  performedDateTime?: FhirDate;
  _performedDateTime?: DataAbsentReasonUnknown;
  note?: Annotation[];
}

export interface Shc2IpsObservation {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  status: ResultObservationStatus;
  category?: CodeableConcept[];
  code: CodeableConcept;
  subject: Reference;
  effectiveDateTime: FhirDate;
  performer?: (Reference | DataAbsentReasonUnknown)[];
  valueQuantity?: Quantity;
  valueCodeableConcept?: CodeableConcept;
  valueString?: string;
  valueDateTime?: FhirDate;
  interpretation?: CodeableConcept[];
  note?: Annotation[];
  referenceRange?: ObservationReferenceRange[];
  hasMember?: Reference[];
  component?: ObservationComponent[];
}

export interface Shc2IpsDevice {
  resourceType: "Device";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  type: CodeableConcept;
  patient: Reference;
}

export interface Shc2IpsDeviceUseStatement {
  resourceType: "DeviceUseStatement";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  status: DeviceUseStatus;
  subject: Reference;
  timingDateTime?: FhirDate;
  _timingDateTime?: DataAbsentReasonUnknown;
  timingPeriod?: Period;
  device: Reference;
  note?: Annotation[];
}

export interface ConsentPolicy {
  uri: string;
}

export interface ConsentProvision {
  type?: ConsentProvisionType;
  action?: CodeableConcept[];
  purpose?: Coding[];
  code?: CodeableConcept[];
}

export interface Shc2IpsConsent {
  resourceType: "Consent";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  status: ConsentStatus;
  scope: ConsentScopeCC;
  category: CodeableConcept[];
  patient: Reference;
  dateTime?: FhirDate;
  policy?: ConsentPolicy[];
  policyRule?: CodeableConcept;
  provision?: ConsentProvision;
}

export interface Shc2IpsFlag {
  resourceType: "Flag";
  id?: FhirId;
  meta?: Shc2IpsMeta;
  status: "active";
  code: CodeableConcept;
  subject: Reference;
  period?: Period;
}

export type AdministrativeGender =
  | "male"
  | "female"
  | "other"
  | "unknown";

export type QuantityComparator =
  | "<"
  | "<="
  | ">="
  | ">";

export type SectionEmptyReason =
  | "nilknown"
  | "unavailable"
  | "notasked"
  | "closed";

export type ConditionClinicalStatus =
  | "active"
  | "recurrence"
  | "relapse"
  | "inactive"
  | "remission"
  | "resolved";

export type ConditionVerificationStatus =
  | "unconfirmed"
  | "provisional"
  | "differential"
  | "confirmed"
  | "refuted";

export type ReactionSeverity =
  | "mild"
  | "moderate"
  | "severe";

export type AllergyType =
  | "allergy"
  | "intolerance";

export type AllergyClinicalStatus =
  | "active"
  | "inactive"
  | "resolved";

export type AllergyVerificationStatus =
  | "unconfirmed"
  | "confirmed"
  | "refuted";

export type AllergyCategory =
  | "food"
  | "medication"
  | "environment"
  | "biologic";

export type AllergyCriticality =
  | "low"
  | "high"
  | "unable-to-assess";

export type MedicationStatementStatus =
  | "active"
  | "completed"
  | "intended"
  | "stopped"
  | "on-hold"
  | "unknown"
  | "not-taken";

export type MedicationRequestStatus =
  | "active"
  | "on-hold"
  | "completed"
  | "stopped"
  | "unknown";

export type MedicationRequestIntent =
  | "order"
  | "plan"
  | "instance-order";

export type ImmunizationStatus =
  | "completed"
  | "not-done";

export type ProcedureStatus =
  | "preparation"
  | "in-progress"
  | "not-done"
  | "on-hold"
  | "stopped"
  | "completed"
  | "unknown";

export type ResultObservationStatus =
  | "final"
  | "preliminary"
  | "amended"
  | "corrected";

export type DeviceUseStatus =
  | "active"
  | "completed"
  | "intended"
  | "stopped"
  | "on-hold";

export type ConsentStatus =
  | "draft"
  | "proposed"
  | "active"
  | "rejected"
  | "inactive";

export type ConsentProvisionType =
  | "permit"
  | "deny";

export interface ShlInput {
  url: string;
  key: Base64UrlKey;
  exp?: UnixEpochSeconds;
  flag?: string;
  label?: string;
}

export type FhirId = string;

export type FhirDate = string;

export type FhirInstant = string;

export type UcumUnit = string;

export type Base64UrlKey = string;

export type UnixEpochSeconds = number;
