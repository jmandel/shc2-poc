/**
 * oncology-mcode model: closed FHIR R4 card-contents contract for portable oncology treatment,
 * molecular biomarker, genomic variant, radiation therapy, surgery, and survivorship passports
 * derived directly from HL7 mCODE STU4 (`hl7.fhir.us.mcode#4.0.0`).
 *
 * Normative TypeScript definition of the JSON card contents encoded by `shc_encode` and emitted
 * by `shc_decode` in `oncology-mcode.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/oncology-mcode/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle`, closed
 *   derivative of `hl7.fhir.us.mcode#4.0.0`, `hl7.fhir.us.core#6.1.0`, and
 *   `hl7.fhir.uv.genomics-reporting#2.0.0`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset;
 *   `shc_encode(shc_decode(wire)) === wire` bit-for-bit; non-canonical wire payloads rejected)
 * - Wire & precision: 1-byte version header (`0x01`), shared `shc2-codec-kit::strpool`
 *   (`PoolProfile::Deflate8k`, `<= 4096` uncompressed bytes), MSB-first compact bit-stream with
 *   exact integer radiation doses (`cGy`, per mCODE 4.0.0 `patternQuantity`), packed terminology
 *   tables (24 primary cancer sites, 20 biomarkers/genes, 9 metastatic sites, 15 AJCC stage
 *   groups, 5 radiotherapy modality+technique pairs), max `4096` wire bytes
 * - Derived artifacts: active emergency FHIR `Flag` resources for immune-related adverse event
 *   (irAE) triage (`shc2-oncology-mcode-immunotherapy-flag`) tagged
 *   `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived`
 * - Entry type: `Shc2OncologyMcodeCardContents` (`shc_encode` accepts ONLY
 *   `{ "bundle": Shc2OncologyMcodeBundle, "shlink"?: ShlInput }`; `shc_decode` ALWAYS emits
 *   `{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout), [`MAPPING.md`](./MAPPING.md)
 *   (FHIR mapping), and [`profiles/`](./profiles/) (compiled closed FHIR R4 StructureDefinitions)
 *
 * Conventions
 * - Closed FHIR profiles: Every resource and complex datatype accepts ONLY the closed fields
 *   declared in `codecs/oncology-mcode/profiles/input/fsh/*.fsh`. Contained resources,
 *   `implicitRules`, `language`, `text` narratives, `modifierExtension`, primitive extensions
 *   (`_*`), unauthorized extensions, `entered-in-error` statuses, unknown keys, and dangling
 *   references are strictly rejected.
 * - Dates: Clinical dates (`OncologyDate`) accept `YYYY`, `YYYY-MM`, or `YYYY-MM-DD` in
 *   `1900..=2155`. `Bundle.timestamp` (optional) is a FHIR R4 `instant`.
 * - Text encoding: Every string MUST be non-empty valid UTF-8 with no ASCII control characters
 *   (`< 0x20` or `0x7F`). Duplicate JSON object keys are rejected.
 */

/* ── Top-level card-contents envelope ── */

/**
 * Canonical CODEC-ABI v0.2 card-contents envelope accepted by `shc_encode` and emitted by
 * `shc_decode` for `oncology-mcode`.
 *
 * Strictly requires `bundle` (`Shc2OncologyMcodeBundle`) and accepts an optional embedded SMART
 * Health Link (`shlink`). Bare `{ "resourceType": "Bundle", ... }`, empty `{}`, link-only
 * `{ "shlink": ... }`, and unknown keys are rejected.
 */
export interface Shc2OncologyMcodeCardContents {
  /**
   * Closed FHIR R4 `collection` `Bundle` conforming to
   * `https://lab.smarthealth.cards/StructureDefinition/shc2-oncology-mcode-bundle`.
   */
  bundle: Shc2OncologyMcodeBundle;
  /**
   * Optional embedded SMART Health Link pointing to full NGS genomics reports, pathology PDFs,
   * or tumor board records.
   */
  shlink?: ShlInput;
}

/* ── Closed FHIR R4 Bundle & Entry Envelope ── */

/**
 * Closed FHIR R4 `collection` `Bundle` profile (`shc2-oncology-mcode-bundle`).
 *
 * Entry cardinalities enforced by `oncology-mcode.wasm` and `Shc2OncologyMcodeBundle`:
 * - `Patient` (`Shc2OncologyMcodePatient`): exactly `1`
 * - `Practitioner` (`Shc2OncologyMcodePractitioner`): `0..1`
 * - `Organization` (`Shc2OncologyMcodeOrganization`): `0..1`
 * - `Condition` primary cancer (`Shc2OncologyMcodePrimaryCancerCondition`): exactly `1`
 * - `Condition` secondary/metastatic (`Shc2OncologyMcodeSecondaryCancerCondition`): `0..8`
 * - `Observation` TNM stage group (`Shc2OncologyMcodeTnmStageGroup`): `0..1` (mutually exclusive with non-TNM `Shc2OncologyMcodeCancerStage`)
 * - `Observation` TNM T / N / M category (`Shc2OncologyMcodeTnm*`): `0..1` each (referenced via `hasMember[]`)
 * - `Observation` non-TNM cancer stage (`Shc2OncologyMcodeCancerStage`): `0..1` (mutually exclusive with TNM staging)
 * - `Observation` cancer disease status (`Shc2OncologyMcodeCancerDiseaseStatus`, `LOINC#97509-4`): `0..1`
 * - `Observation` ECOG / Karnofsky (`Shc2OncologyMcodeEcogPerformanceStatus` / `KarnofskyPerformanceStatus`): `0..1` each
 * - `Observation` tumor marker / genomic variant (`Shc2OncologyMcodeTumorMarkerTest` / `GenomicVariant`): `0..24` combined
 * - `MedicationStatement` systemic regimen (`Shc2OncologyMcodeMedicationStatement`): `0..12`
 * - `Flag` emergency irAE alert (`Shc2OncologyMcodeImmunotherapyFlag`, `codec-derived`): `0..12`
 * - `BodyStructure` radiotherapy volume (`Shc2OncologyMcodeRadiotherapyVolume`): `0..6` (1-to-1 with radiotherapy courses)
 * - `Procedure` radiotherapy course (`Shc2OncologyMcodeRadiotherapyCourseSummary`): `0..6`
 * - `Procedure` surgical procedure (`Shc2OncologyMcodeSurgicalProcedure`): `0..6`
 */
