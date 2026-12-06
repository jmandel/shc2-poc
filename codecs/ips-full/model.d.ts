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
 *   (`http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips`, HL7 IPS 2.0.1)
 * - Canonicality & exports: strictly canonical (`canonical: true`; `shc_decode` re-encodes
 *   and rejects non-canonical wire bytes); both `shc_encode` and `shc_decode` exported (`hasEncode: true`)
 * - Wire & precision: 1-byte version/presence header + `shc2_codec_kit::strpool` (`Deflate32k`,
 *   max 16,384 B uncompressed pool) + MSB-first structured bit-stream (`MAX_CARD_BYTES = 4,096`).
 *   Embedded `TPK1` pack covers 732,411 active concepts across 10 code systems (SNOMED CT US,
 *   LOINC 2.83, RxNorm 2026, ICD-10-CM 2026, WHO ATC 2025, EDQM 2025, UCUM Common, CVX,
 *   HCPCS 2025, HL7 IPS Absent/Unknown); in-pack single codings encode in 9–24 bits and
 *   hydrate official display text on decode. Exact decimal `Quantity` values (scale `0..=12`,
 *   no floating-point arithmetic).
 * - Derived artifacts: none (all clinical resources come directly from input; `Composition`
 *   XHTML section narratives and mandatory empty-section `emptyReason = nilknown` entries are
 *   deterministically generated per IPS 2.0.1).
 * - Entry type: `IpsFullModel` (clinical IPS fields only, clinical IPS + `shlink`, or `{ shlink }` only).
 *   Decoded output (`shc_decode`): bare FHIR R4 IPS Document `Bundle` (clinical only),
 *   `{ bundle, shlink }` (clinical + link), or `{ shlink }` (link only).
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Dates: `FhirDate` accepts `YYYY`, `YYYY-MM`, `YYYY-MM-DD` (packed compactly for years
 *   `1900..=2155`), or any valid FHIR `date`/`dateTime` starting with 4 ASCII digits up to
 *   64 UTF-8 bytes (e.g. `YYYY-MM-DDThh:mm:ssZ`, stored in the string pool). `Bundle.timestamp`
 *   and `Composition.date` expand `model.date` to an RFC 3339 instant (`T00:00:00Z` if no time).
 * - Absence vs explicit values & defaults: Omitted optional fields mean "not recorded" unless
 *   a FHIR-required status applies a decode-time default: `Medication.status` (`"active"`),
 *   `Immunization.status` (`"completed"`), `Procedure.status` (`"completed"`),
 *   `MedicalDevice.status` (`"active"`), `AdvanceDirective.status` (`"active"`), and
 *   `Alert.status` (`"active"`). Omitted or empty mandatory IPS sections (`allergies`,
 *   `medications`, `problems`) emit a `Composition.section` with `emptyReason = nilknown`.
 * - Coded concepts & escapes: Any `(system, code)` present in the 10-table `TPK1` pack packs
 *   as a table ordinal and hydrates its official display on decode (unless a differing non-empty
 *   custom `display` is supplied). Any coding outside `TPK1` escapes losslessly via `str_pool`.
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
 *     "family": "Martinez",
 *     "given": ["Elena"],
 *     "birthDate": "1954-08-19",
 *     "gender": "female"
 *   },
 *   "author": { "name": "Example Primary Care", "country": "US" },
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
 * Maps to a FHIR R4 `Bundle` (`type: "document"`, profile `Bundle-uv-ips`) headed by a
 * `Composition` (`resource:0`, LOINC `60591-5`), `Patient` (`resource:1`), author
 * `Organization` (`resource:2`), optional custodian `Organization` (`resource:3`), and
 * up to 12 IPS clinical sections.
 */
