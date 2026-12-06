/**
 * genetic-pedigree model: portable 3- to 4-generation family health history and
 * genetic pedigree adjacency graph (`1..=48` individuals, index `0` = proband).
 *
 * Normative TypeScript definition of the JSON input encoded by `genetic-pedigree.wasm`.
 * Published at https://lab.smarthealth.cards/codecs/genetic-pedigree/model.d.ts
 *
 * Codec metadata
 * - Addressing: hash-addressed (`0x00 || sha256(wasm)`)
 * - FHIR target: FHIR R4 (4.0.1), `Bundle.type = "collection"` (`FamilyMemberHistory`,
 *   `Group`, `Patient`, `Condition`, `Observation` / Genomics Reporting `variant`,
 *   optional `Practitioner` and `Organization`)
 * - Canonicality: canonical (one wire encoding per dataset; non-canonical wire payloads rejected)
 * - Wire & precision: exact integer years/ages, 6-bit acyclic parent graph indices,
 *   23-code `v3-RoleCode` relationships, 28-code SNOMED CT hereditary conditions + escape,
 *   31-gene ACMG HGNC table + escape, and `shc2-codec-kit::strpool` (`Deflate8k`)
 * - Derived artifacts: none (all emitted FHIR resources directly represent input facts)
 * - Entry type: `GeneticPedigree` (decodes to a bare `FhirBundle` when `shlink` is omitted,
 *   or `{ bundle: FhirBundle; shlink: EmbeddedLink }` card contents when `shlink` is present)
 * - Specifications: [`FORMAT.md`](./FORMAT.md) (wire layout) and [`MAPPING.md`](./MAPPING.md) (FHIR mapping)
 *
 * Conventions
 * - Dates & years: `recordedDate` uses `YYYY-MM-DD` (`1900-01-01..=2079-06-06`).
 *   `birthYear` and `deceasedYear` are exact integers in `1850..=2100`.
 *   `ageYears` and `onsetAgeYears` are exact integers in `0..=120`.
 * - Absence vs explicit values: Omitted optional fields mean "not recorded" (never "no").
 *   `vitalStatus` is always explicit (`"living"`, `"deceased"`, or `"unknown"`).
 *   Setting `adopted: false` or `contributedToDeath: false` normalizes to omitted on decode.
 * - Acyclic pedigree graph: `members[0]` MUST be the proband (`relationToProband: "self"`),
 *   and no other member may use `"self"`. Parent indices (`motherIndex`, `fatherIndex`)
 *   MUST reference valid distinct member indices forming a strict DAG (no self-parents,
 *   no cycles of any length).
 * - Ordering & uniqueness: Member array order is preserved verbatim (indices are referenced
 *   by parent/partner pointers). Non-empty `member.id` values MUST be unique across the pedigree.
 * - Unknown properties: Closed objects throughout; unknown or duplicate JSON keys are rejected.
 * - Tags: `@minimum` / `@maximum` bound integers inclusively; `@minItems` / `@maxItems` bound
 *   arrays; `@maxLength` bounds strings in **UTF-8 bytes** (non-empty, valid UTF-8, no ASCII
 *   control bytes `< 0x20` or `0x7F`); `@code` gives the canonical terminology binding
 *   (`<system>|<code>`).
 *
 * @example
 * ```json
 * {
 *   "recordedDate": "2026-04-12",
 *   "indication": "Routine family health history intake",
 *   "members": [
 *     {
 *       "id": "P0",
 *       "name": { "family": "Chen", "given": ["Maya"] },
 *       "sex": "female",
 *       "birthYear": 1991,
 *       "vitalStatus": "living",
 *       "ageYears": 35,
 *       "relationToProband": "self",
 *       "motherIndex": 1,
 *       "fatherIndex": 2
 *     },
 *     {
 *       "id": "M1",
 *       "displayLabel": "Mother",
 *       "sex": "female",
 *       "birthYear": 1963,
 *       "vitalStatus": "living",
 *       "ageYears": 63,
 *       "relationToProband": "mother"
 *     },
 *     {
 *       "id": "F1",
 *       "displayLabel": "Father",
 *       "sex": "male",
 *       "birthYear": 1961,
 *       "vitalStatus": "living",
 *       "ageYears": 65,
 *       "relationToProband": "father"
 *     }
 *   ]
 * }
 * ```
 */

/* ── Top-level record ── */

/**
 * Root input model for a `genetic-pedigree` card: a 1–48 member multi-generation family
 * health history and pedigree adjacency graph with optional genetic variant findings and
 * an optional embedded SMART Health Link.
 *
 * Maps to a FHIR R4 `Bundle` (`type: "collection"`) containing the proband `Patient`
 * (`resource:0`), optional `Practitioner` and `Organization`, a pedigree `Group`,
 * proband `Condition` and variant `Observation` resources, and one `FamilyMemberHistory`
 * per non-proband relative.
 */
