/**
 * genetic-pedigree model: closed FHIR R4 card-contents contract for portable 3- to 4-generation
 * family health history and genetic pedigree adjacency graphs (`1..=48` individuals, index `0` =
 * proband).
 *
 * Normative TypeScript definition of the JSON card contents encoded by `shc_encode` and emitted
 * by `shc_decode` in `genetic-pedigree.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/genetic-pedigree/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"`
 *   (`https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-bundle`, closed
 *   profiles covering `Patient`, `Group`, `FamilyMemberHistory`, proband `Condition` with full
 *   FHIR R4 `condition-clinical` status, proband genetic variant `Observation` derived from
 *   `hl7.fhir.uv.genomics-reporting#3.0.0` `Variant` / LOINC `69548-6`, and optional
 *   `Practitioner` and `Organization`)
 * - Canonicality: canonical (`canonical: true`; one wire encoding per dataset;
 *   `shc_encode(shc_decode(wire)) === wire` bit-for-bit; non-canonical wire payloads rejected)
 * - Wire & precision: optional pedigree `recordedDate` (1-bit flag, zero synthetic date fallbacks),
 *   exact integer years (`1850..=2100`) and ages (`1..=120` yr), 6-bit acyclic parent graph
 *   indices, 23-code `v3-RoleCode` relationships + `CodeableConcept` escape, 28-code SNOMED CT
 *   hereditary conditions + `CodeableConcept` escape, 31-gene ACMG HGNC table + custom gene &
 *   custom HGNC ID escape, 8 built-in variant statuses + `CodeableConcept` escape, and
 *   `shc2-codec-kit::strpool` (`PoolProfile::Deflate8k`, max `4096` wire bytes)
 * - Derived artifacts: none (all emitted FHIR resources directly represent input facts)
 * - Entry type: `Shc2GeneticPedigreeCardContents` (`shc_encode` accepts ONLY
 *   `{ "bundle": Shc2GeneticPedigreeBundle, "shlink"?: ShlInput }`; `shc_decode` ALWAYS emits
 *   `{"bundle":<Bundle>}` or `{"bundle":<Bundle>,"shlink":<ShLink>}`)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout), [`MAPPING.md`](./MAPPING.md)
 *   (FHIR mapping), and [`profiles/`](./profiles/) (compiled closed FHIR R4 StructureDefinitions)
 *
 * Conventions
 * - Closed FHIR profiles: Every resource, extension, and complex datatype accepts ONLY the closed
 *   fields declared in `codecs/genetic-pedigree/profiles/input/fsh/*.fsh`. Contained resources,
 *   `implicitRules`, `language`, `text` narratives, `meta.tag`, `modifierExtension`, primitive
 *   extensions (`_*`), unauthorized extensions, `entered-in-error` statuses, `fhs-1` (`born` +
 *   `age`) conflicts, `Group.member -> FamilyMemberHistory` references, unknown/duplicate JSON
 *   keys, and dangling references are strictly rejected.
 * - Acyclic pedigree graph: Proband `Patient` carries `pedigree-member-index = 0` and each
 *   `FamilyMemberHistory` carries a unique contiguous `pedigree-member-index` in `1..=N-1`
 *   (`1 <= N <= 48`). Parent indices (`pedigree-mother-index`, `pedigree-father-index`) MUST
 *   form a strict DAG with zero cycles.
 * - FHIR R4 `fhs-1` & `age-1`: On `FamilyMemberHistory`, `bornString` and `ageAge` are mutually
 *   exclusive; when both birth year and age exist on a living/unknown relative, `bornString` is
 *   paired with `extension[pedigree-age-years]`. All UCUM `Age` / `pedigree-age-years` values
 *   are positive whole years (`1..=120`, unit `"yr"`, UCUM code `"a"`).
 * - Text encoding: Every string MUST be non-empty valid UTF-8 with no ASCII control bytes
 *   (`< 0x20` or `0x7F`).
 */

/* ── Top-level card-contents envelope ── */

/**
 * Canonical CODEC-ABI v0.2 card-contents envelope accepted by `shc_encode` and emitted by
 * `shc_decode` for `genetic-pedigree`.
 *
 * Strictly requires `bundle` (`Shc2GeneticPedigreeBundle`) and accepts an optional embedded
 * SMART Health Link (`shlink`). Bare `{ "resourceType": "Bundle", ... }`, empty `{}`,
 * link-only `{ "shlink": ... }`, and unknown keys are rejected.
 */