export interface IpsClinicalModel {
  /** Patient demographics (`Patient` at `resource:1`, profile `Patient-uv-ips`). Required for clinical cards. */
  patient: Patient;
  /** Authoring organization (`Organization` at `resource:2`, profile `Organization-uv-ips`, referenced by `Composition.author[0]`). Required for clinical cards. */
  author: Organization;
  /**
   * Optional custodian organization (`Organization` at `resource:3`, profile `Organization-uv-ips`,
   * referenced by `Composition.custodian`). Omitted: `Composition.custodian` references `author` (`resource:2`).
   */
  custodian?: Organization;
  /**
   * Summary authoring date or instant. Expanded to an RFC 3339 instant for `Bundle.timestamp`
   * and `Composition.date` (`YYYY` -> `YYYY-01-01T00:00:00Z`, `YYYY-MM` -> `YYYY-MM-01T00:00:00Z`,
   * `YYYY-MM-DD` -> `YYYY-MM-DDT00:00:00Z`). Required for clinical cards.
   */
  date: FhirDate;
  /**
   * Active and historical conditions/diagnoses (`Condition`, profile `Condition-uv-ips`,
   * mandatory Composition section LOINC `11450-4` *"Problem list - Reported"*).
   * Omitted or empty: emits a section with `"No known problems"` and `emptyReason = nilknown`.
   * @maxItems 64
   */
  problems?: Problem[];
  /**
   * Allergies and intolerances (`AllergyIntolerance`, profile `AllergyIntolerance-uv-ips`,
   * mandatory Composition section LOINC `48765-2` *"Allergies and adverse reactions Document"*).
   * Omitted or empty: emits a section with `"No known allergies"` and `emptyReason = nilknown`.
   * @maxItems 64
   */
  allergies?: Allergy[];
  /**
   * Current and recent medications (`MedicationStatement`, profile `MedicationStatement-uv-ips`,
   * mandatory Composition section LOINC `10160-0` *"History of Medication use Narrative"*).
   * Omitted or empty: emits a section with `"No known medications"` and `emptyReason = nilknown`.
   * @maxItems 64
   */
  medications?: Medication[];
  /**
   * Immunization history (`Immunization`, profile `Immunization-uv-ips`, optional Composition
   * section LOINC `11369-6` *"History of Immunization Narrative"*). Omitted or empty: section omitted.
   * @maxItems 64
   */
  immunizations?: Immunization[];
  /**
   * History of procedures (`Procedure`, profile `Procedure-uv-ips`, optional Composition
   * section LOINC `47519-4` *"History of Procedures Document"*). Omitted or empty: section omitted.
   * @maxItems 64
   */
  procedures?: Procedure[];
  /**
   * Diagnostic laboratory, pathology, imaging, and other diagnostic results (`Observation`, profiles
   * `Observation-results-laboratory-pathology-uv-ips`, `Observation-results-radiology-uv-ips`, or
   * `Observation-results-uv-ips` for custom categories; optional Composition section LOINC `30954-2`).
   * Omitted or empty: section omitted.
   * @maxItems 128
   */
  results?: ObservationEntry[];
  /**
   * Vital signs observations (`Observation`, `category = vital-signs`, optional Composition
   * section LOINC `8716-3` *"Vital signs"*). Omitted or empty: section omitted.
   * @maxItems 64
   */
  vitalSigns?: ObservationEntry[];
  /**
   * Implanted or used medical devices (each item emits a `Device` `Device-uv-ips` plus a
   * `DeviceUseStatement` `DeviceUseStatement-uv-ips`, optional Composition section LOINC
   * `46264-8` *"History of medical device use"*). Omitted or empty: section omitted.
   * @maxItems 32
   */
  devices?: MedicalDevice[];
  /**
   * Social history observations such as tobacco/alcohol use (`Observation`,
   * `category = social-history`, optional Composition section LOINC `29762-2`).
   * Omitted or empty: section omitted.
   * @maxItems 32
   */
  socialHistory?: ObservationEntry[];
  /**
   * Pregnancy and obstetric history observations (`Observation`, `category = exam`,
   * optional Composition section LOINC `10162-6` *"History of pregnancies Narrative"*).
   * Omitted or empty: section omitted.
   * @maxItems 32
   */
  pregnancy?: ObservationEntry[];
  /**
   * Advance directives (`Consent` with `scope = consentscope|adr`, optional Composition
   * section LOINC `42348-3` *"Advance directives"*). Omitted or empty: section omitted.
   * @maxItems 16
   */
  advanceDirectives?: AdvanceDirective[];
  /**
   * Clinical alerts and flags (`Flag`, profile `Flag-alert-uv-ips`, optional Composition
   * section LOINC `104605-1` *"Alert"*). Omitted or empty: section omitted.
   * @maxItems 32
   */
  alerts?: Alert[];
}

