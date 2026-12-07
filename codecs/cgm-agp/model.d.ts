/**
 * cgm-agp model: closed FHIR R4 continuous glucose monitoring (CGM) and Ambulatory Glucose Profile (AGP) card contents.
 *
 * Normative TypeScript definition of the JSON card-contents payload encoded by `cgm-agp.wasm` (`shc_encode`)
 * and emitted by `cgm-agp.wasm` (`shc_decode`).
 * Published at https://lab.smarthealth.cards/codecs/cgm-agp/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle`, closed derivative of
 *   HL7 CGM IG 1.0.0 `hl7.fhir.uv.cgm#1.0.0` profiles and FHIR R4 `Bundle`/`Patient`)
 * - Full FHIR Lockdown: `shc_encode` accepts ONLY the canonical card-contents envelope
 *   `{ "bundle": Shc2CgmAgpBundle, "shlink"?: ShlInput }` and `shc_decode` ALWAYS emits
 *   `{ "bundle": Shc2CgmAgpBundle }` or `{ "bundle": Shc2CgmAgpBundle, "shlink": ShlInput }`,
 *   with bit-for-bit idempotence `shc_encode(shc_decode(wire)) === wire`.
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset; non-canonical wire payloads rejected)
 * - Wire & precision: exact integer mg/dL readings (`20..=600`), lossless adaptive 1st/damped-2nd-order range coding,
 *   `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`, `<= 2048` uncompressed bytes), max `4096` wire bytes
 * - Derived artifacts: 7 deterministic HL7 CGM IG 1.0.0 summary `Observation` resources synthesized on decode in
 *   pure integer arithmetic and tagged `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`
 *   (`cgm-summary` `LOINC#107931-8`, `mean-glucose-mass-per-volume` `LOINC#97507-8`,
 *   `times-in-ranges` `LOINC#106793-3`, `gmi` `LOINC#97506-0`, `cv` `LOINC#104638-2`,
 *   `days-of-wear` `LOINC#104636-6`, `sensor-active-percentage` `LOINC#104637-4`).
 *   Optional on input; when present, validated structurally and verified numerically against the deterministic
 *   calculation from the raw readings.
 * - Entry type: `CgmCardContents`
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Closed-profile enforcement: Every object accepts only the fields defined in `codecs/cgm-agp/profiles/`.
 *   Unknown fields, `contained` resources, `text` narratives, `extension`, `modifierExtension`, primitive `_*`
 *   extensions, duplicate JSON keys, and dangling references are rejected inside WASM (`MALFORMED`).
 * - Dates & timestamps: `Patient.birthDate` is `YYYY-MM-DD` in `1900-01-01..=2099-12-31`.
 *   Optional `Bundle.timestamp` is a FHIR R4 `instant` (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)`).
 *   Every glucose reading's `effectiveDateTime` MUST carry explicit seconds and UTC offset
 *   (`YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)` in `1970-01-01..=2099-12-31`, `-12:00..=+14:00`; `-00:00` rejected).
 *   All readings MUST share a single consistent UTC offset and be in strictly increasing chronological order.
 *   Minute vs second wire precision and `nominalIntervalMin` (`1..=60`) are inferred deterministically from the
 *   reading timestamps.
 * - Text encoding: Every free-text string MUST be non-empty valid UTF-8 with no ASCII control characters
 *   (`< 0x20` or `0x7F`).
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound arrays;
 *   `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical terminology binding
 *   (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "bundle": {
 *     "resourceType": "Bundle",
 *     "meta": { "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle"] },
 *     "type": "collection",
 *     "entry": [
 *       {
 *         "fullUrl": "resource:0",
 *         "resource": {
 *           "resourceType": "Patient",
 *           "id": "0",
 *           "meta": { "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-patient"] },
 *           "name": [{ "family": "Okafor", "given": ["David"] }],
 *           "birthDate": "1969-09-12"
 *         }
 *       },
 *       {
 *         "fullUrl": "resource:1",
 *         "resource": {
 *           "resourceType": "Observation",
 *           "id": "g-0",
 *           "meta": { "profile": ["https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-sensor-reading"] },
 *           "status": "final",
 *           "category": [{ "coding": [{ "system": "http://terminology.hl7.org/CodeSystem/observation-category", "code": "laboratory", "display": "Laboratory" }] }],
 *           "code": { "coding": [{ "system": "http://loinc.org", "code": "99504-3", "display": "Glucose [Mass/volume] in Interstitial fluid" }] },
 *           "subject": { "reference": "resource:0" },
 *           "effectiveDateTime": "2024-08-18T16:24:00-05:00",
 *           "valueQuantity": { "value": 96, "unit": "mg/dl", "system": "http://unitsofmeasure.org", "code": "mg/dL" }
 *         }
 *       }
 *     ]
 *   }
 * }
 * ```
 */

