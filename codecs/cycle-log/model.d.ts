/**
 * cycle-log model: closed FHIR R4 card-contents contract for consumer menstrual-cycle
 * and reproductive health logs spanning up to 10,000 days.
 *
 * Normative TypeScript definition of the JSON card contents encoded by `shc_encode`
 * and emitted by `shc_decode` in `cycle-log.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/cycle-log/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle` and
 *   `https://lab.smarthealth.cards/StructureDefinition/cycle-log-bundle`, closed base FHIR R4
 *   profiles with local CodeSystem `https://lab.smarthealth.cards/CodeSystem/cycle-log`)
 * - Full FHIR Lockdown: `shc_encode` accepts ONLY the canonical card-contents envelope
 *   `{ "bundle"?: Shc2CycleLogBundle, "shlink"?: ShlInput }` and `shc_decode` ALWAYS emits
 *   `{"bundle":<Bundle>}`, `{"bundle":<Bundle>,"shlink":<ShLink>}`, or `{"shlink":<ShLink>}`,
 *   with bit-for-bit idempotence `shc_encode(shc_decode(wire)) === wire`.
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset; non-canonical
 *   wire payloads rejected)
 * - Wire & precision: adaptive context-modelled range coder + static/DEFLATE string pool
 *   (`PoolProfile::Deflate32k`), max `4096` wire bytes, up to `10,000` calendar days and
 *   `20,000` clinical facts
 * - Entry type: `Shc2CycleLogCardContents`
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout), [`MAPPING.md`](./MAPPING.md)
 *   (FHIR mapping), and [`profiles/`](./profiles/) (compiled closed FHIR R4 StructureDefinitions)
 *
 * Conventions
 * - Closed FHIR profiles: Every resource and complex datatype accepts ONLY the closed fields
 *   declared in `codecs/cycle-log/profiles/input/fsh/*.fsh`. Contained resources, `implicitRules`,
 *   `language`, `text` narratives, `extension`, `modifierExtension`, primitive extensions (`_*`),
 *   unknown keys, duplicate JSON object keys, and dangling references are strictly rejected.
 * - Addressing: Every `Bundle.entry[]` carries a distinct `fullUrl`. External inputs may use
 *   `urn:uuid:...`, `resource:N`, or RESTful URLs; decoded output uses sequential `resource:N`.
 * - Dates & timestamps:
 *   - `Bundle.timestamp`: FHIR `instant` (`YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)` in `2000-01-01..2099-12-31`,
 *     quarter-hour UTC offset, never `-00:00`).
 *   - `Observation.effectiveDateTime` & `MedicationStatement.effectiveDateTime`: `YYYY-MM-DD` or
 *     `YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)` in `2000-01-01..2099-12-31`.
 *   - `Observation.effectivePeriod`: `start` and `end` calendar dates `YYYY-MM-DD` with `end >= start`.
 *   - `Patient.birthDate` & `Condition.onsetDateTime`: partial date `YYYY`, `YYYY-MM`, or `YYYY-MM-DD`
 *     in `1900..=2150`.
 *   - `Procedure.performedDateTime`: partial date `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or full timestamp
 *     `YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)` in `1900..=2150`.
 * - Concepts: Built-in Observation codes, symptoms, medications, conditions, procedures, intervals,
 *   and screening answers use `LOINC`, `SNOMED CT`, and `https://lab.smarthealth.cards/CodeSystem/cycle-log`.
 *   Any non-built-in escape concept may carry `coding[0].display` and/or `text` (or text-only `{ text }`);
 *   all occurrences of the same `(system, code)` must agree on `display` and `text` (`<= 512` distinct labels).
 * - Numeric grammar: Integers (`pain` 0..10, `volume` 0..500 mL, `sleep` 0..1440 min, numeric screening
 *   answers) have no decimal point; temperatures (`bbt`, `skinTemp`) carry up to 2 decimal places;
 *   medication doses and custom quantities carry up to 6 decimal places. Scientific notation and `-0`
 *   are rejected.
 */

/* ── Primitive string aliases ── */

/**
 * FHIR R4 logical resource ID (`[A-Za-z0-9\-.]{1,64}`).
 * @maxLength 64
 * @example "0"
 */
export type FhirId = string;

