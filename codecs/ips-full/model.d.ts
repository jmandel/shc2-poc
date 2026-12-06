/**
 * ips-full model: HL7 FHIR R4 International Patient Summary (IPS 2.0.1) backed by an
 * embedded 732,411-concept `TPK1` terminology pack and an optional embedded SMART Health Link (`shlink`).
 *
 * Normative TypeScript definition of the JSON input encoded and decoded by `ips-full.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/ips-full/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "document"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-ips-bundle`, closed derivative of
 *   `http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips`, HL7 IPS 2.0.1)
 * - Canonicality & exports: strictly canonical (`canonical: true`; `shc_decode` re-encodes
 *   and rejects non-canonical wire bytes); both `shc_encode` and `shc_decode` exported (`hasEncode: true`)
 * - Wire & precision: 1-byte version/presence header + `shc2_codec_kit::strpool` (`Deflate32k`,
 *   max 16,384 B uncompressed pool) + MSB-first structured bit-stream (`MAX_CARD_BYTES = 4,096`).
 *   Embedded `TPK1` pack covers 732,411 active concepts across 10 code systems (SNOMED CT US,
 *   LOINC 2.83, RxNorm 2026, ICD-10-CM 2026, WHO ATC 2025, EDQM 2025, UCUM Common, CVX,
 *   HCPCS 2025, HL7 IPS Absent/Unknown); in-pack single codings encode in 9–24 bits and
 *   hydrate official display text on decode. Exact decimal `Quantity` values (scale `0..=12`,
 *   no floating-point arithmetic).
 * - Derived artifacts: none (all clinical resources come directly from input; when `identifier` is
 *   omitted, `Bundle.identifier` is deterministically derived as an RFC 4122 UUID v5 from
 *   `sha256(wirePayload)`; when `timestamp` is omitted, `Bundle.timestamp` expands `date`;
 *   `Composition` XHTML section narratives and mandatory empty-section `emptyReason` entries are
 *   deterministically generated per IPS 2.0.1; referenced `Medication` and `Device` resources are
 *   emitted as top-level `Bundle` entries with zero `contained` resources).
 * - Entry type: `IpsFullModel` (clinical IPS fields only, clinical IPS + `shlink`, or `{ shlink }` only).
 *   Decoded output (`shc_decode`): bare FHIR R4 IPS Document `Bundle` (clinical only),
 *   `{ bundle, shlink }` (clinical + link), or `{ shlink }` (link only).
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * FHIR Alignment & Justified Deviations
 * Golden Principle: Omit from `model.d.ts` only what is totally implied and non-variable, or where
 * user-supplied input adds no clarity. Map everything else directly and symmetrically to FHIR unless
 * there is a strong, documented reason not to.
 *
 * Every resource field name, nested FHIR datatype (`Identifier`, `HumanName`, `Address`, `Period`,
 * `SimpleQuantity`, `Quantity`, `Coding`, `CodeableConcept`, `Annotation`, `Dosage`,
 * `ObservationReferenceRange`, `ObservationComponent`, `AllergyReaction`, `MedicationResource`,
 * `DeviceResource`), and FHIR array shape mirrors FHIR R4 / IPS 2.0.1 1:1 (with `@minItems 1
 * @maxItems 1` bounding single-item FHIR arrays).
 * Only three structural deviations from raw FHIR R4 JSON are taken, each strictly justified:
 * 1. **Document envelope & graph boilerplate omitted**: `Bundle.entry[]`, `fullUrl`, `id`,
 *    `subject`/`patient` references, `Composition.section` wrappers, constant `resourceType` (except
 *    the `MedicationStatement`/`MedicationRequest` discriminator), and generated section narratives
 *    (while `Bundle.identifier`, `Bundle.timestamp`, top-level `Medication` via `medication: { code, form? }`,
 *    and top-level `Device` via `device: { type }` remain directly expressible and symmetric with FHIR).
 * 2. **Fixed profile constants omitted**: `Flag.status = "active"`, `Condition.category = problem-list-item`,
 *    `Consent.scope = adr`, `Observation.status = "final"` on vitals/social/pregnancy, and
 *    `Observation.category` on vitals/social/pregnancy.
 * 3. **Required-ValueSet single-coding status `CodeableConcept`s represented as their enum code string**:
 *    `Condition.clinicalStatus`, `Condition.verificationStatus`, `AllergyIntolerance.clinicalStatus`,
 *    `AllergyIntolerance.verificationStatus`, and `emptyReasons` use string union enums so TypeScript
 *    and JSON Schema enforce the exact closed ValueSet codes directly with `@code` bindings.
 *
 * Conventions
 * - Dates: `FhirDate` accepts `YYYY`, `YYYY-MM`, `YYYY-MM-DD` (packed compactly for years
 *   `1900..=2155`), or any valid FHIR `date`/`dateTime` starting with 4 ASCII digits up to
 *   64 UTF-8 bytes (e.g. `YYYY-MM-DDThh:mm:ssZ`, stored in the string pool). `Composition.date`
 *   expands `model.date` to an RFC 3339 instant (`T00:00:00Z` if no time); `Bundle.timestamp`
 *   expands `model.timestamp` when present, or `model.date` when `model.timestamp` is omitted.
 * - Absence vs explicit values & defaults: Omitted optional fields mean "not recorded" unless
 *   a FHIR-required status/field applies a decode-time default: `AllergyIntolerance.clinicalStatus`
 *   (`"active"`, required by FHIR R4 `ait-1`), `MedicationStatement.status` / `MedicationRequest.status`
 *   (`"active"`), `MedicationRequest.intent` (`"order"`), `Immunization.status` (`"completed"`),
 *   `Procedure.status` (`"completed"`), `ResultObservation.status` (`"final"`), `MedicalDevice.status`
 *   (`"active"`), `AdvanceDirective.status` (`"active"`), and `AdvanceDirective.policyRule`
 *   (`{ text: "Advance directive on file" }`, required by FHIR R4 `ppc-1`). Omitted `effective[x]`
 *   on `MedicationStatement` and omitted `timing[x]` on `MedicalDevice` emit the official IPS 2.0.1
 *   `data-absent-reason: unknown` primitive extension. Omitted or empty mandatory IPS sections
 *   (`allergies`, `medications`, `problems`) emit a `Composition.section` with `emptyReason`
 *   (default `"nilknown"`).
 * - Coded concepts & escapes: Any `(system, code)` present in the 10-table `TPK1` pack packs
 *   as a table ordinal and hydrates its official display on decode (unless a differing non-empty
 *   custom `display` is supplied). Common `Condition.severity` SNOMED codes (`255604002`, `6736007`,
 *   `24484000`) and `Observation.interpretation` codes (`N`, `H`, `L`, `HH`, `LL`, `A`) transparently
 *   fast-path on the wire while remaining standard `CodeableConcept` values in JSON.
 * - Ordering: Section arrays preserve input item order; `Bundle.entry[]` allocates sequential
 *   `resource:0`, `resource:1`, ... IDs in fixed IPS section order (see `MAPPING.md`).
 * - Strings & closed objects: All strings are UTF-8 with no embedded NUL (`0x00`) bytes.
 *   Objects accept only the fields declared here; unknown keys are rejected.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound
 *   arrays; `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical
 *   terminology binding (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "patient": {
 *     "name": [{ "family": "Martinez", "given": ["Elena"] }],
 *     "birthDate": "1954-08-19",
 *     "gender": "female"
 *   },
 *   "author": { "name": "Example Primary Care", "address": [{ "country": "US" }] },
 *   "date": "2026-04-02",
 *   "problems": [
 *     {
 *       "code": { "coding": [{ "system": "http://snomed.info/sct", "code": "44054006" }] },
 *       "clinicalStatus": "active",
 *       "verificationStatus": "confirmed"
 *     }
 *   ]
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model accepted by `ips-full.wasm` (`shc_encode`):
 * - Clinical IPS summary only (`IpsClinicalModel`) -> decodes to bare FHIR R4 IPS `Bundle`
 * - Clinical IPS summary + embedded link (`IpsClinicalModel & { shlink: ShlInput }`) -> decodes to `{ bundle, shlink }`
 * - Embedded link only (`{ shlink: ShlInput }`) -> decodes to `{ shlink }`
 *
 * Cross-field rules:
 * - At least one of clinical IPS fields or `shlink` MUST be present (`{}` is rejected).
 * - If any clinical IPS field is present, `patient`, `author`, and `date` are ALL required.
 */
