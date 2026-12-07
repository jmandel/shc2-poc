/**
 * adi-polst model: closed FHIR R4 card-contents contract for Advance Directives, Healthcare
 * Proxy designations, and Portable Medical Orders (POLST / PACIO 2.0 PMO) derived from HL7 PACIO
 * ADI (`hl7.fhir.us.pacio-adi#2.0.0-ballot`), US Core 8.0.0, and National POLST (`LOINC 100821-8`).
 *
 * Normative TypeScript definition of the JSON card contents encoded by `shc_encode` and emitted
 * by `shc_decode` in `adi-polst.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/adi-polst/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "document"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle`, derived from
 *   `hl7.fhir.us.pacio-adi#2.0.0-ballot`, `hl7.fhir.us.core#8.0.0`, and National POLST `LOINC 100821-8`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset;
 *   `shc_encode(shc_decode(wire)) === wire` bit-for-bit; non-canonical wire payloads rejected)
 * - Wire & precision: 1-byte version header (`0x01`), shared `shc2-codec-kit::strpool`
 *   (`PoolProfile::Deflate8k`, `<= 4096` uncompressed bytes), MSB-first compact bit-stream with
 *   17-bit Gregorian dates (`1900-01-01..=2155-12-31`), 34-bit US NPI, inline `CodeableConcept`
 *   escapes, deterministic RFC 4122 UUID v5 `Bundle.identifier` folding, max `4096` wire bytes
 * - Derived artifacts: none (`adi-polst` emits only direct clinical and attestation resources)
 * - Entry type: `Shc2AdiPolstCardContents` (`shc_encode` accepts ONLY
 *   `{ "bundle": Shc2AdiPolstBundle, "shlink"?: ShlInput }`; `shc_decode` ALWAYS emits
 *   `{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout), [`MAPPING.md`](./MAPPING.md)
 *   (FHIR mapping), and [`profiles/`](./profiles/) (compiled closed FHIR R4 StructureDefinitions)
 *
 * Conventions
 * - Closed FHIR profiles: Every resource and complex datatype accepts ONLY the closed fields
 *   declared in `codecs/adi-polst/profiles/input/fsh/*.fsh`. Contained resources,
 *   `implicitRules`, `language`, unauthorized `text` narratives, `extension`,
 *   `modifierExtension`, primitive extensions (`_*`), `entered-in-error` statuses, unknown keys,
 *   and dangling references are strictly rejected.
 * - Dates: Calendar dates (`IsoDate`) are strict `YYYY-MM-DD` in `1900-01-01..=2155-12-31`.
 *   FHIR `instant` timestamps (`FhirInstant`) require full `YYYY-MM-DDTHH:MM:SS(.fff...)?(Z|±HH:MM)`.
 * - Text encoding: Every string MUST be non-empty valid UTF-8 with no ASCII control characters
 *   (`< 0x20` or `0x7F`). Duplicate JSON object keys are rejected.
 */

/* ── Top-level card-contents envelope ── */

/**
 * Canonical CODEC-ABI v0.2 card-contents envelope accepted by `shc_encode` and emitted by
 * `shc_decode` for `adi-polst`.
 *
 * Strictly requires `bundle` (`Shc2AdiPolstBundle`) and accepts an optional embedded SMART
 * Health Link (`shlink`) pointing to a wet-signed PDF scan. Bare `{ "resourceType": "Bundle", ... }`,
 * empty `{}`, link-only `{ "shlink": ... }`, and unknown keys are rejected.
 */
export interface Shc2AdiPolstCardContents {
  /**
   * Closed FHIR R4 `document` `Bundle` conforming to
   * `https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-bundle`.
   */
  bundle: Shc2AdiPolstBundle;
  /**
   * Optional embedded SMART Health Link pointing to the wet-signed legal PDF or state POLST registry record.
   */
  shlink?: ShlInput;
}

/* ── Closed FHIR R4 Document Bundle & Entry Envelope ── */

