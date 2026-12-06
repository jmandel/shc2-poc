/**
 * pgx-cpic model: closed FHIR R4 card-contents contract for a 14-gene CPIC pharmacogenomics
 * diplotype panel with deterministic predicted phenotype and therapeutic-implication expansion,
 * derived directly from HL7 FHIR Genomics Reporting STU3 (`hl7.fhir.uv.genomics-reporting#3.0.0`).
 *
 * Normative TypeScript definition of the JSON card contents encoded by `shc_encode` and emitted
 * by `shc_decode` in `pgx-cpic.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/pgx-cpic/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-bundle`, closed derivative
 *   of `hl7.fhir.uv.genomics-reporting#3.0.0`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset;
 *   `shc_encode(shc_decode(wire)) === wire` bit-for-bit; non-canonical wire payloads rejected)
 * - Wire & precision: 14-bit tested-gene mask + bit 15 custom-gene escape sentinel (`0x8000`) +
 *   LSB-first `2..=5`-bit diplotype codes over an embedded CPIC 2026-03 allele/guideline snapshot,
 *   `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`, `<= 4096` uncompressed bytes) for names,
 *   custom escape diplotypes, and custom escaped genes (`CodeableConcept`), max `4096` wire bytes
 * - Derived artifacts: predicted phenotype `Observation` (`shc2-pgx-cpic-phenotype`, `LOINC#53040-2`)
 *   for every tested gene and actionable CPIC drug-gene `therapeutic-implication` `Observation`
 *   (`shc2-pgx-cpic-therapeutic-implication`, `tbd-codes-cs#therapeutic-implication`)
 *   deterministically synthesized on decode and tagged
 *   `https://lab.smarthealth.cards/CodeSystem/codec-provenance#codec-derived` (optional on input;
 *   when present on input, verified against the immutable CPIC 2026-03 table)
 * - Entry type: `Shc2PgxCpicCardContents` (`shc_encode` accepts ONLY
 *   `{ "bundle": Shc2PgxCpicBundle, "shlink"?: ShlInput }`; `shc_decode` ALWAYS emits
 *   `{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout), [`MAPPING.md`](./MAPPING.md)
 *   (FHIR mapping), and [`profiles/`](./profiles/) (compiled closed FHIR R4 StructureDefinitions)
 *
 * Conventions
 * - Closed FHIR profiles: Every resource and complex datatype accepts ONLY the closed fields
 *   declared in `codecs/pgx-cpic/profiles/input/fsh/*.fsh`. Contained resources, `implicitRules`,
 *   `language`, `text` narratives, `extensions`, `modifierExtension`, primitive extensions (`_*`),
 *   `entered-in-error` statuses, unknown keys, duplicate keys, and dangling references are strictly
 *   rejected.
 * - Dates: `Patient.birthDate`, `DiagnosticReport.effectiveDateTime`, and
 *   `Observation.effectiveDateTime` are ISO calendar dates `YYYY-MM-DD` in
 *   `1900-01-01..=2079-06-06` (`u16` day offset `0..=65535` since `1900-01-01`).
 * - Built-in genes & diplotypes vs escapes: Built-in genes (14 core CPIC genes using HGNC
 *   `http://www.genenames.org`) with built-in diplotypes pack into `2..=5` bits and expand into
 *   predicted phenotypes + CPIC `therapeutic-implication` Observations. Escape diplotypes and custom
 *   `CodeableConcept` genes (`1..=16` per panel) round-trip losslessly via `strpool` and decode as
 *   `Indeterminate` (`LOINC#LA11884-6`) with zero derived therapeutic implications.
 * - Text encoding: Every free-text string MUST be non-empty valid UTF-8 with no ASCII control
 *   characters (`< 0x20` or `0x7F`).
 */

/* ── Top-level card-contents envelope ── */

/**
 * Canonical CODEC-ABI v0.2 card-contents envelope accepted by `shc_encode` and emitted by
 * `shc_decode` for `pgx-cpic`.
 *
 * Strictly requires `bundle` (`Shc2PgxCpicBundle`) and accepts an optional embedded SMART Health
 * Link (`shlink`). Bare `{ "resourceType": "Bundle", ... }`, empty `{}`, link-only
 * `{ "shlink": ... }`, and unknown keys are rejected.
 */
export interface Shc2PgxCpicCardContents {
  /**
   * Closed FHIR R4 `collection` `Bundle` conforming to
   * `https://lab.smarthealth.cards/StructureDefinition/shc2-pgx-cpic-bundle`.
   */
  bundle: Shc2PgxCpicBundle;
  /**
   * Optional embedded SMART Health Link pointing to the full laboratory report or
   * post-quantum signature manifest.
   */
  shlink?: ShlInput;
}

