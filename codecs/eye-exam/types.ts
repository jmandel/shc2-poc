/**
 * Internal TypeScript types for the eye-exam Pack's Compose helpers and tests (from-bundle.ts, budget.ts,
 * test helpers). Not a published contract: cards made with this Pack carry plain FHIR R4 Bundles,
 * and the closed FHIR profiles in profiles/ define what those Bundles may hold.
 */

export interface Shc2EyeExamCardContents {
  bundle: Shc2EyeExamBundle;
  shlink?: ShlInput;
}

export interface Shc2EyeExamBundle {
  resourceType: "Bundle";
  id?: FhirId;
  meta?: Shc2EyeExamResourceMeta;
  type: "collection";
  entry: Shc2EyeExamBundleEntry[];
}

export interface Shc2EyeExamBundleEntry {
  fullUrl: string;
  resource: Shc2EyeExamBundleResource;
}

export type Shc2EyeExamBundleResource =
  | Shc2EyeExamPatient
  | Shc2EyeExamPractitioner
  | Shc2EyeExamOrganization
  | Shc2EyeExamBodyStructure
  | Shc2EyeExamCondition
  | Shc2EyeExamMedicationStatement
  | Shc2EyeExamTargetIopGoal
  | Shc2EyeExamObservation
  | Shc2EyeExamVisionPrescription;

export interface Shc2EyeExamPatient {
  resourceType: "Patient";
  id?: FhirId;
  meta?: Shc2EyeExamResourceMeta;
  name?: Shc2EyeExamPatientName[];
  gender?: AdministrativeGender;
  birthDate?: IsoDate;
}

export interface Shc2EyeExamPractitioner {
  resourceType: "Practitioner";
  id?: FhirId;
  meta?: Shc2EyeExamResourceMeta;
  identifier?: Shc2EyeExamNpiIdentifier[];
  name?: Shc2EyeExamTextName[];
  telecom?: Shc2EyeExamPhone[];
}

export interface Shc2EyeExamOrganization {
  resourceType: "Organization";
  id?: FhirId;
  meta?: Shc2EyeExamResourceMeta;
  name: string;
  telecom?: Shc2EyeExamPhone[];
}

export interface Shc2EyeExamBodyStructure {
  resourceType: "BodyStructure";
  id?: FhirId;
  meta?: Shc2EyeExamResourceMeta;
  location: Shc2EyeExamCodeableConcept;
  locationQualifier: Shc2EyeExamCodeableConcept[];
  patient: Shc2EyeExamReference;
}

export interface Shc2EyeExamCondition {
  resourceType: "Condition";
  id?: FhirId;
  meta?: Shc2EyeExamResourceMeta;
  clinicalStatus?: Shc2EyeExamCodeableConcept;
  verificationStatus: Shc2EyeExamCodeableConcept;
  category: Shc2EyeExamCodeableConcept[];
  code: Shc2EyeExamCodeableConcept;
  subject: Shc2EyeExamReference;
}

export interface Shc2EyeExamMedicationStatement {
  resourceType: "MedicationStatement";
  id?: FhirId;
  meta?: Shc2EyeExamResourceMeta;
  status: "active";
  medicationCodeableConcept: Shc2EyeExamTextOnlyConcept;
  subject: Shc2EyeExamReference;
  dosage: Shc2EyeExamOphthalmicDosage[];
}

export interface Shc2EyeExamTargetIopGoal {
  resourceType: "Goal";
  id?: FhirId;
  meta?: Shc2EyeExamResourceMeta;
  lifecycleStatus: "active";
  description: Shc2EyeExamTextOnlyConcept;
  subject: Shc2EyeExamReference;
  target: Shc2EyeExamGoalTarget[];
}

export interface Shc2EyeExamObservation {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2EyeExamResourceMeta;
  status: "final";
  category: Shc2EyeExamCodeableConcept[];
  code: Shc2EyeExamCodeableConcept;
  subject: Shc2EyeExamReference;
  effectiveDateTime?: EyeExamEffectiveDateTime;
  performer?: Shc2EyeExamReference[];
  valueQuantity?: Shc2EyeExamQuantity;
  note?: Shc2EyeExamAnnotation[];
  bodySite?: Shc2EyeExamBodySite;
  method?: Shc2EyeExamCodeableConcept;
  component?: Shc2EyeExamObsComponent[];
}