/**
 * Closed FHIR R4 `document` `Bundle` profile (`shc2-adi-polst-bundle`).
 *
 * Entry cardinalities enforced by `adi-polst.wasm` and `Shc2AdiPolstBundle`:
 * - `Composition` (`Shc2AdiPolstComposition`): exactly `1` (must be `entry[0]`)
 * - `Patient` (`Shc2AdiPolstPatient`): exactly `1`
 * - `RelatedPerson` healthcare proxy (`Shc2AdiPolstProxy`): `0..4`
 * - `Consent` legal authority (`Shc2AdiPolstConsent`): exactly `1` (always carries `policyRule` for `ppc-1`)
 * - `ServiceRequest` POLST medical order (`Shc2AdiPolstOrder`): `0..7` (`0` or `1..7`)
 * - `Observation` care preference (`Shc2AdiPolstPreferenceObservation`): `0..4`
 * - `Goal` personal "What Matters Most" (`Shc2AdiPolstGoal`): `0..1`
 * - `Practitioner` signing clinician (`Shc2AdiPolstPractitioner`): `0..1` (requires `Provenance`)
 * - `Provenance` attestation (`Shc2AdiPolstProvenance`): `0..1`
 */
export interface Shc2AdiPolstBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Optional FHIR logical ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed Bundle metadata (`profile` only; `tag` forbidden). */
  meta?: Shc2AdiPolstResourceMeta;
  /**
   * FHIR R4 `Bundle.identifier` (`bdl-9`: both `system` and `value` required when present).
   * Optional on `shc_encode` input (deterministically derived as an RFC 4122 UUID v5 from
   * `SHA-256(wire)` when omitted, and folded back to 0 extra bytes on re-encode); always emitted
   * on `shc_decode`.
   */
  identifier?: Shc2AdiPolstIdentifier;
  /** Always `"document"`. */
  type: "document";
  /**
   * FHIR R4 `Bundle.timestamp` (`bdl-10`). Optional on `shc_encode` input (defaults to
   * `<effectiveDate>T00:00:00Z` at 0 extra wire bytes); always emitted on `shc_decode`.
   */
  timestamp?: FhirInstant;
  /**
   * Closed list of `4..=21` Bundle entries starting with `Composition` at `entry[0]`.
   * @minItems 4
   * @maxItems 21
   */
  entry: Shc2AdiPolstBundleEntry[];
}

/** Single closed `Bundle.entry` pairing a unique `fullUrl` with a closed resource. */
export interface Shc2AdiPolstBundleEntry {
  /**
   * Unique entry URI (`resource:N`, `urn:uuid:...`, or absolute URL), `1..=512` UTF-8 bytes.
   * Decoded output always uses sequential `"resource:N"`.
   * @maxLength 512
   * @example "resource:0"
   */
  fullUrl: string;
  /** Closed FHIR R4 resource conforming to one of the 9 `Shc2AdiPolst*` entry profiles. */
  resource: Shc2AdiPolstBundleResource;
}

/** Discriminated union of all closed resource profiles permitted inside `Shc2AdiPolstBundle.entry[]`. */
export type Shc2AdiPolstBundleResource =
  | Shc2AdiPolstComposition
  | Shc2AdiPolstPatient
  | Shc2AdiPolstProxy
  | Shc2AdiPolstConsent
  | Shc2AdiPolstOrder
  | Shc2AdiPolstPreferenceObservation
  | Shc2AdiPolstGoal
  | Shc2AdiPolstPractitioner
  | Shc2AdiPolstProvenance;

/* ── Closed Resource Profiles ── */

/**
 * Closed FHIR R4 `Composition` (`shc2-adi-polst-composition`).
 * Required as `Bundle.entry[0]` (`resource:0` on decode).
 */
export interface Shc2AdiPolstComposition {
  /** Always `"Composition"`. */
  resourceType: "Composition";
  /** Optional FHIR logical ID (`"0"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2AdiPolstResourceMeta;
  /**
   * Optional PACIO ADI 2.0 `adi-document-revoke-status` extension (`cancelled | entered-in-error | deprecated`).
   * @minItems 1
   * @maxItems 1
   */
  extension?: [Shc2AdiPolstDocumentRevokeStatusExtension];
  /** Always `"final"` (`entered-in-error` excluded). */
  status: "final";
  /** Document type `CodeableConcept` (National POLST `LOINC#100821-8`, Advance Directive `LOINC#42348-3`, combined, or custom escape). */
  type: Shc2AdiPolstCodeableConcept;
  /**
   * Document category (`1` entry carrying `LOINC#42348-3` *Advance Healthcare Directives*).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2AdiPolstCodeableConcept];
  /** Reference to the `Patient` entry. */
  subject: Shc2AdiPolstReference;
  /** Document effective date/instant (matches `Consent.dateTime`). */
  date: FhirInstant | IsoDate;
  /**
   * Document author (`1` entry referencing `Practitioner` when present, else `Patient`).
   * @minItems 1
   * @maxItems 1
   */
  author: [Shc2AdiPolstReference];
  /**
   * Document title, `1..=240` UTF-8 bytes.
   * @maxLength 240
   */
  title: string;
  /**
   * Optional personal (patient) and/or professional (clinician) signature attesters (`1..=2`).
   * @minItems 1
   * @maxItems 2
   */
  attester?: Shc2AdiPolstAttester[];
  /**
   * Closed clinical and authority sections (`1..=4`: optional `93037-0` orders, optional `81335-2`
   * proxies, optional `81337-8` preferences/goals, and mandatory `42348-3` consent/authority).
   * @minItems 1
   * @maxItems 4
   */
  section: Shc2AdiPolstCompositionSection[];
}

