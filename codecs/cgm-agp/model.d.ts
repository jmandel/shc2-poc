/**
 * cgm-agp model: continuous glucose monitor (CGM) trace and Ambulatory Glucose Profile (AGP) summary.
 *
 * Normative TypeScript definition of the JSON input encoded by `cgm-agp.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/cgm-agp/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle`, closed derivative of
 *   HL7 CGM IG 1.0.0 `hl7.fhir.uv.cgm#1.0.0` profiles and FHIR R4 `Bundle`/`Patient`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset; non-canonical wire payloads rejected)
 * - Wire & precision: exact integer mg/dL readings (`20..=600`), lossless adaptive 1st/damped-2nd-order range coding,
 *   `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`, `<= 2048` uncompressed bytes), max `4096` wire bytes
 * - Derived artifacts: 7 deterministic HL7 CGM IG 1.0.0 summary `Observation` resources synthesized on decode in
 *   pure integer arithmetic and tagged `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`
 *   (`cgm-summary` `LOINC#107931-8`, `mean-glucose-mass-per-volume` `LOINC#97507-8`,
 *   `times-in-ranges` `LOINC#106793-3`, `gmi` `LOINC#97506-0`, `cv` `LOINC#104638-2`,
 *   `days-of-wear` `LOINC#104636-6`, `sensor-active-percentage` `LOINC#104637-4`)
 * - Entry type: `CgmRecord` (without `shlink`, `shc_decode` emits a bare FHIR R4 `Bundle`; with `shlink`,
 *   it emits a card contents object `{"bundle": <Bundle>, "shlink": <ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * FHIR Alignment & Justified Deviations
 * - Non-repeated envelope, `Patient`, and `Device` structures align directly and symmetrically to FHIR R4
 *   (`identifier`, `timestamp`, `Patient.name[]`, `Patient.identifier[]`, `Patient.gender`, `Patient.birthDate`,
 *   `Device.identifier[]`, `Device.udiCarrier[]`, `Device.manufacturer`, `Device.serialNumber`,
 *   `Device.modelNumber`, `Device.deviceName[]`) with `@minItems 1 @maxItems 1` bounding single-item FHIR arrays.
 * - Justified deviations:
 *   1. **Dense `readings[]` array**: up to `16,384` glucose points are encoded as compact `{ time, mgdl }`
 *      tuples rather than expanded FHIR `Observation` wrappers (avoiding ~3.2× JSON bloat to ~2.4 MB and
 *      preserving sub-second WASM encode/decode performance within the 32 MiB memory ceiling).
 *   2. **Fixed profile constants omitted**: `Bundle.type = "collection"`, `Device.deviceName[0].type = "user-friendly-name"`,
 *      `Observation.status = "final"`, `Observation.category = laboratory`, `Observation.code = LOINC#99504-3`,
 *      and `valueQuantity` UCUM unit `mg/dL` are implied and emitted deterministically on decode.
 *   3. **Derived AGP summary Observations omitted from input**: all 7 HL7 CGM IG 1.0.0 summary Observations
 *      are deterministically computed from `readings[]` on decode at zero wire bytes.
 *
 * Conventions
 * - Dates & timestamps: `patient.birthDate` is an ISO calendar date `YYYY-MM-DD` in `1900-01-01..=2099-12-31`.
 *   Optional `timestamp` (`Bundle.timestamp`) is a valid FHIR `instant` (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)`)
 *   or a calendar date `YYYY-MM-DD` (normalized to `YYYY-MM-DDT00:00:00Z`).
 *   Each reading's `time` is a local ISO 8601 timestamp in `1970-01-01T00:00..=2099-12-31T23:59(:59)` matching
 *   both `timePrecision` and `utcOffset` (`-12:00..=+14:00`; `-00:00` is rejected, use `+00:00`). On decode,
 *   all FHIR `dateTime` values always include explicit `:SS` seconds (`:00` in `"minute"` precision).
 * - Absence vs explicit values: Omitted optional fields mean "not recorded" and emit no corresponding FHIR
 *   element or resource (omitting `patient` still emits a bare `Patient` at `resource:0` with `meta.profile`).
 *   Empty strings and empty arrays are rejected whenever an optional field is present.
 * - Numeric grammar: All numeric inputs (`nominalIntervalMin`, `readings[].mgdl`, `shlink.exp`) MUST be exact
 *   non-negative JSON integers with no sign, leading zeros, decimal point, or scientific notation.
 * - Ordering & uniqueness: `readings` MUST be in strictly increasing chronological order (no duplicate or
 *   out-of-order timestamps). Duplicate object keys are rejected.
 * - Text encoding: Every free-text string MUST be non-empty valid UTF-8 with no ASCII control characters
 *   (`< 0x20` or `0x7F`).
 * - Unknown properties: Objects accept only the fields listed here; extra keys are rejected.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound arrays;
 *   `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical terminology binding
 *   (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "patient": {
 *     "name": [{ "family": "Okafor", "given": ["David"] }],
 *     "birthDate": "1969-09-12"
 *   },
 *   "device": {
 *     "identifier": [{ "system": "https://abbott.example/devices", "value": "0G24Y2AUU" }],
 *     "serialNumber": "0G24Y2AUU",
 *     "deviceName": [{ "name": "FreeStyle Libre 3" }]
 *   },
 *   "utcOffset": "-05:00",
 *   "timePrecision": "minute",
 *   "nominalIntervalMin": 5,
 *   "readings": [
 *     { "time": "2024-08-18T16:24-05:00", "mgdl": 96 },
 *     { "time": "2024-08-18T16:29-05:00", "mgdl": 95 }
 *   ]
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model for a `cgm-agp` card: a strictly chronological continuous glucose
 * monitoring trace with optional bundle metadata, patient identity, sensor device, and
 * embedded SMART Health Link.
 *
 * Maps to a FHIR R4 `Bundle` (`type: "collection"`, profile `shc2-cgm-agp-bundle`) containing
 * `Patient` (`resource:0`), optional `Device` (`resource:1`, profile `shc2-cgm-agp-device`),
 * 7 deterministically computed HL7 CGM IG 1.0.0 summary `Observation` resources tagged
 * `codec-derived`, and one raw glucose `Observation` (`LOINC#99504-3`, profile
 * `shc2-cgm-agp-sensor-reading`) per entry in `readings`.
 */
