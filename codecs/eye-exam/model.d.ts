/**
 * eye-exam model: closed FHIR R4 card-contents contract for longitudinal eye-care exam
 * trajectories (glaucoma, intraocular pressure, visual acuity, visual field perimetry,
 * OCT peripapillary RNFL, pachymetry, target IOP goals) and eyeglasses/contact lens
 * `VisionPrescription` records.
 *
 * Normative TypeScript definition of the JSON card contents encoded by `shc_encode` and emitted
 * by `shc_decode` in `eye-exam.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/eye-exam/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-bundle`, closed base-R4
 *   profiles for `Patient`, `Practitioner`, `Organization`, `Condition`, `MedicationStatement`,
 *   Target IOP `Goal`, lateralized ophthalmic `Observation`s, `VisionPrescription` with `1..1`
 *   `prescriber`, and Pupillary Distance `Observation` `LOINC#8639-7`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset;
 *   `shc_encode(shc_decode(wire)) === wire` bit-for-bit; non-canonical wire payloads rejected)
 * - Wire & precision: MSB-first integer-only bitstream with date-delta coding, 15-minute
 *   timezone-offset prediction, per-eye 8-bit presence masks, per-eye 3-tier integer delta
 *   prediction (`0.1` mmHg IOP, `0.01` LogMAR VA, `0.1` C/D, `0.1` dB VF MD/PSD, `1` um RNFL/CCT),
 *   fixed-point optical prescription bit-packing (`0.25` D powers/prism, `1` deg axis, `0.01` mm
 *   base curve, `0.1` mm diameter, `0.5` mm pupillary distance, adjacent lens string deduplication),
 *   `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`, `<= 2048` uncompressed bytes), optional
 *   pooled SMART Health Link (`shc2-codec-kit::shlink`), max `4096` wire bytes
 * - Derived artifacts: visual acuity `Observation`s carry a deterministically derived Snellen
 *   equivalent `component` (`Snellen equivalent (derived)`) computed in pure integer arithmetic
 *   from exact LogMAR hundredths; no standalone `codec-derived` resources are synthesized
 * - Entry type: `Shc2EyeExamCardContents` (`shc_encode` accepts ONLY
 *   `{ "bundle": Shc2EyeExamBundle, "shlink"?: ShlInput }`; `shc_decode` ALWAYS emits
 *   `{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout), [`MAPPING.md`](./MAPPING.md)
 *   (FHIR mapping), and [`profiles/`](./profiles/) (compiled closed FHIR R4 StructureDefinitions)
 *
 * Conventions
 * - Closed FHIR profiles: Every resource and complex datatype accepts ONLY the closed fields
 *   declared in `codecs/eye-exam/profiles/input/fsh/*.fsh`. Contained resources, `implicitRules`,
 *   `language`, `text` narratives, `modifierExtension`, primitive extensions (`_*`), unauthorized
 *   extensions, `meta.tag`, `entered-in-error` statuses, unknown keys, duplicate keys, and
 *   dangling references are strictly rejected.
 * - Authorized extensions: ONLY `https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration`
 *   (`valueDate` on `VisionPrescription`) and `http://hl7.org/fhir/StructureDefinition/data-absent-reason`
 *   (`valueCode: "unknown"` on `VisionPrescription.prescriber` when no `Practitioner` is recorded).
 * - Dates & times: Calendar dates are `YYYY-MM-DD` in `1900-01-01..=2155-12-31`. Timed exam
 *   visits carry explicit RFC 3339 / FHIR R4 timezone offsets (`YYYY-MM-DDTHH:MM:00±HH:MM` in
 *   15-minute increments `-12:00..=+14:00`; `Z` is accepted on input and normalized to `+00:00`).
 *   Untimed visits emit date-only `YYYY-MM-DD`.
 * - Numeric grammar: Exact zero-float fixed-point decimals (no scientific notation, no `-0`).
 *   Decoded JSON strips trailing fractional zeros canonically (e.g., `16.5`, `-2`, `-1.25`, `64.5`).
 * - Text encoding: Every free-text string MUST be non-empty valid UTF-8 with no ASCII control
 *   characters (`< 0x20` or `0x7F`).
 */

