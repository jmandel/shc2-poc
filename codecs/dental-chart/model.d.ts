/**
 * dental-chart model: closed FHIR R4 card-contents contract for adult 32-tooth periodontal
 * and restorative dental examination charts.
 *
 * Normative TypeScript definition of the JSON card contents encoded by `shc_encode` and emitted
 * by `shc_decode` in `dental-chart.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/dental-chart/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle`, closed base-R4
 *   profiles for `Patient`, `Practitioner`, `codec-derived` Periodontal Summary `Observation`,
 *   Tooth Status `Observation`, Periodontal Examination `Observation` `SNOMED#286546002`, Active
 *   Dental Caries `Observation` `SNOMED#80967001`, and Restoration `Observation`, with triple-coded
 *   permanent tooth `bodySite`: SNOMED CT `http://snomed.info/sct`, HL7 THO `ex-tooth`
 *   `http://terminology.hl7.org/CodeSystem/ex-tooth`, and HL7 THO
 *   `http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset;
 *   `shc_encode(shc_decode(wire)) === wire` bit-for-bit; non-canonical wire payloads rejected)
 * - Wire & precision: 2D spatial arch-walk delta range coding across 192 periodontal sites,
 *   exact whole-millimeter probing (`0..=15`) and gingival margin (`-10..=+10`) integers,
 *   `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`, `<= 4096` uncompressed bytes),
 *   optional embedded SMART Health Link (`shc2-codec-kit::shlink`), max `4096` wire bytes
 * - Derived artifacts: deterministic `perio-summary` `Observation` (9 whole-chart periodontal and
 *   caries metrics) synthesized on decode in pure integer arithmetic and tagged
 *   `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`. Optional on
 *   `shc_encode` input when at least one tooth `Observation` is present and no exam summary `note`
 *   is recorded; whenever present on input, all 9 derived component values are mathematically
 *   verified against the charted tooth `Observation`s (conflicting summaries return `MALFORMED`).
 * - Entry type: `Shc2DentalChartCardContents` (`shc_encode` accepts ONLY
 *   `{ "bundle": Shc2DentalChartBundle, "shlink"?: ShlInput }` or `{ "shlink": ShlInput }`;
 *   `shc_decode` ALWAYS emits `{"bundle":<Bundle>}`, `{"bundle":<Bundle>,"shlink":<ShLink>}`,
 *   or `{"shlink":<ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout), [`MAPPING.md`](./MAPPING.md)
 *   (FHIR mapping), and [`profiles/`](./profiles/) (compiled closed FHIR R4 StructureDefinitions)
 *
 * Conventions
 * - Closed FHIR profiles: Every resource and complex datatype accepts ONLY the closed fields
 *   declared in `codecs/dental-chart/profiles/input/fsh/*.fsh`. Contained resources,
 *   `implicitRules`, `language`, `text` narratives, `extension`, `modifierExtension`, primitive
 *   extensions (`_*`), `entered-in-error` statuses, unauthorized `meta.tag`, unknown keys,
 *   duplicate keys, and dangling references are strictly rejected.
 * - Dates: `Observation.effectiveDateTime` is an ISO calendar date `YYYY-MM-DD` in
 *   `2000-01-01..=2099-12-31` and MUST match across every `Observation` in the Bundle.
 *   `Patient.birthDate` is `YYYY-MM-DD` in `1900-01-01..=2099-12-31`.
 * - Numeric grammar: Probing depths (`0..=15` mm), gingival margins (`-10..=+10` mm), mobility
 *   and furcation grades (`0..=3`), integer summary counts, and `shlink.exp` MUST be exact JSON
 *   integers (no decimal point or scientific notation). `bop-percent` accepts exact non-negative
 *   decimals with at most 1 fractional digit (`0..=100`, e.g., `0`, `0.0`, `16.7`).
 * - Text encoding: Every string MUST be non-empty valid UTF-8 with no NUL or disallowed ASCII
 *   control characters.
 */

/* ── Top-level card-contents envelope ── */

/**
 * Clinical card-contents envelope carrying a closed `Shc2DentalChartBundle` and an optional
 * embedded SMART Health Link.
 */
export interface Shc2DentalChartBundleCard {
  /**
   * Closed FHIR R4 `collection` `Bundle` conforming to
   * `https://lab.smarthealth.cards/StructureDefinition/shc2-dental-chart-bundle`.
   */
  bundle: Shc2DentalChartBundle;
  /**
   * Optional embedded SMART Health Link pointing to full-mouth radiographs, CBCT imaging,
   * or longitudinal dental records.
   */
  shlink?: ShlInput;
}

