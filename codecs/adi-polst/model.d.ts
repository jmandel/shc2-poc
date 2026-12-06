/**
 * adi-polst model: Advance Directives, Healthcare Proxy & Portable Medical Orders (ADI / POLST).
 *
 * Normative TypeScript definition of the JSON input encoded by `adi-polst.wasm` (`shc_encode`).
 * Published at https://lab.smarthealth.cards/codecs/adi-polst/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "document"` (aligned with PACIO ADI
 *   `hl7.fhir.us.pacio-adi`, National POLST LOINC `100821-8`, and Universal Realm ADI `PSS-2835`)
 * - Canonicality & exports: strictly canonical (`canonical: true`; `shc_decode` re-encodes
 *   and rejects non-canonical wire bytes); exports `memory`, `shc_alloc`, `shc_decode`,
 *   `shc_encode`, and `shc_info` (`hasEncode: true`, declared max memory `256` pages = `16` MiB)
 * - Wire & precision: 1-byte version/section header + `shc2-codec-kit::strpool` (`Deflate8k`,
 *   max `4,096` B uncompressed pool) + MSB-first bit-packed structured stream (`MAX_CARD_BYTES = 4,096`).
 *   All dates pack into 17-bit day offsets (`1900-01-01..=2155-12-31`); US NPIs pack into 34 bits;
 *   zero floating-point arithmetic.
 * - Derived artifacts: none (every clinical resource is emitted directly from input fields;
 *   `Composition.section[].text` XHTML narratives are deterministically generated from those fields).
 * - Entry type: `AdiPolst`. Decoded output (`shc_decode`): bare FHIR R4 Document `Bundle` when
 *   `shlink` is omitted, or `AdiPolstDecodedEnvelope` (`{ bundle, shlink }`) when `shlink` is present.
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Dates: `IsoDate` uses strict `YYYY-MM-DD` Gregorian calendar dates in `1900-01-01..=2155-12-31`.
 *   `Bundle.timestamp`, `Composition.date`, `Composition.attester[].time`, `Provenance.recorded`,
 *   and `Provenance.signature[].when` expand `YYYY-MM-DD` to `YYYY-MM-DDT00:00:00Z`.
 * - Absence vs explicit values: Omitted optional fields mean "not recorded" (never "no" or "dnr").
 *   Inside `preferences`, omitting `organDonation`, `autopsy`, or `preferredPlaceOfCare` is
 *   canonically equivalent to `"unspecified"` / `"no-preference"` and emits no FHIR resource for
 *   that dimension. Inside `attestation`, omitting `notarized` is canonically equivalent to `false`.
 * - Ordering: `proxies` preserves input order as priority order (`proxies[0]` = Priority 1 primary
 *   agent, `proxies[1]` = Priority 2 alternate, etc.). `patient.given` and `attestation.witnesses`
 *   preserve input order.
 * - Strings & closed objects: All strings are non-empty valid UTF-8 with no ASCII control
 *   characters (`< 0x20` or `0x7F`). Objects accept only the properties declared here; unknown
 *   or duplicate keys are rejected.
 * - Tags: `@minimum` / `@maximum` bound numbers inclusively; `@minItems` / `@maxItems` bound
 *   arrays; `@maxLength` bounds strings in **UTF-8 bytes**; `@code` gives the canonical
 *   terminology binding (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "patient": {
 *     "family": "Rivera",
 *     "given": ["Elena"],
 *     "birthDate": "1979-04-12"
 *   },
 *   "documentType": "advance-directive",
 *   "effectiveDate": "2026-04-01",
 *   "proxies": [
 *     {
 *       "name": "Carlos Rivera",
 *       "relationship": "spouse",
 *       "phone": "+1-617-555-0192",
 *       "scope": "full-healthcare"
 *     }
 *   ]
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model for an `adi-polst` card: emergency-ready, offline-readable Advance Directive,
 * Healthcare Proxy designation, and/or Portable Medical Orders (POLST).
 *
 * Cross-field rules:
 * - At least one of `orders`, a non-empty `proxies` array, or `preferences` MUST be present.
 * - When `reviewDate` is present, it MUST be on or after `effectiveDate`.
 *
 * Maps to a FHIR R4 Document `Bundle` headed by `Composition` (`resource:0`) and `Patient`
 * (`resource:1`), plus optional `RelatedPerson`, `Consent`, `ServiceRequest`, `Observation`,
 * `Goal`, `Practitioner`, and `Provenance` resources. When `shlink` is present, `shc_decode`
 * emits `{ bundle, shlink }`.
 */