/* ── Top-level card-contents envelope ── */

/**
 * Canonical CODEC-ABI v0.2 card-contents envelope accepted by `shc_encode` and emitted by
 * `shc_decode` for `eye-exam`.
 *
 * Strictly requires `bundle` (`Shc2EyeExamBundle`) and accepts an optional embedded SMART
 * Health Link (`shlink`). Bare `{ "resourceType": "Bundle", ... }`, empty `{}`, link-only
 * `{ "shlink": ... }`, and unknown keys are rejected.
 */
export interface Shc2EyeExamCardContents {
  /**
   * Closed FHIR R4 `collection` `Bundle` conforming to
   * `https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-bundle`.
   */
  bundle: Shc2EyeExamBundle;
  /**
   * Optional embedded SMART Health Link pointing to supplemental imaging or perimetry
   * documents (such as full OCT scans or Humphrey Visual Field PDFs).
   */
  shlink?: ShlInput;
}

/* ── Closed FHIR R4 Bundle & Entry Envelope ── */

/**
 * Closed FHIR R4 `collection` `Bundle` profile (`shc2-eye-exam-bundle`).
 *
 * Entry cardinalities enforced by `eye-exam.wasm` and `Shc2EyeExamBundle`:
 * - `Patient` (`Shc2EyeExamPatient`): exactly `1`
 * - `Practitioner` (`Shc2EyeExamPractitioner`): `0..=5` (every entry must be referenced)
 * - `Organization` (`Shc2EyeExamOrganization`): `0..1`
 * - `Condition` (`Shc2EyeExamCondition`): `0..1`
 * - `MedicationStatement` (`Shc2EyeExamMedicationStatement`): `0..1`
 * - Target IOP `Goal` (`Shc2EyeExamTargetIopGoal`): `0..2` (at most one OD and one OS)
 * - Pachymetry `Observation` (`Shc2EyeExamPachymetryObs`): `0..2` (at most one OD and one OS)
 * - Lateralized visit `Observation`s (IOP, VA, C/D, VF MD/PSD, OCT RNFL): across `0..=64` visits
 * - `VisionPrescription` (`Shc2EyeExamVisionPrescription`): `0..4`
 * - Pupillary Distance `Observation` (`Shc2EyeExamPdObs`): `0..4` (paired 1:1 with prescriptions)
 *
 * Cross-field rule: at least one lateralized visit `Observation` OR one `VisionPrescription` MUST be present.
 */
export interface Shc2EyeExamBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Optional FHIR logical ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed Bundle metadata (`profile` only; `tag` forbidden). */
  meta?: Shc2EyeExamResourceMeta;
  /** Always `"collection"`. */
  type: "collection";
  /**
   * Closed list of Bundle entries (at least 2: `Patient` plus clinical entry).
   * @minItems 2
   */
  entry: Shc2EyeExamBundleEntry[];
}

/** Single closed `Bundle.entry` pairing a unique `fullUrl` with a closed resource. */
export interface Shc2EyeExamBundleEntry {
  /**
   * Unique entry URI (`resource:N`, `urn:uuid:...`, or absolute URL), `1..=512` UTF-8 bytes.
   * Decoded output always uses sequential `"resource:N"`.
   * @maxLength 512
   * @example "resource:0"
   */
  fullUrl: string;
  /** Closed FHIR R4 resource conforming to one of the `Shc2EyeExam*` entry profiles. */
  resource: Shc2EyeExamBundleResource;
}

/** Discriminated union of the closed resource profiles permitted inside `Shc2EyeExamBundle.entry[]`. */
export type Shc2EyeExamBundleResource =
  | Shc2EyeExamPatient
  | Shc2EyeExamPractitioner
  | Shc2EyeExamOrganization
  | Shc2EyeExamBodyStructure
  | Shc2EyeExamCondition
  | Shc2EyeExamMedicationStatement
  | Shc2EyeExamTargetIopGoal
  | Shc2EyeExamObservation
  | Shc2EyeExamVisionPrescription;

/* ── Closed Resource Profiles ── */