/* ── Top-level card contents envelope ── */

/**
 * Canonical CODEC-ABI v0.2 card-contents envelope accepted by `cgm-agp.wasm` (`shc_encode`)
 * and emitted by `cgm-agp.wasm` (`shc_decode`).
 *
 * Bare FHIR R4 `Bundle` objects, empty `{}`, link-only `{ shlink }`, and unknown keys are rejected.
 */
export interface CgmCardContents {
  /**
   * Strictly closed FHIR R4 `collection` `Bundle` conforming to `Shc2CgmAgpBundle`
   * (`https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-bundle`).
   */
  bundle: Shc2CgmAgpBundle;
  /**
   * Optional embedded SMART Health Link pointing to a fuller remote trace or
   * provenance manifest.
   */
  shlink?: ShlInput;
}

/* ── Closed FHIR R4 Bundle ── */

/**
 * Strictly closed FHIR R4 `collection` `Bundle` (`Shc2CgmAgpBundle`).
 *
 * Cross-field rules:
 * - Every `entry[i].fullUrl` MUST be unique across the Bundle; every `(resourceType, id)` pair MUST be unique.
 * - MUST contain exactly 1 `Shc2CgmAgpPatient`, `0..1` `Shc2CgmAgpDevice`, and EITHER:
 *   - `1..=16384` `Shc2CgmAgpSensorReading` Observations plus `0..1` of each of the 7 derived AGP summary Observations (readings mode), OR
 *   - `0` `Shc2CgmAgpSensorReading` Observations plus all 7 ATTD AGP summary Observations without `codec-derived` tags (summary-only mode).
 * - Every `Reference.reference` MUST resolve to an entry in this Bundle (`fullUrl` or `Type/id`).
 * - Raw glucose readings MUST share a single consistent UTC offset and be in strictly increasing
 *   chronological order.
 * - Any supplied derived AGP summary Observation MUST match the deterministic calculation from the readings.
 */
export interface Shc2CgmAgpBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed Bundle metadata (`profile` only; `tag` and server metadata forbidden). */
  meta?: Shc2CgmMeta;
  /** Optional Bundle identifier (`Bundle.identifier`). */
  identifier?: Shc2CgmIdentifier;
  /** Always `"collection"`. */
  type: "collection";
  /** Optional Bundle assembly instant (`Bundle.timestamp`, FHIR R4 `instant`). */
  timestamp?: FhirInstant;
  /**
   * Closed Bundle entries (`2..=16393` items: 1 Patient + 0..1 Device + 0..7 derived summaries + 1..16384 readings).
   * @minItems 2
   * @maxItems 16393
   */
  entry: Shc2CgmAgpBundleEntry[];
}

/**
 * Closed FHIR R4 `Bundle.entry` wrapper (`fullUrl` and `resource` only).
 */
export interface Shc2CgmAgpBundleEntry {
  /**
   * Unique entry URI (`resource:N`, `urn:uuid:...`, or absolute URI), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "resource:0"
   */
  fullUrl: string;
  /** Closed FHIR R4 resource conforming to one of the 10 `Shc2CgmAgp*` resource profiles. */
  resource: Shc2CgmAgpResource;
}

/**
 * Union of all 10 closed FHIR R4 resource profiles permitted inside `Shc2CgmAgpBundle.entry[].resource`.
 */
export type Shc2CgmAgpResource =
  | Shc2CgmAgpPatient
  | Shc2CgmAgpDevice
  | Shc2CgmAgpSensorReading
  | Shc2CgmAgpSummary
  | Shc2CgmAgpMeanGlucose
  | Shc2CgmAgpTimesInRanges
  | Shc2CgmAgpGmi
  | Shc2CgmAgpCv
  | Shc2CgmAgpDaysOfWear
  | Shc2CgmAgpSensorActivePercentage;

/* ── Closed FHIR R4 Patient & Device resources ── */

/**
 * Closed FHIR R4 `Patient` (`https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-patient`).
 * Exactly 1 `Patient` entry is required in `Shc2CgmAgpBundle`.
 */
export interface Shc2CgmAgpPatient {
  /** Always `"Patient"`. */
  resourceType: "Patient";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2CgmMeta;
  /**
   * Optional patient identifier (`0..1` item).
   * @minItems 1
   * @maxItems 1
   */
  identifier?: Shc2CgmIdentifier[];
  /**
   * Optional patient human name (`0..1` item).
   * @minItems 1
   * @maxItems 1
   */
  name?: Shc2CgmHumanName[];
  /** Optional patient administrative gender (`Patient.gender`). */
  gender?: AdministrativeGender;
  /** Optional patient date of birth (`YYYY-MM-DD` in `1900-01-01..=2099-12-31`). */
  birthDate?: FhirDate;
}