export type IpsFullModel =
  | (IpsClinicalModel & {
      /**
       * Optional embedded SMART Health Link (`shlink`) paired with the clinical IPS summary
       * (header `0x1C`; decodes to `{ bundle, shlink }`). Omitted: clinical-only card (`0x18`).
       */
      shlink?: ShlInput;
    })
  | {
      /** Embedded SMART Health Link for a link-only card (header `0x14`; decodes to `{ shlink }`). */
      shlink: ShlInput;
    };

/**
 * Clinical International Patient Summary (HL7 FHIR R4 IPS 2.0.1) payload.
 *
 * Maps to a FHIR R4 `Bundle` (`type: "document"`, profile `shc2-ips-bundle`, derived from `Bundle-uv-ips`)
 * headed by a `Composition` (`resource:0`, LOINC `60591-5`), `Patient` (`resource:1`), author
 * `Organization` (`resource:2`), optional custodian `Organization` (`resource:3`), and up to 12 IPS sections.
 */
export interface IpsClinicalModel {
  /**
   * Optional document Bundle identifier (`Bundle.identifier`).
   * Omitted: deterministically derived on decode as `{ system: "urn:ietf:rfc:3986", value: "urn:uuid:<uuid-v5>" }`
   * from `SHA-256(wirePayload)` at 1 wire bit cost. Note: HL7 IPS 2.0.1 (`Bundle-uv-ips`) requires `system` when present.
   */
  identifier?: Identifier;
  /**
   * Optional document Bundle assembly instant (`Bundle.timestamp`). Expanded to an RFC 3339 instant
   * (`YYYY-MM-DD` -> `YYYY-MM-DDT00:00:00Z`) if given at date-only precision.
   * Omitted: expands `date` to an RFC 3339 instant at 1 wire bit cost.
   */
  timestamp?: FhirDate;
  /** Patient demographics (`Patient` at `resource:1`, profile `shc2-ips-patient`). Required for clinical cards. */
  patient: Patient;
  /** Authoring organization (`Organization` at `resource:2`, profile `shc2-ips-organization`, referenced by `Composition.author[0]`). Required for clinical cards. */
  author: Organization;
  /**
   * Optional custodian organization (`Organization` at `resource:3`, profile `shc2-ips-organization`,
   * referenced by `Composition.custodian`). Omitted: `Composition.custodian` references `author` (`resource:2`).
   */
  custodian?: Organization;
  /**
   * Summary authoring date or instant (`Composition.date`, and default for `Bundle.timestamp` when
   * `timestamp` is omitted). Expanded to an RFC 3339 instant (`YYYY` -> `YYYY-01-01T00:00:00Z`,
   * `YYYY-MM` -> `YYYY-MM-01T00:00:00Z`, `YYYY-MM-DD` -> `YYYY-MM-DDT00:00:00Z`). Required for clinical cards.
   */
  date: FhirDate;
  /**
   * Optional empty-section reason overrides for the three mandatory IPS sections (`allergies`,
   * `medications`, `problems`). Each field is ONLY valid when the corresponding section array is
   * omitted or empty (rejected if set on a non-empty section). Omitted empty mandatory sections
   * default to `"nilknown"` (`Nil Known`).
   */
  emptyReasons?: SectionEmptyReasons;
  /**
   * Active and historical conditions/diagnoses (`Condition`, profile `shc2-ips-condition`,
   * mandatory Composition section LOINC `11450-4` *"Problem list - Reported"*).
   * Omitted or empty: emits a section with `emptyReason` (default `nilknown`).
   * @maxItems 64
   */
  problems?: Condition[];
  /**
   * Allergies and intolerances (`AllergyIntolerance`, profile `shc2-ips-allergy-intolerance`,
   * mandatory Composition section LOINC `48765-2` *"Allergies and adverse reactions Document"*).
   * Omitted or empty: emits a section with `emptyReason` (default `nilknown`).
   * @maxItems 64
   */
  allergies?: AllergyIntolerance[];
  /**
   * Current and recent medications (`MedicationStatement` or `MedicationRequest`, profiles
   * `shc2-ips-medication-statement` / `shc2-ips-medication-request` with top-level `Medication`
   * entries where referenced; mandatory Composition section LOINC `10160-0` *"History of Medication use Narrative"*).
   * Omitted or empty: emits a section with `emptyReason` (default `nilknown`).
   * @maxItems 64
   */
  medications?: MedicationEntry[];
  /**
   * Immunization history (`Immunization`, profile `shc2-ips-immunization`, optional Composition
   * section LOINC `11369-6` *"History of Immunization note"*). Omitted or empty: section omitted.
   * @maxItems 64
   */
  immunizations?: Immunization[];
  /**
   * History of procedures (`Procedure`, profile `shc2-ips-procedure`, optional Composition
   * section LOINC `47519-4` *"History of Procedures Document"*). Omitted or empty: section omitted.
   * @maxItems 64
   */
  procedures?: Procedure[];
  /**
   * Diagnostic laboratory, pathology, and imaging results (`Observation`, profiles
   * `shc2-ips-observation-lab` and `shc2-ips-observation-radiology`, optional Composition section
   * LOINC `30954-2` *"Relevant diagnostic tests/laboratory data note"*). Omitted or empty: section omitted.
   * @maxItems 128
   */
  results?: ResultObservation[];
  /**
   * Vital signs observations (`Observation`, profile `shc2-ips-observation-vital-sign`,
   * `category = vital-signs`, optional Composition section LOINC `8716-3` *"Vital signs note"*).
   * Supports single-value vitals, dual-coded pulse oximetry (`2708-6` + `59408-5`), and multi-component
   * blood pressure (`85354-9`). Omitted or empty: section omitted.
   * @maxItems 64
   */
  vitalSigns?: VitalSignObservation[];
  /**
   * Implanted or used medical devices (each item emits a `Device` `shc2-ips-device` plus a
   * `DeviceUseStatement` `shc2-ips-device-use-statement`, optional Composition section LOINC
   * `46264-8` *"History of medical device use"*). Omitted or empty: section omitted.
   * @maxItems 32
   */
  devices?: MedicalDevice[];
  /**
   * Social history observations (`Observation`, `category = social-history`, optional Composition
   * section LOINC `29762-2` *"Social history note"*): tobacco use (LOINC `72166-2`, profile
   * `shc2-ips-observation-tobacco-use`) and alcohol use (LOINC `74013-4`, profile
   * `shc2-ips-observation-alcohol-use`). Omitted or empty: section omitted.
   * @maxItems 32
   */
  socialHistory?: SocialHistoryObservation[];
  /**
   * Pregnancy and obstetric history observations (`Observation`, `category = exam`, optional
   * Composition section LOINC `10162-6` *"History of pregnancies Narrative"*): pregnancy status
   * (LOINC `82810-3`, `shc2-ips-observation-pregnancy-status`), estimated delivery date
   * (LOINC `11778-8`/`11779-6`/`11780-4`, `shc2-ips-observation-pregnancy-edd`, automatically
   * linked via `hasMember` when paired with a status entry), and pregnancy outcome summaries
   * (`shc2-ips-observation-pregnancy-outcome`). Omitted or empty: section omitted.
   * @maxItems 32
   */
  pregnancy?: PregnancyObservation[];
  /**
   * Advance directives (`Consent`, profile `shc2-ips-consent`, `scope = consentscope|adr`,
   * optional Composition section LOINC `42348-3` *"Advance Healthcare Directives"*).
   * Omitted or empty: section omitted.
   * @maxItems 16
   */
  advanceDirectives?: AdvanceDirective[];
  /**
   * Clinical alerts and flags (`Flag`, profile `shc2-ips-flag`, fixed `status = "active"`,
   * optional Composition section LOINC `104605-1` *"Alert"*). Omitted or empty: section omitted.
   * @maxItems 32
   */
  alerts?: Alert[];
}