/**
 * FHIR R4 `instant` (`YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)`) in `2000-01-01..2099-12-31`
 * with Z or quarter-hour UTC offset (never `-00:00`).
 * @example "2026-03-01T08:30:00-05:00"
 */
export type FhirInstant = string;

/**
 * Daily timeline calendar date `YYYY-MM-DD` in `2000-01-01..2099-12-31`.
 * @example "2026-01-16"
 */
export type CalendarDate = string;

/**
 * Daily timeline FHIR `dateTime`: `YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)`
 * in `2000-01-01..2099-12-31`.
 * @example "2026-01-16T07:15:00-05:00"
 */
export type DailyDateTime = string;

/**
 * Partial FHIR date (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`) in `1900..=2150`.
 * @example "1994-06-15"
 */
export type PartialDate = string;

/**
 * Procedure FHIR `dateTime`: `YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or
 * `YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)` in `1900..=2150`.
 * @example "2024-04-10"
 */
export type ProcedureDateTime = string;

/**
 * Allowed `Condition.clinicalStatus.coding[0].code` values from
 * `http://terminology.hl7.org/CodeSystem/condition-clinical`.
 * @fhir-required
 */
export type ConditionClinicalStatus =
  /** The subject is currently experiencing the condition or there is evidence of the condition. */
  | "active"
  /** The subject is experiencing a re-occurrence of a previously resolved condition. */
  | "recurrence"
  /** The subject is experiencing a return of a condition after a period of improvement or remission. */
  | "relapse"
  /** The subject is no longer experiencing the condition. */
  | "inactive"
  /** The subject is no longer experiencing the condition, though there is a risk of return. */
  | "remission"
  /** The subject is no longer experiencing the condition and there is a negligible risk of recurrence. */
  | "resolved";

/**
 * Allowed `MedicationStatement.status` values (`completed` = taken, `not-taken` = missed).
 * Restricts `http://hl7.org/fhir/CodeSystem/medication-statement-status` to taken vs missed logs.
 * @profile-fixed
 */
export type MedicationStatementStatus =
  /** The medication dose was taken. */
  | "completed"
  /** The scheduled medication dose was explicitly recorded as not taken. */
  | "not-taken";

/* ── Top-level card-contents envelope ── */

/**
 * Canonical CODEC-ABI v0.2 card-contents envelope accepted by `shc_encode` and emitted by
 * `shc_decode` for `cycle-log`.
 *
 * Must contain `bundle`, `shlink`, or both. Pairing `shlink` with an empty anonymous-patient-only
 * Bundle is rejected (omit `bundle` for a link-only card). Bare `{ "resourceType": "Bundle", ... }`,
 * empty `{}`, and unknown keys are rejected.
 */
export interface Shc2CycleLogCardContents {
  /**
   * Closed FHIR R4 `collection` `Bundle` conforming to
   * `https://lab.smarthealth.cards/StructureDefinition/shc2-cycle-log-bundle`.
   */
  bundle?: Shc2CycleLogBundle;
  /**
   * Optional embedded SMART Health Link pointing to a fuller remote clinical record
   * or longitudinal chart. May appear alone (link-only card) or alongside `bundle`.
   */
  shlink?: ShlInput;
}

/**
 * Embedded SMART Health Link (`shlink`) carried inside the card-contents envelope.
 */
export interface ShlInput {
  /**
   * Manifest URL (`https://...`), `1..=512` UTF-8 bytes, no NUL bytes.
   * @maxLength 512
   * @example "https://shl.example.org/m/k9x2v4p8q1r7n5m3"
   */
  url: string;
  /**
   * 32-byte AES-256-GCM key encoded as 43 unpadded base64url characters.
   * @maxLength 43
   * @example "dGVzdC1zaGxpbmtzLTMyLWJ5dGUta2V5LXZhbHVlLTA"
   */
  key: string;
  /**
   * Optional Unix expiration timestamp in whole seconds (`0..=9007199254740991`).
   * @minimum 0
   */
  exp?: number;
  /**
   * Optional SMART Health Link flags string (e.g. `"L"`, `"P"`, `"LP"`), `1..=16` ASCII chars.
   * @maxLength 16
   */
  flag?: string;
  /**
   * Optional short human-readable label for the link, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  label?: string;
  /**
   * Optional SHL specification version number (always `1` when present on input; omitted on decode).
   * @minimum 1
   * @maximum 1
   */
  v?: 1;
}