export interface Shc2OncologyMcodeBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Optional FHIR logical ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed Bundle metadata (`profile` only; `tag` forbidden on Bundle). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /** Optional FHIR R4 `Bundle.identifier`. */
  identifier?: Shc2OncologyMcodeIdentifier;
  /** Always `"collection"`. */
  type: "collection";
  /** Optional FHIR R4 `Bundle.timestamp` (`instant`). */
  timestamp?: FhirInstant;
  /**
   * Closed list of Bundle entries (`>= 2`: 1 `Patient`, 1 `PrimaryCancerCondition`, and optional
   * care team, staging, metastatic, performance status, biomarker/variant, therapy, radiation,
   * and surgery resources).
   * @minItems 2
   */
  entry: Shc2OncologyMcodeBundleEntry[];
}

/** Single closed `Bundle.entry` pairing a unique `fullUrl` with a closed resource. */
export interface Shc2OncologyMcodeBundleEntry {
  /**
   * Unique entry URI (`resource:N`, `urn:uuid:...`, or absolute URL), `1..=512` UTF-8 bytes.
   * Decoded output always uses sequential `"resource:N"`.
   * @maxLength 512
   * @example "resource:0"
   */
  fullUrl: string;
  /** Closed FHIR R4 resource conforming to one of the 20 `Shc2OncologyMcode*` entry profiles. */
  resource: Shc2OncologyMcodeBundleResource;
}

/** Discriminated union of all closed resource profiles permitted inside `Shc2OncologyMcodeBundle.entry[]`. */
export type Shc2OncologyMcodeBundleResource =
  | Shc2OncologyMcodePatient
  | Shc2OncologyMcodePractitioner
  | Shc2OncologyMcodeOrganization
  | Shc2OncologyMcodePrimaryCancerCondition
  | Shc2OncologyMcodeSecondaryCancerCondition
  | Shc2OncologyMcodeTnmStageGroup
  | Shc2OncologyMcodeTnmCategoryObservation
  | Shc2OncologyMcodeCancerStage
  | Shc2OncologyMcodeCancerDiseaseStatus
  | Shc2OncologyMcodeEcogPerformanceStatus
  | Shc2OncologyMcodeKarnofskyPerformanceStatus
  | Shc2OncologyMcodeTumorMarkerTest
  | Shc2OncologyMcodeGenomicVariant
  | Shc2OncologyMcodeMedicationStatement
  | Shc2OncologyMcodeImmunotherapyFlag
  | Shc2OncologyMcodeRadiotherapyVolume
  | Shc2OncologyMcodeRadiotherapyCourseSummary
  | Shc2OncologyMcodeSurgicalProcedure;

/* ── Closed Resource Profiles ── */

/**
 * Closed FHIR R4 `Patient` (`shc2-oncology-mcode-patient`, derived from `mcode-cancer-patient`).
 * Required exactly once per Bundle (`resource:0` on decode).
 */
export interface Shc2OncologyMcodePatient {
  /** Always `"Patient"`. */
  resourceType: "Patient";
  /** Optional FHIR logical ID (`"0"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /**
   * Patient identifier (`1` entry, required by `mcode-cancer-patient` / `us-core-patient`).
   * @minItems 1
   * @maxItems 1
   */
  identifier: [Shc2OncologyMcodePatientIdentifier];
  /**
   * Patient name (`1` entry carrying `family` and `1..=6` `given` names).
   * @minItems 1
   * @maxItems 1
   */
  name: [Shc2OncologyMcodePatientName];
  /** Patient administrative gender (required by `mcode-cancer-patient` / `us-core-patient`). */
  gender: AdministrativeGender;
  /** Patient date of birth (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD` in `1900..=2155`). */
  birthDate: OncologyDate;
  /** Optional reference to the cancer center `Organization` entry. */
  managingOrganization?: Shc2OncologyMcodeReference;
}

/** Closed `HumanName` for `Shc2OncologyMcodePatient` (`family` + `1..=6` `given`). */
export interface Shc2OncologyMcodePatientName {
  /**
   * Patient family (last) name, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  family: string;
  /**
   * Patient given (first/middle) names, `1..=6` non-empty strings (`1..=64` UTF-8 bytes each).
   * @minItems 1
   * @maxItems 6
   */
  given: string[];
}

/** Closed FHIR R4 `Practitioner` (`shc2-oncology-mcode-practitioner`, primary oncologist). */
export interface Shc2OncologyMcodePractitioner {
  /** Always `"Practitioner"`. */
  resourceType: "Practitioner";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /**
   * Oncologist display name (`1` entry with `text`).
   * @minItems 1
   * @maxItems 1
   */
  name: [Shc2OncologyMcodeTextHumanName];
  /**
   * Optional oncologist triage phone contact (`1` phone entry when present).
   * @minItems 1
   * @maxItems 1
   */
  telecom?: [Shc2OncologyMcodePhoneContactPoint];
}

