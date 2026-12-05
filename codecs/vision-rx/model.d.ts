/**
 * vision-rx model: eyeglasses and contact lens optical prescription with optional pupillary distance.
 *
 * Normative TypeScript definition of the JSON input encoded by `vision-rx.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/vision-rx/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"` (`VisionPrescription` + optional
 *   `Practitioner` and pupillary distance `Observation` `LOINC#79886-8`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset; non-canonical wire payloads rejected)
 * - Wire & precision: MSB-first fixed-point bitstream (`0.25` D optical powers, `1°` axis, `0.01` mm base
 *   curve, `0.1` mm diameter, `0.5` mm pupillary distance), adjacent lens string deduplication,
 *   `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`, `<= 2048` uncompressed bytes), max `4096` wire bytes
 * - Derived artifacts: none (emits only direct structured prescription and pupillary distance resources;
 *   no `codec-derived` tags)
 * - Entry type: `VisionRx` (`shc_decode` emits a bare FHIR R4 `Bundle`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Dates: `dateWritten`, `expires`, and `patient.birthDate` are ISO calendar dates `YYYY-MM-DD`
 *   in `1900-01-01..=2155-12-31` (`17`-bit day offset `0..=93501` since `1900-01-01`). `expires`
 *   MUST be strictly `1..=4095` days after `dateWritten`.
 * - Absence vs explicit values: Omitted optional fields mean "not recorded" and emit no corresponding
 *   FHIR element or resource. An empty `patient` object `{}` is valid (`Patient` emits only
 *   `{"resourceType":"Patient","id":"0"}`). On decode, `VisionPrescription.status` is always `"active"`
 *   and `VisionPrescription.created` mirrors `dateWritten`.
 * - Numeric precision & grammar: Every decimal field MUST be an exact multiple of its optical step
 *   (`0.25` D for `sphere`/`cylinder`/`add`/`power`/`prism[].amount`; `0.01` mm for `backCurve`;
 *   `0.1` mm for `diameter`; `0.5` mm for `pdMm`/`pdRightMm`/`pdLeftMm`; integer `1` for `axis` and
 *   `duration.value`). Scientific notation (`e`/`E`) and leading zeros (`01`) are rejected; decoded FHIR
 *   decimals strip trailing fractional zeros canonically (e.g., `-2`, `-1.5`, `-1.25`).
 * - Ordering: `lensSpecifications` and `prism` preserve exact input order on encode and decode.
 *   Duplicate object keys are rejected.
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
 *   "patient": { "family": "Chen", "given": ["Maya"], "birthDate": "1994-06-18" },
 *   "prescriber": { "family": "Patel", "given": ["Sonia"], "qualification": "OD" },
 *   "dateWritten": "2026-04-10",
 *   "pdMm": 63,
 *   "lensSpecifications": [
 *     { "product": "lens", "eye": "right", "sphere": -2.25 },
 *     { "product": "lens", "eye": "left", "sphere": -2.5 }
 *   ]
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model for a `vision-rx` card: an eyeglasses and/or contact lens optical
 * prescription with patient identity, optional prescriber, validity window, optional
 * pupillary distance, and 1–4 lens specifications.
 *
 * Maps to a FHIR R4 `Bundle` (`type: "collection"`) containing `Patient` (`resource:0`),
 * optional `Practitioner` (`resource:1`), `VisionPrescription` (`status: "active"`), and
 * an optional pupillary distance `Observation` (`LOINC#79886-8`) when any PD field is present.
 */
