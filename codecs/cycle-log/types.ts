/**
 * Internal TypeScript types for the cycle-log Pack's Compose helpers and tests (from-bundle.ts, budget.ts,
 * test helpers). Not a published contract: cards made with this Pack carry plain FHIR R4 Bundles,
 * and the closed FHIR profiles in profiles/ define what those Bundles may hold.
 */

export type FhirId = string;

export type FhirInstant = string;

export type CalendarDate = string;

export type DailyDateTime = string;

export type PartialDate = string;

export type ProcedureDateTime = string;

export type ConditionClinicalStatus =
  | "active"
  | "recurrence"
  | "relapse"
  | "inactive"
  | "remission"
  | "resolved";

export type MedicationStatementStatus =
  | "completed"
  | "not-taken";

export interface Shc2CycleLogCardContents {
  bundle?: Shc2CycleLogBundle;
  shlink?: ShlInput;
}

export interface ShlInput {
  url: string;
  key: string;
  exp?: number;
  flag?: string;
  label?: string;
  v?: 1;
}

export interface Shc2CycleLogBundleMeta {
  profile?: string[];
  tag?: Shc2CycleLogSubsettedTag[];
}

export interface Shc2CycleLogSubsettedTag {
  system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";
  code: "SUBSETTED";
  display?: "subsetted";
}

export interface Shc2CycleLogResourceMeta {
  profile: string[];
}

export interface Shc2CycleLogBundle {
  resourceType: "Bundle";
  id?: FhirId;
  meta?: Shc2CycleLogBundleMeta;
  type: "collection";
  timestamp?: FhirInstant;
  entry: Shc2CycleLogBundleEntry[];
}

export interface Shc2CycleLogBundleEntry {
  fullUrl: string;
  resource: Shc2CycleLogBundleResource;
}

export type Shc2CycleLogBundleResource =
  | Shc2CycleLogPatient
  | Shc2CycleLogDevice
  | Shc2CycleLogCondition
  | Shc2CycleLogProcedure
  | Shc2CycleLogMedicationStatement
  | Shc2CycleLogObservation;

export interface Shc2CycleLogReference {
  reference: string;
}

export interface Shc2CycleLogCoding {
  system: string;
  code: string;
  display?: string;
}

export interface Shc2CycleLogCodeableConcept {
  coding?: Shc2CycleLogCoding[];
  text?: string;
}

export interface Shc2CycleLogQuantity {
  value: number;
  unit: string;
  system: "http://unitsofmeasure.org";
  code: string;
}

export interface Shc2CycleLogPeriod {
  start: CalendarDate;
  end: CalendarDate;
}

export interface Shc2CycleLogHumanName {
  family?: string;
  given?: string[];
}

export interface Shc2CycleLogPatient {
  resourceType: "Patient";
  id?: FhirId;
  meta?: Shc2CycleLogResourceMeta;
  name?: Shc2CycleLogHumanName[];
  birthDate?: PartialDate;
}

export interface Shc2CycleLogDeviceName {
  name: string;
  type: "user-friendly-name";
}

export interface Shc2CycleLogDeviceVersion {
  value: string;
}

export interface Shc2CycleLogDevice {
  resourceType: "Device";
  id?: FhirId;
  meta?: Shc2CycleLogResourceMeta;
  deviceName: Shc2CycleLogDeviceName[];
  version?: Shc2CycleLogDeviceVersion[];
}

export interface Shc2CycleLogConditionStatusCoding {
  system: "http://terminology.hl7.org/CodeSystem/condition-clinical";
  code: ConditionClinicalStatus;
  display?: string;
}

export interface Shc2CycleLogConditionStatus {
  coding: Shc2CycleLogConditionStatusCoding[];
}

export interface Shc2CycleLogCondition {
  resourceType: "Condition";
  id?: FhirId;
  meta?: Shc2CycleLogResourceMeta;
  clinicalStatus?: Shc2CycleLogConditionStatus;
  code: Shc2CycleLogCodeableConcept;
  subject: Shc2CycleLogReference;
  onsetDateTime?: PartialDate;
  asserter: Shc2CycleLogReference;
}

export interface Shc2CycleLogProcedure {
  resourceType: "Procedure";
  id?: FhirId;
  meta?: Shc2CycleLogResourceMeta;
  status: "completed";
  code: Shc2CycleLogCodeableConcept;
  subject: Shc2CycleLogReference;
  performedDateTime: ProcedureDateTime;
}

export interface Shc2CycleLogDoseAndRate {
  doseQuantity: Shc2CycleLogQuantity;
}

export interface Shc2CycleLogDosage {
  doseAndRate: Shc2CycleLogDoseAndRate[];
}

export interface Shc2CycleLogMedicationStatement {
  resourceType: "MedicationStatement";
  id?: FhirId;
  meta?: Shc2CycleLogResourceMeta;
  status: MedicationStatementStatus;
  medicationCodeableConcept: Shc2CycleLogCodeableConcept;
  subject: Shc2CycleLogReference;
  effectiveDateTime: DailyDateTime;
  dosage?: Shc2CycleLogDosage[];
}

export interface Shc2CycleLogVitalCategoryCoding {
  system: "http://terminology.hl7.org/CodeSystem/observation-category";
  code: "vital-signs";
  display?: "Vital Signs";
}

export interface Shc2CycleLogVitalCategory {
  coding: Shc2CycleLogVitalCategoryCoding[];
}

export interface Shc2CycleLogObservationComponent {
  code: Shc2CycleLogCodeableConcept;
  valueBoolean?: boolean;
  valueCodeableConcept?: Shc2CycleLogCodeableConcept;
  valueQuantity?: Shc2CycleLogQuantity;
}

export interface Shc2CycleLogObservation {
  resourceType: "Observation";
  id?: FhirId;
  meta?: Shc2CycleLogResourceMeta;
  status: "final";
  category?: Shc2CycleLogVitalCategory[];
  code: Shc2CycleLogCodeableConcept;
  subject: Shc2CycleLogReference;
  effectiveDateTime?: DailyDateTime;
  effectivePeriod?: Shc2CycleLogPeriod;
  valueBoolean?: boolean;
  valueCodeableConcept?: Shc2CycleLogCodeableConcept;
  valueQuantity?: Shc2CycleLogQuantity;
  device?: Shc2CycleLogReference;
  component?: Shc2CycleLogObservationComponent[];
}