/**
 * Closed FHIR R4 `Device` (`https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-device`,
 * derived from HL7 CGM IG 1.0.0 `cgm-device`). At most 1 `Device` entry is permitted in `Shc2CgmAgpBundle`.
 */
export interface Shc2CgmAgpDevice {
  /** Always `"Device"`. */
  resourceType: "Device";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2CgmMeta;
  /**
   * Required device identifier (`1..1` item per HL7 CGM IG `cgm-device`).
   * @minItems 1
   * @maxItems 1
   */
  identifier: Shc2CgmIdentifier[];
  /**
   * Optional UDI carrier (`0..1` item).
   * @minItems 1
   * @maxItems 1
   */
  udiCarrier?: Shc2CgmUdiCarrier[];
  /**
   * Optional device manufacturer (`1..=64` UTF-8 bytes, no ASCII control characters).
   * @maxLength 64
   * @example "Abbott Diabetes Care"
   */
  manufacturer?: string;
  /**
   * Optional sensor or transmitter serial number (`1..=64` UTF-8 bytes, no ASCII control characters).
   * @maxLength 64
   * @example "0G24Y2AUU"
   */
  serialNumber?: string;
  /**
   * Required user-facing device name (`1..1` item with `type: "user-friendly-name"`).
   * @minItems 1
   * @maxItems 1
   */
  deviceName: Shc2CgmDeviceName[];
  /**
   * Optional device model number (`1..=64` UTF-8 bytes, no ASCII control characters).
   * @maxLength 64
   * @example "Libre 3"
   */
  modelNumber?: string;
}

/* ── Closed FHIR R4 Observation resources ── */

/**
 * Closed raw interstitial glucose reading `Observation` (`LOINC#99504-3`,
 * `https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-sensor-reading`).
 * Between `1` and `16,384` readings are required in `Shc2CgmAgpBundle`.
 */
export interface Shc2CgmAgpSensorReading {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only; `meta.tag` forbidden on raw readings). */
  meta?: Shc2CgmMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Laboratory observation category (`1..1` item).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2CgmLabCategoryConcept[];
  /** Fixed LOINC code `http://loinc.org|99504-3` ("Glucose [Mass/volume] in Interstitial fluid"). */
  code: {
    /**
     * Single LOINC coding (`1..1`).
     * @minItems 1
     * @maxItems 1
     */
    coding: Array<{
      /** Always `"http://loinc.org"`. */
      system: "http://loinc.org";
      /** Always `"99504-3"`. @code http://loinc.org|99504-3 */
      code: "99504-3";
      /** Optional display label (`1..=256` UTF-8 bytes). @maxLength 256 */
      display?: string;
    }>;
  };
  /** Reference to the single `Patient` entry in the Bundle. */
  subject: Shc2CgmReference;
  /** Optional reference to the single `Device` entry in the Bundle. */
  device?: Shc2CgmReference;
  /**
   * Exact observation timestamp with explicit seconds and UTC offset (`YYYY-MM-DDTHH:MM:SS(Z|±HH:MM)`).
   */
  effectiveDateTime: FhirDateTime;
  /** Exact integer glucose concentration in `mg/dL` (`20..=600`). */
  valueQuantity: Shc2CgmReadingQuantity;
}

/**
 * Closed derived CGM summary panel `Observation` (`LOINC#107931-8`,
 * `https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-summary`).
 * Optional on input; always synthesized on decode with `codec-derived` tag.
 */
export interface Shc2CgmAgpSummary {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed derived metadata (`profile` and optional `codec-derived` `tag`). */
  meta?: Shc2CgmDerivedMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Laboratory observation category (`1..1` item).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2CgmLabCategoryConcept[];
  /** Fixed LOINC code `http://loinc.org|107931-8`. */
  code: {
    /**
     * Single LOINC coding (`1..1`).
     * @minItems 1
     * @maxItems 1
     */
    coding: Array<{
      /** Always `"http://loinc.org"`. */
      system: "http://loinc.org";
      /** Always `"107931-8"`. @code http://loinc.org|107931-8 */
      code: "107931-8";
      /** Optional display label (`1..=256` UTF-8 bytes). @maxLength 256 */
      display?: string;
    }>;
  };
  /** Reference to the single `Patient` entry in the Bundle. */
  subject: Shc2CgmReference;
  /** Reporting period spanning first to last reading timestamp. */
  effectivePeriod: Shc2CgmPeriod;
  /**
   * Exactly 6 references resolving to the 6 distinct member AGP summary Observations.
   * @minItems 6
   * @maxItems 6
   */
  hasMember: Shc2CgmReference[];
}