export interface Shc2GeneticPedigreeCardContents {
  /**
   * Closed FHIR R4 `collection` `Bundle` conforming to
   * `https://lab.smarthealth.cards/StructureDefinition/shc2-genetic-pedigree-bundle`.
   */
  bundle: Shc2GeneticPedigreeBundle;
  /**
   * Optional embedded SMART Health Link pointing to a full genetic counseling note,
   * multi-gene panel report, or extended pedigree archive.
   */
  shlink?: ShlInput;
}

/* ── Closed FHIR R4 Bundle & Entry Envelope ── */

/**
 * Closed FHIR R4 `collection` `Bundle` profile (`shc2-genetic-pedigree-bundle`).
 *
 * Entry cardinalities enforced by `genetic-pedigree.wasm` and `Shc2GeneticPedigreeBundle`:
 * - `Patient` (`Shc2GeneticPedigreePatient`, proband index `0`): exactly `1`
 * - `Practitioner` (`Shc2GeneticPedigreePractitioner`, genetic counselor): `0..1`
 * - `Organization` (`Shc2GeneticPedigreeOrganization`, genetics clinic): `0..1`
 * - `Group` (`Shc2GeneticPedigreeGroup`, pedigree metadata + proband member): exactly `1`
 * - `Condition` (`Shc2GeneticPedigreeCondition`, proband conditions): `0..8`
 * - `Observation` (`Shc2GeneticPedigreeVariant`, proband LOINC `69548-6` variants): `0..4`
 * - `FamilyMemberHistory` (`Shc2GeneticPedigreeFamilyMemberHistory`, relatives `1..N-1`): `0..47`
 */
export interface Shc2GeneticPedigreeBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Optional FHIR logical ID (`[A-Za-z0-9\-\.]{1,64}`). */
  id?: FhirId;
  /** Optional closed Bundle metadata (`profile` only; `tag` forbidden). */
  meta?: Shc2GeneticPedigreeResourceMeta;
  /** Optional FHIR R4 `Bundle.identifier`. */
  identifier?: Shc2GeneticPedigreeIdentifier;
  /** Always `"collection"`. */
  type: "collection";
  /** Optional FHIR R4 `Bundle.timestamp` (`instant`). */
  timestamp?: FhirInstant;
  /**
   * Closed list of Bundle entries (`>= 2`: 1 `Patient`, 1 `Group`, plus optional `Practitioner`,
   * `Organization`, proband `Condition` / variant `Observation`, and `FamilyMemberHistory` entries).
   * @minItems 2
   */
  entry: Shc2GeneticPedigreeBundleEntry[];
}

/** Single closed `Bundle.entry` pairing a unique `fullUrl` with a closed pedigree resource. */
export interface Shc2GeneticPedigreeBundleEntry {
  /**
   * Unique entry URI (`resource:N`, `urn:uuid:...`, or absolute URL), `1..=512` UTF-8 bytes.
   * Decoded output always uses sequential `"resource:N"`.
   * @maxLength 512
   * @example "resource:0"
   */
  fullUrl: string;
  /** Closed FHIR R4 resource conforming to one of the 7 `Shc2GeneticPedigree*` entry profiles. */
  resource: Shc2GeneticPedigreeBundleResource;
}

/** Discriminated union of all closed resource profiles permitted inside `Shc2GeneticPedigreeBundle.entry[]`. */
export type Shc2GeneticPedigreeBundleResource =
  | Shc2GeneticPedigreePatient
  | Shc2GeneticPedigreePractitioner
  | Shc2GeneticPedigreeOrganization
  | Shc2GeneticPedigreeGroup
  | Shc2GeneticPedigreeCondition
  | Shc2GeneticPedigreeVariant
  | Shc2GeneticPedigreeFamilyMemberHistory;

/* ── Closed Resource Profiles ── */

/**
 * Closed FHIR R4 `Patient` (`shc2-genetic-pedigree-patient`) representing the proband (index `0`).
 * Required exactly once per Bundle (`resource:0` on decode).
 */