export interface GeneticPedigree {
  /**
   * Date the pedigree was recorded or updated (`YYYY-MM-DD`, inclusive `1900-01-01..=2079-06-06`).
   * Maps to `Group.extension[pedigree-recorded-date]`, `FamilyMemberHistory.date`,
   * proband `Condition.recordedDate`, and proband variant `Observation.effectiveDateTime`.
   */
  recordedDate: IsoDate;
  /**
   * Optional genetic counselor or clinician display name (`1..=128` UTF-8 bytes).
   * When present, emits a `Practitioner` resource referenced by `Group.extension[pedigree-counselor]`
   * (and `Group.managingEntity` when `clinicName` is absent) plus proband variant `Observation.performer`.
   * Omitted: no `Practitioner` resource is emitted.
   * @maxLength 128
   * @example "Elena Rostova, MS, CGC"
   */
  counselorName?: string;
  /**
   * Optional genetics clinic or healthcare organization name (`1..=128` UTF-8 bytes).
   * When present, emits an `Organization` resource referenced by `Group.managingEntity`.
   * Omitted: no `Organization` resource is emitted.
   * @maxLength 128
   * @example "Pacific Hereditary Cancer Center"
   */
  clinicName?: string;
  /**
   * Optional clinical indication for the pedigree assessment (`1..=240` UTF-8 bytes).
   * Maps to `Group.extension[pedigree-indication]`.
   * Omitted: not recorded.
   * @maxLength 240
   * @example "Hereditary breast and ovarian cancer assessment"
   */
  indication?: string;
  /**
   * Optional self-reported or clinically documented family ancestry notes (`1..=240` UTF-8 bytes).
   * Maps to `Group.extension[pedigree-ancestry-notes]`.
   * Omitted: not recorded.
   * @maxLength 240
   * @example "Ashkenazi Jewish (maternal); Northern European (paternal)"
   */
  ancestryNotes?: string;
  /**
   * Ordered array of pedigree individuals (`1..=48` entries).
   * Cross-field rules:
   * - `members[0]` is ALWAYS the proband (index patient) and MUST have `relationToProband: "self"`.
   * - Every `members[i]` with `i >= 1` MUST have `relationToProband !== "self"`.
   * - Parent references (`motherIndex`, `fatherIndex`) MUST form an acyclic directed graph (DAG).
   * - Any non-empty `id` strings MUST be unique across `members[]`.
   * @minItems 1
   * @maxItems 48
   */
  members: PedigreeMember[];
  /**
   * Optional embedded SMART Health Link pointing to a full genetic counseling note,
   * multi-gene panel report, or extended pedigree archive.
   * When present, `shc_decode` returns `{ bundle, shlink }` card contents instead of a bare `Bundle`.
   * Omitted: `shc_decode` returns a bare FHIR R4 `Bundle`.
   */
  shlink?: EmbeddedLink;
}

/* ── Clinical payload structures ── */

/**
 * One individual node in the pedigree adjacency graph.
 * Index `0` maps to FHIR `Patient` (`resource:0`) plus optional proband `Condition` and
 * `Observation` resources; indices `1..N-1` each map to one FHIR `FamilyMemberHistory`.
 */