/**
 * Closed derived Mean Glucose `Observation` (`LOINC#97507-8`,
 * `https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-mean-glucose`).
 */
export interface Shc2CgmAgpMeanGlucose {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed derived metadata (`profile` and optional `codec-derived` `tag`). */
  meta?: Shc2CgmDerivedMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Laboratory observation category (`1..1` item).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2CgmLabCategoryConcept[];
  /** Fixed LOINC code `http://loinc.org|97507-8`. */
  code: {
    /**
     * Single LOINC coding (`1..1`).
     * @minItems 1
     * @maxItems 1
     */
    coding: Array<{
      /** Always `"http://loinc.org"`. */
      system: "http://loinc.org";
      /** Always `"97507-8"`. @code http://loinc.org|97507-8 */
      code: "97507-8";
      /** Optional display label (`1..=256` UTF-8 bytes). @maxLength 256 */
      display?: string;
    }>;
  };
  /** Reference to the single `Patient` entry in the Bundle. */
  subject: Shc2CgmReference;
  /** Reporting period spanning first to last reading timestamp. */
  effectivePeriod: Shc2CgmPeriod;
  /** Mean glucose in `mg/dL` (1 decimal, half-up integer rounding). */
  valueQuantity: Shc2CgmMassQuantity;
}

/**
 * Closed ADA/ATTD Time-in-Range component inside `Shc2CgmAgpTimesInRanges.component[]`.
 */
export interface Shc2CgmAgpTimesInRangesComponent {
  /** One of the 5 standard LOINC Time-in-Range band codes. */
  code: Shc2CgmTirCodeableConcept;
  /** Band percentage in `%` (1 decimal, half-up integer rounding). */
  valueQuantity: Shc2CgmPercentQuantity;
}

/**
 * Closed derived Times in Ranges `Observation` (`LOINC#106793-3`,
 * `https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-times-in-ranges`).
 */
export interface Shc2CgmAgpTimesInRanges {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed derived metadata (`profile` and optional `codec-derived` `tag`). */
  meta?: Shc2CgmDerivedMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Laboratory observation category (`1..1` item).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2CgmLabCategoryConcept[];
  /** Fixed LOINC code `http://loinc.org|106793-3`. */
  code: {
    /**
     * Single LOINC coding (`1..1`).
     * @minItems 1
     * @maxItems 1
     */
    coding: Array<{
      /** Always `"http://loinc.org"`. */
      system: "http://loinc.org";
      /** Always `"106793-3"`. @code http://loinc.org|106793-3 */
      code: "106793-3";
      /** Optional display label (`1..=256` UTF-8 bytes). @maxLength 256 */
      display?: string;
    }>;
  };
  /** Reference to the single `Patient` entry in the Bundle. */
  subject: Shc2CgmReference;
  /** Reporting period spanning first to last reading timestamp. */
  effectivePeriod: Shc2CgmPeriod;
  /**
   * All 5 standard ADA/ATTD TIR components (very low, low, target, high, very high).
   * @minItems 5
   * @maxItems 5
   */
  component: Shc2CgmAgpTimesInRangesComponent[];
}

/**
 * Closed derived Glucose Management Indicator (GMI) `Observation` (`LOINC#97506-0`,
 * `https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-gmi`).
 */
export interface Shc2CgmAgpGmi {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed derived metadata (`profile` and optional `codec-derived` `tag`). */
  meta?: Shc2CgmDerivedMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Laboratory observation category (`1..1` item).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2CgmLabCategoryConcept[];
  /** Fixed LOINC code `http://loinc.org|97506-0`. */
  code: {
    /**
     * Single LOINC coding (`1..1`).
     * @minItems 1
     * @maxItems 1
     */
    coding: Array<{
      /** Always `"http://loinc.org"`. */
      system: "http://loinc.org";
      /** Always `"97506-0"`. @code http://loinc.org|97506-0 */
      code: "97506-0";
      /** Optional display label (`1..=256` UTF-8 bytes). @maxLength 256 */
      display?: string;
    }>;
  };
  /** Reference to the single `Patient` entry in the Bundle. */
  subject: Shc2CgmReference;
  /** Reporting period spanning first to last reading timestamp. */
  effectivePeriod: Shc2CgmPeriod;
  /** Bergenstal GMI percentage in `%`. */
  valueQuantity: Shc2CgmPercentQuantity;
}