export interface Shc2GeneticPedigreePatient {
  /** Always `"Patient"`. */
  resourceType: "Patient";
  /** Optional FHIR logical ID (`"0"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2GeneticPedigreeResourceMeta;
  /**
   * Required pedigree extensions carrying `pedigree-member-index` (`0`), optional parent/twin/
   * adopted/consanguinity graph links, `pedigree-member-id`, `pedigree-display-label`, and
   * `pedigree-age-years`.
   * @minItems 1
   */
  extension: Shc2GeneticPedigreePatientExtension[];
  /**
   * Optional structured proband name (`1` entry carrying `family` and/or `1..=4` `given` names).
   * @minItems 1
   * @maxItems 1
   */
  name?: [Shc2GeneticPedigreeHumanName];
  /** Proband administrative gender (`http://hl7.org/fhir/administrative-gender`). */
  gender: AdministrativeGender;
  /** Optional 4-digit calendar year of birth (`"YYYY"`, `1850..=2100`). */
  birthDate?: YearString;
  /**
   * Optional vital status indicator (`false` = living, `true` = deceased without exact year;
   * omitted when unknown or when `deceasedDateTime` carries the exact year of death).
   * Mutually exclusive with `deceasedDateTime`.
   */
  deceasedBoolean?: boolean;
  /**
   * Optional 4-digit calendar year of death (`"YYYY"`, `1850..=2100`).
   * Mutually exclusive with `deceasedBoolean`.
   */
  deceasedDateTime?: YearString;
}

/**
 * Closed FHIR R4 `Practitioner` (`shc2-genetic-pedigree-practitioner`) representing the genetic
 * counselor or clinician (`0..1`).
 */
export interface Shc2GeneticPedigreePractitioner {
  /** Always `"Practitioner"`. */
  resourceType: "Practitioner";
  /** Optional FHIR logical ID (`"counselor"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2GeneticPedigreeResourceMeta;
  /**
   * Genetic counselor display name (`1` entry with `text`).
   * @minItems 1
   * @maxItems 1
   */
  name: [Shc2GeneticPedigreePractitionerName];
}

/**
 * Closed FHIR R4 `Organization` (`shc2-genetic-pedigree-organization`) representing the genetics
 * clinic or healthcare organization (`0..1`).
 */
export interface Shc2GeneticPedigreeOrganization {
  /** Always `"Organization"`. */
  resourceType: "Organization";
  /** Optional FHIR logical ID (`"clinic"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2GeneticPedigreeResourceMeta;
  /**
   * Genetics clinic display name (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "Pacific Hereditary Cancer Center"
   */
  name: string;
}

/**
 * Closed FHIR R4 `Group` (`shc2-genetic-pedigree-group`) carrying pedigree-level metadata and
 * referencing ONLY the proband `Patient` in `member[0]` (per FHIR R4 `Group.member.entity`).
 * Required exactly once per Bundle (`id: "pedigree"` on decode).
 */
export interface Shc2GeneticPedigreeGroup {
  /** Always `"Group"`. */
  resourceType: "Group";
  /** Optional FHIR logical ID (`"pedigree"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2GeneticPedigreeResourceMeta;
  /**
   * Pedigree metadata extensions: required `pedigree-proband`, plus optional
   * `pedigree-recorded-date`, `pedigree-counselor`, `pedigree-indication`, and
   * `pedigree-ancestry-notes`.
   * @minItems 1
   * @maxItems 5
   */
  extension: Shc2GeneticPedigreeGroupExtension[];
  /** Always `"person"`. */
  type: "person";
  /** Always `true`. */
  actual: true;
  /** Always `"Family Pedigree"`. */
  name: "Family Pedigree";
  /**
   * Total number of individuals in the pedigree (`1..=48`, equal to `1 + FamilyMemberHistory` count).
   * @minimum 1
   * @maximum 48
   */
  quantity: number;
  /**
   * Optional reference to the managing `Organization` (when present) or `Practitioner` (when
   * `Organization` is absent).
   */
  managingEntity?: Shc2GeneticPedigreeReference;
  /**
   * Single-element cohort member list referencing ONLY the proband `Patient` (`resource:0`).
   * Relatives are represented as `FamilyMemberHistory` entries carrying pedigree graph extensions.
   * @minItems 1
   * @maxItems 1
   */
  member: [Shc2GeneticPedigreeGroupMember];
}

/** Closed `Group.member` entry referencing the proband `Patient`. */
export interface Shc2GeneticPedigreeGroupMember {
  /** Reference to the proband `Patient` entry. */
  entity: Shc2GeneticPedigreeReference;
}

/**
 * Closed FHIR R4 `Condition` (`shc2-genetic-pedigree-condition`) representing one hereditary or
 * medical condition recorded for the proband (`0..8`).
 */