export interface AdiPolst {
  /**
   * Patient identity (`Patient` at `resource:1`, referenced by `Composition.subject` and all
   * clinical entries). Required.
   */
  patient: AdiPatient;
  /**
   * Legal and clinical document classification; maps to `Composition.type` (LOINC `100821-8`
   * and/or `42348-3`), `Composition.title`, and `Consent.category`. Required.
   */
  documentType: AdiDocumentType;
  /**
   * Date the advance directive or POLST took effect (`YYYY-MM-DD`, `1900-01-01..=2155-12-31`).
   * Maps to `Bundle.timestamp`, `Composition.date`, `Consent.dateTime`, `Consent.provision.period.start`,
   * `ServiceRequest.authoredOn`, and `Observation.effectiveDateTime`. Required.
   */
  effectiveDate: IsoDate;
  /**
   * Optional scheduled clinical or legal review date (`YYYY-MM-DD`, `1900-01-01..=2155-12-31`).
   * Must be `>= effectiveDate`. Maps to `Consent.provision.period.end`.
   * Omitted: no review end date recorded.
   */
  reviewDate?: IsoDate;
  /**
   * Optional ISO 3166-1 / 3166-2 issuing jurisdiction code (e.g., `"US-MA"`, `"US-CA"`, `"DE"`).
   * `1..=16` UTF-8 bytes, no ASCII control characters. Maps to `Consent.policyRule.text`.
   * Omitted: not recorded.
   * @maxLength 16
   * @example "US-MA"
   * @example "US-CA"
   * @example "DE"
   */
  jurisdiction?: string;
  /**
   * Optional Portable Medical Orders (POLST) block. Maps to discrete `ServiceRequest` entries
   * grouped under `Composition.section` (`LOINC 93037-0`).
   * Omitted: no portable medical orders are recorded on this card.
   */
  orders?: PolstOrders;
  /**
   * Optional ordered list of healthcare agents / proxies (`0..=4` entries).
   * Index `0` is Priority 1 (primary agent), index `1` is Priority 2 (first alternate), etc.
   * Omitted or `[]` canonically encodes `0` proxies (no `RelatedPerson` entries emitted).
   * Each entry maps to a `RelatedPerson` resource and a `Consent.provision.actor` entry.
   * @minItems 0
   * @maxItems 4
   */
  proxies?: HealthcareProxy[];
  /**
   * Optional care experience preferences and personal values statement.
   * If provided, at least one field MUST carry a non-default value (`organDonation != "unspecified"`,
   * `autopsy != "unspecified"`, `preferredPlaceOfCare != "no-preference"`, `religiousOrCulturalNote`,
   * or `whatMattersMost`). Maps to `Observation` and `Goal` entries under `LOINC 81334-5`.
   * Omitted: not recorded.
   */
  preferences?: CarePreferences;
  /**
   * Optional patient, clinician, witness, and notary attestation metadata.
   * If provided, at least one attestation detail MUST be present (a date, clinician identity field,
   * non-empty `witnesses`, or `notarized: true`). Maps to optional `Practitioner`, `Provenance`,
   * and `Composition.attester[]`.
   * Omitted: not recorded.
   */
  attestation?: AdiAttestation;
  /**
   * Optional embedded SMART Health Link (`shlink`) pointing to the full wet-signed PDF or scanned
   * advance directive / POLST packet. When present, `shc_decode` emits `{ bundle, shlink }`.
   * Omitted: `shc_decode` emits a bare FHIR R4 Document `Bundle`.
   */
  shlink?: ShlInput;
}

/* ── Patient & header metadata ── */

/**
 * Patient demographic record (`Patient` at `resource:1`).
 * Requires `family`, `given` (`1..=4` names), and `birthDate` so emergency responders can
 * unambiguously verify identity offline.
 */
export interface AdiPatient {
  /**
   * Patient family (surname) name (`1..=64` UTF-8 bytes, no ASCII control characters).
   * Maps to `Patient.name[0].family`. Required.
   * @maxLength 64
   * @example "Okafor"
   */
  family: string;
  /**
   * Patient given names in display order (`1..=4` entries; each `1..=64` UTF-8 bytes, no ASCII
   * control characters). Maps to `Patient.name[0].given`. Required.
   * @minItems 1
   * @maxItems 4
   */
  given: string[];
  /**
   * Patient date of birth (`YYYY-MM-DD`, `1900-01-01..=2155-12-31`).
   * Maps to `Patient.birthDate`. Required.
   */
  birthDate: IsoDate;
  /**
   * Optional administrative gender (`Patient.gender`).
   * Omitted: not recorded (`Patient.gender` omitted).
   */
  gender?: AdministrativeGender;
  /**
   * Optional concise residential city and state/region (`1..=80` UTF-8 bytes, no ASCII control
   * characters). Maps to `Patient.address[0].text`.
   * Omitted: not recorded.
   * @maxLength 80
   * @example "Boston, MA"
   * @example "San Francisco, CA"
   */
  addressCityState?: string;
}