/**
 * Link-only card-contents envelope carrying only an embedded SMART Health Link without inline
 * dental chart observations. Decodes to `{"shlink":<ShLink>}`.
 */
export interface Shc2DentalChartShLinkOnly {
  /** Embedded SMART Health Link payload. */
  shlink: ShlInput;
}

/**
 * Canonical CODEC-ABI v0.2 card-contents envelope accepted by `shc_encode` and emitted by
 * `shc_decode` for `dental-chart`.
 *
 * Strictly requires `bundle` and/or `shlink`. Bare `{ "resourceType": "Bundle", ... }`,
 * empty `{}`, and unknown keys are rejected.
 */
export type Shc2DentalChartCardContents = Shc2DentalChartBundleCard | Shc2DentalChartShLinkOnly;

/* ── Closed FHIR R4 Bundle & Entry Envelope ── */

/**
 * Closed FHIR R4 `collection` `Bundle` profile (`shc2-dental-chart-bundle`).
 *
 * Entry cardinalities enforced by `dental-chart.wasm` and `Shc2DentalChartBundle`:
 * - `Patient` (`Shc2DentalChartPatient`): exactly `1`
 * - `Practitioner` (`Shc2DentalChartPractitioner`): `0..1` (referenced by every `Observation.performer` when present)
 * - `Observation` Periodontal Summary (`Shc2DentalChartPerioSummary`, `codec-derived`): `0..1`
 * - `Observation` Tooth Status (`Shc2DentalChartToothStatusObs`): `0..32` (at most 1 per tooth `1..=32`)
 * - `Observation` Periodontal Exam (`Shc2DentalChartPerioObs`, `SNOMED#286546002`): `0..32` (at most 1 per charted probe-eligible tooth)
 * - `Observation` Active Caries (`Shc2DentalChartCariesObs`, `SNOMED#80967001`): `0..32` (at most 1 per charted caries-eligible tooth)
 * - `Observation` Restoration (`Shc2DentalChartRestorationObs`): `0..192` (at most 6 per charted non-unerupted tooth)
 *
 * Cross-field rules:
 * - At least one `Observation` (either `perio-summary` or at least one `tooth-status`) MUST be present.
 * - Every `entry[].fullUrl` MUST be unique across the Bundle.
 * - Every internal `Reference.reference` MUST resolve to an entry in this Bundle (`fullUrl` or `ResourceType/id`).
 * - Every `Observation` in the Bundle MUST share the exact same `effectiveDateTime` (`YYYY-MM-DD`).
 */
export interface Shc2DentalChartBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Optional FHIR logical ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed Bundle metadata (`profile` only; `tag` forbidden). */
  meta?: Shc2DentalChartResourceMeta;
  /** Always `"collection"`. */
  type: "collection";
  /**
   * Closed list of Bundle entries (at least 2: `Patient` plus at least one `Observation`).
   * @minItems 2
   */
  entry: Shc2DentalChartBundleEntry[];
}

/** Single closed `Bundle.entry` pairing a unique `fullUrl` with a closed resource. */
export interface Shc2DentalChartBundleEntry {
  /**
   * Unique entry URI (`resource:N`, `urn:uuid:...`, or absolute URL), `1..=512` UTF-8 bytes.
   * Decoded output always uses sequential `"resource:N"`.
   * @maxLength 512
   * @example "resource:0"
   */
  fullUrl: string;
  /** Closed FHIR R4 resource conforming to one of the 7 `Shc2DentalChart*` entry profiles. */
  resource: Shc2DentalChartBundleResource;
}

/** Discriminated union of the closed resource profiles permitted inside `Shc2DentalChartBundle.entry[]`. */
export type Shc2DentalChartBundleResource =
  | Shc2DentalChartPatient
  | Shc2DentalChartPractitioner
  | Shc2DentalChartObservation;

/* ── Closed Resource Profiles ── */

/**
 * Closed FHIR R4 `Patient` (`shc2-dental-chart-patient`), required exactly once per Bundle.
 * When `name` and `birthDate` are omitted, decoded output emits `"active": true`.
 */