export interface PedigreeMember {
  /**
   * Optional short pedigree symbol or chart identifier (`1..=16` UTF-8 bytes, unique across
   * `members[]` when present). Maps to `extension[pedigree-member-id]`.
   * Omitted: member is identified solely by its zero-based array index.
   * @maxLength 16
   * @example "P0"
   * @example "MGM1"
   */
  id?: string;
  /**
   * Optional privacy-preserving display label (`1..=64` UTF-8 bytes), typically used for
   * relatives instead of legal names. Maps to `FamilyMemberHistory.name` (for relatives) and
   * `extension[pedigree-display-label]`.
   * Omitted: not recorded.
   * @maxLength 64
   * @example "Maternal Aunt 1"
   * @example "Paternal Grandfather"
   */
  displayLabel?: string;
  /**
   * Optional structured personal name (`family` and/or `given[]`). Typically provided for the
   * proband (`Patient.name`) and omitted for relatives to preserve family privacy.
   * When present, at least one of `family` or `given` MUST be provided.
   */
  name?: PersonName;
  /**
   * Administrative/recorded sex of the individual.
   * Maps to `Patient.gender` (proband) or `FamilyMemberHistory.sex` (`http://hl7.org/fhir/administrative-gender`).
   */
  sex: AdministrativeSex;
  /**
   * Optional calendar year of birth (`1850..=2100`).
   * Maps to `Patient.birthDate` (`"YYYY"`) for the proband or `FamilyMemberHistory.bornString` (`"YYYY"`) for relatives.
   * Omitted: not recorded.
   * @minimum 1850
   * @maximum 2100
   * @example 1988
   */
  birthYear?: number;
  /**
   * Vital status of the individual (`"living"`, `"deceased"`, or `"unknown"`).
   * Maps to `deceasedBoolean` / `deceasedAge` / `deceasedDate` / `deceasedDateTime` on decode.
   */
  vitalStatus: VitalStatus;
  /**
   * Optional FHIR R4 `FamilyMemberHistory.status` (`http://hl7.org/fhir/history-status`, required)
   * for non-proband family members (`members[1..]`).
   * Omitted or `"completed"`: emits `"status": "completed"` (default, 0 extra wire bits).
   * Cross-field rule: non-completed values (`"partial"`, `"entered-in-error"`, `"health-unknown"`)
   * are ONLY allowed on non-proband members (`members[1..]`).
   */
  status?: FamilyHistoryStatus;
  /**
   * Optional age in whole years (`0..=120`): current age when `vitalStatus === "living"`,
   * age at death when `vitalStatus === "deceased"`, or last known age when `"unknown"`.
   * Maps to `Patient.extension[pedigree-age-years]` (proband) or `FamilyMemberHistory.ageAge` /
   * `deceasedAge` (UCUM unit `"a"` / `"yr"`).
   * Omitted: not recorded.
   * @minimum 0
   * @maximum 120
   * @example 42
   */
  ageYears?: number;
  /**
   * Optional calendar year of death (`1850..=2100`).
   * Cross-field rules:
   * - Only allowed when `vitalStatus === "deceased"`.
   * - When `birthYear` is also provided, MUST satisfy `birthYear <= deceasedYear <= birthYear + 130`.
   * Maps to `Patient.deceasedDateTime` (proband), `FamilyMemberHistory.deceasedDate` (when `ageYears` is absent),
   * or `FamilyMemberHistory.extension[pedigree-deceased-year]` (when paired with `deceasedAge`).
   * @minimum 1850
   * @maximum 2100
   * @example 2019
   */
  deceasedYear?: number;
  /**
   * Relationship to the proband (`http://terminology.hl7.org/CodeSystem/v3-RoleCode`) or a
   * standard FHIR R4 `CodeableConcept` escape (e.g., exact `v3-RoleCode` codes like `GRNDDAU`,
   * `GRNDSON`, `STPMTH`, or `{ text }`).
   * MUST be `"self"` for `members[0]` and MUST NOT be `"self"` for `members[1..]`.
   * Maps to `FamilyMemberHistory.relationship` for relatives.
   */
  relationToProband: RelationToProband | CodeableConcept;
  /**
   * Optional zero-based index into `members[]` referencing this individual's biological/pedigree mother.
   * Cross-field rules: MUST satisfy `0 <= motherIndex < members.length`, `motherIndex !== index`,
   * `motherIndex !== fatherIndex` (when both present), and parent edges MUST NOT form a cycle.
   * Maps to `extension[pedigree-mother-index]` on both the member resource and `Group.member`.
   * @minimum 0
   * @maximum 47
   */
  motherIndex?: number;
  /**
   * Optional zero-based index into `members[]` referencing this individual's biological/pedigree father.
   * Cross-field rules: MUST satisfy `0 <= fatherIndex < members.length`, `fatherIndex !== index`,
   * `fatherIndex !== motherIndex` (when both present), and parent edges MUST NOT form a cycle.
   * Maps to `extension[pedigree-father-index]` on both the member resource and `Group.member`.
   * @minimum 0
   * @maximum 47
   */
  fatherIndex?: number;
  /**
   * Optional indicator that this individual was adopted into the family (`true` emits
   * `extension[pedigree-adopted]`). Omitted or `false`: not adopted / not recorded.
   */
  adopted?: boolean;
  /**
   * Optional twin-group identifier (`1..=7`); twins or higher-order multiples share the same
   * integer group ID. Maps to `extension[pedigree-twin-group]`.
   * Omitted: not part of a recorded twin/multiple birth.
   * @minimum 1
   * @maximum 7
   */
  twinGroup?: number;
  /**
   * Optional monozygotic (identical) twin flag. Only allowed when `twinGroup` is present;
   * rejected if `twinGroup` is omitted. When `true`, emits `extension[pedigree-monozygotic]`.
   */
  monozygotic?: boolean;
  /**
   * Optional zero-based index into `members[]` referencing a consanguineous partner.
   * Cross-field rules: MUST satisfy `0 <= consanguineousPartnerIndex < members.length` and
   * `consanguineousPartnerIndex !== index`.
   * Maps to `extension[pedigree-consanguineous-partner-index]`.
   * @minimum 0
   * @maximum 47
   */
  consanguineousPartnerIndex?: number;
  /**
   * Optional hereditary or relevant medical conditions (`0..=8` entries per member).
   * Maps to proband `Condition` resources (`members[0]`) or `FamilyMemberHistory.condition[]` (relatives).
   * Omitted or empty array: no conditions recorded for this member.
   * @maxItems 8
   */
  conditions?: PedigreeCondition[];
  /**
   * Optional genetic test results or carrier findings (`0..=4` entries per member).
   * Maps to proband genetic variant `Observation` resources (LOINC `69548-6`) for `members[0]`,
   * or `FamilyMemberHistory.note[]` plus `extension[pedigree-genetic-variant]` for relatives.
   * Omitted or empty array: no genetic findings recorded for this member.
   * @maxItems 4
   */
  variants?: GeneticVariant[];
}