/** Closed text-only `HumanName` for `Shc2OncologyMcodePractitioner`. */
export interface Shc2OncologyMcodeTextHumanName {
  /**
   * Display name, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  text: string;
}

/** Closed FHIR R4 `Organization` (`shc2-oncology-mcode-organization`, cancer center). */
export interface Shc2OncologyMcodeOrganization {
  /** Always `"Organization"`. */
  resourceType: "Organization";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /**
   * Cancer center or oncology clinic name, `1..=160` UTF-8 bytes.
   * @maxLength 160
   */
  name: string;
  /**
   * Optional cancer center phone contact (`1` phone entry when present).
   * @minItems 1
   * @maxItems 1
   */
  telecom?: [Shc2OncologyMcodePhoneContactPoint];
}

/** Closed FHIR R4 `Condition` (`shc2-oncology-mcode-primary-cancer-condition`, derived from `mcode-primary-cancer-condition`). */
export interface Shc2OncologyMcodePrimaryCancerCondition {
  /** Always `"Condition"`. */
  resourceType: "Condition";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /**
   * Optional `mcode-histology-morphology-behavior` extension (`1` entry when present).
   * @minItems 1
   * @maxItems 1
   */
  extension?: [Shc2OncologyMcodeHistologyMorphExtension];
  /** Primary cancer clinical status (`condition-clinical` ValueSet: `active | recurrence | relapse | inactive | remission | resolved`). */
  clinicalStatus: Shc2OncologyMcodeCodeableConcept;
  /** Verification status (`condition-ver-status#confirmed`). */
  verificationStatus: Shc2OncologyMcodeCodeableConcept;
  /**
   * Category (`condition-category#problem-list-item`).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2OncologyMcodeCodeableConcept];
  /** Primary cancer disorder code (SNOMED CT, optional ICD-10-CM, and histology/description `text`). */
  code: Shc2OncologyMcodeCodeableConcept;
  /**
   * Optional primary anatomic body site with optional `mcode-laterality-qualifier` extension.
   * @minItems 1
   * @maxItems 1
   */
  bodySite?: [Shc2OncologyMcodePrimaryBodySite];
  /** Reference to the `Patient` entry. */
  subject: Shc2OncologyMcodeReference;
  /** Initial cancer diagnosis date (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`). */
  onsetDateTime: OncologyDate;
  /** Optional reference to the oncologist `Practitioner` entry. */
  recorder?: Shc2OncologyMcodeReference;
  /**
   * Optional stage summary linking to the `Shc2OncologyMcodeTnmStageGroup` or `Shc2OncologyMcodeCancerStage` Observation.
   * @minItems 1
   * @maxItems 1
   */
  stage?: [Shc2OncologyMcodeConditionStage];
}

/** Closed `mcode-histology-morphology-behavior` extension on `Shc2OncologyMcodePrimaryCancerCondition`. */
export interface Shc2OncologyMcodeHistologyMorphExtension {
  /** Always `"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-histology-morphology-behavior"`. */
  url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-histology-morphology-behavior";
  /** SNOMED CT or ICD-O-3 morphology/histology `CodeableConcept`. */
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
}

/** Closed `Condition.bodySite` entry with optional `mcode-laterality-qualifier` extension. */
export interface Shc2OncologyMcodePrimaryBodySite {
  /**
   * Optional `mcode-laterality-qualifier` extension (`1` entry when present).
   * @minItems 1
   * @maxItems 1
   */
  extension?: [Shc2OncologyMcodeLateralityExtension];
  /**
   * Optional array of `1..=4` closed `Coding` entries.
   * @minItems 1
   * @maxItems 4
   */
  coding?: Shc2OncologyMcodeCoding[];
  /**
   * Optional plain-text body site label, `1..=160` UTF-8 bytes.
   * @maxLength 160
   */
  text?: string;
}

/** Closed `mcode-laterality-qualifier` extension (`mcode-laterality-qualifier-vs`: Left/Right/Bilateral/Midline). */
export interface Shc2OncologyMcodeLateralityExtension {
  /** Always `"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier"`. */
  url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-laterality-qualifier";
  /** SNOMED CT laterality qualifier (`7771000`, `24028007`, `51440002`, or `399488007`). */
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
}

/** Closed `Condition.stage` entry referencing `Shc2OncologyMcodeTnmStageGroup`. */
export interface Shc2OncologyMcodeConditionStage {
  /** Stage group summary `CodeableConcept`. */
  summary: Shc2OncologyMcodeCodeableConcept;
  /**
   * Reference to the `Shc2OncologyMcodeTnmStageGroup` Observation (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  assessment: [Shc2OncologyMcodeReference];
}

/** Closed FHIR R4 `Condition` (`shc2-oncology-mcode-secondary-cancer-condition`, derived from `mcode-secondary-cancer-condition`). */
export interface Shc2OncologyMcodeSecondaryCancerCondition {
  /** Always `"Condition"`. */
  resourceType: "Condition";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /**
   * Required `condition-related` extension referencing `Shc2OncologyMcodePrimaryCancerCondition`.
   * @minItems 1
   * @maxItems 1
   */
  extension: [Shc2OncologyMcodeRelatedConditionExtension];
  /** Clinical status (`condition-clinical` ValueSet: `active | recurrence | relapse | inactive | remission | resolved`). */
  clinicalStatus: Shc2OncologyMcodeCodeableConcept;
  /** Verification status (`condition-ver-status#confirmed`). */
  verificationStatus: Shc2OncologyMcodeCodeableConcept;
  /**
   * Category (`condition-category#problem-list-item`).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2OncologyMcodeCodeableConcept];
  /** Secondary neoplasm code (SNOMED CT `128462008` + optional ICD-10-CM + description `text`). */
  code: Shc2OncologyMcodeCodeableConcept;
  /**
   * Metastatic anatomic body site (`1` entry with required `text` and optional SNOMED coding).
   * @minItems 1
   * @maxItems 1
   */
  bodySite: [Shc2OncologyMcodeCodeableConcept];
  /** Reference to the `Patient` entry. */
  subject: Shc2OncologyMcodeReference;
}

/** Closed `condition-related` extension linking secondary cancer to primary cancer. */
export interface Shc2OncologyMcodeRelatedConditionExtension {
  /** Always `"http://hl7.org/fhir/StructureDefinition/condition-related"`. */
  url: "http://hl7.org/fhir/StructureDefinition/condition-related";
  /** Reference to `Shc2OncologyMcodePrimaryCancerCondition`. */
  valueReference: Shc2OncologyMcodeReference;
}

/** Closed FHIR R4 `Observation` (`shc2-oncology-mcode-tnm-stage-group`, derived from `mcode-tnm-stage-group`). */
export interface Shc2OncologyMcodeTnmStageGroup {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Observation category (`observation-category#exam` / `imaging`).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2OncologyMcodeCodeableConcept];
  /** Clinical (`SNOMED#399537006` / `LOINC#21908-9`) or pathologic (`SNOMED#399588009` / `LOINC#21902-2`) TNM stage group code. */
  code: Shc2OncologyMcodeCodeableConcept;
  /** Reference to the `Patient` entry. */
  subject: Shc2OncologyMcodeReference;
  /**
   * Reference to `Shc2OncologyMcodePrimaryCancerCondition` (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  focus: [Shc2OncologyMcodeReference];
  /** Optional staging determination date (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`). */
  effectiveDateTime?: OncologyDate;
  /** Overall AJCC stage group `CodeableConcept` (verified AJCC SNOMED CT `1222xxx` or escape). */
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
  /** Staging method (e.g., `SNOMED#897275008` AJCC 8th edition). */
  method: Shc2OncologyMcodeCodeableConcept;
  /**
   * Optional references (`1..=3`) to individual T, N, and M category `Observation`s.
   * @minItems 1
   * @maxItems 3
   */
  hasMember?: Shc2OncologyMcodeReference[];
}

/**
 * Closed FHIR R4 `Observation` for individual T, N, or M category (`shc2-oncology-mcode-tnm-primary-tumor`,
 * `shc2-oncology-mcode-tnm-regional-nodes`, or `shc2-oncology-mcode-tnm-distant-metastases`).
 */
export interface Shc2OncologyMcodeTnmCategoryObservation {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Observation category (`observation-category#exam` / `imaging`).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2OncologyMcodeCodeableConcept];
  /** Clinical or pathologic T / N / M category SNOMED or LOINC code. */
  code: Shc2OncologyMcodeCodeableConcept;
  /** Reference to the `Patient` entry. */
  subject: Shc2OncologyMcodeReference;
  /**
   * Optional reference to `Shc2OncologyMcodePrimaryCancerCondition` (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  focus?: [Shc2OncologyMcodeReference];
  /** Optional staging date matching `TnmStageGroup.effectiveDateTime`. */
  effectiveDateTime?: OncologyDate;
  /** T, N, or M category value (e.g., `{ text: "cT2b" }` or AJCC SNOMED CT `CodeableConcept`). */
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
  /** Staging method matching `TnmStageGroup.method`. */
  method: Shc2OncologyMcodeCodeableConcept;
}