/* ── Clinical payload structures ── */

/**
 * Portable Medical Orders (POLST) actionable clinical directives.
 * Requires `cpr` and `medicalInterventions`; all remaining intervention orders are optional
 * (omitted means "not specified" rather than prohibited).
 */
export interface PolstOrders {
  /**
   * Cardiopulmonary resuscitation directive when patient has no pulse and is not breathing.
   * Maps to a `ServiceRequest` categorized with LOINC `93037-0` and `75773-2`, coded in
   * SNOMED CT (`304252001` or `304253006`) with `doNotPerform`. Required.
   */
  cpr: CprOrder;
  /**
   * Overall scope of medical interventions when patient has a pulse and/or is breathing.
   * Maps to a `ServiceRequest` categorized with LOINC `93037-0` and `75774-0`, coded with LOINC
   * answer codes (`LA22460-2` / `LA22461-0` / `LA22462-8`) and SNOMED CT where applicable. Required.
   */
  medicalInterventions: MedicalInterventionsLevel;
  /**
   * Optional endotracheal intubation / invasive mechanical ventilation directive.
   * Maps to a `ServiceRequest` coded SNOMED CT `112798008` (*Insertion of endotracheal tube*)
   * with `doNotPerform: true` when `"do-not-intubate"`.
   * Omitted: not specified.
   */
  intubation?: IntubationOrder;
  /**
   * Optional artificially administered nutrition (feeding tube / TPN) directive.
   * Maps to a `ServiceRequest` categorized with LOINC `75775-7` and coded SNOMED CT `61420007`
   * (*Tube feeding of patient*) with `doNotPerform: true` when `"none"`.
   * Omitted: not specified.
   */
  artificialNutrition?: ArtificialNutritionOrder;
  /**
   * Optional intravenous hydration directive.
   * Maps to a `ServiceRequest` coded SNOMED CT `430894005` (*Intravenous fluid therapy*)
   * with `doNotPerform: true` when `"none"`.
   * Omitted: not specified.
   */
  ivFluids?: IvFluidsOrder;
  /**
   * Optional antimicrobial / antibiotic therapy directive.
   * Maps to a `ServiceRequest` coded SNOMED CT `281789004` (*Antibiotic therapy*)
   * with `doNotPerform: true` when `"none"`.
   * Omitted: not specified.
   */
  antibiotics?: AntibioticsOrder;
  /**
   * Optional hospital transfer directive.
   * Maps to a `ServiceRequest` coded SNOMED CT `19712007` (*Patient transfer, to another health care facility*)
   * with `doNotPerform: true` when `"do-not-transfer"`.
   * Omitted: not specified.
   */
  hospitalTransfer?: HospitalTransferOrder;
  /**
   * Optional concise free-text medical order instructions (`1..=240` UTF-8 bytes, no ASCII control
   * characters). Maps to `note[0].text` on the Medical Interventions `ServiceRequest`.
   * Omitted: not recorded.
   * @maxLength 240
   * @example "Comfort medications via sublingual/SC route; call hospice RN prior to EMS."
   */
  additionalOrderText?: string;
}

/**
 * Designated healthcare agent / medical power of attorney (`RelatedPerson` and `Consent.provision.actor`).
 * Priority is determined by array position in `AdiPolst.proxies` (`1`-based).
 */
export interface HealthcareProxy {
  /**
   * Full name of the healthcare agent (`1..=96` UTF-8 bytes, no ASCII control characters).
   * Maps to `RelatedPerson.name[0].text`. Required.
   * @maxLength 96
   * @example "David Morales"
   */
  name: string;
  /**
   * Personal or legal relationship to the patient.
   * Maps to `RelatedPerson.relationship[1]` (`v3-RoleCode` or `v3-NullFlavor`). Required.
   */
  relationship: ProxyRelationship;
  /**
   * Primary reachable telephone number (`1..=32` UTF-8 bytes, no ASCII control characters).
   * Maps to `RelatedPerson.telecom[0]` (`system: "phone"`, `use: "mobile"`, `rank: 1`). Required.
   * @maxLength 32
   * @example "+1-617-555-0148"
   */
  phone: string;
  /**
   * Optional secondary or backup telephone number (`1..=32` UTF-8 bytes, no ASCII control characters).
   * Maps to `RelatedPerson.telecom` (`system: "phone"`, `use: "home"`, `rank: 2`).
   * Omitted: not recorded.
   * @maxLength 32
   * @example "+1-617-555-0199"
   */
  alternatePhone?: string;
  /**
   * Optional email address (`1..=96` UTF-8 bytes, no ASCII control characters).
   * Maps to `RelatedPerson.telecom` (`system: "email"`).
   * Omitted: not recorded.
   * @maxLength 96
   * @example "david.morales@example.org"
   */
  email?: string;
  /**
   * Decision-making scope granted to this healthcare agent.
   * Maps to `RelatedPerson.relationship[0].text` and `Consent.provision.actor[].role.text`. Required.
   */
  scope: ProxyScope;
}

