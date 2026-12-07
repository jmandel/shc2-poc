/**
 * bp-smbp model: closed FHIR R4 card-contents contract for home blood pressure and
 * self-measured blood pressure (SMBP) logs.
 *
 * Normative TypeScript definition of the JSON card contents encoded by `shc_encode` and emitted
 * by `shc_decode` in `bp-smbp.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/bp-smbp/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle`, closed derivative of
 *   HL7 CardX Hypertension Management IG STU1 `hl7.fhir.uv.cardx-htn-mng#1.0.0`
 *   `http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/average-smbp`,
 *   `http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/self-measured-bp`, and
 *   `http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/smbp-associated-heart-rate`,
 *   plus FHIR R4 `bp` and HL7 PHD `urn:iso:std:iso:11073:10101#528391`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset;
 *   `shc_encode(shc_decode(wire)) === wire` bit-for-bit; non-canonical wire payloads rejected)
 * - Wire & precision: exact integer mmHg and bpm readings (`1..=512` readings), same-period (AM/PM)
 *   delta prediction with bounded Rice + ULEB128 coding, `shc2-codec-kit::strpool`
 *   (`PoolProfile::Deflate8k`, `<= 4096` uncompressed bytes), max `4096` wire bytes
 * - Derived artifacts: deterministic `codec-derived` summary `Observation` resources synthesized on
 *   decode in pure integer arithmetic and tagged
 *   `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`:
 *   Overall Average BP (`bp-average-overall`, `LOINC#96607-7`), optional 7-Day Recent Average BP
 *   (`bp-average-7d`, emitted when readings span >= 2 calendar days), optional AM Average BP
 *   (`bp-average-am`, local `04:00..=11:59`), optional PM Average BP (`bp-average-pm`, local
 *   `12:00..=23:59`), and ACC/AHA 2017 BP Category (`bp-category`). Optional on `shc_encode` input;
 *   when present, their closed structure and computed values are verified against the primary
 *   readings (conflicting summaries are rejected as `MALFORMED`).
 * - Entry type: `Shc2BpSmbpCardContents` (`shc_encode` accepts ONLY `{ "bundle": Shc2BpSmbpBundle,
 *   "shlink"?: ShlInput }`; `shc_decode` ALWAYS emits `{"bundle":<Bundle>}` or
 *   `{"bundle":<Bundle>,"shlink":<ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout), [`MAPPING.md`](./MAPPING.md)
 *   (FHIR mapping), and [`profiles/`](./profiles/) (compiled closed FHIR R4 StructureDefinitions)
 *
 * Conventions
 * - Closed FHIR profiles: Every resource and complex datatype accepts ONLY the closed fields
 *   declared in `codecs/bp-smbp/profiles/input/fsh/*.fsh`. Contained resources, `implicitRules`,
 *   `language`, `text` narratives, `modifierExtension`, primitive extensions (`_*`), unexpected
 *   extensions, unknown keys, and dangling references are strictly rejected.
 * - Dates & timestamps: `Patient.birthDate` is `YYYY-MM-DD` in `1900-01-01..=2099-12-31`.
 *   `Bundle.timestamp` and `Observation.issued` are FHIR R4 `instant` values
 *   (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)`). Each reading `effectiveDateTime` is a local
 *   minute-precision timestamp (`YYYY-MM-DDTHH:MM:00±HH:MM`, `YYYY-MM-DDTHH:MM±HH:MM`, or
 *   `YYYY-MM-DDTHH:MM:00Z`) in `1970-01-01T00:00..=2099-12-31T23:59`; all readings in a Bundle
 *   MUST share one UTC offset (`-12:00..=+14:00`; `-00:00` rejected) and have unique minute
 *   timestamps. Decoded FHIR timestamps always emit explicit `:00` seconds (`YYYY-MM-DDTHH:MM:00±HH:MM`).
 * - Numeric grammar: All clinical quantities (systolic `50..=300`, diastolic `30..=200` with
 *   `diastolic < systolic`, heart rate `30..=250`, goal systolic `80..=200` and diastolic
 *   `40..=120` with `diastolic < systolic`, `NumberOfMeasurementsExt.valueInteger`, `shlink.exp`)
 *   MUST be exact non-negative JSON integers with no decimal point or scientific notation.
 * - Text encoding: Every string MUST be non-empty valid UTF-8 with no ASCII control characters
 *   (`< 0x20` or `0x7F`). Duplicate JSON object keys are rejected.
 */