/** Closed FHIR R4 `Patient` (`shc2-eye-exam-patient`), required exactly once. */
export interface Shc2EyeExamPatient {
  /** Always `"Patient"`. */
  resourceType: "Patient";
  /** Optional FHIR logical ID (`"0"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2EyeExamResourceMeta;
  /**
   * Optional patient name (`1` entry with `family` and/or `1..=4` `given` names).
   * @minItems 1
   * @maxItems 1
   */
  name?: Shc2EyeExamPatientName[];
  /** Optional patient administrative gender (`http://hl7.org/fhir/administrative-gender`). */
  gender?: AdministrativeGender;
  /** Optional patient date of birth (`YYYY-MM-DD`, `1900-01-01..=2155-12-31`). */
  birthDate?: IsoDate;
}

/** Closed FHIR R4 `Practitioner` (`shc2-eye-exam-practitioner`). */
export interface Shc2EyeExamPractitioner {
  /** Always `"Practitioner"`. */
  resourceType: "Practitioner";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2EyeExamResourceMeta;
  /**
   * Optional 10-digit US National Provider Identifier (`http://hl7.org/fhir/sid/us-npi`).
   * @minItems 1
   * @maxItems 1
   */
  identifier?: Shc2EyeExamNpiIdentifier[];
  /**
   * Optional clinician display name (`1` `HumanName` carrying `text` only, `1..=80` UTF-8 bytes).
   * @minItems 1
   * @maxItems 1
   */
  name?: Shc2EyeExamTextName[];
  /**
   * Optional clinician phone number (`1` `ContactPoint` with `system: "phone"`, `1..=32` UTF-8 bytes).
   * @minItems 1
   * @maxItems 1
   */
  telecom?: Shc2EyeExamPhone[];
}

/** Closed FHIR R4 `Organization` (`shc2-eye-exam-organization`) representing the eye clinic. */
export interface Shc2EyeExamOrganization {
  /** Always `"Organization"`. */
  resourceType: "Organization";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2EyeExamResourceMeta;
  /**
   * Required eye clinic or practice name (`1..=96` UTF-8 bytes).
   * @maxLength 96
   * @example "Pacific Glaucoma & Optic Nerve Institute"
   */
  name: string;
  /**
   * Optional clinic phone number (`1` `ContactPoint` with `system: "phone"`, `1..=32` UTF-8 bytes).
   * @minItems 1
   * @maxItems 1
   */
  telecom?: Shc2EyeExamPhone[];
}

/** Closed Eyes on FHIR `BodyStructure` (`shc2-eye-exam-body-structure`, deterministic OD/OS stub at 0 wire bytes). */
export interface Shc2EyeExamBodyStructure {
  /** Always `"BodyStructure"`. */
  resourceType: "BodyStructure";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2EyeExamResourceMeta;
  /** Anatomical eye location (`SNOMED#244486005` *Entire eye*). */
  location: Shc2EyeExamCodeableConcept;
  /**
   * Laterality qualifier (`SNOMED#24028007` *Right* or `SNOMED#7771000` *Left*, `1` entry).
   * @minItems 1
   * @maxItems 1
   */
  locationQualifier: Shc2EyeExamCodeableConcept[];
  /** Reference resolving to the Bundle's `Patient`. */
  patient: Shc2EyeExamReference;
}

/** Closed Eyes on FHIR `Condition` (`shc2-eye-exam-condition`) for ophthalmic / glaucoma diagnosis. */
export interface Shc2EyeExamCondition {
  /** Always `"Condition"`. */
  resourceType: "Condition";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2EyeExamResourceMeta;
  /**
   * Clinical status (`active`). Required when `verificationStatus` is `confirmed`, `provisional`,
   * or `unconfirmed`; MUST be omitted when `verificationStatus` is `refuted` (FHIR R4 `con-3`).
   */
  clinicalStatus?: Shc2EyeExamCodeableConcept;
  /**
   * Verification status (`confirmed`, `provisional`, `unconfirmed`, or `refuted`; excludes `entered-in-error`).
   */
  verificationStatus: Shc2EyeExamCodeableConcept;
  /**
   * Required `problem-list-item` category (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2EyeExamCodeableConcept[];
  /** Ophthalmic diagnosis code (built-in SNOMED CT glaucoma codes or lossless custom `CodeableConcept`). */
  code: Shc2EyeExamCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2EyeExamReference;
}

