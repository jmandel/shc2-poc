/**
 * growth-chart model: longitudinal pediatric anthropometric curves and child health passports (0–21 years).
 *
 * Normative TypeScript definition of the JSON input encoded by `growth-chart.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/growth-chart/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`http://hl7.org/fhir/us/core/StructureDefinition/pediatric-bmi-for-age`,
 *    `http://hl7.org/fhir/us/core/StructureDefinition/pediatric-weight-for-height`,
 *    `http://hl7.org/fhir/us/core/StructureDefinition/head-occipital-frontal-circumference-percentile`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset; non-canonical wire payloads rejected)
 * - Wire & precision: exact integer millimeters (`0.1 cm` height/length & head circumference), exact integer
 *   decagrams (`0.01 kg` / `10 g` weight), exact whole-month radiographic bone age, delta + zigzag varint coding
 *   across visits, `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`, `<= 2048` uncompressed bytes), max `4096` wire bytes
 * - Derived artifacts: deterministic BMI `Observation` (`LOINC#39156-5`, `kg/m2` to 1 decimal place) synthesized in
 *   pure integer arithmetic for every visit with both `heightMm` and `weightDecagrams` at age `>= 24` months (`>= 730` days),
 *   tagged `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived` with `derivedFrom` links to that
 *   visit's height and weight Observations
 * - Entry type: `GrowthChart` (without `shlink`, `shc_decode` emits a bare FHIR R4 `Bundle`; with `shlink`,
 *   it emits a card contents object `{"bundle": <Bundle>, "shlink": <ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Dates: ISO 8601 calendar dates `YYYY-MM-DD`. `patient.birthDate` MUST lie in `1900-01-01..=2099-12-31`.
 *   Each `visits[i].date` MUST be `0..=7670` days (~21 years) after `patient.birthDate`.
 * - Absence vs explicit values: Omitted optional fields mean "not recorded" and emit no corresponding FHIR
 *   element or resource. Exception: when `visits[i].heightMm` is present and `heightPosition` is omitted,
 *   the codec applies the standard WHO/CDC clinical default (`"recumbent"` for age `< 730` days / under 24 months,
 *   `"standing"` for age `>= 730` days); explicitly specifying the same default value produces the identical
 *   canonical wire bytes and FHIR output.
 * - Numeric grammar: All numeric inputs MUST be exact non-negative JSON integers with no sign, leading zeros,
 *   decimal point, or scientific notation.
 * - Ordering & uniqueness: `visits` MUST be in strictly increasing chronological order (`visits[i].date > visits[i - 1].date`).
 *   Duplicate JSON object keys are rejected.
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
 *     "family": "Patel",
 *     "given": ["Aarav"],
 *     "birthDate": "2024-03-15",
 *     "sex": "male"
 *   },
 *   "visits": [
 *     { "date": "2024-03-15", "heightMm": 502, "weightDecagrams": 342, "headCircumferenceMm": 345 },
 *     { "date": "2024-05-15", "heightMm": 584, "weightDecagrams": 556, "headCircumferenceMm": 391 }
 *   ]
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model for a `growth-chart` card: a strictly chronological longitudinal pediatric
 * anthropometric curve (`1..=128` visits from birth through age 21) with patient demographics,
 * optional pediatrician/clinic attribution, and optional embedded SMART Health Link.
 *
 * Maps to a FHIR R4 `Bundle` (`type: "collection"`) containing `Patient` (`resource:0`), optional
 * `Practitioner` / `Organization`, optional gestational-age and mid-parental-height `Observation`s,
 * US Core Pediatric vital-sign `Observation`s per visit, and `codec-derived` BMI `Observation`s
 * (`LOINC#39156-5`) for visits at age `>= 24` months (`>= 730` days) with both height and weight.
 */
export interface GrowthChart {
  /**
   * Required patient demographics and perinatal/genetic reference parameters (`Patient` at `resource:0`,
   * plus optional gestational-age and mid-parental-height `Observation` resources).
   * `birthDate` and `sex` are required for WHO/CDC sex- and age-specific anthropometric curves.
   */
  patient: GrowthPatient;
  /**
   * Optional primary pediatrician and/or clinic attribution.
   * Emits a `Practitioner` (when `name` is set) and/or `Organization` (when `clinicName` is set),
   * referenced by `Observation.performer` on direct per-visit measurements.
   * Omitted: no `Practitioner` or `Organization` resource is emitted.
   * Cross-field rule: if provided, MUST NOT be empty (at least one of `name` or `clinicName` MUST be set).
   */
  provider?: GrowthProvider;
  /**
   * Chronological well-child and specialty anthropometric visits (`1..=128` entries).
   * Cross-field rules:
   * - Visit dates MUST be strictly increasing (`visits[i].date > visits[i - 1].date`).
   * - Every `visits[i].date` MUST lie within `0..=7670` days after `patient.birthDate`.
   * - Every visit MUST record at least one measurement (`heightMm`, `weightDecagrams`,
   *   `headCircumferenceMm`, or `boneAgeMonths`).
   * @minItems 1
   * @maxItems 128
   */
  visits: GrowthVisit[];
  /**
   * Optional embedded SMART Health Link pointing to a fuller pediatric chart, NICU discharge
   * summary, or signed clinical record.
   * Omitted: `shc_decode` emits a bare FHIR R4 `Bundle`.
   * Present: `shc_decode` emits a card contents object `{"bundle": <Bundle>, "shlink": <ShLink>}`.
   */
  shlink?: ShLink;
}