/* ── Top-level card-contents envelope ── */

/**
 * Canonical CODEC-ABI v0.2 card-contents envelope accepted by `shc_encode` and emitted by
 * `shc_decode` for `bp-smbp`.
 *
 * Strictly requires `bundle` (`Shc2BpSmbpBundle`) and accepts an optional embedded SMART Health
 * Link (`shlink`). Bare `{ "resourceType": "Bundle", ... }`, empty `{}`, link-only `{ "shlink": ... }`,
 * and unknown keys are rejected.
 */
export interface Shc2BpSmbpCardContents {
  /**
   * Closed FHIR R4 `collection` `Bundle` conforming to
   * `https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle`.
   */
  bundle: Shc2BpSmbpBundle;
  /**
   * Optional embedded SMART Health Link pointing to a fuller remote clinical record
   * (e.g., prenatal chart, medication history, or longitudinal EHR summary).
   */
  shlink?: ShlInput;
}

/* ── Closed FHIR R4 Bundle & Entry Envelope ── */

/**
 * Closed FHIR R4 `collection` `Bundle` profile (`shc2-bp-smbp-bundle`).
 *
 * Entry cardinalities enforced by `bp-smbp.wasm` and `Shc2BpSmbpBundle`:
 * - `Patient` (`Shc2BpSmbpPatient`): exactly `1`
 * - `Device` (`Shc2BpSmbpDevice`): `0..1`
 * - `Goal` (`Shc2BpSmbpGoal`): `0..1`
 * - `Observation` BP reading (`Shc2BpSmbpReading`, `LOINC#85354-9`): `0..=512` (when `0`, summary-only mode requires exactly `1` primary `Shc2BpSmbpAverage` without `codec-derived` tag and `0` standalone heart rates)
 * - `Observation` standalone paired heart rate (`Shc2BpSmbpHeartRate`, `LOINC#8867-4`): `0..=512` (readings mode only)
 * - `Observation` average BP (`Shc2BpSmbpAverage`, `LOINC#96607-7`): `0..=4` (`codec-derived` in readings mode; `1` primary without `codec-derived` tag in summary-only mode)
 * - `Observation` derived ACC/AHA 2017 category (`Shc2BpSmbpCategory`): `0..1`
 *
 * Cross-field rules:
 * - Every `entry[].fullUrl` MUST be unique across the Bundle.
 * - Every internal `Reference.reference` MUST resolve to an entry in this Bundle (`fullUrl` or `ResourceType/id`).
 */
export interface Shc2BpSmbpBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Optional FHIR logical ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed Bundle metadata (`profile` only; `tag` forbidden on Bundle). */
  meta?: Shc2BpSmbpResourceMeta;
  /** Optional FHIR R4 `Bundle.identifier`. */
  identifier?: Shc2BpSmbpIdentifier;
  /** Always `"collection"`. */
  type: "collection";
  /** Optional FHIR R4 `Bundle.timestamp` (`instant`). */
  timestamp?: FhirInstant;
  /**
   * Closed list of Bundle entries (`>= 2`: 1 `Patient` plus `1..=512` BP reading `Observation`s
   * and optional `Device`, `Goal`, paired heart-rate `Observation`s, and `codec-derived` summaries).
   * @minItems 2
   */
  entry: Shc2BpSmbpBundleEntry[];
}

/** Single closed `Bundle.entry` pairing a unique `fullUrl` with a closed resource. */
export interface Shc2BpSmbpBundleEntry {
  /**
   * Unique entry URI (`resource:N`, `urn:uuid:...`, or absolute URL), `1..=512` UTF-8 bytes.
   * Decoded output always uses sequential `"resource:N"`.
   * @maxLength 512
   * @example "resource:0"
   */
  fullUrl: string;
  /** Closed FHIR R4 resource conforming to one of the 7 `Shc2BpSmbp*` entry profiles. */
  resource: Shc2BpSmbpBundleResource;
}

/** Discriminated union of the 7 closed resource profiles permitted inside `Shc2BpSmbpBundle.entry[]`. */
export type Shc2BpSmbpBundleResource =
  | Shc2BpSmbpPatient
  | Shc2BpSmbpDevice
  | Shc2BpSmbpGoal
  | Shc2BpSmbpReading
  | Shc2BpSmbpHeartRate
  | Shc2BpSmbpAverage
  | Shc2BpSmbpCategory;

