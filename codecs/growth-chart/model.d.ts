/**
 * growth-chart model: closed FHIR R4 card-contents contract for longitudinal pediatric
 * anthropometric curves and child health passports (0–21 years).
 *
 * Normative TypeScript definition of the JSON card contents encoded by `shc_encode` and emitted
 * by `shc_decode` in `growth-chart.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/growth-chart/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bundle`, closed
 *   derivatives of FHIR R4 `Patient`, `Practitioner`, `Organization`, `bodyheight`,
 *   `bodyweight`, `bmi`, `headcircum`, plus gestational-age, mid-parental-height, and bone-age
 *   `Observation` profiles)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset;
 *   `shc_encode(shc_decode(wire)) === wire` bit-for-bit; non-canonical wire payloads rejected)
 * - Wire & precision: exact `0.1 cm` height/length & head circumference & mid-parental height,
 *   exact `0.01 kg` (`10 g`) weight, exact whole-week or whole-day gestational age, exact
 *   whole-month radiographic bone age, per-observation notes, delta + zigzag varint coding across
 *   visits, `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`, `<= 2048` uncompressed bytes),
 *   optional pooled SMART Health Link (`shc2-codec-kit::shlink`), max `4096` wire bytes
 * - Derived artifacts: deterministic BMI `Observation` (`LOINC#39156-5`, `kg/m2` to 1 decimal
 *   place) synthesized in pure integer arithmetic for every visit with both height and weight at
 *   age `>= 24` months (`>= 730` days), tagged
 *   `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived` with `derivedFrom`
 *   links to that visit's height and weight Observations. Optional on `shc_encode` input; when
 *   present, strictly verified against the exact pure-integer formula and `derivedFrom` targets.
 * - Entry type: `Shc2GrowthChartCardContents` (`shc_encode` accepts ONLY
 *   `{ "bundle": Shc2GrowthChartBundle, "shlink"?: ShlInput }`; `shc_decode` ALWAYS emits
 *   `{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout), [`MAPPING.md`](./MAPPING.md)
 *   (FHIR mapping), and [`profiles/`](./profiles/) (compiled closed FHIR R4 StructureDefinitions)
 *
 * Conventions
 * - Closed FHIR profiles: Every resource and complex datatype accepts ONLY the closed fields
 *   declared in `codecs/growth-chart/profiles/input/fsh/*.fsh`. Contained resources,
 *   `implicitRules`, `language`, `text` narratives, `extension`, `modifierExtension`, primitive
 *   extensions (`_*`), `entered-in-error` statuses, unknown keys, duplicate keys, and dangling
 *   references are strictly rejected.
 * - Recumbent length dual coding: Under FHIR R4 `bodyheight`, `LOINC#8302-2` (*Body height*) is
 *   required on every height `Observation`. Recumbent length MUST carry dual coding
 *   `[LOINC#8302-2, LOINC#8306-3]`; standing height carries `[LOINC#8302-2]`. Standalone
 *   `LOINC#8306-3` without `8302-2` is rejected.
 * - Dates: ISO 8601 calendar dates `YYYY-MM-DD`. `Patient.birthDate` MUST lie in
 *   `1900-01-01..=2099-12-31`. Each visit `effectiveDateTime` MUST lie within `0..=7670` days
 *   (~21 years) after `Patient.birthDate`.
 * - Numeric grammar: Exact zero-float non-negative JSON decimals (`cm` and `kg/m2` to 1 decimal
 *   place, `kg` to 2 decimal places, `wk`/`d`/`mo` exact integers; no negative signs, scientific
 *   notation, or excess non-zero precision).
 * - Text encoding: Every free-text string MUST be non-empty valid UTF-8 with no ASCII control
 *   characters (`< 0x20` or `0x7F`).
 */

/* ── Top-level card-contents envelope ── */

/**
 * Canonical CODEC-ABI v0.2 card-contents envelope accepted by `shc_encode` and emitted by
 * `shc_decode` for `growth-chart`.
 *
 * Strictly requires `bundle` (`Shc2GrowthChartBundle`) and accepts an optional embedded SMART
 * Health Link (`shlink`). Bare `{ "resourceType": "Bundle", ... }`, empty `{}`, link-only
 * `{ "shlink": ... }`, and unknown keys are rejected.
 */
export interface Shc2GrowthChartCardContents {
  /**
   * Closed FHIR R4 `collection` `Bundle` conforming to
   * `https://lab.smarthealth.cards/StructureDefinition/shc2-growth-chart-bundle`.
   */
  bundle: Shc2GrowthChartBundle;
  /**
   * Optional embedded SMART Health Link pointing to a fuller pediatric chart, NICU discharge
   * summary, or signed clinical record.
   */
  shlink?: ShlInput;
}