export interface CgmRecord {
  /**
   * Optional Bundle identifier (`Bundle.identifier`). Omitted: not emitted on `Bundle`.
   */
  identifier?: Identifier;
  /**
   * Optional Bundle assembly instant (`Bundle.timestamp`), formatted as an RFC 3339 FHIR `instant`
   * (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)`) or ISO date `YYYY-MM-DD` (normalized to `YYYY-MM-DDT00:00:00Z`).
   * Omitted: not emitted on `Bundle`.
   */
  timestamp?: FhirDate;
  /**
   * Optional patient demographics (`Patient` at `resource:0`, profile `shc2-cgm-agp-patient`).
   * Omitted: emits a bare `Patient` (`id: "0"`, `meta.profile`).
   * Cross-field rule: if provided, MUST NOT be empty (at least one of `identifier`, `name`,
   * `gender`, or `birthDate` MUST be present).
   */
  patient?: CgmPatient;
  /**
   * Optional CGM sensor or transmitter metadata (`Device` at `resource:1`, profile
   * `shc2-cgm-agp-device`, referenced by `Observation.device` on every raw glucose reading).
   * Omitted: no `Device` resource is emitted and `Observation.device` is omitted.
   */
  device?: CgmDevice;
  /**
   * Fixed UTC offset applied to every timestamp in `readings`, formatted as `±HH:MM`
   * in `-12:00..=+14:00` (`-720..=+840` minutes; `-00:00` is rejected — use `"+00:00"`).
   * Cross-field rule: every `readings[i].time` MUST end with this exact offset string.
   */
  utcOffset: UtcOffset;
  /**
   * Timestamp resolution shared by every entry in `readings`:
   * `"minute"` (minute ticks; accepts `YYYY-MM-DDTHH:MM±HH:MM` or `YYYY-MM-DDTHH:MM:00±HH:MM`,
   * decodes to valid FHIR `dateTime` `YYYY-MM-DDTHH:MM:00±HH:MM`) or `"second"`
   * (`YYYY-MM-DDTHH:MM:SS±HH:MM`).
   * Cross-field rule: every `readings[i].time` MUST match this precision and `utcOffset`.
   */
  timePrecision: CgmTimePrecision;
  /**
   * Nominal sensor sampling interval in whole minutes (commonly `5` or `15`).
   * Used both to predict timestamp deltas on the wire and to compute the derived
   * `sensor-active-percentage` summary Observation (`expected_slots = round(span / nominalStep) + 1`).
   * @minimum 1
   * @maximum 60
   * @example 5
   * @example 15
   */
  nominalIntervalMin: number;
  /**
   * Chronological interstitial glucose readings (`1..=16384` items).
   * Each entry emits one FHIR R4 `Observation` (`id: "g-<i>"`, `LOINC#99504-3`, profile
   * `shc2-cgm-agp-sensor-reading`) with exact integer `valueQuantity` (`unit: "mg/dl"`,
   * UCUM `code: "mg/dL"`), and feeds the 7 `codec-derived` AGP summary Observations
   * (`effectivePeriod` spans `readings[0].time` to `readings[n - 1].time`).
   * Cross-field rules:
   * - Timestamps MUST be strictly increasing (`readings[i].time > readings[i - 1].time`).
   * - Every timestamp MUST match `timePrecision` and `utcOffset`.
   * @minItems 1
   * @maxItems 16384
   */
  readings: CgmReading[];
  /**
   * Optional embedded SMART Health Link pointing to a fuller remote trace or
   * post-quantum provenance manifest.
   * Omitted: `shc_decode` emits a bare FHIR R4 `Bundle`.
   * Present: `shc_decode` emits a card contents object `{"bundle": <Bundle>, "shlink": <ShLink>}`.
   */
  shlink?: ShLink;
}