export interface Shc2GeneticPedigreeCondition {
  /** Always `"Condition"`. */
  resourceType: "Condition";
  /** Optional FHIR logical ID (`"proband-cond-<1..8>"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2GeneticPedigreeResourceMeta;
  /**
   * Optional `pedigree-contributed-to-death` extension (`true` only when proband is deceased).
   * @minItems 1
   * @maxItems 1
   */
  extension?: [Shc2GeneticPedigreeContributedToDeathExtension];
  /** FHIR R4 `http://terminology.hl7.org/CodeSystem/condition-clinical` (`active | recurrence | relapse | inactive | remission | resolved`). */
  clinicalStatus: Shc2GeneticPedigreeCodeableConcept;
  /** Always `http://terminology.hl7.org/CodeSystem/condition-ver-status#confirmed`. */
  verificationStatus: Shc2GeneticPedigreeCodeableConcept;
  /**
   * Condition concept: built-in SNOMED CT coding (+ optional `text` subtype), text-only custom
   * label, or full lossless `CodeableConcept` (SNOMED, ICD-10-CM, MONDO, OMIM, etc.).
   */
  code: Shc2GeneticPedigreeCodeableConcept;
  /** Reference to the proband `Patient`. */
  subject: Shc2GeneticPedigreeReference;
  /** Optional age at onset/diagnosis (`1..=120` yr, UCUM `"a"`). */
  onsetAge?: Shc2GeneticPedigreeAge;
  /** Optional date the pedigree condition was recorded (`YYYY-MM-DD`, present iff Group carries `pedigree-recorded-date`). */
  recordedDate?: IsoDate;
}

/**
 * Closed FHIR R4 `Observation` (`shc2-genetic-pedigree-variant`, derived from HL7 Genomics
 * Reporting 3.0.0 `Variant` / LOINC `69548-6`) representing one genetic variant finding recorded
 * for the proband (`0..4`).
 */
export interface Shc2GeneticPedigreeVariant {
  /** Always `"Observation"`. */
  resourceType: "Observation";
  /** Optional FHIR logical ID (`"proband-var-<1..4>"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2GeneticPedigreeResourceMeta;
  /** Always `"final"`. */
  status: "final";
  /**
   * Observation categories: `[observation-category#laboratory, v2-0074#GE]`.
   * @minItems 2
   * @maxItems 2
   */
  category: [Shc2GeneticPedigreeCodeableConcept, Shc2GeneticPedigreeCodeableConcept];
  /** Always LOINC `69548-6` ("Genetic variant assessment"). */
  code: Shc2GeneticPedigreeCodeableConcept;
  /** Reference to the proband `Patient`. */
  subject: Shc2GeneticPedigreeReference;
  /** Optional assessment date (`YYYY-MM-DD`, present iff Group carries `pedigree-recorded-date`). */
  effectiveDateTime?: IsoDate;
  /**
   * Optional reference to the genetic counselor `Practitioner` (`1` entry when present).
   * @minItems 1
   * @maxItems 1
   */
  performer?: [Shc2GeneticPedigreeReference];
  /**
   * Optional LOINC presence/absence code (`LA9633-4` Present or `LA9634-2` Absent) for built-in
   * variant statuses; omitted when clinical significance uses a custom `CodeableConcept` escape.
   */
  valueCodeableConcept?: Shc2GeneticPedigreeCodeableConcept;
  /**
   * Structured variant components: required LOINC `48018-6` (Gene studied [ID]), required LOINC
   * `53037-8` (Genetic variation clinical significance [Imp]), and optional LOINC `81252-9`
   * (Discrete genetic variant).
   * @minItems 2
   * @maxItems 3
   */
  component: Shc2GeneticPedigreeVariantComponent[];
}

/** Closed `Observation.component` entry on `Shc2GeneticPedigreeVariant`. */
export interface Shc2GeneticPedigreeVariantComponent {
  /** LOINC component code (`48018-6`, `53037-8`, or `81252-9`). */
  code: Shc2GeneticPedigreeCodeableConcept;
  /** Component coded or text value. */
  valueCodeableConcept: Shc2GeneticPedigreeCodeableConcept;
}