/* ── Closed Resource Profiles ── */

/**
 * Closed FHIR R4 `Patient` (`shc2-bp-smbp-patient`), required exactly once per Bundle.
 * All demographic fields are optional (a minimal `Patient` with none of them is valid).
 */
export interface Shc2BpSmbpPatient {
  /** Always `"Patient"`. */
  resourceType: "Patient";
  /** Optional FHIR logical ID (`"0"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2BpSmbpResourceMeta;
  /**
   * Optional patient identifier (`1` entry when present, e.g., medical record number).
   * @minItems 1
   * @maxItems 1
   */
  identifier?: Shc2BpSmbpIdentifier[];
  /**
   * Optional patient name (`1` `HumanName` entry when present; requires `family` and/or `given`).
   * @minItems 1
   * @maxItems 1
   */
  name?: Shc2BpSmbpHumanName[];
  /** Optional patient administrative gender (`http://hl7.org/fhir/administrative-gender`). */
  gender?: AdministrativeGender;
  /** Optional patient date of birth (`YYYY-MM-DD`, `1900-01-01..=2099-12-31`). */
  birthDate?: IsoDate;
}

/**
 * Closed FHIR R4 `Device` (`shc2-bp-smbp-device`) representing a validated home blood pressure monitor.
 */
export interface Shc2BpSmbpDevice {
  /** Always `"Device"`. */
  resourceType: "Device";
  /** Optional FHIR logical ID (`"1"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2BpSmbpResourceMeta;
  /**
   * Optional Unique Device Identifier (`1` entry when present).
   * @minItems 1
   * @maxItems 1
   */
  udiCarrier?: Shc2BpSmbpDeviceUdiCarrier[];
  /**
   * Optional device manufacturer (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "OMRON Healthcare"
   */
  manufacturer?: string;
  /**
   * Optional device serial number (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "202509014829LF"
   */
  serialNumber?: string;
  /**
   * Required user-facing device name (`1` entry with `type: "user-friendly-name"`).
   * @minItems 1
   * @maxItems 1
   */
  deviceName: Shc2BpSmbpDeviceName[];
  /**
   * Optional manufacturer model identifier (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "BP5450"
   */
  modelNumber?: string;
  /**
   * Optional closed device type (`urn:iso:std:iso:11073:10101#528391` `"Blood pressure monitor"`
   * emitted on decode).
   */
  type?: Shc2BpSmbpCodeableConcept;
}

/**
 * Closed FHIR R4 `Goal` (`shc2-bp-smbp-goal`) encoding clinician-prescribed upper-bound (`<`)
 * home blood pressure targets for systolic (`LOINC#8480-6`, `80..=200` mmHg) and diastolic
 * (`LOINC#8462-4`, `40..=120` mmHg, strictly `< systolic`).
 */
export interface Shc2BpSmbpGoal {
  /** Always `"Goal"`. */
  resourceType: "Goal";
  /** Optional FHIR logical ID (`"bp-target"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2BpSmbpResourceMeta;
  /** Always `"active"` (`@profile-fixed`). */
  lifecycleStatus: "active";
  /** Closed goal description (`{ text: "Target home blood pressure" }` on decoded output). */
  description: Shc2BpSmbpCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2BpSmbpReference;
  /**
   * Exactly 2 BP target entries: one for systolic (`LOINC#8480-6`) and one for diastolic (`LOINC#8462-4`).
   * @minItems 2
   * @maxItems 2
   */
  target: Shc2BpSmbpGoalTarget[];
}

/**
 * Single closed systolic or diastolic target inside `Shc2BpSmbpGoal.target[]`.
 */
export interface Shc2BpSmbpGoalTarget {
  /** Target measure (`http://loinc.org|8480-6` systolic or `http://loinc.org|8462-4` diastolic). */
  measure: Shc2BpSmbpCodeableConcept;
  /** Exclusive upper-bound UCUM `mm[Hg]` quantity (`comparator: "<"`). */
  detailQuantity: Shc2BpSmbpGoalQuantity;
}

/**
 * Closed individual self-measured blood pressure reading `Observation` (`shc2-bp-smbp-reading`,
 * derived from CardX HTN `self-measured-bp` and FHIR R4 `bp`).
 */
