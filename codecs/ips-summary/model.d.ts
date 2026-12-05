/**
 * ips-summary model: lightweight HL7 FHIR R4 International Patient Summary (IPS) backed
 * by an embedded 8,207-concept SNOMED CT IPS Free Set, EDQM, LOINC, and IPS Absent/Unknown
 * vocabulary (~275 KB WASM).
 *
 * Normative TypeScript definition of the JSON input encoded and decoded by `ips-summary.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/ips-summary/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "document"`
 *   (`http://hl7.org/fhir/uv/ips/StructureDefinition/Bundle-uv-ips`)
 * - Canonicality & exports: strictly canonical (`canonical: true`; `shc_decode` re-encodes
 *   and rejects non-canonical wire bytes); both `shc_encode` and `shc_decode` exported (`hasEncode: true`)
 * - Wire & precision: 1-byte version/presence header + `shc2_codec_kit::strpool` (`Deflate32k`,
 *   max 16,384 B uncompressed pool) + MSB-first structured bit-stream (`MAX_CARD_BYTES = 4,096`).
 *   Embedded vocabulary covers 8,207 concepts across 4 systems (7,301 SNOMED CT IPS Free Set,
 *   710 EDQM Standard Terms, 181 LOINC, 15 HL7 IPS Absent/Unknown) with BPE-compressed display
 *   hydration and 11 domain-specific subsets (6–13 bit local indices). Built-in 31-entry UCUM
 *   unit table and 15-entry dosing-frequency table; exact tiered decimals (scale `0..=10`, no
 *   floating-point arithmetic, no scientific notation).
 * - Derived artifacts: none (all clinical resources come directly from input; `Composition`
 *   XHTML narratives and mandatory empty-section `emptyReason = nilknown` entries are
 *   deterministically generated, and `results` with vital-sign LOINC codes are auto-categorized
 *   as `vital-signs`).
 * - Entry type: `IpsSummaryModel`. Decoded output (`shc_decode`): bare FHIR R4 IPS Document `Bundle`
 *   (no embedded SMART Health Link).
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Dates: `FhirDate` accepts `YYYY`, `YYYY-MM`, `YYYY-MM-DD` (packed compactly for years
 *   `1900..=2155`), or any valid FHIR `date`/`dateTime` of `4..=64` UTF-8 bytes stored in the
 *   string pool. Within each section list, consecutive identical dates compress to a 1-bit repeat
 *   flag. `Bundle.timestamp` expands `model.date` to an RFC 3339 instant; `Composition.date`
 *   preserves `model.date` at its recorded precision.
 * - Absence vs explicit values & defaults: Omitted optional fields mean "not recorded" unless
 *   a FHIR-required status applies a decode-time default: `Medication.status` (`"active"`),
 *   `Immunization.status` (`"completed"`), `Procedure.status` (`"completed"`), and
 *   `MedicalDevice.status` (`"active"`). Omitted or empty mandatory IPS sections (`allergies`,
 *   `medications`, `problems`) emit a `Composition.section` with `emptyReason = nilknown`.
 * - Coded concepts & escapes: Single-coding concepts matching the field's primary subset encode
 *   in 7–14 bits (tag `0`); any other embedded concept encodes in 18+ bits (tag `10`); text-only
 *   concepts use tag `110`; multi-coding or external concepts (including RxNorm, WHO ATC, ICD-10,
 *   ICD-10-CM, CVX, NDC, UCUM, or custom URIs) escape losslessly via tag `111`. Embedded hits
 *   hydrate official canonical displays on decode unless overridden by a custom `display`.
 * - Ordering: Section arrays preserve input item order; `Bundle.entry[]` allocates sequential
 *   `resource:0`, `resource:1`, ... IDs in fixed IPS section order (see `MAPPING.md`).
 * - Strings & closed objects: All strings are valid UTF-8 with no embedded NUL (`0x00`) bytes
 *   and no unescaped ASCII control characters (`< 0x20`). Objects reject unknown keys, duplicate
 *   keys, and `null` values.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound
 *   arrays; `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical
 *   terminology binding (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "patient": {
 *     "family": "Lindqvist",
 *     "given": ["David"],
 *     "birthDate": "1992-01-30",
 *     "gender": "male"
 *   },
 *   "author": { "name": "Nordic Primary Care", "country": "SE" },
 *   "date": "2026-06-15",
 *   "results": [
 *     {
 *       "code": { "coding": [{ "system": "http://loinc.org", "code": "4548-4" }] },
 *       "date": "2026-04-02",
 *       "valueQuantity": { "value": 5.1, "unit": "%" },
 *       "interpretation": "N"
 *     }
 *   ]
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model for an `ips-summary` card.
 *
 * Maps to a FHIR R4 `Bundle` (`id: "ips-summary"`, `type: "document"`, profile `Bundle-uv-ips`,
 * `identifier: urn:shc2:ips-summary`) containing a `Composition` (`resource:0`, LOINC `60591-5`),
 * `Patient` (`resource:1`), author `Organization` (`resource:2`), optional custodian `Organization`
 * (`resource:3`), and up to 7 clinical sections (`allergies`, `medications`, `problems`,
 * `immunizations`, `procedures`, `results`, `devices`).
 */