/* ── Patient & header metadata ── */

/**
 * Patient demographic header mapped to `Patient` (`resource:1`, profile
 * `http://hl7.org/fhir/uv/ips/StructureDefinition/Patient-uv-ips`).
 */
export interface Patient {
  /**
   * Patient family name (`Patient.name[0].family`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "Martinez"
   */
  family: string;
  /**
   * Patient given names (`Patient.name[0].given`), `1..=8` non-empty strings of `1..=512` UTF-8 bytes each.
   * @minItems 1
   * @maxItems 8
   */
  given: string[];
  /** Patient date of birth (`Patient.birthDate`). */
  birthDate: FhirDate;
  /** Administrative gender (`Patient.gender`, `http://hl7.org/fhir/administrative-gender`). */
  gender: AdministrativeGender;
  /**
   * Optional patient identifier value (`Patient.identifier[0].value`), `1..=512` UTF-8 bytes.
   * Omitted or empty: no `Patient.identifier` emitted.
   * @maxLength 512
   * @example "MRN-8841209"
   */
  identifier?: string;
}

/**
 * Healthcare organization mapped to `Organization` (`resource:2` for `author`, optional
 * `resource:3` for `custodian`, profile `http://hl7.org/fhir/uv/ips/StructureDefinition/Organization-uv-ips`).
 */
export interface Organization {
  /**
   * Organization display name (`Organization.name`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "Mass General Brigham Primary Care"
   */
  name: string;
  /**
   * Optional country code or name (`Organization.address[0].country`), `1..=64` UTF-8 bytes
   * (typically ISO 3166-1 alpha-2). Omitted or empty: no `Organization.address` emitted.
   * @maxLength 64
   * @example "US"
   */
  country?: string;
}

/* ── Clinical payload structures ── */

/**
 * One clinical problem or diagnosis mapped to `Condition` (profile `Condition-uv-ips`)
 * with fixed `category` LOINC `75326-9` (*"Problem"*).
 */
export interface Problem {
  /** Condition concept (`Condition.code`), e.g., SNOMED CT and/or ICD-10-CM codings. */
  code: CodeableConcept;
  /**
   * Clinical status (`Condition.clinicalStatus`, `http://terminology.hl7.org/CodeSystem/condition-clinical`).
   * Omitted: `clinicalStatus` not emitted.
   */
  clinicalStatus?: ProblemClinicalStatus;
  /**
   * Verification status (`Condition.verificationStatus`, `http://terminology.hl7.org/CodeSystem/condition-ver-status`).
   * Omitted: `verificationStatus` not emitted.
   */
  verificationStatus?: VerificationStatus;
  /**
   * Condition severity (`Condition.severity`). Fast-path keywords (`"mild"`, `"moderate"`, `"severe"`)
   * hydrate to SNOMED CT (`255604002` Mild, `6736007` Moderate, `24484000` Severe); any other
   * SNOMED severity concept or free-text representation may be supplied as a `CodeableConcept`.
   * Omitted: `severity` not emitted.
   */
  severity?: Severity | CodeableConcept;
  /** Optional onset date or dateTime (`Condition.onsetDateTime`). Omitted: not recorded. */
  onset?: FhirDate;
}

/**
 * One allergy or intolerance mapped to `AllergyIntolerance` (profile `AllergyIntolerance-uv-ips`).
 */