/** Closed FHIR R4 `MedicationStatement` (`shc2-eye-exam-medication-statement`) for topical drop regimen. */
export interface Shc2EyeExamMedicationStatement {
  /** Always `"MedicationStatement"`. */
  resourceType: "MedicationStatement";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2EyeExamResourceMeta;
  /** Always `"active"` (`@profile-fixed`, excludes `entered-in-error`). */
  status: "active";
  /** Free-text ophthalmic drop regimen (`text` only, `1..=160` UTF-8 bytes). */
  medicationCodeableConcept: Shc2EyeExamTextOnlyConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2EyeExamReference;
  /**
   * Single ophthalmic route dosage entry (`SNOMED#54485002` *Ophthalmic route*).
   * @minItems 1
   * @maxItems 1
   */
  dosage: Shc2EyeExamOphthalmicDosage[];
}

/** Closed FHIR R4 `Goal` (`shc2-eye-exam-target-iop-goal`) for OD/OS target upper-bound IOP. */
export interface Shc2EyeExamTargetIopGoal {
  /** Always `"Goal"`. */
  resourceType: "Goal";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2EyeExamResourceMeta;
  /** Always `"active"` (`@profile-fixed`, excludes `entered-in-error`). */
  lifecycleStatus: "active";
  /** Target description (`text` only, `1..=80` UTF-8 bytes). */
  description: Shc2EyeExamTextOnlyConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2EyeExamReference;
  /**
   * Single target carrying `measure` (`LOINC#79892-6` OD or `79893-4` OS) and `detailRange.high` (`5..=40` `mm[Hg]`).
   * @minItems 1
   * @maxItems 1
   */
  target: Shc2EyeExamGoalTarget[];
}

/**
 * Closed FHIR R4 ophthalmic `Observation` conforming to one of the 7 disjoint `eye-exam`
 * Observation profiles: Pachymetry (`shc2-eye-exam-pachymetry-obs`), IOP (`shc2-eye-exam-iop-obs`),
 * Visual Acuity (`shc2-eye-exam-va-obs`), Cup-to-Disc Ratio (`shc2-eye-exam-cup-disc-obs`),
 * Visual Field MD/PSD (`shc2-eye-exam-vf-obs`), OCT RNFL (`shc2-eye-exam-rnfl-obs`), or
 * Pupillary Distance (`shc2-eye-exam-pd-obs`).
 */
export interface Shc2EyeExamObservation {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2EyeExamResourceMeta;
  /** Always `"final"` (`@profile-fixed`, excludes `entered-in-error`). */
  status: "final";
  /**
   * Required `exam` observation category (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  category: Shc2EyeExamCodeableConcept[];
  /** Closed observation metric code (LOINC, SNOMED CT co-coding for IOP, or `CodeSystem/eye-exam`). */
  code: Shc2EyeExamCodeableConcept;
  /** Reference resolving to the Bundle's `Patient`. */
  subject: Shc2EyeExamReference;
  /**
   * Effective date (`YYYY-MM-DD`) or timed clinic visit (`YYYY-MM-DDTHH:MM:00±HH:MM`).
   * Required on visit and pupillary distance Observations; forbidden on baseline Pachymetry.
   */
  effectiveDateTime?: EyeExamEffectiveDateTime;
  /**
   * Optional performer reference resolving to a Bundle `Practitioner` or `Organization`.
   * @minItems 1
   * @maxItems 1
   */
  performer?: Shc2EyeExamReference[];
  /** Closed UCUM measurement quantity (`mm[Hg]`, `{LogMAR}`, `{ratio}`, `dB`, `um`, or `mm`). */
  valueQuantity?: Shc2EyeExamQuantity;
  /**
   * Optional visit clinical note (`1` `Annotation`, `1..=160` UTF-8 bytes; visit Observations only).
   * @minItems 1
   * @maxItems 1
   */
  note?: Shc2EyeExamAnnotation[];
  /**
   * Lateralized anatomical eye structure (`SNOMED#1290032005` OD or `SNOMED#1290031003` OS)
   * with Eyes on FHIR `bodySite` `BodyStructure` extension reference.
   * Required on all exam Observations; forbidden on Pupillary Distance Observations.
   */
  bodySite?: Shc2EyeExamBodySite;
  /**
   * Optional coded tonometry technique (`Observation.method`, IOP Observations only; built-in
   * SNOMED CT codes, `eye-exam#other-tonometry`, or coded custom `CodeableConcept` escape).
   */
  method?: Shc2EyeExamCodeableConcept;
  /**
   * Optional derived Snellen equivalent (`valueString` on Visual Acuity), clinical refraction
   * sphere/cylinder/axis components (`SNOMED#251795007/#251797004/#251799001`), or monocular
   * pupillary distance (`valueQuantity` on Pupillary Distance).
   * @minItems 1
   * @maxItems 3
   */
  component?: Shc2EyeExamObsComponent[];
}

