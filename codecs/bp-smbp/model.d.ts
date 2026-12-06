/**
 * bp-smbp model: home blood pressure and self-measured blood pressure (SMBP) log.
 *
 * Normative TypeScript definition of the JSON input encoded by `bp-smbp.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/bp-smbp/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-bp-smbp-bundle`, closed derivative of
 *   HL7 CardX Hypertension Management IG STU1 `hl7.fhir.uv.cardx-htn-mng#1.0.0`
 *   `http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/average-smbp` and
 *   `http://hl7.org/fhir/uv/cardx-htn-mng/StructureDefinition/self-measured-bp`, plus FHIR R4 `bp`
 *   and HL7 PHD `urn:iso:std:iso:11073:10101#528391`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset; non-canonical wire payloads rejected)
 * - Wire & precision: exact integer mmHg and bpm readings (`1..=512` readings), same-period (AM/PM)
 *   delta prediction with bounded Rice + ULEB128 coding, `shc2-codec-kit::strpool`
 *   (`PoolProfile::Deflate8k`, `<= 4096` uncompressed bytes), max `4096` wire bytes
 * - Derived artifacts: deterministic `codec-derived` summary `Observation` resources synthesized on
 *   decode in pure integer arithmetic and tagged
 *   `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`:
 *   Overall Average BP (`bp-average-overall`, `LOINC#96607-7`), optional 7-Day Recent Average BP
 *   (`bp-average-7d`, emitted when readings span >= 2 calendar days), optional AM Average BP
 *   (`bp-average-am`, local `04:00..=11:59`), optional PM Average BP (`bp-average-pm`, local
 *   `12:00..=23:59`), and ACC/AHA 2017 BP Category (`bp-category`)
 * - Entry type: `BpSmbpRecord` (without `shlink`, `shc_decode` emits a bare FHIR R4 `Bundle`; with
 *   `shlink`, it emits a card contents object `{"bundle": <Bundle>, "shlink": <ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * FHIR Alignment & Justified Deviations
 * - Non-repeated headers and sub-objects (`identifier`, `timestamp`, `patient`, `device`) mirror
 *   FHIR R4 field names and array shapes directly (`Patient.name[]`, `Patient.identifier[]`,
 *   `Device.deviceName[]`, `Device.udiCarrier[]`, bounded by `@minItems 1 @maxItems 1`).
 * - Homogeneous time-series rows stay compact in `readings: BpReading[]` (`1..=512` rows) alongside
 *   hoisted `defaultArm`, `defaultPosture`, `defaultCuffSize`, `utcOffset`, and `targetBp` so authors
 *   do not repeat verbose `Observation.component[]` wrappers across 90-day logs (zero wire impact).
 * - Fixed profile constants (`Bundle.type = "collection"`, `Observation.status = "final"`,
 *   `category = vital-signs`, `performer = Patient`, `Device.type = MDC#528391`, `Goal.lifecycleStatus = "active"`)
 *   and deterministic `codec-derived` summaries are synthesized on decode.
 *
 * Conventions
 * - Dates & timestamps: `patient.birthDate` is an ISO calendar date `YYYY-MM-DD` in
 *   `1900-01-01..=2099-12-31`. Optional `timestamp` is a FHIR R4 `instant`
 *   (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)`). Each reading's `time` is a local ISO 8601 minute
 *   timestamp `YYYY-MM-DDTHH:MM±HH:MM` (or with explicit `:00` seconds `YYYY-MM-DDTHH:MM:00±HH:MM`)
 *   in `1970-01-01T00:00..=2099-12-31T23:59` matching `utcOffset` (`-12:00..=+14:00`; `-00:00` is
 *   rejected, use `"+00:00"`). Decoded FHIR `effectiveDateTime`, `effectivePeriod`, and `issued`
 *   elements always emit full RFC 3339 / FHIR R4 seconds (`YYYY-MM-DDTHH:MM:00±HH:MM`).
 * - Absence vs explicit values: Omitted optional fields mean "not recorded" and emit no corresponding
 *   FHIR element or resource (omitting `patient` still emits a minimal `Patient` at `resource:0`).
 *   Per-reading `arm`, `posture`, and `cuffSize` inherit `defaultArm`, `defaultPosture`, and
 *   `defaultCuffSize` when omitted. Empty strings and empty arrays are rejected whenever an optional
 *   field is present.
 * - Numeric grammar: All numeric inputs (`systolicMmHg`, `diastolicMmHg`, `heartRateBpm`,
 *   `targetBp.*`, `shlink.exp`) MUST be exact non-negative JSON integers with no sign, leading zeros,
 *   decimal point, or scientific notation.
 * - Ordering & uniqueness: `readings` MUST be in strictly increasing chronological order (no duplicate
 *   or out-of-order minute timestamps). Duplicate JSON object keys are rejected.
 * - Text encoding: Every free-text string MUST be non-empty valid UTF-8 with no ASCII control
 *   characters (`< 0x20` or `0x7F`).
 * - Unknown properties: Objects accept only the fields listed here; extra keys are rejected.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound arrays;
 *   `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical terminology binding
 *   (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "patient": { "name": [{ "family": "Patel", "given": ["Asha"] }], "birthDate": "1988-06-14", "gender": "female" },
 *   "device": { "deviceName": [{ "name": "Omron Platinum BP5450" }], "manufacturer": "OMRON Healthcare", "modelNumber": "BP5450" },
 *   "defaultArm": "left",
 *   "defaultPosture": "sitting",
 *   "defaultCuffSize": "standard",
 *   "utcOffset": "-05:00",
 *   "readings": [
 *     { "time": "2026-04-01T07:15-05:00", "systolicMmHg": 116, "diastolicMmHg": 74, "heartRateBpm": 64 },
 *     { "time": "2026-04-01T19:30-05:00", "systolicMmHg": 118, "diastolicMmHg": 76, "heartRateBpm": 68 }
 *   ]
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model for a `bp-smbp` card: a strictly chronological home / self-measured
 * blood pressure log (`1..=512` readings) with optional Bundle metadata (`identifier`, `timestamp`),
 * patient demographics, validated home cuff metadata, target blood pressure, measurement protocol
 * defaults, and an optional embedded SMART Health Link.
 *
 * Maps to a FHIR R4 `Bundle` (`type: "collection"`, profile `shc2-bp-smbp-bundle`) containing
 * `Patient` (`resource:0`), optional `Device` (`resource:1`), optional target `Goal` (`bp-target`),
 * deterministic `codec-derived` summary `Observation` resources (overall average, optional 7-day
 * recent average, optional AM/PM averages, ACC/AHA 2017 category), and one self-measured blood
 * pressure `Observation` (`LOINC#85354-9`) per entry in `readings`.
 */