/* ── Closed FHIR R4 Bundle & Entry Envelope ── */

/**
 * Closed FHIR R4 `collection` `Bundle` profile (`shc2-growth-chart-bundle`).
 *
 * Entry cardinalities enforced by `growth-chart.wasm` and `Shc2GrowthChartBundle`:
 * - `Patient` (`Shc2GrowthChartPatient`): exactly `1`
 * - `Practitioner` (`Shc2GrowthChartPractitioner`): `0..1`
 * - `Organization` (`Shc2GrowthChartOrganization`): `0..1`
 * - Gestational Age `Observation` (`Shc2GrowthChartGestationalAge`): `0..1`
 * - Mid-Parental Target Height `Observation` (`Shc2GrowthChartMidParentalHeight`): `0..1`
 * - Direct per-visit `Observation`s (`Height`, `Weight`, `HeadCircumference`, `BoneAge`): across
 *   `1..=128` distinct calendar dates (at most one of each measurement type per date)
 * - Derived BMI `Observation` (`Shc2GrowthChartBmi`): `0..=128` (optional on input; when present,
 *   MUST carry `codec-derived`, reference that visit's height & weight via `derivedFrom`, lie at
 *   age `>= 730` days, and match the exact pure-integer BMI formula)
 */
export interface Shc2GrowthChartBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Optional FHIR logical ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed Bundle metadata (`profile` only; `tag` forbidden). */
  meta?: Shc2GrowthChartResourceMeta;
  /** Always `"collection"`. */
  type: "collection";
  /**
   * Closed list of Bundle entries (`Patient` plus at least one direct anthropometric visit
   * `Observation`).
   * @minItems 2
   */
  entry: Shc2GrowthChartBundleEntry[];
}

/** Single closed `Bundle.entry` pairing a unique `fullUrl` with a closed resource. */
export interface Shc2GrowthChartBundleEntry {
  /**
   * Unique entry URI (`resource:N`, `urn:uuid:...`, or absolute URL), `1..=512` UTF-8 bytes.
   * Decoded output always uses sequential `"resource:N"`.
   * @maxLength 512
   * @example "resource:0"
   */
  fullUrl: string;
  /** Closed FHIR R4 resource conforming to one of the `Shc2GrowthChart*` entry profiles. */
  resource: Shc2GrowthChartBundleResource;
}

/** Discriminated union of the closed resource profiles permitted inside `Shc2GrowthChartBundle.entry[]`. */
export type Shc2GrowthChartBundleResource =
  | Shc2GrowthChartPatient
  | Shc2GrowthChartPractitioner
  | Shc2GrowthChartOrganization
  | Shc2GrowthChartObservation;

/* ── Closed Resource Profiles ── */

/** Closed FHIR R4 `Patient` (`shc2-growth-chart-patient`), required exactly once. */
export interface Shc2GrowthChartPatient {
  /** Always `"Patient"`. */
  resourceType: "Patient";
  /** Optional FHIR logical ID (`"0"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2GrowthChartResourceMeta;
  /**
   * Optional patient name (`1` entry with `family` and/or `1..=4` `given` names).
   * @minItems 1
   * @maxItems 1
   */
  name?: Shc2GrowthChartPatientName[];
  /** Required administrative gender (`http://hl7.org/fhir/administrative-gender`) for WHO/CDC curves. */
  gender: AdministrativeGender;
  /** Required calendar date of birth (`YYYY-MM-DD`, `1900-01-01..=2099-12-31`). */
  birthDate: IsoDate;
}

/** Closed FHIR R4 `Practitioner` (`shc2-growth-chart-practitioner`), `0..1`. */
export interface Shc2GrowthChartPractitioner {
  /** Always `"Practitioner"`. */
  resourceType: "Practitioner";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2GrowthChartResourceMeta;
  /**
   * Required clinician display name (`1` `HumanName` carrying `text` only, `1..=80` UTF-8 bytes).
   * @minItems 1
   * @maxItems 1
   */
  name: Shc2GrowthChartTextName[];
}

/** Closed FHIR R4 `Organization` (`shc2-growth-chart-organization`), `0..1`. */
export interface Shc2GrowthChartOrganization {
  /** Always `"Organization"`. */
  resourceType: "Organization";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2GrowthChartResourceMeta;
  /**
   * Required clinic or practice name (`1..=80` UTF-8 bytes).
   * @maxLength 80
   * @example "Harborview Pediatrics"
   */
  name: string;
}