export interface Shc2BpSmbpReading {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID (`"bp-0"`, `"bp-1"`, ... on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only; `tag` forbidden). */
  meta?: Shc2BpSmbpResourceMeta;
  /** Always `"final"` (`@profile-fixed`). */
  status: "final";
  /**
   * Required vital-signs category (`http://terminology.hl7.org/CodeSystem/observation-category|vital-signs`).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2BpSmbpCodeableConcept[];
  /** Panel code carrying `http://loinc.org|85354-9`. */
  code: Shc2BpSmbpCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2BpSmbpReference;
  /** Local minute-precision reading timestamp (`YYYY-MM-DDTHH:MM:00±HH:MM`). */
  effectiveDateTime: BpTimestamp;
  /** FHIR R4 `instant` when this reading was issued (matches `effectiveDateTime` on decode). */
  issued: FhirInstant;
  /**
   * Single performer reference resolving to the Bundle's `Patient`.
   * @minItems 1
   * @maxItems 1
   */
  performer: Shc2BpSmbpReference[];
  /**
   * Optional single clinical/symptom note (`1..=160` UTF-8 bytes).
   * @minItems 1
   * @maxItems 1
   */
  note?: Shc2BpSmbpAnnotation[];
  /**
   * Optional measurement site (`SNOMED#368208006` left upper arm, `SNOMED#368209003` right upper
   * arm, or any open `CodeableConcept` such as wrist, forearm, thigh, ankle, or `{ text }`).
   */
  bodySite?: Shc2BpSmbpCodeableConcept;
  /** Optional reference resolving to the Bundle's `Device`. */
  device?: Shc2BpSmbpReference;
  /**
   * Required systolic (`LOINC#8480-6`) and diastolic (`LOINC#8462-4`) components plus optional
   * heart rate (`LOINC#8867-4`), body position (`LOINC#8361-8`), cuff size (`LOINC#8358-4`), and
   * irregular pulse (`bp-smbp#irregular-pulse`, `valueBoolean: true`).
   * @minItems 2
   * @maxItems 6
   */
  component: Shc2BpSmbpReadingComponent[];
}

/**
 * Closed standalone SMBP-associated heart rate `Observation` (`shc2-bp-smbp-heart-rate`,
 * derived from CardX HTN `smbp-associated-heart-rate`, `LOINC#8867-4`).
 * Must pair by exact timestamp with a `Shc2BpSmbpReading` in the same Bundle; encoded identically
 * to an inline heart-rate component and emitted inline on decode.
 */
export interface Shc2BpSmbpHeartRate {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only; `tag` forbidden). */
  meta?: Shc2BpSmbpResourceMeta;
  /** Always `"final"` (`@profile-fixed`). */
  status: "final";
  /**
   * Required vital-signs category (`vital-signs`).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2BpSmbpCodeableConcept[];
  /** Observation code carrying `http://loinc.org|8867-4`. */
  code: Shc2BpSmbpCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2BpSmbpReference;
  /** Local minute-precision timestamp matching a `Shc2BpSmbpReading.effectiveDateTime`. */
  effectiveDateTime: BpTimestamp;
  /** Optional FHIR R4 `instant`. */
  issued?: FhirInstant;
  /**
   * Single performer reference resolving to the Bundle's `Patient`.
   * @minItems 1
   * @maxItems 1
   */
  performer: Shc2BpSmbpReference[];
  /** Exact integer heart rate quantity (`30..=250`, UCUM `/min`, no comparator). */
  valueQuantity: Shc2BpSmbpQuantity;
  /** Optional reference resolving to the Bundle's `Device`. */
  device?: Shc2BpSmbpReference;
}

/**
 * Closed `codec-derived` average blood pressure summary `Observation` (`shc2-bp-smbp-average`,
 * derived from CardX HTN `average-smbp`, `LOINC#96607-7`).
 *
 * Optional on `shc_encode` input; synthesized deterministically on `shc_decode` for Overall,
 * optional 7-Day Recent, optional Morning (AM), and optional Afternoon/Evening (PM) windows.
 * When supplied on input, all computed averages, counts, and period bounds MUST match the
 * deterministic calculation from the primary BP readings.
 */