export interface BpSmbpRecord {
  /**
   * Optional FHIR R4 collection `Bundle.identifier`.
   * Omitted: `Bundle.identifier` is omitted.
   */
  identifier?: Identifier;
  /**
   * Optional FHIR R4 collection `Bundle.timestamp` as an RFC 3339 `instant`
   * (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)`).
   * Omitted: `Bundle.timestamp` is omitted.
   */
  timestamp?: FhirInstant;
  /**
   * Optional patient demographics (`Patient` at `resource:0`, profile `shc2-bp-smbp-patient`).
   * Omitted: emits a minimal `Patient` at `resource:0`.
   * Cross-field rule: if provided, MUST NOT be empty (at least one of `name`, `birthDate`,
   * `gender`, or `identifier` MUST be present).
   */
  patient?: Patient;
  /**
   * Optional validated home blood pressure monitor metadata (`Device` at `resource:1`,
   * profile `shc2-bp-smbp-device`, referenced by `Observation.device` on every individual BP reading).
   * Omitted: no `Device` resource is emitted and `Observation.device` is omitted.
   */
  device?: Device;
  /**
   * Optional clinician-prescribed target home blood pressure (`Goal` with `id: "bp-target"`,
   * profile `shc2-bp-smbp-goal`, `lifecycleStatus: "active"`, and `< systolicMmHg` / `< diastolicMmHg`
   * targets). Omitted: no `Goal` resource is emitted.
   */
  targetBp?: BpTarget;
  /**
   * Optional default measurement site inherited by every reading that omits `arm`.
   * Accepts a compact built-in upper-arm keyword (`"left" | "right"`) or a standard FHIR R4
   * `CodeableConcept` escape (e.g., wrist, forearm, thigh, ankle, or `{ text }`).
   * Maps to `Observation.bodySite`. Omitted: readings without `arm` omit `bodySite`.
   */
  defaultArm?: BpArm | CodeableConcept;
  /**
   * Optional default patient body position inherited by every reading that omits `posture`.
   * Accepts a compact built-in keyword (`"sitting" | "standing" | "supine"`) or a standard
   * FHIR R4 `CodeableConcept` escape (e.g., left-lateral recumbent for OB/preeclampsia,
   * semi-recumbent, Fowler's, or `{ text }`).
   * Maps to `Observation.component` (`LOINC#8361-8`). Omitted: readings without `posture` omit
   * the body-position component.
   */
  defaultPosture?: BpPosture | CodeableConcept;
  /**
   * Optional default cuff size inherited by every reading that omits `cuffSize`.
   * Accepts a compact built-in keyword or a standard FHIR R4 `CodeableConcept` escape
   * (e.g., neonatal, thigh, wrist cuff, arm-circumference cm band, or `{ text }`).
   * Maps to `Observation.component` (`LOINC#8358-4`). Omitted: readings without `cuffSize` omit
   * the cuff-size component.
   */
  defaultCuffSize?: BpCuffSize | CodeableConcept;
  /**
   * Fixed UTC offset applied to every timestamp in `readings`, formatted as `±HH:MM`
   * in `-12:00..=+14:00` (`-720..=+840` minutes; `-00:00` is rejected — use `"+00:00"`).
   * Cross-field rule: every `readings[i].time` MUST end with this exact offset string.
   */
  utcOffset: UtcOffset;
  /**
   * Chronological home blood pressure readings (`1..=512` entries).
   * Each entry emits one FHIR R4 `Observation` (`id: "bp-<i>"`, profile `shc2-bp-smbp-reading`,
   * `LOINC#85354-9`, `category: vital-signs`) and contributes to the `codec-derived` summary Observations.
   * Cross-field rules:
   * - Timestamps MUST be strictly increasing (`readings[i].time > readings[i - 1].time`).
   * - Every timestamp MUST end with `utcOffset`.
   * - Every reading MUST satisfy `diastolicMmHg < systolicMmHg`.
   * @minItems 1
   * @maxItems 512
   */
  readings: BpReading[];
  /**
   * Optional embedded SMART Health Link pointing to a fuller remote record (e.g., obstetric
   * chart, medication history, or longitudinal EHR summary).
   * Omitted: `shc_decode` emits a bare FHIR R4 `Bundle`.
   * Present: `shc_decode` emits card contents `{"bundle": <Bundle>, "shlink": <ShLink>}`.
   */
  shlink?: ShLink;
}