/**
 * Mandatory IPS Composition section `emptyReason` overrides (`http://terminology.hl7.org/CodeSystem/list-empty-reason`).
 * Each property may only be set when the corresponding mandatory section array is omitted or empty.
 */
export interface SectionEmptyReasons {
  /** Empty reason for the Allergies and Intolerances section (`48765-2`). Default when omitted: `"nilknown"`. */
  allergies?: SectionEmptyReason;
  /** Empty reason for the Medication List section (`10160-0`). Default when omitted: `"nilknown"`. */
  medications?: SectionEmptyReason;
  /** Empty reason for the Problem List section (`11450-4`). Default when omitted: `"nilknown"`. */
  problems?: SectionEmptyReason;
}

/* ── Shared FHIR R4 datatypes ── */

/**
 * FHIR R4 `Identifier` (`Bundle.identifier` and `Patient.identifier[0]`).
 */
export interface Identifier {
  /**
   * Optional identifier namespace URI (`Identifier.system`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "urn:oid:2.16.840.1.113883.3.1579.7277837785.1.300"
   */
  system?: string;
  /**
   * Identifier value (`Identifier.value`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "MRN-8841209"
   */
  value: string;
}

/**
 * FHIR R4 `HumanName` (`Patient.name[0]`).
 */
export interface HumanName {
  /**
   * Family name (`HumanName.family`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "Martinez"
   */
  family: string;
  /**
   * Given names (`HumanName.given`), `1..=8` non-empty strings of `1..=512` UTF-8 bytes each.
   * @minItems 1
   * @maxItems 8
   */
  given: string[];
}

/**
 * FHIR R4 `Address` subset carrying `country` (`Organization.address[0]`).
 */
export interface Address {
  /**
   * Country code or name (`Address.country`), `1..=64` UTF-8 bytes (typically ISO 3166-1 alpha-2).
   * @maxLength 64
   * @example "US"
   */
  country: string;
}

/**
 * FHIR R4 `Period` with `start` and/or `end`.
 *
 * Cross-field rule: At least one of `start` or `end` MUST be present (`{}` is rejected).
 */
export interface Period {
  /** Optional start date or dateTime (`Period.start`). */
  start?: FhirDate;
  /** Optional end date or dateTime (`Period.end`). */
  end?: FhirDate;
}

/**
 * FHIR R4 `Annotation` carrying free-text `text` (`MedicationStatement.note[0]`).
 */
export interface Annotation {
  /**
   * Note text (`Annotation.text`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   */
  text: string;
}

/**
 * FHIR R4 `Coding` inside a `CodeableConcept`.
 *
 * Concepts whose `(system, code)` exist in the embedded 10-table `TPK1` pack (SNOMED CT, LOINC,
 * RxNorm, ICD-10-CM, WHO ATC, EDQM, UCUM, CVX, HCPCS, HL7 IPS Absent/Unknown) pack as compact
 * table ordinals and hydrate their official display text automatically on decode. Codings outside
 * `TPK1` escape losslessly via the string pool.
 *
 * Cross-field rule: At least one of `system`, `code`, or `display` MUST be non-empty.
 */
export interface Coding {
  /**
   * Canonical CodeSystem URI (`Coding.system`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "http://snomed.info/sct"
   * @example "http://loinc.org"
   * @example "http://www.nlm.nih.gov/research/umls/rxnorm"
   */
  system?: string;
  /**
   * Code symbol within `system` (`Coding.code`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "44054006"
   */
  code?: string;
  /**
   * Optional human-readable display (`Coding.display`), `1..=512` UTF-8 bytes.
   * For in-pack `(system, code)` pairs, omitting `display` (or matching the official `TPK1`
   * display) uses zero string-pool bytes and hydrates the official `TPK1` display on decode;
   * supplying a different non-empty string preserves the custom display via `str_pool`.
   * @maxLength 512
   */
  display?: string;
}

/**
 * FHIR R4 `CodeableConcept` supporting up to 8 codings and/or free-text `text`.
 *
 * Fast path: a single in-pack `Coding` with omitted/official `display` and no `text` packs in
 * 9–24 bits (`1 + 4 + ordinal_bits`). Multi-coding, custom displays, `text`, and external codings
 * use the general path losslessly.
 *
 * Cross-field rule: At least one of non-empty `coding` or non-empty `text` MUST be present.
 */
export interface CodeableConcept {
  /**
   * Coded representations (`CodeableConcept.coding`), up to 8 entries.
   * @maxItems 8
   */
  coding?: Coding[];
  /**
   * Optional plain-text representation (`CodeableConcept.text`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   */
  text?: string;
}

/**
 * FHIR R4 `SimpleQuantity` (exact finite decimal with UCUM unit, no `comparator`).
 * Used for `Dosage.doseAndRate[0].doseQuantity` and `ObservationReferenceRange.low`/`high`.
 */
export interface SimpleQuantity {
  /**
   * Exact finite decimal value (parsed without IEEE-754 floating-point arithmetic; normalized
   * mantissa as unsigned 64-bit integer with decimal scale `0..=12`, no `-0` or trailing zeros).
   * @example 500
   */
  value: number;
  /**
   * UCUM unit code (`1..=64` UTF-8 bytes; emitted as both `SimpleQuantity.unit` and `SimpleQuantity.code`
   * under `http://unitsofmeasure.org`). Common UCUM codes in `TPK1` Table 6 pack into 12 bits;
   * all other non-empty units escape via the string pool.
   * @maxLength 64
   * @example "mg"
   */
  unit: UcumUnit;
}

/**
 * FHIR R4 `Quantity` (exact finite decimal with UCUM unit and optional `comparator`).
 * Used for `Observation.valueQuantity` and `ObservationComponent.valueQuantity`.
 */
export interface Quantity {
  /**
   * Exact finite decimal value (parsed without IEEE-754 floating-point arithmetic; normalized
   * mantissa as unsigned 64-bit integer with decimal scale `0..=12`, no `-0` or trailing zeros).
   * @example 7.4
   */
  value: number;
  /**
   * Optional FHIR quantity comparator (`Quantity.comparator`, `http://hl7.org/fhir/quantity-comparator`),
   * e.g. `">"` for eGFR `> 60` or `"<"` for viral load `< 20`. Omitted: exact value.
   */
  comparator?: QuantityComparator;
  /**
   * UCUM unit code (`1..=64` UTF-8 bytes; emitted as both `Quantity.unit` and `Quantity.code`
   * under `http://unitsofmeasure.org`).
   * @maxLength 64
   * @example "mg/dL"
   * @example "mL/min/{1.73_m2}"
   */
  unit: UcumUnit;
}

/**
 * Single `Dosage.doseAndRate` entry carrying `doseQuantity`.
 */
export interface DosageDoseAndRate {
  /** Single-administration dose quantity (`Dosage.doseAndRate[0].doseQuantity`). */
  doseQuantity: SimpleQuantity;
}