/* ── Closed FHIR R4 Bundle & Entry Envelope ── */

/**
 * Closed FHIR R4 `collection` `Bundle` profile (`shc2-pgx-cpic-bundle`).
 *
 * Entry cardinalities enforced by `pgx-cpic.wasm` and `Shc2PgxCpicBundle`:
 * - `Patient` (`Shc2PgxCpicPatient`): exactly `1`
 * - `Organization` (`Shc2PgxCpicOrganization`): `0..1` (performing genomics laboratory)
 * - `DiagnosticReport` (`Shc2PgxCpicGenomicReport`): exactly `1`
 * - `Observation` primary genotype (`Shc2PgxCpicGenotype`): `1..30` (up to 14 built-in + 16 custom)
 * - `Observation` derived phenotype (`Shc2PgxCpicPhenotype`, `codec-derived`): `0..30` (optional on input; emitted 1-to-1 with genotypes on decode)
 * - `Observation` derived therapeutic implication (`Shc2PgxCpicTherapeuticImplication`, `codec-derived`): `0..*` (optional on input; emitted for every actionable CPIC rule on decode)
 */
export interface Shc2PgxCpicBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Optional FHIR logical ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed Bundle metadata (`profile` only; `tag` forbidden on Bundle). */
  meta?: Shc2PgxCpicResourceMeta;
  /** Always `"collection"`. */
  type: "collection";
  /**
   * Closed list of Bundle entries (`>= 3`: 1 `Patient`, 1 `DiagnosticReport`, 1..30 `Genotype`
   * Observations, optional performing `Organization`, and optional `codec-derived` `Phenotype` and
   * `TherapeuticImplication` Observations).
   * @minItems 3
   */
  entry: Shc2PgxCpicBundleEntry[];
}

/** Single closed `Bundle.entry` pairing a unique `fullUrl` with a closed resource. */
export interface Shc2PgxCpicBundleEntry {
  /**
   * Unique entry URI (`resource:N`, `urn:uuid:...`, or absolute URL), `1..=512` UTF-8 bytes.
   * Decoded output always uses sequential `"resource:N"`.
   * @maxLength 512
   * @example "resource:0"
   */
  fullUrl: string;
  /** Closed FHIR R4 resource conforming to one of the 6 `Shc2PgxCpic*` entry profiles. */
  resource: Shc2PgxCpicBundleResource;
}

/** Discriminated union of all closed resource profiles permitted inside `Shc2PgxCpicBundle.entry[]`. */
export type Shc2PgxCpicBundleResource =
  | Shc2PgxCpicPatient
  | Shc2PgxCpicOrganization
  | Shc2PgxCpicGenomicReport
  | Shc2PgxCpicGenotype
  | Shc2PgxCpicPhenotype
  | Shc2PgxCpicTherapeuticImplication;

/* ── Closed Resource Profiles ── */

/**
 * Closed FHIR R4 `Patient` (`shc2-pgx-cpic-patient`).
 * Required exactly once per Bundle (`resource:0` on decode). An otherwise empty Patient
 * (`{ "resourceType": "Patient", "id": "0" }`) is valid when demographics are omitted.
 */
export interface Shc2PgxCpicPatient {
  /** Always `"Patient"`. */
  resourceType: "Patient";
  /** Optional FHIR logical ID (`"0"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2PgxCpicResourceMeta;
  /**
   * Optional patient name (`1` entry carrying `family` and/or `1..=8` `given` names).
   * @minItems 1
   * @maxItems 1
   */
  name?: [Shc2PgxCpicHumanName];
  /** Optional patient date of birth (`YYYY-MM-DD` in `1900-01-01..=2079-06-06`). */
  birthDate?: PgxDate;
}

/**
 * Closed FHIR R4 `Organization` (`shc2-pgx-cpic-organization`) representing the performing
 * clinical genomics laboratory (`resource:1` on decode when present).
 */
export interface Shc2PgxCpicOrganization {
  /** Always `"Organization"`. */
  resourceType: "Organization";
  /** Optional FHIR logical ID (`"1"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2PgxCpicResourceMeta;
  /**
   * Laboratory display name, `1..=128` UTF-8 bytes, no ASCII control characters.
   * @maxLength 128
   * @example "Meridian Clinical Genomics Lab"
   */
  name: string;
}

/**
 * Closed FHIR R4 `DiagnosticReport` (`shc2-pgx-cpic-genomic-report`), derived directly from
 * `http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genomic-report`.
 */