/* ── Shared FHIR R4 datatypes ── */

/**
 * FHIR R4 `Identifier` (`Bundle.identifier`, `Patient.identifier[0]`, and `Device.identifier[0]`).
 */
export interface Identifier {
  /**
   * Optional identifier namespace URI (`Identifier.system`), `1..=256` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`). Omitted: not recorded.
   * @maxLength 256
   * @example "https://abbott.example/devices"
   */
  system?: string;
  /**
   * Identifier value (`Identifier.value`), `1..=256` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`).
   * @maxLength 256
   * @example "0G24Y2AUU"
   */
  value: string;
}

/**
 * FHIR R4 `HumanName` (`Patient.name[0]`).
 * Cross-field rule: MUST have at least one of `family` or `given`.
 */
export interface HumanName {
  /**
   * Patient family (last) name (`HumanName.family`), `1..=64` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`). Omitted: not recorded.
   * @maxLength 64
   * @example "Okafor"
   */
  family?: string;
  /**
   * Patient given (first/middle) names (`HumanName.given`), `1..=4` non-empty strings,
   * each `1..=64` UTF-8 bytes with no ASCII control characters (`< 0x20` or `0x7F`).
   * Omitted: not recorded (empty array `[]` is rejected).
   * @minItems 1
   * @maxItems 4
   */
  given?: string[];
}

/**
 * FHIR R4 `Device.deviceName` entry (`Device.deviceName[0]`).
 * Fixed profile constant `type: "user-friendly-name"` is emitted deterministically on decode
 * per HL7 CGM IG `cgm-device`.
 */
export interface DeviceName {
  /**
   * User-facing sensor or CGM system name (`Device.deviceName[0].name`), `1..=80` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`).
   * @maxLength 80
   * @example "FreeStyle Libre 3"
   */
  name: string;
}

/**
 * FHIR R4 `Device.udiCarrier` entry (`Device.udiCarrier[0]`).
 * Cross-field rule: MUST have at least one of `deviceIdentifier` or `carrierHRF`.
 */