/**
 * Patient care experience preferences, anatomical gift choices, and personal values statement.
 * Maps to `Observation` and `Goal` entries under `Composition.section` (`LOINC 81334-5`).
 */
export interface CarePreferences {
  /**
   * Organ and tissue donation preference (`Observation`, LOINC `75781-5`).
   * Omitted or `"unspecified"`: no organ donation `Observation` is emitted.
   */
  organDonation?: OrganDonationPreference;
  /**
   * Autopsy preference (`Observation`, LOINC `75782-3`).
   * Omitted or `"unspecified"`: no autopsy `Observation` is emitted.
   */
  autopsy?: AutopsyPreference;
  /**
   * Preferred setting for serious-illness or end-of-life care (`Observation`, LOINC `81365-9`).
   * Omitted or `"no-preference"`: no preferred-place `Observation` is emitted.
   */
  preferredPlaceOfCare?: PreferredPlaceOfCare;
  /**
   * Optional religious, spiritual, or cultural care note (`1..=240` UTF-8 bytes, no ASCII control
   * characters). Maps to an `Observation` (`LOINC 81336-0`) with `valueString`.
   * Omitted: not recorded.
   * @maxLength 240
   * @example "Catholic: please notify parish priest for Anointing of the Sick."
   */
  religiousOrCulturalNote?: string;
  /**
   * Optional concise personal values / "what matters most" statement (`1..=280` UTF-8 bytes,
   * no ASCII control characters). Maps to a `Goal` (`LOINC 81334-5`) with `description.text`.
   * Omitted: not recorded.
   * @maxLength 280
   * @example "Being comfortable at home surrounded by family and able to recognize loved ones."
   */
  whatMattersMost?: string;
}

/**
 * Execution, clinician order signature, witness, and notarization attestation metadata.
 * Maps to optional `Practitioner` (when any clinician identity field is set), `Provenance`,
 * and `Composition.attester[]`.
 */
export interface AdiAttestation {
  /**
   * Optional date the patient (or legal representative) signed the document (`YYYY-MM-DD`).
   * Maps to `Composition.attester` (`mode: "personal"`), `Consent.performer`, and
   * `Provenance.signature` (ASTM `1.2.840.10065.1.12.1.1`).
   * Omitted: not recorded.
   */
  patientSignedDate?: IsoDate;
  /**
   * Optional signing clinician full name (`1..=96` UTF-8 bytes, no ASCII control characters).
   * Maps to `Practitioner.name[0].text`.
   * Omitted: not recorded.
   * @maxLength 96
   * @example "Dr. Priya Nair"
   */
  clinicianName?: string;
  /**
   * Optional signing clinician credential / role (`Practitioner.qualification[0]`, `v2-0360`).
   * Omitted: not recorded.
   */
  clinicianRole?: ClinicianRole;
  /**
   * Optional 10-digit US National Provider Identifier (`http://hl7.org/fhir/sid/us-npi`).
   * Encoded as an exact 34-bit unsigned integer (`0..=9999999999`).
   * Maps to `Practitioner.identifier[0].value`.
   * Omitted: not recorded.
   */
  clinicianNpi?: NpiNumber;
  /**
   * Optional signing clinician contact telephone (`1..=32` UTF-8 bytes, no ASCII control characters).
   * Maps to `Practitioner.telecom[0].value`.
   * Omitted: not recorded.
   * @maxLength 32
   * @example "+1-617-555-0100"
   */
  clinicianPhone?: string;
  /**
   * Optional date the clinician signed the portable medical orders (`YYYY-MM-DD`).
   * Maps to `Composition.attester` (`mode: "professional"`, when clinician identity is present)
   * and `Provenance.signature` (ASTM `1.2.840.10065.1.12.1.5`).
   * Omitted: not recorded.
   */
  clinicianSignedDate?: IsoDate;
  /**
   * Optional witness names (`0..=2` entries; each `1..=96` UTF-8 bytes, no ASCII control characters).
   * Maps to `Provenance.agent[]` (`code: "attester"`).
   * Omitted or `[]`: no witnesses recorded.
   * @minItems 0
   * @maxItems 2
   */
  witnesses?: string[];
  /**
   * Whether the advance directive was notarized.
   * `true` emits `Provenance.activity` with `v3-ActCode|NOTARIZE`.
   * Omitted or `false`: not notarized.
   */
  notarized?: boolean;
}

