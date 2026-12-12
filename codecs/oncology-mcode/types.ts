/**
 * Internal TypeScript types for the oncology-mcode Pack's Compose helpers and tests (from-bundle.ts, budget.ts,
 * test helpers). Not a published contract: cards made with this Pack carry plain FHIR R4 Bundles,
 * and the closed FHIR profiles in profiles/ define what those Bundles may hold.
 */

export interface Shc2OncologyMcodeCardContents {
  bundle: Shc2OncologyMcodeBundle;
  shlink?: ShlInput;
}

export interface Shc2OncologyMcodeBundle {
  resourceType: "Bundle";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  identifier?: Shc2OncologyMcodeIdentifier;
  type: "collection";
  timestamp?: FhirInstant;
  entry: Shc2OncologyMcodeBundleEntry[];
}

export interface Shc2OncologyMcodeBundleEntry {
  fullUrl: string;
  resource: Shc2OncologyMcodeBundleResource;
}

export type Shc2OncologyMcodeBundleResource =
  | Shc2OncologyMcodePatient
  | Shc2OncologyMcodePractitioner
  | Shc2OncologyMcodeOrganization
  | Shc2OncologyMcodePrimaryCancerCondition
  | Shc2OncologyMcodeSecondaryCancerCondition
  | Shc2OncologyMcodeTnmStageGroup
  | Shc2OncologyMcodeTnmCategoryObservation
  | Shc2OncologyMcodeCancerStage
  | Shc2OncologyMcodeCancerDiseaseStatus
  | Shc2OncologyMcodeEcogPerformanceStatus
  | Shc2OncologyMcodeKarnofskyPerformanceStatus
  | Shc2OncologyMcodeTumorMarkerTest
  | Shc2OncologyMcodeGenomicVariant
  | Shc2OncologyMcodeMedicationStatement
  | Shc2OncologyMcodeImmunotherapyFlag
  | Shc2OncologyMcodeRadiotherapyVolume
  | Shc2OncologyMcodeRadiotherapyCourseSummary
  | Shc2OncologyMcodeSurgicalProcedure;

export interface Shc2OncologyMcodePatient {
  resourceType: "Patient";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  identifier: [Shc2OncologyMcodePatientIdentifier];
  name: [Shc2OncologyMcodePatientName];
  gender: AdministrativeGender;
  birthDate: OncologyDate;
  managingOrganization?: Shc2OncologyMcodeReference;
}

export interface Shc2OncologyMcodePatientName {
  family: string;
  given: string[];
}

export interface Shc2OncologyMcodePractitioner {
  resourceType: "Practitioner";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  name: [Shc2OncologyMcodeTextHumanName];
  telecom?: [Shc2OncologyMcodePhoneContactPoint];
}

export interface Shc2OncologyMcodeTextHumanName {
  text: string;
}

export interface Shc2OncologyMcodeOrganization {
  resourceType: "Organization";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  name: string;
  telecom?: [Shc2OncologyMcodePhoneContactPoint];
}

export interface Shc2OncologyMcodePrimaryCancerCondition {
  resourceType: "Condition";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  extension?: [Shc2OncologyMcodeHistologyMorphExtension];
  clinicalStatus: Shc2OncologyMcodeCodeableConcept;
  verificationStatus: Shc2OncologyMcodeCodeableConcept;
  category: [Shc2OncologyMcodeCodeableConcept];
  code: Shc2OncologyMcodeCodeableConcept;
  bodySite?: [Shc2OncologyMcodePrimaryBodySite];
  subject: Shc2OncologyMcodeReference;
  onsetDateTime: OncologyDate;
  recorder?: Shc2OncologyMcodeReference;
  stage?: [Shc2OncologyMcodeConditionStage];
}

export interface Shc2OncologyMcodeHistologyMorphExtension {
  url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-histology-morphology-behavior";
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
}

export interface Shc2OncologyMcodePrimaryBodySite {
  extension?: [Shc2OncologyMcodeLateralityExtension];
  coding?: Shc2OncologyMcodeCoding[];
  text?: string;
}

export interface Shc2OncologyMcodeLateralityExtension {
  url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier";
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
}

export interface Shc2OncologyMcodeConditionStage {
  summary: Shc2OncologyMcodeCodeableConcept;
  assessment: [Shc2OncologyMcodeReference];
}

export interface Shc2OncologyMcodeSecondaryCancerCondition {
  resourceType: "Condition";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  extension: [Shc2OncologyMcodeRelatedConditionExtension];
  clinicalStatus: Shc2OncologyMcodeCodeableConcept;
  verificationStatus: Shc2OncologyMcodeCodeableConcept;
  category: [Shc2OncologyMcodeCodeableConcept];
  code: Shc2OncologyMcodeCodeableConcept;
  bodySite: [Shc2OncologyMcodeCodeableConcept];
  subject: Shc2OncologyMcodeReference;
}

export interface Shc2OncologyMcodeRelatedConditionExtension {
  url: "http://hl7.org/fhir/StructureDefinition/condition-related";
  valueReference: Shc2OncologyMcodeReference;
}