/**
 * Closed derived Coefficient of Variation (CV) `Observation` (`LOINC#104638-2`,
 * `https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-cv`).
 */
export interface Shc2CgmAgpCv {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed derived metadata (`profile` and optional `codec-derived` `tag`). */
  meta?: Shc2CgmDerivedMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Laboratory observation category (`1..1` item).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2CgmLabCategoryConcept[];
  /** Fixed LOINC code `http://loinc.org|104638-2`. */
  code: {
    /**
     * Single LOINC coding (`1..1`).
     * @minItems 1
     * @maxItems 1
     */
    coding: Array<{
      /** Always `"http://loinc.org"`. */
      system: "http://loinc.org";
      /** Always `"104638-2"`. @code http://loinc.org|104638-2 */
      code: "104638-2";
      /** Optional display label (`1..=256` UTF-8 bytes). @maxLength 256 */
      display?: string;
    }>;
  };
  /** Reference to the single `Patient` entry in the Bundle. */
  subject: Shc2CgmReference;
  /** Reporting period spanning first to last reading timestamp. */
  effectivePeriod: Shc2CgmPeriod;
  /** Coefficient of variation in `%`. */
  valueQuantity: Shc2CgmPercentQuantity;
}

/**
 * Closed derived Days of Wear `Observation` (`LOINC#104636-6`,
 * `https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-days-of-wear`).
 */
export interface Shc2CgmAgpDaysOfWear {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed derived metadata (`profile` and optional `codec-derived` `tag`). */
  meta?: Shc2CgmDerivedMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Laboratory observation category (`1..1` item).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2CgmLabCategoryConcept[];
  /** Fixed LOINC code `http://loinc.org|104636-6`. */
  code: {
    /**
     * Single LOINC coding (`1..1`).
     * @minItems 1
     * @maxItems 1
     */
    coding: Array<{
      /** Always `"http://loinc.org"`. */
      system: "http://loinc.org";
      /** Always `"104636-6"`. @code http://loinc.org|104636-6 */
      code: "104636-6";
      /** Optional display label (`1..=256` UTF-8 bytes). @maxLength 256 */
      display?: string;
    }>;
  };
  /** Reference to the single `Patient` entry in the Bundle. */
  subject: Shc2CgmReference;
  /** Reporting period spanning first to last reading timestamp. */
  effectivePeriod: Shc2CgmPeriod;
  /** Distinct local calendar days with >= 1 reading (UCUM `d`). */
  valueQuantity: Shc2CgmDaysQuantity;
}

/**
 * Closed derived Sensor Active Percentage `Observation` (`LOINC#104637-4`,
 * `https://lab.smarthealth.cards/StructureDefinition/shc2-cgm-agp-sensor-active-percentage`).
 */
export interface Shc2CgmAgpSensorActivePercentage {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical resource ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed derived metadata (`profile` and optional `codec-derived` `tag`). */
  meta?: Shc2CgmDerivedMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Laboratory observation category (`1..1` item).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2CgmLabCategoryConcept[];
  /** Fixed LOINC code `http://loinc.org|104637-4`. */
  code: {
    /**
     * Single LOINC coding (`1..1`).
     * @minItems 1
     * @maxItems 1
     */
    coding: Array<{
      /** Always `"http://loinc.org"`. */
      system: "http://loinc.org";
      /** Always `"104637-4"`. @code http://loinc.org|104637-4 */
      code: "104637-4";
      /** Optional display label (`1..=256` UTF-8 bytes). @maxLength 256 */
      display?: string;
    }>;
  };
  /** Reference to the single `Patient` entry in the Bundle. */
  subject: Shc2CgmReference;
  /** Reporting period spanning first to last reading timestamp. */
  effectivePeriod: Shc2CgmPeriod;
  /** Sensor active percentage in `%` (`0.0..=100.0`). */
  valueQuantity: Shc2CgmPercentQuantity;
}

/* ── Closed FHIR R4 datatypes ── */

/**
 * Closed FHIR R4 `Meta` for primary resources (`Bundle`, `Patient`, `Device`, `SensorReading`):
 * allows ONLY `profile` (`1..*` canonical profile URLs, max `256` UTF-8 bytes each).
 */
export interface Shc2CgmMeta {
  /**
   * Declared profile canonical URLs (`1..*` non-empty strings, max `256` UTF-8 bytes each).
   * @minItems 1
   */
  profile: string[];
}

/**
 * Closed FHIR R4 `Coding` for `codec-derived` provenance tagging on derived AGP summaries.
 */