/* ── Coded concepts, enumerations & escapes ── */

/**
 * Standard FHIR R4 `Coding` carried inside a `CodeableConcept` escape hatch.
 *
 * Cross-field rule: At least one of `system`, `code`, or `display` MUST be present.
 * Never invent fake code-system URIs; use `{ text }` on `CodeableConcept` when no real
 * terminology system applies, and include offline-readable `display` whenever available.
 */
export interface Coding {
  /**
   * Code system URI (e.g., `"http://loinc.org"`, `"http://snomed.info/sct"`,
   * `"http://terminology.hl7.org/CodeSystem/v3-RoleCode"`), `1..=128` UTF-8 bytes.
   * @maxLength 128
   * @example "http://terminology.hl7.org/CodeSystem/v3-RoleCode"
   */
  system?: string;
  /**
   * Code symbol within `system`, `1..=64` UTF-8 bytes.
   * @maxLength 64
   * @example "GRNDCHILD"
   */
  code?: string;
  /**
   * Human-readable offline display label, `1..=128` UTF-8 bytes.
   * @maxLength 128
   * @example "grandchild"
   */
  display?: string;
}

/**
 * Standard FHIR R4 `CodeableConcept` escape hatch accepted on every clinical/legal coded field
 * when a real-world concept falls outside the codec's compact built-in keyword table.
 *
 * Wire encoding: signalled by the field's highest sentinel code point (`2^k - 1`), followed by
 * `ncodings` (`3` bits, `0..=4`), `has_text` (`1` bit), per-coding `(has_system, has_code, has_display)`
 * flags, and pooled UTF-8 strings. Built-in keywords pay zero `CodeableConcept` wire overhead.
 *
 * Cross-field rule: At least one of non-empty `coding` (`1..=4` entries) or non-empty `text`
 * MUST be present. When `coding` is present, it MUST contain at least 1 entry.
 */
export interface CodeableConcept {
  /**
   * Optional coded representations (`1..=4` entries when present; omit when absent).
   * @minItems 1
   * @maxItems 4
   */
  coding?: Coding[];
  /**
   * Optional human-readable text preserved offline (`1..=240` UTF-8 bytes, no ASCII control
   * characters).
   * @maxLength 240
   * @example "Corneas and kidneys only"
   */
  text?: string;
}

/**
 * Document classification (`Composition.type` LOINC binding & `Consent.category`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., MOLST, MOST, Living Will,
 * Psychiatric / Mental Health Advance Directive, Pediatric POLST, or `{ text }`).
 */
export type AdiDocumentType =
  /** Portable Medical Orders / National POLST form. @code http://loinc.org|100821-8 */
  | "polst"
  /** Advance healthcare directive / living will / healthcare proxy. @code http://loinc.org|42348-3 */
  | "advance-directive"
  /** Combined advance healthcare directive and POLST orders. @code http://loinc.org|100821-8 */
  | "combined"
  /** Custom coded or free-text document classification (emitted directly as `Composition.type` and in `Consent.category`). */
  | CodeableConcept;

/** FHIR R4 administrative gender (`http://hl7.org/fhir/administrative-gender`). */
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
 * POLST Section A cardiopulmonary resuscitation order (LOINC `75773-2`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., chemical-only CPR,
 * jurisdiction-specific resuscitation clauses).
 */
export type CprOrder =
  /** Attempt resuscitation / CPR (Full Code; `doNotPerform: false`). @code http://snomed.info/sct|304252001 */
  | "attempt-cpr"
  /** Do Not Attempt Resuscitation / Allow Natural Death (`doNotPerform: true`). @code http://snomed.info/sct|304253006 */
  | "dnr"
  /** Custom coded or free-text CPR directive (emitted as `ServiceRequest.code`; `doNotPerform` omitted). */
  | CodeableConcept;

/**
 * POLST Section B medical interventions level (LOINC `75774-0`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., state-specific MOLST tiers).
 */