/** Closed `Composition.attester` entry. */
export interface Shc2AdiPolstAttester {
  /**
   * Signature attestation mode (`personal` for patient, `professional` for clinician).
   * @profile-fixed
   */
  mode: AttesterMode;
  /** Signature date or instant. */
  time: FhirInstant | IsoDate;
  /** Reference to the signing `Patient` or `Practitioner`. */
  party: Shc2AdiPolstReference;
}

/** Closed `Composition.section` entry with generated XHTML narrative and typed references. */
export interface Shc2AdiPolstCompositionSection {
  /**
   * Section heading, `1..=240` UTF-8 bytes.
   * @maxLength 240
   */
  title: string;
  /** Section LOINC code (`93037-0`, `81335-2`, `81337-8`, or `42348-3`). */
  code: Shc2AdiPolstCodeableConcept;
  /** Generated XHTML narrative summarizing the section entries. */
  text: Shc2AdiPolstNarrative;
  /**
   * Non-empty list of references to the Bundle entries in this section.
   * @minItems 1
   * @maxItems 7
   */
  entry: Shc2AdiPolstReference[];
}

/** Closed generated FHIR `Narrative` (`status = "generated"` and valid XHTML `<div>...</div>`). */
export interface Shc2AdiPolstNarrative {
  /** Always `"generated"`. */
  status: "generated";
  /** Valid XHTML `<div>...</div>` narrative markup. */
  div: string;
}

/**
 * Closed FHIR R4 `Patient` (`shc2-adi-polst-patient`).
 * Required exactly once per Bundle (`resource:1` on decode).
 */
export interface Shc2AdiPolstPatient {
  /** Always `"Patient"`. */
  resourceType: "Patient";
  /** Optional FHIR logical ID (`"1"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2AdiPolstResourceMeta;
  /**
   * US Core 8.0.0 Patient identifier (`1` entry carrying `system` + `value`).
   * Optional on `shc_encode` input (deterministically derived as RFC 4122 UUID v5 when omitted,
   * and folded back to 0 extra wire bytes on re-encode); always emitted on `shc_decode`.
   * @minItems 1
   * @maxItems 1
   */
  identifier?: [Shc2AdiPolstIdentifier];
  /**
   * Patient legal name (`1` entry carrying `family` and `1..=4` `given` names).
   * @minItems 1
   * @maxItems 1
   */
  name: [Shc2AdiPolstPatientName];
  /** Optional administrative gender (`http://hl7.org/fhir/administrative-gender`). */
  gender?: AdministrativeGender;
  /** Patient date of birth (`YYYY-MM-DD` in `1900-01-01..=2155-12-31`). */
  birthDate: IsoDate;
  /**
   * Optional city/state address text (`1` entry when present).
   * @minItems 1
   * @maxItems 1
   */
  address?: [Shc2AdiPolstTextAddress];
}

/** Closed `HumanName` for `Shc2AdiPolstPatient` (`family` + `1..=4` `given`). */
export interface Shc2AdiPolstPatientName {
  /**
   * Family (last) name, `1..=64` UTF-8 bytes.
   * @maxLength 64
   */
  family: string;
  /**
   * Given (first/middle) names, `1..=4` non-empty strings (`1..=64` UTF-8 bytes each).
   * @minItems 1
   * @maxItems 4
   */
  given: string[];
}

/** Closed text-only `Address` for `Shc2AdiPolstPatient`. */
export interface Shc2AdiPolstTextAddress {
  /**
   * City/state or residential address line, `1..=80` UTF-8 bytes.
   * @maxLength 80
   */
  text: string;
}