export interface Allergy {
  /** Allergen, substance, or intolerance concept (`AllergyIntolerance.code`), e.g. SNOMED CT or RxNorm. */
  code: CodeableConcept;
  /**
   * Clinical status (`AllergyIntolerance.clinicalStatus`,
   * `http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical`). Omitted: not emitted.
   */
  clinicalStatus?: AllergyClinicalStatus;
  /**
   * Category of identified substance (`AllergyIntolerance.category[0]`). Omitted: not emitted.
   */
  category?: AllergyCategory;
  /**
   * Estimate of potential clinical harm (`AllergyIntolerance.criticality`). Omitted: not emitted.
   */
  criticality?: AllergyCriticality;
  /**
   * Optional clinical reaction manifestation (`AllergyIntolerance.reaction[0].manifestation[0]`),
   * e.g. SNOMED CT `39579001` (Anaphylaxis). Omitted: not recorded.
   */
  reaction?: CodeableConcept;
  /**
   * Optional reaction severity (`AllergyIntolerance.reaction[0].severity`).
   * Emits a `reaction[0]` object when either `reaction` or `severity` is present. Omitted: not recorded.
   */
  severity?: Severity;
  /** Optional onset date or dateTime (`AllergyIntolerance.onsetDateTime`). Omitted: not recorded. */
  onset?: FhirDate;
}

/**
 * One medication entry mapped to `MedicationStatement` (profile `MedicationStatement-uv-ips`).
 * When `doseForm` is present, emits a contained `Medication` (`#med`, profile `Medication-uv-ips`)
 * carrying `code` and `form`, and references it via `medicationReference`.
 */
export interface Medication {
  /**
   * Medication product or substance concept (e.g. RxNorm, WHO ATC, or SNOMED CT).
   * Maps to `MedicationStatement.medicationCodeableConcept` (or contained `Medication.code` when `doseForm` is set).
   */
  code: CodeableConcept;
  /**
   * Medication statement status (`MedicationStatement.status`).
   * Omitted: defaults to `"active"` on encode/decode.
   */
  status?: MedicationStatus;
  /** Optional single-administration dose quantity (`MedicationStatement.dosage[0].doseAndRate[0].doseQuantity`). Omitted: not recorded. */
  dose?: Quantity;
  /** Optional administration route (`MedicationStatement.dosage[0].route`), e.g. EDQM or SNOMED CT. Omitted: not recorded. */
  route?: CodeableConcept;
  /**
   * Optional pharmaceutical dose form (e.g. EDQM Standard Terms). When present, wraps `code` and
   * `doseForm` in a contained `Medication` (`id: "med"`) referenced via `medicationReference`.
   * Omitted: emits `medicationCodeableConcept` directly.
   */
  doseForm?: CodeableConcept;
  /**
   * Optional free-text dosing schedule/frequency (`MedicationStatement.dosage[0].text`), `1..=512` UTF-8 bytes.
   * Omitted or empty: not recorded.
   * @maxLength 512
   * @example "BID with meals"
   */
  frequency?: string;
  /** Optional therapy start date (`MedicationStatement.effectivePeriod.start`). Omitted: not recorded. */
  start?: FhirDate;
  /**
   * Optional clinical note (`MedicationStatement.note[0].text`), `1..=512` UTF-8 bytes.
   * Omitted or empty: not recorded.
   * @maxLength 512
   */
  note?: string;
}

/**
 * One immunization record mapped to `Immunization` (profile `Immunization-uv-ips`).
 */
export interface Immunization {
  /** Vaccine administered (`Immunization.vaccineCode`), e.g. CVX, SNOMED CT, or WHO ATC. */
  vaccine: CodeableConcept;
  /** Administration date or dateTime (`Immunization.occurrenceDateTime`). */
  date: FhirDate;
  /**
   * Immunization status (`Immunization.status`).
   * Omitted: defaults to `"completed"` on encode/decode.
   */
  status?: ImmunizationStatus;
  /**
   * Optional vaccine lot number (`Immunization.lotNumber`), `1..=64` UTF-8 bytes.
   * Omitted or empty: not recorded.
   * @maxLength 64
   * @example "PF8821A"
   */
  lotNumber?: string;
}

/**
 * One historical or ongoing procedure mapped to `Procedure` (profile `Procedure-uv-ips`).
 */