export type MedicalInterventionsLevel =
  /** Full treatment including ICU, intubation, and life-prolonging interventions. @code http://loinc.org|LA22460-2 */
  | "full-treatment"
  /** Selective treatment (medical therapies, IV fluids, antibiotics; avoid invasive ICU measures). @code http://loinc.org|LA22461-0 */
  | "selective-treatment"
  /** Comfort-focused treatment prioritizing symptom relief and dignity (`SNOMED 133918004`). @code http://snomed.info/sct|133918004 */
  | "comfort-focused"
  /** Custom coded or free-text medical interventions level (emitted as `ServiceRequest.code`). */
  | CodeableConcept;

/**
 * Endotracheal intubation / invasive mechanical ventilation directive (`SNOMED 112798008`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., noninvasive BiPAP/CPAP-only).
 */
export type IntubationOrder =
  /** Intubation and mechanical ventilation allowed (`doNotPerform: false`). @code http://snomed.info/sct|112798008 */
  | "allowed"
  /** Time-limited trial of intubation/ventilation only (`doNotPerform: false`). @code http://snomed.info/sct|112798008 */
  | "trial-only"
  /** Do Not Intubate (DNI; `doNotPerform: true`). @code http://snomed.info/sct|112798008 */
  | "do-not-intubate"
  /** Custom coded or free-text airway/ventilation order detail (emitted in `ServiceRequest.orderDetail[0]`). */
  | CodeableConcept;

/**
 * Artificially administered nutrition directive (LOINC `75775-7`, `SNOMED 61420007`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., PEG-only, NG-prohibited).
 */
export type ArtificialNutritionOrder =
  /** Long-term artificial nutrition allowed (`doNotPerform: false`). @code http://snomed.info/sct|61420007 */
  | "long-term"
  /** Defined trial period of artificial nutrition only (`doNotPerform: false`). @code http://snomed.info/sct|61420007 */
  | "trial-only"
  /** No artificially administered nutrition (`doNotPerform: true`). @code http://snomed.info/sct|61420007 */
  | "none"
  /** Custom coded or free-text artificial nutrition order detail (emitted in `ServiceRequest.orderDetail[0]`). */
  | CodeableConcept;

/**
 * Intravenous fluid therapy directive (`SNOMED 430894005`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., subcutaneous hypodermoclysis only).
 */
export type IvFluidsOrder =
  /** IV fluids allowed as clinically indicated (`doNotPerform: false`). @code http://snomed.info/sct|430894005 */
  | "allowed"
  /** IV fluids only if needed for comfort (`doNotPerform: false`). @code http://snomed.info/sct|430894005 */
  | "comfort-only"
  /** No IV fluids (`doNotPerform: true`). @code http://snomed.info/sct|430894005 */
  | "none"
  /** Custom coded or free-text hydration order detail (emitted in `ServiceRequest.orderDetail[0]`). */
  | CodeableConcept;

/**
 * Antibiotic therapy directive (`SNOMED 281789004`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., oral antibiotics only).
 */
export type AntibioticsOrder =
  /** Full antibiotic treatment as indicated (`doNotPerform: false`). @code http://snomed.info/sct|281789004 */
  | "full"
  /** Antibiotics only if needed to promote comfort (`doNotPerform: false`). @code http://snomed.info/sct|281789004 */
  | "comfort-only"
  /** No antibiotics (`doNotPerform: true`). @code http://snomed.info/sct|281789004 */
  | "none"
  /** Custom coded or free-text antimicrobial order detail (emitted in `ServiceRequest.orderDetail[0]`). */
  | CodeableConcept;

/**
 * Hospital transfer directive (`SNOMED 19712007`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., transfer only for hip fracture).
 */
export type HospitalTransferOrder =
  /** Transfer to hospital if clinically indicated (`doNotPerform: false`). @code http://snomed.info/sct|19712007 */
  | "transfer-if-needed"
  /** Transfer to hospital only if comfort needs cannot be met locally (`doNotPerform: false`). @code http://snomed.info/sct|19712007 */
  | "comfort-only-transfer"
  /** Do not transfer to hospital (`doNotPerform: true`). @code http://snomed.info/sct|19712007 */
  | "do-not-transfer"
  /** Custom coded or free-text transfer order detail (emitted in `ServiceRequest.orderDetail[0]`). */
  | CodeableConcept;

/**
 * Personal or legal relationship of a healthcare proxy (`v3-RoleCode` / `v3-NullFlavor`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., exact `v3-RoleCode`
 * `GRNDCHILD`, `NIECE`, `NBOR`, or `{ text: "Pastor" }` instead of lossy bare `"other"`).
 */