export interface UdiCarrier {
  /**
   * Mandatory fixed portion of UDI (`Device.udiCarrier[0].deviceIdentifier`), `1..=128` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`). Omitted: not recorded.
   * @maxLength 128
   * @example "00357599818015"
   */
  deviceIdentifier?: string;
  /**
   * Human readable UDI barcode string (`Device.udiCarrier[0].carrierHRF`), `1..=128` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`). Omitted: not recorded.
   * @maxLength 128
   * @example "(01)00357599818015(21)0G24Y2AUU"
   */
  carrierHRF?: string;
}

/* ── Patient & device metadata ── */

/**
 * Optional patient identity mapped symmetrically to FHIR R4 `Patient` at `resource:0`
 * (profile `shc2-cgm-agp-patient`).
 * Cross-field rule: when `CgmRecord.patient` is supplied, at least one field MUST be present.
 */
export interface CgmPatient {
  /**
   * Optional patient identifier (`Patient.identifier`), single-element FHIR array.
   * Omitted: not recorded.
   * @minItems 1
   * @maxItems 1
   */
  identifier?: Identifier[];
  /**
   * Optional patient human name (`Patient.name`), single-element FHIR array.
   * Omitted: not recorded.
   * @minItems 1
   * @maxItems 1
   */
  name?: HumanName[];
  /**
   * Optional patient administrative gender (`Patient.gender`).
   * Omitted: not recorded.
   */
  gender?: AdministrativeGender;
  /**
   * Optional patient date of birth (`Patient.birthDate`) as an ISO calendar date `YYYY-MM-DD`
   * in `1900-01-01..=2099-12-31`. Omitted: not recorded.
   */
  birthDate?: FhirDate;
}

/**
 * CGM sensor or transmitter metadata mapped symmetrically to FHIR R4 `Device` at `resource:1`
 * (profile `shc2-cgm-agp-device`, derived from `http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-device`)
 * and referenced by `Observation.device` on every raw glucose reading.
 */
export interface CgmDevice {
  /**
   * Device identifier (`Device.identifier`), single-element FHIR array required by HL7 CGM IG `cgm-device`.
   * @minItems 1
   * @maxItems 1
   */
  identifier: Identifier[];
  /**
   * Optional UDI carrier (`Device.udiCarrier`), single-element FHIR array.
   * Omitted: not recorded.
   * @minItems 1
   * @maxItems 1
   */
  udiCarrier?: UdiCarrier[];
  /**
   * Optional device manufacturer (`Device.manufacturer`), `1..=64` UTF-8 bytes,
   * no ASCII control characters. Omitted: not recorded.
   * @maxLength 64
   * @example "Abbott Diabetes Care"
   */
  manufacturer?: string;
  /**
   * Optional sensor or transmitter serial number (`Device.serialNumber`),
   * `1..=64` UTF-8 bytes, no ASCII control characters. Omitted: not recorded.
   * @maxLength 64
   * @example "0G24Y2AUU"
   */
  serialNumber?: string;
  /**
   * Optional device model number (`Device.modelNumber`), `1..=64` UTF-8 bytes,
   * no ASCII control characters. Omitted: not recorded.
   * @maxLength 64
   * @example "Libre 3"
   */
  modelNumber?: string;
  /**
   * User-facing sensor or CGM system name (`Device.deviceName`), single-element FHIR array
   * required by HL7 CGM IG `cgm-device` (decodes with `type: "user-friendly-name"`).
   * @minItems 1
   * @maxItems 1
   */
  deviceName: DeviceName[];
}

/* ── Clinical payload structures ── */

/**
 * One raw interstitial glucose reading mapped to a FHIR R4 `Observation` (`id: "g-<i>"`,
 * profile `shc2-cgm-agp-sensor-reading`, `status: "final"`, `category: laboratory`,
 * `code: http://loinc.org|99504-3` *"Glucose [Mass/volume] in Interstitial fluid"*).
 */