/**
 * Closed FHIR R4 `Observation` conforming to one of the 7 disjoint `growth-chart` Observation
 * profiles:
 * - Gestational Age at Birth (`shc2-growth-chart-gestational-age`, `LOINC#76516-4` / `18185-9`, `wk` or `d`)
 * - Mid-Parental Target Height (`shc2-growth-chart-mid-parental-height`, `growth-chart#mid-parental-height`, `cm`)
 * - Body Height / Recumbent Length (`shc2-growth-chart-height`, `LOINC#8302-2` or `[8302-2, 8306-3]`, `cm`)
 * - Body Weight (`shc2-growth-chart-weight`, `LOINC#29463-7`, `kg`)
 * - Derived BMI (`shc2-growth-chart-bmi`, `LOINC#39156-5`, `kg/m2`, `codec-derived`, `derivedFrom` 2..2)
 * - Head Occipital-Frontal Circumference (`shc2-growth-chart-head-circumference`, `LOINC#9843-4`, `cm`)
 * - Radiographic Bone Age (`shc2-growth-chart-bone-age`, `LOINC#85151-9`, `mo`)
 */
export interface Shc2GrowthChartObservation {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /**
   * Closed resource metadata (`profile` only on direct Observations; `profile` + required
   * `codec-derived` `tag` on derived BMI Observations).
   */
  meta?: Shc2GrowthChartObservationMeta;
  /** Always `"final"` (`@profile-fixed`, excludes `entered-in-error`). */
  status: "final";
  /**
   * Required single observation category (`vital-signs`, `exam`, or `imaging`).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2GrowthChartCodeableConcept[];
  /** Closed observation metric code (LOINC or `CodeSystem/growth-chart#mid-parental-height`). */
  code: Shc2GrowthChartCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2GrowthChartReference;
  /**
   * Calendar date (`YYYY-MM-DD`, `0..=7670` days after `Patient.birthDate`).
   * Required on gestational-age (equals `Patient.birthDate`) and all per-visit Observations;
   * forbidden on mid-parental-height.
   */
  effectiveDateTime?: IsoDate;
  /**
   * Optional performer references resolving to the Bundle's `Practitioner` and/or `Organization`.
   * Required on direct per-visit Observations whenever `Practitioner`/`Organization` are present
   * in the Bundle; forbidden on gestational-age, mid-parental-height, and derived BMI.
   * @minItems 1
   * @maxItems 2
   */
  performer?: Shc2GrowthChartReference[];
  /** Closed UCUM measurement quantity (`cm`, `kg`, `kg/m2`, `wk`, `d`, or `mo`). */
  valueQuantity: Shc2GrowthChartQuantity;
  /**
   * Optional per-observation clinical note (`1` `Annotation`, `1..=160` UTF-8 bytes).
   * Permitted on direct per-visit Observations (`height`, `weight`, `head-circ`, `bone-age`);
   * forbidden on gestational-age, mid-parental-height, and derived BMI.
   * @minItems 1
   * @maxItems 1
   */
  note?: Shc2GrowthChartAnnotation[];
  /**
   * Provenance references on `codec-derived` BMI Observations (`2` references resolving to the
   * same visit's height and weight Observations); forbidden on all other Observations.
   * @minItems 2
   * @maxItems 2
   */
  derivedFrom?: Shc2GrowthChartReference[];
}

/* ── Closed FHIR R4 Supporting Datatypes ── */

/** Closed resource `Meta` carrying only canonical `profile` URLs (`tag` forbidden). */
export interface Shc2GrowthChartResourceMeta {
  /**
   * Non-empty list of canonical StructureDefinition profile URLs.
   * @minItems 1
   */
  profile: string[];
}

/** Closed `Observation.meta` allowing optional `profile` and (on derived BMI only) `codec-derived` `tag`. */
export interface Shc2GrowthChartObservationMeta {
  /**
   * Optional canonical StructureDefinition profile URLs.
   * @minItems 1
   */
  profile?: string[];
  /**
   * Required single `codec-derived` provenance tag on derived BMI Observations; forbidden elsewhere.
   * @minItems 1
   * @maxItems 1
   */
  tag?: Shc2GrowthChartCoding[];
}

/** Closed FHIR R4 `Reference` carrying only an internal Bundle reference. */
export interface Shc2GrowthChartReference {
  /**
   * Internal Bundle reference URI (`resource:N`, `urn:uuid:...`, or `Type/id`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "resource:0"
   */
  reference: string;
}

/** Closed `HumanName` for `Patient` (`family` and/or `1..=4` `given` names). */
export interface Shc2GrowthChartPatientName {
  /**
   * Optional family name (`1..=64` UTF-8 bytes).
   * @maxLength 64
   */
  family?: string;
  /**
   * Optional given names (`1..=4` entries, each `1..=64` UTF-8 bytes).
   * @minItems 1
   * @maxItems 4
   */
  given?: string[];
}