/* ── Patient & header metadata ── */

/**
 * Pediatric patient identity and growth-reference metadata.
 * Always emits `Patient` at `resource:0` (`id: "0"`); optionally emits `gestational-age`
 * and `mid-parental-height` `Observation` resources.
 */
export interface GrowthPatient {
  /**
   * Patient family name (`Patient.name[0].family`), `1..=64` UTF-8 bytes, no ASCII control characters.
   * Omitted: `family` is not emitted.
   * @maxLength 64
   * @example "Patel"
   */
  family?: string;
  /**
   * Patient given name(s) (`Patient.name[0].given`), `1..=4` non-empty strings of `1..=64` UTF-8 bytes each,
   * no ASCII control characters.
   * Omitted: `given` is not emitted. Empty array is rejected.
   * @minItems 1
   * @maxItems 4
   */
  given?: string[];
  /**
   * Patient calendar date of birth (`Patient.birthDate`) in `1900-01-01..=2099-12-31`.
   * Anchors every visit's age-in-days delta encoding (`visits[i].date - birthDate`) and the
   * 24-month (`730` days) standing-height and derived-BMI threshold.
   */
  birthDate: IsoDate;
  /**
   * Administrative gender / sex mapped directly to FHIR `Patient.gender`
   * (`"male"` | `"female"` | `"other"` | `"unknown"`). Used for WHO/CDC sex-specific growth
   * percentiles when `"male"` or `"female"`.
   */
  sex: AdministrativeGender;
  /**
   * Completed gestational age at birth in whole weeks (`22..=44`), used for preterm corrected-age
   * plotting (e.g., Fenton / WHO corrected age under 24 months).
   * When present, emits an `Observation` (`id: "gestational-age"`, `LOINC#76516-4` & `LOINC#18185-9`,
   * `effectiveDateTime = patient.birthDate`): in `wk` when `gestationalAgeDays` is omitted, or in
   * total `d` (`gestationalAgeWeeks * 7 + gestationalAgeDays`) when `gestationalAgeDays` is present.
   * Omitted: not recorded; no gestational-age `Observation` is emitted.
   * @minimum 22
   * @maximum 44
   * @example 31
   * @example 39
   */
  gestationalAgeWeeks?: number;
  /**
   * Additional completed days beyond `gestationalAgeWeeks` (`0..=6`, e.g., `31` weeks + `4` days = `221` days).
   * Cross-field rule: ONLY permitted when `gestationalAgeWeeks` is also present.
   * Omitted: gestational age is emitted in completed weeks (`wk`).
   * @minimum 0
   * @maximum 6
   * @example 4
   */
  gestationalAgeDays?: number;
  /**
   * Genetic mid-parental target adult height in exact integer millimeters (`1200..=2100` mm = `120.0..=210.0 cm`).
   * Maps to an `Observation` (`id: "mid-parental-height"`, `category = exam`, `valueQuantity` in `cm`
   * formatted to 1 decimal place).
   * Omitted: not recorded; no mid-parental-height `Observation` is emitted.
   * @minimum 1200
   * @maximum 2100
   * @example 1745
   */
  midParentalHeightMm?: number;
}

/**
 * Primary pediatrician and/or clinic attribution.
 * At least one of `name` or `clinicName` MUST be provided when `provider` is present.
 */
export interface GrowthProvider {
  /**
   * Pediatrician or clinician display name (`Practitioner.name[0].text`), `1..=80` UTF-8 bytes,
   * no ASCII control characters.
   * Omitted: no `Practitioner` resource is emitted.
   * @maxLength 80
   * @example "Dr. Elena Morales, MD"
   */
  name?: string;
  /**
   * Clinic or practice name (`Organization.name`), `1..=80` UTF-8 bytes, no ASCII control characters.
   * Omitted: no `Organization` resource is emitted.
   * @maxLength 80
   * @example "Harborview Pediatrics"
   */
  clinicName?: string;
}

/* ── Clinical payload structures ── */