/**
 * FHIR R4 `Dosage` used on `MedicationStatement.dosage[0]` and `MedicationRequest.dosageInstruction[0]`.
 *
 * Cross-field rule: At least one of `text`, `route`, `asNeededBoolean`, or `doseAndRate` MUST be present.
 */
export interface Dosage {
  /**
   * Optional free-text dosing instructions (`Dosage.text`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "BID with meals"
   */
  text?: string;
  /** Optional administration route (`Dosage.route`), e.g. EDQM or SNOMED CT. */
  route?: CodeableConcept;
  /** Optional PRN flag (`Dosage.asNeededBoolean`). */
  asNeededBoolean?: boolean;
  /**
   * Optional single-administration dose quantity (`Dosage.doseAndRate`).
   * @minItems 1
   * @maxItems 1
   */
  doseAndRate?: DosageDoseAndRate[];
}

/**
 * FHIR R4 `Observation.referenceRange` entry on `ResultObservation`.
 *
 * Cross-field rule (`obs-3`): At least one of `low`, `high`, or `text` MUST be present.
 */
export interface ObservationReferenceRange {
  /** Optional lower reference bound (`Observation.referenceRange[0].low`). */
  low?: SimpleQuantity;
  /** Optional upper reference bound (`Observation.referenceRange[0].high`). */
  high?: SimpleQuantity;
  /**
   * Optional human-readable reference range text (`Observation.referenceRange[0].text`), `1..=128` UTF-8 bytes.
   * @maxLength 128
   * @example "< 5.7% normal"
   */
  text?: string;
}

/**
 * FHIR R4 `Observation.component` entry used on `ResultObservation` and `VitalSignObservation`
 * (e.g. Systolic `8480-6` and Diastolic `8462-4` on Blood Pressure `85354-9`).
 *
 * Cross-field rule: Exactly one of `valueQuantity`, `valueCodeableConcept`, or `valueString` MUST be set
 * (and on `VitalSignObservation`, `valueQuantity` is required).
 */
export interface ObservationComponent {
  /** Component observation code (`Observation.component[].code`), e.g. LOINC `8480-6`. */
  code: CodeableConcept;
  /** Numeric component measurement (`Observation.component[].valueQuantity`). */
  valueQuantity?: Quantity;
  /** Coded component value (`Observation.component[].valueCodeableConcept`). */
  valueCodeableConcept?: CodeableConcept;
  /**
   * Free-text component value (`Observation.component[].valueString`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   */
  valueString?: string;
  /**
   * Optional component clinical interpretation (`Observation.component[].interpretation`).
   * Fast-paths `v3-ObservationInterpretation` codes `N`/`H`/`L`/`HH`/`LL`/`A` transparently on the wire.
   * @minItems 1
   * @maxItems 1
   */
  interpretation?: CodeableConcept[];
}

/**
 * FHIR R4 `AllergyIntolerance.reaction` entry (`AllergyIntolerance.reaction[0]`).
 */
export interface AllergyReaction {
  /**
   * Clinical manifestation (`AllergyIntolerance.reaction[0].manifestation`), e.g. SNOMED CT `39579001` (Anaphylaxis).
   * @minItems 1
   * @maxItems 1
   */
  manifestation: CodeableConcept[];
  /** Optional clinical reaction severity (`AllergyIntolerance.reaction[0].severity`). */
  severity?: ReactionSeverity;
}

/* ── Patient & header metadata ── */

/**
 * Patient demographic header mapped to `Patient` (`resource:1`, profile `shc2-ips-patient`).
 */
export interface Patient {
  /**
   * Patient name (`Patient.name`).
   * @minItems 1
   * @maxItems 1
   */
  name: HumanName[];
  /** Patient date of birth (`Patient.birthDate`). */
  birthDate: FhirDate;
  /** Administrative gender (`Patient.gender`, `http://hl7.org/fhir/administrative-gender`). */
  gender: AdministrativeGender;
  /**
   * Optional patient identifier (`Patient.identifier`).
   * @minItems 1
   * @maxItems 1
   */
  identifier?: Identifier[];
}

/**
 * Healthcare organization mapped to `Organization` (`resource:2` for `author`, optional
 * `resource:3` for `custodian`, profile `shc2-ips-organization`).
 */
export interface Organization {
  /**
   * Organization display name (`Organization.name`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "Mass General Brigham Primary Care"
   */
  name: string;
  /**
   * Optional organization address carrying `country` (`Organization.address`).
   * @minItems 1
   * @maxItems 1
   */
  address?: Address[];
}

/* ── Clinical payload structures ── */

/**
 * One clinical problem or diagnosis mapped to `Condition` (profile `shc2-ips-condition`)
 * with fixed IPS 2.0.1 `category` `condition-category|problem-list-item` (*"Problem List Item"*).
 *
 * Cross-field rule (`con-4`): If `abatementDateTime` is present, `clinicalStatus` MUST be
 * `"inactive"`, `"remission"`, or `"resolved"`.
 */
export interface Condition {
  /** Condition concept (`Condition.code`), e.g., SNOMED CT and/or ICD-10-CM codings. */
  code: CodeableConcept;
  /**
   * Clinical status (`Condition.clinicalStatus`, `http://terminology.hl7.org/CodeSystem/condition-clinical`).
   * Omitted: `clinicalStatus` not emitted.
   */
  clinicalStatus?: ConditionClinicalStatus;
  /**
   * Verification status (`Condition.verificationStatus`, `http://terminology.hl7.org/CodeSystem/condition-ver-status`,
   * excluding `entered-in-error`). Omitted: `verificationStatus` not emitted.
   */
  verificationStatus?: ConditionVerificationStatus;
  /**
   * Optional condition severity (`Condition.severity`), e.g. SNOMED CT `255604002` (Mild),
   * `6736007` (Moderate severity), or `24484000` (Severe) — transparently fast-pathed into 3 bits on the wire.
   */
  severity?: CodeableConcept;
  /** Optional onset date or dateTime (`Condition.onsetDateTime`). */
  onsetDateTime?: FhirDate;
  /** Optional abatement/resolution date or dateTime (`Condition.abatementDateTime`). Requires `clinicalStatus` of `"inactive"`, `"remission"`, or `"resolved"`. */
  abatementDateTime?: FhirDate;
  /** Optional date first recorded (`Condition.recordedDate`). */
  recordedDate?: FhirDate;
}

/**
 * One allergy or intolerance mapped to `AllergyIntolerance` (profile `shc2-ips-allergy-intolerance`).
 */
export interface AllergyIntolerance {
  /** Allergen, substance, or intolerance concept (`AllergyIntolerance.code`), e.g. SNOMED CT or RxNorm. */
  code: CodeableConcept;
  /** Optional underlying mechanism (`AllergyIntolerance.type`). */
  type?: AllergyType;
  /**
   * Optional category of identified substance (`AllergyIntolerance.category`).
   * @minItems 1
   * @maxItems 1
   */
  category?: AllergyCategory[];
  /** Optional estimate of potential clinical harm (`AllergyIntolerance.criticality`). */
  criticality?: AllergyCriticality;
  /**
   * Clinical status (`AllergyIntolerance.clinicalStatus`, `http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical`).
   * Omitted: defaults to `"active"` on encode/decode (required by FHIR R4 `ait-1`).
   */
  clinicalStatus?: AllergyClinicalStatus;
  /**
   * Optional verification status (`AllergyIntolerance.verificationStatus`,
   * `http://terminology.hl7.org/CodeSystem/allergyintolerance-verification`, excluding `entered-in-error`).
   * Omitted: not emitted.
   */
  verificationStatus?: AllergyVerificationStatus;
  /** Optional onset date or dateTime (`AllergyIntolerance.onsetDateTime`). */
  onsetDateTime?: FhirDate;
  /**
   * Optional adverse reaction event (`AllergyIntolerance.reaction`).
   * @minItems 1
   * @maxItems 1
   */
  reaction?: AllergyReaction[];
}