/** Closed FHIR R4 `Observation` (`shc2-oncology-mcode-cancer-stage`, derived from `mcode-cancer-stage` for non-TNM staging systems such as FIGO, Ann Arbor, Rai, Binet, ISS, or Gleason). */
export interface Shc2OncologyMcodeCancerStage {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Category (`observation-category#exam`).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2OncologyMcodeCodeableConcept];
  /** Non-TNM cancer staging observation code (MUST NOT use TNM/ECOG/KPS/GenomicVariant/DiseaseStatus codes). */
  code: Shc2OncologyMcodeCodeableConcept;
  /** Reference to the `Patient` entry. */
  subject: Shc2OncologyMcodeReference;
  /**
   * Reference to `Shc2OncologyMcodePrimaryCancerCondition` (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  focus: [Shc2OncologyMcodeReference];
  /** Optional staging determination date (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`). */
  effectiveDateTime?: OncologyDate;
  /** Non-TNM stage value `CodeableConcept`. */
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
  /** Optional staging system/method `CodeableConcept`. */
  method?: Shc2OncologyMcodeCodeableConcept;
}

/** Closed `mcode-cancer-disease-status-evidence-type` extension on `Shc2OncologyMcodeCancerDiseaseStatus`. */
export interface Shc2OncologyMcodeDiseaseStatusEvidenceExtension {
  /** Always `"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-disease-status-evidence-type"`. */
  url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-cancer-disease-status-evidence-type";
  /** Evidence type `CodeableConcept` (e.g., `SNOMED#363679005` Imaging, `SNOMED#252416005` Histopathology). */
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
}

/** Closed FHIR R4 `Observation` (`shc2-oncology-mcode-cancer-disease-status`, derived from `mcode-cancer-disease-status`, `LOINC#97509-4`). */
export interface Shc2OncologyMcodeCancerDiseaseStatus {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /**
   * Optional `mcode-cancer-disease-status-evidence-type` extensions (`1..=4` entries when present).
   * @minItems 1
   * @maxItems 4
   */
  extension?: Shc2OncologyMcodeDiseaseStatusEvidenceExtension[];
  /** Always `"final"`. */
  status: "final";
  /** Always `LOINC#97509-4` (*Cancer Disease Progression*). */
  code: Shc2OncologyMcodeCodeableConcept;
  /** Reference to the `Patient` entry. */
  subject: Shc2OncologyMcodeReference;
  /**
   * Optional reference to `Shc2OncologyMcodePrimaryCancerCondition` (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  focus?: [Shc2OncologyMcodeReference];
  /** Optional disease status assessment date (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`). */
  effectiveDateTime?: OncologyDate;
  /** Disease status trend `CodeableConcept` (`mcode-condition-status-trend-vs`: improved/stable/worsened/undetermined or escape). */
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
}

/** Closed FHIR R4 `Observation` (`shc2-oncology-mcode-ecog-performance-status`, derived from `mcode-ecog-performance-status`). */
export interface Shc2OncologyMcodeEcogPerformanceStatus {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Category (`observation-category#exam`).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2OncologyMcodeCodeableConcept];
  /** Always `LOINC#89247-1` (*ECOG Performance Status score*). */
  code: Shc2OncologyMcodeCodeableConcept;
  /** Reference to the `Patient` entry. */
  subject: Shc2OncologyMcodeReference;
  /** Optional assessment date. */
  effectiveDateTime?: OncologyDate;
  /**
   * ECOG performance status integer grade (`0..=4`).
   * @minimum 0
   * @maximum 4
   */
  valueInteger: EcogScore;
  /**
   * Optional LOINC `LL529-9` interpretation (`LA9622-7`..`LA9626-8`).
   * @minItems 1
   * @maxItems 1
   */
  interpretation?: [Shc2OncologyMcodeCodeableConcept];
}