/**
 * One chronological pediatric clinic visit or measurement date.
 * Emits one direct FHIR R4 `Observation` per recorded anthropometric measurement (plus one
 * `codec-derived` BMI `Observation` when both `heightMm` and `weightDecagrams` are recorded at
 * age `>= 730` days).
 *
 * Cross-field rules:
 * - At least one of `heightMm`, `weightDecagrams`, `headCircumferenceMm`, or `boneAgeMonths` MUST be present.
 * - `heightPosition` is ONLY permitted when `heightMm` is present.
 */
export interface GrowthVisit {
  /**
   * Visit or measurement calendar date (`YYYY-MM-DD`, mapped to `Observation.effectiveDateTime`).
   * Cross-field rules:
   * - MUST be `>= patient.birthDate` and `<= patient.birthDate + 7670 days` (~21 years).
   * - MUST be strictly later than the previous visit's `date`.
   */
  date: IsoDate;
  /**
   * Body height or recumbent length in exact integer millimeters (`0.1 cm` precision; e.g., `502` = `50.2 cm`,
   * `1145` = `114.5 cm`).
   * Maps to `Observation` (`id: "v-<i>-height"`, `category = vital-signs`, `valueQuantity` in `cm` to
   * 1 decimal place, `LOINC#8306-3` when recumbent or `LOINC#8302-2` when standing).
   * Omitted: not recorded at this visit.
   * @minimum 200
   * @maximum 2300
   * @example 502
   * @example 1145
   */
  heightMm?: number;
  /**
   * Measurement posture for `heightMm`: `"recumbent"` (`LOINC#8306-3`) or `"standing"` (`LOINC#8302-2`).
   * Cross-field rule: ONLY permitted when `heightMm` is present.
   * Omitted: defaults on encode/decode to `"recumbent"` when age `< 730` days (`< 24` months) and
   * `"standing"` when age `>= 730` days (`>= 24` months). Explicitly passing the default posture
   * encodes to the exact same canonical bytes as omitting it.
   */
  heightPosition?: HeightPosition;
  /**
   * Body weight in exact integer decagrams (`10 g` / `0.01 kg` steps; e.g., `342` = `3.42 kg`,
   * `2150` = `21.50 kg`).
   * Maps to `Observation` (`id: "v-<i>-weight"`, `category = vital-signs`, `LOINC#29463-7`,
   * `valueQuantity` in `kg` formatted to 2 decimal places).
   * Omitted: not recorded at this visit.
   * @minimum 30
   * @maximum 25000
   * @example 342
   * @example 2150
   */
  weightDecagrams?: number;
  /**
   * Head occipital-frontal circumference (OFC) in exact integer millimeters (`0.1 cm` precision;
   * e.g., `345` = `34.5 cm`).
   * Maps to `Observation` (`id: "v-<i>-head-circ"`, `category = vital-signs`, `LOINC#9843-4`,
   * `valueQuantity` in `cm` formatted to 1 decimal place).
   * Omitted: not recorded at this visit.
   * @minimum 200
   * @maximum 700
   * @example 345
   */
  headCircumferenceMm?: number;
  /**
   * Greulich-Pyle radiographic skeletal bone age in whole months (`0..=240`).
   * Maps to `Observation` (`id: "v-<i>-bone-age"`, `category = imaging`, `LOINC#85151-9`,
   * `valueQuantity` in `mo`).
   * Omitted: not recorded at this visit.
   * @minimum 0
   * @maximum 240
   * @example 84
   */
  boneAgeMonths?: number;
  /**
   * Optional brief clinical note for this visit (`1..=160` UTF-8 bytes, no ASCII control characters).
   * Attached as `Observation.note[0].text` on the first direct `Observation` emitted for this visit.
   * Omitted: not recorded.
   * @maxLength 160
   * @example "Started recombinant GH evaluation; velocity 3.8 cm/yr"
   */
  note?: string;
}

/* ── Coded concepts, enumerations & escapes ── */

/**
 * FHIR R4 `required` administrative gender (`http://hl7.org/fhir/administrative-gender`),
 * mapped directly to `Patient.gender` (used for WHO/CDC sex-specific pediatric growth curves
 * when `"male"` or `"female"`).
 */
export type AdministrativeGender =
  /** Male (`Patient.gender = "male"`). @code http://hl7.org/fhir/administrative-gender|male */
  | "male"
  /** Female (`Patient.gender = "female"`). @code http://hl7.org/fhir/administrative-gender|female */
  | "female"
  /** Other (`Patient.gender = "other"`). @code http://hl7.org/fhir/administrative-gender|other */
  | "other"
  /** Unknown (`Patient.gender = "unknown"`). @code http://hl7.org/fhir/administrative-gender|unknown */
  | "unknown";