export interface CgmReading {
  /**
   * Local ISO 8601 observation timestamp (`Observation.effectiveDateTime`) in
   * `1970-01-01T00:00..=2099-12-31T23:59(:59)`, matching parent `timePrecision` and `utcOffset`.
   * Always decodes with explicit `:SS` seconds (`:00` in `"minute"` precision) per FHIR R4 `dateTime`.
   */
  time: CgmTimestamp;
  /**
   * Exact integer interstitial glucose concentration in `mg/dL` (`Observation.valueQuantity`
   * with `system: "http://unitsofmeasure.org"`, `code: "mg/dL"`, `unit: "mg/dl"` per HL7 CGM IG 1.0.0).
   * Round-trips 100% losslessly; decimal or out-of-range values are rejected.
   * @code http://unitsofmeasure.org|mg/dL
   * @minimum 20
   * @maximum 600
   * @example 96
   */
  mgdl: number;
}

/* ── Coded concepts, enumerations & escapes ── */

/**
 * FHIR R4 administrative gender (`http://hl7.org/fhir/administrative-gender`, required ValueSet).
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
 * Timestamp granularity for every entry in `CgmRecord.readings`.
 */
export type CgmTimePrecision =
  /** Minute precision: ticks stored in minutes since `1970-01-01T00:00` (accepts `YYYY-MM-DDTHH:MM±HH:MM` or `YYYY-MM-DDTHH:MM:00±HH:MM`; decodes to valid FHIR R4 `YYYY-MM-DDTHH:MM:00±HH:MM`). */
  | "minute"
  /** Second precision: `YYYY-MM-DDTHH:MM:SS±HH:MM` (25 ASCII characters; ticks stored in seconds since `1970-01-01T00:00:00`). */
  | "second";

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link payload carried alongside the CGM record in card contents
 * (`{"bundle": <Bundle>, "shlink": <ShLink>}`) to reference a fuller remote record or
 * post-quantum provenance bundle.
 */
export interface ShLink {
  /**
   * Manifest URL for the SMART Health Link (`1..=512` UTF-8 bytes, no ASCII control characters).
   * On the wire, a leading `"https://"` followed by at least one byte is stripped into a 1-bit
   * header flag automatically.
   * @maxLength 512
   * @example "https://clinic.example/shl/cgm-2024-08"
   */
  url: string;
  /**
   * Base64url-encoded 32-byte AES-256-GCM decryption key (`1..=64` UTF-8 bytes, no ASCII control
   * characters). Canonical 43-character unpadded base64url encodings of 32 bytes pack directly as
   * 32 raw bytes outside the string pool.
   * @maxLength 64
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
   * Omitted: no label set.
   * @maxLength 80
   * @example "Full 14-Day CGM Trace & Provenance"
   */
  label?: string;
}

/* ── Shared scalar, date & code aliases ── */

/**
 * ISO 8601 UTC offset `±HH:MM` from `-12:00` through `+14:00` (`-720..=+840` minutes,
 * minutes `00..=59`). `-00:00` is rejected; use `"+00:00"` for UTC.
 * @example "-05:00"
 * @example "+00:00"
 * @example "+05:30"
 */
export type UtcOffset = string;

/**
 * Local ISO 8601 reading timestamp in `1970-01-01T00:00..=2099-12-31T23:59(:59)`:
 * `YYYY-MM-DDTHH:MM±HH:MM` or `YYYY-MM-DDTHH:MM:00±HH:MM` when `timePrecision === "minute"`, or
 * `YYYY-MM-DDTHH:MM:SS±HH:MM` when `timePrecision === "second"`.
 * @example "2024-08-18T16:24-05:00"
 * @example "2024-08-18T16:24:00+00:00"
 */
export type CgmTimestamp = string;

/**
 * FHIR R4 calendar date (`YYYY-MM-DD` in `1900-01-01..=2099-12-31` for `patient.birthDate`)
 * or RFC 3339 FHIR `instant` (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)` or `YYYY-MM-DD` for `timestamp`).
 * @maxLength 64
 * @example "1969-09-12"
 * @example "2026-05-01T14:30:00Z"
 */
export type FhirDate = string;

/**
 * Base64url-encoded AES-256-GCM symmetric key (`1..=64` UTF-8 bytes; typically 43 unpadded
 * base64url characters representing 32 random bytes).
 * @maxLength 64
 * @example "cGd4LWNwaWMtMjAyNi1zaGwtbWwtZHNhLTY1LWtleSE"
 */