/** Closed FHIR R4 `Observation` (`shc2-oncology-mcode-karnofsky-performance-status`, derived from `mcode-karnofsky-performance-status`). */
export interface Shc2OncologyMcodeKarnofskyPerformanceStatus {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Category (`observation-category#exam`).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2OncologyMcodeCodeableConcept];
  /** Always `LOINC#89243-0` (*Karnofsky Performance Status score*). */
  code: Shc2OncologyMcodeCodeableConcept;
  /** Reference to the `Patient` entry. */
  subject: Shc2OncologyMcodeReference;
  /** Optional assessment date. */
  effectiveDateTime?: OncologyDate;
  /**
   * Karnofsky performance status integer score (`10..=100` in exact steps of `10`).
   * @minimum 10
   * @maximum 100
   */
  valueInteger: KarnofskyScore;
}

/** Closed FHIR R4 `Observation` (`shc2-oncology-mcode-tumor-marker-test`, derived from `mcode-tumor-marker-test`). */
export interface Shc2OncologyMcodeTumorMarkerTest {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Category (`observation-category#laboratory`).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2OncologyMcodeCodeableConcept];
  /** Tumor marker LOINC code (`85337-4` ER, `85339-0` PR, `48676-1` HER2, `85147-7` PD-L1, `81695-9` MSI, `94076-7` TMB, or custom; NOT `69548-6`). */
  code: Shc2OncologyMcodeCodeableConcept;
  /** Reference to the `Patient` entry. */
  subject: Shc2OncologyMcodeReference;
  /**
   * Optional reference to `Shc2OncologyMcodePrimaryCancerCondition` (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  focus?: [Shc2OncologyMcodeReference];
  /** Optional assay date. */
  effectiveDateTime?: OncologyDate;
  /** Qualitative/interpretive result `CodeableConcept` (mutually exclusive with `valueQuantity`). */
  valueCodeableConcept?: Shc2OncologyMcodeCodeableConcept;
  /** Exact-decimal quantitative result `Quantity` (mutually exclusive with `valueCodeableConcept`, e.g. Oncotype DX, TMB, PSA). */
  valueQuantity?: Shc2OncologyMcodeQuantity;
  /**
   * Optional clinical interpretation (`1` entry, e.g. `v3-ObservationInterpretation#H` High).
   * @minItems 1
   * @maxItems 1
   */
  interpretation?: [Shc2OncologyMcodeCodeableConcept];
  /**
   * Optional semi-quantitative or quantitative assay readout note (`1` entry, e.g. `"TPS 70%"`, `"4.2 mut/Mb"`).
   * @minItems 1
   * @maxItems 1
   */
  note?: [Shc2OncologyMcodeAnnotation];
}

/** Closed FHIR R4 `Observation` (`shc2-oncology-mcode-genomic-variant`, derived from `mcode-genomic-variant`). */
export interface Shc2OncologyMcodeGenomicVariant {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Category (`observation-category#laboratory`).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2OncologyMcodeCodeableConcept];
  /** Always `LOINC#69548-6` (*Genetic variant assessment*). */
  code: Shc2OncologyMcodeCodeableConcept;
  /** Reference to the `Patient` entry. */
  subject: Shc2OncologyMcodeReference;
  /**
   * Optional reference to `Shc2OncologyMcodePrimaryCancerCondition` (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  focus?: [Shc2OncologyMcodeReference];
  /** Optional assay date. */
  effectiveDateTime?: OncologyDate;
  /** Required LOINC `LL1971-2` variant presence status (`LA9633-4` Present, `LA9634-2` Absent, `LA11884-6` Indeterminate, `LA18198-4` No call) with optional clinical label `text`. */
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
  /**
   * Optional variant nomenclature readout note (`1` entry, e.g. `"p.L858R (exon 21)"`).
   * @minItems 1
   * @maxItems 1
   */
  note?: [Shc2OncologyMcodeAnnotation];
  /**
   * Required `gene-studied` component (`1` entry, `LOINC#48018-6` + HGNC `http://www.genenames.org` coding).
   * @minItems 1
   * @maxItems 1
   */
  component: [Shc2OncologyMcodeGeneStudiedComponent];
}

/** Closed `gene-studied` component (`LOINC#48018-6`) on `Shc2OncologyMcodeGenomicVariant`. */
export interface Shc2OncologyMcodeGeneStudiedComponent {
  /** Always `LOINC#48018-6` (*Gene studied [ID]*). */
  code: Shc2OncologyMcodeCodeableConcept;
  /** HGNC gene `CodeableConcept` (`http://www.genenames.org`, e.g. `HGNC:3236` EGFR). */
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
}

/** Closed FHIR R4 `MedicationStatement` (`shc2-oncology-mcode-medication-statement`, excludes `entered-in-error`). */
export interface Shc2OncologyMcodeMedicationStatement {
  /** Always `"MedicationStatement"`. */
  resourceType: "MedicationStatement";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /**
   * Required `mcode-procedure-intent` extension (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  extension: [Shc2OncologyMcodeProcedureIntentExtension];
  /** Active or historical medication status (`entered-in-error` excluded). */
  status: TherapyStatus;
  /**
   * Optional termination/hold reason (`1` entry, aligned with `mcode-treatment-termination-reason-vs`).
   * @minItems 1
   * @maxItems 1
   */
  statusReason?: [Shc2OncologyMcodeCodeableConcept];
  /** Regimen or antineoplastic medication `CodeableConcept`. */
  medicationCodeableConcept: Shc2OncologyMcodeCodeableConcept;
  /** Reference to the `Patient` entry. */
  subject: Shc2OncologyMcodeReference;
  /** Regimen effective period (`start` required, `end` optional). */
  effectivePeriod: Shc2OncologyMcodePeriod;
  /**
   * Reference to `Shc2OncologyMcodePrimaryCancerCondition` (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  reasonReference: [Shc2OncologyMcodeReference];
  /**
   * Optional cycle count (`"Cycles: X/Y"`, `"Cycles completed: X"`, `"Cycles planned: Y"`) and/or
   * cumulative cardiotoxic exposure (`"Cardiotoxic cumulative dose: ..."`) annotations (`1..=2`).
   * @minItems 1
   * @maxItems 2
   */
  note?: Shc2OncologyMcodeAnnotation[];
}