export interface Shc2BpSmbpAverage {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID (`"bp-average-overall"`, `"bp-average-7d"`, `"bp-average-am"`, `"bp-average-pm"`). */
  id?: FhirId;
  /** Optional closed derived metadata (`profile` and optional `codec-derived` `tag`). */
  meta?: Shc2BpSmbpDerivedMeta;
  /**
   * Required CardX `NumberOfMeasurementsExt` extension recording the exact count of readings averaged.
   * @minItems 1
   * @maxItems 1
   */
  extension: Shc2BpSmbpNumberOfMeasurementsExt[];
  /** Always `"final"` (`@profile-fixed`). */
  status: "final";
  /**
   * Required vital-signs category (`vital-signs`).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2BpSmbpCodeableConcept[];
  /** Panel code carrying `http://loinc.org|96607-7`. */
  code: Shc2BpSmbpCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2BpSmbpReference;
  /** First-to-last reading timestamp period for the window. */
  effectivePeriod: Shc2BpSmbpPeriod;
  /** FHIR R4 `instant` matching `effectivePeriod.end` on decode. */
  issued: FhirInstant;
  /**
   * Single performer reference resolving to the Bundle's `Patient`.
   * @minItems 1
   * @maxItems 1
   */
  performer: Shc2BpSmbpReference[];
  /**
   * Optional HL7 v3 `ObservationInterpretation` (`N | A | H | HH`, emitted on `bp-average-overall`).
   * @minItems 1
   * @maxItems 1
   */
  interpretation?: Shc2BpSmbpCodeableConcept[];
  /**
   * Optional summary note (count, distinct days, min/max range).
   * @minItems 1
   * @maxItems 1
   */
  note?: Shc2BpSmbpAnnotation[];
  /** Optional reference resolving to the Bundle's `Device`. */
  device?: Shc2BpSmbpReference;
  /**
   * Optional references resolving to the contributing `Shc2BpSmbpReading` entries.
   * @minItems 1
   * @maxItems 512
   */
  derivedFrom?: Shc2BpSmbpReference[];
  /**
   * Mean systolic (`LOINC#8480-6` + `96608-5`), mean diastolic (`LOINC#8462-4` + `96609-3`),
   * and optional mean heart rate (`LOINC#8867-4`) integer components.
   * @minItems 2
   * @maxItems 3
   */
  component: Shc2BpSmbpQuantityComponent[];
}

/**
 * Closed `codec-derived` ACC/AHA 2017 blood pressure category `Observation` (`shc2-bp-smbp-category`).
 *
 * Optional on `shc_encode` input; synthesized deterministically on `shc_decode` from the rounded
 * integer overall average BP (`bp-average-overall`). When supplied on input, its category,
 * interpretation, and period MUST match the computed summary.
 */
export interface Shc2BpSmbpCategory {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID (`"bp-category"` on decoded output). */
  id?: FhirId;
  /** Optional closed derived metadata (`profile` and optional `codec-derived` `tag`). */
  meta?: Shc2BpSmbpDerivedMeta;
  /** Always `"final"` (`@profile-fixed`). */
  status: "final";
  /**
   * Required vital-signs category (`vital-signs`).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2BpSmbpCodeableConcept[];
  /** Observation code carrying `https://lab.smarthealth.cards/CodeSystem/bp-smbp|acc-aha-2017-bp-category`. */
  code: Shc2BpSmbpCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2BpSmbpReference;
  /** Overall first-to-last reading timestamp period. */
  effectivePeriod: Shc2BpSmbpPeriod;
  /**
   * Single performer reference resolving to the Bundle's `Patient`.
   * @minItems 1
   * @maxItems 1
   */
  performer: Shc2BpSmbpReference[];
  /** ACC/AHA 2017 category value (`normal`, `elevated`, `stage-1-hypertension`, `stage-2-hypertension`, `hypertensive-crisis`). */
  valueCodeableConcept: Shc2BpSmbpCodeableConcept;
  /**
   * Single HL7 v3 `ObservationInterpretation` (`N | A | H | HH`).
   * @minItems 1
   * @maxItems 1
   */
  interpretation: Shc2BpSmbpCodeableConcept[];
  /**
   * Single reference resolving to the overall `Shc2BpSmbpAverage` entry.
   * @minItems 1
   * @maxItems 1
   */
  derivedFrom: Shc2BpSmbpReference[];
}

/* ── Closed FHIR R4 Datatypes & Components ── */

