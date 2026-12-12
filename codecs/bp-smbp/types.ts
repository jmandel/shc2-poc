/**
 * Internal TypeScript types for the bp-smbp Pack's Compose helpers and tests (from-bundle.ts, budget.ts,
 * test helpers). Not a published contract: cards made with this Pack carry plain FHIR R4 Bundles,
 * and the closed FHIR profiles in profiles/ define what those Bundles may hold.
 */

export interface Shc2BpSmbpCardContents {
  bundle: Shc2BpSmbpBundle;
  shlink?: ShlInput;
}

export interface Shc2BpSmbpBundle {
  resourceType: "Bundle";
  id?: FhirId;
  meta?: Shc2BpSmbpResourceMeta;
  identifier?: Shc2BpSmbpIdentifier;
  type: "collection";
  timestamp?: FhirInstant;
  entry: Shc2BpSmbpBundleEntry[];
}

export interface Shc2BpSmbpBundleEntry {
  fullUrl: string;
  resource: Shc2BpSmbpBundleResource;
}

export type Shc2BpSmbpBundleResource =
  | Shc2BpSmbpPatient
  | Shc2BpSmbpDevice
  | Shc2BpSmbpGoal
  | Shc2BpSmbpReading
  | Shc2BpSmbpHeartRate
  | Shc2BpSmbpAverage
  | Shc2BpSmbpCategory;

export interface Shc2BpSmbpPatient {
  resourceType: "Patient";
  id?: FhirId;
  meta?: Shc2BpSmbpResourceMeta;
  identifier?: Shc2BpSmbpIdentifier[];
  name?: Shc2BpSmbpHumanName[];
  gender?: AdministrativeGender;
  birthDate?: IsoDate;
}

export interface Shc2BpSmbpDevice {
  resourceType: "Device";
  id?: FhirId;
  meta?: Shc2BpSmbpResourceMeta;
  udiCarrier?: Shc2BpSmbpDeviceUdiCarrier[];
  manufacturer?: string;
  serialNumber?: string;
  deviceName: Shc2BpSmbpDeviceName[];
  modelNumber?: string;
  type?: Shc2BpSmbpCodeableConcept;
}

export interface Shc2BpSmbpGoal {
  resourceType: "Goal";
  id?: FhirId;
  meta?: Shc2BpSmbpResourceMeta;
  lifecycleStatus: "active";
  description: Shc2BpSmbpCodeableConcept;
  subject: Shc2BpSmbpReference;
  target: Shc2BpSmbpGoalTarget[];
}

export interface Shc2BpSmbpGoalTarget {
  measure: Shc2BpSmbpCodeableConcept;
  detailQuantity: Shc2BpSmbpGoalQuantity;
}

export interface Shc2BpSmbpReading {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2BpSmbpResourceMeta;
  status: "final";
  category: Shc2BpSmbpCodeableConcept[];
  code: Shc2BpSmbpCodeableConcept;
  subject: Shc2BpSmbpReference;
  effectiveDateTime: BpTimestamp;
  issued: FhirInstant;
  performer: Shc2BpSmbpReference[];
  note?: Shc2BpSmbpAnnotation[];
  bodySite?: Shc2BpSmbpCodeableConcept;
  device?: Shc2BpSmbpReference;
  component: Shc2BpSmbpReadingComponent[];
}

export interface Shc2BpSmbpHeartRate {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2BpSmbpResourceMeta;
  status: "final";
  category: Shc2BpSmbpCodeableConcept[];
  code: Shc2BpSmbpCodeableConcept;
  subject: Shc2BpSmbpReference;
  effectiveDateTime: BpTimestamp;
  issued?: FhirInstant;
  performer: Shc2BpSmbpReference[];
  valueQuantity: Shc2BpSmbpQuantity;
  device?: Shc2BpSmbpReference;
}