/* ── FHIR-aligned header & sub-object types ── */

/**
 * Standard FHIR R4 `Identifier` carried on `Bundle.identifier` or `Patient.identifier[0]`.
 */
export interface Identifier {
  /**
   * Optional identifier namespace URI (`Identifier.system`), `1..=128` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`). Omitted: not recorded.
   * @maxLength 128
   * @example "urn:ietf:rfc:3986"
   */
  system?: string;
  /**
   * Identifier value (`Identifier.value`), `1..=128` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`).
   * @maxLength 128
   * @example "MRN-88214"
   */
  value: string;
}

/**
 * Standard FHIR R4 `HumanName` carried in `Patient.name[0]`.
 * Cross-field rule: at least one of `family` or `given` MUST be present.
 */
export interface HumanName {
  /**
   * Patient family (last) name (`Patient.name[0].family`), `1..=64` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`). Omitted: not recorded.
   * @maxLength 64
   * @example "Patel"
   */
  family?: string;
  /**
   * Patient given (first/middle) names (`Patient.name[0].given`), `1..=4` non-empty strings,
   * each `1..=64` UTF-8 bytes with no ASCII control characters (`< 0x20` or `0x7F`).
   * Omitted: not recorded (empty array `[]` is rejected).
   * @minItems 1
   * @maxItems 4
   */
  given?: string[];
}