/* ── Closed FHIR R4 Bundle & Metadata ── */

/**
 * Closed `Bundle.meta` carrying optional closed profile URL(s) and/or the `SUBSETTED` tag.
 */
export interface Shc2CycleLogBundleMeta {
  /**
   * Optional declared closed Bundle profile URLs (`shc2-cycle-log-bundle` and/or `cycle-log-bundle`).
   * @minItems 1
   * @maxItems 2
   */
  profile?: string[];
  /**
   * Optional single `v3-ObservationValue#SUBSETTED` tag indicating the card was reduced/omitted.
   * @minItems 1
   * @maxItems 1
   */
  tag?: Shc2CycleLogSubsettedTag[];
}

/**
 * Closed `Coding` for the FHIR `v3-ObservationValue#SUBSETTED` Bundle tag.
 */
export interface Shc2CycleLogSubsettedTag {
  /** Always `"http://terminology.hl7.org/CodeSystem/v3-ObservationValue"`. */
  system: "http://terminology.hl7.org/CodeSystem/v3-ObservationValue";
  /** Always `"SUBSETTED"`. */
  code: "SUBSETTED";
  /** Optional display string (`"subsetted"` when present). */
  display?: "subsetted";
}

/**
 * Closed resource `meta` carrying 1..2 declared `cycle-log` profile URLs.
 */
export interface Shc2CycleLogResourceMeta {
  /**
   * Declared closed resource profile URL(s) under `https://lab.smarthealth.cards/StructureDefinition/`.
   * @minItems 1
   * @maxItems 2
   */
  profile: string[];
}

/**
 * Closed FHIR R4 `collection` `Bundle` (`shc2-cycle-log-bundle`).
 *
 * Entry cardinalities enforced by `cycle-log.wasm` and `Shc2CycleLogBundle`:
 * - `Patient` (`Shc2CycleLogPatient`): exactly `1`
 * - `Device` (`Shc2CycleLogDevice`): `0..1`
 * - `Condition` (`Shc2CycleLogCondition`): `0..*`
 * - `Procedure` (`Shc2CycleLogProcedure`): `0..512`
 * - `MedicationStatement` (`Shc2CycleLogMedicationStatement`): `0..*`
 * - `Observation` (`Shc2CycleLogObservation`): `0..*` (intervals `0..256`, custom series `0..32`)
 * - Total clinical facts across all entries: `<= 20,000`; dated span: `<= 10,000` calendar days.
 */
export interface Shc2CycleLogBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Optional FHIR logical ID (`[A-Za-z0-9\-.]{1,64}`). */
  id?: FhirId;
  /** Optional closed Bundle metadata (`profile` and/or `SUBSETTED` `tag`). */
  meta?: Shc2CycleLogBundleMeta;
  /** Always `"collection"`. */
  type: "collection";
  /** Optional export instant (`YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)` in `2000..=2099`). */
  timestamp?: FhirInstant;
  /**
   * Closed list of Bundle entries (`>= 1`, starting with 1 `Patient` on decoded output).
   * @minItems 1
   */
  entry: Shc2CycleLogBundleEntry[];
}

/** Single closed `Bundle.entry` pairing a unique `fullUrl` with a closed resource. */
export interface Shc2CycleLogBundleEntry {
  /**
   * Unique entry URI (`resource:N`, `urn:uuid:...`, or absolute URL), `1..=512` ASCII chars.
   * Decoded output always uses sequential `"resource:N"`.
   * @maxLength 512
   * @example "resource:0"
   */
  fullUrl: string;
  /** Closed FHIR R4 resource conforming to one of the 6 `Shc2CycleLog*` entry profiles. */
  resource: Shc2CycleLogBundleResource;
}

/** Discriminated union of the 6 closed resource profiles permitted inside `Shc2CycleLogBundle.entry[]`. */
export type Shc2CycleLogBundleResource =
  | Shc2CycleLogPatient
  | Shc2CycleLogDevice
  | Shc2CycleLogCondition
  | Shc2CycleLogProcedure
  | Shc2CycleLogMedicationStatement
  | Shc2CycleLogObservation;

/* ── Closed FHIR R4 Datatypes ── */

/** Closed FHIR R4 `Reference` carrying only `reference`. */
export interface Shc2CycleLogReference {
  /**
   * Internal Bundle reference (`resource:N`, `urn:uuid:...`, or `ResourceType/id`) resolving
   * to the Bundle's `Patient` or `Device` entry.
   * @maxLength 512
   * @example "resource:0"
   */
  reference: string;
}