/** Closed FHIR R4 `RelatedPerson` (`shc2-adi-polst-proxy`, derived from PACIO `ADI-HealthcareAgentParticipant`). */
export interface Shc2AdiPolstProxy {
  /** Always `"RelatedPerson"`. */
  resourceType: "RelatedPerson";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2AdiPolstResourceMeta;
  /** Generated XHTML narrative (required by PACIO `ADI-HealthcareAgentParticipant`; always emitted on decode). */
  text?: Shc2AdiPolstNarrative;
  /** Always `true`. */
  active: true;
  /** Reference to the `Patient` entry. */
  patient: Shc2AdiPolstReference;
  /**
   * Exactly 2 relationship entries: `[0]` `v3-RoleCode#HPOWATT` with `"Priority <N>: <scope>"`
   * text, and `[1]` family/legal relationship (`v3-RoleCode`, `v3-NullFlavor#OTH`, or custom escape).
   * @minItems 2
   * @maxItems 2
   */
  relationship: [Shc2AdiPolstCodeableConcept, Shc2AdiPolstCodeableConcept];
  /**
   * Healthcare proxy display name (`1` entry with `text`).
   * @minItems 1
   * @maxItems 1
   */
  name: [Shc2AdiPolstTextHumanName];
  /**
   * Proxy contact points (`1..=3`: optional primary phone, optional alternate phone, optional email;
   * at least one `phone` or `email` required — Rule A supports email-only PACIO healthcare agents).
   * @minItems 1
   * @maxItems 3
   */
  telecom: Shc2AdiPolstProxyTelecom[];
}

/** Closed text-only `HumanName` for `Shc2AdiPolstProxy` and `Shc2AdiPolstPractitioner`. */
export interface Shc2AdiPolstTextHumanName {
  /**
   * Full display name, `1..=96` UTF-8 bytes.
   * @maxLength 96
   */
  text: string;
}

/** Closed `ContactPoint` for `Shc2AdiPolstProxy`. */
export interface Shc2AdiPolstProxyTelecom {
  /**
   * Contact point system (`phone` or `email`).
   * @profile-fixed
   */
  system: ProxyTelecomSystem;
  /**
   * Phone number (`1..=32` B) or email address (`1..=96` B).
   * @maxLength 96
   */
  value: string;
  /**
   * Phone use (`mobile` for primary phone, `home` for alternate phone; omitted on `email`).
   * @profile-fixed
   */
  use?: ProxyTelecomUse;
  /**
   * Phone priority rank (`1` primary, `2` alternate; omitted on `email`).
   * @minimum 1
   * @maximum 2
   */
  rank?: number;
}

/**
 * Closed FHIR R4 `Consent` (`shc2-adi-polst-consent`).
 * Always emits `policyRule` to satisfy FHIR R4 `ppc-1`.
 */
export interface Shc2AdiPolstConsent {
  /** Always `"Consent"`. */
  resourceType: "Consent";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2AdiPolstResourceMeta;
  /** Always `"active"` (`entered-in-error` excluded). */
  status: "active";
  /** Always `consentscope#adr` (*Advanced Care Directive*). */
  scope: Shc2AdiPolstCodeableConcept;
  /**
   * Document category (`1..=2` entries; `[0]` carries `LOINC#42348-3` and optional `LOINC#100821-8`;
   * `[1]` carries a custom `documentType` `CodeableConcept` when escaped).
   * @minItems 1
   * @maxItems 2
   */
  category: Shc2AdiPolstCodeableConcept[];
  /** Reference to the `Patient` entry. */
  patient: Shc2AdiPolstReference;
  /** Effective date (`YYYY-MM-DD`). */
  dateTime: IsoDate;
  /**
   * Optional patient performer reference (`1` entry when patient signed).
   * @minItems 1
   * @maxItems 1
   */
  performer?: [Shc2AdiPolstReference];
  /** Required jurisdiction policy rule (`text`: jurisdiction code `1..=16` B or `"Unspecified jurisdiction"`, satisfying `ppc-1`). */
  policyRule: Shc2AdiPolstPolicyRule;
  /** Active permit provision with effective/review period and optional prioritized proxy actors. */
  provision: Shc2AdiPolstConsentProvision;
}

/** Closed text-only `Consent.policyRule` (`ppc-1`). */
export interface Shc2AdiPolstPolicyRule {
  /**
   * Issuing jurisdiction code (`1..=16` UTF-8 bytes, e.g. `"US-MA"`) or canonical default
   * `"Unspecified jurisdiction"`.
   * @maxLength 240
   */
  text: string;
}