export interface VisionRx {
  /**
   * Patient identity mapped to FHIR R4 `Patient` at `resource:0`.
   * Required object; an empty object `{}` is valid and emits `{"resourceType":"Patient","id":"0"}`.
   */
  patient: VisionPatient;
  /**
   * Optional prescribing optometrist or ophthalmologist (`Practitioner` at `resource:1`,
   * referenced by `VisionPrescription.prescriber`).
   * Omitted: no `Practitioner` emitted.
   * Cross-field rule: if provided, MUST NOT be empty (at least one of `family`, `given`,
   * `qualification`, or `npi` MUST be present).
   */
  prescriber?: VisionPrescriber;
  /**
   * Date the prescription was written (`VisionPrescription.dateWritten`, `VisionPrescription.created`,
   * and pupillary distance `Observation.effectiveDateTime`) as `YYYY-MM-DD` in `1900-01-01..=2155-12-31`.
   */
  dateWritten: VisionDate;
  /**
   * Optional prescription expiration date (`YYYY-MM-DD`), emitted as FHIR extension
   * `https://lab.smarthealth.cards/StructureDefinition/vision-rx-expires` (`valueDate`) on
   * `VisionPrescription`.
   * Cross-field rule: MUST be strictly `1..=4095` days after `dateWritten` and `<= 2155-12-31`.
   * Omitted: no expiration extension emitted.
   */
  expires?: VisionDate;
  /**
   * Optional binocular pupillary distance in millimeters (`45.0..=80.0` mm, exact `0.5` mm steps).
   * Maps to `Observation.valueQuantity` (`LOINC#79886-8`, UCUM `mm`). Omitted: not recorded.
   * @code http://loinc.org|79886-8
   * @minimum 45
   * @maximum 80
   * @example 63
   * @example 63.5
   */
  pdMm?: number;
  /**
   * Optional right (OD) monocular pupillary distance in millimeters (`20.0..=45.0` mm, exact `0.5` mm steps).
   * Maps to `Observation.component` (*Right monocular pupillary distance*, UCUM `mm`) on `LOINC#79886-8`.
   * Omitted: not recorded.
   * @minimum 20
   * @maximum 45
   * @example 31.5
   */
  pdRightMm?: number;
  /**
   * Optional left (OS) monocular pupillary distance in millimeters (`20.0..=45.0` mm, exact `0.5` mm steps).
   * Maps to `Observation.component` (*Left monocular pupillary distance*, UCUM `mm`) on `LOINC#79886-8`.
   * Omitted: not recorded.
   * @minimum 20
   * @maximum 45
   * @example 32
   */
  pdLeftMm?: number;
  /**
   * Optical lens specifications (`1..=4` entries; e.g., right/left eyeglasses and/or right/left contacts).
   * Emitted in exact input order into `VisionPrescription.lensSpecification[]`.
   * @minItems 1
   * @maxItems 4
   */
  lensSpecifications: LensSpec[];
}

/* ── Patient & header metadata ── */

/**
 * Patient identity mapped to FHIR R4 `Patient` at `resource:0`.
 * All fields are optional; `{}` is accepted.
 */
export interface VisionPatient {
  /**
   * Patient family (last) name (`Patient.name[0].family`), `1..=64` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`). Omitted: not recorded.
   * @maxLength 64
   * @example "Chen"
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
   * Patient date of birth (`Patient.birthDate`) as `YYYY-MM-DD` in `1900-01-01..=2155-12-31`.
   * Omitted: not recorded.
   */
  birthDate?: VisionDate;
}

/**
 * Prescribing eye-care clinician mapped to FHIR R4 `Practitioner` at `resource:1`.
 * When `VisionRx.prescriber` is present, at least one field MUST be supplied.
 */