export type ProxyRelationship =
  /** Spouse. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|SPS */
  | "spouse"
  /** Child. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|CHILD */
  | "child"
  /** Parent. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|PRN */
  | "parent"
  /** Sibling. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|SIB */
  | "sibling"
  /** Domestic partner. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|DOMPART */
  | "domestic-partner"
  /** Unrelated friend. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|FRND */
  | "friend"
  /** Attorney / legal representative. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|POWATT */
  | "attorney"
  /** Court-appointed or legal guardian. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|GUARD */
  | "guardian"
  /** Other relationship. @code http://terminology.hl7.org/CodeSystem/v3-NullFlavor|OTH */
  | "other"
  /** Custom coded or free-text relationship (emitted directly as `RelatedPerson.relationship[1]`). */
  | CodeableConcept;

/**
 * Authority scope granted to a healthcare proxy (`v3-RoleCode|HPOWATT`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., psychiatric-only proxy,
 * co-agents acting jointly, or pediatric surrogate scope).
 */
export type ProxyScope =
  /** Full healthcare decision-making authority when patient lacks capacity. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|HPOWATT */
  | "full-healthcare"
  /** End-of-life and life-sustaining treatment decisions only. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|HPOWATT */
  | "end-of-life-only"
  /** Full healthcare authority explicitly including mental health treatment decisions. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|HPOWATT */
  | "mental-health-included"
  /** Custom coded or free-text authority scope (emitted in `Consent.provision.actor[].role` and `RelatedPerson.relationship[0].text`). */
  | CodeableConcept;

/**
 * Organ and tissue donation preference (LOINC `75781-5`).
 *
 * To specify exact organs or tissues (e.g., corneas and kidneys only, or research/whole-body donation),
 * pass a `CodeableConcept` such as `{ coding: [{ system: "http://snomed.info/sct", code: "105461009", display: "Organ donor" }], text: "Corneas and kidneys only" }`
 * or `{ text: "Corneas and kidneys only" }` rather than bare `"yes-specified"`.
 */
export type OrganDonationPreference =
  /** Donate any needed organs or tissues. @code http://snomed.info/sct|105461009 */
  | "yes-any"
  /** Donate specified organs or tissues only (use `CodeableConcept` when naming specific organs/tissues). @code http://snomed.info/sct|105461009 */
  | "yes-specified"
  /** Refuses organ or tissue donation. @code http://snomed.info/sct|160654005 */
  | "no"
  /** Not specified (canonically equivalent to omitting `organDonation`). */
  | "unspecified"
  /** Custom coded or free-text organ/tissue donation specification (emitted as `Observation.valueCodeableConcept`). */
  | CodeableConcept;

/**
 * Post-mortem autopsy preference (LOINC `75782-3`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., brain-only autopsy for research).
 */
export type AutopsyPreference =
  /** Autopsy permitted if requested by family or clinicians. */
  | "allowed"
  /** Autopsy not wanted unless legally mandated. */
  | "not-wanted"
  /** Not specified (canonically equivalent to omitting `autopsy`). */
  | "unspecified"
  /** Custom coded or free-text autopsy preference (emitted as `Observation.valueCodeableConcept`). */
  | CodeableConcept;

/**
 * Preferred location of care (LOINC `81365-9`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., skilled nursing facility,
 * assisted living, or family member's home).
 */
export type PreferredPlaceOfCare =
  /** Home. */
  | "home"
  /** Hospice facility or inpatient hospice unit. */
  | "hospice"
  /** Acute hospital setting. */
  | "hospital"
  /** No stated preference (canonically equivalent to omitting `preferredPlaceOfCare`). */
  | "no-preference"
  /** Custom coded or free-text preferred care setting (emitted as `Observation.valueCodeableConcept`). */
  | CodeableConcept;

/**
 * Signing clinician credential (`http://terminology.hl7.org/CodeSystem/v2-0360`).
 * Accepts a compact built-in keyword or a `CodeableConcept` escape (e.g., `DO`, `RN`, `APRN`,
 * `CNS`, `CNM`, `MBBS`, `LCSW`).
 */
export type ClinicianRole =
  /** Physician (MD or DO). @code http://terminology.hl7.org/CodeSystem/v2-0360|MD */
  | "md-do"
  /** Nurse Practitioner (NP). @code http://terminology.hl7.org/CodeSystem/v2-0360|NP */
  | "np"
  /** Physician Assistant (PA). @code http://terminology.hl7.org/CodeSystem/v2-0360|PA */
  | "pa"
  /** Custom coded or free-text clinician credential (emitted directly as `Practitioner.qualification[0].code`). */
  | CodeableConcept;

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link (`shlink`) referencing an encrypted full wet-signed PDF, scanned
 * advance directive packet, or hosted FHIR document manifest.
 *
 * Wire encoding (`shc2-codec-kit::shlink`): strips `https://` with a 1-bit flag, packs the
 * 43-character base64url `key` into 32 raw bytes in the structured bitstream, encodes `"L"`,
 * `"P"`, and `"LP"` flags in 2 bits, and pools URL body, custom flag, and label strings.
 */