/**
 * Closed FHIR R4 `FamilyMemberHistory` (`shc2-genetic-pedigree-family-member-history`)
 * representing one non-proband relative (`pedigree-member-index` in `1..=47`).
 *
 * Strictly enforces FHIR R4 `fhs-1` (`bornString` and `ageAge` are mutually exclusive; when both
 * birth year and age exist on a living/unknown relative, age is carried via `pedigree-age-years`)
 * and excludes `entered-in-error` from `status`.
 */
export interface Shc2GeneticPedigreeFamilyMemberHistory {
  /** Always `"FamilyMemberHistory"`. */
  resourceType: "FamilyMemberHistory";
  /** Optional FHIR logical ID (`"member-<1..47>"` on decoded output). */
  id?: FhirId;
  /** Optional closed metadata (`profile` only). */
  meta?: Shc2GeneticPedigreeResourceMeta;
  /**
   * Required pedigree extensions carrying `pedigree-member-index` (`1..=47`), optional parent/
   * twin/adopted/consanguinity graph links, identity (`pedigree-member-id`,
   * `pedigree-display-label`, `pedigree-person-family`, `pedigree-person-given`),
   * `pedigree-age-years` (when `bornString` is present on a living/unknown relative),
   * `pedigree-deceased-year` (when paired with `deceasedAge`), and `0..=4`
   * `pedigree-genetic-variant` findings.
   * @minItems 1
   */
  extension: Shc2GeneticPedigreeFmhExtension[];
  /**
   * History status (`completed`, `partial`, or `health-unknown`; `entered-in-error` excluded).
   */
  status: FamilyHistoryStatus;
  /** Reference to the proband `Patient`. */
  patient: Shc2GeneticPedigreeReference;
  /** Optional date recorded (`YYYY-MM-DD`, present iff Group carries `pedigree-recorded-date`). */
  date?: IsoDate;
  /**
   * Optional relative display label or formatted name (`1..=256` UTF-8 bytes).
   * @maxLength 256
   */
  name?: string;
  /**
   * Relationship to proband (`http://terminology.hl7.org/CodeSystem/v3-RoleCode` built-in or
   * lossless `CodeableConcept` escape; `ONESELF` forbidden).
   */
  relationship: Shc2GeneticPedigreeCodeableConcept;
  /** Administrative sex (`http://hl7.org/fhir/administrative-gender` coding). */
  sex: Shc2GeneticPedigreeCodeableConcept;
  /** Optional 4-digit calendar year of birth (`"YYYY"`, `1850..=2100`). */
  bornString?: YearString;
  /**
   * Optional current or last-known age (`1..=120` yr, UCUM `"a"`) for living/unknown relatives
   * ONLY when `bornString` is absent (FHIR R4 `fhs-1`).
   */
  ageAge?: Shc2GeneticPedigreeAge;
  /**
   * Optional vital status boolean (`false` = living, `true` = deceased without age/year; mutually
   * exclusive with `deceasedAge` and `deceasedDate`).
   */
  deceasedBoolean?: boolean;
  /**
   * Optional age at death (`1..=120` yr, UCUM `"a"`; mutually exclusive with `deceasedBoolean`
   * and `deceasedDate`). Pair with `extension[pedigree-deceased-year]` when death year is also known.
   */
  deceasedAge?: Shc2GeneticPedigreeAge;
  /**
   * Optional 4-digit calendar year of death (`"YYYY"`, `1850..=2100`) when age at death is not
   * recorded (mutually exclusive with `deceasedBoolean` and `deceasedAge`).
   */
  deceasedDate?: YearString;
  /**
   * Optional deterministic genetic finding summary annotations (`1..=4`, matching
   * `extension[pedigree-genetic-variant]` 1-to-1).
   * @minItems 1
   * @maxItems 4
   */
  note?: Shc2GeneticPedigreeAnnotation[];
  /**
   * Optional medical conditions recorded for this relative (`1..=8` entries when present).
   * @minItems 1
   * @maxItems 8
   */
  condition?: Shc2GeneticPedigreeFmhCondition[];
}

/** Closed `FamilyMemberHistory.condition` entry. */
export interface Shc2GeneticPedigreeFmhCondition {
  /** Condition concept (SNOMED CT built-in + optional `text`, text-only, or full `CodeableConcept`). */
  code: Shc2GeneticPedigreeCodeableConcept;
  /** Optional indicator that this condition contributed to death (`true` only when deceased). */
  contributedToDeath?: boolean;
  /** Optional age at onset/diagnosis (`1..=120` yr, UCUM `"a"`). */
  onsetAge?: Shc2GeneticPedigreeAge;
}