/**
 * Optional patient demographics mapped 1:1 to FHIR R4 `Patient` at `resource:0`
 * (profile `shc2-bp-smbp-patient`).
 * When `BpSmbpRecord.patient` is supplied, at least one field MUST be present.
 */
export interface Patient {
  /**
   * Optional patient name (`Patient.name`, exactly 1 `HumanName` entry when present).
   * @minItems 1
   * @maxItems 1
   */
  name?: HumanName[];
  /**
   * Patient date of birth (`Patient.birthDate`) as an ISO calendar date `YYYY-MM-DD`
   * in `1900-01-01..=2099-12-31`. Omitted: not recorded.
   */
  birthDate?: IsoDate;
  /**
   * Patient administrative gender (`Patient.gender`, `http://hl7.org/fhir/administrative-gender`).
   * Omitted: not recorded.
   */
  gender?: AdministrativeGender;
  /**
   * Optional patient identifier (`Patient.identifier`, exactly 1 `Identifier` entry when present,
   * e.g., medical record number).
   * @minItems 1
   * @maxItems 1
   */
  identifier?: Identifier[];
}

/**
 * FHIR R4 `Device.deviceName` entry mapped to `Device.deviceName[0]` (`type: "user-friendly-name"`).
 */
export interface DeviceName {
  /**
   * User-facing device name (`Device.deviceName[0].name`), `1..=80` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`).
   * @maxLength 80
   * @example "Omron Platinum BP5450"
   */
  name: string;
}

/**
 * FHIR R4 `Device.udiCarrier` entry mapped to `Device.udiCarrier[0]`.
 */
export interface DeviceUdiCarrier {
  /**
   * Human-readable Unique Device Identifier (`Device.udiCarrier[0].carrierHRF`),
   * `1..=128` UTF-8 bytes, no ASCII control characters (`< 0x20` or `0x7F`).
   * @maxLength 128
   * @example "(01)00073796265453(21)202509014829LF"
   */
  carrierHRF: string;
}

/**
 * Validated home blood pressure monitor metadata mapped 1:1 to FHIR R4 `Device` at `resource:1`
 * (profile `shc2-bp-smbp-device`, with ISO/IEEE 11073-10101 `Device.type = urn:iso:std:iso:11073:10101|528391`
 * display `"MDC_DEV_SPEC_PROFILE_BP"`, text `"Blood pressure monitor"`) and referenced by
 * `Observation.device` on every individual reading.
 */
export interface Device {
  /**
   * User-facing device name (`Device.deviceName`, exactly 1 entry, emitted with `type: "user-friendly-name"`).
   * @minItems 1
   * @maxItems 1
   */
  deviceName: DeviceName[];
  /**
   * Optional device manufacturer (`Device.manufacturer`), `1..=64` UTF-8 bytes,
   * no ASCII control characters. Omitted: not recorded.
   * @maxLength 64
   * @example "OMRON Healthcare"
   */
  manufacturer?: string;
  /**
   * Optional manufacturer model identifier (`Device.modelNumber`), `1..=64` UTF-8 bytes,
   * no ASCII control characters. Omitted: not recorded.
   * @maxLength 64
   * @example "BP5450"
   */
  modelNumber?: string;
  /**
   * Optional device serial number (`Device.serialNumber`), `1..=64` UTF-8 bytes,
   * no ASCII control characters. Omitted: not recorded.
   * @maxLength 64
   * @example "202509014829LF"
   */
  serialNumber?: string;
  /**
   * Optional Unique Device Identifier (`Device.udiCarrier`, exactly 1 entry when present).
   * @minItems 1
   * @maxItems 1
   */
  udiCarrier?: DeviceUdiCarrier[];
}