export interface VisionPrescriber {
  /**
   * Prescriber family (last) name (`Practitioner.name[0].family`), `1..=64` UTF-8 bytes,
   * no ASCII control characters (`< 0x20` or `0x7F`). Omitted: not recorded.
   * @maxLength 64
   * @example "Patel"
   */
  family?: string;
  /**
   * Prescriber given (first/middle) names (`Practitioner.name[0].given`), `1..=4` non-empty strings,
   * each `1..=64` UTF-8 bytes with no ASCII control characters (`< 0x20` or `0x7F`).
   * Omitted: not recorded (empty array `[]` is rejected).
   * @minItems 1
   * @maxItems 4
   */
  given?: string[];
  /**
   * Clinical credential or license suffix (`Practitioner.qualification[0].code.text`),
   * `1..=32` UTF-8 bytes, no ASCII control characters (`"OD"` and `"MD"` pack into 2 bits
   * without using the string pool). Omitted: not recorded.
   * @maxLength 32
   * @example "OD"
   * @example "MD"
   */
  qualification?: string;
  /**
   * 10-digit US National Provider Identifier (`Practitioner.identifier[0]` with
   * `system: "http://hl7.org/fhir/sid/us-npi"`). Omitted: not recorded.
   * @code http://hl7.org/fhir/sid/us-npi
   */
  npi?: NpiNumber;
}

/* ── Clinical payload structures ── */

/**
 * Optical parameters for one eye and lens product (`VisionPrescription.lensSpecification[]`).
 */
export interface LensSpec {
  /** Prescribed vision product type (`lensSpecification.product`). */
  product: LensProduct;
  /** Target eye (`lensSpecification.eye`: `"right"` = OD, `"left"` = OS). */
  eye: EyeSide;
  /**
   * Spherical refractive power in diopters (`lensSpecification.sphere`), exact `0.25` D steps
   * in `-25.00..=+25.00` D. Omitted: not specified.
   * @minimum -25
   * @maximum 25
   * @example -2.25
   */
  sphere?: number;
  /**
   * Cylindrical astigmatism correction power in diopters (`lensSpecification.cylinder`),
   * exact `0.25` D steps in `-12.00..=+12.00` D. Omitted: not specified.
   * @minimum -12
   * @maximum 12
   * @example -0.75
   */
  cylinder?: number;
  /**
   * Astigmatism cylinder axis in whole integer degrees (`lensSpecification.axis`, `1..=180`).
   * Omitted: not specified.
   * @minimum 1
   * @maximum 180
   * @example 180
   */
  axis?: number;
  /**
   * Near-vision reading addition power in diopters (`lensSpecification.add`), exact `0.25` D steps
   * in `+0.25..=+5.00` D. Omitted: not specified.
   * @minimum 0.25
   * @maximum 5
   * @example 2.0
   */
  add?: number;
  /**
   * Prismatic correction entries (`lensSpecification.prism[]`, `1..=2` entries, e.g., horizontal
   * and vertical components; empty array `[]` is rejected). Omitted: no prism prescribed.
   * @minItems 1
   * @maxItems 2
   */
  prism?: Prism[];
  /**
   * Contact lens optical power in diopters (`lensSpecification.power`), exact `0.25` D steps
   * in `-25.00..=+25.00` D. Omitted: not specified.
   * @minimum -25
   * @maximum 25
   * @example -3.5
   */
  power?: number;
  /**
   * Contact lens base curve radius in millimeters (`lensSpecification.backCurve`), exact `0.01` mm
   * steps in `6.00..=11.00` mm. Omitted: not specified.
   * @minimum 6
   * @maximum 11
   * @example 8.6
   */
  backCurve?: number;
  /**
   * Contact lens overall diameter in millimeters (`lensSpecification.diameter`), exact `0.1` mm
   * steps in `8.0..=18.0` mm. Omitted: not specified.
   * @minimum 8
   * @maximum 18
   * @example 14.2
   */
  diameter?: number;
  /**
   * Contact lens wear / replacement schedule (`lensSpecification.duration`, UCUM `d`, `wk`, or `mo`).
   * Omitted: not specified.
   */
  duration?: LensDuration;
  /**
   * Lens tint or contact lens color (`lensSpecification.color`), `1..=32` UTF-8 bytes,
   * no ASCII control characters (deduplicated on the wire when identical to the preceding spec).
   * Omitted: not specified.
   * @maxLength 32
   * @example "Clear"
   */
  color?: string;
  /**
   * Prescribed lens or contact lens brand (`lensSpecification.brand`), `1..=64` UTF-8 bytes,
   * no ASCII control characters (deduplicated on the wire when identical to the preceding spec).
   * Omitted: not specified.
   * @maxLength 64
   * @example "Acuvue Oasys 1-Day"
   */
  brand?: string;
  /**
   * Optical coating, material, or dispensing note (`lensSpecification.note[0].text`),
   * `1..=128` UTF-8 bytes, no ASCII control characters (deduplicated on the wire when identical
   * to the preceding spec). Omitted: not specified.
   * @maxLength 128
   * @example "High-index 1.67, anti-reflective, photochromic"
   */
  note?: string;
}