export interface Shc2PgxCpicGenomicReport {
  /** Always `"DiagnosticReport"`. */
  resourceType: "DiagnosticReport";
  /** Optional FHIR logical ID (`"pgx-report"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2PgxCpicResourceMeta;
  /**
   * Always `"final"`.
   * @profile-fixed Closed by `Shc2PgxCpicGenomicReport`; preliminary/erroneous reports are excluded from summary cards.
   */
  status: "final";
  /**
   * Service category (`1` entry fixed to `v2-0074#GE` Genetics).
   * @minItems 1
   * @maxItems 1
   */
  category: [Shc2PgxCpicGeneticsCategory];
  /** Report code fixed to `LOINC#51969-4` (*Genetic analysis report*). */
  code: Shc2PgxCpicGenomicReportCode;
  /** Reference to the single `Shc2PgxCpicPatient` entry in the Bundle. */
  subject: Shc2PgxCpicReference;
  /** Laboratory test / report date (`YYYY-MM-DD` in `1900-01-01..=2079-06-06`). */
  effectiveDateTime: PgxDate;
  /**
   * Optional reference to the performing `Shc2PgxCpicOrganization` entry (`1` entry when an
   * `Organization` is present in the Bundle; omitted otherwise).
   * @minItems 1
   * @maxItems 1
   */
  performer?: [Shc2PgxCpicReference];
  /**
   * References to every `Genotype`, `Phenotype`, and `TherapeuticImplication` Observation entry
   * in the Bundle (each referenced exactly once).
   * @minItems 1
   */
  result: Shc2PgxCpicReference[];
  /**
   * Optional deterministic CPIC report conclusion string. When present on input, must match the
   * exact CPIC 2026-03 summary text synthesized on decode.
   * @maxLength 512
   */
  conclusion?: string;
}

/**
 * Closed primary pharmacogene genotype/diplotype `Observation` (`shc2-pgx-cpic-genotype`),
 * derived directly from `http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/genotype`.
 */
export interface Shc2PgxCpicGenotype {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID (`"geno-<slug>"` or `"geno-custom-<1..K>"` on decode). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only; primary genotypes MUST NOT carry `codec-derived` tag). */
  meta?: Shc2PgxCpicResourceMeta;
  /**
   * Always `"final"`.
   * @profile-fixed Closed by `Shc2PgxCpicGenotype`.
   */
  status: "final";
  /**
   * Required categories (`2` entries: `observation-category#laboratory` and `v2-0074#GE`).
   * @minItems 2
   * @maxItems 2
   */
  category: [Shc2PgxCpicObservationCategory, Shc2PgxCpicObservationCategory];
  /** Fixed to `LOINC#84413-4` (*Genotype display name*). */
  code: Shc2PgxCpicGenotypeCode;
  /** Reference to the single `Shc2PgxCpicPatient` entry. */
  subject: Shc2PgxCpicReference;
  /** Test date matching `DiagnosticReport.effectiveDateTime` (`YYYY-MM-DD`). */
  effectiveDateTime: PgxDate;
  /**
   * Optional reference to the performing `Shc2PgxCpicOrganization` entry.
   * @minItems 1
   * @maxItems 1
   */
  performer?: [Shc2PgxCpicReference];
  /** Diplotype / genotype call (`text` required `1..=64` UTF-8 bytes; optional CPIC coding for built-in diplotypes). */
  valueCodeableConcept: Shc2PgxCpicGenotypeValue;
  /**
   * Single `gene-studied` component (`LOINC#48018-6`) identifying the tested pharmacogene
   * (built-in HGNC `http://www.genenames.org` coding or custom `CodeableConcept` escape).
   * @minItems 1
   * @maxItems 1
   */
  component: [Shc2PgxCpicGeneStudiedComponent];
}

/**
 * Closed codec-derived predicted metabolizer/function phenotype `Observation`
 * (`shc2-pgx-cpic-phenotype`), derived from `hl7.fhir.uv.genomics-reporting#3.0.0` `finding`.
 * Optional on input; when present, verified against the deterministic CPIC 2026-03 table.
 */