/* ── Closed Extensions ── */

/** Pedigree metadata extensions permitted on `Shc2GeneticPedigreeGroup`. */
export type Shc2GeneticPedigreeGroupExtension =
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-recorded-date";
      valueDate: IsoDate;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-proband";
      valueReference: Shc2GeneticPedigreeReference;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-counselor";
      valueReference: Shc2GeneticPedigreeReference;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-indication";
      /** @maxLength 240 */
      valueString: string;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-ancestry-notes";
      /** @maxLength 240 */
      valueString: string;
    };

/** Pedigree graph & identity extensions shared by `Patient` and `FamilyMemberHistory`. */
export type Shc2GeneticPedigreePatientExtension =
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-member-index";
      /** @minimum 0 @maximum 47 */
      valueInteger: number;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-mother-index";
      /** @minimum 0 @maximum 47 */
      valueInteger: number;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-father-index";
      /** @minimum 0 @maximum 47 */
      valueInteger: number;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-adopted";
      valueBoolean: boolean;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-twin-group";
      /** @minimum 1 @maximum 7 */
      valueInteger: number;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-monozygotic";
      valueBoolean: boolean;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-consanguineous-partner-index";
      /** @minimum 0 @maximum 47 */
      valueInteger: number;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-member-id";
      /** @maxLength 16 */
      valueString: string;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-display-label";
      /** @maxLength 64 */
      valueString: string;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-age-years";
      valueQuantity: Shc2GeneticPedigreeAge;
    };

/** Pedigree graph, identity, age/death, and variant extensions permitted on `FamilyMemberHistory`. */
export type Shc2GeneticPedigreeFmhExtension =
  | Shc2GeneticPedigreePatientExtension
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-person-family";
      /** @maxLength 64 */
      valueString: string;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-person-given";
      /** @maxLength 48 */
      valueString: string;
    }
  | {
      url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-deceased-year";
      /** @minimum 1850 @maximum 2100 */
      valueInteger: number;
    }
  | Shc2GeneticPedigreeGeneticVariantExtension;

/** Complex `pedigree-genetic-variant` extension carried on `FamilyMemberHistory`. */
export interface Shc2GeneticPedigreeGeneticVariantExtension {
  url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-genetic-variant";
  /**
   * Closed sub-extensions: `gene` (required), optional `hgnc`, optional `variant`, and `status`
   * (required: `valueCode` for built-in statuses or `valueCodeableConcept` for custom escapes).
   * @minItems 2
   * @maxItems 4
   */
  extension: Shc2GeneticPedigreeVariantSubExtension[];
}

/** Sub-extensions permitted inside `pedigree-genetic-variant`. */
export type Shc2GeneticPedigreeVariantSubExtension =
  | {
      url: "gene";
      /** @maxLength 24 */
      valueString: string;
    }
  | {
      url: "hgnc";
      /** @maxLength 24 */
      valueString: string;
    }
  | {
      url: "variant";
      /** @maxLength 64 */
      valueString: string;
    }
  | {
      url: "status";
      valueCode: VariantStatusCode;
    }
  | {
      url: "status";
      valueCodeableConcept: Shc2GeneticPedigreeCodeableConcept;
    };

/** `pedigree-contributed-to-death` extension on proband `Condition`. */
export interface Shc2GeneticPedigreeContributedToDeathExtension {
  url: "https://lab.smarthealth.cards/StructureDefinition/pedigree-contributed-to-death";
  valueBoolean: boolean;
}

/* ── Closed Datatypes ── */

/** Closed FHIR `Meta` carrying only `profile` URLs (`tag` forbidden). */
export interface Shc2GeneticPedigreeResourceMeta {
  /**
   * Canonical profile URLs asserted by this resource (`>= 1` entry).
   * @minItems 1
   */
  profile: string[];
}

/** Closed FHIR `Reference` carrying only an internal `reference` string (`resource:N` or `urn:uuid:...` or `Type/id`). */
export interface Shc2GeneticPedigreeReference {
  /**
   * Internal Bundle reference target (`1..=512` UTF-8 bytes).
   * @maxLength 512
   * @example "resource:0"
   */
  reference: string;
}

/** Closed FHIR `Identifier` carrying optional `system` and required `value`. */
export interface Shc2GeneticPedigreeIdentifier {
  /**
   * Optional identifier system URI (`1..=128` UTF-8 bytes).
   * @maxLength 128
   */
  system?: string;
  /**
   * Required identifier value (`1..=128` UTF-8 bytes).
   * @maxLength 128
   */
  value: string;
}