/** Closed `HumanName` for `Practitioner` (`text` only). */
export interface Shc2GrowthChartTextName {
  /**
   * Full clinician display name (`1..=80` UTF-8 bytes).
   * @maxLength 80
   * @example "Dr. Elena Morales, MD"
   */
  text: string;
}

/** Closed FHIR R4 `Coding` carrying required `system` and `code` plus optional `display`. */
export interface Shc2GrowthChartCoding {
  /**
   * CodeSystem URI (`1..=128` UTF-8 bytes).
   * @maxLength 128
   */
  system: string;
  /**
   * Concept code (`1..=64` UTF-8 bytes).
   * @maxLength 64
   */
  code: string;
  /**
   * Optional offline-readable display string (`1..=128` UTF-8 bytes).
   * @maxLength 128
   */
  display?: string;
}

/** Closed FHIR R4 `CodeableConcept` (`1..=2` codings plus optional `text`). */
export interface Shc2GrowthChartCodeableConcept {
  /**
   * Coded representations (`1..=2` entries).
   * @minItems 1
   * @maxItems 2
   */
  coding: Shc2GrowthChartCoding[];
  /**
   * Optional display text (`"Mid-parental target height"` on mid-parental-height Observations).
   * @maxLength 128
   */
  text?: string;
}

/** Closed UCUM `Quantity` without comparator or extensions. */
export interface Shc2GrowthChartQuantity {
  /** Exact non-negative decimal or integer measurement value. */
  value: number;
  /** Human-readable UCUM unit matching `code`. */
  unit: Shc2GrowthChartUnit;
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /** UCUM unit code (`cm`, `kg`, `kg/m2`, `wk`, `d`, or `mo`). */
  code: Shc2GrowthChartUnit;
}

/** Closed `Annotation` carrying only `text` (`1..=160` UTF-8 bytes). */
export interface Shc2GrowthChartAnnotation {
  /**
   * Clinical note attached to a direct anthropometric Observation (`1..=160` UTF-8 bytes).
   * @maxLength 160
   */
  text: string;
}

/* ── Primitive Aliases & Required FHIR ValueSets ── */

/**
 * FHIR R4 administrative gender (`http://hl7.org/fhir/administrative-gender`, required).
 */
export type AdministrativeGender = "male" | "female" | "other" | "unknown";

/**
 * Permitted UCUM unit codes (`http://unitsofmeasure.org`) across `growth-chart` Observations.
 * @profile-fixed
 */
export type Shc2GrowthChartUnit = "cm" | "kg" | "kg/m2" | "wk" | "d" | "mo";

/**
 * FHIR R4 logical ID (`[A-Za-z0-9\-\.]{1,64}`).
 * @pattern ^[A-Za-z0-9\-\.]{1,64}$
 * @maxLength 64
 */
export type FhirId = string;

/**
 * ISO calendar date `YYYY-MM-DD` (`Patient.birthDate` in `1900-01-01..=2099-12-31`; visit dates up
 * to `7670` days after `Patient.birthDate`).
 * @pattern ^[0-9]{4}-[0-9]{2}-[0-9]{2}$
 * @example "2024-03-15"
 */
export type IsoDate = string;

/* ── Embedded SMART Health Link ── */

/**
 * Unpadded 43-character base64url-encoded 256-bit (32-byte) AES-GCM decryption key.
 * @pattern ^[A-Za-z0-9_-]{43}$
 */
export type ShlKey = string;

/**
 * Optional embedded SMART Health Link carried alongside `bundle` in card contents.
 */
export interface ShlInput {
  /**
   * Manifest URL (`1..=512` UTF-8 bytes; `"https://"` prefix is elided on the wire).
   * @maxLength 512
   * @example "https://lab.smarthealth.cards/demo-shl/nicu-discharge-okafor.jwe"
   */
  url: string;
  /** 256-bit AES-GCM decryption key (43 base64url chars, no padding). */
  key: ShlKey;
  /**
   * Optional UNIX epoch expiration timestamp in seconds (`0..=9007199254740991`).
   * @minimum 0
   * @maximum 9007199254740991
   */
  exp?: number;
  /**
   * Optional SMART Health Link flags (`"L"`, `"P"`, `"LP"`, or custom `1..=16` bytes).
   * @maxLength 16
   */
  flag?: string;
  /**
   * Optional human-readable link label (`1..=128` UTF-8 bytes).
   * @maxLength 128
   */
  label?: string;
  /**
   * Optional SMART Health Link protocol version (must be `1` if supplied; omitted on decode).
   * @minimum 1
   * @maximum 1
   */
  v?: 1;
}