/**
 * Closed FHIR R4 `VisionPrescription` (`shc2-eye-exam-vision-prescription`) with `1..1`
 * `prescriber` (`Practitioner` reference or `data-absent-reason: unknown`) and optional
 * `shc2-eye-exam-rx-expiration` extension.
 */
export interface Shc2EyeExamVisionPrescription {
  /** Always `"VisionPrescription"`. */
  resourceType: "VisionPrescription";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2EyeExamResourceMeta;
  /**
   * Optional prescription expiration date extension (`shc2-eye-exam-rx-expiration`, `valueDate`).
   * @minItems 1
   * @maxItems 1
   */
  extension?: Shc2EyeExamRxExpirationExt[];
  /** Always `"active"` (`@profile-fixed`, excludes `entered-in-error`). */
  status: "active";
  /** Date prescription was created (`YYYY-MM-DD`, must equal `dateWritten`). */
  created: IsoDate;
  /** Reference resolving to the Bundle's `Patient`. */
  patient: Shc2EyeExamReference;
  /** Date prescription was written (`YYYY-MM-DD`, `1900-01-01..=2155-12-31`). */
  dateWritten: IsoDate;
  /** Required `1..1` prescribing `Practitioner` reference OR `data-absent-reason: unknown`. */
  prescriber: Shc2EyeExamReference | Shc2EyeExamDarUnknown;
  /**
   * Optical lens specifications (`1..=4` entries in exact input order).
   * @minItems 1
   * @maxItems 4
   */
  lensSpecification: Shc2EyeExamLensSpec[];
}

/* ── Closed FHIR R4 Supporting Datatypes ── */

/** Closed resource `Meta` carrying only canonical `profile` URLs (`tag` forbidden). */
export interface Shc2EyeExamResourceMeta {
  /**
   * Non-empty list of canonical StructureDefinition profile URLs.
   * @minItems 1
   */
  profile: string[];
}

/** Closed FHIR R4 `Reference` carrying only an internal Bundle reference. */
export interface Shc2EyeExamReference {
  /**
   * Internal Bundle reference URI (`resource:N`, `urn:uuid:...`, or `Type/id`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   * @example "resource:0"
   */
  reference: string;
}

/** Closed `data-absent-reason: unknown` extension object for unknown `VisionPrescription.prescriber`. */
export interface Shc2EyeExamDarUnknown {
  /**
   * Exactly 1 `data-absent-reason` extension with `valueCode: "unknown"`.
   * @minItems 1
   * @maxItems 1
   */
  extension: Shc2EyeExamDarUnknownItem[];
}

/** Single `data-absent-reason: unknown` extension entry. */
export interface Shc2EyeExamDarUnknownItem {
  /** Always `"http://hl7.org/fhir/StructureDefinition/data-absent-reason"`. */
  url: "http://hl7.org/fhir/StructureDefinition/data-absent-reason";
  /** Always `"unknown"` (`@profile-fixed`). */
  valueCode: "unknown";
}

/** Authorized `shc2-eye-exam-rx-expiration` extension entry carrying `valueDate`. */
export interface Shc2EyeExamRxExpirationExt {
  /** Always `"https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration"`. */
  url: "https://lab.smarthealth.cards/StructureDefinition/shc2-eye-exam-rx-expiration";
  /** Expiration calendar date (`YYYY-MM-DD`, strictly `1..=4095` days after `dateWritten`). */
  valueDate: IsoDate;
}