/** Closed `HumanName` for proband `Patient.name[0]` (`family` and/or `1..=4` `given`). */
export interface Shc2GeneticPedigreeHumanName {
  /**
   * Family name / surname (`1..=64` UTF-8 bytes).
   * @maxLength 64
   */
  family?: string;
  /**
   * Given names (`1..=4` non-empty strings, each `1..=48` UTF-8 bytes).
   * @minItems 1
   * @maxItems 4
   */
  given?: string[];
}

/** Closed `HumanName` for genetic counselor `Practitioner.name[0]` (`text` only). */
export interface Shc2GeneticPedigreePractitionerName {
  /**
   * Counselor display name (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "Elena Rostova, MS, CGC"
   */
  text: string;
}

/** Closed UCUM whole-year `Age` / `Quantity` (`1..=120` yr, code `"a"`). */
export interface Shc2GeneticPedigreeAge {
  /**
   * Positive whole age in years (`1..=120`, obeying FHIR R4 `age-1`).
   * @minimum 1
   * @maximum 120
   */
  value: number;
  /** Always `"yr"`. */
  unit: "yr";
  /** Always `"http://unitsofmeasure.org"`. */
  system: "http://unitsofmeasure.org";
  /** Always `"a"`. */
  code: "a";
}

/** Closed `Annotation` carrying only `text`. */
export interface Shc2GeneticPedigreeAnnotation {
  /**
   * Genetic finding annotation text (`1..=512` UTF-8 bytes).
   * @maxLength 512
   */
  text: string;
}

/** Closed FHIR R4 `Coding` (`system`, `code`, `display`; at least one required). */
export interface Shc2GeneticPedigreeCoding {
  /**
   * Code system URI (`1..=128` UTF-8 bytes).
   * @maxLength 128
   */
  system?: string;
  /**
   * Code symbol (`1..=64` UTF-8 bytes).
   * @maxLength 64
   */
  code?: string;
  /**
   * Human-readable display (`1..=128` UTF-8 bytes).
   * @maxLength 128
   */
  display?: string;
}

/** Closed FHIR R4 `CodeableConcept` (`0..=4` codings and/or `text`; at least one required). */
export interface Shc2GeneticPedigreeCodeableConcept {
  /**
   * Optional coded representations (`1..=4` entries when present).
   * @minItems 1
   * @maxItems 4
   */
  coding?: Shc2GeneticPedigreeCoding[];
  /**
   * Optional human-readable text (`1..=240` UTF-8 bytes).
   * @maxLength 240
   */
  text?: string;
}

/* ── Closed Enumerations ── */

/** FHIR R4 administrative gender (`http://hl7.org/fhir/administrative-gender`, required). */
export type AdministrativeGender =
  /** Female. @code http://hl7.org/fhir/administrative-gender|female */
  | "female"
  /** Male. @code http://hl7.org/fhir/administrative-gender|male */
  | "male"
  /** Other. @code http://hl7.org/fhir/administrative-gender|other */
  | "other"
  /** Unknown. @code http://hl7.org/fhir/administrative-gender|unknown */
  | "unknown";

/**
 * FHIR R4 `Condition.clinicalStatus` (`http://terminology.hl7.org/CodeSystem/condition-clinical`).
 */
export type ConditionClinicalStatus =
  /** Active condition. @code http://terminology.hl7.org/CodeSystem/condition-clinical|active */
  | "active"
  /** Recurrence. @code http://terminology.hl7.org/CodeSystem/condition-clinical|recurrence */
  | "recurrence"
  /** Relapse. @code http://terminology.hl7.org/CodeSystem/condition-clinical|relapse */
  | "relapse"
  /** Inactive condition. @code http://terminology.hl7.org/CodeSystem/condition-clinical|inactive */
  | "inactive"
  /** In remission. @code http://terminology.hl7.org/CodeSystem/condition-clinical|remission */
  | "remission"
  /** Resolved condition. @code http://terminology.hl7.org/CodeSystem/condition-clinical|resolved */
  | "resolved";

/**
 * Closed `FamilyMemberHistory.status` (`http://hl7.org/fhir/history-status`) excluding
 * `entered-in-error` per `Shc2GeneticPedigreeFmhStatusVS`.
 * @profile-fixed Excludes `entered-in-error` so erroneous records cannot be emitted on a card.
 */
