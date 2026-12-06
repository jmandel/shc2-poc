/**
 * cgm-agp model: continuous glucose monitor (CGM) trace and Ambulatory Glucose Profile (AGP) summary.
 *
 * Normative TypeScript definition of the JSON input encoded by `cgm-agp.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/cgm-agp/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"` (`http://hl7.org/fhir/uv/cgm/StructureDefinition/cgm-summary`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset; non-canonical wire payloads rejected)
 * - Wire & precision: exact integer mg/dL readings (`20..=600`), lossless adaptive 1st/damped-2nd-order range coding,
 *   `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`, `<= 2048` uncompressed bytes), max `4096` wire bytes
 * - Derived artifacts: 7 deterministic CGM summary `Observation` resources synthesized on decode in pure integer
 *   arithmetic and tagged `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`
 *   (`cgm-summary`, `mean-glucose-mass-per-volume`, `times-in-ranges`, `gmi`, `cv`, `days-of-wear`,
 *   `sensor-active-percentage`)
 * - Entry type: `CgmRecord` (without `shlink`, `shc_decode` emits a bare FHIR R4 `Bundle`; with `shlink`,
 *   it emits a card contents object `{"bundle": <Bundle>, "shlink": <ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Dates & timestamps: `patient.birthDate` is an ISO calendar date `YYYY-MM-DD` in `1900-01-01..=2099-12-31`.
 *   Each reading's `time` is a local ISO 8601 timestamp in `1970-01-01T00:00..=2099-12-31T23:59(:59)` matching
 *   both `timePrecision` and `utcOffset` (`-12:00..=+14:00`; `-00:00` is rejected, use `+00:00`).
 * - Absence vs explicit values: Omitted optional fields mean "not recorded" and emit no corresponding FHIR
 *   element or resource (omitting `patient` still emits a bare `{"resourceType":"Patient","id":"0"}` at
 *   `resource:0`). Empty strings and empty arrays are rejected whenever an optional field is present.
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
 *   "patient": { "family": "Okafor", "given": ["David"], "birthDate": "1969-09-12" },
 *   "device": { "name": "FreeStyle Libre 3", "serialNumber": "0G24Y2AUU" },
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
 * monitoring trace with optional patient identity, sensor device, and embedded SMART Health Link.
 *
 * Maps to a FHIR R4 `Bundle` (`type: "collection"`) containing `Patient` (`resource:0`),
 * optional `Device` (`resource:1`), 7 deterministically computed CGM IG summary `Observation`
 * resources tagged `codec-derived`, and one raw glucose `Observation` (`LOINC#99504-3`)
 * per entry in `readings`.
 */