export interface Shc2PgxCpicPhenotype {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID (`"pheno-<slug>"` or `"pheno-custom-<1..K>"` on decode). */
  id?: FhirId;
  /** Required closed metadata carrying the `codec-derived` provenance tag. */
  meta: Shc2PgxCpicDerivedMeta;
  /**
   * Always `"final"`.
   * @profile-fixed Closed by `Shc2PgxCpicPhenotype`.
   */
  status: "final";
  /**
   * Required categories (`2` entries: `observation-category#laboratory` and `v2-0074#GE`).
   * @minItems 2
   * @maxItems 2
   */
  category: [Shc2PgxCpicObservationCategory, Shc2PgxCpicObservationCategory];
  /** Fixed to `LOINC#53040-2` (*Genetic variation's effect on drug metabolism*). */
  code: Shc2PgxCpicPhenotypeCode;
  /** Reference to the single `Shc2PgxCpicPatient` entry. */
  subject: Shc2PgxCpicReference;
  /** Test date matching `DiagnosticReport.effectiveDateTime` (`YYYY-MM-DD`). */
  effectiveDateTime: PgxDate;
  /**
   * Optional reference to the performing `Shc2PgxCpicOrganization` entry.
   * @minItems 1
   * @maxItems 1
   */
  performer?: [Shc2PgxCpicReference];
  /** Predicted phenotype (`LOINC` LA answer coding + CPIC phenotype display text). */
  valueCodeableConcept: Shc2PgxCpicPhenotypeValue;
  /**
   * HL7 `v3-ObservationInterpretation` summary (`N`, `A`, `H`, `NEG`, `POS`, or `IND`).
   * @minItems 1
   * @maxItems 1
   */
  interpretation: [Shc2PgxCpicPhenotypeInterpretation];
  /**
   * Reference to the primary `Shc2PgxCpicGenotype` Observation this phenotype is derived from.
   * @minItems 1
   * @maxItems 1
   */
  derivedFrom: [Shc2PgxCpicReference];
  /**
   * Single `gene-studied` component (`LOINC#48018-6`) matching the referenced genotype.
   * @minItems 1
   * @maxItems 1
   */
  component: [Shc2PgxCpicGeneStudiedComponent];
}

/**
 * Closed codec-derived CPIC drug-gene therapeutic implication `Observation`
 * (`shc2-pgx-cpic-therapeutic-implication`), derived directly from
 * `http://hl7.org/fhir/uv/genomics-reporting/StructureDefinition/therapeutic-implication`.
 * Optional on input; when present, verified against the deterministic CPIC 2026-03 table.
 */
export interface Shc2PgxCpicTherapeuticImplication {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID (`"implication-<1..A>"` on decode). */
  id?: FhirId;
  /** Required closed metadata carrying the `codec-derived` provenance tag. */
  meta: Shc2PgxCpicDerivedMeta;
  /**
   * Always `"final"`.
   * @profile-fixed Closed by `Shc2PgxCpicTherapeuticImplication`.
   */
  status: "final";
  /**
   * Required categories (`2` entries: `observation-category#laboratory` and `v2-0074#GE`).
   * @minItems 2
   * @maxItems 2
   */
  category: [Shc2PgxCpicObservationCategory, Shc2PgxCpicObservationCategory];
  /** Fixed to `tbd-codes-cs#therapeutic-implication` (*Therapeutic Implication*). */
  code: Shc2PgxCpicTherapeuticImplicationCode;
  /** Reference to the single `Shc2PgxCpicPatient` entry. */
  subject: Shc2PgxCpicReference;
  /** Test date matching `DiagnosticReport.effectiveDateTime` (`YYYY-MM-DD`). */
  effectiveDateTime: PgxDate;
  /**
   * Optional reference to the performing `Shc2PgxCpicOrganization` entry.
   * @minItems 1
   * @maxItems 1
   */
  performer?: [Shc2PgxCpicReference];
  /**
   * Clinical severity interpretation (`v3-ObservationInterpretation#AA` or `#A`, with `text`
   * carrying `"high"`, `"moderate"`, or `"low"`).
   * @minItems 1
   * @maxItems 1
   */
  interpretation: [Shc2PgxCpicSeverityInterpretation];
  /**
   * Deterministic CPIC recommendation + immutable 2026-03 snapshot label (`note[0]`) and
   * optional CPIC guideline URL (`note[1]`).
   * @minItems 1
   * @maxItems 2
   */
  note: Shc2PgxCpicAnnotation[];
  /**
   * Reference to the primary `Shc2PgxCpicGenotype` Observation driving this implication.
   * @minItems 1
   * @maxItems 1
   */
  derivedFrom: [Shc2PgxCpicReference];
  /**
   * Exactly 3 Genomics Reporting 3.0.0 components: `therapeutic-implication` (predicted
   * metabolizer/risk code + clinical implication text), `medication-assessed` (`LOINC#51963-7`
   * with RxNorm CUI), and `conclusion-string` (`tbd-codes-cs#conclusion-string` with CPIC
   * recommendation `valueString`).
   * @minItems 3
   * @maxItems 3
   */
  component: Shc2PgxCpicTherapeuticImplicationComponent[];
}

/* ── Closed Complex Datatypes & Components ── */

