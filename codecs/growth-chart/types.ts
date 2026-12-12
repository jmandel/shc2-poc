/**
 * Internal TypeScript types for the growth-chart Pack's Compose helpers and tests (from-bundle.ts, budget.ts,
 * test helpers). Not a published contract: cards made with this Pack carry plain FHIR R4 Bundles,
 * and the closed FHIR profiles in profiles/ define what those Bundles may hold.
 */

export interface Shc2GrowthChartCardContents {
  bundle: Shc2GrowthChartBundle;
  shlink?: ShlInput;
}

export interface Shc2GrowthChartBundle {
  resourceType: "Bundle";
  id?: FhirId;
  meta?: Shc2GrowthChartResourceMeta;
  type: "collection";
  entry: Shc2GrowthChartBundleEntry[];
}

export interface Shc2GrowthChartBundleEntry {
  fullUrl: string;
  resource: Shc2GrowthChartBundleResource;
}

export type Shc2GrowthChartBundleResource =
  | Shc2GrowthChartPatient
  | Shc2GrowthChartPractitioner
  | Shc2GrowthChartOrganization
  | Shc2GrowthChartObservation;

export interface Shc2GrowthChartPatient {
  resourceType: "Patient";
  id?: FhirId;
  meta?: Shc2GrowthChartResourceMeta;
  name?: Shc2GrowthChartPatientName[];
  gender: AdministrativeGender;
  birthDate: IsoDate;
}

export interface Shc2GrowthChartPractitioner {
  resourceType: "Practitioner";
  id?: FhirId;
  meta?: Shc2GrowthChartResourceMeta;
  name: Shc2GrowthChartTextName[];
}

export interface Shc2GrowthChartOrganization {
  resourceType: "Organization";
  id?: FhirId;
  meta?: Shc2GrowthChartResourceMeta;
  name: string;
}

export interface Shc2GrowthChartObservation {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2GrowthChartObservationMeta;
  status: "final";
  category: Shc2GrowthChartCodeableConcept[];
  code: Shc2GrowthChartCodeableConcept;
  subject: Shc2GrowthChartReference;
  effectiveDateTime?: IsoDate;
  performer?: Shc2GrowthChartReference[];
  valueQuantity: Shc2GrowthChartQuantity;
  note?: Shc2GrowthChartAnnotation[];
  derivedFrom?: Shc2GrowthChartReference[];
}

export interface Shc2GrowthChartResourceMeta {
  profile: string[];
}

export interface Shc2GrowthChartObservationMeta {
  profile?: string[];
  tag?: Shc2GrowthChartCoding[];
}

export interface Shc2GrowthChartReference {
  reference: string;
}

export interface Shc2GrowthChartPatientName {
  family?: string;
  given?: string[];
}

export interface Shc2GrowthChartTextName {
  text: string;
}

export interface Shc2GrowthChartCoding {
  system: string;
  code: string;
  display?: string;
}

export interface Shc2GrowthChartCodeableConcept {
  coding: Shc2GrowthChartCoding[];
  text?: string;
}

export interface Shc2GrowthChartQuantity {
  value: number;
  unit: Shc2GrowthChartUnit;
  system: "http://unitsofmeasure.org";
  code: Shc2GrowthChartUnit;
}

export interface Shc2GrowthChartAnnotation {
  text: string;
}

export type AdministrativeGender = "male" | "female" | "other" | "unknown";

export type Shc2GrowthChartUnit = "cm" | "kg" | "kg/m2" | "wk" | "d" | "mo";

export type FhirId = string;

export type IsoDate = string;

export type ShlKey = string;

export interface ShlInput {
  url: string;
  key: ShlKey;
  exp?: number;
  flag?: string;
  label?: string;
  v?: 1;
}