export interface IpsSummaryModel {
  /** Patient demographics (`Patient` at `resource:1`, profile `Patient-uv-ips`, fixed `active: true`). */
  patient: Patient;
  /** Authoring organization (`Organization` at `resource:2`, referenced by `Composition.author[0]`). */
  author: Organization;
  /**
   * Optional custodian organization (`Organization` at `resource:3`, referenced by `Composition.custodian`).
   * Omitted: `Composition.custodian` references `author` (`resource:2`).
   */
  custodian?: Organization;
  /**
   * Summary authoring date or dateTime. Emitted verbatim into `Composition.date` and expanded to
   * an RFC 3339 instant for `Bundle.timestamp` (`T00:00:00Z` appended when no time component).
   */
  date: FhirDate;
  /**
   * Active and historical problems/diagnoses (`Condition`, profile `Condition-uv-ips`,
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
   * section LOINC `11369-6` *"History of Immunization note"*). Omitted or empty: section omitted.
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
   * Laboratory results and vital signs (`Observation`, profile `Observation-results-uv-ips`,
   * optional Composition section LOINC `30954-2` *"Relevant diagnostic tests/laboratory data note"*).
   * Entries whose primary LOINC code is one of the 16 vital-sign LOINC codes are automatically
   * categorized as `vital-signs`; all others are categorized as `laboratory`. Omitted or empty: section omitted.
   * @maxItems 128
   */
  results?: Result[];
  /**
   * Implanted or used medical devices (each item emits a paired `Device` `Device-uv-ips` and
   * `DeviceUseStatement` `DeviceUseStatement-uv-ips`, optional Composition section LOINC `46264-8`
   * *"History of medical device use"*). Omitted or empty: section omitted.
   * @maxItems 32
   */
  devices?: MedicalDevice[];
}

/* ── Patient & header metadata ── */

/**
 * Patient demographic header mapped to `Patient` (`resource:1`, profile `Patient-uv-ips`,
 * fixed `"active": true`).
 */
export interface Patient {
  /**
   * Patient family name (`Patient.name[0].family`), up to 512 UTF-8 bytes.
   * @maxLength 512
   * @example "Mercer"
   */
  family: string;
  /**
   * Patient given names (`Patient.name[0].given`), `0..=8` strings of up to 512 UTF-8 bytes each.
   * @maxItems 8
   */
  given: string[];
  /** Patient date of birth (`Patient.birthDate`). */
  birthDate: FhirDate;
  /** Administrative gender (`Patient.gender`, `http://hl7.org/fhir/administrative-gender`). */
  gender: AdministrativeGender;
  /**
   * Optional patient identifier value (`Patient.identifier[0].value`), up to 512 UTF-8 bytes.
   * Omitted: no `Patient.identifier` emitted.
   * @maxLength 512
   * @example "IPS-DEMO-6801"
   */
  identifier?: string;
}

/**
 * Healthcare organization mapped to `Organization` (`resource:2` for `author`, optional `resource:3` for `custodian`).
 */
export interface Organization {
  /**
   * Non-empty organization display name (`Organization.name`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "Northbridge General Hospital"
   */
  name: string;
  /**
   * Optional country code or name (`Organization.address[0].country`), up to 64 UTF-8 bytes
   * (typically ISO 3166-1 alpha-2). Omitted: no `Organization.address` emitted.
   * @maxLength 64
   * @example "US"
   */
  country?: string;
}