/**
 * Clinician-prescribed target home blood pressure thresholds mapped to a FHIR R4 `Goal`
 * (`id: "bp-target"`, profile `shc2-bp-smbp-goal`, `lifecycleStatus: "active"`) with
 * `< systolicMmHg` (`LOINC#8480-6`) and `< diastolicMmHg` (`LOINC#8462-4`) quantity targets.
 */
export interface BpTarget {
  /**
   * Upper target systolic blood pressure threshold in `mm[Hg]` (exclusive `<` target in FHIR `Goal`).
   * Must be strictly greater than `diastolicMmHg`.
   * @code http://unitsofmeasure.org|mm[Hg]
   * @minimum 80
   * @maximum 200
   * @example 130
   */
  systolicMmHg: number;
  /**
   * Upper target diastolic blood pressure threshold in `mm[Hg]` (exclusive `<` target in FHIR `Goal`).
   * Cross-field rule: MUST be strictly less than `systolicMmHg`.
   * @code http://unitsofmeasure.org|mm[Hg]
   * @minimum 40
   * @maximum 120
   * @example 80
   */
  diastolicMmHg: number;
}

/* ── Clinical payload structures ── */

/**
 * One self-measured home blood pressure reading mapped to a FHIR R4 `Observation`
 * (`id: "bp-<i>"`, profile `shc2-bp-smbp-reading`, derived from CardX HTN `self-measured-bp`,
 * `status: "final"`, `category: vital-signs`, `code: http://loinc.org|85354-9`
 * *"Blood pressure panel with all children optional"*).
 */
export interface BpReading {
  /**
   * Local ISO 8601 observation timestamp (`Observation.effectiveDateTime`) formatted as
   * `YYYY-MM-DDTHH:MM±HH:MM` (or `YYYY-MM-DDTHH:MM:00±HH:MM`) in
   * `1970-01-01T00:00..=2099-12-31T23:59`, ending with the parent record's `utcOffset`.
   * Emitted in decoded FHIR JSON with explicit `:00` seconds (`YYYY-MM-DDTHH:MM:00±HH:MM`).
   */
  time: BpTimestamp;
  /**
   * Exact integer systolic blood pressure in `mm[Hg]` (`Observation.component` with
   * `code: http://loinc.org|8480-6`, `unit: "mmHg"`, `code: "mm[Hg]"`).
   * @code http://loinc.org|8480-6
   * @minimum 50
   * @maximum 300
   * @example 124
   */
  systolicMmHg: number;
  /**
   * Exact integer diastolic blood pressure in `mm[Hg]` (`Observation.component` with
   * `code: http://loinc.org|8462-4`, `unit: "mmHg"`, `code: "mm[Hg]"`).
   * Cross-field rule: MUST be strictly less than `systolicMmHg`.
   * @code http://loinc.org|8462-4
   * @minimum 30
   * @maximum 200
   * @example 78
   */
  diastolicMmHg: number;
  /**
   * Optional exact integer heart rate in beats per minute (`Observation.component` with
   * `code: http://loinc.org|8867-4`, `unit: "/min"`, `code: "/min"`).
   * Omitted: not recorded.
   * @code http://loinc.org|8867-4
   * @minimum 30
   * @maximum 250
   * @example 68
   */
  heartRateBpm?: number;
  /**
   * Optional per-reading measurement site override (`Observation.bodySite`).
   * Accepts `"left" | "right"` or a `CodeableConcept` escape (wrist, forearm, thigh, ankle, or `{ text }`).
   * Omitted: inherits `BpSmbpRecord.defaultArm` (if set); otherwise `bodySite` is omitted.
   */
  arm?: BpArm | CodeableConcept;
  /**
   * Optional per-reading patient body position override (`Observation.component`, `LOINC#8361-8`).
   * Accepts `"sitting" | "standing" | "supine"` or a `CodeableConcept` escape (e.g., left-lateral
   * recumbent, semi-recumbent, Fowler's, or `{ text }`).
   * Omitted: inherits `BpSmbpRecord.defaultPosture` (if set); otherwise omitted.
   */
  posture?: BpPosture | CodeableConcept;
  /**
   * Optional per-reading cuff size override (`Observation.component`, `LOINC#8358-4`).
   * Accepts a built-in `BpCuffSize` keyword or a `CodeableConcept` escape (e.g., neonatal, thigh,
   * wrist cuff, cm band, or `{ text }`).
   * Omitted: inherits `BpSmbpRecord.defaultCuffSize` (if set); otherwise omitted.
   */
  cuffSize?: BpCuffSize | CodeableConcept;
  /**
   * Optional irregular heartbeat / pulse indicator detected by the home cuff.
   * Omitted or `false`: not flagged (emits no component).
   * `true`: emits `Observation.component` with
   * `code: https://lab.smarthealth.cards/CodeSystem/bp-smbp|irregular-pulse` and `valueBoolean: true`.
   */
  irregularPulse?: boolean;
  /**
   * Optional clinical or patient symptom note (`Observation.note[0].text`), `1..=160` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`). Omitted: not recorded.
   * @maxLength 160
   * @example "Mild frontal headache; rested 5 min before cuff"
   */
  note?: string;
}