export interface Shc2CgmProvenanceTag {
  /** Always `"https://lab.smarthealth.cards/CodeSystem/codec-provenance"`. */
  system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
  /** Always `"codec-derived"`. */
  code: "codec-derived";
  /** Optional human-readable display string (`1..=256` UTF-8 bytes). @maxLength 256 */
  display?: string;
}

/**
 * Closed FHIR R4 `Meta` for derived AGP summary Observations (`profile` and/or `codec-derived` `tag`).
 * Cross-field rule: at least one of `profile` or `tag` MUST be present.
 */
export interface Shc2CgmDerivedMeta {
  /**
   * Optional declared profile canonical URLs (`1..*` non-empty strings, max `256` UTF-8 bytes each).
   * @minItems 1
   */
  profile?: string[];
  /**
   * Optional provenance tag (`1..1` `codec-derived` tag when present).
   * @minItems 1
   * @maxItems 1
   */
  tag?: Shc2CgmProvenanceTag[];
}

/**
 * Closed FHIR R4 `Identifier` (`Shc2CgmIdentifier`).
 */
export interface Shc2CgmIdentifier {
  /**
   * Optional identifier namespace URI (`1..=256` UTF-8 bytes, no ASCII control characters).
   * @maxLength 256
   * @example "https://abbott.example/devices"
   */
  system?: string;
  /**
   * Required identifier value (`1..=256` UTF-8 bytes, no ASCII control characters).
   * @maxLength 256
   * @example "0G24Y2AUU"
   */
  value: string;
}

/**
 * Closed FHIR R4 `HumanName` (`Patient.name[0]`).
 * Cross-field rule: MUST contain at least one of `family` or `given`.
 */
export interface Shc2CgmHumanName {
  /**
   * Patient family name (`1..=64` UTF-8 bytes, no ASCII control characters).
   * @maxLength 64
   * @example "Okafor"
   */
  family?: string;
  /**
   * Patient given names (`1..=4` non-empty strings, each `1..=64` UTF-8 bytes).
   * @minItems 1
   * @maxItems 4
   */
  given?: string[];
}

/**
 * Closed FHIR R4 `Device.udiCarrier` entry (`Device.udiCarrier[0]`).
 * Cross-field rule: MUST contain at least one of `deviceIdentifier` or `carrierHRF`.
 */
export interface Shc2CgmUdiCarrier {
  /**
   * Mandatory fixed UDI device identifier (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "00357599818015"
   */
  deviceIdentifier?: string;
  /**
   * Human-readable UDI barcode string (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "(01)00357599818015(21)0G24Y2AUU"
   */
  carrierHRF?: string;
}

/**
 * Closed FHIR R4 `Device.deviceName` entry (`Device.deviceName[0]`).
 */
export interface Shc2CgmDeviceName {
  /**
   * User-facing sensor or CGM system name (`1..=80` UTF-8 bytes, no ASCII control characters).
   * @maxLength 80
   * @example "FreeStyle Libre 3 Sensor"
   */
  name: string;
  /** Fixed HL7 CGM IG `cgm-device` deviceName type (`"user-friendly-name"`). */
  type: "user-friendly-name";
}

/**
 * Closed FHIR R4 `Reference` (`reference` only; MUST resolve within the containing `Bundle`).
 */
export interface Shc2CgmReference {
  /**
   * Bundle-internal reference matching an entry `fullUrl` or `ResourceType/id` (`1..=512` UTF-8 bytes).
   * @maxLength 512
   * @example "resource:0"
   */
  reference: string;
}

/**
 * Closed FHIR R4 `Period` (`Shc2CgmPeriod`) for derived AGP summary Observations.
 */
export interface Shc2CgmPeriod {
  /** Start of reporting period (first reading timestamp). */
  start: FhirDateTime;
  /** End of reporting period (last reading timestamp). */
  end: FhirDateTime;
}

/**
 * Closed FHIR R4 `Coding` for `observation-category#laboratory`.
 */
export interface Shc2CgmLabCategoryCoding {
  /** Always `"http://terminology.hl7.org/CodeSystem/observation-category"`. */
  system: "http://terminology.hl7.org/CodeSystem/observation-category";
  /** Always `"laboratory"`. */
  code: "laboratory";
  /** Optional display label (`1..=256` UTF-8 bytes). @maxLength 256 */
  display?: string;
}

/**
 * Closed FHIR R4 `CodeableConcept` for `Observation.category[0]` (`laboratory`).
 */
export interface Shc2CgmLabCategoryConcept {
  /**
   * Single laboratory category coding (`1..1`).
   * @minItems 1
   * @maxItems 1
   */
  coding: Shc2CgmLabCategoryCoding[];
}

/**
 * Closed FHIR R4 `Coding` for the 5 ADA/ATTD Time-in-Range LOINC components.
 */