/* ── Clinical payload structures ── */

/**
 * One clinical problem or diagnosis mapped to `Condition` (profile `Condition-uv-ips`) with
 * fixed `category` `http://terminology.hl7.org/CodeSystem/condition-category|problem-list-item`.
 */
export interface Problem {
  /** Condition concept (`Condition.code`; primary wire subset: 7,301 SNOMED CT IPS Free Set concepts). */
  code: CodeableConcept;
  /**
   * Clinical status (`Condition.clinicalStatus`, `http://terminology.hl7.org/CodeSystem/condition-clinical`).
   * Omitted: `clinicalStatus` not emitted. (Fast 1-bit wire path when `active` + `confirmed` + no `severity`.)
   */
  clinicalStatus?: ProblemClinicalStatus;
  /**
   * Verification status (`Condition.verificationStatus`, `http://terminology.hl7.org/CodeSystem/condition-ver-status`).
   * Omitted: `verificationStatus` not emitted.
   */
  verificationStatus?: VerificationStatus;
  /**
   * Condition severity (`Condition.severity`), hydrated to SNOMED CT (`255604002` Mild,
   * `6736007` Moderate, `24484000` Severe). Omitted: `severity` not emitted.
   */
  severity?: Severity;
  /** Optional onset date or dateTime (`Condition.onsetDateTime`). Omitted: not recorded. */
  onset?: FhirDate;
}

/**
 * One allergy or intolerance mapped to `AllergyIntolerance` (profile `AllergyIntolerance-uv-ips`)
 * with fixed `"type": "allergy"`.
 */
export interface Allergy {
  /** Allergen or substance concept (`AllergyIntolerance.code`; primary wire subset: 243 SNOMED CT allergens). */
  code: CodeableConcept;
  /**
   * Clinical status (`AllergyIntolerance.clinicalStatus`,
   * `http://terminology.hl7.org/CodeSystem/allergyintolerance-clinical`). Omitted: not emitted.
   */
  clinicalStatus?: AllergyClinicalStatus;
  /** Category of identified substance (`AllergyIntolerance.category[0]`). Omitted: not emitted. */
  category?: AllergyCategory;
  /** Estimate of potential clinical harm (`AllergyIntolerance.criticality`). Omitted: not emitted. */
  criticality?: AllergyCriticality;
  /**
   * Optional reaction manifestation (`AllergyIntolerance.reaction[0].manifestation[0]`;
   * primary wire subset: 55 SNOMED CT reactions). Also appended in parentheses in the
   * `Composition` section narrative. Omitted: not recorded.
   */
  reaction?: CodeableConcept;
  /**
   * Optional reaction severity (`AllergyIntolerance.reaction[0].severity`).
   * Emits `reaction[0]` whenever either `reaction` or `severity` is present. Omitted: not recorded.
   */
  severity?: Severity;
  /** Optional onset date or dateTime (`AllergyIntolerance.onsetDateTime`). Omitted: not recorded. */
  onset?: FhirDate;
}

/**
 * One medication entry mapped to `MedicationStatement` (profile `MedicationStatement-uv-ips`).
 * When `doseForm` is present, embeds a contained `Medication` (`#med`, profile `Medication-uv-ips`)
 * carrying `code` and `form` and references it via `medicationReference`.
 */