/**
 * Structured human name for a pedigree member (`Patient.name[0]` for proband;
 * `extension[pedigree-person-family]` and `extension[pedigree-person-given]` for relatives).
 * At least one of `family` or `given` MUST be provided.
 */
export interface PersonName {
  /**
   * Family name / surname (`1..=64` UTF-8 bytes).
   * @maxLength 64
   * @example "Chen"
   */
  family?: string;
  /**
   * Given names (`1..=4` non-empty strings, each `1..=48` UTF-8 bytes).
   * @minItems 1
   * @maxItems 4
   */
  given?: string[];
}

/**
 * A medical condition recorded for a pedigree member.
 * Maps to `Condition` (for `members[0]`) or `FamilyMemberHistory.condition[]` (for relatives).
 */
export interface PedigreeCondition {
  /**
   * Built-in hereditary/chronic condition slug (mapped to SNOMED CT `http://snomed.info/sct` on decode),
   * `"other"` for a legacy free-text condition with `customLabel`, or a standard FHIR R4
   * `CodeableConcept` escape carrying structured SNOMED/ICD-10/MONDO/OMIM `coding[]` and/or `text`.
   * Cross-field rule: `customLabel` MUST NOT be combined with a `CodeableConcept` escape (use `text` instead).
   */
  condition: HereditaryCondition | CodeableConcept;
  /**
   * Optional free-text subtype or custom condition label (`1..=96` UTF-8 bytes).
   * Cross-field rule: REQUIRED when `condition === "other"`; optional subtype/detail
   * (e.g., `"Triple-negative breast cancer"`) for built-in conditions.
   * Maps to `code.text`.
   * @maxLength 96
   * @example "Triple-negative breast cancer"
   */
  customLabel?: string;
  /**
   * Optional age at diagnosis/onset in whole years (`0..=120`).
   * Cross-field rule: when the parent member records `ageYears`, MUST satisfy `onsetAgeYears <= ageYears`.
   * Maps to `onsetAge` (UCUM `"a"` / `"yr"`).
   * Omitted: onset age not recorded.
   * @minimum 0
   * @maximum 120
   * @example 38
   */
  onsetAgeYears?: number;
  /**
   * Optional indicator that this condition contributed to the individual's death.
   * Cross-field rule: `true` is ONLY allowed when `member.vitalStatus === "deceased"`.
   * Maps to `FamilyMemberHistory.condition[].contributedToDeath` or proband
   * `Condition.extension[pedigree-contributed-to-death]`.
   */
  contributedToDeath?: boolean;
}

/**
 * A genetic test result or familial variant finding for a pedigree member.
 * Maps to `Observation` (LOINC `69548-6`) for the proband or `FamilyMemberHistory.note[]` +
 * `extension[pedigree-genetic-variant]` for relatives.
 */