/** Closed `Meta` for primary resources (`profile` only; `tag` forbidden). */
export interface Shc2PgxCpicResourceMeta {
  /**
   * Declared profile canonical URLs (`1..*`).
   * @minItems 1
   */
  profile: string[];
}

/** Closed `Meta` for codec-derived resources (`profile` optional + required `codec-derived` `tag`). */
export interface Shc2PgxCpicDerivedMeta {
  /**
   * Optional declared profile canonical URLs (`1..*`).
   * @minItems 1
   */
  profile?: string[];
  /**
   * Required `codec-derived` provenance tag (`1` entry).
   * @minItems 1
   * @maxItems 1
   */
  tag: [Shc2PgxCpicProvenanceTag];
}

/** Closed `Coding` for the `codec-derived` provenance tag. */
export interface Shc2PgxCpicProvenanceTag {
  /** Always `"https://lab.smarthealth.cards/CodeSystem/codec-provenance"`. */
  system: "https://lab.smarthealth.cards/CodeSystem/codec-provenance";
  /** Always `"codec-derived"`. */
  code: "codec-derived";
  /** Optional human-readable provenance display string. */
  display?: string;
}

/** Closed FHIR `Reference` carrying only `reference`. */
export interface Shc2PgxCpicReference {
  /**
   * Internal Bundle reference (`resource:N`, `urn:uuid:...`, or `ResourceType/id`), `1..=512` UTF-8 bytes.
   * @maxLength 512
   */
  reference: string;
}

/** Closed FHIR `HumanName` carrying optional `family` and/or `1..=8` `given` names. */
export interface Shc2PgxCpicHumanName {
  /**
   * Patient family (last) name, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  family?: string;
  /**
   * Patient given (first/middle) names, `1..=8` non-empty strings (`1..=64` UTF-8 bytes each).
   * @minItems 1
   * @maxItems 8
   */
  given?: string[];
}