/** Closed `Consent.provision` (`type = "permit"`). */
export interface Shc2AdiPolstConsentProvision {
  /** Always `"permit"`. */
  type: "permit";
  /** Effective period (`start` = `effectiveDate`, optional `end` = `reviewDate`). */
  period: Shc2AdiPolstPeriod;
  /**
   * Prioritized healthcare proxy actors (`1..=4`, matching `RelatedPerson` entries in priority order).
   * @minItems 1
   * @maxItems 4
   */
  actor?: Shc2AdiPolstConsentActor[];
}

/** Closed `Consent.provision.actor` linking a proxy `RelatedPerson` with its authority scope. */
export interface Shc2AdiPolstConsentActor {
  /** Proxy authority scope `CodeableConcept` (`v3-RoleCode#HPOWATT` + scope text, or custom escape). */
  role: Shc2AdiPolstCodeableConcept;
  /** Reference to the `Shc2AdiPolstProxy` (`RelatedPerson`) entry. */
  reference: Shc2AdiPolstReference;
}

/** Closed FHIR R4 `ServiceRequest` (`shc2-adi-polst-order`, National POLST portable medical order). */
export interface Shc2AdiPolstOrder {
  /** Always `"ServiceRequest"`. */
  resourceType: "ServiceRequest";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2AdiPolstResourceMeta;
  /** Always `"active"` (`entered-in-error` excluded). */
  status: "active";
  /**
   * Order intent (`"order"` for National POLST orders, `"directive"` for PACIO ADI 2.0 PMO directives).
   * @profile-fixed
   */
  intent: OrderIntent;
  /**
   * Order category (`1` entry carrying `LOINC#93037-0` plus optional POLST section code
   * `100822-6` CPR, `100823-4` Initial treatment, or `100825-9` Nutrition).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2AdiPolstCodeableConcept];
  /** Explicit do-not-perform boolean on built-in CPR and detail orders (omitted on custom escapes and Medical Interventions). */
  doNotPerform?: boolean;
  /** Clinical order `CodeableConcept` (verified SNOMED CT / National POLST LOINC `LL6264-7` or custom escape). */
  code: Shc2AdiPolstCodeableConcept;
  /**
   * Optional order detail (`1` entry for intubation, nutrition, IV fluids, antibiotics, and hospital transfer orders).
   * @minItems 1
   * @maxItems 1
   */
  orderDetail?: [Shc2AdiPolstCodeableConcept];
  /** Reference to the `Patient` entry. */
  subject: Shc2AdiPolstReference;
  /** Order authored date (`YYYY-MM-DD`, matching `effectiveDate`). */
  authoredOn: IsoDate;
  /** Optional reference to the signing clinician `Practitioner` entry. */
  requester?: Shc2AdiPolstReference;
  /**
   * Optional additional clinical order guidance (`1` entry, permitted on the Medical Interventions order).
   * @minItems 1
   * @maxItems 1
   */
  note?: [Shc2AdiPolstAnnotation];
}

/** Closed FHIR R4 `Observation` (`shc2-adi-polst-preference-observation`, derived from PACIO `ADI-CareExperiencePreference`). */
export interface Shc2AdiPolstPreferenceObservation {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2AdiPolstResourceMeta;
  /** Generated XHTML narrative (required by PACIO `ADI-CareExperiencePreference`; always emitted on decode). */
  text?: Shc2AdiPolstNarrative;
  /**
   * Optional PACIO `adi-enclosedPrecondition-extension` qualifying when this care preference applies.
   * @minItems 1
   * @maxItems 1
   */
  extension?: [Shc2AdiPolstEnclosedPreconditionExtension];
  /** Always `"final"` (`entered-in-error` excluded). */
  status: "final";
  /**
   * Preference category (`1` entry carrying `ADIPreferenceCategoryCS#care-experience-preference` and `LOINC#81337-8`).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2AdiPolstCodeableConcept];
  /** Care preference LOINC code (`75781-5` organ donation, `75782-3` autopsy, `75780-7` preferred location, or `81364-2` religious/cultural beliefs). */
  code: Shc2AdiPolstCodeableConcept;
  /** Reference to the `Patient` entry. */
  subject: Shc2AdiPolstReference;
  /** Effective date (`YYYY-MM-DD`, matching `effectiveDate`). */
  effectiveDateTime: IsoDate;
  /** Coded preference value (organ donation, or custom `CodeableConcept` escape for autopsy / preferred location). */
  valueCodeableConcept?: Shc2AdiPolstCodeableConcept;
  /**
   * Text preference value (built-in autopsy / preferred location keywords or religious/cultural guidance, `1..=240` B).
   * @maxLength 240
   */
  valueString?: string;
}

