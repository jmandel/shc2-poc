/**
 * Internal TypeScript types for the dental-chart Pack's Compose helpers and tests (from-bundle.ts, budget.ts,
 * test helpers). Not a published contract: cards made with this Pack carry plain FHIR R4 Bundles,
 * and the closed FHIR profiles in profiles/ define what those Bundles may hold.
 */

export interface Shc2DentalChartBundleCard {
  bundle: Shc2DentalChartBundle;
  shlink?: ShlInput;
}

export interface Shc2DentalChartShLinkOnly {
  shlink: ShlInput;
}

export type Shc2DentalChartCardContents = Shc2DentalChartBundleCard | Shc2DentalChartShLinkOnly;

export interface Shc2DentalChartBundle {
  resourceType: "Bundle";
  id?: FhirId;
  meta?: Shc2DentalChartResourceMeta;
  type: "collection";
  entry: Shc2DentalChartBundleEntry[];
}

export interface Shc2DentalChartBundleEntry {
  fullUrl: string;
  resource: Shc2DentalChartBundleResource;
}

export type Shc2DentalChartBundleResource =
  | Shc2DentalChartPatient
  | Shc2DentalChartPractitioner
  | Shc2DentalChartObservation;

export interface Shc2DentalChartPatient {
  resourceType: "Patient";
  id?: FhirId;
  meta?: Shc2DentalChartResourceMeta;
  active?: true;
  name?: Shc2DentalChartPatientName[];
  birthDate?: BirthDate;
}

export interface Shc2DentalChartPractitioner {
  resourceType: "Practitioner";
  id?: FhirId;
  meta?: Shc2DentalChartResourceMeta;
  name: Shc2DentalChartPractitionerName[];
}

export interface Shc2DentalChartObservation {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2DentalChartObservationMeta;
  status: "final";
  category: Shc2DentalChartCategoryConcept[];
  code: Shc2DentalChartCodeableConcept;
  subject: Shc2DentalChartReference;
  performer?: Shc2DentalChartReference[];
  effectiveDateTime: ExamDate;
  note?: Shc2DentalChartAnnotation[];
  bodySite?: Shc2DentalChartToothBodySite;
  valueCodeableConcept?: Shc2DentalChartSurfaceCC;
  component?: Shc2DentalChartObsComponent[];
}

export interface Shc2DentalChartResourceMeta {
  profile: string[];
}

export interface Shc2DentalChartObservationMeta {
  profile?: string[];
  tag?: Shc2DentalChartCoding[];
}

export interface Shc2DentalChartReference {
  reference: string;
}

export interface Shc2DentalChartPatientName {
  family?: string;
  given?: string[];
}

export interface Shc2DentalChartPractitionerName {
  text: string;
}

export interface Shc2DentalChartCoding {
  system?: string;
  code?: string;
  display?: string;
}

export interface Shc2DentalChartCategoryConcept {
  coding: Shc2DentalChartCoding[];
}

export interface Shc2DentalChartCodeableConcept {
  coding?: Shc2DentalChartCoding[];
  text?: string;
}

export interface Shc2DentalChartSurfaceCC {
  coding?: Shc2DentalChartCoding[];
  text?: string;
}

export interface Shc2DentalChartToothBodySite {
  coding: Shc2DentalChartCoding[];
  text?: string;
}

export interface Shc2DentalChartQuantity {
  value: number;
  unit: string;
  system: "http://unitsofmeasure.org";
  code: string;
}

export interface Shc2DentalChartAnnotation {
  text: string;
}

export interface Shc2DentalChartQtyComponent {
  code: Shc2DentalChartCategoryConcept;
  valueQuantity: Shc2DentalChartQuantity;
}

export interface Shc2DentalChartBoolComponent {
  code: Shc2DentalChartCategoryConcept;
  valueBoolean: boolean;
}

export interface Shc2DentalChartIntComponent {
  code: Shc2DentalChartCategoryConcept;
  valueInteger: number;
}

export type Shc2DentalChartObsComponent =
  | Shc2DentalChartQtyComponent
  | Shc2DentalChartBoolComponent
  | Shc2DentalChartIntComponent;

export type FhirId = string;

export type ExamDate = string;

export type BirthDate = string;

export type ShlKey = string;

export interface ShlInput {
  url: string;
  key: ShlKey;
  exp?: number;
  flag?: string;
  label?: string;
  v?: 1;
}