/** Closed `mcode-procedure-intent` extension on `Shc2OncologyMcodeMedicationStatement`. */
export interface Shc2OncologyMcodeProcedureIntentExtension {
  /** Always `"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent"`. */
  url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-procedure-intent";
  /** Treatment intent `CodeableConcept` (SNOMED CT curative/adjuvant/neoadjuvant/palliative/maintenance or escape). */
  valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
}

/** Closed FHIR R4 `Flag` (`shc2-oncology-mcode-immunotherapy-flag`, `codec-derived` emergency irAE alert). */
export interface Shc2OncologyMcodeImmunotherapyFlag {
  /** Always `"Flag"`. */
  resourceType: "Flag";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata allowing `profile` and `codec-derived` `tag`. */
  meta?: Shc2OncologyMcodeDerivedMeta;
  /** Always `"active"`. */
  status: "active";
  /**
   * Category (`flag-category#drug`).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2OncologyMcodeCodeableConcept];
  /** Always `SNOMED#76334006` (*Immunological therapy*) with `"IMMUNOTHERAPY ALERT (irAE risk): <regimen> - ..."` text. */
  code: Shc2OncologyMcodeCodeableConcept;
  /** Reference to the `Patient` entry. */
  subject: Shc2OncologyMcodeReference;
  /** Exposure period matching the corresponding `MedicationStatement.effectivePeriod`. */
  period: Shc2OncologyMcodePeriod;
  /** Optional reference to the oncologist `Practitioner` or cancer center `Organization`. */
  author?: Shc2OncologyMcodeReference;
}

/** Closed FHIR R4 `BodyStructure` (`shc2-oncology-mcode-radiotherapy-volume`, derived from `mcode-radiotherapy-volume`). */
export interface Shc2OncologyMcodeRadiotherapyVolume {
  /** Always `"BodyStructure"`. */
  resourceType: "BodyStructure";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /**
   * Target anatomic volume description, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  description: string;
  /** Reference to the `Patient` entry. */
  patient: Shc2OncologyMcodeReference;
}

/** Closed FHIR R4 `Procedure` (`shc2-oncology-mcode-radiotherapy-course-summary`, derived from `mcode-radiotherapy-course-summary`). */
export interface Shc2OncologyMcodeRadiotherapyCourseSummary {
  /** Always `"Procedure"`. */
  resourceType: "Procedure";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /**
   * Required 3 mCODE radiotherapy extensions: `mcode-radiotherapy-sessions`,
   * `mcode-radiotherapy-dose-delivered-to-volume`, and `mcode-radiotherapy-modality-and-technique`.
   * @minItems 3
   * @maxItems 3
   */
  extension: Shc2OncologyMcodeRadiotherapyExtension[];
  /** `"completed"` (when `performedPeriod.end` is present) or `"in-progress"` (when omitted). */
  status: RadiotherapyStatus;
  /** Optional category (`SNOMED#108290001` Radiation oncology AND/OR radiotherapy). */
  category?: Shc2OncologyMcodeCodeableConcept;
  /** Radiotherapy course code (`SNOMED#1217123003` Radiotherapy course of treatment + `text`). */
  code: Shc2OncologyMcodeCodeableConcept;
  /** Reference to the `Patient` entry. */
  subject: Shc2OncologyMcodeReference;
  /** Course treatment period (`start` required, `end` optional). */
  performedPeriod: Shc2OncologyMcodePeriod;
  /**
   * Reference to `Shc2OncologyMcodePrimaryCancerCondition` (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  reasonReference: [Shc2OncologyMcodeReference];
  /**
   * Optional target anatomic site (`1` entry whose `text` matches the paired `RadiotherapyVolume.description`).
   * @minItems 1
   * @maxItems 1
   */
  bodySite?: [Shc2OncologyMcodeCodeableConcept];
  /**
   * Optional human-readable dose summary note (`"Total dose: <Gy> Gy (<cGy> cGy) in <N> fractions (...)."`).
   * @minItems 1
   * @maxItems 1
   */
  note?: [Shc2OncologyMcodeAnnotation];
}

/** Discriminated union of the 3 canonical mCODE 4.0.0 extensions on `Shc2OncologyMcodeRadiotherapyCourseSummary`. */
export type Shc2OncologyMcodeRadiotherapyExtension =
  | Shc2OncologyMcodeRtSessionsExtension
  | Shc2OncologyMcodeRtDoseExtension
  | Shc2OncologyMcodeRtModalityAndTechniqueExtension;

/** Closed `mcode-radiotherapy-sessions` extension. */
export interface Shc2OncologyMcodeRtSessionsExtension {
  /** Always `"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions"`. */
  url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-sessions";
  /**
   * Total number of radiotherapy treatment fractions (`1..=100`).
   * @minimum 1
   * @maximum 100
   */
  valueUnsignedInt: number;
}

/** Closed `mcode-radiotherapy-dose-delivered-to-volume` complex extension. */
export interface Shc2OncologyMcodeRtDoseExtension {
  /** Always `"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume"`. */
  url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-dose-delivered-to-volume";
  /**
   * Sub-extensions: required `volume`, required `totalDoseDelivered`, optional `fractionsDelivered`.
   * @minItems 2
   * @maxItems 3
   */
  extension: Shc2OncologyMcodeRtDoseSubExtension[];
}

/** Sub-extensions inside `mcode-radiotherapy-dose-delivered-to-volume`. */
export type Shc2OncologyMcodeRtDoseSubExtension =
  | {
      /** Always `"volume"`. */
      url: "volume";
      /** Reference to the paired `Shc2OncologyMcodeRadiotherapyVolume` (`BodyStructure`). */
      valueReference: Shc2OncologyMcodeReference;
    }
  | {
      /** Always `"totalDoseDelivered"`. */
      url: "totalDoseDelivered";
      /** Delivered physical radiation dose in UCUM `cGy` (`1..=50000`, per mCODE 4.0.0 `patternQuantity`). */
      valueQuantity: Shc2OncologyMcodeCgyQuantity;
    }
  | {
      /** Always `"fractionsDelivered"`. */
      url: "fractionsDelivered";
      /**
       * Fractions delivered to this volume (`1..=100`, matching `mcode-radiotherapy-sessions`).
       * @minimum 1
       * @maximum 100
       */
      valueUnsignedInt: number;
    };