export interface Medication {
  /**
   * Medication product or substance concept (primary wire subset: 406 SNOMED CT medications;
   * RxNorm, WHO ATC, and other systems escape cleanly). Maps to `medicationCodeableConcept`
   * (or contained `Medication.code` when `doseForm` is set).
   */
  code: CodeableConcept;
  /**
   * Medication statement status (`MedicationStatement.status`).
   * Omitted: emits `"active"` on decode.
   */
  status?: MedicationStatus;
  /** Optional single-administration dose quantity (`MedicationStatement.dosage[0].doseAndRate[0].doseQuantity`). Omitted: not recorded. */
  dose?: Quantity;
  /**
   * Optional administration route (`MedicationStatement.dosage[0].route`; primary wire subset:
   * 85 EDQM routes, with 1-bit repeat coding across consecutive medications). Omitted: not recorded.
   */
  route?: CodeableConcept;
  /**
   * Optional pharmaceutical dose form (primary wire subset: 625 EDQM dose forms, with 1-bit
   * repeat coding across consecutive medications). When present, wraps `code` and `doseForm` in a
   * contained `Medication` (`#med`) referenced via `medicationReference`. Omitted: emits
   * `medicationCodeableConcept` directly.
   */
  doseForm?: CodeableConcept;
  /**
   * Optional dosing frequency text (`MedicationStatement.dosage[0].text`), up to 512 UTF-8 bytes.
   * 15 common English schedules (`"once daily"`, `"twice daily"`, `"three times daily"`,
   * `"four times daily"`, `"at bedtime"`, `"every morning"`, `"as needed"`, `"once weekly"`,
   * `"every 12 hours"`, `"every 8 hours"`, `"every 6 hours"`, `"every 4 hours as needed"`,
   * `"twice daily as needed"`, `"with meals"`, `"once monthly"`) pack into 4 bits; any other string
   * escapes via `str_pool`. Omitted: not recorded.
   * @maxLength 512
   * @example "twice daily"
   */
  frequency?: string;
  /** Optional therapy start date (`MedicationStatement.effectivePeriod.start`). Omitted: not recorded. */
  start?: FhirDate;
  /**
   * Optional free-text medication note (`MedicationStatement.note[0].text`), up to 512 UTF-8 bytes.
   * Omitted: not recorded.
   * @maxLength 512
   */
  note?: string;
}

/**
 * One immunization entry mapped to `Immunization` (profile `Immunization-uv-ips`).
 */
export interface Immunization {
  /** Vaccine concept (`Immunization.vaccineCode`; primary wire subset: 243 SNOMED CT vaccines). */
  vaccine: CodeableConcept;
  /** Administration date or dateTime (`Immunization.occurrenceDateTime`). */
  date: FhirDate;
  /**
   * Immunization status (`Immunization.status`).
   * Omitted: emits `"completed"` on decode.
   */
  status?: ImmunizationStatus;
  /**
   * Optional vaccine lot number (`Immunization.lotNumber`), up to 128 UTF-8 bytes.
   * Omitted: not recorded.
   * @maxLength 128
   * @example "FL25-4419"
   */
  lotNumber?: string;
}

/**
 * One historical or ongoing procedure mapped to `Procedure` (profile `Procedure-uv-ips`).
 */
export interface Procedure {
  /** Procedure concept (`Procedure.code`; primary wire subset: 690 SNOMED CT procedures). */
  code: CodeableConcept;
  /** Date or dateTime the procedure was performed (`Procedure.performedDateTime`). */
  date: FhirDate;
  /**
   * Procedure status (`Procedure.status`).
   * Omitted: emits `"completed"` on decode.
   */
  status?: ProcedureStatus;
}

/**
 * One diagnostic lab result or vital sign mapped to `Observation` (profile `Observation-results-uv-ips`,
 * `status: "final"`, `subject: resource:1`).
 *
 * Auto-categorization: If `code.coding[0]` is a `http://loinc.org` code in the 16-code vital-signs
 * set (`85354-9`, `8480-6`, `8462-4`, `8867-4`, `9279-1`, `2708-6`, `59408-5`, `8310-5`, `8331-1`,
 * `8302-2`, `29463-7`, `39156-5`, `9843-4`, `59576-9`, `77606-2`, `8287-5`), `Observation.category`
 * is emitted as `vital-signs` (*"Vital Signs"*); otherwise `laboratory` (*"Laboratory"*).
 *
 * Cross-field rule: At most one of `valueQuantity`, `valueCodeableConcept`, or `valueString`
 * MAY be set; setting more than one is rejected.
 */