/** Closed FHIR R4 `Coding` carrying `system`, `code`, and optional `display`. */
export interface Shc2CycleLogCoding {
  /**
   * Code system URI (e.g. `http://loinc.org`, `http://snomed.info/sct`,
   * `https://lab.smarthealth.cards/CodeSystem/cycle-log`), `3..=255` ASCII chars.
   * @maxLength 255
   */
  system: string;
  /**
   * Code within `system` (`1..=128` Unicode chars; valid SNOMED CT ID when `system` is SNOMED CT).
   * @maxLength 128
   */
  code: string;
  /**
   * Optional human-readable display string (`1..=128` Unicode chars). On built-in concepts, may be
   * omitted or match the official verified built-in display (always hydrated on decode at 0 wire bytes);
   * consistent per `(system, code)` on escapes.
   * @maxLength 128
   */
  display?: string;
}

/** Closed FHIR R4 `CodeableConcept` carrying 0..1 `coding` and/or `text` (at least one required). */
export interface Shc2CycleLogCodeableConcept {
  /**
   * Optional single-element `Coding` array.
   * @minItems 1
   * @maxItems 1
   */
  coding?: Shc2CycleLogCoding[];
  /**
   * Optional plain-text label (`1..=128` Unicode chars); forbidden on built-in concepts, preserved on escapes.
   * @maxLength 128
   */
  text?: string;
}

/** Closed UCUM `Quantity` (`unit === code`, `system === "http://unitsofmeasure.org"`). */
export interface Shc2CycleLogQuantity {
  /** Numeric quantity value (exact decimal; no scientific notation or `-0`). */
  value: number;
  /**
   * UCUM unit string matching `code` (`1..=64` printable ASCII chars).
   * @maxLength 64
   */
  unit: string;
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /**
   * UCUM unit code matching `unit` (`1..=64` printable ASCII chars).
   * @maxLength 64
   */
  code: string;
}

/** Closed FHIR R4 `Period` for multi-day interval Observations (`end >= start`). */
export interface Shc2CycleLogPeriod {
  /** Inclusive start calendar date (`YYYY-MM-DD` in `2000-01-01..2099-12-31`). */
  start: CalendarDate;
  /** Inclusive end calendar date (`YYYY-MM-DD` in `2000-01-01..2099-12-31`, `>= start`). */
  end: CalendarDate;
}

/** Closed FHIR R4 `HumanName` carrying `family` and/or `1..=3` `given` names. */
export interface Shc2CycleLogHumanName {
  /**
   * Optional family name (`1..=64` Unicode chars).
   * @maxLength 64
   */
  family?: string;
  /**
   * Optional given names (`1..=3` items, each `1..=64` Unicode chars).
   * @minItems 1
   * @maxItems 3
   */
  given?: string[];
}

/* ── Closed Resource Profiles ── */

/**
 * Closed FHIR R4 `Patient` (`shc2-cycle-log-patient`), required exactly once per Bundle.
 * Identity-free cards omit `name` and `birthDate` and carry `id: "0"`.
 */
export interface Shc2CycleLogPatient {
  /** Always `"Patient"`. */
  resourceType: "Patient";
  /** Optional FHIR logical ID (required when neither `name` nor `birthDate` is present; `"0"` on decode). */
  id?: FhirId;
  /** Optional closed resource metadata (`profile` only). */
  meta?: Shc2CycleLogResourceMeta;
  /**
   * Optional single-element `HumanName` array.
   * @minItems 1
   * @maxItems 1
   */
  name?: Shc2CycleLogHumanName[];
  /** Optional birth date (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD` in `1900..=2150`). */
  birthDate?: PartialDate;
}

/** Closed `Device.deviceName` entry carrying the user-friendly source app name. */
export interface Shc2CycleLogDeviceName {
  /**
   * Application name (`1..=64` Unicode chars).
   * @maxLength 64
   */
  name: string;
  /** Always `"user-friendly-name"`. */
  type: "user-friendly-name";
}

/** Closed `Device.version` entry carrying the source app version string. */
export interface Shc2CycleLogDeviceVersion {
  /**
   * Application version (`1..=32` Unicode chars).
   * @maxLength 32
   */
  value: string;
}