export interface Shc2OncologyMcodeTnmStageGroup {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  status: "final";
  category: [Shc2OncologyMcodeCodeableConcept];
  code: Shc2OncologyMcodeCodeableConcept;
  subject: Shc2OncologyMcodeReference;
  focus: [Shc2OncologyMcodeReference];
  effectiveDateTime?: OncologyDate;
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
  method: Shc2OncologyMcodeCodeableConcept;
  hasMember?: Shc2OncologyMcodeReference[];
}

export interface Shc2OncologyMcodeTnmCategoryObservation {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  status: "final";
  category: [Shc2OncologyMcodeCodeableConcept];
  code: Shc2OncologyMcodeCodeableConcept;
  subject: Shc2OncologyMcodeReference;
  focus?: [Shc2OncologyMcodeReference];
  effectiveDateTime?: OncologyDate;
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
  method: Shc2OncologyMcodeCodeableConcept;
}

export interface Shc2OncologyMcodeCancerStage {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  status: "final";
  category: [Shc2OncologyMcodeCodeableConcept];
  code: Shc2OncologyMcodeCodeableConcept;
  subject: Shc2OncologyMcodeReference;
  focus: [Shc2OncologyMcodeReference];
  effectiveDateTime?: OncologyDate;
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
  method?: Shc2OncologyMcodeCodeableConcept;
}

export interface Shc2OncologyMcodeDiseaseStatusEvidenceExtension {
  url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-disease-status-evidence-type";
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
}

export interface Shc2OncologyMcodeCancerDiseaseStatus {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  extension?: Shc2OncologyMcodeDiseaseStatusEvidenceExtension[];
  status: "final";
  code: Shc2OncologyMcodeCodeableConcept;
  subject: Shc2OncologyMcodeReference;
  focus?: [Shc2OncologyMcodeReference];
  effectiveDateTime?: OncologyDate;
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
}

export interface Shc2OncologyMcodeEcogPerformanceStatus {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  status: "final";
  category: [Shc2OncologyMcodeCodeableConcept];
  code: Shc2OncologyMcodeCodeableConcept;
  subject: Shc2OncologyMcodeReference;
  effectiveDateTime?: OncologyDate;
  valueInteger: EcogScore;
  interpretation?: [Shc2OncologyMcodeCodeableConcept];
}

export interface Shc2OncologyMcodeKarnofskyPerformanceStatus {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  status: "final";
  category: [Shc2OncologyMcodeCodeableConcept];
  code: Shc2OncologyMcodeCodeableConcept;
  subject: Shc2OncologyMcodeReference;
  effectiveDateTime?: OncologyDate;
  valueInteger: KarnofskyScore;
}

export interface Shc2OncologyMcodeTumorMarkerTest {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  status: "final";
  category: [Shc2OncologyMcodeCodeableConcept];
  code: Shc2OncologyMcodeCodeableConcept;
  subject: Shc2OncologyMcodeReference;
  focus?: [Shc2OncologyMcodeReference];
  effectiveDateTime?: OncologyDate;
  valueCodeableConcept?: Shc2OncologyMcodeCodeableConcept;
  valueQuantity?: Shc2OncologyMcodeQuantity;
  interpretation?: [Shc2OncologyMcodeCodeableConcept];
  note?: [Shc2OncologyMcodeAnnotation];
}

export interface Shc2OncologyMcodeGenomicVariant {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  status: "final";
  category: [Shc2OncologyMcodeCodeableConcept];
  code: Shc2OncologyMcodeCodeableConcept;
  subject: Shc2OncologyMcodeReference;
  focus?: [Shc2OncologyMcodeReference];
  effectiveDateTime?: OncologyDate;
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
  note?: [Shc2OncologyMcodeAnnotation];
  component: [Shc2OncologyMcodeGeneStudiedComponent];
}

export interface Shc2OncologyMcodeGeneStudiedComponent {
  code: Shc2OncologyMcodeCodeableConcept;
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
}

export interface Shc2OncologyMcodeMedicationStatement {
  resourceType: "MedicationStatement";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  extension: [Shc2OncologyMcodeProcedureIntentExtension];
  status: TherapyStatus;
  statusReason?: [Shc2OncologyMcodeCodeableConcept];
  medicationCodeableConcept: Shc2OncologyMcodeCodeableConcept;
  subject: Shc2OncologyMcodeReference;
  effectivePeriod: Shc2OncologyMcodePeriod;
  reasonReference: [Shc2OncologyMcodeReference];
  note?: Shc2OncologyMcodeAnnotation[];
}

export interface Shc2OncologyMcodeProcedureIntentExtension {
  url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent";
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
}

export interface Shc2OncologyMcodeImmunotherapyFlag {
  resourceType: "Flag";
  id?: FhirId;
  meta?: Shc2OncologyMcodeDerivedMeta;
  status: "active";
  category: [Shc2OncologyMcodeCodeableConcept];
  code: Shc2OncologyMcodeCodeableConcept;
  subject: Shc2OncologyMcodeReference;
  period: Shc2OncologyMcodePeriod;
  author?: Shc2OncologyMcodeReference;
}