export interface GeneticVariant {
  /**
   * HGNC official gene symbol (`1..=24` UTF-8 bytes).
   * The 31 built-in ACMG hereditary genes (`BuiltInGene`) pack in 5 bits on the wire and
   * automatically hydrate exact `http://www.genenames.org/geneId` (`HGNC:*`) codings on decode;
   * any other valid gene symbol is preserved losslessly via the string pool.
   * @maxLength 24
   * @example "BRCA1"
   * @example "MYBPC3"
   */
  gene: BuiltInGene | (string & {});
  /**
   * Optional HGVS or discrete variant designation (`1..=64` UTF-8 bytes).
   * Maps to `Observation.component[LOINC 81252-9].valueCodeableConcept.text` (proband)
   * or `extension[pedigree-genetic-variant].extension[variant]` + `note[].text` (relatives).
   * Omitted: gene-level result without a specific variant notation.
   * @maxLength 64
   * @example "c.5266dupC"
   * @example "p.Arg502Trp"
   */
  variant?: string;
  /**
   * Clinical interpretation / segregation status of the variant for this individual: a built-in
   * `VariantStatus` keyword or a standard FHIR R4 `CodeableConcept` escape.
   * Maps to LOINC `53037-8` clinical significance component (and `valueCodeableConcept`
   * `LA9633-4` Present vs `LA9634-2` Absent for built-in statuses).
   */
  status: VariantStatus | CodeableConcept;
}

/* ── Coded concepts, enumerations & escapes ── */

/**
 * Standard FHIR R4 `Coding` entry carried inside a `CodeableConcept` escape hatch.
 *
 * Cross-field rule: At least one of `system`, `code`, or `display` MUST be present.
 * All present strings MUST be non-empty valid UTF-8 with no ASCII control characters
 * (`< 0x20` or `0x7F`). Zero synthetic or placeholder URIs are fabricated by the codec.
 */
export interface Coding {
  /**
   * Code system URI (e.g., `"http://terminology.hl7.org/CodeSystem/v3-RoleCode"`,
   * `"http://snomed.info/sct"`, `"http://hl7.org/fhir/sid/icd-10-cm"`, `"http://purl.obolibrary.org/obo/mondo.owl"`,
   * `"https://www.omim.org"`, `"http://loinc.org"`), `1..=128` UTF-8 bytes.
   * @maxLength 128
   * @example "http://terminology.hl7.org/CodeSystem/v3-RoleCode"
   */
  system?: string;
  /**
   * Code symbol within `system`, `1..=64` UTF-8 bytes.
   * @maxLength 64
   * @example "GRNDDAU"
   */
  code?: string;
  /**
   * Human-readable offline display label, `1..=128` UTF-8 bytes.
   * @maxLength 128
   * @example "granddaughter"
   */
  display?: string;
}

/**
 * Standard FHIR R4 `CodeableConcept` escape hatch accepted on all 3 clinical pedigree coded enums
 * (`relationToProband`, `conditions[].condition`, and `variants[].status`).
 *
 * Wire encoding: signalled by the field's highest bitfield sentinel (`2^k - 1`), followed by
 * `ncodings` (`3` bits, `0..=4`), `has_text` (`1` bit), per-coding `(has_system, has_code, has_display)`
 * flags, and pooled UTF-8 strings.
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
   * @example "Maternal granddaughter"
   */
  text?: string;
}

/**
 * FHIR R4 required `FamilyMemberHistory.status` (`http://hl7.org/fhir/history-status`).
 */
export type FamilyHistoryStatus =
  /** Some health information is known and captured, but not complete. @code http://hl7.org/fhir/history-status|partial */
  | "partial"
  /** All available related health information is captured (default when omitted). @code http://hl7.org/fhir/history-status|completed */
  | "completed"
  /** This instance should not have been part of this patient's medical record. @code http://hl7.org/fhir/history-status|entered-in-error */
  | "entered-in-error"
  /** Health information for this family member is unavailable/unknown. @code http://hl7.org/fhir/history-status|health-unknown */
  | "health-unknown";

/** Administrative sex (`http://hl7.org/fhir/administrative-gender`). */
export type AdministrativeSex =
  /** Female. @code http://hl7.org/fhir/administrative-gender|female */
  | "female"
  /** Male. @code http://hl7.org/fhir/administrative-gender|male */
  | "male"
  /** Other. @code http://hl7.org/fhir/administrative-gender|other */
  | "other"
  /** Unknown. @code http://hl7.org/fhir/administrative-gender|unknown */
  | "unknown";

/**
 * Vital status of a pedigree individual (maps directly to FHIR R4 `deceasedBoolean`: `false`, `true`, or omitted).
 * @profile-fixed Closed FHIR R4 boolean tri-state (`deceased[x]` is `boolean` / `Age` / `date`, not a `CodeableConcept`).
 */
export type VitalStatus =
  /** Alive at the time the pedigree was recorded (`deceasedBoolean: false`). */
  | "living"
  /** Deceased (`deceasedBoolean: true`, `deceasedAge`, or `deceasedDate`/`deceasedDateTime`). */
  | "deceased"
  /** Vital status not known (`deceased[x]` omitted on decode). */
  | "unknown";