export interface Shc2CgmTirCoding {
  /** Always `"http://loinc.org"`. */
  system: "http://loinc.org";
  /** Standard LOINC TIR band code. */
  code: Shc2CgmTirComponentCode;
  /** Optional display label (`1..=256` UTF-8 bytes). @maxLength 256 */
  display?: string;
}

/**
 * Closed FHIR R4 `CodeableConcept` for a TIR component.
 */
export interface Shc2CgmTirCodeableConcept {
  /**
   * Single LOINC TIR coding (`1..1`).
   * @minItems 1
   * @maxItems 1
   */
  coding: Shc2CgmTirCoding[];
}

/**
 * Closed exact-integer UCUM `mg/dL` `Quantity` for raw glucose sensor readings (`20..=600`).
 */
export interface Shc2CgmReadingQuantity {
  /**
   * Exact integer interstitial glucose concentration in `mg/dL`.
   * @integer
   * @minimum 20
   * @maximum 600
   * @example 102
   */
  value: number;
  /** Human-readable unit (`"mg/dl"` or `"mg/dL"`). */
  unit: Shc2CgmMassUnit;
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /** Always `"mg/dL"`. @code http://unitsofmeasure.org|mg/dL */
  code: "mg/dL";
}

/**
 * Closed UCUM `mg/dL` `Quantity` for derived Mean Glucose summary (`97507-8`).
 */
export interface Shc2CgmMassQuantity {
  /** Mean glucose in `mg/dL` (rounded to 1 decimal). @minimum 20 @maximum 600 */
  value: number;
  /** Human-readable unit (`"mg/dl"` or `"mg/dL"`). */
  unit: Shc2CgmMassUnit;
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /** Always `"mg/dL"`. @code http://unitsofmeasure.org|mg/dL */
  code: "mg/dL";
}

/**
 * Closed UCUM `%` `Quantity` for derived TIR, GMI, CV, and Sensor Active Percentage summaries.
 */
export interface Shc2CgmPercentQuantity {
  /** Percentage value (rounded to 1 decimal). @minimum 0 */
  value: number;
  /** Always `"%"`. */
  unit: "%";
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /** Always `"%"`. @code http://unitsofmeasure.org|% */
  code: "%";
}

/**
 * Closed UCUM `d` `Quantity` for derived Days of Wear summary (`104636-6`).
 */
export interface Shc2CgmDaysQuantity {
  /** Count of distinct local calendar days (`>= 1`). @integer @minimum 1 */
  value: number;
  /** Human-readable day unit (`"days"`, `"day"`, or `"d"`). */
  unit: Shc2CgmDaysUnit;
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /** Always `"d"`. @code http://unitsofmeasure.org|d */
  code: "d";
}

/* ── Coded enumerations ── */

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
 * Fixed HL7 CGM IG 1.0.0 LOINC component codes for `Shc2CgmAgpTimesInRanges`.
 * @profile-fixed
 */
export type Shc2CgmTirComponentCode =
  /** Time below range, very low (< 54 mg/dL). @code http://loinc.org|104642-4 */
  | "104642-4"
  /** Time below range, low (54..69 mg/dL). @code http://loinc.org|104641-6 */
  | "104641-6"
  /** Time in target range (70..180 mg/dL). @code http://loinc.org|97510-2 */
  | "97510-2"
  /** Time above range, high (181..250 mg/dL). @code http://loinc.org|104640-8 */
  | "104640-8"
  /** Time above range, very high (> 250 mg/dL). @code http://loinc.org|104639-0 */
  | "104639-0";

/**
 * Accepted UCUM mass-per-volume display strings for `mg/dL` (`hl7.fhir.uv.cgm#1.0.0` emits `"mg/dl"`).
 * @profile-fixed
 */
export type Shc2CgmMassUnit = "mg/dl" | "mg/dL";

/**
 * Accepted UCUM day display strings for `days-of-wear` (`hl7.fhir.uv.cgm#1.0.0` emits `"days"`).
 * @profile-fixed
 */
export type Shc2CgmDaysUnit = "days" | "day" | "d";

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link payload carried alongside `bundle` in `CgmCardContents`
 * (`{"bundle": <Shc2CgmAgpBundle>, "shlink": <ShlInput>}`).
 */