export interface ShlInput {
  /**
   * Manifest URL (`1..=512` UTF-8 bytes, no ASCII control characters).
   * Leading `"https://"` is elided via a 1-bit wire flag. Required.
   * @maxLength 512
   * @example "https://shl.example.org/manifest/adi-8f2a9c"
   */
  url: string;
  /**
   * 256-bit symmetric decryption key encoded as 43 unpadded base64url characters (`[A-Za-z0-9_-]`)
   * with canonical zero trailing padding bits. Required.
   */
  key: Base64UrlKey;
  /**
   * Optional link expiration timestamp in whole Unix epoch seconds (unsigned 64-bit integer).
   * Omitted: link does not carry an explicit expiration timestamp.
   * @minimum 0
   * @example 1893456000
   */
  exp?: UnixEpochSeconds;
  /**
   * Optional SMART Health Link flag string (`1..=16` UTF-8 bytes, no ASCII control characters).
   * Shorthands `"L"`, `"P"`, and `"LP"` pack in 2 bits; any other flag is pooled.
   * Omitted: no flag set.
   * @maxLength 16
   * @example "L"
   * @example "P"
   * @example "LP"
   */
  flag?: string;
  /**
   * Optional human-readable link label (`1..=128` UTF-8 bytes, no ASCII control characters).
   * Omitted: no label set.
   * @maxLength 128
   * @example "Signed MA MOLST & Health Care Proxy PDF"
   */
  label?: string;
}

/* ── Shared scalar, date & code aliases ── */

/**
 * Strict Gregorian calendar date formatted `YYYY-MM-DD` in `1900-01-01..=2155-12-31`.
 * Encoded as a 17-bit integer day offset since `1900-01-01` (`0..=93501`).
 * @maxLength 10
 * @example "2026-04-15"
 * @example "1942-11-03"
 */
export type IsoDate = string;

/**
 * Exact 10-digit US National Provider Identifier (`http://hl7.org/fhir/sid/us-npi`), ASCII digits
 * only (`0000000000`..`9999999999`), packed into 34 bits on the wire.
 * @maxLength 10
 * @example "1234567893"
 */
export type NpiNumber = string;

/**
 * 43-character unpadded base64url representation of a 32-byte (256-bit) SMART Health Link key.
 * @maxLength 43
 * @example "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
 */
export type Base64UrlKey = string;

/**
 * Whole non-negative Unix epoch timestamp in seconds (`0..=2^64-1`, encoded as ULEB128).
 * @minimum 0
 * @example 1893456000
 */
export type UnixEpochSeconds = number;

/* ── Helper, derived & host types (not part of codec input) ── */

/**
 * Minimal structural typing of a decoded FHIR R4 Document `Bundle` returned by `adi-polst.wasm`.
 * Not accepted as `shc_encode` input.
 */
export interface AdiPolstFhirBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Always `"document"`. */
  type: "document";
  /** Document timestamp (`<effectiveDate>T00:00:00Z`). */
  timestamp: string;
  /** Sequential `resource:N` bundle entries starting with `Composition` (`resource:0`) and `Patient` (`resource:1`). */
  entry: Array<{
    /** Sequential local URI `"resource:0"`, `"resource:1"`, ... */
    fullUrl: string;
    /** FHIR R4 resource body. */
    resource: Record<string, unknown>;
  }>;
}

/**
 * Card contents object emitted by `shc_decode` when `shlink` is present on the input `AdiPolst`.
 * When `shlink` is absent, `shc_decode` emits a bare `AdiPolstFhirBundle` instead.
 * Not accepted as `shc_encode` input.
 */
export interface AdiPolstDecodedEnvelope {
  /** Decoded FHIR R4 Document `Bundle`. */
  bundle: AdiPolstFhirBundle;
  /** Decoded embedded SMART Health Link (`shlink`). */
  shlink: ShlInput;
}

/**
 * Union of valid top-level JSON shapes emitted by `adi-polst.wasm` (`shc_decode`).
 * Not accepted as `shc_encode` input.
 */
export type AdiPolstDecodedOutput = AdiPolstFhirBundle | AdiPolstDecodedEnvelope;