/**
 * Relationship of a pedigree member to the proband (`members[0]`), mapped to HL7
 * `http://terminology.hl7.org/CodeSystem/v3-RoleCode`.
 */
export type RelationToProband =
  /** Proband / index patient (valid ONLY for `members[0]`). @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|ONESELF */
  | "self"
  /** Mother. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|MTH */
  | "mother"
  /** Father. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|FTH */
  | "father"
  /** Sister. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|SIS */
  | "sister"
  /** Brother. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|BRO */
  | "brother"
  /** Daughter. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|DAUC */
  | "daughter"
  /** Son. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|SONC */
  | "son"
  /** Maternal grandmother. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|MGRMTH */
  | "maternal-grandmother"
  /** Maternal grandfather. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|MGRFTH */
  | "maternal-grandfather"
  /** Paternal grandmother. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|PGRMTH */
  | "paternal-grandmother"
  /** Paternal grandfather. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|PGRFTH */
  | "paternal-grandfather"
  /** Maternal aunt. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|MAUNT */
  | "maternal-aunt"
  /** Maternal uncle. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|MUNCLE */
  | "maternal-uncle"
  /** Paternal aunt. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|PAUNT */
  | "paternal-aunt"
  /** Paternal uncle. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|PUNCLE */
  | "paternal-uncle"
  /** Maternal cousin. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|MCOUSN */
  | "maternal-cousin"
  /** Paternal cousin. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|PCOUSN */
  | "paternal-cousin"
  /** Niece. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|NIECE */
  | "niece"
  /** Nephew. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|NEPHEW */
  | "nephew"
  /** Half-sister. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|HSIS */
  | "half-sister"
  /** Half-brother. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|HBRO */
  | "half-brother"
  /** Spouse or reproductive partner. @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|SIGOTHR */
  | "partner"
  /** Other relative (e.g., great-grandparent, great-aunt, grandchild; exact graph position encoded via parent indices). @code http://terminology.hl7.org/CodeSystem/v3-RoleCode|FAMMEMB */
  | "other";

/**
 * Built-in hereditary and chronic condition taxonomy (27 SNOMED CT concepts + `"other"` escape).
 * Built-in codes hydrate exact `http://snomed.info/sct` codings on decode; `"other"` requires `customLabel`.
 */
export type HereditaryCondition =
  /** Malignant neoplasm of breast. @code http://snomed.info/sct|254837009 */
  | "breast-cancer"
  /** Malignant tumor of ovary. @code http://snomed.info/sct|363443007 */
  | "ovarian-cancer"
  /** Malignant tumor of colon / colorectal cancer. @code http://snomed.info/sct|363406005 */
  | "colorectal-cancer"
  /** Malignant tumor of prostate. @code http://snomed.info/sct|399068003 */
  | "prostate-cancer"
  /** Malignant tumor of pancreas. @code http://snomed.info/sct|363418001 */
  | "pancreatic-cancer"
  /** Malignant melanoma. @code http://snomed.info/sct|372244006 */
  | "melanoma"
  /** Endometrial carcinoma. @code http://snomed.info/sct|254878006 */
  | "endometrial-cancer"
  /** Hereditary nonpolyposis colon cancer (Lynch syndrome). @code http://snomed.info/sct|315058005 */
  | "lynch-syndrome"
  /** Hypertrophic cardiomyopathy. @code http://snomed.info/sct|233873004 */
  | "hypertrophic-cardiomyopathy"
  /** Dilated cardiomyopathy. @code http://snomed.info/sct|195021004 */
  | "dilated-cardiomyopathy"
  /** Long QT syndrome. @code http://snomed.info/sct|9651007 */
  | "long-qt-syndrome"
  /** Marfan syndrome. @code http://snomed.info/sct|19346006 */
  | "marfan-syndrome"
  /** Familial hypercholesterolemia. @code http://snomed.info/sct|398036000 */
  | "familial-hypercholesterolemia"
  /** Coronary arteriosclerosis / coronary artery disease. @code http://snomed.info/sct|53741008 */
  | "coronary-artery-disease"
  /** Cerebrovascular accident (stroke). @code http://snomed.info/sct|230690007 */
  | "stroke"
  /** Diabetes mellitus type 2. @code http://snomed.info/sct|44054006 */
  | "type2-diabetes"
  /** Diabetes mellitus type 1. @code http://snomed.info/sct|46635009 */
  | "type1-diabetes"
  /** Hypertensive disorder. @code http://snomed.info/sct|38341003 */
  | "hypertension"
  /** Alzheimer's disease. @code http://snomed.info/sct|26929004 */
  | "alzheimers"
  /** Parkinson's disease. @code http://snomed.info/sct|49049000 */
  | "parkinsons"
  /** Huntington's chorea. @code http://snomed.info/sct|58756001 */
  | "huntingtons"
  /** Epilepsy. @code http://snomed.info/sct|84757009 */
  | "epilepsy"
  /** Autistic disorder. @code http://snomed.info/sct|408856003 */
  | "autism"
  /** Intellectual disability. @code http://snomed.info/sct|110359009 */
  | "intellectual-disability"
  /** Cystic fibrosis. @code http://snomed.info/sct|190905008 */
  | "cystic-fibrosis"
  /** Sickling disorder due to hemoglobin S (sickle cell disease). @code http://snomed.info/sct|417357006 */
  | "sickle-cell-disease"
  /** Carrier of BRCA gene mutation. @code http://snomed.info/sct|718220008 */
  | "brca-carrier"
  /** Free-text custom condition (requires `customLabel`; emits `code.text` without a SNOMED coding). */
  | "other";