/** Closed UCUM `cGy` Quantity matching `mcode-radiotherapy-dose-delivered-to-volume.totalDoseDelivered`. */
export interface Shc2OncologyMcodeCgyQuantity {
  /**
   * Exact integer centigray (`1..=50000`, e.g., `5000` = `50 Gy`, `2700` = `27 Gy`).
   * @minimum 1
   * @maximum 50000
   */
  value: number;
  /** Always `"cGy"`. */
  unit: "cGy";
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /** Always `"cGy"`. */
  code: "cGy";
}

/** Closed `mcode-radiotherapy-modality-and-technique` complex extension. */
export interface Shc2OncologyMcodeRtModalityAndTechniqueExtension {
  /** Always `"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique"`. */
  url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality-and-technique";
  /**
   * Canonical full-URL sub-extensions (`mcode-radiotherapy-modality` and optional `mcode-radiotherapy-technique`).
   * @minItems 1
   * @maxItems 2
   */
  extension: Shc2OncologyMcodeRtModTechSubExtension[];
}

/** Sub-extensions inside `mcode-radiotherapy-modality-and-technique`. */
export type Shc2OncologyMcodeRtModTechSubExtension =
  | {
      /** Always `"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality"`. */
      url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-modality";
      /** Radiotherapy modality `CodeableConcept` (`mcode-radiotherapy-modality-vs`). */
      valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
    }
  | {
      /** Always `"http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-technique"`. */
      url: "http://hl7.org/fhir/us/mcode/StructureDefinition/mcode-radiotherapy-technique";
      /** Radiotherapy technique `CodeableConcept` (`mcode-radiotherapy-technique-vs`). */
      valueCodeableConcept: Shc2OncologyMcodeCodeableConcept;
    };

/** Closed FHIR R4 `Procedure` (`shc2-oncology-mcode-surgical-procedure`, derived from `mcode-cancer-related-surgical-procedure`). */
export interface Shc2OncologyMcodeSurgicalProcedure {
  /** Always `"Procedure"`. */
  resourceType: "Procedure";
  /** Optional FHIR logical ID. */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2OncologyMcodeResourceMeta;
  /** Always `"completed"`. */
  status: "completed";
  /** Optional category (`SNOMED#387713003` Surgical procedure). */
  category?: Shc2OncologyMcodeCodeableConcept;
  /** Surgical procedure description/code (`CodeableConcept`, MUST NOT be `SNOMED#1217123003`). */
  code: Shc2OncologyMcodeCodeableConcept;
  /** Reference to the `Patient` entry. */
  subject: Shc2OncologyMcodeReference;
  /** Date of surgery (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`). */
  performedDateTime: OncologyDate;
  /**
   * Reference to `Shc2OncologyMcodePrimaryCancerCondition` (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  reasonReference: [Shc2OncologyMcodeReference];
  /** Optional pathologic surgical margin outcome (SNOMED CT R0 `55182004`, R1 `1222639002`, R2 `1222640000`, unknown `261665006`, or escape). */
  outcome?: Shc2OncologyMcodeCodeableConcept;
}

/* ── Closed FHIR R4 Datatypes & Metadata ── */

/** Closed resource `Meta` carrying only `profile`. */
export interface Shc2OncologyMcodeResourceMeta {
  /**
   * Non-empty array of declared profile canonical URLs.
   * @minItems 1
   */
  profile: string[];
}