export interface Shc2DentalChartPatient {
  /** Always `"Patient"`. */
  resourceType: "Patient";
  /** Optional FHIR logical ID (`"0"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2DentalChartResourceMeta;
  /** Optional active flag (`true` only; emitted on decoded output when `name` and `birthDate` are omitted). */
  active?: true;
  /**
   * Optional patient name (`1` entry with `family` and/or `1..=4` `given` names; `text` forbidden).
   * @minItems 1
   * @maxItems 1
   */
  name?: Shc2DentalChartPatientName[];
  /** Optional patient date of birth (`YYYY-MM-DD`, `1900-01-01..=2099-12-31`). */
  birthDate?: BirthDate;
}

/**
 * Closed FHIR R4 `Practitioner` (`shc2-dental-chart-practitioner`), optional examining clinician.
 * Referenced as `Observation.performer[0]` on every `Observation` in the Bundle when present.
 */
export interface Shc2DentalChartPractitioner {
  /** Always `"Practitioner"`. */
  resourceType: "Practitioner";
  /** Optional FHIR logical ID (`"1"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2DentalChartResourceMeta;
  /**
   * Required clinician display name (`1` `HumanName` carrying `text` only, `1..=80` UTF-8 bytes).
   * @minItems 1
   * @maxItems 1
   */
  name: Shc2DentalChartPractitionerName[];
}

/**
 * Closed FHIR R4 `Observation` union covering the 5 dental-chart Observation profiles:
 * `perio-summary` (`codec-derived`), `tooth-status`, periodontal examination (`SNOMED#286546002`),
 * active dental caries (`SNOMED#80967001`), and restoration (`CS#restoration-*` or custom).
 */
export interface Shc2DentalChartObservation {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /**
   * Optional closed metadata. `meta.tag` is permitted ONLY on `perio-summary` and MUST carry
   * `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`.
   */
  meta?: Shc2DentalChartObservationMeta;
  /** Always `"final"` (`@profile-fixed`, excludes `entered-in-error`). */
  status: "final";
  /**
   * Required single `exam` category (`http://terminology.hl7.org/CodeSystem/observation-category#exam`).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2DentalChartCategoryConcept[];
  /**
   * Observation code: `dental-chart#perio-summary`, `dental-chart#tooth-status`,
   * `SNOMED#286546002` (*Depth of periodontal pocket*), `SNOMED#80967001` (*Dental caries*),
   * `dental-chart#restoration-*`, or a lossless custom restorative `CodeableConcept`.
   */
  code: Shc2DentalChartCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2DentalChartReference;
  /**
   * Optional clinician reference (`1` entry resolving to the Bundle's `Practitioner`).
   * Required on every `Observation` when a `Practitioner` is present in the Bundle; forbidden otherwise.
   * @minItems 1
   * @maxItems 1
   */
  performer?: Shc2DentalChartReference[];
  /** Examination date (`YYYY-MM-DD`, `2000-01-01..=2099-12-31`), identical across all Observations. */
  effectiveDateTime: ExamDate;
  /**
   * Optional clinical summary note (`1` `Annotation`, `1..=128` UTF-8 bytes), permitted ONLY on
   * `perio-summary`.
   * @minItems 1
   * @maxItems 1
   */
  note?: Shc2DentalChartAnnotation[];
  /**
   * Permanent adult tooth `bodySite` (required on all per-tooth Observations, forbidden on
   * `perio-summary`). Carries `1..=3` agreeing codings from SNOMED CT (`http://snomed.info/sct`),
   * HL7 THO `ex-tooth` (`http://terminology.hl7.org/CodeSystem/ex-tooth`), and/or HL7 THO
   * `ADAUniversalToothDesignationSystem` (`http://terminology.hl7.org/CodeSystem/ADAUniversalToothDesignationSystem`).
   */
  bodySite?: Shc2DentalChartToothBodySite;
  /**
   * Coded finding value (required on `tooth-status`, `caries`, and `restoration`; forbidden on
   * `perio-summary` and `perio`).
   */
  valueCodeableConcept?: Shc2DentalChartSurfaceCC;
  /**
   * Observation components (required `9` derived metrics on `perio-summary`; `1..=20` periodontal
   * site/grade components on `perio`; forbidden on `tooth-status`, `caries`, and `restoration`).
   * @minItems 1
   * @maxItems 20
   */
  component?: Shc2DentalChartObsComponent[];
}

/* ── Closed Datatype Profiles ── */