/* ── Coded concepts, enumerations & escapes ── */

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

/**
 * Standard FHIR R4 `Coding` entry carried inside a `CodeableConcept` escape hatch.
 *
 * Cross-field rule: At least one of `system`, `code`, or `display` MUST be present.
 * All present strings MUST be non-empty valid UTF-8 with no ASCII control characters
 * (`< 0x20` or `0x7F`). Zero synthetic or placeholder URIs are fabricated by the codec.
 */
export interface Coding {
  /**
   * Code system URI (e.g., `"http://snomed.info/sct"`, `"http://loinc.org"`),
   * `1..=128` UTF-8 bytes.
   * @maxLength 128
   * @example "http://snomed.info/sct"
   */
  system?: string;
  /**
   * Code symbol within `system`, `1..=64` UTF-8 bytes.
   * @maxLength 64
   * @example "102536004"
   */
  code?: string;
  /**
   * Human-readable offline display label, `1..=128` UTF-8 bytes.
   * @maxLength 128
   * @example "Left lateral decubitus position"
   */
  display?: string;
}

/**
 * Standard FHIR R4 `CodeableConcept` escape hatch accepted on all 3 clinical BP measurement
 * fields (`defaultArm`/`arm`, `defaultPosture`/`posture`, `defaultCuffSize`/`cuffSize`) when a
 * body site, body position, or cuff size falls outside the compact built-in keyword table.
 *
 * Wire encoding: signalled by the field's highest bitfield sentinel (`2^k - 1`), followed by
 * `ncodings` (`3` bits, `0..=4`), `has_text` (`1` bit), per-coding `(has_system, has_code, has_display)`
 * flags, and pooled UTF-8 strings.
 *
 * Cross-field rule: At least one of non-empty `coding` (`1..=4` entries) or non-empty `text`
 * MUST be present. When `coding` is present, it MUST contain at least 1 entry.
 */
export interface CodeableConcept {
  /**
   * Optional coded representations (`1..=4` entries when present; omit when absent).
   * @minItems 1
   * @maxItems 4
   */
  coding?: Coding[];
  /**
   * Optional human-readable text preserved offline (`1..=240` UTF-8 bytes, no ASCII control
   * characters).
   * @maxLength 240
   * @example "Left lateral recumbent (OB preeclampsia protocol)"
   */
  text?: string;
}

/**
 * Upper-arm measurement site mapped to SNOMED CT (`http://snomed.info/sct`) on `Observation.bodySite`.
 * Fields accepting `BpArm` also accept a `CodeableConcept` escape for alternate sites (wrist,
 * forearm, thigh, ankle, or free-text).
 */