export interface Result {
  /** Observation test concept (`Observation.code`; primary wire subset: 181 embedded LOINC codes). */
  code: CodeableConcept;
  /** Clinical effective date or dateTime (`Observation.effectiveDateTime`). */
  date: FhirDate;
  /** Optional numeric measurement with UCUM unit (`Observation.valueQuantity`). Mutually exclusive with `valueCodeableConcept` and `valueString`. */
  valueQuantity?: Quantity;
  /**
   * Optional coded result value (`Observation.valueCodeableConcept`; primary wire subset: 56 embedded
   * SNOMED CT result values). Mutually exclusive with `valueQuantity` and `valueString`.
   */
  valueCodeableConcept?: CodeableConcept;
  /**
   * Optional free-text result value (`Observation.valueString`), up to 512 UTF-8 bytes.
   * Mutually exclusive with `valueQuantity` and `valueCodeableConcept`.
   * @maxLength 512
   */
  valueString?: string;
  /**
   * Optional clinical interpretation (`Observation.interpretation[0]`,
   * `http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation`). Omitted: not recorded.
   */
  interpretation?: ObservationInterpretation;
}

/**
 * One medical device entry mapped to a paired `Device` (profile `Device-uv-ips`) and
 * `DeviceUseStatement` (profile `DeviceUseStatement-uv-ips`).
 */
export interface MedicalDevice {
  /** Device type concept (`Device.type`; primary wire subset: 72 SNOMED CT medical devices). */
  code: CodeableConcept;
  /**
   * Device use status (`DeviceUseStatement.status`).
   * Omitted: emits `"active"` on decode.
   */
  status?: DeviceStatus;
  /** Optional start date of device use or implantation (`DeviceUseStatement.timingPeriod.start`). Omitted: not recorded. */
  start?: FhirDate;
}

/* ── Coded concepts, enumerations & escapes ── */

/**
 * FHIR R4 `Coding` inside a `CodeableConcept`.
 *
 * Concepts whose `(system, code)` hit the 8,207-concept embedded vocabulary (SNOMED CT IPS Free Set,
 * EDQM, LOINC, HL7 IPS Absent/Unknown) pack as compact indices and hydrate official displays on decode.
 * Concepts in other systems (4-bit built-in system IDs for RxNorm, WHO ATC, ICD-10, ICD-10-CM, CVX,
 * NDC, UCUM, or arbitrary URI via `str_pool`) escape losslessly.
 *
 * Cross-field rule: At least one of `system`, `code`, or `display` MUST be provided.
 */
export interface Coding {
  /**
   * Canonical CodeSystem URI (`Coding.system`), up to 512 UTF-8 bytes.
   * @maxLength 512
   * @example "http://snomed.info/sct"
   * @example "http://standardterms.edqm.eu"
   * @example "http://loinc.org"
   */
  system?: string;
  /**
   * Code symbol within `system` (`Coding.code`), up to 512 UTF-8 bytes.
   * @maxLength 512
   * @example "44054006"
   */
  code?: string;
  /**
   * Optional human-readable display (`Coding.display`), up to 512 UTF-8 bytes.
   * For embedded concepts, omitting `display` (or matching the canonical display) uses zero
   * string-pool bytes and hydrates the canonical display on decode; supplying a different string
   * stores and preserves the custom display via `str_pool`.
   * @maxLength 512
   */
  display?: string;
}

/**
 * FHIR R4 `CodeableConcept` carrying up to 8 codings and/or free-text `text`.
 *
 * Cross-field rule: At least one of non-empty `coding` or `text` MUST be provided.
 */
export interface CodeableConcept {
  /**
   * Coded representations (`CodeableConcept.coding`), up to 8 entries.
   * @maxItems 8
   */
  coding?: Coding[];
  /**
   * Optional plain-text representation (`CodeableConcept.text`), up to 512 UTF-8 bytes.
   * @maxLength 512
   */
  text?: string;
}

/**
 * Exact finite decimal quantity with UCUM unit (`Quantity` with `system: "http://unitsofmeasure.org"`).
 */