/** Closed FHIR R4 `Goal` (`shc2-adi-polst-goal`, derived from PACIO `ADI-PersonalGoal`). */
export interface Shc2AdiPolstGoal {
  /** Always `"Goal"`. */
  resourceType: "Goal";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2AdiPolstResourceMeta;
  /** Generated XHTML narrative (required by PACIO `ADI-PersonalGoal`; always emitted on decode). */
  text?: Shc2AdiPolstNarrative;
  /**
   * Real FHIR R4 `goal-status` lifecycleStatus enum (Rule B: supports `proposed`, `planned`,
   * `accepted`, `active`, `on-hold`, `completed`, `cancelled`, `rejected`; excludes `entered-in-error`).
   * @profile-fixed
   */
  lifecycleStatus: GoalLifecycleStatus;
  /**
   * Goal category (`1` entry carrying `LOINC#87528-6` *Personal health goal*).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2AdiPolstCodeableConcept];
  /** Patient-expressed personal goal description (`text` plus optional `adi-enclosedPrecondition-extension`). */
  description: Shc2AdiPolstGoalDescription;
  /** Reference to the `Patient` entry. */
  subject: Shc2AdiPolstReference;
  /** Reference to the `Patient` entry who expressed the goal. */
  expressedBy: Shc2AdiPolstReference;
}

/** Closed `Goal.description` carrying text (`1..=280` B) and optional `adi-enclosedPrecondition-extension`. */
export interface Shc2AdiPolstGoalDescription {
  /**
   * Optional PACIO `adi-enclosedPrecondition-extension` qualifying when this goal applies.
   * @minItems 1
   * @maxItems 1
   */
  extension?: [Shc2AdiPolstEnclosedPreconditionExtension];
  /**
   * Patient-expressed values / "What Matters Most" statement, `1..=280` UTF-8 bytes.
   * @maxLength 280
   */
  text: string;
}

/** PACIO ADI 2.0 `adi-document-revoke-status` extension on `Composition`. */
export interface Shc2AdiPolstDocumentRevokeStatusExtension {
  /** Always `"http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status"`. */
  url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-document-revoke-status";
  /**
   * Revoke status code from `ADIRevokeStatusCS`.
   * @profile-fixed
   */
  valueCode: AdiRevokeStatus;
}

/** PACIO ADI 2.0 `adi-enclosedPrecondition-extension` on `Observation` or `Goal.description`. */
export interface Shc2AdiPolstEnclosedPreconditionExtension {
  /** Always `"http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension"`. */
  url: "http://hl7.org/fhir/us/pacio-adi/StructureDefinition/adi-enclosedPrecondition-extension";
  /** Precondition statement/coding describing when the directive applies. */
  valueCodeableConcept: Shc2AdiPolstCodeableConcept;
}

/** Closed FHIR R4 `Practitioner` (`shc2-adi-polst-practitioner`, signing clinician identity). */
export interface Shc2AdiPolstPractitioner {
  /** Always `"Practitioner"`. */
  resourceType: "Practitioner";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2AdiPolstResourceMeta;
  /**
   * Optional 10-digit US NPI identifier (`1` entry with `system = "http://hl7.org/fhir/sid/us-npi"`).
   * @minItems 1
   * @maxItems 1
   */
  identifier?: [Shc2AdiPolstIdentifier];
  /**
   * Optional signing clinician display name (`1` entry with `text`).
   * @minItems 1
   * @maxItems 1
   */
  name?: [Shc2AdiPolstTextHumanName];
  /**
   * Optional signing clinician phone contact (`1` phone entry).
   * @minItems 1
   * @maxItems 1
   */
  telecom?: [Shc2AdiPolstPhoneContactPoint];
  /**
   * Optional clinician credential/qualification (`1` entry: `v2-0360` `MD`/`NP`/`PA` or custom escape).
   * @minItems 1
   * @maxItems 1
   */
  qualification?: [Shc2AdiPolstQualification];
}

/** Closed phone-only `ContactPoint` for `Shc2AdiPolstPractitioner`. */
export interface Shc2AdiPolstPhoneContactPoint {
  /** Always `"phone"`. */
  system: "phone";
  /**
   * Phone number, `1..=32` UTF-8 bytes.
   * @maxLength 32
   */
  value: string;
}

/** Closed `Practitioner.qualification` entry. */
export interface Shc2AdiPolstQualification {
  /** Credential/role `CodeableConcept` (`v2-0360#MD`, `NP`, `PA`, or custom escape). */
  code: Shc2AdiPolstCodeableConcept;
}