export type BpArm =
  /** Left upper arm structure. @code http://snomed.info/sct|368208006 */
  | "left"
  /** Right upper arm structure. @code http://snomed.info/sct|368209003 */
  | "right";

/**
 * Patient body position during blood pressure measurement mapped to SNOMED CT (`http://snomed.info/sct`)
 * inside `Observation.component` (`code: http://loinc.org|8361-8`).
 * Fields accepting `BpPosture` also accept a `CodeableConcept` escape for alternate postures
 * (e.g., left-lateral recumbent, semi-recumbent, Fowler's, or free-text).
 */
export type BpPosture =
  /** Sitting position. @code http://snomed.info/sct|33586001 */
  | "sitting"
  /** Standing / orthostatic body position. @code http://snomed.info/sct|10904000 */
  | "standing"
  /** Supine body position. @code http://snomed.info/sct|40199007 */
  | "supine";

/**
 * Blood pressure cuff size mapped to `https://lab.smarthealth.cards/CodeSystem/bp-smbp`
 * inside `Observation.component` (`code: http://loinc.org|8358-4`).
 * Fields accepting `BpCuffSize` also accept a `CodeableConcept` escape for alternate cuffs
 * (e.g., neonatal, thigh, wrist cuff, arm-circumference cm band, or free-text).
 */
export type BpCuffSize =
  /** Pediatric cuff. @code https://lab.smarthealth.cards/CodeSystem/bp-smbp|cuff-pediatric */
  | "pediatric"
  /** Small adult cuff. @code https://lab.smarthealth.cards/CodeSystem/bp-smbp|cuff-small */
  | "small"
  /** Standard adult cuff. @code https://lab.smarthealth.cards/CodeSystem/bp-smbp|cuff-standard */
  | "standard"
  /** Large adult cuff. @code https://lab.smarthealth.cards/CodeSystem/bp-smbp|cuff-large */
  | "large"
  /** Extra-large adult cuff. @code https://lab.smarthealth.cards/CodeSystem/bp-smbp|cuff-xl */
  | "xl";

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link payload carried alongside the home BP record in card contents
 * (`{"bundle": <Bundle>, "shlink": <ShLink>}`) to reference a fuller remote clinical record.
 */
export interface ShLink {
  /**
   * Manifest URL for the SMART Health Link (`1..=512` UTF-8 bytes, no ASCII control characters).
   * On the wire, a leading `"https://"` followed by at least one byte is elided into a 1-bit
   * header flag automatically.
   * @maxLength 512
   * @example "https://ob-clinic.example/shl/preeclampsia-chart"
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
   * @minimum 0
   * @maximum 9007199254740991
   * @example 1807574400
   */
  exp?: UnixEpochSeconds;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes, no ASCII control characters;
   * `"L"`, `"P"`, and `"LP"` pack into 2 header bits without using the string pool).
   * Omitted: no flags set.
   * @maxLength 16
   * @example "L"
   * @example "LP"
   */
  flag?: string;
  /**
   * Optional human-readable link label (`1..=80` UTF-8 bytes, no ASCII control characters).
   * Omitted: no label advertised.
   * @maxLength 80
   * @example "Full OB-GYN Prenatal Chart & Lab Results"
   */
  label?: string;
}

/* ── Shared scalar, date & code aliases ── */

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
 * Fixed UTC offset string `±HH:MM` (exact 6 ASCII bytes) in `-12:00..=+14:00`.
 * `"-00:00"` is rejected; use `"+00:00"` for UTC.
 * @maxLength 6
 * @example "-05:00"
 * @example "+00:00"
 * @example "+05:30"
 */
export type UtcOffset = string;