export interface ShlInput {
  /**
   * Manifest URL for the SMART Health Link (`1..=512` UTF-8 bytes, no ASCII control characters).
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
   * Optional Unix epoch expiration timestamp in whole seconds (`0..=9007199254740991`).
   * @integer
   * @minimum 0
   * @maximum 9007199254740991
   * @example 1807574400
   */
  exp?: UnixEpochSeconds;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes; `"L"`, `"P"`, `"LP"` pack in 2 header bits).
   * @maxLength 16
   * @example "L"
   */
  flag?: string;
  /**
   * Optional human-readable link label (`1..=80` UTF-8 bytes).
   * @maxLength 80
   * @example "Full 14-Day CGM Trace & Provenance"
   */
  label?: string;
  /**
   * Optional SMART Health Link protocol version (only `1` is valid when present; omitted on decode).
   */
  v?: 1;
}

/* ── Shared scalar aliases ── */

/**
 * FHIR R4 logical resource ID matching `[A-Za-z0-9\-\.]{1,64}`.
 * @maxLength 64
 * @pattern ^[A-Za-z0-9\-\.]{1,64}$
 * @example "g-0"
 */
export type FhirId = string;

/**
 * FHIR R4 calendar date `YYYY-MM-DD` in `1900-01-01..=2099-12-31`.
 * @maxLength 10
 * @pattern ^[0-9]{4}-[0-9]{2}-[0-9]{2}$
 * @example "1969-09-12"
 */
export type FhirDate = string;

/**
 * FHIR R4 `instant` (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)`), `20..=64` ASCII bytes.
 * @maxLength 64
 * @example "2026-05-01T14:30:00Z"
 */
export type FhirInstant = string;

/**
 * Strict FHIR R4 `dateTime` with explicit seconds and UTC offset:
 * `YYYY-MM-DDTHH:MM:SSZ` or `YYYY-MM-DDTHH:MM:SS±HH:MM` in `1970-01-01..=2099-12-31`.
 * @maxLength 25
 * @pattern ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(Z|[+-][0-9]{2}:[0-9]{2})$
 * @example "2024-08-18T16:24:00-05:00"
 */
export type FhirDateTime = string;

/**
 * Base64url-encoded AES-256-GCM symmetric key (`1..=64` UTF-8 bytes; typically 43 unpadded
 * base64url characters representing 32 random bytes).
 * @maxLength 64
 * @example "cGd4LWNwaWMtMjAyNi1zaGwtbWwtZHNhLTY1LWtleSE"
 */
export type Base64UrlKey = string;

/**
 * Non-negative Unix epoch timestamp in whole seconds (`0..=9007199254740991`).
 * @integer
 * @minimum 0
 * @maximum 9007199254740991
 * @example 1807574400
 */
export type UnixEpochSeconds = number;

/* ── Helper, derived & host types (not part of codec input) ── */

/** Alias for `ShlInput` retained for helper readability. */
export type ShLink = ShlInput;

/**
 * Pure-integer Ambulatory Glucose Profile (AGP) summary metrics deterministically computed
 * from raw CGM readings on decode (and by the reference TypeScript helper in `test-helpers.ts`).
 *
 * **Not accepted as codec input.**
 */
export interface CgmSummaryMetrics {
  /** Decoded FHIR `dateTime` of the first reading (`YYYY-MM-DDTHH:MM:SS±HH:MM`). */
  periodStart: FhirDateTime;
  /** Decoded FHIR `dateTime` of the last reading (`YYYY-MM-DDTHH:MM:SS±HH:MM`). */
  periodEnd: FhirDateTime;
  /** Mean interstitial glucose in tenths of `mg/dL` (e.g., `1049` -> `104.9 mg/dl`). */
  meanMgDlTenths: number;
  /** Time in very low range (`g < 54 mg/dL`) in tenths of `%` (`0..=1000`). */
  veryLowPctTenths: number;
  /** Time in low range (`54 <= g < 70 mg/dL`) in tenths of `%` (`0..=1000`). */
  lowPctTenths: number;
  /** Time in target range (`70 <= g <= 180 mg/dL`) in tenths of `%` (`0..=1000`). */
  targetPctTenths: number;
  /** Time in high range (`181 <= g <= 250 mg/dL`) in tenths of `%` (`0..=1000`). */
  highPctTenths: number;
  /** Time in very high range (`g > 250 mg/dL`) in tenths of `%` (`0..=1000`). */
  veryHighPctTenths: number;
  /** Bergenstal Glucose Management Indicator (`3.31 + 0.02392 * mean`) in tenths of `%`. */
  gmiPctTenths: number;
  /** Coefficient of variation (`100 * sd / mean`) in tenths of `%`. */
  cvPctTenths: number;
  /** Count of distinct local calendar days containing at least one reading (`>= 1`). */
  daysOfWear: number;
  /** Sensor active wear percentage in tenths of `%` (`0..=1000`, capped at `100.0%`). */
  sensorActivePctTenths: number;
}