export interface Shc2EyeExamVisionPrescription {
  resourceType: "VisionPrescription";
  id?: FhirId;
  meta?: Shc2EyeExamResourceMeta;
  extension?: Shc2EyeExamRxExpirationExt[];
  status: "active";
  created: IsoDate;
  patient: Shc2EyeExamReference;
  dateWritten: IsoDate;
  prescriber: Shc2EyeExamReference | Shc2EyeExamDarUnknown;
  lensSpecification: Shc2EyeExamLensSpec[];
}

export interface Shc2EyeExamResourceMeta {
  profile: string[];
}

export interface Shc2EyeExamReference {
  reference: string;
}

export interface Shc2EyeExamDarUnknown {
  extension: Shc2EyeExamDarUnknownItem[];
}

export interface Shc2EyeExamDarUnknownItem {
  url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason";
  valueCode: "unknown";
}

export interface Shc2EyeExamRxExpirationExt {
  url: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration";
  valueDate: IsoDate;
}

export interface Shc2EyeExamPatientName {
  family?: string;
  given?: string[];
}

export interface Shc2EyeExamTextName {
  text: string;
}

export interface Shc2EyeExamNpiIdentifier {
  system: "http://hl7.org/fhir/sid/us-npi";
  value: NpiNumber;
}

export interface Shc2EyeExamPhone {
  system: "phone";
  value: string;
}

export interface Shc2EyeExamCoding {
  system?: string;
  code?: string;
  display?: string;
}

export interface Shc2EyeExamCodeableConcept {
  coding?: Shc2EyeExamCoding[];
  text?: string;
}

export interface Shc2EyeExamTextOnlyConcept {
  text: string;
}

export interface Shc2EyeExamQuantity {
  value: number;
  unit: string;
  system: "http://unitsofmeasure.org";
  code: string;
}

export interface Shc2EyeExamAnnotation {
  text: string;
}

export interface Shc2EyeExamOphthalmicDosage {
  route: Shc2EyeExamCodeableConcept;
}

export interface Shc2EyeExamGoalTarget {
  measure: Shc2EyeExamCodeableConcept;
  detailRange: Shc2EyeExamTargetHighRange;
}

export interface Shc2EyeExamTargetHighRange {
  high: Shc2EyeExamQuantity;
}

export interface Shc2EyeExamSnellenComponent {
  code: Shc2EyeExamTextOnlyConcept;
  valueString: string;
}

export interface Shc2EyeExamPdComponent {
  code: Shc2EyeExamTextOnlyConcept;
  valueQuantity: Shc2EyeExamQuantity;
}

export interface Shc2EyeExamBodySiteExt {
  url: "http://hl7.org/fhir/StructureDefinition/bodySite";
  valueReference: Shc2EyeExamReference;
}

export interface Shc2EyeExamBodySite {
  extension?: Shc2EyeExamBodySiteExt[];
  coding: Shc2EyeExamCoding[];
}

export interface Shc2EyeExamRefractionComponent {
  code: Shc2EyeExamCodeableConcept;
  valueQuantity: Shc2EyeExamQuantity;
}

export type Shc2EyeExamObsComponent =
  | Shc2EyeExamSnellenComponent
  | Shc2EyeExamPdComponent
  | Shc2EyeExamRefractionComponent;

export interface Shc2EyeExamLensSpec {
  product: Shc2EyeExamCodeableConcept;
  eye: Shc2EyeExamEyeSide;
  sphere?: number;
  cylinder?: number;
  axis?: number;
  prism?: Shc2EyeExamPrism[];
  add?: number;
  power?: number;
  backCurve?: number;
  diameter?: number;
  duration?: Shc2EyeExamLensDuration;
  color?: string;
  brand?: string;
  note?: Shc2EyeExamAnnotation[];
}

export interface Shc2EyeExamPrism {
  amount: number;
  base: Shc2EyeExamPrismBase;
}

export interface Shc2EyeExamLensDuration {
  value: number;
  unit: Shc2EyeExamDurationUnit;
  system: "http://unitsofmeasure.org";
  code: Shc2EyeExamDurationUnit;
}

export type AdministrativeGender = "male" | "female" | "other" | "unknown";

export type Shc2EyeExamEyeSide = "right" | "left";

export type Shc2EyeExamPrismBase = "up" | "down" | "in" | "out";

export type Shc2EyeExamDurationUnit = "d" | "wk" | "mo" | "a";

export type FhirId = string;

export type IsoDate = string;

export type EyeExamEffectiveDateTime = string;

export type NpiNumber = string;

export type ShlKey = string;

export interface ShlInput {
  url: string;
  key: ShlKey;
  exp?: number;
  flag?: string;
  label?: string;
  v?: 1;
}