/**
 * 31 built-in hereditary clinical genetics genes encoded in 5 bits on the wire with automatic
 * HGNC (`http://www.genenames.org/geneId`) hydration on decode. Any other gene symbol is
 * preserved losslessly via the string-pool escape code (`31`).
 */
export type BuiltInGene =
  /** BRCA1 DNA repair associated. @code http://www.genenames.org/geneId|HGNC:1100 */
  | "BRCA1"
  /** BRCA2 DNA repair associated. @code http://www.genenames.org/geneId|HGNC:1101 */
  | "BRCA2"
  /** Partner and localizer of BRCA2. @code http://www.genenames.org/geneId|HGNC:26144 */
  | "PALB2"
  /** Checkpoint kinase 2. @code http://www.genenames.org/geneId|HGNC:16627 */
  | "CHEK2"
  /** ATM serine/threonine kinase. @code http://www.genenames.org/geneId|HGNC:795 */
  | "ATM"
  /** Tumor protein p53. @code http://www.genenames.org/geneId|HGNC:11998 */
  | "TP53"
  /** Phosphatase and tensin homolog. @code http://www.genenames.org/geneId|HGNC:9588 */
  | "PTEN"
  /** Cadherin 1. @code http://www.genenames.org/geneId|HGNC:1748 */
  | "CDH1"
  /** MutL homolog 1. @code http://www.genenames.org/geneId|HGNC:7127 */
  | "MLH1"
  /** MutS homolog 2. @code http://www.genenames.org/geneId|HGNC:7325 */
  | "MSH2"
  /** MutS homolog 6. @code http://www.genenames.org/geneId|HGNC:7329 */
  | "MSH6"
  /** PMS1 homolog 2. @code http://www.genenames.org/geneId|HGNC:9122 */
  | "PMS2"
  /** Epithelial cell adhesion molecule. @code http://www.genenames.org/geneId|HGNC:11529 */
  | "EPCAM"
  /** APC regulator of WNT signaling pathway. @code http://www.genenames.org/geneId|HGNC:583 */
  | "APC"
  /** MutY DNA glycosylase. @code http://www.genenames.org/geneId|HGNC:7527 */
  | "MUTYH"
  /** Myosin binding protein C3. @code http://www.genenames.org/geneId|HGNC:7551 */
  | "MYBPC3"
  /** Myosin heavy chain 7. @code http://www.genenames.org/geneId|HGNC:7577 */
  | "MYH7"
  /** Troponin T2, cardiac type. @code http://www.genenames.org/geneId|HGNC:11949 */
  | "TNNT2"
  /** Lamin A/C. @code http://www.genenames.org/geneId|HGNC:6636 */
  | "LMNA"
  /** Sodium voltage-gated channel alpha subunit 5. @code http://www.genenames.org/geneId|HGNC:10593 */
  | "SCN5A"
  /** Potassium voltage-gated channel subfamily Q member 1. @code http://www.genenames.org/geneId|HGNC:6294 */
  | "KCNQ1"
  /** Potassium voltage-gated channel subfamily H member 2. @code http://www.genenames.org/geneId|HGNC:6251 */
  | "KCNH2"
  /** Fibrillin 1. @code http://www.genenames.org/geneId|HGNC:3603 */
  | "FBN1"
  /** Low density lipoprotein receptor. @code http://www.genenames.org/geneId|HGNC:6547 */
  | "LDLR"
  /** Apolipoprotein B. @code http://www.genenames.org/geneId|HGNC:603 */
  | "APOB"
  /** Proprotein convertase subtilisin/kexin type 9. @code http://www.genenames.org/geneId|HGNC:20001 */
  | "PCSK9"
  /** Huntingtin. @code http://www.genenames.org/geneId|HGNC:4851 */
  | "HTT"
  /** CF transmembrane conductance regulator. @code http://www.genenames.org/geneId|HGNC:1884 */
  | "CFTR"
  /** Hemoglobin subunit beta. @code http://www.genenames.org/geneId|HGNC:4827 */
  | "HBB"
  /** Apolipoprotein E. @code http://www.genenames.org/geneId|HGNC:613 */
  | "APOE"
  /** Serine/threonine kinase 11. @code http://www.genenames.org/geneId|HGNC:11389 */
  | "STK11";