export type FamilyHistoryStatus =
  /** All available related health information is captured. @code http://hl7.org/fhir/history-status|completed */
  | "completed"
  /** Some health information is known and captured, but not complete. @code http://hl7.org/fhir/history-status|partial */
  | "partial"
  /** Health information for this family member is unavailable/unknown. @code http://hl7.org/fhir/history-status|health-unknown */
  | "health-unknown";

/**
 * Built-in `valueCode` variant segregation status keywords carried inside
 * `pedigree-genetic-variant.extension[status].valueCode` (custom statuses use
 * `valueCodeableConcept` on the same sub-extension).
 * @profile-fixed Closed built-in `valueCode` set; arbitrary statuses use `valueCodeableConcept`.
 */
export type VariantStatusCode =
  /** Pathogenic variant present. @code http://loinc.org|LA6668-3 */
  | "pathogenic"
  /** Likely pathogenic variant present. @code http://loinc.org|LA26332-9 */
  | "likely-pathogenic"
  /** Variant of uncertain significance present. @code http://loinc.org|LA26333-7 */
  | "vus"
  /** Obligate carrier inferred from pedigree segregation. @code https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status|obligate-carrier */
  | "obligate-carrier"
  /** Tested negative for the known familial variant. @code https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status|negative-tested */
  | "negative-tested"
  /** Benign variant present. @code http://loinc.org|LA6675-8 */
  | "benign"
  /** Likely benign variant present. @code http://loinc.org|LA26334-5 */
  | "likely-benign"
  /** Confirmed carrier. @code https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status|carrier */
  | "carrier";

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link carried inside card contents alongside the closed pedigree Bundle.
 * When present, `shc_decode` emits `{"bundle":<Bundle>,"shlink":<ShlInput>}`.
 */
export interface ShlInput {
  /**
   * Manifest or encrypted payload URL (`1..=512` UTF-8 bytes).
   * Leading `"https://"` elides to 1 bit on the wire.
   * @maxLength 512
   * @example "https://lab.smarthealth.cards/demo-shl/hboc-pedigree-full.jwe"
   */
  url: string;
  /**
   * 32-byte symmetric decryption key encoded as 43 unpadded base64url characters with canonical
   * zero trailing bits.
   * @example "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
   */
  key: Base64UrlKey32;
  /**
   * Optional link expiration as Unix epoch seconds (unsigned integer).
   * @minimum 0
   * @example 1893456000
   */
  exp?: UnixEpochSeconds;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes; `"L"`, `"P"`, and `"LP"` pack in 2 bits).
   * @maxLength 16
   * @example "LP"
   */
  flag?: string;
  /**
   * Optional human-readable link label (`1..=128` UTF-8 bytes).
   * @maxLength 128
   * @example "Full HBOC genetic counseling note & panel PDF"
   */
  label?: string;
  /**
   * Optional SHLink protocol version (must be `1` when present; omitted on decoded output).
   * @minimum 1
   * @maximum 1
   */
  v?: number;
}

/* ── Shared scalar aliases ── */

/**
 * FHIR R4 logical resource ID (`[A-Za-z0-9\-\.]{1,64}`).
 * @pattern ^[A-Za-z0-9\-\.]{1,64}$
 */
export type FhirId = string;

/**
 * Strict Gregorian ISO-8601 calendar date (`YYYY-MM-DD`, inclusive `1900-01-01..=2079-06-06`).
 * @pattern ^\d{4}-\d{2}-\d{2}$
 * @example "2026-04-12"
 */
export type IsoDate = string;

/**
 * Exact 4-digit calendar year (`YYYY`, inclusive `1850..=2100`).
 * @pattern ^\d{4}$
 * @example "1989"
 */
export type YearString = string;

/**
 * FHIR R4 `instant` (`YYYY-MM-DDThh:mm:ss(.sss)?(Z|(+|-)hh:mm)`).
 * @example "2026-04-12T12:00:00Z"
 */
export type FhirInstant = string;

/**
 * 43-character canonical unpadded base64url encoding of a 32-byte symmetric key.
 * @example "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
 */
export type Base64UrlKey32 = string;

/**
 * Non-negative integer Unix timestamp in seconds since `1970-01-01T00:00:00Z`.
 * @minimum 0
 * @example 1893456000
 */
export type UnixEpochSeconds = number;