/** Closed `Meta` carrying only `profile` (for Bundle and primary resources). */
export interface Shc2DentalChartResourceMeta {
  /**
   * Declared profile canonical URLs (`1..=4`).
   * @minItems 1
   * @maxItems 4
   */
  profile: string[];
}

/** Closed `Meta` for `Observation` (`profile` and optional `codec-derived` `tag` on `perio-summary`). */
export interface Shc2DentalChartObservationMeta {
  /**
   * Optional declared profile canonical URLs (`1..=4`).
   * @minItems 1
   * @maxItems 4
   */
  profile?: string[];
  /**
   * Optional provenance tag (permitted ONLY on `perio-summary`:
   * `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`).
   * @minItems 1
   * @maxItems 1
   */
  tag?: Shc2DentalChartCoding[];
}

/** Closed FHIR `Reference` carrying only internal `reference` (`fullUrl` or `ResourceType/id`). */
export interface Shc2DentalChartReference {
  /**
   * Internal Bundle reference (`resource:N`, `urn:uuid:...`, or `ResourceType/id`).
   * @maxLength 512
   * @example "resource:0"
   */
  reference: string;
}

/** Closed `Patient.name` `HumanName` carrying `family` and/or `given` (no `text`). */
export interface Shc2DentalChartPatientName {
  /**
   * Patient family (last) name (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "Nolan"
   */
  family?: string;
  /**
   * Patient given (first/middle) names (`1..=4` strings, each `1..=48` UTF-8 bytes).
   * @minItems 1
   * @maxItems 4
   */
  given?: string[];
}

/** Closed `Practitioner.name` `HumanName` carrying `text` only (`1..=80` UTF-8 bytes). */
export interface Shc2DentalChartPractitionerName {
  /**
   * Examining dental clinician display name (`1..=80` UTF-8 bytes).
   * @maxLength 80
   * @example "Dr. Hannah Park, DDS"
   */
  text: string;
}

/** Closed FHIR `Coding` carrying only `system`, `code`, and `display`. */
export interface Shc2DentalChartCoding {
  /**
   * Code system URI (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "http://snomed.info/sct"
   */
  system?: string;
  /**
   * Code symbol (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "80967001"
   */
  code?: string;
  /**
   * Human-readable display (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "Dental caries"
   */
  display?: string;
}

/** Closed `Observation.category` carrying single `observation-category#exam` coding. */
export interface Shc2DentalChartCategoryConcept {
  /**
   * Single `observation-category#exam` coding.
   * @minItems 1
   * @maxItems 1
   */
  coding: Shc2DentalChartCoding[];
}

/** Closed FHIR `CodeableConcept` carrying up to 4 `Coding` entries and/or `text`. */
export interface Shc2DentalChartCodeableConcept {
  /**
   * Optional coded representations (`1..=4` entries when present).
   * @minItems 1
   * @maxItems 4
   */
  coding?: Shc2DentalChartCoding[];
  /**
   * Optional human-readable text (`1..=240` UTF-8 bytes).
   * @maxLength 240
   */
  text?: string;
}

/** Closed FHIR `CodeableConcept` for tooth surfaces (up to 8 built-ins + 4 custom codings). */
export interface Shc2DentalChartSurfaceCC {
  /**
   * Optional coded representations (`1..=12` entries when present).
   * @minItems 1
   * @maxItems 12
   */
  coding?: Shc2DentalChartCoding[];
  /**
   * Optional human-readable text (`1..=240` UTF-8 bytes).
   * @maxLength 240
   */
  text?: string;
}

/**
 * Closed permanent adult tooth `bodySite` carrying `1..=3` agreeing codings from SNOMED CT
 * (`http://snomed.info/sct`), HL7 THO `ex-tooth` (`http://terminology.hl7.org/CodeSystem/ex-tooth`,
 * FDI `11..48`), and/or HL7 THO `ADAUniversalToothDesignationSystem` (`1..32`).
 */
export interface Shc2DentalChartToothBodySite {
  /**
   * `1..=3` standard permanent tooth codings that MUST all identify the same tooth `1..=32`.
   * @minItems 1
   * @maxItems 3
   */
  coding: Shc2DentalChartCoding[];
  /**
   * Optional human-readable tooth label (e.g., `"Tooth #3 (FDI 16)"`).
   * @maxLength 240
   * @example "Tooth #3 (FDI 16)"
   */
  text?: string;
}