/**
 * Local ISO 8601 minute-precision timestamp `YYYY-MM-DDTHH:MM±HH:MM` (22 ASCII bytes)
 * or with explicit `:00` seconds `YYYY-MM-DDTHH:MM:00±HH:MM` (25 ASCII bytes)
 * in `1970-01-01T00:00..=2099-12-31T23:59`.
 * @maxLength 25
 * @example "2026-04-01T07:15-05:00"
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
 * @minimum 0
 * @maximum 9007199254740991
 * @example 1800000000
 */
export type UnixEpochSeconds = number;

/* ── Helper, derived & host types (not part of codec input) ── */

/**
 * Derived ACC/AHA 2017 blood pressure category synthesized on decode from the rounded integer
 * overall average systolic and diastolic blood pressure. Not accepted as codec input.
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

/**
 * Deterministically computed pure-integer window average (half-up rounding).
 * Emitted inside `codec-derived` `LOINC#96607-7` `Observation` resources; not accepted as codec input.
 */
export interface BpWindowAverage {
  /** Number of readings in the window. */
  count: number;
  /** First reading timestamp in the window (`effectivePeriod.start`, with `:00` seconds). */
  periodStart: BpTimestamp;
  /** Last reading timestamp in the window (`effectivePeriod.end`, with `:00` seconds). */
  periodEnd: BpTimestamp;
  /** Rounded integer mean systolic blood pressure in `mm[Hg]`. */
  avgSystolicMmHg: number;
  /** Rounded integer mean diastolic blood pressure in `mm[Hg]`. */
  avgDiastolicMmHg: number;
  /** Rounded integer mean heart rate in `/min`, omitted when no reading in the window has `heartRateBpm`. */
  avgHeartRateBpm?: number;
  /** Minimum systolic blood pressure in the window (`mm[Hg]`). */
  minSystolicMmHg: number;
  /** Maximum systolic blood pressure in the window (`mm[Hg]`). */
  maxSystolicMmHg: number;
  /** Minimum diastolic blood pressure in the window (`mm[Hg]`). */
  minDiastolicMmHg: number;
  /** Maximum diastolic blood pressure in the window (`mm[Hg]`). */
  maxDiastolicMmHg: number;
}

/**
 * Complete set of deterministic pure-integer SMBP summary metrics synthesized by `bp-smbp.wasm`
 * on decode (all emitted `Observation` resources carry
 * `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`).
 * Not accepted as codec input.
 */
export interface BpSummaryMetrics {
  /** Overall average across all readings (`id: "bp-average-overall"`). */
  overall: BpWindowAverage;
  /** Count of distinct local calendar days with at least one reading. */
  distinctDays: number;
  /** Calendar day span `lastDay - firstDay + 1`. */
  spanDays: number;
  /** Recent 7-day window average (`day >= lastDay - 6`, `id: "bp-average-7d"`), present when `spanDays >= 2`. */
  recent7d?: BpWindowAverage;
  /** Morning (`04:00..=11:59` local) average (`id: "bp-average-am"`), present when >= 1 AM reading exists. */
  am?: BpWindowAverage;
  /** Afternoon/evening (`12:00..=23:59` local) average (`id: "bp-average-pm"`), present when >= 1 PM reading exists. */
  pm?: BpWindowAverage;
  /** ACC/AHA 2017 category derived from `overall` (`id: "bp-category"`). */
  category: BpCategory;
}

/**
 * Generic FHIR R4 `collection` `Bundle` shape emitted by `shc_decode` when `shlink` is absent.
 * Not accepted as codec input.
 */
export interface BpFhirBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Always `"collection"`. */
  type: "collection";
  /** Ordered bundle entries, each with sequential `fullUrl: "resource:N"`. */
  entry: Array<{ fullUrl: string; resource: Record<string, unknown> }>;
}

/**
 * Card contents envelope emitted by `shc_decode` when `BpSmbpRecord.shlink` is present.
 * Not accepted as codec input.
 */
export interface BpDecodedCardContents {
  /** Decoded FHIR R4 `collection` `Bundle`. */
  bundle: BpFhirBundle;
  /** Decoded embedded SMART Health Link. */
  shlink: ShLink;
}
