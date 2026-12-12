/**
 * Internal TypeScript types for the cgm-agp Pack's Compose helpers and tests (from-bundle.ts, budget.ts,
 * test helpers). Not a published contract: cards made with this Pack carry plain FHIR R4 Bundles,
 * and the closed FHIR profiles in profiles/ define what those Bundles may hold.
 */

export interface CgmCardContents {
  bundle: Shc2CgmAgpBundle;
  shlink?: ShlInput;
}

export interface Shc2CgmAgpBundle {
  resourceType: "Bundle";
  id?: FhirId;
  meta?: Shc2CgmMeta;
  identifier?: Shc2CgmIdentifier;
  type: "collection";
  timestamp?: FhirInstant;
  entry: Shc2CgmAgpBundleEntry[];
}

export interface Shc2CgmAgpBundleEntry {
  fullUrl: string;
  resource: Shc2CgmAgpResource;
}

export type Shc2CgmAgpResource =
  | Shc2CgmAgpPatient
  | Shc2CgmAgpDevice
  | Shc2CgmAgpSensorReading
  | Shc2CgmAgpSummary
  | Shc2CgmAgpMeanGlucose
  | Shc2CgmAgpTimesInRanges
  | Shc2CgmAgpGmi
  | Shc2CgmAgpCv
  | Shc2CgmAgpDaysOfWear
  | Shc2CgmAgpSensorActivePercentage;

export interface Shc2CgmAgpPatient {
  resourceType: "Patient";
  id?: FhirId;
  meta?: Shc2CgmMeta;
  identifier?: Shc2CgmIdentifier[];
  name?: Shc2CgmHumanName[];
  gender?: AdministrativeGender;
  birthDate?: FhirDate;
}

export interface Shc2CgmAgpDevice {
  resourceType: "Device";
  id?: FhirId;
  meta?: Shc2CgmMeta;
  identifier: Shc2CgmIdentifier[];
  udiCarrier?: Shc2CgmUdiCarrier[];
  manufacturer?: string;
  serialNumber?: string;
  deviceName: Shc2CgmDeviceName[];
  modelNumber?: string;
}

export interface Shc2CgmAgpSensorReading {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2CgmMeta;
  status: "final";
  category: Shc2CgmLabCategoryConcept[];
  code: {
    coding: Array<{
      system: "http://loinc.org";
      code: "99504-3";
      display?: string;
    }>;
  };
  subject: Shc2CgmReference;
  device?: Shc2CgmReference;
  effectiveDateTime: FhirDateTime;
  valueQuantity: Shc2CgmReadingQuantity;
}

export interface Shc2CgmAgpSummary {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2CgmDerivedMeta;
  status: "final";
  category: Shc2CgmLabCategoryConcept[];
  code: {
    coding: Array<{
      system: "http://loinc.org";
      code: "107931-8";
      display?: string;
    }>;
  };
  subject: Shc2CgmReference;
  effectivePeriod: Shc2CgmPeriod;
  hasMember: Shc2CgmReference[];
}

export interface Shc2CgmAgpMeanGlucose {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2CgmDerivedMeta;
  status: "final";
  category: Shc2CgmLabCategoryConcept[];
  code: {
    coding: Array<{
      system: "http://loinc.org";
      code: "97507-8";
      display?: string;
    }>;
  };
  subject: Shc2CgmReference;
  effectivePeriod: Shc2CgmPeriod;
  valueQuantity: Shc2CgmMassQuantity;
}

export interface Shc2CgmAgpTimesInRangesComponent {
  code: Shc2CgmTirCodeableConcept;
  valueQuantity: Shc2CgmPercentQuantity;
}

export interface Shc2CgmAgpTimesInRanges {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2CgmDerivedMeta;
  status: "final";
  category: Shc2CgmLabCategoryConcept[];
  code: {
    coding: Array<{
      system: "http://loinc.org";
      code: "106793-3";
      display?: string;
    }>;
  };
  subject: Shc2CgmReference;
  effectivePeriod: Shc2CgmPeriod;
  component: Shc2CgmAgpTimesInRangesComponent[];
}

export interface Shc2CgmAgpGmi {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2CgmDerivedMeta;
  status: "final";
  category: Shc2CgmLabCategoryConcept[];
  code: {
    coding: Array<{
      system: "http://loinc.org";
      code: "97506-0";
      display?: string;
    }>;
  };
  subject: Shc2CgmReference;
  effectivePeriod: Shc2CgmPeriod;
  valueQuantity: Shc2CgmPercentQuantity;
}