export interface Procedure {
  /** Procedure concept (`Procedure.code`), e.g. SNOMED CT or HCPCS. */
  code: CodeableConcept;
  /** Date or dateTime the procedure was performed (`Procedure.performedDateTime`). */
  date: FhirDate;
  /**
   * Procedure status (`Procedure.status`).
   * Omitted: defaults to `"completed"` on encode/decode.
   */
  status?: ProcedureStatus;
}

/**
 * One clinical observation used in `results`, `vitalSigns`, `socialHistory`, and `pregnancy`.
 * Maps to `Observation` with `status: "final"` and `subject: resource:1`.
 *
 * Cross-field rule: At most one of `valueQuantity`, `valueCodeableConcept`, or `valueString`
 * MAY be set; setting more than one is rejected. Omitting all three emits an observation with no `value[x]`.
 */
export interface ObservationEntry {
  /** Observation test or finding concept (`Observation.code`), e.g. LOINC or SNOMED CT. */
  code: CodeableConcept;
  /** Clinical effective date or dateTime (`Observation.effectiveDateTime`). */
  date: FhirDate;
  /** Optional numeric measurement with UCUM unit (`Observation.valueQuantity`). Mutually exclusive with `valueCodeableConcept` and `valueString`. */
  valueQuantity?: Quantity;
  /** Optional coded result value (`Observation.valueCodeableConcept`). Mutually exclusive with `valueQuantity` and `valueString`. */
  valueCodeableConcept?: CodeableConcept;
  /**
   * Optional free-text result value (`Observation.valueString`), `1..=512` UTF-8 bytes (empty string rejected).
   * Mutually exclusive with `valueQuantity` and `valueCodeableConcept`.
   * @maxLength 512
   */
  valueString?: string;
  /**
   * Optional clinical interpretation (`Observation.interpretation[0]`). Fast-path keywords
   * (`"N"`, `"H"`, `"L"`, `"HH"`, `"LL"`, `"A"`) hydrate to `v3-ObservationInterpretation`;
   * any other interpretation coding (e.g. `POS`, `NEG`, `IND`, `DET`, `ND`, `R`, `S`, `I`) or
   * free-text `{ text }` may be supplied as a `CodeableConcept`. Omitted: not recorded.
   */
  interpretation?: ObservationInterpretation | CodeableConcept;
  /**
   * Diagnostic result sub-category (applies to the `results` section only):
   * - `"laboratory"` or omitted: emits `observation-category` = `laboratory` and profile
   *   `Observation-results-laboratory-pathology-uv-ips`.
   * - `"imaging"`: emits `observation-category` = `imaging` and profile
   *   `Observation-results-radiology-uv-ips`.
   * - Custom `CodeableConcept`: emits the provided `Observation.category[0]` verbatim (e.g. `procedure`,
   *   `exam`, `survey`, pathology, or `{ text }`) with base profile `Observation-results-uv-ips`.
   * Ignored in `vitalSigns`, `socialHistory`, and `pregnancy`, which emit fixed categories.
   */
  category?: ResultCategory | CodeableConcept;
}

/**
 * One medical device entry mapped to a paired `Device` (profile `Device-uv-ips`) and
 * `DeviceUseStatement` (profile `DeviceUseStatement-uv-ips`).
 */
export interface MedicalDevice {
  /** Device type concept (`Device.type`), e.g. SNOMED CT. */
  code: CodeableConcept;
  /**
   * Device use status (`DeviceUseStatement.status`).
   * Omitted: defaults to `"active"` on encode/decode.
   */
  status?: DeviceStatus;
  /** Optional start date of device use or implantation (`DeviceUseStatement.timingPeriod.start`). Omitted: not recorded. */
  start?: FhirDate;
}

/**
 * One advance directive mapped to `Consent` (`scope = consentscope|adr`).
 */
