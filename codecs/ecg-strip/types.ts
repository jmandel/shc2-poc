/**
 * Internal TypeScript types for the ecg-strip Pack's Compose helpers and tests (from-bundle.ts, budget.ts,
 * test helpers). Not a published contract: cards made with this Pack carry plain FHIR R4 Bundles,
 * and the closed FHIR profiles in profiles/ define what those Bundles may hold.
 */

export interface EcgStripBundleCard {
  bundle: Shc2EcgStripBundle;
  shlink?: ShlInput;
}

export interface EcgStripShlinkOnlyCard {
  shlink: ShlInput;
}

export type EcgStripCardContents = EcgStripBundleCard | EcgStripShlinkOnlyCard;

export interface Shc2EcgStripBundle {
  resourceType: "Bundle";
  id?: FhirId;
  meta?: Shc2EcgStripMeta;
  type: "collection";
  entry: Shc2EcgStripBundleEntry[];
}

export interface Shc2EcgStripBundleEntry {
  fullUrl: string;
  resource: Shc2EcgStripResource;
}

export type Shc2EcgStripResource =
  | Shc2EcgStripPatient
  | Shc2EcgStripDevice
  | Shc2EcgStripLeadObservation
  | Shc2EcgStripDerivedLeadObservation;

export interface Shc2EcgStripPatient {
  resourceType: "Patient";
  id?: FhirId;
  meta?: Shc2EcgStripMeta;
  name?: Shc2EcgStripHumanName[];
  birthDate?: EcgDate;
}

export interface Shc2EcgStripHumanName {
  family?: string;
  given?: string[];
}

export interface Shc2EcgStripDevice {
  resourceType: "Device";
  id?: FhirId;
  meta?: Shc2EcgStripMeta;
  deviceName: Shc2EcgStripDeviceName[];
  version?: Shc2EcgStripDeviceVersion[];
}

export interface Shc2EcgStripDeviceName {
  name: string;
  type: "user-friendly-name";
}

export interface Shc2EcgStripDeviceVersion {
  value: string;
}

export interface Shc2EcgStripLeadObservation {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2EcgStripMeta;
  status: "final";
  category: Shc2EcgStripProcedureCategory[];
  code: Shc2EcgStripCodeableConcept;
  subject: Shc2EcgStripReference;
  effectiveDateTime: EcgDateTime;
  valueSampledData: Shc2EcgStripSampledData;
  interpretation?: Shc2EcgStripInterpretation[];
  note?: Shc2EcgStripAnnotation[];
  device?: Shc2EcgStripReference;
}

export interface Shc2EcgStripDerivedLeadObservation {
  resourceType: "Observation";
  id?: FhirId;
  meta: Shc2EcgStripDerivedMeta;
  status: "final";
  category: Shc2EcgStripProcedureCategory[];
  code: Shc2EcgStripDerivedLeadCode;
  subject: Shc2EcgStripReference;
  effectiveDateTime: EcgDateTime;
  valueSampledData: Shc2EcgStripSampledData;
  interpretation?: Shc2EcgStripInterpretation[];
  note?: Shc2EcgStripAnnotation[];
  device?: Shc2EcgStripReference;
  derivedFrom: Shc2EcgStripReference[];
}

export interface Shc2EcgStripMeta {
  profile: string[];
}

export interface Shc2EcgStripDerivedMeta {
  profile?: string[];
  tag: Shc2EcgStripProvenanceTag[];
}

export interface Shc2EcgStripProvenanceTag {
  system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
  code: "codec-derived";
  display?: string;
}

export interface Shc2EcgStripProcedureCategory {
  coding: Array<{
    system: "http://terminology.hl7.org/CodeSystem/observation-category";
    code: "procedure";
    display?: string;
  }>;
}

export interface Shc2EcgStripCoding {
  system?: string;
  code?: string;
  display?: string;
}

export interface Shc2EcgStripCodeableConcept {
  coding?: Shc2EcgStripCoding[];
  text?: string;
}

export type DerivedLimbMdcCode =
  | "131389"
  | "131390"
  | "131391"
  | "131392";

export interface Shc2EcgStripDerivedLeadCode {
  coding: Array<{
    system: "urn:iso:std:iso:11073:10101";
    code: DerivedLimbMdcCode;
    display?: string;
  }>;
  text?: string;
}

export interface Shc2EcgStripInterpretation {
  coding?: Shc2EcgStripCoding[];
  text?: string;
}

export interface Shc2EcgStripOriginQuantity {
  value: 0;
  unit: "mV";
  system: "http://unitsofmeasure.org";
  code: "mV";
}

export interface Shc2EcgStripSampledData {
  origin: Shc2EcgStripOriginQuantity;
  period: number;
  factor: number;
  dimensions: 1;
  data: string;
}

export interface Shc2EcgStripAnnotation {
  text: string;
}

export interface Shc2EcgStripReference {
  reference: string;
}

export interface ShlInput {
  url: string;
  key: string;
  exp?: number;
  flag?: string;
  label?: string;
  v?: 1 | null;
}

export type FhirId = string;

export type EcgDateTime = string;

export type EcgDate = string;