/** Closed `HumanName` for `Patient` (`family` and/or `1..=4` `given` names). */
export interface Shc2EyeExamPatientName {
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
export interface Shc2EyeExamTextName {
  /**
   * Full clinician display name (`1..=80` UTF-8 bytes).
   * @maxLength 80
   * @example "Dr. Elena Rostova, MD"
   */
  text: string;
}

/** Closed US NPI `Identifier` (`http://hl7.org/fhir/sid/us-npi`, 10 ASCII digits). */
export interface Shc2EyeExamNpiIdentifier {
  /** Always `"http://hl7.org/fhir/sid/us-npi"`. */
  system: "http://hl7.org/fhir/sid/us-npi";
  /** 10-digit US National Provider Identifier. */
  value: NpiNumber;
}

/** Closed phone `ContactPoint` (`system: "phone"`, `value` `1..=32` UTF-8 bytes). */
export interface Shc2EyeExamPhone {
  /** Always `"phone"`. */
  system: "phone";
  /**
   * Telephone number (`1..=32` UTF-8 bytes).
   * @maxLength 32
   * @example "+1-415-555-0184"
   */
  value: string;
}

/** Closed FHIR R4 `Coding` (`system`, `code`, `display`; at least one required). */
export interface Shc2EyeExamCoding {
  /**
   * Optional CodeSystem URI (`1..=128` UTF-8 bytes).
   * @maxLength 128
   */
  system?: string;
  /**
   * Optional concept code (`1..=64` UTF-8 bytes).
   * @maxLength 64
   */
  code?: string;
  /**
   * Optional offline-readable display string (`1..=128` UTF-8 bytes).
   * @maxLength 128
   */
  display?: string;
}

/** Closed FHIR R4 `CodeableConcept` (`0..=4` codings and/or `text`; at least one required). */
export interface Shc2EyeExamCodeableConcept {
  /**
   * Optional coded representations (`1..=4` entries when present).
   * @minItems 1
   * @maxItems 4
   */
  coding?: Shc2EyeExamCoding[];
  /**
   * Optional human-readable text (`1..=160` UTF-8 bytes).
   * @maxLength 160
   */
  text?: string;
}

/** Closed text-only `CodeableConcept`. */
export interface Shc2EyeExamTextOnlyConcept {
  /**
   * Required human-readable text (`1..=160` UTF-8 bytes).
   * @maxLength 160
   */
  text: string;
}

/** Closed UCUM `Quantity` without comparator or extensions. */
export interface Shc2EyeExamQuantity {
  /** Exact decimal or integer measurement value. */
  value: number;
  /**
   * Human-readable unit (`1..=32` UTF-8 bytes).
   * @maxLength 32
   */
  unit: string;
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /**
   * UCUM unit code (`mm[Hg]`, `{LogMAR}`, `{ratio}`, `dB`, `um`, or `mm`).
   * @maxLength 32
   */
  code: string;
}

/** Closed `Annotation` carrying only `text` (`1..=160` UTF-8 bytes). */
export interface Shc2EyeExamAnnotation {
  /**
   * Clinical or dispensing note (`1..=160` UTF-8 bytes; max `128` on `lensSpecification.note`).
   * @maxLength 160
   */
  text: string;
}

/** Closed ophthalmic dosage entry carrying only `route = SNOMED#54485002`. */
export interface Shc2EyeExamOphthalmicDosage {
  /** Ophthalmic route (`SNOMED#54485002`). */
  route: Shc2EyeExamCodeableConcept;
}

/** Closed Target IOP `Goal.target` entry. */
export interface Shc2EyeExamGoalTarget {
  /** Target IOP measure (`LOINC#79892-6` OD or `LOINC#79893-4` OS). */
  measure: Shc2EyeExamCodeableConcept;
  /** Upper-bound IOP target range (`high` only, integer `5..=40` `mm[Hg]`). */
  detailRange: Shc2EyeExamTargetHighRange;
}

/** Closed `Range` carrying only `high` (`5..=40` `mm[Hg]`). */
export interface Shc2EyeExamTargetHighRange {
  /** Upper-bound target IOP (`5..=40` whole mmHg, UCUM `mm[Hg]`). */
  high: Shc2EyeExamQuantity;
}

/** Closed `Observation.component` carrying a derived Snellen `valueString`. */
export interface Shc2EyeExamSnellenComponent {
  /** Always `{"text":"Snellen equivalent (derived)"}`. */
  code: Shc2EyeExamTextOnlyConcept;
  /** Deterministic Snellen equivalent string (e.g., `"20/20"`, `"20/40"`, `"CF"`, `"NLP"`). */
  valueString: string;
}

/** Closed `Observation.component` carrying a monocular PD `valueQuantity`. */
export interface Shc2EyeExamPdComponent {
  /** `"Right monocular pupillary distance"` or `"Left monocular pupillary distance"`. */
  code: Shc2EyeExamTextOnlyConcept;
  /** Monocular pupillary distance (`20.0..=45.0` mm, exact `0.5` mm steps, UCUM `mm`). */
  valueQuantity: Shc2EyeExamQuantity;
}

/** Authorized FHIR R4 `bodySite` extension referencing a bundled `Shc2EyeExamBodyStructure`. */
export interface Shc2EyeExamBodySiteExt {
  /** Always `"http://hl7.org/fhir/StructureDefinition/bodySite"`. */
  url: "http://hl7.org/fhir/StructureDefinition/bodySite";
  /** Reference resolving to the matching OD or OS `BodyStructure` entry. */
  valueReference: Shc2EyeExamReference;
}

/** Closed `Observation.bodySite` carrying SNOMED OD/OS coding and optional Eyes on FHIR `BodyStructure` extension. */
export interface Shc2EyeExamBodySite {
  /**
   * Eyes on FHIR `bodySite` extension referencing the matching OD/OS `BodyStructure` entry.
   * @minItems 1
   * @maxItems 1
   */
  extension?: Shc2EyeExamBodySiteExt[];
  /**
   * Single SNOMED CT eye coding (`1290032005` OD or `1290031003` OS).
   * @minItems 1
   * @maxItems 1
   */
  coding: Shc2EyeExamCoding[];
}

/** Closed `Observation.component` carrying a clinical refraction sphere, cylinder, or axis `valueQuantity`. */
export interface Shc2EyeExamRefractionComponent {
  /** SNOMED CT refraction component code (`251795007` sphere, `251797004` cylinder, `251799001` axis). */
  code: Shc2EyeExamCodeableConcept;
  /** UCUM Quantity in `[diop]` (`-25.00..=+25.00` sphere / `-12.00..=+12.00` cylinder) or `deg` (`1..=180` axis). */
  valueQuantity: Shc2EyeExamQuantity;
}

/** Discriminated union of closed `Observation.component` shapes. */
export type Shc2EyeExamObsComponent =
  | Shc2EyeExamSnellenComponent
  | Shc2EyeExamPdComponent
  | Shc2EyeExamRefractionComponent;

/** Closed `VisionPrescription.lensSpecification` entry. */
export interface Shc2EyeExamLensSpec {
  /** Vision product (`ex-visionprescriptionproduct#lens`, `#contact`, or custom `CodeableConcept`). */
  product: Shc2EyeExamCodeableConcept;
  /** Target eye (`"right"` = OD, `"left"` = OS). */
  eye: Shc2EyeExamEyeSide;
  /**
   * Spherical power in diopters (`-25.00..=+25.00`, exact `0.25` D steps).
   * @minimum -25
   * @maximum 25
   */
  sphere?: number;
  /**
   * Cylindrical astigmatism power in diopters (`-12.00..=+12.00`, exact `0.25` D steps).
   * @minimum -12
   * @maximum 12
   */
  cylinder?: number;
  /**
   * Cylinder axis in whole degrees (`1..=180`).
   * @minimum 1
   * @maximum 180
   */
  axis?: number;
  /**
   * Optional prismatic correction entries (`1..=2`).
   * @minItems 1
   * @maxItems 2
   */
  prism?: Shc2EyeExamPrism[];
  /**
   * Near reading add in diopters (`+0.25..=+5.00`, exact `0.25` D steps).
   * @minimum 0.25
   * @maximum 5
   */
  add?: number;
  /**
   * Contact lens optical power in diopters (`-25.00..=+25.00`, exact `0.25` D steps).
   * @minimum -25
   * @maximum 25
   */
  power?: number;
  /**
   * Contact lens base curve radius in mm (`6.00..=11.00`, exact `0.01` mm steps).
   * @minimum 6
   * @maximum 11
   */
  backCurve?: number;
  /**
   * Contact lens overall diameter in mm (`8.0..=18.0`, exact `0.1` mm steps).
   * @minimum 8
   * @maximum 18
   */
  diameter?: number;
  /** Optional contact lens wear/replacement duration (`1..=365`, UCUM `d`/`wk`/`mo`/`a`). */
  duration?: Shc2EyeExamLensDuration;
  /**
   * Optional lens tint or color (`1..=32` UTF-8 bytes).
   * @maxLength 32
   */
  color?: string;
  /**
   * Optional lens brand (`1..=64` UTF-8 bytes).
   * @maxLength 64
   */
  brand?: string;
  /**
   * Optional coating or dispensing note (`1` `Annotation`, `1..=128` UTF-8 bytes).
   * @minItems 1
   * @maxItems 1
   */
  note?: Shc2EyeExamAnnotation[];
}

/** Closed `VisionPrescription.lensSpecification.prism` entry. */
export interface Shc2EyeExamPrism {
  /**
   * Prism power in prism diopters (`0.25..=20.00`, exact `0.25` steps).
   * @minimum 0.25
   * @maximum 20
   */
  amount: number;
  /** Prism base orientation (`http://hl7.org/fhir/vision-base-codes`). */
  base: Shc2EyeExamPrismBase;
}

/** Closed `VisionPrescription.lensSpecification.duration` (`SimpleQuantity`, UCUM). */
export interface Shc2EyeExamLensDuration {
  /**
   * Positive integer duration count (`1..=365`).
   * @minimum 1
   * @maximum 365
   */
  value: number;
  /** UCUM duration unit matching `code`. */
  unit: Shc2EyeExamDurationUnit;
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /** UCUM duration code (`d`, `wk`, `mo`, or `a`). */
  code: Shc2EyeExamDurationUnit;
}

/* ── Primitive Aliases & Required FHIR ValueSets ── */

/**
 * FHIR R4 administrative gender (`http://hl7.org/fhir/administrative-gender`, required).
 */
export type AdministrativeGender = "male" | "female" | "other" | "unknown";

/**
 * Laterality of a prescribed lens (`http://hl7.org/fhir/vision-eye-codes`, required).
 */
export type Shc2EyeExamEyeSide = "right" | "left";

/**
 * Prism base orientation (`http://hl7.org/fhir/vision-base-codes`, required).
 */
export type Shc2EyeExamPrismBase = "up" | "down" | "in" | "out";

/**
 * Contact lens wear/replacement UCUM unit codes (`http://unitsofmeasure.org`).
 * @profile-fixed
 */
export type Shc2EyeExamDurationUnit = "d" | "wk" | "mo" | "a";

/**
 * FHIR R4 logical ID (`[A-Za-z0-9\-\.]{1,64}`).
 * @pattern ^[A-Za-z0-9\-\.]{1,64}$
 * @maxLength 64
 */
export type FhirId = string;

/**
 * ISO calendar date `YYYY-MM-DD` in `1900-01-01..=2155-12-31`.
 * @pattern ^[0-9]{4}-[0-9]{2}-[0-9]{2}$
 * @example "2026-02-10"
 */
export type IsoDate = string;

/**
 * Visit effective date (`YYYY-MM-DD`) or clinic-offset timestamp (`YYYY-MM-DDTHH:MM:00±HH:MM` or `Z`).
 * @pattern ^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}:00(Z|[+-][0-9]{2}:[0-9]{2}))?$
 * @example "2026-02-10T09:15:00-08:00"
 */
export type EyeExamEffectiveDateTime = string;

/**
 * 10-digit US National Provider Identifier (`http://hl7.org/fhir/sid/us-npi`).
 * @pattern ^[0-9]{10}$
 * @example "1487654321"
 */
export type NpiNumber = string;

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
   * @example "https://eyecare.example.org/shl/poag-ramirez-2026"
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