export interface CgmRecord {
  /**
   * Optional patient demographics (`Patient` at `resource:0`).
   * Omitted: emits a bare `{"resourceType":"Patient","id":"0"}`.
   * Cross-field rule: if provided, MUST NOT be empty (at least one of `family`, `given`,
   * or `birthDate` MUST be present).
   */
  patient?: CgmPatient;
  /**
   * Optional CGM sensor or transmitter metadata (`Device` at `resource:1`, referenced by
   * `Observation.device` on every raw glucose reading).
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
   * `"minute"` (`YYYY-MM-DDTHH:MM±HH:MM`) or `"second"` (`YYYY-MM-DDTHH:MM:SS±HH:MM`).
   * Cross-field rule: every `readings[i].time` MUST match this exact format length and syntax.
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
   * Each entry emits one FHIR R4 `Observation` (`id: "g-<i>"`, `LOINC#99504-3`) with
   * exact integer `valueQuantity` in `mg/dL`, and feeds the 7 `codec-derived` AGP summary
   * Observations (`effectivePeriod` spans `readings[0].time` to `readings[n - 1].time`).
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

/* ── Patient & header metadata ── */

/**
 * Optional patient identity mapped to FHIR R4 `Patient` at `resource:0`.
 * When `CgmRecord.patient` is supplied, at least one field MUST be present.
 */
export interface CgmPatient {
  /**
   * Patient family (last) name (`Patient.name[0].family`), `1..=64` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`). Omitted: not recorded.
   * @maxLength 64
   * @example "Okafor"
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
  /**
   * Patient date of birth (`Patient.birthDate`) as an ISO calendar date `YYYY-MM-DD`
   * in `1900-01-01..=2099-12-31`. Omitted: not recorded.
   */
  birthDate?: IsoDate;
}

/**
 * CGM sensor or transmitter metadata mapped to FHIR R4 `Device` at `resource:1`
 * and referenced by `Observation.device` on every raw glucose reading.
 */
export interface CgmDevice {
  /**
   * User-facing sensor or CGM system name (`Device.deviceName[0].name`, with
   * `type: "user-friendly-name"`), `1..=80` UTF-8 bytes, no ASCII control characters.
   * @maxLength 80
   * @example "FreeStyle Libre Sensor 0G24Y2AUU"
   */
  name: string;
  /**
   * Optional sensor or transmitter serial number (`Device.serialNumber`),
   * `1..=64` UTF-8 bytes, no ASCII control characters. Omitted: not recorded.
   * @maxLength 64
   * @example "0G24Y2AUU"
   */
  serialNumber?: string;
}

/* ── Clinical payload structures ── */

/**
 * One raw interstitial glucose reading mapped to a FHIR R4 `Observation` (`id: "g-<i>"`,
 * `status: "final"`, `category: laboratory`, `code: http://loinc.org|99504-3`
 * *"Glucose [Mass/volume] in Interstitial fluid"*).
 */
export interface CgmReading {
  /**
   * Local ISO 8601 observation timestamp (`Observation.effectiveDateTime`) in
   * `1970-01-01T00:00..=2099-12-31T23:59(:59)`, matching parent `timePrecision` and `utcOffset`.
   */
  time: CgmTimestamp;
  /**
   * Exact integer interstitial glucose concentration in `mg/dL` (`Observation.valueQuantity`
   * with `system: "http://unitsofmeasure.org"`, `code: "mg/dL"`, `unit: "mg/dL"`).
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
 * Timestamp granularity for every entry in `CgmRecord.readings`.
 */
export type CgmTimePrecision =
  /** Minute precision: `YYYY-MM-DDTHH:MM±HH:MM` (22 ASCII characters; ticks stored in minutes since `1970-01-01T00:00`). */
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
 * 22 ASCII bytes (`YYYY-MM-DDTHH:MM±HH:MM`) when `timePrecision === "minute"`, or
 * 25 ASCII bytes (`YYYY-MM-DDTHH:MM:SS±HH:MM`) when `timePrecision === "second"`.
 * @example "2024-08-18T16:24-05:00"
 * @example "2024-08-18T16:24:00+00:00"
 */
export type CgmTimestamp = string;

/**
 * ISO 8601 calendar date `YYYY-MM-DD` (valid proleptic Gregorian date in `1900-01-01..=2099-12-31`).
 * @example "1969-09-12"
 */
export type IsoDate = string;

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
 * FHIR R4 CGM IG `Observation` resources tagged
 * `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`, using half-up
 * integer rounding (`(num + den / 2) / den`) and one-decimal tenths formatting (`v / 10`).
 */
export interface CgmSummaryMetrics {
  /** Timestamp of the first reading (`readings[0].time`); maps to summary `Observation.effectivePeriod.start`. */
  periodStart: CgmTimestamp;
  /** Timestamp of the last reading (`readings[n - 1].time`); maps to summary `Observation.effectivePeriod.end`. */
  periodEnd: CgmTimestamp;
  /**
   * Mean interstitial glucose in tenths of `mg/dL` (e.g., `1049` -> `104.9 mg/dL`).
   * Maps to `mean-glucose-mass-per-volume` (`LOINC#97507-8`, UCUM `mg/dL`).
   */
  meanMgDlTenths: number;
  /**
   * Time in very low range (`g < 54 mg/dL`) in tenths of `%` (`0..=1000`).
   * Maps to `times-in-ranges.component` code `time-in-very-low` (UCUM `%`).
   */
  veryLowPctTenths: number;
  /**
   * Time in low range (`54 <= g < 70 mg/dL`) in tenths of `%` (`0..=1000`).
   * Maps to `times-in-ranges.component` code `time-in-low` (UCUM `%`).
   */
  lowPctTenths: number;
  /**
   * Time in target range (`70 <= g <= 180 mg/dL`) in tenths of `%` (`0..=1000`).
   * Maps to `times-in-ranges.component` code `time-in-target` (`LOINC#97510-2`, UCUM `%`).
   */
  targetPctTenths: number;
  /**
   * Time in high range (`181 <= g <= 250 mg/dL`) in tenths of `%` (`0..=1000`).
   * Maps to `times-in-ranges.component` code `time-in-high` (UCUM `%`).
   */
  highPctTenths: number;
  /**
   * Time in very high range (`g > 250 mg/dL`) in tenths of `%` (`0..=1000`).
   * Maps to `times-in-ranges.component` code `time-in-very-high` (UCUM `%`).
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
   * Maps to `days-of-wear` (UCUM `d`).
   */
  daysOfWear: number;
  /**
   * Sensor active wear percentage in tenths of `%` (`0..=1000`, capped at `100.0%`), computed
   * against `nominalIntervalMin` over `periodEnd - periodStart`. Maps to `sensor-active-percentage` (UCUM `%`).
   */
  sensorActivePctTenths: number;
}