/**
 * Closed FHIR R4 `Device` (`shc2-cycle-log-device`, `0..1` per Bundle) naming the source application.
 */
export interface Shc2CycleLogDevice {
  /** Always `"Device"`. */
  resourceType: "Device";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed resource metadata (`profile` only). */
  meta?: Shc2CycleLogResourceMeta;
  /**
   * Single-element `deviceName` array identifying the source app.
   * @minItems 1
   * @maxItems 1
   */
  deviceName: Shc2CycleLogDeviceName[];
  /**
   * Optional single-element `version` array giving the source app version.
   * @minItems 1
   * @maxItems 1
   */
  version?: Shc2CycleLogDeviceVersion[];
}

/** Closed `Condition.clinicalStatus.coding[0]` entry. */
export interface Shc2CycleLogConditionStatusCoding {
  /** Always `"http://terminology.hl7.org/CodeSystem/condition-clinical"`. */
  system: "http://terminology.hl7.org/CodeSystem/condition-clinical";
  /** Required FHIR R4 condition clinical status code. */
  code: ConditionClinicalStatus;
  /** Optional official FHIR R4 condition clinical status display string (`Active`, `Recurrence`, `Relapse`, `Inactive`, `Remission`, `Resolved`). */
  display?: string;
}

/** Closed `Condition.clinicalStatus` `CodeableConcept` (1 coding, optional official display, no text). */
export interface Shc2CycleLogConditionStatus {
  /**
   * Single-element `condition-clinical` coding array.
   * @minItems 1
   * @maxItems 1
   */
  coding: Shc2CycleLogConditionStatusCoding[];
}

/**
 * Closed FHIR R4 `Condition` (`shc2-cycle-log-condition`) for self-reported medical conditions.
 */
export interface Shc2CycleLogCondition {
  /** Always `"Condition"`. */
  resourceType: "Condition";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed resource metadata (`profile` only). */
  meta?: Shc2CycleLogResourceMeta;
  /** Optional clinical status (`active`, `recurrence`, `relapse`, `inactive`, `remission`, or `resolved`). */
  clinicalStatus?: Shc2CycleLogConditionStatus;
  /** Condition concept (built-in SNOMED CT table or any escape concept). */
  code: Shc2CycleLogCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2CycleLogReference;
  /** Optional onset partial date (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD` in `1900..=2150`). */
  onsetDateTime?: PartialDate;
  /** Self-reported asserter reference resolving to the Bundle's `Patient`. */
  asserter: Shc2CycleLogReference;
}

/**
 * Closed FHIR R4 `Procedure` (`shc2-cycle-log-procedure`, `0..512` per Bundle) for reproductive
 * or surgical procedures.
 */
export interface Shc2CycleLogProcedure {
  /** Always `"Procedure"`. */
  resourceType: "Procedure";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed resource metadata (`profile` only). */
  meta?: Shc2CycleLogResourceMeta;
  /** Always `"completed"`. */
  status: "completed";
  /** Procedure concept (built-in SNOMED CT table or any escape concept). */
  code: Shc2CycleLogCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2CycleLogReference;
  /** Procedure date or timestamp (`YYYY`, `YYYY-MM`, `YYYY-MM-DD`, or `YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)`). */
  performedDateTime: ProcedureDateTime;
}

/** Closed `MedicationStatement.dosage[].doseAndRate[]` entry carrying a UCUM `doseQuantity`. */
export interface Shc2CycleLogDoseAndRate {
  /** Positive UCUM medication dose quantity (`> 0`, up to 6 decimal places). */
  doseQuantity: Shc2CycleLogQuantity;
}

/** Closed `MedicationStatement.dosage[]` entry carrying one `doseAndRate`. */
export interface Shc2CycleLogDosage {
  /**
   * Single-element `doseAndRate` array.
   * @minItems 1
   * @maxItems 1
   */
  doseAndRate: Shc2CycleLogDoseAndRate[];
}

/**
 * Closed FHIR R4 `MedicationStatement` (`shc2-cycle-log-medication-statement`) recording a taken
 * (`completed`) or missed (`not-taken`) medication with optional UCUM dose.
 */