/**
 * Deprecated alias for {@link AdministrativeGender}.
 * @deprecated Use {@link AdministrativeGender}.
 */
export type PatientSex = AdministrativeGender;

/**
 * Anthropometric height/length measurement posture, mapped to LOINC (`http://loinc.org`).
 */
export type HeightPosition =
  /** Recumbent / lying body length (`Body height --lying`; default under 24 months / `< 730` days). @code http://loinc.org|8306-3 */
  | "recumbent"
  /** Standing stature (`Body height`; default at or above 24 months / `>= 730` days). @code http://loinc.org|8302-2 */
  | "standing";

/* ── Embedded SMART Health Link ── */

/**
 * Optional embedded SMART Health Link (`shlink`) referencing an expanded remote pediatric chart,
 * NICU discharge summary, or signed clinical document.
 *
 * Text fields (`url` suffix after `"https://"`, custom `flag`, `label`) are compressed through
 * `shc2-codec-kit::strpool`; the 32-byte raw AES key stays unpooled in the structured stream.
 */
export interface ShLink {
  /**
   * Manifest or direct JWE endpoint URL (`1..=512` UTF-8 bytes, no ASCII control characters).
   * Leading `"https://"` is elided with a 1-bit flag on the wire (a bare `"https://"` with no
   * suffix is rejected).
   * @maxLength 512
   * @example "https://lab.smarthealth.cards/demo-shl/nicu-summary.jwe"
   */
  url: string;
  /**
   * 32-byte symmetric decryption key encoded as exactly 43 unpadded canonical base64url characters
   * (bottom 2 padding bits of the 43rd character MUST be `0`).
   * @example "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
   */
  key: Base64UrlKey;
  /**
   * Optional link expiration timestamp in integer UNIX epoch seconds (`0..=9007199254740991`).
   * Omitted: no expiration encoded.
   * @minimum 0
   * @maximum 9007199254740991
   * @example 1893456000
   */
  exp?: UnixEpochSeconds;
  /**
   * Optional SMART Health Link capability flags (`1..=16` UTF-8 bytes, no ASCII control characters;
   * `"L"`, `"P"`, and `"LP"` pack into 2 bits, any other value goes into the string pool).
   * Omitted: not recorded.
   * @maxLength 16
   * @example "L"
   * @example "LP"
   */
  flag?: string;
  /**
   * Optional human-readable label for the linked record (`1..=128` UTF-8 bytes, no ASCII control characters).
   * Omitted: not recorded.
   * @maxLength 128
   * @example "NICU discharge summary and neonatology notes"
   */
  label?: string;
}

/* ── Shared scalar, date & code aliases ── */

/**
 * Exact Gregorian calendar date formatted as `YYYY-MM-DD`.
 * `patient.birthDate` is bounded to `1900-01-01..=2099-12-31`; visit dates may extend up to
 * `7670` days beyond `patient.birthDate` (through `2120-12-31`).
 * @example "2024-03-15"
 */
export type IsoDate = string;

/**
 * Exact 43-character canonical unpadded base64url encoding of 32 raw key bytes (RFC 4648 §5).
 * @example "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
 */
export type Base64UrlKey = string;

/**
 * Non-negative integer UNIX epoch timestamp in whole seconds (`0..=2^53 - 1`).
 * @minimum 0
 * @maximum 9007199254740991
 * @example 1893456000
 */
export type UnixEpochSeconds = number;

/* ── Helper, derived & host types (not part of codec input) ── */

/**
 * Decoded output of `growth-chart.wasm` `shc_decode` when `shlink` is present in the card.
 * Not accepted as codec input — when `shlink` is omitted, `shc_decode` returns a bare FHIR R4 `Bundle`.
 */
export interface GrowthChartDecodedEnvelope {
  /** Decoded FHIR R4 `Bundle` (`type: "collection"`) using strict `resource:N` references. */
  bundle: Record<string, unknown>;
  /** Decoded embedded SMART Health Link (`shlink`). */
  shlink: ShLink;
}

/**
 * Pure-integer derived BMI result synthesized on decode for every visit with both `heightMm`
 * and `weightDecagrams` at age `>= 730` days (`>= 24` months).
 * Not accepted as codec input — emitted automatically as a `codec-derived` `Observation` (`LOINC#39156-5`).
 */
export interface DerivedBmiMetric {
  /** Zero-based index into `GrowthChart.visits`. */
  visitIndex: number;
  /** Visit age in exact calendar days since `patient.birthDate` (`>= 730`). */
  ageDays: number;
  /** Exact BMI in tenths of `kg/m2`, computed via `(weightDecagrams * 100_000 + floor(heightMm^2 / 2)) / heightMm^2`. */
  bmiTenths: number;
}