/**
 * One prismatic correction component (`VisionPrescription.lensSpecification.prism[]`).
 */
export interface Prism {
  /**
   * Prism power in prism diopters (`Δ`), exact `0.25` steps in `0.25..=20.00`.
   * Maps to `lensSpecification.prism[].amount`.
   * @minimum 0.25
   * @maximum 20
   * @example 1.5
   */
  amount: number;
  /** Prism base direction (`lensSpecification.prism[].base`). */
  base: PrismBase;
}

/**
 * Contact lens wear / replacement duration (`VisionPrescription.lensSpecification.duration`),
 * emitted as a FHIR `SimpleQuantity` with `system: "http://unitsofmeasure.org"`.
 */
export interface LensDuration {
  /**
   * Positive whole-number duration count (`1..=365`).
   * @minimum 1
   * @maximum 365
   * @example 1
   * @example 2
   */
  value: number;
  /** UCUM duration unit (`d`, `wk`, or `mo`). */
  unit: DurationUnit;
}

/* ── Coded concepts, enumerations & escapes ── */

/**
 * Prescribed vision product type (`http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct`).
 */
export type LensProduct =
  /** Eyeglass / spectacle lens. @code http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct|lens */
  | "lens"
  /** Contact lens. @code http://terminology.hl7.org/CodeSystem/ex-visionprescriptionproduct|contact */
  | "contact";

/**
 * Laterality of the prescribed lens (`http://hl7.org/fhir/vision-eye-codes`).
 */
export type EyeSide =
  /** Right eye (oculus dexter, OD). @code http://hl7.org/fhir/vision-eye-codes|right */
  | "right"
  /** Left eye (oculus sinister, OS). @code http://hl7.org/fhir/vision-eye-codes|left */
  | "left";

/**
 * Prism base orientation (`http://hl7.org/fhir/vision-base-codes`).
 */
export type PrismBase =
  /** Base up (superior). @code http://hl7.org/fhir/vision-base-codes|up */
  | "up"
  /** Base down (inferior). @code http://hl7.org/fhir/vision-base-codes|down */
  | "down"
  /** Base in (nasal). @code http://hl7.org/fhir/vision-base-codes|in */
  | "in"
  /** Base out (temporal). @code http://hl7.org/fhir/vision-base-codes|out */
  | "out";

/**
 * UCUM time unit for contact lens replacement duration (`http://unitsofmeasure.org`).
 */
export type DurationUnit =
  /** Day(s). @code http://unitsofmeasure.org|d */
  | "d"
  /** Week(s). @code http://unitsofmeasure.org|wk */
  | "wk"
  /** Month(s). @code http://unitsofmeasure.org|mo */
  | "mo";

/* ── Shared scalar, date & code aliases ── */

/**
 * ISO 8601 calendar date `YYYY-MM-DD` (valid Gregorian date in `1900-01-01..=2155-12-31`,
 * encoded as a 17-bit day offset `0..=93501` from `1900-01-01`).
 * @example "2026-04-10"
 */
export type VisionDate = string;

/**
 * 10-digit US National Provider Identifier string (`0000000000`..`9999999999`, exact 10 ASCII digits;
 * encoded as a 34-bit unsigned integer and zero-padded to 10 digits on decode).
 * @code http://hl7.org/fhir/sid/us-npi
 * @example "1234567893"
 */
export type NpiNumber = string;
