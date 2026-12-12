/**
 * Internal TypeScript types for the cied-implant Pack's Compose helpers and tests (from-bundle.ts, budget.ts,
 * test helpers). Not a published contract: cards made with this Pack carry plain FHIR R4 Bundles,
 * and the closed FHIR profiles in profiles/ define what those Bundles may hold.
 */

export interface Shc2CiedImplantCardContents {
  bundle: Shc2CiedImplantBundle;
  shlink?: ShlInput;
}

export interface Shc2CiedImplantBundle {
  resourceType: "Bundle";
  id?: FhirId;
  meta?: Shc2CiedImplantResourceMeta;
  identifier?: Shc2CiedImplantIdentifier;
  type: "collection";
  timestamp?: FhirInstant;
  entry: Shc2CiedImplantBundleEntry[];
}

export interface Shc2CiedImplantBundleEntry {
  fullUrl: string;
  resource: Shc2CiedImplantBundleResource;
}

export type Shc2CiedImplantBundleResource =
  | Shc2CiedImplantPatient
  | Shc2CiedImplantGenerator
  | Shc2CiedImplantLead
  | Shc2CiedImplantOrganization
  | Shc2CiedImplantPractitioner
  | Shc2CiedImplantMriSafety
  | Shc2CiedImplantSettings
  | Shc2CiedImplantPacemakerDependence
  | Shc2CiedImplantBattery
  | Shc2CiedImplantLeadMeasurement;

export interface Shc2CiedImplantPatient {
  resourceType: "Patient";
  id?: FhirId;
  meta?: Shc2CiedImplantResourceMeta;
  identifier: Shc2CiedImplantRequiredIdentifier[];
  name: Shc2CiedImplantPatientName[];
  gender?: AdministrativeGender;
  birthDate: IsoDate;
}

export interface Shc2CiedImplantOrganization {
  resourceType: "Organization";
  id?: FhirId;
  meta?: Shc2CiedImplantResourceMeta;
  active: true;
  name: string;
}

export interface Shc2CiedImplantPractitioner {
  resourceType: "Practitioner";
  id?: FhirId;
  meta?: Shc2CiedImplantResourceMeta;
  name: Shc2CiedImplantTextName[];
  telecom?: Shc2CiedImplantWorkPhone[];
}

export interface Shc2CiedImplantGenerator {
  resourceType: "Device";
  id?: FhirId;
  meta?: Shc2CiedImplantResourceMeta;
  udiCarrier?: Shc2CiedImplantUdiCarrier[];
  status: "active";
  distinctIdentifier?: string;
  manufacturer: string;
  manufactureDate?: IsoDate;
  expirationDate?: IsoDate;
  lotNumber?: string;
  serialNumber: string;
  modelNumber: string;
  type: Shc2CiedImplantCodeableConcept;
  property: Shc2CiedImplantDeviceProperty[];
  patient: Shc2CiedImplantReference;
  owner?: Shc2CiedImplantReference;
}

export interface Shc2CiedImplantLead {
  resourceType: "Device";
  id?: FhirId;
  meta?: Shc2CiedImplantResourceMeta;
  udiCarrier?: Shc2CiedImplantUdiCarrier[];
  status: LeadDeviceStatus;
  distinctIdentifier?: string;
  manufacturer: string;
  manufactureDate?: IsoDate;
  expirationDate?: IsoDate;
  lotNumber?: string;
  serialNumber: string;
  modelNumber: string;
  type: Shc2CiedImplantCodeableConcept;
  property: Shc2CiedImplantDeviceProperty[];
  patient: Shc2CiedImplantReference;
  parent?: Shc2CiedImplantReference;
}

export interface Shc2CiedImplantMriSafety {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2CiedImplantResourceMeta;
  status: "final";
  category: Shc2CiedImplantCodeableConcept[];
  code: Shc2CiedImplantCodeableConcept;
  subject: Shc2CiedImplantReference;
  effectiveDateTime?: IsoDate;
  performer?: Shc2CiedImplantReference[];
  valueCodeableConcept: Shc2CiedImplantCodeableConcept;
  note?: Shc2CiedImplantAnnotation[];
  device: Shc2CiedImplantReference;
  component?: Shc2CiedImplantMriComponent[];
}