/** Closed resource `Meta` for `codec-derived` `Flag` resources carrying optional `profile` and/or `tag`. */
export interface Shc2OncologyMcodeDerivedMeta {
  /**
   * Optional array of declared profile canonical URLs.
   * @minItems 1
   */
  profile?: string[];
  /**
   * Optional `codec-derived` provenance tag (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  tag?: [Shc2OncologyMcodeCoding];
}

/** Closed FHIR `Reference` carrying only `reference`. */
export interface Shc2OncologyMcodeReference {
  /**
   * Internal Bundle reference (`fullUrl` such as `"resource:0"` / `"urn:uuid:..."` or `"ResourceType/id"`).
   * @maxLength 512
   */
  reference: string;
}

/** Closed FHIR `Identifier` for `Bundle.identifier`. */
export interface Shc2OncologyMcodeIdentifier {
  /**
   * Optional identifier system URI, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  system?: string;
  /**
   * Identifier value, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  value: string;
}

/** Closed FHIR `Identifier` for `Patient.identifier` (requires both `system` and `value`). */
export interface Shc2OncologyMcodePatientIdentifier {
  /**
   * Identifier system URI, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  system: string;
  /**
   * Identifier value, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  value: string;
}

/** Closed FHIR `Coding` (`system`, `code`, optional `display`). */
export interface Shc2OncologyMcodeCoding {
  /**
   * Terminology code system URI, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  system: string;
  /**
   * Code symbol within the system, `1..=64` UTF-8 bytes.
   * @maxLength 64
   */
  code: string;
  /**
   * Optional human-readable display text, `1..=160` UTF-8 bytes.
   * @maxLength 160
   */
  display?: string;
}

/** Closed FHIR `CodeableConcept` (`1..=4` codings and/or `text`). */
export interface Shc2OncologyMcodeCodeableConcept {
  /**
   * Optional array of `1..=4` closed `Coding` entries.
   * @minItems 1
   * @maxItems 4
   */
  coding?: Shc2OncologyMcodeCoding[];
  /**
   * Optional plain-text label, `1..=256` UTF-8 bytes.
   * @maxLength 256
   */
  text?: string;
}

/** Closed FHIR `Period` (`start` required, `end` optional). */
export interface Shc2OncologyMcodePeriod {
  /** Period start date (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`). */
  start: OncologyDate;
  /** Optional period end date (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`). */
  end?: OncologyDate;
}

/** Closed FHIR `Annotation` carrying only `text`. */
export interface Shc2OncologyMcodeAnnotation {
  /**
   * Annotation text, `1..=256` UTF-8 bytes.
   * @maxLength 256
   */
  text: string;
}

/** Closed FHIR `Quantity` (`shc2-oncology-mcode-quantity`, exact zero-float decimal). */
export interface Shc2OncologyMcodeQuantity {
  /** Exact finite decimal value (`<= 9` fractional digits, mantissa `<= 9007199254740991`). */
  value: number;
  /** Optional FHIR quantity comparator (`<`, `<=`, `>=`, `>`). */
  comparator?: QuantityComparator;
  /**
   * Optional human-readable unit label, `1..=64` UTF-8 bytes.
   * @maxLength 64
   */
  unit?: string;
  /**
   * Optional unit code system URI (e.g., `"http://unitsofmeasure.org"`), `1..=128` UTF-8 bytes. Required when `code` is present.
   * @maxLength 128
   */
  system?: string;
  /**
   * Optional coded unit symbol (e.g., `"1"`, `"ng/mL"`, `"1/1000000{Base}"`), `1..=64` UTF-8 bytes.
   * @maxLength 64
   */
  code?: string;
}

/** Closed phone `ContactPoint` (`system: "phone"`, `value`). */
export interface Shc2OncologyMcodePhoneContactPoint {
  /** Always `"phone"`. */
  system: "phone";
  /**
   * Telephone number, `1..=40` UTF-8 bytes.
   * @maxLength 40
   */
  value: string;
}

/* ── Embedded SMART Health Link ── */

/** Optional embedded SMART Health Link (`shlink`) pointing to full oncology records. */
export interface ShlInput {
  /**
   * HTTPS manifest URL (`1..=256` UTF-8 bytes).
   * @maxLength 256
   */
  url: string;
  /**
   * 32-byte AES-256-GCM key encoded as 43 unpadded base64url characters.
   * @pattern ^[A-Za-z0-9_-]{43}$
   */
  key: string;
  /**
   * Optional Unix epoch expiration timestamp in seconds (`0..=9007199254740991`).
   * @minimum 0
   * @maximum 9007199254740991
   */
  exp?: number;
  /**
   * Optional SHL flag string (e.g., `"L"`, `"P"`, `"LP"`), `1..=8` bytes.
   * @maxLength 8
   */
  flag?: string;
  /**
   * Optional human-readable label (`1..=80` UTF-8 bytes).
   * @maxLength 80
   */
  label?: string;
  /** Optional SHL protocol version (always `1` when present). */
  v?: 1;
}

/* ── Primitives & Enumerations ── */

/** FHIR R4 logical ID (`[A-Za-z0-9\-\.]{1,64}`). @pattern ^[A-Za-z0-9\-\.]{1,64}$ */
export type FhirId = string;

/** FHIR R4 `instant` (`YYYY-MM-DDTHH:MM:SS(.frac)?(Z|±HH:MM)`). */
export type FhirInstant = string;

/** Calendar date (`YYYY`, `YYYY-MM`, or `YYYY-MM-DD`) in `1900..=2155`. @pattern ^\d{4}(-\d{2}(-\d{2})?)?$ */
export type OncologyDate = string;

/**
 * FHIR R4 Quantity comparator (`http://hl7.org/fhir/quantity-comparator`).
 * @profile-fixed Required FHIR R4 Quantity.comparator ValueSet (`<`, `<=`, `>=`, `>`).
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
 * Active/historical systemic therapy `MedicationStatement.status` (`http://hl7.org/fhir/CodeSystem/medication-statement-status`).
 * @profile-fixed Excludes `entered-in-error` so erroneous chemotherapy/immunotherapy records are never carried on a patient emergency card.
 */
export type TherapyStatus =
  /** Currently receiving therapy. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|active */
  | "active"
  /** Therapy course completed. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|completed */
  | "completed"
  /** Planned or scheduled future therapy. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|intended */
  | "intended"
  /** Discontinued before planned completion. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|stopped */
  | "stopped"
  /** Temporarily held / paused. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|on-hold */
  | "on-hold"
  /** Status unknown. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|unknown */
  | "unknown"
  /** Prescribed or planned therapy not taken. @code http://hl7.org/fhir/CodeSystem/medication-statement-status|not-taken */
  | "not-taken";

/**
 * Radiotherapy course status (`http://hl7.org/fhir/event-status`).
 * @profile-fixed Closed by `Shc2OncologyMcodeRadiotherapyCourseSummary` (`in-progress` when `performedPeriod.end` is absent; `completed` when `performedPeriod.end` is present); erroneous, cancelled, or unperformed courses are omitted from summary cards.
 */
export type RadiotherapyStatus =
  /** Completed course (requires `performedPeriod.end`). @code http://hl7.org/fhir/event-status|completed */
  | "completed"
  /** Ongoing course (requires `performedPeriod.end` omitted). @code http://hl7.org/fhir/event-status|in-progress */
  | "in-progress";

/** ECOG Performance Status grade (`0..=4`, `LOINC#89247-1`). */
export type EcogScore =
  /** Fully active without restriction. @code http://loinc.org|LA9622-7 */
  | 0
  /** Restricted in strenuous activity; ambulatory and able to do light work. @code http://loinc.org|LA9623-5 */
  | 1
  /** Ambulatory and capable of all self-care; up > 50% of waking hours. @code http://loinc.org|LA9624-3 */
  | 2
  /** Limited self-care; confined to bed or chair > 50% of waking hours. @code http://loinc.org|LA9625-0 */
  | 3
  /** Completely disabled; totally confined to bed or chair. @code http://loinc.org|LA9626-8 */
  | 4;

/** Karnofsky Performance Status score (`10..=100` in exact steps of `10`, `LOINC#89243-0`). */
export type KarnofskyScore = 10 | 20 | 30 | 40 | 50 | 60 | 70 | 80 | 90 | 100;