/**
 * Discriminated union of medication entries in `medications` (`MedicationStatement` or `MedicationRequest`).
 */
export type MedicationEntry = MedicationStatementEntry | MedicationRequestEntry;

/**
 * FHIR R4 `Medication` resource (profile `shc2-ips-medication`), emitted as a top-level `Bundle`
 * entry (zero `contained` resources) referenced via `medicationReference` from a
 * `MedicationStatement` or `MedicationRequest`.
 */
export interface MedicationResource {
  /** Medication product or substance concept (`Medication.code`), e.g. RxNorm, WHO ATC, or SNOMED CT. */
  code: CodeableConcept;
  /** Optional pharmaceutical dose form (`Medication.form`), e.g. EDQM Standard Terms. */
  form?: CodeableConcept;
}

/**
 * One medication statement mapped to `MedicationStatement` (profile `shc2-ips-medication-statement`).
 *
 * Cross-field rules:
 * - **Exactly one** of `medicationCodeableConcept` or `medication` MUST be set (setting neither or both is rejected).
 *   `medicationCodeableConcept` emits an inline concept with no separate `Medication` Bundle entry;
 *   `medication` emits a top-level `Medication` Bundle entry (`shc2-ips-medication`) referenced via `medicationReference`.
 * - `effectiveDateTime` and `effectivePeriod` are mutually exclusive.
 * - When both `effectiveDateTime` and `effectivePeriod` are omitted, decode emits
 *   `_effectiveDateTime` with `data-absent-reason: unknown` per IPS 2.0.1.
 */
export interface MedicationStatementEntry {
  /** Optional resource type discriminator (`"MedicationStatement"` when omitted). */
  resourceType?: "MedicationStatement";
  /**
   * Medication statement status (`MedicationStatement.status`, excluding `entered-in-error`).
   * Omitted: defaults to `"active"` on encode/decode.
   */
  status?: MedicationStatementStatus;
  /**
   * Inline medication product or substance concept (`MedicationStatement.medicationCodeableConcept`,
   * no separate `Medication` Bundle entry). Mutually exclusive with `medication`.
   */
  medicationCodeableConcept?: CodeableConcept;
  /**
   * Referenced `Medication` resource (`MedicationStatement.medicationReference` -> top-level
   * `shc2-ips-medication` Bundle entry, zero `contained` resources). Mutually exclusive with `medicationCodeableConcept`.
   */
  medication?: MedicationResource;
  /** Optional effective point-in-time date (`MedicationStatement.effectiveDateTime`). Mutually exclusive with `effectivePeriod`. */
  effectiveDateTime?: FhirDate;
  /** Optional effective therapy period (`MedicationStatement.effectivePeriod`). Mutually exclusive with `effectiveDateTime`. */
  effectivePeriod?: Period;
  /**
   * Optional dosing instruction (`MedicationStatement.dosage`).
   * @minItems 1
   * @maxItems 1
   */
  dosage?: Dosage[];
  /**
   * Optional clinical note (`MedicationStatement.note`).
   * @minItems 1
   * @maxItems 1
   */
  note?: Annotation[];
}

/**
 * One medication order/plan mapped to `MedicationRequest` (profile `shc2-ips-medication-request`).
 *
 * Cross-field rule:
 * - **Exactly one** of `medicationCodeableConcept` or `medication` MUST be set (setting neither or both is rejected).
 *   `medicationCodeableConcept` emits an inline concept with no separate `Medication` Bundle entry;
 *   `medication` emits a top-level `Medication` Bundle entry (`shc2-ips-medication`) referenced via `medicationReference`.
 */
export interface MedicationRequestEntry {
  /** Required resource type discriminator for `MedicationRequest`. */
  resourceType: "MedicationRequest";
  /**
   * Medication request status (`MedicationRequest.status`, excluding `entered-in-error`, `cancelled`, `draft`).
   * Omitted: defaults to `"active"` on encode/decode.
   */
  status?: MedicationRequestStatus;
  /**
   * Medication request intent (`MedicationRequest.intent`).
   * Omitted: defaults to `"order"` on encode/decode.
   */
  intent?: MedicationRequestIntent;
  /**
   * Inline medication product or substance concept (`MedicationRequest.medicationCodeableConcept`,
   * no separate `Medication` Bundle entry). Mutually exclusive with `medication`.
   */
  medicationCodeableConcept?: CodeableConcept;
  /**
   * Referenced `Medication` resource (`MedicationRequest.medicationReference` -> top-level
   * `shc2-ips-medication` Bundle entry, zero `contained` resources). Mutually exclusive with `medicationCodeableConcept`.
   */
  medication?: MedicationResource;
  /** Optional prescription/order date (`MedicationRequest.authoredOn`). */
  authoredOn?: FhirDate;
  /**
   * Optional dosing instruction (`MedicationRequest.dosageInstruction`).
   * @minItems 1
   * @maxItems 1
   */
  dosageInstruction?: Dosage[];
}

/**
 * One immunization record mapped to `Immunization` (profile `shc2-ips-immunization`).
 */
export interface Immunization {
  /** Vaccine administered (`Immunization.vaccineCode`), e.g. CVX, SNOMED CT, or WHO ATC. */
  vaccineCode: CodeableConcept;
  /** Administration date or dateTime (`Immunization.occurrenceDateTime`). */
  occurrenceDateTime: FhirDate;
  /**
   * Immunization status (`Immunization.status`, excluding `entered-in-error`).
   * Omitted: defaults to `"completed"` on encode/decode.
   */
  status?: ImmunizationStatus;
  /**
   * Optional vaccine lot number (`Immunization.lotNumber`), `1..=64` UTF-8 bytes.
   * @maxLength 64
   * @example "PF8821A"
   */
  lotNumber?: string;
}

/**
 * One historical or ongoing procedure mapped to `Procedure` (profile `shc2-ips-procedure`).
 */
export interface Procedure {
  /** Procedure concept (`Procedure.code`), e.g. SNOMED CT or HCPCS. */
  code: CodeableConcept;
  /** Date or dateTime the procedure was performed (`Procedure.performedDateTime`). */
  performedDateTime: FhirDate;
  /**
   * Procedure status (`Procedure.status`, excluding `entered-in-error`).
   * Omitted: defaults to `"completed"` on encode/decode.
   */
  status?: ProcedureStatus;
}

/**
 * Shared fields across clinical `Observation` entries (`results`, `vitalSigns`, `socialHistory`, `pregnancy`).
 *
 * Cross-field rule: At most one `value[x]` property MAY be set.
 */
export interface ObservationBase {
  /** Observation test or finding concept (`Observation.code`), e.g. LOINC or SNOMED CT. */
  code: CodeableConcept;
  /** Clinical effective date or dateTime (`Observation.effectiveDateTime`). */
  effectiveDateTime: FhirDate;
  /** Optional numeric measurement with UCUM unit (`Observation.valueQuantity`). */
  valueQuantity?: Quantity;
  /** Optional coded result value (`Observation.valueCodeableConcept`). */
  valueCodeableConcept?: CodeableConcept;
  /**
   * Optional free-text result value (`Observation.valueString`), `1..=512` UTF-8 bytes (empty string rejected).
   * @maxLength 512
   */
  valueString?: string;
  /**
   * Optional clinical interpretation (`Observation.interpretation`).
   * Fast-paths `v3-ObservationInterpretation` codes `N`/`H`/`L`/`HH`/`LL`/`A` transparently on the wire.
   * @minItems 1
   * @maxItems 1
   */
  interpretation?: CodeableConcept[];
}