/** Closed UCUM `Quantity` (`value`, `unit`, `system: "http://unitsofmeasure.org"`, `code`). */
export interface Shc2DentalChartQuantity {
  /** Exact integer (or 1-decimal `bop-percent`) numeric value. */
  value: number;
  /**
   * UCUM unit string matching `code` (`"mm"`, `"%"`, `"{teeth}"`, or `"{sites}"`).
   * @maxLength 32
   */
  unit: string;
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /**
   * UCUM unit code (`"mm"`, `"%"`, `"{teeth}"`, or `"{sites}"`).
   * @maxLength 32
   */
  code: string;
}

/** Closed `Annotation` carrying only `text` (`1..=128` UTF-8 bytes). */
export interface Shc2DentalChartAnnotation {
  /**
   * Clinical examination summary note (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "Healthy periodontium; routine 6-month prophylaxis recall."
   */
  text: string;
}

/** Closed `Observation.component` carrying a UCUM `valueQuantity` (summary metrics, probing, or margin). */
export interface Shc2DentalChartQtyComponent {
  /** Single `dental-chart` component code. */
  code: Shc2DentalChartCategoryConcept;
  /** Closed UCUM quantity value. */
  valueQuantity: Shc2DentalChartQuantity;
}

/** Closed `Observation.component` carrying a `valueBoolean` (6-site bleeding on probing). */
export interface Shc2DentalChartBoolComponent {
  /** Single `dental-chart` `bop-*` component code. */
  code: Shc2DentalChartCategoryConcept;
  /** Bleeding on probing indicator at the site. */
  valueBoolean: boolean;
}

/** Closed `Observation.component` carrying a `valueInteger` (`mobility` or `furcation` grade `0..=3`). */
export interface Shc2DentalChartIntComponent {
  /** Single `dental-chart` `mobility` or `furcation` component code. */
  code: Shc2DentalChartCategoryConcept;
  /**
   * Whole-number clinical grade (`0..=3`).
   * @minimum 0
   * @maximum 3
   */
  valueInteger: number;
}

/** Discriminated union of closed `Observation.component` shapes. */
export type Shc2DentalChartObsComponent =
  | Shc2DentalChartQtyComponent
  | Shc2DentalChartBoolComponent
  | Shc2DentalChartIntComponent;

/* ── Primitive Aliases ── */

/**
 * FHIR R4 logical ID (`[A-Za-z0-9\-\.]{1,64}`).
 * @pattern ^[A-Za-z0-9\-\.]{1,64}$
 * @maxLength 64
 */
export type FhirId = string;

/**
 * ISO 8601 examination date `YYYY-MM-DD` (valid Gregorian date in `2000-01-01..=2099-12-31`).
 * @pattern ^[0-9]{4}-[0-9]{2}-[0-9]{2}$
 * @example "2026-04-12"
 */
export type ExamDate = string;

/**
 * ISO 8601 patient birth date `YYYY-MM-DD` (valid Gregorian date in `1900-01-01..=2099-12-31`).
 * @pattern ^[0-9]{4}-[0-9]{2}-[0-9]{2}$
 * @example "1991-06-14"
 */
export type BirthDate = string;

/* ── Embedded SMART Health Link ── */

/**
 * Unpadded 43-character base64url-encoded 256-bit (32-byte) AES-GCM decryption key.
 * @pattern ^[A-Za-z0-9_-]{43}$
 */
export type ShlKey = string;

/**
 * Embedded SMART Health Link payload carried either alongside `bundle` or standalone (`{"shlink":...}`).
 */
export interface ShlInput {
  /**
   * Manifest URL (`1..=512` UTF-8 bytes; `"https://"` prefix is elided on the wire).
   * @maxLength 512
   * @example "https://dental.example.org/shl/full-radiographs"
   */
  url: string;
  /** 256-bit AES-GCM decryption key (43 base64url chars, no padding). */
  key: ShlKey;
  /**
   * Optional UNIX epoch expiration timestamp in whole seconds (`0..=9007199254740991`).
   * @minimum 0
   * @maximum 9007199254740991
   */
  exp?: number;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes; `"L"`, `"P"`, `"LP"` pack in 2 bits).
   * @maxLength 16
   */
  flag?: string;
  /**
   * Optional human-readable link label (`1..=128` UTF-8 bytes).
   * @maxLength 128
   */
  label?: string;
  /**
   * Optional SMART Health Link protocol version (must be `1` when supplied; omitted on decode).
   * @minimum 1
   * @maximum 1
   */
  v?: 1;
}