/** Closed FHIR `Coding` carrying only `system`, `code`, and `display` (at least one required). */
export interface Shc2PgxCpicCoding {
  /**
   * CodeSystem URI, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  system?: string;
  /**
   * Concept code within `system`, `1..=64` UTF-8 bytes.
   * @maxLength 64
   */
  code?: string;
  /**
   * Human-readable display label, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  display?: string;
}

/** Closed FHIR `CodeableConcept` carrying up to 4 codings and/or `text` (at least one required). */
export interface Shc2PgxCpicCodeableConcept {
  /**
   * Optional array of `1..=4` closed `Coding` entries.
   * @minItems 1
   * @maxItems 4
   */
  coding?: Shc2PgxCpicCoding[];
  /**
   * Optional plain-text label, `1..=128` UTF-8 bytes.
   * @maxLength 128
   */
  text?: string;
}

/** Closed FHIR `Annotation` carrying `text` only. */
export interface Shc2PgxCpicAnnotation {
  /**
   * Annotation text, `1..=512` UTF-8 bytes.
   * @maxLength 512
   */
  text: string;
}

/** Closed `DiagnosticReport.category` (`v2-0074#GE`). */
export interface Shc2PgxCpicGeneticsCategory {
  /** @minItems 1 @maxItems 1 */
  coding: [{ system: "http://terminology.hl7.org/CodeSystem/v2-0074"; code: "GE"; display?: "Genetics" }];
}

/** Closed `Observation.category` entry (`observation-category#laboratory` or `v2-0074#GE`). */
export type Shc2PgxCpicObservationCategory =
  | {
      /** @minItems 1 @maxItems 1 */
      coding: [{ system: "http://terminology.hl7.org/CodeSystem/observation-category"; code: "laboratory"; display?: "Laboratory" }];
    }
  | Shc2PgxCpicGeneticsCategory;

/** Closed `DiagnosticReport.code` (`LOINC#51969-4`). */
export interface Shc2PgxCpicGenomicReportCode {
  /** @minItems 1 @maxItems 1 */
  coding: [{ system: "http://loinc.org"; code: "51969-4"; display?: "Genetic analysis report" }];
  /** Optional fixed panel title. */
  text?: "CPIC Pharmacogenomics Diplotype Panel";
}

/** Closed `Genotype` `Observation.code` (`LOINC#84413-4`). */
export interface Shc2PgxCpicGenotypeCode {
  /** @minItems 1 @maxItems 1 */
  coding: [{ system: "http://loinc.org"; code: "84413-4"; display?: "Genotype display name" }];
}

/** Closed `Genotype` `Observation.valueCodeableConcept` (diplotype call). */
export interface Shc2PgxCpicGenotypeValue {
  /**
   * Optional single CPIC diplotype coding (`https://cpicpgx.org/diplotype`) for built-in diplotypes.
   * @minItems 1
   * @maxItems 1
   */
  coding?: [{ system: "https://cpicpgx.org/diplotype"; code: string; display?: string }];
  /**
   * Star-allele diplotype, SNP genotype, or locus call (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "*2/*2"
   */
  text: string;
}

/** Closed `gene-studied` `Observation.component` (`LOINC#48018-6`). */
export interface Shc2PgxCpicGeneStudiedComponent {
  /** Fixed to `LOINC#48018-6` (*Gene studied [ID]*). */
  code: {
    /** @minItems 1 @maxItems 1 */
    coding: [{ system: "http://loinc.org"; code: "48018-6"; display?: "Gene studied [ID]" }];
  };
  /** Tested pharmacogene (HGNC `http://www.genenames.org` coding and/or gene text). */
  valueCodeableConcept: Shc2PgxCpicCodeableConcept;
}

/** Closed `Phenotype` `Observation.code` (`LOINC#53040-2`). */
export interface Shc2PgxCpicPhenotypeCode {
  /** @minItems 1 @maxItems 1 */
  coding: [{ system: "http://loinc.org"; code: "53040-2"; display?: "Genetic variation's effect on drug metabolism" }];
}

/** Closed `Phenotype` `Observation.valueCodeableConcept`. */
export interface Shc2PgxCpicPhenotypeValue {
  /** @minItems 1 @maxItems 1 */
  coding: [{ system: "http://loinc.org"; code: PgxPhenotypeLoincCode; display?: string }];
  /** Human-readable CPIC phenotype display string (e.g., `"Poor Metabolizer"`). */
  text: string;
}

/** Closed `Phenotype` `Observation.interpretation` entry. */
export interface Shc2PgxCpicPhenotypeInterpretation {
  /** @minItems 1 @maxItems 1 */
  coding: [
    {
      system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
      code: PgxPhenotypeInterpCode;
      display?: string;
    },
  ];
}

/** Closed `TherapeuticImplication` `Observation.code` (`tbd-codes-cs#therapeutic-implication`). */
export interface Shc2PgxCpicTherapeuticImplicationCode {
  /** @minItems 1 @maxItems 1 */
  coding: [
    {
      system: "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs";
      code: "therapeutic-implication";
      display?: "Therapeutic Implication";
    },
  ];
  /** Optional summary text `"CPIC Drug-Gene Implication: <drug> / <gene>"`. */
  text?: string;
}

/** Closed `TherapeuticImplication` `Observation.interpretation` entry. */
export interface Shc2PgxCpicSeverityInterpretation {
  /** @minItems 1 @maxItems 1 */
  coding: [
    {
      system: "http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation";
      code: PgxSeverityInterpCode;
      display?: string;
    },
  ];
  /** Deterministic CPIC clinical severity tier (`"high"`, `"moderate"`, or `"low"`). */
  text: PgxSeverity;
}

/** Union of the 3 closed components on `Shc2PgxCpicTherapeuticImplication`. */
export type Shc2PgxCpicTherapeuticImplicationComponent =
  | Shc2PgxCpicPredictedImplicationComponent
  | Shc2PgxCpicMedicationAssessedComponent
  | Shc2PgxCpicConclusionStringComponent;

/** `component:therapeutic-implication` carrying the LOINC metabolizer/risk code and clinical implication text. */
export interface Shc2PgxCpicPredictedImplicationComponent {
  code: {
    /** @minItems 1 @maxItems 1 */
    coding: [
      {
        system: "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs";
        code: "therapeutic-implication";
        display?: "Therapeutic Implication";
      },
    ];
  };
  valueCodeableConcept: {
    /** @minItems 1 @maxItems 1 */
    coding: [{ system: "http://loinc.org"; code: PgxPhenotypeLoincCode; display?: string }];
    /** Deterministic implication text `"<gene> <diplotype> (<phenotype>): <implication>"`. */
    text: string;
  };
}

/** `component:medication-assessed` (`LOINC#51963-7`) carrying the RxNorm medication code and generic name. */
export interface Shc2PgxCpicMedicationAssessedComponent {
  code: {
    /** @minItems 1 @maxItems 1 */
    coding: [{ system: "http://loinc.org"; code: "51963-7"; display?: "Medication assessed [ID]" }];
  };
  valueCodeableConcept: {
    /** @minItems 1 @maxItems 1 */
    coding: [{ system: "http://www.nlm.nih.gov/research/umls/rxnorm"; code: string; display?: string }];
    /** Generic medication name. */
    text: string;
  };
}

/** `component:conclusion-string` carrying the actionable CPIC prescribing recommendation. */
export interface Shc2PgxCpicConclusionStringComponent {
  code: {
    /** @minItems 1 @maxItems 1 */
    coding: [
      {
        system: "http://hl7.org/fhir/uv/genomics-reporting/CodeSystem/tbd-codes-cs";
        code: "conclusion-string";
        display?: "Conclusion Text";
      },
    ];
  };
  /** Actionable CPIC prescribing recommendation text. */
  valueString: string;
}

/* ── Embedded SMART Health Link ── */

/** Optional embedded SMART Health Link (`shlink`) pointing to the full laboratory report. */
export interface ShlInput {
  /**
   * Manifest URL (`1..=512` UTF-8 bytes, no ASCII control characters).
   * @maxLength 512
   * @example "https://labs.meridian-genomics.example/shl/pgx-2026-vance-mldsa65"
   */
  url: string;
  /**
   * 32-byte AES-256-GCM symmetric key encoded as 43 unpadded base64url characters.
   * @pattern ^[A-Za-z0-9_-]{43}$
   * @example "cGd4LWNwaWMtMjAyNi1zaGwtbWwtZHNhLTY1LWtleSE"
   */
  key: string;
  /**
   * Optional Unix epoch expiration timestamp in whole seconds (`0..=9007199254740991`).
   * @minimum 0
   * @maximum 9007199254740991
   * @example 1807574400
   */
  exp?: number;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes; `"L"`, `"P"`, `"LP"` pack in 2 bits).
   * @maxLength 16
   * @example "L"
   */
  flag?: string;
  /**
   * Optional human-readable link label (`1..=80` UTF-8 bytes).
   * @maxLength 80
   * @example "Full 14-Gene PGx Lab Report & ML-DSA-65 Signature"
   */
  label?: string;
  /** Optional SHL protocol version (always `1` when present). */
  v?: 1;
}