/** Closed `Meta` for primary resources (`profile` only; `tag` forbidden). */
export interface Shc2BpSmbpResourceMeta {
  /**
   * Declared closed FHIR profile canonical URL(s).
   * @minItems 1
   */
  profile: string[];
}

/** Closed `Meta` for `codec-derived` summary resources (`profile` and/or `tag`). */
export interface Shc2BpSmbpDerivedMeta {
  /**
   * Optional declared closed FHIR profile canonical URL(s).
   * @minItems 1
   */
  profile?: string[];
  /**
   * Optional provenance tag (`https://lab.smarthealth.cards/CodeSystem/codec-provenance|codec-derived`).
   * @minItems 1
   * @maxItems 1
   */
  tag?: Shc2BpSmbpCoding[];
}

/** Closed internal `Reference` carrying ONLY `reference` (`fullUrl` or `ResourceType/id`). */
export interface Shc2BpSmbpReference {
  /**
   * Internal Bundle reference (`resource:N`, `urn:uuid:...`, or `ResourceType/id`).
   * @maxLength 512
   * @example "resource:0"
   */
  reference: string;
}

/** Closed FHIR R4 `Identifier` (`system` optional, `value` required, max 128 UTF-8 bytes each). */
export interface Shc2BpSmbpIdentifier {
  /**
   * Optional identifier namespace URI (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "urn:oid:2.16.840.1.113883.19.5"
   */
  system?: string;
  /**
   * Required identifier value (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "MRN-88214"
   */
  value: string;
}

/** Closed FHIR R4 `HumanName` (`family` and/or `given` only). */
export interface Shc2BpSmbpHumanName {
  /**
   * Optional family (last) name (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "Patel"
   */
  family?: string;
  /**
   * Optional given (first/middle) names (`1..=4` strings, each `1..=64` UTF-8 bytes).
   * @minItems 1
   * @maxItems 4
   */
  given?: string[];
}

/** Closed FHIR R4 `Device.deviceName` entry (`type: "user-friendly-name"`). */
export interface Shc2BpSmbpDeviceName {
  /**
   * User-facing device name (`1..=80` UTF-8 bytes).
   * @maxLength 80
   * @example "Omron Platinum BP5450"
   */
  name: string;
  /** Always `"user-friendly-name"`. */
  type: "user-friendly-name";
}

/** Closed FHIR R4 `Device.udiCarrier` entry (`carrierHRF` only). */
export interface Shc2BpSmbpDeviceUdiCarrier {
  /**
   * Human-readable Unique Device Identifier (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "(01)00073796265453(21)202509014829LF"
   */
  carrierHRF: string;
}

/** Closed FHIR R4 `Coding` carrying ONLY `system`, `code`, and `display` (at least one required). */
export interface Shc2BpSmbpCoding {
  /**
   * Code system URI (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "http://snomed.info/sct"
   */
  system?: string;
  /**
   * Code symbol within `system` (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "368208006"
   */
  code?: string;
  /**
   * Human-readable display label (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "Left upper arm structure"
   */
  display?: string;
}

/** Closed FHIR R4 `CodeableConcept` (`coding` up to 4 entries and/or `text` up to 240 UTF-8 bytes). */
export interface Shc2BpSmbpCodeableConcept {
  /**
   * Optional coded representations (`1..=4` entries when present).
   * @minItems 1
   * @maxItems 4
   */
  coding?: Shc2BpSmbpCoding[];
  /**
   * Optional human-readable text (`1..=240` UTF-8 bytes).
   * @maxLength 240
   * @example "Left lateral recumbent (OB preeclampsia protocol)"
   */
  text?: string;
}

/** Closed UCUM integer `Quantity` without comparator (used on BP reading, heart-rate, and average components). */
export interface Shc2BpSmbpQuantity {
  /** Exact non-negative integer measurement value. @integer */
  value: number;
  /**
   * Human-readable unit label (`"mmHg"` or `"/min"`, `1..=32` UTF-8 bytes).
   * @maxLength 32
   */
  unit: string;
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /**
   * Canonical UCUM unit code (`"mm[Hg]"` for BP or `"/min"` for heart rate, `1..=32` UTF-8 bytes).
   * @maxLength 32
   */
  code: string;
}