/** Closed FHIR R4 `Provenance` (`shc2-adi-polst-provenance`, attestation, witnesses, notarization, signatures). */
export interface Shc2AdiPolstProvenance {
  /** Always `"Provenance"`. */
  resourceType: "Provenance";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2AdiPolstResourceMeta;
  /**
   * Reference to the `Composition` entry (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  target: [Shc2AdiPolstReference];
  /** Attestation recorded timestamp (`instant`). */
  recorded: FhirInstant;
  /** Verified THO attestation activity (`v3-DocumentCompletion#LA` when notarized; `v3-DataOperation#CREATE` otherwise). */
  activity: Shc2AdiPolstCodeableConcept;
  /**
   * Attestation agents (`1..=4`: patient `author`, clinician `verifier`, and `0..=2` witness `attester`s).
   * @minItems 1
   * @maxItems 4
   */
  agent: Shc2AdiPolstProvenanceAgent[];
  /**
   * Optional ASTM E1762-95 signature timestamps (`1..=2`: patient author and/or clinician verifier).
   * @minItems 1
   * @maxItems 2
   */
  signature?: Shc2AdiPolstSignature[];
}

/** Closed `Provenance.agent` entry. */
export interface Shc2AdiPolstProvenanceAgent {
  /** Agent participation type (`provenance-participant-type`: `author`, `verifier`, or `attester`). */
  type: Shc2AdiPolstCodeableConcept;
  /** Reference to `Patient` / `Practitioner`, or display-only witness name `{ "display": "..." }`. */
  who: Shc2AdiPolstReferenceOrDisplay;
}

/** Closed `Provenance.signature` entry. */
export interface Shc2AdiPolstSignature {
  /**
   * ASTM E1762-95 signature purpose coding (`1` entry: `1.2.840.10065.1.12.1.1` or `1.2.840.10065.1.12.1.5`).
   * @minItems 1
   * @maxItems 1
   */
  type: [Shc2AdiPolstCoding];
  /** Signature timestamp (`instant`). */
  when: FhirInstant;
  /** Reference to signing `Patient` / `Practitioner`, or display-only `{ "display": "Signing Clinician" }`. */
  who: Shc2AdiPolstReferenceOrDisplay;
}

/* ── Closed FHIR R4 Common Datatypes & Primitives ── */

/** Closed resource `meta` carrying `profile` only (`versionId`, `lastUpdated`, `source`, `security`, `tag` forbidden). */
export interface Shc2AdiPolstResourceMeta {
  /**
   * Non-empty array of canonical profile URLs (`https://lab.smarthealth.cards/StructureDefinition/shc2-adi-polst-*`).
   * @minItems 1
   */
  profile: string[];
}

/** Closed FHIR `Reference` carrying `reference` only. */
export interface Shc2AdiPolstReference {
  /**
   * Internal Bundle reference (`resource:N`, `urn:uuid:...`, or `ResourceType/id`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   */
  reference: string;
}

/** Closed FHIR `Reference` carrying either internal `reference` or display-only `display` (for witnesses / unnamed clinician signers). */
export interface Shc2AdiPolstReferenceOrDisplay {
  /**
   * Internal Bundle reference (`resource:N`, `urn:uuid:...`, or `ResourceType/id`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   */
  reference?: string;
  /**
   * Display-only witness or signer name, `1..=96` UTF-8 bytes.
   * @maxLength 96
   */
  display?: string;
}