/**
 * Diagnostic laboratory, pathology, or radiology result (`Observation`, profiles
 * `shc2-ips-observation-lab` or `shc2-ips-observation-radiology`).
 *
 * Cross-field rules:
 * - At least one of `valueQuantity`, `valueCodeableConcept`, `valueString`, or non-empty `component` MUST be set (`ips-2`).
 * - For `category: "imaging"`, `effectiveDateTime` MUST have at least day precision (`YYYY-MM-DD`, `ips-1`).
 */
export interface ResultObservation extends ObservationBase {
  /**
   * Result observation status (`Observation.status`).
   * Omitted: defaults to `"final"` on encode/decode.
   */
  status?: ResultObservationStatus;
  /**
   * Diagnostic result sub-category: `"laboratory"` (default -> `shc2-ips-observation-lab`)
   * or `"imaging"` (-> `shc2-ips-observation-radiology`).
   */
  category?: ResultCategory;
  /**
   * Optional clinical reference range (`Observation.referenceRange`).
   * @minItems 1
   * @maxItems 1
   */
  referenceRange?: ObservationReferenceRange[];
  /**
   * Optional structured result components (`Observation.component`), up to 8 entries.
   * @maxItems 8
   */
  component?: ObservationComponent[];
}

/**
 * Vital sign observation (`Observation`, profile `shc2-ips-observation-vital-sign`, fixed `status = "final"`).
 * Supports single `valueQuantity` vitals, dual-coded pulse oximetry (`2708-6` + `59408-5`), and
 * multi-component Blood Pressure panels (`85354-9` with `8480-6` Systolic and `8462-4` Diastolic).
 *
 * Cross-field rules:
 * - At least one of `valueQuantity` or non-empty `component` MUST be present (`vs-2`).
 * - Both top-level values and component values MUST be `valueQuantity`.
 */
export interface VitalSignObservation extends ObservationBase {
  /**
   * Optional structured vital sign components (`Observation.component`), up to 8 entries (e.g. BP systolic/diastolic).
   * @maxItems 8
   */
  component?: ObservationComponent[];
}

/**
 * Social history observation (`Observation`, fixed `status = "final"`, `category = social-history`):
 * - Tobacco use: `code` includes `http://loinc.org|72166-2`, requires `valueCodeableConcept` (`shc2-ips-observation-tobacco-use`).
 * - Alcohol use: `code` includes `http://loinc.org|74013-4`, requires `valueQuantity` (`shc2-ips-observation-alcohol-use`).
 */
export interface SocialHistoryObservation extends ObservationBase {}

/**
 * Pregnancy / obstetric history observation (`Observation`, fixed `status = "final"`, `category = exam`):
 * - Pregnancy status (`http://loinc.org|82810-3`): requires `valueCodeableConcept` (`shc2-ips-observation-pregnancy-status`).
 * - Pregnancy EDD (`http://loinc.org|11778-8`, `11779-6`, or `11780-4`): requires `valueDateTime` (`shc2-ips-observation-pregnancy-edd`).
 * - Pregnancy outcome (`http://loinc.org|11636-8`, `11637-6`, `11638-4`, `11639-2`, `11640-0`, `11612-9`, `11613-7`, `11614-5`, `33065-4`): requires `valueQuantity` (`shc2-ips-observation-pregnancy-outcome`).
 */
export interface PregnancyObservation extends ObservationBase {
  /** Estimated delivery date or obstetric date/dateTime value (`Observation.valueDateTime`, required for Pregnancy EDD). */
  valueDateTime?: FhirDate;
}

/**
 * FHIR R4 `Device` resource (profile `shc2-ips-device`), emitted as a top-level `Bundle`
 * entry referenced via `DeviceUseStatement.device`.
 */
export interface DeviceResource {
  /** Device type concept (`Device.type`), e.g. SNOMED CT. */
  type: CodeableConcept;
}

/**
 * One medical device entry mapped to a paired `Device` (profile `shc2-ips-device`) and
 * `DeviceUseStatement` (profile `shc2-ips-device-use-statement`).
 *
 * Cross-field rules:
 * - `timingDateTime` and `timingPeriod` are mutually exclusive.
 * - When both are omitted, decode emits `_timingDateTime` with `data-absent-reason: unknown` per IPS 2.0.1.
 */
export interface MedicalDevice {
  /** Referenced `Device` resource (`DeviceUseStatement.device` -> top-level `shc2-ips-device` Bundle entry). */
  device: DeviceResource;
  /**
   * Device use status (`DeviceUseStatement.status`, excluding `entered-in-error`).
   * Omitted: defaults to `"active"` on encode/decode.
   */
  status?: DeviceUseStatus;
  /** Optional point-in-time date (`DeviceUseStatement.timingDateTime`). Mutually exclusive with `timingPeriod`. */
  timingDateTime?: FhirDate;
  /** Optional device use period (`DeviceUseStatement.timingPeriod`). Mutually exclusive with `timingDateTime`. */
  timingPeriod?: Period;
}

/**
 * One advance directive mapped to `Consent` (profile `shc2-ips-consent`, `scope = consentscope|adr`).
 */
export interface AdvanceDirective {
  /**
   * Advance directive category/type (`Consent.category`), e.g. SNOMED CT or LOINC.
   * @minItems 1
   * @maxItems 1
   */
  category: CodeableConcept[];
  /**
   * Directive status (`Consent.status`, `http://hl7.org/fhir/consent-state-codes`, excluding `entered-in-error`).
   * Omitted: defaults to `"active"` on encode/decode.
   */
  status?: ConsentStatus;
  /** Optional date the directive was executed (`Consent.dateTime`). */
  dateTime?: FhirDate;
  /**
   * Optional policy rule (`Consent.policyRule`).
   * Omitted: defaults to `{ text: "Advance directive on file" }` on decode (satisfies FHIR R4 `ppc-1`).
   */
  policyRule?: CodeableConcept;
}

/**
 * One clinical alert mapped to `Flag` (profile `shc2-ips-flag`, fixed `status = "active"`).
 */
export interface Alert {
  /** Alert concept (`Flag.code`), e.g. SNOMED CT or ICD-10-CM. */
  code: CodeableConcept;
  /** Optional alert effective period (`Flag.period`). */
  period?: Period;
}

/* ── Enumerations & ValueSets ── */

/** Patient administrative gender (`http://hl7.org/fhir/administrative-gender`). */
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
 * FHIR R4 Quantity comparator (`http://hl7.org/fhir/quantity-comparator`, complete FHIR R4 required ValueSet).
 * @fhir-required
 */
export type QuantityComparator =
  /** Less than. @code http://hl7.org/fhir/quantity-comparator|< */
  | "<"
  /** Less than or equal to. @code http://hl7.org/fhir/quantity-comparator|<= */
  | "<="
  /** Greater than or equal to. @code http://hl7.org/fhir/quantity-comparator|>= */
  | ">="
  /** Greater than. @code http://hl7.org/fhir/quantity-comparator|> */
  | ">";

/**
 * Mandatory IPS Composition section empty reason (`http://terminology.hl7.org/CodeSystem/list-empty-reason`),
 * bound required to `Shc2IpsEmptyReasonVS` in `shc2-ips-composition`.
 * @profile-fixed
 */
export type SectionEmptyReason =
  /** Nil Known (default when a mandatory section has 0 entries). @code http://terminology.hl7.org/CodeSystem/list-empty-reason|nilknown */
  | "nilknown"
  /** Information Unavailable. @code http://terminology.hl7.org/CodeSystem/list-empty-reason|unavailable */
  | "unavailable"
  /** Not Asked. @code http://terminology.hl7.org/CodeSystem/list-empty-reason|notasked */
  | "notasked"
  /** Closed. @code http://terminology.hl7.org/CodeSystem/list-empty-reason|closed */
  | "closed";