/** Closed UCUM integer `Quantity` with required `"<"` comparator (used on `Shc2BpSmbpGoal.target[].detailQuantity`). */
export interface Shc2BpSmbpGoalQuantity {
  /** Exact integer upper-bound threshold in `mm[Hg]`. @integer */
  value: number;
  /** Always `"<"`. */
  comparator: "<";
  /**
   * Human-readable unit label (`"mmHg"`, `1..=32` UTF-8 bytes).
   * @maxLength 32
   */
  unit: string;
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /** Always `"mm[Hg]"`. */
  code: "mm[Hg]";
}

/** Closed FHIR R4 `Period` requiring both `start` and `end`. */
export interface Shc2BpSmbpPeriod {
  /** Window start timestamp (`YYYY-MM-DDTHH:MM:00±HH:MM`). */
  start: BpTimestamp;
  /** Window end timestamp (`YYYY-MM-DDTHH:MM:00±HH:MM`). */
  end: BpTimestamp;
}

/** Closed FHIR R4 `Annotation` carrying only `text`. */
export interface Shc2BpSmbpAnnotation {
  /**
   * Non-empty note text (`1..=160` UTF-8 bytes on BP readings; up to `256` UTF-8 bytes on derived averages).
   * @maxLength 256
   * @example "Mild frontal headache; rested 5 min before cuff"
   */
  text: string;
}

/** CardX `NumberOfMeasurementsExt` extension required on `Shc2BpSmbpAverage`. */
export interface Shc2BpSmbpNumberOfMeasurementsExt {
  /** Always `"http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt"`. */
  url: "http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/NumberOfMeasurementsExt";
  /**
   * Exact integer count of primary BP readings averaged (`1..=512` in readings mode; `1..=65535` in summary-only mode).
   * @integer
   * @minimum 1
   * @maximum 65535
   */
  valueInteger: number;
}

/** Quantity component inside `Shc2BpSmbpReading` (systolic, diastolic, heart rate) or `Shc2BpSmbpAverage`. */
export interface Shc2BpSmbpQuantityComponent {
  /** Component code (`LOINC#8480-6`, `8462-4`, `8867-4`, `96608-5`, `96609-3`). */
  code: Shc2BpSmbpCodeableConcept;
  /** Exact integer UCUM quantity (`mm[Hg]` or `/min`). */
  valueQuantity: Shc2BpSmbpQuantity;
}

/** CodeableConcept component inside `Shc2BpSmbpReading` (posture `LOINC#8361-8`, cuff size `LOINC#8358-4`). */
export interface Shc2BpSmbpCodedComponent {
  /** Component code (`LOINC#8361-8` posture or `LOINC#8358-4` cuff size). */
  code: Shc2BpSmbpCodeableConcept;
  /** Coded value (standard SNOMED / `bp-smbp` coding or open custom `CodeableConcept`). */
  valueCodeableConcept: Shc2BpSmbpCodeableConcept;
}

/** Boolean component inside `Shc2BpSmbpReading` (`bp-smbp#irregular-pulse`, always `true`). */
export interface Shc2BpSmbpIrregularPulseComponent {
  /** Component code (`https://lab.smarthealth.cards/CodeSystem/bp-smbp|irregular-pulse`). */
  code: Shc2BpSmbpCodeableConcept;
  /** Always `true` when present. */
  valueBoolean: true;
}

/** Union of valid closed components on `Shc2BpSmbpReading`. */
export type Shc2BpSmbpReadingComponent =
  | Shc2BpSmbpQuantityComponent
  | Shc2BpSmbpCodedComponent
  | Shc2BpSmbpIrregularPulseComponent;

/* ── Required FHIR R4 Enumerations ── */

/**
 * FHIR R4 administrative gender (`http://hl7.org/fhir/administrative-gender`), mapped to `Patient.gender`.
 */
export type AdministrativeGender =
  /** Male. @code http://hl7.org/fhir/administrative-gender|male */
  | "male"
  /** Female. @code http://hl7.org/fhir/administrative-gender|female */
  | "female"
  /** Other. @code http://hl7.org/fhir/administrative-gender|other */
  | "other"
  /** Unknown. @code http://hl7.org/fhir/administrative-gender|unknown */
  | "unknown";

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link payload carried alongside `bundle` in card contents
 * (`{"bundle": <Shc2BpSmbpBundle>, "shlink": <ShlInput>}`) to reference a fuller remote clinical record.
 */