/** Closed FHIR `Identifier` carrying required `system` and `value`. */
export interface Shc2AdiPolstIdentifier {
  /**
   * Identifier namespace URI, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  system: string;
  /**
   * Identifier value, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  value: string;
}

/** Closed FHIR `Coding` (`system`, `code`, `display`; rejects `version`, `userSelected`). */
export interface Shc2AdiPolstCoding {
  /**
   * Code system URI, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  system?: string;
  /**
   * Code symbol, `1..=64` UTF-8 bytes.
   * @maxLength 64
   */
  code?: string;
  /**
   * Human-readable display label, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  display?: string;
}

/** Closed FHIR `CodeableConcept` (`0..=4` codings and/or `text`). */
export interface Shc2AdiPolstCodeableConcept {
  /**
   * Optional array of `1..=4` closed `Coding` entries.
   * @minItems 1
   * @maxItems 4
   */
  coding?: Shc2AdiPolstCoding[];
  /**
   * Optional plain-text label, `1..=240` UTF-8 bytes.
   * @maxLength 240
   */
  text?: string;
}

/** Closed FHIR `Period` (`start` required, `end` optional). */
export interface Shc2AdiPolstPeriod {
  /** Effective start date (`YYYY-MM-DD`). */
  start: IsoDate;
  /** Optional review end date (`YYYY-MM-DD`, `>= start`). */
  end?: IsoDate;
}

/** Closed FHIR `Annotation` (`text` only, `1..=240` B). */
export interface Shc2AdiPolstAnnotation {
  /**
   * Additional clinical order guidance text, `1..=240` UTF-8 bytes.
   * @maxLength 240
   */
  text: string;
}

/** FHIR R4 administrative gender (`http://hl7.org/fhir/administrative-gender`). */
export type AdministrativeGender = "male" | "female" | "other" | "unknown";

/**
 * Closed `Composition.attester.mode` (`http://hl7.org/fhir/composition-attestation-mode`).
 * @profile-fixed
 */
export type AttesterMode = "personal" | "professional";

/**
 * Closed `RelatedPerson.telecom.system` (`http://hl7.org/fhir/contact-point-system`).
 * @profile-fixed
 */
export type ProxyTelecomSystem = "phone" | "email";

/**
 * Closed `RelatedPerson.telecom.use` (`http://hl7.org/fhir/contact-point-use`).
 * @profile-fixed
 */
export type ProxyTelecomUse = "mobile" | "home";

/**
 * Closed `ServiceRequest.intent` (`http://hl7.org/fhir/request-intent`).
 * @profile-fixed
 */
export type OrderIntent = "order" | "directive";

/**
 * Closed `Goal.lifecycleStatus` (`http://hl7.org/fhir/goal-status`, excluding `entered-in-error`).
 * @profile-fixed
 */
export type GoalLifecycleStatus =
  | "proposed"
  | "planned"
  | "accepted"
  | "active"
  | "on-hold"
  | "completed"
  | "cancelled"
  | "rejected";

/**
 * PACIO ADI 2.0 `ADIRevokeStatusCS` codes (`http://hl7.org/fhir/us/pacio-adi/CodeSystem/ADIRevokeStatusCS`).
 * @profile-fixed
 */
export type AdiRevokeStatus = "cancelled" | "entered-in-error" | "deprecated";

/**
 * FHIR R4 logical resource ID (`[A-Za-z0-9\-\.]{1,64}`).
 * @pattern ^[A-Za-z0-9\-\.]{1,64}$
 */
export type FhirId = string;

/**
 * Strict Gregorian calendar date `YYYY-MM-DD` in `1900-01-01..=2155-12-31`.
 * @pattern ^(19[0-9]{2}|20[0-9]{2}|21[0-4][0-9]|215[0-5])-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$
 */
export type IsoDate = string;

/**
 * FHIR R4 `instant` (`YYYY-MM-DDTHH:MM:SS(.fff...)?(Z|[+-]HH:MM)`).
 * @pattern ^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T([01]\d|2[0-3]):[0-5]\d:([0-5]\d|60)(\.\d+)?(Z|[+-]((0\d|1[0-3]):[0-5]\d|14:00))$
 */
export type FhirInstant = string;

/* ── Embedded SMART Health Link (`shlink`) ── */

/**
 * Optional embedded SMART Health Link (`shc2-codec-kit::shlink`).
 */
export interface ShlInput {
  /**
   * Manifest URL (`1..=512` UTF-8 bytes; `"https://"` prefix is elided on wire).
   * @maxLength 512
   * @example "https://shl.example.org/adi/molst-2026-kowalski"
   */
  url: string;
  /**
   * Base64url-encoded 32-byte AES-256-GCM decryption key (exact 43 base64url chars, unpadded).
   * @pattern ^[A-Za-z0-9_-]{43}$
   */
  key: string;
  /**
   * Optional expiration time in Unix epoch seconds (`0..=9007199254740991`).
   * @minimum 0
   * @maximum 9007199254740991
   */
  exp?: number;
  /**
   * Optional SHL flag string (`1..=16` bytes; `"L"`, `"P"`, `"LP"` use 2-bit shortcuts).
   * @maxLength 16
   * @example "L"
   */
  flag?: string;
  /**
   * Optional human-readable label (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "Wet-Signed MA MOLST & Health Care Proxy PDF"
   */
  label?: string;
  /**
   * Optional SHL protocol version (always `1`).
   * @minimum 1
   * @maximum 1
   */
  v?: 1;
}