export interface Quantity {
  /**
   * Exact finite decimal value parsed without floating-point arithmetic (natural JSON decimal
   * `-?(0|[1-9][0-9]*)(\.[0-9]{1,10})?`; max 10 fractional digits, no scientific notation,
   * unsigned 64-bit mantissa; normalized so `-0` and trailing fractional zeros are canonicalized).
   * @example 5.1
   * @example 500
   */
  value: number;
  /**
   * UCUM unit code (up to 64 UTF-8 bytes; emitted into both `Quantity.unit` and `Quantity.code`
   * under `http://unitsofmeasure.org`). 31 common clinical UCUM units (`mg`, `ug`, `g`, `mL`, `U`,
   * `%`, `mg/dL`, `mmol/L`, `g/dL`, `mEq/L`, `mm[Hg]`, `kg`, `cm`, `/min`, `Cel`,
   * `mL/min/{1.73_m2}`, `10*3/uL`, `10*6/uL`, `U/L`, `mIU/L`, `{INR}`, `L/min`, `kg/m2`, `ug/dL`,
   * `ng/mL`, `pg/mL`, `fL`, `pg`, `umol/L`, `g/L`, `{actuation}`) pack in 5 bits; all others
   * escape via `str_pool`.
   * @maxLength 64
   * @example "mg"
   * @example "mmol/L"
   * @example "mm[Hg]"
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

/** Condition clinical status (`http://terminology.hl7.org/CodeSystem/condition-clinical`). */
export type ProblemClinicalStatus =
  /** Active condition. @code http://terminology.hl7.org/CodeSystem/condition-clinical|active */
  | "active"
  /** Resolved condition. @code http://terminology.hl7.org/CodeSystem/condition-clinical|resolved */
  | "resolved"
  /** Inactive condition. @code http://terminology.hl7.org/CodeSystem/condition-clinical|inactive */
  | "inactive"
  /** Condition in remission. @code http://terminology.hl7.org/CodeSystem/condition-clinical|remission */
  | "remission";

/** Condition verification status (`http://terminology.hl7.org/CodeSystem/condition-ver-status`). */
export type VerificationStatus =
  /** Confirmed diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|confirmed */
  | "confirmed"
  /** Provisional diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|provisional */
  | "provisional"
  /** Refuted diagnosis. @code http://terminology.hl7.org/CodeSystem/condition-ver-status|refuted */
  | "refuted";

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

/** MedicationStatement status (`http://hl7.org/fhir/CodeSystem/medication-statement-status`). */
export type MedicationStatus =
  /** Currently taking (default emitted when omitted). @code http://hl7.org/fhir/CodeSystem/medication-statement-status|active */
  | "active"
  /** Course completed. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|completed */
  | "completed"
  /** Medication discontinued. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|stopped */
  | "stopped"
  /** Intended to be taken. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|intended */
  | "intended";

/** Immunization status (`http://hl7.org/fhir/event-status`). */
export type ImmunizationStatus =
  /** Vaccine administered (default emitted when omitted). @code http://hl7.org/fhir/event-status|completed */
  | "completed"
  /** Vaccine not administered. @code http://hl7.org/fhir/event-status|not-done */
  | "not-done";

/** Procedure status (`http://hl7.org/fhir/event-status`). */
export type ProcedureStatus =
  /** Procedure completed (default emitted when omitted). @code http://hl7.org/fhir/event-status|completed */
  | "completed"
  /** Procedure currently in progress. @code http://hl7.org/fhir/event-status|in-progress */
  | "in-progress";

/** Observation interpretation code (`http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation`). */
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

/** DeviceUseStatement status (`http://hl7.org/fhir/device-statement-status`). */
export type DeviceStatus =
  /** Device currently in use / implanted (default emitted when omitted). @code http://hl7.org/fhir/device-statement-status|active */
  | "active"
  /** Device use completed / explanted. @code http://hl7.org/fhir/device-statement-status|completed */
  | "completed";

/* ── Shared scalar, date & code aliases ── */

/**
 * FHIR `date` or `dateTime` string (`4..=64` UTF-8 bytes):
 * - `YYYY`, `YYYY-MM`, or `YYYY-MM-DD` with year in `1900..=2155` pack into 10, 14, or 19 bits.
 * - Any other valid FHIR `date`/`dateTime` (e.g. `YYYY-MM-DDThh:mm:ssZ` or year outside `1900..=2155`)
 *   is stored verbatim in the string pool.
 * @maxLength 64
 * @example "2026-06-15"
 * @example "2014-05"
 * @example "2026-06-15T09:00:00Z"
 */
export type FhirDate = string;

/**
 * UCUM unit code (`http://unitsofmeasure.org`), up to 64 UTF-8 bytes.
 * @maxLength 64
 * @example "mg/dL"
 * @example "mL/min/{1.73_m2}"
 */
export type UcumUnit = string;