export interface ShlInput {
  /**
   * Manifest URL for the SMART Health Link (`1..=512` UTF-8 bytes, no ASCII control characters).
   * On the wire, a leading `"https://"` followed by at least one byte is elided into a 1-bit
   * header flag automatically.
   * @maxLength 512
   * @example "https://lab.smarthealth.cards/demo-shl/ob-preeclampsia-chart.jwe"
   */
  url: string;
  /**
   * Canonical 43-character unpadded base64url encoding of the 32-byte AES-256-GCM decryption key
   * (zero trailing padding bits enforced). Packs directly as 32 raw bytes outside the string pool.
   * @maxLength 43
   */
  key: Base64UrlKey;
  /**
   * Optional Unix epoch expiration timestamp in whole seconds (`0..=9007199254740991`,
   * JavaScript safe integer range). Omitted: no expiration advertised.
   * @integer
   * @minimum 0
   * @maximum 9007199254740991
   * @example 1807574400
   */
  exp?: UnixEpochSeconds;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes, no ASCII control characters;
   * `"L"`, `"P"`, and `"LP"` pack into 2 header bits without using the string pool).
   * @maxLength 16
   * @example "L"
   */
  flag?: string;
  /**
   * Optional human-readable link label (`1..=80` UTF-8 bytes, no ASCII control characters).
   * @maxLength 80
   * @example "Full OB-GYN Prenatal Chart & Lab Results"
   */
  label?: string;
  /** Optional SMART Health Link protocol version (must be `1` when provided). */
  v?: 1;
}

/* ── Shared scalar & date aliases ── */

/**
 * FHIR R4 logical resource ID matching `[A-Za-z0-9\-\.]{1,64}`.
 * @maxLength 64
 * @example "bp-0"
 */
export type FhirId = string;

/**
 * ISO 8601 calendar date `YYYY-MM-DD` (exact 10 ASCII bytes) in `1900-01-01..=2099-12-31`.
 * @maxLength 10
 * @example "1988-06-14"
 */
export type IsoDate = string;

/**
 * FHIR R4 `instant` (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)`, `20..=64` ASCII bytes)
 * in `1900-01-01..=2099-12-31`.
 * @maxLength 64
 * @example "2026-04-07T19:30:00-05:00"
 */
export type FhirInstant = string;

/**
 * Local ISO 8601 minute-precision timestamp (`YYYY-MM-DDTHH:MM:00±HH:MM`, `YYYY-MM-DDTHH:MM±HH:MM`,
 * or `YYYY-MM-DDTHH:MM:00Z`) in `1970-01-01T00:00..=2099-12-31T23:59`.
 * @maxLength 25
 * @example "2026-04-01T07:15:00-05:00"
 */
export type BpTimestamp = string;

/**
 * Canonical 43-character unpadded base64url encoding (`[A-Za-z0-9_-]{43}`) of a 32-byte key
 * with zero trailing padding bits.
 * @maxLength 43
 * @example "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
 */
export type Base64UrlKey = string;

/**
 * Non-negative integer Unix epoch seconds (`0..=9007199254740991`).
 * @integer
 * @minimum 0
 * @maximum 9007199254740991
 * @example 1800000000
 */
export type UnixEpochSeconds = number;

/* ── Helper, derived & host types (not part of codec input) ── */

/**
 * Derived ACC/AHA 2017 blood pressure category display label synthesized on decode from the
 * rounded integer overall average systolic and diastolic blood pressure.
 * @derived-only
 */
export type BpCategory =
  /** Overall average `<120` AND `<80` mmHg. @code https://lab.smarthealth.cards/CodeSystem/bp-smbp|normal */
  | "Normal"
  /** Overall average `120..=129` AND `<80` mmHg. @code https://lab.smarthealth.cards/CodeSystem/bp-smbp|elevated */
  | "Elevated"
  /** Overall average `130..=139` OR `80..=89` mmHg. @code https://lab.smarthealth.cards/CodeSystem/bp-smbp|stage-1-hypertension */
  | "Stage 1 Hypertension"
  /** Overall average `>=140` OR `>=90` mmHg (below crisis). @code https://lab.smarthealth.cards/CodeSystem/bp-smbp|stage-2-hypertension */
  | "Stage 2 Hypertension"
  /** Overall average `>=180` OR `>=120` mmHg. @code https://lab.smarthealth.cards/CodeSystem/bp-smbp|hypertensive-crisis */
  | "Hypertensive Crisis";