/**
 * Clinical classification / familial segregation status of a genetic variant finding.
 * Fields accepting `VariantStatus` also accept a `CodeableConcept` escape.
 */
export type VariantStatus =
  /** Pathogenic variant present. @code http://loinc.org|LA6668-3 */
  | "pathogenic"
  /** Likely pathogenic variant present. @code http://loinc.org|LA26332-9 */
  | "likely-pathogenic"
  /** Variant of uncertain significance present. @code http://loinc.org|LA26333-7 */
  | "vus"
  /** Obligate carrier inferred from pedigree segregation. @code https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status|obligate-carrier */
  | "obligate-carrier"
  /** Tested negative for the known familial variant (absent). @code https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status|negative-tested */
  | "negative-tested"
  /** Benign variant present. @code http://loinc.org|LA6675-8 */
  | "benign"
  /** Likely benign variant present. @code http://loinc.org|LA26334-5 */
  | "likely-benign"
  /** Confirmed carrier (e.g., heterozygous autosomal recessive or X-linked carrier). @code https://lab.smarthealth.cards/CodeSystem/pedigree-variant-status|carrier */
  | "carrier";

/* ── Embedded SMART Health Link ── */

/**
 * Embedded SMART Health Link carried inside card contents alongside the pedigree FHIR Bundle.
 * When present, `shc_decode` emits `{"bundle":<FhirBundle>,"shlink":<EmbeddedLink>}`.
 */
export interface EmbeddedLink {
  /**
   * Manifest or encrypted payload URL (`1..=512` UTF-8 bytes).
   * Leading `"https://"` is elided to 1 bit on the wire.
   * @maxLength 512
   * @example "https://lab.smarthealth.cards/demo-shl/pedigree-full.jwe"
   */
  url: string;
  /**
   * 32-byte symmetric decryption key encoded as 43 unpadded base64url characters with canonical
   * zero trailing bits (stored raw outside the string pool on the wire).
   * @example "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"
   */
  key: Base64UrlKey32;
  /**
   * Optional link expiration as Unix epoch seconds (unsigned integer).
   * Omitted: no expiration encoded.
   * @minimum 0
   * @example 1893456000
   */
  exp?: UnixEpochSeconds;
  /**
   * Optional SMART Health Link flags (`1..=16` UTF-8 bytes; `"L"`, `"P"`, and `"LP"` pack in 2 bits).
   * Omitted: no flags encoded.
   * @maxLength 16
   * @example "LP"
   */
  flag?: string;
  /**
   * Optional human-readable link label (`1..=128` UTF-8 bytes).
   * Omitted: no label encoded.
   * @maxLength 128
   * @example "Full HBOC genetic counseling note & panel PDF"
   */
  label?: string;
}

/* ── Shared scalar, date & code aliases ── */

/**
 * Strict Gregorian ISO-8601 calendar date (`YYYY-MM-DD`, inclusive `1900-01-01..=2079-06-06`),
 * packed as a 16-bit day offset since `1900-01-01`.
 * @example "2026-04-12"
 */
export type IsoDate = string;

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

/* ── Helper, derived & host types (not part of codec input) ── */

/**
 * Decoded FHIR R4 `collection` `Bundle` emitted by `shc_decode` (host output type; NOT accepted as codec input).
 */
export interface FhirBundle {
  /** Always `"Bundle"`. */
  resourceType: "Bundle";
  /** Always `"collection"`. */
  type: "collection";
  /** Ordered bundle entries, each with sequential `fullUrl: "resource:N"`. */
  entry: Array<{
    /** Sequential internal URI `"resource:0"`, `"resource:1"`, etc. */
    fullUrl: string;
    /** FHIR R4 resource JSON object. */
    resource: Record<string, unknown>;
  }>;
}

/**
 * Decoded card contents emitted by `shc_decode` when `shlink` is present (host output type; NOT accepted as codec input).
 */
export interface PedigreeCardContents {
  /** Decoded FHIR R4 pedigree `Bundle`. */
  bundle: FhirBundle;
  /** Decoded embedded SMART Health Link. */
  shlink: EmbeddedLink;
}