/* ── Shared Primitives, Derived ValueSets & Helper Types ── */

/** FHIR R4 logical ID (`[A-Za-z0-9\-\.]{1,64}`). @pattern ^[A-Za-z0-9\-\.]{1,64}$ */
export type FhirId = string;

/**
 * ISO 8601 calendar date `YYYY-MM-DD` (valid Gregorian date in `1900-01-01..=2079-06-06`,
 * encoded as `u16` day offset `0..=65535` from `1900-01-01`).
 * @pattern ^\d{4}-\d{2}-\d{2}$
 * @example "2026-05-01"
 */
export type PgxDate = string;

/**
 * LOINC Answer codes emitted on codec-derived CPIC phenotype and therapeutic-implication Observations.
 * @derived-only Synthesized deterministically by the codec's embedded CPIC 2026-03 table.
 */
export type PgxPhenotypeLoincCode =
  /** Normal metabolizer. @code http://loinc.org|LA25391-6 */
  | "LA25391-6"
  /** Intermediate metabolizer. @code http://loinc.org|LA10317-8 */
  | "LA10317-8"
  /** Poor metabolizer. @code http://loinc.org|LA9657-3 */
  | "LA9657-3"
  /** Rapid metabolizer. @code http://loinc.org|LA25390-8 */
  | "LA25390-8"
  /** Ultrarapid metabolizer. @code http://loinc.org|LA10315-2 */
  | "LA10315-2"
  /** Normal function. @code http://loinc.org|LA25393-2 */
  | "LA25393-2"
  /** Decreased function. @code http://loinc.org|LA25395-7 */
  | "LA25395-7"
  /** Poor function. @code http://loinc.org|LA25394-0 */
  | "LA25394-0"
  /** Increased function. @code http://loinc.org|LA25392-4 */
  | "LA25392-4"
  /** Low risk. @code http://loinc.org|LA19542-2 */
  | "LA19542-2"
  /** High risk. @code http://loinc.org|LA19541-4 */
  | "LA19541-4"
  /** Indeterminate. @code http://loinc.org|LA11884-6 */
  | "LA11884-6";

/**
 * HL7 `v3-ObservationInterpretation` codes emitted on codec-derived predicted phenotype Observations.
 * @derived-only Synthesized deterministically by the codec's embedded CPIC 2026-03 table.
 */
export type PgxPhenotypeInterpCode =
  /** Normal. @code http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation|N */
  | "N"
  /** Abnormal. @code http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation|A */
  | "A"
  /** High. @code http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation|H */
  | "H"
  /** Negative. @code http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation|NEG */
  | "NEG"
  /** Positive. @code http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation|POS */
  | "POS"
  /** Indeterminate. @code http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation|IND */
  | "IND";