export interface Shc2CgmAgpCv {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2CgmDerivedMeta;
  status: "final";
  category: Shc2CgmLabCategoryConcept[];
  code: {
    coding: Array<{
      system: "http://loinc.org";
      code: "104638-2";
      display?: string;
    }>;
  };
  subject: Shc2CgmReference;
  effectivePeriod: Shc2CgmPeriod;
  valueQuantity: Shc2CgmPercentQuantity;
}

export interface Shc2CgmAgpDaysOfWear {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2CgmDerivedMeta;
  status: "final";
  category: Shc2CgmLabCategoryConcept[];
  code: {
    coding: Array<{
      system: "http://loinc.org";
      code: "104636-6";
      display?: string;
    }>;
  };
  subject: Shc2CgmReference;
  effectivePeriod: Shc2CgmPeriod;
  valueQuantity: Shc2CgmDaysQuantity;
}

export interface Shc2CgmAgpSensorActivePercentage {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2CgmDerivedMeta;
  status: "final";
  category: Shc2CgmLabCategoryConcept[];
  code: {
    coding: Array<{
      system: "http://loinc.org";
      code: "104637-4";
      display?: string;
    }>;
  };
  subject: Shc2CgmReference;
  effectivePeriod: Shc2CgmPeriod;
  valueQuantity: Shc2CgmPercentQuantity;
}

export interface Shc2CgmMeta {
  profile: string[];
}

export interface Shc2CgmProvenanceTag {
  system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
  code: "codec-derived";
  display?: string;
}

export interface Shc2CgmDerivedMeta {
  profile?: string[];
  tag?: Shc2CgmProvenanceTag[];
}

export interface Shc2CgmIdentifier {
  system?: string;
  value: string;
}

export interface Shc2CgmHumanName {
  family?: string;
  given?: string[];
}

export interface Shc2CgmUdiCarrier {
  deviceIdentifier?: string;
  carrierHRF?: string;
}

export interface Shc2CgmDeviceName {
  name: string;
  type: "user-friendly-name";
}

export interface Shc2CgmReference {
  reference: string;
}

export interface Shc2CgmPeriod {
  start: FhirDateTime;
  end: FhirDateTime;
}

export interface Shc2CgmLabCategoryCoding {
  system: "http://terminology.hl7.org/CodeSystem/observation-category";
  code: "laboratory";
  display?: string;
}

export interface Shc2CgmLabCategoryConcept {
  coding: Shc2CgmLabCategoryCoding[];
}

export interface Shc2CgmTirCoding {
  system: "http://loinc.org";
  code: Shc2CgmTirComponentCode;
  display?: string;
}

export interface Shc2CgmTirCodeableConcept {
  coding: Shc2CgmTirCoding[];
}

export interface Shc2CgmReadingQuantity {
  value: number;
  unit: Shc2CgmMassUnit;
  system: "http://unitsofmeasure.org";
  code: "mg/dL";
}

export interface Shc2CgmMassQuantity {
  value: number;
  unit: Shc2CgmMassUnit;
  system: "http://unitsofmeasure.org";
  code: "mg/dL";
}

export interface Shc2CgmPercentQuantity {
  value: number;
  unit: "%";
  system: "http://unitsofmeasure.org";
  code: "%";
}

export interface Shc2CgmDaysQuantity {
  value: number;
  unit: Shc2CgmDaysUnit;
  system: "http://unitsofmeasure.org";
  code: "d";
}

export type AdministrativeGender =
  | "male"
  | "female"
  | "other"
  | "unknown";

export type Shc2CgmTirComponentCode =
  | "104642-4"
  | "104641-6"
  | "97510-2"
  | "104640-8"
  | "104639-0";

export type Shc2CgmMassUnit = "mg/dl" | "mg/dL";

export type Shc2CgmDaysUnit = "days" | "day" | "d";

export interface ShlInput {
  url: string;
  key: Base64UrlKey;
  exp?: UnixEpochSeconds;
  flag?: string;
  label?: string;
  v?: 1;
}

export type FhirId = string;

export type FhirDate = string;

export type FhirInstant = string;

export type FhirDateTime = string;

export type Base64UrlKey = string;

export type UnixEpochSeconds = number;

export interface CgmSummaryMetrics {
  periodStart: FhirDateTime;
  periodEnd: FhirDateTime;
  meanMgDlTenths: number;
  veryLowPctTenths: number;
  lowPctTenths: number;
  targetPctTenths: number;
  highPctTenths: number;
  veryHighPctTenths: number;
  gmiPctTenths: number;
  cvPctTenths: number;
  daysOfWear: number;
  sensorActivePctTenths: number;
}

export type ShLink = ShlInput;