export interface Shc2OncologyMcodeRadiotherapyVolume {
  resourceType: "BodyStructure";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  description: string;
  patient: Shc2OncologyMcodeReference;
}

export interface Shc2OncologyMcodeRadiotherapyCourseSummary {
  resourceType: "Procedure";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  extension: Shc2OncologyMcodeRadiotherapyExtension[];
  status: RadiotherapyStatus;
  category?: Shc2OncologyMcodeCodeableConcept;
  code: Shc2OncologyMcodeCodeableConcept;
  subject: Shc2OncologyMcodeReference;
  performedPeriod: Shc2OncologyMcodePeriod;
  reasonReference: [Shc2OncologyMcodeReference];
  bodySite?: [Shc2OncologyMcodeCodeableConcept];
  note?: [Shc2OncologyMcodeAnnotation];
}

export type Shc2OncologyMcodeRadiotherapyExtension =
  | Shc2OncologyMcodeRtSessionsExtension
  | Shc2OncologyMcodeRtDoseExtension
  | Shc2OncologyMcodeRtModalityAndTechniqueExtension;

export interface Shc2OncologyMcodeRtSessionsExtension {
  url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions";
  valueUnsignedInt: number;
}

export interface Shc2OncologyMcodeRtDoseExtension {
  url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume";
  extension: Shc2OncologyMcodeRtDoseSubExtension[];
}

export type Shc2OncologyMcodeRtDoseSubExtension =
  | {
      url: "volume";
      valueReference: Shc2OncologyMcodeReference;
    }
  | {
      url: "totalDoseDelivered";
      valueQuantity: Shc2OncologyMcodeCgyQuantity;
    }
  | {
      url: "fractionsDelivered";
      valueUnsignedInt: number;
    };

export interface Shc2OncologyMcodeCgyQuantity {
  value: number;
  unit: "cGy";
  system: "http://unitsofmeasure.org";
  code: "cGy";
}

export interface Shc2OncologyMcodeRtModalityAndTechniqueExtension {
  url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique";
  extension: Shc2OncologyMcodeRtModTechSubExtension[];
}

export type Shc2OncologyMcodeRtModTechSubExtension =
  | {
      url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality";
      valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
    }
  | {
      url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-technique";
      valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
    };

export interface Shc2OncologyMcodeSurgicalProcedure {
  resourceType: "Procedure";
  id?: FhirId;
  meta?: Shc2OncologyMcodeResourceMeta;
  status: "completed";
  category?: Shc2OncologyMcodeCodeableConcept;
  code: Shc2OncologyMcodeCodeableConcept;
  subject: Shc2OncologyMcodeReference;
  performedDateTime: OncologyDate;
  reasonReference: [Shc2OncologyMcodeReference];
  outcome?: Shc2OncologyMcodeCodeableConcept;
}

export interface Shc2OncologyMcodeResourceMeta {
  profile: string[];
}

export interface Shc2OncologyMcodeDerivedMeta {
  profile?: string[];
  tag?: [Shc2OncologyMcodeCoding];
}

export interface Shc2OncologyMcodeReference {
  reference: string;
}

export interface Shc2OncologyMcodeIdentifier {
  system?: string;
  value: string;
}

export interface Shc2OncologyMcodePatientIdentifier {
  system: string;
  value: string;
}

export interface Shc2OncologyMcodeCoding {
  system: string;
  code: string;
  display?: string;
}

export interface Shc2OncologyMcodeCodeableConcept {
  coding?: Shc2OncologyMcodeCoding[];
  text?: string;
}

export interface Shc2OncologyMcodePeriod {
  start: OncologyDate;
  end?: OncologyDate;
}

export interface Shc2OncologyMcodeAnnotation {
  text: string;
}

export interface Shc2OncologyMcodeQuantity {
  value: number;
  comparator?: QuantityComparator;
  unit?: string;
  system?: string;
  code?: string;
}

export interface Shc2OncologyMcodePhoneContactPoint {
  system: "phone";
  value: string;
}

export interface ShlInput {
  url: string;
  key: string;
  exp?: number;
  flag?: string;
  label?: string;
  v?: 1;
}

export type FhirId = string;

export type FhirInstant = string;

export type OncologyDate = string;

export type QuantityComparator =
  | "<"
  | "<="
  | ">="
  | ">";

export type AdministrativeGender =
  | "male"
  | "female"
  | "other"
  | "unknown";

export type TherapyStatus =
  | "active"
  | "completed"
  | "intended"
  | "stopped"
  | "on-hold"
  | "unknown"
  | "not-taken";

export type RadiotherapyStatus =
  | "completed"
  | "in-progress";

export type EcogScore =
  | 0
  | 1
  | 2
  | 3
  | 4;

export type KarnofskyScore = 10 | 20 | 30 | 40 | 50 | 60 | 70 | 80 | 90 | 100;