export interface Shc2BpSmbpAverage {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2BpSmbpDerivedMeta;
  extension: Shc2BpSmbpNumberOfMeasurementsExt[];
  status: "final";
  category: Shc2BpSmbpCodeableConcept[];
  code: Shc2BpSmbpCodeableConcept;
  subject: Shc2BpSmbpReference;
  effectivePeriod: Shc2BpSmbpPeriod;
  issued: FhirInstant;
  performer: Shc2BpSmbpReference[];
  interpretation?: Shc2BpSmbpCodeableConcept[];
  note?: Shc2BpSmbpAnnotation[];
  device?: Shc2BpSmbpReference;
  derivedFrom?: Shc2BpSmbpReference[];
  component: Shc2BpSmbpQuantityComponent[];
}

export interface Shc2BpSmbpCategory {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2BpSmbpDerivedMeta;
  status: "final";
  category: Shc2BpSmbpCodeableConcept[];
  code: Shc2BpSmbpCodeableConcept;
  subject: Shc2BpSmbpReference;
  effectivePeriod: Shc2BpSmbpPeriod;
  performer: Shc2BpSmbpReference[];
  valueCodeableConcept: Shc2BpSmbpCodeableConcept;
  interpretation: Shc2BpSmbpCodeableConcept[];
  derivedFrom: Shc2BpSmbpReference[];
}

export interface Shc2BpSmbpResourceMeta {
  profile: string[];
}

export interface Shc2BpSmbpDerivedMeta {
  profile?: string[];
  tag?: Shc2BpSmbpCoding[];
}

export interface Shc2BpSmbpReference {
  reference: string;
}

export interface Shc2BpSmbpIdentifier {
  system?: string;
  value: string;
}

export interface Shc2BpSmbpHumanName {
  family?: string;
  given?: string[];
}

export interface Shc2BpSmbpDeviceName {
  name: string;
  type: "user-friendly-name";
}

export interface Shc2BpSmbpDeviceUdiCarrier {
  carrierHRF: string;
}

export interface Shc2BpSmbpCoding {
  system?: string;
  code?: string;
  display?: string;
}

export interface Shc2BpSmbpCodeableConcept {
  coding?: Shc2BpSmbpCoding[];
  text?: string;
}

export interface Shc2BpSmbpQuantity {
  value: number;
  unit: string;
  system: "http://unitsofmeasure.org";
  code: string;
}

export interface Shc2BpSmbpGoalQuantity {
  value: number;
  comparator: "<";
  unit: string;
  system: "http://unitsofmeasure.org";
  code: "mm[Hg]";
}

export interface Shc2BpSmbpPeriod {
  start: BpTimestamp;
  end: BpTimestamp;
}

export interface Shc2BpSmbpAnnotation {
  text: string;
}

export interface Shc2BpSmbpNumberOfMeasurementsExt {
  url: "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt";
  valueInteger: number;
}

export interface Shc2BpSmbpQuantityComponent {
  code: Shc2BpSmbpCodeableConcept;
  valueQuantity: Shc2BpSmbpQuantity;
}

export interface Shc2BpSmbpCodedComponent {
  code: Shc2BpSmbpCodeableConcept;
  valueCodeableConcept: Shc2BpSmbpCodeableConcept;
}

export interface Shc2BpSmbpIrregularPulseComponent {
  code: Shc2BpSmbpCodeableConcept;
  valueBoolean: true;
}

export type Shc2BpSmbpReadingComponent =
  | Shc2BpSmbpQuantityComponent
  | Shc2BpSmbpCodedComponent
  | Shc2BpSmbpIrregularPulseComponent;

export type AdministrativeGender =
  | "male"
  | "female"
  | "other"
  | "unknown";

export interface ShlInput {
  url: string;
  key: Base64UrlKey;
  exp?: UnixEpochSeconds;
  flag?: string;
  label?: string;
  v?: 1;
}

export type FhirId = string;

export type IsoDate = string;

export type FhirInstant = string;

export type BpTimestamp = string;

export type Base64UrlKey = string;

export type UnixEpochSeconds = number;