export interface AdvanceDirective {
  /** Advance directive category/type (`Consent.category[0]`), e.g. SNOMED CT or LOINC. */
  code: CodeableConcept;
  /**
   * Directive status (`Consent.status`, `http://hl7.org/fhir/consent-state-codes`).
   * Omitted: defaults to `"active"` on encode/decode.
   */
  status?: ConsentStatus;
  /** Optional date the directive was executed (`Consent.dateTime`). Omitted: not recorded. */
  date?: FhirDate;
  /**
   * Optional policy summary or free-text note (`Consent.policyRule.text`), `1..=512` UTF-8 bytes.
   * Omitted or empty: not recorded.
   * @maxLength 512
   */
  note?: string;
}

/**
 * One clinical alert mapped to `Flag` (profile `Flag-alert-uv-ips`).
 */
export interface Alert {
  /** Alert concept (`Flag.code`), e.g. SNOMED CT or ICD-10-CM. */
  code: CodeableConcept;
  /**
   * Flag status (`Flag.status`, `http://hl7.org/fhir/flag-status`).
   * Omitted: defaults to `"active"` on encode/decode.
   */
  status?: FlagStatus;
  /** Optional start date of the alert period (`Flag.period.start`). Omitted: not recorded. */
  start?: FhirDate;
}

/* ── Coded concepts, enumerations & escapes ── */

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
 * Exact finite decimal quantity with UCUM unit (`Quantity` with `system: "http://unitsofmeasure.org"`).
 */
export interface Quantity {
  /**
   * Exact finite decimal value (parsed without IEEE-754 floating-point arithmetic; normalized
   * mantissa as unsigned 64-bit integer with decimal scale `0..=12`, no `-0` or trailing zeros).
   * @example 7.4
   * @example 500
   */
  value: number;
  /**
   * UCUM unit code (`1..=64` UTF-8 bytes; emitted as both `Quantity.unit` and `Quantity.code`
   * under `http://unitsofmeasure.org`). Common UCUM codes in `TPK1` Table 6 pack into 12 bits;
   * all other non-empty units escape via the string pool.
   * @maxLength 64
   * @example "mg"
   * @example "mg/dL"
   * @example "mL/min/{1.73_m2}"
   */
  unit: UcumUnit;
}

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

/** Condition clinical status (`http://terminology.hl7.org/CodeSystem/condition-clinical`, full FHIR R4 required ValueSet). */
export type ProblemClinicalStatus =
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

/** Condition verification status (`http://terminology.hl7.org/CodeSystem/condition-ver-status`, full FHIR R4 required ValueSet). */
export type VerificationStatus =
  /** Unconfirmed diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|unconfirmed */
  | "unconfirmed"
  /** Provisional diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|provisional */
  | "provisional"
  /** Differential diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|differential */
  | "differential"
  /** Confirmed diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|confirmed */
  | "confirmed"
  /** Refuted diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|refuted */
  | "refuted"
  /** Entered in error. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|entered-in-error */
  | "entered-in-error";

/**
 * Three-level clinical severity used by `Problem.severity` (hydrated to SNOMED CT) and
 * `Allergy.severity` (`http://hl7.org/fhir/reaction-event-severity`).
 */
export type Severity =
  /** Mild severity (`Condition.severity` -> SNOMED `255604002`). @code http://snomed.info/sct|255604002 */
  | "mild"
  /** Moderate severity (`Condition.severity` -> SNOMED `6736007`). @code http://snomed.info/sct|6736007 */
  | "moderate"
  /** Severe severity (`Condition.severity` -> SNOMED `24484000`). @code http://snomed.info/sct|24484000 */
  | "severe";

/** AllergyIntolerance clinical status (`http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical`). */
export type AllergyClinicalStatus =
  /** Active allergy or intolerance. @code http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical|active */
  | "active"
  /** Inactive allergy or intolerance. @code http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical|inactive */
  | "inactive"
  /** Resolved allergy or intolerance. @code http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical|resolved */
  | "resolved";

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