export type Base64UrlKey = string;

/**
 * Non-negative Unix epoch timestamp in whole seconds (`0..=9007199254740991`).
 * @minimum 0
 * @maximum 9007199254740991
 * @example 1807574400
 */
export type UnixEpochSeconds = number;

/* ── Helper, derived & host types (not part of codec input) ── */

/**
 * Pure-integer Ambulatory Glucose Profile (AGP) summary metrics deterministically computed
 * from `CgmRecord.readings` on decode (and by the reference TypeScript helper in `test-helpers.ts`).
 *
 * **Not accepted as codec input.** On decode, `cgm-agp.wasm` emits these values across 7
 * FHIR R4 HL7 CGM IG 1.0.0 `Observation` resources tagged
 * `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`, using half-up
 * integer rounding (`(num + den / 2) / den`) and one-decimal tenths formatting (`v / 10`).
 */
export interface CgmSummaryMetrics {
  /** Decoded FHIR `dateTime` of the first reading (`YYYY-MM-DDTHH:MM:SS±HH:MM`); maps to summary `Observation.effectivePeriod.start`. */
  periodStart: CgmTimestamp;
  /** Decoded FHIR `dateTime` of the last reading (`YYYY-MM-DDTHH:MM:SS±HH:MM`); maps to summary `Observation.effectivePeriod.end`. */
  periodEnd: CgmTimestamp;
  /**
   * Mean interstitial glucose in tenths of `mg/dL` (e.g., `1049` -> `104.9 mg/dl`).
   * Maps to `mean-glucose-mass-per-volume` (`LOINC#97507-8`, UCUM `mg/dL`, `unit: "mg/dl"`).
   */
  meanMgDlTenths: number;
  /**
   * Time in very low range (`g < 54 mg/dL`) in tenths of `%` (`0..=1000`).
   * Maps to `times-in-ranges.component` code `LOINC#104642-4` (UCUM `%`).
   */
  veryLowPctTenths: number;
  /**
   * Time in low range (`54 <= g < 70 mg/dL`) in tenths of `%` (`0..=1000`).
   * Maps to `times-in-ranges.component` code `LOINC#104641-6` (UCUM `%`).
   */
  lowPctTenths: number;
  /**
   * Time in target range (`70 <= g <= 180 mg/dL`) in tenths of `%` (`0..=1000`).
   * Maps to `times-in-ranges.component` code `LOINC#97510-2` (UCUM `%`).
   */
  targetPctTenths: number;
  /**
   * Time in high range (`181 <= g <= 250 mg/dL`) in tenths of `%` (`0..=1000`).
   * Maps to `times-in-ranges.component` code `LOINC#104640-8` (UCUM `%`).
   */
  highPctTenths: number;
  /**
   * Time in very high range (`g > 250 mg/dL`) in tenths of `%` (`0..=1000`).
   * Maps to `times-in-ranges.component` code `LOINC#104639-0` (UCUM `%`).
   */
  veryHighPctTenths: number;
  /**
   * Bergenstal Glucose Management Indicator (`3.31 + 0.02392 * mean`) in tenths of `%`
   * (e.g., `62` -> `6.2%`). Maps to `gmi` (`LOINC#97506-0`, UCUM `%`).
   */
  gmiPctTenths: number;
  /**
   * Coefficient of variation (`100 * sd / mean`) in tenths of `%` (`0` when variance is zero).
   * Maps to `cv` (`LOINC#104638-2`, UCUM `%`).
   */
  cvPctTenths: number;
  /**
   * Count of distinct local calendar days containing at least one reading (`>= 1`).
   * Maps to `days-of-wear` (`LOINC#104636-6`, UCUM `d`, `unit: "days"`).
   */
  daysOfWear: number;
  /**
   * Sensor active wear percentage in tenths of `%` (`0..=1000`, capped at `100.0%`), computed
   * against `nominalIntervalMin` over `periodEnd - periodStart`. Maps to `sensor-active-percentage`
   * (`LOINC#104637-4`, UCUM `%`).
   */
  sensorActivePctTenths: number;
}