/** Condition clinical status (`http://terminology.hl7.org/CodeSystem/condition-clinical`). */
export type ConditionClinicalStatus =
  /** Active condition. @code http://terminology.hl7.org/CodeSystem/condition-clinical|active */
  | "active"
  /** Recurrence of a previously resolved condition. @code http://terminology.hl7.org/CodeSystem/condition-clinical|recurrence */
  | "recurrence"
  /** Relapse of a condition previously in remission. @code http://terminology.hl7.org/CodeSystem/condition-clinical|relapse */
  | "relapse"
  /** Inactive condition. @code http://terminology.hl7.org/CodeSystem/condition-clinical|inactive */
  | "inactive"
  /** Condition in remission. @code http://terminology.hl7.org/CodeSystem/condition-clinical|remission */
  | "remission"
  /** Resolved condition. @code http://terminology.hl7.org/CodeSystem/condition-clinical|resolved */
  | "resolved";

/**
 * Condition verification status (`http://terminology.hl7.org/CodeSystem/condition-ver-status`,
 * bound required to `Shc2IpsConditionVerificationStatusVS` excluding `entered-in-error`).
 * @profile-fixed
 */
export type ConditionVerificationStatus =
  /** Unconfirmed diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|unconfirmed */
  | "unconfirmed"
  /** Provisional diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|provisional */
  | "provisional"
  /** Differential diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|differential */
  | "differential"
  /** Confirmed diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|confirmed */
  | "confirmed"
  /** Refuted diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|refuted */
  | "refuted";

/** AllergyIntolerance reaction severity (`http://hl7.org/fhir/reaction-event-severity`). */
export type ReactionSeverity =
  /** Mild reaction. @code http://hl7.org/fhir/reaction-event-severity|mild */
  | "mild"
  /** Moderate reaction. @code http://hl7.org/fhir/reaction-event-severity|moderate */
  | "moderate"
  /** Severe reaction. @code http://hl7.org/fhir/reaction-event-severity|severe */
  | "severe";

/** AllergyIntolerance underlying mechanism (`http://hl7.org/fhir/allergy-intolerance-type`). */
export type AllergyType =
  /** Allergy. @code http://hl7.org/fhir/allergy-intolerance-type|allergy */
  | "allergy"
  /** Intolerance. @code http://hl7.org/fhir/allergy-intolerance-type|intolerance */
  | "intolerance";

/** AllergyIntolerance clinical status (`http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical`). */
export type AllergyClinicalStatus =
  /** Active allergy or intolerance (default when omitted). @code http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical|active */
  | "active"
  /** Inactive allergy or intolerance. @code http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical|inactive */
  | "inactive"
  /** Resolved allergy or intolerance. @code http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical|resolved */
  | "resolved";

/**
 * AllergyIntolerance verification status (`http://terminology.hl7.org/CodeSystem/allergyintolerance-verification`,
 * bound required to `Shc2IpsAllergyVerificationStatusVS` excluding `entered-in-error`).
 * @profile-fixed
 */
export type AllergyVerificationStatus =
  /** Unconfirmed allergy or intolerance. @code http://terminology.hl7.org/CodeSystem/allergyintolerance-verification|unconfirmed */
  | "unconfirmed"
  /** Confirmed allergy or intolerance. @code http://terminology.hl7.org/CodeSystem/allergyintolerance-verification|confirmed */
  | "confirmed"
  /** Refuted allergy or intolerance. @code http://terminology.hl7.org/CodeSystem/allergyintolerance-verification|refuted */
  | "refuted";

/** AllergyIntolerance substance category (`http://hl7.org/fhir/allergy-intolerance-category`). */
export type AllergyCategory =
  /** Food allergen. @code http://hl7.org/fhir/allergy-intolerance-category|food */
  | "food"
  /** Medication allergen. @code http://hl7.org/fhir/allergy-intolerance-category|medication */
  | "medication"
  /** Environmental allergen. @code http://hl7.org/fhir/allergy-intolerance-category|environment */
  | "environment"
  /** Biologic allergen. @code http://hl7.org/fhir/allergy-intolerance-category|biologic */
  | "biologic";

/** AllergyIntolerance criticality (`http://hl7.org/fhir/allergy-intolerance-criticality`). */
export type AllergyCriticality =
  /** Low risk of life-threatening reaction. @code http://hl7.org/fhir/allergy-intolerance-criticality|low */
  | "low"
  /** High risk of life-threatening reaction. @code http://hl7.org/fhir/allergy-intolerance-criticality|high */
  | "high"
  /** Unable to assess criticality. @code http://hl7.org/fhir/allergy-intolerance-criticality|unable-to-assess */
  | "unable-to-assess";

/**
 * MedicationStatement status (`http://hl7.org/fhir/CodeSystem/medication-statement-status`,
 * bound required to `Shc2IpsMedicationStatusVS` excluding `entered-in-error`).
 * @profile-fixed
 */
export type MedicationStatementStatus =
  /** Currently taking (default when omitted). @code http://hl7.org/fhir/CodeSystem/medication-statement-status|active */
  | "active"
  /** Course completed. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|completed */
  | "completed"
  /** Intended to be taken. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|intended */
  | "intended"
  /** Medication discontinued. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|stopped */
  | "stopped"
  /** Temporarily held. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|on-hold */
  | "on-hold"
  /** Status unknown. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|unknown */
  | "unknown"
  /** Medication not taken. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|not-taken */
  | "not-taken";

/**
 * MedicationRequest status (`http://hl7.org/fhir/CodeSystem/medicationrequest-status`,
 * bound required to `Shc2IpsMedicationRequestStatusVS` excluding `entered-in-error`, `cancelled`, `draft`).
 * @profile-fixed
 */
export type MedicationRequestStatus =
  /** Active order (default when omitted). @code http://hl7.org/fhir/CodeSystem/medicationrequest-status|active */
  | "active"
  /** Order on hold. @code http://hl7.org/fhir/CodeSystem/medicationrequest-status|on-hold */
  | "on-hold"
  /** Order completed. @code http://hl7.org/fhir/CodeSystem/medicationrequest-status|completed */
  | "completed"
  /** Order stopped. @code http://hl7.org/fhir/CodeSystem/medicationrequest-status|stopped */
  | "stopped"
  /** Status unknown. @code http://hl7.org/fhir/CodeSystem/medicationrequest-status|unknown */
  | "unknown";

/**
 * MedicationRequest intent (`http://hl7.org/fhir/CodeSystem/medicationrequest-intent`,
 * bound required to `Shc2IpsMedicationRequestIntentVS` in `shc2-ips-medication-request`).
 * @profile-fixed
 */
export type MedicationRequestIntent =
  /** Authorization / prescription order (default when omitted). @code http://hl7.org/fhir/CodeSystem/medicationrequest-intent|order */
  | "order"
  /** Intention to ensure something occurs without providing authorization. @code http://hl7.org/fhir/CodeSystem/medicationrequest-intent|plan */
  | "plan";

/**
 * Immunization status (`http://hl7.org/fhir/event-status`,
 * bound required to `Shc2IpsImmunizationStatusVS` excluding `entered-in-error`).
 * @profile-fixed
 */
export type ImmunizationStatus =
  /** Vaccine administered (default when omitted). @code http://hl7.org/fhir/event-status|completed */
  | "completed"
  /** Vaccine not administered. @code http://hl7.org/fhir/event-status|not-done */
  | "not-done";

/**
 * Procedure status (`http://hl7.org/fhir/event-status`,
 * bound required to `Shc2IpsProcedureStatusVS` excluding `entered-in-error`).
 * @profile-fixed
 */