/** MedicationStatement status (`http://hl7.org/fhir/CodeSystem/medication-statement-status`, full FHIR R4 required ValueSet). */
export type MedicationStatus =
  /** Currently taking (default when omitted). @code http://hl7.org/fhir/CodeSystem/medication-statement-status|active */
  | "active"
  /** Course completed. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|completed */
  | "completed"
  /** Statement entered in error. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|entered-in-error */
  | "entered-in-error"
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

/** Immunization status (`http://hl7.org/fhir/event-status`, full FHIR R4 `immunization-status` required ValueSet). */
export type ImmunizationStatus =
  /** Vaccine administered (default when omitted). @code http://hl7.org/fhir/event-status|completed */
  | "completed"
  /** Record entered in error. @code http://hl7.org/fhir/event-status|entered-in-error */
  | "entered-in-error"
  /** Vaccine not administered. @code http://hl7.org/fhir/event-status|not-done */
  | "not-done";

/** Procedure status (`http://hl7.org/fhir/event-status`, full FHIR R4 `event-status` required ValueSet). */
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
  /** Record entered in error. @code http://hl7.org/fhir/event-status|entered-in-error */
  | "entered-in-error"
  /** Status unknown. @code http://hl7.org/fhir/event-status|unknown */
  | "unknown";

/** Fast-path observation interpretation keywords (`http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation`). */
export type ObservationInterpretation =
  /** Normal. @code http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation|N */
  | "N"
  /** High. @code http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation|H */
  | "H"
  /** Low. @code http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation|L */
  | "L"
  /** Critical high. @code http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation|HH */
  | "HH"
  /** Critical low. @code http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation|LL */
  | "LL"
  /** Abnormal. @code http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation|A */
  | "A";

/** Fast-path diagnostic result observation category keywords (`http://terminology.hl7.org/CodeSystem/observation-category`). */
export type ResultCategory =
  /** Laboratory or pathology result (default when omitted in `results`). @code http://terminology.hl7.org/CodeSystem/observation-category|laboratory */
  | "laboratory"
  /** Radiology or imaging result. @code http://terminology.hl7.org/CodeSystem/observation-category|imaging */
  | "imaging";

/** DeviceUseStatement status (`http://hl7.org/fhir/device-statement-status`, full FHIR R4 required ValueSet). */
export type DeviceStatus =
  /** Device currently in use / implanted (default when omitted). @code http://hl7.org/fhir/device-statement-status|active */
  | "active"
  /** Device use completed / explanted. @code http://hl7.org/fhir/device-statement-status|completed */
  | "completed"
  /** Record entered in error. @code http://hl7.org/fhir/device-statement-status|entered-in-error */
  | "entered-in-error"
  /** Intended for future use. @code http://hl7.org/fhir/device-statement-status|intended */
  | "intended"
  /** Device use stopped. @code http://hl7.org/fhir/device-statement-status|stopped */
  | "stopped"
  /** Device use temporarily on hold. @code http://hl7.org/fhir/device-statement-status|on-hold */
  | "on-hold";

/** Consent status (`http://hl7.org/fhir/consent-state-codes`, full FHIR R4 required ValueSet) used by `AdvanceDirective.status`. */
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
  | "inactive"
  /** Record entered in error. @code http://hl7.org/fhir/consent-state-codes|entered-in-error */
  | "entered-in-error";

/** Flag status (`http://hl7.org/fhir/flag-status`, full FHIR R4 required ValueSet) used by `Alert.status`. */
export type FlagStatus =
  /** Currently active alert (default when omitted). @code http://hl7.org/fhir/flag-status|active */
  | "active"
  /** Inactive / resolved alert. @code http://hl7.org/fhir/flag-status|inactive */
  | "inactive"
  /** Record entered in error. @code http://hl7.org/fhir/flag-status|entered-in-error */
  | "entered-in-error";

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
  /** FHIR StructureDefinition profile URLs advertised by the codec (`["http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips"]`). */
  profileHints: string[];
  /** Maximum WebAssembly linear memory pages (64 KiB each) required by the module (`512`). */
  maxMemoryPages: number;
  /** Whether the WASM module exports `shc_encode` (`true`). */
  hasEncode: boolean;
}