export interface Shc2CiedImplantSettings {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2CiedImplantResourceMeta;
  status: "final";
  category: Shc2CiedImplantCodeableConcept[];
  code: Shc2CiedImplantCodeableConcept;
  subject: Shc2CiedImplantReference;
  effectiveDateTime?: IsoDate;
  performer?: Shc2CiedImplantReference[];
  valueCodeableConcept: Shc2CiedImplantCodeableConcept;
  device: Shc2CiedImplantReference;
  component: Shc2CiedImplantSettingsComponent[];
}

export interface Shc2CiedImplantPacemakerDependence {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2CiedImplantResourceMeta;
  status: "final";
  category: Shc2CiedImplantCodeableConcept[];
  code: Shc2CiedImplantCodeableConcept;
  subject: Shc2CiedImplantReference;
  effectiveDateTime?: IsoDate;
  performer?: Shc2CiedImplantReference[];
  valueBoolean: boolean;
  device: Shc2CiedImplantReference;
}

export interface Shc2CiedImplantBattery {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2CiedImplantResourceMeta;
  status: "final";
  category: Shc2CiedImplantCodeableConcept[];
  code: Shc2CiedImplantCodeableConcept;
  subject: Shc2CiedImplantReference;
  effectiveDateTime: IsoDate;
  performer?: Shc2CiedImplantReference[];
  valueCodeableConcept: Shc2CiedImplantCodeableConcept;
  device: Shc2CiedImplantReference;
  component?: Shc2CiedImplantQuantityComponent[];
}

export interface Shc2CiedImplantLeadMeasurement {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2CiedImplantResourceMeta;
  status: "final";
  category: Shc2CiedImplantCodeableConcept[];
  code: Shc2CiedImplantCodeableConcept;
  subject: Shc2CiedImplantReference;
  effectiveDateTime: IsoDate;
  performer?: Shc2CiedImplantReference[];
  bodySite: Shc2CiedImplantCodeableConcept;
  device: Shc2CiedImplantReference;
  component: Shc2CiedImplantQuantityComponent[];
}

export interface Shc2CiedImplantResourceMeta {
  profile: string[];
}

export interface Shc2CiedImplantReference {
  reference: string;
}

export interface Shc2CiedImplantIdentifier {
  system?: string;
  value: string;
}

export interface Shc2CiedImplantRequiredIdentifier {
  system: string;
  value: string;
}

export interface Shc2CiedImplantPatientName {
  family: string;
  given: string[];
}

export interface Shc2CiedImplantTextName {
  text: string;
}

export interface Shc2CiedImplantWorkPhone {
  system: "phone";
  value: string;
  use: "work";
}

export interface Shc2CiedImplantUdiCarrier {
  deviceIdentifier: string;
  carrierHRF?: string;
}

export interface Shc2CiedImplantDeviceProperty {
  type: Shc2CiedImplantCodeableConcept;
  valueCode: Shc2CiedImplantCodeableConcept[];
}

export interface Shc2CiedImplantCoding {
  system?: string;
  code?: string;
  display?: string;
}

export interface Shc2CiedImplantCodeableConcept {
  coding?: Shc2CiedImplantCoding[];
  text?: string;
}

export interface Shc2CiedImplantQuantity {
  value: number;
  unit: string;
  system: "http://unitsofmeasure.org";
  code: string;
}

export interface Shc2CiedImplantAnnotation {
  text: string;
}

export interface Shc2CiedImplantQuantityComponent {
  code: Shc2CiedImplantCodeableConcept;
  valueQuantity: Shc2CiedImplantQuantity;
}

export interface Shc2CiedImplantBooleanComponent {
  code: Shc2CiedImplantCodeableConcept;
  valueBoolean: boolean;
}

export interface Shc2CiedImplantCodeComponent {
  code: Shc2CiedImplantCodeableConcept;
  valueCodeableConcept: Shc2CiedImplantCodeableConcept;
}

export type Shc2CiedImplantMriComponent =
  | Shc2CiedImplantQuantityComponent
  | Shc2CiedImplantBooleanComponent;

export type Shc2CiedImplantSettingsComponent =
  | Shc2CiedImplantQuantityComponent
  | Shc2CiedImplantCodeComponent;

export type AdministrativeGender = "male" | "female" | "other" | "unknown";

export type LeadDeviceStatus = "active" | "inactive" | "unknown";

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