export type ProcedureStatus =
  /** Preparation prior to procedure. @code http://hl7.org/fhir/event-status|preparation */
  | "preparation"
  /** Procedure currently in progress. @code http://hl7.org/fhir/event-status|in-progress */
  | "in-progress"
  /** Procedure not performed. @code http://hl7.org/fhir/event-status|not-done */
  | "not-done"
  /** Procedure temporarily suspended. @code http://hl7.org/fhir/event-status|on-hold */
  | "on-hold"
  /** Procedure terminated before completion. @code http://hl7.org/fhir/event-status|stopped */
  | "stopped"
  /** Procedure completed (default when omitted). @code http://hl7.org/fhir/event-status|completed */
  | "completed"
  /** Status unknown. @code http://hl7.org/fhir/event-status|unknown */
  | "unknown";

/**
 * Diagnostic result observation status (`http://hl7.org/fhir/observation-status`, excludes `entered-in-error`).
 * @profile-fixed
 */
export type ResultObservationStatus =
  /** Final verified result (default when omitted). @code http://hl7.org/fhir/observation-status|final */
  | "final"
  /** Preliminary / initial result. @code http://hl7.org/fhir/observation-status|preliminary */
  | "preliminary"
  /** Amended result. @code http://hl7.org/fhir/observation-status|amended */
  | "amended"
  /** Corrected result. @code http://hl7.org/fhir/observation-status|corrected */
  | "corrected";

/**
 * Diagnostic result observation category (`http://terminology.hl7.org/CodeSystem/observation-category`),
 * closed to the two IPS 2.0.1 result observation profiles (`shc2-ips-observation-lab` and `shc2-ips-observation-radiology`).
 * @profile-fixed
 */
export type ResultCategory =
  /** Laboratory or pathology result (default when omitted in `results`). @code http://terminology.hl7.org/CodeSystem/observation-category|laboratory */
  | "laboratory"
  /** Radiology or imaging result. @code http://terminology.hl7.org/CodeSystem/observation-category|imaging */
  | "imaging";

/**
 * DeviceUseStatement status (`http://hl7.org/fhir/device-statement-status`,
 * bound required to `Shc2IpsDeviceStatusVS` excluding `entered-in-error`).
 * @profile-fixed
 */
export type DeviceUseStatus =
  /** Device currently in use / implanted (default when omitted). @code http://hl7.org/fhir/device-statement-status|active */
  | "active"
  /** Device use completed / explanted. @code http://hl7.org/fhir/device-statement-status|completed */
  | "completed"
  /** Intended for future use. @code http://hl7.org/fhir/device-statement-status|intended */
  | "intended"
  /** Device use stopped. @code http://hl7.org/fhir/device-statement-status|stopped */
  | "stopped"
  /** Device use temporarily on hold. @code http://hl7.org/fhir/device-statement-status|on-hold */
  | "on-hold";

/**
 * Consent status (`http://hl7.org/fhir/consent-state-codes`,
 * bound required to `Shc2IpsConsentStatusVS` excluding `entered-in-error`) used by `AdvanceDirective.status`.
 * @profile-fixed
 */
export type ConsentStatus =
  /** Draft directive awaiting finalization. @code http://hl7.org/fhir/consent-state-codes|draft */
  | "draft"
  /** Proposed directive not yet active. @code http://hl7.org/fhir/consent-state-codes|proposed */
  | "proposed"
  /** Currently active (default when omitted). @code http://hl7.org/fhir/consent-state-codes|active */
  | "active"
  /** Rejected directive. @code http://hl7.org/fhir/consent-state-codes|rejected */
  | "rejected"
  /** Inactive / superseded directive. @code http://hl7.org/fhir/consent-state-codes|inactive */
  | "inactive";

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link (`shlink`) payload packed via `shc2_codec_kit::shlink::encode_shlink_pooled`.
 * Text fields (`url` body, custom `flag`, `label`) share the card's `str_pool` while the 32 raw key
 * bytes stay directly in the structured bit-stream so high-entropy key material never degrades pool compression.
 */
export interface ShlInput {
  /**
   * Manifest URL (`1..=512` UTF-8 bytes). Leading `"https://"` is elided into a 1-bit wire flag
   * (`1..=504` B suffix; bare `"https://"` rejected). Non-HTTPS schemes are stored verbatim.
   * @maxLength 512
   * @example "https://shl.example.org/m/8f2c9a71b4e04d3c9f1a6b2e"
   */
  url: string;
  /**
   * Exact 43-character unpadded base64url encoding of the 32-byte (256-bit) AES-256-GCM key.
   * Trailing 2 unused bits of character 42 MUST be zero.
   */
  key: Base64UrlKey;
  /**
   * Optional expiration timestamp in whole UNIX epoch seconds (canonical ULEB128 `u64`).
   * Omitted: no expiration.
   * @minimum 0
   * @example 1798761600
   */
  exp?: UnixEpochSeconds;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes; empty string rejected).
   * `"L"`, `"P"`, and `"LP"` pack in 2 bits; any other non-empty flag string escapes via `str_pool`.
   * Omitted: not emitted.
   * @maxLength 16
   * @example "L"
   * @example "LP"
   */
  flag?: string;
  /**
   * Optional human-readable label (`1..=128` UTF-8 bytes; empty string rejected).
   * Omitted: not emitted.
   * @maxLength 128
   * @example "Full Cardiology EHR Record"
   */
  label?: string;
}

/* ── Shared scalar, date & code aliases ── */

/**
 * FHIR `date` or `dateTime` string (`1..=64` UTF-8 bytes, starting with 4 ASCII digits):
 * - `YYYY`, `YYYY-MM`, or `YYYY-MM-DD` with year in `1900..=2155` pack into 10, 14, or 19 bits.
 * - Any other valid FHIR `date`/`dateTime` (e.g. `YYYY-MM-DDThh:mm:ssZ` or year outside `1900..=2155`)
 *   is stored verbatim in the string pool.
 * @maxLength 64
 * @example "2026-04-02"
 * @example "2016-03"
 * @example "2026-04-02T14:30:00Z"
 */
export type FhirDate = string;

/**
 * UCUM unit code (`http://unitsofmeasure.org`), `1..=64` UTF-8 bytes.
 * @maxLength 64
 * @example "mg/dL"
 * @example "mm[Hg]"
 */
export type UcumUnit = string;

/**
 * Canonical 43-character unpadded base64url string (`[A-Za-z0-9_-]{43}`) encoding 32 raw key bytes
 * with zero trailing padding bits.
 * @maxLength 43
 * @example "c2VjcmV0LWtleS0zMi1ieXRlcy1mb3Itc2hsLTIwMjY"
 */
export type Base64UrlKey = string;

/**
 * Non-negative integer timestamp in seconds since the Unix epoch (`1970-01-01T00:00:00Z`).
 * @minimum 0
 * @example 1798761600
 */
export type UnixEpochSeconds = number;

/* ── Helper, derived & host types (not part of codec input) ── */

/**
 * Static metadata JSON returned by `ips-full.wasm`'s `shc_info()` export (CODEC-ABI v0.2).
 * Host/ABI metadata type — NOT part of the `IpsFullModel` JSON input model.
 */
export interface CodecInfo {
  /** CODEC-ABI specification version (`"0.2"`). */
  abi: string;
  /** Codec identifier (`"ips-full"`). */
  name: string;
  /** Semantic version of the codec module (`"1.0.0"`). */
  version: string;
  /** Target FHIR version (`"4.0.1"`). */
  fhirVersion: string;
  /** Emitted FHIR `Bundle.type` (`"document"`). */
  bundleType: string;
  /** Whether the codec enforces canonical 1-to-1 wire encoding (`true`). */
  canonical: boolean;
  /** FHIR StructureDefinition profile URLs advertised by the codec. */
  profileHints: string[];
  /** Maximum WebAssembly linear memory pages (64 KiB each) required by the module (`512`). */
  maxMemoryPages: number;
  /** Whether the WASM module exports `shc_encode` (`true`). */
  hasEncode: boolean;
}