export interface Shc2CycleLogMedicationStatement {
  /** Always `"MedicationStatement"`. */
  resourceType: "MedicationStatement";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed resource metadata (`profile` only). */
  meta?: Shc2CycleLogResourceMeta;
  /** Whether the medication was taken (`completed`) or missed (`not-taken`). */
  status: MedicationStatementStatus;
  /** Medication concept (built-in SNOMED CT table or any escape concept). */
  medicationCodeableConcept: Shc2CycleLogCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2CycleLogReference;
  /** Daily timeline date or timestamp (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)`). */
  effectiveDateTime: DailyDateTime;
  /**
   * Optional single-element `dosage` array carrying one positive UCUM `doseQuantity`.
   * @minItems 1
   * @maxItems 1
   */
  dosage?: Shc2CycleLogDosage[];
}

/** Closed `Observation.category[].coding[0]` entry for FHIR R4 vital-sign Observations. */
export interface Shc2CycleLogVitalCategoryCoding {
  /** Always `"http://terminology.hl7.org/CodeSystem/observation-category"`. */
  system: "http://terminology.hl7.org/CodeSystem/observation-category";
  /** Always `"vital-signs"`. */
  code: "vital-signs";
  /** Optional display string (`"Vital Signs"` when present). */
  display?: "Vital Signs";
}

/** Closed `Observation.category[]` entry required on and only on R4 vital-sign custom Observations. */
export interface Shc2CycleLogVitalCategory {
  /**
   * Single-element `vital-signs` coding array.
   * @minItems 1
   * @maxItems 1
   */
  coding: Shc2CycleLogVitalCategoryCoding[];
}

/** Closed `Observation.component[]` entry for temperature exclusions and custom multi-component readings. */
export interface Shc2CycleLogObservationComponent {
  /** Component concept (`reading-excluded`, `reading-exclusion-reason`, or custom component code). */
  code: Shc2CycleLogCodeableConcept;
  /** Boolean component value (mutually exclusive with `valueCodeableConcept` and `valueQuantity`). */
  valueBoolean?: boolean;
  /** Coded component value (mutually exclusive with `valueBoolean` and `valueQuantity`). */
  valueCodeableConcept?: Shc2CycleLogCodeableConcept;
  /** UCUM Quantity component value (mutually exclusive with `valueBoolean` and `valueCodeableConcept`). */
  valueQuantity?: Shc2CycleLogQuantity;
}

/**
 * Closed FHIR R4 `Observation` (`shc2-cycle-log-observation`) representing daily cycle facts
 * (bleeding, flow, volume, pain, symptoms, BBT, wearable skin temperature, cervical mucus,
 * ovulation/PdG/pregnancy tests, sex, mood, energy, sleep, pill log), multi-day intervals
 * (`effectivePeriod`), screening answers, and custom boolean/coded/quantity/component series.
 */
export interface Shc2CycleLogObservation {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed resource metadata (`profile` only). */
  meta?: Shc2CycleLogResourceMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Optional single-element `vital-signs` category (required on and only on custom Observations
   * whose LOINC code is an R4 vital sign).
   * @minItems 1
   * @maxItems 1
   */
  category?: Shc2CycleLogVitalCategory[];
  /** Observation concept (built-in cycle-log/LOINC/SNOMED code or custom series code). */
  code: Shc2CycleLogCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2CycleLogReference;
  /** Daily timeline date or timestamp (mutually exclusive with `effectivePeriod`). */
  effectiveDateTime?: DailyDateTime;
  /** Multi-day calendar date range for interval Observations (mutually exclusive with `effectiveDateTime`). */
  effectivePeriod?: Shc2CycleLogPeriod;
  /** Boolean observation value (bleeding, pill log, custom boolean series). */
  valueBoolean?: boolean;
  /** Coded observation value (flow, symptom, coded series, intervals, coded answers, custom coded series). */
  valueCodeableConcept?: Shc2CycleLogCodeableConcept;
  /** UCUM Quantity observation value (pain, volume, sleep, BBT, skinTemp, numeric answers, custom quantity series). */
  valueQuantity?: Shc2CycleLogQuantity;
  /** Reference resolving to the Bundle's `Device` (present iff the Bundle contains a `Device` entry). */
  device?: Shc2CycleLogReference;
  /**
   * Optional components (`1..=2` exclusion components on BBT/skinTemp, or `1..=16` components on
   * custom multi-component readings such as blood pressure panels).
   * @minItems 1
   * @maxItems 16
   */
  component?: Shc2CycleLogObservationComponent[];
}