/**
 * HL7 `v3-ObservationInterpretation` codes emitted on codec-derived therapeutic-implication Observations.
 * @derived-only Synthesized deterministically by the codec's embedded CPIC 2026-03 table.
 */
export type PgxSeverityInterpCode =
  /** Critical abnormal (high-risk avoid/contraindicated). @code http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation|AA */
  | "AA"
  /** Abnormal (moderate dose-adjust or low monitor). @code http://terminology.hl7.org/CodeSystem/v3-ObservationInterpretation|A */
  | "A";

/**
 * CPIC clinical severity tier carried on codec-derived therapeutic-implication Observations.
 * @derived-only Synthesized deterministically by the codec's embedded CPIC 2026-03 table.
 */
export type PgxSeverity =
  /** High clinical risk (avoid drug / contraindicated due to severe toxicity or treatment failure). */
  | "high"
  /** Moderate clinical risk (dose reduction, therapeutic drug monitoring, or alternative therapy). */
  | "moderate"
  /** Low clinical risk (minor dose adjustment or heightened monitoring). */
  | "low";

/**
 * The 14 core CPIC pharmacogenes encoded in fixed bit-packed wire index order (`0..=13`).
 * @wire-only Convenience keyword union for host test/lookup helpers; FHIR inputs use `Shc2PgxCpicGeneStudiedComponent` (HGNC `http://www.genenames.org` or custom `CodeableConcept` escape).
 */
export type PgxGene =
  /** Index 0 · `CYP2C19`. @code http://www.genenames.org|HGNC:2621 */
  | "CYP2C19"
  /** Index 1 · `CYP2D6`. @code http://www.genenames.org|HGNC:2625 */
  | "CYP2D6"
  /** Index 2 · `CYP2C9`. @code http://www.genenames.org|HGNC:2623 */
  | "CYP2C9"
  /** Index 3 · `VKORC1`. @code http://www.genenames.org|HGNC:23663 */
  | "VKORC1"
  /** Index 4 · `SLCO1B1`. @code http://www.genenames.org|HGNC:10959 */
  | "SLCO1B1"
  /** Index 5 · `DPYD`. @code http://www.genenames.org|HGNC:3012 */
  | "DPYD"
  /** Index 6 · `TPMT`. @code http://www.genenames.org|HGNC:12014 */
  | "TPMT"
  /** Index 7 · `NUDT15`. @code http://www.genenames.org|HGNC:23063 */
  | "NUDT15"
  /** Index 8 · `UGT1A1`. @code http://www.genenames.org|HGNC:12530 */
  | "UGT1A1"
  /** Index 9 · `CYP3A5`. @code http://www.genenames.org|HGNC:2638 */
  | "CYP3A5"
  /** Index 10 · `HLA-B*57:01`. @code http://www.genenames.org|HGNC:4932 */
  | "HLA-B*57:01"
  /** Index 11 · `HLA-B*58:01`. @code http://www.genenames.org|HGNC:4932 */
  | "HLA-B*58:01"
  /** Index 12 · `HLA-B*15:02`. @code http://www.genenames.org|HGNC:4932 */
  | "HLA-B*15:02"
  /** Index 13 · `G6PD`. @code http://www.genenames.org|HGNC:4057 */
  | "G6PD";

/**
 * Static metadata describing one pharmacogene's wire bit layout, HGNC coding, and built-in
 * CPIC diplotype-to-phenotype lookup table (`GENE_SPECS` in `test-helpers.ts`).
 *
 * **Not accepted as codec input.**
 */
export interface GeneSpec {
  /** Canonical bit-mask and wire ordering index (`0..=13`). */
  index: number;
  /** Pharmacogene name matching `PgxGene`. */
  gene: PgxGene;
  /** Lowercase resource ID slug used in `geno-<slug>` and `pheno-<slug>`. */
  slug: string;
  /** Canonical HGNC identifier (`HGNC:*`) in `http://www.genenames.org`. */
  hgncId: string;
  /** Official HGNC gene symbol (e.g., `"HLA-B"` for all three `HLA-B*` alleles). */
  hgncSymbol: string;
  /** Bit width (`2..=5`) of this gene's LSB-first diplotype code on the wire. */
  bits: number;
  /** Wire code value signaling that a custom escape diplotype string follows in the string pool. */
  escapeCode: number;
  /** Ordered built-in diplotype table indexed by wire code `0..diplotypes.length - 1`. */
  diplotypes: readonly {
    /** Built-in diplotype or genotype call string (e.g., `"*1/*1"`, `"A/A"`, `"positive"`). */
    diplotype: string;
    /** Predicted CPIC clinical phenotype display string (e.g., `"Normal Metabolizer"`). */
    phenotype: string;
  }[];
}
